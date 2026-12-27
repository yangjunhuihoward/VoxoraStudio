import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Field, Input, SearchBox } from '@fluentui/react-components';
import { Add20Regular } from '@fluentui/react-icons';
import { isProjectTerm, terminologyKey, useProject, type ProjectTerm } from '../project';
import {
  DataTable, downloadFile, FilePicker, LanguageField, languageLabel, Panel, type Translate,
} from '../ui';

type Term = ProjectTerm;
type Entry = Term & { id: number };
const emptyTerm: Term = {
  source: 'English', target: 'Mandarin Chinese', original: '', preferred: '', pronunciation: '', keepOriginal: false,
};
let nextId = 0;

function parseTerms(json: string): Entry[] {
  const data: unknown = JSON.parse(json);
  if (!Array.isArray(data) || !data.every(isProjectTerm)) throw new Error('Invalid terminology library');
  return toEntries(data);
}

function toEntries(terms: readonly Term[]) {
  return terms.map(term => ({ ...term, id: nextId++ }));
}

function encodeTerms(entries: Entry[]) {
  return JSON.stringify(entries.map(({ id: _id, ...term }) => term), null, 2);
}

export function Terminology({ tr }: { tr: Translate }) {
  const { terms, setTerms, native } = useProject();
  const [library, setLibrary] = useState(() => ({ entries: toEntries(terms), changed: false }));
  const [draft, setDraft] = useState<Term>(emptyTerm);
  const [editing, setEditing] = useState<number>();
  const [editorOpen, setEditorOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [failed, setFailed] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false);
  const [fileName, setFileName] = useState<string>();
  const editor = useRef<HTMLFormElement>(null);
  const search = query.trim().toLocaleLowerCase();
  const visible = library.entries.filter(term => [term.original, term.preferred, term.pronunciation, term.translation ?? '', term.notes ?? '']
    .some(text => text.toLocaleLowerCase().includes(search)));
  const valid = Boolean(draft.original.trim() && (draft.keepOriginal || draft.preferred.trim()));

  useEffect(() => {
    if (editorOpen) editor.current?.scrollIntoView({ block: 'nearest' });
  }, [editorOpen, editing]);

  useEffect(() => {
    if (!library.changed) return;
    setTerms(library.entries.map(({ id: _id, ...term }) => term));
    if (!native.demo) return;
    try {
      localStorage.setItem(terminologyKey, encodeTerms(library.entries));
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }, [library, setTerms, native.demo]);

  function editField<K extends keyof Term>(field: K, value: Term[K]) {
    setDraft(previous => ({ ...previous, [field]: value }));
  }

  function resetForm() {
    setEditing(undefined);
    setDraft(emptyTerm);
    setEditorOpen(false);
  }

  function saveTerm() {
    if (!valid) return;
    const term = { ...draft, original: draft.original.trim(), preferred: draft.preferred.trim() };
    if (editing === undefined) {
      const entry = { ...term, id: nextId++ };
      setLibrary(previous => ({ entries: [...previous.entries, entry], changed: true }));
    } else {
      setLibrary(previous => ({
        entries: previous.entries.map(entry => entry.id === editing ? { ...term, id: editing } : entry),
        changed: true,
      }));
    }
    resetForm();
  }

  function deleteTerm(id: number) {
    setLibrary(previous => ({ entries: previous.entries.filter(entry => entry.id !== id), changed: true }));
    if (editing === id) resetForm();
  }

  async function importTerms(file: File) {
    try {
      const entries = parseTerms((await file.text()).replace(/^\uFEFF/, ''));
      setLibrary(previous => ({ entries: [...previous.entries, ...entries], changed: true }));
      setFileName(file.name);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  return (
    <>
      <Panel title={tr('Terminology library', '自定义术语库')}>
        <div className="module-stack">
          {!native.active && !native.demo && <small>{tr('Open a project to edit its terminology.', '请打开项目以编辑其术语。')}</small>}
          <div className="workspace-toolbar">
            <SearchBox aria-label={tr('Search terms', '搜索术语')} placeholder={tr('Search terms', '搜索术语')} value={query} onChange={(_, data) => setQuery(data.value)} />
            <Button appearance="primary" icon={<Add20Regular />} disabled={!native.active && !native.demo} aria-expanded={editorOpen} onClick={() => {
              setDraft(emptyTerm);
              setEditing(undefined);
              setEditorOpen(true);
            }}>{tr('Add term', '添加术语')}</Button>
            {(native.active || native.demo) && <FilePicker label={tr('Import JSON', '导入 JSON')} accept=".json" fileName={fileName} onFile={importTerms} />}
            <Button disabled={!library.entries.length} onClick={() => downloadFile('voxora-terminology.json', encodeTerms(library.entries), 'application/json')}>
              {tr('Export JSON', '导出 JSON')}
            </Button>
          </div>
          <DataTable columns={[tr('Original term', '原始术语'), tr('Preferred translation', '首选译法'), tr('Pronunciation', '发音'), tr('Preservation', '保留规则'), tr('Actions', '操作')]} empty={search ? tr('No matching terms.', '没有匹配的术语。') : tr('No terms added.', '尚未添加术语。')}>
            {visible.length ? visible.map(term => (
              <tr key={term.id}>
                <th scope="row">
                  {term.original}
                  <small className="block">{languageLabel(term.source, tr)} → {languageLabel(term.target, tr)}</small>
                </th>
                <td>{term.preferred || '—'}</td>
                <td>{term.pronunciation || '—'}</td>
                <td>{term.keepOriginal ? tr('Do not translate', '不翻译') : '—'}</td>
                <td>
                  <div className="action-row">
                    <Button size="small" appearance="subtle" aria-label={tr(`Edit ${term.original}`, `编辑 ${term.original}`)} onClick={() => {
                      const { id, ...values } = term;
                      setDraft(values);
                      setEditing(id);
                      setEditorOpen(true);
                    }}>{tr('Edit', '编辑')}</Button>
                    <Button size="small" appearance="subtle" aria-label={tr(`Delete ${term.original}`, `删除 ${term.original}`)} onClick={() => deleteTerm(term.id)}>
                      {tr('Delete', '删除')}
                    </Button>
                  </div>
                </td>
              </tr>
            )) : undefined}
          </DataTable>
          {failed && <p role="alert" className="form-error">{tr('Use a valid Voxora terminology JSON file.', '请使用有效的 Voxora 术语库 JSON 文件。')}</p>}
          {storageFailed && <p role="alert" className="form-error">{tr('Browser storage is unavailable. Export the library to keep a copy.', '浏览器存储不可用。请导出术语库以保留副本。')}</p>}
        </div>
      </Panel>
      {editorOpen && <Panel title={editing === undefined ? tr('Add term', '添加术语') : tr('Edit term', '编辑术语')}>
        <form ref={editor} className="module-stack" onSubmit={event => { event.preventDefault(); saveTerm(); }}>
          <div className="form-grid">
            <LanguageField label={tr('Source language', '源语言')} value={draft.source} onChange={value => editField('source', value)} tr={tr} />
            <LanguageField label={tr('Target language', '目标语言')} value={draft.target} onChange={value => editField('target', value)} tr={tr} />
          </div>
          <Field label={tr('Original term', '原始术语')} required>
            <Input value={draft.original} onChange={(_, data) => editField('original', data.value)} />
          </Field>
          <Field label={tr('Preferred translation', '首选译法')} required={!draft.keepOriginal}>
            <Input disabled={draft.keepOriginal} value={draft.preferred} onChange={(_, data) => editField('preferred', data.value)} />
          </Field>
          <Field label={tr('Pronunciation rule', '发音规则')}>
            <Input value={draft.pronunciation} onChange={(_, data) => editField('pronunciation', data.value)} />
          </Field>
          {native.active && <>
            <Field label={tr('Translation', '翻译')}><Input value={draft.translation ?? ''}
              onChange={(_, data) => editField('translation', data.value)} /></Field>
            <Field label={tr('Notes', '备注')}><Input value={draft.notes ?? ''}
              onChange={(_, data) => editField('notes', data.value)} /></Field>
          </>}
          <Checkbox label={tr('Do not translate', '不翻译')} checked={draft.keepOriginal} onChange={(_, data) => editField('keepOriginal', data.checked === true)} />
          <div className="action-row">
            <Button type="submit" appearance="primary" disabled={!valid}>
              {editing === undefined ? tr('Add term', '添加术语') : tr('Save changes', '保存修改')}
            </Button>
            <Button onClick={resetForm}>{tr('Cancel editing', '取消编辑')}</Button>
          </div>
        </form>
      </Panel>}
    </>
  );
}
