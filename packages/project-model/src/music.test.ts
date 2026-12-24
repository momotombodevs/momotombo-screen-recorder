import { describe, expect, it } from 'vitest';
import { secondsToTicks as sec } from '@momotombo/timing';
import { createProject, musicGainAt, musicTimeAt, newMusic, parseProject, serializeProject, setMusic, updateMusic, validateProject } from './index';

const song = { ...newMusic({ file: 'media/mus_1/music.mp3', mime: 'audio/mpeg', name: 'Tema', duration: sec(10) }), start: sec(4) };

describe('music', () => {
  it('starts over at the end of the song', () => {
    expect([0, 5, 6, 17].map((s) => musicTimeAt(song, sec(s)))).toEqual([4, 9, 0, 1].map(sec));
    expect(musicTimeAt(song, sec(5), sec(9))).toBe(0);
  });

  it('fades with the timeline and gives way to the voice', () => {
    const m = { ...song, gain: 1, fadeIn: sec(1), fadeOut: sec(2), duck: { enabled: true, amountDb: 20 } };
    const at = (s: number, voice = 0) => musicGainAt(m, sec(s), sec(20), voice);
    expect([at(0), at(0.5), at(10), at(19), at(20)]).toEqual([0, 0.5, 1, 0.5, 0]);
    expect(at(10, 1)).toBeCloseTo(0.1);
    expect(musicGainAt({ ...m, muted: true }, sec(10), sec(20), 0)).toBe(0);
  });

  it('is kept in the file, and older files open without it', () => {
    const p = setMusic(createProject('p'), song);
    const reopened = parseProject(JSON.parse(serializeProject(p)));
    expect(reopened.music).toEqual(song);
    const { music: _music, ...older } = createProject('p');
    expect(parseProject(older).music).toBeNull();
    const short = { ...p, music: { file: 'media/a.mp3', mime: 'audio/mpeg', name: 'a', duration: sec(3) } };
    expect(parseProject(short).music).toEqual(newMusic(short.music));
  });

  it('refuses settings out of range', () => {
    const p = setMusic(createProject('p'), song);
    for (const patch of [{ gain: 9 }, { start: sec(11) }, { fadeIn: -1 }, { duck: { amountDb: 99 } }])
      expect(() => validateProject(updateMusic(p, patch))).toThrow(/music/);
    expect(updateMusic(createProject('p'), { gain: 1 }).music).toBeNull();
  });
});
