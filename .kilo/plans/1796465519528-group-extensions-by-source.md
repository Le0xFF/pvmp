# Plan: Group extensions by source directory in the tree view

## Objective

Add a fourth "sort" option — **Group by source** — to the existing `pvmp/sort`
title-bar submenu. When selected, the `pvmp-extensions` tree view renders
hierarchically: parent nodes are the configured source directories, each
expandable, with one child node per extension available in that source.
Packages whose versions are spread across several sources appear under
**every** source that provides one of their versions (user-confirmed
decision). When any of the other three sort options is selected, the tree
stays flat exactly as today.

## Analysis

- `getExtensionSources()` (utils.ts) returns the resolved
  `privateMarketplace.Source` directory paths (with `${workspaceFolder}`
  substituted).
- `getExtensions(dirs)` (utils.ts, lines 116–188) currently does
  `dirs.map((dir) => getExtensionPathsRecursively(dir, 3)).flat()` — the
  association between a found `.vsix` and the source directory it was scanned
  from is **lost**. No extension records its origin source. This is the root
  gap to close.
- `getPackages()` groups extensions into `Package` objects keyed by manifest
  `Identity.Id` only. One package = several `Extension` versions, each with
  its own `extensionPath`; after the change, each will also carry a `source`.
  `Package.addExtension` dedupes identical versions (keeps the newer
  `publishedAt`, ties keep the first-processed copy → the source listed
  earlier in `privateMarketplace.Source` wins for nested/overlapping sources).
- `TreeViewProvider` (src/views/treeViewProvider.ts) is a flat
  `TreeDataProvider<TreeNode>`: `getChildren()` (no arg) → `getData()`
  (full rescan + badge via `pvmp.updateBadge` + sort). `TreeNode` is one
  `TreeItem` per `Package` with `id = pkg.id`, inline command
  `pvmp.view`, and `contextValue` `install|update|uninstall`.
- Sort mode is the single setting `privateMarketplace.sort`
  (`nameAsc|nameDesc|recent`), set by the three `pvmp.sort*` commands
  registered in extension.ts via `registerSortCommand`, contributed in
  package.json (`pvmp/sort` submenu + enum).
- Details panel (`detailsPanel.ts`) is a singleton; `select-version` mutates
  the shared `Package` instance; its "More Info" table is a good place to
  surface the source of the displayed version.
- Install/update/uninstall/batch-update/auto-update all operate on flat
  `Package` objects — grouping is purely presentational and must not touch
  that machinery. `pvmp.updateBadge` keeps receiving the flat package list.

## Assumptions

- A `.vsix` found during a scan belongs to exactly one top-level source
  directory (the one passed to `getExtensions`). Overlapping/nested sources
  may cause the same file to be scanned twice; existing `addExtension`
  dedupe keeps the copy from the source listed first in
  `privateMarketplace.Source` (strictly-newer replacement rule). Documented,
  not "fixed" (pre-existing behavior).
