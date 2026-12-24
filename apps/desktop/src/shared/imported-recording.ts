import type { Recording } from '@momotombo/project-model';
import type { ImportedVideo } from '@momotombo/protocol';
import { secondsToTicks } from '@momotombo/timing';

export interface VideoInfo {
  /** Seconds. */
  duration: number;
  /** Size as displayed: after the file's rotation and pixel shape. */
  width: number;
  height: number;
  hasAudio: boolean;
  fps?: number;
}

/** The recording entry for a video added from the computer: its picture and its own sound. */
export function importedRecording(imp: ImportedVideo, info: VideoInfo): Recording {
  const duration = secondsToTicks(info.duration);
  return {
    id: imp.recordingId,
    createdAt: new Date().toISOString(),
    duration,
    sources: {
      screen: {
        kind: 'screen',
        file: imp.file,
        mime: imp.mime,
        width: info.width,
        height: info.height,
        ...(info.fps ? { fps: info.fps } : {}),
        startOffset: 0,
        duration,
      },
      // The video's sound plays on the system-audio track, so it has its own level and mute.
      // AAC sound the app cannot decode arrives re-encoded by the operating system (imp.audio).
      // Sound that could not be converted (imp.audioIssue) is left out rather than added silent.
      ...(imp.audio
        ? { system: { kind: 'system' as const, file: imp.audio.file, mime: imp.audio.mime, startOffset: 0, duration } }
        : info.hasAudio && !imp.audioIssue
          ? { system: { kind: 'system' as const, file: imp.file, mime: imp.mime, startOffset: 0, duration } }
          : {}),
    },
    capture: {
      backend: 'import',
      platform: 'file',
      target: { kind: 'display', label: imp.name, bounds: { x: 0, y: 0, w: info.width, h: info.height }, scaleFactor: 1 },
      cursorInFrames: true,
      hasClicks: false,
    },
    syncOffsets: {},
    markers: [],
  };
}
