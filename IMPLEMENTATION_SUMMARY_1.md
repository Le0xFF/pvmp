# IMPLEMENTATION_SUMMARY_1 — implementation log

Rolling log of pvmp implementation work; each chapter is one implementation round.

## Implementation #1 — resilient `.vsix` source scanning

Date: 2026-12-05
Related plan: `.kilo/plans/1796452824167-vsix-scan-error-isolation.md`

### Problem

When a configured source directory contained a non-valid `.vsix`, the entire
`pvmp-extensions` tree view broke: no extensions were listed at all, and the
user saw a notification about `h.find is not a function` (minified production
error text from the esbuild bundle).

### Root cause (two layers)

1. **The `h.find` crash.** `getExtensions()` parsed `extension.vsixmanifest`
   with `new xml2js.Parser({ explicitArray: false })`. With that option, a
   repeated XML element that occurs **exactly once** is returned as a plain
   object instead of an array. A manifest whose `<Properties>` section has a
   single `<Property>` made `PackageManifest.Metadata?.Properties?.Property` an
   object, so `propertiesArray.find(...)` threw
   `TypeError: propertiesArray.find is not a function` — minified to `h.find`
   in the production bundle. The same latent bug existed for `<Assets>`/
   `<Asset>` (a single `<Asset>` child breaks `Assets?.Asset?.find(...)`).
2. **One bad file takes down the whole view.** The per-file loop in
   `getExtensions()` had no error isolation. Any unhandled error while reading
   one file — the `.find` TypeErrors above, `new AdmZip(...)` throwing on a
   corrupt/non-zip file, a missing or invalid `extension.vsixmanifest` (adm-zip
   returns the text `"No such file entry: ..."` and xml2js then rejects), or a
   missing/malformed `extension/package.json` (`JSON.parse`) — rejected
   `getExtensions` → `getPackages` → `TreeViewProvider.getChildren()`
   (`src/views/treeViewProvider.ts`), so the tree view failed and listed
   nothing, even for sources containing perfectly valid extensions.

### What was changed

#### `src/utils.ts`

- **`toArray` helper** (`src/utils.ts:95`): normalizes a value parsed with
  `explicitArray: false` (object, array, or `undefined`) into an array.
  `propertiesArray` and the new `assetsArray` are now built through it, so a
  single-occurrence `<Property>`/`<Asset>` can never reach a `.find` call as a
  plain object. The parser option `explicitArray: false` is **kept** (see
  "Implementation notes" below).
