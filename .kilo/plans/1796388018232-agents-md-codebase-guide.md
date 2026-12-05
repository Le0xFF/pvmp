# Plan: Create a comprehensive AGENTS.md for the pvmp repository

## Objective

Create `AGENTS.md` at the repository root of `pvmp` (a VS Code extension providing a private, offline extension marketplace) containing as much information as possible for any future subagent: project overview, architecture, build/dev workflow, code style, release process, known quirks, and working conventions.

## Analysis

**Current state**

- `AGENTS.md` does not exist yet. The repo root contains: `package.json`, `esbuild.js`, `tsconfig.json`, `eslint.config.js`, `.prettierrc`, `.editorconfig`, `.gitignore`, `.gitattributes`, `.vscodeignore`, `README.md`, `CHANGELOG.md`, `LICENSE` (MIT), `media/`, `src/`, `.vscode/`, `.github/workflows/release.yaml`, and an empty `.kilo/plans/`.
- The codebase is fully read and analyzed (all ~1,173 lines of TS source + webview JS + every config file). Key facts extracted:
  - **Product**: `pvmp` "Private Marketplace" by publisher `oxdev03`, v0.1.1, MIT, VS Code engine `^1.90.0`, activated on `onStartupFinished`, entry `./out/extension.js` (esbuild bundle). Users point it at local directories containing `.vsix` files (scanned recursively, max depth 3) and install/update/uninstall extensions via the built-in `workbench.extensions.*` commands. No network access by design (offline/corporate use).
  - **Source layout**:
    - `src/extension.ts` (166 ln) — `activate()`: registers tree view `pvmp-extensions` (activity bar container `pvmp-activitybar`), all `pvmp.*` commands, the `pvmp-extension-details` webview panel serializer, the hourly update-check interval (gated by `privateMarketplace.checkUpdate`), and a config-change listener that (re)starts the interval. Contains `// TODO: check vscode engine`.
    - `src/constants.ts` (23 ln) — single source of truth `CONSTANTS` for all command ids (`pvmp.*`), setting keys (`privateMarketplace.*`), view ids, webview message names (`select-version`, `install`, `update`, `uninstall`), and the VS Code built-ins used (`workbench.extensions.installExtension`, `workbench.extensions.uninstallExtension`).
    - `src/utils.ts` (317 ln) — core logic: `getExtensionPathsRecursively` (depth-3 scan for `*.vsix`, read errors swallowed via `console.log`), `getPackages`/`getExtensions` (reads `extension.vsixmanifest` via xml2js `explicitArray:false` + `extension/package.json` from each .vsix; filters by `TargetPlatform` vs `process.platform-arch` unless `any`; extracts identity/metadata/assets/links; `publishedAt` = file `ctime`; icon → base64 `data:image/png`), `installExtension` (copies .vsix to `globalStorageUri/temp/`, runs `workbench.extensions.installExtension`, removes copy), `batchUpdateExtensions` (skips `privateMarketplace.failedUpdates` entries keyed `id+version` with no separator; appends failures; reloads window if anything updated), `uninstallExtension` (by `publisher.id` identifier), `getExtensionSources` (reads global setting, resolves only `${workspaceFolder}` of the first workspace folder), `getWebviewOptions` (localResourceRoots = `media` + `out`).
    - `src/models/extension.ts` (149 ln) — `Extension` model + `Identity` (version, target, engine, preRelease, preview), `Metadata` (identifier, language, description, publisher, categories, publishedAt), `Assets` (image, readme, changelog), `Links` (getStarted, repository, support, learn).
    - `src/models/package.ts` (96 ln) — `Package` groups extensions by manifest `Identity.Id` only (no publisher; cross-publisher collision possible); `addExtension` dedupes by version keeping newer `publishedAt`; `sort()` and `isUpdateAvailable()`/`isSelectedNewer()` use **string** version comparison (not semver-safe); `installedVersion` from `vscode.extensions.getExtension(publisher.id).packageJSON.version`.
    - `src/types/XmlManifest.ts` (71 ln) — xml2js shape of `extension.vsixmanifest` (`$` attribute objects); `src/types/PackageJson.ts` (7 ln) — minimal npm manifest type (`preview`, `engines.vscode`, `categories`).
    - `src/views/treeViewProvider.ts` (50 ln) — flat `TreeViewProvider`; one `TreeNode` per `Package`; icon colored with theme color `privateMarketplace.updateIconColor` when an update is available; `contextValue` ∈ `install|update|uninstall` drives the inline `view/item/context` menu buttons; node click → `pvmp.view` (details panel); `getData()` fires internal `pvmp.updateBadge` which sets the tree badge and triggers auto-update when `privateMarketplace.autoUpdate` is on.
    - `src/views/detailsPanel.ts` (232 ln) — singleton `DetailsPanel` webview; HTML generated server-side; loads `out/webview.js` (nonce script), `media/css/main.css`, `out/github-markdown.css`; markdown rendered with `markdown-it` (html enabled); version dropdown + Install/Update/Uninstall buttons from `@vscode/webview-ui-toolkit`; message protocol `{command, version?}`; panel revived via `registerWebviewPanelSerializer('pvmp-extension-details')`; clicking another tree node updates the existing singleton panel.
    - `media/js/webview.js` (62 ln) — webview script source (bundled to `out/webview.js`); registers design-system components; **hardcodes** the message command strings (must stay in sync with `CONSTANTS.msg*`); top `/* eslint-disable */`.
    - `media/css/main.css` (158 ln) — grid layout for the details panel; `.version-dropdown`, preview/prerelease tag colors; `max-height: 68vh` workaround comment for `vscode-panel-view`.
  - **Build system**: `esbuild.js` creates `out/` if missing, copies `node_modules/github-markdown-css/github-markdown.css` → `out/github-markdown.css` on every run, then builds two bundles: extension (`platform: node`, CJS, entry `src/extension.ts` → `out/extension.js`, `vscode` external) and webview (`target: es2020`, ESM, entry `media/js/webview.js` → `out/webview.js`); modes: default dev, `--watch` (default VS Code build task via `.vscode/tasks.json`), `--production` (minified; also `vscode:prepublish`, auto-run by `vsce package`). npm scripts: `build`=`tsc` (emits _unbundled_ per-file JS to `out/` — usually not what you want; it would overwrite `out/extension.js` with non-bundled output), `build:check`=`tsc --noEmit` (the right typecheck), `bundle`=`build:check && lint && esbuild --production` (correct pre-package pipeline), `lint`/`lint:fix` (ESLint flat config: `@eslint/js` recommended + `typescript-eslint` `recommendedTypeChecked` + `eslint-plugin-prettier/recommended`; type-aware via `project: true`; `@typescript-eslint/no-floating-promises` off; `esbuild.js` and `media/js/webview.js` fully eslint-disabled), `format`/`format:check` (Prettier: singleQuote, trailingComma es5, printWidth 120), `watch:tsc`.
  - **tsconfig**: `module: Node16`, `target: ES2022`, `strict: true`, `rootDir: src`, `outDir: out`, `lib: ES2022 + DOM(+iterable)` (DOM needed for webview-adjacent types).
  - **CI / release** (`.github/workflows/release.yaml`): on push to `main` → Node 18.x → `npm install` → global `@vscode/vsce` → `vsce package` (triggers `vscode:prepublish` → esbuild production) → GitHub Release tagged with `package.json` version + `.vsix` artifact → `vsce publish -p ${{secrets.VSCE_TOKEN}}` (VS Code Marketplace only; publisher `oxdev03`). Publishing happens exclusively via CI; no Open VSX. `CHANGELOG.md` is stale (last entry 0.0.7 vs version 0.1.1). `.vscodeignore` ships `out/` bundles + `media/css` + icons; excludes `src/`, `.github`, tsconfig, node_modules; the `js/webview.js` line matches nothing (the shipped webview script is `out/webview.js`).
  - **Known quirks / tech debt** (intentionally documented; do not "fix" unless the task requires): string-based version comparison everywhere; `failedUpdates` = `id+version` concatenated without separator, never purged; `publishedAt` = file ctime (documented in README); package grouping by `Identity.Id` without publisher; `isCompatibleTarget` exact `platform-arch` match with only `any` wildcard; extension VS Code engine stored but not checked (TODO in extension.ts); icon assumed PNG; template leftovers (`console.log('Congratulations...')`, stale "Extension Tests" launch config pointing to nonexistent `out/test/suite/index`, always-true `registerWebviewPanelSerializer` guard, `packages.map` where `forEach` fits); markdown view doesn't support local images (README-documented); only first `${workspaceFolder}` resolved; webview is a singleton panel; settings read via `getConfiguration('')` (empty section) and written to `ConfigurationTarget.Global`.
  - **No test infrastructure**: no test script, no test directory, no `@vscode/test` dependency. Verification = `npm run build:check` + `npm run lint` (+ `format:check`) + manual F5 in the Extension Development Host with a directory of sample `.vsix` files.

