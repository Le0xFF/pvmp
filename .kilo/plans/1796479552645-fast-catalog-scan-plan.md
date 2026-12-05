# Plan: Fast, non-blocking, progressive catalog scan (Option A)

## Objective

Eliminate the root causes of slow extension fetching in `pvmp` (fast on some hosts, painful on slow ones):

1. **No caching** — every tree refetch re-reads and re-parses _every_ `.vsix` in every source.
2. **Synchronous, whole-zip I/O on the extension host main thread** (`readdirSync`, `new AdmZip(path)`, `zip.readAsText(...)`), which freezes the exthost during a scan.
3. **Heavy per-file cost** — README/CHANGELOG/icon are decompressed for _every_ package on every scan even though only the details panel needs them, for one package at a time.

Deliver **Option A** (agreed with the user):

- **A. In-memory scan cache** keyed by (absolute path, mtime, size) — in the exthost heap only, never persisted to disk.
- **B. Non-blocking scan** — all file I/O via `fs.promises` (libuv thread pool) + event-loop yields between files; the UI no longer freezes.
- **C. Progressive tree display** — the tree view fills in as the scan progresses; the `pvmp.updateBadge` / auto-update trigger fires **only when the scan completes**.
- **D. Lazy asset extraction** — the scan parses only `extension.vsixmanifest` + `extension/package.json` (plus asset _paths_); README/CHANGELOG/icon are extracted from the zip only when the details panel opens a package.

## Analysis

- `TreeViewProvider.getData()` (`src/views/treeViewProvider.ts:79-95`) calls `getPackages()` on **every** `getChildren` invocation; `getPackages` → `getExtensions` (`src/utils.ts:164-250`) recursively `readdirSync`s each source (depth 3), then for each `.vsix`: `new AdmZip(path)` (reads the whole file), `readAsText` of manifest, `package.json`, **README, CHANGELOG**, `readFile` of the icon, plus `fs.statSync`. All synchronous on the exthost main thread; the single `await parser.parseStringPromise(...)` only yields a microtask.
- Refetches are triggered by: refresh button, sort commands, `addSource`, install/uninstall, the hourly `checkUpdate` interval, and VS Code-internal workbench re-queries (window reload, view re-render, focus).
- `DetailsPanel` (`src/views/detailsPanel.ts`) renders `ext.assets.readme/changelog/image` into the webview HTML in `_getHtmlForWebView`; it is the only consumer of those assets, and only for the one open package.
- `getPackages` is also called directly by `pvmp.batchUpdate` (`src/extension.ts:49`) — it must keep working as "await full scan, then act".
- `pvmp.updateBadge` handler (`src/extension.ts:33-46`) sets the tree badge (must stay a `{ value, tooltip }` object — VSCodium exthost crash quirk, see NOTE at `src/extension.ts:35-37`) and runs auto-update; today it fires on every `getData()`, which would be wrong with a partial scan.
- The `Package`/`Extension` objects are never mutated after creation except `Package.selectedIndex` (on `Package`, not `Extension`), so sharing one parsed `Extension` instance across scans is safe. `Extension.source` and `Extension.metadata.publishedAt` (file ctime) are the only per-scan fields and must be re-derived on a cache hit.

## Assumptions / decisions (settled with the user)

