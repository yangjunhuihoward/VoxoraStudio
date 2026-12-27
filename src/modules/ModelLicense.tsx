import { useEffect, useState } from 'react';
import { Button, Checkbox } from '@fluentui/react-components';
import { translateLabel, type Translate } from '../ui';
import { projectCall, type ModelLicenseNotice } from '../projectClient';
import type { LicenseClassification, RegistryModel } from '../backendClient';
import { projectMessage } from '../projectMessages';
// Translations decorate the capability IDs returned by the backend.
export const capabilityLabels: Record<string, readonly [string, string] | undefined> = {
  stt: ['Speech-to-Text (STT)', '语音识别（STT）'],
  llm: ['Large Language Model (LLM)', '大语言模型（LLM）'],
  vision: ['Image understanding', '图像理解'],
  text_polishing: ['Text Polishing', '文本润色'],
  translation: ['Translation', '翻译'],
  tts: ['Text-to-Speech (TTS)', '语音合成（TTS）'],
  voice_cloning: ['Voice Cloning', '声音克隆'],
  media_processing: ['Audio & Video Processing', '音视频处理'],
  speech_activity_detection: ['Speech Activity Detection', '语音活动检测'],
  noise_reduction: ['Noise Reduction', '降噪'],
  audio_separation: ['Audio Separation', '音频分离'],
  audio_alignment: ['Audio Alignment', '音频对齐'],
  speaker_diarization: ['Speaker Diarization', '说话人分离'],
  optical_character_recognition: ['Text recognition', '文字识别'],
  scene_detection: ['Scene detection', '场景检测'],
  subject_tracking: ['Subject tracking', '主体跟踪'],
  lip_sync: ['Lip Synchronization', '口型同步'],
};
const licenseLabels = {
  permitted: ['Permitted (declared)', '允许（声明）'],
  restricted: ['Restricted (declared)', '受限（声明）'],
  non_commercial_only: ['Non-commercial only', '仅限非商业用途'],
  unknown: ['Unknown', '未知'],
  separately_licensed: ['Separate license required', '需要单独许可'],
} as const;

const commercialLabels = {
  permitted: ['Commercial use permitted', '允许商业使用'],
  conditional: ['Commercial use permitted with conditions', '符合条件时允许商业使用'],
  evaluation_only: ['Evaluation only', '仅供评估'],
  review_required: ['License review required', '需要审核许可'],
} as const satisfies Record<LicenseClassification, readonly [string, string]>;

const licenseKinds: Record<string, readonly [string, string]> = {
  source_code: ['Source code', '源代码'], model_weights: ['Model weights', '模型权重'], runtime: ['Runtime', '运行时'],
  dependency: ['Dependency', '依赖项'], provider_terms: ['Provider terms', '提供方条款'], output: ['Output', '输出'],
};
const redistributionLabels: Record<string, readonly [string, string]> = {
  permitted: ['Permitted', '允许'], restricted: ['Restricted', '受限'], prohibited: ['Prohibited', '禁止'], unknown: ['Unknown', '未知'],
};

type LicenseTarget = Pick<RegistryModel, 'id' | 'name' | 'revision'>;

export function useModelLicense(model: LicenseTarget | undefined) {
  const [notice, setNotice] = useState<ModelLicenseNotice>();
  const [pending, setPending] = useState(true);
  const [failure, setFailure] = useState<unknown>();
  useEffect(() => {
    if (!model) return;
    let active = true;
    projectCall('model_license', { model: model.id, revision: model.revision }).then(value => {
      if (active) setNotice(value);
    }).catch(error => { if (active) setFailure(error); }).finally(() => { if (active) setPending(false); });
    return () => { active = false; };
  }, [model?.id, model?.revision]);
  async function accept() {
    if (!model || !notice || pending) return;
    setPending(true);
    setFailure(undefined);
    try {
      setNotice(await projectCall('accept_model_license', { model: model.id, revision: model.revision,
        notice_version: notice.notice_version }));
    } catch (error) { setFailure(error); }
    finally { setPending(false); }
  }
  return { notice, pending, failure, accept };
}

export function LicenseNotice({ model, tr, license, compact = false }: {
  model: LicenseTarget; tr: Translate; license: ReturnType<typeof useModelLicense>;
  compact?: boolean;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const { notice, pending, failure, accept } = license;
  return <section aria-label={tr('Model license notice', '模型许可声明')} className="module-stack" style={{ overflowWrap: 'anywhere' }}>
    {!compact && <strong>{model.name} · {model.revision}</strong>}
    {pending && !notice && <small role="status">{tr('Loading license notice…', '正在加载许可声明…')}</small>}
    {notice && <>
      <strong>{translateLabel(tr, commercialLabels[notice.classification])}</strong>
      {notice.reviewed_on && <small>{tr('Reviewed on', '审核日期')} {notice.reviewed_on}</small>}
      {notice.review_notes && <p>{notice.review_notes}</p>}
      {notice.records.map(({ kind, license }, index) => <section key={`${kind}-${index}`}>
        <strong>{license.name ?? (compact ? translateLabel(tr, licenseKinds[kind] ?? [kind, kind]) : kind)}
          {' · '}{license.identifier ?? tr('License unconfirmed', '许可未确认')}</strong>
        {compact ? (license.official_url ?? license.source_repository) && <details>
          <summary>{tr('License source', '许可来源')}</summary>
          <p>{license.official_url ?? license.source_repository}</p>
        </details> : <p>{license.official_url ?? license.source_repository} {license.exact_revision}</p>}
        <p>{tr('Redistribution', '再分发')} {compact
          ? translateLabel(tr, redistributionLabels[license.redistribution] ?? redistributionLabels.unknown) : license.redistribution} ·
          {compact && ` ${tr('Commercial use', '商业使用')} `}{translateLabel(tr,
          licenseLabels[license.commercial_use as keyof typeof licenseLabels] ?? licenseLabels.unknown)} ·
          {' '}{license.verification === 'verified' ? tr('Verified for this artifact revision', '已验证此文件版本')
            : tr('Exact artifact terms not verified', '未验证此文件版本的条款')}</p>
        {license.attribution && <p>{license.attribution}</p>}
        {license.restrictions.map((restriction, position) => <p key={position}>{restriction}</p>)}
      </section>)}
      {notice.accepted ? <small role="status">{tr('Accepted for this revision', '已确认此版本的许可声明')} · {notice.user_declaration?.declared_on}</small> :
        <><Checkbox checked={confirmed} disabled={pending} onChange={(_, value) => setConfirmed(value.checked === true)}
          label={tr('I have read and accept the applicable terms for this model revision.', '我已阅读并接受此模型版本的适用条款。')} />
          <small>{tr('Acceptance records your acknowledgement. Distribution approval is handled separately.', '确认仅记录您的接受声明。分发审批另行处理。')}</small>
          <div><Button disabled={pending || !confirmed} onClick={() => void accept()}>{tr('Record acceptance', '记录接受声明')}</Button></div></>}
    </>}
    {failure !== undefined && <p role="alert">{projectMessage(tr, failure)}</p>}
  </section>;
}
