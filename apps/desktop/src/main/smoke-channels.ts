import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { newId, type Recording } from '@momotombo/project-model';
import type { CpuSample, PickedFile } from '@momotombo/protocol';
import type { TestSuite } from '../shared/test-suite';
import { displayFolder } from './export-writer';
import { exists } from './fsutil';
import type { ProjectStore } from './projects';
import { setLastExportFolder } from './settings';

interface SmokeHost {
  suite: TestSuite;
  store: ProjectStore;
  window: () => BrowserWindow | null;
  /** Throws when the window that sent the message may not use the channel. */
  authorize: (e: IpcMainInvokeEvent, channel: string) => void;
  /** Stands in for a file dialog: the one-time token the renderer gets for a picked file. */
  pickToken: (path: string) => Promise<PickedFile>;
  /** --smoke-report <file>: also writes the report there. */
  reportFile: string | null;
}

/**
 * Everything the in-app test suites (shared/test-suite.ts) need from the main process: the smoke:*
 * channels, the end of the run (the suite's report, or a timeout) and the folder that stands in for
 * the save dialog. Call it only in a test run (temporary projects folder): the channels read and
 * write files, and the app exits when the run ends.
 */
export function registerSmokeChannels({ suite, store, window, authorize, pickToken, reportFile }: SmokeHost): { chosenFolder: () => Promise<string> } {
  const handle = <P>(channel: string, fn: (e: IpcMainInvokeEvent, payload: P) => unknown): void => {
    ipcMain.handle(channel, (e, payload: P) => {
      authorize(e, channel);
      return fn(e, payload);
    });
  };
  /** This run's own stand-in for a folder picked in the save dialog. */
  let chosenRoot: string | null = null;
  const shotsDir = process.env.MOMOTOMBO_SHOTS_DIR ?? join(store.root, 'shots');
  // Exported files are checked with the operating system's own decoders (tests/media-check:
  // AVFoundation on macOS, Media Foundation on Windows), not Chromium's. The probe is outside the
  // package; run-suite.mjs passes its path (MOMOTOMBO_MEDIA_CHECK). Paths are limited to the test's
  // temporary folders.
  const testPath = (p: { projectId?: string; path: string }): string => {
    const full = p.projectId ? store.resolve(p.projectId, p.path) : resolve(p.path);
    const roots = [store.root, ...(chosenRoot ? [chosenRoot] : [])];
    // relative(), not a '/' prefix: Windows paths use backslashes.
    const inside = (r: string) => {
      const rel = relative(r, full);
      return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
    };
    if (!roots.some(inside)) throw new Error('test path outside the test folders');
    return full;
  };
  handle('smoke:avCheck', async (_e, p: { projectId?: string; path: string; require?: string; duration?: number }) => {
    const probe = process.env.MOMOTOMBO_MEDIA_CHECK ?? resolve(app.getAppPath(), '..', '..', 'tests', 'media-check', 'av-check.mjs');
    if (!(await exists(probe))) return { ok: false, skipped: true, problems: ['system probe not found (MOMOTOMBO_MEDIA_CHECK)'] };
    const mod = (await import(pathToFileURL(probe).href)) as {
      avCheck: (file: string, o: { require?: string; duration?: number }) => unknown;
    };
    return mod.avCheck(testPath(p), { require: p.require ?? 'h264-aac', duration: p.duration });
  });
  handle('smoke:listDir', async (_e, p: { path: string }) => readdir(testPath(p)).catch(() => []));
  handle('smoke:writeFile', async (_e, p: { projectId: string; path: string; data: Uint8Array }) => {
    const file = store.resolve(p.projectId, p.path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, p.data);
  });
  // Stands in for the file dialog: a file already inside the (temporary) project folder.
  handle('smoke:pickFile', (_e, p: { projectId: string; path: string }) => pickToken(store.resolve(p.projectId, p.path)));
  handle('smoke:appendRecording', (_e, p: { projectId: string; recording: never }) => store.appendRecording(p.projectId, p.recording));
  // An H.264 + AAC video with flashes and tones at known times (tests/real-capture/make-fixture.swift,
  // fixture-av.mp4), copied into the temporary project: MOMOTOMBO_SMOKE_AAC_FIXTURE=<file>.
  handle('smoke:aacFixture', async (_e, p: { projectId: string }) => {
    const src = process.env.MOMOTOMBO_SMOKE_AAC_FIXTURE;
    if (!src) return null;
    const rel = 'incoming/phone.mp4';
    const dest = store.resolve(p.projectId, rel);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(src, dest);
    return rel;
  });
  // A real recording (native helper: tests/real-capture; browser path: tests/real-capture-web), copied
  // into the temporary project: MOMOTOMBO_REAL_RECORDING_DIR holds its files and recording.json.
  handle('smoke:realRecording', async (_e, p: { projectId: string } | RealCaptureOp) => {
    if ('op' in p) return realCaptureOp(p);
    const dir = process.env.MOMOTOMBO_REAL_RECORDING_DIR;
    if (!dir) return null;
    const meta = JSON.parse(await readFile(join(dir, 'recording.json'), 'utf8')) as Omit<Recording, 'id' | 'createdAt' | 'duration' | 'syncOffsets'> & {
      durationTicks: number;
    };
    const recordingId = newId('rec');
    const media = await store.mediaDir(p.projectId, recordingId);
    const moved = (file: string) => `media/${recordingId}/${basename(file)}`;
    const sources: Recording['sources'] = {};
    for (const [kind, src] of Object.entries(meta.sources)) {
      if (!src) continue;
      await copyFile(join(dir, basename(src.file)), join(media, basename(src.file)));
      sources[kind as keyof Recording['sources']] = { ...src, file: moved(src.file) };
    }
    if (meta.cursorFile) await copyFile(join(dir, basename(meta.cursorFile)), join(media, basename(meta.cursorFile)));
    const recording: Recording = {
      id: recordingId,
      createdAt: new Date().toISOString(),
      duration: meta.durationTicks,
      sources,
      cursorFile: meta.cursorFile ? moved(meta.cursorFile) : undefined,
      capture: { ...meta.capture, platform: `${process.platform}-${process.arch}` },
      syncOffsets: {},
      markers: meta.markers,
    };
    await store.appendRecording(p.projectId, recording);
    return { recordingId, duration: meta.durationTicks };
  });
  // Real screen recording inside a test run (CI on Windows: tests/real-capture-web/windows-clicks.ps1).
  // MOMOTOMBO_TEST_REAL_CAPTURE=1 asks the interface test to record the screen for a few seconds;
  // MOMOTOMBO_TEST_SIGNAL_DIR is a folder shared with the outside click driver: the test leaves
  // small marker files there ("recording", "stopped") and reads the driver's click log back.
  // These go through smoke:realRecording (op), the preload's existing channel for real recordings.
  const signalDir = process.env.MOMOTOMBO_TEST_SIGNAL_DIR ?? null;
  const signalName = (n: unknown): string => {
    if (typeof n !== 'string' || !/^[a-z0-9-]{1,40}(\.json)?$/.test(n)) throw new Error('bad signal name');
    return n;
  };
  type RealCaptureOp =
    | { op: 'env' }
    | { op: 'videoSamples'; projectId: string }
    | { op: 'signal' | 'readSignal'; name: string }
    | { op: 'keep'; projectId: string; path: string; as: string }
    | { op: 'readExport'; path: string };
  const realCaptureOp = async (p: RealCaptureOp): Promise<unknown> => {
    // MOMOTOMBO_UITEST_ONLY=export: the interface test runs only the export steps (CI's extra runs).
    // MOMOTOMBO_SMOKE_ONLY=frames: the smoke test runs only the frame reading check.
    // MOMOTOMBO_TEST_EXPECT_ROUTE: the export route this machine must pick (webcodecs | mf | webm-fallback).
    if (p.op === 'env') {
      return {
        realCapture: process.env.MOMOTOMBO_TEST_REAL_CAPTURE === '1',
        signals: !!signalDir,
        only: process.env.MOMOTOMBO_UITEST_ONLY ?? null,
        smokeOnly: process.env.MOMOTOMBO_SMOKE_ONLY ?? null,
        expectRoute: process.env.MOMOTOMBO_TEST_EXPECT_ROUTE ?? null,
      };
    }
    // videoSamples: more files for the frame reading check, copied into the temporary project:
    // MOMOTOMBO_VIDEO_SAMPLES_DIR=<folder>. Files named player-* are the ones only the player can read.
    if (p.op === 'videoSamples') {
      const dir = process.env.MOMOTOMBO_VIDEO_SAMPLES_DIR;
      if (!dir) return [];
      const names = (await readdir(dir)).filter((n) => /\.(mp4|mov|m4v|webm)$/i.test(n)).sort();
      for (const n of names) {
        const dest = store.resolve(p.projectId, `incoming/${n}`);
        await mkdir(dirname(dest), { recursive: true });
        await copyFile(join(dir, n), dest);
      }
      return names;
    }
    if (p.op === 'signal') {
      if (!signalDir) return false;
      await writeFile(join(signalDir, signalName(p.name)), `${Date.now()}\n`);
      return true;
    }
    // readExport: the bytes of an exported file the media protocol does not serve (one written to the
    // folder picked with "Cambiar…", outside the project), so the test can decode a frame of it.
    // Limited to the test's temporary folders, like the other test file access (testPath).
    if (p.op === 'readExport') return new Uint8Array(await readFile(testPath(p)));
    if (p.op === 'readSignal') return signalDir ? readFile(join(signalDir, signalName(p.name)), 'utf8').catch(() => null) : null;
    if (p.op !== 'keep') throw new Error('unknown op');
    // keep: copies a file of a (temporary) project next to the screenshots, for CI artifacts.
    await mkdir(shotsDir, { recursive: true });
    const dest = join(shotsDir, basename(p.as.replace(/[^\w.-]/g, '')));
    await copyFile(store.resolve(p.projectId, p.path), dest);
    return dest;
  };
  // CPU seconds used so far by every process of the app (main, GPU, renderers, utilities).
  handle('smoke:cpu', (): CpuSample => {
    const byType: Record<string, number> = {};
    for (const m of app.getAppMetrics()) byType[m.type] = (byType[m.type] ?? 0) + (m.cpu.cumulativeCPUUsage ?? 0);
    return { atMs: performance.now(), seconds: Object.values(byType).reduce((a, b) => a + b, 0), byType };
  });
  // A picture of the window: a name, or { name, width } to scale it down (README screenshots).
  handle('smoke:shot', async (_e, p: string | { name: string; width?: number }) => {
    const win = window();
    if (!win) return null;
    const name = typeof p === 'string' ? p : p.name;
    const width = typeof p === 'string' ? undefined : p.width;
    let img = await win.webContents.capturePage();
    if (width && img.getSize().width > width) img = img.resize({ width, quality: 'best' });
    await mkdir(shotsDir, { recursive: true });
    const file = join(shotsDir, `${name.replace(/[^a-z0-9-]/gi, '')}.png`);
    await writeFile(file, img.toPNG());
    return { file, width: img.getSize().width, height: img.getSize().height };
  });
  // README pictures (pnpm docshots) made in the renderer, such as the demo GIF: saved next to
  // the window pictures. Fixed extensions and a plain name only.
  handle('smoke:saveShot', async (_e, p: { name: string; ext: 'gif' | 'png'; data: Uint8Array }) => {
    if (p.ext !== 'gif' && p.ext !== 'png') throw new Error('unsupported picture type');
    await mkdir(shotsDir, { recursive: true });
    const file = join(shotsDir, `${p.name.replace(/[^a-z0-9-]/gi, '')}.${p.ext}`);
    await writeFile(file, p.data);
    return { file, bytes: p.data.length };
  });
  // pnpm docshots only: the default export folder becomes "~/Movies/Momotombo" inside the
  // stand-in home folder run-suite.mjs gives the app (HOME = MOMOTOMBO_DOCS_HOME, a temporary
  // folder), so the export window shows a short, neutral place and no real path.
  handle('smoke:docsExportFolder', async () => {
    const home = process.env.MOMOTOMBO_DOCS_HOME;
    if (suite !== 'docs' || !home || homedir() !== home) return null;
    const dir = join(home, 'Movies', 'Momotombo');
    await mkdir(dir, { recursive: true });
    await setLastExportFolder(dir);
    return displayFolder(dir);
  });
  // Smoke test report from the renderer. --smoke-report <file> also writes it to a file, for
  // systems where the app's standard output is hard to read (a Windows GUI executable).
  handle('smoke:report', async (_e, report: unknown) => {
    process.stdout.write(`SMOKE_REPORT ${JSON.stringify(report)}\n`);
    if (reportFile)
      await writeFile(reportFile, `${JSON.stringify(report, null, 1)}\n`).catch((e: Error) =>
        process.stderr.write(`Could not write the smoke report: ${e.message}\n`),
      );
    const ok = typeof report === 'object' && report !== null && (report as { ok?: unknown }).ok === true;
    setTimeout(() => app.exit(ok ? 0 : 1), 100);
  });

  // MOMOTOMBO_TEST_TIMEOUT_MIN: slower machines (a CI runner without a graphics card exports at a few
  // frames per second) get more time; the default fits a desktop.
  const minutes = Number(process.env.MOMOTOMBO_TEST_TIMEOUT_MIN);
  setTimeout(
    () => {
      process.stdout.write('SMOKE_REPORT {"ok":false,"error":"timeout"}\n');
      app.exit(2);
    },
    minutes > 0 ? minutes * 60_000 : suite === 'smoke' ? 240_000 : 420_000,
  );

  return {
    // A folder outside the project, inside the test's temporary folder.
    chosenFolder: async () => {
      chosenRoot ??= await mkdtemp(join(tmpdir(), 'momotombo-smoke-chosen-'));
      const dir = join(chosenRoot, 'Chosen folder');
      await mkdir(dir, { recursive: true });
      return dir;
    },
  };
}
