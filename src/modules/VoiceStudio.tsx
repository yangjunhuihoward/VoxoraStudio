import { useState } from 'react';
import { Button, Checkbox, Field, Input, Textarea } from '@fluentui/react-components';
import { useProject, type VoiceProfile } from '../project';
import { DraftChoice, FilePicker, LanguageField, Panel, voiceLabel, type Translate } from '../ui';
import { VoiceParameters, VoiceSettings } from '../voiceConfiguration';
import {
  AdvancedSettings, AudioWaveform, FileInformation, HorizontalSettings, MediaPreviewPanel,
  ProcessingActions, TimelinePanel, useTransport, WorkspaceSplit,
} from '../workspace';

export function VoiceStudio({ tr }: { tr: Translate }) {
  const project = useProject();
  const [localText, setLocalText] = useState('');
  const draft = project.native.active?.draft;
  const text = draft?.voice_script ?? localText;
  const setText = (value: string) => draft ? project.native.edit(previous => ({ ...previous, voice_script: value })) : setLocalText(value);
  const [language, setLanguage] = useState('English');
  const [profileName, setProfileName] = useState('');
  const transport = useTransport();
  const profile = project.profiles.find(item => item.id === project.voice) ?? project.profiles[0];
  const sample = profile?.reference ?? null;

  function updateProfile(values: Partial<VoiceProfile>) {
    if (!profile) return;
    project.setProfiles(previous => previous.map(item => item.id === profile.id ? { ...item, ...values } : item));
  }

  function createProfile() {
    const created = { id: crypto.randomUUID(), name: profileName.trim() };
    project.setProfiles(previous => [...previous, created]);
    project.setVoice(created.id);
    setProfileName('');
  }

  function deleteProfile() {
    if (!profile || profile.demonstration) return;
    project.setProfiles(previous => previous.filter(item => item.id !== profile.id));
    project.setVoice(project.profiles.find(item => item.id !== profile.id)?.id ?? '');
    setProfileName('');
  }

  return <>
    <WorkspaceSplit
      editor={<Panel title={tr('Voice profile library', '声音档案库')}>
        <div className="module-stack">
          <ul className="profile-list">{project.profiles.map(item => <li key={item.id}>
            <Button appearance="subtle" aria-current={item.id === profile?.id} onClick={() => project.setVoice(item.id)}>
              {item.demonstration ? voiceLabel(item.id, tr) : item.name}
              {item.demonstration && <small> · {tr('Demonstration', '示例')}</small>}
            </Button>
          </li>)}</ul>
          <Field label={tr('Text to speak', '朗读文本')}><Textarea value={text} onChange={(_, data) => setText(data.value)} resize="vertical" /></Field>
          <AdvancedSettings title={tr('Manage voice profiles', '管理声音档案')}>
            <HorizontalSettings>
              <Field label={tr('Profile name', '档案名称')}><Input value={profileName} onChange={(_, data) => setProfileName(data.value)} /></Field>
              <Button disabled={!profileName.trim()} onClick={createProfile}>{tr('Create voice profile', '创建声音档案')}</Button>
              <Button disabled={!profile || profile.demonstration || !profileName.trim()} onClick={() => { updateProfile({ name: profileName.trim() }); setProfileName(''); }}>
                {tr('Rename voice profile', '重命名声音档案')}
              </Button>
              <Button disabled={!profile || profile.demonstration} onClick={deleteProfile}>{tr('Delete voice profile', '删除声音档案')}</Button>
            </HorizontalSettings>
            <small>{tr('Profiles contain session metadata. Demonstration profiles have no trained voice model.', '声音档案仅包含会话元数据。示例档案没有经过训练的声音模型。')}</small>
          </AdvancedSettings>
        </div>
      </Panel>}
      preview={<MediaPreviewPanel title={tr('Reference audio', '参考音频')} file={sample} transport={transport} tr={tr} compact
        actions={profile && <FilePicker label={tr('Import reference audio', '导入参考音频')} accept="audio/*" onFile={reference => updateProfile({ reference })} />}
        details={<div className="module-stack">
          {sample && <FileInformation file={sample} duration={transport.duration} tr={tr} />}
          <AdvancedSettings title={tr('Reference details and permission', '参考音频详情与授权')}>
            <Field label={tr('Reference transcript', '参考转录文本')}>
              <Textarea disabled={!profile} value={profile?.transcript ?? ''} onChange={(_, data) => updateProfile({ transcript: data.value })} resize="vertical" />
            </Field>
            <HorizontalSettings>
              <LanguageField label={tr('Reference language', '参考语言')} value={profile?.language ?? 'English'} onChange={value => updateProfile({ language: value })} tr={tr} />
              <Checkbox disabled={!profile} label={tr('I have permission to use this voice', '我已获得使用该声音的授权')} checked={profile?.consent ?? false}
                onChange={(_, data) => updateProfile({ consent: data.checked === true })} />
            </HorizontalSettings>
          </AdvancedSettings>
        </div>} />}
    />
    <TimelinePanel title={tr('Voice timeline', '声音时间轴')} transport={transport} tr={tr}>
      <AudioWaveform file={sample} label={tr('Reference audio', '参考音频')} tr={tr} />
      <AudioWaveform label={tr('Generated audio', '生成音频')} file={project.generatedAudio.voice ?? null} tr={tr}
        variant="output" empty={tr('No generated voice samples.', '尚无生成的声音样本。')} />
    </TimelinePanel>
    <Panel title={tr('Voice generation', '语音生成')}>
      <div className="module-stack">
        <ProcessingActions notice={tr('Generation requires reference consent and a connected, compatible TTS service.', '生成语音需要参考音频授权和已连接的兼容 TTS 服务。')}>
          <Button appearance="primary" disabled>{tr('Generate Voice', '生成语音')}</Button>
          <Button disabled>{tr('Preview Voice', '预览语音')}</Button>
          <Button disabled>{tr('Export Audio', '导出音频')}</Button>
        </ProcessingActions>
        <VoiceSettings tr={tr} scope="voice" language={language} onLanguage={setLanguage} voice={profile?.id ?? ''} onVoice={project.setVoice}
          extras={<DraftChoice label={tr('Output format', '输出格式')} tr={tr} options={{ wav: ['WAV', 'WAV'], flac: ['FLAC', 'FLAC'], mp3: ['MP3', 'MP3'] }} />} />
        <VoiceParameters tr={tr} scope="voice" />
      </div>
    </Panel>
  </>;
}
