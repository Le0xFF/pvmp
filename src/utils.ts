import AdmZip from 'adm-zip';
import fs from 'fs';
import path from 'path';
import * as vscode from 'vscode';
import xml2js from 'xml2js';

import { CONSTANTS } from './constants';
import { Extension } from './models/extension';
import { Package } from './models/package';
import { Manifest } from './types/XmlManifest';
import { PackageJson } from './types/PackageJson';

/**
 * Recursively gets paths of extensions inside a directory.
 * @param dir - The directory to start searching for extensions.
 * @param depth - The depth of recursion.
 * @param extensionPaths - Array to store found extension paths.
 * @returns An array of extension paths.
 */
const getExtensionPathsRecursively = (dir: string, depth: number, extensionPaths: string[] = []): string[] => {
  if (depth <= 0) {
    return extensionPaths;
  }

  try {
    const contents = fs.readdirSync(dir, { withFileTypes: true });

    for (const content of contents) {
      const fullPath = path.join(dir, content.name);

      if (content.isDirectory()) {
        extensionPaths = getExtensionPathsRecursively(fullPath, depth - 1, extensionPaths);
      } else if (content.name.endsWith('.vsix')) {
        extensionPaths.push(fullPath);
      }
    }
  } catch (err) {
    console.log(err);
  }

  return extensionPaths;
};

let logChannel: vscode.OutputChannel | undefined;

/**
 * Lazily creates and returns the 'Private Marketplace' output channel.
 * @returns The output channel used for reporting scan failures.
 */
const getLogChannel = (): vscode.OutputChannel => {
  logChannel ??= vscode.window.createOutputChannel('Private Marketplace');
  return logChannel;
};

/**
 * Gets the list of packages (collections of extensions) in a directory.
 * Files that could not be read (e.g. corrupt or invalid .vsix files) are skipped,
 * and each failure is reported via a warning message and the 'Private Marketplace' output channel (and console).
 * @param dir - The directory to search for extensions.
 * @returns A promise resolving to an array of packages.
 */
export const getPackages = async (dirs: string[]): Promise<Package[]> => {
  const packages: Package[] = [];
  const scan = await getExtensions(dirs);

  if (scan.failures.length) {
    const channel = getLogChannel();
    for (const failure of scan.failures) {
      channel.appendLine(`Skipped unreadable extension file: ${failure.path} (${failure.error})`);
    }
    console.warn(
      `pvmp: ${scan.failures.length} extension file(s) could not be read and were skipped (see Private Marketplace output channel)`
    );
    const listed = scan.failures
      .slice(0, 5)
      .map((f) => f.path)
      .join(', ');
    const extra = scan.failures.length > 5 ? ` (and ${scan.failures.length - 5} more)` : '';
    // Not awaited on purpose: the message only resolves when dismissed, and awaiting it
    // here (in the tree view data path) would keep the view loading until the user closes it.
    vscode.window.showWarningMessage(
      `Private Marketplace: ${scan.failures.length} extension file(s) could not be read and were skipped: ${listed}${extra}`
    );
  }

  if (!scan.extensions.length) return [];

  for (const extension of scan.extensions) {
    let packageIndex = packages.findIndex((x) => x.id === extension.id);
    if (packageIndex === -1) {
      const pkg = new Package();
      pkg.id = extension.id;
      pkg.installedVersion = getExtensionInstalledVersion(extension.metadata.identifier);
      packages.push(pkg);
      packageIndex = packages.length - 1;
    }

    packages[packageIndex].addExtension(extension);
  }

  packages.map((x) => x.sort());

  return packages;
};

/**
 * Normalizes a value parsed by xml2js (with `explicitArray: false`) into an array.
 * With that option, a repeated element that appears exactly once is returned as a plain
 * object, while multiple occurrences are returned as an array.
 * @param value - The parsed element value (object, array, or undefined).
 * @returns The value wrapped in an array, or an empty array.
 */
const toArray = <T>(value: T | T[] | undefined): T[] => {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
};

/**
 * An extension file that could not be read during a scan.
 */
interface ExtensionFailure {
  /** The path of the .vsix file that could not be read. */
  path: string;

