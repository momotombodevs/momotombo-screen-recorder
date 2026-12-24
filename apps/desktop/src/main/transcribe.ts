// The words of a recording and when they are said. macOS 26 or later recognises them on this
// computer, through the audio helper: momotombo-audio --transcribe <sound.wav> <language>, or "auto"
// for the one that is understood best.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { HeardWord } from '@momotombo/protocol';
import type { HelperPath } from './import-audio';

/** `model`: macOS has to download its model of the language first. */
export type TranscriptIssue = 'unsupported' | 'language' | 'model' | 'failed';
export type Transcript = { words: HeardWord[]; language: string } | { issue: TranscriptIssue; message?: string };

const ISSUES: readonly string[] = ['unsupported', 'language', 'model', 'failed'] satisfies TranscriptIssue[];

export function parseTranscript(stdout: string): Transcript {
  try {
    const a = JSON.parse(stdout.trim().split('\n').pop() ?? '') as { type?: string; words?: unknown; language?: string; issue?: string; message?: string };
    if (a.type === 'transcript' && a.issue && ISSUES.includes(a.issue)) return { issue: a.issue as TranscriptIssue, message: a.message };
    if (a.type === 'transcript' && Array.isArray(a.words) && a.language) return { words: a.words as HeardWord[], language: a.language };
  } catch {
    /* not an answer */
  }
  return { issue: 'failed' };
}

export async function transcribe(wav: string, language: string, helperPath: HelperPath, download = false): Promise<Transcript> {
  if (process.platform !== 'darwin') return { issue: 'unsupported' };
  const helper = helperPath('momotombo-audio');
  if (!existsSync(helper)) return { issue: 'failed', message: 'helper-missing' };
  const args = ['--transcribe', wav, language, ...(download ? ['--download'] : [])];
  return new Promise((done) => {
    execFile(helper, args, { timeout: 60 * 60_000, maxBuffer: 1 << 26 }, (_err, out) => done(parseTranscript(String(out ?? ''))));
  });
}