**Components involved**

- One new file: `AGENTS.md` (repo root). No source, config, or CI changes.
- Every existing file listed above serves as the verification reference for the document's claims.

**Architectural constraints**

- `package.json` `contributes` (commands, menus, views, configuration, colors, viewsWelcome) must stay in sync with `src/extension.ts` + `src/constants.ts` — the document must warn about this coupling.
- The extension is offline-only; any suggestion to add network calls is out of scope for this project's purpose.
- Docs-only change: build state is untouched, so "build" verification is simply that `npm run build:check`/`lint` still pass and `git status` shows only the new `AGENTS.md`.

**Relevant dependencies**

- `@types/vscode ^1.90.0`, `@types/node 20.x`, `typescript ~5.4.5`, `esbuild ^0.16.17`, `eslint ^8.57` (flat config), `prettier 3.3.3`, `@vscode/webview-ui-toolkit`, `adm-zip`, `xml2js`, `markdown-it`, `github-markdown-css`.

## Assumptions

1. `AGENTS.md` belongs at the repository root (standard discovery location for coding subagents).
2. Content language: English (the entire repo is in English).
3. The full AGENTS.md draft in **Appendix A** is accurate as of commit `5ae4c98` (v0.1.1); the executing subagents must still spot-check it against the code and correct any drift before writing.
4. No source-code changes are made; the only file added is `AGENTS.md`.
5. `node_modules` may need `npm install` (or `npm ci`) before running lint/typecheck; the executing agent may run it if `out`-independent checks fail from missing deps.
6. The user's coordinator rules (one subagent at a time; revive on empty output with context about what was already done) are followed by the coordinator, not encoded in `AGENTS.md` (they are session mechanics, not project facts). A short "Agent working conventions" section is included in `AGENTS.md` because it is project-relevant guidance.

## Implementation Plan

> Sequential. Each step is executed by a **different** subagent, self-contained below. The coordinator must enforce: one subagent at a time; user review after each step before the next begins.

### Step 1 — Verify facts and write `AGENTS.md`

**Objective**

Produce the final `AGENTS.md` at the repo root from the draft in Appendix A, after spot-checking the fact list in Appendix B against the current code.

**Motivation**

The draft was written from a complete read of the codebase at planning time, but the plan must be executable by a fresh subagent that did not do that read. Verifying the embedded facts against the actual files guarantees the document is accurate at write time, and the verification is cheap because the repo is tiny.

**Files to Read**

- `package.json` (scripts, contributes, engines, dependencies, publisher)
- `src/constants.ts`, `src/extension.ts`, `src/utils.ts`
- `src/models/package.ts`, `src/models/extension.ts`
- `src/views/treeViewProvider.ts`, `src/views/detailsPanel.ts`
- `media/js/webview.js`, `esbuild.js`, `tsconfig.json`, `eslint.config.js`, `.prettierrc`, `.editorconfig`, `.vscodeignore`
- `.github/workflows/release.yaml`, `.vscode/tasks.json`, `.vscode/launch.json`
- `README.md`, `CHANGELOG.md` (to confirm the staleness claim)
- Appendix A + B of this plan (embedded below)

**Files to Modify**

- Create: `AGENTS.md` (repo root, `/home/leo/SOURCEs/pvmp/AGENTS.md`)

**Tasks**

