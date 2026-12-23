# User guide: a fan edit from start to finish

This guide uses a typical project as its example: cutting a TV season (or a film trilogy) down to one character's
story. Menu and button names are the ones in the app. Shortcuts are the defaults (see [SHORTCUTS](SHORTCUTS.md)).
On macOS, read Ctrl as Cmd.

To practise without real media, run `scripts/make-test-media.sh ~/recut-test` and use the "Galaxy Saga" movies and
the "Station Eleven" episodes it creates.

## The screen

The **Editing** workspace (Alt+Shift+1) has these zones:

- **Project** at top left, with tabs for Transcript, Scenes, Continuity, Subtitles, Markers, History and Jobs below it.
- **Source** and **Program** monitors in the centre.
- **Timeline** and **Storyline** at the bottom.
- **Inspector** and **Compare** on the right.

The other workspaces rearrange the same panels:

- **Research** (Alt+Shift+2) puts Transcript and Scenes first.
- **Audio** (Alt+Shift+3) makes the timeline taller.
- **Compare** (Alt+Shift+4) puts the Compare player next to Program.

Any panel can be dragged to another zone, maximized with Ctrl+` (or a double-click on its tab), or restored with
Alt+Shift+0.

Timecodes read `HH:MM:SS:FF`. At 29.97 and 59.94 fps every timecode in the app (monitors, ruler, panels, dialogs,
source timecode) is SMPTE drop-frame, written `HH:MM:SS;FF`: frame 1800 at 29.97 is `00:01:00;02`. Click a timecode
field to type a value; see [SHORTCUTS](SHORTCUTS.md#timecode-entry) for what it accepts.

## 1. Import a movie or a season

1. **File › Import Media…** (Ctrl+I), or **Import…** in the Project panel. You can also drag files from your file
   manager onto the Project panel.
2. ReCut probes each file and sorts it by file name:
   - `Show S01E03…`, `Show 1x03…` and `Show Season 1 Episode 3…` go into **TV › Show › Season 1**, with series,
     season and episode filled in.
   - `Title (1999)`, `Title 2 - Subtitle`, files in a `movies/` folder, and long videos (40 min or more) go into
     **Movies**.
   - Audio goes into **Audio** and images into **Graphics**.
3. Subtitle files next to a video (`Episode.srt`, `Episode.en.srt`, `.vtt`) are attached automatically.
4. Files Chromium cannot decode (HEVC, AC-3/DTS audio, TS, ...) get a **proxy** automatically while **Use proxies** is
   on. Watch progress in the top-bar jobs indicator or in **Jobs › Proxies**. Still images in PNG, JPEG, WebP, GIF and
   BMP are drawn directly. Other stills (TIFF, TGA, EXR, PSD, JPEG XL, AVIF, HEIC, ...) get a PNG preview made by
   FFmpeg on import, even with **Use proxies** off; until it is ready the monitors show that the image needs a preview
   proxy. Which formats work depends on your FFmpeg (HEIC needs FFmpeg 7.1 or later; see
   [LIMITATIONS](LIMITATIONS.md#preview-chromium-and-proxies)).
5. If a yellow banner says **FFmpeg was not found**, install FFmpeg (see [INSTALL](INSTALL.md)) and restart ReCut.
   Import, proxies and export do not work without it.

## 2. Organise

- **Series** tab of the Project panel: media grouped by series and season. **Bins** tab: the folder tree. Right-click
  › **New Bin**, and drag items between bins.
- Fix or add identity: select the episodes, right-click › **Organize as Series…** to check and edit the
  season/episode table, then **Organize**. For films, right-click › **Set Collection / Franchise…** (e.g. Franchise
  "Galaxy Saga", Collection "Original Trilogy"). The Media Inspector › **Identity** section edits one item.
- Right-click › **Set Category**, **Rename** (F2), or **Tag…**. Use the colour labels in the Inspector.
- The **Inspector** shows media info (codecs, fps, audio streams, VFR), the **Audio stream** for new clips and the
  Source monitor, proxy and scene status, and attached subtitle tracks.
- **Several audio streams** (e.g. an English and a Japanese track): select a clip and pick its stream in Clip
  Inspector › Audio › **Stream**. **Media default** follows the media's **Audio stream**. The Program monitor plays,
  the timeline waveform shows, and the export renders the clip's stream. A proxy carries every stream, so switching
  needs no new proxy; a proxy made by ReCut before 0.4 carries one stream and is rebuilt (with proxies on) when a clip
  needs another.

### Surround audio: channels per clip and the centre channel

When a clip's stream has two or more channels (stereo, 5.1, 7.1, ...), Clip Inspector › Audio › **Channels** chooses
what the clip plays of it:

- **Normal mix** (the default): the stream as FFmpeg mixes it to the timeline, as before.
- **One channel only**, as mono: for example **Centre (FC)**, **Front left (FL)**, **LFE (subwoofer)**, **Side left
  (SL)**. Channels are named from the stream's real layout; a stream whose layout is unknown lists **Channel 1, 2,
  ...** instead. In a stereo export the channel sits in the middle at −3 dB on each side (the level the centre has in
  the standard downmix); in a 5.1 export it plays from the centre speaker at full level.
- **Stereo downmix (set levels)**: a controlled downmix instead of FFmpeg's default. **Centre** and **Surround** set
  the levels in dB (defaults −3 dB and −3 dB, as in ITU-R BS.775); the LFE channel is left out. Offered for streams
  with more than two channels in a known layout.

**Extract Centre Channel (Dialogue)** (right-click a clip in the timeline, or **Clip › Extract Centre Channel
(Dialogue)**) adds the centre channel of a 5.1 (or 7.1, ...) source as its own audio clip: same source range and
timeline position, linked to the clip's group, named "*clip name* (centre)", on the first free audio track below
(or a new track at the bottom). It is one undo step. The item is disabled, with the reason, when the clip's stream has
no centre channel (stereo or mono sources).

The centre channel is where films put most of the dialogue, but it is **not** a dialogue stem: it still carries
music and effects that were mixed to the centre. It is useful to raise or lower the dialogue against the rest, or to
cut it separately; it does not isolate the voices (see [LIMITATIONS](LIMITATIONS.md)).

The preview plays a channel selection from a small audio file made from the original with the same filter as the
export (most surround codecs, such as AC-3 and DTS, cannot be decoded by the preview at all). It is made
automatically, whatever **Use proxies** says, usually in seconds to a minute; until it is ready the clip is silent in
the Program monitor and the **Needs proxy** chip says "preview audio … in progress". The Inspector's **Preview** row
shows its state, with **Rebuild** if it failed.

## 3. Detect shots

A **shot** runs from one cut to the next. Shots are grouped into **scenes** (the Scenes panel), and scenes into
**sequences** (the Sequences panel); you edit on **timelines**.

1. Right-click a video › **Detect Shots…** (or the Media Inspector › **Detect…**). Choose the **Sensitivity**:
   **Normal**, **Fewer cuts** (ignores weaker changes such as fast camera moves) or **More cuts** (catches soft cuts
   and dissolves), and the **Shortest shot** to keep (cuts closer than that to the previous one are ignored; 1 s by
   default). Click **Detect**. Detection compares each frame with the frames around it, so steady camera motion is
   not taken for a cut. Jobs › Proxies › **Detect shots: selected** / **All without shots** use the project's
   settings (Preferences › Shot detection). If the video's shots were renamed, merged, split, tagged or deleted, the
   dialog warns that detecting again replaces them, and its button reads **Detect and Replace**.
2. Detected shots appear under the media row in the Project panel. Right-click a shot to **Load in Source**,
   **Insert at Playhead**, **Make Scene from Shot…**, **Merge with Next**, **Split at Source Time…**, **Rename**,
   **Tag…**, **Add to Scene Library** or **Delete Shot**.
3. Select several shots (Shift-click a range, Ctrl/Cmd-click to add) and right-click to act on all of them:
   **Insert N Shots at Playhead** places them back to back in order, **Make Scene from N Shots…** makes one scene
   covering them, and **Merge N Shots** joins them (shots that follow each other in one clip). Dragging a selection to
   the timeline places all of it. Each of these is one undo step.
4. Right-click the video › **Insert All Shots at Playhead** puts every shot on the timeline in order, as separate
   clips: a starting point for a recut.
5. **Names from what is said.** When the video has a Whisper transcript or subtitles, new shots are named from the
   first words spoken in them (fillers like "um" skipped, about 40 characters); shots without speech stay **Shot
   NNN**. Turn this off in the Detect Shots dialog (**Name shots from the transcript**). To name existing shots,
   right-click shots › **Name from Transcript**, or the video › **Name Shots from Transcript** for all of them. In the
   Scenes panel, right-click scenes › **Name from Transcript** does the same over each scene's whole range. Each is
   one undo step.
6. **Suggested scenes.** Right-click a video with shots › **Suggest Scenes…**. ReCut compares each cut: whether a
   line of dialogue runs across it, how alike the pictures before and after are (it looks back three shots, so a
   back-and-forth conversation stays together), and whether the sound carries on. It proposes scenes for you to
   review: untick one to skip it, rename it, **Join next**, open its shots and **Split here**, or move the slider
   between more, shorter and fewer, longer scenes. **Create N Scenes** adds the ticked ones to the Scenes panel (one
   undo step). Everything is worked out on your computer. The analysis is a background job (in **Jobs**, with
   progress and the time left; it reads the proxy when there is one): **Run in Background** closes the dialog, and
   the review opens when it finishes. Choosing Suggest Scenes… again later reuses the analysis while the shots are
   unchanged.
7. In the Source monitor, **↑ / ↓** jump between shot boundaries.
8. Opening a shot or a scene (double-click, Enter or **Load in Source**, in the Project, Scenes or Sequences panel)
   zooms the Source scrub bar to just its In to Out, so you can scrub through it. The **Scene** / **Full file** button
   next to the timecodes (or **\\** with the Source monitor active) switches to the whole file and back; the playhead
   and In/Out stay where they are, and the timecodes stay source timecode. **Play** plays the shot or scene and stops
   on its last frame (Play again starts it over); switch to **Full file** to play on past it. Stepping to another shot
   or jumping outside the range switches to the full file. Opening a whole file always shows its full length.

## 4. Import subtitles

Skip this step for anything that already has sidecar subtitles.

- Select the media, then **File › Import Subtitles…**, right-click › **Import Subtitles…**, or **Transcript ›
  Import › Import subtitles… (.srt / .vtt)**.
- Embedded text subtitles: right-click › **Embedded Subtitles › #n …**, or **Transcript › Import › Embedded…**.
- Malformed lines are reported as warnings. A file with no cues is rejected with a message.

### Reading image subtitles (OCR)

Blu-ray and DVD rips usually carry subtitles as pictures (PGS, VobSub, DVB, XSUB), which cannot be imported as text.
ReCut reads them with its built-in OCR engine (Tesseract) and adds the result as an ordinary subtitle track.

1. Select the media. Open **Transcript › Import › Embedded…** (or right-click › **Embedded Subtitles**): picture
   streams are listed as "#3 eng (PGS) — **Read with OCR…**". **Transcript › Import › Transcribe… › Read bitmap
   subtitles (OCR)…** opens the first one.
2. The dialog shows the stream and a **Language** choice. ReCut picks the stream's language when it is installed,
   otherwise the language you used last. If the stream's language is not installed yet, click **Install English
   (4.1 MB)** (or the language shown); **Manage languages…** opens the full list. Each language is downloaded once,
   only when you click Install; after that OCR works offline. **File › OCR Languages…** also manages them, including
   **Install from file…** for computers without internet access.
3. Click **Start**. The work runs in the **Jobs** list (cancel it there). A film takes from a few seconds to about a
   minute, depending on the number of lines and the computer.
4. When it finishes, a toast says how many lines were read, and the media gets a track named "English (OCR #3)".
   It shows in the Media Inspector and in Transcript search like any other track.

Reading the same stream again replaces that track (undo restores the previous one) and is instant: results are
cached. OCR is not perfect: italics, coloured text, signs drawn into the picture and unusual fonts can come out
wrong, so check the lines you rely on. Teletext and ARIB captions are not supported.

### Transcribing speech (Whisper)

Sources without subtitles can get a transcript from their audio. ReCut has a speech recognition engine built in
(whisper.cpp) and turns speech into an ordinary subtitle track that Transcript search, jump-to-source and series
search use. It runs on your computer: **nothing is uploaded, and transcribing never uses the network.**

1. Install a model once: **File › Transcription Models…** (also in **Preferences › Transcription models › Manage…**).
   Each model shows its size; click **Install**. A download can be cancelled, and a stopped download resumes where
   it stopped (**Resume**). **Install from file…** installs a `ggml-<model>.bin` you downloaded elsewhere (for
   computers without internet access); ReCut checks every model against a fixed checksum before installing or using
   it. The footer shows how much disk space the models use; **Remove** deletes one, **Open folder** shows where they
   are (`whisper/models` in ReCut's user-data folder, so updates keep them).
   Models come from Hugging Face (huggingface.co, which hands the file to one of its storage hosts under hf.co); a
   firewall or filter that blocks either domain stops the download. A download that receives nothing for 60 seconds
   stops with "the download stalled"; **Resume** continues it. When a download fails, the message names the host or
   the HTTP error; if your network cannot reach Hugging Face, download the `ggml-<model>.bin` file elsewhere and use
   **Install from file…**.

   | Model | Size | |
   |---|---|---|
   | Tiny | 78 MB | fastest, least accurate |
   | Base / Base (English) | 148 MB | fast; fine for searching clear dialogue |
   | Small / Small (English) | 488 MB | balanced (a good first choice) |
   | Medium | 1.5 GB | more accurate, slow on a CPU |
   | Large v3 Turbo | 1.6 GB | most accurate; needs the most memory |

   The "(English)" models only transcribe English, a little more accurately; the others know about 100 languages.
2. Select one or more media and open **Transcript › Import › Transcribe… › Local Whisper…**, or right-click the media
   in the Project panel › **Transcribe with Whisper…**.
3. In **Transcribe with Whisper**, tick the media to transcribe (others with audio can be added; a filter helps in
   long projects) and, when a media has several audio streams, choose the stream. Choose the **Model** (installed
   ones; **Manage models…** opens the model list) and the **Language** spoken: the stream's language tag is used
   when it has one, otherwise **Auto-detect** (which listens to the start of the audio). **Translate the speech to
   English** is off by default; a translated transcript is less exact, because filler words are dropped. **Keep other languages as spoken** (off by default, slower) is for films that switch language: the
   audio is checked in stretches of about 10 seconds and each stretch is transcribed in the language spoken in it,
   so a German scene in an English film stays German (each line remembers its language). Off, everything is read as
   the chosen language, which translates other languages into it. A file
   transcribed before with the same model and settings reuses that transcript at once; tick **Transcribe again (ignore
   the saved result)** to make a new one, for example if it came out wrong.
4. Click **Transcribe**. Each media becomes one job in the **Jobs** list with its progress; cancel it there. Long
   films are processed in parts of up to 30 minutes, cut at quiet moments.
5. When a job finishes, a toast says how many lines were transcribed and the media gets a track named, for example,
   "English (Whisper Small)" ("French (Whisper Small, #2)" when the media has more than one audio stream, "English
   (Whisper Small, translated)" for a translation).

A Whisper transcript is split into short lines of a few words, each word with its own timing: the Source and
Program monitors show the line being spoken and highlight each word as it is said.

On the timeline, a transcribed clip's words show in a **transcript lane** under its audio track: **T1** under A1,
**T2** under A2. The lane reads the transcript from the media, so transcribing (or re-transcribing) a clip that is
already in the timeline shows at once. The Program monitor shows the transcript of the clip whose picture is on
screen: the top visible video clip, or the next one down when that clip has no transcript (a cutaway over dialogue
keeps the dialogue's words) or its audio is muted. The **Subtitles** row at the top of the timeline shows that same
on-screen transcript (maroon), switching between clips as the edit cuts, next to any imported subtitle files (purple).

Transcribing the same stream again (for example with a bigger model) replaces that track in one undo step; repeating
the same settings is instant, because results are cached. Whisper is good but not perfect: names, songs, shouting,
overlapping voices and quiet lines can be misheard or missed, and it does not say who is speaking. See
[LIMITATIONS](LIMITATIONS.md) for speed.

## 5. Search dialogue across the franchise

1. Open the **Transcript** panel (Shift+6) › **Search**. Type a phrase, e.g. `doctor`.
2. Pick a scope: **Entire project**, **Series: …**, **Season: …**, **Franchise: …**, **Collection: …**,
   **Source: …** or **Timeline: …**. Turn on **Regular expression** or **Whole word** if you need them.
3. Use ↑/↓ to choose a result. **Enter** (or a click) loads it in the Source monitor with In/Out set to that line.
   **Ctrl+Enter** inserts it at the playhead. You can also drag a result onto the timeline.
4. With a **Timeline** scope, results show which lines are already in the cut. Click the badge to jump there.
5. The **Transcript** tab shows the full transcript of one source. Select a span, then **Mark In/Out** or **Insert**.

## 6. Build the scene library

Scenes in the library are reusable, tagged source ranges.

- From the Source monitor: mark I/O, then **Make Subclip → Library**.
- From detected shots: select shots in the Project panel › **Make Scene from Shots…**, the Scenes panel's **Import as
  records** banner (one scene per shot), or right-click a shot › **Add to Scene Library**.
- From the timeline: right-click a clip › **Add to Scene Library**.
- In the **Scenes** panel (Shift+7), you can also use **From Source In/Out** or **From clip**. Edit name, characters,
  location, arc, tags, rating, colour and notes. Filter, sort (Name, Rating, Created, Duration, Source), group
  (Character, Location, Arc, Movie / episode) and switch between grid and list views. Double-click or Enter loads a
  scene in Source. Drag it to the timeline to use it.
- To combine scenes, select scenes from the same video (Shift-click a range) › right-click › **Merge N Scenes**. The
  result runs from the first start to the last end and keeps the first scene's name; characters, tags and notes are
  combined. Sequences and timeline clips that used the merged scenes follow. One undo step.

### Sequences: groups of scenes

A **sequence** groups scenes into a larger part of the story, such as an act, a storyline or a set piece (shots make
scenes, scenes make sequences, and you edit on timelines).

- In the **Scenes** panel, select scenes, right-click › **Make Sequence…** and name it. The scenes keep the order the
  list shows. **Add to Sequence** adds the selected scenes to the end of an existing one.
- The **Sequences** panel (next to Scenes) lists each sequence with its number of scenes and total length.
  Double-click a sequence to show its scenes; reorder them with the arrows, remove one with ×, or select scenes in the
  Scenes panel and right-click the sequence › **Add Selected Scenes**. Rename (F2), set its colour, or delete it
  (the scenes stay in the library).
- To use a sequence: right-click › **Insert at Playhead** / **Overwrite at Playhead** puts its scenes on the timeline
  back to back, in order; drag it to the timeline; or choose **New Timeline from Sequence**, which makes a timeline
  named after it (with the active timeline's frame rate and size) holding its scenes from the start. Each is one undo
  step.

## 7. Assemble with three-point edits

1. Double-click a media row (or press Enter) to load it in the **Source** monitor. Play with Space or J/K/L, step
   with ←/→, and mark **I** / **O**.
2. Place the playhead in the Timeline, or set timeline In/Out.
3. Press **,** (Insert, which pushes later clips right) or **.** (Overwrite).
   - The edit goes to the **timeline In** if it is set, otherwise to the playhead.
   - With timeline In + Out and only a source In, the timeline range sets the duration.
   - With only a timeline Out, the edit is back-timed to end there.
   - With all four points set, the source range wins at the timeline In.
4. The first clip into an empty timeline asks **Change timeline to match clip?** Choosing **Change** adopts the
   clip's frame size and rate. Do this before you build: once a timeline has clips its frame rate is fixed
   (positions are frames), so neither the Inspector nor **Timeline Settings…** can change it.
5. The source-patch buttons (**V1**, **A1**, ...) in the track headers choose the target tracks. Un-patch video for an audio-only edit
   (and the reverse).
6. Other ways to add clips: drag from Project, Source (the grip button), Scenes or Transcript. A drag goes to the
   track you drop it on, and its linked half to the track with the same number (drop on **V2** and the audio goes to
   **A2**; a missing track is added). You can also use **Insert at Playhead** / **Overwrite at Playhead** in the
   Project context menu.
7. **Match Frame** (F) opens the source of the clip under the playhead. Double-clicking a timeline clip opens it in
   Source with its range marked.

## 8. Trim

- Drag clip edges with the **Selection** tool (V) to trim. Linked audio follows, and Alt+click selects one side only.
- **Ripple Edit** (B) moves later clips. **Rolling Edit** (N) moves a cut. **Slip** (Y) changes the source range
  under a clip. **Slide** (U) moves a clip between its neighbours. **Razor** (C) cuts (Shift cuts all tracks).
  **Track Select** (A) selects everything after a point. **Hand** (H) pans.
- **Q** / **W** ripple-trim the previous or next edit to the playhead. **Ctrl+K** adds an edit at the playhead.
- A ripple (ripple trim, ripple delete, Extract) never pushes clips before frame 0: a track whose clips
  would land there is left as it is. A dragged edge stops at the end of the clip's media and never moves against
  the drag (a clip that already runs past its media end cannot grow, and is not pulled back either).
- **;** Lift and **'** Extract remove the In→Out range. **Shift+Delete** ripple-deletes the selection.
- Nudge with **Alt+←/→** (add Shift for 5 frames). Hold Ctrl while dragging for an insert-move. Snapping (S) catches
  edges, markers and the playhead. Hold Alt to bypass it.
- A **sync badge** on a clip means it has drifted from its linked partner by N frames.
- **Speed / Duration…** (Ctrl+R) or the Inspector's Speed field changes speed (both accept 1 %–10 000 %). Turn on
  **Ripple following clips** to move later clips.

## 9. Transitions

- **Ctrl+D** adds a Cross Dissolve and **Ctrl+Shift+D** an Audio Crossfade, at the selected cut or the nearest edit
  point. The length comes from **Preferences › Default transition** (24 frames).
- Or right-click a cut › **Add Transition › Cross Dissolve / Dip to Black / Audio Crossfade**.
- Transitions are centred on the cut. A Cross Dissolve or Audio Crossfade uses media beyond the clip edges
  (handles); if there is not enough media, the export shortens it. An odd length plays one frame shorter. A Dip to
  Black needs no handles: each clip fades to or from black over its own half of the transition. Drag a transition's
  edge to change its length, or edit it in the Inspector.

### Keyframes: Ken Burns moves, ducking, fades that are not straight

A clip's **Position**, **Scale** and **Opacity** (Inspector › Video) and its **Level** (Inspector › Audio) can change
over time.

1. Put the playhead where the move starts and click the **diamond** at the end of the row. This adds a keyframe
   holding the current value; the property is now animated.
2. Move the playhead and change the value: the field edits the keyframe at the playhead, or adds one there. A filled
   diamond means there is a keyframe at the playhead; click it to remove that keyframe.
3. The row under an animated property shows the keyframe count, **previous / next keyframe** (moves the playhead),
   how the value moves from the keyframe at (or before) the playhead to the next one (**Linear**, or **Ease**:
   slow at both ends), and **×**, which removes all of the property's keyframes and keeps the value at the
   playhead.

Every keyframe edit is one undo step. Keyframes show as small diamonds along the bottom of the clip on the timeline.
Position keys X and Y together. Rotation, crop, gain and the fades are not animated (they keep their single value),
and the clip's fades and transitions are applied on top of keyframed opacity and level.

Keyframes belong to the clip: moving it moves them. Trimming the start keeps each keyframe on the same moment of the
source, and a keyframe left outside the clip still shapes the move (trim back out and it reappears). Razor gives
both halves every keyframe, so the move does not change across the cut. Slip keeps them where they are in the clip.
They count timeline frames, so a speed change does not stretch them. Before the first keyframe the value is the
first keyframe's, after the last it is the last one's.

## 10. Tags and what-if experiments

1. Tag clips: right-click › **Tag…**, or Inspector › **Story tags** (Characters, Plotlines, Locations, Tags). Tags
   propagate to linked audio, and character chips show on the clips.
2. Open **Storyline** (next to Timeline). In **SHOW ONLY**, tick characters or plotlines:
   - **Highlight** dims clips that do not match.
   - **Solo** shows only matching clips.
3. **What if**:
   - **Disable matching** previews the cut without a character.
   - **Disable clips NOT matching** previews a character-only cut.
   - **Enable all** restores.
   - **Runtime if removed** shows an estimate.

   Each is one undo step. Disabled clips export as black or silence until you remove them.
   - **Remove disabled** (also **Timeline › Remove Disabled Clips…** and the clip right-click menu) ripple-deletes
     every disabled clip and closes the gaps, after asking with the count. One undo step. Clips on locked tracks are
     left alone.
   - **Duplicate as cut** (**Timeline › Duplicate as Cut Without Disabled Clips…**) keeps the experiment and makes a
     new version of the timeline with the disabled clips removed and the gaps closed.
4. **Story blocks:** drag on the Storyline strip, or use **Block from In/Out** / **Block from Selection**, to label
   acts and arcs. Right-click a block to rename it, set In/Out to it or change its colour. The block table lists
   them with durations and notes.

## 11. Alternate cuts and comparing them

1. Before a risky change, create a new version with **Duplicate timeline** (Inspector › Timeline) or Compare ›
   **Duplicate A as new cut…** (add a version label like `v2`). For a restorable checkpoint inside the same
   timeline, use **Take snapshot…**.
2. Switch to the **Compare** workspace (Alt+Shift+4). Choose **Timeline A** and **Timeline B** (a snapshot can be B).
   **Sync** locks both players to one clock, **Offset** shifts B, and **Swap A and B** swaps them. The view mode is
   side by side, A only or B only, and pressing Alt alone toggles A/B.
3. The **Structure** list shows every clip as **same**, **moved** (with the frame delta), **trimmed** (head/tail
   deltas), **only in A** or **only in B**. Click an entry to jump there.
4. To restore a snapshot, use the restore button next to it (Compare › Alternate cuts, or Inspector › Timeline).

### Acts and reels: nested timelines and compound clips

A timeline can be used as a clip in another timeline (a **nested timeline**). Build each act, episode or reel as its
own timeline and drop it into as many cuts as you like: an edit made inside it shows everywhere it is nested.

- **Make Compound Clip** (Clip menu, or right-click a clip): the selected clips, and the clips linked to them, move
  into a new timeline ("Nested Timeline 01", next to the current one in the Project panel) at the same relative
  positions and track numbers, with the transitions between them. One linked nested picture + sound pair takes their
  place. Subtitle cues attached to those clips stay where they were, attached to the nested clip. It is one undo step.
- **Nest a whole timeline:** drag it from the Project panel onto the timeline (overwrite; hold Ctrl to insert), or
  right-click it › **Nest in Active Timeline** (at the playhead). A timeline that has picture and sound becomes a
  linked pair. A timeline cannot contain itself, directly or through another nested timeline, and nesting is limited
  to 8 levels and to 1,000 tracks or 50,000 clips once flattened (every inner track of every nested clip becomes a
  track of the cut it plays in, so nesting on several tracks at every level multiplies them); ReCut refuses those
  with a message. A season of 20 episodes, each nesting a few scenes, stays far below that.
- **Open in Timeline:** double-click the nested clip (or Clip menu, right-click, or the Inspector's button). Its
  timeline becomes the active one, with the playhead on the frame you were looking at.
- **Break Apart Compound Clip** (Clip menu or right-click) puts the inner clips back on this timeline, over the range
  the nested clip plays, with the nested clip's position, scale, opacity and audio levels folded into them. It goes
  one level deep (nested clips inside stay nested), keeps the inner timeline in the project, and needs both
  timelines at the same frame rate.
- A nested clip is edited like any clip: move, trim, razor, transitions at its edges, transform, crop, opacity, gain,
  level, fades, mute, tags. Its **speed is always 100 %**. It shows a **NEST** badge and a striped body instead of
  thumbnails and a waveform. A nested clip on a video track shows the inner timeline's picture (its video tracks); one
  on an audio track plays its sound (its audio tracks, with their volume, mute and solo).
- **Keyframes** work inside nested timelines and on the nested clip itself. Keyframes on inner clips play where
  they are on the inner timeline. Keyframes on the nested clip (position, scale, opacity, level, added in the Inspector
  as on any clip) animate the whole inner picture or sound on top of them, frame for frame in the Program monitor and
  the export. Like the nested clip's other settings, its keyframes count frames of the outer timeline.
- **Frame rate and size:** the inner timeline plays in real time at the outer timeline's frame rate (a 25 fps reel in
  a 23.976 fps cut keeps its duration), and a different frame size is fitted like a media file.
- **When the inner timeline changes length,** nested clips keep their own length. If the inner timeline gets shorter,
  the part of the nested clip past its new end is black and silent (the Inspector says so): trim the nested clip. If
  it gets longer, trim the nested clip out to show more; trims stop at the inner timeline's end.
- **Match Frame** (F) on a nested clip goes through to the media that plays inside it at the playhead, and the
  Program monitor's SRC timecode shows that media's timecode. Transcript search in a timeline finds lines spoken inside
  its nested clips ("on timeline", on the nested clip). Compare lists a nested clip as one clip.
- **Export** renders the nested content directly into the cut (no intermediate file), exactly as the Program monitor
  shows it. A nested clip's sound belongs to the outer track it is on (for one file per audio track and for MKV audio
  tracks). Chapters, subtitle tracks and burned-in subtitles come from the exported timeline only: markers and subtitle
  tracks inside nested timelines are not exported. Put chapter markers and subtitle tracks on the outer timeline.
- Deleting a timeline that is nested elsewhere asks first; its nested clips then play nothing, and the Export
  dialog's Checks warn about them. Collect Project copies the media used inside nested timelines.

## 12. Continuity notes

- **Continuity** panel › **Add note at playhead**, or right-click the timeline › **Add Continuity Note Here…**. Give
  it an issue name, a category (wardrobe, prop, dialogue, music, lighting, source, other) and a note. Tick **Link to
  selected clip** to pin it to the clip so it moves with it.
- Space marks a note resolved or open. The scope can be **All timelines**. **Copy as text** copies open issues with
  timecodes for a review document.
- Where an edit came from: the Inspector's **Original source timecode** block (at the playhead or at the clip start;
  click to copy). Click the Program timecode to switch between **SEQ** and **SRC** (source file and timecode).
  Preferences › **Show source timecode on clips** prints source ranges on the clips.

## 13. Subtitles in the cut

- With **Carry subtitles into timeline** on (default), inserted clips bring their cues with them. The cues stay
  attached through moves, trims, ripples, razors and speed changes.
- The **Subtitles** panel (Shift+8) has per-timeline tracks: **Add track**, **Add cue at playhead**, inline text and
  timing edits, **Split at playhead**, **Merge with next**, ±1-frame nudges (Shift for ±10), and **Clean up** for cues
  whose clips were removed. **Export › Export SRT… / Export VTT…** exports a track. **Import to track…** brings in an
  external file.
- SRT/VTT export refuses a file the project reads from (media, proxies, imported subtitle files, including files
  imported to a track or read by the Transcript) and writes through a temp file, so a failed export never leaves a
  truncated file.
- The Program monitor's **Subtitles** option toggles on-screen display.
- **A subtitle file as the transcript.** A good subtitle file (written by a person, foreign lines already
  translated) can be a video's transcript instead of Whisper's: select the video, Media Inspector › Subtitle tracks ›
  **Transcript**, and pick the track (or right-click a transcript line › **Transcript Source**). The T lanes, the
  on-screen transcript, Transcript search and shot naming then use it, without its formatting tags. A subtitle file
  has no timing for each word, so word highlighting is estimated. The Inspector warns when the file runs past the
  end of the video: it is probably for another cut or frame rate.
- **Editing lines by hand.** Double-click a line on the timeline (a transcript line in a **T** lane or the Subtitles
  row, or a cue on a subtitle track), or right-click it › **Edit…**, or use the pencil on a cue in the Subtitles
  panel. Change the text, its **Start** and **End** (timeline timecode), **Split at playhead**, **Merge with next** or
  **Delete**. Each edit is one undo step.
  - A **transcript** line is part of the media's transcript: the fix shows wherever that part of the media is used,
    in every timeline, and the line keeps following its audio when you move, trim or unlink the clip. Timing stays
    within the clip. Word highlighting follows the edit (same number of words: each keeps its timing; otherwise the
    line's time is shared out across the new words). Transcribing that media again asks before replacing your edits.
  - A **subtitle-track** cue added at the playhead over a clip is attached to that clip and moves with it;
    right-click › **Unpin from Clip** keeps it where it is on the timeline instead.
- **Where subtitles sit:** select nothing so the Inspector shows the timeline, then **Subtitles › Position**: drag
  the slider, or use **Top** / **Bottom** (Bottom is the default). Each timeline has its own position. The Program
  and Source monitors show it and burn-in export uses it, so the exported text sits where you saw it.

## 14. Proxies and relinking

- Proxies are controlled with **Use proxies** (Project toolbar; **Playback proxies** in Jobs › Proxies, **Use proxies
  for playback** in Preferences). **Jobs › Proxies** lists every file with Generate / Cancel / Regenerate / Delete /
  Reveal and a **Size** (540p / 720p / 1080p) for new proxies. The Program monitor shows a **Proxy** chip when it
  plays one. Its **Needs proxy: N › Generate proxies** chip fixes undecodable clips under the playhead.
- Proxies affect only the preview. Export always reads the originals.
- **Moved your media?** Open the project, and offline files are listed with a banner. Click **Relink…** › **Search
  folder…** (matches by name + size) › **Apply N matches**, or **Locate…** per file. **Check files** re-verifies.
- If a relinked file is shorter than before, clips that now run past its end are trimmed to it and clips that start
  after its end are removed, in every timeline (one undo step, with a warning that gives the counts).
- Thumbnails, waveforms, proxies, detected scenes and OCR results follow the file, not its folder: they are cached by
  the file's content (its size and a sample of its bytes), so a moved, renamed or copied file reuses them after Relink
  instead of building them again.

### Collect Project

**File › Collect Project…** copies the project and the media it uses into one new folder, to archive a finished edit,
move it to another drive or hand it to someone else.

1. **Choose…** a destination folder. ReCut creates a folder named after the project inside it; that folder must not
   exist yet, or be empty.
2. Pick **Media used in timelines only** (every file a clip or a timeline snapshot uses) or **All project media**.
   Turn on **Include subtitle files** to copy the subtitle files the project imported (also those only a snapshot
   still names), and **Include proxies** to copy ready proxies, including the preview audio of channel selections
   (an extracted centre channel, a downmix), so the copy previews without rebuilding them on another computer.
   Media used only inside a nested timeline or compound clip count as used. Whisper and OCR tracks, keyframes and
   nested timelines are part of the project file and need no copying.
3. Check the summary: the folder it creates, the total size and the free space on the destination. Media that are
   offline are listed and skipped. **Collect** stays disabled when the folder is not empty or the space is short.
4. **Collect** runs as a job: the dialog (and **Jobs**) shows the bytes copied, and **Cancel collect** stops it.
   Close the dialog with **Hide** to keep working while it copies.

The result looks like this:

```
Saga Fan Cut/
  Saga Fan Cut.recut
  Media/        title_t00.mkv, Disc 1/title_t01.mkv, Disc 2/title_t01.mkv, …
  Subtitles/    the subtitle files (option)
  Proxies/      the proxies and channel-selection preview audio (option)
