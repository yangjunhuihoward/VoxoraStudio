import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { useBackend } from './backendDiagnostics';
import { flushDocuments } from './fileDocuments';
import { mediaUrl, projectCall, protectNativeDraft, selectProjectMedia, transientProjectError, type Asset, type Draft, type ProjectData,
  type ProjectInfo, type ProjectKind, type ProjectSettings, type SavedCue, type Studio, type Transcript } from './projectClient';
import { formatTime, timeInMilliseconds, type Cue } from './timedText';
import { downloadFile } from './ui';
import { mergeProjectDraft, sameDraftValue } from './projectDraftMerge';

type WorkingDraft = Omit<Draft, 'subtitles' | 'dubbing'> & { subtitles: Cue[]; dubbing: Cue[] };
const apply = <T,>(update: SetStateAction<T>, value: T): T =>
  typeof update === 'function' ? (update as (previous: T) => T)(value) : update;

const toCue = (cue: SavedCue): Cue => ({
  id: cue.id, text: cue.text, translation: cue.translation,
  input_revision_id: cue.input_revision_id, input_segment_id: cue.input_segment_id,
  start: cue.start_ms === null ? '' : formatTime(cue.start_ms, 'VTT'),
  end: cue.end_ms === null ? '' : formatTime(cue.end_ms, 'VTT'),
});

function saveCue(cue: Cue): SavedCue {
  const start = timeInMilliseconds(cue.start);
  const end = timeInMilliseconds(cue.end);
  if ((cue.start.trim() || cue.end.trim()) && (start === null || end === null || start >= end)) throw 'invalid_request';
  return { id: cue.id, text: cue.text, translation: cue.translation, start_ms: start, end_ms: end,
    input_revision_id: cue.input_revision_id, input_segment_id: cue.input_segment_id };
}

const hydrateDraft = (draft: Draft): WorkingDraft => ({
  ...draft, subtitles: draft.subtitles.map(toCue), dubbing: draft.dubbing.map(toCue),
});
const hydrate = (data: ProjectData) => hydrateDraft(data.draft);
const serializedDraft = (draft: WorkingDraft): Draft => ({
  ...draft, subtitles: draft.subtitles.map(saveCue), dubbing: draft.dubbing.map(saveCue),
});

function editsDuringSave(saved: WorkingDraft, initial: WorkingDraft, latest: WorkingDraft): WorkingDraft {
  const revisions = new Map(saved.transcripts.map(item => [item.id, item]));
  const submitted = new Map(initial.transcripts.map(item => [item.id, item]));
  const transcripts = latest.transcripts.map(item => {
    const revision = revisions.get(item.id);
    const before = submitted.get(item.id);
    if (!revision || !before) return item;
    if (sameDraftValue(before, item)) return revision;
    return { ...item, revision_id: revision.revision_id,
      input_revision_id: item.input_revision_id === before.input_revision_id ? revision.input_revision_id : item.input_revision_id };
  });
  return {
    settings: changedSettings(initial.settings, latest.settings, saved.settings),
    transcripts,
    subtitles: latest.subtitles === initial.subtitles ? saved.subtitles : latest.subtitles,
    dubbing: latest.dubbing === initial.dubbing ? saved.dubbing : latest.dubbing,
    dubbing_script: latest.dubbing_script === initial.dubbing_script ? saved.dubbing_script : latest.dubbing_script,
    source_entry: latest.source_entry === initial.source_entry ? saved.source_entry : latest.source_entry,
    voice_script: latest.voice_script === initial.voice_script ? saved.voice_script : latest.voice_script,
    terms: latest.terms === initial.terms ? saved.terms : latest.terms,
  };
}

type Active = { info: ProjectInfo; draft: WorkingDraft; media: Asset[]; saved: Draft; localFile?: File };

function changedSettings(previous: ProjectSettings, edits: ProjectSettings, saved: ProjectSettings) {
  const settings = { ...saved };
  for (const key of Object.keys({ ...previous, ...edits }) as (keyof ProjectSettings)[]) {
    if (JSON.stringify(previous[key]) === JSON.stringify(edits[key])) continue;
    if (key in edits) Object.assign(settings, { [key]: edits[key] });
    else delete (settings as Partial<ProjectSettings>)[key];
  }
  return settings;
}