1. Read the files listed above.
2. Check each fact in Appendix B against what you read. Note any discrepancy.
3. Take the Appendix A draft, correct it where the code disagrees (e.g., if a script name, command id, setting key, line-level claim, or CI step changed), and keep everything else verbatim.
4. Write the final document to `AGENTS.md` with UTF-8, LF line endings, and a trailing newline.
5. Run `npm run build:check` (run `npm install` first only if it fails from missing `node_modules`) and `npm run lint`; both must pass unchanged by this docs-only addition.
6. Run `git status` and confirm the only change is the untracked `AGENTS.md`.

**Dependencies**

- Node.js available; `node_modules` or `npm install` access.

**Expected Output**

- A new `AGENTS.md` (~350–450 lines) at the repo root containing all sections of Appendix A, accurate against the current code.
- `build:check` and `lint` passing; clean git status except `AGENTS.md`.

**Verification**

- `git status` shows exactly one new untracked file: `AGENTS.md`.
- `npm run build:check` → exit 0; `npm run lint` → exit 0.
- Every section heading of Appendix A is present in the written file.

**Build**

- This is a docs-only change; no compilation is affected. Still run `npm run build:check` and `npm run lint` to prove the working tree is healthy.
- Resolve any pre-existing (not introduced) lint/typecheck failures by reporting them, not by fixing unrelated code.

**Risks**

- Draft drift if the repo changed since planning (mitigated by the Appendix B checklist).
- The subagent "helpfully" refactors code while verifying — forbidden by the instructions below.
- Line-number references in Appendix A may be off by a few lines; the subagent should cite function/section names rather than exact line numbers in the final doc.

**Instructions for the Subagent**

- Implement **only** this step: verify facts, write `AGENTS.md`. Do not modify any other file.
- Do not anticipate or implement future steps; do not introduce refactoring, formatting changes, or extra functionality anywhere in the repo.
- Keep the document minimal in wording but complete in coverage; do not invent facts not verifiable in the code.
- If a fact in Appendix B cannot be confirmed, read the relevant source file to resolve it; if genuinely unclear, mark it in the doc as "verify" — do not guess.
- If VS Code API semantics are unclear, use WebFetch on https://code.visualstudio.com/api/references/vscode-api instead of assuming.
- Build/typecheck/lint at the end of the step; stop with the tree in a healthy state.
- Present the written `AGENTS.md` to the user for review before Step 2 begins.

### Step 2 — Independent fact-check pass over the written `AGENTS.md`

**Objective**

With fresh eyes (a different subagent that never saw the planning-time analysis), re-verify every factual claim in the written `AGENTS.md` against the source and fix any inaccuracies.

**Motivation**

The writer of a document tends to re-verify only what they already believe. An independent checker catching residual errors (wrong setting key, wrong script name, stale quirk) is the highest-leverage quality gate for a reference document that all future subagents will trust.

**Files to Read**

- `AGENTS.md` (the file written in Step 1) — in full
- All files referenced by the document: `package.json`, `esbuild.js`, `tsconfig.json`, `eslint.config.js`, `.prettierrc`, `.editorconfig`, `.vscodeignore`, `.gitignore`, `.vscode/tasks.json`, `.vscode/launch.json`, `.github/workflows/release.yaml`, `src/extension.ts`, `src/constants.ts`, `src/utils.ts`, `src/models/package.ts`, `src/models/extension.ts`, `src/types/*.ts`, `src/views/treeViewProvider.ts`, `src/views/detailsPanel.ts`, `media/js/webview.js`, `media/css/main.css`, `README.md`, `CHANGELOG.md`

**Files to Modify**

- `AGENTS.md` only (corrections to inaccurate claims; no restructuring, no new sections)

**Tasks**

1. Read `AGENTS.md` top to bottom.
2. For each section, re-derive the claims from the listed source files: commands/settings/ids vs `package.json` + `src/constants.ts`; scripts/build claims vs `package.json` + `esbuild.js` + `.vscode/tasks.json`; CI claims vs `.github/workflows/release.yaml`; architecture claims vs the `src/` files; quirk claims vs the exact code locations cited.
3. Fix every discrepancy found in `AGENTS.md` (text corrections only).
4. Re-run `npm run build:check` and `npm run lint` (both must pass; docs-only change).
5. Confirm `git status` shows only `AGENTS.md` as changed/untracked.
6. Report to the user: list of claims verified, list of corrections applied (or "none").

**Dependencies**

- Step 1 completed and user-approved.

**Expected Output**

- A corrected, fully accurate `AGENTS.md`; a short verification report listing any corrections.

**Verification**

- Every command id, setting key, view id, script name, file path, and CI step mentioned in `AGENTS.md` matches the code/config.
- `build:check` and `lint` pass; git status clean apart from `AGENTS.md`.

**Build**

- Docs-only; run `npm run build:check` + `npm run lint` as the build gate. No compilation errors can be introduced by editing Markdown.

**Risks**

- Over-correction (the checker "improves" phrasing) — forbidden; corrections limited to factual accuracy.
- The checker may treat intentional quirks (§9 of the doc) as bugs — the doc explicitly labels them; keep the labels.

**Instructions for the Subagent**

- Implement **only** this step: verify and correct `AGENTS.md`. Never touch source, config, or CI files.
- Do not add new sections, remove existing ones, or restructure; fix facts in place.
- Keep changes minimal; do not reformat the document.
- Verify correct behavior before finishing (the two npm checks + git status).
- If a claim is ambiguous, read more source to decide; if VS Code API behavior is in question, WebFetch the official API reference instead of assuming.
- Finish with the codebase in the same healthy state as you found it; then stop for user review.

## Completion Criteria

- `AGENTS.md` exists at the repo root, is accurate against the current code (independently verified in Step 2), and covers: project overview, tech stack, repo map, architecture (activation, data flow, models, views, commands table, configuration table, install/update/uninstall mechanics, webview protocol), build system, dev workflow, code style, release/CI, known quirks/tech debt, VS Code API notes, and agent working conventions.
- Steps were executed sequentially by distinct subagents with user review after each.
- `npm run build:check` and `npm run lint` pass; `git status` shows only `AGENTS.md` added.
- No extra files, no refactoring, no behavior changes.

## Coordinator Execution Notes (output-limit policy, per user instruction)

