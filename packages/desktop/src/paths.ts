import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Resolves the filesystem path to bundled desktop assets (icons, badges, native helper).
 * Works both during `electron .` development and inside `electron-builder` packaged builds.
 */
export function resolveAssetsDir(): string {
  if (app.isPackaged) {
    const packagedAssets = path.join(process.resourcesPath, 'assets');
    if (fs.existsSync(packagedAssets)) {
      return packagedAssets;
    }
  }
  return path.resolve(__dirname, '..', 'build');
}

export function resolveAssetPath(fileName: string): string {
  return path.join(resolveAssetsDir(), fileName);
}

export function resolveUiPath(fileName: string): string {
  return path.resolve(__dirname, '..', 'ui', fileName);
}
