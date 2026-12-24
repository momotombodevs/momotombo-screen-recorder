import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, parseProject, serializeProject } from '@momotombo/project-model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolError, ToolsMissingError, type Run } from './analyze';
import { cliHelperPath, displaySize, importVideo, probeVideoFile } from './import';
import { EXIT, run as runCli } from './momotombo-edit';

const PHONE = {
  streams: [
    {
      codec_type: 'video',
      codec_name: 'h264',
      width: 1920,
      height: 1080,
      avg_frame_rate: '60000/1001',
      side_data_list: [{ rotation: -90 }],
    },
    { codec_type: 'audio', codec_name: 'opus' },
  ],
  format: { duration: '12.5' },
};
const answer =
  (probe: unknown): Run =>
  () =>
    Promise.resolve(JSON.stringify(probe));

let home: string;
let root: string;
let video: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'momotombo-import-'));
  root = join(home, 'projects');
  // WebM sound is played as it is, so no result depends on whether the audio helper is built.
  video = join(home, 'Mi reel.webm');
  await mkdir(root);
  await writeFile(video, 'video bytes');
});
afterEach(() => rm(home, { recursive: true, force: true }));

async function cli(args: string[], run: Run = answer(PHONE)) {
  let out = '';
  let err = '';
  const code = await runCli([...args, '--root', root], {
    out: (t) => {
      out += t;
    },
    err: (t) => {
      err += t;
    },
    stdin: async () => '',
    env: {},
    run,
  });
  return { code, err, json: () => JSON.parse(out) };
}

async function savedProject(name: string) {
  const project = createProject(name);
  const dir = join(root, name);
  await mkdir(join(dir, 'media'), { recursive: true });
  await writeFile(join(dir, 'project.json'), serializeProject(project));
  return { project, dir };
}

const readProject = async (dir: string) => parseProject(JSON.parse(await readFile(join(dir, 'project.json'), 'utf8')));

