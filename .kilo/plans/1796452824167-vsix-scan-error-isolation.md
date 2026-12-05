# Plan: resilient .vsix source scanning — skip and notify broken extensions

## Objective

When a configured source directory contains a non-valid `.vsix`, the `pvmp-extensions`
tree view currently breaks completely (notification `h.find is not a function`, no
extensions listed at all). After this change:

1. A broken `.vsix` no longer crashes the scan (fix the primary `h.find` root cause).
2. Any per-file failure is isolated: the broken file is skipped and all other
   extensions are still shown.
3. On **every scan**, a warning notification lists which `.vsix` files could not be
   read and were skipped (user decision: no dedup — the notification reappears on
   each refresh until the broken files are fixed/removed).

## Analysis

**Primary crash — `h.find is not a function`** (src/utils.ts, `getExtensions()`):

- Line 80 parses each `extension.vsixmanifest` with `new xml2js.Parser({ explicitArray: false })`.
- With `explicitArray: false`, a repeated XML element that appears **exactly once** is
  returned as a plain object, not an array. A manifest whose `<Properties>` section
  contains a single `<Property>` therefore makes line 99
  `const propertiesArray = PackageManifest.Metadata?.Properties?.Property || []`
  an **object**, and line 103 `propertiesArray.find(...)` throws
  `TypeError: propertiesArray.find is not a function` — minified to `h.find` in the
  production bundle. This is the only `.find` in the codebase on a plain local
  variable, matching the user's exact error text.
- Same latent class for `<Assets>`: lines 118/121 call
  `PackageManifest.Assets?.Asset?.find(...)` — throws if `<Assets>` has exactly one
  `<Asset>` child.
- The declared types in `src/types/XmlManifest.ts` (`Property: Property[]`,
  `Asset: Asset[]`) already describe `explicitArray: true` semantics; the
  `explicitArray: false` option contradicts them and the `as Manifest` cast hides it.

**Amplifying defect — one bad file breaks the whole view:**

- The per-file loop in `getExtensions()` (utils.ts:82-139) has no error isolation.
  Any unhandled error on one file — the `.find` TypeErrors above, `new AdmZip(...)`
  throwing on a corrupt/non-zip file, a missing or invalid `extension.vsixmanifest`
  (adm-zip returns the text `"No such file entry: ..."` and xml2js then rejects), or
  a missing/malformed `extension/package.json` (`JSON.parse` at line 85) — rejects
  `getExtensions` → `getPackages` → `TreeViewProvider.getChildren()`
  (treeViewProvider.ts:26-30) → the entire tree view fails and lists nothing.
- `getPackages` is the shared entry point, used by `TreeViewProvider.getData()`
  (every refresh, window load, hourly check) and `pvmp.batchUpdate` (extension.ts:47).

## Assumptions

- The user's specific "non valid extension" is a vsix whose manifest has a single
  `<Property>` (matches the exact `h.find` error signature). Even if it is broken in
  another way (corrupt zip, bad XML, bad JSON), Steps 2–3 cover it.
- **Implementation note (discovered during verification):** xml2js's `explicitArray`
  option wraps _every_ child element in an array when `true` (even single occurrences
  like `Metadata`, `Identity`, `Assets`), so switching to the default
  `new xml2js.Parser()` reshapes the whole parsed document and breaks every existing
  access path. The fix therefore keeps `explicitArray: false` and normalizes the two
  repeated-element access sites (`Properties.Property`, `Assets.Asset`) to arrays.
- No automated test suite exists (per AGENTS.md §6/§11): verification is
  `npm run build:check` + `npm run lint` + `npm run format:check` plus manual F5
  verification against fixture `.vsix` files.
- The notification shows on every scan (explicit user choice), including hourly
  `checkUpdate` refreshes.

**Test fixtures (created in `/tmp/kilo/pvmp-fixtures/`, never committed):** a valid
vsix (package any existing extension with `npx vsce pack`, or zip a minimal
`extension.vsixmanifest` + `extension/package.json`), plus these broken variants:

