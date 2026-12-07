/**
 * Renderer store types. The store itself lives in ./store.ts; this file only declares shapes so UI code
 * can import types without pulling in zustand.
 */
import type {
  AudioChannelSelection, Bin, Clip, ClipAudio, ClipTransform, DetectedScene, ID, JobInfo, Marker, MediaItem, MediaProbe, Project,
  ProjectSettings, ProxyInfo, SceneRecord, SceneSequence, Sequence, SequenceSubtitleCue, SequenceSubtitleTrack, StoryBlock,
  SubtitleTrack, TagVocabulary, Track, Transition, TransitionType, KeyframeInterp,
} from '../../shared/model';
import type { MoveSpec, NewClipSpec } from '../../shared/timeline';
import type { KeyframeGroup } from '../../shared/keyframes';

export type Tool = 'select' | 'razor' | 'ripple' | 'rolling' | 'slip' | 'slide' | 'track' | 'hand';
export type SelectMode = 'set' | 'add' | 'toggle' | 'clear';
export type ToastKind = 'info' | 'success' | 'warning' | 'error';
export type DialogName = 'export' | 'relink' | 'shortcuts' | 'newSequence' | 'preferences';
export type FilterMode = 'highlight' | 'solo';

export interface SourceClipState {
  mediaId: ID;
  inPoint: number | null;   // seconds
  outPoint: number | null;  // seconds
  time: number;             // seconds
  /**
   * The scrub bar's zoom (#150): opening a shot or scene shows just its range (seconds), until `viewFull` or until the
   * playhead leaves it. Absent / null when a whole file was opened.
   */
  view?: { start: number; end: number } | null;
  /** The scene range is set but the user chose Full file. */
  viewFull?: boolean;
}

export interface FilterState {
  characters: string[];
  plotlines: string[];
  locations: string[];
  tags: string[];
  mode: FilterMode;
}

export interface CompareState { sequenceA: ID | null; sequenceB: ID | null; open: boolean }

export interface Toast { id: ID; kind: ToastKind; text: string }

export interface UIState {
  tool: Tool;
  selectedClipIds: ID[];
  selectedTransitionId: ID | null;
  selectedMediaIds: ID[];
  selectedSceneIds: ID[];
  selectedBinId: ID | null;
  selectedMarkerId: ID | null;
  sourceClip: SourceClipState | null;
  activePanel: string;
  timelineFocus: boolean;
  filters: FilterState;
  compare: CompareState;
  dialogs: Record<DialogName, boolean>;
  toasts: Toast[];
}

export interface HistoryState {
  past: Project[];
  future: Project[];
  /** Labels parallel to `past` / `future` (same index). */
  pastLabels: string[];
  futureLabels: string[];
  limit: number;
}

export interface PlaybackState { playing: boolean; rate: number }

export interface StoreState {
  project: Project;
  projectPath: string | null;
  dirty: boolean;
  /**
   * Bumped by every edit (each write that sets `dirty`) and by newProject / loadProjectData. Job mirrors that do not
   * mark the project dirty (proxy / channel-proxy / scene-detect state) do not bump it: they are written with the next
   * save / autosave, but are not unsaved work. A save records it when it snapshots the project; `markSaved` clears `dirty` only
   * if it is unchanged when the write lands (edits made during the save stay unsaved).
   */
  revision: number;
  /** `revision` right after the last newProject / loadProjectData: a save that started before it wrote another project. */
  loadedRevision: number;
  history: HistoryState;
  /** Snapshot of `project` taken by beginTransaction(); null when no transaction is open. */
  transaction: Project | null;
  ui: UIState;
  jobs: JobInfo[];
  playback: PlaybackState;
  /**
   * Bumped whenever a sequence view (playhead / scroll / zoom / in / out) changes. Playhead and scroll are
   * mutated in place (no new project reference), so subscribe to this — or use `usePlayhead` — to react.
   */
  viewTick: number;
}

export type Recipe = (draft: Project) => void;

export interface ViewPatch { playhead?: number; zoom?: number; scroll?: number; inPoint?: number | null; outPoint?: number | null }

export interface InsertFromSourceOptions {
  mediaId: ID;
  in: number;                 // seconds
  out: number;                // seconds
  atFrame: number;
  videoTrackId?: ID;
  audioTrackId?: ID;
  /** Drag and drop: without a track id, place this kind on its track at this index (trackForDrop, #120). */
  videoTrackIndex?: number;
  audioTrackIndex?: number;
  mode: 'insert' | 'overwrite';
  includeVideo?: boolean;
  includeAudio?: boolean;
  extra?: Partial<NewClipSpec>;
}

