import path from 'path';
import * as vscode from 'vscode';

import { CONSTANTS } from '../constants';
import { Extension } from '../models/extension';
import { Package } from '../models/package';
import { getExtensionSources, getPackages } from '../utils';

/**
 * Returns the Package behind a tree element, or the element itself if it is
 * already a Package; undefined for anything else (e.g. SourceGroupNode, palette invocation).
 */
export const packageOf = (element: Package | TreeNode | undefined): Package | undefined =>
  element instanceof TreeNode ? element.pkg : element instanceof Package ? element : undefined;

const nameOf = (pkg: Package): string => pkg.extension?.name || pkg.id;

const compareByName = (a: Package, b: Package): number =>
  nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id);

const compareByRecent = (a: Package, b: Package): number =>
  (b.extension?.metadata.publishedAt.getTime() ?? 0) - (a.extension?.metadata.publishedAt.getTime() ?? 0);

/**
 * Data provider for the Private Marketplace tree view.
 *
 * The view populates progressively while a catalog scan is running: every batch of packages read
 * during the scan is sorted, stored, and rendered as it arrives, and the previously displayed
 * list is kept visible until the first batch of a new scan arrives (the list is intentionally not
 * cleared when a new scan starts). The `pvmp.updateBadge` command (tree badge + optional
 * auto-update) is fired exactly once per scan, on completion. `refresh()` is a no-op while a
 * scan is running, because the in-flight scan already reflects the current disk state.
 */
export class TreeViewProvider implements vscode.TreeDataProvider<TreeNode | SourceGroupNode> {
  private _onDidChangeTreeData: vscode.EventEmitter<TreeNode | SourceGroupNode | undefined | void> =
    new vscode.EventEmitter<TreeNode | SourceGroupNode | undefined | void>();
  readonly onDidChangeTreeData: vscode.Event<TreeNode | SourceGroupNode | undefined | void> =
    this._onDidChangeTreeData.event;

  /** Latest batch (partial or final) from the current scan; intentionally not cleared when a new scan starts. */
  private packages: Package[] = [];

  /** True while a catalog scan is in progress (and until its completion view update has been absorbed). */
  private scanRunning = false;

  /** True once the in-progress scan has finished but its completion view update has not been absorbed yet. */
  private scanSettled = false;

  constructor(private readonly context: vscode.ExtensionContext) {}

  /** The `id@version` keys of updates that previously failed, from the extension's global state. */
  private failedUpdateKeys(): Set<string> {
    return new Set(this.context.globalState.get<string[]>(CONSTANTS.stateFailedUpdates) ?? []);
  }

  /**
   * Requests a view update; a no-op while a scan is running, since the in-flight scan already
   * reflects the current disk state and updates the view as its batches arrive.
   */
  refresh(): void {
    if (this.scanRunning) return;
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: Package | SourceGroupNode | TreeNode): vscode.TreeItem {
    if (element instanceof SourceGroupNode || element instanceof TreeNode) {
      return element;
    }

    return new TreeNode(element, undefined, this.failedUpdateKeys());
  }

  async getChildren(element?: SourceGroupNode): Promise<TreeNode[] | SourceGroupNode[]> {
    if (!element) {
      const packages = await this.getData();

      const sortMode = (await vscode.workspace.getConfiguration('')?.get(CONSTANTS.propSort)) ?? CONSTANTS.sortNameAsc;
      if (sortMode === CONSTANTS.sortSource) {
        const bySource = new Map<string, Package[]>();
        for (const pkg of packages) {
          for (const source of pkg.getSources()) {
            const list = bySource.get(source) ?? [];
            list.push(pkg);
            bySource.set(source, list);
          }
        }

        return [...bySource.entries()]
          .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
          .map(([source, pkgs]) => new SourceGroupNode(source, pkgs.length));
      }

      return packages.map((pkg) => new TreeNode(pkg, undefined, this.failedUpdateKeys()));
    }

    if (element instanceof SourceGroupNode) {
      return this.packages
        .filter((pkg) => pkg.hasSource(element.sourcePath))
        .sort(compareByName)
        .map((pkg) => new TreeNode(pkg, element.sourcePath, this.failedUpdateKeys()));
    }

    return [];
  }

