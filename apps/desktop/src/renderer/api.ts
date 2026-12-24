import type {
  AppInfo,
  BackendInfo,
  CaptureConfig,
  CaptureResult,
  CaptureState,
  OpenedProject,
  PermissionInfo,
  ProjectSummary,
  RecoveryNotice,
  SourceInfo,
  HeardWord,
  ImportedMusic,
  ImportedVideo,
  PickedFile,
  ThirdPartyInfo,
  ExportTarget,
  EncoderInfo,
  RecorderPrefs,
  CliExportJob,
  CliExportReport,
  PeaksStamp,
} from '@momotombo/protocol';
import type { LangSetting, SettingsInfo } from '../shared/i18n';
import type { DiskEstimate } from '../shared/recording-budget';

interface Bridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  on(channel: string, listener: (data: unknown) => void): () => void;
  platform: string;
}

declare global {
  interface Window {
    momotombo: Bridge;
  }
}

const bridge = (): Bridge => window.momotombo;
/** Electron wraps errors from the main process ("Error invoking remote method 'x': Error: …"); keep only the message. */
const cleanError = (e: unknown): Error => new Error(String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''));
const call = <T>(channel: string, payload?: unknown) =>
  (bridge().invoke(channel, payload) as Promise<T>).catch((e: unknown) => {
    throw cleanError(e);
  });

