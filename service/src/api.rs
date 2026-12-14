//! HTTP API.
//!
//!   POST /api/scenes                       body: scene .zip  -> { sceneId }
//!   POST /api/simulations                  { sceneId, settings? } -> { id, status, cached }
//!   GET  /api/simulations/{id}             -> { id, status, error?, result? }
//!   GET  /api/simulations/{id}/maps/{file} -> radio-map JSON
//!   POST /api/cellular/predictions         { sceneId, carrier, sectors, antennas, patterns, settings, fresh? }
//!                                          -> { id, status, cached } (license feature "cellular";
//!                                          status and maps as for /api/simulations)
//!   POST /api/capacity                     { op, plan, settings, cells } -> capacity result
//!   POST /api/cellular/rf                  { op: signalFlow | antennaFeeds | eirpOptimize | meta, ... }
//!                                          -> RF engine result (rf-core crate; license feature "cellular")
//!   POST /api/wifi/ethernet                deterministic PoE link calculation
//!   GET  /api/health

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::cellular;
use crate::jobs::{self, Phase, Shared};
use crate::maintenance;
use crate::optimize;
use crate::scene;
use crate::settings::Settings;
use crate::wifi;

pub struct ApiError(StatusCode, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

fn bad(msg: impl Into<String>) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg.into())
}
fn internal(msg: impl ToString) -> ApiError {
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, msg.to_string())
}
fn is_hex(s: &str, len: usize) -> bool {
    s.len() == len
        && s.chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

pub fn router(state: Shared) -> Router {
    let limit = state.cfg.max_upload_bytes;
    Router::new()
        .route("/api/health", get(|| async { Json(json!({ "ok": true })) }))
        .route("/api/scenes", post(upload_scene))
        .route("/api/simulations", post(submit))
        .route("/api/optimizations", post(submit_optimization))
        .route("/api/cellular/predictions", post(submit_cellular))
        .route("/api/cellular/designs", post(submit_das_design))
        .route("/api/cellular/budget", post(evaluate_das_budget))
        .route("/api/jobs/{id}/cancel", post(cancel_job))
        .route("/api/jobs/{id}", axum::routing::delete(delete_job))
        .route("/api/model-version", get(model_version))
        .route("/api/capabilities", get(capabilities))
        .route("/api/cache", get(cache_info))
        .route("/api/cache/clear", post(cache_clear))
        .route("/api/maintenance/cleanup", post(cleanup))
        .route("/api/simulations/{id}", get(status))
        .route("/api/optimizations/{id}", get(status))
        .route("/api/optimizations/{id}/maps/{file}", get(map_file))
        .route("/api/simulations/{id}/maps/{file}", get(map_file))
        .route("/api/capacity", post(capacity))
        .route("/api/cellular/rf", post(cellular_rf))
        .route("/api/wifi/ethernet", post(wifi_ethernet))
        .route("/api/wifi/link-length", post(wifi_link_length))
        .route("/api/wifi/route-metrics", post(wifi_route_metrics))
        .route("/api/wifi/grid-route", post(wifi_grid_route))
        .route("/api/wifi/grid-route-batch", post(wifi_grid_route_batch))
        .route("/api/wifi/grid-route-shared", post(wifi_grid_route_shared))
        .route("/api/wifi/rack-assign", post(wifi_rack_assign))
        .route("/api/wifi/connection-rank", post(wifi_connection_rank))
        .route("/api/wifi/choose-switch", post(wifi_choose_switch))
        .route("/api/wifi/select-uplinks", post(wifi_select_uplinks))
        .route("/api/wifi/floor-grid", post(wifi_floor_grid))
        .route("/api/wifi/switch-pack", post(wifi_switch_pack))
        .route("/api/wifi/rack-check", post(wifi_rack_check))
        .layer(DefaultBodyLimit::max(limit))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::licensing::require_license,
        ))
        .with_state(state)
}

async fn wifi_ethernet(
    Json(request): Json<wifi::EthernetRequest>,
) -> Result<Json<wifi::EthernetResult>, ApiError> {
    wifi::evaluate(&request).map(Json).map_err(bad)
}

async fn wifi_link_length(
    Json(request): Json<wifi::LinkLengthRequest>,
) -> Result<Json<wifi::LinkLengthResult>, ApiError> {
    wifi::link_lengths(&request).map(Json).map_err(bad)
}

async fn wifi_route_metrics(
    Json(request): Json<wifi::RouteMetricsRequest>,
) -> Result<Json<wifi::RouteMetricsResult>, ApiError> {
    wifi::route_metrics(&request).map(Json).map_err(bad)
}