```

- Each file keeps its own name. Files with the same name from different folders go into subfolders named after the
  folders that tell them apart (`Disc 1/title_t01.mkv`, `Disc 2/title_t01.mkv`), so nothing is overwritten.
- Every copy is checked against its original (size and a fingerprint of its start, middle and end) before the
  project file is written. The collected project's paths point at the copies; media that were not copied keep their
  original paths. Paths stay absolute, so after moving the collected folder itself use **Relink › Search folder…**.
- Your open project and the original files are not changed. **Open collected project** (when it finishes) opens
  the copy.
- If the collect fails (a full disk, a FAT32 drive that cannot hold files of 4 GB or more, or an unreadable file) or
  you cancel it, the folder keeps what was copied, has no project file, and holds `COLLECT-INCOMPLETE.txt` saying why.
  Delete the folder and collect again.
- The copied media keep their thumbnails, waveforms and proxies on this computer: the cache recognises them.

## 15. Export

1. **File › Export…** (Ctrl+M).
2. Pick a **Preset**: 1080p High Quality, 1080p Smaller File, 4K High Quality, 720p Preview, 1080p 5.1 Surround,
   ProRes 422 HQ (MOV), DNxHR HQ (MOV), WAV 24-bit (audio only), WAV per audio track, or Match Timeline.
3. Choose the **Format** (see **Formats** below; MP4 unless you change it), then set the **File name** and **Folder**
   (Browse…). The file name's extension follows the format. The folder must be a full path (`/home/me/Videos`,
   `C:\Videos`). Optionally adjust Video (frame size, frame rate, and the codec settings of the format), Audio
   (codec or bit depth, Stereo or **5.1 Surround** when a source has 6+ channels, sample rate; AC-3 offers 32, 44.1
   and 48 kHz only) and **Range** (Entire timeline or In to Out).
4. **Subtitles:** **Include transcripts as subtitles** (off by default) adds the on-screen transcript, what the
   Subtitles row and Program monitor show, as a subtitle track named "Transcript". **Burn in** renders the subtitles
   into the picture, on exactly the frames where the Program monitor shows them. With transcripts included,
   **Highlight the spoken word** (it follows the timeline's highlighter until you change it) burns in the word being
   spoken in yellow, as the monitors show it; the sidecar and MKV subtitle tracks stay plain text. **Sidecar** writes a `.srt` next to the exported file. Burn-in is off for the audio-only formats (there is
   no picture); the sidecar still works. An **MKV** can also carry the subtitle tracks as soft subtitles that viewers
   switch on and off (see **Subtitle tracks (MKV)** below).
5. The **Checks** list blocks the export with a reason when something is wrong (an empty timeline, offline or missing
   media, an invalid file name, folder or size). It also warns, without blocking, about what would only show when
   the result is watched (see **Pre-export warnings** below). **Show FFmpeg command** previews the exact command.
6. Click **Export**. If the file (or its `.srt`) already exists, ReCut asks **Replace it?** first. Progress shows in
   the dialog and in Jobs. When it finishes, use **Reveal in Folder** or **Export another**.

**Formats.**

- **MP4** (the default): H.264 or H.265 with AAC or AC-3, for watching and sharing. Settings saved by an earlier
  version open as MP4.
- **MKV**: the same H.264 or H.265 picture, packaged the way fan edits are usually released: more than one audio
  track (for example 5.1 plus a stereo downmix, or a commentary), soft subtitle tracks and chapters, each track with
  its language and title. Audio tracks can be AAC, AC-3, FLAC or PCM. Without any change to **Tracks**, an MKV has
  the one mixed audio track an MP4 has.
- **MOV**: an intermediate for grading or finishing in another editor. **Codec** is Apple ProRes or Avid DNxHR, and
  **Profile** picks the quality: ProRes 422 Proxy, 422 LT, 422, 422 HQ or 4444; DNxHR LB, SQ, HQ, HQX (10-bit) or
  444 (10-bit). Every frame is a key frame, so the file is large but quick to edit: about 160 GB for two hours of
  1080p in ProRes 422 HQ. Audio is uncompressed PCM, 24-bit or 16-bit. DNxHR needs a frame of at least 256×120.
- **WAV** or **FLAC**: sound only, uncompressed (WAV) or lossless (FLAC), 24-bit or 16-bit, at the sample rate you
  choose. **Files** is **One mixed file** (the soundtrack, as in a video export) or **One per track**.

**One file per audio track** writes a file for each audio track the mix plays, for a mixer or a sound editor:
`<name> - A1 Dialogue.wav`, `<name> - A2 Music.wav`, and so on (`<name> - A3.wav` when a track keeps its default
name). The dialog lists the files before you export. Every file covers the whole range, so they are all the same
length and line up sample for sample when placed at the same start. Each file has the track as the mix has it: clip
gain, level and fades, and the track's volume. Mute and solo decide which tracks get a file: a muted track gets
none, and when a track is soloed only the soloed tracks get one. A track with no enabled clip in the range gets none
either; the Checks list says which tracks are left out and why. There is no master level to apply (the Program
monitor's volume only changes what you hear), so the files add up to the mixed export.

**Audio tracks (MKV).** With Format **MKV**, the Audio section lists the file's audio tracks. Each one is a mix of
the timeline audio tracks ticked under **Sources** (**All tracks** is the whole mix, as in an MP4), in its own
**Format**: Stereo, 5.1 or Mono, and AAC, AC-3 (Dolby Digital), FLAC or PCM, with a bitrate for AAC and AC-3. Give it
a **title** (shown by players, for example "Commentary") and a **language** as a three-letter ISO 639-2 code (`eng`,
`fre`, `ger`, `spa`, `jpn`, ...; empty is "undetermined"). The first track is the **Default** one players start
with; use the arrows to reorder, **Add track** for another one and the bin to remove one. **Tracks** has three
presets:

- **Main mix only**: one track of everything, with the codec and channels of the MP4 settings (the default).
- **5.1 + stereo downmix**: the whole mix as AC-3 5.1 (640 kbps) and as AAC stereo (256 kbps).
- **Main + commentary (last audio track)**: the last audio track with clips (A3 in a three-track timeline with a
  commentary on A3) alone as a stereo "Commentary" track, and every other track as the "Main" track.

Every audio track has exactly the length of the range and lines up sample for sample with the others (AAC and AC-3
round the end up to a whole codec frame, as in any file). Mute and solo still apply: a muted track is in no audio
track, and when a track is soloed only the soloed tracks are mixed. The 5.1 tracks place stereo sources in front
left and right; a stereo or mono track of a 5.1 source is FFmpeg's standard downmix. The sample rate is the same
for every track.

**Subtitle tracks (MKV).** With Format **MKV** and subtitle tracks in the timeline, the Subtitles section lists them:
tick a track to put it in the file as a soft subtitle stream (SubRip text), with its **title** (the track's name
unless you change it) and **language** (from the track unless you set one). **Default** asks players to show it
from the start (only one track should be Default); **Forced** marks a track for lines in another language that are
shown even when subtitles are off. A hidden track can be included too. The cue times are the ones the sidecar uses,
measured from the start of the range; a track with no cue in the range is left out. Burn-in and the sidecar still
work alongside.

**Checks for the formats.** The Checks list also says when a MOV export will be very large (over 100 GB, for example
two hours of ProRes 4444), when a WAV will pass 4 GB (it is then written as RF64, which some older programs cannot
open), and when an audio-only export has no enabled audio clip in the range (the export is blocked). Frame-rate, VFR
and sync warnings are about the picture, so they are left out for the audio-only formats. For an MKV it blocks an
audio track with no source track ticked, a language that is not a three-letter code and an AC-3 bitrate FFmpeg
cannot encode (above 640 kbps, or below 64 kbps in 5.1), and warns about an audio track that will be silent (its
sources are muted, not soloed or have no clips in the range), subtitle tracks that are gone or have no cues in the
range, and more than one Default subtitle track. AC-3 in any track limits the sample rate to 32, 44.1 or 48 kHz.

The exported video has exactly the frame count of the exported range, and each frame is the one the Program monitor showed.
An In/Out range that starts or ends inside a transition renders those frames exactly as the full export does.
Anamorphic (non-square pixel) sources are un-squeezed, so they fill the frame as they do in the preview.
If you pick a **Frame rate** other than the timeline's (for example 30 fps for a 23.976 timeline), the video is
converted when it is written: frames are repeated or dropped, while the duration and audio sync stay the same. The
dialog shows the resulting frame count; **Use <timeline rate>** switches back.

**Pre-export warnings.** The Checks list looks at the clips the export renders (enabled clips on tracks that are not
muted, inside the chosen range) and warns about:

- **Source frame rate differs from the timeline**: video media at another frame rate, for example 25 fps footage
  in a 23.976 timeline. Its frames are repeated or dropped to fit, so motion may stutter. Stills, audio and VFR
  media are not compared.
- **Variable frame rate (VFR) media in the timeline**: typically phone or screen recordings. Converting such a
  file to a constant frame rate before editing avoids uneven motion and sync problems.
- **Linked clips out of sync**: a linked video and audio clip that were moved or slipped apart, with the offset
  the timeline's red **+N / −N** badge shows.
- **Transitions dropped (hard cut)** and **Transitions shortened**: a transition is centered on its cut, so it
  needs half its length of source media past the end of the outgoing clip and before the start of the incoming one.
  When the media runs out, the export renders a shorter transition, or a hard cut, and the warning gives the set
  and the rendered length (for example `24 → 10 frames`) and the reason. These are the same numbers the export
  uses.
- **Clips run past the end of their media**: the last frame is held and the sound is silent for the rest of the
  clip.

Each warning names the media or clips (the first three, then "and N more"). **Show** closes the dialog, selects
them (or the transition) on the timeline and moves the playhead to the first one. Warnings never block the export.

**Warnings after the export (damaged or short source files).** A source file can be damaged in a way the Checks list
cannot see: a download that stopped halfway, a file cut short while copying, or bad data in the middle. Such a file
often still reports its full length, and FFmpeg finishes the export without an error, filling the missing part with
the last frame and silence. So after rendering, ReCut reads what FFmpeg reported and checks where each source file's
data really ends, and the finished export shows a warning (in the dialog's **Warnings** list and as a toast), for
example:

- `Export finished, but "Holiday.mp4" ends early: its data stops at about 4.97 s, but the export reads it up to
  9.00 s, so that part of the output is frozen and silent. ...`: the file is shorter than the project thinks. The
  exported file is complete, but from that point on the clip shows its last frame and is silent.
- `Export finished, but FFmpeg reported a problem reading "Holiday.mp4": <FFmpeg's message> ...`: FFmpeg found
  damaged data (a decode error, a corrupt packet). Part of the clip may be silent, frozen or show broken pictures.

