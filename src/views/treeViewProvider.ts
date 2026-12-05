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

export class TreeViewProvider implements vscode.TreeDataProvider<TreeNode | SourceGroupNode> {
  private _onDidChangeTreeData: vscode.EventEmitter<TreeNode | SourceGroupNode | undefined | void> =
    new vscode.EventEmitter<TreeNode | SourceGroupNode | undefined | void>();
  readonly onDidChangeTreeData: vscode.Event<TreeNode | SourceGroupNode | undefined | void> =
    this._onDidChangeTreeData.event;

  private packages: Package[] = [];

  constructor() {}

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: Package | SourceGroupNode | TreeNode): vscode.TreeItem {
    if (element instanceof SourceGroupNode || element instanceof TreeNode) {
      return element;
    }

    return new TreeNode(element);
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

      return packages.map((pkg) => new TreeNode(pkg));
    }

    if (element instanceof SourceGroupNode) {
      return this.packages
        .filter((pkg) => pkg.hasSource(element.sourcePath))
        .sort(compareByName)
        .map((pkg) => new TreeNode(pkg, element.sourcePath));
    }

    return [];
  }

  async getData(): Promise<Package[]> {
    const packages = await getPackages(getExtensionSources() || []);
    vscode.commands.executeCommand(CONSTANTS.cmdUpdateBadge, packages);

    const sortMode = (await vscode.workspace.getConfiguration('')?.get(CONSTANTS.propSort)) ?? CONSTANTS.sortNameAsc;
    if (sortMode === CONSTANTS.sortNameDesc) {
      packages.sort((a, b) => compareByName(b, a));
    } else if (sortMode === CONSTANTS.sortRecent) {
      packages.sort(compareByRecent);
    } else {
      packages.sort(compareByName);
    }

    this.packages = packages;

    return packages;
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

  constructor(pkg: Package, idScope?: string) {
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
    this.iconPath = new vscode.ThemeIcon(
      'extensions',
      pkg.isUpdateAvailable() ? new vscode.ThemeColor('privateMarketplace.updateIconColor') : undefined
    );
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
