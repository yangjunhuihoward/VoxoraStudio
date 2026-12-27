import type { ProjectTerm } from './project';

export type ProjectKind = 'speech' | 'localization' | 'voice';
export type Studio = 'live' | 'file' | 'voice';
export type VideoTab = 'polish' | 'translate';
export type PolishingStyle = 'professional' | 'conversational' | 'academic' | 'technical';
export type Workflow = { input: 'video' | 'audio' | 'text'; options: string[]; targets: string[]; voice: string | null;
  review: boolean; concurrent: boolean; profile: 'performance' | 'balanced' | 'quality' | 'custom';
  processing_mode?: 'local_ai' | 'openai_director' | 'openai_hosted' | 'director_v2'; director_model?: string | null; hosted_language?: string;
  director_transcription?: 'local' | 'openai'; director_audio_review?: boolean };
export type ProjectInfo = {
  id: string; title: string; kind: ProjectKind; description: string; revision: number;
  created_at: string; modified_at: string; opened_at: string | null;
  working?: boolean; studio?: Studio | null;
};
export type Asset = {
  id: string; name: string; location: string; ownership: 'managed' | 'linked'; mime: string; size: number;
  imported_at: string; duration_ms: number | null; availability: 'ready' | 'missing' | 'changed' | 'pending' | 'unavailable';
};
export type Segment = {
  id: string; text: string; start_ms: number | null; end_ms: number | null; lineage: string[];
};
export type TranscriptKind = 'source' | 'corrected' | 'polished' | 'translated';
export type Transcript = {
  document_text?: string | null; timing_revision_id?: string | null;
  timing_mode?: 'source' | 'director_plan'; media_duration_ms?: number | null; review_notes?: string[];
  director_plan?: Record<string, unknown> | null;
  id: string; stage: TranscriptKind; language: string; asset_id: string | null;
  input_revision_id: string | null; revision_id: string | null; segments: Segment[];
};
export type EngineSelection = {
  provider: string; engine: string; adapter: string; model: string; model_revision: string;
  adapter_version?: string; adapter_api_version?: number;
  runtime?: string; runtime_version?: string; connection?: string; capability: string;
  device: 'auto' | 'cpu' | 'gpu' | 'remote'; parameters: Record<string, boolean | number | string>;
};
export type ProjectSettings = {
  source: string; target: string; subtitle_source: string; subtitle_target: string;
  subtitle_format: 'SRT' | 'VTT' | 'ASS'; dubbing_language: string; active_asset_id: string | null;
  subtitle_input_revision_id: string | null; dubbing_input_revision_id: string | null;
  bilingual: boolean; engines: Record<string, EngineSelection>;
  workflows?: Partial<Record<'live' | 'file', Workflow>>;
  polishing_style?: PolishingStyle;
  text_audio_selection?: string[] | null;
  audio_source_language?: string;
  video_source_language?: string;
};
export type SavedCue = Pick<Segment, 'id' | 'text' | 'start_ms' | 'end_ms'> & {
  translation: string; input_revision_id?: string | null; input_segment_id?: string | null;
};
export type Draft = {
  settings: ProjectSettings; transcripts: Transcript[]; subtitles: SavedCue[];
  dubbing: SavedCue[]; dubbing_script: string; source_entry: string; voice_script: string; terms: readonly ProjectTerm[];
};
export type ProjectData = { project: ProjectInfo; draft: Draft; media: Asset[] };
export type RevisionInfo = {
  id: string; created_at: string; input_revision_id: string | null; sequence: number;
  stage: TranscriptKind; language: string; transcript_id: string;
};
export type Capture = { id: string; name: string; mime: string; state: 'interrupted' | 'recording' };
export type VoiceConfiguration = { language: string; reference_text: string; engine: EngineSelection | null;
  reference_engine?: EngineSelection | null };
export type SavedVoice = VoiceConfiguration & { id: string; name: string;
  project_id: string; asset_id: string; authorization_at: string };
export type VoiceChoice = { id: string; name: string; language: string; reference_ready: boolean; portable?: boolean; aliases?: string[] };
export type ReferenceAudio = { duration: number; sample_rate: number; channels: number; peaks: number[]; codec?: string | null };
export type VoiceReference = ReferenceAudio & { asset_id: string };
export type VoiceEdit = { id: string; name: string; language: string; revision: string; text: string; original_text: string;
  current: VoiceReference; original: VoiceReference };