The exported file is kept either way. Check the source in a player around that point. If it is damaged, get a good
copy: put it in place of the damaged file (same name and folder), or move the damaged file away so the project lists
it as offline and use **Relink…** to point it at the good copy. Then export again. When FFmpeg's message cannot be
tied to one file, the warning lists the files it could come from. Harmless FFmpeg notes (a guessed channel layout, a
deprecated pixel format, decoder notes after a seek) are not shown, and at most five such warnings are listed, then
a count.

**Chapters:** markers of kind **Chapter** (marker dialog or Markers panel) become the chapters of an MP4, MKV, MOV or FLAC file (WAV has none), with their
names. Only chapter markers inside the exported range count; times are measured from the start of the range. A chapter
marker before the In point that is still current at In becomes the first chapter, starting at the beginning of the
file. If no chapter marker is at or before the start of the range (for example, you marked only the act breaks), the
file gets an extra first chapter with no name, from the start to your first chapter marker, so every break you
marked is kept. Each chapter runs to the next one, the last to the end of the file. Ordinary markers and continuity
notes are not exported. A trailing backslash in a chapter name is dropped (FFmpeg cannot store it).
Nothing else is copied from your source files: no title, comment, artist or other tags, no chapters, no stream names
or languages. The only stream names and languages in a file are the ones you give the audio and subtitle tracks of
an MKV.