/** Typed facade over the preload bridge. */
export const api = {
  platform: () => bridge().platform,
  appInfo: () => call<AppInfo>('app:info'),

  listProjects: () => call<ProjectSummary[]>('projects:list'),
  createProject: (name: string) => call<{ id: string }>('projects:create', { name }),
  openProject: (id: string) => call<OpenedProject>('projects:open', { id }),
  saveProject: (id: string, json: string) => call<void>('projects:save', { id, json }),
  renameProject: (id: string, name: string) => call<void>('projects:rename', { id, name }),
  trashProject: (id: string) => call<void>('projects:trash', { id }),
  revealProject: (id: string) => call<void>('projects:reveal', { id }),
  readProjectText: (id: string, path: string) => call<string>('projects:readText', { id, path }),
  readPeaks: (id: string, file: string) => call<{ stamp: PeaksStamp; data: Uint8Array | null }>('projects:readPeaks', { id, file }),
  writePeaks: (id: string, file: string, stamp: PeaksStamp, data: Uint8Array) => call<boolean>('projects:writePeaks', { id, file, stamp, data }),
  setThumbnail: (id: string, dataUrl: string) => call<void>('projects:setThumbnail', { id, dataUrl }),
  onProjectChanged: (fn: (change: { id: string; json: unknown }) => void) => bridge().on('projects:changed', (d) => fn(d as { id: string; json: unknown })),
  closeProject: () => call<void>('projects:close'),
  takeOpenRequest: () => call<string | null>('projects:takeOpenRequest'),
  onOpenRequest: (fn: () => void) => bridge().on('projects:openRequest', () => fn()),

  permissions: () => call<PermissionInfo>('permissions:get'),
  requestPermission: (kind: 'camera' | 'microphone' | 'screen') => call<boolean>('permissions:request', { kind }),
  relaunch: () => call<void>('app:relaunch'),
  openPermissionSettings: (kind: 'camera' | 'microphone' | 'screen' | 'input') => call<void>('permissions:openSettings', { kind }),

  backends: () => call<BackendInfo[]>('capture:backends'),
  sources: () => call<SourceInfo[]>('capture:sources'),
  captureState: () => call<CaptureState>('capture:state'),
  startCapture: (config: CaptureConfig) => call<void>('capture:start', config),
  diskEstimate: (config: CaptureConfig) => call<DiskEstimate>('capture:diskEstimate', config),
  recorderPrefs: () => call<RecorderPrefs>('recorder:prefs'),
  setRecorderPrefs: (patch: Partial<RecorderPrefs>) => call<RecorderPrefs>('recorder:setPrefs', patch),
  pauseCapture: () => call<void>('capture:pause'),
  resumeCapture: () => call<void>('capture:resume'),
  markCapture: () => call<void>('capture:mark'),
  stopCapture: () => call<CaptureResult | null>('capture:stop'),
  cancelCapture: () => call<void>('capture:cancel'),
  dismissCaptureError: () => call<void>('capture:dismissError'),
  onCaptureState: (fn: (s: CaptureState) => void) => bridge().on('capture:state', (d) => fn(d as CaptureState)),
  onCaptureFinished: (fn: (r: CaptureResult) => void) => bridge().on('capture:finished', (d) => fn(d as CaptureResult)),
  onReleaseDevices: (fn: () => void) => bridge().on('capture:releaseDevices', () => fn()),
  /** Recordings rebuilt after the recorder stopped unexpectedly, not yet dismissed. */
  recoveries: () => call<RecoveryNotice[]>('capture:recoveries'),
  dismissRecovery: (recordingId: string) => call<void>('capture:dismissRecovery', { recordingId }),
  onRecovered: (fn: (list: RecoveryNotice[]) => void) => bridge().on('capture:recovered', (d) => fn(d as RecoveryNotice[])),

  exportDefaultTarget: (projectId: string, suggestedName: string, extension: 'mp4' | 'webm') =>
    call<ExportTarget>('export:defaultTarget', { projectId, suggestedName, extension }),
  /** Opens the system save dialog; null when the user closed it. */
  exportChooseTarget: (projectId: string, suggestedName: string, extension: 'mp4' | 'webm') =>
    call<ExportTarget | null>('export:chooseTarget', { projectId, suggestedName, extension }),
  /**
   * The export route a test run forces, and with `probe` (Windows) whether the helper can write
   * MP4 with Media Foundation (a small test encode, once per run).
   */
  exportEncoderInfo: (probe: boolean) => call<EncoderInfo>('export:encoderInfo', { probe }),
  exportMfBegin: (token: string, o: { width: number; height: number; fps: number; bitrate: number; audio: boolean }) =>
    call<{ exportId: string; path: string }>('export:mfBegin', { token, ...o }),
  exportMfWrite: (exportId: string, kind: 'video' | 'audio', time: number, duration: number, data: Uint8Array) =>
    call<void>('export:mfWrite', { exportId, kind, time, duration, data }),
  exportBegin: (token: string) => call<{ exportId: string; path: string }>('export:begin', { token }),
  exportWrite: (exportId: string, position: number | null, data: Uint8Array) => call<void>('export:write', { exportId, position, data }),
  takeCliExportJob: () => call<CliExportJob | null>('export:takeCliJob'),
  reportCliExport: (report: CliExportReport) => call<void>('export:cliReport', report),
  onCliExportRequest: (fn: () => void) => bridge().on('export:cliRequest', () => fn()),
  onCliExportCancel: (fn: (requestId: string) => void) => bridge().on('export:cliCancel', (id) => fn(String(id))),
  exportEnd: (exportId: string, cancel = false) => call<{ path: string; bytes: number } | null>('export:end', { exportId, cancel }),
  showItem: (path: string) => call<void>('shell:showItem', { path }),

  /** Opens the system file dialog for a video; null when cancelled. */
  pickVideo: () => call<PickedFile | null>('media:pickVideo'),
  importVideo: (id: string, token: string) => call<ImportedVideo>('media:importVideo', { id, token }),
  pickMusic: () => call<PickedFile | null>('media:pickMusic'),
  importMusic: (id: string, token: string) => call<ImportedMusic>('media:importMusic', { id, token }),
  transcribe: (wav: Uint8Array, language: string) =>
    call<{ words: HeardWord[]; language: string } | { issue: string }>('captions:transcribe', { wav, language }),
  discardImport: (id: string, recordingId: string) => call<void>('media:discardImport', { id, recordingId }),

  smokeReport: (report: unknown) => call<void>('smoke:report', report),

  licenses: () => call<ThirdPartyInfo>('licenses:get'),
  openChromiumLicenses: () => call<void>('licenses:openChromium'),
  openThirdPartyNotices: () => call<void>('licenses:openNotices'),

  getSettings: () => call<SettingsInfo>('settings:get'),
  setLanguage: (language: LangSetting) => call<SettingsInfo>('settings:set', { language }),
  onSettingsChanged: (fn: (s: SettingsInfo) => void) => bridge().on('settings:changed', (d) => fn(d as SettingsInfo)),
};