| Fixture                | How to build                                                                                                                     | Failure class it exercises                           |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `single-property.vsix` | zip of a minimal manifest whose `<Properties>` has exactly **one** `<Property>` (e.g. only `Microsoft.VisualStudio.Code.Engine`) | the exact `h.find` crash (Step 1)                    |
| `single-asset.vsix`    | same, but `<Assets>` has exactly **one** `<Asset>`                                                                               | `Assets.Asset` `.find` crash (Step 1)                |
| `corrupt.vsix`         | any non-zip bytes (e.g. `echo notazip > corrupt.vsix`)                                                                           | `new AdmZip()` throw (Step 2)                        |
| `no-package-json.vsix` | zip containing only `extension.vsixmanifest`                                                                                     | `JSON.parse` on `"No such file entry: ..."` (Step 2) |

Minimal manifest template (adjust `Id`/`Version`; keep one `<Property>` for
`single-property.vsix`, one `<Asset>` for `single-asset.vsix`):

```xml
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/VisualStudio/x-pack/2011/10" xmlns:d="http://schemas.microsoft.com/VisualStudio/x-pack/default/">
  <Metadata>
    <Identity Language="en-US" Id="test.single" Version="1.0.0" Publisher="test" TargetPlatform="any" />
    <DisplayName>Single Test</DisplayName>
    <Description>Fixture</Description>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.90.0" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
  </Assets>
</PackageManifest>
```

with `extension/package.json`:
`{"name":"single","displayName":"Single Test","publisher":"test","version":"1.0.0","engines":{"vscode":"^1.90.0"}}`

Build a vsix from a folder with `zip -r <name>.vsix extension.vsixmanifest extension`.
Verify behavior by adding `/tmp/kilo/pvmp-fixtures` as a source in the F5 Extension
Development Host and refreshing the `pvmp-extensions` view.

## Implementation Plan

### Step 1 — normalize single-occurrence repeated XML elements so no non-array value reaches `.find`

**Objective**

Eliminate the `h.find is not a function` crash by normalizing the two
repeated-element access sites (`Properties.Property`, `Assets.Asset`) so a value
that xml2js returns as a plain object when the element occurs exactly once is always
treated as an array.

**Motivation**

This is the direct root cause of the reported error. With `explicitArray: false`, a
repeated element that occurs exactly once (a single `<Property>` or a single
`<Asset>`) is returned as a plain object, and `.find` on it throws `TypeError: ...find
is not a function`. (Switching to `explicitArray: true` was evaluated during
implementation and rejected: that option wraps _every_ child element in an array,
reshaping the entire parsed document and breaking all existing access paths.) A
`toArray` normalization makes the code robust for both shapes, and the declared
types are updated to `Property | Property[]` / `Asset | Asset[]` to match the
`explicitArray: false` runtime shape.

**Files to Read**

- `src/utils.ts` (lines 77–142, `getExtensions`)
- `src/types/XmlManifest.ts`
- `AGENTS.md` §5/§11 (build/verification commands)

**Files to Modify**

- `src/utils.ts` — keep `new xml2js.Parser({ explicitArray: false })`; add a small
  private `toArray` helper (wraps a single object in an array, passes arrays through,
  maps `undefined` to `[]`); use it for `propertiesArray`
  (`PackageManifest.Metadata?.Properties?.Property`) and for a new `assetsArray`
  (`PackageManifest.Assets?.Asset`) that replaces the two direct
  `PackageManifest.Assets?.Asset?.find(...)` calls.
- `src/types/XmlManifest.ts` — reflect the `explicitArray: false` runtime shape:
  `Property?: Property | Property[]` (in `Properties`), `Asset?: Asset | Asset[]`
  (in `Assets`).

**Tasks**

1. Add the `toArray` helper in `src/utils.ts` and apply it at the `propertiesArray`
   and `assetsArray` call sites (parser option unchanged).
2. Update the two type fields in `src/types/XmlManifest.ts`.
3. Do **not** change any other parsing logic, guards, or call sites in this step.

**Dependencies**

- None.

**Expected Output**

A vsix with exactly one `<Property>` (or exactly one `<Asset>`) parses successfully
and its extension appears in the tree view; manifests with multiple properties/assets
parse exactly as before.

