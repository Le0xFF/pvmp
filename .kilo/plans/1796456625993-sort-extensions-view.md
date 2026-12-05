# Plan: Sort button for the Private Marketplace tree view

## Objective

Add a sort button to the title bar of the `pvmp-extensions` tree view that opens a
quick pick with multiple sort options: **A-Z**, **Z-A**, and **Recently updated**
(plus an "Original order" option to revert to the default). The choice is persisted
in a new `privateMarketplace.sort` setting (user/global target) and applied every
time the tree view data is loaded.

## Resolved design decisions (from user)

| Decision              | Choice                                                                                                                                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| UI                    | New icon button `pvmp.sort` in the view's title menu (alongside `pvmp.batchUpdate`, `pvmp.openSettings`, `pvmp.addSource`, `pvmp.refresh`); clicking it opens `vscode.window.showQuickPick` with the options. The currently active mode is marked in the pick.                                                                 |
| "Recently updated"    | Descending by the package's latest version `publishedAt` (documented behavior: the `.vsix` file's ctime in the source directories — i.e. most recently added/refreshed file first). No new state to track.                                                                                                                     |
| A-Z / Z-A             | Case-insensitive display-name order on `pkg.extension.name` (falls back to `pkg.id`), tie-break by `pkg.id`.                                                                                                                                                                                                                   |
| Default & persistence | New setting `privateMarketplace.sort` (`string`, enum `nameAsc` \| `nameDesc` \| `recent`), **no default** → undefined = current scan order (fully backward compatible). Persisted via `vscode.workspace.getConfiguration('').update(..., vscode.ConfigurationTarget.Global)`, same convention as `privateMarketplace.Source`. |
| Quick pick items      | "A to Z", "Z to A", "Recently updated", "Original order" (selecting this removes the setting value → back to scan order).                                                                                                                                                                                                      |

## Analysis

Current state (all verified against the code):

- `src/views/treeViewProvider.ts` — `TreeViewProvider.getData()` calls
  `getPackages(getExtensionSources() || [])`, fires the internal `pvmp.updateBadge`
  command, and returns the raw `Package[]` in directory-scan order. There is no
  sorting anywhere in the view. `TreeNode` renders one node per package, label =
  `pkg.extension.name`.
- `src/extension.ts` — `activate()` registers all commands; `extensionViewProvider`
  is in the closure, so a new `pvmp.sort` command can persist the setting and call
  `extensionViewProvider.refresh()`. Settings are read/written with an **empty
  configuration section** (`getConfiguration('')`) and the **Global** target.
- `src/constants.ts` — single source of truth for command ids (`pvmp.*`) and
  setting keys (`privateMarketplace.*`).
- `package.json` — `contributes.commands`, `menus["view/title"]` (entries gated by
  `when: view == pvmp-extensions`, `group: navigation`), and `configuration`
  blocks. `package.json` `contributes` and `src/constants.ts` are a coupled pair —
  both must be updated together.
