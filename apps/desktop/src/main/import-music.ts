import { randomBytes } from 'node:crypto';
import { copyFile, mkdir } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { IMPORT_MUSIC_TYPES, type ImportedMusic } from '@momotombo/protocol';
import { removeQuiet } from './fsutil';
import { extractImportAudio, type HelperPath } from './import-audio';

/** The type of a song that can be added from the computer, by its extension; null for any other file. */
export function importMusicMime(path: string): string | null {
  return IMPORT_MUSIC_TYPES[extname(path).toLowerCase()] ?? null;
}

/**
 * Copies a song into the project (media/mus_…/), converted when the app cannot decode it. Null,
 * with nothing left behind, when it had to be converted and could not be.
 */
export async function copyMusicInto(projectDir: string, src: string, helperPath: HelperPath): Promise<ImportedMusic | null> {
  const mime = importMusicMime(src);
  if (!mime) throw new Error('Unsupported audio type');
  const ext = extname(src);
  const id = `mus_${randomBytes(6).toString('hex')}`;
  const file = `media/${id}/music${ext.toLowerCase()}`;
  const dest = join(projectDir, file);
  const music = { id, file, mime, name: basename(src, ext) };
  await mkdir(dirname(dest), { recursive: true });
  try {
    await copyFile(src, dest);
    const sound = await extractImportAudio(dest, file, helperPath);
    if (!sound) return music;
    if ('audio' in sound) {
      await removeQuiet(dest); // the copy; the converted file next to it is the one that plays
      return { ...music, file: sound.audio.file, mime: sound.audio.mime };
    }
  } catch (e) {
    await removeQuiet(dirname(dest));
    throw e;
  }
  await removeQuiet(dirname(dest));
  return null;
}
