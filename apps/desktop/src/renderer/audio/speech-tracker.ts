import type { Project } from '@momotombo/project-model';
import { AUDIO_KINDS, audible, decodeTimelineAudio, speechSteps, timelineKey, type DecodedAudio } from '../export/audio-mix';

const STEPS_PER_SLICE = 4;
const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0));

/** Follows the project and keeps the curve that lowers the music under the voice, the one the export uses. */
export class SpeechTracker {
  /** Null while there is nothing to lower, or while it is being worked out. */
  curve: Float32Array | null = null;
  private key = '';
  private job: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly mediaBase: string,
    /** Sources already decoded for something else are used; what is decoded here is not kept. */
    private readonly decoded: ReadonlyMap<string, Promise<DecodedAudio>>,
    private readonly debounceMs = 300,
  ) {}

  update(project: Project): void {
    const kinds = project.music?.duck.enabled ? AUDIO_KINDS.filter((k) => audible(project, k)) : [];
    const key = kinds.map((k) => timelineKey(project, k)).join('|');
    if (key === this.key) return;
    this.key = key;
    this.dispose();
    this.curve = null;
    if (!key) return;
    const job = new AbortController();
    this.job = job;
    this.timer = setTimeout(() => void this.run(project, job.signal), this.debounceMs);
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.job?.abort();
    this.job = null;
  }

  private async run(project: Project, signal: AbortSignal): Promise<void> {
    try {
      const kinds = AUDIO_KINDS.filter((k) => audible(project, k));
      const decoded = await decodeTimelineAudio(project, this.mediaBase, kinds, signal, new Map(this.decoded));
      if (!decoded) return;
      const steps = speechSteps(project, decoded);
      let step = steps.next();
      for (let n = 1; !step.done; n++) {
        if (n % STEPS_PER_SLICE === 0) await yieldToUi();
        if (signal.aborted) return;
        step = steps.next();
      }
      if (!signal.aborted) this.curve = step.value;
    } catch (err) {
      if (!signal.aborted) console.warn('Could not find the voice to lower the music under', err);
    }
  }
}