export const taskStates = ['queued', 'running', 'completed', 'failed', 'cancelled', 'interrupted'] as const;
export type TaskState = typeof taskStates[number];
export type TaskRecord = {
  id: string; project_id: string; operation: string; state: TaskState;
  created_at: string; updated_at: string; started_at: string | null; finished_at: string | null;
  progress: number | null; cancel_requested: boolean; retryable: boolean; error_code: string | null;
  progress_detail?: { stage: string; production_round?: number; revision_round?: number; conflicts?: number; estimated_cost_usd?: number; completed: number; total: number; reused: number;
    tokens_used?: number; token_budget?: number } | null;
  requested_identity?: EngineSelection | null;
};
export type TaskHistory = {
  task: TaskRecord;
  reference_text?: string | null;
  supporting_vision?: {
    action: VisionAction;
    tools: { id: string; state: 'used' | 'skipped'; reason: 'required' | 'not_required' | 'unavailable' }[];
    scenes?: { start: number; end: number }[];
    text?: { time: number; text: string; box: [number, number, number, number]; confidence: number }[];
    sample_seconds?: number;
    truncated_at?: number | null;
    tracking_frames?: { face: number; object: number; center: number };
    width?: number; height?: number;
  } | null;
  outdated_inputs?: boolean;
  video_timing?: { failure?: { candidate?: {id:string; display:string; start_ms:number; duration_ms:number; speed_percent:number}[];
      correction_attempts?: {video_available?:boolean;action?:string;explanation?:string}[]; sections?: {paragraph:string; origins?: string[]; missing_ms:number}[]; cue?: number; sentence?: number; sentence_id?: string; code?: string; field?: string;
    source_start_ms?: number | null; source_end_ms?: number | null; generated_ms?: number | null;
    video_duration_ms?: number | null; source_remaining_ms?: number | null; scheduled_start_ms?: number | null;
    remaining_ms?: number | null; unrecoverable_ms?: number | null; start_ms?: number | null; latest_end_ms?: number | null;
    message?: string };
    cues?: { sentence_id?: string; source_start_ms?: number; source_end_ms?: number; absolute_start_ms?: number;
      end_ms?: number; start_shift_ms?: number; duration_error_ms?: number; timing_review_required?: boolean }[] } | null;
  inputs: { asset_id: string | null; revision_id: string | null }[];
  attempts: { id: string; sequence: number; started_at: string | null; finished_at: string | null; outcome: TaskState | null }[];
  events: { sequence: number; event: string; at: string; error_code: string | null }[];
  runs: { id: string; outcome: TaskState; actual_identity: EngineSelection | null;
    outputs: { asset_id: string | null; revision_id: string | null }[] }[];
};
export type VisionAction = 'scenes' | 'ocr' | 'vertical';
export type ProductionOperation = 'transcribe' | 'polish' | 'translate' | 'synthesize' | 'synchronize' | 'speak' | 'extract' | 'render_video' | 'preview_video' | 'supporting_vision' | 'video_tool';
export type VideoInfo = { track_count: number; video_end: number; width: number; height: number; duration: number; codec_name: string; audio: boolean; subtitles: boolean };
export type ModelLicenseNotice = {
  model_id: string; revision: string; notice_version: string; accepted: boolean;
  classification: import('./backendClient').LicenseClassification; reviewed_on: string | null; review_notes: string | null;
  user_declaration: { declared_on: string; notice_version: string } | null;
  records: { kind: string; license: { name: string | null; identifier: string | null; official_url: string | null;
    source_repository: string | null; exact_revision: string | null; commercial_use: string; redistribution: string;
    attribution: string | null; restrictions: string[]; verification: string } }[];
};
export type LocalModelPackage = { id: string; name: string; active: string; previous: string | null;
  enabled: boolean; removed: boolean; languages: string[]; devices: string[];
  ram_mib?: number | null; vram_mib?: number | null; license?: string; terms?: string;
  developer?: string | null; adapter?: string; runtime?: string; runtime_version?: string | null; source?: string; capabilities?: string[];
  installed?: boolean; ready?: boolean; evaluation_only?: boolean; builtin?: boolean;
  installed_at?: string | null; installed_at_estimated?: boolean; can_verify?: boolean; can_rollback?: boolean;
  online_updates?: boolean; model_path?: string; deleting?: boolean; orphan_runtime?: boolean;
  can_import_update?: boolean;
  online_update_check?: boolean; online_update_limit?: string | null; media_tool?: boolean;
  online_acquisition?: 'available' | 'runtime_missing' | 'review_required' | 'incompatible';
  licenses?: { kind: string; license: { name?: string | null; identifier?: string | null; official_url?: string | null; source_repository?: string | null;
    commercial_use: string; redistribution: string; restrictions: string[] } }[] };
