import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './icons';
import { t } from '../i18n';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'record';

export function Button(props: {
  children?: ReactNode;
  icon?: IconName;
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  wide?: boolean;
  /** Id of the text that says why the button is disabled. */
  describedBy?: string;
}) {
  const { variant = 'secondary', size = 'md' } = props;
  return (
    <button
      type="button"
      className={`btn btn-${variant} btn-${size}${props.wide ? ' btn-wide' : ''}`}
      onClick={props.onClick}
      disabled={props.disabled}
      title={props.title}
      aria-describedby={props.describedBy}
    >
      {props.icon && <Icon name={props.icon} size={size === 'sm' ? 15 : 17} />}
      {props.children && <span>{props.children}</span>}
    </button>
  );
}

export function IconButton(props: { icon: IconName; label: string; onClick?: () => void; active?: boolean; disabled?: boolean; size?: number }) {
  return (
    <button
      type="button"
      className={`icon-btn${props.active ? ' is-active' : ''}`}
      onClick={props.onClick}
      disabled={props.disabled}
      title={props.label}
      aria-label={props.label}
      aria-pressed={props.active}
    >
      <Icon name={props.icon} size={props.size ?? 17} />
    </button>
  );
}

/** `hideLabel` keeps the label as the group's accessible name only: for groups the options explain by themselves. */
export function Segmented<T extends string>(props: {
  value: T;
  options: { value: T; label: string; icon?: IconName }[];
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
  label: string;
  hideLabel?: boolean;
  /** Two per row, for options whose names do not fit in one. */
  pairs?: boolean;
}) {
  const group = (
    <div className={`segmented segmented-${props.size ?? 'md'}${props.pairs ? ' segmented-pairs' : ''}`} role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === props.value}
          className={o.value === props.value ? 'is-on' : ''}
          title={o.label}
          onClick={() => props.onChange(o.value)}
        >
          {o.icon && <Icon name={o.icon} size={15} />}
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
  return props.hideLabel ? group : <Field label={props.label}>{group}</Field>;
}

/** A visible label over a control that carries its own accessible name. */
export function Field(props: { label: string; children: ReactNode }) {
  return (
    <div className="field">
      <span className="field-label" aria-hidden="true">
        {props.label}
      </span>
      {props.children}
    </div>
  );
}

/** `hideLabel` keeps the label as the switch's accessible name without showing it (a heading beside it already says it). */
export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean; hideLabel?: boolean }) {
  const id = useId();
  return (
    <label className={`toggle-row${props.disabled ? ' is-disabled' : ''}`} htmlFor={id}>
      {!props.hideLabel && (
        <span className="toggle-text">
          <span>{props.label}</span>
          {props.hint && <small>{props.hint}</small>}
        </span>
      )}
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-label={props.hideLabel ? props.label : undefined}
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
    </label>
  );
}

export function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  onCommit?: () => void;
}) {
  const id = useId();
  const pct = ((props.value - props.min) / (props.max - props.min)) * 100;
  return (
    <div className="slider-row">
      <label htmlFor={id}>{props.label}</label>
      <output htmlFor={id}>{props.format ? props.format(props.value) : props.value.toFixed(2)}</output>
      <input
        id={id}
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 0.01}
        value={props.value}
        style={{ ['--pct' as string]: `${pct}%` }}
        onChange={(e) => props.onChange(Number(e.target.value))}
        onPointerUp={props.onCommit}
        onKeyUp={props.onCommit}
      />
    </div>
  );
}

export function Select<T extends string>(props: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="select-row">
      <label htmlFor={id}>{props.label}</label>
      <div className="select-wrap">
        <select id={id} value={props.value} disabled={props.disabled} onChange={(e) => props.onChange(e.target.value as T)}>
          {props.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <Icon name="chevronDown" size={14} />
      </div>
    </div>
  );
}

