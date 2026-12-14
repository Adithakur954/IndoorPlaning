# Prediction Legend and Room Marquee Selection

## Prediction area basis

The cellular legend reads the active floor and carrier map through the same `cellularMapStatistics` calculation used by the prediction report. It selects `bestDbm` for RSRP and `bestSinrDb` for SINR, after applying the active Best path or Total RSRP view. The displayed ranges and colours come from the active map ranges.

Cell areas use the map's actual grid step and the prediction area's shared `cellWeights` mask. The mask clips partial boundary cells and accounts for holes and exclusions. A band's share is its evaluated square metres divided by valid evaluated area (valid signal plus no-signal area). No-signal area is shown separately; invalid KPI area is excluded from the denominator and labelled as unavailable. Excluded, outside-boundary and unevaluated area is not treated as poor signal. Floor statistics are shown for the active floor and are not combined across floors or unrelated carriers.

The percentage, square-metre and square-foot selector defaults to percentage and persists with the existing legend preference. Statistics are cached by map, floor mask, metric, threshold and ranges; viewport changes and the selector do not alter prediction results.

## Selection gestures

- Plain drag starts an RF-only selection. It can start on empty plan space, room fills, prediction overlays or imported floor drawings. Only RF source objects on the active floor are selected.
- Shift+drag starts general plan selection, including from inside a room.
- A room-body press waits for 5 CSS pixels of movement. A shorter gesture selects the room; a longer gesture starts the appropriate marquee without moving the room.
- Alt+drag a selected room body moves the room. Equipment and architectural handles keep their existing drag interactions. Active pan and drawing/cable handlers keep priority.
- Escape, pointer cancellation, tool changes, floor or viewport changes, and window focus loss clear an unfinished marquee without applying a selection.

Selection changes UI state only; existing bulk actions continue to apply project edits when invoked.

## Verification

- `node --experimental-test-module-mocks --test test/cellularReportStatistics.test.js`: 17 passed, including the new area-weighted RSRP/SINR band test with a partial cell and no-signal area.
- `npm.cmd test`: 1,027 tests; 1,020 passed, 7 skipped, 0 failed. The first attempt lacked the generated RF WASM file; after building it, the complete suite passed.
- `npm.cmd run build`: passed with the generated RF WASM included. Vite emitted existing module-directive, dynamic chunk and large chunk warnings.
- `npm.cmd run rf:build`: passed after installing the standard `wasm32-unknown-unknown` Rust target. Its dependency download required network access.
- Browser interaction/screenshots: the repository's `scripts/e2e-cad-browser.mjs` was extended with inside-room plain and Shift marquee, room-click, Escape and middle-pan checks. The run could not connect to Chrome's DevTools WebSocket. The Computer Use host also reported that its browser access host was unavailable. No interactive screenshots were captured; these checks remain to be rerun in a browser-enabled environment.

## Known verification limits

This environment could run the unit suite and production build, but could not complete live browser interaction or visual checks. There are no automated browser results for the cellular legend's floor/carrier switching or the pointer interaction regressions in this run.
