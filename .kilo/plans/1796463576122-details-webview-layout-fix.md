# Fix broken (overlapping) layout in the extension details webview

## Objective

When opening the details panel of a specific extension in the `pvmp` extension, the
webview is "completely broken": items overlap over each other. Fix the layout so the
details view is stable for any extension (long descriptions, long READMEs/CHANGELOGs,
missing icons, narrow panel widths), and make the webview immune to raw HTML
(`<style>`, `<script>`) injected from README files.

## Analysis — root causes

Relevant files: `media/css/main.css`, `src/views/detailsPanel.ts` (server-side HTML in
`_getHtmlForWebView`), `media/js/webview.js` (no changes needed), toolkit
`@vscode/webview-ui-toolkit` (`vscode-panels`/`vscode-panel-view` shadow DOM).

1. **Fixed grid rows, no overflow handling.** `.container` is capped with
   `max-height: 100vh` and rows `130px 1fr 1fr`. The `.head` row is hard-fixed at
   130px, but `.head-info` stacks title + version dropdown, publisher, an _unbounded_
   description, and action buttons. Any long description overflows the 130px box and
   paints over the panel row below (grid items overflow visibly — no clipping, no
   scroll). → overlap.
2. **README/CHANGELOG panel cannot scroll.** The only constraint is
   `max-height: 68vh` on `vscode-panel-view` (line 140–142 of `main.css`, with the
   comment `BUG: fix once vscode-panel supports inbuilt overflow`). The
   `vscode-panel-view` host (shadow CSS: `display:flex`, no overflow clipping) grows
   with the markdown and paints over the `.info` column and the page bottom. Long
   READMEs (e.g. Kilo Code) trigger it; short ones don't → "breaks for a specific
   extension".
3. **No page-level scroll setup.** `body` UA margin (8px) is not reset and the
   container uses `max-height` instead of growing, so overflowing content cannot
   simply make the document scroll.
4. **Content injection (latent, user-approved hardening).** `markdown-it` runs with
   `html: true` and the document declares no CSP of its own, so raw `<style>`/markup
   from a README can enter the webview document and break the layout for certain
   extensions. Decision (user): keep `html: true` and add an explicit CSP that blocks
   inline styles/scripts from README content.

Toolkit facts verified in `node_modules/@vscode/webview-ui-toolkit/dist/panels/*.js`
and `@microsoft/fast-foundation`: `vscode-panels` shadow host is `display:grid` with
`grid-template-rows: auto 1fr` (row 2 = `.tabpanel`, `position:relative`);
`vscode-panel-view` is a slotted child of `.tabpanel` whose `:host` is
`display:flex`. Therefore, if `vscode-panels` gets a definite height, the
`height: 100%` chain `vscode-panel-view → (flex stretch) → .markdown-body` works and
gives the tab content a real scroll area.

## Decisions

- Keep markdown `html: true`; add a CSP `<meta>` (user choice).
- README/CHANGELOG area gets an internal scrollbar (viewport-relative height); the
  rest of the page (head, info) grows with content and the document scrolls.
- Add a narrow-width fallback (stacked single-column layout) for small panel widths.

## Implementation Plan

### Step 1 — Fix the layout CSS (core overlap fix)

**Objective**
Make the details webview layout content-driven: no fixed-height rows that clip or
overlap, an internally scrolling README/CHANGELOG panel, document-level scrolling,
and a stacked layout for narrow panels.

**Motivation**
Root causes 1–3 above. This step alone removes the visible overlap for any content.

**Files to Read**

- `media/css/main.css` (entire file)
- `src/views/detailsPanel.ts` (the `_getHtmlForWebView` HTML template, lines ~109–208)
  — to understand which classes/elements exist; no structural HTML changes needed.

**Files to Modify**

- `media/css/main.css` (all changes below)
- `src/views/detailsPanel.ts` (one small conditional for the icon, see Tasks 7)

**Tasks**

1. Add a body reset at the top of `main.css`:
   ```css
   body {
     margin: 0;
   }
   ```
2. `.container`: remove `max-height: 100vh`, `margin-top/margin-right/margin-left`;
   use
   ```css
   .container {
     display: grid;
     grid-template-columns: 1fr 1fr 1fr 1.2fr;
     grid-template-rows: auto auto;
     gap: 1em;
     grid-template-areas:
       'head head head head'
       'panel panel panel info';
     min-height: 100vh;
     box-sizing: border-box;
     padding: 1em 10vw 2em;
   }
   ```
   (rows become content-sized; two rows instead of three; the `1em` gap replaces the
   old `margin-right: 1em` hack on `vscode-panels`.)
