# Plan: `privateMarketplace.checkUpdate` from boolean toggle to frequency dropdown

## Objective

Convert the `privateMarketplace.checkUpdate` setting from a boolean enable-toggle
(checkbox in the VS Code Settings UI, hardcoded 1-hour interval) into a string-enum
setting rendered as a **dropdown in the Settings UI** with the options:
`off`, `1h`, `6h`, `12h`, `24h`, `1 week`. Default: `off`.

The scheduled refresh of the `pvmp-extensions` tree view must run at the selected
frequency instead of a fixed 1 hour.

**User-confirmed decisions (do not revisit):**

1. Dropdown location: **Settings UI only** — no title-bar menu in the view (unlike `pvmp/sort`).
2. Legacy compatibility: a stored boolean `true` is interpreted as `1h` (the old
   toggle's only effect). Any other unknown value (undefined, `false`, unexpected
   string) is treated as `off`.
3. Resource efficiency: the implementation must not waste PC resources — no
   polling loops, no busy timers, at most one pending timer at any time, and the
   only real work (a catalog rescan) must happen exactly once per selected
   period. The re-arming single-`setTimeout` design below is the way to achieve
   this; see "Resource-efficiency requirements" in Analysis.
4. The `1 month` option was **removed from scope at the user's request**
   (2026-12-05, during implementation): the final options are
   `off` / `1h` / `6h` / `12h` / `24h` / `1w` only. Nothing in the code,
   `package.json`, or docs may reference a `1mo` value.

## Analysis

Current state (all references found repo-wide):

| Location                              | What it does today                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json:183-192`                | Declares `privateMarketplace.checkUpdate` as `type: boolean`, no default, `order: 1`, description "Check for new Updates every 1h"                                                                                                                                                                                                                                                                                                                                                      |
| `src/constants.ts:6`                  | `propCheckUpdate: 'privateMarketplace.checkUpdate'` (key stays unchanged)                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/extension.ts:162-195`            | `updateCheckerId` (a `setInterval` handle) + `startCheckUpdateInterval()`: reads the setting via `getConfiguration('').get(...) \|\| false`, starts a `setInterval` with **hardcoded** `1000 * 60 * 60` ms that calls `extensionViewProvider.refresh()`; clears it when the setting becomes falsy; a `workspace.onDidChangeConfiguration` listener (lines 191-195) re-runs the function on setting changes; the `dispose()` wrapper (lines 164-168) clears the interval on deactivation |
| `README.md:35`                        | Documents the checkbox: "Check updates every 1h by ticking the 'Check Update' checkbox."                                                                                                                                                                                                                                                                                                                                                                                                |
| `AGENTS.md:71, 227`                   | Documents the setting as boolean / hourly (repo guide for agents — must stay in sync)                                                                                                                                                                                                                                                                                                                                                                                                   |
| `IMPLEMENTATION_SUMMARY_1.md:60, 426` | Historical log chapters — do not rewrite history; append a new chapter instead                                                                                                                                                                                                                                                                                                                                                                                                          |

Pattern to mirror: the existing `privateMarketplace.sort` setting
(`package.json:193-209`) is a `type: string` + `enum` + `default` setting and is
consumed with the same `getConfiguration('')` + string-comparison pattern.

**Timer constraint (background for the timer design):**
The extension host runs on Node.js (libuv timers). Node **clamps any
`setTimeout`/`setInterval` delay greater than `2^31 - 1` ms (2,147,483,647 ms ≈
24.85 days) to 1 ms** — such a timer would fire **every 1 ms** (a busy loop of
tree rescans). After the user removed the `1 month` option, the longest
supported period is `1w` = 604,800,000 ms, far **below** that limit, so a
**single re-arming `setTimeout`** (schedule `period` ms → on expiry: refresh →
re-arm the same `period`) is correct, safe, and simplest for every remaining
option. A code comment records the clamp so anyone adding a >24.8-day period in
the future knows it must be scheduled in chunks instead.

**Resource-efficiency requirements (hard constraints on the implementation):**