describe('import', () => {
  it('makes a project named after the file, with the picture and its sound', async () => {
    const { code, json } = await cli(['import', video]);
    expect(code).toBe(EXIT.ok);
    const result = json();
    expect(result).toMatchObject({
      name: 'Mi reel',
      created: true,
      placed: { start: 0, end: 12.5 },
      durationSeconds: { before: 0, after: 12.5 },
      video: { width: 1080, height: 1920, codec: 'h264' },
      sound: 'system',
      warnings: [],
    });
    const project = await readProject(result.dir);
    const recording = project.recordings[result.recordingId]!;
    expect(recording.capture).toMatchObject({ backend: 'import', target: { label: 'Mi reel' }, hasClicks: false });
    expect(recording.sources.screen).toMatchObject({ width: 1080, height: 1920, mime: 'video/webm' });
    expect(project.sequence.fps).toEqual({ num: 60, den: 1 });
    expect(await readFile(join(result.dir, recording.sources.screen!.file), 'utf8')).toBe('video bytes');
    expect(await readFile(video, 'utf8')).toBe('video bytes');
    expect((await cli(['list'])).json().projects).toMatchObject([{ id: result.id, name: 'Mi reel' }]);
  });

  it('names the new project with --name', async () => {
    expect((await cli(['import', video, '--name', 'Lanzamiento'])).json().name).toBe('Lanzamiento');
  });

  it('adds the video to the end of a project with --into', async () => {
    const { dir } = await savedProject('Demo');
    await cli(['import', video, '--into', 'demo']);
    const { code, json } = await cli(['import', video, '--into', 'Demo']);
    expect(code).toBe(EXIT.ok);
    expect(json()).toMatchObject({ dir, name: 'Demo', created: false, placed: { start: 12.5, end: 25 } });
    const project = await readProject(dir);
    expect(project.sequence.segments.at(-1)!.id).toBe(json().segmentId);
    expect(Object.keys(project.recordings)).toHaveLength(2);
    expect(await readdir(root)).toEqual(['Demo']);
  });

  it('keeps what the editor saved after the command started', async () => {
    const { dir, project } = await savedProject('Demo');
    const run: Run = async () => {
      await writeFile(join(dir, 'project.json'), serializeProject({ ...project, name: 'Renamed in the editor' }));
      return JSON.stringify(PHONE);
    };
    expect((await cli(['import', video, '--into', 'Demo'], run)).code).toBe(EXIT.ok);
    const saved = await readProject(dir);
    expect(saved.name).toBe('Renamed in the editor');
    expect(saved.sequence.segments).toHaveLength(1);
  });

  it('removes the copied video when the project cannot be written', async () => {
    const { dir } = await savedProject('Demo');
    const run: Run = async () => {
      await writeFile(join(dir, 'project.json'), '{ broken');
      return JSON.stringify(PHONE);
    };
    expect((await cli(['import', video, '--into', 'Demo'], run)).code).not.toBe(EXIT.ok);
    expect(await readdir(join(dir, 'media'))).toEqual([]);
    expect(await readFile(join(dir, 'project.json'), 'utf8')).toBe('{ broken');
  });

  it.each([
    ['a file that is not a video', { streams: [{ codec_type: 'audio', codec_name: 'mp3' }], format: { duration: '3' } }, /has no video picture/],
    [
      'a codec the app cannot play',
      { streams: [{ codec_type: 'video', codec_name: 'prores', width: 10, height: 10 }], format: { duration: '3' } },
      /cannot play prores/,
    ],
  ])('refuses %s and leaves nothing behind', async (_what, probe, message) => {
    const { code, err } = await cli(['import', video], answer(probe));
    expect(code).toBe(EXIT.invalid);
    expect(err).toMatch(message);
    expect(await readdir(root)).toEqual([]);
  });

  it('refuses other file types, missing files and broken files', async () => {
    await writeFile(join(home, 'notes.txt'), 'x');
    expect(await cli(['import', join(home, 'notes.txt')])).toMatchObject({ code: EXIT.invalid, err: expect.stringMatching(/use MP4, MOV, M4V or WebM/) });
    expect(await cli(['import', join(home, 'gone.mp4')])).toMatchObject({ code: EXIT.invalid, err: expect.stringMatching(/No video file at/) });
    const broken: Run = () => Promise.reject(new ToolError('ffprobe', 'failed', 'moov atom not found'));
    expect(await cli(['import', video], broken)).toMatchObject({ code: EXIT.invalid, err: expect.stringMatching(/moov atom not found/) });
  });

  it('explains wrong options and a missing ffprobe', async () => {
    await savedProject('Demo');
    expect((await cli(['import'])).code).toBe(EXIT.usage);
    expect((await cli(['import', video, '--into', 'Demo', '--name', 'x'])).code).toBe(EXIT.usage);
    expect((await cli(['import', video, '--into', 'Nope'])).err).toMatch(/No project with id or name "Nope"/);
    expect((await cli(['import', video], () => Promise.reject(new ToolsMissingError()))).code).toBe(EXIT.toolsMissing);
  });

  it.skipIf(process.platform === 'linux')('says when the sound was left out', async () => {
    const mp4 = join(home, 'phone.mp4');
    await writeFile(mp4, 'x');
    const result = await importVideo({ video: mp4, root }, answer(PHONE), () => join(home, 'no helper'));
    expect(result.sound).toBeNull();
    expect(result.warnings).toEqual([expect.stringMatching(/helper is missing.*without sound/)]);
  });
});

describe('reading a video', () => {
  const stream = { width: 1440, height: 1080 };

  it('gives the size as displayed', () => {
    expect(displaySize(stream)).toEqual({ width: 1440, height: 1080 });
    expect(displaySize({ ...stream, sample_aspect_ratio: '4:3' })).toEqual({ width: 1920, height: 1080 });
    expect(displaySize({ width: 720, height: 576, sample_aspect_ratio: '8:9' })).toEqual({ width: 720, height: 648 });
    expect(displaySize({ ...stream, side_data_list: [{ rotation: 180 }] })).toEqual({ width: 1440, height: 1080 });
    expect(displaySize({ ...stream, side_data_list: [{}, { rotation: 90 }] })).toEqual({ width: 1080, height: 1440 });
  });

  it('skips cover art and measures files without a stated length', async () => {
    const run: Run = async (_tool, args) =>
      args.includes('-show_streams')
        ? JSON.stringify({
            streams: [
              { codec_type: 'video', codec_name: 'mjpeg', width: 5, height: 5, disposition: { attached_pic: 1 } },
              { codec_type: 'video', codec_name: 'vp9', width: 640, height: 360, avg_frame_rate: '0/0' },
            ],
            format: {},
          })
        : '0.000000,0.033000\n1.000000,N/A\n0.967000,0.033000\n';
    expect(await probeVideoFile('/x.webm', run)).toEqual({ width: 640, height: 360, duration: 1, hasAudio: false, codec: 'vp9' });
  });
});

