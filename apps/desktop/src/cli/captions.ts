import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captionLines, captionLook, activeVariant, heardWords, parseProject, setCaptions, voiceTrack, type CaptionLine } from '@momotombo/project-model';
import type { HelperPath } from '../main/import-audio';
import { readProjectText, validatedProjectText, writeProjectTextIfUnchanged } from '../main/project-file';
import { transcribe } from '../main/transcribe';
import type { Run } from './analyze';
import { OpError, describeCaptions } from './ops';

const CONVERT_TIMEOUT_SECONDS = 10 * 60;

const issueText = (issue: string, language: string) =>
  ({
    unsupported: 'captions need macOS 26 or later; elsewhere give the words yourself with the setCaptions op',
    language: `${language} is not a language macOS can write down`,
    model: `macOS has to download its model of the language (${language}) first; run this again with --download`,
  })[issue] ?? 'the speech could not be written down';

/** Writes down what is said in the project, in place of the captions there were; their look stays. */
export async function addCaptions({ dir, language, download }: { dir: string; language: string; download: boolean }, run: Run, helperPath: HelperPath) {
  const before = await readProjectText(dir);
  const project = parseProject(JSON.parse(before));
  const base = project.captions ?? captionLook(activeVariant(project));
  const used = new Set(project.sequence.segments.map((s) => s.recordingId));
  const lines: CaptionLine[] = [];
  let spoken = language;
  const temp = await mkdtemp(join(tmpdir(), 'momotombo-voice-'));
  try {
    for (const rec of Object.values(project.recordings)) {
      const voice = used.has(rec.id) ? voiceTrack(rec) : null;
      if (!voice || project.audio[voice.kind].muted) continue;
      const wav = join(temp, `${rec.id}.wav`);
      const args = ['-nostdin', '-v', 'error', '-y', '-i', join(dir, voice.source.file), '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav];
      await run('ffmpeg', args, CONVERT_TIMEOUT_SECONDS);
      const heard = await transcribe(wav, spoken, helperPath, download);
      if ('issue' in heard) throw new OpError(`${issueText(heard.issue, language)}${heard.message ? ` (${heard.message})` : ''}.`);
      if (spoken === 'auto' && heard.words.length > 0) spoken = heard.language; // the same one for the rest
      lines.push(...captionLines(rec.id, heardWords(heard.words, voice.offset), base.wordsPerLine));
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  if (lines.length === 0) throw new OpError('no voice can be heard in this project.');
  const edited = setCaptions(project, { ...base, language: spoken, lines });
  await writeProjectTextIfUnchanged(dir, before, validatedProjectText(edited));
  return { id: edited.id, name: edited.name, dir, captions: describeCaptions(edited) };
}
