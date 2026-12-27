import { standardVoice } from './WorkflowAI';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Slider } from '@fluentui/react-components';
import { FolderOpen20Regular } from '@fluentui/react-icons';
import { displayLanguage, languageChoices, languageIdentity, modelLanguage, sameTextLanguage, TargetLanguages } from '../LanguageSelection';
import { useProject } from '../project';
import { exportAction, mediaUrl, projectCall, transientProjectError, type PolishingStyle, type ProductionRequest, type Transcript, type VideoInfo, type VideoTab, type Workflow } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { sameDraftValue } from '../projectDraftMerge';
import { videoSlot } from '../projectPersistence';
import { SelectField, type Translate } from '../ui';
import { reassociateVideoText, timedVideoSegments, untimedVideoText } from '../videoTiming';
import { videoDocument, videoSubtitles } from '../videoWorkflow';
import { readCues, timeInMilliseconds } from '../timedText';
import { AdvancedSettings, clockTime, useTransport } from '../workspace';
import { WorkspaceTabs } from '../WorkspaceTabs';
import { pending, TaskStatus, taskLanguage, useCloudMediaConsent, useTextProvider } from './FileProductionComponents';
import { TextPanel, TextResult } from './FileTextEditors';
import { FileTextConfiguration, sttSourceLabel, useFileTextModel } from './FileTextModels';
import { polishingStyles } from './FileTextStudio';
import { useProduction, useProductionDraft } from './ProductionJobs';
import { useSavedVoices } from './VoiceProfiles';
import { SupportingVision } from './SupportingVision';
import { selectionFor } from './WorkflowAI';

const tabs = {
  polish: ['Video Polishing', '视频润色'], translate: ['Video Translation', '视频翻译'],
} as const;
const initial: Workflow = { input: 'video', options: [], targets: [], voice: null, review: true, concurrent: false, profile: 'balanced' };
const trackedOutputs = (row?: ReturnType<typeof useProduction>['tracked'][number]) => row?.history.runs.at(-1)?.outputs ?? [];
const assetOutput = (row?: ReturnType<typeof useProduction>['tracked'][number]) => trackedOutputs(row)[0]?.asset_id;
type VideoOperation = 'transcribe' | 'polish' | 'translate' | 'render_video';
const needsNarrationReview = (item: Transcript, reviewed?: Transcript) =>
  item.document_text == null && !!reviewed?.revision_id && item.input_revision_id !== reviewed.revision_id;

function readMetric(value: unknown) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value) as unknown; } catch { return undefined; }
}

function videoTextInputs(documents: Transcript[], sourceLanguage: string) {
  const source = documents.find(item => item.stage === 'source');
  const detected = sourceLanguage === 'auto' ? source?.language ?? 'English' : sourceLanguage;
  const corrected = documents.find(item => item.stage === 'corrected' && sameTextLanguage(item.language, detected))
    ?? documents.find(item => item.stage === 'corrected');
  return { source, corrected, reviewed: corrected ?? source, detected };
}

export function FileVideoStudio({ tr, tab, setTab, owns, visible, previous, togglePrevious }: {
  tr: Translate; tab: VideoTab; setTab: (tab: VideoTab) => void; owns: boolean; visible: boolean;
  previous: boolean; togglePrevious: () => void;
}) {
  const { native } = useProject();
  const [former, setFormer] = useState(false);
  useEffect(() => {
    if (!visible || !native.available) return;
    let keep = true;
    void projectCall('projects', { query: 'Video transcription session', sort: 'modified', recent: false, offset: 0, working: true })
      .then(rows => { if (keep) setFormer(rows.some(row => row.studio === 'file')); }).catch(() => {});
    return () => { keep = false; };
  }, [visible, native.available]);
  const items = (Object.keys(tabs) as VideoTab[]).map(id => ({ id, label: tr(tabs[id][0], tabs[id][1]) }));
  return <div className="module-stack">
    <WorkspaceTabs items={items} value={tab} onChange={setTab} label={tr('Video workflows', '视频工作流程')} panel="file-video" />
    <div className="module-stack" role="tabpanel" id={`file-video-${tab}`} aria-labelledby={`file-video-tab-${tab}`}>
      {(previous || former || native.oldVideoWorkspace) && <div className="action-row">
        <Button size="small" disabled={!!native.busy} onClick={togglePrevious}>
          {previous ? tr('Return to current workspace', '返回当前工作区') : tr('Open previous transcription session', '打开先前的转录会话')}</Button>
        {previous && <small>{tr('Previous transcription session', '先前的转录会话')}</small>}
      </div>}
      {owns && native.active ? <VideoWorkflow key={native.active.info.id + ':' + (native.selected?.id ?? '')} tr={tr} mode={tab} visible={visible} /> :
        <p role="status">{native.problem !== undefined ? projectMessage(tr, native.problem) :
          previous && owns ? tr('No previous transcription session was found.', '未找到先前的转录会话。') :
          native.desktop ? tr('Opening your video workspace…', '正在打开视频工作区…') :
            tr('Open the Windows desktop application to import and process video.', '请打开 Windows 桌面应用以导入和处理视频。')}</p>}
      {!owns && native.problem !== undefined && <Button onClick={() => void native.activateWorkspace(previous ? 'file:video' : videoSlot(tab))}>
        {tr('Retry opening workspace', '重试打开工作区')}</Button>}
    </div>
  </div>;
}

function VideoPlayer({ tr, url, subtitles, show, onError }: {
  tr: Translate; url?: string; subtitles: string | null; show: boolean; onError: () => void;
}) {
  const transport = useTransport();
  const { player } = transport;
  const frame = useRef<HTMLDivElement>(null);
  const cues = useMemo(() => subtitles ? (readCues(subtitles, false) ?? []).map(cue => ({
    start: timeInMilliseconds(cue.start)!, end: timeInMilliseconds(cue.end)!, text: cue.text,
  })) : [], [subtitles]);
  useEffect(() => {
    if (!(player instanceof HTMLVideoElement)) return;
    const tracks = player.textTracks;
    const disable = () => { for (const track of Array.from(tracks)) if (track.mode !== 'disabled') track.mode = 'disabled'; };
    disable();
    tracks.addEventListener('addtrack', disable);
    tracks.addEventListener('change', disable);
    player.addEventListener('loadedmetadata', disable);
    return () => {
      tracks.removeEventListener('addtrack', disable);
      tracks.removeEventListener('change', disable);
      player.removeEventListener('loadedmetadata', disable);
    };
  }, [player]);
  const time = transport.position * 1000;
  const caption = show ? cues.filter(cue => cue.start <= time && time < cue.end).map(cue => cue.text).join('\n') : '';
  return <div className="file-video-frame" ref={frame}>
    <div className="file-video-image">
      {url ? <video key={url} ref={transport.attach} className="file-video-player" playsInline
        preload="metadata" src={url} aria-label={tr('Video playback', '视频播放')} onError={onError} /> :
        <div className="file-video-placeholder">{tr('No video to preview.', '没有可预览的视频。')}</div>}
    </div>
    {show && cues.length > 0 && <div className="file-video-subtitles" aria-label={tr('Preview subtitles', '预览字幕')} tabIndex={0}>{caption}</div>}
    <div className="file-video-controls">
      <Button size="small" disabled={!player} onClick={transport.toggle}>
        {transport.playing ? tr('Pause', '暂停') : tr('Play', '播放')}</Button>
      <span>{clockTime(transport.position)} / {clockTime(transport.duration)}</span>
      <Slider className="playback-seek" size="small" min={0} max={transport.duration || 1} step={.01}
        value={Math.min(transport.position, transport.duration)} disabled={!transport.duration}
        aria-label={tr('Seek video', '定位视频')} onChange={(_, data) => transport.seek(data.value)} />
      <Button size="small" disabled={!player} onClick={() => void (document.fullscreenElement
        ? document.exitFullscreen() : frame.current?.requestFullscreen())?.catch(() => {})}>{tr('Full Screen', '全屏')}</Button>
    </div>
  </div>;
}