- **At most one pending timer at any time.** The scheduler keeps a single
  outstanding `setTimeout`; libuv timers are lazy (the event loop only inspects
  them when something else runs), so a pending 7-day timer costs essentially
  nothing. No `setInterval`, no polling, no recursive immediate (`0`/`1` ms)
  re-scheduling, no counter tick loops.
- **Zero recurring work when the setting is `off` (the default): no timer is
  scheduled at all.**
- **One refresh per period, no more**: on timer expiry the callback logs
  `Checking for Updates`, calls `extensionViewProvider.refresh()` (the
  feature's only real CPU/IO cost — the same code path as a manual refresh),
  and re-arms the identical `period` delay.
- **No catch-up or drift bookkeeping**: expirations simply re-arm the next
  period; if VS Code throttles timers of a background window, the check is just
  delayed, never multiplied — no burst of rescans after a long sleep.
- **No double scheduling under rapid setting changes**: each
  `startCheckUpdateInterval()` invocation carries a generation marker; an
  invocation superseded by a newer one aborts after its async setting read
  instead of scheduling a second timer chain.
- **Explicitly forbidden**: `setInterval` for this purpose (cannot express
  stop-on-value semantics as cleanly and invites drift) and any timer delay
  above 2,147,483,647 ms (the clamp above would turn it into a 1 ms busy loop
  of full catalog rescans).

## Assumptions

- "1 week" = 7 days = 604,800,000 ms. There is no longer any period above
  2,147,483,647 ms (the `1 month` option was removed), so no period needs
  chunked scheduling.
- The extension host uses Node timer semantics (delay clamp above 2^31-1 ms —
  verified during Step 1 with a plain-Node demo, which printed a
  `TimeoutOverflowWarning` and fired after ~1 ms). This only matters as
  background knowledge now that the longest period is `1w`.
- Behavior preserved: **no immediate refresh** on activation or when the setting
  changes to a non-`off` value — the first refresh occurs exactly one full period
  after the timer chain starts (identical to the current 1h behavior).
- First-refresh semantics on _frequency change_ (e.g. `1h` → `6h`): the old
  chain is discarded and a fresh full period starts (no credit for elapsed time of
  the old frequency). This matches the old restart-on-toggle behavior.
- `CHANGELOG.md` is intentionally **not** touched (stale file, only updated on
  releases per AGENTS.md §8).
- No new commands, settings, views, or UI are added. No network calls (project is
  offline-only).
- The setting key `privateMarketplace.checkUpdate` keeps its name (stored user
  values remain applicable); only its type/value domain changes.
- The `1 month` option is **out of scope** (removed at the user's request,
  Objective decision 4); every remaining option is ≤ `1w`, so the simple
  re-arming `setTimeout` covers all of them.

## Implementation Plan

> Steps are strictly sequential; each step is executed by a fresh subagent with
> this document as its only context. Steps 1 and 2 are ordered code-first so that
> **runtime behavior stays correct at every step**: after Step 1 the code already
> understands `off`/frequencies/legacy `true`, so Step 2's switch of the declared
> default to `"off"` cannot accidentally enable the checker for default users.

### Step 1 — Frequency-aware timer in `src/constants.ts` + `src/extension.ts`

> **Status: COMPLETED and AMENDED (2026-12-05).** Executed by subagent, then
> amended in the working tree after the user removed the `1 month` option. The
> **final state** of Step 1 (supersedes the chunked-scheduler text below, which
> is kept as history):
>
> - `src/constants.ts`: 6 value constants `checkUpdateOff`/`checkUpdate1h`/
>   `checkUpdate6h`/`checkUpdate12h`/`checkUpdate24h`/`checkUpdate1w` +
>   `export const checkUpdatePeriodMs: Record<string, number>` (6 entries; the
>   `1mo` constant and mapping entry were **deleted**).
> - `src/extension.ts`: single re-arming `setTimeout` (no chunking needed —
>   the longest remaining period `1w` = 604,800,000 ms is below Node's
>   2^31-1 ms clamp; a comment records this), a `stopCheckUpdate()` helper
>   (`clearTimeout`), the `dispose` wrapper calling it, a
>   `checkUpdateGeneration` guard so a superseded invocation aborts after its
>   async setting read instead of scheduling a second timer chain (rapid
>   setting changes can never double-schedule), value normalizer
>   (`true` → `1h`, any string as-is, else `off`), `?? 0` on the period lookup,
>   stop-before-schedule in the surviving invocation, logs: `Started Check
Update Interval: <value>` / `Update Checker is deactivated` / `Checking
for Updates` (only on the actual refresh).
> - Verified: `npm run build:check`, `npm run lint` pass; `src/` contains no
>   `setInterval`, no `1000 * 60 * 60`, no `1mo`, no `MAX_CHUNK`.
>
> Subsequent steps must target the **6-option** scope and the re-arming design.

**Objective**

Make the update checker driven by the setting's _value_ (off / 1h / 6h / 12h /
24h / 1w / 1mo, with legacy `true` → `1h`) instead of a boolean + hardcoded
hourly `setInterval`, using a chunked `setTimeout` chain that is safe for periods
beyond 2^31-1 ms.