- Run exactly one subagent at a time, in step order.
- If a subagent returns an **empty answer**, it hit its output limit. Do **not** continue its work yourself (your context would fill up). Instead, revive **the same** subagent (its `task_id`) with: (a) an explicit statement that its context window has been compressed and is mostly available again, (b) a precise description of what it had already done (e.g., "you already wrote AGENTS.md and ran build:check; `git status` shows only AGENTS.md untracked"), (c) the remaining tasks only. Because the compressed context frees tokens, tell it it no longer needs to economize on reading/writing.
- If _this_ coordinator hits its output limit, re-read this plan file first, then continue with the same revive protocol.
- After Step 2 approval, the task is done: the working tree contains only the new `AGENTS.md` (uncommitted, unless the user asks for a commit).

---

## Appendix A — Draft content for `AGENTS.md` (verified at planning time, commit `5ae4c98` / v0.1.1)

> The executing subagent writes this content (corrected per Appendix B) as the final `AGENTS.md`.

```markdown
# AGENTS.md — Private Marketplace (pvmp)

Read this file before making any change to this repository. The codebase is
small (~1,200 lines of TypeScript); prefer reading the actual files listed in
the Repo Map over relying on memory or summaries.

## 1. What this project is

`pvmp` ("Private Marketplace") is a Visual Studio Code extension
(publisher `oxdev03`, package name `pvmp`, MIT license, VS Code engine
`^1.90.0`) that provides a **private, offline-capable extension marketplace**
for corporate environments. Users point the extension at one or more local
directories that contain `.vsix` files; the extension lists them in a
dedicated activity-bar view, and users can install, update, or uninstall them
into their own VS Code instance through VS Code's built-in
`workbench.extensions.*` commands. There is no network access by design:
distribution happens entirely through local files, which also makes the
extension usable on air-gapped machines.

Upstream repository: https://github.com/oxdev03/pvmp

## 2. Tech stack

| Layer               | Technology                                                                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Extension host code | TypeScript (strict), Node-based context                                                                                                                                     |
| VS Code API         | `@types/vscode ^1.90.0`, engine `^1.90.0`, activation `onStartupFinished`                                                                                                   |
| Bundling            | esbuild: `src/extension.ts` → `out/extension.js` (CJS, `vscode` external); `media/js/webview.js` → `out/webview.js` (ESM, target es2020)                                    |
| Typechecking        | `tsc --noEmit` (tsconfig: `module: Node16`, `target: ES2022`, `strict`, `rootDir: src`, `outDir: out`)                                                                      |
| Webview UI          | `@vscode/webview-ui-toolkit` design-system web components, `markdown-it` (README/Changelog rendering, HTML enabled), `github-markdown-css` (copied to `out/` at build time) |
| Runtime deps        | `adm-zip` (reading `.vsix` zips), `xml2js` (parsing `extension.vsixmanifest`)                                                                                               |
| Lint / format       | ESLint flat config (`@eslint/js` + `typescript-eslint` `recommendedTypeChecked` + `eslint-plugin-prettier`), Prettier (singleQuote, trailingComma es5, printWidth 120)      |
| CI / Node           | GitHub Actions, Node 18.x in CI, `@types/node` 20.x                                                                                                                         |
| Packaging           | `@vscode/vsce` (via `vscode:prepublish` = `node esbuild.js --production`)                                                                                                   |

## 3. Repo map

| Path                                                                | What it is                                                                                                                                                                                 |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/extension.ts`                                                  | Entry point: `activate()` registers the tree view, all commands, the webview panel serializer, and the hourly update-check interval                                                        |
| `src/constants.ts`                                                  | `CONSTANTS` object — single source of truth for all command ids (`pvmp.*`), setting keys (`privateMarketplace.*`), view ids, webview message names, and the VS Code built-in commands used |
| `src/utils.ts`                                                      | Core logic: source scanning, `.vsix` parsing into `Extension`/`Package` models, install/uninstall/batch-update, webview options, `${workspaceFolder}` resolution                           |
| `src/models/extension.ts`                                           | `Extension` model + `Identity`, `Metadata`, `Assets`, `Links` classes                                                                                                                      |
| `src/models/package.ts`                                             | `Package` model: groups versions of one extension, version sorting, update availability, selected-version handling                                                                         |
| `src/types/XmlManifest.ts`                                          | TypeScript shape of the parsed `extension.vsixmanifest` XML (xml2js `explicitArray: false` style, `$` attribute objects)                                                                   |
| `src/types/PackageJson.ts`                                          | Minimal type for the inner `extension/package.json` (`preview`, `engines.vscode`, `categories`)                                                                                            |
| `src/views/treeViewProvider.ts`                                     | `TreeViewProvider` + `TreeNode` for the `pvmp-extensions` tree view (one node per `Package`)                                                                                               |
| `src/views/detailsPanel.ts`                                         | Singleton `DetailsPanel` webview: extension details, version dropdown, install/update/uninstall buttons, README/Changelog tabs; server-side HTML generation                                |
| `media/js/webview.js`                                               | Webview script **source** (bundled to `out/webview.js`; fully eslint-disabled); hardcodes message command strings                                                                          |
| `media/css/main.css`                                                | Styles for the details webview (grid layout, version dropdown, tags)                                                                                                                       |
| `media/assets/`                                                     | Extension icon + README screenshots                                                                                                                                                        |
| `esbuild.js`                                                        | Build script: creates `out/`, copies `github-markdown.css` into `out/`, builds both bundles; modes default / `--watch` / `--production`                                                    |
| `package.json`                                                      | Manifest: commands, menus, views, viewsWelcome, configuration, colors; npm scripts                                                                                                         |
| `tsconfig.json`, `eslint.config.js`, `.prettierrc`, `.editorconfig` | Code quality configuration                                                                                                                                                                 |
| `.vscode/`                                                          | Editor config, F5 launch configs, default build task (`watch:esbuild`), recommended extensions                                                                                             |
| `.vscodeignore`                                                     | What `vsce package` excludes/ships (ships `out/` bundles + `media/css` + icons; excludes `src/`, `.github`, tsconfig, node_modules)                                                        |
| `.github/workflows/release.yaml`                                    | Release pipeline on push to `main`                                                                                                                                                         |
| `out/`                                                              | **Generated, gitignored.** Never edit or commit it.                                                                                                                                        |
| `node_modules/`                                                     | Generated, gitignored.                                                                                                                                                                     |