**Verification**

1. Build the fixtures from the table above in `/tmp/kilo/pvmp-fixtures/` (at least
   `single-property.vsix`, `single-asset.vsix`, and one valid vsix).
2. (Reproduction check, before the code change is final) confirm `single-property.vsix`
   alone triggers the `find is not a function` error in the Extension Host console.
3. With the fix: run F5 "Run Extension", add `/tmp/kilo/pvmp-fixtures` as a source,
   refresh — `single-property.vsix` and `single-asset.vsix` extensions are listed; no
   TypeError in the console.

**Build**

- `npm run build:check`, `npm run lint`, `npm run format:check` — all must pass.
- `npm run bundle` (production esbuild) so the F5 host runs the updated bundle.

**Risks**

- Low: behavior only changes for manifests where `<Property>`/`<Asset>` occurs
  exactly once (previously a hard crash); multi-occurrence and absent cases are
  unchanged. Guarded by the fixture verification above.

**Instructions for the Subagent**

- Implement only this step; do not add per-file try/catch or any notification (later
  steps). No unrelated refactoring; keep the diff minimal.
- If xml2js option semantics are uncertain, consult the official docs via WebFetch
  (https://github.com/LeonidasFromCyprus/xml2js — parser options) instead of assuming.
- Verify behavior with the F5 fixture workflow before finishing; run the three
  verification commands and resolve any errors you introduced.
- Do not commit.

### Step 2 — per-file error isolation: skip broken files, keep scanning the rest

**Objective**

Make `getExtensions()` resilient: any failure while processing one `.vsix` (corrupt
zip, missing/invalid `extension.vsixmanifest`, missing/malformed `extension/package.json`,
or any other parse error) skips that file and continues with the remaining files.

**Motivation**

Step 1 removes the known crash, but "non valid extension" is broader; without
isolation, any remaining per-file failure still rejects `getPackages` and breaks the
entire tree view (the user's "complete extension view becomes broken" symptom).
This step guarantees one bad file can never take down the view.

**Files to Read**

- `src/utils.ts` (lines 49–142: `getPackages`, `getExtensions`)
- `src/views/treeViewProvider.ts` and `src/extension.ts` (callers of `getPackages` —
  confirm their signatures still match; they must not need changes)

**Files to Modify**

- `src/utils.ts` only.

**Tasks**

1. In `getExtensions()`, wrap the per-file work (the `new AdmZip(extensionPath)` at
   line 83 through `extensions.push(extension)` at line 139) in `try { ... } catch
(err: unknown) { console.error(...); <record failure>; continue; }`.
   Log the extension path with the error (the codebase's primary logging mechanism is
   `console.log`/`console.error` — keep that convention).
2. Change `getExtensions`'s internal return shape to also carry the failures, e.g.
   `{ extensions: Extension[]; failures: { path: string; error: string }[] }`
   (`error` = `err instanceof Error ? err.message : String(err)`).
3. Update `getPackages` (the only caller) to destructure and use both parts; its
   public signature stays `Promise<Package[]>` — no changes needed in
   `treeViewProvider.ts` or `extension.ts`.
4. Do **not** show any user notification in this step (that is Step 3). No changes to
   grouping/sorting logic in `getPackages`.

**Dependencies**

- Step 1 complete (codebase compiles and the primary crash is fixed).

**Expected Output**

With a source containing 1 valid vsix + `corrupt.vsix` + `no-package-json.vsix`,
`getPackages` resolves with the valid extension only; the broken files appear in the
console log with their error reasons; no unhandled rejection; the tree view lists the
valid extension.

**Verification**

1. F5 with `/tmp/kilo/pvmp-fixtures/` (valid + `single-property` + `single-asset` +
   `corrupt.vsix` + `no-package-json.vsix` all present): the tree view lists every
   readable extension; `corrupt.vsix` and `no-package-json.vsix` are absent; the
   Extension Host console shows one error entry per broken file; no view-level error.
2. Remove all broken files and refresh: behavior identical to pre-change.

**Build**

- `npm run build:check`, `npm run lint`, `npm run format:check` — all must pass.
- `npm run bundle` before the F5 check.

**Risks**

- The `try` block must cover only per-file work — never the loop itself or the
  `dirs`/`parser` setup, so real bugs in the scan are not silently swallowed.
- `new AdmZip()` can throw synchronously, so it must be inside the `try` (it is).
- Changing `getExtensions`'s return type is safe: it is module-private and
  `getPackages` is its only caller.

**Instructions for the Subagent**

- Implement only this step; no notifications, no output channel. Keep changes minimal
  and scoped to `src/utils.ts`.
- Verify with the F5 fixture workflow before finishing; run the three verification
  commands and resolve any errors you introduced.
- Do not commit.

### Step 3 — notify the user (every scan) which files were skipped

**Objective**

When a scan finds files that could not be read, show a single warning notification
listing them, on every scan (user decision: no deduplication).

**Motivation**

The user asked that broken extensions be excluded from the list _and_ that the user
be told which extensions are broken and not shown. Since the tree view re-scans on
every refresh, window load, and hourly check, the notification will reappear on each
scan until the broken files are fixed or removed — this is the explicitly chosen
behavior.

**Files to Read**

- `src/utils.ts` (`getPackages`, `getExtensions` as left by Step 2)
- `src/extension.ts` (confirms `getPackages` callers: tree view `getData` and
  `pvmp.batchUpdate` — both should trigger the notification, no code change there)

**Files to Modify**

- `src/utils.ts` only.

**Tasks**

1. In `getPackages` (after `getExtensions` resolves), if the failures list is
   non-empty, show
   `await vscode.window.showWarningMessage(message)` where the message is:
   `Private Marketplace: N extension file(s) could not be read and were skipped:
<paths>`.
2. Path formatting: list up to 5 full paths joined by `", "`; if more than 5,
   append ` (and N more)`. For a single failure, just the path.
3. Because `getPackages` is shared, this applies automatically to the tree view scan
   (including hourly `checkUpdate` refreshes) and to `pvmp.batchUpdate`. Do not add
   dedup state, settings, or an output channel.
4. Do not change the return value of `getPackages` (`Package[]`).

**Dependencies**

- Step 2 complete (failure list exists).

**Expected Output**

With 1 valid + 2 broken files in a source, every refresh shows exactly one warning
naming the 2 broken paths; with no broken files, no warning appears.

**Verification**

1. F5 with the mixed fixture directory: refresh the view → one warning listing both
   broken paths (full paths, `and N more` not needed for 2 files). Refresh again →
   warning appears again (expected, per user decision).
2. Remove broken files, refresh → no warning.
3. Trigger `pvmp.batchUpdate` with broken files present → same warning (acceptable:
   same information about the same files).

**Build**

- `npm run build:check`, `npm run lint`, `npm run format:check` — all must pass.
- `npm run bundle` before the F5 check.

**Risks**

- Repeated warnings on frequent refreshes are the user's explicit choice; the message
  is a single notification per scan (not one per file), keeping it manageable.
- The `showWarningMessage` thenable resolves only when the user dismisses the
  notification (confirmed in the `@types/vscode` API docs). The call is therefore
  **not awaited**: awaiting it inside the `getChildren` data path would keep the tree
  view in a loading state until the user closes the notification. The floating
  promise is acceptable here because `no-floating-promises` is deliberately disabled
  in this codebase; the returned package list is unaffected.

**Instructions for the Subagent**

- Implement only this step. No dedup, no settings, no output channel, no new commands
  or constants. Keep the diff minimal.
- Verify with the F5 fixture workflow before finishing; run the three verification
  commands and resolve any errors you introduced.
- Do not commit.

## Completion Criteria

- All three steps are done, in order; each step's verification (build/lint/format +
  F5 fixture check) passed.
- With a source containing valid and broken `.vsix` files: the tree view lists all
  valid extensions, broken ones are absent, and a warning names the skipped files on
  every scan.
- `single-property.vsix` (the original `h.find` trigger) loads normally.
- `npm run build:check`, `npm run lint`, `npm run format:check` pass; `out/` is
  never hand-edited or committed; no unrelated files changed; nothing committed or
  pushed.
