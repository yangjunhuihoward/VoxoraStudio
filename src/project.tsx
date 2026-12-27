import { createContext, useCallback, useContext, useState, type ReactNode, type SetStateAction } from 'react';
import { newCue, type Cue } from './timedText';
import { useProjectPersistence } from './projectPersistence';
import type { Segment, Transcript, TranscriptKind } from './projectClient';

export const originalTranscript = [
  'Today I want to explain you how we can configure BGP.',
  'First we need to make a BGP session between the routers.',
  'Next we need to check if routes are exchanged correctly.',
] as const;
const polishedSample = [
  'Today, I’ll show you how to configure BGP.',
  'First, establish a BGP session between the routers.',
  'Next, verify that the routers are exchanging routes correctly.',
];
const translationSample = [
  '今天，我将演示如何配置 BGP。',
  '首先，在路由器之间建立 BGP 会话。',
  '接下来，验证路由器是否正确交换路由。',
];
const blankTranscript = ['', '', ''];
export type TranscriptStage = 'corrected' | 'polished' | 'translated';
export type VoiceProfile = {
  id: string; name: string; demonstration?: boolean;
  reference?: File; transcript?: string; language?: string; consent?: boolean;
};
const demoVoices: VoiceProfile[] = [
  { id: 'My Voice', name: 'My Voice', demonstration: true },
  { id: 'Reference Voice', name: 'Reference Voice', demonstration: true },
];
export type ProjectTerm = {
  source: string; target: string; original: string; preferred: string; pronunciation: string; keepOriginal: boolean;
  translation?: string; notes?: string;
};
export const terminologyKey = 'voxora-studio.terminology';

export function isProjectTerm(value: unknown): value is ProjectTerm {
  if (!value || typeof value !== 'object') return false;
  const term = value as Partial<ProjectTerm>;
  return typeof term.source === 'string' && term.source.trim().length > 0 && term.source.length <= 64
    && typeof term.target === 'string' && term.target.trim().length > 0 && term.target.length <= 64
    && typeof term.original === 'string' && Boolean(term.original.trim())
    && typeof term.pronunciation === 'string' && typeof term.keepOriginal === 'boolean'
    && (term.notes === undefined || typeof term.notes === 'string')
    && (term.translation === undefined || typeof term.translation === 'string')
    && typeof term.preferred === 'string' && (term.keepOriginal || Boolean(term.preferred.trim()));
}

function readTerminology(): readonly ProjectTerm[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(terminologyKey) ?? '[]');
    return Array.isArray(stored) && stored.every(isProjectTerm) ? stored : [];
  } catch {
    return [];
  }
}

function useSessionDraft() {
  const [media, setMedia] = useState<File | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [source, setSource] = useState('English');
  const [target, setTarget] = useState('Mandarin Chinese');
  const [corrected, setCorrected] = useState<string[]>([...originalTranscript]);
  const [polished, setPolished] = useState(polishedSample);
  const [translations, setTranslations] = useState<Record<string, string[]>>({ 'Mandarin Chinese': translationSample });
  const [subtitles, setSubtitles] = useState<Cue[]>([]);
  const [bilingualSubtitles, setBilingualSubtitles] = useState(false);
  const [profiles, setProfiles] = useState(demoVoices);
  const [voice, setVoice] = useState('My Voice');
  const [generatedAudio, setGeneratedAudio] = useState<Partial<Record<'polished' | 'translated' | 'dubbed' | 'voice' | 'processed', File>>>({});
  const [terms, setTerms] = useState(readTerminology);

  function importMedia(file: File) {
    setFiles(previous => [...previous, file]);
    setMedia(file);
  }

  function editTranscript(stage: TranscriptStage, index: number, value: string) {
    const edit = (lines: string[]) => lines.map((line, position) => position === index ? value : line);
    if (stage === 'corrected') setCorrected(edit);
    else if (stage === 'polished') setPolished(edit);
    else setTranslations(previous => ({ ...previous, [target]: edit(previous[target] ?? blankTranscript) }));
  }

  return {
    media, setMedia, files, importMedia, source, setSource, target, setTarget,
    original: [...originalTranscript], corrected, polished, translations, translated: translations[target] ?? blankTranscript, editTranscript,
    subtitles, setSubtitles, bilingualSubtitles, setBilingualSubtitles, profiles, setProfiles, voice, setVoice,
    generatedAudio, setGeneratedAudio, terms, setTerms,
  };
}

export function createSegment(text: string): Segment {
  return { id: crypto.randomUUID(), text, start_ms: null, end_ms: null, lineage: [] };
}