**Motivation**

This is the functional core of the feature and must land before the setting's
declared type/default changes (Step 2) so no transitional state exists in which
the declared default and the code's interpretation disagree.

**Files to Read**

- `src/extension.ts` (entire file — interval state at lines 162-195, `activate()`
  structure, `TreeViewProvider.refresh()` usage)
- `src/constants.ts` (entire file — where to add the new constants)
- `AGENTS.md` §10 (VS Code API notes) and §11 (working conventions: verify
  commands, no tests exist)

**Files to Modify**

- `src/constants.ts`
- `src/extension.ts`

**Tasks**

1. In `src/constants.ts`, add the frequency value constants and the period
   mapping. Value strings: `'off'`, `'1h'`, `'6h'`, `'12h'`, `'24h'`, `'1w'`,
   `'1mo'`. Add a mapping object `checkUpdatePeriodMs` (value → period in ms:
   `off: 0`, `1h: 3,600,000`, `6h: 21,600,000`, `12h: 43,200,000`,
   `24h: 86,400,000`, `1w: 604,800,000`, `1mo: 2,592,000,000`). Type it so it
   can be indexed by an arbitrary string without a TS error (e.g. declare/cast
   it as `Record<string, number>`), since the runtime setting value is `unknown`.
2. In `src/extension.ts`, replace the interval state and
   `startCheckUpdateInterval()` (lines 162-195) with:
   - a pending-timeout handle `updateCheckerId: NodeJS.Timeout | undefined`
     (a `setTimeout` chain, not an interval);
   - a value normalizer: raw setting value `true` → `'1h'` (legacy boolean);
     any string → used as-is; anything else (`undefined`, `false`, other) →
     `'off'`;
   - a stop helper that clears the pending timeout (if any) and resets the
     handle;
   - `startCheckUpdateInterval()` (async): reads the setting with the same
     `vscode.workspace.getConfiguration('')` + `CONSTANTS.propCheckUpdate`
     pattern, normalizes the value, looks up `checkUpdatePeriodMs` (missing
     entry ⇒ off), always stops any existing timer first, then — if the period
     is > 0 — logs a start message that includes the selected value and
     schedules the chain; otherwise logs the deactivated message;
   - the chunked scheduler: with `MAX_CHUNK_MS = 0x7FFFFFFF`
     (2,147,483,647 ms), schedule `setTimeout(tick, Math.min(remaining, MAX_CHUNK_MS))`;
     in `tick`, compute `left = remaining - chunk`; if `left > 0` schedule
     another timeout for `left` and do **nothing else** (no log, no I/O, no
     refresh — a silent, O(1) re-arm); otherwise call
     `extensionViewProvider.refresh()` and re-arm the chain with the full
     period again (indefinite repetition). The sum of chunk delays in one cycle
     equals the full period exactly — refreshes fire at period boundaries only,
     never at intermediate chunk boundaries;
   - **never** pass a delay greater than `MAX_CHUNK_MS` to `setTimeout`/
     `setInterval` (a raw 30-day delay would be clamped by Node to 1 ms and
     turn into a busy loop of catalog rescans);
   - keep the existing `context.subscriptions.push({ dispose() { … } })`
     wrapper (lines 164-168) but have it call the stop helper (`clearTimeout`
     instead of `clearInterval`);
   - keep the initial start (line 170-172) and the `onDidChangeConfiguration`
     listener (lines 191-195) wired to the same function. The listener now also
     correctly handles **frequency-to-frequency** changes (e.g. `1h` → `6h`),
     which the old boolean logic could not;
   - console messages should mirror the existing style
     (`Started Check Update Interval` / `Update Checker is deactivated`),
     optionally annotated with the active value; the per-check message
     (`Checking for Updates`) must be emitted **only when the actual refresh
     runs** (period completion) — never from the silent chunk-boundary
     re-arms.