  /** The reason the file could not be read. */
  error: string;
}

/**
 * Checks whether a file path lies inside (or equals) the given source directory,
 * tolerating source paths with or without a trailing path separator.
 * @param file - The file path to check.
 * @param source - The configured source directory.
 * @returns True if the file is inside the source directory.
 */
const isInsideSource = (file: string, source: string): boolean =>
  file === source || file.startsWith(source.endsWith(path.sep) ? source : source + path.sep);

/**
 * Gets the most specific (longest) configured source directory that a file path lies inside.
 * @param file - The file path to attribute.
 * @param dirs - The configured source directories.
 * @returns The longest matching source directory, or undefined if none match.
 */
const longestMatchingSource = (file: string, dirs: string[]): string | undefined => {
  let best: string | undefined;
  for (const source of dirs) {
    if (isInsideSource(file, source) && (best === undefined || source.length > best.length)) {
      best = source;
    }
  }
  return best;
};

/**
 * Gets the list of extensions in a directory.
 * Each source directory is searched (recursively, max depth 3) for `.vsix` files; the union of
 * all found file paths is parsed once each, and each returned extension's `source` property is the
 * most specific (longest) configured source directory the file lies inside, so a nested source
 * shadows an enclosing one (files not under any nested source keep the outer source).
 * @param dir - The directories to search for extensions.
 * @returns A promise resolving to the readable extensions and the files that could not be read.
 */
const getExtensions = async (dirs: string[]): Promise<{ extensions: Extension[]; failures: ExtensionFailure[] }> => {
  const extensions: Extension[] = [];
  const failures: ExtensionFailure[] = [];
  const parser = new xml2js.Parser({ explicitArray: false });

  const discoveredBy = new Map<string, string>();
  const extensionPaths: string[] = [];
  for (const source of dirs) {
    for (const extensionPath of getExtensionPathsRecursively(source, 3)) {
      if (!discoveredBy.has(extensionPath)) {
        discoveredBy.set(extensionPath, source);
        extensionPaths.push(extensionPath);
      }
    }
  }

  for (const extensionPath of extensionPaths) {
    // Attribute each file to the most specific source that contains it; fall back to the source
    // whose scan discovered the file (should not happen for paths above).
    const source = longestMatchingSource(extensionPath, dirs) ?? discoveredBy.get(extensionPath) ?? '';
    try {
      const zip = new AdmZip(extensionPath);
      const extManifest = (await parser.parseStringPromise(zip.readAsText('extension.vsixmanifest'))) as Manifest;
      const npmManifest = JSON.parse(zip.readAsText('extension/package.json')) as PackageJson;
      const extension = new Extension();

      const PackageManifest = extManifest?.PackageManifest;
      if (!PackageManifest) continue;

      extension.identity.target = PackageManifest.Metadata?.Identity?.$?.TargetPlatform || 'any';
      if (!isCompatibleTarget(extension.identity.target)) continue;

      /* BASE */
      extension.name = PackageManifest.Metadata?.DisplayName;
      extension.id = PackageManifest.Metadata?.Identity?.$?.Id;
      extension.extensionPath = extensionPath;
      extension.source = source;

      const propertiesArray = toArray(PackageManifest.Metadata?.Properties?.Property);

      /* IDENTIFY */
      extension.identity.version = PackageManifest.Metadata?.Identity?.$?.Version;
      extension.identity.preRelease = !!propertiesArray.find(
        (prop) => prop?.$?.Id === 'Microsoft.VisualStudio.Code.PreRelease'
      );
      extension.identity.preview = npmManifest?.preview;
      extension.identity.engine = npmManifest?.engines?.vscode || '*';

      /* METADATA */
      extension.metadata.description = PackageManifest.Metadata?.Description?._;
      extension.metadata.publisher = PackageManifest.Metadata?.Identity?.$?.Publisher;
      extension.metadata.publishedAt = fs.statSync(extensionPath).ctime;
      extension.metadata.identifier = `${extension.metadata.publisher.toLowerCase()}.${extension.id.toLowerCase()}`;
      extension.metadata.language = PackageManifest.Metadata?.Identity?.$?.Language || 'en-US';
      extension.metadata.categories = npmManifest.categories || [];

      /* ASSETS */
      const assetsArray = toArray(PackageManifest.Assets?.Asset);
      const readmePath = assetsArray.find(
        (asset) => asset?.$?.Type === 'Microsoft.VisualStudio.Services.Content.Details'
      )?.$?.Path;
      const changelogPath = assetsArray.find(
        (asset) => asset?.$?.Type === 'Microsoft.VisualStudio.Services.Content.Changelog'
      )?.$?.Path;
      const imagePath = PackageManifest.Metadata?.Icon;

      extension.assets.readme = readmePath ? zip.readAsText(readmePath) : '';
      extension.assets.changelog = changelogPath ? zip.readAsText(changelogPath) : '';
      extension.assets.image = imagePath
        ? `data:image/png;base64,${Buffer.from(zip.readFile(imagePath) as Buffer).toString('base64')}`
        : '';

      /* LINKS */
      extension.links.getStarted = propertiesArray?.find((x) => x?.$?.Id?.endsWith('Links.Getstarted'))?.$?.Value || '';
      extension.links.learn = propertiesArray?.find((x) => x?.$?.Id?.endsWith('Links.Learn'))?.$?.Value || '';
      extension.links.repository = propertiesArray?.find((x) => x?.$?.Id?.endsWith('Links.Repository'))?.$?.Value || '';
      extension.links.support = propertiesArray?.find((x) => x?.$?.Id?.endsWith('Links.Support'))?.$?.Value || '';

      extensions.push(extension);
    } catch (err: unknown) {
      console.error(`Failed to read extension ${extensionPath}`, err);
      failures.push({ path: extensionPath, error: err instanceof Error ? err.message : String(err) });
    }
  }

  return { extensions, failures };
};