3. Add `min-width: 0;` to both `.panel` and `.info` (prevents wide markdown
   `<pre>`/tables from blowing out the grid tracks horizontally).
4. `.head`: replace the fixed 3×`1fr` row subgrid with a single content-sized row:
   ```css
   .head {
     display: grid;
     grid-template-columns: 140px 1fr;
     grid-template-areas: 'img head-info';
     align-items: start;
     column-gap: 1em;
     grid-area: head;
   }
   ```
5. `.img img`: preserve aspect ratio inside the 140px column:
   ```css
   .img img {
     max-height: 115px;
     max-width: 140px;
     width: auto;
     height: auto;
   }
   ```
6. Panel internal scrolling (replaces the `max-height: 68vh` hack on
   `vscode-panel-view`, lines 140–142 — delete that rule and its BUG comment):
   ```css
   .panel vscode-panels {
     height: 72vh;
     min-height: 320px;
   }
   .panel vscode-panels vscode-panel-view {
     height: 100%;
   }
   .markdown-body {
     height: 100%;
     overflow-y: auto;
   }
   ```
   Also delete `.panel vscode-panels { margin-right: 1em; }` (superseded by the
   container `gap`). Do not touch the other rules in that block if any remain.
7. `src/views/detailsPanel.ts` in `_getHtmlForWebView`: only emit the icon when it
   exists, so extensions without an icon don't show a broken-image placeholder:
   ```html
   <div class="img">${ext.assets.image ? `<img src="${ext.assets.image}" alt="" />` : ''}</div>
   ```
   (keep the `<div class="img">` wrapper so the grid areas stay intact).
8. Append a narrow-width fallback at the end of `main.css`:
   ```css
   @media (max-width: 760px) {
     .container {
       grid-template-columns: 1fr;
       grid-template-areas: 'head' 'panel' 'info';
       padding: 1em 4vw 2em;
     }
     .head {
       grid-template-columns: 100px 1fr;
     }
     .img img {
       max-height: 90px;
       max-width: 100px;
     }
     .panel vscode-panels {
       height: 60vh;
     }
   }
   ```

Do not touch: `.head-info` rules, `.version-dropdown`, tags, `.info` internals,
`[data-theme='dark']` rule, `webview.js`, `package.json`.

**Dependencies**

- None (independent of Step 2). Toolkit shadow-DOM behavior already verified above.

**Expected Output**

- Long descriptions push the layout down instead of overlapping the panel.
- README/CHANGELOG tabs scroll inside a ~72vh area; DETAILS/CHANGELOG switching works.
- Long pages scroll; nothing is clipped or painted over another element.
- Narrow panels stack head → panel → info.

**Verification**

- `npm run build:check && npm run lint && npm run format:check` all pass.
- Manual (F5 "Run Extension"): add a source directory containing sample `.vsix`
  files; open details for (a) an extension with a long description + long README,
  (b) one without an icon, (c) one without README/CHANGELOG. Verify: no overlaps in
  head/panel/info; tab content scrolls internally; both tabs render; install/update
  buttons still clickable; resize the editor column narrow (<760px) and wide — no
  overlap in either case. Inspect with _Developer: Toggle Developer Tools_ if needed.

**Build**

- Run `npm run build:check` (and `lint`, `format:check`); fix any errors introduced
  by this step before finishing.

**Risks**

- The `height: 100%` chain through the toolkit's shadow DOM (`.tabpanel` → slotted
  `vscode-panel-view` → flex-stretched `.markdown-body`) is expected to work but is
  not covered by tests. If the tab area does not scroll internally during F5
  verification, apply the fallback: `.panel vscode-panels vscode-panel-view {
position: absolute; inset: 0; }` (containing block is the toolkit's
  `position:relative` `.tabpanel`) and re-verify.
- 72vh panel height is a judgment call; adjust the vh value only if verification
  shows it looks wrong.

**Instructions for the Subagent**

- Implement only this step; do not add features (no new settings, no HTML
  restructuring, no CSP changes — that is Step 2).
- Keep changes minimal and scoped to the two files listed.
- Verify behavior via the F5 Extension Development Host before finishing.
- Build the project (typecheck/lint/format) at the end of the step and resolve any
  errors you introduced.
- If any toolkit/layout behavior is unclear, read the toolkit sources in
  `node_modules/@vscode/webview-ui-toolkit/dist/panels/` instead of guessing.

### Step 2 — Add a Content-Security-Policy to the details webview