export interface ClipTagsPatch {
  characters?: string[];
  plotlines?: string[];
  locations?: string[];
  tags?: string[];
  notes?: string;
  color?: string | undefined;
  name?: string;
}

export interface TrackFlagsPatch {
  muted?: boolean; solo?: boolean; locked?: boolean; patched?: boolean; height?: number; volume?: number; name?: string;
}

export interface ContinuityNoteInput { time: number; name: string; note: string; category?: string; clipId?: ID; duration?: number }

export type SequenceSettingsPatch = Partial<Pick<Sequence, 'name' | 'fps' | 'width' | 'height' | 'sampleRate' | 'channels' | 'binId' | 'versionLabel' | 'subtitlePosition'>>;

export interface MediaRelinkStat { size?: number; mtimeMs?: number }

/** Per-item input for organizeAsSeries; `title: ''` clears the episode title. */
export interface SeriesItemInput { id: ID; episode?: number; title?: string }

export interface StoreActions {
  // ---- undo model ----
  commit(label: string, recipe: Recipe): boolean;
  /**
   * Apply a recipe without pushing history or clearing redo (status mirrors, view state). `dirty` marks the project
   * modified (an edit); without it the change is still in the project the next save / autosave writes.
   */
  quiet(recipe: Recipe, opts?: { dirty?: boolean }): void;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  clearHistory(): void;
  setView(seqId: ID, patch: ViewPatch): void;
  /** Run `fn`; every commit inside it becomes one undo step named `label` (#143). Nested batches join the outer one. */
  batch<T>(label: string, fn: () => T): T;
  beginTransaction(owner?: symbol): void;
  updateTransient(recipe: Recipe, owner?: symbol): void;
  endTransaction(label: string, owner?: symbol): boolean;
  cancelTransaction(owner?: symbol): void;

  // ---- project ----
  newProject(name?: string): void;
  loadProjectData(project: Project, path: string | null): void;
  /**
   * The project was written to `path`. `revision`: the store's `revision` when the written snapshot was taken.
   * Clears `dirty` only when no edit happened since; keeps it (but takes the path) when one did; does nothing when
   * the project was replaced (new / open) since. Omitted: the current project was written.
   */
  markSaved(path: string, revision?: number): void;
  setSettings(patch: Partial<ProjectSettings>): void;
  renameProject(name: string): void;

  // ---- bins ----
  addBin(name: string, parentId?: ID | null, kind?: Bin['kind']): ID;
  renameBin(id: ID, name: string): void;
  deleteBin(id: ID): void;
  moveToBin(ids: ID[], binId: ID | null): void;
  organizeAsSeries(items: (ID | SeriesItemInput)[], series: string, season: number): { seriesBinId: ID; seasonBinId: ID };

  // ---- media ----
  addMedia(items: MediaItem[]): void;
  updateMedia(id: ID, patch: Partial<MediaItem>): void;
  removeMedia(ids: ID[]): void;
  /** Quiet (non-undoable) but marks dirty: completes an import / relink, and is not re-read when a project opens. */
  setMediaProbe(id: ID, result: MediaProbe | { error: string }): void;
  /** Quiet (non-undoable, not dirty: a job mirror, written with the next save / autosave). */
  setProxy(id: ID, proxy: ProxyInfo): void;
  /** Quiet (non-undoable, not dirty: a job mirror): forget a proxy whose file failed to load → `{status:'none'}`. */
  invalidateProxy(id: ID): void;
  /**
   * Quiet (non-undoable, not dirty: a job mirror): the channel proxies of a media item (MediaItem.channelProxies), by
   * key; null removes an entry. Mirrors of the 'channelProxy' jobs (src/state/channelProxies.ts).
   */
  setChannelProxies(id: ID, patch: Record<string, ProxyInfo | null>): void;
  setSceneDetectStatus(id: ID, status: NonNullable<MediaItem['sceneDetectStatus']>): void;
  /** Quiet (non-undoable, not dirty): mirror of waveform decode status (#188). */
  setWaveformStatus(id: ID, status: NonNullable<MediaItem['waveformStatus']>): void;
  /** `nameFor` names a new shot from its range (e.g. from the transcript, #144); null keeps the default "Shot NNN". */
  setDetectedScenes(id: ID, boundaries: number[], duration: number, nameFor?: (start: number, end: number) => string | null): void;
  renameDetectedScene(mediaId: ID, sceneId: ID, name: string): void;
  mergeDetectedScenes(mediaId: ID, sceneIds: ID[]): void;
  splitDetectedScene(mediaId: ID, sceneId: ID, atSeconds: number): void;
  tagDetectedScene(mediaId: ID, sceneId: ID, patch: { tags?: string[]; characters?: string[] }): void;
  deleteDetectedScene(mediaId: ID, sceneId: ID): void;
  relinkMedia(id: ID, newPath: string, stat?: MediaRelinkStat): void;
  setOffline(id: ID, offline: boolean): void;
  addMediaSubtitleTrack(track: SubtitleTrack): void;
  /**
   * Add an OCR result as a media subtitle track (one undo step, "OCR subtitles"). When an `origin: 'ocr'` track of
   * the same `mediaId` and `streamIndex` exists, its cues, name and language are replaced and it keeps its id.
   * Returns the id of the track that holds the cues.
   */
  putOcrSubtitleTrack(track: SubtitleTrack): ID;
  /**
   * Add a Whisper transcription as a media subtitle track (one undo step, "Transcribe"). When an `origin: 'whisper'`
   * track of the same `mediaId`, `streamIndex` (the audio stream) and `language` exists, its cues and name are replaced
   * and it keeps its id (a re-run, for example with a bigger model, replaces the earlier one). Returns the track's id.
   */
  putWhisperSubtitleTrack(track: SubtitleTrack): ID;
  removeMediaSubtitleTrack(trackId: ID): void;
  /** Use one of the media's subtitle tracks as its transcript (#162), or null for the Whisper transcript. */
  setTranscriptSource(mediaId: ID, trackId: ID | null): void;

