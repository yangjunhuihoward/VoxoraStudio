import { useEffect, useState } from 'react';
import { Button, Field, Input, Textarea } from '@fluentui/react-components';
import { createSegment, useProject } from '../project';
import { projectCall, type RevisionInfo, type Segment, type TranscriptKind } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { readCues, timeInMilliseconds } from '../timedText';
import { FilePicker, type Translate } from '../ui';
import { EmptyState } from '../workspace';

const stageLabels = {
  source: ['Source', '原始'], corrected: ['Corrected', '校正'], polished: ['Polished', '润色'], translated: ['Translated', '翻译'],
} as const;

function TranscriptHistory({ tr, project, revision }: { tr: Translate; project: string; revision: number }) {
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<RevisionInfo[]>([]);
  const [selected, setSelected] = useState<string>();
  const [segments, setSegments] = useState<Segment[]>([]);
  const [segmentOffset, setSegmentOffset] = useState(0);
  const [problem, setProblem] = useState<unknown>();
  useEffect(() => {
    let current = true;
    void projectCall('revisions', { project, offset }).then(result => { if (current) setRows(result); },
      error => { if (current) setProblem(error); });
    return () => { current = false; };
  }, [project, revision, offset]);
  useEffect(() => {
    if (!selected) return;
    let current = true;
    void projectCall('revision', { project, revision: selected, offset: segmentOffset }).then(
      result => { if (current) setSegments(result); }, error => { if (current) setProblem(error); },
    );
    return () => { current = false; };
  }, [project, selected, segmentOffset]);
  return <div className="module-stack">
    {!rows.length && <small>{tr('No saved transcript revisions.', '没有已保存的转录版本。')}</small>}
    {rows.map(row => <div className="action-row" key={row.id}>
      <Button size="small" aria-pressed={row.id === selected} onClick={() => { setSelected(row.id); setSegments([]); setSegmentOffset(0); }}>
        {tr(stageLabels[row.stage][0], stageLabels[row.stage][1])} · {row.language} · {tr('Revision', '版本')} {row.sequence}
      </Button>
      <small>{new Date(row.created_at).toLocaleString(document.documentElement.lang)}</small>
    </div>)}
    {(offset > 0 || rows.length === 50) && <div className="action-row">
      <Button disabled={!offset} onClick={() => setOffset(offset - 50)}>{tr('Previous revisions', '上一页版本')}</Button>
      <Button disabled={rows.length < 50} onClick={() => setOffset(offset + 50)}>{tr('More revisions', '更多版本')}</Button>
    </div>}
    {selected && <div>
      {rows.find(row => row.id === selected)?.input_revision_id && <small>
        {tr('Input revision', '输入版本')} · {rows.find(row => row.id === selected)?.input_revision_id}
      </small>}
      <ol start={segmentOffset + 1}>{segments.map(segment => <li key={segment.id}>{segment.text}</li>)}</ol>
      {(segmentOffset > 0 || segments.length === 50) && <div className="action-row">
        <Button disabled={!segmentOffset} onClick={() => setSegmentOffset(segmentOffset - 50)}>{tr('Previous segments', '上一页片段')}</Button>
        <Button disabled={segments.length < 50} onClick={() => setSegmentOffset(segmentOffset + 50)}>{tr('More segments', '更多片段')}</Button>
      </div>}
    </div>}
    {problem !== undefined && <p className="form-error" role="alert">{projectMessage(tr, problem)}</p>}
  </div>;
}

