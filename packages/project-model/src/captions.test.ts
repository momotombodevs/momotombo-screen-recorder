import { describe, expect, it } from 'vitest';
import { secondsToTicks as sec } from '@momotombo/timing';
import {
  addRecording,
  captionLayer,
  captionLines,
  captionLook,
  createProject,
  evaluate,
  heardWords,
  lineRange,
  lineText,
  parseProject,
  removeTimelineRange,
  serializeProject,
  setCaptionText,
  setCaptions,
  updateCaptions,
  voiceTrack,
  type Project,
  type Recording,
} from './index';

const rec = (backend: Recording['capture']['backend'], kind: 'mic' | 'system', startOffset = 0): Recording => ({
  id: 'r1',
  createdAt: '2026-01-01T00:00:00.000Z',
  duration: sec(20),
  sources: { [kind]: { kind, file: 'media/r1/voice.webm', mime: 'audio/webm', startOffset, duration: sec(20) } } as Recording['sources'],
  capture: {
    backend,
    platform: 'test',
    target: { kind: 'display', label: 'Pantalla', bounds: { x: 0, y: 0, w: 1440, h: 900 }, scaleFactor: 2 },
    cursorInFrames: false,
    hasClicks: false,
  },
  syncOffsets: {},
  markers: [],
});

/** One word every half second from second 1. */
const say = (text: string) =>
  heardWords(
    text.split(' ').map((w, i) => ({ text: w, start: 1 + i / 2, end: 1.5 + i / 2 })),
    0,
  );

const captioned = (text: string, wordsPerLine = 3): Project =>
  setCaptions(addRecording(createProject('p'), rec('web', 'mic')), {
    ...captionLook({ width: 1080, height: 1920 }),
    wordsPerLine,
    language: 'es',
    lines: captionLines('r1', say(text), wordsPerLine),
  });
const shown = (p: Project, s: number) => {
  const l = captionLayer(p, 'r1', sec(s), 1080, 1920);
  return l && [l.text, l.highlight && l.text.slice(l.highlight.start, l.highlight.end)];
};
const texts = (p: Project) => p.captions!.lines.map(lineText);

describe('captions', () => {
  it('starts a line after enough words, a sentence or a silence', () => {
    expect(texts(captioned('uno dos tres cuatro. cinco seis'))).toEqual(['uno dos tres', 'cuatro.', 'cinco seis']);
    const quiet = captionLines(
      'r1',
      heardWords(
        [
          { text: 'a', start: 0, end: 5 },
          { text: 'b', start: 5, end: 5.4 },
        ],
        0,
      ),
      9,
    );
    expect(quiet.map(lineText)).toEqual(['a', 'b']);
    expect(quiet[0]!.words[0]!.end).toBe(sec(1.5));
  });

  it('marks the word being said and stays until the next line or a moment longer', () => {
    const p = captioned('uno dos tres cuatro');
    expect([0.9, 1, 1.7, 2.4, 2.6, 3.3, 3.5].map((s) => shown(p, s))).toEqual([
      null,
      ['uno dos tres', 'uno'],
      ['uno dos tres', 'dos'],
      ['uno dos tres', 'tres'],
      ['cuatro', 'cuatro'],
      ['cuatro', 'cuatro'],
      null,
    ]);
    const [first] = p.captions!.lines;
    expect(lineRange(p.captions!.lines, first!)).toEqual({ start: sec(1), end: sec(2.5) });
    expect(shown(updateCaptions(p, { highlight: null }), 1.7)).toEqual(['uno dos tres', null]);
  });

  it('leaves out words that were cut, on both sides of the cut', () => {
    const p = removeTimelineRange(captioned('uno eh tres'), sec(1.5), sec(2));
    expect([shown(p, 1.2), shown(p, 2.2)]).toEqual([
      ['uno tres', 'uno'],
      ['uno tres', 'tres'],
    ]);
    expect(evaluate(p, sec(1.6)).texts.map((x) => x.text)).toEqual(['uno tres']);
  });

  it('corrects a line, keeping times when the words match, and removes it without text', () => {
    const p = captioned('uno dos tres cuatro');
    const id = p.captions!.lines[0]!.id;
    const fixed = setCaptionText(p, id, 'Uno dos 3');
    expect(shown(fixed, 1.7)).toEqual(['Uno dos 3', 'dos']);
    const longer = setCaptionText(p, id, 'uno dos y tres').captions!.lines[0]!.words;
    expect([longer.length, longer[0]!.start, longer.at(-1)!.end]).toEqual([4, sec(1), sec(2.5)]);
    expect(texts(setCaptionText(p, id, '  '))).toEqual(['cuatro']);
    expect(texts(updateCaptions(fixed, { wordsPerLine: 2 }))).toEqual(['Uno dos', '3 cuatro']);
  });

  it('listens to the microphone, or to the sound of a video file, where it starts', () => {
    expect(voiceTrack(rec('web', 'mic', sec(2)))).toMatchObject({ kind: 'mic', offset: sec(2) });
    expect(voiceTrack(rec('import', 'system'))?.kind).toBe('system');
    expect(voiceTrack(rec('web', 'system'))).toBeNull();
    expect(heardWords([{ text: 'a', start: 1, end: 2 }], sec(2))).toEqual([{ text: 'a', start: sec(3), end: sec(4) }]);
  });

  it('is kept in the file, refuses broken ones, and older files open without it', () => {
    const p = captioned('uno dos');
    expect(parseProject(JSON.parse(serializeProject(p))).captions).toEqual(p.captions);
    const { captions: _captions, ...older } = createProject('p');
    expect(parseProject(older).captions).toBeNull();
    for (const bad of [
      { lines: [{ id: 'a', recordingId: 'r1', words: [] }] },
      { highlight: 'red' },
      { wordsPerLine: 0 },
      { look: { ...p.captions!.look, fontSize: 9 } },
    ])
      expect(() => parseProject({ ...p, captions: { ...p.captions, ...bad } })).toThrow(/captions/);
  });
});
