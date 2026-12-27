import { useId, useMemo, useState } from 'react';
import { Button, Checkbox, Field, Label, Popover, PopoverSurface, PopoverTrigger, SearchBox } from '@fluentui/react-components';
import { ChevronDown16Regular, Dismiss12Regular } from '@fluentui/react-icons';
import { SelectField, type Translate } from './ui';

const names = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const legacyCodes: Record<string, string> = {
  English: 'en', 'Mandarin Chinese': 'zh', Cantonese: 'yue', Japanese: 'ja', Korean: 'ko', French: 'fr',
  Spanish: 'es', German: 'de', Italian: 'it', Portuguese: 'pt', Russian: 'ru',
};
const legacyNames = Object.fromEntries(Object.entries(legacyCodes).map(([name, code]) => [code, name]));
function codeOf(value: string) {
  try { return Intl.getCanonicalLocales(legacyCodes[value] ?? value)[0] ?? value; }
  catch { return value; }
}
export function languageIdentity(value: string) {
  const alias = value === 'Chinese' || value === 'Mandarin' || value === 'Chinese (Mandarin)' ? 'Mandarin Chinese' :
    value === 'Chinese (Cantonese)' ? 'Cantonese' : value;
  const canonical = codeOf(alias).toLowerCase();
  return canonical.replace(/^cmn(?=-|$)/, 'zh');
}
export function sameTextLanguage(first: string, second: string) {
  return languageIdentity(first) === languageIdentity(second);
}
export function modelLanguage(supported: readonly string[] | undefined, value: string) {
  if (!supported?.length) return value;
  const base = languageIdentity(value).split('-')[0];
  return supported.find(item => sameTextLanguage(item, value)) ??
    supported.find(item => languageIdentity(item) === base);
}
export function supportedTarget(supported: readonly string[] | undefined, value: string) {
  return !supported?.length || supported.some(item => sameTextLanguage(item, value));
}
export function compatibleTargetLanguages(translation?: string[], speech?: string[]) {
  if (!translation?.length && !speech?.length) return undefined;
  const available = speech?.length ? speech : translation ?? [];
  return [...new Map(available.filter(value => modelLanguage(translation, value))
    .map(value => [languageIdentity(value), value])).values()];
}
export function sameLanguage(first: string, second: string) {
  return languageIdentity(first).split('-')[0] === languageIdentity(second).split('-')[0];
}
export function displayLanguage(value: string, tr: Translate) {
  return label(value === 'Chinese' ? 'Mandarin Chinese' : value,
    new Intl.DisplayNames([tr('en', 'zh-CN')], { type: 'language', fallback: 'none' }));
}
let manualLanguages: string[] | undefined;
function manual() {
  if (manualLanguages) return manualLanguages;
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const codes = [...letters].flatMap(first => [...letters].map(second => first + second));
  manualLanguages = [...codes, 'yue'].filter(code => names.of(code)).map(code => legacyNames[code] ?? code);
  return manualLanguages;
}
function label(value: string, localized: Intl.DisplayNames) {
  if (languageIdentity(value) === 'zh') return localized.resolvedOptions().locale.startsWith('zh') ? '普通话' : 'Mandarin Chinese';
  if (languageIdentity(value) === 'yue') return localized.of('yue') ?? 'Cantonese';
  if (languageIdentity(value) === 'tw') return localized.resolvedOptions().locale.startsWith('zh') ? '契维语' : 'Twi';
  try { return localized.of(codeOf(value)) ?? value; } catch { return value; }
}

export function languageChoices(capabilities: readonly string[] | undefined, selected: readonly string[] = []) {
  const values = capabilities?.length ? capabilities.map(value => legacyNames[codeOf(value)] ?? value) : manual();
  const distinct = new Map(selected.map(value => [languageIdentity(value), value]));
  for (const value of values) {
    const identity = languageIdentity(value);
    if (!distinct.has(identity)) distinct.set(identity, value);
  }
  return [...distinct.values()];
}

