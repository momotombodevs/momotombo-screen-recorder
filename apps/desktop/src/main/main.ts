import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  Tray,
  type IpcMainInvokeEvent,
  type MessageBoxOptions,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from 'electron';
import type { ZodType } from 'zod';
import {
  CaptureWorker,
  IMPORT_MUSIC_TYPES,
  IMPORT_VIDEO_TYPES,
  Schemas,
  type AppInfo,
  type Channel,
  type CliExportJob,
  type EncoderInfo,
  type ExportTarget,
  type OpenedProject,
  type PickedFile,
  type ThirdPartyInfo,
} from '@momotombo/protocol';
import { APP_NAME, PROJECTS_FOLDER } from '../shared/brand';
import { projectIdFromArgv } from '../shared/open-project';
import { exportRequestPathFromArgv, quitAfterCliJob } from '../shared/export-request';
import { CliExports } from './cli-export';
import { migrateLegacySettings } from './legacy-name';
import { CaptureManager } from './capture/manager';
import { runCodecProbe } from './codec-probe';
import { withImportedSound } from './import-video';
import { exists, removeQuiet } from './fsutil';
import { allows, authorize, roleOf, type WindowRole } from './ipc-guard';
import { MfExports } from './mf-export';
import { displayFolder, ExportTargets, ExportWriter, safeBaseName, uniquePath, writableFolder, writeErrorMessage } from './export-writer';
import { handleMediaProtocol, mediaBase, registerMediaScheme } from './media-protocol';
import { getPermissions, openPermissionSettings, requestPermission } from './permissions';
import { appIcon, circleIcon } from './png';
import { shortcutLabel } from '../shared/shortcut-label';
import { suiteFromArgv } from '../shared/test-suite';
import {
  getLastExportFolder,
  loadSettings,
  onSettingsChanged,
  setLastExportFolder,
  recorderPrefs,
  settingsInfo,
  tm,
  updateRecorderPrefs,
  updateSettings,
} from './settings';
import { ProjectStore } from './projects';
import { helperPath } from './native-helper';
import { transcribe } from './transcribe';
import { RunningExports } from './running-exports';
import { registerSmokeChannels } from './smoke-channels';
import { createCaptureWindow, createMainWindow, hideHud, hudWindow, showHud } from './windows';
import { activateDll, askForTerms, dllFiles, recordAcceptance, startupAction, tellActivationFailed, termsAccepted } from './windows-terms';

// Test suites (shared/test-suite.ts) all run like the smoke test: temporary projects folder,
// synthetic devices, test-only channels. SUITE says which one the renderer runs.
const SUITE = suiteFromArgv(process.argv);
const SMOKE = SUITE !== null;
const argAfter = (flag: string): string | null => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
};
// Distribution check: reports the codecs this build offers, then exits (tools/codec-audit.mjs).
const CODEC_PROBE = argAfter('--codec-probe');
app.setName(APP_NAME);
// Real-use tests (tests/real-capture-web): settings and projects in a throwaway folder, so a test
// run never touches the user's own projects or settings. Unset in normal use.
const TEST_HOME = SMOKE || CODEC_PROBE ? null : (process.env.MOMOTOMBO_TEST_HOME ?? null);
if (TEST_HOME) app.setPath('userData', join(TEST_HOME, 'userData'));
registerMediaScheme();
if (SMOKE) {
  // Synthetic camera/microphone for tests: no real device, no permission prompt. The fake-device
  // switch also replaces the *screen* with Chromium's test pattern, so the real screen recording test
  // (MOMOTOMBO_TEST_REAL_CAPTURE=1, Windows CI) goes without it and records the real display; it then
  // uses whatever microphone the machine has, or none (no camera is asked for in that test).
  if (process.env.MOMOTOMBO_TEST_REAL_CAPTURE !== '1') app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}

