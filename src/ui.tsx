import { Children, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button, Dropdown, Field, Input, Option } from '@fluentui/react-components';
import { FolderOpen24Regular, Info20Regular, Speaker224Regular, VideoClip24Regular } from '@fluentui/react-icons';

export type Translate = (english: string, chinese: string) => string;
export const translateLabel = (tr: Translate, [english, chinese]: readonly [string, string]) => tr(english, chinese);

export const languages = [
  'English', 'Mandarin Chinese', 'Japanese', 'Korean', 'French',
  'Spanish', 'German', 'Italian', 'Portuguese', 'Russian',
] as const;
const languageTranslations = ['英语', '普通话', '日语', '韩语', '法语', '西班牙语', '德语', '意大利语', '葡萄牙语', '俄语'];
const languageCodes = ['en', 'zh-CN', 'ja', 'ko', 'fr', 'es', 'de', 'it', 'pt', 'ru'];
export const languageCode = (value: string) => languageCodes[languages.findIndex(language => language === value)] ?? 'und';
export const languageLabel = (value: string, tr: Translate) =>
  tr(value, languageTranslations[languages.findIndex(language => language === value)] ?? value);

export const voiceProfiles = ['My Voice', 'Reference Voice'] as const;
export const voiceLabel = (value: string, tr: Translate) =>
  value === 'My Voice' ? tr('My Voice', '我的声音') : tr('Reference Voice', '参考声音');

export function OverflowText({ value, className = '', preserveEnd, id }: {
  value: string; className?: string; preserveEnd?: boolean; id?: string;
}) {
  const text = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = text.current;
    if (!element) return;
    const updateTitle = () => {
      if (element.scrollWidth > element.clientWidth) element.title = value;
      else element.removeAttribute('title');
    };
    const observer = new ResizeObserver(updateTitle);
    observer.observe(element);
    updateTitle();
    return () => observer.disconnect();
  }, [value]);
  return <span ref={text} id={id} className={`overflow-text ${className}`} dir={preserveEnd ? 'rtl' : undefined}>
    {preserveEnd ? <bdi dir="ltr">{value}</bdi> : value}
  </span>;
}

export function SelectField({ label, value, options, onChange, optionLabel = value => value, disabled, onOpen, optionUnavailable }: {
  label: string;
  value: string;
  options: readonly string[];
  onChange?: (value: string) => void;
  optionLabel?: (value: string) => string;
  disabled?: boolean;
  onOpen?: () => void;
  optionUnavailable?: (value: string) => string | undefined;
}) {
  const selectedLabel = optionLabel(value);
  const valueId = useId();
  return (
    <Field label={label} className="select-field">
      <Dropdown
        value={selectedLabel}
        button={{ 'aria-describedby': valueId, children: <OverflowText value={selectedLabel} id={valueId} /> }}
        positioning={{ autoSize: false, fallbackPositions: ['above-start'] }}
        listbox={{ className: 'select-options', style: { width: 'max-content' } }}
        selectedOptions={options.includes(value) ? [value] : []}
        disabled={disabled}
        onOpenChange={(_, data) => { if (data.open) onOpen?.(); }}
        onOptionSelect={(_, data) => {
          if (data.optionValue !== undefined && !optionUnavailable?.(data.optionValue)) onChange?.(data.optionValue);
        }}
      >
        {options.map(option => {
          const text = optionLabel(option);
          const reason = optionUnavailable?.(option);
          return <Option key={option} value={option} text={text} disabled={!!reason} title={reason}>
            <OverflowText value={reason ? `${text} · ${reason}` : text} />
          </Option>;
        })}
      </Dropdown>
    </Field>
  );
}

export function LanguageField({ label, value, onChange, tr, special }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  tr: Translate;
  special?: { value: string; label: string };
}) {
  return (
    <SelectField
      label={label}
      value={value}
      options={special ? [special.value, ...languages] : languages}
      onChange={onChange}
      optionLabel={option => option === special?.value ? special.label : languageLabel(option, tr)}
    />
  );
}

