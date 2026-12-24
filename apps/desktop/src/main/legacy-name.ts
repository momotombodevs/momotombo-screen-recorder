// The app was called "Momotombo" until 0.1.0. The first start under the new name copies its settings
// file, because the userData folder is named after the app. The projects folder keeps its name, so
// projects stay where they are. Nothing is moved or deleted, and nothing happens when the new
// settings file already exists.
import { constants } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const LEGACY_NAME = 'Momotombo';

/** Returns the copied file, or null when there was nothing to copy. */
export async function migrateLegacySettings(userData: string): Promise<{ from: string; to: string } | null> {
  const from = join(dirname(userData), LEGACY_NAME, 'settings.json');
  const to = join(userData, 'settings.json');
  await mkdir(userData, { recursive: true });
  try {
    await copyFile(from, to, constants.COPYFILE_EXCL);
    return { from, to };
  } catch (e) {
    if (['ENOENT', 'EEXIST'].includes((e as NodeJS.ErrnoException).code ?? '')) return null;
    throw e;
  }
}
