//! Rust Wi-Fi engineering primitives.
//!
//! The first migrated primitive is the deterministic Ethernet/PoE link check.
//! Its JSON contract mirrors `src/infra/wifi/ethernet.js`; routing and topology
//! will be migrated behind the same service boundary in later parity-checked
//! steps.
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::BinaryHeap;
use std::sync::{Arc, Mutex, OnceLock};

const COPPER_TEMP_COEFFICIENT: f64 = 0.00393;

#[derive(Debug, Deserialize)]
pub struct EthernetRequest {
    pub channel_m: f64,
    pub resistance_per_100m: f64,
    pub pairs: f64,
    pub temp_c: Option<f64>,
    pub pd_power_w: f64,
    pub pse_voltage_v: f64,
    pub pd_min_voltage_v: f64,
    pub pse_power_w: f64,
}

#[derive(Debug, Serialize)]
pub struct EthernetResult {
    pub loop_ohm: f64,
    pub ok: bool,
    pub reason: String,
    pub current_a: Option<f64>,
    pub pd_voltage_v: Option<f64>,
    pub cable_loss_w: Option<f64>,
    pub pse_power_needed_w: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct SwitchPackRequest { pub items:Vec<SwitchLoad>, pub poe_ports:usize, pub poe_budget_w:f64, pub poe_budget_redundant_w:Option<f64>, pub poe_margin:f64, pub n_plus_one:bool, pub max_port_power_w:f64 }
#[derive(Debug, Deserialize, Clone)]
pub struct SwitchLoad { pub watts:f64, pub port_power_w:f64 }
#[derive(Debug, Serialize)]
pub struct SwitchPackResult { pub switches:Vec<SwitchBin>, pub feasible:bool, pub reason:Option<String>, pub allocated_w:f64 }
#[derive(Debug, Serialize)]
pub struct SwitchBin { pub ports:usize, pub watts:f64 }

#[derive(Debug,Deserialize)]
pub struct RackCheckRequest { pub rack_units:Option<f64>, pub rack_spare_fraction:f64, pub switches:usize, pub switch_units:f64, pub patch_panels:usize, pub fibre_panels:usize, pub managers:usize, pub switch_base_w:f64, pub poe_allocated_w:f64, pub room_power_w:Option<f64>, pub room_cooling_w:Option<f64>, pub access_gbps:f64, pub uplinks_per_switch:usize, pub uplink_gbps:f64, pub max_oversubscription:f64 }
#[derive(Debug,Serialize)]
pub struct RackCheckResult { pub units_used:f64,pub units_total:f64,pub units_usable:f64,pub power_w:f64,pub heat_w:f64,pub heat_btu_hr:f64,pub oversubscription:Option<f64>,pub issues:Vec<String>,pub warnings:Vec<String> }

pub fn check_rack(req:&RackCheckRequest)->Result<RackCheckResult,String>{
    let vals=[req.rack_spare_fraction,req.switch_units,req.switch_base_w,req.poe_allocated_w,req.access_gbps,req.uplink_gbps,req.max_oversubscription];
    if vals.iter().any(|v|!v.is_finite())||!(0.0..1.0).contains(&req.rack_spare_fraction)||req.switch_units<0.0||req.switch_base_w<0.0||req.poe_allocated_w<0.0||req.uplink_gbps<0.0{return Err("rack and network design values are invalid".into());}
    let total=req.rack_units.filter(|v|v.is_finite()&&*v>0.0).unwrap_or(42.0);let usable=(total*(1.0-req.rack_spare_fraction)).floor();
    let used=req.switches as f64*req.switch_units+req.patch_panels as f64+req.fibre_panels as f64+req.managers as f64;
    let base=req.switches as f64*req.switch_base_w;let power=base+req.poe_allocated_w;let heat=base+0.15*req.poe_allocated_w;
    let mut issues=Vec::new();let mut warnings=Vec::new();
    if used>usable{issues.push(format!("needs {:.0} U but only {:.0} U of {:.0} U is usable ({}% kept spare)",used,usable,total,(req.rack_spare_fraction*100.0).round()));}
    if let Some(max)=req.room_power_w.filter(|v|v.is_finite()){if power>max{issues.push(format!("draws up to {:.0} W but the room supplies {:.0} W",power.round(),max));}}
    if let Some(max)=req.room_cooling_w.filter(|v|v.is_finite()){if heat>max{issues.push(format!("gives off {:.0} W of heat but the cooling is {:.0} W",heat.round(),max));}}
    let over=if req.switches>0&&req.uplinks_per_switch>0&&req.uplink_gbps>0.0{let capacity=req.switches as f64*req.uplinks_per_switch as f64*req.uplink_gbps;let ratio=req.access_gbps/capacity;if ratio>req.max_oversubscription{warnings.push(format!("access-to-uplink oversubscription {:.1}:1 exceeds {:.1}:1",ratio,req.max_oversubscription));}Some(ratio)}else{None};
    Ok(RackCheckResult{units_used:used,units_total:total,units_usable:usable,power_w:power.round(),heat_w:heat.round(),heat_btu_hr:(heat*3.412).round(),oversubscription:over,issues,warnings})
}

pub fn pack_switches(req:&SwitchPackRequest)->Result<SwitchPackResult,String>{
    if req.poe_ports==0||!req.poe_budget_w.is_finite()||req.poe_budget_w<0.0||!req.poe_margin.is_finite()||!(0.0..1.0).contains(&req.poe_margin){return Err("switch ports, PoE budget and margin are invalid".into());}
    if req.items.iter().any(|i|!i.watts.is_finite()||i.watts<0.0||!i.port_power_w.is_finite()||i.port_power_w<0.0){return Err("AP PoE loads must be finite and non-negative".into());}
    let base=if req.n_plus_one{req.poe_budget_redundant_w.unwrap_or(req.poe_budget_w*0.5)}else{req.poe_budget_w}; let budget=base*(1.0-req.poe_margin);
    let mut loads=req.items.clone();loads.sort_by(|a,b|b.watts.total_cmp(&a.watts));let mut bins:Vec<SwitchBin>=Vec::new();
    for item in loads {
        if item.port_power_w>req.max_port_power_w{return Ok(SwitchPackResult{switches:bins,feasible:false,reason:Some(format!("AP requires {:.1} W per port; switch supports {:.1} W",item.port_power_w,req.max_port_power_w)),allocated_w:0.0});}
        if item.watts>budget{return Ok(SwitchPackResult{switches:bins,feasible:false,reason:Some("one AP exceeds the usable switch PoE budget".into()),allocated_w:0.0});}
        let candidate=bins.iter().position(|b|b.ports<req.poe_ports&&b.watts+item.watts<=budget+1e-9);
        if let Some(i)=candidate{bins[i].ports+=1;bins[i].watts+=item.watts}else{bins.push(SwitchBin{ports:1,watts:item.watts});}
    }
    let allocated_w=bins.iter().map(|b|b.watts).sum();Ok(SwitchPackResult{switches:bins,feasible:true,reason:None,allocated_w})
}

#[derive(Debug, Deserialize)]
pub struct LinkLengthRequest {
    pub centreline_m: f64,
    pub ap_loop_m: f64,
    pub rack_loop_m: f64,
    pub slack_fraction: f64,
    pub patch_cord_m: f64,
    pub estimated: bool,
    pub extra_m: Option<f64>,
    pub installed_length_m: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct LinkLengthResult {
    pub permanent_link_m: f64,
    pub calculated_m: f64,
    pub channel_m: f64,
    pub extra_m: f64,
    pub fixed_m: f64,
    pub slack_m: f64,
    pub basis: String,
}

#[derive(Debug, Deserialize)]
pub struct RouteMetricsRequest {
    pub points: Vec<RoutePoint>,
}

#[derive(Debug, Deserialize)]
pub struct RoutePoint { pub x: f64, pub y: f64, pub z: f64 }

#[derive(Debug, Serialize)]
pub struct RouteMetricsResult { pub centreline_m: f64, pub horizontal_m: f64, pub bends: u32 }

#[derive(Debug, Deserialize, Clone)]
pub struct GridRouteRequest {
    pub nx: usize, pub nz: usize, pub cell_m: f64,
    #[serde(default)] pub min_x: f64, #[serde(default)] pub min_z: f64,
    pub allowed: Vec<bool>,
    pub cross_right: Vec<u8>, pub cross_down: Vec<u8>,
    pub tray_right: Vec<u8>, pub tray_down: Vec<u8>,
    #[serde(default)] pub used_right: Vec<u8>, #[serde(default)] pub used_down: Vec<u8>,
    pub start: usize, pub target: usize,
    #[serde(default)] pub source_x: Option<f64>, #[serde(default)] pub source_z: Option<f64>,
    #[serde(default)] pub target_x: Option<f64>, #[serde(default)] pub target_z: Option<f64>,
    pub cross_penalty_m: Option<f64>, pub permit_penalty_m: Option<f64>,
    pub tray_factor: Option<f64>, pub turn_penalty_m: Option<f64>,
    pub used_factor: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct GridRouteBatchRequest { #[serde(default)] pub grid: Option<GridRouteRequest>, #[serde(default)] pub grid_id: Option<String>, #[serde(default)] pub costs: Option<RouteCosts>, pub pairs: Vec<GridRoutePair> }
#[derive(Debug, Deserialize)]
pub struct GridRoutePair { pub source: Point2, pub target: Point2 }
#[derive(Debug, Serialize)]
pub struct GridRouteBatchResult { pub routes: Vec<Option<GridRouteResult>> }
#[derive(Debug, Deserialize)]
pub struct GridRouteSharedRequest { #[serde(default)] pub grid: Option<GridRouteRequest>, #[serde(default)] pub grid_id: Option<String>, #[serde(default)] pub costs: Option<RouteCosts>, pub routes: Vec<GridSharedRoute>, pub used_factor: f64, pub max_detour_fraction: f64 }
#[derive(Debug, Deserialize)]
pub struct GridSharedRoute { pub source: Point2, pub target: Point2, #[serde(default)] pub fixed_edges: Vec<String> }
#[derive(Debug, Serialize)]
pub struct GridRouteSharedResult { pub routes: Vec<Option<GridRouteResult>> }
#[derive(Debug, Deserialize)]
pub struct RackAssignRequest { pub racks: Vec<RackCapacity>, pub aps: Vec<RackAssignmentAp> }
#[derive(Debug, Deserialize)]
pub struct RackCapacity { pub id: String, pub max_aps: Option<usize> }
#[derive(Debug, Deserialize)]
pub struct RackAssignmentAp { pub id: String, pub label: String, pub candidates: Vec<RackCandidate> }
#[derive(Debug, Deserialize, Clone)]
pub struct RackCandidate { pub rack_id: String, pub riser_id: Option<String>, pub permanent_link_m: f64 }
#[derive(Debug, Serialize)]
pub struct RackAssignResult { pub assignments: Vec<RackAssignment> }
#[derive(Debug, Serialize)]
pub struct RackAssignment { pub ap_id: String, pub rack_id: Option<String>, pub riser_id: Option<String> }
#[derive(Debug, Deserialize)]
pub struct ConnectionRankRequest { pub candidates: Vec<ConnectionCandidate>, #[serde(default)] pub max_permanent_link_m: Option<f64> }
#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct ConnectionCandidate {
    pub rack_id: String, pub rack_name: String, pub floor_id: Option<String>, pub same_floor: bool,
    pub routed: bool, pub usable: bool, pub permanent_link_m: Option<f64>, pub reasons: Vec<String>,
    #[serde(default)] pub capacity_used: usize, #[serde(default)] pub capacity_limit: Option<usize>,
    #[serde(default)] pub check_errors: Vec<String>,
}
#[derive(Debug, Serialize)]
pub struct ConnectionRankResult { pub candidates: Vec<ConnectionCandidate> }
#[derive(Debug, Deserialize)]
pub struct AutoSwitchRequest { pub items: Vec<SwitchLoad>, pub switches: Vec<AutoSwitchModel>, pub poe_margin: f64, pub n_plus_one: bool }
#[derive(Debug, Deserialize)]
pub struct AutoSwitchModel { pub id: String, pub poe_ports: usize, pub poe_budget_w: f64, pub poe_budget_redundant_w: Option<f64>, pub max_port_power_w: f64 }
#[derive(Debug, Serialize)]
pub struct AutoSwitchResult { pub switch_part_id: Option<String>, pub bins: Vec<SwitchBin>, pub usable_budget_w: f64 }
#[derive(Debug, Deserialize)]
pub struct UplinkSelectRequest { pub groups: Vec<UplinkGroup> }
#[derive(Debug, Deserialize)]
pub struct UplinkGroup { pub from_rack_id: String, pub candidates: Vec<UplinkCandidate> }
#[derive(Debug, Deserialize)]
pub struct UplinkCandidate { pub to_rack_id: String, pub riser_id: Option<String>, pub horizontal_m: f64, pub vertical_m: f64 }
#[derive(Debug, Serialize)]
pub struct UplinkSelectResult { pub choices: Vec<UplinkChoice> }
#[derive(Debug, Serialize)]
pub struct UplinkChoice { pub from_rack_id: String, pub to_rack_id: Option<String>, pub riser_id: Option<String>, pub horizontal_m: f64, pub vertical_m: f64 }

#[derive(Debug, Serialize)]
pub struct GridRouteResult { pub cells: Vec<usize>, pub edges: Vec<String>, pub horizontal_m: f64, pub snap_m: f64, pub crossings: u32, pub permitted_crossings: u32, pub penetrations: u32, pub on_tray_m: f64, pub crossing_points: Vec<CrossingPoint> }
#[derive(Debug, Serialize)]
pub struct CrossingPoint { pub x: f64, pub z: f64, pub kind: String }

#[derive(Debug, Deserialize)]
pub struct FloorGridRequest {
    pub bounds: GridBounds, pub cell_m: f64,
    #[serde(default)] pub footprint: Vec<Vec<Point2>>,
    #[serde(default)] pub walls: Vec<WallSegment>,
    #[serde(default)] pub trays: Vec<TraySegment>,
    #[serde(default)] pub no_go: Vec<Vec<Point2>>,
}
#[derive(Debug, Deserialize)]
pub struct GridBounds { pub min_x:f64, pub max_x:f64, pub min_z:f64, pub max_z:f64 }
#[derive(Debug, Deserialize, Clone, Copy)]
pub struct Point2 { pub x:f64, pub z:f64 }
#[derive(Debug, Deserialize)]
pub struct WallSegment { pub a:Point2, pub b:Point2, pub policy:Option<String> }
#[derive(Debug, Deserialize)]
pub struct TraySegment { pub a:Point2, pub b:Point2, pub kind:Option<String> }
#[derive(Debug, Serialize)]
pub struct FloorGridResult { pub nx:usize, pub nz:usize, pub cell_m:f64, pub min_x:f64, pub min_z:f64, pub allowed:Vec<bool>, pub cross_right:Vec<u8>, pub cross_down:Vec<u8>, pub tray_right:Vec<u8>, pub tray_down:Vec<u8>,
    /// Content id of this grid, kept by the service (see `register_grid`): routing requests send the id and the
    /// costs instead of the whole grid (about 1 MB on a large floor) on every recalculation.
    #[serde(skip_serializing_if = "String::is_empty")] pub grid_id:String }

// ---- grids kept between requests ---------------------------------------------------------------
// A floor's routing grid changes only with its geometry. The service keeps the most recent ones by content id, so
// a rack or AP move sends a few hundred bytes. An id the service no longer has (restart, evicted) is answered with
// UNKNOWN_GRID and the client registers the grid again.
pub const UNKNOWN_GRID: &str = "unknown routing grid";
const GRID_STORE_SIZE: usize = 32;
static GRID_STORE: OnceLock<Mutex<Vec<(String, Arc<FloorGridResult>)>>> = OnceLock::new();
fn grid_store() -> &'static Mutex<Vec<(String, Arc<FloorGridResult>)>> { GRID_STORE.get_or_init(|| Mutex::new(Vec::new())) }

/// Stores the grid under a content id (SHA-256 of its dimensions and arrays) and sets `grid_id`.
pub fn register_grid(grid: &mut FloorGridResult) {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(format!("{}|{}|{}|{}|{}", grid.nx, grid.nz, grid.cell_m, grid.min_x, grid.min_z).as_bytes());
    h.update(grid.allowed.iter().map(|&a| a as u8).collect::<Vec<u8>>());
    for part in [&grid.cross_right, &grid.cross_down, &grid.tray_right, &grid.tray_down] { h.update(part); }
    let id = hex::encode(&h.finalize()[..16]);
    grid.grid_id = id.clone();
    let mut store = grid_store().lock().unwrap_or_else(|e| e.into_inner());
    store.retain(|(k, _)| k != &id);
    store.push((id, Arc::new(FloorGridResult { grid_id: String::new(), nx: grid.nx, nz: grid.nz, cell_m: grid.cell_m, min_x: grid.min_x, min_z: grid.min_z,
        allowed: grid.allowed.clone(), cross_right: grid.cross_right.clone(), cross_down: grid.cross_down.clone(),
        tray_right: grid.tray_right.clone(), tray_down: grid.tray_down.clone() })));
    if store.len() > GRID_STORE_SIZE { store.remove(0); }
}

/// Routing costs sent with a stored grid's id.
#[derive(Debug, Deserialize, Clone, Default)]
pub struct RouteCosts { pub cross_penalty_m: Option<f64>, pub permit_penalty_m: Option<f64>, pub tray_factor: Option<f64>, pub turn_penalty_m: Option<f64> }

/// The grid of a request: the one sent in full, else the stored one of `grid_id` with the given costs.
fn resolve_grid(grid: &Option<GridRouteRequest>, grid_id: &Option<String>, costs: &Option<RouteCosts>) -> Result<GridRouteRequest, String> {
    if let Some(grid) = grid { return Ok(grid.clone()); }
    let id = grid_id.as_deref().ok_or("send the routing grid or its grid_id")?;
    let stored = {
        let mut store = grid_store().lock().unwrap_or_else(|e| e.into_inner());
        let at = store.iter().position(|(k, _)| k == id).ok_or_else(|| format!("{UNKNOWN_GRID}: {id}"))?;
        let entry = store.remove(at); let g = entry.1.clone(); store.push(entry); g // most recently used last
    };
    let c = costs.clone().unwrap_or_default();
    Ok(GridRouteRequest { nx: stored.nx, nz: stored.nz, cell_m: stored.cell_m, min_x: stored.min_x, min_z: stored.min_z,
        allowed: stored.allowed.clone(), cross_right: stored.cross_right.clone(), cross_down: stored.cross_down.clone(),
        tray_right: stored.tray_right.clone(), tray_down: stored.tray_down.clone(), used_right: vec![], used_down: vec![],
        start: 0, target: 0, source_x: None, source_z: None, target_x: None, target_z: None,
        cross_penalty_m: c.cross_penalty_m, permit_penalty_m: c.permit_penalty_m, tray_factor: c.tray_factor, turn_penalty_m: c.turn_penalty_m, used_factor: None })
}

fn inside_polygon(x:f64,z:f64,poly:&[Point2])->bool {
    if poly.len()<3 { return false; }
    let mut inside=false; let mut j=poly.len()-1;
    for i in 0..poly.len() { let a=poly[i]; let b=poly[j]; if ((a.z>z)!=(b.z>z)) && x < (b.x-a.x)*(z-a.z)/(b.z-a.z)+a.x { inside=!inside; } j=i; }
    inside
}
fn cross2(ax:f64,az:f64,bx:f64,bz:f64)->f64 { ax*bz-az*bx }
fn segments_meet(a:Point2,b:Point2,c:Point2,d:Point2)->bool {
    let d1=cross2(b.x-a.x,b.z-a.z,c.x-a.x,c.z-a.z); let d2=cross2(b.x-a.x,b.z-a.z,d.x-a.x,d.z-a.z);
    let d3=cross2(d.x-c.x,d.z-c.z,a.x-c.x,a.z-c.z); let d4=cross2(d.x-c.x,d.z-c.z,b.x-c.x,b.z-c.z);
    if d1.abs()<1e-9 && d2.abs()<1e-9 && d3.abs()<1e-9 && d4.abs()<1e-9 { return false; }
    if !(d1*d2<=1e-9 && d3*d4<=1e-9) { return false; }
    let denom=cross2(b.x-a.x,b.z-a.z,d.x-c.x,d.z-c.z); if denom.abs()<1e-9 { return false; }
    let t=cross2(c.x-a.x,c.z-a.z,d.x-c.x,d.z-c.z)/denom; t<1.0-1e-9
}
fn merge_cross(old:u8,code:u8)->u8 { if old==0 {code} else if old==3||code==3 {3} else if old==1||code==1 {1} else if old==4&&code==4 {4} else {2} }
fn point_segment_distance(p:Point2,a:Point2,b:Point2)->f64 { let dx=b.x-a.x; let dz=b.z-a.z; let l=dx*dx+dz*dz; let t=if l==0.0 {0.0} else {(((p.x-a.x)*dx+(p.z-a.z)*dz)/l).clamp(0.0,1.0)}; (p.x-a.x-dx*t).hypot(p.z-a.z-dz*t) }

pub fn build_floor_grid(req:&FloorGridRequest)->Result<FloorGridResult,String> {
    if !req.cell_m.is_finite()||req.cell_m<=0.0||req.bounds.max_x<=req.bounds.min_x||req.bounds.max_z<=req.bounds.min_z {return Err("floor bounds and cell size must be valid".into());}
    let nx=((req.bounds.max_x-req.bounds.min_x)/req.cell_m).ceil().max(1.0) as usize; let nz=((req.bounds.max_z-req.bounds.min_z)/req.cell_m).ceil().max(1.0) as usize;
    let n=nx.checked_mul(nz).filter(|n|*n<=2_000_000).ok_or("routing grid too large; increase cell size")?;
    let center=|ix:usize,iz:usize| Point2{x:req.bounds.min_x+(ix as f64+0.5)*req.cell_m,z:req.bounds.min_z+(iz as f64+0.5)*req.cell_m};
    let mut out=FloorGridResult{grid_id:String::new(),nx,nz,cell_m:req.cell_m,min_x:req.bounds.min_x,min_z:req.bounds.min_z,allowed:vec![false;n],cross_right:vec![0;n],cross_down:vec![0;n],tray_right:vec![0;n],tray_down:vec![0;n]};
    for iz in 0..nz {for ix in 0..nx {let p=center(ix,iz);let inside=req.footprint.is_empty()||req.footprint.iter().any(|poly|inside_polygon(p.x,p.z,poly));let blocked=req.no_go.iter().any(|poly|inside_polygon(p.x,p.z,poly));out.allowed[iz*nx+ix]=inside&&!blocked;}}
    let reach=0.3f64.max(req.cell_m*0.75);
    for tray in &req.trays {let code=if tray.kind.as_deref()==Some("existing"){2}else{1};for iz in 0..nz {for ix in 0..nx {let i=iz*nx+ix;if !out.allowed[i]{continue;}let a=center(ix,iz);if ix+1<nx&&out.allowed[i+1]&&point_segment_distance(a,tray.a,tray.b)<=reach&&point_segment_distance(center(ix+1,iz),tray.a,tray.b)<=reach&&out.tray_right[i]==0{out.tray_right[i]=code;}if iz+1<nz&&out.allowed[i+nx]&&point_segment_distance(a,tray.a,tray.b)<=reach&&point_segment_distance(center(ix,iz+1),tray.a,tray.b)<=reach&&out.tray_down[i]==0{out.tray_down[i]=code;}}}}
    for wall in &req.walls {let code=match wall.policy.as_deref(){Some("blocked")=>3,Some("permitted")=>2,Some("penetration")=>4,_=>1};for iz in 0..nz {for ix in 0..nx {let i=iz*nx+ix;let a=center(ix,iz);if ix+1<nx&&segments_meet(a,center(ix+1,iz),wall.a,wall.b){out.cross_right[i]=merge_cross(out.cross_right[i],code);}if iz+1<nz&&segments_meet(a,center(ix,iz+1),wall.a,wall.b){out.cross_down[i]=merge_cross(out.cross_down[i],code);}}}}
    Ok(out)
}

fn nearest_allowed(req: &GridRouteRequest, x: f64, z: f64) -> Option<usize> {
    let ix0 = ((x - req.min_x) / req.cell_m).floor().clamp(0.0, req.nx as f64 - 1.0) as isize;
    let iz0 = ((z - req.min_z) / req.cell_m).floor().clamp(0.0, req.nz as f64 - 1.0) as isize;
    let at = iz0 as usize * req.nx + ix0 as usize;
    if req.allowed[at] { return Some(at); }
    for radius in 1..=40isize {
        let mut best: Option<(f64, usize)> = None;
        for iz in iz0-radius..=iz0+radius { for ix in ix0-radius..=ix0+radius {
            if ix < 0 || iz < 0 || ix >= req.nx as isize || iz >= req.nz as isize || (ix-ix0).abs().max((iz-iz0).abs()) != radius { continue; }
            let index = iz as usize * req.nx + ix as usize; if !req.allowed[index] { continue; }
            let cx = req.min_x + (ix as f64 + 0.5) * req.cell_m; let cz = req.min_z + (iz as f64 + 0.5) * req.cell_m;
            let d = (cx-x).hypot(cz-z);
            if best.map_or(true, |(bd, _)| d < bd) { best = Some((d,index)); }
        }}
        if let Some((_, index)) = best { return Some(index); }
    }
    None
}

#[derive(Clone, Copy)]
struct QueueState { cost: f64, state: usize }
impl Eq for QueueState {}
impl PartialEq for QueueState { fn eq(&self, other: &Self) -> bool { self.cost == other.cost && self.state == other.state } }
impl Ord for QueueState { fn cmp(&self, other: &Self) -> Ordering { other.cost.partial_cmp(&self.cost).unwrap_or(Ordering::Equal).then_with(|| other.state.cmp(&self.state)) } }
impl PartialOrd for QueueState { fn partial_cmp(&self, other: &Self) -> Option<Ordering> { Some(self.cmp(other)) } }

fn validate_grid(req:&GridRouteRequest)->Result<usize,String>{
    if req.nx == 0 || req.nz == 0 || req.cell_m <= 0.0 || !req.cell_m.is_finite() { return Err("routing grid dimensions and cell size must be positive".into()); }
    let n = req.nx.checked_mul(req.nz).ok_or("routing grid is too large")?;
    if req.allowed.len() != n || req.cross_right.len() != n || req.cross_down.len() != n || req.tray_right.len() != n || req.tray_down.len() != n || (!req.used_right.is_empty() && req.used_right.len()!=n) || (!req.used_down.is_empty() && req.used_down.len()!=n) { return Err("routing arrays do not match grid dimensions".into()); }
    n.checked_mul(4).ok_or("routing grid is too large")?;
    Ok(n)
}

// Shortest-path tree from `start`. With `targets`, the search stops once every target is settled: when the next
// state to settle costs more than the dearest target's best. Every state with a cost up to that value is settled by
// then (including all states tied with a target's best), so the routes read from the tree are exactly those of the
// full search; only the part of the floor beyond the furthest target is skipped. An unreachable target means a full
// search, as before.
fn route_tree(req:&GridRouteRequest,start:usize,n:usize,targets:&[usize])->(Vec<f64>,Vec<usize>){
    let cross_penalty = req.cross_penalty_m.unwrap_or(10.0); let permit_penalty = req.permit_penalty_m.unwrap_or(2.0); let tray_factor = req.tray_factor.unwrap_or(0.5); let turn_penalty = req.turn_penalty_m.unwrap_or(0.0);
    let mut dist = vec![f64::INFINITY; n * 4]; let mut prev = vec![usize::MAX; n * 4]; let mut heap = BinaryHeap::new();
    let mut target_of = vec![u32::MAX; if targets.is_empty() { 0 } else { n }];
    for (i, &t) in targets.iter().enumerate() { if t < n { target_of[t] = i as u32; } }
    let mut best = vec![f64::INFINITY; targets.len()];
    let mut stop_above = if targets.is_empty() || targets.iter().any(|&t| t >= n) { f64::NAN } else { f64::INFINITY };
    for d in 0..4 { dist[start * 4 + d] = 0.0; heap.push(QueueState { cost: 0.0, state: start * 4 + d }); }
    if !targets.is_empty() && start < n && target_of[start] != u32::MAX {
        best[target_of[start] as usize] = 0.0;
        if !stop_above.is_nan() && best.iter().all(|b| b.is_finite()) { stop_above = best.iter().cloned().fold(0.0, f64::max); }
    }
    while let Some(QueueState { cost, state }) = heap.pop() {
        if cost > dist[state] { continue; }
        if stop_above.is_finite() && cost > stop_above { break; }
        let cell = state / 4; let heading = state % 4; let ix = cell % req.nx; let iz = cell / req.nx;
        for dir in 0..4 {
            let other = match dir { 0 if ix + 1 < req.nx => Some(cell + 1), 1 if ix > 0 => Some(cell - 1), 2 if iz + 1 < req.nz => Some(cell + req.nx), 3 if iz > 0 => Some(cell - req.nx), _ => None };
            let Some(other) = other else { continue };
            if !req.allowed[other] { continue; }
            let (cross, tray, used) = match dir { 0 => (req.cross_right[cell], req.tray_right[cell], req.used_right.get(cell).copied().unwrap_or(0)), 1 => (req.cross_right[cell - 1], req.tray_right[cell - 1], req.used_right.get(cell-1).copied().unwrap_or(0)), 2 => (req.cross_down[cell], req.tray_down[cell], req.used_down.get(cell).copied().unwrap_or(0)), _ => (req.cross_down[cell - req.nx], req.tray_down[cell - req.nx], req.used_down.get(cell-req.nx).copied().unwrap_or(0)) };
            if cross == 3 { continue; }
            let extra = if cross == 1 { cross_penalty } else if cross == 2 || cross == 4 { permit_penalty } else { 0.0 };
            let mut factor = 1.0f64;
            if tray > 0 { factor = factor.min(tray_factor); }
            if used > 0 { factor = factor.min(req.used_factor.unwrap_or(1.0)); }
            let turn = if dir != heading && cost > 0.0 { turn_penalty * (1.0 + 4.0 / (1.0 + cost)) } else { 0.0 };
            let next = other * 4 + dir; let next_cost = cost + req.cell_m * factor + extra + turn;
            if next_cost < dist[next] {
                dist[next] = next_cost; prev[next] = state; heap.push(QueueState { cost: next_cost, state: next });
                if !target_of.is_empty() && target_of[other] != u32::MAX && !stop_above.is_nan() {
                    let k = target_of[other] as usize;
                    if next_cost < best[k] { best[k] = next_cost; if best.iter().all(|b| b.is_finite()) { stop_above = best.iter().cloned().fold(0.0, f64::max); } }
                }
            }
        }
    }
    (dist,prev)
}

fn route_from_tree(req:&GridRouteRequest,start:usize,target:usize,dist:&[f64],prev:&[usize])->Result<GridRouteResult,String>{
    let source=req.source_x.zip(req.source_z); let target_point=req.target_x.zip(req.target_z);
    route_from_tree_at(req,start,target,dist,prev,source,target_point)
}
// as route_from_tree, with the true end points given (for the snap length) instead of read from the grid request
fn route_from_tree_at(req:&GridRouteRequest,start:usize,target:usize,dist:&[f64],prev:&[usize],source:Option<(f64,f64)>,target_point:Option<(f64,f64)>)->Result<GridRouteResult,String>{
    let n=req.nx*req.nz;
    if start >= n || target >= n || !req.allowed[start] || !req.allowed[target] { return Err("route endpoint is outside the permitted footprint".into()); }
    let mut best = None; for d in 0..4 { let s = target * 4 + d; if best.map_or(true, |b: usize| dist[s] < dist[b]) { best = Some(s); } }
    let mut state = best.unwrap(); if !dist[state].is_finite() { return Err("no permitted route between the endpoints".into()); }
    let mut cells = vec![state / 4]; let mut edges = Vec::new(); let mut crossings = 0; let mut permitted = 0; let mut penetrations = 0; let mut tray_edges = 0; let mut crossing_points = Vec::new();
    while prev[state] != usize::MAX {
        let before = prev[state]; let a = before / 4; let b = state / 4; let lo = a.min(b);
        let (cross, tray) = if b == a + 1 { (req.cross_right[lo], req.tray_right[lo]) } else if b + req.nx == a { (req.cross_down[lo], req.tray_down[lo]) } else if a == b + 1 { (req.cross_right[lo], req.tray_right[lo]) } else { (req.cross_down[lo], req.tray_down[lo]) };
        edges.push(format!("{}-{}", lo, lo + if (a as isize - b as isize).unsigned_abs() == 1 { 1 } else { req.nx }));
        if cross == 1 { crossings += 1; } else if cross == 2 { permitted += 1; } else if cross == 4 { penetrations += 1; }
        if cross == 1 || cross == 2 || cross == 4 {
            let ax=req.min_x+((a%req.nx) as f64+0.5)*req.cell_m; let az=req.min_z+((a/req.nx) as f64+0.5)*req.cell_m;
            let bx=req.min_x+((b%req.nx) as f64+0.5)*req.cell_m; let bz=req.min_z+((b/req.nx) as f64+0.5)*req.cell_m;
            crossing_points.push(CrossingPoint{x:(ax+bx)/2.0,z:(az+bz)/2.0,kind:if cross==1{"estimated"}else if cross==2{"ceiling"}else{"penetration"}.into()});
        }
        if tray > 0 { tray_edges += 1; } cells.push(a); state = before;
    }
    cells.reverse(); edges.reverse(); crossing_points.reverse();
    let snap_distance = |index: usize, at: Option<(f64,f64)>| match at { Some((x,z)) => { let cx=req.min_x+((index%req.nx) as f64+0.5)*req.cell_m; let cz=req.min_z+((index/req.nx) as f64+0.5)*req.cell_m; (cx-x).abs()+(cz-z).abs() }, None => 0.0 };
    let snap_m = snap_distance(start, source) + snap_distance(target, target_point);
    let horizontal_m = edges.len() as f64 * req.cell_m + snap_m;
    Ok(GridRouteResult { cells, edges, horizontal_m, snap_m, crossings, permitted_crossings: permitted, penetrations, on_tray_m: tray_edges as f64 * req.cell_m, crossing_points })
}

pub fn grid_route(req: &GridRouteRequest) -> Result<GridRouteResult, String> {
    let n=validate_grid(req)?;
    let start = match (req.source_x, req.source_z) { (Some(x), Some(z)) => nearest_allowed(req, x, z).ok_or("no allowed grid cell near route start")?, _ => req.start };
    let target = match (req.target_x, req.target_z) { (Some(x), Some(z)) => nearest_allowed(req, x, z).ok_or("no allowed grid cell near route end")?, _ => req.target };
    if start>=n || target>=n { return Err("route endpoint is outside the permitted footprint".into()); }
    let (dist,prev)=route_tree(req,start,n,&[target]);
    route_from_tree(req,start,target,&dist,&prev)
}

pub fn grid_route_batch(req: &GridRouteBatchRequest) -> Result<GridRouteBatchResult, String> {
    let grid = resolve_grid(&req.grid, &req.grid_id, &req.costs)?;
    Ok(route_pairs(&grid, &req.pairs))
}

fn route_pairs(base: &GridRouteRequest, pairs_in: &[GridRoutePair]) -> GridRouteBatchResult {
    let Ok(n)=validate_grid(base) else { return GridRouteBatchResult{routes:std::iter::repeat_with(||None).take(pairs_in.len()).collect()}; };
    let mut groups:std::collections::HashMap<usize,Vec<(usize,usize,Point2,Point2)>>=std::collections::HashMap::new();
    let mut routes:Vec<Option<GridRouteResult>>=std::iter::repeat_with(||None).take(pairs_in.len()).collect();
    for (index,pair) in pairs_in.iter().enumerate(){
        let Some(start)=nearest_allowed(base,pair.source.x,pair.source.z) else {continue;};
        let Some(target)=nearest_allowed(base,pair.target.x,pair.target.z) else {continue;};
        groups.entry(start).or_default().push((index,target,pair.source,pair.target));
    }
    for (start,pairs) in groups {
        let targets:Vec<usize>=pairs.iter().map(|p|p.1).collect();
        let (dist,prev)=route_tree(base,start,n,&targets);
        for (index,target,source,target_point) in pairs {
            routes[index]=route_from_tree_at(base,start,target,&dist,&prev,Some((source.x,source.z)),Some((target_point.x,target_point.z))).ok();
        }
    }

    GridRouteBatchResult { routes }
}

pub fn grid_route_shared(req: &GridRouteSharedRequest) -> Result<GridRouteSharedResult,String> {
    if !req.used_factor.is_finite() || !(0.0..=1.0).contains(&req.used_factor)
        || !req.max_detour_fraction.is_finite() || req.max_detour_fraction < 0.0 {
        return Err("shared-route factors must be finite and non-negative".into());
    }
    let grid = resolve_grid(&req.grid, &req.grid_id, &req.costs)?;
    let n=validate_grid(&grid)?;
    // the plain shortest route of every route (it does not depend on the shared trunks): one search per start
    let dynamic:Vec<GridRoutePair>=req.routes.iter().filter(|r|r.fixed_edges.is_empty()).map(|r|GridRoutePair{source:r.source,target:r.target}).collect();
    let mut plain=grid.clone(); plain.used_right.clear(); plain.used_down.clear(); plain.used_factor=None;
    let mut shortest_of=route_pairs(&plain,&dynamic).routes.into_iter();
    let mut used_right=vec![0;n]; let mut used_down=vec![0;n];
    let mut out=Vec::with_capacity(req.routes.len());
    for item in &req.routes {
        if !item.fixed_edges.is_empty() {
            for edge in &item.fixed_edges {
                let mut parts=edge.split('-');
                let a=parts.next().and_then(|v|v.parse::<usize>().ok()).ok_or("invalid shared route edge")?;
                let b=parts.next().and_then(|v|v.parse::<usize>().ok()).ok_or("invalid shared route edge")?;
                if parts.next().is_some()||a>=n||b>=n { return Err("invalid shared route edge".into()); }
                let lo=a.min(b); if a.abs_diff(b)==1 { used_right[lo]=1; } else if a.abs_diff(b)==grid.nx { used_down[lo]=1; } else { return Err("shared route edge is not between neighboring cells".into()); }
            }
            out.push(None); continue;
        }
        let Some(shortest)=shortest_of.next().flatten() else { out.push(None); continue; };
        let mut shared=grid.clone();
        shared.source_x=Some(item.source.x); shared.source_z=Some(item.source.z);
        shared.target_x=Some(item.target.x); shared.target_z=Some(item.target.z);
        shared.used_right=used_right.clone(); shared.used_down=used_down.clone(); shared.used_factor=Some(req.used_factor);
        let chosen=grid_route(&shared).ok().filter(|r|r.horizontal_m<=shortest.horizontal_m*(1.0+req.max_detour_fraction)+1e-9).unwrap_or(shortest);
        for edge in &chosen.edges {
            let mut parts=edge.split('-'); let a=parts.next().unwrap().parse::<usize>().map_err(|_|"invalid route edge")?; let b=parts.next().unwrap().parse::<usize>().map_err(|_|"invalid route edge")?;
            let lo=a.min(b); if a.abs_diff(b)==1 {used_right[lo]=1;} else {used_down[lo]=1;}
        }
        out.push(Some(chosen));
    }
    Ok(GridRouteSharedResult{routes:out})
}

pub fn assign_racks(req:&RackAssignRequest)->Result<RackAssignResult,String>{
    let mut options=Vec::with_capacity(req.aps.len());
    for ap in &req.aps {
        if ap.candidates.iter().any(|c|!c.permanent_link_m.is_finite()||c.permanent_link_m<0.0){return Err("rack candidate lengths must be finite and non-negative".into());}
        let mut candidates=ap.candidates.clone();candidates.sort_by(|a,b|a.permanent_link_m.total_cmp(&b.permanent_link_m));
        let regret=if candidates.len()>1{candidates[1].permanent_link_m-candidates[0].permanent_link_m}else{f64::INFINITY};
        options.push((ap, candidates, regret));
    }
    options.sort_by(|a,b|b.2.total_cmp(&a.2).then_with(||a.0.label.cmp(&b.0.label)));
    let mut left:std::collections::HashMap<&str,usize>=req.racks.iter().map(|r|(r.id.as_str(),r.max_aps.unwrap_or(usize::MAX))).collect();
    let mut assignments=Vec::with_capacity(options.len());
    for (ap,candidates,_) in options {
        let choice=candidates.iter().find(|c|left.get(c.rack_id.as_str()).copied().unwrap_or(0)>0);
        let rack=choice.map(|c|c.rack_id.clone()); let riser=choice.and_then(|c|c.riser_id.clone());
        if let Some(id)=rack.as_deref(){if let Some(cap)=left.get_mut(id){*cap=cap.saturating_sub(1);}}
        assignments.push(RackAssignment{ap_id:ap.id.clone(),rack_id:rack,riser_id:riser});
    }
    Ok(RackAssignResult{assignments})
}

pub fn rank_connections(mut req:ConnectionRankRequest)->Result<ConnectionRankResult,String>{
    if req.max_permanent_link_m.is_some_and(|m|!m.is_finite()||m<0.0){return Err("permanent link limit must be finite and non-negative".into());}
    if req.candidates.iter().any(|c|c.permanent_link_m.is_some_and(|m|!m.is_finite()||m<0.0)){return Err("connection candidate lengths must be finite and non-negative".into());}
    for candidate in &mut req.candidates {
        let mut reasons=Vec::new();
        if !candidate.routed { reasons.push("no permitted Ethernet route from this rack (check the riser, walls and ceiling pathway)".into()); }
        if candidate.routed && req.max_permanent_link_m.is_some_and(|limit|candidate.permanent_link_m.unwrap_or(f64::INFINITY)>limit) {
            reasons.push(format!("permanent link is {:.1} m; limit is {:.1} m",candidate.permanent_link_m.unwrap_or(0.0),req.max_permanent_link_m.unwrap()));
        }
        if candidate.capacity_limit.is_some_and(|capacity|candidate.capacity_used>=capacity) {
            reasons.push(format!("rack capacity is full ({}/{}) APs",candidate.capacity_used,candidate.capacity_limit.unwrap()));
        }
        for error in &candidate.check_errors { if !reasons.contains(error) { reasons.push(error.clone()); } }
        candidate.usable=candidate.routed
            && req.max_permanent_link_m.is_none_or(|limit|candidate.permanent_link_m.is_some_and(|length|length<=limit))
            && candidate.capacity_limit.is_none_or(|capacity|candidate.capacity_used<capacity)
            && candidate.check_errors.is_empty();
        candidate.reasons=reasons;
    }
    req.candidates.sort_by(|a,b| {
        let score=|c:&ConnectionCandidate|c.permanent_link_m.unwrap_or(f64::INFINITY)+if c.same_floor{0.0}else{5.0};
        a.usable.cmp(&b.usable).then_with(||score(a).total_cmp(&score(b))).then_with(||a.rack_name.cmp(&b.rack_name))
    });
    Ok(ConnectionRankResult{candidates:req.candidates})
}

pub fn choose_switch(req:&AutoSwitchRequest)->Result<AutoSwitchResult,String>{
    if !req.poe_margin.is_finite()||!(0.0..1.0).contains(&req.poe_margin){return Err("PoE margin must be finite and between 0 and 1".into());}
    let need=req.items.iter().map(|item|item.port_power_w).fold(0.0f64,f64::max);
    let mut best:Option<(usize,usize,String,Vec<SwitchBin>,f64)>=None;
    for model in &req.switches {
        if model.poe_ports==0||!model.poe_budget_w.is_finite()||!model.max_port_power_w.is_finite()||model.max_port_power_w<need{continue;}
        let packed=pack_switches(&SwitchPackRequest{items:req.items.clone(),poe_ports:model.poe_ports,poe_budget_w:model.poe_budget_w,poe_budget_redundant_w:model.poe_budget_redundant_w,poe_margin:req.poe_margin,n_plus_one:req.n_plus_one,max_port_power_w:model.max_port_power_w})?;
        if !packed.feasible {continue;}
        let score=(packed.switches.len(),packed.switches.len()*model.poe_ports);
        if best.as_ref().is_none_or(|b|score<(b.0,b.1)){
            let base=if req.n_plus_one{model.poe_budget_redundant_w.unwrap_or(model.poe_budget_w*0.5)}else{model.poe_budget_w};
            best=Some((score.0,score.1,model.id.clone(),packed.switches,base*(1.0-req.poe_margin)));
        }
    }
    Ok(match best{Some((_,_,id,bins,budget))=>AutoSwitchResult{switch_part_id:Some(id),bins,usable_budget_w:budget},None=>AutoSwitchResult{switch_part_id:None,bins:Vec::new(),usable_budget_w:0.0}})
}

pub fn select_uplinks(req:&UplinkSelectRequest)->Result<UplinkSelectResult,String>{
    let mut choices=Vec::with_capacity(req.groups.len());
    for group in &req.groups {
        if group.candidates.iter().any(|c|!c.horizontal_m.is_finite()||c.horizontal_m<0.0||!c.vertical_m.is_finite()||c.vertical_m<0.0){return Err("uplink route lengths must be finite and non-negative".into());}
        let chosen=group.candidates.iter().min_by(|a,b|(a.horizontal_m+a.vertical_m).total_cmp(&(b.horizontal_m+b.vertical_m)));
        choices.push(match chosen {Some(c)=>UplinkChoice{from_rack_id:group.from_rack_id.clone(),to_rack_id:Some(c.to_rack_id.clone()),riser_id:c.riser_id.clone(),horizontal_m:c.horizontal_m,vertical_m:c.vertical_m},None=>UplinkChoice{from_rack_id:group.from_rack_id.clone(),to_rack_id:None,riser_id:None,horizontal_m:0.0,vertical_m:0.0}});
    }
    Ok(UplinkSelectResult{choices})
}

pub fn route_metrics(req: &RouteMetricsRequest) -> Result<RouteMetricsResult, String> {
    if req.points.iter().any(|p| !p.x.is_finite() || !p.y.is_finite() || !p.z.is_finite()) {
        return Err("route points must contain finite coordinates".into());
    }
    let mut centre = 0.0;
    let mut horizontal = 0.0;
    for pair in req.points.windows(2) {
        let a = &pair[0]; let b = &pair[1];
        centre += ((b.x-a.x).powi(2) + (b.y-a.y).powi(2) + (b.z-a.z).powi(2)).sqrt();
        horizontal += ((b.x-a.x).powi(2) + (b.z-a.z).powi(2)).sqrt();
    }
    let mut bends = 0;
    for triple in req.points.windows(3) {
        let a = &triple[0]; let b = &triple[1]; let c = &triple[2];
        let u = (b.x-a.x, b.y-a.y, b.z-a.z); let v = (c.x-b.x, c.y-b.y, c.z-b.z);
        let cross = ((u.1*v.2-u.2*v.1).powi(2) + (u.2*v.0-u.0*v.2).powi(2) + (u.0*v.1-u.1*v.0).powi(2)).sqrt();
        let dot = u.0*v.0 + u.1*v.1 + u.2*v.2;
        if cross > 1e-9 || dot < 0.0 { bends += 1; }
    }
    Ok(RouteMetricsResult { centreline_m: centre, horizontal_m: horizontal, bends })
}

pub fn link_lengths(req: &LinkLengthRequest) -> Result<LinkLengthResult, String> {
    if !req.centreline_m.is_finite() || req.centreline_m < 0.0
        || !req.ap_loop_m.is_finite() || req.ap_loop_m < 0.0
        || !req.rack_loop_m.is_finite() || req.rack_loop_m < 0.0
        || !req.slack_fraction.is_finite() || req.slack_fraction < 0.0
        || !req.patch_cord_m.is_finite() || req.patch_cord_m < 0.0
    { return Err("link lengths and slack must be finite non-negative values".into()); }
    let extra = req.extra_m.unwrap_or(0.0).max(0.0);
    let fixed = req.ap_loop_m + req.rack_loop_m;
    let calculated = (req.centreline_m + fixed + extra) * (1.0 + req.slack_fraction);
    let installed = req.installed_length_m.filter(|v| v.is_finite() && *v > 0.0);
    let permanent = installed.unwrap_or(calculated);
    Ok(LinkLengthResult {
        permanent_link_m: permanent,
        calculated_m: calculated,
        channel_m: permanent + 2.0 * req.patch_cord_m,
        extra_m: extra,
        fixed_m: fixed,
        slack_m: if installed.is_some() { 0.0 } else { calculated - (req.centreline_m + fixed + extra) },
        basis: if installed.is_some() { "installed".into() } else if req.estimated { "estimated".into() } else { "route".into() },
    })
}

pub fn evaluate(req: &EthernetRequest) -> Result<EthernetResult, String> {
    if !req.channel_m.is_finite() || req.channel_m < 0.0
        || !req.resistance_per_100m.is_finite() || req.resistance_per_100m < 0.0
        || !req.pairs.is_finite() || req.pairs <= 0.0
    {
        return Err("channel, resistance and pairs must be finite positive values".into());
    }
    let temp = req.temp_c.unwrap_or(20.0);
    let conductor = req.resistance_per_100m * req.channel_m / 100.0;
    let hot = conductor * (1.0 + COPPER_TEMP_COEFFICIENT * (temp - 20.0));
    let loop_ohm = 2.0 * hot / req.pairs;
    let discriminant = req.pse_voltage_v * req.pse_voltage_v - 4.0 * loop_ohm * req.pd_power_w;
    if discriminant < 0.0 {
        return Ok(EthernetResult { loop_ohm, ok: false, reason: "the cable resistance is too high to deliver this power at all".into(), current_a: None, pd_voltage_v: None, cable_loss_w: None, pse_power_needed_w: None });
    }
    let current = if loop_ohm == 0.0 { req.pd_power_w / req.pse_voltage_v } else { (req.pse_voltage_v - discriminant.sqrt()) / (2.0 * loop_ohm) };
    if current <= 0.0 || !current.is_finite() { return Err("PoE current is not physically valid".into()); }
    let pd_voltage = req.pd_power_w / current;
    let loss = current * current * loop_ohm;
    let pse_needed = req.pd_power_w + loss;
    let mut reasons = Vec::new();
    if pd_voltage < req.pd_min_voltage_v { reasons.push(format!("the AP would receive {:.1} V, below its {:.1} V minimum", pd_voltage, req.pd_min_voltage_v)); }
    if pse_needed > req.pse_power_w { reasons.push(format!("the port would need {:.1} W, above the {:.1} W it supplies", pse_needed, req.pse_power_w)); }
    Ok(EthernetResult { loop_ohm, ok: reasons.is_empty(), reason: reasons.join("; "), current_a: Some(current), pd_voltage_v: Some(pd_voltage), cable_loss_w: Some(loss), pse_power_needed_w: Some(pse_needed) })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn zero_length_matches_reference_shape() {
        let out = evaluate(&EthernetRequest { channel_m: 0.0, resistance_per_100m: 9.38, pairs: 2.0, temp_c: Some(20.0), pd_power_w: 25.5, pse_voltage_v: 50.0, pd_min_voltage_v: 42.5, pse_power_w: 30.0 }).unwrap();
        assert!(out.ok);
        assert!((out.loop_ohm - 0.0).abs() < 1e-12);
        assert!((out.pd_voltage_v.unwrap() - 50.0).abs() < 1e-9);
    }

    #[test]
    fn link_length_matches_reference_formula_and_measured_override() {
        let req = LinkLengthRequest { centreline_m: 80.0, ap_loop_m: 1.0, rack_loop_m: 2.0, slack_fraction: 0.05, patch_cord_m: 1.0, estimated: false, extra_m: Some(2.0), installed_length_m: None };
        let out = link_lengths(&req).unwrap();
        assert!((out.permanent_link_m - 89.25).abs() < 1e-9);
        assert!((out.channel_m - 91.25).abs() < 1e-9);
        let measured = link_lengths(&LinkLengthRequest { installed_length_m: Some(87.0), ..req }).unwrap();
        assert_eq!(measured.basis, "installed");
        assert_eq!(measured.permanent_link_m, 87.0);
        assert_eq!(measured.slack_m, 0.0);
    }

    #[test]
    fn route_metrics_counts_3d_length_and_turns() {
        let out = route_metrics(&RouteMetricsRequest { points: vec![RoutePoint{x:0.0,y:0.0,z:0.0}, RoutePoint{x:3.0,y:0.0,z:0.0}, RoutePoint{x:3.0,y:4.0,z:0.0}] }).unwrap();
        assert_eq!(out.centreline_m, 7.0);
        assert_eq!(out.horizontal_m, 3.0);
        assert_eq!(out.bends, 1);
    }

    #[test]
    fn grid_router_finds_shortest_permitted_path() {
        let out = grid_route(&GridRouteRequest { nx: 3, nz: 1, cell_m: 1.0, min_x:0.0, min_z:0.0, allowed: vec![true; 3], cross_right: vec![0; 3], cross_down: vec![0; 3], tray_right: vec![0; 3], tray_down: vec![0; 3], used_right:vec![],used_down:vec![],start: 0, target: 2, source_x:Some(0.1), source_z:Some(0.5), target_x:Some(2.9), target_z:Some(0.5), cross_penalty_m: None, permit_penalty_m: None, tray_factor: None, turn_penalty_m: None, used_factor:None }).unwrap();
        assert_eq!(out.cells, vec![0, 1, 2]);
        assert!((out.horizontal_m - 2.8).abs() < 1e-9);
    }

    #[test]
    fn batch_grid_router_routes_multiple_pairs_on_one_floor_grid() {
        let grid=GridRouteRequest{nx:3,nz:1,cell_m:1.0,min_x:0.0,min_z:0.0,allowed:vec![true;3],cross_right:vec![0;3],cross_down:vec![0;3],tray_right:vec![0;3],tray_down:vec![0;3],used_right:vec![],used_down:vec![],used_factor:None,start:0,target:0,source_x:None,source_z:None,target_x:None,target_z:None,cross_penalty_m:None,permit_penalty_m:None,tray_factor:None,turn_penalty_m:None};
        let out=grid_route_batch(&GridRouteBatchRequest{grid:Some(grid),grid_id:None,costs:None,pairs:vec![
            GridRoutePair{source:Point2{x:0.5,z:0.5},target:Point2{x:2.5,z:0.5}},
            GridRoutePair{source:Point2{x:0.4,z:0.5},target:Point2{x:1.5,z:0.5}},
            GridRoutePair{source:Point2{x:2.5,z:0.5},target:Point2{x:0.5,z:0.5}},
        ]}).unwrap();
        assert_eq!(out.routes.len(),3);
        assert_eq!(out.routes[0].as_ref().unwrap().cells,vec![0,1,2]);
        assert_eq!(out.routes[1].as_ref().unwrap().cells,vec![0,1]);
        assert!((out.routes[1].as_ref().unwrap().horizontal_m-1.1).abs()<1e-9);
        assert_eq!(out.routes[2].as_ref().unwrap().cells,vec![2,1,0]);
    }

    #[test]
    fn shared_router_marks_fixed_edges_and_returns_dynamic_routes() {
        let grid=GridRouteRequest{nx:3,nz:1,cell_m:1.0,min_x:0.0,min_z:0.0,allowed:vec![true;3],cross_right:vec![0;3],cross_down:vec![0;3],tray_right:vec![0;3],tray_down:vec![0;3],used_right:vec![],used_down:vec![],used_factor:None,start:0,target:0,source_x:None,source_z:None,target_x:None,target_z:None,cross_penalty_m:None,permit_penalty_m:None,tray_factor:None,turn_penalty_m:None};
        let out=grid_route_shared(&GridRouteSharedRequest{grid:Some(grid),grid_id:None,costs:None,routes:vec![GridSharedRoute{source:Point2{x:0.5,z:0.5},target:Point2{x:2.5,z:0.5},fixed_edges:vec!["0-1".into()]},GridSharedRoute{source:Point2{x:0.5,z:0.5},target:Point2{x:2.5,z:0.5},fixed_edges:vec![]}],used_factor:0.25,max_detour_fraction:0.2}).unwrap();
        assert!(out.routes[0].is_none());
        assert_eq!(out.routes[1].as_ref().unwrap().cells,vec![0,1,2]);
    }

    #[test]
    fn rack_assignment_observes_regret_and_capacity(){
        let out=assign_racks(&RackAssignRequest{
            racks:vec![RackCapacity{id:"k1".into(),max_aps:Some(1)},RackCapacity{id:"k2".into(),max_aps:Some(1)}],
            aps:vec![
                RackAssignmentAp{id:"a".into(),label:"A".into(),candidates:vec![RackCandidate{rack_id:"k1".into(),riser_id:None,permanent_link_m:10.0}]},
                RackAssignmentAp{id:"b".into(),label:"B".into(),candidates:vec![RackCandidate{rack_id:"k1".into(),riser_id:None,permanent_link_m:11.0},RackCandidate{rack_id:"k2".into(),riser_id:None,permanent_link_m:12.0}]},
            ],
        }).unwrap();
        assert_eq!(out.assignments.iter().find(|a|a.ap_id=="a").unwrap().rack_id.as_deref(),Some("k1"));
        assert_eq!(out.assignments.iter().find(|a|a.ap_id=="b").unwrap().rack_id.as_deref(),Some("k2"));
    }

    #[test]
    fn connection_ranking_computes_length_and_capacity_usability_in_rust(){
        let out=rank_connections(ConnectionRankRequest{
            max_permanent_link_m:Some(90.0),
            candidates:vec![
                ConnectionCandidate{rack_id:"near-full".into(),rack_name:"Near".into(),floor_id:None,same_floor:true,routed:true,usable:true,permanent_link_m:Some(20.0),reasons:vec![],capacity_used:1,capacity_limit:Some(1),check_errors:vec![]},
                ConnectionCandidate{rack_id:"far".into(),rack_name:"Far".into(),floor_id:None,same_floor:false,routed:true,usable:false,permanent_link_m:Some(40.0),reasons:vec![],capacity_used:0,capacity_limit:None,check_errors:vec![]},
                ConnectionCandidate{rack_id:"too-long".into(),rack_name:"Long".into(),floor_id:None,same_floor:true,routed:true,usable:true,permanent_link_m:Some(100.0),reasons:vec![],capacity_used:0,capacity_limit:None,check_errors:vec![]},
            ],
        }).unwrap();
        let near=out.candidates.iter().find(|c|c.rack_id=="near-full").unwrap();
        assert!(!near.usable);assert!(near.reasons[0].contains("capacity is full"));
        let long=out.candidates.iter().find(|c|c.rack_id=="too-long").unwrap();
        assert!(!long.usable);assert!(long.reasons[0].contains("limit is 90.0 m"));
        assert!(out.candidates.iter().find(|c|c.rack_id=="far").unwrap().usable);
    }

    #[test]
    fn auto_switch_selection_uses_rust_port_and_poe_packing(){
        let out=choose_switch(&AutoSwitchRequest{
            items:vec![SwitchLoad{watts:25.0,port_power_w:30.0};5],poe_margin:0.0,n_plus_one:false,
            switches:vec![
                AutoSwitchModel{id:"small".into(),poe_ports:8,poe_budget_w:100.0,poe_budget_redundant_w:None,max_port_power_w:30.0},
                AutoSwitchModel{id:"large".into(),poe_ports:24,poe_budget_w:370.0,poe_budget_redundant_w:None,max_port_power_w:30.0},
            ],
        }).unwrap();
        assert_eq!(out.switch_part_id.as_deref(),Some("large"));
        assert_eq!(out.bins.len(),1);
    }

    #[test]
    fn floor_grid_applies_footprint_no_go_wall_and_tray_masks() {
        let grid=build_floor_grid(&FloorGridRequest{
            bounds:GridBounds{min_x:0.0,max_x:2.0,min_z:0.0,max_z:2.0},cell_m:1.0,
            footprint:vec![vec![Point2{x:0.0,z:0.0},Point2{x:2.0,z:0.0},Point2{x:2.0,z:2.0},Point2{x:0.0,z:2.0}]],
            walls:vec![WallSegment{a:Point2{x:1.0,z:0.0},b:Point2{x:1.0,z:2.0},policy:Some("blocked".into())}],
            trays:vec![TraySegment{a:Point2{x:0.0,z:0.5},b:Point2{x:2.0,z:0.5},kind:Some("existing".into())}],
            no_go:vec![vec![Point2{x:1.0,z:1.0},Point2{x:2.0,z:1.0},Point2{x:2.0,z:2.0},Point2{x:1.0,z:2.0}]],
        }).unwrap();
        assert_eq!(grid.allowed,vec![true,true,true,false]);
        assert_eq!(grid.cross_right[0],3);
        assert_eq!(grid.tray_right[0],2);
    }

    #[test]
    fn switch_packing_observes_port_count_poe_budget_and_margin() {
        let out=pack_switches(&SwitchPackRequest{items:vec![SwitchLoad{watts:20.0,port_power_w:30.0};3],poe_ports:2,poe_budget_w:50.0,poe_budget_redundant_w:None,poe_margin:0.0,n_plus_one:false,max_port_power_w:30.0}).unwrap();
        assert!(out.feasible);assert_eq!(out.switches.len(),2);assert_eq!(out.allocated_w,60.0);
        let blocked=pack_switches(&SwitchPackRequest{items:vec![SwitchLoad{watts:20.0,port_power_w:60.0}],poe_ports:2,poe_budget_w:50.0,poe_budget_redundant_w:None,poe_margin:0.0,n_plus_one:false,max_port_power_w:30.0}).unwrap();
        assert!(!blocked.feasible);
    }

    #[test]
    fn rack_check_reports_space_power_cooling_and_oversubscription() {
        let out=check_rack(&RackCheckRequest{rack_units:Some(5.0),rack_spare_fraction:0.2,switches:2,switch_units:1.0,patch_panels:2,fibre_panels:1,managers:3,switch_base_w:50.0,poe_allocated_w:500.0,room_power_w:Some(400.0),room_cooling_w:Some(100.0),access_gbps:40.0,uplinks_per_switch:1,uplink_gbps:10.0,max_oversubscription:1.0}).unwrap();
        assert_eq!(out.units_used,8.0);assert_eq!(out.oversubscription,Some(2.0));assert_eq!(out.issues.len(),3);assert_eq!(out.warnings.len(),1);
    }

    // a floor with walls, a penetration, trays and penalties: the search that stops at its targets gives exactly
    // the routes of the full search, for every pair (cells, edges, lengths, crossings)
    fn maze() -> GridRouteRequest {
        let (nx, nz) = (40usize, 30usize); let n = nx * nz;
        let mut g = GridRouteRequest{nx,nz,cell_m:0.5,min_x:0.0,min_z:0.0,allowed:vec![true;n],cross_right:vec![0;n],cross_down:vec![0;n],tray_right:vec![0;n],tray_down:vec![0;n],used_right:vec![],used_down:vec![],used_factor:None,start:0,target:0,source_x:None,source_z:None,target_x:None,target_z:None,cross_penalty_m:Some(10.0),permit_penalty_m:Some(2.0),tray_factor:Some(0.5),turn_penalty_m:Some(0.6)};
        for iz in 0..nz { if iz != 5 && iz != 22 { g.cross_right[iz*nx+12] = 3; } g.cross_right[iz*nx+26] = if iz == 14 { 4 } else { 1 }; }
        for ix in 0..nx { g.tray_right[8*nx+ix] = 1; if (5..9).contains(&ix) { g.allowed[18*nx+ix] = false; } }
        g
    }
    #[test]
    fn early_stopping_search_gives_the_full_search_routes() {
        let g = maze(); let n = g.nx * g.nz;
        let points = [(1.2,1.1),(19.6,14.4),(3.3,13.9),(10.1,2.2),(17.9,0.4),(8.8,8.8)];
        for &(sx,sz) in &points { for &(tx,tz) in &points {
            let start = nearest_allowed(&g,sx,sz).unwrap(); let target = nearest_allowed(&g,tx,tz).unwrap();
            let (fd,fp) = route_tree(&g,start,n,&[]); let (ed,ep) = route_tree(&g,start,n,&[target]);
            let full = route_from_tree_at(&g,start,target,&fd,&fp,Some((sx,sz)),Some((tx,tz))).unwrap();
            let early = route_from_tree_at(&g,start,target,&ed,&ep,Some((sx,sz)),Some((tx,tz))).unwrap();
            assert_eq!(full.cells, early.cells); assert_eq!(full.edges, early.edges);
            assert_eq!(full.horizontal_m, early.horizontal_m); assert_eq!(full.crossings, early.crossings);
            assert_eq!(full.penetrations, early.penetrations); assert_eq!(full.on_tray_m, early.on_tray_m);
        }}
    }
    #[test]
    fn a_stored_grid_routes_by_id_like_the_grid_itself_and_an_unknown_id_is_refused() {
        let g = maze();
        let mut stored = FloorGridResult{grid_id:String::new(),nx:g.nx,nz:g.nz,cell_m:g.cell_m,min_x:g.min_x,min_z:g.min_z,allowed:g.allowed.clone(),cross_right:g.cross_right.clone(),cross_down:g.cross_down.clone(),tray_right:g.tray_right.clone(),tray_down:g.tray_down.clone()};
        register_grid(&mut stored);
        assert_eq!(stored.grid_id.len(), 32);
        let costs = RouteCosts{cross_penalty_m:g.cross_penalty_m,permit_penalty_m:g.permit_penalty_m,tray_factor:g.tray_factor,turn_penalty_m:g.turn_penalty_m};
        let pairs = || vec![GridRoutePair{source:Point2{x:1.2,z:1.1},target:Point2{x:19.6,z:14.4}},GridRoutePair{source:Point2{x:1.2,z:1.1},target:Point2{x:3.3,z:13.9}}];
        let by_grid = grid_route_batch(&GridRouteBatchRequest{grid:Some(g.clone()),grid_id:None,costs:None,pairs:pairs()}).unwrap();
        let by_id = grid_route_batch(&GridRouteBatchRequest{grid:None,grid_id:Some(stored.grid_id.clone()),costs:Some(costs.clone()),pairs:pairs()}).unwrap();
        for (a,b) in by_grid.routes.iter().zip(by_id.routes.iter()) { assert_eq!(a.as_ref().unwrap().edges, b.as_ref().unwrap().edges); }
        let shared = |grid:Option<GridRouteRequest>,id:Option<String>,costs:Option<RouteCosts>| grid_route_shared(&GridRouteSharedRequest{grid,grid_id:id,costs,used_factor:0.25,max_detour_fraction:0.2,
            routes:pairs().into_iter().map(|p|GridSharedRoute{source:p.source,target:p.target,fixed_edges:vec![]}).collect()}).unwrap();
        let a = shared(Some(g.clone()),None,None); let b = shared(None,Some(stored.grid_id.clone()),Some(costs));
        for (x,y) in a.routes.iter().zip(b.routes.iter()) { assert_eq!(x.as_ref().unwrap().edges, y.as_ref().unwrap().edges); }
        let err = grid_route_batch(&GridRouteBatchRequest{grid:None,grid_id:Some("0".repeat(32)),costs:None,pairs:pairs()}).unwrap_err();
        assert!(err.starts_with(UNKNOWN_GRID));
    }

    // Parity on a real project: requests captured from the app (WIFI_PARITY_PAYLOADS) answered exactly as the
    // previous service build answered them (WIFI_PARITY_BASELINE). Run with --ignored and both variables set.
    #[test]
    #[ignore]
    fn captured_requests_answer_as_the_baseline() {
        let (Ok(p), Ok(b)) = (std::env::var("WIFI_PARITY_PAYLOADS"), std::env::var("WIFI_PARITY_BASELINE")) else { return; };
        let payloads: Vec<serde_json::Value> = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
        let baseline: serde_json::Map<String, serde_json::Value> = serde_json::from_str(&std::fs::read_to_string(b).unwrap()).unwrap();
        let mut checked = 0;
        for item in payloads {
            let path = item["path"].as_str().unwrap().to_string(); let body = item["body"].as_str().unwrap();
            let Some(expected) = baseline.get(&path) else { continue };
            let expected: serde_json::Value = serde_json::from_str(expected.as_str().unwrap()).unwrap();
            let got = match path.as_str() {
                "/api/wifi/grid-route-batch" => serde_json::to_value(grid_route_batch(&serde_json::from_str(body).unwrap()).unwrap()).unwrap(),
                "/api/wifi/grid-route-shared" => serde_json::to_value(grid_route_shared(&serde_json::from_str(body).unwrap()).unwrap()).unwrap(),
                "/api/wifi/floor-grid" => { let mut v = serde_json::to_value(build_floor_grid(&serde_json::from_str(body).unwrap()).unwrap()).unwrap(); v.as_object_mut().unwrap().remove("grid_id"); v },
                _ => continue,
            };
            assert_eq!(got, expected, "{path} differs from the baseline");
            checked += 1;
        }
        assert!(checked >= 3, "only {checked} captured requests compared");
    }

    // Timing of the captured requests: as sent before (full grid in each body, parsed) and by stored grid id.
    #[test]
    #[ignore]
    fn captured_requests_timing() {
        let Ok(p) = std::env::var("WIFI_PARITY_PAYLOADS") else { return; };
        let payloads: Vec<serde_json::Value> = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
        let body = |path: &str| payloads.iter().find(|x| x["path"] == path).unwrap()["body"].as_str().unwrap().to_string();
        let ms = |t: std::time::Instant| t.elapsed().as_secs_f64() * 1000.0;
        let t = std::time::Instant::now();
        let mut grid = build_floor_grid(&serde_json::from_str(&body("/api/wifi/floor-grid")).unwrap()).unwrap(); register_grid(&mut grid);
        println!("floor-grid build + register: {:.1} ms", ms(t));
        let (batch, shared) = (body("/api/wifi/grid-route-batch"), body("/api/wifi/grid-route-shared"));
        for round in 0..3 {
            let t = std::time::Instant::now(); let b: GridRouteBatchRequest = serde_json::from_str(&batch).unwrap(); let parse_b = ms(t);
            let t = std::time::Instant::now(); grid_route_batch(&b).unwrap(); let run_b = ms(t);
            let t = std::time::Instant::now(); let s: GridRouteSharedRequest = serde_json::from_str(&shared).unwrap(); let parse_s = ms(t);
            let t = std::time::Instant::now(); grid_route_shared(&s).unwrap(); let run_s = ms(t);
            let costs = b.grid.as_ref().map(|g| RouteCosts{cross_penalty_m:g.cross_penalty_m,permit_penalty_m:g.permit_penalty_m,tray_factor:g.tray_factor,turn_penalty_m:g.turn_penalty_m});
            let bi = GridRouteBatchRequest{grid:None,grid_id:Some(grid.grid_id.clone()),costs:costs.clone(),pairs:b.pairs};
            let si = GridRouteSharedRequest{grid:None,grid_id:Some(grid.grid_id.clone()),costs,routes:s.routes,used_factor:s.used_factor,max_detour_fraction:s.max_detour_fraction};
            let t = std::time::Instant::now(); grid_route_batch(&bi).unwrap(); let id_b = ms(t);
            let t = std::time::Instant::now(); grid_route_shared(&si).unwrap(); let id_s = ms(t);
            println!("round {round}: full grid: batch parse {parse_b:.1} + route {run_b:.1} ms, shared parse {parse_s:.1} + route {run_s:.1} ms | by id: batch {id_b:.1} ms, shared {id_s:.1} ms");
        }
    }
}