  // ---- sequences ----
  addSequence(seq: Sequence, opts?: { activate?: boolean }): void;
  duplicateSequence(id: ID, newName: string): ID | null;
  /** Ripple-delete every disabled clip of the sequence (one undo step). Returns how many clips were removed. */
  removeDisabledClips(seqId?: ID): number;
  /** Duplicate the sequence and ripple-delete the disabled clips in the copy (one undo step). Returns the copy's id. */
  duplicateWithoutDisabled(id: ID, newName: string): ID | null;
  deleteSequence(id: ID): void;
  renameSequence(id: ID, name: string): void;
  setActiveSequence(id: ID | null): void;
  takeSnapshot(seqId: ID, name: string): ID | null;
  restoreSnapshot(seqId: ID, snapshotId: ID): void;
  deleteSnapshot(seqId: ID, snapshotId: ID): void;
  /** Invalid patches are ignored whole. A frame-rate change on a sequence with clips is dropped with a warning toast (the rest applies). */
  updateSequenceSettings(seqId: ID, patch: SequenceSettingsPatch): void;

  // ---- timeline ----
  insertFromSource(seqId: ID, opts: InsertFromSourceOptions): ID[];
  placeClipsAction(seqId: ID, placements: { trackId: ID; clip: Clip }[], mode: 'insert' | 'overwrite'): boolean;
  razor(seqId: ID, frame: number, trackIds?: ID[]): ID[];
  razorAtPlayhead(seqId?: ID): ID[];
  deleteSelected(seqId?: ID): void;
  rippleDeleteSelected(seqId?: ID): void;
  liftInOut(seqId?: ID, trackIds?: ID[]): void;
  extractInOut(seqId?: ID, trackIds?: ID[]): void;
  trimClipEdge(seqId: ID, clipId: ID, edge: 'start' | 'end', frame: number, ripple: boolean): void;
  rollEdit(seqId: ID, outClipId: ID, inClipId: ID, frame: number): void;
  slip(seqId: ID, clipId: ID, deltaFrames: number): void;
  slide(seqId: ID, clipId: ID, deltaFrames: number): void;
  moveClips(seqId: ID, moves: MoveSpec[], mode: 'insert' | 'overwrite'): boolean;
  nudgeSelected(deltaFrames: number, seqId?: ID): void;
  setClipEnabled(seqId: ID, clipId: ID, enabled: boolean): void;
  toggleClipEnabledSelected(seqId?: ID): void;
  linkSelected(seqId?: ID): void;
  unlinkSelected(seqId?: ID): void;
  setClipTransform(seqId: ID, clipId: ID, patch: Partial<ClipTransform>): void;
  setClipAudio(seqId: ID, clipId: ID, patch: Partial<ClipAudio>): void;
  /** Set `audio.gain` on multiple clips in one undo step (e.g. Normalize Loudness, #190). */
  setClipsGain(seqId: ID, gains: Record<ID, number>, label?: string): void;
  /**
   * Audio stream of audio clips (absolute ffprobe index; undefined = the media's preferred stream). One undo step;
   * a proxy that lacks the stream is marked stale (status 'none'), as updateMedia does for the preferred stream.
   */
  setClipAudioStream(seqId: ID, clipIds: ID[], index: number | undefined): void;
  setClipSpeed(seqId: ID, clipId: ID, speed: number, opts?: { ripple?: boolean }): void;
  /** Channel selection of audio clips (undefined = the stream's normal mix). One undo step. Roadmap §9. */
  setClipChannelSelection(seqId: ID, clipIds: ID[], selection: AudioChannelSelection | undefined): void;
  /**
   * Extract Centre Channel (Dialogue): a new audio clip playing the centre channel (FC) of `clipId`'s sound, linked
   * to its group, on a free audio track below (or a new one). One undo step; the new clip is selected. Refused with
   * the reason when the source has no centre channel (shared/audioChannels.ts centreExtraction).
   */
  extractCentreChannel(seqId: ID, clipId: ID): { ok: true; clipId: ID; trackId: ID } | { ok: false; reason: string };
  // Keyframes (Roadmap §11): each is one undo step; `frame` is a timeline frame (the playhead), applied to every clip
  // in `clipIds` at its own clip frame (kept inside the clip). `group` 'position' animates x and y together.
  /** Add a keyframe holding the property's current value. */
  addClipKeyframe(seqId: ID, clipIds: ID[], group: KeyframeGroup, frame: number): void;
  /** Remove the keyframe at `frame`; removing a property's last keyframe leaves it static at that value. */
  removeClipKeyframe(seqId: ID, clipIds: ID[], group: KeyframeGroup, frame: number): void;
  /** Interpolation of the keyframe that governs `frame` (the one at it, else the previous one). */
  setClipKeyframeInterp(seqId: ID, clipIds: ID[], group: KeyframeGroup, frame: number, interp: KeyframeInterp): void;
  /** Remove every keyframe of the property; it stays at its value at `frame`. */
  clearClipKeyframes(seqId: ID, clipIds: ID[], group: KeyframeGroup, frame: number): void;
  setClipTags(seqId: ID, clipId: ID, patch: ClipTagsPatch): void;
  addTransitionAtCut(seqId: ID, trackId: ID, frame: number, type: TransitionType, frames?: number): Transition | null;
  addDefaultTransitionAtSelection(seqId?: ID): void;
  removeTransition(seqId: ID, transitionId: ID): void;
  setTransitionDuration(seqId: ID, transitionId: ID, frames: number): void;
  /** Append a track, or insert it at `index` within the tracks of that kind (clamped). */
  addTrack(seqId: ID, kind: 'video' | 'audio', index?: number): ID | null;
  removeTrack(seqId: ID, trackId: ID): void;
  setTrackFlags(seqId: ID, trackId: ID, patch: TrackFlagsPatch): void;