export function DraftChoice({ label, options, tr, disabled }: {
  label: string; options: Readonly<Record<string, readonly [string, string]>>; tr: Translate; disabled?: boolean;
}) {
  const keys = Object.keys(options);
  const [value, setValue] = useState(keys[0]);
  return <SelectField label={label} value={value} options={keys} optionLabel={key => translateLabel(tr, options[key])} onChange={setValue} disabled={disabled} />;
}

export function NumberField({ label, initial, min, max, step, disabled }: {
  label: string; initial: number; min?: number; max?: number; step?: number; disabled?: boolean;
}) {
  return <Field label={label}><Input type="number" min={min} max={max} step={step} defaultValue={String(initial)} disabled={disabled} /></Field>;
}

export function Panel({ title, children, className = '' }: { title: string; children: ReactNode; className?: string }) {
  return <section className={`panel ${className}`}><h2>{title}</h2>{children}</section>;
}

export function ProcessingNotice({ children }: { children: ReactNode }) {
  return <p className="processing-notice"><Info20Regular aria-hidden="true" /><span>{children}</span></p>;
}

export function DataTable({ columns, empty, children, footer, viewportClass }: {
  columns: string[];
  empty: string;
  children?: ReactNode;
  footer?: ReactNode;
  viewportClass?: string;
}) {
  return (
    <div className={viewportClass ?? "table-scroll"} tabIndex={0}>
      <table className="data-table">
        <thead><tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{Children.count(children) ? children : <tr><td className="empty-row" colSpan={columns.length}>{empty}</td></tr>}</tbody>
        {footer && <tfoot><tr><td colSpan={columns.length}>{footer}</td></tr></tfoot>}
      </table>
    </div>
  );
}

export function FilePicker({ label, accept, fileName, onFile, disabled }: {
  label: string;
  accept: string;
  fileName?: string;
  onFile: (file: File) => void;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="media-picker">
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          if (file) onFile(file);
          event.currentTarget.value = '';
        }}
      />
      <Button icon={<FolderOpen24Regular />} disabled={disabled} onClick={() => input.current?.click()}>{label}</Button>
      {fileName && <small className="file-name" title={fileName}>{fileName}</small>}
    </div>
  );
}

export function useObjectUrl(blob: Blob | null) {
  const [current, setCurrent] = useState<{ blob: Blob; url: string }>();
  useEffect(() => {
    if (!blob) {
      setCurrent(undefined);
      return;
    }
    const url = URL.createObjectURL(blob);
    setCurrent({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return current?.blob === blob ? current.url : undefined;
}

export type MediaSource = File | { name: string; type: string; size: number; url: string; project: string; asset: string };

export function MediaPlayer({ file, tr, compact, track, mediaRef }: {
  file: MediaSource | null;
  tr: Translate;
  compact?: boolean;
  track?: { url: string; language: string };
  mediaRef?: (media: HTMLMediaElement | null) => void;
}) {
  const objectUrl = useObjectUrl(file instanceof Blob ? file : null);
  const url = file && 'url' in file ? file.url : objectUrl;
  return url && file?.type.startsWith('audio/') ? (
    <audio ref={mediaRef} src={url} controls preload="metadata" aria-label={tr('Audio preview', '音频预览')} />
  ) : url ? (
    <video ref={mediaRef} src={url} controls preload="metadata" aria-label={tr('Video preview', '视频预览')}>
      {track && <track key={track.url} kind="subtitles" src={track.url} srcLang={track.language} label={tr('Subtitle preview', '字幕预览')} default />}
    </video>
  ) : (
    <div className={compact ? 'preview compact-preview' : 'preview'}>
      {compact ? <Speaker224Regular aria-hidden="true" /> : <VideoClip24Regular aria-hidden="true" />}
      <small>{tr('Import local media to preview', '导入本地媒体进行预览')}</small>
    </div>
  );
}

export function downloadFile(name: string, data: string, type: string) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([data], { type }));
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