  /**
   * Returns the view's current package list (the latest partial batch while a scan is in flight,
   * the final list otherwise). A call that finds no scan in flight starts a new scan — the same
   * rescan-on-fetch semantics as before, now cheap thanks to the scan cache — which populates the
   * view progressively via `onScanBatch` and fires `pvmp.updateBadge` exactly once, on completion.
   */
  // eslint-disable-next-line @typescript-eslint/require-await -- async to keep the Promise-returning shape
  async getData(): Promise<Package[]> {
    if (!this.scanRunning) {
      this.scanRunning = true;
      void getPackages(getExtensionSources() || [], (partial) => this.onScanBatch(partial)).then(
        (final) => {
          this.scanSettled = true;
          void vscode.commands.executeCommand(CONSTANTS.cmdUpdateBadge, final);
        },
        (error: unknown) => {
          console.error('pvmp: catalog scan failed', error);
          this.scanRunning = false;
          this.scanSettled = false;
        }
      );
    } else if (this.scanSettled) {
      // This fetch is the follow-up view update caused by the final scan batch: absorb it and re-arm
      // for the next scan instead of starting a redundant rescan of the just-scanned sources.
      this.scanRunning = false;
      this.scanSettled = false;
    }

    return this.packages;
  }

  /**
   * Handles one batch of packages from the in-progress scan (a partial snapshot, or the final one
   * on completion): sorts it according to the current sort mode, stores it as the view's current
   * list, and updates the tree view so each batch renders progressively. Fires the tree-data
   * event directly because `refresh()` is a no-op while a scan is running.
   */
  private onScanBatch(packages: Package[]): void {
    const sortMode = vscode.workspace.getConfiguration('')?.get<string>(CONSTANTS.propSort) ?? CONSTANTS.sortNameAsc;
    this.packages = this.sortPackages(packages, sortMode);
    this._onDidChangeTreeData.fire(undefined);
  }

  /**
   * Returns a copy of the given packages sorted according to the given sort mode
   * (`nameDesc`, `recent`, or by name ascending by default).
   */
  private sortPackages(packages: Package[], sortMode: string): Package[] {
    const sorted = [...packages];
    if (sortMode === CONSTANTS.sortNameDesc) {
      sorted.sort((a, b) => compareByName(b, a));
    } else if (sortMode === CONSTANTS.sortRecent) {
      sorted.sort(compareByRecent);
    } else {
      sorted.sort(compareByName);
    }
    return sorted;
  }
}

class SourceGroupNode extends vscode.TreeItem {
  readonly sourcePath: string;

  constructor(sourcePath: string, packageCount: number) {
    super(path.basename(sourcePath) || sourcePath, vscode.TreeItemCollapsibleState.Expanded);

    this.sourcePath = sourcePath;
    this.id = sourcePath;
    this.iconPath = new vscode.ThemeIcon('folder');
    this.description = sourcePath;
    this.tooltip = `${sourcePath} — ${packageCount} extension${packageCount === 1 ? '' : 's'}`;
    this.contextValue = 'source';
  }
}

export class TreeNode extends vscode.TreeItem {
  readonly pkg: Package;
  readonly scopedExtension: Extension | undefined;

  constructor(pkg: Package, idScope?: string, failedKeys: Set<string> = new Set()) {
    const ext = pkg.extension;
    if (!ext) {
      console.error(
        `pvmp: package ${pkg.id} has no selectable extension (versions: ${
          (pkg.extensions ?? []).map((x) => x.identity.version).join(', ') || 'none'
        })`
      );
    }
    super(ext?.name || pkg.id, vscode.TreeItemCollapsibleState.None);
    this.pkg = pkg;
    this.id = idScope ? `${idScope}\u0000${pkg.id}` : pkg.id;
    // Red when the latest update attempt failed (id@latest is in the remembered failures);
    // blue for a plain update; no color otherwise.
    const latest = pkg.extensions[0];
    const failedUpdate = !!latest && failedKeys.has(`${pkg.id}@${latest.identity.version}`);
    const iconColor = pkg.isUpdateAvailable()
      ? failedUpdate
        ? new vscode.ThemeColor('privateMarketplace.failedUpdateIconColor')
        : new vscode.ThemeColor('privateMarketplace.updateIconColor')
      : undefined;
    this.iconPath = new vscode.ThemeIcon('extensions', iconColor);
    this.command = {
      command: CONSTANTS.cmdView,
      title: '',
      arguments: [pkg],
    };
    const scoped = idScope ? (pkg.extensions ?? []).find((e) => e.source === idScope) : undefined;
    this.scopedExtension = scoped;
    const versionPart = scoped ? `v${scoped.identity.version}` : '';
    const status = pkg.installedVersion ? (pkg.isUpdateAvailable() ? 'Update Available' : 'Up-to-Date') : '';
    this.description = versionPart && status ? `${versionPart} · ${status}` : versionPart || status;
    this.tooltip = ext?.metadata.description;
    this.contextValue = !pkg.installedVersion ? 'install' : pkg.isUpdateAvailable() ? 'update' : 'uninstall';
  }
}