export function PersistentTranscript({ tr, stage, label }: {
  tr: Translate; stage: Exclude<TranscriptKind, 'source'>; label: string;
}) {
  const project = useProject();
  const { native, getTranscript, updateTranscript } = project;
  const sourceText = native.active?.draft.source_entry ?? '';
  const [problem, setProblem] = useState<unknown>();
  const [showHistory, setShowHistory] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selection, setSelection] = useState<{ id: string; position: number }>();
  const original = getTranscript('source');
  const output = getTranscript(stage);
  const inherited = stage === 'corrected' ? original : stage === 'polished' ? getTranscript('corrected') ?? original
    : getTranscript('polished') ?? getTranscript('corrected') ?? original;
  const segments = output?.segments ?? inherited?.segments ?? [];
  const saved = new Set(native.active?.saved.transcripts.find(item => item.id === output?.id)?.segments.map(item => item.id));
  const parentIds = (segment: Segment): string[] => saved.has(segment.id) ? [segment.id] : segment.lineage;
  const pageSize = 60;
  const pageStart = Math.min(offset, Math.max(0, Math.floor((segments.length - 1) / pageSize) * pageSize));

  if (!native.active) return <EmptyState>{tr('Open or create a project to edit a persistent transcript.', '打开或创建项目以编辑持久化转录。')}</EmptyState>;

  function addOriginal(text: string) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!lines.length || lines.length > 5000 || lines.some(line => line.length > 16384)) {
      setProblem('invalid_request');
      return;
    }
    updateTranscript('source', () => lines.map(createSegment));
    native.edit(draft => ({ ...draft, source_entry: '' }));
    setProblem(undefined);
  }

  function change(id: string, patch: Partial<Segment>) {
    updateTranscript(stage, rows => rows.map(row => row.id === id ? { ...row, ...patch } : row));
  }

  function split(id: string, position: number) {
    updateTranscript(stage, rows => rows.flatMap(row => {
      if (row.id !== id || position <= 0 || position >= row.text.length) return [row];
      const lineage = parentIds(row);
      return [
        { ...createSegment(row.text.slice(0, position).trimEnd()), lineage },
        { ...createSegment(row.text.slice(position).trimStart()), lineage },
      ];
    }));
  }

  function merge(id: string) {
    updateTranscript(stage, rows => {
      const index = rows.findIndex(row => row.id === id);
      const first = rows[index], next = rows[index + 1];
      if (!first || !next) return rows;
      const start = first.start_ms === null || next.start_ms === null ? null : Math.min(first.start_ms, next.start_ms);
      const end = first.end_ms === null || next.end_ms === null ? null : Math.max(first.end_ms, next.end_ms);
      const merged = { ...createSegment(`${first.text} ${next.text}`.trim()), start_ms: start, end_ms: end,
        lineage: [...new Set([...parentIds(first), ...parentIds(next)])] };
      return [...rows.slice(0, index), merged, ...rows.slice(index + 2)];
    });
  }

  const timestamp = (value: string) => value === '' ? null : Number(value);
  return <div className="module-stack">
    {!original && <div className="module-stack">
      <Field label={tr('Original transcript text', '原始转录文本')}>
        <Textarea value={sourceText} maxLength={16384}
          onChange={(_, data) => native.edit(draft => ({ ...draft, source_entry: data.value }))} />
      </Field>
      <div className="action-row">
        <Button disabled={!sourceText.trim()} onClick={() => addOriginal(sourceText)}>{tr('Add original transcript', '添加原始转录')}</Button>
        <FilePicker label={tr('Import transcript TXT', '导入 TXT 转录')} accept=".txt,text/plain" onFile={file => {
          if (file.size > 4 * 1024 * 1024) { setProblem('payload_too_large'); return; }
          void file.text().then(addOriginal, () => setProblem('invalid_request'));
        }} />
        <FilePicker label={tr('Import timed source (SRT or VTT)', '导入带时间戳的原文（SRT 或 VTT）')}
          accept=".srt,.vtt" onFile={file => {
            if (file.size > 4 * 1024 * 1024) { setProblem('payload_too_large'); return; }
            void file.text().then(text => {
              const cues = readCues(text, false);
              if (!cues || cues.length > 5000 || cues.some(cue => cue.text.length > 16384)) {
                setProblem('invalid_request');
                return;
              }
              const segments = cues.map(cue => ({
                ...createSegment(cue.text), start_ms: timeInMilliseconds(cue.start), end_ms: timeInMilliseconds(cue.end),
              })).sort((left, right) => (left.start_ms ?? 0) - (right.start_ms ?? 0));
              updateTranscript('source', () => segments);
              native.edit(draft => ({ ...draft, source_entry: '' }));
            }, () => setProblem('invalid_request'));
          }} />
      </div>
    </div>}
    <div className="editor-columns column-headings"><span>{tr('Original transcript', '原始文本')}</span><span>{label}</span></div>
    {!segments.length && <EmptyState>{tr('This transcript is empty.', '此转录为空。')}</EmptyState>}
    {segments.slice(pageStart, pageStart + pageSize).map((row, index) => {
      const ancestor = original?.segments.find(item => item.id === row.id || row.lineage.includes(item.id));
      const text = !output && stage === 'translated' ? '' : row.text;
      const number = pageStart + index + 1;
      return <div className="editor-columns segment" key={row.id}>
        <div><p>{ancestor?.text ?? '—'}</p>
          {ancestor?.start_ms !== null && ancestor?.start_ms !== undefined && <small>{ancestor.start_ms}–{ancestor.end_ms} ms</small>}
        </div>
        <div className="transcript-output module-stack">
          <Textarea aria-label={tr(`Output segment ${number}`, `输出片段 ${number}`)} value={text} resize="vertical"
            onChange={(_, data) => change(row.id, { text: data.value })}
            onSelect={event => {
              const position = event.currentTarget.selectionStart;
              setSelection({ id: row.id, position });
            }} />
          <div className="form-grid">
            <Field label={tr('Start (ms)', '开始（毫秒）')}><Input type="number" min={0} step={1}
              value={String(row.start_ms ?? '')} onChange={(_, data) => change(row.id, { start_ms: timestamp(data.value) })} /></Field>
            <Field label={tr('End (ms)', '结束（毫秒）')}><Input type="number" min={0} step={1}
              value={String(row.end_ms ?? '')} onChange={(_, data) => change(row.id, { end_ms: timestamp(data.value) })} /></Field>
          </div>
          <div className="action-row">
            <Button size="small" disabled={selection?.id !== row.id || selection.position <= 0 || selection.position >= text.length}
              onClick={() => { if (selection?.id === row.id) split(row.id, selection.position); }}>{tr('Split at cursor', '在光标处拆分')}</Button>
            <Button size="small" disabled={number >= segments.length} onClick={() => merge(row.id)}>{tr('Merge with next', '与下一片段合并')}</Button>
          </div>
        </div>
      </div>;
    })}
    <div className="action-row">
      <Button onClick={() => updateTranscript(stage, rows => [...rows, createSegment('')])}>{tr('Add segment', '添加片段')}</Button>
      {segments.length > pageSize && <>
        <Button disabled={!pageStart} onClick={() => setOffset(pageStart - pageSize)}>{tr('Previous segments', '上一页片段')}</Button>
        <Button disabled={pageStart + pageSize >= segments.length} onClick={() => setOffset(pageStart + pageSize)}>
          {tr('More segments', '更多片段')}
        </Button>
      </>}
    </div>
    {problem !== undefined && <p role="alert" className="form-error">{projectMessage(tr, problem)}</p>}
    {native.desktop && <Button className="justify-self-start" aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)}>
      {tr('Transcript revision history', '转录版本历史')}
    </Button>}
    {showHistory && <TranscriptHistory tr={tr} project={native.active.info.id} revision={native.active.info.revision} />}
  </div>;
}