Export never writes over a file the project reads from: media, proxies, and subtitle files (imported to media or to
a timeline track, or read by the Transcript). Such a name is refused, also when it differs only in letter case or is
a link to the same file. ReCut renders into `<name>.recut-part-<random>.mp4` (`.mkv`, `.mov`, `.wav`, ...) next to the output
and renames it at the end; a per-track export renders every file before renaming any. If that final rename fails, the
finished render is kept as `<name>.recut-unsaved-<time>.mp4` and the error says so, so you do not have to render
again.

## Saving

- **Ctrl+S** saves a `.recut` project. It is JSON that references your media by path and never copies it.
- Autosave runs in the background. After a crash, ReCut offers **Recover** on the next launch. If the autosave
  had to be repaired, the prompt says so: check the recovered edit before saving over the project.
- Opening a project repairs damaged data (invalid frame rates become 23.976, out-of-range values are dropped or
  pulled in, overlapping clips are shortened at their start or moved to a new track) and shows a warning listing the
  repairs. The file as it was is kept as `<file>.pre-repair-<time>`. A file too damaged to repair (not JSON, or its
  media or timelines list unreadable) opens from its `.bak`, and the damaged file is kept as `<file>.corrupt-<time>`.
  A file saved by a newer ReCut is refused, never replaced by the `.bak`.