async fn wifi_grid_route(
    Json(request): Json<wifi::GridRouteRequest>,
) -> Result<Json<wifi::GridRouteResult>, ApiError> {
    wifi::grid_route(&request).map(Json).map_err(bad)
}

async fn wifi_grid_route_batch(
    Json(request): Json<wifi::GridRouteBatchRequest>,
) -> Result<Json<wifi::GridRouteBatchResult>, ApiError> {
    // CPU work (shortest paths over a large floor): off the async workers, so other requests are not held up
    tokio::task::spawn_blocking(move || wifi::grid_route_batch(&request))
        .await
        .map_err(internal)?
        .map(Json)
        .map_err(grid_error)
}

// a stored grid the service no longer has is a conflict the client resolves by registering the grid again
fn grid_error(msg: String) -> ApiError {
    if msg.starts_with(wifi::UNKNOWN_GRID) { ApiError(StatusCode::CONFLICT, msg) } else { bad(msg) }
}

async fn wifi_grid_route_shared(
    Json(request): Json<wifi::GridRouteSharedRequest>,
) -> Result<Json<wifi::GridRouteSharedResult>, ApiError> {
    tokio::task::spawn_blocking(move || wifi::grid_route_shared(&request))
        .await
        .map_err(internal)?
        .map(Json)
        .map_err(grid_error)
}

async fn wifi_rack_assign(
    Json(request): Json<wifi::RackAssignRequest>,
) -> Result<Json<wifi::RackAssignResult>, ApiError> {
    wifi::assign_racks(&request).map(Json).map_err(bad)
}

async fn wifi_connection_rank(
    Json(request): Json<wifi::ConnectionRankRequest>,
) -> Result<Json<wifi::ConnectionRankResult>, ApiError> {
    wifi::rank_connections(request).map(Json).map_err(bad)
}

async fn wifi_choose_switch(
    Json(request): Json<wifi::AutoSwitchRequest>,
) -> Result<Json<wifi::AutoSwitchResult>, ApiError> {
    wifi::choose_switch(&request).map(Json).map_err(bad)
}

async fn wifi_select_uplinks(
    Json(request): Json<wifi::UplinkSelectRequest>,
) -> Result<Json<wifi::UplinkSelectResult>, ApiError> {
    wifi::select_uplinks(&request).map(Json).map_err(bad)
}

async fn wifi_floor_grid(
    Json(request): Json<wifi::FloorGridRequest>,
) -> Result<Json<wifi::FloorGridResult>, ApiError> {
    let mut grid = tokio::task::spawn_blocking(move || wifi::build_floor_grid(&request))
        .await
        .map_err(internal)?
        .map_err(bad)?;
    wifi::register_grid(&mut grid);
    Ok(Json(grid))
}

async fn wifi_switch_pack(Json(request): Json<wifi::SwitchPackRequest>) -> Result<Json<wifi::SwitchPackResult>, ApiError> {
    wifi::pack_switches(&request).map(Json).map_err(bad)
}

async fn wifi_rack_check(Json(request): Json<wifi::RackCheckRequest>) -> Result<Json<wifi::RackCheckResult>, ApiError> {
    wifi::check_rack(&request).map(Json).map_err(bad)
}