  // ---- markers ----
  addMarker(seqId: ID, marker: Partial<Omit<Marker, 'id'>> & { time: number }): ID | null;
  updateMarker(seqId: ID, markerId: ID, patch: Partial<Omit<Marker, 'id'>>): void;
  removeMarker(seqId: ID, markerId: ID): void;
  addContinuityNote(seqId: ID, note: ContinuityNoteInput): ID | null;
  resolveContinuity(seqId: ID, markerId: ID, resolved?: boolean): void;

  // ---- story blocks ----
  addStoryBlock(seqId: ID, block: Partial<Omit<StoryBlock, 'id'>> & { start: number; end: number }): ID | null;
  updateStoryBlock(seqId: ID, blockId: ID, patch: Partial<Omit<StoryBlock, 'id'>>): void;
  removeStoryBlock(seqId: ID, blockId: ID): void;

  // ---- sequence subtitles ----
  addSequenceSubtitleTrack(seqId: ID, init?: { name?: string; language?: string }): ID | null;
  removeSequenceSubtitleTrack(seqId: ID, trackId: ID): void;
  toggleSubtitleTrack(seqId: ID, trackId: ID, enabled?: boolean): void;
  updateCue(seqId: ID, cueId: ID, patch: { text?: string; offset?: number }): void;
  addManualCue(seqId: ID, trackId: ID, cue: { start: number; duration: number; text: string }): ID | null;
  splitCue(seqId: ID, cueId: ID, atFrame: number): ID | null;
  mergeCues(seqId: ID, cueIds: ID[]): void;
  removeCue(seqId: ID, cueId: ID): void;
  /** Set a timeline cue's start and end (timeline frames); an attached cue stays attached, within its clip (#135). */
  setCueTiming(seqId: ID, cueId: ID, startFrame: number, endFrame: number): void;
  /** Detach a timeline cue from its clip: it stays where it is on the timeline (#135). */
  unpinCue(seqId: ID, cueId: ID): void;