## 4. Architecture

### 4.1 Activation and lifecycle

- Activates on `onStartupFinished`; entry is `./out/extension.js` (esbuild bundle).
- `activate()` in `src/extension.ts` registers:
  1. the `pvmp-extensions` tree view in the custom activity-bar container `pvmp-activitybar` (welcome message shown when empty: "Add Directory Source");
  2. all `pvmp.*` commands (table in §4.4);
  3. the `pvmp-extension-details` webview **panel serializer** so the details panel survives window reloads (`DetailsPanel.revive`);
  4. an hourly `setInterval` that refreshes the tree view, active only while `privateMarketplace.checkUpdate` is enabled; a `workspace.onDidChangeConfiguration` listener restarts/stops the interval when that setting changes.
- `deactivate()` is a no-op; all disposables are pushed to `context.subscriptions` (including the interval).

### 4.2 Data flow: sources → views

1. **Sources.** `getExtensionSources()` (utils.ts) reads `privateMarketplace.Source`
   (string array) from user settings via `vscode.workspace.getConfiguration('')`
   and resolves `${workspaceFolder}` (first workspace folder only).
2. **Scan.** `getPackages(dirs)` → `getExtensions(dirs)`: recursively finds
   `*.vsix` files in each source up to **depth 3** (`getExtensionPathsRecursively`);
   directory read errors are swallowed with `console.log` and skipped.
3. **Parse.** For every `.vsix` (a zip): `extension.vsixmanifest` is parsed with
   xml2js and the inner `extension/package.json` with `JSON.parse`. An
   `Extension` is produced:
   - `identity`: `version`/`target` from manifest `Identity` `$`-attributes
     (default target `any`); `preRelease` from the manifest property
     `Microsoft.VisualStudio.Code.PreRelease`; `preview` from the npm
     `preview` flag; `engine` from npm `engines.vscode` (stored but **not
     enforced** — see `// TODO: check vscode engine` in extension.ts).
   - Extensions whose `TargetPlatform` is not `any` and does not exactly match
     `process.platform + '-' + process.arch` are silently skipped.
   - `metadata`: description, publisher, `identifier =
publisher.toLowerCase() + '.' + id.toLowerCase()`, language (default
     `en-US`), categories from the npm manifest, and `publishedAt` = the
     `.vsix` file's **ctime** (documented product behavior, not a real publish
     date).
   - `assets`: readme/changelog read from manifest asset entries of type
     `Microsoft.VisualStudio.Services.Content.Details` / `.Changelog`; icon
     inlined as a base64 `data:image/png` URL (PNG assumed).
   - `links`: Get Started / Learn / Repository / Support from properties whose
     `Id` ends with `Links.Getstarted` / `.Learn` / `.Repository` / `.Support`.
4. **Group.** Extensions are grouped into `Package` objects keyed by the
   manifest `Identity.Id` **alone** (no publisher component).
   `Package.addExtension` replaces a duplicate version only if the new file is
   newer by `publishedAt`. `sort()` orders versions descending with plain
   **string** comparison. `isUpdateAvailable()` compares the installed version
   (read from `vscode.extensions.getExtension(publisher.id).packageJSON.version`)
   against available versions, also with string comparison.
5. **Display.** `TreeViewProvider` is a flat tree: one `TreeNode` per
   `Package` (label = selected extension name). The node icon uses the theme
   color `privateMarketplace.updateIconColor` when an update is available;
   `description` is "Update Available" / "Up-to-Date" / empty; `tooltip` is
   the extension description; `contextValue` is `install` | `update` |
   `uninstall`, which the `view/item/context` menu entries match to show the
   inline install/uninstall/update buttons. Clicking a node runs `pvmp.view`
   (details panel). Every `getData()` also fires the internal `pvmp.updateBadge`
   command, which sets the tree-view badge (count of updatable packages) and
   triggers a batch auto-update when `privateMarketplace.autoUpdate` is on.

### 4.3 Details webview panel

- `DetailsPanel` (detailsPanel.ts) is a **singleton** (static `currentPanel` /
  `currentPkg`); clicking another tree node reuses and updates the existing
  panel instead of opening a new one.
- The HTML is generated **server-side** in `_getHtmlForWebView()` (no user
  content is injected into the webview script; a nonce gates the single
  `<script type="module">` tag).
- Loaded resources: `out/webview.js` (the webview bundle),
  `media/css/main.css`, `out/github-markdown.css`. Webview options
  (`getWebviewOptions`) enable scripts and set `localResourceRoots` to
  `media/` and `out/` of the extension.
- UI: header (icon, name, version dropdown, Prerelease/Preview tags,
  publisher, description, action buttons), DETAILS + CHANGELOG tabs rendered
  from the vsix assets with `markdown-it` (HTML enabled; **local images are
  not supported** — documented in README), and a "More Info" table (published
  date, identifier, installed version, platform).
- Action buttons depend on state (see `updateSection` in detailsPanel.ts):
  not installed → Install; installed and selected version newer → Update
  (to latest / to selected); otherwise Uninstall only.
- **Webview ↔ extension message protocol** (JSON postMessage from
  `media/js/webview.js`): `{ command: 'select-version', version }`,
  `{ command: 'install' }`, `{ command: 'update' }`, `{ command: 'uninstall' }`.
  The strings in webview.js are **hardcoded** and must be kept in sync with
  `CONSTANTS.msg*` in `src/constants.ts` manually.
- Panel revival after window reload: `registerWebviewPanelSerializer(
'pvmp-extension-details')` → `DetailsPanel.revive`.

### 4.4 Commands