async fn upload_scene(
    State(state): State<Shared>,
    body: Bytes,
) -> Result<Json<serde_json::Value>, ApiError> {
    let scenes = state.cfg.data_dir.join("scenes");
    std::fs::create_dir_all(&scenes).map_err(internal)?;
    let staging = scenes.join(format!(
        ".upload-{}",
        hex::encode(Sha256::digest(&body))[..16].to_string()
    ));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(internal)?;
    let summary = match scene::extract(&body, &staging) {
        Ok(s) => s,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(bad(e));
        }
    };
    let target = state.cfg.scene_dir(&summary.content_sha256);
    if target.exists() {
        let _ = std::fs::remove_dir_all(&staging);
    } else {
        std::fs::rename(&staging, &target).map_err(internal)?;
    }
    Ok(Json(json!({
        "sceneId": summary.content_sha256,
        "floors": summary.floors,
        "accessPoints": summary.access_points,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SubmitRequest {
    scene_id: String,
    #[serde(default)]
    settings: Settings,
    /// ignore any saved result of identical inputs and compute again
    #[serde(default)]
    fresh: bool,
}

async fn submit(
    State(state): State<Shared>,
    Json(req): Json<SubmitRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !is_hex(&req.scene_id, 64) {
        return Err(bad("sceneId must be a 64-character lowercase hex hash"));
    }
    req.settings.validate().map_err(bad)?;
    let scene_dir = state.cfg.scene_dir(&req.scene_id);
    if !scene_dir.join("scene.xml").exists() {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "unknown sceneId; upload the scene first".into(),
        ));
    }
    let has_aps = std::fs::read(scene_dir.join("scene_config.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|c| c["accessPoints"].as_array().map(|a| !a.is_empty()))
        .unwrap_or(false);
    if !has_aps {
        return Err(bad("the scene has no access points"));
    }
    let model = maintenance::model_version(&state).await.map_err(internal)?;
    let id = hex::encode(Sha256::digest(
        format!(
            "{}|{}|{}",
            req.scene_id,
            req.settings.cache_fingerprint(),
            model
        )
        .as_bytes(),
    ))[..32]
        .to_string();

    // Cache hit: a finished result for the same scene, settings and model.
    if !req.fresh
        && disk_status(&state, &id)
            .await
            .is_some_and(|(p, _)| p == Phase::Done)
    {
        return Ok(Json(
            json!({ "id": id, "status": Phase::Done, "cached": true }),
        ));
    }
    {
        let jobs = state.jobs.lock().await;
        if let Some(job) = jobs.get(&id) {
            if matches!(job.phase, Phase::Queued | Phase::Running) {
                return Ok(Json(
                    json!({ "id": id, "status": job.phase, "cached": false }),
                ));
            }
        }
    }
    if jobs::queued_count(&state).await >= state.cfg.max_queued {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "the job queue is full; try again shortly".into(),
        ));
    }
    let job_dir = state.cfg.job_dir(&id);
    let _ = std::fs::remove_dir_all(&job_dir); // a previous failed attempt
    std::fs::create_dir_all(job_dir.join("out")).map_err(internal)?;
    let abs = |p: &std::path::Path| {
        std::fs::canonicalize(p)
            .map(|p| p.to_string_lossy().trim_start_matches(r"\\?\").to_string())
    };
    let job = req.settings.to_worker_job(
        &abs(&scene_dir).map_err(internal)?,
        &abs(&job_dir.join("out")).map_err(internal)?,
    );
    std::fs::write(
        job_dir.join("job.json"),
        serde_json::to_vec_pretty(&job).map_err(internal)?,
    )
    .map_err(internal)?;
    jobs::set(&state, &id, Phase::Queued, None).await;
    state.queue.send(id.clone()).map_err(internal)?;
    Ok(Json(
        json!({ "id": id, "status": Phase::Queued, "cached": false }),
    ))
}

/// Status from memory, else from the finished result on disk (survives restarts).
async fn disk_status(state: &Shared, id: &str) -> Option<(Phase, Option<String>)> {
    if let Some(job) = state.jobs.lock().await.get(id) {
        return Some((job.phase, job.error.clone()));
    }
    let text =
        std::fs::read_to_string(state.cfg.job_dir(id).join("out").join("result.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    match v["status"].as_str()? {
        "ok" => Some((Phase::Done, None)),
        _ => Some((Phase::Failed, v["error"].as_str().map(str::to_string))),
    }
}

async fn status(
    State(state): State<Shared>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !is_hex(&id, 32) {
        return Err(bad("invalid id"));
    }
    let (phase, error) = disk_status(&state, &id)
        .await
        .ok_or(ApiError(StatusCode::NOT_FOUND, "unknown simulation".into()))?;
    let mut body = json!({ "id": id, "status": phase, "error": error });
    if matches!(phase, Phase::Running | Phase::Queued) {
        // progress written by the worker while it runs
        if let Ok(text) =
            std::fs::read_to_string(state.cfg.job_dir(&id).join("out").join("progress.json"))
        {
            if let Ok(p) = serde_json::from_str::<serde_json::Value>(&text) {
                body["progress"] = p;
            }
        }
    }
    if phase == Phase::Done {
        let text = std::fs::read_to_string(state.cfg.job_dir(&id).join("out").join("result.json"))
            .map_err(internal)?;
        body["result"] = serde_json::from_str(&text).map_err(internal)?;
    }
    Ok(Json(body))
}

async fn map_file(
    State(state): State<Shared>,
    Path((id, file)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let safe = !file.is_empty()
        && file.ends_with(".json")
        && file
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        && !file.contains("..");
    if !is_hex(&id, 32) || !safe {
        return Err(bad("invalid id or file name"));
    }
    let path = state.cfg.job_dir(&id).join("out").join("maps").join(&file);
    let data =
        std::fs::read(path).map_err(|_| ApiError(StatusCode::NOT_FOUND, "map not found".into()))?;
    Ok(([(header::CONTENT_TYPE, "application/json")], data).into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OptimizeRequest {
    scene_id: String,
    settings: serde_json::Value,
    profile: serde_json::Value,
    candidates: serde_json::Value,
    #[serde(default)]
    fresh: bool,
}

async fn submit_optimization(
    State(state): State<Shared>,
    Json(req): Json<OptimizeRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !is_hex(&req.scene_id, 64) {
        return Err(bad("sceneId must be a 64-character lowercase hex hash"));
    }
    let worker = optimize::worker_settings(&req.settings).map_err(bad)?;
    optimize::validate_profile(&req.profile).map_err(bad)?;
    optimize::validate_candidates(&req.candidates).map_err(bad)?;
    let scene_dir = state.cfg.scene_dir(&req.scene_id);
    if !scene_dir.join("scene.xml").exists() {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "unknown sceneId; upload the scene first".into(),
        ));
    }
    let model = maintenance::model_version(&state).await.map_err(internal)?;
    let id = hex::encode(Sha256::digest(
        optimize::fingerprint(
            &req.scene_id,
            &worker,
            &req.profile,
            &req.candidates,
            &model,
        )
        .as_bytes(),
    ))[..32]
        .to_string();
    if !req.fresh
        && disk_status(&state, &id)
            .await
            .is_some_and(|(p, _)| p == Phase::Done)
    {
        return Ok(Json(
            json!({ "id": id, "status": Phase::Done, "cached": true }),
        ));
    }
    {
        let jobs = state.jobs.lock().await;
        if let Some(job) = jobs.get(&id) {
            if matches!(job.phase, Phase::Queued | Phase::Running) {
                return Ok(Json(
                    json!({ "id": id, "status": job.phase, "cached": false }),
                ));
            }
        }
    }
    if jobs::queued_count(&state).await >= state.cfg.max_queued {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "the job queue is full; try again shortly".into(),
        ));
    }
    let job_dir = state.cfg.job_dir(&id);
    let _ = std::fs::remove_dir_all(&job_dir);
    std::fs::create_dir_all(job_dir.join("out")).map_err(internal)?;
    let cache_dir = state.cfg.data_dir.join("cache");
    std::fs::create_dir_all(&cache_dir).map_err(internal)?;
    let abs = |p: &std::path::Path| {
        std::fs::canonicalize(p)
            .map(|p| p.to_string_lossy().trim_start_matches(r"\\?\").to_string())
    };
    let mut job = worker;
    job.insert("mode".into(), json!("optimize"));
    job.insert(
        "scene_dir".into(),
        json!(abs(&scene_dir).map_err(internal)?),
    );
    job.insert(
        "output_dir".into(),
        json!(abs(&job_dir.join("out")).map_err(internal)?),
    );
    job.insert(
        "cache_dir".into(),
        json!(abs(&cache_dir).map_err(internal)?),
    );
    job.insert("cache_max_mb".into(), json!(state.cfg.cache_max_mb));
    job.insert("refresh_cache".into(), json!(req.fresh));
    job.insert("profile".into(), req.profile.clone());
    job.insert("candidates".into(), req.candidates.clone());
    std::fs::write(
        job_dir.join("job.json"),
        serde_json::to_vec(&job).map_err(internal)?,
    )
    .map_err(internal)?;
    jobs::set(&state, &id, Phase::Queued, None).await;
    state.queue.send(id.clone()).map_err(internal)?;
    Ok(Json(
        json!({ "id": id, "status": Phase::Queued, "cached": false }),
    ))
}

/// Cellular (IBS/DAS) prediction of one carrier, run by the cellular worker.
/// Sold separately: needs the license feature "cellular".
async fn submit_cellular(
    State(state): State<Shared>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !crate::licensing::feature_allowed(&state, "cellular").await {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "The cellular module is not included in your license.".into(),
        ));
    }
    let req = cellular::parse(&body).map_err(bad)?;
    let scene_dir = state.cfg.scene_dir(&req.scene_id);
    if !scene_dir.join("scene.xml").exists() {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "unknown sceneId; upload the scene first".into(),
        ));
    }
    let model = maintenance::cellular_model_version(&state)
        .await
        .map_err(internal)?;
    let id = hex::encode(Sha256::digest(req.fingerprint(&model).as_bytes()))[..32].to_string();
    if !req.fresh
        && disk_status(&state, &id)
            .await
            .is_some_and(|(p, _)| p == Phase::Done)
    {
        return Ok(Json(
            json!({ "id": id, "status": Phase::Done, "cached": true }),
        ));
    }
    {
        let jobs = state.jobs.lock().await;
        if let Some(job) = jobs.get(&id) {
            if matches!(job.phase, Phase::Queued | Phase::Running) {
                return Ok(Json(
                    json!({ "id": id, "status": job.phase, "cached": false }),
                ));
            }
        }
    }
    if jobs::queued_count(&state).await >= state.cfg.max_queued {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "the job queue is full; try again shortly".into(),
        ));
    }
    let job_dir = state.cfg.job_dir(&id);
    let _ = std::fs::remove_dir_all(&job_dir);
    std::fs::create_dir_all(job_dir.join("out")).map_err(internal)?;
    let abs = |p: &std::path::Path| {
        std::fs::canonicalize(p)
            .map(|p| p.to_string_lossy().trim_start_matches(r"\\?\").to_string())
    };
    let job = req.worker_job(
        &abs(&scene_dir).map_err(internal)?,
        &abs(&job_dir.join("out")).map_err(internal)?,
    );
    std::fs::write(
        job_dir.join("job.json"),
        serde_json::to_vec_pretty(&job).map_err(internal)?,
    )
    .map_err(internal)?;
    jobs::set(&state, &id, Phase::Queued, None).await;
    state.queue.send(id.clone()).map_err(internal)?;
    Ok(Json(
        json!({ "id": id, "status": Phase::Queued, "cached": false }),
    ))
}

async fn evaluate_das_budget(
    State(state): State<Shared>,
    Json(input): Json<serde_json::Value>,
) -> Result<Response, ApiError> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;

    static BUDGETS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    if !crate::licensing::feature_allowed(&state, "cellular").await {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "The cellular module is not included in your license.".into(),
        ));
    }
    if input["network"]["sources"]
        .as_array()
        .is_none_or(|items| items.len() > 25_000)
        || input["network"]["cables"]
            .as_array()
            .is_none_or(|items| items.len() > 25_000)
        || (!input["carrier"].is_null()
            && input["carrier"]["freqMHz"]
                .as_f64()
                .is_none_or(|frequency| frequency <= 0.0))
    {
        return Err(bad("invalid or oversized DAS budget input"));
    }
    let bytes = serde_json::to_vec(&input).map_err(internal)?;
    let _permit = BUDGETS.try_acquire().map_err(|_| {
        ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "DAS budget service is busy".into(),
        )
    })?;
    let mut command = tokio::process::Command::new(&state.cfg.python);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .args(["-m", "cellular_worker", "--das-budget"])
        .current_dir(&state.cfg.worker_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(internal)?;
    let output = tokio::time::timeout(std::time::Duration::from_secs(15), async {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| internal("DAS worker input is unavailable"))?;
        stdin.write_all(&bytes).await.map_err(internal)?;
        drop(stdin);
        child.wait_with_output().await.map_err(internal)
    })
    .await
    .map_err(|_| internal("DAS budget timed out"))??;
    if !output.status.success() {
        return Err(bad("Could not calculate the DAS budget. Check the equipment catalogue and cable endpoints."));
    }
    Ok(([(header::CONTENT_TYPE, "application/json")], output.stdout).into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DasDesignRequest {
    action: String,
    scene_id: Option<String>,
    #[serde(default)]
    fresh: bool,
    design: serde_json::Value,
}

async fn submit_das_design(
    State(state): State<Shared>,
    Json(request): Json<DasDesignRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static NEXT_JOB: AtomicU64 = AtomicU64::new(0);
    static DAS_ADMISSION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    if !crate::licensing::feature_allowed(&state, "cellular").await {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "The cellular module is not included in your license.".into(),
        ));
    }
    let needs_scene = match request.action.as_str() {
        "preview" => false,
        "compare" | "predict" => true,
        _ => return Err(bad("unknown DAS design action")),
    };
    let network = &request.design["network"];
    if network["sources"]
        .as_array()
        .is_none_or(|items| items.len() > 25_000)
        || network["cables"]
            .as_array()
            .is_none_or(|items| items.len() > 25_000)
        || (request.action != "predict" && !request.design["floorId"].is_string())
        || !request.design["profile"]["carrier"]["id"].is_string()
        || request.design["layout"]["mounts"]
            .as_array()
            .is_some_and(|items| items.len() > 512)
        || request.design["layout"]["equipmentMounts"]
            .as_array()
            .is_some_and(|items| items.len() > 512)
        || request.design["layout"]["trialBudget"]
            .as_u64()
            .is_some_and(|limit| limit > 512)
    {
        return Err(bad("invalid or oversized DAS design input"));
    }
    crate::cellular::rf_signal_network_ok(&request.design).map_err(bad)?;
    let abs = |path: &std::path::Path| {
        std::fs::canonicalize(path)
            .map(|p| p.to_string_lossy().trim_start_matches(r"\\?\").to_string())
    };
    let scene = if needs_scene {
        let scene_id = request
            .scene_id
            .as_deref()
            .filter(|id| is_hex(id, 64))
            .ok_or_else(|| bad("invalid sceneId"))?;
        let directory = state.cfg.scene_dir(scene_id);
        if !directory.join("scene.xml").exists() {
            return Err(ApiError(
                StatusCode::NOT_FOUND,
                "unknown sceneId; upload the scene first".into(),
            ));
        }
        Some(abs(&directory).map_err(internal)?)
    } else {
        None
    };
    let counter = NEXT_JOB.fetch_add(1, Ordering::Relaxed);
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(internal)?
        .as_nanos();
    let key = if request.action == "predict" && !request.fresh {
        let model = maintenance::cellular_model_version(&state)
            .await
            .map_err(internal)?;
        serde_json::to_string(&json!([
            "das-predict",
            model,
            request.scene_id,
            request.design
        ]))
        .map_err(internal)?
    } else {
        format!("das:{timestamp}:{counter}")
    };
    let id = hex::encode(Sha256::digest(key.as_bytes()))[..32].to_string();
    let _admission = DAS_ADMISSION.lock().await;
    if let Some((phase, _)) = disk_status(&state, &id).await {
        if matches!(phase, Phase::Done | Phase::Queued | Phase::Running) {
            return Ok(Json(
                json!({ "id": id, "status": phase, "cached": phase == Phase::Done }),
            ));
        }
    }
    if jobs::queued_count(&state).await >= state.cfg.max_queued {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "the job queue is full; try again shortly".into(),
        ));
    }
    let job_dir = state.cfg.job_dir(&id);
    let output = job_dir.join("out");
    std::fs::create_dir_all(&output).map_err(internal)?;
    let job = json!({ "mode": "das_design", "action": request.action, "design": request.design,
                      "output_dir": abs(&output).map_err(internal)?, "scene_dir": scene });
    std::fs::write(
        job_dir.join("job.json"),
        serde_json::to_vec(&job).map_err(internal)?,
    )
    .map_err(internal)?;
    jobs::set(&state, &id, Phase::Queued, None).await;
    state.queue.send(id.clone()).map_err(internal)?;
    Ok(Json(json!({ "id": id, "status": Phase::Queued })))
}

