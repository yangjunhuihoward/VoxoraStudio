import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Button, Checkbox, Field, Input, Textarea } from '@fluentui/react-components';
import { Add20Regular, Delete20Regular } from '@fluentui/react-icons';
import { newCue, readCues, type Cue } from '../timedText';
import { FilePicker, type Translate } from '../ui';
import { EditorViewport } from '../workspace';

type CueSetter = Dispatch<SetStateAction<Cue[]>>;

export function CueImport({ label, allowPlainText = false, setCues, tr }: {
  label: string;
  allowPlainText?: boolean;
  setCues: CueSetter;
  tr: Translate;
}) {
  const [fileName, setFileName] = useState<string>();
  const [failed, setFailed] = useState(false);
  const latestRead = useRef(0);

  async function importFile(file: File) {
    const request = ++latestRead.current;
    try {
      const cues = readCues(await file.text(), allowPlainText && /\.txt$/i.test(file.name));
      if (request !== latestRead.current) return;
      if (!cues) throw new Error('Invalid cue data');
      setCues(previous => [...previous, ...cues]);
      setFileName(file.name);
      setFailed(false);
    } catch {
      if (request === latestRead.current) setFailed(true);
    }
  }

  return (
    <>
      <FilePicker label={label} accept={allowPlainText ? '.txt,.srt,.vtt' : '.srt,.vtt'} fileName={fileName} onFile={importFile} />
      {failed && <p role="alert" className="form-error">{tr('Unable to read that file. Check its format and timestamps.', '无法读取该文件。请检查文件格式和时间戳。')}</p>}
    </>
  );
}

export function TimedEditor({ cues, setCues, bilingual, selection, onSelect, tr }: {
  cues: Cue[];
  setCues: CueSetter;
  bilingual?: boolean;
  selection?: ReadonlySet<string>;
  onSelect?: (id: string, checked: boolean) => void;
  tr: Translate;
}) {
  function edit(id: string, field: 'start' | 'end' | 'text' | 'translation', value: string) {
    setCues(previous => previous.map(cue => cue.id === id ? { ...cue, [field]: value } : cue));
  }

  return (
    <div className="module-stack">
      {cues.length > 0 && <small>{tr('Use HH:MM:SS.mmm for timestamps.', '时间戳格式为 HH:MM:SS.mmm。')}</small>}
      {cues.length > 0 && <EditorViewport label={tr('Timed segments', '带时间戳的片段')}><div className="module-stack">
      {cues.map((cue, index) => (
        <fieldset className="cue" key={cue.id}>
          <legend>{tr(`Segment ${index + 1}`, `片段 ${index + 1}`)}</legend>
          <div className="cue-toolbar">
            <Field label={tr('Start time', '开始时间')}>
              <Input placeholder="00:00:00.000" value={cue.start} onChange={(_, data) => edit(cue.id, 'start', data.value)} />
            </Field>
            <Field label={tr('End time', '结束时间')}>
              <Input placeholder="00:00:00.000" value={cue.end} onChange={(_, data) => edit(cue.id, 'end', data.value)} />
            </Field>
            {onSelect && <Checkbox label={tr('Select segment', '选择片段')} checked={selection?.has(cue.id)} onChange={(_, data) => onSelect(cue.id, data.checked === true)} />}
            <Button
              appearance="subtle"
              icon={<Delete20Regular />}
              aria-label={tr(`Delete segment ${index + 1}`, `删除片段 ${index + 1}`)}
              title={tr('Delete segment', '删除片段')}
              onClick={() => {
                onSelect?.(cue.id, false);
                setCues(previous => previous.filter(item => item.id !== cue.id));
              }}
            />
          </div>
          <Field label={tr('Text', '文本')}>
            <Textarea value={cue.text} resize="vertical" onChange={(_, data) => edit(cue.id, 'text', data.value)} />
          </Field>
          {bilingual && (
            <Field label={tr('Translation', '译文')}>
              <Textarea value={cue.translation} resize="vertical" onChange={(_, data) => edit(cue.id, 'translation', data.value)} />
            </Field>
          )}
        </fieldset>
      ))}
      </div></EditorViewport>}
      <Button className="justify-self-start" icon={<Add20Regular />} onClick={() => setCues(previous => [...previous, newCue()])}>
        {tr('Add segment', '添加片段')}
      </Button>
    </div>
  );
}
