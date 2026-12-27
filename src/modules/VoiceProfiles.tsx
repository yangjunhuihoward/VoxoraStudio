import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Field, Input, Textarea } from '@fluentui/react-components';
import { Dismiss20Regular, FolderOpen20Regular } from '@fluentui/react-icons';
import { useProject } from '../project';
import { mediaUrl, pickVoice, projectCall, type Asset, type ReferenceAudio, type VoiceChoice, type VoiceEdit, type VoiceReference } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { languageLabel, languages, Panel, SelectField, type Translate } from '../ui';
import { PanelGrid } from '../workspace';
import { AudioPlayback } from './AudioPlayback';
import { WorkspaceTabs } from '../WorkspaceTabs';
import { RecordingPanel } from './RecordingPanel';
import { TrimTranscriptReview, VoiceReferenceEditor } from './VoiceReferenceEditor';

const voiceUpdate = 'voxora-voices-updated';
const referenceLanguages = [...languages.map(value => value === 'Mandarin Chinese' ? 'Chinese (Mandarin)' : value), 'Chinese (Cantonese)',
  'Arabic', 'Hindi', 'Other'];
const deviceName = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])$/i;

function validName(value: string) {
  return Boolean(value && value.trim() === value && !value.endsWith('.') &&
    !/[<>:"/\\|?*\u0000-\u001f]/.test(value) && !deviceName.test(value.split('.')[0].trimEnd()));
}

function referenceLanguage(value: string, tr: Translate) {
  if (value === 'Chinese (Cantonese)') return tr(value, '粤语');
  if (value === 'Chinese (Mandarin)') return tr(value, '普通话');
  if (value === 'Arabic') return tr(value, '阿拉伯语');
  if (value === 'Hindi') return tr(value, '印地语');
  if (value === 'Other') return tr(value, '其他');
  return languageLabel(value, tr);
}

export function useSavedVoices(verified = false, enabled = true) {
  const { native } = useProject();
  const [voices, setVoices] = useState<VoiceChoice[]>([]);
  const [problem, setProblem] = useState<unknown>();
  const [loaded, setLoaded] = useState(false);
  const version = useRef(0);
  const refresh = useCallback(async () => {
    if (!native.available || !enabled) return;
    const request = ++version.current;
    try {
      const value = await projectCall(verified ? 'verified_voice_profiles' : 'voice_profiles', {});
      if (version.current === request) { setVoices(value); setLoaded(true); setProblem(undefined); }
    } catch (error) { if (version.current === request) setProblem(error); }
  }, [native.available, verified, enabled]);
  useEffect(() => {
    const load = () => void refresh();
    load();
    window.addEventListener(voiceUpdate, load);
    return () => { version.current++; window.removeEventListener(voiceUpdate, load); };
  }, [refresh]);
  async function browse() {
    if (!native.available) return;
    setProblem(undefined);
    try {
      const result = await pickVoice({ kind: 'voice_profile' });
      if (result) {
        window.dispatchEvent(new Event(voiceUpdate));
        await refresh();
      }
      return result?.id;
    } catch (error) { setProblem(error); }
  }
  return { voices, problem, browse, loaded, refresh };
}

function useVoiceDirectory(available: boolean) {
  const [path, setPath] = useState('');
  const explicitPath = useRef(false);
  const [check, setCheck] = useState<{ path: string; error?: unknown }>();
  const [problem, setProblem] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const locked = useRef(false);
  useEffect(() => {
    if (!available) return;
    let current = true;
    void projectCall('voice_location', {}).then(value => {
      if (current) setPath(previous => previous || value.directory);
    }, error => { if (current) setProblem(error); });
    return () => { current = false; };
  }, [available]);
  useEffect(() => {
    if (!available || !path) return;
    let current = true;
    const timer = setTimeout(() => {
      void projectCall('validate_voice_location', { path }).then(() => {
        if (current) setCheck({ path });
      }, error => { if (current) setCheck({ path, error }); });
    }, 200);
    return () => { current = false; clearTimeout(timer); };
  }, [available, path]);
  async function browse(chinese: boolean) {
    setProblem(undefined);
    try {
      const selection = await pickVoice({ kind: 'voice_directory', chinese, path: explicitPath.current ? path : '' });
      if (selection) { explicitPath.current = true; setPath(selection.directory); }
    } catch (error) { setProblem(error); }
  }
  function reserve() {
    if (locked.current) return false;
    locked.current = true;
    setSaving(true);
    return true;
  }
  function release() {
    locked.current = false;
    setSaving(false);
  }
  return { path, setPath: (value:string) => { explicitPath.current = true; setPath(value); }, browse, saving, reserve, release, valid: Boolean(path && check?.path === path && !check.error),
    error: problem ?? (check?.path === path ? check?.error : undefined) };
}

function useReference(project?: string, asset?: Asset, cleanup = false) {
  const [result, setResult] = useState<{ id: string; playback?: string; audio?: ReferenceAudio; error?: unknown }>();
  const id = asset?.id;
  const ready = asset?.availability === 'ready';
  useEffect(() => {
    if (!project || !id || !ready) return;
    let current = true;
    const request = cleanup ? projectCall('prepare_voice_audio', { project, asset: id })
      : projectCall('voice_audio', { project, asset: id }).then(audio => ({ ...audio, asset_id: id }));
    void request.then(audio => {
      if (current) setResult({ id, playback: audio.asset_id, audio });
    }, error => { if (current) setResult({ id, error }); });
    return () => { current = false; };
  }, [project, id, ready, cleanup]);
  return ready && result?.id === id ? result : undefined;
}

function ReferencePlayback({ tr, visible, url, audio, selected, problem, clear, children }: {
  tr: Translate; visible: boolean; url?: string; audio?: ReferenceAudio; selected: boolean;
  problem?: unknown; clear: () => void; children?: React.ReactNode;
}) {
  const clearButton = <Button icon={<Dismiss20Regular />} onClick={clear}>
    {tr('Clear Current Audio', '清除当前音频')}</Button>;
  return <Panel title={tr('Reference Audio Playback', '参考音频回放')} className="voice-reference-panel">
    <div className="module-stack">
      {!selected && <p className="empty-state">{tr('Your reference audio will appear here.', '参考音频将显示在此处。')}</p>}
      {selected && !url && !problem && !children && <p role="status">{tr('Checking reference audio…', '正在检查参考音频…')}</p>}
      {problem !== undefined && <p role="alert">{projectMessage(tr, problem)}</p>}
      {url && <AudioPlayback tr={tr} visible={visible} url={url} audio={audio} className="voice-waveform" hideVolume action={clearButton}
        label={tr('Reference audio', '????')} seekLabel={tr('Seek reference audio', '??????')} />}
      {children}
      {selected && !url && !children && <div className="action-row">{clearButton}</div>}
    </div>
  </Panel>;
}

function CreateVoiceProfile({ tr, source, project, asset, audio, directory, cleanup = false, edited }: {
  tr: Translate; source: 'recorded' | 'imported'; project?: string; asset?: Asset; audio?: ReferenceAudio;
  directory: ReturnType<typeof useVoiceDirectory>; cleanup?: boolean; edited?: VoiceReference;
}) {
  const { native } = useProject();
  const [name, setName] = useState('');
  const [language, setLanguage] = useState('English');
  const [reference, setReference] = useState('');
  const [reviewedAsset, setReviewedAsset] = useState<string>();
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const [saved, setSaved] = useState<{ location: string; indexed: boolean }>();
  const correctName = validName(name);
  const ready = Boolean(project && asset && audio && native.available && correctName && language &&
    reference.trim() && directory.valid && !directory.saving && (!edited || reviewedAsset === edited.asset_id));
  async function save() {
    if (!ready || !project || !asset || !directory.reserve()) return;
    setWorking(true);
    setProblem(undefined);
    setSaved(undefined);
    try {
      setSaved(await projectCall('save_portable_voice', { payload: { name, language, reference_text: reference,
        directory: directory.path, project_id: project, asset_id: asset.id, source_type: source, clean_reference: cleanup,
        edited_asset_id: edited?.asset_id } }));
      window.dispatchEvent(new Event(voiceUpdate));
    } catch (error) { setProblem(error); }
    finally { directory.release(); setWorking(false); }
  }
  return <Panel title={tr('Create Voice Profile', '创建声音档案')}>
    <div className="module-stack">
      <div className="workflow-pair">
        <Field label={tr('Profile Name', '档案名称')} required validationState={name && !correctName ? 'error' : 'none'}
          validationMessage={name && !correctName ? projectMessage(tr, 'voice_name_invalid') : undefined}>
          <Input value={name} maxLength={160} onChange={(_, data) => { setName(data.value); setSaved(undefined); }} />
        </Field>
        <SelectField label={tr('Reference Language', '参考语言')} value={language} options={referenceLanguages}
          optionLabel={value => referenceLanguage(value, tr)} onChange={setLanguage} />
      </div>
      <Field label={tr('Reference Text', '参考文本')} required hint={<span className="voice-text-hint">
        <span>{edited ? tr('Reference text must match the edited audio.', '参考文本必须与编辑后的音频一致。')
          : tr('Reference text must match the original recording.', '参考文本必须与原始录音一致。')}</span>
        <span>{tr(`${[...reference].length} characters`, `${[...reference].length} 个字符`)}</span>
      </span>}>
        <Textarea rows={5} resize="vertical" maxLength={16_384} value={reference}
          placeholder={tr('Enter the exact words spoken in your reference audio.', '请输入参考音频中实际说出的原文。')}
          onChange={(_, data) => { setReference(data.value); setSaved(undefined); setReviewedAsset(undefined); }} />
      </Field>
      {project && edited && <TrimTranscriptReview key={edited.asset_id} tr={tr} project={project} asset={edited.asset_id}
        reviewed={reviewedAsset === edited.asset_id} review={checked => setReviewedAsset(checked ? edited.asset_id : undefined)}
        updateText={text => { setReference(text); setSaved(undefined); }} />}
      <Field label={tr('Save Location', '保存位置')} required validationState={directory.error ? 'error' : 'none'}
        validationMessage={directory.error ? projectMessage(tr, directory.error) : undefined}>
        <div className="voice-location-row">
          <Input aria-label={tr('Save Location', '保存位置')} value={directory.path} disabled={!native.available || directory.saving}
            onChange={(_, data) => { directory.setPath(data.value); setSaved(undefined); }} />
          <Button icon={<FolderOpen20Regular />} disabled={!native.available || directory.saving}
            onClick={() => void directory.browse(tr('en', 'zh') === 'zh')}>{tr('Browse...', '浏览…')}</Button>
        </div>
      </Field>
      <div className="voice-save-row">
        <small>{tr('Voice profiles are stored locally on your computer.', '声音档案存储在您的计算机上。')}</small>
        <Button appearance="primary" disabled={!ready} onClick={() => void save()}>{working
          ? tr('Saving…', '正在保存…') : tr('Save Voice Profile', '保存声音档案')}</Button>
      </div>
      {!native.desktop && <small>{tr('Saving a local voice profile requires the desktop application.', '保存本地声音档案需要桌面应用。')}</small>}
      {saved && <p role="status" className="voice-path">{tr('Voice profile saved.', '声音档案已保存。')} {saved.location}
        {!saved.indexed && <> {tr('Use Browse Voice Profile in a studio to open this profile.', '请在工作室通过浏览声音档案打开此档案。')}</>}</p>}
      {problem !== undefined && <p role="alert">{projectMessage(tr, problem)}</p>}
    </div>
  </Panel>;
}

function EditVoiceProfile({ tr, project, profile, visible, close }: {
  tr: Translate; project: string; profile: VoiceEdit; visible: boolean; close: () => void;
}) {
  const [revision, setRevision] = useState(profile.revision);
  const [base, setBase] = useState(profile.current);
  const [current, setCurrent] = useState(profile.current);
  const [reference, setReference] = useState(profile.text);
  const [baseText, setBaseText] = useState(profile.text);
  const [reviewed, setReviewed] = useState(false);
  const [restore, setRestore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>();
  const changed = current.asset_id !== base.asset_id;
  const clear = () => { setCurrent(base); setReference(baseText); setReviewed(false); setRestore(false); setSaved(false); };
  async function save() {
    if (saving || !reviewed || !reference.trim() || (!changed && reference === baseText)) return;
    setSaving(true);
    setError(undefined);
    try {
      const result = await projectCall('update_voice_reference', { profile: profile.id, payload: {
        project_id: project, asset_id: current.asset_id, revision, reference_text: reference,
      } });
      setRevision(result.revision);
      setBase(current);
      setBaseText(reference);
      setReviewed(false);
      setSaved(true);
      window.dispatchEvent(new Event(voiceUpdate));
    } catch (failure) { setError(failure); }
    finally { setSaving(false); }
  }
  return <PanelGrid>
    <Panel title={profile.name} className="voice-recording-panel">
      <div className="module-stack">
        <Field label={tr('Reference Text', '参考文本')}><Textarea rows={4} maxLength={16_384} value={reference}
          disabled={saving} onChange={(_, data) => { setReference(data.value); setReviewed(false); setSaved(false); }} /></Field>
        {(changed || reference !== baseText) && <TrimTranscriptReview key={current.asset_id} tr={tr}
          project={project} asset={current.asset_id} reviewed={reviewed} review={setReviewed} updateText={setReference}
          manualOnly={!changed || restore} />}
        <div className="action-row">
          <Button appearance="primary" disabled={saving || !reviewed || !reference.trim() || (!changed && reference === baseText)}
            onClick={() => void save()}>{tr('Save Changes', '保存更改')}</Button>
          <Button disabled={saving} onClick={close}>{tr('Close Editor', '关闭编辑器')}</Button>
        </div>
        {saved && <p role="status">{tr('Voice profile updated.', '声音档案已更新。')}</p>}
        {error !== undefined && <p role="alert">{projectMessage(tr, error)}</p>}
      </div>
    </Panel>
    <ReferencePlayback tr={tr} visible={visible} selected clear={clear}>
      <VoiceReferenceEditor tr={tr} project={project} current={current} original={profile.original} visible={visible}
        disabled={saving} clear={clear} reset={clear} applied={(audio, restored) => {
          setCurrent(audio); setReviewed(false); setSaved(false);
          setRestore(restored && Boolean(profile.original_text));
          if (restored && profile.original_text) setReference(profile.original_text);
        }} />
    </ReferencePlayback>
  </PanelGrid>;
}

export function SaveVoiceForm({ tr }: { tr: Translate }) {
  const { native } = useProject();
  const asset = native.selected;
  const project = native.active?.info.id;
  const sample = useReference(project, asset?.mime.startsWith('audio/') ? asset : undefined);
  const directory = useVoiceDirectory(native.available);
  return <CreateVoiceProfile tr={tr} source="recorded" project={project} asset={asset} audio={sample?.audio} directory={directory} />;
}

type VoiceTab = 'record' | 'import';

function rememberedAudio(project: string, tab: VoiceTab) {
  try { return localStorage.getItem(`voxora-studio.voice-audio.${project}.${tab}`); }
  catch { return null; }
}

export function VoiceProfiles({ tr, visible }: { tr: Translate; visible: boolean }) {
  const { native } = useProject();
  const [tab, setTab] = useState<VoiceTab>('record');
  const [choices, setChoices] = useState<Partial<Record<VoiceTab, { project: string; id: string }>>>({});
  const [localFile, setLocalFile] = useState<File>();
  const [localUrl, setLocalUrl] = useState<string>();
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<unknown>();
  const [existing, setExisting] = useState<VoiceEdit>();
  const [edits, setEdits] = useState<Partial<Record<VoiceTab, { source: string; audio: VoiceReference }>>>({});
  const directory = useVoiceDirectory(native.available);
  const owns = native.workspace === 'voice';
  const project = owns ? native.active?.info.id : undefined;

  useEffect(() => {
    if (!localFile) { setLocalUrl(undefined); return; }
    const url = URL.createObjectURL(localFile);
    setLocalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [localFile]);

  function remember(id: string, slot: VoiceTab, asset: string) {
    setChoices(previous => ({ ...previous, [slot]: { project: id, id: asset } }));
    try { localStorage.setItem(`voxora-studio.voice-audio.${id}.${slot}`, asset); } catch {}
  }
  function chosen(slot: VoiceTab) {
    if (!project) return undefined;
    const choice = choices[slot];
    const stored = choice?.project === project ? choice.id : rememberedAudio(project, slot);
    const id = stored ?? (slot === 'record' ? native.selected?.id : undefined);
    return native.active?.media.find(asset => asset.id === id && asset.mime.startsWith('audio/'));
  }
  const recorded = chosen('record');
  const imported = chosen('import');
  const recordedSample = useReference(project, recorded, true);
  const importedSample = useReference(project, imported, true);
  function edited(slot: VoiceTab, asset?: Asset) {
    const entry = edits[slot];
    return entry?.source === asset?.id ? entry?.audio : undefined;
  }

  function playback(slot: VoiceTab, asset?: Asset, sample?: ReturnType<typeof useReference>) {
    const local = slot === 'record' ? localFile : undefined;
    const clear = () => { if (project) remember(project, slot, ''); if (local) setLocalFile(undefined);
      setEdits(previous => ({ ...previous, [slot]: undefined })); };
    const preview = project && asset && sample?.audio && sample.playback
      ? <VoiceReferenceEditor key={asset.id} tr={tr} project={project}
          current={edited(slot, asset) ?? { ...sample.audio, asset_id: sample.playback }}
          originalAsset={asset.id} visible={visible && tab === slot} clear={clear}
          reset={() => setEdits(previous => ({ ...previous, [slot]: undefined }))}
          applied={audio => setEdits(previous => ({ ...previous, [slot]: { source: asset.id, audio } }))} />
      : undefined;
    return <ReferencePlayback tr={tr} visible={visible && tab === slot}
      url={!asset && local ? localUrl : undefined}
      audio={sample?.audio} selected={Boolean(asset || local)}
      problem={asset && asset.availability !== 'ready' ? 'media_missing' : sample?.error}
      clear={clear}>{preview}</ReferencePlayback>;
  }

  async function openExisting() {
    if (importing || !owns) return;
    setImporting(true);
    setError(undefined);
    try {
      const id = await native.beginWorking('voice', tr('Voice reference session', '声音参考会话'));
      if (!id) return;
      const selected = await pickVoice({ kind: 'voice_profile' });
      if (selected) setExisting(await projectCall('open_voice_edit', { project: id, profile: selected.id }));
    } catch (failure) { setError(failure); }
    finally { setImporting(false); }
  }

  async function startImport() {
    if (importing || !owns) return;
    setImporting(true);
    setError(undefined);
    try {
      const id = await native.beginWorking('voice', tr('Voice reference session', '声音参考会话'));
      if (!id) return;
      // Keep the pre-existing recording separate when choosing the first imported reference.
      if (rememberedAudio(id, 'record') === null) remember(id, 'record', recorded?.id ?? '');
      const result = await pickVoice({ kind: 'voice_audio', project: id });
      if (result) {
        remember(id, 'import', result.asset);
        native.attachMedia(id, result.records, result.asset);
      }
    } catch (failure) { setError(failure); }
    finally { setImporting(false); }
  }

  return <div className="module-stack">
    <WorkspaceTabs items={[{ id: 'record', label: tr('Record Voice', '录制声音') },
      { id: 'import', label: tr('Import Audio', '导入音频') }]} value={tab} onChange={setTab}
      label={tr('Voice Profile workspace', '声音档案工作区')} panel="voice-panel" />
    <div id="voice-panel-record" role="tabpanel" aria-labelledby="voice-panel-tab-record" hidden={tab !== 'record'}>
      <div className="module-stack">
        <RecordingPanel tr={tr} studio="voice" visible={visible && tab === 'record' && owns}
          referencePlayback={playback('record', recorded, recordedSample)}
          onMedia={(_, id, asset, file) => { if (asset) remember(id, 'record', asset); if (file) setLocalFile(file); }} />
        <CreateVoiceProfile tr={tr} source="recorded" project={project} asset={recorded} cleanup
          edited={edited('record', recorded)} audio={recordedSample?.audio} directory={directory} />
      </div>
    </div>
    <div id="voice-panel-import" role="tabpanel" aria-labelledby="voice-panel-tab-import" hidden={tab !== 'import'}>
      {existing && project ? <EditVoiceProfile key={existing.id} tr={tr} project={project} profile={existing}
        visible={visible && tab === 'import'} close={() => setExisting(undefined)} /> : <div className="module-stack">
        <PanelGrid>
          <Panel title={tr('Import Reference Audio', '导入参考音频')} className="voice-recording-panel">
            <div className="module-stack">
              <div className="action-row"><Button icon={<FolderOpen20Regular />} appearance="primary"
                disabled={!native.available || !owns || importing || Boolean(native.busy)}
                onClick={() => void startImport()}>{tr('Browse Audio File', '浏览音频文件')}</Button>
                <Button icon={<FolderOpen20Regular />} disabled={!native.available || !owns || importing || Boolean(native.busy)}
                  onClick={() => void openExisting()}>{tr('Open Voice Profile', '打开声音档案')}</Button>
              </div>
              <small>{tr('Supported formats include WAV, MP3, FLAC, and M4A.', '支持 WAV、MP3、FLAC 和 M4A 等格式。')}</small>
              {imported && <p className="voice-path" title={imported.name}>{imported.name}</p>}
              {importing && <p role="status">{tr('Opening or decoding reference audio…', '正在打开或解码参考音频…')}</p>}
              {error !== undefined && <p role="alert">{projectMessage(tr, error)}</p>}
            </div>
          </Panel>
          {playback('import', imported, importedSample)}
        </PanelGrid>
        <CreateVoiceProfile tr={tr} source="imported" project={project} asset={imported} cleanup
          edited={edited('import', imported)} audio={importedSample?.audio} directory={directory} />
      </div>}
    </div>
  </div>;
}
