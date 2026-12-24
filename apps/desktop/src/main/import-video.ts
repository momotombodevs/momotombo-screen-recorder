import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { IMPORT_VIDEO_TYPES, type ImportedVideo } from '@momotombo/protocol';
import { removeQuiet } from './fsutil';
import { extractImportAudio, type HelperPath } from './import-audio';

/** The type of a video that can be added from the computer, by its extension; null for any other file. */
export function importVideoMime(path: string): string | null {
  return IMPORT_VIDEO_TYPES[extname(path).toLowerCase()] ?? null;
}

/**
 * Copies a video from the computer into the project (media/imp_…/), so the project stays
 * self-contained and the original file is never touched.
 */
export async function copyVideoInto(projectDir: string, src: string): Promise<ImportedVideo> {
  const mime = importVideoMime(src);
  if (!mime) throw new Error('Unsupported video type');
  const ext = extname(src);
  const recordingId = `imp_${randomBytes(6).toString('hex')}`;
  const file = `media/${recordingId}/video${ext.toLowerCase()}`;
  const dest = join(projectDir, file);
  await mkdir(dirname(dest), { recursive: true });
  try {
    await copyFile(src, dest);
  } catch (e) {
    await removeQuiet(dirname(dest));
    throw e;
  }
  return { recordingId, file, mime, name: basename(src, ext), bytes: (await stat(dest)).size };
}

/** Adds to a copied video its converted sound, or the problem that left it without sound. */
export async function withImportedSound(projectDir: string, imp: ImportedVideo, helperPath: HelperPath): Promise<ImportedVideo> {
  const sound = await extractImportAudio(join(projectDir, imp.file), imp.file, helperPath).catch(() => null);
  if (!sound) return imp;
  return 'audio' in sound ? { ...imp, audio: sound.audio } : { ...imp, audioIssue: sound.issue };
}