function VideoWorkflow({ tr, mode, visible }: { tr: Translate; mode: VideoTab; visible: boolean }) {
  const { native } = useProject();
  const project = native.active!.info.id;
  const { draft, media } = native.active!;
  const settings = draft.settings;
  const workflow = settings.workflows?.file ?? initial;
  const v2 = mode === 'polish' && workflow.processing_mode === 'director_v2';
  const hosted = v2 || mode === 'polish' && workflow.processing_mode === 'openai_hosted';
  const [sync,setSync] = useState({normal:100,low:95,high:105,maximum:110,minimum_gap:150,gap_low:250,gap_high:500,alternatives:true});
  const [qualityConsent,setQualityConsent] = useState('');
  const [factRevision,setFactRevision] = useState('');
  const invalidSync = !(85<=sync.low && sync.low<=sync.normal && sync.normal<=110 && sync.normal<=sync.high && sync.high<=sync.maximum &&
    sync.maximum<=115 && 0<=sync.minimum_gap && sync.minimum_gap<=sync.gap_low && sync.gap_low<=sync.gap_high && sync.gap_high<=2000);
  const hostedLanguage = workflow.hosted_language ?? 'English';
  const [recoveryId,setRecoveryId] = useState('');
  const [candidateText,setCandidateText] = useState<Record<string,string>>({});
  const [keepVideo,setKeepVideo] = useState(false);
  const [densityOverride,setDensityOverride] = useState('');
  const [replan,setReplan] = useState(false);
  const [retention,setRetention] = useState('0');
  const [lease,setLease] = useState<{id:string; asset?:string|null; project:string}>();
  const [revisionVideo, setRevisionVideo] = useState(false);
  const videoAudio = hosted && workflow.director_transcription === 'openai';
  const [unlimited, setUnlimited] = useState(false);
  const [rounds, setRounds] = useState(4);
  const [unresolvedOnly, setUnresolvedOnly] = useState(false);
  const [preferences, setPreferences] = useState<Record<string, {start_ms?:number; speed_percent?:number}>>({});
  const [refreshSpeech, setRefreshSpeech] = useState(false);
  const [budget, setBudget] = useState('2');
  const [applyVoice, setApplyVoice] = useState(false);
  const [targetVoice, setTargetVoice] = useState('');
  const directorMode = hosted || mode === 'polish' && workflow.processing_mode === 'openai_director';
  const directorAudioReview = !hosted && (workflow.director_audio_review ?? false);
  const asset = native.selected?.mime.startsWith('video/') ? native.selected : undefined;
  const assetId = asset?.availability === 'ready' ? asset.id : undefined;
  const sourceLanguage = settings.video_source_language ?? 'auto';
  const style = settings.polishing_style ?? 'professional';
  const include = workflow.options.includes('captions');
  const translating = mode === 'translate';
  const stt = useFileTextModel('transcribe');
  const llm = useFileTextModel(mode);
  const tts = useFileTextModel('audio');
  const directorCandidates = llm.models.filter(item => (!hosted || item.id === 'gpt-6.3-astra') && item.capabilities.includes('openai_director') &&
    llm.engines.some(engine => engine.id === item.engine_id && engine.id === 'openai-responses'));
  const directorModel = directorCandidates.find(item => item.id === (hosted ? "gpt-6.3-astra" : workflow.director_model));
  const directorEngine = llm.engines.find(item => item.id === directorModel?.engine_id);
  const directorSelection = directorModel ? selectionFor(directorEngine, directorModel, 'text_polishing') : undefined;
  const access = useProduction(visible, 'video', 'video');
  const provider = useTextProvider(native.available && visible);
  const profiles = useSavedVoices(true, true);
  const voice = profiles.voices.find(item => item.id === workflow.voice || workflow.voice && item.aliases?.includes(workflow.voice));
  const [metadata, setMetadata] = useState<{ id: string; info?: VideoInfo; error?: unknown }>();
  const [approval, setApproval] = useState('');
  const [directorApproval, setDirectorApproval] = useState('');
  const [directorRevisionApproval, setDirectorRevisionApproval] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [preparingRender, setPreparingRender] = useState(false);
  const [renderFailure, setRenderFailure] = useState<string>();
  const [submission, setSubmission] = useState<{ batch: string; asset?: string; stage: VideoOperation; errors: string[];
    ids: string[] }>();
  const [textView, setTextView] = useState<'source' | 'latest' | 'result'>('source');
  const [videoView, setVideoView] = useState<'source' | 'result'>('source');
  const [textLanguage, setTextLanguage] = useState('');
  const [videoLanguage, setVideoLanguage] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [show, setShow] = useState(false);
  const [playError, setPlayError] = useState<string>();
  const [previewFailure, setPreviewFailure] = useState<{ input?: string; message: string }>();
  const [format, setFormat] = useState<'SRT' | 'VTT'>('SRT');
  const [exportStatus, setExportStatus] = useState<{ error?: unknown; path?: string }>();
  const [exporting, setExporting] = useState(false);
  const [recoveringProposal, setRecoveringProposal] = useState(false);
  const [proposalRecoveryMessage, setProposalRecoveryMessage] = useState<string>();
  const [confirmation, setConfirmation] = useState<{ hasEdits: boolean; requireReplace: boolean; reviewNarration?: boolean; repeat?: boolean;
    run: (fresh: boolean, replace: boolean) => void }>();
  const [force, setForce] = useState(false);
  const [replace, setReplace] = useState(false);
  const [renderedCaptions, setRenderedCaptions] = useState<{ id: string; text: string }>();
  const submittingRef = useRef(false);
  const renderPreparation = useRef(false);
  const info = metadata?.id === assetId ? metadata?.info : undefined;
  const documents = draft.transcripts.filter(item => item.asset_id === (asset?.id ?? null));
  const { source, corrected, reviewed, detected } = videoTextInputs(documents, sourceLanguage);
  const sttLanguages = stt.model?.languages ?? stt.engine?.languages ?? undefined;
  const llmLanguages = llm.model?.languages ?? llm.engine?.languages ?? undefined;
  const ttsLanguages = tts.model?.languages ?? tts.engine?.languages ?? undefined;
  const sttLanguage = sourceLanguage === 'auto' ? stt.model?.default_source_language ?? 'auto' : modelLanguage(sttLanguages, sourceLanguage);
  const allowedTargets = llmLanguages?.length ? [...new Map(llmLanguages.map(item => [languageIdentity(item), item])).values()] : undefined;
  const targets = [...new Map(workflow.targets.filter(target => !sameTextLanguage(target, detected))
    .map(item => [languageIdentity(item), item])).values()];
  const results = documents.filter(item => item.stage === (translating ? 'translated' : 'polished'));
  const resultLanguages = translating ? [...new Map([...targets, ...results.map(item => item.language)]
    .map(language => [languageIdentity(language), language])).values()] : [hosted ? hostedLanguage : detected];
  const selectedLanguage = resultLanguages.find(item => sameTextLanguage(item, textLanguage)) ?? resultLanguages[0] ?? '';
  const result = results.find(item => sameTextLanguage(item.language, selectedLanguage));
  const selectedText = textView === 'result' ? result : textView === 'latest' ? source : reviewed;
  const editLanguage = textView === 'result' ? selectedLanguage : detected;
  const translated = tr('Translated', '已翻译');
  const polished = tr('Polished', '已润色');
  const outputLabel = translating ? translated : polished;

  async function recoverDirectorProposal(taskId: string) {
    if (recoveringProposal || native.dirty || native.busy || (!v2 && !source?.revision_id) || !assetId) return;
    setRecoveringProposal(true);
    setProposalRecoveryMessage(undefined);
    try {
      await projectCall('recover_director_proposal', { project, payload: {
        task_id: taskId, expected_project_revision: native.active!.info.revision,
        expected_source_revision_id: source?.revision_id ?? null,
        expected_polished_revision_id: result?.revision_id ?? null,
      } });
      if (!await native.reloadProduction(project)) throw 'save_conflict';
      setTextLanguage(v2 ? hostedLanguage : 'English');
      setTextView('result');
      setProposalRecoveryMessage(tr('The saved original Director proposal was restored to Polished Text.',
        '已将保存的 Director 原始提案恢复到“已润色”文本。'));
    } catch (error) {
      setProposalRecoveryMessage(projectMessage(tr, error));
    } finally {
      setRecoveringProposal(false);
    }
  }
  const forAsset = ({ history }: typeof access.tracked[number]) =>
    asset ? history.inputs.some(item => item.asset_id === asset.id) : !history.inputs.some(item => item.asset_id);
  const related = access.tracked.filter(forAsset);
  const recorded = related.reduce((total,{history}) => {
    for (const run of history.runs) {
      const params = run.actual_identity?.parameters;
      const analysis = readMetric(params?.director_usage) as {estimated_total_usd?:number; tokens_used?:number} | undefined;
      const review = readMetric(params?.director_revision_usage) as {estimated_cost_usd?:number;
        requests?:{provider_usage?:{input_tokens?:number;output_tokens?:number}}[]} | undefined;
      total.cost += (analysis?.estimated_total_usd ?? 0) + (review?.estimated_cost_usd ?? 0);
      total.tokens += (analysis?.tokens_used ?? 0) + (review?.requests ?? []).reduce((n,req)=>
        n+(req.provider_usage?.input_tokens ?? 0)+(req.provider_usage?.output_tokens ?? 0),0);
    }
    return total;
  },{cost:0,tokens:0});
  const jobs = (stage: string) => related.filter(({ task }) => task.operation === `prototype:${stage}`);
  const conversion = !v2 && mode === 'polish' && !tts.cloud && applyVoice ? targetVoice : undefined;
  const conversionReady = tts.models.some(m => m.engine_id === 'chatterbox-multilingual-v3' && m.installed && m.ready);
  const comparison = jobs('render_video').find(({task,history}) =>
    !history.outdated_inputs && history.inputs.some(input => !!input.revision_id && input.revision_id === result?.revision_id) &&
    task.requested_identity?.parameters.voice_preview && task.state === 'completed' &&
    task.requested_identity.parameters.conversion_voice === conversion &&
    !native.dirty && Boolean(task.requested_identity.parameters.voice_profile) === Boolean(tts.referenceRequired) &&
    (!tts.referenceRequired || task.requested_identity.parameters.voice_profile === voice?.id) &&
    task.requested_identity.model === tts.selection?.model &&
    task.requested_identity.parameters.standard_voice === standardVoice(tts.selection, result?.language ?? selectedLanguage));
  const renders = jobs('render_video').filter(({ task }) => {
    if (task.requested_identity?.parameters.voice_preview) return false;
    const workflow = task.requested_identity?.parameters.video_mode;
    return !workflow || workflow === mode;
  });
  const previewJob = jobs('preview_video')[0];
  const validTiming = (item: Transcript, raw = source, review = corrected) => {
    if (!info || !raw?.revision_id || !timedVideoSegments(item.segments, info.duration)) return false;
    if (item.stage === 'source') return item.revision_id === raw.revision_id;
    if (item.timing_revision_id || item.document_text != null) return item.timing_revision_id === raw.revision_id;
    // Older revisions predate the explicit timing anchor. Follow their saved provenance.
    if (item.input_revision_id === raw.revision_id) return true;
    return review?.revision_id === item.input_revision_id &&
      (review?.timing_revision_id ?? review?.input_revision_id) === raw.revision_id;
  };
  const renderAssets = new Set(renders.map(assetOutput).filter(Boolean));
  const previews = access.tracked.filter(({ task, history }) => task.operation === 'prototype:preview_video' && pending(task) &&
    history.inputs.some(item => item.asset_id !== null && renderAssets.has(item.asset_id)));
  const running = preparingRender || submitting || related.some(({ task }) => pending(task)) || previews.length > 0;
  const loadingTranscript = useProductionDraft(visible && !running, related, true);
  const busy = running || loadingTranscript;
  const canProcess = native.available && !native.busy && !native.dirty && !busy;
  const canRun = assetId && !!info && canProcess;
  const canGenerate = assetId && !!info && native.available && (!native.busy || native.busy === 'saving') && !busy &&
    (!tts.cloud || !native.dirty);
  const ttsCode = (item: Transcript) => modelLanguage(ttsLanguages, item.language);
  const candidates = results.filter(item => translating ? targets.some(target => sameTextLanguage(target, item.language))
    : sameTextLanguage(item.language, hosted ? hostedLanguage : detected));
  const spoken = candidates.filter(item => videoDocument(item).trim());
  const eligible = spoken.filter(item => (!!item.revision_id || native.dirty) && !!ttsCode(item) && validTiming(item));
  const cloudGeneration = provider && provider !== 'unavailable' && llm.engine ? provider.cloud?.[llm.engine.id]?.generation : undefined;
  const sttConsent = useCloudMediaConsent(tr, stt.cloud, provider, stt.engine?.id, [stt.selection, assetId, sttLanguage], 'stt', busy);
  const ttsConsent = useCloudMediaConsent(tr, tts.cloud, provider, tts.engine?.id,
    [tts.selection, assetId, eligible.map(item => [item.revision_id, item.language])], 'tts', busy);
  const cloudVoice = String(tts.selection?.parameters.cloud_voice ?? 'alloy');
  const signature = JSON.stringify([cloudGeneration, llm.selection, reviewed?.revision_id, style, targets, draft.terms]);
  const directorCloud = provider && provider !== 'unavailable' && directorEngine ? provider.cloud?.[directorEngine.id] : undefined;
  const directorGeneration = directorCloud?.generation;
  const directorAudioModel = provider && provider !== 'unavailable'
    ? provider.cloud?.['openai-responses']?.models['gpt-transcribe'] : undefined;
  const astraSelected = directorModel?.id === 'gpt-6.3-astra';
  const nativeVideo = astraSelected && directorAudioReview;
  const directorAudioReady = astraSelected || !!directorAudioModel?.registered && !!directorAudioModel.verified &&
    directorAudioModel.active !== false && !directorAudioModel.disabled;
  const directorPolishSignature = JSON.stringify([v2,retention,sync,keepVideo,replan,tts.selection?.engine, tts.selection?.parameters.standard_voice, tts.selection?.parameters.mandarin_voice, hosted, hostedLanguage, style, videoAudio, budget, unlimited, directorGeneration, directorSelection, assetId,
    reviewed?.revision_id, videoDocument(reviewed), info?.duration, draft.terms, directorAudioReview,
    directorAudioModel?.verified, directorAudioModel?.disabled]);
  const directorRates: Record<string, [number, number]> = {
    'gpt-6.3-astra': [8, 40], 'gpt-6.2-sol': [2, 10], 'gpt-6.1-terra': [1, 5], 'gpt-6-luna': [.1, .5],
    'gpt-6.2-astra': [8, 40], 'gpt-6.1-sol': [2, 10], 'gpt-6-sol': [2, 10],
    'gpt-6-astra': [10, 50], 'gpt-5.6': [5, 30], 'gpt-5.6-sol': [5, 30],
    'gpt-5.6-terra': [2, 12], 'gpt-5.6-luna': [.2, 1.2], 'gpt-5.5': [5, 30], 'gpt-5.5-2026-04-23': [5, 30],
    'gpt-5.4': [2.5, 15], 'gpt-5.4-mini': [.75, 4.5], 'gpt-5.4-mini-2026-03-17': [.75, 4.5],
  };
  const directorTextTokens = Math.ceil(new TextEncoder().encode(JSON.stringify({
    document: videoDocument(reviewed), timestamped_segments: reviewed?.segments ?? [], terms: draft.terms,
    duration_seconds: info?.duration, source_language: detected,
  })).length / 3);
  const directorRate = directorModel ? directorRates[directorModel.id] : undefined;
  const directorTextEstimate = directorRate ?
    (directorTextTokens * directorRate[0] + Math.min(directorTextTokens, 8000) * directorRate[1]) / 1_000_000 : undefined;
  const directorAudioEstimate = directorAudioReview && info?.duration ? info.duration / 60 * .0045 : 0;
  const imageInputRate = directorModel && ({
    'gpt-6-astra': 10, 'gpt-5.6-sol': 5, 'gpt-5.6-terra': 2, 'gpt-5.6-luna': .2,
    'gpt-5.5': 5, 'gpt-5.5-2026-04-23': 5, 'gpt-5.4': 2.5,
    'gpt-5.4-mini': .75, 'gpt-5.4-mini-2026-03-17': .75,
  } as Record<string, number>)[directorModel.id];
  const directorImageEstimate = imageInputRate === undefined ? undefined :
    (24 * Math.ceil(1920 / 32) * Math.ceil(1080 / 32) * 1.2 * imageInputRate / 1_000_000);
  const mediaTokens = Math.ceil((info?.duration ?? 0) * 20) + Math.ceil((info?.duration ?? 0) / 5) * 404;
  const astraPass = ((mediaTokens + directorTextTokens) * 8 + 5000 * 40) / 1_000_000;
  const candidatesForReview = !v2 && hosted && !native.dirty && eligible.length===1 ? renders.filter(row=>
    row.history.inputs.some(input=>input.revision_id && input.revision_id===eligible[0].revision_id) &&
    row.history.video_timing?.failure?.candidate?.length) : [];
  const recovery = candidatesForReview.find(row=>row.task.id===recoveryId);
  const candidate = recovery?.history.video_timing?.failure?.candidate;
  const candidateEdits = Object.fromEntries((candidate ?? []).map(line=>[line.id,candidateText[recoveryId+'/'+line.id] ?? line.display]));
  const conflicts = renders.find(row => row.history.inputs.some(input => input.revision_id && input.revision_id === selectedText?.revision_id))
    ?.history.video_timing?.failure?.sections ?? [];
  const beatPreferences = (revision?: string | null) => candidate ? candidate.map((line,index)=>{
    const pref = preferences[recoveryId+'/'+line.id];
    return {index,start_ms:pref?.start_ms ?? line.start_ms,
      speed_percent:tts.selection?.engine==='kokoro-82m' ? pref?.speed_percent ?? line.speed_percent : 100};
  }) : Object.entries(preferences)
    .filter(([key]) => revision && key.startsWith(revision + '/'))
    .map(([key,value]) => ({ index:Number(key.split('/')[1]), start_ms:value.start_ms,
      speed_percent:tts.selection?.engine === 'kokoro-82m' ? value.speed_percent ?? (v2?sync.normal:100) : 100 }));
  const session = !v2 && hosted && keepVideo && lease && lease.project === project && lease.asset === assetId ? lease.id : undefined;
  const forecast = (hosted ? eligible[0]?.director_plan?.forecast : undefined) as
    {predicted_ms?:number;available_ms:number;confidence:string;dense?:boolean;replan_error?:string}|undefined;
  const densityKey = JSON.stringify([eligible[0]?.revision_id,tts.selection?.model,standardVoice(tts.selection, eligible[0]?.language ?? selectedLanguage)]);
  const denseDraft = !!forecast?.dense && !candidate && !native.dirty && eligible[0]?.document_text == null;
  const directorRevisionSignature = JSON.stringify([recovery?.task.id,candidateEdits,session,keepVideo,retention,directorGeneration, directorModel?.id, directorSelection, hosted, budget, unlimited, rounds, refreshSpeech, preferences, revisionVideo, conversion, draft.terms,
    assetId, info?.duration, eligible.map(item => [item.revision_id, videoDocument(item)]),
    tts.selection, tts.referenceRequired ? voice?.id : undefined, include]);
  const directorRevisionEstimate = directorRate
    ? 2 * (4000 * directorRate[0] + 2000 * directorRate[1]) / 1_000_000 : undefined;
  const adapter = llm.engine && provider && provider !== 'unavailable' ? provider.text_providers[llm.engine.id] : undefined;
  const llmTo = translating ? targets : [hosted ? hostedLanguage : detected];
  const whyStt = !assetId ? tr('Import an accessible video first.', '请先导入可访问的视频。') :
    info && !info.audio ? projectMessage(tr, 'video_audio_missing') :
    !stt.mediaReady ? projectMessage(tr, 'media_tools_missing') :
    directorMode && stt.cloud ? projectMessage(tr, 'director_local_transcription_required') :
    sttConsent.blocker ? sttConsent.blocker :
    !sttLanguage || !stt.model?.ready || stt.incompatibleDevice ?
      tr('Choose a ready STT model and a supported language and device.', '请选择已就绪的转录模型及其支持的语言和设备。') : undefined;
  const factChanges = v2 ? eligible[0]?.director_plan?.facts as {missing?:string[];added?:string[]}|undefined : undefined;
  const checkFacts = !!(factChanges?.missing?.length || factChanges?.added?.length);
  const reviewedFacts = !!eligible[0]?.revision_id && !native.dirty && factRevision===eligible[0].revision_id;
  const v2Block = v2 && (tts.selection?.engine!=='kokoro-82m' || invalidSync)
    ? tr('Select Kokoro and check the V2 speed and gap ranges.', '请选择 Kokoro 并检查 V2 语速与间隔范围。') : undefined;
  const qualityKey = JSON.stringify([directorPolishSignature,result?.revision_id]);
  const whyLlm = v2Block ?? (hosted && (!assetId || !info?.audio || (!unlimited && !(Number.isFinite(+budget) && +budget >= .01)))
    ? tr('Choose an MP4 with audio and an estimated budget of at least $0.01.', '选择带音频的 MP4 并设置 至少 0.01 美元预算。')
    : directorMode ? !videoAudio && (!reviewed?.revision_id || !videoDocument(reviewed).trim())
    ? tr('Transcribe the video or enter source text first.', '请先转录视频或输入源文本。')
    : !directorModel || !directorEngine || !directorModel.ready || provider === 'unavailable'
      ? tr('Choose a verified OpenAI Director model in AI Manager → Cloud APIs.', '请在 AI 管理 → 云端 API 中选择并验证 OpenAI Director 模型。')
      : !directorCloud?.configured || directorCloud.connection_status !== 'connected'
        ? projectMessage(tr, 'credential_required')
        : directorAudioReview && !directorAudioReady ? projectMessage(tr, 'director_audio_model_required')
        : directorApproval !== directorPolishSignature
          ? tr('Review the OpenAI data and cost disclosure, then approve this request.', '请检查 OpenAI 数据和费用说明，并批准此请求。') : undefined
    : !reviewed?.revision_id || !videoDocument(reviewed).trim()
    ? tr('Enter or transcribe source text.', '请输入或转录源文本。')
    :
    !llm.selection || !llm.model || !adapter || llm.incompatibleDevice || !llm.model.ready
      ? tr('Choose an available text processing model.', '请选择可用的文本处理模型。') :
    adapter.credential_required && (provider === 'unavailable' || !provider?.credential_configured) ? projectMessage(tr, 'credential_required') :
    !llmTo.length || !modelLanguage(llmLanguages, detected) || llmTo.some(item => !modelLanguage(llmLanguages, item))
      ? tr('Select languages supported by the text model.', '请选择文本模型支持的语言。') :
    llm.cloud && approval !== signature ? tr('Allow cloud text processing to continue.', '请允许云端文本处理后继续。') : undefined);
  const whyTts = v2Block ?? (v2 && eligible[0]?.director_plan?.contract!=='plan.v2' ? tr('Analyze a V2 plan first.', '请先生成 V2 计划。') : hosted && !unlimited && !(Number.isFinite(+budget) && +budget >= .01)
    ? tr('Enter an estimated budget of at least $0.01.', '请输入至少 0.01 美元的预计预算。') : conversion !== undefined && (!conversionReady || !profiles.voices.some(v => v.id === conversion && v.reference_ready))
    ? tr('Choose a ready conversion engine and voice profile.', '请选择就绪的转换引擎与声音档案。') : !assetId ? tr('Import an accessible video.', '请导入可访问的视频。') :
    !spoken.length ? (translating
      ? tr('Translate the text or enter a translation before generating video.', '请先翻译文本或输入译文，再生成视频。')
      : tr('Polish the text or enter polished text before generating video.', '请先润色文本或输入润色后的文本，再生成视频。')) :
    !spoken.some(item => validTiming(item)) ? tr('Align the text with the source speech first.', '请先将文本与源语音对齐。') :
    tts.referenceRequired && !voice?.reference_ready ? tr('Choose an accessible voice profile.', '请选择可访问的声音档案。') :
    directorMode && tts.cloud ? tr('OpenAI Director uses local speech production. Choose a local TTS model.', 'OpenAI Director 使用本地语音制作。请选择本地 TTS 模型。') :
    ttsConsent.blocker ? ttsConsent.blocker :
    !tts.model?.ready || tts.incompatibleDevice ? tr('Choose a ready speech model and compatible device.', '请选择已就绪的语音合成模型和兼容设备。') :
    !eligible.length ? tr('Choose a supported speech language.', '请选择支持的语音语言。') : undefined);

  useEffect(() => {
    if (!assetId || busy || native.busy || !draft.transcripts.some(row => row.asset_id === null && row.document_text != null)) return;
    const carry = draft.transcripts.filter(row => row.asset_id === null && row.document_text != null &&
      !documents.some(item => item.stage === row.stage && sameTextLanguage(item.language, row.language)));
    if (!carry.length) return;
    native.edit(previous => ({ ...previous, transcripts: [...previous.transcripts.filter(row => !carry.includes(row)),
      ...carry.map(row => ({ ...row, id: crypto.randomUUID(), revision_id: null, asset_id: assetId }))] }));
  }, [assetId, busy, draft.transcripts, native]);
  useEffect(() => {
    if (!visible || !assetId || !native.available) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = () => void projectCall('video_info', { project, asset: assetId }).then(
      value => { if (alive) setMetadata({ id: assetId, info: value }); },
      error => {
        if (!alive) return;
        if (transientProjectError(error)) timer = setTimeout(load, 750);
        else setMetadata({ id: assetId, error });
      });
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [project, assetId, native.available, visible]);
  function setWorkflow(update: Partial<Workflow>) {
    native.setSetting('workflows', previous => ({ ...previous, file: { ...initial, ...previous?.file, ...update, input: 'video' } }));
  }
  async function submit(stage: VideoOperation | 'preview_video', payloads: Omit<ProductionRequest, 'request_id' | 'asset_id'>[], input = assetId) {
    const textOnly = stage === 'polish' || stage === 'translate';
    if (!(stage === 'render_video' ? canGenerate : textOnly ? canProcess : canRun && input) ||
        submittingRef.current || !payloads.length) return;
    submittingRef.current = true;
    setSubmitting(true);
    const batch = crypto.randomUUID();
    const errors: string[] = [];
    const ids: string[] = [];
    if (stage !== 'preview_video') setSubmission({ batch, asset: input, stage, errors: [], ids: [] });
    else setPreviewFailure(undefined);
    try {
      for (const payload of payloads) {
        try {
          const task = await projectCall('production_job', { project, payload: { ...payload, request_id: crypto.randomUUID(),
            asset_id: input, video_workflow: true, ...(stage === 'preview_video' ? {} : { video_mode: mode, video_batch: batch }) } });
          ids.push(task.id);
          access.remember(task);
        } catch (error) {
          errors.push((payload.language ? displayLanguage(payload.language, tr) + ' · ' : '') + projectMessage(tr, error));
        }
      }
      if (stage !== 'preview_video') setSubmission({ batch, asset: input, stage, errors: [...errors], ids: [...ids] });
      else if (errors.length) setPreviewFailure({ input, message: errors[0] });
    } finally { submittingRef.current = false; setSubmitting(false); access.refresh(); }
  }
  function reviewRun(repeat: boolean, hasEdits: boolean, run: (fresh: boolean, replace: boolean) => void, requireReplace = hasEdits) {
    if (repeat || hasEdits) {
      setForce(false);
      setReplace(false);
      setConfirmation({ hasEdits, requireReplace, run });
    } else run(false, false);
  }
  function processText() {
    const selectedLlm = directorMode ? directorSelection : llm.selection;
    if (whyLlm || !selectedLlm || (!videoAudio && !reviewed?.revision_id)) return;
    const instructions = mode === 'polish' ? polishingStyles[style].instruction : '';
    const configured: Record<string, string | number | boolean> = selectedLlm.parameters;
    const parameters = { ...configured,
      instructions: (instructions + ' ' + String(configured.instructions ?? '')).trim().slice(0, 2000) };
    const existing = results.filter(item => llmTo.some(lang => sameTextLanguage(lang, item.language)));
    const hasEdits = existing.some(item => item.document_text?.trim());
    const run = (fresh: boolean, replace: boolean) => {
      const continuous = !v2 && hosted && keepVideo ? crypto.randomUUID() : undefined;
      if (hosted) setLease(continuous ? {id:continuous,asset:assetId,project} : undefined);
      const requests = llmTo.map(language => ({ operation: mode, language, revision_id: videoAudio ? undefined : reviewed?.revision_id ?? undefined,
      ...(hosted ? { hosted_video: true, director_v2:v2, diagnostic_days:v2 ? Number(retention) : 0, sync_policy:v2?sync:undefined, production_session:continuous, allow_replan:!v2 && replan, upload_consent: directorApproval === directorPolishSignature,
        hosted_budget: unlimited ? 2 : +budget, unlimited_budget: unlimited,
        calibration_engine: tts.selection?.engine, calibration_voice: String(standardVoice(tts.selection, language) ?? ''),
        director_transcription: videoAudio ? 'openai' as const : 'local' as const,
        replace_transcript: videoAudio && !!(source || corrected) } : {}),
      fresh_processing: !!continuous || fresh, replace_video_edits: replace,
      approved: directorMode ? directorApproval === directorPolishSignature : llm.cloud && approval === signature,
      cloud_generation: directorMode ? directorGeneration : llm.cloud && approval === signature ? cloudGeneration : undefined,
      director_mode: directorMode,
      director_audio_review: !hosted && directorMode && directorAudioReview,
      selection: { ...selectedLlm, parameters, capability: translating ? 'translation' : 'text_polishing' } }));
      void submit(mode, requests, asset?.id);
      setApproval('');
      if (directorMode) setDirectorApproval('');
    };
    reviewRun(!!existing.length || !!jobs(mode).length || videoAudio && !!reviewed, hasEdits || videoAudio && !!corrected, run);
  }
  function transcribe() {
    const run = (fresh: boolean, replace: boolean) => {
      void submit('transcribe', [{ operation: 'transcribe', selection: stt.selection,
      language: sttLanguage, replace_transcript: !!(source || corrected),
      fresh_processing: fresh, replace_video_edits: replace, video_mode: mode,
      director_mode: directorMode && !hosted,
      director_transcription: directorMode ? 'local' : undefined,
      approved: directorMode ? false : sttConsent.approved,
      cloud_generation: directorMode ? undefined : sttConsent.generation }]);
      sttConsent.clear();
    };
    reviewRun(!!(source || corrected || jobs('transcribe').length), !!videoDocument(corrected).trim(), run, false);
  }
  const upstreamSettings = {
    video_source_language: sourceLanguage, video_polishing_style: translating ? '' : style,
    video_stt: videoAudio ? 'director-audio' : JSON.stringify([stt.selection?.engine, stt.selection?.model, stt.selection?.model_revision, stt.selection?.device]),
    video_llm: hosted ? 'hosted-astra' : JSON.stringify([llm.selection?.engine, llm.selection?.model, llm.selection?.model_revision, llm.selection?.device]),
  };
  const fresh = (row: typeof renders[number], item?: Transcript) => {
    const identity = row.task.requested_identity;
    const requested = tts.selection;
    const approvedReview = identity?.parameters.confirmed_review_revision_id;
    const reviewMatches = !!approvedReview && approvedReview === reviewed?.revision_id;
    return !native.dirty && !!item && validTiming(item) && (!row.history.outdated_inputs || reviewMatches) &&
      (!needsNarrationReview(item, reviewed) || reviewMatches) &&
      row.history.inputs.some(ref => ref.revision_id === item.revision_id) &&
      identity?.model === requested?.model && identity?.model_revision === requested?.model_revision && identity?.engine === requested?.engine &&
      (requested?.device === 'auto' || identity?.device === requested?.device) &&
      !!identity && identity.parameters.conversion_voice === conversion && (tts.cloud ? identity.parameters.cloud_voice === cloudVoice :
        tts.referenceRequired ? identity.parameters.voice_profile === voice?.id :
        identity.parameters.standard_voice === standardVoice(tts.selection, item.language)) && identity.parameters.include_subtitles === include &&
      Object.entries(upstreamSettings).every(([key, value]) => identity.parameters[key] === value) &&
      Object.entries(requested?.parameters ?? {}).every(([key, value]) =>
        (requested?.engine === 'kokoro-82m' && ['standard_voice', 'mandarin_voice'].includes(key)) || identity.parameters[key] === value);
  };
  async function render(voicePreview = false, previewIndex?: number) {
    const selection = tts.selection;
    if (!voicePreview && denseDraft && densityOverride!==densityKey) return;
    if (recovery && !voicePreview && directorRevisionApproval!==directorRevisionSignature) return;
    if (!canGenerate || whyTts || (tts.referenceRequired && !voice) || !selection || renderPreparation.current) return;
    renderPreparation.current = true;
    setPreparingRender(true);
    setRenderFailure(undefined);
    try {
      const snapshot = await native.prepareVideoGeneration(project);
      if (!snapshot) return;
      const currentDocuments = snapshot.draft.transcripts.filter(item => item.asset_id === assetId);
      const { source: raw, corrected: review, reviewed: currentReview } = videoTextInputs(currentDocuments, sourceLanguage);
      const planned = eligible.map(item => currentDocuments.find(candidate => candidate.id === item.id));
      if (snapshot.draft.settings.active_asset_id !== assetId || !sameDraftValue(snapshot.draft.settings, settings) ||
          planned.some((item, index) => !item?.revision_id || !validTiming(item, raw, review) ||
            videoDocument(item) !== videoDocument(eligible[index]) ||
            !sameDraftValue(item.segments, eligible[index].segments) ||
            (tts.cloud && item.revision_id !== eligible[index].revision_id))) {
        setRenderFailure(projectMessage(tr, 'video_review_changed'));
        return;
      }
      const items = planned.filter((item): item is Transcript => !!item);
      const reviewNarration = items.some(item => needsNarrationReview(item, currentReview));
      const run = (fresh: boolean) => {
        void submit('render_video', items.map(item => ({ operation: 'render_video', language: ttsCode(item),
          project_revision: snapshot.project.revision, revision_id: item.revision_id!,
          confirmed_review_revision_id: needsNarrationReview(item, currentReview) ? currentReview?.revision_id ?? undefined : undefined,
          director_mode: directorMode, reviewed_v2_facts:v2 && reviewedFacts, director_v2:v2, sync_policy:v2?sync:undefined,
          conversion_voice: conversion, voice_preview: voicePreview, preview_index: previewIndex,
          beat_preferences: hosted && (v2 || voicePreview || directorRevisionApproval === directorRevisionSignature)
            ? beatPreferences(item.revision_id) : undefined,
          hosted_budget: hosted && !unlimited ? +budget : undefined,
          unlimited_budget: hosted && unlimited, production_rounds: rounds,
          recovery_task: recovery?.task.id, candidate_edits: recovery ? candidateEdits : undefined,
          production_session: !voicePreview && directorRevisionApproval === directorRevisionSignature ? session : undefined,
          diagnostic_days: hosted ? Number(retention) : 0,
          measured_production: !v2 && hosted && !voicePreview && directorRevisionApproval === directorRevisionSignature,
          refresh_speech: !v2 && hosted && refreshSpeech && fresh,
          upload_consent: !v2 && hosted && !session && !voicePreview && revisionVideo && directorRevisionApproval === directorRevisionSignature,
          director_revision_consent: !v2 && !voicePreview && directorMode && directorRevisionApproval === directorRevisionSignature,
          director_revision_model: !v2 && !voicePreview && directorMode && directorRevisionApproval === directorRevisionSignature
            ? directorModel?.id : undefined,
          voice_id: tts.referenceRequired ? voice?.id : undefined, include_subtitles: include,
          fresh_processing: fresh,
          approved: directorMode ? directorRevisionApproval === directorRevisionSignature : ttsConsent.approved,
          cloud_generation: directorMode ? directorGeneration : ttsConsent.generation,
          selection: { ...selection, capability: tts.referenceRequired ? 'voice_cloning' : 'tts',
            parameters: { ...selection.parameters, ...upstreamSettings, text_input_language: item.language } } })));
        if (!voicePreview && directorRevisionApproval === directorRevisionSignature) setLease(undefined);
        setDirectorRevisionApproval('');
        setRefreshSpeech(false);
        ttsConsent.clear();
      };
      if (reviewNarration) {
        setForce(false);
        setConfirmation({ hasEdits: false, requireReplace: false, reviewNarration, repeat: !!renders.length, run });
      } else if (voicePreview) run(false);
      else reviewRun(!!renders.length, false, run);
    } finally {
      renderPreparation.current = false;
      setPreparingRender(false);
    }
  }
  const readyOutput = (row: typeof renders[number]) =>
    media.some(item => item.id === assetOutput(row) && item.availability === 'ready');
  const generated = renders.filter(row => row.task.state === 'completed' && readyOutput(row)).map(row => {
    const language = String(row.task.requested_identity?.parameters.text_input_language ?? taskLanguage(row.task));
    const item = candidates.find(candidate => sameTextLanguage(candidate.language, language));
    return { row, language, id: assetOutput(row)!, fresh: fresh(row, item) };
  }).filter((entry, index, list) => !translating || list.findIndex(other => sameTextLanguage(other.language, entry.language)) === index);
  const [generation, setGeneration] = useState('');
  const finished = (task: typeof generated[number]['row']['task']) => task.finished_at ?? task.updated_at;
  if (!translating) generated.sort((a, b) => Date.parse(finished(b.row.task)) - Date.parse(finished(a.row.task)));
  const output = generated.find(entry => translating ? sameTextLanguage(entry.language, videoLanguage) :
    entry.row.task.id === generation) ?? generated[0];
  const generationLabel = (id: string) => {
    const row = generated.find(entry => entry.row.task.id === id)?.row;
    if (!row) return '';
    const profile = String(row.history?.runs.at(-1)?.actual_identity?.parameters.voice_profile ??
      row.task.requested_identity?.parameters.voice_profile ?? '');
    const voiceName = profiles.voices.find(item => item.id === profile || item.aliases?.includes(profile))?.name;
    const when = new Date(finished(row.task)).toLocaleString(tr('en-CA', 'zh-CN'), { hourCycle: 'h23' });
    const standardVoice = row.task.requested_identity?.parameters.standard_voice;
    const target = row.task.requested_identity?.parameters.conversion_voice;
    const converted = target ? ' → ' + (profiles.voices.find(p => p.id === target)?.name ?? 'Chatterbox VC') : '';
    return (standardVoice || voiceName || tr('Default voice', '默认声音')) + converted + ' · ' + when;
  };
  const activeSubmission = submission?.asset === asset?.id ? submission : undefined;
  const relevantJob = (row: typeof renders[number]) => {
    const stage = row.task.operation.slice('prototype:'.length);
    return (stage === 'transcribe' || stage === mode || stage === 'render_video') &&
      (!row.task.requested_identity?.parameters.video_mode || row.task.requested_identity.parameters.video_mode === mode);
  };
  const processing = related.filter(relevantJob)
    .sort((a, b) => Number(pending(b.task)) - Number(pending(a.task)) || b.task.created_at.localeCompare(a.task.created_at));
  const primary = processing[0]?.task;
  const batch = activeSubmission?.batch ?? primary?.requested_identity?.parameters.video_batch;
  const currentJobs = batch ? processing.filter(row => row.task.requested_identity?.parameters.video_batch === batch) : processing.slice(0, 1);
  const jobNames = {
    transcribe: tr('Transcribe Video', '转录视频'), polish: tr('Polish Text', '润色文本'),
    translate: tr('Translate Text', '翻译文本'), render_video: tr('Generate Video', '生成视频'),
  };
  const progressStages: Record<string, string> = {
    preparing_audio: tr('Preparing audio', '正在准备音频'), transcribing: tr('Transcribing', '正在转录'),
    understanding_lesson: tr('Understanding the complete lesson', '正在理解完整课程'),
    converting_voice: tr('Converting speech locally','本地转换声音'), uploading_video: tr('Uploading authorized video','上传已授权视频'), planning_narration: tr('Planning narration','规划旁白'),
    director_planning: tr('Planning narration for the lesson', '正在规划课程旁白'),
    analyzing_screen: tr('Analyzing screen changes', '正在分析屏幕变化'),
    polishing_text: tr('Polishing text', '正在润色文本'), translating_text: tr('Translating text', '正在翻译文本'),
    generating_narration: tr('Generating narration', '正在生成旁白'),
    reconsider_density: tr('Director checking narration density','导演复核旁白密度'),
    director_timing_review: tr('Director reviewing measured timing', '导演正在审核实测时间'),
    measuring_speech: tr('Measuring speech', '正在测量语音时长'),
    validating_edits: tr('Checking editorial changes', '正在验证修订'),
    regenerating_speech: tr('Regenerating affected speech', '正在重新生成受影响的语音'),
    verifying_timeline: tr('Verifying approved timeline', '正在验证已批准的时间线'),
    needs_review: tr('Needs review', '需要审核'),
    synchronizing_audio: tr('Synchronizing audio', '正在同步音频'), assembling_video: tr('Assembling video', '正在合成视频'),
    verifying_output: tr('Verifying output', '正在验证输出'),
  };
  progressStages.director_technical_review = tr('Reviewing technical details with OpenAI Director', '正在与 OpenAI Director 复核技术内容');
  const handledBatch = useRef<string>(undefined);
  useEffect(() => {
    if (!visible || busy || !activeSubmission?.ids.length || handledBatch.current === activeSubmission.batch) return;
    const done = related.find(row => row.task.requested_identity?.parameters.video_batch === activeSubmission.batch &&
      row.task.state === 'completed' && !!trackedOutputs(row).length);
    if (!done) return;
    const result = trackedOutputs(done)[0];
    if (done.task.requested_identity?.parameters.voice_preview) {
      handledBatch.current = activeSubmission.batch;
      return;
    }
    if (activeSubmission.stage === 'render_video') {
      if (!media.some(item => item.id === result.asset_id && item.availability === 'ready')) return;
      setVideoLanguage(taskLanguage(done.task));
      setGeneration(done.task.id);
      setVideoView('result');
    } else {
      if (!documents.some(item => item.revision_id === result.revision_id)) return;
      if (activeSubmission.stage === 'transcribe') setTextView(videoDocument(corrected).trim() ? 'latest' : 'source');
      else {
        setTextLanguage(taskLanguage(done.task));
        setTextView('result');
      }
    }
    handledBatch.current = activeSubmission.batch;
  }, [activeSubmission, busy, corrected, documents, media, related, visible]);
  const selectedOutput = videoView === 'result' ? output : undefined;
  const videoInput = videoView === 'result' ? output?.id : assetId;
  const currentPreviewJob = videoView === 'source' ? previewJob : access.tracked.find(({ task, history }) => output &&
    task.operation === 'prototype:preview_video' && history.inputs.some(item => item.asset_id === output.id));
  const preview = assetOutput(currentPreviewJob);
  const playId = preview ?? videoInput;

  useEffect(() => {
    const id = selectedOutput?.id ?? (!reviewed && info?.subtitles && videoView === 'source' ? assetId : undefined);
    if (!id) return;
    let alive = true;
    void projectCall('video_captions', { project, asset: id }).then(text => {
      if (alive) setRenderedCaptions({ id, text });
    }).catch(() => { if (alive) setRenderedCaptions(undefined); });
    return () => { alive = false; };
  }, [assetId, info?.subtitles, project, reviewed?.id, selectedOutput?.id, videoView]);

  function edit(value: string, review = false, view = textView) {
    const selectedText = view === 'result' ? result : view === 'latest' ? source : reviewed;
    const editLanguage = view === 'result' ? selectedLanguage : detected;
    if (!editLanguage || view === 'latest') return;
    const original = selectedText?.stage === 'source' ? undefined : selectedText;
    const reusable = original && sameTextLanguage(editLanguage, original.language) ? original : undefined;
    const directorBlocks = value.split(/\r?\n/).map(block => block.trim()).filter(Boolean);
    const directorAligned = reusable?.timing_mode === 'director_plan' &&
      directorBlocks.length === reusable.segments.length && reusable.segments.every(segment =>
        segment.start_ms !== null && segment.end_ms !== null && !!segment.lineage.length)
      ? reusable.segments.map((segment, index) => ({ ...segment, text: directorBlocks[index] })) : null;
    const aligned = directorAligned ?? (source ? (reassociateVideoText(value, source.segments, reusable?.segments ?? [], review) ??
      (!review && original && validTiming(original) ? reassociateVideoText(value, original.segments, original.segments) : null)) : null);
    const stage = view === 'source' ? 'corrected' : translating ? 'translated' : 'polished';
    const updated: Transcript = {
      id: reusable?.id ?? crypto.randomUUID(), stage, language: reusable?.language ?? editLanguage, asset_id: asset?.id ?? null,
      revision_id: reusable?.revision_id ?? null,
      input_revision_id: (stage === 'corrected' ? source?.revision_id : reviewed?.revision_id) ?? null,
      timing_revision_id: aligned ? (directorAligned && reusable
        ? reusable.timing_revision_id : source?.revision_id) : null, document_text: value,
      timing_mode: directorAligned ? 'director_plan' : 'source',
      media_duration_ms: directorAligned ? reusable?.media_duration_ms : null,
      review_notes: reusable?.review_notes ?? [],
      director_plan: directorAligned ? reusable?.director_plan : null,
      segments: aligned || untimedVideoText(value, reusable?.segments ?? []),
    };
    native.edit(previous => ({ ...previous, transcripts: [...previous.transcripts.filter(item => item.id !== updated.id), updated] }));
  }
  const captions = selectedText && validTiming(selectedText) ? videoSubtitles(selectedText.segments, format, info?.duration) : null;
  const previewCaptions = videoView === 'source' && selectedText && validTiming(selectedText)
    ? videoSubtitles(selectedText.segments, 'VTT', info?.duration)
    : renderedCaptions?.id === videoInput ? renderedCaptions?.text ?? null : null;
  const canAlign = !!source && !!selectedText && !validTiming(selectedText) && timedVideoSegments(source.segments, info?.duration) &&
    videoDocument(selectedText).trim().split(/\r?\n[ \t]*\r?\n+/).length === source.segments.length;
  const wait = canRun ? undefined : assetId && info && !busy
    ? tr('Saving the draft…', '正在保存草稿…') : undefined;
  const name = (lang: string) => `Voxora-${lang.replace(/[^\p{L}\p{N}-]+/gu, '-').slice(0, 48)}.mp4`;
  async function save(kind: 'subtitles' | 'one' | 'all') {
    if (exporting) return;
    const chinese = tr('en', 'zh') === 'zh';
    setExportStatus(undefined);
    setExporting(true);
    try {
      const result = kind === 'subtitles' && captions ? await exportAction({ kind: 'save_subtitles', project, content: captions,
        name: name(editLanguage).replace(/\.mp4$/, '.' + format.toLowerCase()), chinese }) :
        kind === 'all' && generated.length ? await exportAction({ kind: 'save_all_videos', project, chinese,
          items: generated.map(item => ({ name: name(item.language), asset: item.id })) }) :
        selectedOutput && await exportAction({ kind: 'save_video', project, name: name(selectedOutput.language), asset: selectedOutput.id, chinese });
      if (result && (result.file || kind === 'all' && result.directory)) setExportStatus({ path: kind === 'all' ? result.directory! : result.file! });
    } catch (error) { setExportStatus({ error }); }
    finally { setExporting(false); }
  }
  const sources = media.filter(item => item.mime.startsWith('video/') && !/^(?:rendered|polished|preview|vertical)-[a-f\d]{8}\.mp4$/i.test(item.name));
  const formatLabels = { SRT: 'SRT (.srt)', VTT: 'WebVTT (.vtt)' };
  return <div className="file-text-workspace file-video-workspace">
    <Dialog open={!!confirmation} onOpenChange={(_, data) => { if (!data.open) setConfirmation(undefined); }}>
      <DialogSurface><DialogBody><DialogTitle>{confirmation?.reviewNarration
        ? tr('Use the saved text?', '使用已保存的文本？') : tr('Process again', '重新处理')}</DialogTitle>
        <DialogContent>
          <p>{confirmation?.reviewNarration ? (translating
            ? tr('The transcription changed after this translation was saved. Continue with the saved Translated text, or cancel and run Translate Text again.',
              '此译文保存后转录已更改。可继续使用已保存的译文，或取消并重新翻译。')
            : tr('The transcription changed after this polished text was saved. Continue with the saved Polished text, or cancel and run Polish Text again.',
              '此润色文本保存后转录已更改。可继续使用已保存的润色文本，或取消并重新润色。'))
            : tr('Reuse a matching result if available, or run processing again. Earlier results stay in project history.',
              '如有匹配结果则复用，也可重新运行。先前结果保留在项目历史记录中。')}</p>
          {(!confirmation?.reviewNarration || confirmation.repeat) &&
            <Checkbox label={tr('Run fresh processing', '重新运行处理')} checked={force}
              onChange={(_, data) => setForce(data.checked === true)} />}
          {confirmation?.hasEdits && <Checkbox label={tr('Replace my edited text', '替换我编辑的文本')} checked={replace}
            onChange={(_, data) => setReplace(data.checked === true)} />}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmation(undefined)}>{tr('Cancel', '取消')}</Button>
          <Button appearance="primary" disabled={confirmation?.requireReplace && !replace}
            onClick={() => { setConfirmation(undefined); confirmation?.run(force, replace); }}>{tr('Continue', '继续')}</Button>
        </DialogActions>
      </DialogBody></DialogSurface>
    </Dialog>
    <TextPanel title={tr('Source Video', '源视频')} action={<Button icon={<FolderOpen20Regular />} appearance="primary" disabled={!native.available || busy || !!native.busy}
      onClick={() => void native.mediaAction('linked', undefined, 'video')}>{tr('Import Video...', '导入视频…')}</Button>}>
      {asset && <div className="file-text-header"><strong className="voice-path">{asset.name}</strong>
        <Button appearance="subtle" disabled={submitting || !!native.busy} onClick={() => access.clearSource([...related, ...previews])}>{tr('Clear Video', '清除视频')}</Button></div>}
      {asset && <small>{[info && clockTime(info.duration), info && `${info.width} × ${info.height}`,
        new Intl.NumberFormat(tr('en', 'zh-CN'), { style: 'unit', unit: 'megabyte', maximumFractionDigits: 2 }).format(asset.size / 1e6)].filter(Boolean).join(' · ')}</small>}
      {sources.length > (asset ? 1 : 0) && <SelectField label={tr('Previous inputs', '先前的输入')} value={asset?.id ?? ''} options={sources.map(item => item.id)}
        optionLabel={id => sources.find(item => item.id === id)?.name ?? ''} disabled={busy} onChange={id => native.setSetting('active_asset_id', id)} />}
      {asset && !assetId && <div className="action-row"><p role="alert">{projectMessage(tr, 'media_missing')}</p>
        <Button disabled={busy} onClick={() => void native.mediaAction('relink', asset)}>{tr('Relink Source', '重新链接源文件')}</Button></div>}
      {metadata?.id === assetId && metadata?.error !== undefined && <p role="alert">{projectMessage(tr, metadata.error)}</p>}
      {assetId && metadata?.id !== assetId && <small role="status">{tr('Reading video details…', '正在读取视频信息…')}</small>}
      {native.problem !== undefined && <p role="alert">{projectMessage(tr, native.problem)}</p>}
      <div className="file-text-pair audio-language-pair">
        <SelectField label={tr('Source Language', '源语言')} value={sourceLanguage} disabled={busy}
          options={['auto', ...languageChoices(sttLanguages, sourceLanguage === 'auto' ? [] : [sourceLanguage])]}
          optionLabel={value => sttSourceLabel(tr, value, stt.model?.default_source_language)}
          onChange={value => native.setSetting('video_source_language', value)} />
        {mode === 'polish' && <SelectField label={tr('Polishing Style', '润色风格')} value={style} options={Object.keys(polishingStyles)}
          disabled={busy} optionLabel={value => tr(polishingStyles[value as PolishingStyle].label[0], polishingStyles[value as PolishingStyle].label[1])}
          onChange={value => native.setSetting('polishing_style', value as PolishingStyle)} />}
        {translating && <TargetLanguages tr={tr} compact selected={targets} exclude={detected}
          supported={allowedTargets} onChange={values => { if (!busy) setWorkflow({ targets: values }); }} />}
      </div>
      {translating && workflow.targets.length !== targets.length && <small role="status">{tr('A target matching the detected source language was excluded.',
        '已排除与检测到的源语言相同的目标语言。')}</small>}
    </TextPanel>
    <div className={`file-video-grid${expanded ? ' file-video-expanded' : ''}`}>
      <TextPanel title={tr('Video Preview', '视频预览')}>
        <div className="file-text-pair">
          <SelectField label={tr('Video version', '视频版本')} options={['source', 'result']} value={videoView}
            optionLabel={value => value === 'source' ? tr('Original', '原始') : outputLabel}
            onChange={value => setVideoView(value as typeof videoView)} />
          {!translating && videoView === 'result' && output &&
            <SelectField label={tr('Generation', '生成版本')} value={output.row.task.id}
              options={generated.map(entry => entry.row.task.id)} optionLabel={generationLabel} onChange={setGeneration} />}
          {translating && videoView === 'result' && <SelectField label={tr('Video language', '视频语言')}
            value={output?.language ?? ''} options={generated.map(row => row.language)}
            optionLabel={value => displayLanguage(value, tr)} onChange={setVideoLanguage} />}
        </div>
        <VideoPlayer key={playId} tr={tr} url={playId ? mediaUrl(project, playId) : undefined} subtitles={previewCaptions}
          show={show} onError={() => setPlayError(playId)} />
        {playId && playError === playId && <p role="alert">{tr('This browser cannot play the video encoding.', '此浏览器无法播放该视频编码。')}</p>}
        {previewFailure && previewFailure.input === videoInput && <p role="alert">{previewFailure.message}</p>}
        {videoInput && info && !preview && (playError === playId || videoView === 'source' && !['video/mp4', 'video/webm'].includes(asset?.mime ?? '')) &&
          <Button disabled={!canRun} onClick={() => void submit('preview_video', [{ operation: 'preview_video' }], videoInput)}>
            {tr('Prepare Playback', '准备播放')}</Button>}
        {currentPreviewJob && <TaskStatus tr={tr} task={currentPreviewJob.task} refresh={access.refresh} />}
        <Checkbox label={tr('Show Subtitles', '显示字幕')} disabled={!previewCaptions} checked={show && !!previewCaptions}
          onChange={(_, data) => setShow(data.checked === true)} />
        {selectedOutput && !selectedOutput.fresh && <small role="status">{tr('Previous video. Current text, voice or settings differ.', '这是先前的视频。当前文本、声音或设置已有变化。')}</small>}
      </TextPanel>
      <TextPanel title={tr('Text Editor', '文本编辑器')}
        action={<Button size="small" onClick={() => setExpanded(value => !value)}>{expanded ? tr('Restore', '还原') : tr('Expand', '展开')}</Button>}>
        <div className="file-text-pair">
          <SelectField label={tr('Text version', '文本版本')}
            options={corrected && source ? ['source', 'latest', 'result'] : ['source', 'result']}
            value={textView === 'latest' && (!corrected || !source) ? 'source' : textView}
            optionLabel={value => value === 'source' ? tr('Transcribed', '已转录') :
              value === 'latest' ? tr('Latest transcription', '最新转录') : outputLabel}
            onChange={value => setTextView(value as typeof textView)} />
          {translating && textView === 'result' && <SelectField label={tr('Text language', '文本语言')}
            value={selectedLanguage} options={resultLanguages}
            optionLabel={value => displayLanguage(value, tr)} onChange={setTextLanguage} />}
        </div>
        <div className={hosted && textView === 'result' ? 'file-text-pair' : 'module-stack'}>
        {hosted && textView === 'result' && <TextResult tr={tr} label={tr('Original Transcript','原始转录')}
          language={detected} value={videoDocument(reviewed)} disabled={busy}
          project={project} desktop={native.desktop} counts videoDocument onChange={v => edit(v,false,'source')}>
          <small>{tr('Edits are saved separately from the original.','编辑内容与原始转录分别保存。')}</small>
        </TextResult>}
        <TextResult key={`${asset?.id ?? 'draft'}:${textView}:${editLanguage}`} tr={tr} label={hosted && textView === 'result' ? tr('Polished Text','润色文本') : tr('Document', '文档')}
          language={editLanguage || detected} value={videoDocument(selectedText)} disabled={busy || !editLanguage || textView === 'latest'}
          project={project} desktop={native.desktop} counts videoDocument onChange={edit}>
          <SelectField label={tr('Subtitle Format', '字幕格式')} value={format} options={['SRT', 'VTT']}
            optionLabel={value => formatLabels[value as keyof typeof formatLabels]} onChange={value => setFormat(value as typeof format)} />
          <Button disabled={!captions || exporting} onClick={() => void save('subtitles')}>{tr('Save Subtitles...', '保存字幕…')}</Button>
        </TextResult>
        </div>
        {hosted && selectedText?.revision_id === result?.revision_id && candidatesForReview.length > 0 && <details>
          <summary>{tr('Needs review · compare and resume retained narration','需要审核 · 比较并继续保留的旁白')}</summary>
          <SelectField label={tr('Production version','制作版本')} value={recovery?.task.id ?? ''} disabled={busy || native.dirty}
            options={['',...candidatesForReview.map(r=>r.task.id)]} onChange={setRecoveryId}
            optionLabel={id=>id ? new Date(candidatesForReview.find(r=>r.task.id===id)?.task.started_at ?? 0).toLocaleString()
              : tr('Use original polished draft','使用原始润色稿')} />
          {candidate && <>
            <small>{tr('Generate Video will use this candidate with paid review. Edits here last for this session. Your original draft is unchanged. Preview plays under Voice preview and conversion.',
              '生成视频时通过付费审核使用此版本。这里的编辑仅保留在当前会话，原稿不变。请在声音试听和转换中播放。')}</small>
            <Checkbox checked={unresolvedOnly} onChange={(_,v)=>setUnresolvedOnly(v.checked===true)}
              label={tr('Only unresolved lines','仅显示未解决片段')} />
            {candidate.map((line,i)=>{
              const issue = recovery?.history.video_timing?.failure?.sections?.find(c=>c.paragraph===line.id);
              if (unresolvedOnly && !issue) return null;
              const key = recoveryId+'/'+line.id;
              const pref = preferences[key];
              return <div key={key} className="module-stack">
                <strong>{i+1} · {(line.duration_ms/1000).toFixed(3)} s {issue && ' · +'+(issue.missing_ms/1000).toFixed(3)+' s'}</strong>
                <textarea aria-label={tr('Retained narration','保留的旁白')+' '+(i+1)} rows={3} disabled={busy}
                  value={candidateText[key] ?? line.display} onChange={e=>setCandidateText({...candidateText,[key]:e.target.value})}/>
                <div><label>{tr('Start (s)','开始（秒）')} <input type="number" step=".01" min={0} disabled={busy}
                  value={(pref?.start_ms ?? line.start_ms)/1000} onChange={e=>setPreferences({...preferences,[key]:{...pref,start_ms:Math.round(+e.target.value*1000)}})}/></label>
                {tts.selection?.engine==='kokoro-82m' && <label>{tr('Speed (%)','语速 (%)')} <input type="number" min={85} max={115}
                  value={pref?.speed_percent ?? line.speed_percent} disabled={busy}
                  onChange={e=>setPreferences({...preferences,[key]:{...pref,speed_percent:Math.min(115,Math.max(85,Math.round(+e.target.value)))}})}/></label>}
                <Button size="small" disabled={busy || !canGenerate || !!whyTts || native.dirty} onClick={()=>void render(true,i)}>
                  {tr('Preview line','试听此句')}</Button></div>
              </div>;
            })}
          </>}
        </details>}
        {directorMode && selectedText?.timing_mode === 'director_plan' && <details>
          <summary>{tr('Narration timing (seconds)','旁白时间（秒）')}</summary>
          {hosted && conflicts.length > 0 && <Checkbox checked={unresolvedOnly}
            onChange={(_,v)=>setUnresolvedOnly(v.checked === true)} label={tr('Only unresolved lines','仅显示未解决的片段')} />}
          {selectedText.segments.map((s,i) => {
            const key = selectedText.revision_id + '/' + i;
            const issue = conflicts.find(c => (c.origins ?? [c.paragraph]).includes('beat-'+(i+1)));
            if (hosted && conflicts.length && unresolvedOnly && !issue) return null;
            const pref = preferences[key];
            const update = (value:typeof pref) => setPreferences(old => ({...old,[key]:{...old[key],...value}}));
            const plan = selectedText.director_plan;
            const beat = Array.isArray(plan?.sections) ? plan.sections[i] : undefined;
            return <p key={s.id}>{i+1} · {issue && <strong>+{(issue.missing_ms/1000).toFixed(2)} s · </strong>}
              {hosted && !candidate && selectedText.revision_id && eligible.length === 1 && selectedText.revision_id === eligible[0].revision_id &&
                <span><Button size="small" disabled={busy || !!whyTts || !canGenerate || native.dirty} onClick={()=>void render(true,i)}>
                  {tr('Preview line','试听此句')}</Button>
                  <label>{tr('Proposed start (s)','建议开始（秒）')} <input type="number" min={0} step=".01" disabled={busy || (v2 && beat?.anchor==="hard")}
                    value={(pref?.start_ms ?? s.start_ms ?? 0)/1000}
                    onChange={e=>update({start_ms:Math.round(Number(e.target.value)*1000)})} /></label>
                  {tts.selection?.engine === 'kokoro-82m' && <label>{tr('Proposed speed (%)','建议语速 (%)')} <input type="number"
                    min={85} max={v2?sync.maximum:115} disabled={busy} value={pref?.speed_percent ?? (v2?sync.normal:100)}
                    onChange={e=>update({speed_percent:Math.max(85,Math.min(v2?sync.maximum:115,Math.round(Number(e.target.value))))})} /></label>}
                </span>}
              {((s.start_ms ?? 0)/1000).toFixed(2)} – {((s.end_ms ?? 0)/1000).toFixed(2)} · {s.text}
              {v2 && plan?.contract === 'plan.v2' && beat && <small> · {String(beat.anchor ?? '—')} · {String(beat.chapter ?? '—')}
                {sync.alternatives && [beat.concise,beat.short].filter(Boolean).map((text,i)=><span key={i}><br/>{tr('Alternative','备选')} · {String(text)}</span>)}</small>}
              {typeof beat?.visual_anchor === 'string' && <small> · {beat.visual_anchor}</small>}
              {beat?.narration === s.text && typeof beat?.spoken_text === 'string' && beat.spoken_text !== s.text &&
                <small> · {tr('Planned pronunciation','计划发音')} · {beat.spoken_text}</small>}</p>;
          })}
          {Array.isArray(selectedText.director_plan?.observation) && selectedText.director_plan.observation.map((p,i) =>
            <p key={i}>{tr('Observation','观察')} · {p.kind ?? 'essential'} · {p.start_ms/1000} – {p.end_ms/1000}</p>)}
        </details>}
        {!editLanguage && <small>{tr('Choose a target language to start a translated document.', '请选择目标语言以开始编辑译文。')}</small>}
        {selectedText && videoDocument(selectedText).trim() && !validTiming(selectedText) && <div className="file-video-timing">
          <small role="status">{!source
            ? tr('Transcribe the video to obtain source timings. Your draft will be kept.', '请转录视频以获取源时间。草稿会保留。')
            : tr(`Timing needs review. Match the source order in ${source.segments.length} paragraphs separated by blank lines, then confirm the timing.`,
              `需要检查时间。请按原始顺序使用空行分隔的 ${source.segments.length} 个段落，然后确认时间。`)}</small>
          {canAlign && <Button size="small" disabled={busy} onClick={() => edit(videoDocument(selectedText), true)}>
            {tr('Confirm Source Timing', '确认源时间')}</Button>}
        </div>}
      </TextPanel>
    </div>
    {mode === 'polish' && !!selectedText?.review_notes?.length &&
      <details key={`${assetId}:${selectedText.revision_id}`} className="panel director-review">
        <summary>{tr('Director review notes', 'Director 复核说明')} ({selectedText.review_notes.length})</summary>
        <ul tabIndex={0} aria-label={tr('Director review notes', 'Director 复核说明')}>
          {selectedText.review_notes.map((note, index) => <li key={index}>{note}</li>)}
        </ul>
      </details>}
    <SupportingVision tr={tr} project={project} source={assetId} access={access} available={native.available} />
      <TextPanel title={tr('Processing', '处理')}>
        {mode === 'polish' && <div className="file-text-pair">
          <SelectField label={tr('Processing Mode', '处理模式')} value={v2 ? 'director_v2' : hosted ? 'openai_hosted' : directorMode ? 'openai_director' : 'local_ai'}
            options={['local_ai', 'openai_director', 'openai_hosted', 'director_v2']} disabled={busy}
            optionLabel={value => value === 'director_v2' ? tr('AI Director V2 — Local Sync','AI 导演 V2 — 本地同步') : value === 'openai_hosted' ? tr('OpenAI Director — Server-Side Video', 'OpenAI Director — 服务端视频') :
              value === 'openai_director' ? tr('OpenAI Director — Client-Side Video', 'OpenAI Director — 客户端视频') : tr('Local AI', '本地 AI')}
            onChange={value => { setDirectorApproval(''); setDirectorRevisionApproval(''); if (value==='director_v2') setApplyVoice(false); setWorkflow({ processing_mode: value as 'director_v2' | 'local_ai' | 'openai_director' | 'openai_hosted' }); }} />
          {directorMode && <SelectField label={tr('OpenAI Director model', 'OpenAI Director 模型')}
            value={directorModel?.id ?? ''} options={['', ...directorCandidates.map(item => item.id)]} disabled={busy || hosted}
            optionLabel={value => value ? directorCandidates.find(item => item.id === value)?.name ?? value : tr('Choose a verified cloud model', '选择已验证的云端模型')}
            optionUnavailable={value => value && !directorCandidates.find(item => item.id === value)?.ready
              ? tr('Register and verify this model in AI Manager → Cloud APIs.', '请在 AI 管理 → 云端 API 中注册并验证此模型。') : undefined}
            onChange={value => { if (!hosted) setWorkflow({ director_model: value || null }); }} />}
          {hosted && <SelectField label={tr('Transcription source', '转录来源')} disabled={busy}
            options={['local','openai']} value={videoAudio ? 'openai' : 'local'}
            optionLabel={v => v === 'local' ? tr('Local STT', '本地转录') : tr('Director — Video Audio (estimated timing)', 'Director — 视频音频（估计时间）')}
            onChange={v => { setDirectorApproval(''); setWorkflow({director_transcription: v as 'local' | 'openai'}); }} />}
          {hosted && <SelectField label={tr('Narration language','旁白语言')} disabled={busy}
            value={hostedLanguage} options={v2 ? ['English','Mandarin Chinese'] : languageChoices(undefined,[hostedLanguage])}
            optionLabel={v => displayLanguage(v,tr)} onChange={v => setWorkflow({hosted_language:v})} />}
          {hosted && !v2 && <div className="module-stack">
            <Checkbox disabled={busy} checked={keepVideo} onChange={(_,v)=>{
              setKeepVideo(v.checked===true); setRevisionVideo(false); setDirectorApproval(''); setDirectorRevisionApproval('');
            }} label={tr('Keep video available to OpenAI Director throughout production.',
              '在整个制作过程中让 OpenAI 导演可访问视频。')} />
            {keepVideo && <small>{tr('Starts a fresh paid analysis with one original upload. Generate within 55 minutes, including review. Extra video reads may cost more. Cleanup runs after generation, cancellation, shutdown or expiry. Turning sharing off prevents reuse but an idle upload may remain until expiry. No automatic re-upload.',
              '重新付费分析并上传一次原视频。请在 55 分钟内完成审核与生成。额外读取可能收费。生成、取消、关闭或过期后清理。关闭共享后不再使用，闲置文件可能保留至过期。不会自动重新上传。')}</small>}
            <Checkbox disabled={busy} checked={replan} onChange={(_,v)=>setReplan(v.checked===true)}
              label={tr('Allow one extra paid planning pass if estimated speech is too dense','预计旁白过密时允许额外一次付费规划')} />
            <SelectField label={tr('Local rejected proposal diagnostics','本地保留被拒方案')} options={['0','1','7']} disabled={busy}
              value={retention} onChange={setRetention} optionLabel={x=>x==='0'?tr('Off','关闭'):tr(x+' day(s)',x+' 天')} />
          </div>}
          {hosted && <details><summary>{tr('Production and estimated budget', '制作与预计预算')} · {unlimited ? tr('Unlimited', '无限制') : '$'+budget}</summary>
          {v2 && <details><summary>{tr('Local synchronization settings','本地同步设置')}</summary>
            {([['normal','Normal %','正常 %'],['low','Preferred minimum %','首选最低 %'],['high','Preferred maximum %','首选最高 %'],
              ['maximum','Speed cap %','语速上限 %'],['minimum_gap','Minimum gap ms','最短间隔毫秒'],['gap_low','Preferred gap min ms','首选最短间隔毫秒'],
              ['gap_high','Preferred gap max ms','首选最长间隔毫秒']] as const).map(([key,en,zh])=>
              <div key={key}><label>{tr(en,zh)} <input type="number" disabled={busy} value={sync[key]}
                onChange={e=>setSync({...sync,[key]:Math.round(+e.target.value)})}/></label></div>)}
            <Checkbox checked={sync.alternatives} disabled={busy} label={tr('Allow verified shorter versions','允许使用通过检查的精简版本')}
              onChange={(_,v)=>setSync({...sync,alternatives:!!v.checked})}/>
          </details>}
            {recorded.tokens > 0 && <p>{tr('Recorded Director usage for this video in loaded history (estimate, incomplete records possible)',
              '此视频已加载历史中的导演用量（估算，记录可能不完整）')} · {recorded.tokens} tokens · ${recorded.cost.toFixed(4)}</p>}
            <Checkbox label={tr('Unlimited estimated spend per operation (provider charges apply)', '每次操作不限制预估支出（仍需支付服务商费用）')}
              checked={unlimited} disabled={busy} onChange={(_,v)=>setUnlimited(v.checked === true)} />
            <label>{tr('Estimated guardrail per operation (USD)', '每次操作的预算提醒（美元）')} <input type="number" min=".01" step=".01"
              value={budget} disabled={busy || unlimited} onChange={e => setBudget(e.target.value)} /></label>
            {!v2 && <><label>{tr('Maximum revisions', '最大修订轮数')} <input type="number" min={1} max={8} value={rounds} disabled={busy}
              onChange={e=>setRounds(Math.min(8,Math.max(1,Math.floor(+e.target.value || 1))))} /></label>
            <Checkbox checked={refreshSpeech} disabled={busy} onChange={(_,v)=>setRefreshSpeech(v.checked === true)}
              label={tr('Also regenerate speech when running fresh production', '全新制作时也重新生成语音')} /></>}
          </details>}
          {directorMode && !hosted && <Checkbox label={astraSelected
            ? tr('Use Astra video reads and direct full audio', '使用 Astra 视频读取和完整音轨')
            : tr('Also review the complete source audio with OpenAI', '同时使用 OpenAI 审阅完整源音频')}
            checked={directorAudioReview} disabled={busy || !directorAudioReady}
            onChange={(_, value) => { setDirectorApproval(''); setWorkflow({ director_audio_review: value.checked === true }); }} />}
          {directorMode && !hosted && !directorAudioReady && <small role="status">{projectMessage(tr, 'director_audio_model_required')}</small>}
        </div>}
        {directorMode && <small role="status">{tr('OpenAI is contacted only after the operation-specific consent is checked. Speech synthesis and video assembly stay local.',
          '仅在勾选对应操作的授权后才会联系 OpenAI。语音合成和视频组装仍在本地完成。')}</small>}
      <div className="file-video-actions">
        <div>
          {!videoAudio && <Button appearance="primary" disabled={!canRun || !!whyStt} onClick={transcribe}>{jobNames.transcribe}</Button>}
          {!directorMode && sttConsent.control}{!videoAudio && (whyStt || wait) && <small role="status">{whyStt ?? wait}</small>}</div>
        <div><Button appearance="primary" disabled={!canProcess || !!whyLlm} onClick={() => processText()}>
          {hosted ? tr('Analyze & Polish','分析并润色') : jobNames[mode]}</Button>
            {(whyLlm || native.dirty) && <small role="status">{whyLlm ?? tr('Saving the draft…', '正在保存草稿…')}</small>}
          {!directorMode && llm.cloud && !!reviewed?.revision_id && !!videoDocument(reviewed).trim() &&
            adapter && (!adapter.credential_required || provider && provider !== 'unavailable' && provider.credential_configured) &&
            <div className="module-stack">
            <Checkbox label={tr('Allow cloud text processing. API charges may apply.', '允许云端文本处理。可能产生 API 费用。')}
              checked={approval === signature} disabled={busy} onChange={(_, value) => setApproval(value.checked ? signature : '')} />
            <small>{tr(`Sends text, segment IDs, timing budgets, language, instructions and project terminology to ${llm.engine?.provider_name}. Media and voice references stay local.`,
              `向 ${llm.engine?.provider_name} 发送文本、片段标识、时长、语言、指令和项目术语。媒体和声音参考保留在本机。`)}</small>
          </div>}
          {directorMode && (videoAudio || !!reviewed?.revision_id && !!videoDocument(reviewed).trim()) && <div className="module-stack">
            <Checkbox label={v2 ? tr(
              `Approve paid analysis. Local response retention: ${retention==='0'?'off':retention+' day(s)'}.`,
              `批准付费分析。本地响应保留：${retention==='0'?'关闭':retention+' 天'}。`) : tr('Approve this OpenAI Director request. API charges may apply.', '批准此 OpenAI Director 请求。可能产生 API 费用。')}
              checked={directorApproval === directorPolishSignature} disabled={busy || !directorCloud?.configured}
              onChange={(_, value) => setDirectorApproval(value.checked ? directorPolishSignature : '')} />
            {hosted ? <small>{tr(
              `I authorize uploading this original MP4 (including soundtrack, up to 512 MB), any selected transcript, glossary and preferences to OpenAI for lesson analysis and planning. Video Audio replaces the active transcript with estimated times. Verify coverage before generation. Profiles stay local. Temporary deletion attempted after use. Example estimate ~$ ${(astraPass * (v2 ? 1 : 2)).toFixed(2)}. Actual reads may exceed the budget. This is not an invoice cap.`,
              `授权将原始 MP4（含音轨，最大 512 MB）、所选转录、术语和偏好上传至 OpenAI 分析和规划。视频音频将替换当前转录，时间为估计值，生成前请核对。声音档案保留在本地。使用后尝试删除临时文件。估算约 $${(astraPass * (v2 ? 1 : 2)).toFixed(2)}，实际费用可能超出预算。`)}</small> : nativeVideo ? <small>{tr(
              `GPT-6.3 Astra receives the full soundtrack including pauses, timestamped transcript, glossary, preferences, activity timeline and adaptive images. It can request frames, crops and sound clips anywhere in this video. Stateless follow-ups resend earlier evidence. The MP4 and voice profile stay local. One pass at 5-second sampling: ~${mediaTokens + directorTextTokens} billable input tokens plus 5,000 example output tokens (~$${astraPass.toFixed(3)}). Actual sampling, planning and replay costs vary. Estimated job guardrail up to $2, not a billing guarantee.`,
              `GPT-6.3 Astra 接收完整音轨（含停顿）、带时间戳的转录、术语、偏好、活动时间线和自适应图像，可请求帧、裁剪图及音频片段。无状态后续请求会重新发送证据。MP4 文件和声音档案保留在本地。每 5 秒采样一次估算输入 ${mediaTokens + directorTextTokens} token，示例输出 5000 token，约 $${astraPass.toFixed(3)}。实际采样、规划和重放费用可能不同。2 美元为预算估计，并非账单上限。`)}</small> : <>
            <small>{tr(`Model: ${directorModel?.id ?? 'not selected'}. Project source: ${asset?.name ?? 'not selected'} (${info?.duration?.toFixed(1) ?? 'unknown'} s). Sends the complete timestamped transcript, source language, video duration, terminology, narration preferences, screen-change candidates, local audio-level measurements, and up to 12 selected overview screenshots. The Director may request up to 12 more local screenshots or crops. The original video and any voice-profile/reference recording stay local. Preliminary text-only estimate: ${directorTextEstimate !== undefined ? '$' + directorTextEstimate.toFixed(4) : 'unavailable'}; it excludes image/tool usage and may differ from provider usage. Voxora stops further Director requests when the estimated per-job usage exceeds its $2.00 guardrail; a request already in flight can exceed it. Provider token usage is reported after completion; Voxora cannot report the final billed invoice.`,
              `模型：${directorModel?.id ?? '未选择'}。项目来源：${asset?.name ?? '未选择'}（${info?.duration?.toFixed(1) ?? '未知'} 秒）。将发送完整时间戳转录、源语言、视频时长、术语、旁白偏好、屏幕变化候选、本地音量测量和最多 12 张选定概览截图。Director 最多还可请求 12 张本地截图或裁剪图。不发送原视频、声音档案或参考音频。初步纯文本估算：${directorTextEstimate !== undefined ? '$' + directorTextEstimate.toFixed(4) : '不可用'}；不包含图片/工具用量，可能与提供商用量不同。若单次任务的估算用量超过 $2.00 限额，Voxora 会停止后续 Director 请求；已开始的请求仍可能超过此限额。完成后会报告提供商 token 用量；Voxora 无法读取最终账单金额。`)}</small>
            <small>{tr(`Cost breakdown (estimate): audio transcription ${directorAudioReview ? '$' + directorAudioEstimate.toFixed(4) + ' if uncached; $0 for a complete cache hit' : 'not requested'} at $0.0045/min; Director text ${directorTextEstimate !== undefined ? '$' + directorTextEstimate.toFixed(4) : 'unavailable'}; image input ${directorImageEstimate !== undefined ? 'up to about $' + directorImageEstimate.toFixed(4) + ' for up to 24 1920×1080-equivalent high-detail images' : 'model-specific estimate unavailable'}. Image/tool use beyond this planning estimate can vary. If enabled, the complete extracted source audio, including pauses, is uploaded in sample-exact chunks to gpt-transcribe.`,
              `费用明细（估算）：音频转录 ${directorAudioReview ? '未缓存时 $' + directorAudioEstimate.toFixed(4) + '；完整缓存命中时 $0' : '未请求'}（$0.0045/分钟）；Director 文本 ${directorTextEstimate !== undefined ? '$' + directorTextEstimate.toFixed(4) : '不可用'}；图像输入 ${directorImageEstimate !== undefined ? '最多 24 张 1920×1080 等效高细节图，约 $' + directorImageEstimate.toFixed(4) : '当前模型的专属估算不可用'}。超出此规划估算的图像/工具用量可能变化。启用后，完整提取的源音频（包括停顿）将以样本精确分块上传至 gpt-transcribe。`)}</small>
            </>}
          </div>}
        </div>
        <div>{v2 && <details><summary>{tr('AI Quality Review · optional','AI 质量审核 · 可选')}</summary>
          <Checkbox disabled={busy} checked={qualityConsent===qualityKey}
            label={tr('Authorize one paid OpenAI review of saved narration text and planned times only. No upload or automatic edits.',
              '授权一次付费 OpenAI 审核，仅发送已保存的旁白和计划时间，不上传视频或自动修改。')}
            onChange={(_,v)=>setQualityConsent(v.checked?qualityKey:'')}/>
          <Button disabled={busy || native.dirty || qualityConsent!==qualityKey || !directorSelection || !result?.revision_id ||
            result?.director_plan?.contract!=='plan.v2'} onClick={()=>{
              setQualityConsent('');
              void submit('polish',[{operation:'polish',director_v2:true,quality_review:true,director_mode:true,
                language:result!.language,revision_id:result!.revision_id!,selection:directorSelection,approved:true,
                cloud_generation:directorGeneration,hosted_budget:unlimited?2:+budget,unlimited_budget:unlimited}]);
            }}>{tr('Review narration','审核旁白')}</Button>
          </details>}{directorMode && !v2 && <div className="module-stack">
            {hosted && keepVideo && !session && <small>{tr('No active session selected. Start fresh analysis to keep one upload or authorize a separate upload below.',
              '未选择活动会话。重新分析以保留同一上传文件，或在下方单独授权上传。')}</small>}
            {session && <small>{tr('Use the current analysis upload for this review. An expired session requires new consent.','本次审核使用当前分析的视频。过期后需重新授权。')}</small>}
            {hosted && !session && <Checkbox disabled={busy} checked={revisionVideo}
              label={tr('Authorize a temporary original MP4 re-upload if a paid correction needs video access. Additional media costs may apply.',
                '付费修订需要视频时，授权重新临时上传原始 MP4。可能增加媒体费用。')}
              onChange={(_,v) => {setRevisionVideo(v.checked === true); setDirectorRevisionApproval('');}} />}
            <Checkbox label={hosted ? tr(`Authorize paid Director timing review and up to ${rounds} revisions plus final approval`,
              `授权付费导演时间审核、最多 ${rounds} 轮修订及最终批准`) : tr('Allow OpenAI to shorten all unresolved sections in up to two batch requests.',
              '允许 OpenAI 最多分两轮批量缩短超时片段。')}
              checked={directorRevisionApproval === directorRevisionSignature}
              disabled={busy || !directorCloud?.configured || directorCloud.connection_status !== 'connected' || !directorModel?.ready}
              onChange={(_, value) => setDirectorRevisionApproval(value.checked ? directorRevisionSignature : '')} />
            {hosted ? <small>{tr(
              `Sends display and spoken text, glossary, lesson summary, events, timing and measurements. ${session || revisionVideo ? 'Includes original MP4.' : 'No media sent.'} Director may move, merge, split, revise or change supported speed. Local voices stay private. Example review $0.040 and revision $0.160 per call, plus optional video reads (~$${(mediaTokens*8/1e6).toFixed(3)}). Estimates are not invoice caps. Without consent timing stays local.`,
              `发送显示和朗读文本、术语、课程摘要、事件及实测时长。${session || revisionVideo ? '包含原始视频。' : '不发送媒体。'} 导演可移动、合并、拆分、改写或调整语速。音色留在本地。审核约 $0.040，修订约 $0.160，另计视频读取费。预估不是账单上限。未授权则仅本地同步。`)}</small> : <>            <small>{tr(`Each round sends all unresolved sections together, including original and current polished text, measured durations, timing limits, visual anchors, neighboring text and glossary. ${hosted && revisionVideo ? 'The original video is included.' : 'No media is sent.'} Only changed sections are synthesized again locally. Two small requests (4,000 input and 2,000 output tokens each) cost approximately ${directorRevisionEstimate === undefined ? 'an unknown amount' : '$' + directorRevisionEstimate.toFixed(4)}. Larger batches may cost more. Estimated spending is checked against $${hosted ? budget : '2'} before each request. Actual charges may differ. Without approval, timing stays local.`,
              `仅发送超时片段、时长、视觉锚点、相邻文本和术语。${hosted && revisionVideo ? '包含原始视频。' : '不发送媒体。'} 仅重新合成更改的片段。两次小型请求估计 $${directorRevisionEstimate?.toFixed(4) ?? '—'}，费用可能超出预算。未授权时仅在本地同步。`)}</small></>}
          </div>}
          {mode === 'polish' && !tts.cloud && <details>
            <summary>{tr('Voice preview and conversion','声音试听和转换')}{!v2 && applyVoice ? ' · Chatterbox VC' : ''}</summary>
            {!v2 && <Checkbox label={tr('Apply My Voice','应用我的声音')} disabled={busy}
              checked={applyVoice} onChange={(_, v) => setApplyVoice(v.checked === true)} />}
            {!v2 && applyVoice && <div className="file-text-pair">
              <SelectField label={tr('Voice conversion engine','声音转换引擎')} value="chatterbox-multilingual-v3"
                options={['chatterbox-multilingual-v3']} disabled={busy} optionLabel={() => 'Chatterbox VC'} onChange={() => {}} />
              <SelectField label={tr('Target voice profile','目标声音档案')} value={targetVoice} disabled={busy}
                onOpen={() => void profiles.refresh()} options={['', ...profiles.voices.filter(v => v.reference_ready).map(v => v.id)]}
                optionLabel={v => profiles.voices.find(p => p.id === v)?.name ?? tr('Select profile','选择档案')}
                onChange={setTargetVoice} />
            </div>}
            {!v2 && <><small>{tr('Line previews from Narration timing appear here. Proposed speed and start apply to paid production review only.',
              '旁白时间中的单句试听在此播放。建议语速和开始时间仅用于付费制作审核。')}</small>
            <small>{tr('Local conversion may alter accent or timing. Preview uses the opening narration, up to 30 seconds.','本地转换可能改变口音或节奏。试听开头旁白，最长 30 秒。')}</small></>}
            <Button disabled={!canGenerate || !!whyTts} onClick={() => void render(true)}>
              {!v2 && applyVoice ? tr('Compare voices','对比试听') : tr('Preview voice','试听声音')}</Button>
            {trackedOutputs(comparison).map((o,i) => o.asset_id && <div key={o.asset_id}>
              {i ? tr('Converted','已转换') : tr('Original synthesis','原始合成')}
              <audio controls preload="none" src={mediaUrl(project,o.asset_id)} /></div>)}
          </details>}
          {forecast && <small>{tr('Draft speech forecast / available seconds','预计旁白 / 可用秒数')} · {forecast.predicted_ms ? (forecast.predicted_ms/1000).toFixed(1) : '—'} / {Number.isFinite(forecast.available_ms) ? (forecast.available_ms/1000).toFixed(1) : '—'} · {forecast.confidence ?? '—'}
            {forecast.replan_error && tr(' · Original draft retained',' · 已保留原稿')}</small>}
          {checkFacts && <div role="status">
            <p>{tr('Check missing values','检查缺失值')} · {factChanges?.missing?.join(', ') || '—'}<br/>
            {tr('Check added values','检查新增值')} · {factChanges?.added?.join(', ') || '—'}</p>
            <Checkbox disabled={busy || native.dirty} checked={reviewedFacts} onChange={(_,v)=>setFactRevision(v.checked?eligible[0]?.revision_id ?? '':'')}
              label={tr('I checked these differences against the source and approved the saved text.','我已核对原文差异并确认保存的文本。')}/>
          </div>}
          {denseDraft && <Checkbox disabled={busy} checked={densityOverride===densityKey}
            onChange={(_,v)=>setDensityOverride(v.checked ? densityKey : '')}
            label={tr('Forecast exceeds available time. Proceed to actual measurement with this draft.',
              '预计语音超时。继续对此稿进行实测。')} />}
          {recovery && <strong>{tr('Using retained candidate · paid review required','使用保留版本 · 需要付费审核')}</strong>}
          <Button appearance="primary" disabled={!canGenerate || !!whyTts || (checkFacts && !reviewedFacts) || (denseDraft && densityOverride!==densityKey) || (!!recovery && directorRevisionApproval!==directorRevisionSignature)} onClick={() => void render()}>{jobNames.render_video}</Button>
          {ttsConsent.control}{(whyTts || wait) && <small role="status">{whyTts ?? wait}</small>}</div>
      </div>
      {submitting && activeSubmission && !currentJobs.length && <p role="status">
        {jobNames[activeSubmission.stage]} · {tr('Submitting…', '正在提交…')}</p>}
      {currentJobs.map(row => {
        const { task } = row;
        const stage = task.operation.slice('prototype:'.length) as VideoOperation;
        const name = [task.requested_identity?.parameters.voice_preview ? tr('Voice preview','声音试听') : jobNames[stage], stage === 'translate' || stage === 'render_video' && translating
          ? displayLanguage(taskLanguage(task), tr) : undefined].filter(Boolean).join(' · ');
        if (task.state === 'completed') {
          if (loadingTranscript || !row.history.runs.length) return <p key={task.id} role="status">
            {name} · {tr('Loading result…', '正在加载结果…')}</p>;
          const revision = trackedOutputs(row)[0]?.revision_id;
          const item = documents.find(item => item.revision_id === revision);
          if (!row.history.runs.at(-1)?.actual_identity?.parameters.v2_suggestions && !(stage === 'render_video' ? readyOutput(row) : item && videoDocument(item).trim())) return <p key={task.id} role="status">
            {name} · {tr('Result is unavailable or has since been edited.', '结果不可用或之后已编辑。')}</p>;
        }
        const cached = task.state === 'completed' && row.history.runs.at(-1)?.actual_identity?.parameters.processing_cache === 'cached';
        const detail = task.state === 'running' ? task.progress_detail : undefined;
        const elapsed = task.started_at ? (Date.now() - Date.parse(task.started_at)) / 1000 : 0;
        const worked = detail ? detail.completed - detail.reused : 0;
        const remaining = detail && !detail.production_round && !detail.revision_round && !['understanding_lesson', 'director_planning', 'director_technical_review'].includes(detail.stage) &&
          worked >= 3 && detail.completed < detail.total && elapsed >= 15
          ? elapsed / worked * (detail.total - detail.completed) : undefined;
        const clock = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
        const timing = row.history.video_timing?.failure;
        const stats = readMetric(row.history.runs.at(-1)?.actual_identity?.parameters.video_stats) as
          {segments:number; words:number; pauses:number; tempo?:number; load?:number; synthesis?:number; conversion?:number;
           conversion_hits:number; stages:Record<string,number>} | undefined;
        const v2Counts = readMetric(row.history.runs.at(-1)?.actual_identity?.parameters.v2_counts) as {generated:number;reused:number}|undefined;
        const directorUsage = readMetric(row.history.runs.at(-1)?.actual_identity?.parameters.director_usage) as
          { plan_findings?: string[]; plan_phase?: string; plan_exception?: string; retained?: boolean; model?: string; stage_seconds?: Record<string,number>; stage_costs?: Record<string,number>; cost_state?: string; estimated_cost_usd?: number | null; token_budget?: number;
            tokens_used?: number; round?: number; context_replays?: number; provider_usage?: {
            input_tokens?: number; output_tokens?: number; cached_input_tokens?: number;
            image_input_tokens?: number | null; reasoning_tokens?: number | null };
            estimated_total_usd?: number; audio_transcription?: { model?: string; cache?: string;
              estimated_cost_usd?: number; audio_minutes_submitted?: number };
            cost_breakdown?: { text_input_estimated_usd?: number; image_input_estimated_usd?: number;
              image_input_tokens?: number; output_estimated_usd?: number };
            technical_discrepancy_review_sections?: string[]; technical_discrepancy_review_details?: {
              section_id: string; status: string; uncertainty: string[]; finding_codes: string[] }[] } | undefined;
        const revisionUsage = readMetric(row.history.runs.at(-1)?.actual_identity?.parameters.director_revision_usage) as
          { model?: string; rounds?: number; hits?: number; stage_costs?: Record<string,number>; estimated_cost_usd?: number; actual_billed_usd?: number | null;
            requests?: { provider_usage?: { input_tokens?: number; output_tokens?: number }; cache?: string }[] } | undefined;
        const timingReviewCount = mode === 'polish' && stage === 'render_video'
          ? row.history.video_timing?.cues?.filter(cue => cue.timing_review_required).length ?? 0 : 0;
        const seconds = (milliseconds: number | null | undefined) => Number.isFinite(milliseconds)
          ? ((milliseconds as number) / 1000).toFixed(3) : '—';
        const timingCue = Number.isInteger(timing?.cue) ? timing?.cue : timing?.sentence;
        const sourceRemainingMs = timing?.source_remaining_ms ?? (
          Number.isFinite(timing?.video_duration_ms) && Number.isFinite(timing?.source_start_ms)
            ? (timing?.video_duration_ms as number) - (timing?.source_start_ms as number) : undefined);
        const tailOverflow = timing?.code === 'video_tail_overflow' && Number.isFinite(timing.unrecoverable_ms);
        const timingError = tailOverflow ? tr(
          `Earlier sentence overflow pushed the final cue past the video end. The final cue starts at ${seconds(timing.source_start_ms)} s and needs ${seconds(timing.generated_ms)} s; ${seconds(sourceRemainingMs)} s remain in the original video, so that cue fits its own window. After reclaiming available pauses, the whole narration still exceeds the video by ${seconds(timing.unrecoverable_ms)} s. No narration was truncated.`,
          `前面句子的时间溢出使最后一句超出视频结尾。最后一句原始起点为 ${seconds(timing.source_start_ms)} 秒，需要 ${seconds(timing.generated_ms)} 秒；视频原时间线上还剩 ${seconds(sourceRemainingMs)} 秒，因此最后一句本身可以放入。回收可用停顿后，整段旁白仍超出视频 ${seconds(timing.unrecoverable_ms)} 秒。没有截断旁白。`)
          : timing?.message ?? tr(
            `Sentence ${timingCue ?? '—'} has invalid or unavailable timing${timing?.field ? ` (${timing.field})` : ''}. Restore its start and end times, then retry. Your text and completed audio checkpoints are saved.`,
            `第 ${timingCue ?? '—'} 句的时间无效或缺失${timing?.field ? `（${timing.field}）` : ''}。请恢复起止时间后重试。文本和已完成的音频检查点已保存。`);
        return <div key={task.id}>
          <TaskStatus tr={tr} task={task} needsReview={timing?.code === 'production_review'}
            name={directorUsage?.plan_findings?.length ? name + ' · ' + tr('Review', '检查') + ' · ' +
              [directorUsage.plan_phase,directorUsage.plan_exception,...directorUsage.plan_findings].filter(Boolean).join(' / ') + ' · ' + (directorUsage.retained ?
                tr('Saved locally', '已在本地保留') : tr('Proposal not retained', '未保留方案')) :
              cached ? name + ' · ' + tr('Saved result reused', '已复用保存的结果') : name} refresh={access.refresh} />
          {v2Counts && <p>{tr('Speech clips generated / reused','生成 / 复用语音片段')} · {v2Counts.generated} / {v2Counts.reused}</p>}
          {!!row.history.runs.at(-1)?.actual_identity?.parameters.v2_suggestions &&
            <p>{tr('Suggestions for manual review','建议，请手动审核')} · {String(row.history.runs.at(-1)?.actual_identity?.parameters.v2_suggestions)}</p>}
          {stage === 'polish' && ((!task.requested_identity?.parameters.hosted_video && task.state === 'failed') ||
            (v2 && task.requested_identity?.parameters.hosted_video && (task.state === 'interrupted' ||
              (task.state === 'failed' && directorUsage?.retained)))) && task.requested_identity?.engine === 'openai-responses' &&
            <Button size="small" disabled={recoveringProposal || native.dirty || !!native.busy || (!v2 && !source?.revision_id)}
              onClick={() => void recoverDirectorProposal(task.id)}>
              {recoveringProposal ? tr('Recovering saved proposal…', '正在恢复已保存的提案…') :
                tr('Restore saved Director proposal', '恢复已保存的 Director 提案')}</Button>}
          {proposalRecoveryMessage && <p role="status">{proposalRecoveryMessage}</p>}
          {stats && <small>{tr('Segments / words / protected seconds / peak tempo','片段 / 字数 / 观察秒数 / 最高语速')} · {stats.segments} / {stats.words} / {stats.pauses} / {stats.tempo?.toFixed(3) ?? '—'} ·
            {tr(' Load / synthesis / conversion (s)',' 加载 / 合成 / 转换（秒）')} {stats.load?.toFixed(2) ?? '—'} / {stats.synthesis?.toFixed(2) ?? '—'} / {stats.conversion?.toFixed(2) ?? '—'} · {tr('Conversion hits','转换缓存命中')} {stats.conversion_hits}</small>}
          {Object.entries(directorUsage?.stage_costs ?? revisionUsage?.stage_costs ?? {}).map(([name,cost]) =>
            cost > 0 && <small key={'cost-'+name}>{progressStages[name] ?? (['revise','replace'].includes(name) ? tr('Editorial revisions','编辑修订') : tr('Timing review','时间审核'))} · ~${cost.toFixed(4)}</small>)}
          {!!revisionUsage?.hits && <small>{tr('Cached decisions','缓存决策')} · {revisionUsage.hits}</small>}
          {Object.entries(directorUsage?.stage_seconds ?? stats?.stages ?? {}).map(([name, seconds]) =>
            <small key={name}>{name === 'upload' ? tr('Upload','上传') : progressStages[name] ?? name} · {seconds.toFixed(2)} s</small>)}
          {directorUsage && <small>{tr(`OpenAI usage · ${directorUsage.model ?? 'model'} · ${directorUsage.provider_usage?.input_tokens ?? '—'} input / ${directorUsage.provider_usage?.output_tokens ?? '—'} output tokens · Director estimate ${directorUsage.estimated_cost_usd != null ? '$' + directorUsage.estimated_cost_usd.toFixed(4) : 'unavailable'} · audio ${directorUsage.audio_transcription?.cache === 'direct_input' ? 'included in Director input' : directorUsage.audio_transcription?.cache === 'hit' ? 'cached ($0)' : directorUsage.audio_transcription?.estimated_cost_usd != null ? 'estimated $' + directorUsage.audio_transcription.estimated_cost_usd.toFixed(4) : 'not requested'} · estimated combined $${directorUsage.estimated_total_usd?.toFixed(4) ?? 'unavailable'} · actual invoice not provided by Voxora`,
            `OpenAI 用量 · ${directorUsage.model ?? '模型'} · 输入 ${directorUsage.provider_usage?.input_tokens ?? '—'} / 输出 ${directorUsage.provider_usage?.output_tokens ?? '—'} token · Director 文本/图像估算 ${directorUsage.estimated_cost_usd != null ? '$' + directorUsage.estimated_cost_usd.toFixed(4) : '不可用'} · 音频转录 ${directorUsage.audio_transcription?.cache === 'direct_input' ? '计入输入' : directorUsage.audio_transcription?.cache === 'hit' ? '已缓存（$0）' : directorUsage.audio_transcription?.estimated_cost_usd != null ? '估算 $' + directorUsage.audio_transcription.estimated_cost_usd.toFixed(4) : '未请求'} · 合计估算 $${directorUsage.estimated_total_usd?.toFixed(4) ?? '不可用'} · Voxora 无法读取实际账单`)}</small>}
          {directorUsage && !task.requested_identity?.parameters.hosted_video && <small>{tr(`Measured details · image tokens ${directorUsage.provider_usage?.image_input_tokens ?? 'not reported'} · reasoning tokens ${directorUsage.provider_usage?.reasoning_tokens ?? 'not reported'} · cached input ${directorUsage.provider_usage?.cached_input_tokens ?? 0} · budget ${directorUsage.tokens_used ?? '—'} / ${directorUsage.token_budget ?? '—'} tokens · ${directorUsage.context_replays ?? 0} stateless context replay(s)` ,
            `实测详情 · 图像 token ${directorUsage.provider_usage?.image_input_tokens ?? '未提供'} · 推理 token ${directorUsage.provider_usage?.reasoning_tokens ?? '未提供'} · 缓存输入 ${directorUsage.provider_usage?.cached_input_tokens ?? 0} · 预算 ${directorUsage.tokens_used ?? '—'} / ${directorUsage.token_budget ?? '—'} token · 无状态上下文重放 ${directorUsage.context_replays ?? 0} 次`)}</small>}
          {directorUsage?.cost_breakdown && <small>{tr(`Provider usage estimate breakdown · text input $${directorUsage.cost_breakdown.text_input_estimated_usd?.toFixed(4) ?? '—'} · image input $${directorUsage.cost_breakdown.image_input_estimated_usd?.toFixed(4) ?? '—'} (${directorUsage.cost_breakdown.image_input_tokens ?? '—'} image tokens) · output $${directorUsage.cost_breakdown.output_estimated_usd?.toFixed(4) ?? '—'}`,
            `提供商用量估算明细 · 文本输入 $${directorUsage.cost_breakdown.text_input_estimated_usd?.toFixed(4) ?? '—'} · 图像输入 $${directorUsage.cost_breakdown.image_input_estimated_usd?.toFixed(4) ?? '—'}（${directorUsage.cost_breakdown.image_input_tokens ?? '—'} 个图像 token）· 输出 $${directorUsage.cost_breakdown.output_estimated_usd?.toFixed(4) ?? '—'}`)}</small>}
          {directorUsage?.technical_discrepancy_review_sections?.length ? <p role="status">{tr(
            `OpenAI Director reviewed potential technical discrepancies in ${directorUsage.technical_discrepancy_review_sections.length} section(s). Check any remaining section uncertainty before generating video.`,
            `OpenAI Director 已复核 ${directorUsage.technical_discrepancy_review_sections.length} 个段落中的潜在技术差异。生成视频前请检查仍标记为不确定的内容。`)}</p> : null}
          {directorUsage?.technical_discrepancy_review_details?.filter(item => item.status === 'review_required').map(item =>
            <p role="status" key={`director-review-${item.section_id}`}>{tr(
              `Section ${item.section_id} needs review: ${item.uncertainty.join(' ') || item.finding_codes.join(', ')} ` +
                `The Director's proposed narration was preserved; Voxora did not replace it with the transcript.`,
              `段落 ${item.section_id} 需要复核：${item.uncertainty.join(' ') || item.finding_codes.join('，')}。` +
                `已保留 Director 提出的旁白；Voxora 未用转录文本替换。`)}</p>)}
          {revisionUsage && <small>{tr(`Generate Video correction usage · ${revisionUsage.model ?? 'model'} · ${revisionUsage.rounds ?? 0} round(s) · estimated $${revisionUsage.estimated_cost_usd?.toFixed(4) ?? '—'} · provider tokens ${revisionUsage.requests?.reduce((sum, item) => sum + (item.provider_usage?.input_tokens ?? 0) + (item.provider_usage?.output_tokens ?? 0), 0) ?? 0} · actual invoice unavailable`,
            `生成视频修订用量 · ${revisionUsage.model ?? '模型'} · ${revisionUsage.rounds ?? 0} 轮 · 估算 $${revisionUsage.estimated_cost_usd?.toFixed(4) ?? '—'} · 提供商 token ${revisionUsage.requests?.reduce((sum, item) => sum + (item.provider_usage?.input_tokens ?? 0) + (item.provider_usage?.output_tokens ?? 0), 0) ?? 0} · 最终账单不可用`)}</small>}
          {timingReviewCount > 0 && <p role="status">{tr(
            `Timing review recommended: narration shifted more than 5 seconds for ${timingReviewCount} sentences to avoid overlap. Check the sentence timing before approval.`,
            `建议检查时间：为避免重叠，有 ${timingReviewCount} 个句子的旁白时间移动超过 5 秒。请在确认前检查句子时间。`)}</p>}
          {detail && progressStages[detail.stage] && <p>
            {progressStages[detail.stage]}{detail.total > 0 && ` · ${detail.completed} / ${detail.total}`}
            {!!detail.revision_round && tr(` · Revision ${detail.revision_round}`, ` · 修订第 ${detail.revision_round} 轮`)}
            {detail.production_round !== undefined && tr(` · Round ${detail.production_round} · ${detail.conflicts ?? '—'} conflicts · ~$${detail.estimated_cost_usd?.toFixed(4) ?? '—'}`,
              ` · 第 ${detail.production_round} 轮 · ${detail.conflicts ?? '—'} 个冲突 · 约 $${detail.estimated_cost_usd?.toFixed(4) ?? '—'}`)}
            {detail.tokens_used !== undefined && detail.token_budget !== undefined &&
              ` · ${tr('Tokens', 'Token')} ${detail.tokens_used.toLocaleString()} / ${detail.token_budget.toLocaleString()}`}
            {detail.reused > 0 && ` · ${tr(`${detail.reused} reused`, `已复用 ${detail.reused} 段`)}`}
            {elapsed >= 0 && ` · ${tr('Elapsed', '已用时间')} ${clock(elapsed)}`}
            {remaining !== undefined && ` · ${tr('Estimated stage time remaining', '预计阶段剩余时间')} ${clock(remaining)}`}
          </p>}
          {timing?.correction_attempts?.map((attempt,i)=>attempt.action && <small key={i}>
            {i+1} · {attempt.action} · {attempt.video_available ? tr('Video available','可用视频') : tr('No new video access','未访问新视频')} {attempt.explanation}</small>)}
          {timing && <p role="alert">{timing.code === 'production_review' && <strong>{tr('Needs review · Open Narration timing','需要审核 · 打开旁白时间')} · </strong>}{timingError}</p>}
        </div>;
      })}
      {activeSubmission?.errors.map((message, index) => <p key={index} role="alert">
        {jobNames[activeSubmission.stage]} · {message}</p>)}
      {renderFailure && <p role="alert">{jobNames.render_video} · {renderFailure}</p>}
      {access.recent.some(row => forAsset(row) && relevantJob(row)) &&
        <details><summary>{tr('Job history', '任务历史')}</summary>
          {access.recent.filter(row => forAsset(row) && relevantJob(row)).slice(0, 20).map(({ task }) =>
            <TaskStatus key={task.id} tr={tr} task={task} refresh={access.refresh}
              name={jobNames[task.operation.slice('prototype:'.length) as VideoOperation]} />)}
        </details>}
    </TextPanel>
      <TextPanel title={!tts.referenceRequired ? tr('Narration and Subtitles', '旁白和字幕') : tr('Voice Profile and Subtitles', '声音档案和字幕')}>
        <div className="file-text-pair file-video-voice">
          {tts.referenceRequired && <div className="file-text-voice">
            <SelectField label={tr('Voice Profile', '声音档案')} value={voice?.id ?? ''} options={['', ...profiles.voices.map(item => item.id)]}
              onOpen={() => void profiles.refresh()} disabled={busy} optionLabel={id => profiles.voices.find(item => item.id === id)?.name ??
                tr('Choose a voice profile', '选择声音档案')} onChange={id => setWorkflow({ voice: id || null })} />
            <Button disabled={busy || !native.available} onClick={() => void profiles.browse().then(id => { if (id) setWorkflow({ voice: id }); })}>
              {tr('Browse...', '浏览…')}</Button>
          </div>}
          <Checkbox label={tr('Include subtitles', '包含字幕')} checked={include} disabled={busy}
            onChange={(_, data) => setWorkflow({ options: data.checked ? ['captions'] : [] })} />
        </div>
        {tts.referenceRequired && profiles.problem !== undefined && <p role="alert">{projectMessage(tr, profiles.problem)}</p>}
        <small>{tr('Generated narration replaces the source audio track.', '生成的旁白将替换源音轨。')}</small>
      </TextPanel>
      <TextPanel title={tr('Output', '输出')}>
        {results.filter(item => !ttsCode(item)).map(item => <small key={item.id} role="status">
          {displayLanguage(item.language, tr)} · {tr('The selected TTS model cannot synthesize this language. You can still save the text.',
            '所选语音合成模型不支持此语言。您仍可保存文本。')}</small>)}
        <div className="action-row">
          <Button disabled={!selectedOutput || exporting} onClick={() => void save('one')}>{tr('Save Video...', '保存视频…')}</Button>
          {translating && <Button disabled={!generated.length || exporting} onClick={() => void save('all')}>{tr('Save All Videos...', '保存所有视频…')}</Button>}
        </div>
        {generated.some(row => !row.fresh) && <small>{tr('Saved outputs from earlier revisions remain available for export.', '先前修订版本的输出仍可导出。')}</small>}
      </TextPanel>
    {exportStatus?.path && <p className="voice-path" role="status">{tr('Saved to', '已保存至')} {exportStatus.path}</p>}
    {exportStatus?.error !== undefined && <p role="alert">{projectMessage(tr, exportStatus.error)}</p>}
    <AdvancedSettings title={tr('AI Configuration', 'AI 配置')}>
      {!videoAudio && <FileTextConfiguration tr={tr} group={stt} disabled={busy || !!native.busy || loadingTranscript} />}
      {!directorMode && <FileTextConfiguration tr={tr} group={llm} disabled={busy} />}
      <FileTextConfiguration tr={tr} group={tts} disabled={busy} />
    </AdvancedSettings>
  </div>;
}