**Objective**
Block raw `<style>` and `<script>` (and other remote content) injected from README
markdown while keeping our own CSS/JS bundles working. Keeps `markdown-it`
`html: true` (user decision) without letting README HTML affect the page.

**Motivation**
Root cause 4. With `html: true`, a README containing `<style>body{...}</style>`
would currently be parsed into the webview document (only VS Code's implicit default
CSP stands in the way, which is version-dependent). Declaring our own CSP makes the
isolation explicit and version-stable.

**Files to Read**

- `src/views/detailsPanel.ts` (`_getHtmlForWebView` head section, lines ~109–117; the
  nonce is already computed via `getNonce()` at line 92)
- VS Code docs for reference if in doubt (WebFetch):
  https://code.visualstudio.com/api/extension-guides/webview (section "Content
  security policy") — `webview.cspSource` is the documented placeholder for the
  webview's local-resource scheme (`vscode-resource:` for local webviews).

**Files to Modify**

- `src/views/detailsPanel.ts` only: insert a CSP `<meta>` into the generated
  document `<head>`, right after `<meta charset="UTF-8" />`:

  ```html
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; img-src ${webview.cspSource} data: blob:; font-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src ${webview.cspSource} 'nonce-${nonce}';"
  />
  ```

  Rationale per directive:

  - `style-src ${webview.cspSource}` (no `'unsafe-inline'`): loads
    `media/css/main.css` + `out/github-markdown.css` (both `vscode-resource:`),
    blocks README `<style>` blocks and inline `style=` injection. The toolkit's
    web components style themselves via CSSOM (adopted style sheets), which is
    CSP-exempt, so components keep working.
  - `script-src ${webview.cspSource} 'nonce-${nonce}'`: loads `out/webview.js`
    (already nonced), blocks any README `<script>`.
  - `img-src ${webview.cspSource} data: blob:`: base64 extension icons (`data:`)
    keep working.

  Do not change `getNonce()`, the `<script>` tag, `markdown-it` options, or any
  other file.

**Dependencies**

- Step 1 completed (independent change, but verify the combined result).

**Expected Output**

- Webview renders identically to Step 1 for all sample extensions.
- A README containing `<style>`/`<script>` blocks cannot alter the webview
  (console will show CSP violation messages for the blocked items — that is the
  intended behavior).

**Verification**

- `npm run build:check && npm run lint && npm run format:check` pass.
- F5 host: reopen the details panel for the Step 1 sample set; confirm head/panel/
  info layout, internal tab scrolling, version dropdown, and all action buttons
  still work (CSP can silently break components — check `vscode-button`,
  `vscode-tag`, `vscode-panels` tabs + active indicator, `vscode-divider`,
  `vscode-link`).
- Create (or find) a sample `.vsix` whose README contains a `<style>` block (e.g.
  `body{background:hotpink}`) and a `<script>` tag; open its details: background
  must be unchanged, no script effect, only CSP-violation console entries.

**Build**

- Run `npm run build:check` (and `lint`, `format:check`); resolve any errors
  introduced by this step.

**Risks**

- If a toolkit component breaks under the strict `style-src` during verification
  (e.g. panel tab active-indicator animation), do **not** silently add
  `'unsafe-inline'` (that would re-allow README `<style>` injection). Instead,
  report the specific violation to the user with evidence before choosing between
  relaxing `style-src` or switching to `html: false`.
- CSP behavior is per-WebView-document; the meta is regenerated on every
  `update()` (new document, new nonce used consistently in the same document) — no
  state issues expected, but confirm panel _revive_ after window reload still works
  (F5 → reload window → click a tree node).

**Instructions for the Subagent**

- Implement only this step; do not rework Step 1's CSS.
- Keep the diff to the single `<meta>` insertion (plus whitespace/formatting if
  Prettier requires it).
- If VS Code API behavior (e.g. `webview.cspSource` value) is unclear, WebFetch the
  official docs rather than assuming.
- Verify with the F5 host including the hostile-README sample; check the webview
  DevTools console for unexpected CSP violations beyond the intentional ones.
- Build the project (typecheck/lint/format) at the end and resolve any errors you
  introduced.

## Completion Criteria

- Both steps done; `npm run build:check && npm run lint && npm run format:check`
  pass.
- F5 verification (Step 1 + Step 2 checklists) shows: no overlapping elements for
  long/short content, missing icons, missing READMEs; README/CHANGELOG scroll
  internally; narrow and wide panel widths OK; hostile README HTML has no effect.
- No unrelated refactoring; no new settings/commands; `out/` never hand-edited.
