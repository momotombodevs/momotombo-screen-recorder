import { addRecording } from '@momotombo/project-model';
import type { ImportedVideo, PickedFile } from '@momotombo/protocol';
import { api } from '../../api';
import { importedRecording, type VideoInfo } from '../../../shared/imported-recording';
import type { EditorStore } from '../../state/editor-store';
import { t } from '../../i18n';

/** Reads length, size and whether there is sound, using the browser's own decoder. */
export async function probeVideo(url: string): Promise<VideoInfo | null> {
  const v = document.createElement('video');
  v.preload = 'auto';
  v.muted = true;
  v.crossOrigin = 'anonymous';
  const loaded = await new Promise<boolean>((res) => {
    v.onloadedmetadata = () => res(true);
    v.onerror = () => res(false);
    setTimeout(() => res(false), 15_000);
    v.src = url;
  });
  if (!loaded || !v.videoWidth) {
    v.removeAttribute('src');
    v.load();
    return null;
  }
  // Metadata alone does not prove the picture can be shown: without a decoder for its codec (for
  // example H.264 or HEVC on a system without one) no frame ever arrives. Wait for the first frame.
  const decoded =
    v.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA ||
    (await new Promise<boolean>((res) => {
      v.onloadeddata = () => res(true);
      v.onerror = () => res(false);
      setTimeout(() => res(v.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA), 15_000);
    }));
  if (!decoded) {
    v.removeAttribute('src');
    v.load();
    return null;
  }
  let duration = v.duration;
  if (!Number.isFinite(duration)) {
    // Some WebM files only learn their length after a seek to the end.
    duration = await new Promise<number>((res) => {
      v.ondurationchange = () => {
        if (Number.isFinite(v.duration)) res(v.duration);
      };
      setTimeout(() => res(Number.isFinite(v.duration) ? v.duration : 0), 5_000);
      v.currentTime = 1e9;
    });
  }
  let hasAudio = true; // when unsure, keep the sound: a silent track does no harm
  try {
    const stream = (v as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream?.();
    if (stream) {
      await new Promise((r) => setTimeout(r, 120));
      hasAudio = stream.getAudioTracks().length > 0;
      for (const tr of stream.getTracks()) tr.stop();
    }
  } catch {
    /* keep the default */
  }
  const info = { duration, width: v.videoWidth, height: v.videoHeight, hasAudio };
  v.removeAttribute('src');
  v.load();
  return duration > 0.05 ? info : null;
}

/**
 * Adds a video from the computer to the end of the timeline. `pick` defaults to the system
 * file dialog (the smoke test passes a stand-in).
 */
export async function importVideo(store: EditorStore, pick: () => Promise<PickedFile | null> = api.pickVideo): Promise<boolean> {
  const projectId = store.project.id;
  let picked: PickedFile | null;
  try {
    picked = await pick();
  } catch (e) {
    store.notify((e as Error).message);
    return false;
  }
  if (!picked) return false;
  store.notify(t('Añadiendo video: {name}…', { name: picked.name }));
  let imp: ImportedVideo;
  try {
    imp = await api.importVideo(projectId, picked.token);
  } catch (e) {
    store.notify((e as Error).message);
    return false;
  }
  const url = store.getState().mediaBase + imp.file.split('/').map(encodeURIComponent).join('/');
  const info = await probeVideo(url);
  if (!info) {
    await api.discardImport(projectId, imp.recordingId).catch(() => undefined);
    store.notify(t('No se pudo abrir este video. Prueba con MP4, MOV o WebM.'));
    return false;
  }
  const rec = importedRecording(imp, info);
  store.apply((p) => addRecording(p, rec));
  const seg = store.project.sequence.segments.find((s) => s.recordingId === rec.id);
  if (seg) store.select({ kind: 'segment', id: seg.id });
  if (imp.audioIssue) {
    // Never lose sound silently: say so, and for long enough to be read.
    const codec = imp.audioIssue.codec;
    store.notify(
      imp.audioIssue.reason === 'helper-missing'
        ? t('Video añadido sin sonido: falta el asistente de audio.')
        : t('Video añadido sin sonido: no se pudo abrir ({codec}).', { codec: codec.toUpperCase() }),
      8000,
    );
  } else store.notify(t('Video añadido: {name}', { name: imp.name }));
  return true;
}
