import * as vscode from 'vscode';

import { CONSTANTS, checkUpdatePeriodMs } from './constants';
import { Package } from './models/package';
import {
  batchUpdateExtensions,
  getExtensionSources,
  getPackages,
  getWebviewOptions,
  installExtension,
  uninstallExtension,
} from './utils';
import { DetailsPanel } from './views/detailsPanel';
import { packageOf, TreeViewProvider, TreeNode } from './views/treeViewProvider';

// TODO: check vscode engine

// This method is called when your extension is activated
// Your extension is activated the very first time the command is executed
export function activate(context: vscode.ExtensionContext) {
  // Use the console to output diagnostic information (console.log) and errors (console.error)
  // This line of code will only be executed once when your extension is activated
  console.log('Congratulations, your extension "pvmp" is now active!');

  const extensionViewProvider = new TreeViewProvider(context);

  const treeView = vscode.window.createTreeView(CONSTANTS.treeView, {
    treeDataProvider: extensionViewProvider,
  });

  context.subscriptions.push(treeView);

  vscode.commands.registerCommand(CONSTANTS.cmdUpdateBadge, async (pkgs: Package[]) => {
    const length = pkgs.filter((x) => x.isUpdateAvailable()).length;
    // NOTE: keep this always an object — passing null crashes this VSCodium build's
    // exthost badge setter (isViewBadge reads .value without a null guard).
    treeView.badge = { value: length, tooltip: length ? 'Updates Available' : '' };

    const autoUpdate = (await vscode.workspace.getConfiguration('')?.get(CONSTANTS.propAutoUpdate)) || false;
    if (autoUpdate && length) {
      await batchUpdateExtensions(pkgs, context);
    }
  });

  vscode.commands.registerCommand(CONSTANTS.cmdBatchUpdate, async () => {
    const packages = await getPackages(getExtensionSources() || []);
    const length = packages.filter((x) => x.isUpdateAvailable()).length;
    if (!length) {
      return vscode.window.showInformationMessage('No Updates Available!');
    }
    await batchUpdateExtensions(packages, context);
  });

  vscode.commands.registerCommand(CONSTANTS.cmdRetryFailedUpdates, async () => {
    await context.globalState.update(CONSTANTS.stateFailedUpdates, []);
    const packages = await getPackages(getExtensionSources() || []);
    const length = packages.filter((x) => x.isUpdateAvailable()).length;
    if (!length) {
      return vscode.window.showInformationMessage('No Updates Available!');
    }
    await batchUpdateExtensions(packages, context);
  });

  vscode.commands.registerCommand(CONSTANTS.cmdOpenSettings, () => {
    vscode.commands.executeCommand('workbench.action.openSettings', `@ext:oxdev03.pvmp`);
  });

  vscode.commands.registerCommand(CONSTANTS.cmdRefresh, () => extensionViewProvider.refresh());

  const registerSortCommand = (command: string, value: string) =>
    vscode.commands.registerCommand(command, async () => {
      await vscode.workspace.getConfiguration('').update(CONSTANTS.propSort, value, vscode.ConfigurationTarget.Global);
      extensionViewProvider.refresh();
    });

  registerSortCommand(CONSTANTS.cmdSortNameAsc, CONSTANTS.sortNameAsc);
  registerSortCommand(CONSTANTS.cmdSortNameDesc, CONSTANTS.sortNameDesc);
  registerSortCommand(CONSTANTS.cmdSortRecent, CONSTANTS.sortRecent);
  registerSortCommand(CONSTANTS.cmdSortSource, CONSTANTS.sortSource);

  vscode.commands.registerCommand(CONSTANTS.cmdView, async (pkg: Package) => {
    DetailsPanel.show(pkg, context.extensionUri);
    await DetailsPanel.currentPanel?.update(pkg);
  });

  vscode.commands.registerCommand(CONSTANTS.cmdUpdate, async (element: Package | TreeNode | undefined) => {
    const pkg = packageOf(element);
    if (!pkg || !pkg.extension) {
      void vscode.window.showWarningMessage('Select an extension in the Private Marketplace view first.');
      return;
    }
    await vscode.commands.executeCommand(CONSTANTS.cmdInstall, element);
    vscode.commands.executeCommand('workbench.action.reloadWindow');
  });

  vscode.commands.registerCommand(CONSTANTS.cmdInstall, async (element: Package | TreeNode | undefined) => {
    const pkg = packageOf(element);
    if (!pkg || !pkg.extension) {
      void vscode.window.showWarningMessage('Select an extension in the Private Marketplace view first.');
      return;
    }
    const target = element instanceof TreeNode ? element.scopedExtension : undefined;
    const installedVersion = await installExtension(pkg, context, target);
    if (installedVersion) {
      pkg.installedVersion = installedVersion;

      await DetailsPanel.currentPanel?.update(pkg);
      extensionViewProvider.refresh();
    }
  });

  vscode.commands.registerCommand(CONSTANTS.cmdUninstall, async (element: Package | TreeNode | undefined) => {
    const pkg = packageOf(element);
    if (!pkg || !pkg.extension) {
      void vscode.window.showWarningMessage('Select an extension in the Private Marketplace view first.');
      return;
    }
    const uninstalled = await uninstallExtension(pkg);
    if (uninstalled) {
      pkg.installedVersion = '';

      await DetailsPanel.currentPanel?.update(pkg);
      extensionViewProvider.refresh();
      vscode.commands.executeCommand('workbench.action.reloadWindow');
    }
  });

  const addDirCmd = vscode.commands.registerCommand(CONSTANTS.cmdAddSource, async () => {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: true,
      openLabel: 'Select Directory',
    });

    if (!result?.length) return;
    const existingPaths: string[] = (await vscode.workspace.getConfiguration('')?.get(CONSTANTS.propSource)) || [];
    existingPaths.push(...result.map((x) => x.fsPath));

    const uniqPaths = [...new Set(existingPaths)];
    console.log(uniqPaths);

    await vscode.workspace
      .getConfiguration('')
      .update(CONSTANTS.propSource, uniqPaths, vscode.ConfigurationTarget.Global);
    extensionViewProvider.refresh();
    vscode.window.showInformationMessage(`Updated Directory Sources`);
  });

  context.subscriptions.push(addDirCmd);

  if (vscode.window.registerWebviewPanelSerializer) {
    vscode.window.registerWebviewPanelSerializer(CONSTANTS.extensionDetailsView, {
      // eslint-disable-next-line @typescript-eslint/require-await
      async deserializeWebviewPanel(webviewPanel: vscode.WebviewPanel) {
        webviewPanel.webview.options = getWebviewOptions(context.extensionUri);
        DetailsPanel.revive(webviewPanel, context.extensionUri);
      },
    });
  }

  // The longest supported period (1w = 604800000 ms) is below Node's 2^31-1 ms
  // timer-delay limit, which clamps larger delays to 1 ms; any longer period
  // added in the future would need to be scheduled in chunks of that size.
  let updateCheckerId: undefined | NodeJS.Timeout = undefined;
  let checkUpdateGeneration = 0;

  const stopCheckUpdate = () => {
    if (updateCheckerId) clearTimeout(updateCheckerId);
    updateCheckerId = undefined;
  };

  context.subscriptions.push({
    dispose() {
      stopCheckUpdate();
    },
  });

  startCheckUpdateInterval();

  async function startCheckUpdateInterval() {
    const generation = ++checkUpdateGeneration;

    const raw = await vscode.workspace.getConfiguration('')?.get(CONSTANTS.propCheckUpdate);
    if (generation !== checkUpdateGeneration) return;

    const value = raw === true ? CONSTANTS.checkUpdate1h : typeof raw === 'string' ? raw : CONSTANTS.checkUpdateOff;
    const period = checkUpdatePeriodMs[value] ?? 0;

    stopCheckUpdate();

    if (period <= 0) {
      console.log('Update Checker is deactivated');
      return;
    }

    console.log(`Started Check Update Interval: ${value}`);

    const check = () => {
      console.log('Checking for Updates');
      extensionViewProvider.refresh();
      updateCheckerId = setTimeout(check, period);
    };
    updateCheckerId = setTimeout(check, period);
  }

  vscode.workspace.onDidChangeConfiguration(async (e) => {
    if (e.affectsConfiguration(CONSTANTS.propCheckUpdate)) {
      await startCheckUpdateInterval();
    }
  });
}

// This method is called when your extension is deactivated
export function deactivate() {}