- Opening or creating a project closes open dialogs (Export, Relink, ...) that belonged to the previous one.
- **Quit** (Ctrl+Q) asks to save unsaved changes.
- Projects saved by any earlier stable release (0.3.0 onwards) open without losing anything; a project saved by a
  newer ReCut is refused with a message that says so (see
  [the compatibility promise](project-format.md#compatibility-promise)).

## Updates

ReCut works offline and never updates itself. It can tell you when a newer release is out:

- The first time you start this version, a bar at the top asks **Check for new ReCut versions on GitHub once a
  day? [Yes] [No]**. Nothing is checked until you answer **Yes**.
- With checking on, ReCut asks GitHub for the latest release a few seconds after it starts, at most once a day. When
  a newer version exists, a bar says **ReCut X.Y.Z is available — Release notes**. **Release notes** opens the
  release page in your browser, where you download and install the new version yourself (your projects and
  preferences are kept). **Skip this version** hides the bar until a later release; **×** hides it until the next
  start.
- **Help › Check for Updates…** checks once, now, whatever the setting, and tells you whether you are up to date, a
  new version exists, or the check failed.
- **Preferences › Check for updates** changes the setting (**Ask me**, **Once a day**, **Off**) and shows when the
  last check was made. **Check now** does the same as the Help menu item.

**Privacy:** the check is one request to `api.github.com` for the latest ReCut release. It sends nothing about you,
your projects or your media: no identifier, no cookies, no telemetry. The only header ReCut adds is
`User-Agent: ReCut/<version>`; your network stack adds its usual ones (for example the accepted languages), and GitHub
sees your IP address as for any web request. Pre-releases (release candidates such as 1.0.0-rc.1) are never offered
to a stable version. If you run a release candidate, the check asks GitHub for the list of recent releases instead
(still one request) and tells you about a later candidate of the same version or the final release. Administrators can turn the prompt and
the daily check off for an installation with the environment variable `RECUT_UPDATE_CHECK=0`.
