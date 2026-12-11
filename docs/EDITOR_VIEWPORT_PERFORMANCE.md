# Editor viewport performance

## What changed

The 2D plan now has a dedicated viewport controller in `src/components/planner/viewport/`. Wheel input is normalized across pixel, line, and page deltas, accumulated into animation frames, and applied as an exponential zoom around the pointer's world position. Drag panning is also frame-batched. Both paths update the SVG `viewBox` directly; panning and wheel zoom do not write to project data or rerender the planner on each input frame. The footer and ribbon zoom readout follow lightweight preview events, and the settled 2D zoom is synchronized to React only when another view needs it.

Label placement switches to a uniform-grid collision index for larger layouts. Small layouts retain the simpler original placement path. The spatial-index test compares the indexed result with the naive algorithm to preserve deterministic placement.

## Profiling method

Measurements used a headless Microsoft Edge session at 1920×1080, with a 60 Hz display emulation, the local Vite development server, and CDP input events. The test recorded animation-frame intervals, browser long tasks, and mutations below `.plan-svg`. Wheel profiles dispatched 24 events at 25 ms intervals for the 51-source floor and 12 events for the 1,000-AP floor. Panning profiles used 30 Ctrl+left pointer moves. These numbers compare the same machine and harness before and after the changes; they are directional development-build measurements, not production hardware benchmarks.

The 51-source scenario was the copied Ravinder Ground Floor (51 sources, 22 rooms, 1,254 SVG descendants). The large scenario was a deterministic 1,000-AP synthetic floor (5,616 SVG descendants) in a temporary database copy. The original project database was not edited.

## Results

| Scenario | Before | After |
| --- | ---: | ---: |
| 51 sources, 24 wheel events: average frame interval | 44.07 ms | 16.67 ms |
| 51 sources, 24 wheel events: p95 frame interval | 250.1 ms | 16.7 ms |
| 51 sources, 24 wheel events: long tasks | 15, 2,905 ms total | 0 |
| 51 sources, 24 wheel events: plan SVG mutations | 6,708 | 24 |
| 1,000 synthetic APs, 12 wheel events: average frame interval | 46.35 ms | 16.91 ms |
| 1,000 synthetic APs, 12 wheel events: p95 frame interval | 150.1 ms | 16.8 ms |
| 1,000 synthetic APs, 12 wheel events: long tasks | 12, 2,294 ms total | 0 |
| 1,000 synthetic APs, 12 wheel events: plan SVG mutations | 15,728 | 12 |
| 51 sources, 30 pan moves: average frame interval | 16.85 ms | 16.67 ms |
| 51 sources, 30 pan moves: plan SVG mutations | 32 | 15 |

Post-change 51-source wheel frames had a 16.8 ms maximum interval and no frame interval above 33 ms. The 1,000-AP post-change profile had a 33.4 ms maximum frame interval, with no long tasks. Pan p95 was 16.7 ms and no long tasks were observed.

## Automated checks

`node --test test/viewportMath.test.js test/labelLayout.test.js test/floorCableDisplay.test.js` passed. The production Vite build passed. The build reported its existing module-directive, `eval`, and large-chunk warnings.

The native CUA pipe was unavailable in this environment, so a native Tauri window could not be profiled here. Browser interaction was exercised through headless Edge's DevTools Protocol instead.