| Command             | Declared in `package.json`                   | Where        | Behavior                                                                               |
| ------------------- | -------------------------------------------- | ------------ | -------------------------------------------------------------------------------------- |
| `pvmp.install`      | yes (inline button, `viewItem == install`)   | extension.ts | Installs the selected version of a package                                             |
| `pvmp.uninstall`    | yes (inline button, `viewItem == uninstall`) | extension.ts | Uninstalls by `publisher.id` identifier, reloads window                                |
| `pvmp.update`       | yes (inline button, `viewItem == update`)    | extension.ts | Installs selected version + `workbench.action.reloadWindow`                            |
| `pvmp.batchUpdate`  | yes (view/title menu)                        | extension.ts | Updates all packages with an available update (skips `failedUpdates`)                  |
| `pvmp.refresh`      | yes (view/title menu)                        | extension.ts | Fires the tree view refresh                                                            |
| `pvmp.addSource`    | yes (view/title menu + welcome view)         | extension.ts | Folder picker (multi-select), appends to `privateMarketplace.Source` (global, deduped) |
| `pvmp.openSettings` | yes (view/title menu)                        | extension.ts | Opens settings filtered to `@ext:oxdev03.pvmp`                                         |
| `pvmp.view`         | no (internal)                                | extension.ts | Opens/updates the details panel for a package                                          |
| `pvmp.updateBadge`  | no (internal)                                | extension.ts | Sets tree badge; runs auto-update if enabled                                           |

VS Code built-ins invoked: `workbench.extensions.installExtension` (with a
file URI), `workbench.extensions.uninstallExtension` (with the extension
identifier), `workbench.action.openSettings`, `workbench.action.reloadWindow`.
Registering commands that are not declared in `package.json` is fine; declaring
commands that are never registered is what VS Code warns about — keep both
lists in sync in `package.json` `contributes`.

### 4.5 Install / update / uninstall mechanics (utils.ts)

- **Install/update**: the selected `.vsix` is copied to
  `<globalStorageUri>/temp/` and installed via
  `workbench.extensions.installExtension` with a `vscode.Uri.file(...)` of the
  copy; the copy is deleted on success; info/error message boxes are shown.
  On success, `pkg.installedVersion` is updated and the tree view + details
  panel are refreshed.
- **Update / batch / uninstall** finish with `workbench.action.reloadWindow`
  so the extension host picks up the change.
- **Uninstall** uses `workbench.extensions.uninstallExtension` with
  `extension.metadata.identifier` (`publisher.id` lowercased).
- **Batch update** iterates over updatable packages (selected index forced to
  0 = latest), skips packages whose `id + version` key is in the
  `privateMarketplace.failedUpdates` setting, appends new failures, persists
  the list to global settings, and reloads the window if anything was updated.
- **`pvmp.addSource`** merges the picked folders into the global
  `privateMarketplace.Source` array (deduped with a `Set`) and refreshes.

### 4.6 Configuration and contributions

| Setting                            | Type       | Default         | Purpose                                                   |
| ---------------------------------- | ---------- | --------------- | --------------------------------------------------------- |
| `privateMarketplace.Source`        | `string[]` | `[]`            | Directory sources (may contain `${workspaceFolder}`)      |
| `privateMarketplace.autoUpdate`    | `boolean`  | off (undefined) | Auto batch-update on refresh                              |
| `privateMarketplace.checkUpdate`   | `boolean`  | off (undefined) | Hourly tree refresh for new updates                       |
| `privateMarketplace.failedUpdates` | `string[]` | `[]`            | Auto-managed list of failed auto-update `id+version` keys |

Settings are read with an **empty configuration section**
(`vscode.workspace.getConfiguration('')`) and written to
`ConfigurationTarget.Global` (user settings). Other contributions: color
`privateMarketplace.updateIconColor` (default `#4169E1`), activity-bar
container `pvmp-activitybar`, view `pvmp-extensions` (collapsed by default),
and a `viewsWelcome` entry for the empty view.

## 5. Build system

- `out/` is generated and gitignored. `esbuild.js` creates it if missing and
  copies `node_modules/github-markdown-css/github-markdown.css` into
  `out/github-markdown.css` on every run (the webview needs it at runtime).
- **Two bundles** per build:
  - extension: `platform: node`, `format: cjs`, entry `src/extension.ts`,
    output `out/extension.js`, `vscode` external;
  - webview: `target: es2020`, `format: esm`, entry `media/js/webview.js`,
    output `out/webview.js` (loaded with `<script type="module">`).
- Modes of `node esbuild.js`: none (dev build with sourcemaps), `--watch`
  (the default VS Code build task per `.vscode/tasks.json`, used by the F5
  "Run Extension" preLaunchTask), `--production` (minified; this is also
  `vscode:prepublish`, which `vsce package` runs automatically).

| npm script                  | Runs                                            | Use it for                                                                                                                     |
| --------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `build`                     | `tsc` (emits)                                   | Rarely — emits _unbundled_ per-file JS into `out/` and would overwrite the esbuild `out/extension.js` bundle. Prefer `bundle`. |
| `build:check`               | `tsc --noEmit`                                  | **Typecheck after any code change.**                                                                                           |
| `bundle`                    | `build:check` + `lint` + `esbuild --production` | Full pre-package pipeline.                                                                                                     |
| `esbuild` / `watch:esbuild` | dev / watch bundle                              | Local dev; F5 uses the watch task.                                                                                             |
| `watch:tsc`                 | `tsc --noEmit --watch`                          | Typecheck watch.                                                                                                               |
| `lint` / `lint:fix`         | ESLint (flat config)                            | Lint / autofix.                                                                                                                |
| `format` / `format:check`   | Prettier                                        | Format / verify.                                                                                                               |
| `vscode:prepublish`         | `esbuild --production`                          | Run automatically by `vsce package`; do not invoke manually in practice.                                                       |

## 6. Development workflow

1. `npm install` (CI uses Node 18.x).
2. Press **F5** ("Run Extension") — the preLaunchTask starts
   `watch:esbuild` and opens an Extension Development Host. Alternatively run
   `npm run watch:esbuild` manually.
3. To exercise the feature: create a directory containing one or more
   `.vsix` files (e.g. produce one by running `vsce package` on any other
   extension) and add it via the folder ("Add Directory Source") button in
   the view's title menu. The path is stored in **user** settings.
4. Diagnostics live in the Extension Host's output/debug console
   (`console.log`/`console.error` are the primary logging mechanism).
5. Before finishing any change: `npm run build:check`, `npm run lint`, and
   `npm run format:check` must all pass.
6. **There is no automated test suite** (no test script, no test directory,
   no test framework dependency). The "Extension Tests" entry in
   `.vscode/launch.json` is stale template residue pointing to the
   nonexistent `out/test/suite/index` — do not use or "fix" it unless asked.
   Manual F5 verification with sample `.vsix` files is the de-facto E2E test.