  // ---- media subtitle / transcript cues, edited by hand (#135): source seconds, so edits follow the audio ----
  /** Text and / or start / end of a media cue; empty text removes it. Kept off its neighbours (no new overlap). */
  editMediaCue(trackId: ID, cueId: ID, patch: { text?: string; start?: number; end?: number }): void;
  addMediaCue(trackId: ID, cue: { start: number; end: number; text: string }): ID | null;
  splitMediaCue(trackId: ID, cueId: ID, atSeconds: number): ID | null;
  /** Merge consecutive cues of one track into the first. */
  mergeMediaCues(trackId: ID, cueIds: ID[]): void;
  removeMediaCue(trackId: ID, cueId: ID): void;

  // ---- scenes library ----
  addScene(record: SceneRecord): void;
  updateScene(id: ID, patch: Partial<SceneRecord>): void;
  removeScene(id: ID): void;
  /** Merge library scenes of one video into the first (#152); null when fewer than two or from several videos. */
  mergeScenes(ids: ID[]): ID | null;
  sceneFromSource(name?: string): ID | null;
  sceneFromClip(seqId: ID, clipId: ID, name?: string): ID | null;

  // ---- sequences of scenes (#146; not timelines) ----
  /** A new sequence holding the given scenes (existing ones, each once) in that order. Returns its id. */
  addSceneSequence(name: string, sceneIds: ID[], opts?: { color?: string }): ID;
  updateSceneSequence(id: ID, patch: Partial<Pick<SceneSequence, 'name' | 'sceneIds' | 'color' | 'tags' | 'notes'>>): void;
  removeSceneSequence(id: ID): void;

  // ---- tags ----
  addTag(kind: keyof TagVocabulary, value: string): void;

  // ---- ui (no history) ----
  setTool(tool: Tool): void;
  select(clipIds: ID[], mode?: SelectMode): void;
  selectTransition(id: ID | null): void;
  selectMedia(ids: ID[], mode?: SelectMode): void;
  selectScenes(ids: ID[], mode?: SelectMode): void;
  selectBin(id: ID | null): void;
  selectMarker(id: ID | null): void;
  setSourceClip(mediaId: ID | null, time?: number): void;
  /** Zoom the Source scrub bar to a range (a shot or scene, #150), or clear it (null). Shows the range. */
  setSourceView(view: { start: number; end: number } | null): void;
  /** Switch the Source scrub bar between the scene range (false) and the full file (true). */
  setSourceViewFull(full: boolean): void;
  setSourceIn(seconds: number | null): void;
  setSourceOut(seconds: number | null): void;
  setSourceTime(seconds: number): void;
  setActivePanel(panel: string): void;
  setTimelineFocus(focus: boolean): void;
  setFilters(patch: Partial<FilterState>): void;
  clearFilters(): void;
  setCompare(patch: Partial<CompareState>): void;
  openDialog(name: DialogName): void;
  closeDialog(name: DialogName): void;
  toast(kind: ToastKind, text: string): ID;
  dismissToast(id: ID): void;
  setJobs(jobs: JobInfo[]): void;
  setPlaying(playing: boolean): void;
  setPlaybackRate(rate: number): void;

  // ---- nested sequences (Roadmap §8, shared/nest.ts) ----
  /** Make Compound Clip: the clips (default: the selection) and their linked clips move into a new sequence that one nested clip per kind replaces (one undo step). Returns the new sequence's id. */
  makeCompoundClip(seqId?: ID, clipIds?: ID[], name?: string): ID | null;
  /** Break Apart Compound Clip: a nested clip is replaced by the inner sequence's clips (one undo step). Returns the new clips' ids. */
  breakApartCompoundClip(seqId: ID, clipId: ID): ID[];
  /** Open in Timeline: make a nested clip's sequence the active one, its playhead at the frame shown at `frame` (default: the outer playhead). */
  openNestedSequence(seqId: ID, clipId: ID, frame?: number): boolean;
  /** Nest sequence `childId` in `seqId` at `frame` (video and / or audio nested clips; cycles and too deep nesting are refused with a toast). */
  nestSequence(seqId: ID, childId: ID, frame: number, opts?: { mode?: 'insert' | 'overwrite'; videoTrackId?: ID; audioTrackId?: ID; videoTrackIndex?: number; audioTrackIndex?: number }): ID[];
}

export type RecutStore = StoreState & StoreActions;

// Re-export a few model types for convenience of UI code importing from '@/state'.
export type { Clip, Track, Sequence, Project, MediaItem, SequenceSubtitleCue, SequenceSubtitleTrack, DetectedScene };
