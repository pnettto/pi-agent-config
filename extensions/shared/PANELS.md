# Shared panel UI

`panel.ts` is the shared source of truth for full-screen extension panels, based on
`/extensions`. Import it; do not copy it or maintain a private palette.

## Adoption

- `/extensions` and `/tools`: split layout, full-screen positioning and common key decoding; domain-specific settings/loading behavior
  remains in the manager.
- `/tool-calls`: shared browser, chrome, search, focus and navigation. The extension
  supplies tool-call data, detail content, error filtering and Markdown export.
- `/m`: shared browser with **In Focus** above the other available models.
  Search spans both sections, `f` toggles the highlighted model's membership,
  and Enter switches and saves the model and effort. Pin preferences live in
  local global settings.
- `/perms` (and the `--perms-allow` startup picker): shared browser over a draft;
  Space toggles, `e` expands per-item rows, `a`/`t`/`n` presets, Enter applies,
  Esc discards.
- `/conf`: shared chrome, search header, dimensions and positioning; retains native
  setting/submenu adapters. Tab changes list/detail focus.
- Explorer and Git changes: shared centered positioning, dimensions, accent chrome,
  title/status/help rows and selection styling. Both use attached previews in a single
  full-screen surface with the file list on the left and the selected file/diff preview on the
  right, with independent scrolling. Right focuses the preview; Left returns to the list. Domain controls and existing
  minimum terminal widths are preserved; these layouts do not yet add search.
  Explorer’s `z` toggles a document-only Zen reader, hiding the tree. All panels
  hide the conversation and input dock; Zen further narrows the document to a
  reading column
  capped at 100 content columns plus its gutter, with two blank rows above/below
  the reader (reduced on short terminals). `z`/Esc/Left/`q` restores the
  previous pane and reading position; Ctrl+F closes it. Zen retains the themed
  preview renderer and scrolling, and remains visible on narrow terminals. Reader
  panes claim only mouse-wheel events; presses/drags/releases pass through to Pi’s
  native text selection/copy and OSC 8 Markdown link activation. Tree clicks
  remain handled by the explorer.
  Git's `d` shortcut switches and saves inline/side-by-side diff layout; the same
  preference is exposed under Git Changes settings. Split diffs align old/new
  lines and share scrolling/hunk navigation, with inline fallback for narrow
  preview panes and combined merge diffs.
- `/btw`: shared centered conversation surface with pinned follow-up input,
  streaming status and help; retains Markdown rendering and private side-thread
  history. `/btw` without text opens the panel immediately; the first question
  is typed in its input, with no inline dialog or model request until submission.
  Uses the same theme/chrome rather than a separate tinted palette.
- Questionnaire: shared centered form surface, bounded scrolling body, highlighted
  selection, pinned progress/help, question tabs and nested free-text editor.
  PageUp/PageDown scroll long prompts/options; selection and editor cursor are
  kept visible. Escape leaves free-text editing before cancelling the form.
- The small clock overlay is not an interactive panel and is outside this kit.

Changes to shared code affect adopters after `/reload` (or restart), with no edits
to consumers. They do not hot-update an already-open panel, or affect unmigrated
panels. Specialized actions are intentionally not shared. This is a small internal
kit, not a second renderer or a general-purpose application framework.

## Split layout (list + details)

Every list/detail panel uses the explorer / Git changes look via `renderSplit`:

- `splitLayout(width, host)` → `{ narrow, left, right, leftInner, rightInner, body }`.
  The list box is `PANEL.listWidth` (40) columns (≥ 24, ≈ 34% on smaller screens).
- List box: `splitHeading(theme, inner, title, search, searching)` row (bold title,
  `/ search` or `filter: …` on the right), rows built with `splitItem` (one-space
  indent, highlighted when selected in the focused box, underlined otherwise, optional
  right-aligned suffix) and `splitSection` (bold muted group label, optional count),
  then a muted status row (`n / m`) and a short help row.
- Detail box: notched tab title (`DETAILS · name`, `● ` prefix while focused), a muted
  facts row, content indented by one space, a status row (domain status + scroll
  position) and a help row with domain keys.
- Narrow terminals render only the focused box at full width.

`createBrowserPanel` renders this way (optional `detailTitle` and `facts` hooks);
`/extensions`, `/tools`, `/conf` and `/ctx` call `renderSplit` directly.

## Dialogs and approval cards

`dialogs.ts` (no runtime imports; loads `panel-dialog.ts` lazily) replaces
`ctx.ui.select/confirm/input/editor` with `panelSelect/panelConfirm/panelInput/
panelEditor/panelView`, or `panelUi(ctx)` / `withPanelDialogs(ctx)` for helpers
that call `ctx.ui` themselves. The first title line becomes the card tab, the rest a
scrollable body. Cards render at ≤ `PANEL.cardWidth` (96) columns through
`panelCard(component, host)`, which centres them inside `panelScreen` + `panelOverlay`;
the component's `render(width, maxHeight)` receives the available height. Gate cards
(`gate-card.ts`) use the same wrapper. Non-TUI modes use the native dialogs.