/** `summary` is one line that says what is inside, so the section can stay closed. */
export function Section(props: { title: string; children: ReactNode; summary?: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(props.defaultOpen ?? true);
  // Also opens later on, when something inside starts to need the user.
  useEffect(() => {
    if (props.defaultOpen) setOpen(true);
  }, [props.defaultOpen]);
  return (
    <section className="section">
      <button type="button" className="section-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name="chevronRight" size={14} />
        <span>{props.title}</span>
        {props.summary && <small>{props.summary}</small>}
      </button>
      {open && <div className="section-body">{props.children}</div>}
    </section>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'success' | 'warning' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function Swatch(props: { colors: string[]; active?: boolean; label: string; onClick: () => void }) {
  const bg =
    props.colors.length === 1
      ? props.colors[0]
      : `radial-gradient(circle at 25% 20%, ${props.colors[2] ?? props.colors[1]} 0%, transparent 55%), radial-gradient(circle at 80% 85%, ${props.colors[3] ?? props.colors[1]} 0%, transparent 50%), linear-gradient(135deg, ${props.colors[0]}, ${props.colors[1]})`;
  return (
    <button
      type="button"
      className={`swatch${props.active ? ' is-on' : ''}`}
      title={props.label}
      aria-label={props.label}
      aria-pressed={!!props.active}
      onClick={props.onClick}
    >
      <span style={{ background: bg }} />
    </button>
  );
}

export function ColorInput(props: { label: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className="color-row">
      <label htmlFor={id}>{props.label}</label>
      <span className="color-chip" style={{ background: props.value }}>
        <input id={id} type="color" value={props.value} onChange={(e) => props.onChange(e.target.value)} />
      </span>
      <code>{props.value.toUpperCase()}</code>
    </div>
  );
}

/** Text that turns into an input on double click, or on Enter from the keyboard (project names). */
export function EditableText(props: { value: string; onCommit: (v: string) => void; className?: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(props.value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => setDraft(props.value), [props.value]);
  useEffect(() => {
    if (editing) ref.current?.select();
  }, [editing]);
  if (!editing) {
    return (
      <button
        type="button"
        className={`editable ${props.className ?? ''}`}
        onDoubleClick={() => setEditing(true)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          setEditing(true);
        }}
        title={t('{name}. Doble clic o Enter para cambiar el nombre', { name: props.value })}
      >
        {props.value}
      </button>
    );
  }
  const commit = () => {
    setEditing(false);
    if (draft.trim() && draft !== props.value) props.onCommit(draft.trim());
    else setDraft(props.value);
  };
  return (
    <input
      ref={ref}
      className={`editable-input ${props.className ?? ''}`}
      value={draft}
      aria-label={t('Nombre del proyecto')}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') {
          setDraft(props.value);
          setEditing(false);
        }
      }}
    />
  );
}

export function Empty(props: { icon: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={props.icon} size={24} />
      <strong>{props.title}</strong>
      {props.children && <p>{props.children}</p>}
      {props.action}
    </div>
  );
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

/** A window over the app. It keeps the focus inside, closes with Escape or a press outside, and gives the focus back. */
export function Modal(props: {
  title: string;
  subtitle?: string;
  className?: string;
  role?: 'dialog' | 'alertdialog';
  /** Missing while the window cannot be closed. */
  onClose?: () => void;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => before?.focus();
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      props.onClose?.();
    }
    if (e.key !== 'Tab') return;
    const items = [...ref.current!.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
    const edge = e.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement !== edge && document.activeElement !== ref.current) return;
    e.preventDefault();
    (e.shiftKey ? items.at(-1) : items[0])?.focus();
  };
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose?.();
      }}
    >
      <div
        ref={ref}
        className={`modal ${props.className ?? ''}`}
        role={props.role ?? 'dialog'}
        aria-modal="true"
        aria-label={props.title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header>
          <div>
            <h2>{props.title}</h2>
            {props.subtitle && <p className="muted">{props.subtitle}</p>}
          </div>
          {props.role !== 'alertdialog' && <IconButton icon="close" label={t('Cerrar')} onClick={props.onClose} disabled={!props.onClose} />}
        </header>
        {props.children && <div className="modal-body">{props.children}</div>}
        {props.footer && <footer>{props.footer}</footer>}
      </div>
    </div>
  );
}