async fn cancel_job(
    State(state): State<Shared>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !is_hex(&id, 32) {
        return Err(bad("invalid id"));
    }
    if jobs::cancel(&state, &id).await {
        Ok(Json(json!({ "id": id, "status": "cancelling" })))
    } else {
        Err(ApiError(
            StatusCode::CONFLICT,
            "the job is not queued or running".into(),
        ))
    }
}

/// Removes a finished (or failed) job's files, e.g. the result a new run replaced.
async fn delete_job(
    State(state): State<Shared>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !is_hex(&id, 32) {
        return Err(bad("invalid id"));
    }
    if state
        .jobs
        .lock()
        .await
        .get(&id)
        .is_some_and(|j| matches!(j.phase, Phase::Queued | Phase::Running))
    {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "the job is still queued or running".into(),
        ));
    }
    state.jobs.lock().await.remove(&id);
    Ok(Json(
        json!({ "id": id, "deleted": maintenance::delete_job(&state.cfg, &id) }),
    ))
}

/// The version of the simulation model a new run would use; a saved result made
/// with another version is out of date.
async fn model_version(State(state): State<Shared>) -> Result<Json<serde_json::Value>, ApiError> {
    let v = maintenance::model_version(&state).await.map_err(internal)?;
    Ok(Json(json!({ "modelVersion": v })))
}