export type ModelPackageAction = 'enable' | 'disable' | 'remove' | 'restore' | 'rollback' | 'delete';
export type ModelRemovalInfo = { retained_bytes: number; recoverable_bytes: number; runtime_bytes?: number | null; locations: string[] };
export type ModelMaintenanceAction = 'check' | 'update' | 'verify' | 'review' | 'acquire' | 'cancel_acquisition';
export type CatalogDiscovery = { repository: string; model: string | null; category: string; status: string; source?: string };
export type ModelUpdateOffer = { token: string; revision: string; source: string; license: string;
  license_url: string; restrictions: string[]; bytes: number };
export type CloudModel = { registered: boolean; verified: boolean; capabilities: string[];
  registered_at?: string | null; active?: boolean; disabled?: boolean };
export type CloudModelAction = 'add' | 'verify' | 'enable' | 'disable' | 'remove';
export type CloudConnectionStatus = 'connected' | 'not_connected' | 'not_verified' | 'connection_failed';
export type QuickInstallStep = { model: string; revision: string; ready: boolean; installed: boolean; removed: boolean };
export type ProductionStatus = {
  quick_install?: { steps: QuickInstallStep[]; ready: boolean;
    download_bytes: number; workspace_bytes: number; free_bytes: number; ffmpeg_detected: boolean; ffprobe_detected: boolean } | null;
  media_ready: boolean; ffmpeg: string | null; credential_configured: boolean;
  cloud?: Record<string, { name: string; configured: boolean; generation: string; connection_status: CloudConnectionStatus;
    models: Record<string, CloudModel> }>;
  text_providers: Record<string, { credential_required: boolean }>;
  packages?: LocalModelPackage[];
  installations: Record<string, { state: 'queued' | 'running' | 'completed' | 'failed'; error?: string;
    job_id?: string;
    action?: ModelMaintenanceAction | 'delete'; offer?: ModelUpdateOffer; revision?: string; upstream_revision?: string;
    review_reason?: string;
    stage?: 'downloading' | 'validating' | 'copying' | 'verifying' | 'installing'; completed_bytes?: number; total_bytes?: number;
    free_space_change?: number; runtime_only?: boolean; runtime_removed?: boolean }>;
  runtimes: Record<string, { available: boolean; python: string | null; model: string | null; download_supported?: boolean }>;
};
export type ProductionRequest = {
  tool?: 'reference' | 'detach' | 'convert' | 'voiceover' | 'dub' | 'live_trim'; trim_ms?:[number,number]; dub_key?:string;dub_display?:string[];dub_warp?:[number,number][];dub_holds?:[number,number][];dub_lines?:string[]; dub_rate?:number; narration?: {subtitle?:string;adaptive?:boolean;expected_frames?:number;ai_start?:number;ai_preview?:boolean;asset:string;start:number;end:number;offset:number;lead:number;tail:number;tempo:number}[]; take_ids?:string[]; mix_revision?:string;normalize_mix?:boolean; converter?: string; tool_preview?: boolean;
  audio_track?: number; audio_format?: string; volume?: number;
  request_id: string; operation: ProductionOperation | 'transcribe_reference' | 'test_voice'; asset_id?: string;
  revision_id?: string; voice_id?: string; upstream_task?: string;
  selection?: EngineSelection; language?: string; approved?: boolean; cloud_generation?: string;
  reference_text?: string; sample_text?: string; text_workflow?: boolean; audio_workflow?: boolean;
  video_workflow?: boolean; include_subtitles?: boolean;
  recovery_task?:string; candidate_edits?: Record<string,string>; production_session?: string; diagnostic_days?: number; allow_replan?: boolean;
  director_v2?: boolean; quality_review?: boolean; reviewed_v2_facts?: boolean; sync_policy?: Record<string,number|boolean>;
  hosted_video?: boolean; upload_consent?: boolean; hosted_budget?: number; unlimited_budget?: boolean; production_rounds?: number; measured_production?: boolean; refresh_speech?: boolean; preview_index?: number; beat_preferences?: { index: number; speed_percent: number; start_ms?: number }[]; calibration_engine?: string; calibration_voice?: string; conversion_voice?: string; voice_preview?: boolean;
  director_mode?: boolean;
  director_transcription?: 'local' | 'openai';
  director_audio_review?: boolean;
  director_revision_consent?: boolean;
  director_revision_model?: string;
  replace_transcript?: boolean;
  force_transcription?: boolean;
  fresh_processing?: boolean;
  replace_video_edits?: boolean;
  video_mode?: VideoTab;
  video_batch?: string;
  project_revision?: number;
  confirmed_review_revision_id?: string;
  vision_action?: VisionAction;
};