3. Do **not** touch `package.json`, `README.md`, or any other file. Do not
   change the setting key, the refresh behavior, or anything else in `activate()`.

**Dependencies**

- None. The setting still declares boolean in `package.json` at this step; the
  normalizer handles `undefined` → off and `true` → 1h, so behavior for all
  existing users is byte-for-byte identical to today.

**Expected Output**

- `src/constants.ts` carries the 7 value strings + `checkUpdatePeriodMs` mapping.
- `src/extension.ts` contains no `setInterval` and no hardcoded
  `1000 * 60 * 60`; the checker is fully value-driven; the `dispose` wrapper and
  the `onDidChangeConfiguration` listener still guard the same setting key.
- Resource guarantees hold by construction: at most **one** pending `setTimeout`
  at any time; **no** timer exists when the value is `off`/unknown; every
  scheduled delay is ≤ 2,147,483,647 ms; `refresh()` runs only at period
  completion (once per period), chunk re-arms are silent and O(1).

**Verification**

- `npm run build:check` passes (strict TS; index the mapping via a
  `Record<string, number>`-typed constant, not an implicit any).
- `npm run lint` passes (type-aware rules; `no-floating-promises` stays off per
  repo convention — the existing code already awaits inside listeners).
- `npm run format:check` passes (Prettier: single quotes, printWidth 120,
  trailing commas es5).
- Grep `src/` for `setInterval` and `1000 * 60 * 60` — both must be gone.
- Manually trace the logic on paper for each of the 7 values + `true` +
  undefined + an unknown string; confirm only `off`/unknown deactivate, and that
  `1mo` is scheduled in chunks (one 2,147,483,647 ms chunk + one 444,516,353 ms
  chunk = 2,592,000,000 ms total).
- Resource trace: for `off`/unknown values the code path schedules nothing;
  for any enabled value exactly one `setTimeout` is outstanding at a time with
  delay ≤ 2,147,483,647 ms; the refresh call and its log occur only on period
  completion; rapid off→on→off setting changes can never leave more than one
  timer behind (the stop-before-start rule in the start function).
- The `1mo` path must use the **same generic chunking logic** as every other
  value (no special-casing) so the agreed fallback — removing `1mo` if it ever
  causes problems — stays a mechanical 3-line deletion (constant, mapping
  entry, enum value) without touching the scheduler.
- If in doubt about the Node timer clamp, verify with a plain-Node one-liner or
  WebFetch <https://nodejs.org/api/timers.html> before finalizing — do not
  assume. (The chunked implementation is correct regardless of the clamp.)

**Build**

- Run `npm run build:check`, `npm run lint`, `npm run format:check`; all must
  pass. Resolve any errors introduced by this step before finishing. (Optional
  extra: `npm run esbuild` to confirm the bundle builds.)

**Risks**

- Timer clamp behavior differs from assumed → mitigated: chunking stays below
  the clamp limit, so behavior is identical either way; verify anyway.
- Type errors from indexing a literal object with `unknown`/`string` → mitigated
  by typing the mapping as `Record<string, number>`.
- Accidentally changing refresh-on-tick semantics (refreshing at chunk
  boundaries) → mitigated by the explicit "refresh only when the remaining
  period reaches 0" rule in the spec above.