export type WorkspaceSlot = 'voice' | 'file:voiceover' | 'file:detach' | 'file:convert' | 'file:video' | 'file:video-polish' | 'file:video-translate' | 'file:audio' | 'file:text' | 'live:unified' |
  'live:screen' | 'live:camera' | 'live:microphone';
export const audioWorkspaceTitle = 'Audio transcription session';
export const videoSlot = (tab: 'polish' | 'translate'): WorkspaceSlot => tab === 'polish' ? 'file:video-polish' : 'file:video-translate';
export const videoWorkspaceTitle = { polish: 'Video polishing session', translate: 'Video translation session' };

const emptyDraft = (): Draft => ({
  settings: {
    source: 'English', target: 'Mandarin Chinese', subtitle_source: 'English', subtitle_target: 'Mandarin Chinese',
    subtitle_format: 'SRT', dubbing_language: 'English', active_asset_id: null, bilingual: false,
    subtitle_input_revision_id: null, dubbing_input_revision_id: null, engines: {}, workflows: {},
  }, transcripts: [], subtitles: [], dubbing: [], dubbing_script: '', source_entry: '', voice_script: '', terms: [],
});
type Confirmation = { kind: 'discard' | 'delete' | 'relink' | 'close'; title?: string; settle: (value: boolean) => void };