export type ProjectSort = 'recent' | 'modified' | 'created' | 'title';
type ProjectAction = { project: string };
type Body = { revision: number };
type ProjectOperations = {
  video_tracks: [ProjectAction & { asset: string }, {name:string;text:string}[]];
  video_captions: [ProjectAction & { asset: string }, string];
  dub_options: [ProjectAction & {profile?:string},{voices:string[];reference:string|null;languages:Record<string,string[]>}];
  dub_align: [ProjectAction & {payload: {voice_key:string;windows:unknown[];total:number;protected:number[][]}|{slowdown?:boolean;shorten?:number;allow_holds?:boolean;reserve?:number[];adaptive?:boolean;tempo?:number;video?:string;total:number;rows:unknown[];protected?:number[][]}}, {forecast:DubForecast}|{tempo?:number;pacing?:unknown[];decisions?:unknown[];warp?:[number,number][];analysis?:unknown;holds?:[number,number][];candidates?:number;choice:number;start:number;end:number;lead?:number;tail?:number}[]];
  dub_peaks: [ProjectAction & {asset:string;start:number;span:number},{samples:number; peaks:number[]}];
  video_info: [ProjectAction & { asset: string }, VideoInfo];
  projects: [{ query: string; sort: ProjectSort; recent: boolean; offset: number; working?: boolean }, ProjectInfo[]];
  create: [{ payload: { title: string; kind: ProjectKind; description: string; working?: boolean; studio?: Studio } }, ProjectData];
  open: [ProjectAction, ProjectData];
  production_reload: [ProjectAction, ProjectData];
  activate_workspace: [{slot:string}, ProjectData];
  session_document: [{payload:{key:string;expected?:number;value?:object}}, {revision:number;value:unknown}];
  save: [ProjectAction & { payload: Body & { draft: Draft } }, ProjectData];
  rename: [ProjectAction & { payload: Body & { title: string; description: string; promote?: boolean } }, ProjectData];
  duplicate: [ProjectAction & { payload: Body & { title: string } }, ProjectData];
  delete: [ProjectAction & { payload: Body & { confirmed: true } }, { id: string }];
  media: [ProjectAction, Asset[]];
  remove_media: [ProjectAction & { asset: string }, Asset[]];
  revisions: [ProjectAction & { offset: number }, RevisionInfo[]];
  revision: [ProjectAction & { revision: string; offset: number }, Segment[]];
  tasks: [{ project: string | null; status: TaskState | null; offset: number }, TaskRecord[]];
  task_history: [{ task: string; offset: number }, TaskHistory];
  cancel_task: [{ task: string }, TaskRecord];
  retry_task: [{ task: string }, TaskRecord];
  production_status: [Record<string, never>, ProductionStatus];
  production_catalog_search: [{ search: string; category: string }, CatalogDiscovery[]];
  model_license: [{ model: string; revision: string }, ModelLicenseNotice];
  accept_model_license: [{ model: string; revision: string; notice_version: string }, ModelLicenseNotice];
  production_credential: [{ payload: { key: string | null } }, ProductionStatus];
  production_credential_verify: [Record<string, never>, ProductionStatus];
  production_cloud_catalog: [{ provider: string }, { models: string[]; status: ProductionStatus }];
  production_cloud_register: [{ provider: string; payload: { models: string[] } }, ProductionStatus];
  production_install: [{ payload: { engine: string; action: 'install' | 'probe'; approved: boolean } }, ProductionStatus];
  production_model_maintenance: [{ payload: { model: string; revision: string; action: ModelMaintenanceAction;
    token?: string; approved?: boolean } }, ProductionStatus];
  production_package_state: [{ payload: { model: string; revision: string; action: ModelPackageAction; approved?: boolean } }, ProductionStatus];
  production_model_removal_info: [{ payload: { model: string; revision: string } }, ModelRemovalInfo];
  production_openai_model: [{ payload: { model: string; action?: CloudModelAction } }, ProductionStatus];
  production_job: [ProjectAction & { payload: ProductionRequest }, TaskRecord];
  recover_director_proposal: [ProjectAction & { payload: { task_id: string; expected_project_revision: number;
    expected_source_revision_id: string | null; expected_polished_revision_id: string | null } }, ProjectData];
  captures: [ProjectAction, Capture[]];
  begin_capture: [ProjectAction & { mime: string }, { id: string }];
  capture_chunk: [ProjectAction & { capture: string; offset: number; data: string }, { offset: number }];
  finish_capture: [ProjectAction & { capture: string; canonical?: boolean; expect_audio?: boolean }, Asset[]];
  transfer_capture: [ProjectAction & { source: string; capture: string; media_type: 'audio' | 'video' }, { id: string; media: Asset[] }];
  discard_capture: [ProjectAction & { capture: string }, { id: string }];
  voices: [Record<string, never>, SavedVoice[]];
  voice_profiles: [Record<string, never>, VoiceChoice[]];
  verified_voice_profiles: [Record<string, never>, VoiceChoice[]];
  voice_location: [Record<string, never>, { directory: string }];
  validate_voice_location: [{ path: string }, { directory: string }];
  voice_audio: [ProjectAction & { asset: string }, ReferenceAudio];
  prepare_voice_audio: [ProjectAction & { asset: string }, VoiceReference];
  trim_voice_audio: [ProjectAction & { asset: string; payload: { start: number; end: number } }, VoiceReference];
  open_voice_edit: [ProjectAction & { profile: string }, VoiceEdit];
  update_voice_reference: [{ profile: string; payload: { project_id: string; asset_id: string; revision: string;
    reference_text: string } }, { revision: string }];
  save_portable_voice: [{ payload: { name: string; language: string; reference_text: string; directory: string;
    project_id: string; asset_id: string; source_type: 'recorded' | 'imported'; clean_reference?: boolean; edited_asset_id?: string } },
    { id: string; location: string; indexed: boolean }];
  save_voice: [{ payload: VoiceConfiguration & { name: string; project_id: string;
    asset_id: string; authorized: true } }, { id: string }];
  configure_voice: [{ profile: string; payload: VoiceConfiguration }, { id: string }];
  rename_voice: [{ profile: string; name: string }, { id: string }];
  remove_voice: [{ profile: string }, { id: string }];
  exports: [ProjectAction, { path: string; exported_at: string }[]];
};

