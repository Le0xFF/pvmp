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

| Path                                                                | What it is                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/extension.ts`                                                  | Entry point: `activate()` registers the tree view, all commands, the webview panel serializer, and the re-arming update-check timer                                                                                                                                                                                                                                                                                                 |
| `src/constants.ts`                                                  | `CONSTANTS` object — single source of truth for all command ids (`pvmp.*`), setting keys (`privateMarketplace.*`), view ids, webview message names, and the VS Code built-in commands used                                                                                                                                                                                                                                          |
| `src/utils.ts`                                                      | Core logic: source scanning with per-file source attribution, `.vsix` parsing into `Extension`/`Package` models, scan-failure reporting (output channel + warning), install/uninstall/batch-update, webview options, `${workspaceFolder}` resolution                                                                                                                                                                                |
| `src/models/extension.ts`                                           | `Extension` model + `Identity`, `Metadata`, `Assets`, `Links` classes                                                                                                                                                                                                                                                                                                                                                               |
| `src/models/package.ts`                                             | `Package` model: groups versions of one extension, version sorting, update availability, selected-version handling                                                                                                                                                                                                                                                                                                                  |
| `src/types/XmlManifest.ts`                                          | TypeScript shape of the parsed `extension.vsixmanifest` XML (xml2js `explicitArray: false` style, `$` attribute objects)                                                                                                                                                                                                                                                                                                            |
| `src/types/PackageJson.ts`                                          | Minimal type for the inner `extension/package.json` (`preview`, `engines.vscode`, `categories`)                                                                                                                                                                                                                                                                                                                                     |
| `src/views/treeViewProvider.ts`                                     | `TreeViewProvider` + `SourceGroupNode` + `TreeNode` (+ `packageOf` normalizer) for the `pvmp-extensions` tree view: flat (one node per `Package`) in the default modes, grouped by source directory in `source` mode                                                                                                                                                                                                                |
| `src/views/detailsPanel.ts`                                         | Singleton `DetailsPanel` webview: extension details, version dropdown, install/update/uninstall buttons, README/Changelog tabs; server-side HTML generation                                                                                                                                                                                                                                                                         |
| `media/js/webview.js`                                               | Webview script **source** (bundled to `out/webview.js`; fully eslint-disabled); hardcodes message command strings                                                                                                                                                                                                                                                                                                                   |
| `media/css/main.css`                                                | Styles for the details webview (grid layout, version dropdown, tags)                                                                                                                                                                                                                                                                                                                                                                |
| `media/assets/`                                                     | Extension icon + README screenshots                                                                                                                                                                                                                                                                                                                                                                                                 |
| `esbuild.js`                                                        | Build script: creates `out/`, copies `github-markdown.css` into `out/`, builds both bundles; modes default / `--watch` / `--production`                                                                                                                                                                                                                                                                                             |
| `package.json`                                                      | Manifest: commands, menus, submenus, views, viewsWelcome, configuration, colors; npm scripts                                                                                                                                                                                                                                                                                                                                        |
| `tsconfig.json`, `eslint.config.js`, `.prettierrc`, `.editorconfig` | Code quality configuration                                                                                                                                                                                                                                                                                                                                                                                                          |
| `.vscode/`                                                          | Editor config, F5 launch configs, default build task (`watch:esbuild`), recommended extensions                                                                                                                                                                                                                                                                                                                                      |
| `.vscodeignore`                                                     | What `vsce package` excludes/ships (ships `out/` bundles + `media/css` + icons; excludes `src/`, `.github`, tsconfig, node_modules)                                                                                                                                                                                                                                                                                                 |
| `.github/workflows/release.yaml`                                    | Release pipeline on push to `main`                                                                                                                                                                                                                                                                                                                                                                                                  |
| `IMPLEMENTATION_SUMMARY_1.md`                                       | Rolling implementation log (single file, numbered chapters). #1: resilient `.vsix` source scanning; #2: group extensions by source (tree crash root-cause/fix); #3: fast, non-blocking, progressive catalog scan; #4: view title-bar button order (VSCodium sorts buttons by title — numeric title prefixes); #5: `checkUpdate` frequency dropdown (boolean toggle → string-enum; 1-month option excluded — Node timer-delay clamp) |
| `out/`                                                              | **Generated, gitignored.** Never edit or commit it.                                                                                                                                                                                                                                                                                                                                                                                 |
| `node_modules/`                                                     | Generated, gitignored.                                                                                                                                                                                                                                                                                                                                                                                                              |

## 4. Architecture

### 4.1 Activation and lifecycle

- Activates on `onStartupFinished`; entry is `./out/extension.js` (esbuild bundle).
- `activate()` in `src/extension.ts` registers:
  1. the `pvmp-extensions` tree view in the custom activity-bar container `pvmp-activitybar` (welcome message shown when empty: "No Extensions Found!");
  2. all `pvmp.*` commands (table in §4.4);
  3. the `pvmp-extension-details` webview **panel serializer** so the details panel survives window reloads (`DetailsPanel.revive`);
  4. a single re-arming `setTimeout` that refreshes the tree view at the frequency selected in
     `privateMarketplace.checkUpdate` (`off` / `1h` / `6h` / `12h` / `24h` / `1w`); a 1-month option was evaluated and removed because Node
     clamps timer delays above 2^31-1 ms (≈ 24.8 days) to 1 ms.
     A `workspace.onDidChangeConfiguration` listener restarts the timer on any change to the setting
     (including frequency-to-frequency changes), and a generation guard prevents double-scheduling under
     rapid setting changes.
- `deactivate()` is a no-op; the tree view, the update-check timer (via a
  wrapper disposable), and the `pvmp.addSource` command are pushed to
  `context.subscriptions` — the other `registerCommand` disposables are not
  pushed.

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
   - Extensions whose `TargetPlatform` is not `any` and does not match
     `process.platform + '-' + process.arch` (case-insensitively) are silently
     skipped.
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
5. **Display.** `TreeViewProvider` is flat in the default sort modes: one
   `TreeNode` per `Package` (label = selected extension name). In sort mode
   `source` it is two-level: one `SourceGroupNode` per configured source
   directory (label = directory basename, dim `description` = full source
   path, `tooltip` = path + extension count, folder icon, expanded by
   default), with the packages that have a `.vsix` in that source as
   children — a package present in several sources appears under each. A
   `TreeNode` under a source group shows the version that source provides as
   dim text (combined with the update status, e.g. "v1.2.3 · Update
   Available"); its `id` is scoped `source\u0000pkgid` so the same package
   under two sources is distinct. In flat modes the node `description` is
   "Update Available" / "Up-to-Date" / empty. The node icon uses the theme
   color `privateMarketplace.updateIconColor` when an update is available, or
   `privateMarketplace.failedUpdateIconColor` (red) when the latest update
   attempt failed (i.e. `id@latest` is in the remembered failed-updates
   `globalState` list);
   `tooltip` is the extension description; `contextValue` is `install` |
   `update` | `uninstall`, which the `view/item/context` menu entries match to
   show the inline install/uninstall/update buttons. Clicking a node runs
   `pvmp.view` (details panel). Every `getData()` also applies the
   `privateMarketplace.sort` ordering (default A to Z, or Z to A / recently
   updated / grouped by source) and fires
   the internal `pvmp.updateBadge` command, which sets the tree-view badge (count
   of updatable packages) and triggers a batch auto-update when
   `privateMarketplace.autoUpdate` is on.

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
  (to latest / to selected) + Uninstall; otherwise → Install + Uninstall
  (an Uninstall button is always present when installed).
- **Webview ↔ extension message protocol** (JSON postMessage from
  `media/js/webview.js`): `{ command: 'select-version', version }`,
  `{ command: 'install' }`, `{ command: 'update' }`, `{ command: 'uninstall' }`.
  The strings in webview.js are **hardcoded** and must be kept in sync with
  `CONSTANTS.msg*` in `src/constants.ts` manually.
- Panel revival after window reload: `registerWebviewPanelSerializer(
'pvmp-extension-details')` → `DetailsPanel.revive`.

### 4.4 Commands

| Command                   | Declared in `package.json`                   | Where        | Behavior                                                                                        |
| ------------------------- | -------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------- |
| `pvmp.install`            | yes (inline button, `viewItem == install`)   | extension.ts | Installs the selected version of a package                                                      |
| `pvmp.uninstall`          | yes (inline button, `viewItem == uninstall`) | extension.ts | Uninstalls by `publisher.id` identifier, reloads window                                         |
| `pvmp.update`             | yes (inline button, `viewItem == update`)    | extension.ts | Installs selected version + `workbench.action.reloadWindow`                                     |
| `pvmp.batchUpdate`        | yes (view/title menu)                        | extension.ts | Updates all packages with an available update (skips remembered failed updates)                 |
| `pvmp.retryFailedUpdates` | yes (view/title menu)                        | extension.ts | Clears the remembered failed-updates list and re-runs the batch update                          |
| `pvmp.refresh`            | yes (view/title menu)                        | extension.ts | Fires the tree view refresh                                                                     |
| `pvmp.sortNameAsc`        | yes (view/title submenu `pvmp/sort`)         | extension.ts | Sets `privateMarketplace.sort` to `nameAsc` (A to Z), refreshes the tree view                   |
| `pvmp.sortNameDesc`       | yes (view/title submenu `pvmp/sort`)         | extension.ts | Sets `privateMarketplace.sort` to `nameDesc` (Z to A), refreshes the tree view                  |
| `pvmp.sortRecent`         | yes (view/title submenu `pvmp/sort`)         | extension.ts | Sets `privateMarketplace.sort` to `recent` (newest `.vsix` first), refreshes the tree view      |
| `pvmp.sortSource`         | yes (view/title submenu `pvmp/sort`)         | extension.ts | Sets `privateMarketplace.sort` to `source` (group by source directory), refreshes the tree view |
| `pvmp.addSource`          | yes (view/title menu + welcome view)         | extension.ts | Folder picker (multi-select), appends to `privateMarketplace.Source` (global, deduped)          |
| `pvmp.openSettings`       | yes (view/title menu)                        | extension.ts | Opens settings filtered to `@ext:oxdev03.pvmp`                                                  |
| `pvmp.view`               | no (internal)                                | extension.ts | Opens/updates the details panel for a package                                                   |
| `pvmp.updateBadge`        | no (internal)                                | extension.ts | Sets tree badge; runs auto-update if enabled                                                    |

VS Code built-ins invoked: `workbench.extensions.installExtension` (with a
file URI), `workbench.extensions.uninstallExtension` (with the extension
identifier), `workbench.action.openSettings`, `workbench.action.reloadWindow`.
Registering commands that are not declared in `package.json` is fine; declaring
commands that are never registered is what VS Code warns about — keep both
lists in sync in `package.json` `contributes`. All declared commands carry
`"category": "Private Marketplace"`, which prefixes their command-palette and
context-menu labels with the extension name (e.g. "Private Marketplace:
Group by source") — new commands must set the same category.

### 4.5 Install / update / uninstall mechanics (utils.ts)

- **Install/update**: the selected `.vsix` is copied to
  `<globalStorageUri>/temp/` and installed via
  `workbench.extensions.installExtension` with a `vscode.Uri.file(...)` of the
  copy; the copy is deleted on success; info/error message boxes are shown.
  In source-group mode the installed version is the one **that source
  provides** (the row's scoped extension); otherwise it is the package's
  selected version. On success, `pkg.installedVersion` is updated and the tree
  view + details panel are refreshed.
- **Update / batch / uninstall** finish with `workbench.action.reloadWindow`
  so the extension host picks up the change.
- **Uninstall** uses `workbench.extensions.uninstallExtension` with
  `extension.metadata.identifier` (`publisher.id` lowercased).
- **Batch update** iterates over updatable packages (selected index forced to
  0 = latest), skips packages whose `id@version` key is in the failed-updates
  list held in the extension's `globalState` (key `failedUpdates` — internal
  state, **not** a user setting), appends new failures, prunes entries for
  versions no longer present in any source, and reloads the window if anything
  was updated. `pvmp.retryFailedUpdates` clears the list and re-runs the batch
  update.
- **`pvmp.addSource`** merges the picked folders into the global
  `privateMarketplace.Source` array (deduped with a `Set`) and refreshes.

### 4.6 Configuration and contributions

| Setting                          | Type       | Default            | Purpose                                                                                                   |
| -------------------------------- | ---------- | ------------------ | --------------------------------------------------------------------------------------------------------- |
| `privateMarketplace.Source`      | `string[]` | `[]`               | Directory sources (may contain `${workspaceFolder}`)                                                      |
| `privateMarketplace.autoUpdate`  | `boolean`  | off (undefined)    | Auto batch-update on refresh                                                                              |
| `privateMarketplace.checkUpdate` | `string`   | `off`              | Periodic tree refresh for new updates (off, 1h, 6h, 12h, 24h, 1w; legacy boolean `true` is treated as 1h) |
| `privateMarketplace.sort`        | `string`   | `nameAsc` (A to Z) | Tree view sort order: `nameAsc` \| `nameDesc` \| `recent` \| `source`                                     |

Settings are read with an **empty configuration section**
(`vscode.workspace.getConfiguration('')`) and written to
`ConfigurationTarget.Global` (user settings). Other contributions: colors
`privateMarketplace.updateIconColor` (default `#4169E1`, update icon) and
`privateMarketplace.failedUpdateIconColor` (default `#D64541`, failed-update
icon), activity-bar
container `pvmp-activitybar`, view `pvmp-extensions` (collapsed by default),
a `viewsWelcome` entry for the empty view, and a `pvmp/sort` title-bar
submenu (icon button that opens a small popup of the four `pvmp.sort*`
commands). Note: contributed menu items have no checked state, so the popup
cannot mark the currently active sort. **Every `view/title` entry (commands
and submenus alike) must carry `"group": "navigation"`** — entries without
it are treated as secondary actions and hidden inside the trailing "…"
button, which turns a one-click title button into a two-step
"…" → label → options flow.
Also note: recent VS Code/VSCodium builds removed the `sort`,
`sort-ascending`, and `sort-descending` codicons (the `pvmp/sort` button
therefore uses `$(list-ordered)`) — check a codicon name against the
installed build before using it in `contributes`.
Finally: VSCodium `1.143` sorts these title buttons **alphabetically by
command title**, ignoring the `view/title` contribution order (see §9). The
button order is therefore controlled by the numeric title prefixes
(`1. Add Directory Source` … `5. Update All Extension to Latest`);
`Open Settings` is intentionally unprefixed so it sorts last (far right).
Keep new title-bar commands numbered consistently.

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
  with the `package.json` version, including the `.vsix` → `npx vsce publish -p
${{secrets.VSCE_TOKEN}}` to the **VS Code Marketplace** (publisher
  `oxdev03`; not published to Open VSX).
