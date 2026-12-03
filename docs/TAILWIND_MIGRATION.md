# Tailwind CSS migration

## Installation and Vite configuration

The application uses Tailwind CSS `4.3.5` and `@tailwindcss/vite` `4.3.5` as
development dependencies. `vite.config.js` retains the customer viewer plugin,
API proxies, and server configuration, and adds the Tailwind Vite plugin.

`src/main.jsx` loads `src/styles/tailwind.css`. That entry imports Tailwind's
theme and utilities separately and intentionally omits Preflight, so existing
browser defaults and the legacy UI are not reset. It declares this cascade:

1. Tailwind theme variables
2. Minimal base styles
3. Legacy application CSS and Cellular Reports CSS
4. Engineering visualization CSS
5. Tailwind utilities

Source scanning is restricted to `src/components`, `src/routes`, and `src/App.jsx`.
Workers, project data, Python/Rust outputs, `dist`, and desktop build directories
are outside that source set. Add a new application source directory to
`src/styles/tailwind.css` when it starts using Tailwind classes.

## Design tokens

`src/styles/theme.css` maps the existing palette to Tailwind v4 theme tokens:
primary teal and hover teal, secondary green, app and panel backgrounds,
borders, text hierarchy, muted text, success/warning/error states, disabled
surfaces, focus, and overlays. It also defines the Inter font, compact UI text
sizes, radii, shadows, and spacing steps. The font remains `Inter Variable`.

Use semantic classes such as `bg-primary`, `text-text-secondary`,
`border-border-soft`, `text-error-strong`, and `outline-focus`. Keep state styles
as explicit class maps; do not assemble Tailwind class names from data values.

## Styling file responsibilities

- `src/styles/tailwind.css`: Tailwind imports, layer order, source paths.
- `src/styles/theme.css`: shared design tokens.
- `src/styles/base.css`: root font/color/background, box sizing, body margin,
  and visible keyboard focus.
- `src/styles/legacy.css`: application styles not yet migrated.
- `src/styles/engineering.css`: geometry and data driven SVG labels, nodes,
  cable handles, and signal annotations.
- `src/components/planner/CellularReports.css`: existing report dialog rules,
  imported into the legacy layer to keep its precedence predictable.

## Shared UI components

`src/components/ui/Controls.jsx` provides Tailwind styled `Button`,
`IconButton`, `Input`, `Select`, `Textarea`, `Checkbox`, `Badge`, `Dialog`,
`Tooltip`, `Card`, `SectionHeader`, and `EmptyState` components with common
variants, focus treatment, loading/disabled behavior, and native dialog
keyboard behavior. `src/components/ui/Field.jsx` keeps its engineering-unit
conversion behavior and now uses the shared Tailwind input and select controls.

## Migrated module

The BTS settings summary/dialog, equipment details, BTS output power fields,
radio-unit cards and forms, status and validation badges, reorder/duplicate/on-off
controls, searchable option menus, and custom option add/edit/delete actions now
use Tailwind classes and shared controls. The option menu is rendered as a
manual Popover in the document top layer, positioned from the field, so dialog
scroll containers and sidebars do not clip it. Search, Enter/Escape handling,
and arrow navigation among results are retained or supported.

The now-unused BTS/radio-unit/option-picker CSS was removed after checking
component and source usage: 68 exclusive CSS rules. Existing shared `.field`,
`.hint`, and other selectors remain for components outside this migration.

### Physical RF port controls

`src/components/planner/PortControls.jsx` (port picker, port manager, cable
endpoints, antenna port count) and the radio unit port rows in
`RadioUnitsEditor.jsx` were written in Tailwind from the start, using the
existing tokens and the shared `Button`, `Input`, `Select`, `Checkbox` and
`Badge` controls. They add no legacy CSS.

## Baseline audit

Before changes, `src/style.css` contained 5,393 lines and the built production
CSS asset was 95.20 kB (19.45 kB gzip). The audit found 104 repeated selector
names (118 repeated occurrences), including responsive or state overrides and
several duplicate layout selectors such as `.sidebar`, `.alignment-setup`, and
`.dashboard-toolbar`. Thirteen direct global element selectors were present
across the root, universal, body, button/input/select/textarea, headings,
paragraphs, and small text.
These are documented for staged cleanup rather than removed globally.
The sheet contained 11 media blocks spanning maximum widths of 680, 720, 750,
900, 950, 1,100, and 1,280 pixels, plus a 650-pixel height breakpoint. The old
cascade depended on stylesheet import order, selector specificity, and repeated
responsive/state rules. The new layer declaration gives the legacy rules,
engineering exceptions, and utilities an explicit order.

After migration, the legacy stylesheet is `src/styles/legacy.css` at 4,872
lines, 521 lines fewer than the baseline file. Twenty-three geometry-dependent
rule blocks were moved into `src/styles/engineering.css` (112 lines). The
migrated module's removed rules are not duplicated in the new Tailwind classes.
Unverified legacy selectors were left in place; only the three migrated
components' exclusive selectors were removed.

The final production CSS is measured by `npm run build` and recorded below.
Tailwind's generated utilities can make the compressed asset slightly larger
while the shared utility framework is introduced; later module migrations can
remove more legacy CSS.

## Engineering styling exceptions

Do not convert data-dependent positions, cable paths, SVG coordinates, floor
geometry, dynamic feed colors, heat maps, Three.js materials, or prediction
overlays into generated Tailwind classes. Those values remain in SVG attributes,
CSS variables, or the engineering renderer. `engineering.css` holds rules for
SVG label halos, DAS schematic nodes/edges, RF labels, and cable handles; other
CAD and visualization rules remain in `legacy.css` until their own modules are
migrated.

## Remaining legacy styling and migration order

Do not remove remaining legacy rules based only on a search of one file. Some
styles are selected by SVG elements, conditional render paths, media queries,
or classes assembled by older modules. Migrate one module at a time and check
all consumers before removing its CSS. Suggested order:

1. Shared planner fields and dialogs where they are next touched.
2. DAS inspector and design-plan controls, keeping geometry rules in the
   engineering layer.
3. Cellular report settings and other RF panels.
4. Floor editor and 2D/3D toolbars after visual comparison at desktop and
   narrow window sizes.
5. Project library and remaining global selectors after a whole-app audit.

## Verification and known limitations

Baseline results on Node.js `v24.16.0`: 724 passed, 0 failed, 1 skipped out of
725 tests. Baseline production build succeeded. After migration, 724 passed,
0 failed, and 1 was skipped out of 725 tests; the production Vite build
succeeded. The CSS bundle is 102.54 kB (21.38 kB gzip), compared with the
baseline 95.20 kB (19.45 kB gzip). The new utility framework adds 7.34 kB
(1.93 kB gzip) while both styling systems coexist.

Interactive window verification was attempted using the installed Windows
computer-use runtime. Its native pipe was unavailable on the initial attempt
and after the documented retry/reset, so no after screenshot or interactive
claim is recorded. Browser checks for dropdown clipping, add/edit/delete, and
keyboard behavior remain to be completed when the runtime is available.

`npm run desktop:build` reached the Tauri before-build hook and stopped because
the local publisher public key is not configured. The build script requires
publisher keys under `licensing-private` or
`DESKTOP_LICENSE_PUBLIC_KEY_FILE`; none was created for this styling task.
This is an environment signing/configuration blocker, not a Tailwind compile
failure. `npm install` also reported six dependency audit advisories (2
moderate, 3 high, 1 critical); no broad dependency audit fix was applied.
Existing JavaScript/CSS module and large-chunk build warnings remain.