export function useProjectPersistence() {
  const backend = useBackend();
  const desktop = backend.state !== 'browser';
  const available = backend.state === 'connected';
  const [active, setActive] = useState<Active | null>(null);
  const current = useRef(active);
  const [demo, setDemo] = useState(false);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [busy, setBusy] = useState<'loading' | 'saving' | 'media' | null>(null);
  const lock = useRef(false);
  const saveInFlight = useRef<Promise<boolean | undefined> | null>(null);
  const allowEdit = useRef(false);
  const [problem, setProblem] = useState<unknown>();
  const [confirm, setConfirm] = useState<Confirmation>();
  const [catalog, refreshCatalog] = useState(0);
  const [epoch, setEpoch] = useState(0);
  const epochRef = useRef(0);
  const captureRef = useRef(false);
  const closeWhenIdle = useRef(false);
  const [captureActive, setCaptureActive] = useState(false);
  const selectedWorkspace = useRef<WorkspaceSlot>(undefined);
  const [workspace, setWorkspace] = useState<WorkspaceSlot>();

  const browserSessions = useRef(new Map<WorkspaceSlot, Active>());

  function setCurrent(value: Active | null) {
    current.current = value;
    setActive(value);
  }

  function markDirty(value: boolean) {
    dirtyRef.current = value;
    setDirty(value);
    if (desktop) void protectNativeDraft(value || lock.current || captureRef.current).catch(() => {});
  }

  function ask(kind: Confirmation['kind'], title?: string) {
    return new Promise<boolean>(settle => setConfirm({ kind, title, settle }));
  }

  function answer(value: boolean) {
    confirm?.settle(value);
    setConfirm(undefined);
  }

  useEffect(() => {
    if (!desktop) return;
    const onClose = async () => {
      try { await flushDocuments(); } catch (e) { setProblem(e); return; }
      if (captureRef.current) { setProblem('capture_active'); return; }
      if (lock.current) { closeWhenIdle.current = true; return; }
      const close = () => {
        const dirty = dirtyRef.current;
        dirtyRef.current = false;
        void protectNativeDraft(false, true).catch(error => {
          dirtyRef.current = dirty;
          void protectNativeDraft(dirty).catch(() => {});
          setProblem(error);
        });
      };
      const confirmClose = () => setConfirm(previous => previous ?? {
        kind: 'close', settle: value => { if (value) close(); },
      });
      if (!dirtyRef.current) close();
      else if (current.current?.info.working) {
        void Promise.resolve(saveLatest.current()).then(saved => {
          if (saved && !dirtyRef.current) close();
          else confirmClose();
        });
      } else confirmClose();
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current || lock.current || captureRef.current) event.preventDefault();
    };
    window.addEventListener('voxora-close-request', onClose);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('voxora-close-request', onClose);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [desktop]);

  async function run<T,>(operation: () => Promise<T>, indicator: NonNullable<typeof busy> = 'loading') {
    if (lock.current) return;
    lock.current = true;
    setProblem(undefined);
    setBusy(indicator);
    if (desktop) void protectNativeDraft(true).catch(() => {});
    try {
      return await operation();
    } catch (error) {
      setProblem(error);
    } finally {
      allowEdit.current = false;
      lock.current = false;
      setBusy(null);
      if (desktop) void protectNativeDraft(dirtyRef.current || captureRef.current).catch(() => {});
      if (closeWhenIdle.current) {
        closeWhenIdle.current = false;
        queueMicrotask(() => window.dispatchEvent(new Event('voxora-close-request')));
      }
    }
  }

  function useData(data: ProjectData) {
    setCurrent({ info: data.project, draft: hydrate(data), saved: data.draft, media: data.media });
    setDemo(false);
    markDirty(false);
    refreshCatalog(value => value + 1);
  }

  async function switchTo(operation: () => Promise<ProjectData | null>) {
    return run(async () => {
      if (captureRef.current) throw 'capture_active';
      if (dirtyRef.current && !await ask('discard')) return false;
      const data = await operation();
      epochRef.current += 1;
      setEpoch(epochRef.current);
      if (data) useData(data);
      else {
        setCurrent(null);
        markDirty(false);
        setDemo(false);
      }
      return true;
    });
  }

  const edit = useCallback((change: (draft: WorkingDraft) => WorkingDraft) => {
    const previous = current.current;
    if (!previous || (lock.current && !allowEdit.current) || epochRef.current !== epoch) return;
    const next = change(previous.draft);
    if (previous.draft === next) return;
    current.current = { ...previous, draft: next };
    setActive(current.current);
    if (!dirtyRef.current) {
      dirtyRef.current = true;
      setDirty(true);
      void protectNativeDraft(true).catch(() => {});
    }
  }, [epoch]);

  const setSetting = useCallback(<K extends keyof ProjectSettings,>(key: K, value: SetStateAction<ProjectSettings[K]>) => {
    edit(previous => {
      const next = apply(value, previous.settings[key]);
      if (next === previous.settings[key]) return previous;
      return { ...previous, settings: { ...previous.settings, [key]: next } };
    });
  }, [edit]);

  function save() {
    if (saveInFlight.current) return saveInFlight.current;
    const data = current.current;
    if (!data || !dirtyRef.current || lock.current) return;
    const operation = run(async () => {
      allowEdit.current = true;
      const { info, draft } = data;
      if (!desktop) { serializedDraft(draft); markDirty(false); return true; }
      let baseRevision = info.revision;
      let localAtSubmit = draft;
      let submitted = draft;
      let saved: ProjectData;
      for (let attempt = 0; ; attempt++) {
        try {
          saved = await projectCall('save', { project: info.id, payload: { revision: baseRevision, draft: serializedDraft(submitted) } });
          break;
        } catch (error) {
          if (error !== 'save_conflict' || !info.working || info.studio !== 'file' || attempt >= 2) throw error;
          const latest = await projectCall('production_reload', { project: info.id });
          localAtSubmit = current.current?.draft ?? localAtSubmit;
          const rebased = mergeProjectDraft(hydrateDraft(data.saved), localAtSubmit, hydrate(latest));
          if (!rebased) throw error;
          submitted = rebased;
          baseRevision = latest.project.revision;
        }
      }
      const latest = current.current;
      if (latest && latest.info.id === info.id && latest.draft !== localAtSubmit) {
        const pending = mergeProjectDraft(localAtSubmit, latest.draft, submitted);
        if (!pending) throw 'save_conflict';
        setCurrent({ ...latest, info: saved.project, draft: editsDuringSave(hydrate(saved), submitted, pending),
          media: saved.media, saved: saved.draft });
        markDirty(true);
        refreshCatalog(value => value + 1);
      } else useData(saved);
      return true;
    }, 'saving');
    saveInFlight.current = operation.finally(() => { saveInFlight.current = null; });
    return saveInFlight.current;
  }

  const saveLatest = useRef(save);
  useEffect(() => { saveLatest.current = save; });
  const workingDraft = active?.info.working ? active.draft : null;
  useEffect(() => {
    const retryable = transientProjectError(problem);
    if (!workingDraft || !desktop || !available || !dirty || busy || (problem !== undefined && !retryable)) return;
    const timer = setTimeout(() => void saveLatest.current(), retryable ? 2500 : 700);
    return () => clearTimeout(timer);
  }, [workingDraft, desktop, available, dirty, busy, problem]);

  async function beginWorking(studio: Studio, title: string) {
    const before = current.current?.info;
    if (before && (before.studio === studio || (studio !== 'voice' && !before.working))) return before.id;
    const kind = studio === 'voice' ? 'voice' : 'speech';
    const opened = await switchTo(async () => {
      if (desktop) return projectCall('create', { payload: { title, kind, description: '', studio, working: true } });
      const date = new Date().toISOString();
      return { project: { id: crypto.randomUUID(), title, kind, description: '', studio, working: true,
        revision: 0, created_at: date, modified_at: date, opened_at: date }, draft: emptyDraft(), media: [] };
    });
    const id = opened ? current.current?.info.id : undefined;

    return id;
  }

  async function activateWorkspace(slot: WorkspaceSlot) {
    if (selectedWorkspace.current === slot) return true;
    if (lock.current || captureRef.current || (desktop && !available)) return false;
    if (dirtyRef.current && (!await save() || dirtyRef.current)) return false;
    return run(async () => {
      let data: ProjectData | undefined;
      if (desktop) {
        data = await projectCall('activate_workspace', {slot});
      } else if (selectedWorkspace.current && current.current) {
        browserSessions.current.set(selectedWorkspace.current, current.current);
      }
      selectedWorkspace.current = slot;
      setWorkspace(slot);
      setEpoch(++epochRef.current);
      if (data) useData(data);
      else {
        setCurrent(browserSessions.current.get(slot) ?? null);
        setDemo(false);
        markDirty(false);
      }
      return true;
    });
  }

  function editCurrent(id: string, change: (draft: WorkingDraft) => WorkingDraft) {
    const data = current.current;
    if (!data || data.info.id !== id || (lock.current && !allowEdit.current)) return;
    setCurrent({ ...data, draft: change(data.draft) });
    markDirty(true);
  }

  function setLocalFile(id: string, file: File) {
    const data = current.current;
    if (data?.info.id === id) setCurrent({ ...data, localFile: file });
  }

  function attachMedia(id: string, records: Asset[], assetId: string) {
    const data = current.current;
    if (data?.info.id === id) applyMedia(data, records, records.find(asset => asset.id === assetId));
  }

  async function promote(title: string) {
    if (dirtyRef.current && !await save()) return false;
    return run(async () => {
      const data = current.current;
      if (!data?.info.working || !desktop) return false;
      const result = await projectCall('rename', { project: data.info.id,
        payload: { revision: data.info.revision, title, description: data.info.description, promote: true } });
      useData(result);
      return true;
    }, 'saving');
  }

  function applyMedia(data: Active, media: Asset[], select?: Asset) {
    const activeId = data.draft.settings.active_asset_id;
    const nextId = select?.id ?? (media.some(asset => asset.id === activeId) ? activeId : null);
    const draft = nextId === activeId ? data.draft : {
      ...data.draft, settings: { ...data.draft.settings, active_asset_id: nextId },
    };
    setCurrent({ ...data, draft, media });
    if (draft !== data.draft) markDirty(true);
  }

  async function prepareVideoGeneration(id: string) {
    const epochAtRequest = epochRef.current;
    if (current.current?.info.id !== id || (lock.current && !saveInFlight.current) || captureRef.current) return;
    if (saveInFlight.current && !await saveInFlight.current) return;
    if (dirtyRef.current && !await save()) return;
    if (dirtyRef.current || captureRef.current || epochRef.current !== epochAtRequest || current.current?.info.id !== id) return;
    return run(async () => {
      const data = await projectCall('production_reload', { project: id });
      if (dirtyRef.current || captureRef.current || epochRef.current !== epochAtRequest ||
          current.current?.info.id !== id || data.project.revision < current.current.info.revision) return;
      useData(data);
      return data;
    });
  }

  function mediaAction(kind: 'managed' | 'linked' | 'remove' | 'relink' | 'refresh', asset?: Asset, mediaType?: 'audio' | 'video', drop?:number) {
    const data = current.current;
    if (!data) return;
    return run(async () => {
      const project = data.info.id;
      if (kind === 'refresh') applyMedia(data, await projectCall('media', { project }));
      else if (kind === 'remove' && asset) applyMedia(data, await projectCall('remove_media', { project, asset: asset.id }));
      else if (kind === 'managed' || kind === 'linked' || kind === 'relink') {
        if (kind === 'relink' && (!asset || !await ask('relink', asset.name))) return;
        const selected = await selectProjectMedia(project, kind, asset?.id, mediaType, drop);
        if (selected) applyMedia(data, selected.records, selected.records.find(item => item.id === selected.asset));
      }
      return current.current?.draft.settings.active_asset_id ?? undefined;
    }, 'media');
  }

  const selected = active?.media.find(item => item.id === active.draft.settings.active_asset_id);
  const projectId = active?.info.id;
  const preview = useMemo(() => selected?.availability === 'ready' && projectId && available ? {
    name: selected.name, type: selected.mime, size: selected.size, url: mediaUrl(projectId, selected.id),
    project: projectId, asset: selected.id,
  } : null, [projectId, selected, available]);

  return {
    oldVideoWorkspace: undefined,
    active, available, desktop, demo, dirty, busy, problem, confirm, answer, catalog, epoch, preview, selected, captureActive,
    edit, setSetting, save, mediaAction, beginWorking, editCurrent, setLocalFile, attachMedia, promote, workspace, activateWorkspace, prepareVideoGeneration,
    reloadProduction: async (id: string) => {
      if (dirtyRef.current || captureRef.current || current.current?.info.id !== id) return false;
      return run(async () => {
        const epochAtRequest = epochRef.current;
        const data = await projectCall('production_reload', { project: id });
        if (dirtyRef.current || captureRef.current || epochRef.current !== epochAtRequest ||
            current.current?.info.id !== id || data.project.revision < current.current.info.revision) return false;
        useData(data);
        return true;
      });
    },
    protectCapture: (value: boolean) => {
      captureRef.current = value;
      setCaptureActive(value);
      if (!value) setProblem((previous: unknown) => previous === 'capture_active' ? undefined : previous);
      if (desktop) void protectNativeDraft(value || dirtyRef.current || lock.current).catch(() => {});
    },
    open: (id: string) => switchTo(() => projectCall('open', { project: id })),
    create: (title: string, kind: ProjectKind, description: string) =>
      switchTo(() => projectCall('create', { payload: { title, kind, description } })),
    close: () => switchTo(async () => null),
    showDemo: async () => {
      if (!await switchTo(async () => null)) return false;
      setDemo(true);
      return true;
    },
    rename: (info: ProjectInfo, title: string, description: string) => run(async () => {
      const data = await projectCall('rename', { project: info.id, payload: { revision: info.revision, title, description } });
      const active = current.current;
      if (active?.info.id === info.id) {
        if (dirtyRef.current) {
          const draft = mergeProjectDraft(hydrateDraft(active.saved), active.draft, hydrate(data));
          if (!draft) throw 'save_conflict';
          setCurrent({ ...active, info: data.project, draft, saved: data.draft, media: data.media });
        } else useData(data);
      }
      refreshCatalog(value => value + 1);
      return true;
    }),
    duplicate: (info: ProjectInfo, title: string) => switchTo(() => projectCall('duplicate', {
      project: info.id, payload: { revision: info.revision, title },
    })),
    remove: (info: ProjectInfo) => run(async () => {
      if (captureRef.current && current.current?.info.id === info.id) throw 'capture_active';
      if (!await ask('delete', info.title)) return false;
      if (current.current?.info.id === info.id && dirtyRef.current && !await ask('discard')) return false;
      await projectCall('delete', { project: info.id, payload: { revision: info.revision, confirmed: true } });
      if (current.current?.info.id === info.id) {
        setCurrent(null);
        markDirty(false);
      }
      refreshCatalog(value => value + 1);
      return true;
    }),
    recovery: () => {
      const draft = current.current;
      if (draft) downloadFile('voxora-project-recovery.json', JSON.stringify({
        format: 'voxora-draft-recovery-v1', project: draft.info, draft: draft.draft,
      }, null, 2), 'application/json');
    },
  };
}
