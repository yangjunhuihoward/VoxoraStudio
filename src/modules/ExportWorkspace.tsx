import { useEffect, useState } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle,
  Field, Input, Spinner } from '@fluentui/react-components';
import { ArrowDownload24Regular, FolderOpen24Regular } from '@fluentui/react-icons';
import { useProject } from '../project';
import { exportAction, projectCall } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { writeCues, type SubtitleFormat } from '../timedText';
import { downloadFile, OverflowText, Panel, SelectField, type Translate } from '../ui';

const outputLabels = {
  text: ['Text output', '文本输出'], subtitles: ['Subtitle output', '字幕输出'],
  original: ['Original media', '原始媒体'], video: ['Rendered video', '渲染视频'], audio: ['Rendered audio', '渲染音频'],
  extracted: ['Extracted audio', '提取的音频'],
} as const;

type Output = keyof typeof outputLabels;
type Product = { name: string; content: string | null; asset?: string; file?: File };

export function ExportWorkspace({ tr, onDownload, targets = [], rendered, input, documentText, translations }: {
  tr: Translate; onDownload: () => void; targets?: string[]; input: 'video' | 'audio' | 'text';
  rendered?: { video?: string; audio?: string; extracted?: string };
  documentText?: string; translations?: Partial<Record<string, string>>;
}) {
  const project = useProject();
  const { native } = project;
  const [selectedOutput, setSelectedOutput] = useState<Output>();
  const [format, setFormat] = useState<SubtitleFormat>('SRT');
  const [filename, setFilename] = useState('voxora-output');
  const [directory, setDirectory] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const [overwrite, setOverwrite] = useState<Product>();
  const [written, setWritten] = useState<string[]>([]);
  const [history, setHistory] = useState<{ path: string; exported_at: string }[]>([]);
  const id = native.active?.info.id ?? null;

  useEffect(() => {
    if (native.available) void exportAction({ kind: 'location' }).then(result => setDirectory(result.directory), () => {});
  }, [native.available, id]);
  useEffect(() => {
    if (!id || !native.available) { setHistory([]); return; }
    let current = true;
    void projectCall('exports', { project: id }).then(items => { if (current) setHistory(items); }, () => {});
    return () => { current = false; };
  }, [id, native.available, written]);

  const text = documentText ?? '';
  const name = filename.trim();
  const available: Output[] = [];
  if (input !== 'text' && project.media) available.push('original');
  if (text.trim()) available.push('text');
  if (input !== 'text' && project.subtitles.some(cue => cue.start && cue.end)) available.push('subtitles');
  if (rendered?.audio) available.push('audio');
  if (rendered?.extracted) available.push('extracted');
  if (input === 'video' && rendered?.video) available.push('video');
  const kind = selectedOutput && available.includes(selectedOutput) ? selectedOutput : available[0];
  const products: Product[] = [];
  if (kind === 'text') {
    if (text.trim()) products.push({ name: `${name}.txt`, content: text });
    for (const language of targets) {
      const translated = translations?.[language];
      if (translated) products.push({ name: `${name}-${language.replace(/[^\p{L}\p{N}-]+/gu, '-')}.txt`, content: translated });
    }
  } else if (kind === 'subtitles') {
    const cues = writeCues(project.subtitles, format, project.bilingualSubtitles);
    if (cues) products.push({ name: `${name}.${format.toLowerCase()}`, content: cues });
  } else if (kind === 'original' && project.media) {
    const extension = /\.[a-z0-9]{1,8}$/i.exec(project.media.name)?.[0] ?? '';
    const file = project.media instanceof File ? project.media : undefined;
    products.push({ name: name + extension, content: null, asset: file ? undefined : native.selected?.id, file });
  }

  if (kind === 'video' && rendered?.video) products.push({ name: `${name}.mp4`, content: null, asset: rendered.video });
  if (kind === 'audio' && rendered?.audio) products.push({ name: `${name}.wav`, content: null, asset: rendered.audio });
  if (kind === 'extracted' && rendered?.extracted) products.push({ name: `${name}.wav`, content: null, asset: rendered.extracted });

  async function browse() {
    setProblem(undefined);
    try {
      const result = await exportAction({ kind: 'browse', chinese: tr('en', 'zh') === 'zh' });
      setDirectory(result.directory);
    } catch (error) { setProblem(error); }
  }

  async function write(product: Product, confirmed = false) {
    if (working || !name) return;
    setWorking(true);
    setProblem(undefined);
    try {
      if (!native.desktop) {
        if (product.content !== null) downloadFile(product.name, product.content, 'text/plain');
        else if (product.file) {
          const url = URL.createObjectURL(product.file);
          const link = Object.assign(document.createElement('a'), { href: url, download: product.name });
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
      } else {
        const result = product.content !== null
          ? await exportAction({ kind: 'text', name: product.name, content: product.content, project: id, overwrite: confirmed })
          : product.asset && id ? await exportAction({ kind: 'media', name: product.name, asset: product.asset, project: id, overwrite: confirmed }) : null;
        if (result?.file) {
          setWritten(previous => [...new Set([...previous, result.file!])]);
          if (!result.recorded) setProblem('export_reference');
        }
      }
      setOverwrite(undefined);
    } catch (error) {
      if (error === 'export_exists' && !confirmed) setOverwrite(product);
      else { setOverwrite(undefined); setProblem(error); }
    } finally { setWorking(false); }
  }

  return <>
    <Panel title={tr('Output files', '输出文件')}>
      <div className="module-stack">
        <div className="workflow-pair">
          <SelectField label={tr('Output type', '输出类型')} options={available} value={kind ?? ''}
            onChange={value => setSelectedOutput(value as Output)} optionLabel={value => value
              ? tr(outputLabels[value as Output][0], outputLabels[value as Output][1]) : tr('No outputs yet', '尚无输出')} />
          <Field label={tr('Output file name', '输出文件名')}><Input value={filename} maxLength={150}
            onChange={(_, data) => setFilename(data.value)} /></Field>
        </div>
        {kind === 'subtitles' && <div className="workflow-pair">
          <SelectField label={tr('Subtitle output format', '字幕输出格式')} value={format}
            options={['SRT', 'VTT', 'ASS']} onChange={value => setFormat(value as SubtitleFormat)} />
        </div>}
        <div className="storage-row">
          <strong>{tr('Output directory', '输出目录')}</strong>
          <OverflowText value={directory ?? (native.desktop ? tr('Choose a folder', '选择文件夹') : tr('Browser downloads', '浏览器下载'))} preserveEnd />
          {native.desktop && <Button icon={<FolderOpen24Regular />} disabled={!native.available || working}
            onClick={() => void browse()}>{tr('Browse output directory', '浏览输出目录')}</Button>}
        </div>
        {products.map(product => <div className="storage-row" key={product.name}>
          <OverflowText value={product.name} />
          <Button appearance="primary" icon={<ArrowDownload24Regular />} disabled={working || !name || (native.desktop && !directory)}
            onClick={() => void write(product)}>{tr('Export file', '导出文件')}</Button>
        </div>)}
        {!products.length && <p>{tr('Add text, timed subtitles, or source media to make a file available.',
          '添加文本、带时间戳的字幕或源媒体后即可导出。')}</p>}
        {working && <Spinner size="tiny" label={tr('Writing output…', '正在写入输出…')} />}
        {problem !== undefined && <p className="form-error" role="alert">{projectMessage(tr, problem)}</p>}
        <div className="action-row">
          <Button onClick={onDownload}>{tr('Download JSON', '下载 JSON')}</Button>
          {written.length > 0 && <Button onClick={() => void exportAction({ kind: 'open' }).catch(setProblem)}>
            {tr('Open Output Folder', '打开输出文件夹')}</Button>}
        </div>
        {(written.length > 0 || history.length > 0) && <ul className="export-list">
          {[...new Set([...written, ...history.map(item => item.path)])].map(path => <li key={path}><OverflowText value={path} preserveEnd /></li>)}
        </ul>}
      </div>
    </Panel>
    <Dialog open={Boolean(overwrite)} onOpenChange={(_, data) => { if (!data.open && !working) setOverwrite(undefined); }}>
      <DialogSurface><DialogBody><DialogTitle>{tr('Replace existing output?', '替换现有输出？')}</DialogTitle>
        <DialogContent>{overwrite?.name}</DialogContent>
        <DialogActions><Button disabled={working} onClick={() => setOverwrite(undefined)}>{tr('Cancel', '取消')}</Button>
          <Button appearance="primary" disabled={working} onClick={() => { if (overwrite) void write(overwrite, true); }}>
            {tr('Replace file', '替换文件')}</Button></DialogActions>
      </DialogBody></DialogSurface>
    </Dialog>
  </>;
}
