import type { ReactNode } from 'react';
import { Button, Field, Input } from '@fluentui/react-components';
import { EngineConfiguration, EngineParameters, useEngineFeatures, type Feature } from './engineConfiguration';
import { useProject } from './project';
import { LanguageField, SelectField, voiceLabel, type Translate } from './ui';
import { AdvancedSettings, HorizontalSettings, ProcessingActions } from './workspace';

type VoiceSettingsProps = {
  tr: Translate;
  scope: string;
  languageLabel?: string;
  language: string;
  onLanguage: (value: string) => void;
  voice: string;
  onVoice: (value: string) => void;
  extras?: ReactNode;
  speed?: boolean;
  showSelection?: boolean;
  outputDefault?: { value: string; label: string };
};

function requiredVoiceFeature(scope: string): Feature | undefined {
  return scope === 'polishing' || scope === 'localization' ? 'voice-cloning' : undefined;
}

export function VoiceSettings({ tr, scope, languageLabel, language, onLanguage, voice, onVoice, extras, outputDefault, speed = true,
  showSelection = true }: VoiceSettingsProps) {
  const { profiles } = useProject();
  const requires = requiredVoiceFeature(scope);
  const features = useEngineFeatures(scope, 'tts', requires);
  return <>
    <HorizontalSettings>
      {showSelection && <>
      <LanguageField label={languageLabel ?? tr('Output language', '输出语言')} value={language} onChange={onLanguage} tr={tr} special={outputDefault} />
      <SelectField label={tr('Voice profile', '声音档案')} value={profiles.some(profile => profile.id === voice) ? voice
        : profiles[0]?.id ?? tr('No voice profile', '没有声音档案')}
        options={profiles.map(profile => profile.id)} onChange={onVoice} disabled={!profiles.length}
        optionLabel={value => {
          const profile = profiles.find(item => item.id === value);
          return profile?.demonstration ? voiceLabel(value, tr) : profile?.name ?? value;
        }} />
      </>}
      {speed && <Field label={tr('Speech speed (×)', '语速（倍）')}>
        <Input type="number" min={0.5} max={2} step={0.1} defaultValue="1" disabled={!features.includes('speed')} />
      </Field>}
      {extras}
    </HorizontalSettings>
    <EngineConfiguration tr={tr} scope={scope} operation="tts" requires={requires} />
  </>;
}

export function VoiceParameters({ tr, scope }: { tr: Translate; scope: string }) {
  const requires = requiredVoiceFeature(scope);
  const features = useEngineFeatures(scope, 'tts', requires);
  return (
    <AdvancedSettings title={tr('Advanced voice settings', '高级语音设置')}>
      <HorizontalSettings>
        {([
          ['style', tr('Voice style', '声音风格')],
          ['emotion', tr('Emotion', '情感')],
          ['pronunciation', tr('Pronunciation style', '发音风格')],
        ] as const).map(([feature, label]) => <Field label={label} key={feature}><Input disabled={!features.includes(feature)} /></Field>)}
        <Field label={tr('Voice similarity (%)', '声音相似度（%）')}>
          <Input type="number" min={0} max={100} disabled={!features.includes('similarity')} />
        </Field>
      </HorizontalSettings>
      <small>{tr('Parameter availability follows the selected model.', '参数可用性取决于所选模型。')}</small>
      <EngineParameters tr={tr} scope={scope} operation="tts" requires={requires} />
    </AdvancedSettings>
  );
}

export function TranscriptVoiceActions({ tr, localized }: { tr: Translate; localized: boolean }) {
  return <ProcessingActions>
    <Button appearance="primary" disabled>{localized ? tr('Generate localized speech', '生成本地化语音') : tr('Generate polished speech', '生成润色语音')}</Button>
    <Button disabled>{tr('Generate selected segments', '生成所选片段')}</Button>
    <Button disabled>{tr('Regenerate selected segments', '重新生成所选片段')}</Button>
    {localized && <Button disabled>{tr('Synchronize audio', '同步音频')}</Button>}
    <Button disabled>{localized ? tr('Preview localized speech', '预览本地化语音') : tr('Preview generated speech', '预览生成语音')}</Button>
  </ProcessingActions>;
}