## Design contract

- Full-screen surface: every terminal cell is covered, including the conversation,
  input dock and side margins. Center the body horizontally, capped at 180 columns;
  use the available height with two blank rows above/below (reduced on tiny screens).
  There is no 55-row cap or input-dock reserve. Dock growth does not change panel
  geometry. Keep pinned help/status/input rows inside the body.
- Wrap each custom component in `panelScreen(component, () => host)` and pass
  `panelOverlay(() => host)` to `ui.custom`. The latter retains Pi’s overlay API
  internally for lifecycle/focus, but always allocates the entire screen, not a
  floating box. Getters recompute width and height on resize. The wrapper pads all
  blank cells, preserves focus/input/disposal, and translates mouse coordinates
  into the centered body. Leave padding mouse gestures unhandled for selection.
- Use the injected Pi theme: accent borders/headings, muted hints, text on
  user-message background for selection, semantic success/warning/error states.
- Title at top-left; search at top-right, separate row below the title under
  68 columns. Keep cursor markers and forward focus to the search input.
- Two panes on wide terminals. On narrow terminals, display the focused pane.
- Arrow keys or j/k navigate; Enter/right focuses details, left returns to list;
  Tab/Shift+Tab changes focus. Respect injected select/cancel keybindings.
- `/` starts search; Enter/Escape leaves search without closing the panel.
  Backspace outside search clears the filter. Escape leaves details before closing.
- Browser details support Shift+arrows (five lines) and PageUp/PageDown.
- Status and contextual key hints sit at the bottom. Bound all output by visible
  terminal columns, including ANSI, wide characters and tiny terminals.

## Retro look (`ornament.ts`)

Every chrome frame uses `ornament.ts` (interface documented and frozen at the top of
the file): a stepped xterm-256 gradient border (accent → success), a notched title tab
in the top border on wide layouts (`chrome.title()` moves the label there automatically,
or pass `chrome.border(true, label)`), a short divider pulse and a faint unfocused pane
in the browser, and a ~150 ms centre unfold when a `panelScreen` opens. Call
`panelDismiss(done)` instead of `done()` to collapse before closing; input is ignored
while collapsing. Motion is off in tests and non-TTY output. Preview any panel with
`node scripts/visual-preview.mjs <panel>`; snapshots live in `extensions/tests/__snapshots__`
(`UPDATE_SNAPSHOTS=1 node --test tests/visual.test.mjs`).

## New browser panels

```ts
import { createBrowserPanel, panelScreen, panelOverlay } from './shared/panel';

let panelHost: Parameters<typeof createBrowserPanel>[0] | undefined;
await ctx.ui.custom<void>((tui, theme, keys, done) => {
  panelHost = tui;
  return panelScreen(createBrowserPanel(tui, theme, keys, done, {
    title: 'Example',
    group: 'Items',
    items: () => records,
    label: item => item.name,
    searchText: item => `${item.name} ${item.description}`,
    details: item => [theme.bold(item.name), '', item.description],
  }), () => panelHost);
}, panelOverlay(() => panelHost));
```

Guard TUI-only commands with `ctx.mode === 'tui'`. Keep file writes, network calls
and other domain actions in the extension, never in the rendering function.
`details` returns logical lines; the browser wraps them to the detail width.
Optional `status`, `help`, and `action(data, filteredItems)` customize domain
feedback/actions. Return true from an action when the browser should reset its
selection and detail scroll (for example after changing a filter).

For specialized layouts, reuse `panelChrome`, `panelKey`, `panelScreen` and `panelOverlay`.
`panelPage(chrome, title, bodyLines, {offset, focusLine, bottom})` provides a
scrollable conversation/form body with pinned bottom rows; returns the rendered
lines, clamped offset and viewport height. Body lines should already be wrapped.
Forward focus to nested Input/Editor components, and invalidate cached output on
width, height or theme changes. Pass the live host to
`panelChrome(theme, width, tui.terminal.rows, tui)` and include the returned
`chrome.height` in render cache keys so the body reflows on terminal resize.
Prefer adding a shared capability over copying the browser. Do not force trees,
conversations or forms into a list/detail layout; use the shared page surface
for those layouts. Configuration forms retain their own nested states.

Run `node --test extensions/tests/panel.test.mjs
extensions/extensions-manager/extensions.test.mjs extensions/tests/conf.test.mjs`
from the repository root. Tests cover themes, resizing, search, focus, scroll,
Escape, command naming, error filtering, export and existing manager behavior.
Real Pi fullscreen-renderer integration tests check that panels mask the live
conversation/input dock through input growth and resize, retain centered padding,
reflow questionnaire footers, and preserve native text selection and links.