export function TargetLanguages({ tr, selected, onChange, supported, title, exclude, compact = false }: {
  tr: Translate; selected: string[]; onChange: (values: string[]) => void; supported?: string[]; title?: string; exclude?: string;
  compact?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const id = useId();
  const lang = tr('en', 'zh-CN');
  const localized = useMemo(() => new Intl.DisplayNames([lang], { type: 'language', fallback: 'none' }), [lang]);
  const equal = compact ? sameTextLanguage : (a: string, b: string) => a === b;
  const values = (compact ? supported ?? languageChoices(undefined) : languageChoices(supported, selected))
    .filter(value => !exclude || !equal(value, exclude))
    .sort((a, b) => label(a, localized).localeCompare(label(b, localized), lang));
  const search = query.trim().toLocaleLowerCase();
  const shown = values.filter(value => [label(value, localized), label(value, names), value]
    .some(text => text.toLocaleLowerCase().includes(search)));
  const remove = (value: string) => onChange(selected.filter(item => !equal(item, value)));
  const close = () => { setOpen(false); setQuery(''); document.getElementById(`${id}-trigger`)?.focus(); };
  const caption = title ?? tr('Target Languages', '目标语言');
  const trigger = <PopoverTrigger><Button id={`${id}-trigger`} aria-describedby={`${id}-label`}
    aria-expanded={open} aria-controls={open ? id : undefined} icon={<ChevronDown16Regular />}
    iconPosition="after" className="language-trigger">
    {selected.length ? tr(`${selected.length} selected`, `已选择 ${selected.length} 项`) : tr('Choose target languages', '选择目标语言')}
  </Button></PopoverTrigger>;
  const picker = <Popover open={open} onOpenChange={(_, data) => { setOpen(data.open); if (!data.open) setQuery(''); }}
    positioning={{ position: 'below', align: 'start', ...(compact ? {
      fallbackPositions: ['above-start', 'below-end', 'above-end'] as const,
      autoSize: 'height-always' as const, overflowBoundaryPadding: 8,
    } : {}) }}>
    {compact ? <Field className="select-field" label={{ id: `${id}-label`, htmlFor: `${id}-trigger`, children: caption }}>
      {trigger}
    </Field> : trigger}
    <PopoverSurface className={compact ? 'language-popup language-popup-compact' : 'language-popup'} id={id} aria-label={caption}>
      <SearchBox autoFocus value={query} aria-label={tr('Search languages', '搜索语言')}
        placeholder={tr('Search languages', '搜索语言')} onChange={(_, data) => setQuery(data.value)} />
      {!compact && <div className="action-row">
        <Button size="small" disabled={!shown.length || new Set([...selected, ...shown]).size > 500}
          onClick={() => onChange([...new Set([...selected, ...shown])])}>
          {search ? tr('Select search results', '选择搜索结果') : tr('Select All', '全选')}</Button>
        <Button size="small" disabled={!selected.length} onClick={() => onChange([])}>{tr('Clear All', '清除全部')}</Button>
      </div>}
      <div className="language-options" role="group" aria-label={caption}>
        {shown.map(value => <Checkbox key={value} label={label(value, localized)} checked={selected.some(item => equal(item, value))}
          disabled={selected.length >= 500 && !selected.some(item => equal(item, value))}
          onChange={(_, data) => data.checked ? onChange([...selected, value]) : remove(value)} />)}
        {!shown.length && <p>{tr('No matching languages.', '没有匹配的语言。')}</p>}
      </div>
      {compact && <div className="file-text-header">
        <Button size="small" disabled={!selected.length} onClick={() => onChange([])}>{tr('Clear All', '清除全部')}</Button>
        <Button size="small" appearance="primary" onClick={close}>{tr('Done', '完成')}</Button>
      </div>}
    </PopoverSurface>
  </Popover>
  return <div className={compact ? 'language-multi language-multi-compact' : 'language-multi'}>
    {compact ? picker : <div className="language-field">
      <Label id={`${id}-label`} htmlFor={`${id}-trigger`}>{caption}</Label>
      {picker}
    </div>}
    {selected.length > 0 && <div className="language-chips">
      {selected.map(value => <Button key={value} size="small" shape="circular" icon={<Dismiss12Regular />}
        iconPosition="after" aria-label={tr(`Remove ${label(value, localized)}`, `移除 ${label(value, localized)}`)}
        onClick={() => remove(value)}>{label(value, localized)}</Button>)}
    </div>}
  </div>;
}

export function StudioLanguages({ tr, source, onSource, voice, onVoice, voices, selected, onTargets, supported, sourceSupported, autoDetect }: {
  tr: Translate; source: string; onSource: (value: string) => void; voice: string;
  onVoice: (value: string) => void; voices: Record<string, string>;
  selected: string[]; onTargets: (value: string[]) => void; supported?: string[]; sourceSupported?: string[]; autoDetect?: boolean;
}) {
  const localized = useMemo(() => new Intl.DisplayNames([tr('en', 'zh-CN')], { type: 'language', fallback: 'none' }), [tr]);
  const sourceOptions = languageChoices(sourceSupported?.filter(value => value !== 'auto'), source === 'auto' ? [] : [source]);
  return <>
    <div className="workflow-pair">
      <SelectField label={tr('Source Language', '源语言')} value={source}
        options={[...(autoDetect || source === 'auto' ? ['auto'] : []), ...sourceOptions]}
        optionLabel={value => value === 'auto' ? tr('Auto Detect', '自动检测') : label(value, localized)} onChange={onSource} />
      <SelectField label={tr('Output Voice', '输出声音')} value={voice} options={Object.keys(voices)}
        optionLabel={value => voices[value] ?? value} onChange={onVoice} />
    </div>
    <TargetLanguages tr={tr} selected={selected} onChange={onTargets} supported={supported} />
  </>;
}
