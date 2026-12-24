import { existsSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { addRecording, createProject, layoutSegments, newMusic, parseProject, sequenceDuration, setMusic, type Project } from '@momotombo/project-model';
import type { ImportedVideo } from '@momotombo/protocol';
import { secondsToTicks, ticksToSeconds } from '@momotombo/timing';
import { importedRecording, type VideoInfo } from '../shared/imported-recording';
import { repositoryHelperPath, type HelperName } from '../main/helper-folders';
import type { HelperPath } from '../main/import-audio';
import { copyMusicInto, importMusicMime } from '../main/import-music';
import { copyVideoInto, importVideoMime, withImportedSound } from '../main/import-video';
import { makeProjectDir, readProjectText, validatedProjectText, writeNewProjectText, writeProjectTextIfUnchanged } from '../main/project-file';
import { ToolError, type Run } from './analyze';
import { OpError, describeMusic } from './ops';

const NAME_MAX = 200;
const MIN_SECONDS = 0.05;
const SCAN_TIMEOUT_SECONDS = 10 * 60;
const PLAYABLE_CODECS = ['h264', 'hevc', 'vp8', 'vp9', 'av1'];

interface ProbedStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  avg_frame_rate?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number }[];
}

export interface ProbedVideo extends VideoInfo {
  codec: string;
}

function ratio(text: string | undefined, separator: string): number | null {
  const [n, d] = String(text ?? '')
    .split(separator)
    .map(Number);
  return n && d ? n / d : null;
}

/** The size the app shows: the browser stretches the side its pixel shape makes longer, then turns the picture. */
export function displaySize(stream: ProbedStream): { width: number; height: number } {
  const pixel = ratio(stream.sample_aspect_ratio, ':') ?? 1;
  const width = Math.round(pixel > 1 ? stream.width! * pixel : stream.width!);
  const height = Math.round(pixel < 1 ? stream.height! / pixel : stream.height!);
  const rotation = stream.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0;
  return Math.abs(Math.round(rotation / 90)) % 2 === 1 ? { width: height, height: width } : { width, height };
}

/** Browser recordings (WebM) often carry no length; the end of the last frame is it. */
async function scanDuration(file: string, run: Run): Promise<number> {
  const packets = await run(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,duration_time', '-of', 'csv=p=0', file],
    SCAN_TIMEOUT_SECONDS,
  );
  let end = 0;
  for (const line of packets.split('\n')) {
    const [pts, length] = line.split(',').map(Number);
    if (Number.isFinite(pts)) end = Math.max(end, pts! + (Number.isFinite(length) ? length! : 0));
  }
  return end;
}

export async function probeVideoFile(file: string, run: Run): Promise<ProbedVideo> {
  let probed: { streams?: ProbedStream[]; format?: { duration?: string } };
  try {
    probed = JSON.parse(await run('ffprobe', ['-v', 'error', '-of', 'json', '-show_streams', '-show_format', file])) as typeof probed;
  } catch (e) {
    if (e instanceof ToolError) throw new OpError(`${file} cannot be read as a video (${e.message}).`);
    throw e;
  }
  const streams = probed.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video?.width || !video.height) throw new OpError(`${file} has no video picture.`);
  const codec = video.codec_name ?? 'unknown';
  if (!PLAYABLE_CODECS.includes(codec))
    throw new OpError(`The app cannot play ${codec} video. Convert it to H.264 first: ffmpeg -i <video> -c:v libx264 -pix_fmt yuv420p -c:a aac <new.mp4>`);
  const stated = Number(probed.format?.duration);
  const duration = stated > 0 ? stated : await scanDuration(file, run);
  if (!(duration > MIN_SECONDS)) throw new OpError(`${file} is empty or too short to add.`);
  const fps = ratio(video.avg_frame_rate, '/');
  return {
    ...displaySize(video),
    duration,
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    ...(fps ? { fps: Math.round(fps * 1000) / 1000 } : {}),
    codec,
  };
}

/** The app's helpers, seen from the command line: next to the packaged app folder, or in the repository. */
export function cliHelperPath(appDir: string): HelperPath {
  return (name: HelperName) => {
    const packaged = join(dirname(appDir), 'bin', name);
    return existsSync(packaged) ? packaged : repositoryHelperPath(appDir, name);
  };
}

function importWarnings(imp: ImportedVideo, video: ProbedVideo): string[] {
  const warnings: string[] = [];
  if (video.codec === 'hevc' && process.platform !== 'darwin')
    warnings.push('HEVC plays only where the operating system decodes it; check a frame of the export.');
  if (imp.audioIssue)
    warnings.push(
      imp.audioIssue.reason === 'helper-missing'
        ? "The app's audio helper is missing, so the sound could not be checked: the video was added without sound."
        : `The sound (${imp.audioIssue.codec}) could not be converted: the video was added without sound.`,
    );
  return warnings;
}

