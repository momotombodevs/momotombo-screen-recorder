import { join, resolve } from 'node:path';
import { app } from 'electron';

/** Our command-line helpers and the native/ folder each is built in. */
const FOLDERS = {
  'momotombo-recorder': 'recorder-macos',
  'momotombo-input': 'input-macos',
  'momotombo-audio': 'audio-macos',
  'momotombo-win.exe': 'helper-windows',
} as const;

/** Where a helper is: resources/bin in a package, its own bin folder in the repository. It may be missing (not built). */
export function helperPath(name: keyof typeof FOLDERS): string {
  return app.isPackaged ? join(process.resourcesPath, 'bin', name) : resolve(app.getAppPath(), '..', '..', 'native', FOLDERS[name], 'bin', name);
}