- Release process: bump `version` in `package.json` (and update
  `CHANGELOG.md`), push to `main`, CI does the rest. **Never run `vsce
publish` locally and never handle the VSCE token** — publishing is CI-only.
- `CHANGELOG.md` is currently stale (last entry 0.0.7, version is 0.1.1);
  keep it updated on releases.
- `.vscodeignore` note: the shipped webview script is the **bundle**
  `out/webview.js`; `media/js/webview.js` is source-only and the
  `js/webview.js` line in `.vscodeignore` matches nothing.

## 9. Known quirks and tech debt

Documented or known limitations. **Do not "fix" any of these unless the task
explicitly requires it** — several are intentional or documented product
behavior.

- **String-based version comparison** everywhere (`Package.sort`,
  `isUpdateAvailable`, `isSelectedNewer`): not semver-safe (e.g. `1.10.0`
  compares lower than `1.9.0`).
- **`publishedAt` is the `.vsix` file's ctime**, not a real publish date
  (documented in README).
- **Package grouping uses the manifest `Identity.Id` only** (no publisher);
  two publishers sharing an Id would collide, while install/uninstall uses
  the `publisher.id` identifier.
- **`isCompatibleTarget`** compares `process.platform + '-' + process.arch`
  exactly (case-insensitively); only the literal `any` wildcard is supported.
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
- **VSCodium 1.143 exthost crashes on `treeView.badge = null`**: assigning
  `null`/`undefined` to a tree view's badge crashes the extension host on
  VSCodium `1.143` builds (`isViewBadge` reads `.value` without a null guard).
  Always assign a `{ value, tooltip }` object — the code does so at
  `src/extension.ts:37` (NOTE comment at `src/extension.ts:35–36`).