function useProjectState() {
  const session = useSessionDraft();
  const native = useProjectPersistence();
  const active = native.active;
  const draft = active?.draft;
  const source = draft?.settings.source ?? session.source;
  const target = draft?.settings.target ?? session.target;
  const original = draft?.transcripts.find(item => item.stage === 'source');
  const scope = `${active?.info.id ?? (native.demo ? 'sample' : 'empty')}:${native.epoch}`;
  const [ephemeral, setEphemeral] = useState<{ scope: string; profiles: VoiceProfile[]; voice: string }>({
    scope: '', profiles: [], voice: '',
  });
  const profiles = ephemeral.scope === scope ? ephemeral.profiles : [];
  const voice = ephemeral.scope === scope ? ephemeral.voice : '';
  const getTranscript = (stage: TranscriptKind) => draft?.transcripts.find(item =>
    item.stage === stage && (stage !== 'translated' || item.language === target));
  const lines = (stage: TranscriptKind) => getTranscript(stage)?.segments.map(segment => segment.text) ?? [];

  function updateTranscript(stage: TranscriptKind, change: (segments: Segment[], transcript?: Transcript) => Segment[]) {
    native.edit(previous => {
      const index = previous.transcripts.findIndex(item => item.stage === stage &&
        (stage !== 'translated' || item.language === target));
      const current = previous.transcripts[index];
      const base = stage === 'corrected' ? original : stage === 'polished' ? getTranscript('corrected') ?? original
        : stage === 'translated' ? getTranscript('polished') ?? getTranscript('corrected') ?? original : undefined;
      const next: Transcript = current ?? {
        id: crypto.randomUUID(), stage, language: stage === 'translated' ? target : source,
        asset_id: original?.asset_id ?? previous.settings.active_asset_id, revision_id: null,
        input_revision_id: base?.revision_id ?? null, segments: [],
      };
      const initial = current?.segments ?? base?.segments.map(segment => ({
        ...segment, text: stage === 'translated' ? '' : segment.text, lineage: [segment.id],
      })) ?? [];
      const edited = { ...next, segments: change(initial, current) };
      const transcripts = index < 0 ? [...previous.transcripts, edited] :
        previous.transcripts.map((item, position) => position === index ? edited : item);
      return { ...previous, transcripts };
    });
  }

  function setCues(track: 'subtitles' | 'dubbing', value: SetStateAction<Cue[]>) {
    native.edit(previous => ({ ...previous, [track]: typeof value === 'function' ? value(previous[track]) : value }));
  }

  function appendTranscript(track: 'subtitles' | 'dubbing', stage: TranscriptKind) {
    const transcript = getTranscript(stage);
    if (!active || !transcript) return;
    const saved = active.saved.transcripts.find(item => item.id === transcript.id);
    const originals = new Map(saved?.segments.map(segment => [segment.id, segment.text]));
    native.edit(previous => {
      const cues = transcript.segments.filter(segment => segment.text.trim()).map(segment => {
        const match = originals.get(segment.id) === segment.text;
        return newCue({ text: segment.text, input_revision_id: match ? saved?.revision_id : null,
          input_segment_id: match ? segment.id : null });
      });
      const combined = [...previous[track], ...cues];
      const setting = track === 'dubbing' ? 'dubbing_input_revision_id' : 'subtitle_input_revision_id';
      const revision = combined[0]?.input_revision_id ?? null;
      return { ...previous, [track]: combined, settings: {
        ...previous.settings, [setting]: combined.every(cue => cue.input_revision_id === revision) ? revision : null,
      } };
    });
  }

  const { edit, demo } = native;
  const setSessionTerms = session.setTerms;
  const setTerms = useCallback((terms: readonly ProjectTerm[]) => {
    if (demo) setSessionTerms(terms);
    else edit(previous => ({ ...previous, terms }));
  }, [demo, edit, setSessionTerms]);

  const project = !active && native.demo ? session : {
    ...session, media: native.preview ?? native.active?.localFile ?? null, files: [], importMedia: (file: File) => {
      if (native.active) native.setLocalFile(native.active.info.id, file);
    },
    original: lines('source'), corrected: lines('corrected'), polished: lines('polished'),
    translations: Object.fromEntries((draft?.transcripts ?? []).filter(item => item.stage === 'translated')
      .map(item => [item.language, item.segments.map(segment => segment.text)])),
    translated: lines('translated'),
    source, target, setSource: (value: string) => native.setSetting('source', value),
    setTarget: (value: string) => native.setSetting('target', value),
    subtitles: draft?.subtitles ?? [], setSubtitles: (value: SetStateAction<Cue[]>) => setCues('subtitles', value),
    bilingualSubtitles: draft?.settings.bilingual ?? false,
    setBilingualSubtitles: (value: boolean) => native.setSetting('bilingual', value),
    terms: draft?.terms ?? [], generatedAudio: {} as typeof session.generatedAudio,
    profiles, setProfiles: (value: SetStateAction<VoiceProfile[]>) => setEphemeral(previous => ({
      scope, voice: previous.scope === scope ? previous.voice : '',
      profiles: typeof value === 'function' ? value(previous.scope === scope ? previous.profiles : []) : value,
    })),
    voice, setVoice: (value: SetStateAction<string>) => setEphemeral(previous => ({
      scope, profiles: previous.scope === scope ? previous.profiles : [],
      voice: typeof value === 'function' ? value(previous.scope === scope ? previous.voice : '') : value,
    })),
  };
  return { ...project, native, scope, getTranscript, updateTranscript, appendTranscript, setCues, setTerms };
}

const ProjectContext = createContext<ReturnType<typeof useProjectState> | null>(null);

export function ProjectProvider({ children }: { children: ReactNode }) {
  return <ProjectContext.Provider value={useProjectState()}>{children}</ProjectContext.Provider>;
}

export function useProject() {
  const project = useContext(ProjectContext);
  if (!project) throw new Error('Project workspace must be inside ProjectProvider');
  return project;
}