export interface ImportRequest {
  /** Absolute path of the video. */
  video: string;
  root: string;
  /** The project to add it to; without one, a new project is made. */
  into?: { dir: string };
  /** Name of the new project; the file's name by default. */
  name?: string;
}

const seconds = (project: Project) => Math.round(ticksToSeconds(sequenceDuration(project)) * 1000) / 1000;

export async function importVideo(request: ImportRequest, run: Run, helperPath: HelperPath) {
  const { video: file, into } = request;
  if (!importVideoMime(file)) throw new OpError(`${file}: this file type is not supported; use MP4, MOV, M4V or WebM.`);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new OpError(`No video file at ${file}.`);
  const video = await probeVideoFile(file, run);

  const name = (request.name ?? basename(file, extname(file))).trim().slice(0, NAME_MAX) || 'Video';
  const created = into ? null : createProject(name);
  const dir = into?.dir ?? (await makeProjectDir(request.root, created!));
  let copied: ImportedVideo | null = null;
  try {
    copied = await copyVideoInto(dir, file);
    const imp = await withImportedSound(dir, copied, helperPath);
    // Read after the copy, which can take a while: the editor may have saved meanwhile.
    const before = into ? await readProjectText(dir) : null;
    const project = before === null ? created! : parseProject(JSON.parse(before));
    const edited = addRecording(project, importedRecording(imp, video));
    const text = validatedProjectText(edited);
    if (before === null) await writeNewProjectText(dir, text);
    else await writeProjectTextIfUnchanged(dir, before, text);
    const placed = layoutSegments(edited).at(-1)!;
    return {
      id: edited.id,
      name: edited.name,
      dir,
      created: !into,
      recordingId: imp.recordingId,
      segmentId: placed.segment.id,
      placed: { start: seconds(project), end: seconds(edited) },
      durationSeconds: { before: seconds(project), after: seconds(edited) },
      video: {
        width: video.width,
        height: video.height,
        fps: video.fps ?? null,
        codec: video.codec,
        durationSeconds: Math.round(video.duration * 1000) / 1000,
      },
      sound: edited.recordings[imp.recordingId]!.sources.system ? 'system' : null,
      warnings: importWarnings(imp, video),
    };
  } catch (e) {
    const leftover = into ? copied && join(dir, 'media', copied.recordingId) : dir;
    if (leftover) await rm(leftover, { recursive: true, force: true });
    throw e;
  }
}

/** Puts a song under the project's timeline, in place of the one there was. */
export async function addMusic({ song, dir }: { song: string; dir: string }, run: Run, helperPath: HelperPath) {
  if (!importMusicMime(song)) throw new OpError(`${song}: this file type is not supported; use MP3, M4A, WAV, FLAC or OGG.`);
  const info = await stat(song).catch(() => null);
  if (!info?.isFile()) throw new OpError(`No audio file at ${song}.`);
  const copied = await copyMusicInto(dir, song, helperPath);
  if (!copied) throw new OpError(`The sound of ${song} could not be converted; convert it first: ffmpeg -i <song> <new.wav>`);
  try {
    const { id: _id, ...source } = copied;
    const duration = await probeSoundFile(join(dir, source.file), song, run);
    const before = await readProjectText(dir);
    const edited = setMusic(parseProject(JSON.parse(before)), newMusic({ ...source, duration: secondsToTicks(duration) }));
    await writeProjectTextIfUnchanged(dir, before, validatedProjectText(edited));
    return { id: edited.id, name: edited.name, dir, timelineSeconds: seconds(edited), music: describeMusic(edited.music) };
  } catch (e) {
    await rm(join(dir, 'media', copied.id), { recursive: true, force: true });
    throw e;
  }
}

async function probeSoundFile(file: string, song: string, run: Run): Promise<number> {
  let probed: { streams?: ProbedStream[]; format?: { duration?: string } };
  try {
    probed = JSON.parse(await run('ffprobe', ['-v', 'error', '-of', 'json', '-show_streams', '-show_format', file])) as typeof probed;
  } catch (e) {
    if (e instanceof ToolError) throw new OpError(`${song} cannot be read as audio (${e.message}).`);
    throw e;
  }
  if (!probed.streams?.some((s) => s.codec_type === 'audio')) throw new OpError(`${song} has no sound.`);
  const duration = Number(probed.format?.duration);
  if (!(duration > MIN_SECONDS)) throw new OpError(`${song} is empty or too short to add.`);
  return duration;
}
