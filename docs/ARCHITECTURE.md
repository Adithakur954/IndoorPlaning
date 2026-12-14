# Runtime architecture and computation ownership

This is the permanent ownership rule for Indoor Planner. Wi-Fi and Cellular
remain separate domains; they share only building geometry, project storage,
job orchestration and common UI infrastructure.

## Production boundary

| Responsibility | Runtime | Rule |
|---|---|---|
| React UI, editing, selection, highlighting and drawing | React/TypeScript | No engineering decisions; display service results. |
| AP placement optimisation | Rust simulation service | Jobs are submitted through the engineering API. |
| Wi-Fi capacity and load models | Rust/WASM or native Rust | The same capacity contract is used in browser and service. |
| Wi-Fi cable routing, rack/riser/PoE validation and connection ranking | Rust engineering service (target) | Ethernet/PoE only; never Cellular RF components. |
| Cellular graph, feeder routing and link-budget orchestration | Rust engineering service (target) | RF topology only; never Wi-Fi switches or PoE. |
| Cellular propagation or specialist scientific models | Python worker or suitable solver | Use Python where the model ecosystem requires it; Rust owns orchestration and contracts. |
| Drawing perception, OCR and image-to-floor reconstruction | Python/ONNX/native geometry helpers | GPU-backed inference where available; Rust geometry kernels only for measured hotspots. |
| Persistence and job state | Backend service/database | The browser keeps no authoritative engineering result. |

## Migration rule

The current Wi-Fi cabling implementation (`src/infra/wifi/design.js`) and
connection assistant are JavaScript reference implementations executed in a
Web Worker. They are intentionally kept until the Rust service equivalent is
implemented. The React layer calls a boundary (`requestDesign`) and must not
call routing internals directly.

Future Rust ports must be contract-first and behavior-preserving:

1. Freeze representative JSON fixtures from the current implementation.
2. Implement the Rust endpoint with the same input/output schema and explicit
   version field.
3. Run both implementations against the fixtures and compare routes, lengths,
   violations, PoE checks, rack assignments and recommendations.
4. Switch the client only after parity tests pass; retain a controlled fallback
   for development and diagnostics.
5. Keep UI-only work (hover state, highlighting, camera movement and formatting)
   in React/TypeScript.

No wholesale rewrite or silent change of engineering assumptions is allowed.
Every migration must preserve the existing result before improving performance.

## Current implementation status

- AP optimisation: Rust service endpoint.
- Wi-Fi capacity: Rust crate compiled to WebAssembly and native service code.
- Cellular prediction orchestration: Rust service with Python worker models.
- Cellular RF engine: Rust crate `rfcore/` (rf-core), compiled to WebAssembly
  for the planner (`src/infra/cellular/rf_core.wasm`, `npm run rf:build`) and
  linked natively by the service (`POST /api/cellular/rf`). It holds the
  port-aware signal flow (contract `rf-signal-flow` v1, equal to the JavaScript
  and Python engines on the shared fixtures and seeded random networks), the
  antenna feed rules and the Fix EIRP search. JavaScript builds the contract
  from the plan, lists the changes the catalogue allows as contract edits and
  explains the answer; the search itself runs in Rust in a Web Worker. Its
  answer is used only when the engine reproduces the design's own antenna
  powers, and the design it returns is confirmed with the design's calculation.
  Still in JavaScript: the contract builder (`rfSignals.js`), the legacy tree
  budget (`das.js`) and the area DAS design; the prediction worker still
  recomputes feeds with the Python twin.
- Image reconstruction: Python model pipeline with documented Rust geometry
  helpers.
- Wi-Fi cabling and nearby-connection ranking: JavaScript reference engine;
  Rust migration is the next compute-service task and is not claimed complete.

See the [project code guide](PROJECT_GUIDE.md), [Wi-Fi module guide](../src/infra/wifi/README.md),
and [Cellular module guide](../src/infra/cellular/README.md) for module-level
ownership.