- **Per-file error isolation in `getExtensions()`** (`src/utils.ts:116`): the
  per-`.vsix` work (AdmZip → manifest parse → `package.json` parse → field
  population) is wrapped in `try/catch`. On failure the file is logged
  (`console.error` with the path — the codebase's primary logging convention),
  recorded as an `ExtensionFailure { path, error }` (`src/utils.ts:103`), and
  the scan continues with the next file. `getExtensions` now returns
  `{ extensions, failures }`.
- **User notification in `getPackages()`** (`src/utils.ts:51`): after each
  scan, if any files could not be read, a warning is shown:
  `Private Marketplace: N extension file(s) could not be read and were
skipped: <paths>` — up to 5 full paths, then `(and N more)`. It fires on
  **every scan** (no dedup, per the requested behavior): tree view refreshes,
  window loads, hourly `checkUpdate` refreshes, and `pvmp.batchUpdate`.
  The call is deliberately **not awaited** (see "Implementation notes").
  `getPackages` keeps its `Promise<Package[]>` signature; no caller
  (`TreeViewProvider`, `extension.ts`) needed changes.

#### `src/types/XmlManifest.ts`

- `Properties.Property` and `Assets.Asset` are now typed
  `X | X[]` (optional), matching the actual `explicitArray: false` runtime
  shape (single occurrence → object, multiple → array, absent → undefined).

### Behavior after the change

- A source with a mix of valid and broken `.vsix` files lists **all readable
  extensions**; broken files are excluded from the list.
- Every skipped file is named in a warning notification (and in the
  Extension Host console with its specific error reason).
- A source consisting entirely of broken files no longer breaks the view: it
  shows the empty-view welcome message plus the warning.
- Manifests with multiple `<Property>`/`<Asset>` elements parse exactly as
  before.

### Implementation notes (deviations discovered while implementing)

- **The plan originally proposed switching to `explicitArray: true`** (the
  xml2js default, via `new xml2js.Parser()`). Empirical verification against
  the installed xml2js showed that option wraps **every** child element in an
  array — including single occurrences such as `Metadata`, `Identity`, and
  `Assets` — reshaping the entire parsed document and breaking all existing
  access paths. The implemented fix instead keeps `explicitArray: false` and
  normalizes the two repeated-element access sites. The plan file was updated
  to reflect this.
- **`showWarningMessage` is not awaited.** The `@types/vscode` docs state the
  returned thenable "resolves to the selected item or `undefined` when being
  dismissed" — i.e. it only settles when the user closes the notification.
  Awaiting it inside `getPackages` (which the tree view calls from
  `getChildren`) would keep the view in a loading state until the popup is
  dismissed. The floating promise is acceptable because
  `@typescript-eslint/no-floating-promises` is deliberately disabled in this
  codebase (see `AGENTS.md` §7).

### Verification performed

No automated test suite exists (per `AGENTS.md` §6/§11), so verification was
done with fixture `.vsix` files plus the quality gates:

- **Fixtures** (in `/tmp/kilo/pvmp-fixtures/`, never committed): `valid.vsix`
  (multiple properties/assets), `single-property.vsix` (exactly one
  `<Property>` — the exact `h.find` trigger), `single-asset.vsix` (exactly
  one `<Asset>`), `corrupt.vsix` (non-zip bytes), `no-package-json.vsix`
  (zip without `extension/package.json`), plus a `many/` directory with six
  corrupt files for the truncation path.
- **Parse-path mirror** (`/tmp/kilo/pvmp-fixtures/verify-scan.cjs`): ran the
  same parse sequence with the old code's logic vs. the new one. Old:
  `single-property` threw `propertiesArray.find is not a function` and
  `single-asset` threw `assetsArray?.find is not a function`. New: all
  readable fixtures parse; only the genuinely broken ones throw.
- **Real-code harness** (`/tmp/kilo/pvmp-fixtures/harness/`): bundled the
  actual `src/utils.ts` (`getPackages`) with esbuild, stubbing the `vscode`
  module, and ran it against the fixtures directory. Confirmed: broken files
  are skipped with per-file console errors, the warning notification lists
  them (and truncates at 5 with `(and N more)`), and all readable extensions
  are returned — without blocking the data path.
- **Quality gates**: `npm run build:check`, `npm run lint`,
  `npm run format:check`, and `npm run bundle` (production esbuild) all pass.

### Suggested manual re-verification

1. `npm run watch:esbuild` (or press F5 "Run Extension").
2. In the Extension Development Host, use the view's "Add Directory Source"
   button to add `/tmp/kilo/pvmp-fixtures` (rebuild it first with
   `node /tmp/kilo/pvmp-fixtures/make-fixtures.cjs` if it is missing).
3. Expected: the tree view lists `Valid Test`, `Single Property Test`, and
   `Single Asset Test`; a warning notification names `corrupt.vsix` and
   `no-package-json.vsix`; removing the broken files makes the warning go
   away on the next refresh.

### Files changed

- `src/utils.ts`
- `src/types/XmlManifest.ts`

Nothing was committed; `out/` and `node_modules/` remain generated/ignored.

## Implementation #2 — group extensions by source (crash investigation & follow-up fixes)

Date: 2026-12-05
Related plan: `.kilo/plans/1796465519528-group-extensions-by-source.md`

### 1. Feature: group extensions by source

A new "Group by source" entry was added to the `pvmp/sort` submenu. It is a
fourth, mutually-exclusive sort mode that restructures the tree from a flat
list of packages into a two-level tree: one parent node per configured source
directory, with the packages found in that source as its children.

#### New sort mode

- `pvmp.sortSource` sets `privateMarketplace.sort = "source"`
  (`src/constants.ts:24` `cmdSortSource`, `src/constants.ts:29` `sortSource`,
  property key `src/constants.ts:25`); registered via
  `registerSortCommand(CONSTANTS.cmdSortSource, …)` (`src/extension.ts:75`).
  It is contributed in `package.json` as a command ("Group by source") plus a
  `pvmp/sort` submenu entry, and `"source"` was added to the
  `privateMarketplace.sort` enum.
- `Package` gained two helpers: `getSources()` (`src/models/package.ts:73`)
  returns the unique source directories the package's extensions live in, and
  `hasSource(source)` (`src/models/package.ts:82`) reports whether any version
  of the package is in a given source.

#### Source attribution in the scan

- The `Extension` model gained a `source: string` field
  (`src/models/extension.ts:23`): the configured source directory the `.vsix`
  file was found in.
- The scan (`getExtensions`, `src/utils.ts:164`) now searches **every**
  configured source and parses each **unique** `.vsix` path exactly once
  (`src/utils.ts:169–178`, a `discoveredBy` map dedupes across sources). Each
  file is then attributed to the **most specific** (longest path-prefix)
  configured source it lies inside, via `isInsideSource`
  (`src/utils.ts:136`) and `longestMatchingSource` (`src/utils.ts:145`); the
  chosen source is looked up at `src/utils.ts:183` and tagged on the extension
  at `src/utils.ts:200`.
- Attribution semantics (user-chosen): a nested source directory **shadows**
  its enclosing source for its own subtree — a file under both a nested and an
  outer source is attributed to the nested one, so there are no duplicate
  listings; a file that is only under the outer source keeps the outer source.

#### Tree view in source mode

- `getChildren` (`src/views/treeViewProvider.ts:46`) groups packages by source
  when the sort mode is `source` (`src/views/treeViewProvider.ts:51–64`): one
  `SourceGroupNode` per source, sorted by directory name.
- `SourceGroupNode` (`src/views/treeViewProvider.ts:98`): label = the source
  directory's `path.basename` (`src/views/treeViewProvider.ts:102`), expanded
  by default, a `folder` theme icon
  (`src/views/treeViewProvider.ts:106`), a dim `description` showing the full
  source path (`src/views/treeViewProvider.ts:107`), and a tooltip of the path
  plus the extension count (`src/views/treeViewProvider.ts:108`).
- Its children are the packages that have at least one `.vsix` in that source
  (`pkg.hasSource`, `src/views/treeViewProvider.ts:69–74`); a package present
  in several sources therefore appears under **each** of them.
- In flat (non-source) modes the tree is unchanged: one `TreeNode` per
  `Package` (`src/views/treeViewProvider.ts:66`).

#### Row display in source mode

- A `TreeNode` under a source group shows the version **that source provides**
  as dim description text. `TreeNode` keeps an `idScope` (the source path);
  `scopedExtension` (`src/views/treeViewProvider.ts:115`, resolved at
  `src/views/treeViewProvider.ts:138`) is the version of the package whose
  `source` matches that group. The row `description` combines it with the
  update status, e.g. `v1.2.3 · Update Available`
  (`src/views/treeViewProvider.ts:140–142`). Flat rows keep the existing
  "Update Available" / "Up-to-Date" / empty description.
- `TreeNode.id` is namespaced by scope so the same package under two sources
  has a distinct id: `` `${idScope}\u0000${pkg.id}` ``
  (`src/views/treeViewProvider.ts:128`).
- The details panel "More Info" table gained a `Source` row showing
  `extension.source` (`src/views/detailsPanel.ts:213–216`).

#### Source-scoped install / update

- `installExtension` (`src/utils.ts:284`) gained an optional `target`
  parameter (`src/utils.ts:287`); it installs `target ?? pkg.extension`
  (`src/utils.ts:289`).
- The `pvmp.install` handler (`src/extension.ts:92`) passes
  `element.scopedExtension` as the target when the element is a `TreeNode`
  (`src/extension.ts:98`), so installing/updating from a row under a source
  group installs the version **that source provides** — not the package's
  globally selected version. Flat rows (no scope) and the details panel keep
  the selected-version behavior.

### 2. Crash investigation

#### Symptom

After the source-grouping rewrite, the renderer console reported
`TypeError: Cannot read properties of undefined (reading 'map')` at
`workbench.desktop.main.js:5413`, with the DevTools frame on
`onDidChangeNotification`. It looked like a VSCodium `1.143.17232` renderer
bug.

#### Red herrings (all ruled out)

| Hypothesis                         | What was done                                                                                | Result                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Warning notification content       | dummy extension firing `showInformation` / `showWarning` (one = our exact scan-failure text) | no crash — notification content/presence is not the trigger                                 |
| Tree badge value                   | badge disabled (set only when `length > 0`); A/B runs suppressing warn / badge / both        | still crashed — the badge value never mattered for `map`                                    |
| Persisted notification state       | deleted from `state.vscdb`                                                                   | still crashed                                                                               |
| Fresh vs. reused profile           | "fresh profiles never crashed"                                                               | **confound:** fresh profiles had no sources configured → no tree children → nothing to wrap |
| Renderer `onDidChangeNotification` | the original top frame                                                                       | misleading — the real error is mirrored into the renderer console (see below)               |

#### Definitive stack (captured, not inferred)

Captured by hooking `console.error` in the dev-host bundle to re-log the thrown
`Error`'s own `stack`. The renderer DevTools frame pointed at the minified
renderer; the **extension-host** frames point into our bundle:

```
TypeError: Cannot read properties of undefined (reading 'map')
    at new TreeNode (out/extension.js)                          <- TreeNode ctor diagnostic line
    at TreeViewProvider.getTreeItem (out/extension.js)
    at r._fetchChildrenNodes (extensionHostProcess.js)          <- exthost calls getTreeItem on every getChildren() result
    at async r.getChildren / $getChildren
```

#### Root cause

`TreeViewProvider.getTreeItem` (before the fix) was:

```ts
getTreeItem(element) {
  return element instanceof SourceGroupNode ? element : new TreeNode(element);
}
```

The extension host invokes `getTreeItem` on **every** element returned by
`getChildren()`. In the default (ungrouped) path, `getChildren` already
returns wrapped `TreeNode` instances
(`packages.map((pkg) => new TreeNode(pkg))`). Each one failed the
`instanceof SourceGroupNode` check and fell through to
`new TreeNode(treeNodeInstance)` — a **double wrap**. The wrapper constructor
read `pkg.extension` / `pkg.extensions` on a `vscode.TreeItem` (not a
`Package`) → `undefined`, so its diagnostic `pkg.extensions.map(…)` threw
`…reading 'map'` on **every** node, on **every** tree fetch; every
`getChildren()` result blew up and the tree never populated. The crash fired
on the normal ungrouped path too, and was independent of notifications,
badges, and profile state.

The renderer line `5413` / `onDidChangeNotification` frame was the ext-host
error mirrored through VS Code's shared `onUnexpectedError` pipeline into the
renderer console — a red herring; `5413` is just the renderer logger's giant
minified line, not the origin.

#### Fix

- `getTreeItem` now passes through **both** node kinds
  (`src/views/treeViewProvider.ts:39`):
  `element instanceof SourceGroupNode || element instanceof TreeNode ?
element : new TreeNode(element)`.
- The `TreeNode` constructor diagnostic was hardened to
  `(pkg.extensions ?? [])` (`src/views/treeViewProvider.ts:122`) so it can
  never throw on a malformed package again.

#### Separate, still-valid observation: VSCodium 1.143 `badge = null` crash

On VSCodium `1.143.17232`, assigning `treeView.badge = null` crashes the
**extension host** (`isViewBadge` reads `.value` on the null badge →
`Cannot read properties of null (reading 'value')`). This is a genuine exthost
quirk, **distinct** from the `map` tree crash above. Code invariant (keep in
any future change): always assign a `{ value, tooltip }` object, never
`null`/`undefined` — enforced at `src/extension.ts:37`
(`treeView.badge = { value: length, tooltip: length ? 'Updates Available' : '' }`),
with the NOTE comment at `src/extension.ts:35–36`.

#### How to debug this properly next time

For errors attributed to our extension, the renderer DevTools frame/line is
misleading — the true origin is in the **extension host**.

1. In the renderer console, **right-click the error → Copy stack trace** (not
   just the top frame). The ext-host frames point into `out/extension.js`; the
   renderer frames (e.g. `workbench.desktop.main.js:5413`) are the mirrored
   `onUnexpectedError` echo and minified-line noise.
2. Check the **`Log (Extension Host)`** output channel — that is where the real
   stack and our `console.error` / `console.warn` / `console.log` diagnostics
   live.
3. Renderer line numbers like `(5413)` are minified-bundle artifacts, not a
   meaningful origin.
4. For a definitive capture, hook `console.error` in the dev-host bundle to
   re-log the thrown `Error`'s own `stack` (as done above).

### 3. Follow-up fixes

#### Inline-button command handlers now normalize the tree element

The contributed inline-button commands (`pvmp.install` / `pvmp.update` /
`pvmp.uninstall`) receive the tree **element** as their argument. After the
rewrite that element is a `TreeNode`, not a `Package`, so calling
`installExtension(pkg, …)` on it threw
`Cannot read properties of undefined (reading 'extensionPath')`. Fix:

- `TreeNode` stores the underlying `pkg` (`src/views/treeViewProvider.ts:114`,
  assigned at `src/views/treeViewProvider.ts:127`).
- An exported normalizer `packageOf(element)`
  (`src/views/treeViewProvider.ts:13`) maps a `TreeNode` → its `.pkg`, passes
  a `Package` through, and returns `undefined` for anything else (e.g. a
  `SourceGroupNode`, or a command-palette invocation with no element).
- The three handlers normalize + guard (`src/extension.ts:82` update,
  `:92` install, `:108` uninstall): if there is no valid `pkg`/extension they
  show the warning "Select an extension in the Private Marketplace view
  first." and return. `pvmp.update` returns **before** the window reload on
  failure (`src/extension.ts:84–87`), so a palette invocation can't trigger a
  reload.

#### Source-failure reporting

Unreadable `.vsix` files are reported on **three** channels (broken `.vsix`
files are legitimate user content — the intentional `fail*.vsix` test fixtures
must keep being scanned, skipped, and reported; they must never be moved,
deleted, or "fixed" to silence a warning):

- a per-file line in the new `'Private Marketplace'` output channel
  (`src/utils.ts:69`, channel created lazily at `src/utils.ts:50`);
- a `console.warn` summary (`src/utils.ts:71`);
- a `showWarningMessage` capped at the first 5 paths
  (`src/utils.ts:75`, message at `src/utils.ts:81`), deliberately **not
  awaited** so it can't keep the tree view loading until it is dismissed.

#### Refresh semantics (confirmed by instrumented repro)

An instrumented repro (auto-refresh every 20 s + controlled file moves +
`PVMPREFRESH` data dumps) confirmed the refresh behavior is correct:

- a `.vsix` moved **between sources** re-parents to the new source group
  within a single refresh;
- a `.vsix` moved **between subfolders of the same source** correctly changes
  nothing — the tree is keyed by `source → extension`, and subfolders are not
  nodes, so the row (and its displayed version) is unchanged.

### 4. Verification

No automated test suite exists (per `AGENTS.md` §6/§11), so verification was
the quality gates plus instrumented dev-host runs:

- **Quality gates:** `npm run build:check`, `npm run lint`, and
  `npm run format:check` all pass; the bundle was rebuilt with
  `node esbuild.js`.
- **Dev-host runs** (VSCodium `1.143.17232`, reused profiles): **0
  TypeErrors** after the fixes; `PVMPATTR` attribution dumps prove
  inner-source (most-specific) attribution; `PVMPREFRESH` dumps prove the
  refresh re-scan re-parents correctly; the scan-failure warning fires for the
  `fail*.vsix` fixtures.
- **Manual:** the user verified tree grouping, the version/path dim text, and
  source-scoped install in the Extension Development Host.

### Files changed

Source code:

- `src/utils.ts` — source-aware scan (attribution, unique-path parsing, output-channel + warning reporting); `installExtension` `target` param
- `src/views/treeViewProvider.ts` — `SourceGroupNode` + `TreeNode` (+ `scopedExtension` / scoped `id`), `packageOf` normalizer, `getTreeItem` pass-through, source-mode grouping
- `src/views/detailsPanel.ts` — `Source` row in the "More Info" table
- `src/extension.ts` — `pvmp.sortSource` registration; `packageOf` normalization + guards in the install/update/uninstall handlers; badge-object invariant
- `src/models/extension.ts` — `source` field
- `src/models/package.ts` — `getSources()` / `hasSource()`
- `src/constants.ts` — `cmdSortSource` / `sortSource`
- `package.json` — `pvmp.sortSource` command + `pvmp/sort` submenu entry; `privateMarketplace.sort` enum

Documentation:

- `README.md` — "Group by source" sort option
- `AGENTS.md` — source-mode tree, `pvmp.sortSource`, `source` sort value, `badge = null` exthost quirk
- `FINDINGS_source_group_crash_1.md` — deleted (its content is integrated into this summary)

Nothing was committed; `out/` and `node_modules/` remain generated/ignored.

## Implementation #3 — fast, non-blocking, progressive catalog scan

Date: 2026-12-05
Related plan: `.kilo/plans/1796479552645-fast-catalog-scan-plan.md`

### Problem

Every tree refetch (window start, the refresh button, sort toggles,
add-source, install/uninstall, the hourly `checkUpdate` interval, and even
VS Code-internal workbench re-queries on reload/re-render/focus) re-ran the
full catalog scan, and the scan was both slow and blocking: on hosts with a
large catalog on a slow disk or a network share, the view took a long time
to populate and the UI froze for the entire duration of the scan.

### Root cause

Three compounding layers in the scan path (`getPackages` → `getExtensions`):

1. **No caching — a full rescan on every refetch.** Every refetch re-read
   and re-parsed _every_ `.vsix` in every source, even when nothing had
   changed since the previous scan.
2. **Synchronous, whole-zip I/O on the extension host main thread.**
   Recursive `readdirSync`, `new AdmZip(path)` (whole-file read),
   `zip.readAsText(...)` for the manifest, `package.json`, README and
   CHANGELOG, `readFile` for the icon, plus `fs.statSync` — all synchronous
   on the exthost main thread. The single `await parser.parseStringPromise`
   in between only yielded a microtask, so the event loop (and the UI) was
   frozen for the duration of the scan.
3. **Heavy per-file cost for data only one consumer uses.** The README /
   CHANGELOG / icon of _every_ package were decompressed on _every_ scan,
   although only the details panel reads them, for one package at a time.

Net effect: fast on fast disks with small catalogs, painful on slow disks
and network shares with large ones — and a UI freeze on top of the wait.

### What was changed

#### 1. Lazy asset extraction (`src/models/extension.ts`, `src/utils.ts`, `src/views/detailsPanel.ts`, `src/extension.ts`)

- `Assets` (`src/models/extension.ts:114–149`) gained `readmePath` /
  `changelogPath` / `imagePath` (the in-archive paths, recorded during the
  scan) plus a `loaded` flag; `image` / `readme` / `changelog` are
  documented as populated on demand via `ensureAssets` and stay `''` after
  a scan.
- `getExtensions` (`src/utils.ts:284–297`) now stores only the asset paths;
  it no longer touches the README/CHANGELOG/icon contents.
- New exported `ensureAssets(extension)` (`src/utils.ts:342`): a no-op once
  `assets.loaded` is set; otherwise reads the `.vsix` with
  `fs.promises.readFile` + `new AdmZip(buffer)`, extracts the README /
  CHANGELOG text and the icon (base64 `data:image/png` URL, as before) and
  sets `loaded = true`. On failure it logs the error and leaves the asset
  contents empty — `loaded` is intentionally _not_ set, so a later call
  re-attempts.
- `DetailsPanel.update` (`src/views/detailsPanel.ts:82–95`) now awaits
  `ensureAssets(pkg.extension)` (`src/views/detailsPanel.ts:93`) before
  regenerating the webview HTML; the `cmdView` / `cmdInstall` /
  `cmdUninstall` handlers (`src/extension.ts:79`, `:103`, `:118`) now
  `await` the now-async update.

#### 2. In-memory scan cache (`src/utils.ts`)

- Module-level `extensionCache` (`src/utils.ts:51`): a per-session `Map`
  from absolute `.vsix` path to `{ mtimeMs, size, extension }`. It lives
  only in the exthost heap and is **deliberately not persisted to disk**:
  the `.vsix` files are the local source of truth, and a disk cache would
  add invalidation complexity and a tamperable persisted state.
- An entry is reused only if _both_ `mtimeMs` and `size` of a fresh
  `fs.promises.stat` match (`src/utils.ts:235`); on a hit the cached
  `Extension` is reused and the per-scan fields are re-derived from the
  fresh stat: `source` (`src/utils.ts:240`) and
  `metadata.publishedAt` = file ctime (`src/utils.ts:241`).
- On a miss the file is parsed (now cheaply, see above) and the entry is
  stored (`src/utils.ts:314`). **Failures are never cached**
  (`src/utils.ts:316–318`), and entries whose file no longer appears in
  the discovered sources are pruned at the start of each scan
  (`src/utils.ts:222`).
- Every scan appends a one-line summary to the 'Private Marketplace' output
  channel: `Scan complete: N file(s), X cache hit(s), Y parsed, Z failed,
T ms` (`src/utils.ts:326–328`).

#### 3. Non-blocking async I/O (`src/utils.ts`)

- `getExtensionPathsRecursively` is now async on `fs.promises.readdir`
  (`src/utils.ts:20–46`), with the same depth-3 cap and the same
  swallow-and-`console.log` behavior on unreadable directories.
- Per file: `fs.promises.stat` + `fs.promises.readFile` of the whole file
  into a Buffer, then `new AdmZip(buffer)` (`src/utils.ts:249`) — adm-zip
  accepts a Buffer.
- One `setImmediate` event-loop yield per file (`src/utils.ts:321`) so a
  large scan can no longer freeze the extension host / UI.

#### 4. Progressive tree display (`src/views/treeViewProvider.ts`, `src/utils.ts`)

- `getExtensions(dirs, onBatch?)` invokes `onBatch` with the _cumulative_
  extension list after every 10 newly accepted extensions (cache hit or new
  parse) and once more unconditionally at completion (`src/utils.ts:244–247`,
  `:308–312`, `:324`); `getPackages(dirs, onBatchPackages?)` wraps it with
  the `groupPackages` helper (`src/utils.ts:78–95`) so progressive
  consumers get cumulative `Package[]` snapshots. Scan-failure reporting
  (warning + output channel) still happens exactly once, at completion
  (`src/utils.ts:102–120`).
- `TreeViewProvider.getData` (`src/views/treeViewProvider.ts:108–130`) now
  runs the scan as a **background job**: a fetch with no scan in flight
  starts the job and returns the currently displayed list immediately; on
  completion it fires `pvmp.updateBadge` **exactly once**
  (`src/views/treeViewProvider.ts:114`) — so the tree badge count and the
  optional auto-update can no longer act on a partial catalog.
- `onScanBatch` (`src/views/treeViewProvider.ts:138–142`) sorts each
  snapshot by the current sort mode, stores it as the view's list, and
  fires the tree-data event directly (since `refresh()` is a no-op while a
  scan is running) — the tree renders each batch as it arrives.
- The previously displayed list is kept until the first batch of a new
  scan arrives (`src/views/treeViewProvider.ts:40–41`): no "No Extensions
  Found!" welcome-view flash on refresh.
- `refresh()` is a no-op while a scan is in flight
  (`src/views/treeViewProvider.ts:55–58`) — the in-flight scan already
  reflects the current disk state.
- The `scanSettled` flag (`src/views/treeViewProvider.ts:47`) absorbs the
  follow-up view-update fetch caused by the completion batch: instead of
  starting a redundant rescan of the just-scanned sources it just resets
  the flags (`src/views/treeViewProvider.ts:122–127`).
- `pvmp.batchUpdate` (`src/extension.ts:48–58`) calls `getPackages` without
  a callback: **unchanged** — full scan, await completion.

### Behavior after the change

- The tree populates progressively (batches of ~10 packages) on every scan;
  refreshes during a scan are no-ops; the previously shown list stays
  visible until the first batch arrives.
- The first scan after a window start parses everything; every subsequent
  scan in the session (refresh, sort toggle, hourly check, workbench
  re-query) is served from the cache and completes near-instantly when
  nothing changed. A replaced/changed `.vsix` (new mtime or size) is
  re-parsed; deleted files are pruned from the cache.
- The scan no longer freezes the UI; the details panel is the only place
  where a package's README/CHANGELOG/icon are read, and only for the one
  open package, when the panel opens/updates.
- The tree badge and the auto-update fire once, after the scan completes.

### Accepted limitations

- **Per-file DEFLATE decompression still runs on the main thread**, in
  small chunks (no `worker_threads`, no per-file parallelism).
- **No on-disk cache**: the cache lives in the exthost heap and is lost on
  window reload (by design — the `.vsix` files are the source of truth).
- A `.vsix` replaced while keeping **both** mtime and size would be served
  stale (such a replacement is indistinguishable to any mtime-based check).
- While a new scan is running, the tree shows the previous (stale) list
  until the first batch arrives.
- Auto-update is deferred to scan completion (intended: it must see the
  complete catalog).
- If asset extraction fails when a panel opens (e.g. the file was removed
  in between), the panel shows empty README/CHANGELOG/icon for that
  package; the error is logged and the next open re-attempts.

### Verification performed

No automated test suite exists (per `AGENTS.md` §6/§11), so verification
was the quality gates plus dev-host runs:

- **Quality gates:** `npm run build:check`, `npm run lint`, and
  `npm run format:check` all pass.
- **Dev-host runs** (F5 "Run Extension") against a source directory with
  sample `.vsix` files:
  - initial scan: the 'Private Marketplace' output channel shows
    `Scan complete: N file(s), 0 cache hit(s), N parsed, 0 failed, T ms`
    and the tree fills in progressively; the UI stays responsive during
    the scan;
  - immediate repeat refresh: the summary line shows all cache hits and
    completes near-instantly;
  - touch/replace one `.vsix` → exactly that file is re-parsed, the rest
    hit the cache; delete one → its entry is pruned and the next summary
    is consistent;
  - opening the details panel loads the package's icon / README /
    CHANGELOG on open (a package without a readme asset shows an empty tab,
    no crash);
  - the tree badge and auto-update fire once, on completion; a `refresh`
    during a running scan does not start a second scan; `pvmp.batchUpdate`
    behaves as before.

### Files changed

Source code:

- `src/utils.ts` — cheap parse (asset paths only) + `ensureAssets`; in-memory `extensionCache` (mtime+size invalidation, per-scan pruning, failures never cached); async `fs.promises` scan I/O with a per-file event-loop yield; `onBatch` / `onBatchPackages` callbacks; per-scan summary line in the output channel
- `src/views/treeViewProvider.ts` — background scan job in `getData` (`scanRunning` / `scanSettled`), `onScanBatch` progressive rendering, `refresh()` no-op while a scan is in flight, `pvmp.updateBadge` fired once per scan on completion
- `src/views/detailsPanel.ts` — `update()` awaits `ensureAssets` before regenerating the webview
- `src/models/extension.ts` — `Assets` path fields (`readmePath` / `changelogPath` / `imagePath`) + `loaded` flag
- `src/extension.ts` — `cmdView` / `cmdInstall` / `cmdUninstall` now `await` the now-async details-panel update

Documentation:

- `IMPLEMENTATION_SUMMARY_1.md` — this chapter
- `README.md` — untouched (it makes no claim about scan speed or up-front
  data reads; its statements remain true under the new behavior)

Nothing was committed; `out/` and `node_modules/` remain generated/ignored.

## Implementation #4 — view title bar button order (VSCodium sorts buttons by title)

Date: 2026-12-05
Related plan: none (small user-requested change)

### Problem

The user wanted the settings gear button on the far right of the view title
bar, after the "Update All" button. Reordering the `view/title` menu
entries in `package.json` had **no visible effect** on VSCodium `1.143`:
the rendered order stayed `Add, Open, Refresh, Retry, Sort, Update` —
a perfect A→Z by command title.

### Root cause

The VSCodium build sorts the view title bar's `navigation` group buttons
**alphabetically by their command title**, ignoring the `package.json`
contribution order (stock VS Code renders them in contribution order). The
evidence was the rendered row itself: **A**dd Directory Source, **O**pen
Settings, **R**efresh Extension Sources, **R**etry Failed Updates,
**S**ort Extensions, **U**pdate All Extension to Latest — and the same
pattern in every earlier screenshot (including commands since removed).

### What was changed

- `package.json` command titles gained numeric prefixes in the desired
  visual order (digits sort before letters in every collation):
  `1. Add Directory Source`, `2. Refresh Extension Sources`,
  `3. Retry Failed Updates`, submenu label `4. Sort Extensions`,
  `5. Update All Extension to Latest`.
- `pvmp.openSettings` keeps its clean title `Open Settings` — starting
  with a letter, it now sorts after every numbered button and therefore
  renders on the **far right** (after "Update All"), as requested.
- The `view/title` contribution order was also aligned to the same layout
  (addSource, refresh, retryFailedUpdates, sort, batchUpdate,
  openSettings), so builds that honor contribution order (stock VS Code)
  render the identical row.
- Side effect (accepted): the command palette and button tooltips now show
  the numbered titles, e.g. "Private Marketplace: 2. Refresh Extension
  Sources".

### Verification performed

- `package.json` is valid JSON; `npm run build:check`, `npm run lint`, and
  `npm run format:check` pass.
- **Manual (user):** after reloading the Extension Development Host, the
  title bar renders folder, refresh, warning, sort, cloud-upload, gear —
  with the gear on the far right.

### Files changed

- `package.json` — numeric title prefixes + `view/title` entry order
- `IMPLEMENTATION_SUMMARY_1.md` — this chapter
- `AGENTS.md` — VSCodium title-sort quirk documented

Nothing was pushed; `out/` and `node_modules/` remain generated/ignored.

## Implementation #5 — `privateMarketplace.checkUpdate` frequency dropdown (boolean toggle → string-enum setting)

Date: 2026-12-05
Related plan: `.kilo/plans/1796502635543-check-update-frequency-dropdown.md`

### Problem

`privateMarketplace.checkUpdate` was a boolean enable-toggle (a checkbox in
the Settings UI) driving a hardcoded 1-hour `setInterval` refresh of the tree
view: users could only choose "on" (every hour) or "off". The setting was
converted into a string-enum frequency dropdown (**Settings UI only** — no
title-bar menu) with the options `off`, `1h`, `6h`, `12h`, `24h`, `1w` and a
default of `off`.

### What was changed

#### `package.json`

- `privateMarketplace.checkUpdate` is now `type: string` with
  `enum: [off, 1h, 6h, 12h, 24h, 1w]`, `default: off`, and
  `markdownEnumDescriptions` (Disabled / Check every 1 hour / Check every
  6 hours / Check every 12 hours / Check every 24 hours / Check every
  1 week); `order: 1` is unchanged, so the Settings UI renders a dropdown
  instead of a checkbox.

#### `src/constants.ts`

- Six value constants `checkUpdateOff` / `checkUpdate1h` / `checkUpdate6h` /
  `checkUpdate12h` / `checkUpdate24h` / `checkUpdate1w` plus the mapping
  `checkUpdatePeriodMs: Record<string, number>` (value → period in ms; `off`
  maps to 0). The enum values match the `package.json` enum one-to-one.

#### `src/extension.ts`

- The hardcoded hourly `setInterval` was replaced by a **single re-arming
  `setTimeout`** (`updateCheckerId`): on expiry it logs `Checking for
Updates`, calls `extensionViewProvider.refresh()` (exactly one catalog
  rescan per period), and re-arms the identical period. At most one timer is
  pending at any time; no `setInterval`, no polling. When the value is `off`
  (the default) no timer is scheduled at all.
- A value normalizer: a stored boolean `true` → `1h` (the old toggle's only
  effect), any string used as-is, anything else (`undefined`, `false`, an
  unexpected string) → `off`.
- A `stopCheckUpdate()` helper (`clearTimeout`) — called before every new
  schedule and from the `dispose` wrapper pushed to `context.subscriptions`.
- A `checkUpdateGeneration` guard: each `startCheckUpdateInterval()`
  invocation carries a generation marker and aborts after its async setting
  read if superseded, so rapid setting changes can never double-schedule a
  second timer chain.
- The `onDidChangeConfiguration` listener restarts the checker on any change
  to the setting, including frequency-to-frequency changes (e.g. `1h` →
  `6h`); the first refresh occurs exactly one full period after each
  (re)start.

#### Why there is no 1-month option

A `1 month` option was evaluated during planning and **excluded** (removed at
the user's request): Node.js clamps any `setTimeout`/`setInterval` delay
greater than 2^31-1 ms (≈ 24.8 days) to 1 ms, so a 30-day timer would become
a 1 ms busy loop of full catalog rescans. The longest supported period is
`1w` = 604,800,000 ms, far below that limit; the clamp is recorded in a code
comment (`src/extension.ts`) so any future >24.8-day period gets chunked
scheduling instead of a raw delay.

### Behavior after the change

- The Settings UI shows a frequency dropdown (off / 1 hour / 6 hours /
  12 hours / 24 hours / 1 week); the default `off` keeps default users
  exactly as before (the old boolean had no default, i.e. undefined ⇒
  disabled).
- A user who stored `true` continues to get the 1-hour check; any other
  unknown value disables the checker.
- Changing the frequency restarts the timer chain from a fresh full period
  (no credit for the time already elapsed at the old frequency), matching the
  old restart-on-toggle behavior.

### Verification performed

- `npm run build:check`, `npm run lint`, and `npm run format:check` pass.
- `src/` contains no `setInterval` and no hardcoded hourly delay; the
  `package.json` enum matches the `checkUpdatePeriodMs` keys in
  `src/constants.ts` one-to-one (no `1mo` value anywhere in `src/` or
  `package.json`).
- Manual F5 verification (dropdown rendering, start/stop/restart log
  messages) is deferred to the user.

### Documentation sync (this step)

- `README.md` — the "Optional:" configuration bullet now describes choosing a
  frequency for the "Check Update" setting instead of ticking a checkbox.
- `AGENTS.md` — §4.1 (re-arming `setTimeout` at the selected frequency +
  generation guard), the §4.6 table row (`string`, default `off`), and the
  `src/extension.ts` repo-map entry.

### Files changed

- `src/constants.ts` — value constants + `checkUpdatePeriodMs`
- `src/extension.ts` — re-arming `setTimeout` scheduler, `stopCheckUpdate()`,
  generation guard, value normalizer
- `package.json` — `privateMarketplace.checkUpdate` string-enum dropdown,
  default `off`
- `README.md`, `AGENTS.md`, `IMPLEMENTATION_SUMMARY_1.md` — documentation
  sync (this chapter)

Nothing was committed; `out/` and `node_modules/` remain generated/ignored.