/// Prediction capabilities (contracts/prediction/capabilities.schema.json).
async fn capabilities(State(state): State<Shared>) -> Result<Json<serde_json::Value>, ApiError> {
    let v = maintenance::capabilities(&state).await.map_err(internal)?;
    Ok(Json(v))
}

async fn cache_info(State(state): State<Shared>) -> Json<serde_json::Value> {
    let (bytes, files) = maintenance::cache_info(&state.cfg);
    Json(json!({ "bytes": bytes, "files": files, "limitMb": state.cfg.cache_max_mb }))
}

async fn cache_clear(State(state): State<Shared>) -> Result<Json<serde_json::Value>, ApiError> {
    if state
        .jobs
        .lock()
        .await
        .values()
        .any(|j| matches!(j.phase, Phase::Queued | Phase::Running))
    {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "wait for the running job to finish".into(),
        ));
    }
    Ok(Json(
        json!({ "freedBytes": maintenance::clear_cache(&state.cfg) }),
    ))
}

/// Wi-Fi capacity (the capacity-core crate, run natively): the same requests the
/// planner sends to its WebAssembly copy of the engine, for runs too large for a
/// browser (many floors, thousands of users, thousands of Monte Carlo runs).
async fn capacity(body: Bytes) -> Result<Response, ApiError> {
    let out = tokio::task::spawn_blocking(move || capacity_request(&body))
        .await
        .map_err(internal)?
        .map_err(bad)?;
    Ok(([(header::CONTENT_TYPE, "application/json")], out).into_response())
}