const bridge = () => (window as Window & {
  __TAURI_INTERNALS__?: { invoke: (command: string, args: object) => Promise<unknown> };
}).__TAURI_INTERNALS__;

export function transientProjectError(error: unknown) {
  return error === 'database_busy' || error === 'backend_unavailable';
}

export async function projectCall<K extends keyof ProjectOperations>(
  kind: K, args: ProjectOperations[K][0],
): Promise<ProjectOperations[K][1]> {
  const transport = bridge();
  if (!transport) throw 'backend_unavailable';
  const request = () => transport.invoke('project_operation', { operation: { kind, ...args } }) as Promise<ProjectOperations[K][1]>;
  // SQLite returns database_busy only after rolling back the operation. Never
  // replay an uncertain transport failure or a native file dialog here.
  if (!['production_reload', 'video_info', 'voice_audio', 'prepare_voice_audio', 'production_job', 'cancel_task'].includes(kind)) return request();
  for (const delay of [150, 400]) {
    try { return await request(); }
    catch (error) {
      if (error !== 'database_busy') throw error;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  return request();
}

export async function selectProjectMedia(project: string, kind: 'managed' | 'linked' | 'relink', asset?: string, media_type?: 'audio' | 'video' | 'image', drop?:number) {
  const transport = bridge();
  if (!transport) throw 'backend_unavailable';
  if (kind === 'relink') {
    const records = await transport.invoke('project_pick_media', { action: { kind, project, asset, confirmed: true } }) as Asset[] | null;
    return records ? { asset, records } : null;
  }
  return await transport.invoke('project_pick_media', { action: { kind, project, media_type, select: true, ...(drop ? {drop} : {}) } }) as
    { asset: string; records: Asset[] } | null;
}

type VoicePick = { kind: 'voice_audio'; project: string } | { kind: 'voice_profile' } |
  { kind: 'voice_directory'; chinese: boolean; path: string };
type VoicePickResult = { voice_audio: { asset: string; records: Asset[] }; voice_profile: { id: string };
  voice_directory: { directory: string } };
export async function pickVoice<K extends VoicePick>(action: K) {
  const transport = bridge();
  if (!transport) throw 'backend_unavailable';
  return await transport.invoke('project_pick_media', { action }) as VoicePickResult[K['kind']] | null;
}

export async function pickScript(subtitles:boolean){
  const transport=bridge();
  if(!transport)throw 'backend_unavailable';
  const result=await transport.invoke('project_pick_media',{action:{kind:'import_script',subtitles}}) as
    {name:string;text:string}|null;
  return result ? new File([result.text],result.name,{type:'text/plain'}) : null;
}

export async function pickText() {
  const transport = bridge();
  if (!transport) throw 'backend_unavailable';
  return await transport.invoke('project_pick_media', { action: { kind: 'text_document' } }) as { text: string } | null;
}

export async function pickModelPackage(update?: { model: string; revision: string }) {
  const transport = bridge();
  if (!transport) throw 'backend_unavailable';
  const action = update ? { kind: 'model_package_update', ...update } : { kind: 'model_package' };
  return await transport.invoke('project_pick_media', { action }) as ProductionStatus | null;
}

export async function protectNativeDraft(protect: boolean, close = false) {
  await bridge()?.invoke('project_protect_draft', { protect, close });
}

export function mediaUrl(project: string, asset: string) {
  return `https://voxora-media.localhost/${project}/${asset}`;
}

export type RecordingDevice = 'microphone' | 'camera';
export type RecordingPermissionStatus = { profile_denied: boolean | null; windows_blocked: boolean };

export async function recordingPermission(device: RecordingDevice, action: 'inspect' | 'reset_denial' | 'open_windows_settings') {
  const transport = bridge();
  if (!transport) throw 'recording_permission_unavailable';
  return await transport.invoke('recording_permission', { device, action }) as RecordingPermissionStatus;
}

type ExportAction = { kind: 'location' | 'open' } | { kind: 'browse'; chinese: boolean } |
  { kind: 'open_managed'; location: string } |
  { kind: 'openai_dashboard'; page: 'pricing' | 'usage' | 'billing' } |
  { kind: 'text'; name: string; content: string; project: string | null; overwrite: boolean } |
  { kind: 'media'; name: string; project: string; asset: string; overwrite: boolean } |
  { kind: 'save_audio' | 'save_video'; name: string; project: string; asset: string; chinese: boolean } |
  { kind: 'save_text' | 'save_subtitles'; name: string; project: string | null; content: string; chinese: boolean } |
  { kind: 'save_all_videos'; project: string; items: { name: string; asset: string }[]; chinese: boolean };
export async function exportAction(action: ExportAction) {
  const transport = bridge();
  if (!transport) throw 'backend_unavailable';
  return await transport.invoke('export_action', { action }) as { directory: string | null; file: string | null; recorded: boolean };
}

export async function projectWaveform(project: string, asset: string, mime: string) {
  const value = await bridge()?.invoke('project_waveform', { project, asset });
  if (value instanceof ArrayBuffer) return new Blob([value], { type: mime });
  // Tauri serializes a raw response as a byte array when IPC uses postMessage.
  if (Array.isArray(value) && value.length <= 8 * 1024 * 1024 &&
      value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    return new Blob([Uint8Array.from(value)], { type: mime });
  }
  throw 'media_io';
}

export type DubForecast={predicted:number[];portions:number[];speed:number;total:number;target:number;usable:number;additional:number;confidence:number};