- `src/models/package.ts` / `src/models/extension.ts` — `Package.extensions` is
  sorted descending by version in `getPackages` (`pkg.sort()`), and
  `selectedIndex` defaults to 0, so `pkg.extension` is the latest version and
  `pkg.extension.metadata.publishedAt` (a `Date`, = the latest `.vsix` file's ctime)
  is exactly "most recent `.vsix` in sources".
- No automated tests exist; the webview and details panel are unaffected.

Architectural constraints:

- `getData()` re-scans the sources on every refresh, so the sort must be (re)applied
  inside `getData()` — storing a sorted cache would go stale.
- Keep `out/` untouched (generated). No new dependencies.

## Assumptions

- `publishedAt` is a proxy for "recently updated" (documented product behavior;
  confirmed with the user).
- The quick pick is shown from the extension host (not the webview), so no
  `media/js/webview.js` changes are needed.
- Codicon `$(sort-ascending)` exists and is suitable for the button icon (it is the
  standard codicon used by VS Code's own Extensions view sort menu entry).

## Implementation Plan

### Step 1 — Constants, package.json contributions

**Objective**

Introduce the new command id, setting key, and sort-mode constants, and declare the
command, its title-menu menu entry, and the new setting in `package.json`.

**Motivation**

`src/constants.ts` and `package.json` `contributes` are a coupled pair; declaring
them first keeps every later step referencing stable ids and keeps the repo lint-/
typecheck-clean from the very first step.

**Files to Read**

- `src/constants.ts`
- `package.json`
- `AGENTS.md` §4.6, §11 (setting convention: empty config section, Global target)

**Files to Modify**

- `src/constants.ts`
- `package.json`

**Tasks**

1. In `src/constants.ts` add:
   - `cmdSort: 'pvmp.sort',`
   - `propSort: 'privateMarketplace.sort',`
   - Sort-mode value constants: `sortNameAsc: 'nameAsc'`, `sortNameDesc: 'nameDesc'`,
     `sortRecent: 'recent'`.
2. In `package.json` `contributes.commands` add:
   `{ "command": "pvmp.sort", "title": "Sort Extensions", "icon": "$(sort-ascending)" }`.
3. In `package.json` `contributes.menus["view/title"]` add:
   `{ "command": "pvmp.sort", "when": "view == pvmp-extensions", "group": "navigation" }`.
4. Add a new `configuration` block (same shape as the existing ones):
   title `Private Marketplace`, property `privateMarketplace.sort` with
   `"type": "string"`, `"enum": ["nameAsc", "nameDesc", "recent"]`, an
   `order` value after the existing ones, and a description such as
   `"sort order of the extension list (A to Z, Z to A, or recently updated)."`
   Do **not** add a `default` (undefined = original scan order).

**Dependencies**

- None.

**Expected Output**

New ids/keys exist in `CONSTANTS`; `package.json` declares the command, menu entry,
and setting. The command is not yet registered (it is registered in Step 3) — this
is the one expected, temporary inconsistency; it does not affect compilation.

**Verification**

- `npm run build:check`, `npm run lint`, `npm run format:check` all pass.
- (Optional, dev host) F5: the title bar shows the new sort button; clicking it
  logs an "command not found"-style warning in the dev host until Step 3 — expected.

**Build**

- Run `npm run build:check` (and `lint`, `format:check`); resolve any errors
  introduced by this step before finishing.

**Risks**

- Forgetting one side of the `constants.ts` / `package.json` coupling (menu `when`
  clause, command title, setting key) → view silently loses the button or the
  command warns as undeclared. Mitigated by updating both files in the same step.

**Instructions for the Subagent**

- Implement only this step; do not register the command or add sorting logic yet.
- Keep the diff minimal; do not reformat untouched files.
- If unsure about a VS Code contribution point, WebFetch
  https://code.visualstudio.com/api/references/contribution-points instead of guessing.
- Finish with `npm run build:check && npm run lint && npm run format:check`.

---

### Step 2 — Sort logic in `TreeViewProvider`

**Objective**

Apply the persisted `privateMarketplace.sort` setting to the package list returned
by `TreeViewProvider.getData()`.

**Motivation**

`getData()` re-scans sources on every refresh (window load, hourly check, manual
refresh, install/uninstall), so the sort must be applied at that point rather than
cached. The view becomes setting-driven: editing the setting in `settings.json`
already works before the quick-pick command exists in Step 3.

**Files to Read**

- `src/views/treeViewProvider.ts`
- `src/models/package.ts`, `src/models/extension.ts` (field access: `pkg.extension.name`,
  `pkg.extension.metadata.publishedAt`, `pkg.id`)
- `src/constants.ts` (new keys from Step 1)
- `src/utils.ts` (`getPackages`, `getExtensionSources`)

**Files to Modify**

- `src/views/treeViewProvider.ts`

**Tasks**

1. Add a module-private comparator/type in `treeViewProvider.ts`:
   - A `SortMode` string-union type or reuse the `CONSTANTS.sort*` values.
   - `compareByName(a: Package, b: Package): number` — case-insensitive
     `localeCompare` on `pkg.extension?.name || pkg.id` (use
     `{ sensitivity: 'base' }`), tie-break `a.id.localeCompare(b.id)`.
   - `compareByRecent(a, b): number` —
     `b.extension.metadata.publishedAt.getTime() - a.extension.metadata.publishedAt.getTime()`,
     treating a missing extension as epoch (0) so such packages sort last.
2. In `getData()`, after `getPackages(...)` resolves and after the existing
   `cmdUpdateBadge` executeCommand call, read
   `(await vscode.workspace.getConfiguration('')?.get<string>(CONSTANTS.propSort))`
   and, depending on the value, sort the (newly allocated) `packages` array in
   place:
   - `'nameAsc'` → `packages.sort(compareByName)`
   - `'nameDesc'` → `packages.sort((a, b) => compareByName(b, a))`
   - `'recent'` → `packages.sort(compareByRecent)`
   - `undefined` or any unknown value → leave the array unsorted (current scan
     order). Never throw on invalid values.
3. Keep the `cmdUpdateBadge` firing exactly as today (it can run before or after
   the sort; the badge only counts updatable packages and is order-independent).

**Dependencies**

- Step 1 (constants exist).

**Expected Output**

Setting `privateMarketplace.sort` to `nameAsc` / `nameDesc` / `recent` in
`settings.json` reorders the tree view accordingly on the next refresh; unset or
invalid value preserves the current behavior.

**Verification**

- `npm run build:check`, `npm run lint`, `npm run format:check` pass.
- Manual (F5 dev host with a directory of sample `.vsix` files): set
  `privateMarketplace.sort` to each value in user settings, hit the refresh button;
  confirm A-Z, Z-A, and newest-ctime-first ordering; remove the setting → original
  order restored.

**Build**

- Run the three checks above; resolve any compilation errors introduced by this
  step.

**Risks**

- Sorting the array that is also passed to `cmdUpdateBadge` — safe because the
  badge handler only filters, but keep the badge call before the sort to minimize
  behavioral diff.
- Name fallback: packages with an empty display name must not break sorting —
  always fall back to `pkg.id`.

**Instructions for the Subagent**

- Implement only the provider sorting; do not add the quick-pick command yet.
- Do not refactor unrelated code (e.g. the known-quirk `packages.map` in utils.ts).
- Keep JSDoc style consistent with the file.
- Finish with `npm run build:check && npm run lint && npm run format:check`.

---

### Step 3 — `pvmp.sort` command with quick pick

**Objective**

Register `pvmp.sort` in `activate()`: open a quick pick of the four options,
persist the selection (or clear it) to `privateMarketplace.sort` (Global target),
and refresh the tree view.

**Motivation**

This completes the user-facing feature: the title-bar button from Step 1 becomes
functional, and the persisted choice drives Step 2's sorting on every refresh.

**Files to Read**

- `src/extension.ts` (registration patterns; `cmdAddSource` as a model for
  persisting a setting + `extensionViewProvider.refresh()`)
- `src/constants.ts`
- `src/views/treeViewProvider.ts` (Step 2 state)

**Files to Modify**

- `src/extension.ts`

**Tasks**

1. In `activate()`, register
   `vscode.commands.registerCommand(CONSTANTS.cmdSort, async () => { ... })` near
   the other `view/title`-backed commands (`cmdBatchUpdate` / `cmdRefresh`).
2. Handler behavior:
   - Read the current value:
     `const current = (await vscode.workspace.getConfiguration('')?.get<string>(CONSTANTS.propSort)) ?? ''`.
   - Build the quick pick items (use `vscode.QuickPickItem`):
     1. `label: 'A to Z'` → value `nameAsc`
     2. `label: 'Z to A'` → value `nameDesc`
     3. `label: 'Recently updated'` → value `recent`
     4. `label: 'Original order'` → value `''` (clears the setting)
     - Mark the item matching `current` (empty string when `current === ''`) with a
       trailing `$(check)` in the label (e.g. `A to Z  $(check)`).
     - Short `description` text is optional (e.g. "by name").
   - `const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Sort extensions by' });`
     If the user cancels (`undefined`), return without any change.
   - Persist:
     - picked value `''` →
       `vscode.workspace.getConfiguration('').update(CONSTANTS.propSort, undefined, vscode.ConfigurationTarget.Global)`
       (passing `undefined` removes the key).
     - otherwise → update to the picked value.
   - After persisting, call `extensionViewProvider.refresh()`.
3. Do **not** push this disposable to `context.subscriptions` (matching the existing
   pattern for `registerCommand` calls other than `cmdAddSource`).

**Dependencies**

- Steps 1 (command declared + constants) and 2 (sorting reacts to the setting).

**Expected Output**

Clicking the sort button in the view title opens the pick; selecting an option
persists it globally, reorders the tree immediately, and survives window reloads
(the setting is read in `getData()`). Selecting "Original order" removes the
setting and restores scan order.

**Verification**

- `npm run build:check`, `npm run lint`, `npm run format:check` pass.
- Manual (F5 dev host with sample `.vsix` files):
  1. Click the sort button → pick "A to Z" → list is alphabetical; reopen the pick
     → "A to Z" shows `$(check)`.
  2. Pick "Recently updated" → newest-ctime files first.
  3. Pick "Original order" → scan order; check user `settings.json` no longer
     contains `privateMarketplace.sort`.
  4. Reload the window (Ctrl+Shift+P → Reload Window) → the persisted order is
     still applied.
  5. Cancel the pick (Esc) → nothing changes.

**Build**

- Run the three checks; resolve any compilation errors introduced by this step.

**Risks**

- `update(..., undefined, ...)` semantics: passing `undefined` deletes the setting
  entry — this is the intended "clear" mechanism; verify it in the manual check.
- Forgetting `extensionViewProvider.refresh()` → the pick appears to do nothing
  until a manual refresh.

**Instructions for the Subagent**

- Implement only the command; the provider and contributions are already in place.
- Follow the existing code style (Prettier: single quotes, printWidth 120).
- If unsure about `showQuickPick` or `Configuration.update` behavior, WebFetch
  https://code.visualstudio.com/api/references/vscode-api instead of assuming.
- Finish with `npm run build:check && npm run lint && npm run format:check`.

---

### Step 4 — Documentation sync + full validation

**Objective**

Update `AGENTS.md` (the maintained project guide) so the new command/setting are
documented in the same places as the existing ones, and run the full validation
suite.

**Motivation**

`AGENTS.md` is the contract for future contributors/agents; `package.json`
contribution changes without a guide update drift the docs from the code.

**Files to Read**

- `AGENTS.md` (§4.4 command table, §4.6 settings table, §12 quick reference)

**Files to Modify**

- `AGENTS.md`

**Tasks**

1. §4.4 command table: add a row for `pvmp.sort` — declared in `package.json`
   (view/title menu), implemented in `extension.ts`, behavior: "opens a quick pick
   (A to Z / Z to A / recently updated / original order), persists the choice in
   `privateMarketplace.sort` (global), refreshes the tree view".
2. §4.6 settings table: add `privateMarketplace.sort` (`string`, default
   `undefined` (original order), purpose: "sort order of the tree view:
   `nameAsc` | `nameDesc` | `recent`").
3. §12 quick reference: add `pvmp.sort` to the public commands list and
   `.sort` to the settings list.
4. Do not touch `README.md` (it documents no per-command details) or
   `IMPLEMENTATION_SUMMARY_1.md` (historical record).

**Dependencies**

- Steps 1–3 complete.

**Expected Output**

`AGENTS.md` describes the new command and setting consistently with the code.

**Verification**

- `npm run build:check && npm run lint && npm run format:check` all pass.
- Full `npm run bundle` runs clean (production esbuild pipeline).
- Final F5 manual pass of the Step 3 checklist.

**Build**

- Run the three checks plus `npm run bundle`; resolve any failures.

**Risks**

- None material; docs-only step.

**Instructions for the Subagent**

- Update only the three `AGENTS.md` locations above; keep table formatting intact.
- Do not "fix" unrelated documented quirks (AGENTS.md §9 explicitly forbids that).
- Finish with the full validation suite.

## Completion Criteria

- `pvmp.sort` button appears in the view title bar and opens a quick pick with
  A-Z, Z-A, Recently updated, and Original order.
- The selected order is persisted in `privateMarketplace.sort` (global/user
  settings), survives window reloads, and is applied on every tree refresh;
  "Original order" restores the pre-change scan order.
- "Recently updated" orders by the latest version's `.vsix` ctime (newest first).
- `package.json` contributions and `src/constants.ts` stay in sync.
- `AGENTS.md` documents the new command and setting.
- `npm run build:check`, `npm run lint`, `npm run format:check` (and `bundle`)
  all pass; each step leaves the repo compilable.
- No webview, model, or install-path changes; no new dependencies.

## Out of scope

- Multi-source awareness in sorting (sources are a flat merged list; no per-source
  grouping).
- Sorting of the version dropdown inside the details panel (already sorted).
- Semver-safe comparison (existing documented quirk, unchanged).
- README updates (README documents no command-level details).
