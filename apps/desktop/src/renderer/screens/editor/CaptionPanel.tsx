import { useEffect, useState } from 'react';
import {
  CAPTION_LIMITS,
  TEXT_LIMITS,
  lineRange,
  lineText,
  setCaptionText,
  setCaptions,
  updateCaptions,
  type CaptionLine,
  type Captions,
  type CaptionsPatch,
} from '@momotombo/project-model';
import type { EditorStore } from '../../state/editor-store';
import { Button, ColorInput, Field, Section, Select, Slider, Toggle } from '../../ui/controls';
import { currentLocale, t } from '../../i18n';
import { SelectedHeader } from './SelectedHeader';
import { createCaptions } from './captions';

const LANGUAGES = ['es', 'en', 'pt', 'fr', 'it', 'de'];
const pct = (v: number) => `${Math.round(v * 100)}%`;

export function CaptionPanel({ store, captions, line }: { store: EditorStore; captions: Captions; line: CaptionLine }) {
  const { look } = captions;
  const text = lineText(line);
  const [draft, setDraft] = useState(text);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(text), [text]);
  const set = (patch: CaptionsPatch, coalesce?: string) => store.apply((p) => updateCaptions(p, patch), coalesce ? { coalesce: `captions-${coalesce}` } : {});
  const write = () => {
    if (draft.trim() !== text) store.apply((p) => setCaptionText(p, line.id, draft));
  };
  const names = new Intl.DisplayNames([currentLocale()], { type: 'language' });
  const languages = LANGUAGES.includes(captions.language) ? LANGUAGES : [captions.language, ...LANGUAGES];
  const listen = async (language: string) => {
    setBusy(true);
    try {
      await createCaptions(store, language);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="selected-panel">
      <SelectedHeader lane="caption" title={t('Subtítulo')} {...lineRange(captions.lines, line)} />
      <Field label={t('Contenido')}>
        <textarea
          aria-label={t('Subtítulo')}
          className="text-area"
          value={draft}
          rows={2}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={write}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey) return;
            e.preventDefault();
            e.currentTarget.blur();
          }}
        />
      </Field>
      <Section title={t('Todos los subtítulos')}>
        <Slider
          label={t('Palabras por línea')}
          value={captions.wordsPerLine}
          {...CAPTION_LIMITS.wordsPerLine}
          step={1}
          format={String}
          onChange={(wordsPerLine) => set({ wordsPerLine }, 'words')}
        />
        <Slider
          label={t('Tamaño')}
          value={look.fontSize}
          {...TEXT_LIMITS.fontSize}
          step={0.002}
          format={pct}
          onChange={(fontSize) => set({ look: { fontSize } }, 'size')}
        />
        <Slider
          label={t('Posición vertical')}
          value={look.position.y}
          min={0}
          max={1}
          step={0.01}
          format={pct}
          onChange={(y) => set({ look: { position: { y } } }, 'y')}
        />
        <ColorInput label={t('Color')} value={look.color} onChange={(color) => set({ look: { color } }, 'color')} />
        <Toggle label={t('Resaltar la palabra que suena')} checked={captions.highlight !== null} onChange={(on) => set({ highlight: on ? '#FFD44D' : null })} />
        {captions.highlight && <ColorInput label={t('Resaltado')} value={captions.highlight} onChange={(highlight) => set({ highlight }, 'highlight')} />}
        <Toggle
          label={t('Fondo')}
          checked={!!look.background}
          onChange={(on) => set({ look: { background: on ? { color: '#000000', opacity: 0.6, padding: 0.35, radius: 0.2 } : null } })}
        />
        <Select<string>
          label={t('Idioma')}
          value={captions.language}
          disabled={busy}
          options={languages.map((l) => ({ value: l, label: names.of(l) ?? l }))}
          onChange={(l) => void listen(l)}
        />
      </Section>
      <Button icon="trash" variant="ghost" size="sm" onClick={() => store.apply((p) => setCaptions(p, null))}>
        {t('Quitar subtítulos')}
      </Button>
    </div>
  );
}