## 7. Code style

- Prettier (`.prettierrc`): single quotes, `es5` trailing commas, print width
  **120**. `.editorconfig`: 2-space indent, LF, final newline.
  Format-on-save with `esbenp.prettier-vscode` is configured for
  TS/JS/JSON (`.vscode/settings.json`); `typescript.tsc.autoDetect` is off
  because tasks are managed via npm scripts.
- ESLint flat config (`eslint.config.js`): `@eslint/js` recommended +
  `typescript-eslint` **`recommendedTypeChecked`** (type-aware; uses the
  tsconfig) + `eslint-plugin-prettier/recommended` (Prettier violations are
  lint errors). `@typescript-eslint/no-floating-promises` is deliberately off.
  `esbuild.js` and `media/js/webview.js` are fully eslint-disabled.
- TypeScript is `strict`; keep JSDoc comments on exported `utils.ts`
  functions accurate when changing behavior.
- The webview source (`media/js/webview.js`) is untyped JS — keep it simple
  and in sync with `CONSTANTS.msg*`.

## 8. Release and CI

- `.github/workflows/release.yaml` runs on **push to `main`**: checkout →
  Node 18.x → `npm install` → global `@vscode/vsce` → `vsce package`
  (auto-runs `vscode:prepublish` → production esbuild) → GitHub Release tagged
  with the `package.json` version, including the `.vsix` → `vsce publish -p
${{secrets.VSCE_TOKEN}}` to the **VS Code Marketplace** (publisher
  `oxdev03`; not published to Open VSX).
- Release process: bump `version` in `package.json` (and update
  `CHANGELOG.md`), push to `main`, CI does the rest. **Never run `vsce
publish` locally and never handle the VSCE token** — publishing is CI-only.
- `CHANGELOG.md` is currently stale (last entry 0.0.7, version is 0.1.1);
  keep it updated on releases.
- `.vsiceignore` note: the shipped webview script is the **bundle**
  `out/webview.js`; `media/js/webview.js` is source-only and the
  `js/webview.js` line in `.vscodeignore` matches nothing.

## 9. Known quirks and tech debt

Documented or known limitations. **Do not "fix" any of these unless the task
explicitly requires it** — several are intentional or documented product
behavior.

- **String-based version comparison** everywhere (`Package.sort`,
  `isUpdateAvailable`, `isSelectedNewer`): not semver-safe (e.g. `1.10.0`
  compares lower than `1.9.0`).
- **`failedUpdates`** entries are `id + version` concatenated **without a
  separator**, are never removed automatically, and the only retry path is
  manual removal from user settings.
- **`publishedAt` is the `.vsix` file's ctime**, not a real publish date
  (documented in README).
- **Package grouping uses the manifest `Identity.Id` only** (no publisher);
  two publishers sharing an Id would collide, while install/uninstall uses
  the `publisher.id` identifier.
- **`isCompatibleTarget`** compares `process.platform + '-' + process.arch`
  exactly; only the literal `any` wildcard is supported.
- **VS Code engine requirements of catalog extensions are stored
  (`identity.engine`) but never checked** (`// TODO: check vscode engine` at
  the top of `src/extension.ts`).
- **Extension icons are assumed to be PNG** (hardcoded `data:image/png`
  base64 inlining).
- **Template leftovers**: the `console.log('Congratulations, your extension
"pvmp" is now active!')` in `extension.ts`; the stale "Extension Tests"
  launch config; the always-true `if
(vscode.window.registerWebviewPanelSerializer)` guard; `packages.map`
  where `forEach` would be more honest (`utils.ts`).
- **The markdown webview does not render local images** (README-documented).
- **`${workspaceFolder}` resolution only substitutes the first workspace
  folder** (`resolveVariables` in utils.ts).
- **The details panel is a singleton**: switching tree nodes updates the
  existing panel; only one panel exists at a time.
- **Source scanning is depth-limited to 3** and swallows directory read
  errors (`console.log` only).
- **The webview is a singleton and its message strings are hardcoded** in
  `media/js/webview.js` — keep them in sync with `CONSTANTS.msg*`.
- **Directory read errors during scans are only `console.log`ged** and
  silently skipped.

## 10. VS Code API notes for contributors

- Target engine `^1.90.0`; activation `onStartupFinished` (no
  `onCommand` entries needed since all commands are registered on activation).
- Settings are read/written with an **empty configuration section**
  (`getConfiguration('')`) and the **Global** target — user settings, not
  workspace settings.
- Install from a file path with
  `vscode.commands.executeCommand('workbench.extensions.installExtension',
vscode.Uri.file(path))`; the code copies the file to
  `globalStorageUri/temp` first so the path is stable.
- After installing/updating/uninstalling, run
  `workbench.action.reloadWindow` for the extension host to reflect the
  change (the code already does this where needed).
- Webview security: single nonce for the only `<script>`; no `allowScripts`
  beyond the bundled file; `localResourceRoots` = `media` + `out`;
  `@vscode/webview-ui-toolkit` must stay **bundled** (no CDN — the extension
  must work offline).
- Consult the official reference when in doubt about API behavior:
  https://code.visualstudio.com/api/references/vscode-api (WebFetch it;
  don't guess).

## 11. Working conventions for AI subagents

- **No tests exist.** After any code change run `npm run build:check` and
  `npm run lint` (plus `npm run format:check` if you touched formatting); all
  must pass. When in doubt about runtime behavior, verify with the F5
  Extension Development Host against a directory of sample `.vsix` files.
- Keep diffs minimal and scoped; do not reformat untouched files.
- `out/` and `node_modules/` are generated and gitignored — never commit
  them; never hand-edit `out/`.
- Do not commit, push, or publish unless explicitly instructed. Releasing =
  version bump + push to `main` (CI publishes).
- Treat `package.json` `contributes` and `src/constants.ts` as a coupled pair:
  any rename of a `pvmp.*` command, `privateMarketplace.*` setting, view id,
  or context value must update **both** sides (plus menu `when` clauses).
- The extension is intentionally offline-only; do not introduce network calls.
- When unsure about a VS Code API, WebFetch the official docs instead of
  assuming.
