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
 * @returns A promise resolving to an array of extension paths.
 */
const getExtensionPathsRecursively = async (
  dir: string,
  depth: number,
  extensionPaths: string[] = []
): Promise<string[]> => {
  if (depth <= 0) {
    return extensionPaths;
  }

  try {
    const contents = await fs.promises.readdir(dir, { withFileTypes: true });

    for (const content of contents) {
      const fullPath = path.join(dir, content.name);

      if (content.isDirectory()) {
        await getExtensionPathsRecursively(fullPath, depth - 1, extensionPaths);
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

/** In-memory cache of parsed extensions, keyed by absolute .vsix path (see JSDoc on getExtensions). */
const extensionCache = new Map<string, { mtimeMs: number; size: number; extension: Extension }>();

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
 * The scan only reads each file's manifest and package.json (plus the asset paths);
 * README/CHANGELOG/icon content is extracted on demand via `ensureAssets`.
 * Files that could not be read (e.g. corrupt or invalid .vsix files) are skipped,
 * and each failure is reported via a warning message and the 'Private Marketplace' output channel (and console).
 * @param dirs - The directories to search for extensions.
 * @param onBatchPackages - Optional callback invoked with the cumulative list of packages as the
 * scan progresses (a partial snapshot per extension batch, and the full list on completion;
 * an empty list for an empty scan), enabling progressive consumers.
 * @returns A promise resolving to an array of packages.
 */
export const getPackages = async (
  dirs: string[],
  onBatchPackages?: (packages: Package[]) => void
): Promise<Package[]> => {
  const groupPackages = (extensions: Extension[]): Package[] => {
    const packages: Package[] = [];

    for (const extension of extensions) {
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

    return packages;
  };

  const scan = await getExtensions(
    dirs,
    onBatchPackages ? (extensions) => onBatchPackages(groupPackages(extensions)) : undefined
  );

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

  const packages = groupPackages(scan.extensions);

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
 * Only the manifest and package.json (plus the asset paths) are read during the scan;
 * README/CHANGELOG/icon content is extracted on demand via `ensureAssets`.
 * Parsed extensions are kept in a per-session, in-memory cache keyed by absolute file path; an
 * entry is reused only if both the file's mtime and size match the cached entry, on which case the
 * extension's `source` and `metadata.publishedAt` are re-derived from a fresh `fs.promises.stat`.
 * Files that fail to parse are never cached, and cache entries are pruned when their file no
 * longer appears in the discovered sources. A one-line summary of the scan is appended to the
 * 'Private Marketplace' output channel.
 * @param dirs - The directories to search for extensions.
 * @param onBatch - Optional callback invoked with the cumulative list of extensions as the scan
 * progresses (after every 10 newly read extensions, and once more unconditionally with the full
 * list on completion; an empty list for an empty scan), enabling progressive consumers.
 * @returns A promise resolving to the readable extensions and the files that could not be read.
 */
const getExtensions = async (
  dirs: string[],
  onBatch?: (extensions: Extension[]) => void
): Promise<{ extensions: Extension[]; failures: ExtensionFailure[] }> => {
  const startedAt = Date.now();
  const extensions: Extension[] = [];
  const failures: ExtensionFailure[] = [];
  const parser = new xml2js.Parser({ explicitArray: false });

  const discoveredBy = new Map<string, string>();
  const extensionPaths: string[] = [];
  for (const source of dirs) {
    const found = await getExtensionPathsRecursively(source, 3);
    for (const extensionPath of found) {
      if (!discoveredBy.has(extensionPath)) {
        discoveredBy.set(extensionPath, source);
        extensionPaths.push(extensionPath);
      }
    }
  }

  // Drop cache entries for files that no longer appear in the discovered sources.
  for (const key of extensionCache.keys()) if (!discoveredBy.has(key)) extensionCache.delete(key);

  let cacheHits = 0;
  let parsedFiles = 0;
  let sinceLastBatch = 0;

  for (const extensionPath of extensionPaths) {
    // Attribute each file to the most specific source that contains it; fall back to the source
    // whose scan discovered the file (should not happen for paths above).
    const source = longestMatchingSource(extensionPath, dirs) ?? discoveredBy.get(extensionPath) ?? '';
    try {
      const stat = await fs.promises.stat(extensionPath);
      const cached = extensionCache.get(extensionPath);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        // File is unchanged since the last parse: reuse the cached extension and re-derive the
        // per-scan fields from the fresh stat.
        cacheHits += 1;
        const extension = cached.extension;
        extension.source = source;
        extension.metadata.publishedAt = stat.ctime;
        extensions.push(extension);
        sinceLastBatch += 1;
        if (sinceLastBatch >= 10) {
          sinceLastBatch = 0;
          onBatch?.(extensions.slice());
        }
      } else {
        const zip = new AdmZip(await fs.promises.readFile(extensionPath));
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
        extension.metadata.publishedAt = stat.ctime;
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

        // Store only the asset paths; the contents are extracted on demand via `ensureAssets`.
        extension.assets.readmePath = readmePath ?? '';
        extension.assets.changelogPath = changelogPath ?? '';
        extension.assets.imagePath = imagePath ?? '';

        /* LINKS */
        extension.links.getStarted =
          propertiesArray?.find((x) => x?.$?.Id?.endsWith('Links.Getstarted'))?.$?.Value || '';
        extension.links.learn = propertiesArray?.find((x) => x?.$?.Id?.endsWith('Links.Learn'))?.$?.Value || '';
        extension.links.repository =
          propertiesArray?.find((x) => x?.$?.Id?.endsWith('Links.Repository'))?.$?.Value || '';
        extension.links.support = propertiesArray?.find((x) => x?.$?.Id?.endsWith('Links.Support'))?.$?.Value || '';

        extensions.push(extension);
        sinceLastBatch += 1;
        if (sinceLastBatch >= 10) {
          sinceLastBatch = 0;
          onBatch?.(extensions.slice());
        }
        parsedFiles += 1;
        extensionCache.set(extensionPath, { mtimeMs: stat.mtimeMs, size: stat.size, extension });
      }
    } catch (err: unknown) {
      console.error(`Failed to read extension ${extensionPath}`, err);
      failures.push({ path: extensionPath, error: err instanceof Error ? err.message : String(err) });
    }
    // Yield the event loop once per file so a large scan cannot freeze the extension host / UI.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  onBatch?.(extensions.slice());

  getLogChannel().appendLine(
    `Scan complete: ${extensionPaths.length} file(s), ${cacheHits} cache hit(s), ${parsedFiles} parsed, ${failures.length} failed, ${Date.now() - startedAt} ms`
  );

  return { extensions, failures };
};

/**
 * Extracts the README, changelog, and icon contents of an extension from its `.vsix` file
 * (the scan in `getExtensions` only records the asset paths).
 * Idempotent: once an extension's assets are loaded, further calls are a no-op.
 * If loading fails, the error is logged and the asset contents are left empty; `loaded` is
 * intentionally not set so a later call can re-attempt.
 * @param extension - The extension whose asset contents should be extracted.
 * @returns A promise resolving once the assets are loaded (or were already loaded).
 */
export const ensureAssets = async (extension: Extension): Promise<void> => {
  if (extension.assets.loaded) return;

  const { readmePath, changelogPath, imagePath } = extension.assets;
  if (!readmePath && !changelogPath && !imagePath) {
    extension.assets.loaded = true;
    return;
  }

  try {
    const buffer = await fs.promises.readFile(extension.extensionPath);
    const zip = new AdmZip(buffer);

    extension.assets.readme = readmePath ? zip.readAsText(readmePath) : '';
    extension.assets.changelog = changelogPath ? zip.readAsText(changelogPath) : '';
    const imageData = imagePath ? zip.readFile(imagePath) : undefined;
    extension.assets.image = imageData instanceof Buffer ? `data:image/png;base64,${imageData.toString('base64')}` : '';

    extension.assets.loaded = true;
  } catch (err) {
    console.error(`Failed to load assets for extension ${extension.id}`, err);
  }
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
 * Only packages with an available update are considered. Install failures are
 * remembered in the extension's global state (key `CONSTANTS.stateFailedUpdates`,
 * entries shaped `id@version`) and skipped on later runs; entries for versions
 * that no longer exist in any source are pruned automatically. Clear the list
 * with `pvmp.retryFailedUpdates` to retry.
 *
 * @param {Package[]} pkgs - The full list of packages from the sources.
 * @param {vscode.ExtensionContext} ctx - The VS Code extension context.
 * @returns {Promise<void>} A promise that resolves once the batch update is complete.
 */
export const batchUpdateExtensions = async (pkgs: Package[], ctx: vscode.ExtensionContext): Promise<void> => {
  const downloadDir = downloadDirectoryExists(ctx);
  const updatable = pkgs.filter((pkg) => pkg.isUpdateAvailable());
  let updated = 0;

  // Versions currently present in the sources, used to prune stale failure entries.
  const available = new Set<string>();
  for (const pkg of pkgs) {
    for (const ext of pkg.extensions) {
      available.add(`${pkg.id}@${ext.identity.version}`);
    }
  }
  const remembered = ctx.globalState.get<string[]>(CONSTANTS.stateFailedUpdates) ?? [];
  const failedIds = remembered.filter((key) => available.has(key));

  for (const pkg of updatable) {
    pkg.selectedIndex = 0; //latest version
    const failedKey = `${pkg.id}@${pkg.extension.identity.version}`;
    if (failedIds.includes(failedKey)) continue;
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
      failedIds.push(failedKey);
    }
  }

  if (failedIds.join('\n') !== remembered.join('\n')) {
    await ctx.globalState.update(CONSTANTS.stateFailedUpdates, failedIds);
  }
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