fn capacity_request(body: &[u8]) -> Result<Vec<u8>, String> {
    let req: serde_json::Value =
        serde_json::from_slice(body).map_err(|e| format!("bad JSON: {e}"))?;
    match req.get("op").and_then(|v| v.as_str()) {
        Some(
            "plan" | "sensitivity" | "monteCarlo" | "loadTest" | "loadTestHeatmap" | "links"
            | "meta",
        ) => {}
        Some(op) => return Err(format!("unsupported capacity op: {op}")),
        None => return Err("missing op".into()),
    }
    if req.get("cells").and_then(|v| v.as_str()).is_some() {
        return Err("send the prediction cells themselves; the service keeps no cache".into());
    }
    let out = capacity_core::handle(&req);
    if let Some(e) = out.get("error").and_then(|v| v.as_str()) {
        return Err(e.to_string());
    }
    serde_json::to_vec(&out).map_err(|e| e.to_string())
}

#[cfg(test)]
mod capacity_tests {
    use super::capacity_request;
    use serde_json::{json, Value};

    #[test]
    fn runs_the_capacity_engine_natively() {
        let plan = json!({
            "floors": [{ "id": "f1", "name": "L1" }],
            "rooms": [{ "id": "r", "floorId": "f1", "name": "Office", "shape": "rectangle", "x": 0, "z": 0, "width": 20, "depth": 10 }],
            "sources": [{ "id": "a1", "kind": "wifi", "name": "AP-1", "floorId": "f1", "x": 10, "z": 5 }],
        });
        let settings =
            json!({ "totalPeople": 40, "monteCarlo": { "iterations": 20, "maxIterations": 20 } });
        let det: Value = serde_json::from_slice(
            &capacity_request(
                &serde_json::to_vec(&json!({ "op": "plan", "plan": plan, "settings": settings }))
                    .unwrap(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(det["summary"]["totalUsers"], json!(40.0));
        let mc: Value = serde_json::from_slice(
            &capacity_request(
                &serde_json::to_vec(
                    &json!({ "op": "monteCarlo", "plan": plan, "settings": settings }),
                )
                .unwrap(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(mc["iterations"], json!(20));
        assert_eq!(
            mc["samples"]["median"]["users"].as_array().unwrap().len(),
            40
        );
        let lt_settings = json!({ "totalPeople": 40, "loadTest": { "startUsers": 20, "maxUsers": 200, "stepUsers": 60, "runsPerStep": 10 } });
        let lt: Value = serde_json::from_slice(
            &capacity_request(
                &serde_json::to_vec(
                    &json!({ "op": "loadTest", "plan": plan, "settings": lt_settings }),
                )
                .unwrap(),
            )
            .unwrap(),
        )
        .unwrap();
        assert!(lt["steps"].as_array().is_some_and(|s| !s.is_empty()));
        assert!(lt["result"]["testedUpToUsers"].as_u64().is_some());
    }

    #[test]
    fn refuses_what_only_makes_sense_in_the_browser() {
        assert!(capacity_request(br#"{"op":"setCells","cells":{}}"#).is_err());
        assert!(capacity_request(br#"{"op":"plan","plan":{},"cells":"cached"}"#).is_err());
        assert!(capacity_request(b"not json").is_err());
    }
}

/// The cellular RF engine (the rf-core crate, run natively): the same requests
/// the planner sends to its WebAssembly copy (src/infra/cellular/rfEngine.js).
async fn cellular_rf(State(state): State<Shared>, body: Bytes) -> Result<Response, ApiError> {
    if !crate::licensing::feature_allowed(&state, "cellular").await {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "The cellular module is not included in your license.".into(),
        ));
    }
    let out = tokio::task::spawn_blocking(move || cellular_rf_request(&body))
        .await
        .map_err(internal)?
        .map_err(bad)?;
    Ok(([(header::CONTENT_TYPE, "application/json")], out).into_response())
}

fn cellular_rf_request(body: &[u8]) -> Result<Vec<u8>, String> {
    let req: serde_json::Value =
        serde_json::from_slice(body).map_err(|e| format!("bad JSON: {e}"))?;
    match req.get("op").and_then(|v| v.as_str()) {
        Some("signalFlow" | "antennaFeeds" | "eirpOptimize" | "meta") => {}
        Some(op) => return Err(format!("unsupported RF engine op: {op}")),
        None => return Err("missing op".into()),
    }
    let network = req.get("contract").or_else(|| req.get("network"));
    let too_many = |key: &str| {
        network
            .and_then(|n| n.get(key))
            .and_then(|v| v.as_array())
            .is_some_and(|a| a.len() > 25_000)
    };
    if too_many("components") || too_many("cables") || too_many("sources") {
        return Err("the RF network is too large".into());
    }
    let out = rf_core::handle(&req);
    if let Some(e) = out.get("error").and_then(|v| v.as_str()) {
        if out.get("feeds").is_none() {
            return Err(e.to_string());
        }
    }
    serde_json::to_vec(&out).map_err(|e| e.to_string())
}

#[cfg(test)]
mod cellular_rf_tests {
    use super::cellular_rf_request;
    use serde_json::{json, Value};

    fn call(req: Value) -> Value {
        serde_json::from_slice(&cellular_rf_request(&serde_json::to_vec(&req).unwrap()).unwrap()).unwrap()
    }

    #[test]
    fn runs_the_rf_engine_natively() {
        // a 43 dBm signal over 20 m of 25 dB/100 m cable and two 0.5 dB connectors to a 4 dBi antenna
        let contract = json!({
            "carriers": [{ "id": "c1", "dlFreqMHz": 1842.5 }],
            "sources": [{ "signalId": "s1", "carrierId": "c1", "btsId": "b", "portId": "p1", "allocatedPowerDbm": 43, "status": "ok" }],
            "components": [
                { "id": "b", "type": "bts", "ports": [{ "id": "p1", "direction": "out", "enabled": true }] },
                { "id": "a", "type": "antenna", "ports": [{ "id": "ant", "direction": "in", "enabled": true }], "gainDbi": { "c1": 4 } }
            ],
            "cables": [{ "id": "k", "from": { "componentId": "b", "portId": "p1" }, "to": { "componentId": "a", "portId": "ant" },
                        "lengthM": 20, "lossDbPer100m": 25, "connectors": 2, "connectorLossDb": 0.5 }]
        });
        let flow = call(json!({ "op": "signalFlow", "contract": contract }));
        let e = &flow["antennas"]["a"]["ports"]["ant"][0];
        assert!((e["inputDbm"].as_f64().unwrap() - 37.0).abs() < 1e-9);
        assert!((e["eirpDbm"].as_f64().unwrap() - 41.0).abs() < 1e-9);
        let feeds = call(json!({ "op": "antennaFeeds", "contract": contract, "carrierId": "c1" }));
        assert!((feeds["feeds"]["a"]["powerDbm"].as_f64().unwrap() - 37.0).abs() < 1e-9);
        // 41 dBm EIRP against 30-35: nothing to change it with, so it stays out of range
        let opt = call(json!({ "op": "eirpOptimize", "network": contract, "carrierIds": ["c1"],
                               "antennas": [{ "id": "a", "inScope": true }], "limits": { "c1": { "min": 30, "max": 35 } }, "candidates": [] }));
        assert_eq!(opt["status"], json!("done"));
        assert_eq!(opt["unmet"][0]["gapDb"], json!(6.0));
    }

    #[test]
    fn refuses_unknown_requests() {
        assert!(cellular_rf_request(br#"{"op":"nope"}"#).is_err());
        assert!(cellular_rf_request(br#"{}"#).is_err());
        assert!(cellular_rf_request(b"not json").is_err());
        assert!(cellular_rf_request(br#"{"op":"signalFlow"}"#).is_err());
    }
}

/// Removes results no project refers to (e.g. after a project was deleted). Runs
/// that finished in the last two minutes are kept: they may not be saved to
/// their project yet. Queued and running jobs are never touched.
async fn cleanup(State(state): State<Shared>) -> Result<Json<serde_json::Value>, ApiError> {
    let mut keep = maintenance::referenced_job_ids(&state.cfg.projects_file).map_err(|e| {
        ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("cleanup skipped: {e}"),
        )
    })?;
    keep.extend(
        state
            .jobs
            .lock()
            .await
            .iter()
            .filter(|(_, j)| matches!(j.phase, Phase::Queued | Phase::Running))
            .map(|(id, _)| id.clone()),
    );
    let removed =
        maintenance::cleanup_orphans(&state.cfg, &keep, std::time::Duration::from_secs(120));
    Ok(Json(json!({ "removed": removed })))
}
