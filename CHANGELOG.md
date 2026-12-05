# Change Log

All notable changes to the "pvmp" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## 0.2.0

- Unreadable or corrupt `.vsix` files are now skipped with a warning and a
  report in the "Private Marketplace" output channel instead of breaking
  the extension view
- Failed auto-updates are now remembered in the extension's internal state
  (no longer the `privateMarketplace.failedUpdates` user setting), keyed as
  `id@version`, and pruned automatically when the affected version is no
  longer present in any source
- Added "Retry Failed Updates" (view title menu and command palette): clears
  the remembered failures and re-runs the batch update
- Extensions whose latest update attempt failed are shown with a red icon in
  the tree view (new theme color `privateMarketplace.failedUpdateIconColor`)
- Added "Group by source" sort mode: extensions are grouped by their source
  directory, and each row shows the version that source provides
- Added sort options to the view's title menu: A to Z, Z to A, and
  recently updated
- `privateMarketplace.checkUpdate` is now a frequency dropdown (off, 1h,
  6h, 12h, 24h, 1w) instead of a plain on/off toggle; a previous boolean
  value of `true` is treated as `1h`
- Repaired the details panel layout (overlapping sections) and hardened the
  webview content security policy
- Fixed the order of the view's title bar buttons on VSCodium builds (which
  sort buttons alphabetically by title): the buttons are now numbered
  ("1. Add Directory Source" … "5. Update All Extension to Latest") and
  "Open Settings" always stays on the far right
- Greatly sped up catalog scanning: repeated scans reuse a per-session
  in-memory cache (entries invalidate when a file changes), the scan no
  longer blocks the UI, the tree view populates as files are read, and the
  details panel loads README/CHANGELOG/icon only when it is opened; a
  summary line for each scan is written to the output channel
- Command palette and context menu entries are now prefixed with
  "Private Marketplace"

## 0.0.7

- Added option to specify extensions in local workspace using `${workspaceFolder}`

## 0.0.1

- Initial release
