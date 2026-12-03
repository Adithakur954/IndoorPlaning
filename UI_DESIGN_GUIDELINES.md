# UI design guidelines

Indoor Planner is a desktop engineering tool. Keep its interface compact,
quiet, and oriented around the project being edited. Retain the company logo and
the existing dark-teal/green product palette.

## Project library

- Show the project library immediately; do not use a promotional hero or a
  dashboard footer/status bar.
- Keep the company mark and product name in a narrow left sidebar. Put the
  version at the sidebar bottom in small, muted text.
- Build workspace navigation from the active license response. Keep project,
  recent, and favorite navigation below it.
- Start in list view. Search, sort, list/grid controls, import, and the primary
  New Project action belong in one compact toolbar above the project rows.
- Keep secondary project actions in outline icon buttons and the overflow menu.
  Delete lives in that menu and always asks for confirmation.
- At narrow widths, collapse sidebar labels while retaining tooltips and
  accessible names. Let toolbar controls wrap and keep project names visible.

## Visual and interaction rules

- Use existing Inter typography, thin neutral borders, restrained shadows, and
  consistent 7–10 px corner radii. Reserve teal fill for the primary action and
  selected navigation. Use cellular blue only as a workspace accent.
- Use consistent 1.5–1.8 px outline SVG icons. Do not use emoji as controls.
- Use the shared `AppIcon` component backed by named `lucide-react` imports for application controls. Keep technical RF equipment marks in the dedicated engineering symbol registry; generic interface icons must not replace them. `ProjectsPage` and `Nav3D` currently use `AppIcon`; migrate remaining editor, report, inspector and dialog controls as they are touched.
- Icon-only controls need an `aria-label`, a tooltip, and a visible keyboard
  focus ring. Use native buttons and details/summary where possible for
  keyboard interaction.
- Dialogs should have a clear title, short content, and aligned actions. Keep
  the IDA share/import dialogs compact. Prevent export dismissal while the
  archive is being built.
- Import preview must be based on a validated archive manifest and plan. A
  filename extension is a picker hint, never proof that the file is valid.

## Styling standards

- Tailwind CSS v4 is the default for new application UI. Use the configured
  `@tailwindcss/vite` plugin and tokens in `src/styles/theme.css`.
- Reuse shared controls from `src/components/ui/Controls.jsx` and the shared
  `Field` component before creating another button, field, badge, card, or
  dialog style.
- Avoid unnecessary global element selectors and ordinary inline styles.
  Prefer semantic tokens and explicit Tailwind class maps for state variants;
  do not build class names dynamically.
- Keep remaining application rules in `src/styles/legacy.css` and migrate
  them when their module is edited. Do not remove legacy rules until all
  consumers have been checked.
- Keep specialized CAD, SVG, canvas, heatmap, cable, and prediction styling in
  `src/styles/engineering.css` where values depend on geometry or signal data.
  Preserve dynamic colors and positions in their existing engineering model.
- `src/styles/base.css` contains only the small global reset and focus rule.
  `src/styles/tailwind.css` defines the CSS layer order and scoped source scan.
- Avoid introducing another styling framework or a parallel component theme.

## License behavior

- Show only workspaces returned by the active license status endpoint.
- A single workspace is selected automatically. With multiple entitlements,
  show each as a switchable navigation item.
- The activation gate remains authoritative for expired/inactive licenses.
  Server project APIs and import/export must enforce the same entitlements as
  the UI.
