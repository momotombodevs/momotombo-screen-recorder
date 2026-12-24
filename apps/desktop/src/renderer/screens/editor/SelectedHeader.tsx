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
  children?: ReactNode;
}) {
  return (
    <header>
      <span className="dot" style={{ background: `rgb(var(--track-${props.lane}-rgb))` }} />
      <h2>{props.title}</h2>
      {props.children}
      {props.timesOf && <span className="muted small">{props.timesOf}</span>}
      <span className="muted small mono">
        {formatTimecode(props.start)} – {formatTimecode(props.end)} · {t('{n} s', { n: (Math.max(0, props.end - props.start) / TICKS_PER_SECOND).toFixed(1) })}
      </span>
    </header>
  );
}