describe('cliHelperPath', () => {
  it('prefers the helper packaged with the app over the one built in the repository', async () => {
    const appDir = join(home, 'Resources', 'app');
    expect(cliHelperPath(appDir)('momotombo-audio')).toMatch(/native.audio-macos.bin.momotombo-audio$/);
    await mkdir(join(home, 'Resources', 'bin'), { recursive: true });
    await writeFile(join(home, 'Resources', 'bin', 'momotombo-audio'), '');
    expect(cliHelperPath(appDir)('momotombo-audio')).toBe(join(home, 'Resources', 'bin', 'momotombo-audio'));
  });
});

describe('music', () => {
  const SONG = { streams: [{ codec_type: 'audio', codec_name: 'mp3' }], format: { duration: '30.5' } };

  it('puts a copy of the song under the project, and setMusic and removeMusic change it', async () => {
    const { dir } = await savedProject('demo');
    const song = join(home, 'Mi tema.mp3');
    await writeFile(song, 'song bytes');
    const added = await cli(['music', 'demo', song], answer(SONG));
    expect(added).toMatchObject({ code: EXIT.ok, err: '' });
    expect(added.json().music).toMatchObject({ name: 'Mi tema', duration: 30.5, start: 0, duck: { enabled: true, amountDb: 12 } });
    const { music } = await readProject(dir);
    expect(await readFile(join(dir, music!.file), 'utf8')).toBe('song bytes');

    const ops = join(home, 'ops.json');
    const apply = async (list: unknown[]) => {
      await writeFile(ops, JSON.stringify(list));
      return cli(['apply', 'demo', ops]);
    };
    expect((await apply([{ op: 'setMusic', gain: 0.3, start: 4, fadeOut: 3, duck: { amountDb: 18 } }])).code).toBe(EXIT.ok);
    expect((await cli(['describe', 'demo'])).json().music).toMatchObject({
      gain: 0.3,
      start: 4,
      fadeIn: 0.5,
      fadeOut: 3,
      duck: { enabled: true, amountDb: 18 },
    });
    expect((await apply([{ op: 'setMusic', start: 31 }])).code).toBe(EXIT.invalid);
    expect((await apply([{ op: 'removeMusic' }])).code).toBe(EXIT.ok);
    expect((await readProject(dir)).music).toBeNull();
    expect((await apply([{ op: 'setMusic', gain: 1 }])).err).toContain('no music');
  });

  it('refuses other files and leaves nothing behind', async () => {
    const { dir } = await savedProject('demo');
    const silent = join(home, 'silent.wav');
    await writeFile(silent, 'x');
    expect((await cli(['music', 'demo', silent], answer({ streams: [], format: {} }))).code).toBe(EXIT.invalid);
    expect((await cli(['music', 'demo', video])).err).toContain('not supported');
    expect(await readdir(join(dir, 'media'))).toEqual([]);
  });
});