- Cache is **in-memory only** (per window/exthost session). No on-disk cache: the .vsix files are the local source of truth, a disk cache adds invalidation complexity and a tamperable persisted state. Security: the cache is a memoization of a pure function `(path, mtime, size) → parsed Extension`; it adds no new trust boundary (the product's trust model is already "anything in a user-configured source directory is distribution content"). Invalidation key is `mtimeMs + size` (not mtime alone). Failures are **not** cached.
- No `worker_threads`, no per-file parallelism: sequential processing + `fs.promises` I/O + `setImmediate` yield between files. Remaining per-file DEFLATE CPU still runs on the main thread in small chunks (accepted, documented as a known limitation).
- During a new scan the tree keeps showing the previous (stale) list until the first result batch arrives — avoids flashing the "No Extensions Found!" welcome view on every refresh.
- `pvmp.updateBadge` (badge + auto-update) fires only on scan completion.
- `media/js/webview.js` and the webview message protocol are **not** changed.
- No new npm dependencies. `adm-zip` accepts a `Buffer` in its constructor (`new AdmZip(buffer)`); if the implementing subagent has any doubt, verify against adm-zip's docs/source (WebFetch) before relying on it.

## Implementation Plan

### Step 1 — Lazy asset extraction (model + utils + details panel)

**Objective**

Make the per-file parse cheap: store asset _paths_ during the scan and extract README/CHANGELOG/icon on demand when the details panel opens a package.

**Motivation**

README/CHANGELOG decompression is the largest per-file CPU cost and is needed by exactly one consumer (the details panel) for one package at a time. Doing this first keeps the codebase correct and green before the cache/async/progressive steps build on the cheaper parse.

**Files to Read**

- `src/models/extension.ts`, `src/utils.ts` (esp. `getExtensions` lines 164-250), `src/views/detailsPanel.ts`, `src/extension.ts` (`cmdView`/`cmdInstall`/`cmdUninstall` handlers), `media/js/webview.js` (no change; sanity-check only).

**Files to Modify**

- `src/models/extension.ts` — `Assets` class: add `readmePath: string = ''`, `changelogPath: string = ''`, `imagePath: string = ''` and `loaded: boolean = false`.
- `src/utils.ts` — in `getExtensions`: stop calling `zip.readAsText(readmePath/changelogPath)` / `zip.readFile(imagePath)`; store the paths into `extension.assets.readmePath` etc. instead (contents stay `''`). Add exported `ensureAssets(extension: Extension): Promise<void>`: no-op if `extension.assets.loaded`; otherwise `await fs.promises.readFile(extension.extensionPath)` → `new AdmZip(buffer)` → read readme/changelog text and icon (base64 `data:image/png` URL, as today) → set `loaded = true`. On read/parse error: `console.error`, leave assets empty (panel then shows no icon/empty markdown), do not throw. Update JSDoc of `getPackages`/`getExtensions` to reflect cheap parsing.
- `src/views/detailsPanel.ts` — `update(pkg)` becomes `async`: `await ensureAssets(pkg.extension)` before building HTML. `selectVersion` calls it via `void this.update(...)`.
- `src/extension.ts` — `cmdView`, `cmdInstall`, `cmdUninstall` handlers: `await`/`void` the now-async `DetailsPanel.currentPanel?.update(pkg)` calls.

**Dependencies**

- None (first step).

**Expected Output**

Tree scan reads only manifest + package.json per `.vsix`; opening the details panel briefly loads that one package's README/CHANGELOG/icon, then renders exactly as before.

**Verification**

- `npm run build:check`, `npm run lint`, `npm run format:check` all pass.
- F5 with a sample `.vsix` directory: tree lists extensions; opening the details panel shows icon, README and CHANGELOG tabs correctly (including a package with _no_ readme asset → empty tab, no crash).

**Build**

Run `npm run build:check && npm run lint && npm run format:check`; fix any errors introduced by this step. Project must compile cleanly.

**Risks**

- `DetailsPanel.update` now async: callers must not silently drop rejections — `ensureAssets` swallows its own errors by design, so `update` itself cannot reject.
- A package whose zip is unreadable at panel-open time (file removed between scan and open) degrades to empty assets, not an error dialog — acceptable, documented in `ensureAssets` JSDoc.

**Instructions for the Subagent**

Implement only this step; do not add caching, async scan, or progressive display. Keep diffs minimal, no unrelated refactoring. Verify panel rendering manually (F5) before finishing; run the three npm checks; do not commit. If the adm-zip Buffer constructor or any API is unclear, WebFetch the library/API docs instead of assuming.

### Step 2 — In-memory scan cache

**Objective**

Add a per-session cache so repeat scans (hourly check, refresh, sort toggle, workbench re-queries) skip zip parsing for unchanged files.

**Motivation**

Repeat scans are the dominant cost on slow hosts; a `(path, mtimeMs, size)`-keyed cache reduces them to one `stat` per file + a Map lookup.

**Files to Read**

- `src/utils.ts` (post-Step-1 state), `src/models/extension.ts`.

**Files to Modify**

- `src/utils.ts` only:
  - Module-level `const extensionCache = new Map<string, { mtimeMs: number; size: number; extension: Extension }>()` keyed by **absolute file path**.
  - In `getExtensions`, per discovered path: `fs.statSync(path)` (promoted to `fs.promises` in Step 3); if a cache entry matches `mtimeMs` **and** `size` → reuse the cached `Extension`, then re-derive `extension.source` (`longestMatchingSource(path, dirs) ?? discoveredBy.get(path) ?? ''`) and `extension.metadata.publishedAt = stat.ctime` from the **fresh** stat.
  - On cache miss: parse as in Step 1 (cheap parse) and store the new entry.
  - **Never cache failures.** After discovery, prune cache entries whose path is no longer in the discovered set.
  - Append one summary line to the 'Private Marketplace' output channel on scan completion: file count, cache hits, parsed files, duration in ms (reuse the existing `getLogChannel`).
  - Update `getPackages`/`getExtensions` JSDoc (cache semantics: mtime+size invalidation, in-memory, pruned per scan).

**Dependencies**

- Step 1 (cheap parse is what gets cached).

**Expected Output**

First scan after window start parses all files; every subsequent scan within the session parses only new/changed files. A replaced `.vsix` (different size or mtime) is re-parsed; a file with matching mtime+size is served from cache.

**Verification**

- `npm run build:check`, `npm run lint`, `npm run format:check`.
- F5: first refresh parses everything (check output-channel summary line); immediate second refresh → summary shows all cache hits and takes ~instantly. Touch/replace one `.vsix` → that file is re-parsed, others hit. Delete a file → its cache entry is pruned (next summary consistent).

**Build**

Same three npm checks; project must compile cleanly.

**Risks**

- Stale-data window: a file replaced while keeping _both_ mtime and size would be served stale — accepted (such a replacement would be indistinguishable to any mtime-based watcher; ctime is used for `publishedAt` ordering and changes on any write).
- Memory: one parsed `Extension` per catalog file for the session's lifetime — same order as today's per-scan allocation, bounded by catalog size.
- Cache is shared by all scans in the exthost (tree + `pvmp.batchUpdate`): correct by construction since the key includes mtime+size.

**Instructions for the Subagent**

Implement only this step. Do not change I/O to async (Step 3), do not touch the tree view (Step 4). Keep changes inside `src/utils.ts`. Run the three npm checks; verify the cache-hit behavior manually via F5 and the output-channel summary. Do not commit.

### Step 3 — Non-blocking async I/O

**Objective**

Move all scan I/O off the exthost main thread's synchronous path so a scan can no longer freeze VS Code.

**Motivation**

`readdirSync` recursion and `new AdmZip(path)` (full-file read) are the freeze sources; `fs.promises` runs I/O on the libuv thread pool and genuinely yields the event loop.

**Files to Read**

- `src/utils.ts` (post-Step-2 state).

**Files to Modify**

- `src/utils.ts` only:
  - Replace `getExtensionPathsRecursively` with an async version using `await fs.promises.readdir(dir, { withFileTypes: true })` (same depth-3 cap, same error-swallow behavior, recursive over subdirectories).
  - `getExtensions`: `await` the discovery loop per source; `const stat = await fs.promises.stat(extensionPath)` per file (replace the Step-2 `statSync`); read the zip with `const buffer = await fs.promises.readFile(extensionPath)` and `new AdmZip(buffer)` (verify adm-zip's Buffer constructor support first — WebFetch its docs/source if in doubt); after each processed file yield the event loop with `await new Promise<void>((r) => setImmediate(r))`.
  - `ensureAssets` (Step 1) already uses `fs.promises.readFile` — keep it.
  - Update JSDoc where the sync semantics are mentioned.

**Dependencies**

- Steps 1–2.

**Expected Output**

Scans of large catalogs no longer block the exthost event loop: the UI stays responsive during a scan.

**Verification**

- `npm run build:check`, `npm run lint`, `npm run format:check`.
- F5 with a sizeable `.vsix` directory: during the initial scan, typing in the editor / other extensions remain responsive; scan results identical to the synchronous version (same packages, same ordering since processing stays sequential and in discovery order).

**Build**

Same three npm checks; project must compile cleanly.

**Risks**

- adm-zip Buffer constructor: if it is unsupported in the pinned version, fall back to `zip = new AdmZip(); zip.addLocalFile`-free path is **not** acceptable — instead confirm the API and, if truly unavailable, keep `new AdmZip(path)` but read the file bytes via `fs.promises.readFile` first is impossible; in that (unlikely) case report back before changing design. Check `node_modules/adm-zip` types/source before implementing.
- Per-file DEFLATE decompression still runs on the main thread in chunks (accepted limitation, no worker_threads in scope).
- Error behavior must stay identical: unreadable directory → logged + skipped; unreadable file → recorded in `failures`, not cached.

**Instructions for the Subagent**

Implement only this step inside `src/utils.ts`. No tree-view changes, no new features. Confirm results match the pre-change behavior (sequential, discovery order) via F5; run the three npm checks; do not commit. WebFetch/inspect library sources before assuming any API.

### Step 4 — Progressive tree display

**Objective**

Populate the tree view incrementally while a scan runs; fire `pvmp.updateBadge` (badge + auto-update) only on scan completion.

**Motivation**

Users see the list filling in instead of waiting (or freezing) for the whole catalog; auto-update can no longer act on a partial catalog.

**Files to Read**

- `src/utils.ts` (`getPackages`/`getExtensions`), `src/views/treeViewProvider.ts`, `src/extension.ts` (`cmdUpdateBadge` handler — do **not** modify its badge object shape or the VSCodium NOTE).

**Files to Modify**

- `src/utils.ts`:
  - `getExtensions(dirs, onBatch?: (extensions: Extension[]) => void)` — after every 10 newly accepted extensions (and once at completion) invoke `onBatch` with the _cumulative_ extension array so far; failures still reported only at completion by `getPackages` (unchanged warning/channel behavior).
  - `getPackages(dirs, onBatchPackages?: (packages: Package[]) => void)` — extract the existing grouping code (package lookup/create + `addExtension`) into a local helper `groupPackages(extensions): Package[]` (with `getExtensionInstalledVersion` per new package, as today); when a callback is given, call `onBatchPackages(groupPackages(batch))` for each `onBatch` payload (re-grouping the cumulative array per batch is fine — cheap), and sort the final result as today before resolving.
- `src/views/treeViewProvider.ts`:
  - State: `private scanRunning = false;` keep `private packages: Package[]` as the _latest displayed_ list (stale-kept until the first batch of a new scan arrives — never clear it at scan start).
  - `getData()`: if `scanRunning` → return `this.packages` immediately (partial or stale). Otherwise start a scan job: `scanRunning = true`; `void getPackages(getExtensionSources() || [], (partial) => { this.packages = sortPackages(partial, sortMode); this.refresh(); }).then((final) => { this.scanRunning = false; this.packages = sortPackages(final, sortMode); void vscode.commands.executeCommand(CONSTANTS.cmdUpdateBadge, final); this.refresh(); })` where `sortPackages` is the current inline sort logic (nameAsc/nameDesc/recent) factored into a helper (source mode needs no sorting of the flat list here; `getChildren` handles grouping). `getData` returns `this.packages`.
  - `refresh()`: no-op while `scanRunning` (the in-flight scan already reflects current disk state); otherwise `fire(undefined)` as today.
  - `getChildren(SourceGroupNode)` and node construction are unchanged (they read `this.packages`; partial lists simply render fewer rows until later batches re-fire).
  - Remove the `executeCommand(cmdUpdateBadge, ...)` call from the current `getData` body — it now happens exactly once per scan, on completion.
- `src/extension.ts`: no functional changes expected; the `cmdUpdateBadge` handler stays byte-for-byte compatible (especially the badge-object NOTE at lines 35-37).

**Dependencies**

- Steps 1–3.

**Expected Output**

- Cold start / refresh: tree fills in batches (~every 10 packages) until the scan completes; previous list stays visible in the meantime.
- Badge and auto-update trigger only after the scan is fully done (auto-update sees the complete catalog).
- A `pvmp.refresh` click during a running scan does not start a second scan.
- `pvmp.batchUpdate` (which calls `getPackages` without a callback) behaves exactly as before.

**Verification**

- `npm run build:check`, `npm run lint`, `npm run format:check`.
- F5: with a source directory containing many `.vsix` files, the list appears progressively; the tree badge appears only at the end. Enable `privateMarketplace.autoUpdate` (dev host) with an updatable sample → batch update fires once, after completion. Sort modes (A→Z, Z→A, recent) and source-group mode render correctly from partial and final lists; expanding a `SourceGroupNode` lists the packages that source provides. Reload window (F5) → everything still works.

**Build**

Same three npm checks; project must compile cleanly.

**Risks**

- Re-entrant `getChildren` calls from the workbench during a running scan must return the partial list fast (they do — no await left in that path) and must never start a second job.
- Auto-update during a long scan is deferred to completion — intended; note it in the step's summary to the user.
- The welcome view ("No Extensions Found!") must not flash mid-scan — guaranteed by keeping the stale list until the first batch; a genuinely empty scan ends with the welcome view, as before.

**Instructions for the Subagent**

Implement only this step. Do not modify `media/js/webview.js`, `detailsPanel.ts`, or the badge handler's behavior. Verify the full manual checklist above via F5 before finishing; run the three npm checks; do not commit.

### Step 5 — Documentation

**Objective**

Record the change in the repo's rolling implementation log and keep the README honest.

**Motivation**

Repo convention (`AGENTS.md` §3): `IMPLEMENTATION_SUMMARY_1.md` is the rolling log with numbered chapters.

**Files to Read**

- `IMPLEMENTATION_SUMMARY_1.md` (chapter style), `README.md` (feature/limitation sections).

**Files to Modify**

- `IMPLEMENTATION_SUMMARY_1.md` — new chapter: fast non-blocking catalog scan (in-memory mtime+size cache, `fs.promises`-based async I/O, progressive tree population with badge/auto-update on completion, lazy README/CHANGELOG/icon extraction on panel open); note the accepted limitation (per-file DEFLATE still on the main thread in small chunks) and the stale-until-first-batch display behavior.
- `README.md` — only if it claims scanning is instantaneous/synchronous: add one or two lines stating the list populates incrementally and details (README/changelog/icon) load when the panel opens. If nothing conflicts, leave the README untouched.

**Dependencies**

- Steps 1–4.

**Expected Output**

Documentation matches implemented behavior.

**Verification**

- `npm run lint` (markdown is not linted, but confirm no accidental code edits); re-read both files for accuracy.

**Build**

Docs-only step; still run `npm run build:check` to be safe (no code touched).

**Risks**

- None (no code changes).

**Instructions for the Subagent**

Write documentation only; match the existing chapter style and tone of `IMPLEMENTATION_SUMMARY_1.md`. Do not modify any source file. Do not commit.

## Completion Criteria

- All five steps completed, each reviewed and approved by the user before the next begins.
- `npm run build:check && npm run lint && npm run format:check` pass after every step.
- Manual F5 checklist passes: progressive population, no UI freeze during scans, instant repeat scans (cache), details panel assets on open, badge/auto-update only at completion, source-group and sort modes, `pvmp.batchUpdate`, window-reload revival, VSCodium badge behavior unchanged.
- No extra functionality introduced; no network access introduced; `out/` never hand-edited; nothing committed or published.

## Out of Scope

- On-disk/persistent caching, file-system watchers (the hourly interval + cheap cached rescans are retained as-is).
- `worker_threads` or parallel per-file parsing.
- Semver-safe version comparison, `failedUpdates` key format, and all other known quirks from `AGENTS.md` §9 (untouched).
- Changes to the webview script, message protocol, CSP, or packaging/CI.