- The `1mo` option causes unexpected problems in testing → none expected
  (chunking is generic and keeps it to ≤ 2 timer expirations per month); the
  user-approved fallback is to drop `1mo` entirely (constant + mapping entry +
  enum value in Step 2 + doc mentions) and proceed without it.

**Instructions for the Subagent**

- Implement **only** this step. Do not touch `package.json` or docs. Do not
  anticipate Step 2/3, do not refactor unrelated code, keep the diff minimal.
- Read the actual files before editing (whole codebase is small).
- If any VS Code or Node API detail is unclear, WebFetch the official
  documentation instead of guessing.
- Run the verification commands; fix anything this step broke.
- Do not commit, push, or publish anything.
- Finish only when all three npm checks pass.

**User review gate**

User reviews the Step 1 diff (constants + extension timer logic) and approves
before Step 2 begins.

### Step 2 — Declare the setting as a frequency dropdown in `package.json`

**Objective**

Change the `privateMarketplace.checkUpdate` contribution from `type: boolean` to
a `type: string` enum dropdown (`off`, `1h`, `6h`, `12h`, `24h`, `1w` — the
`1 month` option was removed at the user's request), default `off`, so the
Settings UI renders a dropdown instead of a checkbox.

**Motivation**

Step 1 made the runtime fully value-driven (unknown value ⇒ off), so flipping
the declared type/default now is behaviorally safe: default users get `off`
(disabled, same as before — the old boolean had no default, i.e. undefined ⇒
disabled), and legacy `true` keeps working via the Step 1 normalizer.

**Files to Read**

- `package.json` (configuration section, lines 158-210 — note the existing
  `privateMarketplace.sort` string-enum contribution at lines 193-209 as the
  in-repo precedent, and keep `order: 1` placement consistent)
- `src/constants.ts` (confirm the enum value strings exactly match the Step 1
  constants — the two must stay in sync; AGENTS.md treats `package.json`
  contributes and `src/constants.ts` as a coupled pair)

**Files to Modify**

- `package.json` (only the `privateMarketplace.checkUpdate` property block,
  lines 183-192)

**Tasks**

1. Replace the `privateMarketplace.checkUpdate` contribution with:
   - `"type": "string"`;
   - `"enum": ["off", "1h", "6h", "12h", "24h", "1w"]` (values identical to
     the Step 1 constants — copy them, do not retype; **no** `1mo` entry);
   - `"default": "off"`;
   - `"markdownEnumDescriptions"` with human-readable labels aligned 1:1 to the
     enum order: `Disabled`, `Check every 1 hour`, `Check every 6 hours`,
     `Check every 12 hours`, `Check every 24 hours`, `Check every 1 week`;
   - keep `"order": 1`;
   - updated `"description"`, e.g. `"How often to check the configured sources
for new updates."` (replaces the stale "Check for new Updates every 1h").
2. Verify the enum strings are exactly equal to the `checkUpdatePeriodMs` keys
   in `src/constants.ts` (diff them by eye or with a small read-only script).
3. No other part of `package.json` changes (no commands, menus, or submenus
   involved — confirmed decision: Settings UI only).

**Dependencies**

- Step 1 completed and user-approved (runtime already understands all enum
  values and the new default).

**Expected Output**

- The Settings UI (in an F5 host) shows `privateMarketplace.checkUpdate` as a
  dropdown with the 6 options, `off` preselected, each option annotated with its
  description.

**Verification**

- `npm run build:check`, `npm run lint`, `npm run format:check` all pass
  (Prettier also formats `package.json`).
- JSON is valid (Prettier passing implies this; optionally `node -e
"JSON.parse(require('fs').readFileSync('package.json','utf8'))"`).
- Enum values ↔ `src/constants.ts` mapping keys match one-to-one.
- Optional, if an Extension Development Host is available in this environment:
  F5 launch, open Settings → search `privateMarketplace.checkUpdate`, confirm
  the dropdown renders with the 6 options and `off` default; pick `1h` →
  Extension Host console logs the start message with `1h`; switch to `off` →
  deactivated message; switch back to a higher frequency (e.g. `6h`) → a new
  start message for `6h` (proving restart on frequency change). If no GUI is
  available, note that manual F5 verification is deferred to the user.

**Build**

- Run the three npm checks; all must pass. Resolve any errors introduced by
  this step before finishing.

**Risks**

- Enum/descriptions array length mismatch → VS Code contribution validation
  error in the dev host; mitigated by the 1:1 check.
- Typo divergence between `package.json` enum and `constants.ts` keys → setting
  silently deactivates (unknown value ⇒ off); mitigated by the explicit
  cross-check in the verification list.
- `markdownEnumDescriptions` rendering differences across VS Code/VSCodium
  builds → cosmetic only; values still function.
- A stray `1mo` entry sneaks back in (it was removed at the user's request) →
  the mandatory 1:1 sync check between `enum`, `markdownEnumDescriptions`, and
  `checkUpdatePeriodMs` keys catches any drift; a final grep for `1mo` must be
  clean.

**Instructions for the Subagent**

- Implement **only** this step: a single JSON property block in
  `package.json`. No source edits, no docs, no new commands/menus.
- Keep the diff minimal; do not reformat untouched parts of `package.json`.
- Cross-check enum strings against `src/constants.ts` before finishing.
- Run the verification commands; fix anything this step broke.
- Do not commit, push, or publish.
- Finish only when all three npm checks pass.

**User review gate**

User reviews the Step 2 diff and (ideally) runs the F5 dropdown check, and
approves before Step 3 begins.

### Step 3 — Documentation sync (README, AGENTS.md, implementation log)

**Objective**

Update the user-facing and agent-facing documentation to describe the new
frequency dropdown, and append a new chapter to the rolling implementation log.

**Motivation**

`README.md` still tells users to "tick the 'Check Update' checkbox", and
`AGENTS.md` (the repo guide every subagent reads) still documents the setting as
a boolean with a hardcoded hourly `setInterval` — both would actively mislead
after Steps 1-2. `IMPLEMENTATION_SUMMARY_1.md` is the repo's convention for
recording feature work as numbered chapters.

**Files to Read**

- `README.md` (whole file; the target line is 35, inside "Optional:" under
  Configuration)
- `AGENTS.md` (§4.1 item 4 around line 71; the §4.6 configuration table row for
  `privateMarketplace.checkUpdate` around line 227; §12 quick reference lists
  setting _names_ only — verify no boolean/hourly wording needs changing there)
- `IMPLEMENTATION_SUMMARY_1.md` (read the file's structure and the last chapter
  number to append the next one; existing chapters are #1-#4)

**Files to Modify**

- `README.md`
- `AGENTS.md`
- `IMPLEMENTATION_SUMMARY_1.md`

**Tasks**

1. `README.md` line 35: replace the checkbox wording with the dropdown, e.g.
   "Check for updates on a schedule (off, 1 hour, 6 hours, 12 hours, 24 hours,
   or 1 week) by choosing a frequency for 'Check for Updates' in the
   settings." Keep the surrounding bullet structure intact.
2. `AGENTS.md`:
   - §4.1 item 4: describe the checker as a single re-arming `setTimeout`
     running at the frequency selected in `privateMarketplace.checkUpdate`
     (off / 1h / 6h / 12h / 24h / 1w — the 1-month option was removed because
     Node clamps timer delays above 2^31-1 ms to 1 ms and 30 days exceeds that
     limit); note the `onDidChangeConfiguration` listener (re)starts it when
     the setting changes, including frequency-to-frequency changes, and a
     generation guard prevents double-scheduling under rapid changes;
   - §4.6 table row: type `string`, default `off`, purpose "Periodic tree
     refresh for new updates (off, 1h, 6h, 12h, 24h, 1w; legacy boolean
     `true` is treated as 1h)";
   - check §12 and any other spot for stale boolean/hourly wording and fix only
     what is factually outdated.
3. `IMPLEMENTATION_SUMMARY_1.md`: append the next numbered chapter (after the
   existing last chapter) in the file's existing style, summarizing: the setting
   became a frequency dropdown (Settings UI only) with options off / 1h / 6h /
   12h / 24h / 1w; a 1-month option was evaluated and excluded because Node
   clamps `setTimeout`/`setInterval` delays above 2^31-1 ms (~24.8 days) to
   1 ms, which would turn a 30-day timer into a busy loop; the scheduler is a
   single re-arming `setTimeout` (at most one pending timer, one rescan per
   period, generation guard against double-scheduling); legacy `true` → `1h`
   compatibility; default `off`.
4. Do not touch `CHANGELOG.md` (stale, release-driven) and do not rewrite
   historical chapters.

**Dependencies**

- Steps 1 and 2 completed and user-approved (docs must describe the shipped
  behavior, not a draft).

**Expected Output**

- No remaining "checkbox" / "boolean" / "hourly" / "every 1h" wording about
  `checkUpdate` in `README.md` or `AGENTS.md`.
- A new final chapter in `IMPLEMENTATION_SUMMARY_1.md`.

**Verification**

- Grep the repo (excluding `.kilo/plans/` and `CHANGELOG.md`) for
  `checkUpdate` and visually confirm every hit is consistent with the new
  string-enum behavior.
- `npm run format:check` passes — **markdown files are in Prettier's glob
  (`**/\*.md`)**, so the doc edits must be Prettier-clean (run `npm run format`
  on the touched files if needed, but do not let it reformat other files).
- `npm run build:check` and `npm run lint` still pass (no code changed in this
  step; this is a regression guard).

**Build**

- Run `npm run build:check`, `npm run lint`, `npm run format:check`; all must
  pass. This step changes no code, so no compile risk is expected.

**Risks**

- Prettier reformatting unrelated markdown if `npm run format` is run
  repo-wide → mitigate by formatting only the three touched files (or checking
  `format:check` first and hand-fixing).
- `AGENTS.md` is agent-related documentation: if the user later asks for
  commits, the global convention is to keep `AGENTS.md` in a **separate commit**
  from code (src/, package.json) and from other docs (README,
  IMPLEMENTATION_SUMMARY). Do not commit in this step; just note the grouping.

**Instructions for the Subagent**

- Implement **only** this step: documentation edits in the three listed files.
  No source or `package.json` edits.
- Match each file's existing voice and formatting; keep edits minimal and
  factual.
- Verify with the grep + npm checks above before finishing.
- Do not commit, push, or publish.

**User review gate**

User reviews the Step 3 diff and approves. Plan complete after this step.

## Completion Criteria

- `privateMarketplace.checkUpdate` is a string-enum setting
  (`off` | `1h` | `6h` | `12h` | `24h` | `1w`), default `off`, rendered
  as a dropdown in the Settings UI; no title-bar menu was added.
- The tree-view refresh runs at the selected frequency via a single re-arming
  `setTimeout`, restarting on any setting change including frequency-to-
  frequency changes; deactivation on `off` works.
- Resource efficiency holds: no timer is scheduled when the setting is `off`
  (the default); with any frequency enabled, at most one `setTimeout` is
  pending at a time (all periods ≤ `1w` are far below Node's 2^31-1 ms clamp
  limit); no `setInterval`, no polling; the catalog rescan runs exactly once
  per period; rapid setting changes can never double-schedule (generation
  guard).
- The `1 month` option is **absent** everywhere (removed at the user's
  request): no `1mo` value in `src/`, `package.json`, or docs.
- Legacy boolean `true` still means "check every 1 hour"; any other unknown
  value is treated as `off`.
- `README.md`, `AGENTS.md`, and `IMPLEMENTATION_SUMMARY_1.md` describe the new
  behavior; `CHANGELOG.md` untouched.
- `npm run build:check`, `npm run lint`, and `npm run format:check` pass after
  every step.
- No extra functionality was introduced (no new commands, settings, views, or
  network access).
- Manual F5 verification (dropdown rendering, start/stop/restart log messages)
  performed by the user or explicitly deferred as an open item when no GUI is
  available in the execution environment.