/**
 * Checks if the extension target is compatible with the current platform.
 * @param target - The target platform of the extension.
 * @returns True if the target is compatible; otherwise, false.
 */
const isCompatibleTarget = (target: string): boolean => {
  const targetPlatform = `${process.platform}-${process.arch}`;
  if (target === 'any' || targetPlatform.toLowerCase() === target.toLowerCase()) {
    return true;
  }
  return false;
};

/**
 * Gets the installed version of an extension using its identifier.
 * @param identifier - The identifier of the extension.
 * @returns The installed version of the extension.
 */
const getExtensionInstalledVersion = (identifier: string): string => {
  const ext = vscode.extensions.getExtension(identifier);

  // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
  return ext?.packageJSON?.version;
};

/**
 * Installs an extension from a package.
 * @param pkg - The package containing the extension to install.
 * @param ctx - The VSCode extension context.
 * @param target - Optional specific version (e.g. from a source-scoped row); defaults to the package's selected extension.
 * @returns A promise resolving to the installed version of the extension.
 */
export const installExtension = async (
  pkg: Package,
  ctx: vscode.ExtensionContext,
  target?: Extension
): Promise<string> => {
  const ext = target ?? pkg.extension;
  const downloadDir = downloadDirectoryExists(ctx);
  const copiedExtensionPath = path.join(downloadDir, path.basename(ext.extensionPath));

  if (!fs.existsSync(ext.extensionPath)) {
    await vscode.window.showErrorMessage(
      `Failed to install ${ext.id}:v${ext.identity.version} visx file doesn't exist`
    );
    return '';
  }

  // Copy extension to the download directory
  fs.copyFileSync(ext.extensionPath, copiedExtensionPath);

  try {
    // Install the extension
    await vscode.commands.executeCommand(CONSTANTS.vsCmdInstall, vscode.Uri.file(copiedExtensionPath));

    // Cleanup
    fs.rmSync(copiedExtensionPath);

    vscode.window.showInformationMessage(`Successfully installed ${ext.id}:v${ext.identity.version}`);
    return ext.identity.version;
  } catch (err: unknown) {
    console.error(err);
    await vscode.window.showErrorMessage(
      `Failed to install ${ext.id}:v${ext.identity.version} with error ${String(err)}`
    );
  }

  return '';
};

