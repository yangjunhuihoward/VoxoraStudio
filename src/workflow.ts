import type { Workflow } from './projectClient';

export type WorkflowStudio = 'file' | 'live';
export type InputKind = Workflow['input'];
export const inputKinds = ['video', 'audio', 'text'] as const;
export const options = {
  polish: ['Polish my speech', '润色我的语音'],
  localize: ['Localize my content', '本地化我的内容'], localizeAudio: ['Localize my speech', '本地化我的语音'],
  replace: ['Replace narration with my own voice', '使用我的声音替换旁白'],
  replaceAudio: ['Replace voice', '替换声音'],
  captions: ['Generate subtitles', '生成字幕'], text: ['Generate text file', '生成文本文件'],
  extract: ['Extract audio file', '提取音频文件'], transcribe: ['Transcribe into text', '转录为文本'],
  enhance: ['Enhance audio quality', '增强音频质量'], ownVoice: ['Generate audio using my own voice', '使用我的声音生成音频'],
  standardVoice: ['Generate audio using a standard AI voice', '使用标准 AI 声音生成音频'],
} as const;
export type OptionId = keyof typeof options;
export const optionGroups: Record<InputKind, readonly OptionId[]> = {
  video: ['polish', 'localize', 'replace', 'captions', 'text', 'extract'],
  audio: ['transcribe', 'enhance', 'polish', 'localizeAudio', 'replaceAudio', 'captions'],
  text: ['ownVoice', 'standardVoice'],
};
export const profileLabels = {
  performance: ['Performance', '性能'], balanced: ['Balanced', '均衡'],
  quality: ['High Quality', '高质量'], custom: ['Custom', '自定义'],
} as const;
export const initialWorkflow = (): Workflow => ({
  input: 'video', options: [], targets: [], voice: null, review: true, concurrent: false, profile: 'balanced',
});
export const workflowTabs = ['input', 'review', 'voice', 'subtitles', 'export'] as const;
export type WorkflowTab = typeof workflowTabs[number];
export function applicableTabs(workflow: Workflow, artifacts: { text: boolean; media: boolean; cues: boolean }, studio?: WorkflowStudio) {
  const selected = new Set(workflow.options);
  const any = (...ids: OptionId[]) => ids.some(id => selected.has(id));
  return {
    input: true,
    review: artifacts.text || any('transcribe', 'polish', 'localize', 'localizeAudio', 'text'),
    voice: any('replace', 'replaceAudio', 'localize', 'localizeAudio', 'ownVoice', 'standardVoice', 'polish') ||
      studio === 'file' && artifacts.text && artifacts.media && !selected.size,
    subtitles: artifacts.cues || selected.has('captions'),
    export: artifacts.text || artifacts.media || artifacts.cues,
  } satisfies Record<WorkflowTab, boolean>;
}

export function updateOption(workflow: Workflow, id: OptionId, enabled: boolean): Workflow {
  const incompatible = id === 'ownVoice' ? 'standardVoice' : id === 'standardVoice' ? 'ownVoice' : null;
  const selected = workflow.options.filter(option => option !== id && (!enabled || option !== incompatible));
  return { ...workflow, options: enabled ? [...selected, id] : selected };
}
