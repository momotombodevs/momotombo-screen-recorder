import { resolve } from 'node:path';

/** Our command-line helpers and the native/ folder each is built in. */
const FOLDERS = {
  'momotombo-recorder': 'recorder-macos',
  'momotombo-input': 'input-macos',
  'momotombo-audio': 'audio-macos',
  'momotombo-win.exe': 'helper-windows',
} as const;

export type HelperName = keyof typeof FOLDERS;

/** Where the repository builds a helper; `appDir` is apps/desktop. */
export function repositoryHelperPath(appDir: string, name: HelperName): string {
  return resolve(appDir, '..', '..', 'native', FOLDERS[name], 'bin', name);
}
