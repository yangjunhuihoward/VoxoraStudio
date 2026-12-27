import { useState, type ReactNode } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Textarea } from '@fluentui/react-components';
import { FolderOpen20Regular, Save20Regular } from '@fluentui/react-icons';
import { displayLanguage, languageChoices } from '../LanguageSelection';
import { downloadFile, FilePicker, SelectField, type Translate } from '../ui';
import { exportAction, pickText } from '../projectClient';
import { projectMessage } from '../projectMessages';

function textCounts(value: string, tr: Translate) {
  const words = [...new Intl.Segmenter(tr('en', 'zh-CN'), { granularity: 'word' }).segment(value)].filter(part => part.isWordLike).length;
  const characters = [...value].length;
  return tr(`${words} words · ${characters} characters`, `${words} 个词 · ${characters} 个字符`);
}

export function ConfirmDocumentUpdate({ tr, action, close }: {
  tr: Translate; action?: { message: string; run: () => void }; close: () => void;
}) {
  return <Dialog open={!!action} onOpenChange={(_, data) => { if (!data.open) close(); }}>
    <DialogSurface><DialogBody><DialogTitle>{tr('Review this change', '确认此更改')}</DialogTitle>
      <DialogContent>{action?.message}</DialogContent>
      <DialogActions>
        <Button onClick={close}>{tr('Cancel', '取消')}</Button>
        <Button appearance="primary" onClick={() => { close(); action?.run(); }}>{tr('Continue', '继续')}</Button>
      </DialogActions>
    </DialogBody></DialogSurface>
  </Dialog>;
}

export function TextPanel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className="panel file-text-panel">
    <header className="file-text-header"><h2>{title}</h2>{action}</header>
    {children}
  </section>;
}

export function TextSource({ tr, text, language, languages, desktop, disabled, change, children }: {
  tr: Translate; text: string; language: string; languages?: string[] | null; desktop: boolean; disabled: boolean;
  change: (text: string, language: string) => void; children?: ReactNode;
}) {
  const [importing, setImporting] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  async function importText(file?: File) {
    setProblem(undefined);
    setImporting(true);
    try {
      if (file && file.size > 65_536) throw 'text_import_invalid';
      const result = file ? { text: new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) } : await pickText();
      if (result) {
        if (result.text.length > 16_384 || result.text.includes('\0')) throw 'text_import_invalid';
        change(result.text, language);
      }
    } catch (error) { setProblem(typeof error === 'string' ? error : 'text_import_invalid'); }
    finally { setImporting(false); }
  }
  return <TextPanel title={tr('Source Text', '源文本')} action={desktop ?
    <Button icon={<FolderOpen20Regular />} disabled={disabled || importing} onClick={() => void importText()}>{tr('Import TXT...', '导入 TXT…')}</Button> :
    <FilePicker label={tr('Import TXT...', '导入 TXT…')} accept=".txt,text/plain" onFile={importText} disabled={disabled || importing} />}>
    <Textarea aria-label={tr('Source Text', '源文本')} className="file-text-source" resize="vertical" rows={5}
      maxLength={16_384} value={text} disabled={disabled || importing} onChange={(_, value) => change(value.value, language)} />
    <div className="file-text-header"><small>{textCounts(text, tr)}</small>
      <Button appearance="subtle" size="small" disabled={disabled || importing || !text} onClick={() => change('', language)}>
        {tr('Clear Text', '清除文本')}</Button></div>
    <div className="file-text-pair">
      <SelectField label={tr('Source Language', '源语言')} value={language} options={languageChoices(languages ?? undefined, [language])}
        disabled={disabled || importing} optionLabel={value => displayLanguage(value, tr)} onChange={value => change(text, value)} />
      {children}
    </div>
    {problem !== undefined && <p role="alert">{projectMessage(tr, problem)}</p>}
  </TextPanel>;
}

export function TextResult({ tr, label, language, value, disabled, project, desktop, onChange, children, counts, videoDocument }: {
  tr: Translate; label: string; language: string; value: string; disabled: boolean; project?: string; desktop: boolean;
  onChange: (text: string) => void; children?: ReactNode; counts?: boolean; videoDocument?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const [status, setStatus] = useState('');
  async function save() {
    const suffix = displayLanguage(language, english => english).replace(/[^\p{L}\p{N}-]+/gu, '-').slice(0, 48);
    const name = `Voxora-${suffix}.txt`;
    setSaving(true); setProblem(undefined); setStatus('');
    try {
      if (!desktop) downloadFile(name, value, 'text/plain;charset=utf-8');
      else {
        const result = await exportAction({ kind: 'save_text', content: value, name, project: project ?? null, chinese: tr('en', 'zh') === 'zh' });
        if (result.file) setStatus(tr('Saved to', '已保存至') + ' ' + result.file);
      }
    } catch (error) { setProblem(error); }
    finally { setSaving(false); }
  }
  return <section className={videoDocument ? 'file-text-result module-stack file-video-result' : 'file-text-result module-stack'}>
    <Field label={label}>
      <Textarea value={value} maxLength={videoDocument ? undefined : 16_384} rows={videoDocument ? 10 : 4} resize="vertical" disabled={disabled}
        onChange={(_, next) => onChange(next.value)} />
    </Field>
    {counts && <small>{textCounts(value, tr)}</small>}
    <div className="action-row">
      <Button disabled={!value.trim()} onClick={() => {
        setProblem(undefined); setStatus('');
        void navigator.clipboard.writeText(value).then(() => setStatus(tr('Copied.', '已复制。')),
          () => setProblem('clipboard'));
      }}>{tr('Copy', '复制')}</Button>
      <Button icon={<Save20Regular />} disabled={saving || !value.trim()} onClick={() => void save()}>{tr('Save Text...', '保存文本…')}</Button>
      {children}
    </div>
    {status && <small role="status" className="voice-path">{status}</small>}
    {problem !== undefined && <p role="alert">{problem === 'clipboard' ? tr('Could not copy text to the clipboard.', '无法将文本复制到剪贴板。') : projectMessage(tr, problem)}</p>}
  </section>;
}
