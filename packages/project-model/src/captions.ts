import { TICKS_PER_SECOND, msToTicks, type Ticks } from '@momotombo/timing';
import { newId } from './factory';
import { layoutSegments, type SegmentPlacement } from './mapping';
import { textLayer, type TextLayer } from './text';
import type { CaptionLine, Captions, CaptionWord, ID, Project, Recording, SourceKind, MediaSource, Variant } from './types';

/** A silence this long starts a new line. */
const PAUSE = msToTicks(600);
/** A line stays this long after its last word, unless the next one starts. */
const LINGER = msToTicks(400);
/** Longer than any spoken word: what is beyond it is silence the transcriber counted in. */
const LONGEST_WORD = msToTicks(1500);
const ENDS_SENTENCE = /[.!?…]["'»”)]*$/;

/** The track where somebody speaks: the microphone, or the sound of a video file. The computer's own sound is not a voice. */
export function voiceTrack(rec: Recording): { kind: Extract<SourceKind, 'mic' | 'system'>; source: MediaSource; offset: Ticks } | null {
  const kind = rec.sources.mic ? 'mic' : rec.capture.backend === 'import' && rec.sources.system ? 'system' : null;
  const source = kind && rec.sources[kind];
  return source ? { kind, source, offset: source.startOffset + (rec.syncOffsets[kind] ?? 0) } : null;
}

/** Groups what one recording says into lines. */
export function captionLines(recordingId: ID, words: readonly CaptionWord[], wordsPerLine: number): CaptionLine[] {
  const lines: CaptionLine[] = [];
  let line: CaptionWord[] = [];
  for (const raw of [...words].sort((a, b) => a.start - b.start)) {
    const text = raw.text.trim();
    if (!text) continue;
    const word = { text, start: raw.start, end: Math.max(raw.start + 1, Math.min(raw.end, raw.start + LONGEST_WORD)) };
    const last = line.at(-1);
    if (!last || line.length >= wordsPerLine || word.start - last.end > PAUSE || ENDS_SENTENCE.test(last.text)) {
      line = [];
      lines.push({ id: newId('cap'), recordingId, words: line });
    }
    line.push(word);
  }
  return lines;
}

/** The look new captions start with: large and clear of the buttons of the social apps on upright videos. */
export function captionLook(variant: Pick<Variant, 'width' | 'height'>): Pick<Captions, 'look' | 'highlight' | 'wordsPerLine'> {
  const upright = variant.height > variant.width;
  return {
    look: {
      position: { x: 0.5, y: upright ? 0.72 : 0.92 },
      anchor: 'bottom',
      align: 'center',
      fontSize: upright ? 0.08 : 0.055,
      fontWeight: 800,
      color: '#FFFFFF',
      maxWidth: 0.84,
      stroke: { color: '#000000', width: 0.06 },
      shadow: { color: '#000000', opacity: 0.45, blur: 0.25, offsetY: 0.05 },
    },
    highlight: '#FFD44D',
    wordsPerLine: upright ? 3 : 7,
  };
}

/** Same words, grouped again; corrections stay. */
export function regroupCaptions(captions: Captions, wordsPerLine: number): Captions {
  const byRecording = new Map<ID, CaptionWord[]>();
  for (const l of captions.lines) byRecording.set(l.recordingId, [...(byRecording.get(l.recordingId) ?? []), ...l.words]);
  return { ...captions, wordsPerLine, lines: [...byRecording].flatMap(([id, words]) => captionLines(id, words, wordsPerLine)) };
}

/** Writes over a line. With the same number of words each keeps its time; otherwise they share the time of the line. */
export function rewriteLine(line: CaptionLine, text: string): CaptionLine | null {
  const texts = text.split(/\s+/).filter(Boolean);
  if (texts.length === 0) return null;
  if (texts.length === line.words.length) return { ...line, words: line.words.map((w, i) => ({ ...w, text: texts[i]! })) };
  const start = line.words[0]!.start;
  const length = line.words.at(-1)!.end - start;
  const total = texts.reduce((n, w) => n + w.length + 1, 0);
  let said = 0;
  const words = texts.map((w) => {
    const from = said;
    said += w.length + 1;
    const at = start + Math.round((length * from) / total);
    return { text: w, start: at, end: Math.max(at + 1, start + Math.round((length * said) / total)) };
  });
  return { ...line, words };
}

export const lineText = (line: CaptionLine) => line.words.map((w) => w.text).join(' ');

/** When a line is on screen, in its recording. */
export function lineRange(lines: readonly CaptionLine[], line: CaptionLine): { start: Ticks; end: Ticks } {
  const start = line.words[0]!.start;
  let end = line.words.at(-1)!.end + LINGER;
  for (const other of lines) {
    const from = other.words[0]!.start;
    if (other !== line && other.recordingId === line.recordingId && from > start) end = Math.min(end, from);
  }
  return { start, end: Math.max(end, start + 1) };
}

/** The words of a line that were not cut out; a word goes with its middle. */
function keptWords(line: CaptionLine, placements: readonly SegmentPlacement[]): CaptionWord[] {
  return line.words.filter((w) => {
    const middle = (w.start + w.end) / 2;
    return placements.some(({ segment: s }) => s.recordingId === line.recordingId && middle >= s.sourceStart && middle < s.sourceEnd);
  });
}

/** The caption at source time `s` of a recording, with the word being said marked. */
export function captionLayer(
  project: Project,
  recordingId: ID,
  s: Ticks,
  width: number,
  height: number,
  placements = layoutSegments(project),
): TextLayer | null {
  const captions = project.captions;
  if (!captions) return null;
  let current: CaptionLine | null = null;
  for (const l of captions.lines) {
    const start = l.words[0]!.start;
    if (l.recordingId === recordingId && start <= s && (!current || start > current.words[0]!.start)) current = l;
  }
  if (!current || s >= current.words.at(-1)!.end + LINGER) return null;
  const words = keptWords(current, placements);
  if (words.length === 0) return null;
  let at = 0;
  let mark: TextLayer['highlight'] = null;
  for (const w of words) {
    if (captions.highlight && (!mark || w.start <= s)) mark = { start: at, end: at + w.text.length, color: captions.highlight };
    at += w.text.length + 1;
  }
  const text = words.map((w) => w.text).join(' ');
  return { ...textLayer({ ...captions.look, id: current.id, text }, width, height), highlight: mark };
}

/** Words with times in seconds of a sound file, as recording times. */
export const heardWords = (words: readonly { text: string; start: number; end: number }[], offset: Ticks): CaptionWord[] =>
  words.map((w) => ({ text: w.text, start: Math.round(w.start * TICKS_PER_SECOND) + offset, end: Math.round(w.end * TICKS_PER_SECOND) + offset }));
