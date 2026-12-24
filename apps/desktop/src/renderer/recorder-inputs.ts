import type { PermissionStatus } from '@momotombo/protocol';

export type InputProblem = 'permission' | 'no-device' | 'unavailable';

export function resolveDeviceId(devices: readonly { deviceId: string }[], preferred: string | null): string | null {
  return devices.find((d) => d.deviceId === preferred)?.deviceId ?? devices[0]?.deviceId ?? null;
}

export function inputProblem(i: { on: boolean; permission: PermissionStatus; deviceId: string | null; openFailed: boolean }): InputProblem | null {
  if (!i.on) return null;
  if (i.permission === 'denied' || i.permission === 'restricted') return 'permission';
  if (!i.deviceId) return 'no-device';
  if (i.openFailed) return 'unavailable';
  return null;
}

/** The preview and the recording open the microphone the same way, so the meter shows what gets recorded. */
export function micConstraints(deviceId: string | null): MediaStreamConstraints {
  return {
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  };
}

export type StartBlocker = 'starting' | 'loading-sources' | 'no-source' | 'no-region' | 'camera' | 'microphone' | 'opening-devices' | 'disk';

/** Why the recording cannot start yet, or null when it can. The button and the message beside it both read this. */
export function startBlocker(i: {
  starting: boolean;
  sourcesLoaded: boolean;
  hasSource: boolean;
  needsRegion: boolean;
  cameraProblem: InputProblem | null;
  micProblem: InputProblem | null;
  devicesPending: boolean;
  diskFull: boolean;
}): StartBlocker | null {
  if (i.starting) return 'starting';
  if (!i.sourcesLoaded) return 'loading-sources';
  if (!i.hasSource) return 'no-source';
  if (i.needsRegion) return 'no-region';
  if (i.diskFull) return 'disk';
  if (i.cameraProblem) return 'camera';
  if (i.micProblem) return 'microphone';
  if (i.devicesPending) return 'opening-devices';
  return null;
}
