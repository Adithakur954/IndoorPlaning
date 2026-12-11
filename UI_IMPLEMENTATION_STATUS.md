# UI implementation status

## Implemented

- Compact, license-driven workspace navigation; single-workspace licenses open
  their licensed project library automatically.
- Project, recent, and favorite navigation, search, sorting, list/grid controls
  (list is the default), and compact project actions.
- Project actions include share, rename, duplicate, and confirmed delete.
- Dashboard hero removed; the sidebar carries a discreet application version.
- IDA share and import dialogs show project counts, extension, validation
  preview, and license compatibility.
- Outline SVG controls use accessible labels and tooltips; responsive styles
  collapse the sidebar at smaller widths.

## Follow-up verification

- Workspace selection and entitlement helpers cover Wi-Fi-only, Cellular-only,
  combined, expired, inactive, and feature-mixed project cases. The project API
  checks licenses before reads, writes, deletion, import, and export; the
  cellular simulation route is guarded before the general proxy.
- Import preview reports schema migration and unavailable prediction results.
- Build and test results are recorded in the project sharing status. The
  dashboard still needs a manual visual pass at supported desktop window sizes.
- The NSIS registration and icon resources are configured. The installer build
  stopped in desktop preparation because no publisher public key is present;
  the installer and double-click flow still need validation on Windows.
- The computer-use bridge was unavailable during this pass, so no manual
  screenshot review at multiple window sizes was completed.

## Cellular project-wide navigation — 2026-12-03

- Floor navigation is hidden on project-wide Settings, Network & RF, while the
  report dialog is open, and while the DAS part catalogue is open. The selected
  floor remains stored in the project plan.
- The design editor, DAS schematic, data panel, and their local state remain
  mounted while switching planner tabs; hidden views do not discard camera or
  editor selection state.
- Cellular wall-material defaults now offer the project's configured carrier
  frequencies. Wi-Fi retains its existing 2.4, 5 and 6 GHz reference choices.
- Production build passed. Computer-use visual inspection could not run because
  the Windows computer-use native pipe and browser host are unavailable here.

## RF multi-selection and alignment — 2026-12-11

- In the 2D plan's Select tool, dragging on empty space draws a marquee and
  selects RF source elements whose positions fall inside it. A click without a
  drag clears the selection. Shift-drag retains the general selection behavior
  for walls, rooms, furniture and sources.
- The marquee preview updates one SVG rectangle directly and commits selection
  once on release, avoiding a full plan render for every pointer movement.
- Multi-selected RF elements can be grouped, duplicated, copied or deleted.
  The selection panel also aligns all selected elements on one horizontal or
  vertical line, using the first selected element as the reference coordinate.
- Keep selection instructions out of the editor canvas; this behavior is
  recorded here for project context. A future straight-wire action needs a
  defined meaning (DAS cable between compatible ports or a visual line).
