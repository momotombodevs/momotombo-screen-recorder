import { captionLines, captionLook, heardWords, setCaptions, sourceToTimeline, voiceTrack, type CaptionLine, type Recording } from '@momotombo/project-model';
import { api } from '../../api';
import { t } from '../../i18n';
import type { EditorStore } from '../../state/editor-store';

const RATE = 16_000;

/** A sound file as the mono 16-bit WAV the speech recognition reads. */
async function voiceWav(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await res.arrayBuffer());
  const channels = Array.from({ length: sound.numberOfChannels }, (_, i) => sound.getChannelData(i));
  const out = new DataView(new ArrayBuffer(44 + sound.length * 2));
  const tag = (at: number, text: string) => [...text].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF');
  out.setUint32(4, 36 + sound.length * 2, true);
  tag(8, 'WAVEfmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, RATE, true);
  out.setUint32(28, RATE * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  tag(36, 'data');
  out.setUint32(40, sound.length * 2, true);
  for (let i = 0; i < sound.length; i++) {
    let v = 0;
    for (const c of channels) v += c[i]!;
    out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v / channels.length)) * 32767, true);
  }
  return new Uint8Array(out.buffer);
}

/** The recordings on the timeline whose voice can be heard. */
export function spokenRecordings(p: EditorStore['project']): Recording[] {
  const used = new Set(p.sequence.segments.map((s) => s.recordingId));
  return Object.values(p.recordings).filter((r) => {
    const voice = used.has(r.id) && voiceTrack(r);
    return voice && !p.audio[voice.kind].muted;
  });
}

const issueText = (issue: string) =>
  ({
    unsupported: t('Los subtítulos necesitan macOS 26 o posterior.'),
    language: t('Este idioma no está disponible.'),
    model: '',
  })[issue] ?? t('No se pudieron crear los subtítulos.');

/** Writes down what is said in the project, in place of the captions there were; their look stays. */
export async function createCaptions(store: EditorStore, language = 'auto'): Promise<boolean> {
  const { mediaBase } = store.getState();
  const lines: CaptionLine[] = [];
  let spoken = language;
  const base = store.project.captions ?? captionLook(store.project.variants.find((v) => v.id === store.project.activeVariantId) ?? store.project.variants[0]!);
  try {
    for (const rec of spokenRecordings(store.project)) {
      const { source, offset } = voiceTrack(rec)!;
      const wav = await voiceWav(mediaBase + source.file.split('/').map(encodeURIComponent).join('/'));
      const heard = await api.transcribe(wav, spoken);
      if ('issue' in heard) {
        const text = issueText(heard.issue);
        if (text) store.notify(text);
        return false;
      }
      if (spoken === 'auto' && heard.words.length > 0) spoken = heard.language; // the same one for the rest
      lines.push(...captionLines(rec.id, heardWords(heard.words, offset), base.wordsPerLine));
    }
  } catch {
    store.notify(issueText('failed'));
    return false;
  }
  if (lines.length === 0) {
    store.notify(t('No se oye ninguna voz.'));
    return false;
  }
  store.apply((p) => setCaptions(p, { ...(p.captions ?? base), language: spoken, lines }));
  const first = lines[0]!;
  const at = sourceToTimeline(store.project, first.recordingId, first.words[0]!.start);
  if (at !== null) store.setPlayhead(at);
  store.select({ kind: 'caption', id: first.id });
  return true;
}
