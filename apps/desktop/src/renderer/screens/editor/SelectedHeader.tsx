import type { ReactNode } from 'react';
import { TICKS_PER_SECOND, formatTimecode, type Ticks } from '@momotombo/timing';
import { t } from '../../i18n';

/** Top of the panel of a selected item: its lane colour, what it is and when it happens in its recording. */
export function SelectedHeader(props: {
  lane: 'zoom' | 'magnifier' | 'text' | 'camera' | 'privacy' | 'screen' | 'music' | 'caption';
  title: string;
  start: Ticks;
  end: Ticks;
  /** Says what the times count from, when it is not the timeline. */
  timesOf?: string;
  /** Playback speed: when it is not 1, the length in the finished video is shown too. */
  speed?: number;
  children?: ReactNode;
}) {
  const length = Math.max(0, props.end - props.start) / TICKS_PER_SECOND;
  const seconds = (n: number) => t('{n} s', { n: n.toFixed(1) });
  return (
    <header>
      <span className="dot" style={{ background: `rgb(var(--track-${props.lane}-rgb))` }} />
      <h2>{props.title}</h2>
      {props.children}
      {props.timesOf && <span className="muted small">{props.timesOf}</span>}
      <span className="muted small mono">
        {formatTimecode(props.start)} – {formatTimecode(props.end)} · {seconds(length)}
        {props.speed !== undefined && props.speed !== 1 && ` → ${seconds(length / props.speed)}`}
      </span>
    </header>
  );
}