if (!SMOKE && !CODEC_PROBE && !app.requestSingleInstanceLock()) app.quit();
// Windows: Microsoft's d3dcompiler_47.dll ships as "d3dcompiler_47.dll.terms-pending" and gets its
// real name only after its terms are accepted (windows-terms.ts), so no process can load the
// shipped copy before. Accepted earlier (an update brought the pending name again): rename it now,
// before the app is ready, and restart once. If that fails the app starts as it is and says so.
const TERMS_ACTION = SMOKE || CODEC_PROBE ? 'none' : startupAction(process.platform, dllFiles(), termsAccepted(app.getPath('userData')));
const TERMS_PENDING = TERMS_ACTION === 'ask';
const ACTIVATION = TERMS_ACTION === 'activate' ? activateDll() : null;
const RESTART_FOR_DLL = ACTIVATION?.ok === true;
if (TERMS_PENDING || RESTART_FOR_DLL) app.disableHardwareAcceleration();

let mainWindow: BrowserWindow | null = null;
let store: ProjectStore;
let capture: CaptureManager;
let tray: Tray | null = null;
let icon: Electron.NativeImage | undefined; // created once the app is ready

// ─── Main window lifecycle ───────────────────────────────────────────────────
// During a display or region recording our window is minimized at the start of the
// countdown (so the animation is never recorded) and restored when the session ends.
let minimizedForCapture = false;
let minimizedAt = 0;
let pendingFinished: unknown = null;
let pendingOpenProject = projectIdFromArgv(process.argv);
const exportRequests: string[] = [];
const startupExportRequest = exportRequestPathFromArgv(process.argv);
if (startupExportRequest) exportRequests.push(startupExportRequest);
let drainExportRequests: (() => void) | null = null;
let exportAcceptsInFlight = 0;
let userInteracted = false;
const markInteracted = () => {
  userInteracted = true;
};
let failCliJobNow: ((error: string) => void) | null = null;
let watchCliWindow: ((wc: Electron.WebContents) => void) | null = null;

function openMainWindow(inactive = false): BrowserWindow {
  const win = createMainWindow(!SMOKE && !inactive, SMOKE, icon);
  // Timing and interface tests need a window that is really drawn; it is shown without taking focus.
  if (SUITE === 'perf' || SUITE === 'ui' || (inactive && !SMOKE)) win.once('ready-to-show', () => win.showInactive());
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.webContents.on('did-finish-load', () => {
    if (pendingFinished) {
      win.webContents.send('capture:finished', pendingFinished);
      pendingFinished = null;
    }
  });
  watchCliWindow?.(win.webContents);
  win.on('focus', markInteracted);
  win.webContents.on('before-input-event', markInteracted);
  mainWindow = win;
  return win;
}

function restoreMain(): void {
  minimizedForCapture = false;
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (app.isReady() && !SMOKE) openMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (process.platform === 'darwin') app.focus({ steal: true });
}

function minimizeForCapture(kind: string): void {
  if (kind === 'window' || !mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.isVisible() || mainWindow.isMinimized()) return;
  mainWindow.minimize();
  minimizedForCapture = true;
  minimizedAt = Date.now();
}

async function waitForWindowsSettled(): Promise<void> {
  if (!minimizedForCapture) return;
  const remaining = 750 - (Date.now() - minimizedAt);
  if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
}
const exportsWriter = new ExportWriter();
/**
 * MP4 export through Windows' own Media Foundation encoders, for a Windows computer whose renderer
 * has no hardware H.264 encoder (renderer/export/route.ts). Windows only: the helper is
 * native/helper-windows (momotombo-win.exe --encode-mp4).
 */
const mfExports = new MfExports(() => {
  if (process.platform !== 'win32') return null;
  const exe = helperPath('momotombo-win.exe');
  return existsSync(exe) ? { command: exe, args: [] } : null;
});
const runningExports = new RunningExports(exportsWriter, mfExports, !SMOKE);

function requestOpenProject(id: string): void {
  pendingOpenProject = id;
  broadcast('projects:openRequest', null);
}

function windowRole(contents: Electron.WebContents): WindowRole | null {
  return roleOf(contents, { main: mainWindow?.webContents, hud: hudWindow()?.webContents, isCapture: (s) => capture?.web.owns(s) ?? false });
}