/**
 * Batch updates a list of VS Code extensions.
 *
 * @param {Package[]} pkgs - The list of packages to update.
 * @param {vscode.ExtensionContext} ctx - The VS Code extension context.
 * @returns {Promise<void>} A promise that resolves once the batch update is complete.
 */
export const batchUpdateExtensions = async (pkgs: Package[], ctx: vscode.ExtensionContext): Promise<void> => {
  const downloadDir = downloadDirectoryExists(ctx);
  const failedIds = ((await vscode.workspace.getConfiguration('')?.get(CONSTANTS.propFailedUpdates)) as string[]) || [];
  let updated = 0;

  for (const pkg of pkgs) {
    if (failedIds.includes(pkg.extension.id + pkg.extension.identity.version)) continue;
    pkg.selectedIndex = 0; //latest version
    const copiedExtensionPath = path.join(downloadDir, path.basename(pkg.extension.extensionPath));
    fs.copyFileSync(pkg.extension.extensionPath, copiedExtensionPath);

    try {
      console.log(copiedExtensionPath);
      // Install the extension
      await vscode.commands.executeCommand(CONSTANTS.vsCmdInstall, vscode.Uri.file(copiedExtensionPath));
      // Cleanup
      fs.rmSync(copiedExtensionPath);
      updated++;
    } catch (err: unknown) {
      console.error(err);
      await vscode.window.showErrorMessage(
        `Failed to install ${pkg.extension.id}:v${pkg.extension.identity.version} with error ${String(err)}`
      );
      failedIds.push(pkg.extension.id + pkg.extension.identity.version);
    }
  }

  if (failedIds.length)
    await vscode.workspace
      .getConfiguration('')
      ?.update(CONSTANTS.propFailedUpdates, failedIds, vscode.ConfigurationTarget.Global);
  if (updated) {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }
};

/**
 * Uninstalls an extension.
 * @param pkg - The package containing the extension to uninstall.
 * @returns A promise resolving to true if uninstallation is successful; otherwise, false.
 */
export const uninstallExtension = async (pkg: Package): Promise<boolean> => {
  try {
    // Uninstall the extension
    await vscode.commands.executeCommand(CONSTANTS.vsCmdUninstall, pkg.extension.metadata.identifier);

    vscode.window.showInformationMessage(`Successfully uninstalled ${pkg.extension.id}:v${pkg.installedVersion}`);
    return true;
  } catch (err) {
    await vscode.window.showErrorMessage(
      `Failed to uninstall ${pkg.extension.id}:v${pkg.installedVersion} with error ${String(err)}`
    );
  }
  return false;
};

/**
 * Checks if the download directory exists and creates it if necessary.
 * @param ctx - The VSCode extension context.
 * @returns The path to the download directory.
 */
const downloadDirectoryExists = (ctx: vscode.ExtensionContext): string => {
  const downloadDir = vscode.Uri.joinPath(ctx.globalStorageUri, 'temp');

  if (!fs.existsSync(downloadDir.fsPath)) {
    fs.mkdirSync(downloadDir.fsPath, { recursive: true });
  }

  return downloadDir.fsPath;
};

/**
 * Resolves VSCode variables like ${workspaceFolder} in a given path.
 * @param inputPath The path that may contain VSCode variables.
 * @returns The path with VSCode variables resolved to actual values.
 */
const resolveVariables = (inputPath: string): string => {
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';

  const replacements: { [key: string]: string } = {
    '${workspaceFolder}': workspaceFolder,
  };

  return inputPath.replace(/\$\{[^}]+\}/g, (match) => replacements[match] || match);
};

/**
 * Gets the extension sources configured in VSCode settings.
 * @returns an array of extension source paths.
 */
export const getExtensionSources = (): string[] => {
  const paths = vscode.workspace.getConfiguration('').get<string[]>(CONSTANTS.propSource) || [];
  return paths.map(resolveVariables);
};

export const getWebviewOptions = (extensionUri: vscode.Uri): vscode.WebviewOptions => {
  return {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media'), vscode.Uri.joinPath(extensionUri, 'out')],
  };
};