- Group nodes are shown only for sources that contain at least one package;
  empty sources are hidden (preserves the `viewsWelcome` "No Extensions
  Found!" behavior).
- Inside a group, packages are ordered A→Z (reusing the existing
  `compareByName`); groups are ordered alphabetically (case-insensitive) by
  full source path.
- The VS Code APIs involved (`TreeDataProvider` with mixed node types,
  `TreeItemCollapsibleState.Expanded`, `ThemeIcon`) are long-stable, well
  within engine `^1.90.0`; no API research is expected, but a subagent that
  is in doubt must WebFetch
  https://code.visualstudio.com/api/references/vscode-api rather than guess.
- Out of scope: version bumps / CHANGELOG entries (release-time concerns),
  adding automated tests (none exist in this repo), changing the
  string-based version comparison, removing nested-source overlap.

## Implementation Plan

The plan is fully sequential. After **every** step the subagent must run
`npm run build:check && npm run lint && npm run format:check` (all must
pass) and then hand the diff to the user for review; the next step starts
only after the user approves.

### Step 1 — Track the origin source for every parsed extension

**Objective**

Make every parsed `Extension` remember which configured source directory its
`.vsix` file was found in, without any visible behavior change.

**Motivation**

Grouping by source is impossible while `getExtensions` flattens all sources
into one anonymous path list. This step closes that gap in isolation so
later steps can rely on `Extension.source`.

**Files to Read**

- `src/utils.ts` (whole file — esp. `getExtensionPathsRecursively`,
  `getExtensions`, `getPackages`, `getExtensionSources`)
- `src/models/extension.ts` (whole file)

**Files to Modify**

- `src/models/extension.ts` — add a `source: string = '';` field to the
  `Extension` class (after `extensionPath`) with a JSDoc comment: the
  resolved source directory path the `.vsix` file was found in (empty string
  default).
- `src/utils.ts` — in `getExtensions`, replace the
  `dirs.map(...).flat()` + single loop with a loop over each source
  directory: for each `source` in `dirs`, run
  `getExtensionPathsRecursively(source, 3)` and parse each found path
  exactly as today, additionally setting `extension.source = source;`
  after the `extension.extensionPath = extensionPath;` line. Keep the
  shared `xml2js` parser instance, the per-file try/catch, the
  `failures` collection, and the target-platform skip logic byte-for-byte
  equivalent. Update the JSDoc of `getExtensions` to note that each
  returned extension carries the source directory it was scanned from.

**Tasks**

1. Add the `source` field to the `Extension` model with JSDoc.
2. Refactor the `getExtensions` loop to iterate per source directory and
   stamp `extension.source` with the resolved source path.
3. Do not change `getPackages`, `installExtension`, or anything else.

**Dependencies**

- None (first step).

**Expected Output**

`npm run build:check`, `npm run lint`, `npm run format:check` all pass;
runtime behavior is identical to before (same packages, same warnings) —
the only difference is that each `Extension` now carries `source`.

**Verification**

- The three npm checks above.
- Spot-check the diff: `getExtensions` still creates one `Extension` per
  readable `.vsix`, still pushes unreadable ones to `failures`, still skips
  incompatible targets before recording anything.

**Build**

- `npm run build:check && npm run lint && npm run format:check` — must all
  pass; resolve any errors introduced by this step.

**Risks**

- The loop refactor must not change scan order or dedupe semantics; a subtle
  reordering could change which copy wins `addExtension` ties. Keep the
  iteration order over `dirs` identical to today.
- Forgetting to stamp `source` on one parse path (e.g. after an early
  `continue`) — stamping happens after the target check, so incompatible
  extensions keep `source = ''`; that is intentional (they are discarded
  anyway).

**Instructions for the Subagent**

- Implement only this step; do not touch the tree view, constants,
  package.json, or details panel.
- Keep the diff minimal; no unrelated refactoring; no new functionality.
- Read both files in full before editing.
- If anything about the refactor is unclear, re-read the existing code
  rather than inventing new behavior.
- Run the three npm checks at the end and fix any failures you introduced.
- Present the diff to the user and wait for approval before any further
  work.

### Step 2 — Wire the new "Group by source" sort option (constants, contributions, command)

**Objective**

Declare and register the new sort mode end to end, so the option appears in
the `pvmp/sort` submenu and persists in `privateMarketplace.sort`. Selecting
it is visually a no-op for now (tree stays flat); grouping lands in Step 3.

**Motivation**

`package.json` contributes and `src/constants.ts` are a coupled pair
(AGENTS.md §11): command id, setting enum value, submenu entry, and
registration must be added together in one consistent step.

**Files to Read**

- `src/constants.ts` (whole file)
- `package.json` (`contributes.commands`, `contributes.configuration` for
  `privateMarketplace.sort`, `contributes.menus` for `pvmp/sort` and
  `view/title`)
- `src/extension.ts` (the `registerSortCommand` helper and its three calls,
  lines 64–72)

**Files to Modify**

- `src/constants.ts` — add `cmdSortSource: 'pvmp.sortSource'` next to the
  other `cmdSort*` entries, and `sortSource: 'source'` next to the other
  `sort*` values.
- `package.json` —
  1. add command `{ "command": "pvmp.sortSource", "title": "Group by source" }`
     to `contributes.commands` (after `pvmp.sortRecent`);
  2. add `"source"` to the `privateMarketplace.sort` enum and extend its
     `description` to mention the group-by-source mode;
  3. add `{ "command": "pvmp.sortSource", "when": "view == pvmp-extensions" }`
     to the `pvmp/sort` submenu menu (after the `pvmp.sortRecent` entry).
     No `view/title` change is needed — the submenu entry already exists and
     already carries `"group": "navigation"`.
- `src/extension.ts` — add
  `registerSortCommand(CONSTANTS.cmdSortSource, CONSTANTS.sortSource);`
  after the existing `cmdSortRecent` registration.

**Tasks**

1. Add the two constants.
2. Add the command, enum value, and submenu menu entry in package.json.
3. Register the command in extension.ts via the existing helper.

**Dependencies**

- Step 1 complete (independent of it in practice, but keeps the sequence).

**Expected Output**

All npm checks pass. In the running extension (F5), the sort submenu shows a
fourth entry "Group by source"; clicking it stores `"source"` in
`privateMarketplace.sort` and refreshes the view, which still renders the
flat list (unknown modes fall into the name-ascending branch in
`TreeViewProvider.getData`).

**Verification**

- `npm run build:check && npm run lint && npm run format:check`.
- Validate `package.json` is still well-formed JSON (the checks above
  implicitly do this via prettier/eslint; additionally open the file and
  confirm the edits are inside the right arrays/objects).
- Cross-check the coupling: command id in package.json === `cmdSortSource`
  value in constants.ts === the registered command in extension.ts; enum
  value in package.json === `sortSource` value in constants.ts.

**Build**

- The three npm checks; resolve any errors introduced by this step.

**Risks**

- Split-brain between package.json and constants.ts (AGENTS.md warns these
  are coupled) — verify both sides in the same diff.
- The submenu entry must use the same `when` clause as its siblings
  (`view == pvmp-extensions`); a missing `when` would show the item for
  other views.

**Instructions for the Subagent**

- Implement only this step; do not implement grouping yet.
- Do not rename or reorder existing commands, settings, or menu entries.
- Read the three files in full before editing.
- Run the three npm checks at the end and fix any failures you introduced.
- Present the diff to the user and wait for approval before any further
  work.

### Step 3 — Grouped tree view (source parent nodes, extension children)

**Objective**

When `privateMarketplace.sort` is `source`, render the tree hierarchically:
one parent node per source directory (that has at least one package),
expanded by default, listing one child node per package available in that
source; packages with versions in several sources appear under each of those
sources. All other sort modes keep today's flat behavior.

**Motivation**

This is the user-facing feature. It builds only on Step 1 (`Extension.source`)
and Step 2 (the `source` sort value now reachable from the submenu).

**Files to Read**

- `src/views/treeViewProvider.ts` (whole file)
- `src/models/package.ts` (whole file)
- `src/utils.ts` (`getExtensionSources` — to confirm source paths are the
  resolved strings stamped onto extensions)
- `src/constants.ts` (confirm `sortSource` / `sortNameAsc` values)

**Files to Modify**

- `src/models/package.ts` — add a helper `hasSource(source: string): boolean`
  returning `this.extensions.some((e) => e.source === source)`, with JSDoc
  (true if any version of the package lives in the given source directory).
- `src/views/treeViewProvider.ts` — the core change:
  1. New class `SourceGroupNode extends vscode.TreeItem`: constructor
     `(sourcePath: string, packageCount: number)`; public read-only
     `sourcePath`; label = `path.basename(sourcePath)` (fall back to
     `sourcePath` itself if the basename is empty);
     `collapsibleState = vscode.TreeItemCollapsibleState.Expanded`;
     `id = sourcePath`; `iconPath = new vscode.ThemeIcon('folder')`;
     `description = '<n> extension(s)'` (correct singular/plural);
     `tooltip = sourcePath`; `contextValue = 'source'`.
  2. Add `private packages: Package[] = []` cache field. In `getData()`,
     after computing the sorted list, store it in the cache before returning
     (the method must still return the flat sorted `Package[]` and still
     fire `pvmp.updateBadge` — unchanged).
  3. Retype the provider to `vscode.TreeDataProvider<TreeNode | SourceGroupNode>`
     (including the `EventEmitter`/`onDidChangeTreeData` types) and
     `getTreeItem(element: Package | SourceGroupNode)` — return
     `element` as-is when it is a `SourceGroupNode`, else
     `new TreeNode(element)`.
  4. `getChildren(element?: SourceGroupNode)`:
     - no element: `await this.getData()`; read the sort setting; if it is
       `CONSTANTS.sortSource`, build the groups — a
       `Map<string, Package[]>` filling every source from
       `pkg.hasSource(src)` for each distinct `pkg` extension source — and
       return `SourceGroupNode`s sorted by full path
       (`localeCompare`, `sensitivity: 'base'`), **skipping sources with no
       packages** (empty groups are hidden); otherwise return
       `this.packages.map((p) => new TreeNode(p))` as today.
     - element is a `SourceGroupNode`: return
       `this.packages.filter((p) => p.hasSource(element.sourcePath))`
       sorted with the existing `compareByName` (A→Z), each mapped to
       `new TreeNode(p, element.sourcePath)`.
     - element is a `TreeNode` (should not happen — package nodes are
       non-collapsible): return `[]`.
  5. `TreeNode` constructor gains an optional `idScope?: string` parameter;
     `this.id = idScope ? idScope + '\u0000' + pkg.id : pkg.id` (the NUL
     separator cannot occur in a path or package id, keeping ids unique even
     when the same package appears in several groups). Everything else in
     `TreeNode` (icon, command, description, contextValue, tooltip) is
     unchanged, so inline install/update/uninstall buttons and `pvmp.view`
     work identically from grouped rows (both rows of a duplicated package
     carry the same `Package` instance and open the same singleton panel).

**Tasks**

1. Add `Package.hasSource`.
2. Add `SourceGroupNode` and the package cache in the provider.
3. Branch `getChildren`/`getTreeItem` on node type and on the
   `source` sort value as specified.
4. Add the scoped-id parameter to `TreeNode`.

**Dependencies**

- Steps 1 and 2 complete (needs `Extension.source`, the `source` sort value,
  and the registered command).

**Expected Output**

With `sort = source`: top level shows one `folder`-icon row per non-empty
source directory (label = folder name, tooltip = full path, description =
package count), expanded by default; children are the usual extension rows
sorted A→Z, with update-available theming, descriptions, and inline buttons
unchanged. With any other sort value: exactly today's flat list. Badge
count, batch update, auto-update, refresh, and hourly check are unaffected
(all operate on the flat package list).

**Verification**

- `npm run build:check && npm run lint && npm run format:check`.
- Manual (F5 "Run Extension" against a source directory of sample `.vsix`
  files — de-facto E2E per AGENTS.md §6/§11):
  1. Configure two source dirs, one containing `foo-1.0.0.vsix` and the
     other `foo-2.0.0.vsix` (same extension, different versions) plus
     distinct extensions in each.
  2. Select "Group by source": both sources appear as expanded folders;
     `foo` appears under **both**; distinct extensions under their own
     source; rows within a group are A→Z.
  3. Click a grouped row → details panel opens; inline Install/Update/
     Uninstall buttons behave as in flat mode; "More Info" and actions are
     unchanged.
  4. Switch back to "A to Z" → flat list as before; badge and "Update All"
     still work.
  5. A source dir with zero `.vsix` files produces no group node; with zero
     extensions overall the welcome view still shows.

**Build**

- The three npm checks; resolve any errors introduced by this step.

**Risks**

- Mixed node types in one `TreeDataProvider`: the most error-prone part.
  `getTreeItem` must handle both types; the emitter/event types must be
  widened to the union. If a type error appears, the union is the fix — do
  not narrow.
- Duplicate ids: a package listed in two groups must not reuse `pkg.id` in
  both rows (VS Code tree identity breaks) — hence the scoped id.
- Stale cache: `getChildren(group)` reads the provider cache; the cache is
  refreshed on every root fetch (every refresh), so a group expanded across
  a refresh still resolves against the latest scan because grouping is
  recomputed from the current cache by `sourcePath` string, not by stale
  node identity.
- `path.basename` of a source like `/` is empty — fall back to the full
  path for the label.

**Instructions for the Subagent**

- Implement only this step; do not touch detailsPanel, README, or any
  install/update logic.
- Keep changes inside `src/views/treeViewProvider.ts` and
  `src/models/package.ts` only.
- No unrelated refactoring; preserve existing JSDoc style; keep Prettier
  formatting (single quotes, width 120) — run the format check, not a
  reformat of the whole repo.
- If uncertain about any `TreeDataProvider` behavior (e.g. how VS Code
  dispatches `getChildren` for the root vs. a node), WebFetch the official
  VS Code API reference instead of guessing.
- Run the three npm checks; perform the manual F5 verification checklist
  above if a VS Code instance is available; otherwise state which checks
  remain for the user.
- Present the diff to the user and wait for approval before any further
  work.

### Step 4 — Surface the source in the details panel and document the option

**Objective**

Show which source directory the displayed version comes from in the details
panel ("More Info" table) and document the new sort option in the README.

**Motivation**

Small polish that closes the loop: once packages are grouped by source,
users opening a row (especially one of a duplicated multi-source package)
should see where the selected version lives. Docs keep the README in sync
with the feature.

**Files to Read**

- `src/views/detailsPanel.ts` (the "More Info" table in
  `_getHtmlForWebView`, around lines 190–204)
- `README.md` (the "Infos" section)
- `src/models/extension.ts` (confirm the `source` field name)

**Files to Modify**

- `src/views/detailsPanel.ts` — in the "More Info" table, after the
  `Platform` row add a row: `Source` → the `source` of the currently
  displayed extension (`pkg.extension.source`), rendered as-is, with a
  fallback of `Unknown` when empty.
- `README.md` — in the "Infos" bullet list, add one bullet: extensions can
  be grouped by their source directory using the "Group by source" option in
  the view's sort menu; an extension whose versions live in several sources
  is listed under each of them.

**Tasks**

1. Add the `Source` table row in the details panel.
2. Add the README bullet.

**Dependencies**

- Step 3 complete (uses `Extension.source` from Step 1; grouping already
  exists so the doc is accurate).

**Expected Output**

Details panel "More Info" shows a Source row with the directory path of the
selected version; switching the version dropdown updates the row to that
version's source. README documents the option.

**Verification**

- `npm run build:check && npm run lint && npm run format:check`.
- Manual (F5): open a grouped row whose package spans two sources, switch
  versions in the dropdown — the Source row follows the selected version.

**Build**

- The three npm checks; resolve any errors introduced by this step.

**Risks**

- HTML escaping: `source` is a local directory path (user-configured
  setting), low risk, but it is interpolated into HTML — keep the existing
  interpolation style (no new sanitization machinery) and do not inject any
  other untrusted content.
- `prettier` may reformat the README bullet list — keep the diff limited to
  the added bullet.

**Instructions for the Subagent**

- Implement only this step; two tiny edits, nothing else.
- Do not restructure the panel HTML or the README sections.
- Run the three npm checks at the end and fix any failures you introduced.
- Present the diff to the user and wait for approval.

## Completion Criteria

- Steps 1–4 completed in order, each reviewed and approved by the user.
- After every step `npm run build:check && npm run lint && npm run
format:check` passed; the codebase compiles after each step.
- Group-by-source mode: source parent nodes (expanded, folder icon, count
  description, full-path tooltip), A→Z children, multi-source packages listed
  under every providing source, empty sources hidden, welcome view intact.
- Flat modes (`nameAsc`, `nameDesc`, `recent`) behave exactly as before;
  badge, refresh, batch update, auto-update, hourly check, install/update/
  uninstall, and the details panel (incl. version dropdown) are unchanged
  apart from the new Source row.
- No extra functionality introduced; no generated files (`out/`,
  `node_modules/`) touched or committed; no version bump, no commit, no
  push (release = version bump + CHANGELOG + push to `main`, done by the
  user later).