function broadcast(channel: string, data: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed() && allows(channel, windowRole(w.webContents))) w.webContents.send(channel, data);
  }
}

function authorizeSender(e: IpcMainInvokeEvent, channel: string): void {
  authorize(channel, windowRole(e.sender));
}

/** Registers a validated handler. Payloads that fail the schema never reach `fn`. */
function handle<C extends Channel>(channel: C, fn: (payload: ReturnType<(typeof Schemas)[C]['parse']>, e: IpcMainInvokeEvent) => unknown): void {
  const schema = Schemas[channel] as ZodType;
  ipcMain.handle(channel, async (e, payload) => {
    authorizeSender(e, channel);
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new Error(`Invalid request (${channel})`);
    return fn(parsed.data as never, e);
  });
}

function handleNoArgs(channel: string, fn: (e: IpcMainInvokeEvent) => unknown): void {
  ipcMain.handle(channel, (e) => {
    authorizeSender(e, channel);
    return fn(e);
  });
}

function registerIpc(): void {
  const isMainWindow = (e: IpcMainInvokeEvent) => e.sender === mainWindow?.webContents;
  // A file picked in a system dialog: the renderer only gets a one-time token for it, never a path
  // it could choose itself.
  const picked = new Map<string, string>();
  const pickToken = async (path: string): Promise<PickedFile> => {
    const token = `pick_${randomBytes(8).toString('hex')}`;
    picked.set(token, path);
    return { token, name: basename(path), bytes: (await stat(path)).size };
  };
  // Test runs only: a normal start registers no smoke:* channel.
  const smoke = SUITE
    ? registerSmokeChannels({ suite: SUITE, store, window: () => mainWindow, authorize: authorizeSender, pickToken, reportFile: argAfter('--smoke-report') })
    : null;
  // macOS applies a new screen recording permission only to a freshly started app.
  handleNoArgs('app:relaunch', () => {
    app.relaunch();
    app.exit(0);
  });
  handleNoArgs('app:info', (): AppInfo => ({
    platform: process.platform,
    arch: process.arch,
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    osVersion: process.getSystemVersion(),
    projectsRoot: store.root,
    smoke: SMOKE,
    ...(SUITE ? { suite: SUITE } : {}),
    ...(SMOKE && process.env.MOMOTOMBO_SMOKE_EXPORT_MATRIX === '1' ? { smokeExportMatrix: true } : {}),
  }));

  // Projects
  handleNoArgs('projects:list', () => store.list());
  handleNoArgs('projects:takeOpenRequest', () => {
    const id = pendingOpenProject;
    pendingOpenProject = null;
    return id;
  });
  handle('projects:create', async ({ name }) => {
    const r = await store.create(name);
    return { id: r.id };
  });
  handle('projects:open', async ({ id }): Promise<OpenedProject> => {
    const project = await store.read(id);
    await store.watchExternalEdits(id, (json) => broadcast('projects:changed', { id, json }));
    return { id, json: project, mediaBase: mediaBase(id), dir: store.dirOf(id) };
  });
  handle('projects:save', ({ id, json }) => store.save(id, json));
  handle('projects:rename', ({ id, name }) => store.rename(id, name));
  handleNoArgs('projects:close', () => store.stopWatching());
  handle('projects:trash', async ({ id }) => {
    await shell.trashItem(store.dirOf(id));
    store.forget(id);
  });
  handle('projects:reveal', ({ id }) => shell.showItemInFolder(join(store.dirOf(id), 'project.json')));
  handle('projects:readText', async ({ id, path }) => readFile(store.resolve(id, path), 'utf8'));
  handle('projects:readPeaks', ({ id, file }) => store.readPeaks(id, file));
  handle('projects:writePeaks', ({ id, file, stamp, data }) => store.writePeaks(id, file, stamp, data));
  handle('projects:setThumbnail', async ({ id, dataUrl }) => {
    await store.setThumbnail(id, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
  });

  // Permissions
  handleNoArgs('permissions:get', () => getPermissions());
  handle('permissions:request', ({ kind }) => requestPermission(kind));
  handle('permissions:openSettings', ({ kind }) => openPermissionSettings(kind));

  // Capture
  handleNoArgs('capture:backends', () => capture.backends());
  handleNoArgs('capture:sources', () => capture.listSources());
  handleNoArgs('capture:state', () => capture.state);
  handle('capture:start', async (config) => {
    await capture.start(config);
  });
  handle('capture:diskEstimate', (config) => capture.diskEstimate(config));
  handleNoArgs('recorder:prefs', () => recorderPrefs());
  handle('recorder:setPrefs', (patch) => updateRecorderPrefs(patch));
  handleNoArgs('capture:pause', () => capture.pause());
  handleNoArgs('capture:resume', () => capture.resume());
  handleNoArgs('capture:mark', () => capture.mark());
  handleNoArgs('capture:stop', () => capture.stop());
  handleNoArgs('capture:cancel', () => capture.cancel());
  handleNoArgs('capture:dismissError', () => capture.resetError());
  handleNoArgs('capture:recoveries', () => capture.recoveryNotices());
  handle('capture:dismissRecovery', ({ recordingId }) => capture.dismissRecovery(recordingId));

  // Messages from the hidden capture window (only that window may send them).
  const fromWorker = <T>(channel: string, schema: ZodType<T>, fn: (p: T) => unknown) => {
    ipcMain.handle(channel, (e, payload) => {
      if (!capture.web.owns(e.sender)) throw new Error('Unauthorized sender');
      const parsed = schema.safeParse(payload);
      if (!parsed.success) throw new Error(`Invalid request (${channel})`);
      return fn(parsed.data);
    });
  };
  fromWorker('cw:open', CaptureWorker.open, (p) => capture.web.onOpen(p.kind, p.mime));
  fromWorker('cw:chunk', CaptureWorker.chunk, (p) => capture.web.onChunk(p.handle, p.data, p.first));
  fromWorker('cw:close', CaptureWorker.close, (p) => capture.web.onClose(p.handle, p));
  fromWorker('cw:started', CaptureWorker.started, (p) => capture.web.onStarted(p.startedAtMs));
  fromWorker('cw:ready', CaptureWorker.ready, () => capture.web.onReady());
  fromWorker('cw:busy', CaptureWorker.busy, () => capture.web.onBusy());
  fromWorker('cw:level', CaptureWorker.level, (p) => capture.web.onLevel(p.mic, p.peak));
  fromWorker('cw:failed', CaptureWorker.failed, (p) => capture.web.onFailed(p.message));

  // Export.
  // Where exports go. The save dialog runs here; the renderer only gets a one-time token for the
  // chosen place (like media:pickVideo). Default folder: the one last chosen in the dialog, else
  // the user's Movies (Videos) folder. Test runs use a temporary folder and never open the dialog.
  const exportTargets = new ExportTargets();
  const issueTarget = (path: string, overwrite: boolean, chosen: boolean): ExportTarget => ({
    token: exportTargets.issue({ path, overwrite, chosen }),
    name: basename(path),
    folder: displayFolder(dirname(path)),
    chosen,
  });
  const defaultExportFolder = async (projectId: string): Promise<string> => {
    const last = getLastExportFolder();
    if (last && (await writableFolder(last))) return last;
    if (SMOKE) return join(store.dirOf(projectId), 'exports');
    for (const kind of ['videos', 'documents', 'home'] as const) {
      const dir = app.getPath(kind);
      if (await writableFolder(dir)) return dir;
    }
    return app.getPath('home');
  };
  handle('export:defaultTarget', async ({ projectId, suggestedName, extension }) =>
    issueTarget(await uniquePath(await defaultExportFolder(projectId), safeBaseName(suggestedName), extension), false, false),
  );
  handle('export:chooseTarget', async ({ projectId, suggestedName, extension }, e): Promise<ExportTarget | null> => {
    const base = safeBaseName(suggestedName);
    if (smoke) {
      const dir = await smoke.chosenFolder();
      await setLastExportFolder(dir);
      return issueTarget(await uniquePath(dir, base, extension), false, true);
    }
    const opts: SaveDialogOptions = {
      title: tm('Exportar a'),
      buttonLabel: tm('Seleccionar'),
      defaultPath: join(await defaultExportFolder(projectId), `${base}.${extension}`),
      filters: [{ name: extension === 'mp4' ? tm('Video MP4') : tm('Video WebM'), extensions: [extension] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    };
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return null;
    let path = r.filePath;
    const typed = path.toLowerCase().endsWith(`.${extension}`);
    if (!typed) path = `${path}.${extension}`;
    const dir = dirname(path);
    if (!(await writableFolder(dir))) throw new Error(writeErrorMessage(Object.assign(new Error('EACCES'), { code: 'EACCES' }), dir));
    await setLastExportFolder(dir);
    // The dialog itself asked before replacing an existing file. A name we had to add the
    // extension to was not asked about, so it is never replaced (it becomes "name (2)").
    return issueTarget(path, typed && (await exists(path)), true);
  });
  handle('export:encoderInfo', async ({ probe }): Promise<EncoderInfo> => {
    const forced = SMOKE ? process.env.MOMOTOMBO_TEST_EXPORT_ROUTE : undefined;
    const route = forced === 'mf' || forced === 'webm' ? forced : undefined;
    const mf =
      process.platform !== 'win32' ? { available: false, reason: 'platform' } : probe ? await mfExports.probe() : { available: false, reason: 'not-probed' };
    return { mf, ...(route ? { route } : {}) };
  });
  handle('export:mfBegin', async ({ token, width, height, fps, bitrate, audio }, e) => {
    const target = exportTargets.take(token);
    if (!target) throw new Error(tm('La ubicación para guardar ya no es válida. Vuelve a elegirla.'));
    if (!target.path.toLowerCase().endsWith('.mp4')) throw new Error(tm('La ubicación para guardar ya no es válida. Vuelve a elegirla.'));
    const r = await runningExports.beginMf(target, { width, height, fps, bitrate, audio }, e.sender);
    cli.noteBegin(token, r.exportId);
    return r;
  });
  handle('export:mfWrite', ({ exportId, kind, time, duration, data }) => mfExports.write(exportId, kind, time, duration, data));
  handle('export:begin', async ({ token }, e) => {
    const target = exportTargets.take(token);
    if (!target) throw new Error(tm('La ubicación para guardar ya no es válida. Vuelve a elegirla.'));
    const r = await runningExports.begin(target, e.sender);
    cli.noteBegin(token, r.exportId);
    return r;
  });
  handle('export:write', ({ exportId, position, data }) => exportsWriter.write(exportId, position, data));
  handle('export:end', async ({ exportId, cancel }) => {
    const result = await runningExports.end(exportId, cancel);
    cli.noteEnd(exportId, result);
    return result;
  });
  // Exports momotombo-edit asks for (shared/export-request.ts). The request file comes from any
  // local process, so it is validated here and the renderer only ever gets a one-time target token.
  const cli = new CliExports({
    root: store.root,
    projectDirs: () => store.entries(),
    readProject: (id) => store.read(id),
    busy: () => ({ capturePhase: capture.state.phase, exportsRunning: runningExports.count }),
    issueTarget: (path) => issueTarget(path, false, true),
    defaultTarget: async (projectId, baseName, extension) =>
      issueTarget(await uniquePath(await defaultExportFolder(projectId), safeBaseName(baseName), extension), false, false),
    mediaBase,
    showJob: () => {
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : openMainWindow(true);
      win.webContents.setBackgroundThrottling(false);
      if (!win.isVisible() && !win.isMinimized()) win.showInactive();
      broadcast('export:cliRequest', null);
    },
    restoreThrottling: () => runningExports.restoreThrottling(mainWindow?.webContents),
    cancelExport: (exportId) => runningExports.cancel(exportId),
    abortInRenderer: (requestId) => broadcast('export:cliCancel', requestId),
    log: (line) => process.stderr.write(`${line}\n`),
    settled: () => quitIfOnlyForCli(),
  });
  const quitIfOnlyForCli = () => {
    const quit = quitAfterCliJob({
      launchedForExport: startupExportRequest !== null,
      interacted: userInteracted,
      jobActive: cli.busy,
      pendingRequests: exportRequests.length + exportAcceptsInFlight,
      capturePhase: capture.state.phase,
      exportsRunning: runningExports.count,
    });
    if (quit && !SMOKE) app.quit();
  };
  failCliJobNow = (error) => cli.failNow(error);
  drainExportRequests = () => {
    for (const path of exportRequests.splice(0)) {
      exportAcceptsInFlight++;
      void cli
        .accept(path)
        .catch((e: unknown) => process.stderr.write(`Export request failed: ${String(e)}\n`))
        .finally(() => {
          exportAcceptsInFlight--;
          quitIfOnlyForCli();
        });
    }
  };
  handleNoArgs('export:takeCliJob', (e): CliExportJob | null => cli.take(isMainWindow(e)));
  handle('export:cliReport', (report, e) => cli.report(report, isMainWindow(e)));
  watchCliWindow = (wc) => {
    const lost = () => void cli.windowLost();
    wc.once('destroyed', lost);
    wc.on('render-process-gone', lost);
  };
  handle('shell:showItem', ({ path }) => shell.showItemInFolder(path));
  handleNoArgs('settings:get', () => settingsInfo());

  // Third-party licenses, written by the build (scripts/build-licenses.mjs). A package has them once,
  // in its resources (scripts/package.mjs).
  const LICENSES = app.isPackaged ? join(process.resourcesPath, 'licenses') : join(__dirname, '..', 'licenses');
  handleNoArgs('licenses:get', async (): Promise<ThirdPartyInfo> => JSON.parse(await readFile(join(LICENSES, 'third-party.json'), 'utf8')) as ThirdPartyInfo);
  handleNoArgs('licenses:openChromium', async () => {
    const error = await shell.openPath(join(LICENSES, 'LICENSES.chromium.html'));
    if (error) throw new Error(tm('No se pudieron abrir los avisos de licencia de Chromium: {msg}', { msg: error }));
  });
  handleNoArgs('licenses:openNotices', async () => {
    const error = await shell.openPath(join(LICENSES, 'THIRD_PARTY_NOTICES.md'));
    if (error) throw new Error(tm('No se pudo abrir el archivo de licencia: {msg}', { msg: error }));
  });
  handle('settings:set', ({ language }) => updateSettings({ language }));

  // Videos and music added from the computer (pickToken above). The system file dialog runs here.
  const pickFile = async (e: IpcMainInvokeEvent, title: string, filter: string, types: Record<string, string>): Promise<PickedFile | null> => {
    const opts: OpenDialogOptions = {
      title,
      buttonLabel: tm('Añadir'),
      properties: ['openFile'],
      filters: [{ name: filter, extensions: Object.keys(types).map((x) => x.slice(1)) }],
    };
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    const path = r.filePaths[0];
    return r.canceled || !path ? null : pickToken(path);
  };
  const takePicked = (token: string): string => {
    const path = picked.get(token);
    picked.delete(token);
    if (!path) throw new Error(tm('No se encontró el archivo seleccionado.'));
    return path;
  };
  handleNoArgs('media:pickVideo', (e) => pickFile(e, tm('Añadir video'), tm('Video'), IMPORT_VIDEO_TYPES));
  handleNoArgs('media:pickMusic', (e) => pickFile(e, tm('Añadir música'), tm('Audio'), IMPORT_MUSIC_TYPES));
  handle('media:importVideo', async ({ id, token }) => withImportedSound(store.dirOf(id), await store.importVideo(id, takePicked(token)), helperPath));
  handle('media:importMusic', ({ id, token }) => store.importMusic(id, takePicked(token), helperPath));
  handle('captions:transcribe', async ({ wav, language }, e) => {
    const dir = await mkdtemp(join(app.getPath('temp'), 'momotombo-voice-'));
    try {
      const file = join(dir, 'voice.wav');
      await writeFile(file, wav);
      const heard = await transcribe(file, language, helperPath);
      if (!('issue' in heard) || heard.issue !== 'model') return heard;
      const ask: MessageBoxOptions = {
        message: tm('macOS necesita descargar este idioma para escribir los subtítulos.'),
        buttons: [tm('Descargar'), tm('Cancelar')],
        defaultId: 0,
        cancelId: 1,
      };
      const win = BrowserWindow.fromWebContents(e.sender);
      const { response } = win ? await dialog.showMessageBox(win, ask) : await dialog.showMessageBox(ask);
      return response === 0 ? await transcribe(file, language, helperPath, true) : heard;
    } finally {
      await removeQuiet(dir);
    }
  });
  handle('media:discardImport', ({ id, recordingId }) => store.discardImport(id, recordingId));
}

// ─── Tray and shortcuts while recording ───────────────────────────────────────

const SHORTCUTS: [string, () => void][] = [
  ['Alt+Shift+S', () => void capture.stop()],
  ['Alt+Shift+P', () => void (capture.state.phase === 'paused' ? capture.resume() : capture.pause())],
  ['Alt+Shift+M', () => capture.mark()],
];

function updateRecordingChrome(): void {
  const phase = capture.state.phase;
  const active = phase === 'recording' || phase === 'paused' || phase === 'countdown';
  if (active && !tray) {
    tray = new Tray(nativeImage.createFromBuffer(circleIcon(32, [255, 60, 51]), { scaleFactor: 2 }));
    tray.setToolTip(`${APP_NAME} — ${tm('grabación')}`);
    for (const [acc, fn] of SHORTCUTS) globalShortcut.register(acc, fn);
  }
  if (!active && tray) {
    tray.destroy();
    tray = null;
    for (const [acc] of SHORTCUTS) globalShortcut.unregister(acc);
  }
  if (tray) {
    const s = Math.floor(capture.state.elapsedMs / 1000);
    if (process.platform === 'darwin') tray.setTitle(` ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        phase === 'paused'
          ? { label: `${tm('Reanudar')} (${shortcutLabel('alt+shift+P', process.platform)})`, click: () => void capture.resume() }
          : { label: `${tm('Pausar')} (${shortcutLabel('alt+shift+P', process.platform)})`, click: () => void capture.pause(), enabled: phase === 'recording' },
        { label: `${tm('Añadir marca')} (${shortcutLabel('alt+shift+M', process.platform)})`, click: () => capture.mark(), enabled: phase === 'recording' },
        { type: 'separator' },
        { label: `${tm('Finalizar grabación')} (${shortcutLabel('alt+shift+S', process.platform)})`, click: () => void capture.stop() },
        { label: tm('Cancelar grabación'), click: () => void capture.cancel() },
      ]),
    );
  }
}

// ─── App lifecycle ────────────────────────────────────────────────────────────

async function boot(): Promise<void> {
  if (!SMOKE && !CODEC_PROBE && !TEST_HOME) {
    const copied = await migrateLegacySettings(app.getPath('userData')).catch((e: unknown) => {
      console.error(`[momotombo] could not copy the earlier settings: ${String(e)}`);
      return null;
    });
    if (copied) console.log(`[momotombo] settings copied: ${copied.from} → ${copied.to}`);
  }
  await loadSettings(SMOKE ? { ephemeral: true, language: 'es' } : {});
  if (TERMS_PENDING) {
    // Accept: remember it, give the DLL its real name and start again with hardware acceleration
    // (a failed rename is reported by that next start). Decline: quit; the DLL keeps its pending name.
    if (await askForTerms()) {
      recordAcceptance(app.getPath('userData'));
      activateDll();
      app.relaunch();
    }
    app.exit(0);
    return;
  }
  if (RESTART_FOR_DLL) {
    app.relaunch();
    app.exit(0);
    return;
  }
  if (ACTIVATION && !ACTIVATION.ok) await tellActivationFailed(ACTIVATION.dir);
  onSettingsChanged((info) => {
    broadcast('settings:changed', info);
    updateRecordingChrome();
    if (capture) broadcast('capture:recovered', capture.recoveryNotices());
  });
  const root = SMOKE
    ? await mkdtemp(join(tmpdir(), 'momotombo-smoke-'))
    : TEST_HOME
      ? join(TEST_HOME, 'projects')
      : join(app.getPath('videos'), PROJECTS_FOLDER);
  store = new ProjectStore(root);
  await store.init();
  handleMediaProtocol(store);
  icon = nativeImage.createFromBuffer(appIcon(512));
  if (process.platform === 'darwin') app.dock?.setIcon(icon);
  capture = new CaptureManager({
    store,
    createCaptureWindow,
    showHud,
    hideHud,
    onSessionStart: minimizeForCapture,
    beforeRecording: waitForWindowsSettled,
  });
  let lastTrayUpdate = 0;
  capture.on('state', (s) => {
    broadcast('capture:state', s);
    const now = Date.now();
    if (now - lastTrayUpdate > 500 || s.phase !== 'recording') {
      lastTrayUpdate = now;
      updateRecordingChrome();
    }
  });
  capture.on('releaseDevices', () => broadcast('capture:releaseDevices', null));
  capture.on('recoveries', (list) => broadcast('capture:recovered', list));
  capture.on('finished', (r) => {
    if (!mainWindow || mainWindow.isDestroyed()) pendingFinished = r; // delivered when the window reopens
    broadcast('capture:finished', r);
    restoreMain();
  });
  // Cancelled or failed sessions bring the window back too.
  capture.on('state', (s) => {
    if ((s.phase === 'error' || s.phase === 'idle') && minimizedForCapture) restoreMain();
  });
  registerIpc();
  openMainWindow(startupExportRequest !== null);
  drainExportRequests?.();
  // Recordings left behind by a recorder or app that stopped mid-recording.
  if (!SMOKE) void capture.recoverAbandoned().catch((e) => process.stderr.write(`Recovery scan failed: ${String(e)}\n`));
}

app.on('second-instance', (_event, argv) => {
  const exportRequest = exportRequestPathFromArgv(argv);
  if (exportRequest) {
    exportRequests.push(exportRequest);
    drainExportRequests?.();
    return;
  }
  markInteracted();
  const id = projectIdFromArgv(argv);
  if (id) requestOpenProject(id);
  restoreMain();
});

app
  .whenReady()
  .then(() => (CODEC_PROBE ? runCodecProbe(CODEC_PROBE, argAfter('--codec-fixtures')).then((code) => app.exit(code)) : boot()))
  .catch((e) => {
    process.stderr.write(`Startup error: ${String(e)}\n`);
    app.exit(1);
  });

app.on('window-all-closed', () => {
  if (SMOKE) {
    app.quit();
    return;
  }
  if (CODEC_PROBE) return; // runCodecProbe exits by itself
  // Never quit in the middle of a recording; the tray and shortcuts still control it.
  const p = capture?.state.phase;
  if (p && p !== 'idle' && p !== 'error') return;
  if (process.platform !== 'darwin') app.quit();
});

// Dock click (macOS): bring back a minimized or hidden window, or open a new one.
app.on('activate', () => {
  if (!app.isReady()) return;
  markInteracted();
  restoreMain();
});

// Quitting in the middle of an export cancels it; the partial file is deleted before the app exits.
let exportsCancelled = false;
app.on('will-quit', (e) => {
  globalShortcut.unregisterAll();
  failCliJobNow?.('Momotombo Record quit during the export.');
  if (exportsCancelled || runningExports.count === 0) return;
  e.preventDefault();
  exportsCancelled = true;
  void runningExports.cancelAll().finally(() => app.quit());
});
