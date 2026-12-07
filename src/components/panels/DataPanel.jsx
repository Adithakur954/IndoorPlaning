import React from "react";
import Field from "../ui/Field.jsx";
import { INDOOR_LOG_KPIS } from "../../utils/indoorLogKpis.js";
import { num } from "../../utils/number.js";
import WifiThresholdBands from "../planner/WifiThresholdBands.jsx";
import LogManager from "../planner/LogManager.jsx";
import FloorplanImport from "../planner/FloorplanImport.jsx";
import { formatArea, useMeasurementUnit } from "../../utils/measurementUnits.jsx";
import { rsrpLogCarrier } from "../../utils/logOverlay.js";
import { carrierLabel } from "../../infra/cellular/bands.js";

export default function DataPanel({
  workspace = "wifi",
  onFloorplanBusy,
  onFloorplanFinished,
  importBuilding,
  template,
  imageWidth,
  setImageWidth,
  importImage,
  openFloorBatch,
  plan,
  floorId,
  busy,
  draftRooms,
  setDraftRooms,
  draftWalls,
  draftFurniture,
  draftFloorId,
  draftMethod,
  applyDraft,
  discardDraft,
  mutate,
  setTab,
  setMessage,
  setHiddenLayers,
  reviewedWorkbook,
  importLogs,
  sessionInput,
  setSessionInput,
  loadSession,
  browseSessions,
  availableSessions,
  metric,
  setMetric,
  kpiOptions = INDOOR_LOG_KPIS,
  logsVisible,
  setLogsVisible,
  logGrid,
  setLogGrid,
  gridSize,
  setGridSize,
  aggregation,
  setAggregation,
  currentLogs,
  sampledCells,
  sampledArea,
  totalArea,
  metricRanges,
}) {
  const unit = useMeasurementUnit();
  // one picture keeps the single-floor quick scan; several drawings (or a PDF) open the multi-floor import
  const pickImages = (fileList) => {
    const files = [...(fileList || [])];
    if (!files.length) return;
    if (files.length === 1 && !/\.pdf$/i.test(files[0].name)) importImage(files[0]);
    else openFloorBatch?.(files);
  };
  return (
    <div className="panel-grid">
      <MultiFloorEntry openFloorBatch={openFloorBatch} />
      <FloorplanImport
        openFloorBatch={openFloorBatch}
        workspace={workspace}
        onBusyChange={onFloorplanBusy}
        onFinished={onFloorplanFinished}
        plan={plan}
        floorId={floorId}
        mutate={mutate}
        setMessage={setMessage}
        setTab={setTab}
        hideImage={() => setHiddenLayers?.((l) => (l.includes("image") ? l : [...l, "image"]))}
        showImage={() => setHiddenLayers?.((l) => l.filter((x) => x !== "image"))}
      />
      <section className="panel">
        <h2>Building plans</h2>
        <p>
          Import the existing BuildingMeta + Floor_1/Floor_2 format, or
          FloorMeta + Rooms. Coordinates are converted to metres.
        </p>
        <label className="upload">
          ⇪ Import building Excel
          <input
            type="file"
            accept=".xlsx"
            onChange={(e) => importBuilding(e.target.files[0])}
          />
        </label>
        <button onClick={template}>Download example template</button>
        <hr />
        <h3>Simple room scan (rectangles only)</h3>
        <p>
          Upload a floor-plan image. The quick scan finds enclosed rooms only;
          check the result before applying it.
        </p>
        <Field
          label="Image width (m)"
          type="number"
          min={0.1}
          value={imageWidth}
          onChange={setImageWidth}
        />
        <label className="upload">
          ⇪ Upload image and quick scan
          <input
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp,application/pdf,.pdf"
            onChange={(e) => {
              pickImages(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
        {draftRooms && draftFloorId === floorId && (
          <div className="review">
            <h4>
              {draftMethod} proposals: spaces ({draftRooms.length}), walls (
              {draftWalls.length}
              ), desk groups ({draftFurniture.length})
            </h4>
            <div className="review-list">
              {draftRooms.map((r, i) => (
                <div key={r.id} className="review-row">
                  <input
                    aria-label="Room name"
                    value={r.name}
                    onChange={(e) =>
                      setDraftRooms((a) =>
                        a.map((q, j) =>
                          j === i ? { ...q, name: e.target.value } : q,
                        ),
                      )
                    }
                  />
                  {["x", "z", "width", "depth"].map((k) => (
                    <input
                      key={k}
                      aria-label={k}
                      type="number"
                      step="any"
                      value={r[k]}
                      onChange={(e) =>
                        setDraftRooms((a) =>
                          a.map((q, j) =>
                            j === i ? { ...q, [k]: num(e.target.value) } : q,
                          ),
                        )
                      }
                    />
                  ))}
                  <button
                    onClick={() =>
                      setDraftRooms((a) => a.filter((_, j) => j !== i))
                    }
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            <div className="row">
              <button className="primary" onClick={applyDraft}>
                Apply to playground
              </button>
              <button onClick={() => setTab("design")}>
                Preview in editor
              </button>
              <button onClick={discardDraft}>Discard</button>
              <button onClick={reviewedWorkbook}>
                Download full trace Excel
              </button>
            </div>
          </div>
        )}
      </section>
      <section className="panel">
        <h2>Network logs</h2>
        <p>
          Import ZIP containing NetworkLog_*.csv, a CSV, or an Excel Logs sheet.
          GPS logs project after alignment.
        </p>
        <label className="upload">
          ⇪ Import ZIP / CSV / Excel
          <input
            type="file"
            accept=".zip,.csv,.xlsx"
            onChange={(e) => importLogs(e.target.files[0])}
          />
        </label>
        <div className="row">
          <input
            placeholder="Session ID"
            value={sessionInput}
            onChange={(e) => setSessionInput(e.target.value)}
          />
          <button onClick={loadSession}>Load session</button>
          <button onClick={browseSessions}>Browse</button>
        </div>
        {availableSessions.length > 0 && (
          <select
            aria-label="Available sessions"
            value=""
            onChange={(e) => setSessionInput(e.target.value)}
          >
            <option value="">Choose available session</option>
            {availableSessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id}
              </option>
            ))}
          </select>
        )}
        <small>
          Sessions load from the Node service’s data/sessions folder.
        </small>
        <hr />
        <Field
          label="KPI"
          value={metric}
          options={kpiOptions.map((k) => k.key)}
          onChange={setMetric}
        />
        <label className="check">
          <input
            type="checkbox"
            checked={logsVisible}
            onChange={(e) => setLogsVisible(e.target.checked)}
          />{" "}
          Show logs
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={logGrid}
            onChange={(e) => setLogGrid(e.target.checked)}
          />{" "}
          Aggregate to grid
        </label>
        <div className="form-grid">
          <Field
            label="Grid size (m)"
            type="number"
            value={gridSize}
            onChange={setGridSize}
          />
          <Field
            label="Aggregation"
            value={aggregation}
            options={["mean", "median", "min", "max"]}
            onChange={setAggregation}
          />
        </div>
        <div className="stat-row">
          <div>
            <strong>{currentLogs.length}</strong>
            <small>Floor samples</small>
          </div>
          <div>
            <strong>{sampledCells}</strong>
            <small>Sampled cells</small>
          </div>
          <div>
            <strong>{formatArea(sampledArea, unit)}</strong>
            <small>Measured area</small>
          </div>
          <div>
            <strong>
              {formatArea(Math.max(0, totalArea - sampledArea), unit)}
            </strong>
            <small>Unmeasured area</small>
          </div>
        </div>
        <h4>Threshold bands</h4>
        {metric === "rsrp" && (
          <RsrpLegendSource plan={plan} mutate={mutate} />
        )}
        {workspace === "wifi" ? (
          <WifiThresholdBands key={metric} plan={plan} mutate={mutate} ranges={metricRanges} metric={metric} />
        ) : (
          <>
        {metricRanges.map((r, i) => (
          <div className="threshold" key={i}>
            <input
              type="color"
              value={r.color}
              onChange={(e) =>
                mutate((p) => ({
                  ...p,
                  thresholds: {
                    ...p.thresholds,
                    [metric]: metricRanges.map((q, j) =>
                      j === i ? { ...q, color: e.target.value } : q,
                    ),
                  },
                }))
              }
            />
            <input
              type="number"
              value={Number.isFinite(r.min) ? r.min : ""}
              placeholder="−∞"
              onChange={(e) =>
                mutate((p) => ({
                  ...p,
                  thresholds: {
                    ...p.thresholds,
                    [metric]: metricRanges.map((q, j) =>
                      j === i
                        ? {
                            ...q,
                            min:
                              e.target.value === ""
                                ? -Infinity
                                : num(e.target.value),
                          }
                        : q,
                    ),
                  },
                }))
              }
            />
            <span>to</span>
            <input
              type="number"
              value={Number.isFinite(r.max) ? r.max : ""}
              placeholder="+∞"
              onChange={(e) =>
                mutate((p) => ({
                  ...p,
                  thresholds: {
                    ...p.thresholds,
                    [metric]: metricRanges.map((q, j) =>
                      j === i
                        ? {
                            ...q,
                            max:
                              e.target.value === ""
                                ? Infinity
                                : num(e.target.value),
                          }
                        : q,
                    ),
                  },
                }))
              }
            />
            <button
              type="button"
              className="threshold-remove"
              aria-label="Remove this band"
              title="Remove this band"
              disabled={metricRanges.length <= 2}
              onClick={() =>
                mutate((p) => ({
                  ...p,
                  thresholds: {
                    ...p.thresholds,
                    [metric]: metricRanges.filter((_, j) => j !== i),
                  },
                }))
              }
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className="threshold-add"
          onClick={() =>
            mutate((p) => {
              const bands = [...metricRanges];
              const last = bands[bands.length - 1];
              const unit = INDOOR_LOG_KPIS.find((k) => k.key === metric)?.unit;
              // a new band continues from the top of the last one (10 units wide)
              let start = Number.isFinite(Number(last?.max)) ? Number(last.max) : null;
              if (start === null) {
                start = (Number.isFinite(Number(last?.min)) ? Number(last.min) : 0) + 10;
                bands[bands.length - 1] = { ...last, max: start };
              }
              const end = start + 10;
              bands.push({
                min: start,
                max: end,
                color: "#2563eb",
                label: `${start} to ${end}${unit ? ` ${unit}` : ""}`,
              });
              return { ...p, thresholds: { ...p.thresholds, [metric]: bands } };
            })
          }
        >
          + Add row
        </button>
          </>
        )}
        <LogManager
          plan={plan}
          mutate={mutate}
          floorId={floorId}
          metric={metric}
          kpiOptions={kpiOptions}
        />
        <div className="row">
          <button onClick={() => setTab("design")}>
            View overlays in editor
          </button>
          <button
            className="danger-text"
            onClick={() => mutate((p) => ({ ...p, logs: [] }))}
          >
            Clear logs
          </button>
        </div>
      </section>
    </div>
  );
}

// RSRP bands follow the cellular RSRP legend until edited here; this says
// which legend, and puts it back after an edit.
function RsrpLegendSource({ plan, mutate }) {
  const own = Boolean(plan.thresholds?.rsrp);
  const carrier = rsrpLogCarrier(plan);
  const source = carrier
    ? `the cellular RSRP legend of ${carrierLabel(carrier)}`
    : "the 3.5 GHz NR RSRP legend";
  return (
    <small className="hint">
      {own ? (
        <>
          Your own bands. By default RSRP logs use {source}.{" "}
          <button
            type="button"
            onClick={() =>
              mutate((p) => {
                const { rsrp, ...rest } = p.thresholds || {};
                return { ...p, thresholds: rest };
              })
            }
          >
            Use cellular legend
          </button>
        </>
      ) : (
        <>
          Same bands and colours as {source}. Changes to that legend apply
          here too.
        </>
      )}
    </small>
  );
}

// Several floor drawings at once: chosen or dropped here, configured in the multi-floor import dialog.
function MultiFloorEntry({ openFloorBatch }) {
  const [over, setOver] = React.useState(false);
  if (!openFloorBatch) return null;
  return (
    <section
      className={`panel grid gap-2 border-2 border-dashed ${over ? "border-primary bg-success-soft" : "border-border"}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (e.dataTransfer.files.length) openFloorBatch(e.dataTransfer.files);
      }}
      data-multi-floor-entry
    >
      <h2>Building from floor drawings</h2>
      <p className="m-0 text-ui-sm text-text-secondary">
        Drop several pictures or PDFs here (or choose them) to make one floor per drawing or PDF page: names and levels
        are suggested from the file names, each drawing gets its own scale, then you review, align and import them in one step.
      </p>
      <label className="upload">
        ⇪ Import several floors (PNG / JPG / PDF)
        <input
          type="file"
          multiple
          accept="image/png,image/jpeg,application/pdf,.pdf"
          aria-label="Floor drawings for several floors"
          onChange={(e) => {
            if (e.target.files.length) openFloorBatch(e.target.files);
            e.target.value = "";
          }}
        />
      </label>
      <button type="button" className="justify-self-start" onClick={() => openFloorBatch([])}>
        Open the multi-floor import…
      </button>
    </section>
  );
}