describe('captions', () => {
  it('takes words in timeline seconds, corrects, restyles and removes them', async () => {
    const { json } = await cli(['import', video]);
    const { id } = json();
    const apply = async (...list: unknown[]) => {
      const file = join(home, 'ops.json');
      await writeFile(file, JSON.stringify(list));
      return cli(['apply', id, file]);
    };
    const captions = async () => (await cli(['describe', id])).json().captions;
    expect((await apply({ op: 'setCaptions', highlight: null })).err).toContain('no captions');
    const words = [
      { text: 'Hola,', start: 1, end: 1.4 },
      { text: 'mundo.', start: 1.4, end: 2 },
      { text: 'Adiós', start: 3, end: 3.5 },
    ];
    expect((await apply({ op: 'setCaptions', words, look: { fontSize: 0.1 } })).code).toBe(EXIT.ok);
    const made = await captions();
    expect(made).toMatchObject({
      language: 'es',
      look: { fontSize: 0.1 },
      lines: [{ text: 'Hola, mundo.', shown: [{ start: 1, end: 2.4 }] }, { text: 'Adiós' }],
    });
    expect((await apply({ op: 'setCaptionText', id: made.lines[1].id, text: 'Chao' }, { op: 'setCaptions', highlight: null })).code).toBe(EXIT.ok);
    expect(await captions()).toMatchObject({ highlight: null, lines: [{}, { text: 'Chao', shown: [{ start: 3 }] }] });
    expect((await apply({ op: 'setCaptions', words: [{ text: 'tarde', start: 99, end: 100 }] })).code).toBe(EXIT.invalid);
    expect((await apply({ op: 'removeCaptions' })).code).toBe(EXIT.ok);
    expect(await captions()).toBeNull();
  });
});

describe('speed', () => {
  it('plays a section faster and says so', async () => {
    const { id } = (await cli(['import', video])).json();
    const before = (await cli(['describe', id])).json();
    const file = join(home, 'ops.json');
    await writeFile(file, JSON.stringify([{ op: 'setSpeed', id: before.segments[0].id, speed: 2 }]));
    expect((await cli(['apply', id, file])).code).toBe(EXIT.ok);
    const after = (await cli(['describe', id])).json();
    expect(after.segments[0].speed).toBe(2);
    expect(after.durationSeconds).toBeCloseTo(before.durationSeconds / 2, 2);
    await writeFile(file, JSON.stringify([{ op: 'setSpeed', id: before.segments[0].id, speed: 20 }]));
    expect((await cli(['apply', id, file])).code).toBe(EXIT.invalid);
  });
});

describe('transitions', () => {
  it('puts one at every cut, or at the one asked for', async () => {
    const { id } = (await cli(['import', video])).json();
    const file = join(home, 'ops.json');
    const apply = async (...ops: object[]) => {
      await writeFile(file, JSON.stringify(ops));
      return (await cli(['apply', id, file])).code;
    };
    const kinds = async () => (await cli(['describe', id])).json().segments.map((s: { transition?: { kind: string } }) => s.transition?.kind);
    expect(await apply({ op: 'setTransition', kind: 'fade' })).toBe(EXIT.invalid);
    const { durationSeconds } = (await cli(['describe', id])).json();
    expect(await apply({ op: 'split', at: durationSeconds / 2 }, { op: 'setTransition', kind: 'zoom', seconds: 0.4 })).toBe(EXIT.ok);
    expect(await kinds()).toEqual([undefined, 'zoom']);
    const { segments } = (await cli(['describe', id])).json();
    expect(await apply({ op: 'setTransition', id: segments[0].id, kind: 'fade' })).toBe(EXIT.invalid);
    expect(await apply({ op: 'setTransition', id: segments[1].id, kind: 'none' })).toBe(EXIT.ok);
    expect(await kinds()).toEqual([undefined, undefined]);
  });
});

describe('colour', () => {
  it('sets one value of the camera or the recording, and refuses a wrong one', async () => {
    const { id } = (await cli(['import', video])).json();
    const file = join(home, 'ops.json');
    const apply = async (color: object) => {
      await writeFile(file, JSON.stringify([{ op: 'setStyle', patch: { color } }]));
      return (await cli(['apply', id, file])).code;
    };
    expect(await apply({ screen: { exposure: 0.5 } })).toBe(EXIT.ok);
    expect((await cli(['describe', id])).json().style.color).toEqual({ screen: { exposure: 0.5 } });
    expect(await apply({ screen: { exposure: 9 } })).toBe(EXIT.invalid);
    expect(await apply({ screen: { tint: 0.5 } })).toBe(EXIT.invalid);
  });
});