- **VSCodium 1.143 sorts view title-bar buttons alphabetically by command
  title** (stock VS Code uses the `view/title` contribution order instead),
  so reordering `package.json` entries does not change the rendered order
  on VSCodium. The button row is ordered via numeric title prefixes
  (`1. Add Directory Source`, `2. Refresh Extension Sources`,
  `3. Retry Failed Updates`, `4. Sort Extensions` submenu label,
  `5. Update All Extension to Latest`); `Open Settings` is unprefixed so it
  sorts last and sits on the far right. Renaming a title changes the
  palette/tooltip label — keep the numbering scheme if you reorder.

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
- The upstream remote `origin` (`oxdev03/pvmp`) must **never** be touched:
  no pushes, no tags, no PRs. The only push target is the `main` remote
  (`Le0xFF/pvmp`).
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
  `pvmp.batchUpdate`, `pvmp.retryFailedUpdates`, `pvmp.refresh`,
  `pvmp.addSource`, `pvmp.openSettings`, `pvmp.sortNameAsc`,
  `pvmp.sortNameDesc`, `pvmp.sortRecent`, `pvmp.sortSource` (public);
  `pvmp.view`, `pvmp.updateBadge` (internal).
- Settings: `privateMarketplace.Source`, `.autoUpdate`, `.checkUpdate`,
  `.sort` (`nameAsc` | `nameDesc` | `recent` | `source`; global/user target).
  Failed-update memory is internal `globalState` (key `failedUpdates`), not a
  setting.
- Views: container `pvmp-activitybar`, view `pvmp-extensions`, details panel
  `pvmp-extension-details`; context values `install` | `update` | `uninstall`.
- Theme colors: `privateMarketplace.updateIconColor` (update icon),
  `privateMarketplace.failedUpdateIconColor` (failed-update icon).
- Source of truth for all ids/keys: `src/constants.ts`.
- Verify: `npm run build:check && npm run lint && npm run format:check`.
- Dev: F5 "Run Extension" (preLaunchTask `watch:esbuild`); package:
  `npm run bundle` then `vsce package`.