- The whole codebase fits in a few files — always read the actual file
  before editing it.

## 12. Quick reference

- Commands: `pvmp.install`, `pvmp.uninstall`, `pvmp.update`,
  `pvmp.batchUpdate`, `pvmp.refresh`, `pvmp.addSource`, `pvmp.openSettings`
  (public); `pvmp.view`, `pvmp.updateBadge` (internal).
- Settings: `privateMarketplace.Source`, `.autoUpdate`, `.checkUpdate`,
  `.failedUpdates` (global/user target).
- Views: container `pvmp-activitybar`, view `pvmp-extensions`, details panel
  `pvmp-extension-details`; context values `install` | `update` | `uninstall`.
- Theme color: `privateMarketplace.updateIconColor`.
- Source of truth for all ids/keys: `src/constants.ts`.
- Verify: `npm run build:check && npm run lint && npm run format:check`.
- Dev: F5 "Run Extension" (preLaunchTask `watch:esbuild`); package:
  `npm run bundle` then `vsce package`.
```

## Appendix B — Fact checklist to verify before writing (Step 1) and re-verify (Step 2)

Check each item against the cited file; correct the Appendix A text if it disagrees:

1. `package.json`: name `pvmp`, displayName "Private Marketplace", publisher `oxdev03`, version 0.1.1, license MIT, `engines.vscode` `^1.90.0`, `main` `./out/extension.js`, `activationEvents` `["onStartupFinished"]`.
2. `package.json` `contributes`: exactly the 7 public commands listed in §4.4 with the given titles/icons; menus (`view/title` × 4 entries with `when view == pvmp-extensions`; `view/item/context` × 3 inline entries with `viewItem == install|uninstall|update`); views container `pvmp-activitybar`, view `pvmp-extensions` with `visibility: collapsed`; `viewsWelcome` for `pvmp-extensions`; 4 configuration properties exactly as in §4.6 (types/defaults); color `privateMarketplace.updateIconColor` default `#4169E1` for dark and light.
3. `package.json` scripts exactly as in the §5 table (`build`, `build:check`, `bundle`, `esbuild`, `format`, `format:check`, `lint`, `lint:fix`, `vscode:prepublish`, `watch:esbuild`, `watch:tsc`); dependencies exactly `@vscode/webview-ui-toolkit`, `adm-zip`, `github-markdown-css`, `markdown-it`, `xml2js`.
4. `src/constants.ts`: every id/key/message string cited in the doc matches (`pvmp.*`, `privateMarketplace.*`, `pvmp-extensions`, `pvmp-extension-details`, `select-version`, `install`, `uninstall`, `update`, `workbench.extensions.installExtension`, `workbench.extensions.uninstallExtension`).
5. `src/extension.ts`: commands registered as described; badge + auto-update on `pvmp.updateBadge`; hourly interval (1000*60*60 ms) gated by `checkUpdate`; config listener restarts interval; serializer registration guarded by the always-true `if`.
6. `src/utils.ts`: depth-3 recursive scan; `explicitArray: false` xml2js parser; `TargetPlatform` filter via `process.platform-process.arch` with `any` default; `publishedAt = fs.statSync(path).ctime`; identifier `publisher.toLowerCase()+'.'+id.toLowerCase()`; asset types `Microsoft.VisualStudio.Services.Content.Details` / `.Changelog`; icon `data:image/png;base64`; `failedUpdates` key `id + version` (no separator); temp dir `globalStorageUri/temp`; `resolveVariables` handles only `${workspaceFolder}` (first folder); `getWebviewOptions` roots `media` + `out`.
7. `src/models/package.ts`: grouping by `id`; `addExtension` keeps newer `publishedAt`; `sort` and `isUpdateAvailable`/`isSelectedNewer` use string `a > b` comparison; `installedIndex`/`extension` getters; `selectedIndex` default 0.
8. `src/views/treeViewProvider.ts`: flat tree, one node per package; `ThemeIcon('extensions', color?)` with `privateMarketplace.updateIconColor`; `contextValue` ternary `install|update|uninstall`; `getData()` fires `cmdUpdateBadge`.
9. `src/views/detailsPanel.ts`: singleton statics; message switch on `msgSelectVersion/msgInstall/msgUpdate/msgUninstall`; loads `out/webview.js`, `media/css/main.css`, `out/github-markdown.css`; nonce; `markdownit` with `html: true`; `updateSection` button logic; serializer view type `pvmp-extension-details`.
10. `media/js/webview.js`: registers the 7 design-system components listed; hardcoded postMessage strings `select-version`/`install`/`update`/`uninstall`; `/* eslint-disable */` header.
11. `esbuild.js`: `out/` auto-created; `github-markdown.css` copied from node_modules; extension config (node/cjs/`vscode` external); webview config (es2020/esm); `--watch` and `--production` modes.
12. `tsconfig.json`: `module Node16`, `target ES2022`, `strict`, `rootDir src`, `outDir out`.
13. `eslint.config.js`: flat config; `recommendedTypeChecked`; prettier plugin; `no-floating-promises` off; ignores `out`, `dist`, node_modules, `*.d.ts`.
14. `.prettierrc`: singleQuote true, trailingComma es5, printWidth 120; `.editorconfig`: spaces=2, LF, final newline.
15. `.vscode/tasks.json`: default build task = `watch:esbuild` with `$esbuild-watch` matcher; `.vscode/launch.json`: "Run Extension" + stale "Extension Tests" (`out/test/suite/index`).
16. `.github/workflows/release.yaml`: on push to `main`; Node 18.x; `vsce package`; GitHub Release tagged by `package.json` version; `vsce publish -p ${{ secrets.VSCE_TOKEN }}`.
17. `.vscodeignore`: excludes `src/**`, `.github/**`, `.vscode/**`, tsconfig, node_modules, overview PNGs; contains the no-op `js/webview.js` line.
18. `README.md` claims mirrored in the doc: depth 3, platform filter, ctime-based published date, no local images in markdown view, hourly check option.
19. `CHANGELOG.md` staleness claim (last entry 0.0.7 vs version 0.1.1).
20. `git status` at write time: only `AGENTS.md` should be new/untracked.
