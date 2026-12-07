# Next release

Changes on `dev` (and on the personal branches heading there) that are not in a release yet. Every issue branch adds
its changelog line and its QA block here in the same change, appending to the end of each list so the two personal
branches rarely conflict. A line marked "(on devJames)" or "(on devDavid)" has not reached `dev` yet; the PR into `dev` removes the marks. Entries travel
with their changes when they are promoted to `rc`. QA runs the checklist on the `rc` build of the release (the
release candidates published from `rc`, when the release has them); each candidate's `CHANGELOG.md` section is written
from this draft, but a candidate does not reset it. The file is
reset to its empty template once per stable release: the final release-prep PR resets it, and the reset comes back to
`dev` from `main` when `main` is merged back, keeping the entries of changes not released yet
([RELEASING](RELEASING.md#how-to-cut-a-release)).

## Changelog draft

### Added

- **Normalize Loudness…** on selected clips (Clip menu or timeline context menu): measures integrated loudness with
  FFmpeg `ebur128` as a cached, cancellable background job and adjusts clip gain in one undo step; Export › Audio adds
  optional two-pass `loudnorm` normalization ([#190](https://github.com/jelloshooter848/ReCut/issues/190)).
- **File › Open Backup…**: saves now keep a capped, age-thinned set of dated project copies outside the project folder
  (`<userData>/backups/<projectId>/`) that open as unsaved copies ([#189](https://github.com/jelloshooter848/ReCut/issues/189)).
- **Help › Show Logs** and **Help › Copy Diagnostics**: main and renderer errors write to a local rotating log file,
  and local-only crash dumps are enabled; nothing is uploaded ([#183](https://github.com/jelloshooter848/ReCut/issues/183)).
- **Preferences › Cache**: shows disk usage per subfolder, lets you clear the cache (refused while background jobs run),
  and lets you pick a different cache folder ([#182](https://github.com/jelloshooter848/ReCut/issues/182)).
- **Export › Checks** now checks free disk space on the output drive and temp folder for every container up front, and
  disk-full failures in exports and proxies report a plain-language message ([#186](https://github.com/jelloshooter848/ReCut/issues/186)).

### Changed

- **Electron upgraded from 33 to 45** with hardened packaged fuses (`RunAsNode`, `NODE_OPTIONS`, and CLI inspect disabled)
  ([#184](https://github.com/jelloshooter848/ReCut/issues/184)).
- **Chunked exports** place intermediate chunk files beside the output instead of the system temp drive when possible
  ([#186](https://github.com/jelloshooter848/ReCut/issues/186)).
- **Job snapshots** deliver each finished job's full result once and omit it from subsequent broadcasts (available on
  demand via IPC), and finished jobs are capped at 100 ([#187](https://github.com/jelloshooter848/ReCut/issues/187)).
- **Waveforms** run under a bounded, cancellable concurrency limit (2), remember unreadable files for the session, and
  report real status in the Media Inspector ([#188](https://github.com/jelloshooter848/ReCut/issues/188)).

### Fixed

- Hardened 16 implicit state machines across UI editing, project lifecycle, quit/shutdown, export stall/sidecar
  finalization, proxy/scene-detect/job routing, transport ownership, and playback sync
  ([#179](https://github.com/jelloshooter848/ReCut/issues/179)).
- A failed autosave now warns once per failure streak and backs off exponentially instead of retrying silently every
  second, notifying again once autosave resumes ([#180](https://github.com/jelloshooter848/ReCut/issues/180)).
- Per-panel and top-level React error boundaries keep the rest of the app usable (including File › Save) if one panel
  throws, and a crashed renderer auto-reloads with bounded retries instead of leaving a blank window
  ([#181](https://github.com/jelloshooter848/ReCut/issues/181)).
- Added keyboard support, accessible roles/names, focus restoration, and `ArrowLeft` submenu closing across
  `TimecodeField`, `NumberField`, inspector sections, `Splitter`, and `ContextMenu`
  ([#193](https://github.com/jelloshooter848/ReCut/issues/193)).
- Fixed a React Rules of Hooks violation in `AudioSection` (`ClipInspector`)
  ([#194](https://github.com/jelloshooter848/ReCut/issues/194)).
- Export no longer sometimes warns that a cut-short source "may be silent or frozen" when the export only uses a part
  of it before the cut ([#198](https://github.com/jelloshooter848/ReCut/issues/198)).

### Known issues

### Development

- Added ESLint (`npm run lint`, React hooks + `no-floating-promises` + unused disable directives) and `attack-qa` to CI,
  plus a scheduled/rc `attack-and-perf.yml` workflow and Dependabot + visible `npm audit` reporting
  ([#184](https://github.com/jelloshooter848/ReCut/issues/184), [#192](https://github.com/jelloshooter848/ReCut/issues/192),
  [#194](https://github.com/jelloshooter848/ReCut/issues/194)).
- Pinned Windows and Linux FFmpeg download scripts to immutable release assets with SHA-256 verification
  ([#185](https://github.com/jelloshooter848/ReCut/issues/185)).
- Updated `docs/LIMITATIONS.md`, `README.md`, `docs/ARCHITECTURE.md`, and `docs/RELEASING.md` to match the app
  ([#195](https://github.com/jelloshooter848/ReCut/issues/195)).
- The macOS CI jobs (both dmgs and the macOS end-to-end tests) run on `macos-15`: GitHub retired the `macos-14` runner
  on 2 November 2026, and every macOS gate failed before it started.

## QA checklist

Test on a `dev` build (`npm run dev` on `dev`). Tick an item when it behaves as described. A block marked (on devJames) or
(on devDavid) needs that branch until it is merged into `dev`.

### #179, #180, #181 Reliability, state machines, autosave backoff, and crash recovery

- [ ] Delete the selected transcript cue while viewing it in the Transcript panel → the panel clears selection cleanly without blanking the window.
- [ ] Start an export and close the window → a confirmation asks whether to Keep Running or Cancel Jobs and Quit.
- [ ] Make a project's folder read-only, edit, and wait for autosave → one warning toast appears (not repeating every second), and after restoring write permission autosave resumes with a confirmation toast.
- [ ] Press Escape while editing an Inspector field inside a dialog → cancels the field edit without closing the dialog.

### #182, #183, #186, #188, #189 Cache UI, logs, export space checks, waveforms, dated backups

- [ ] Open **Preferences › Application** → Cache usage lists per-subfolder sizes, **Clear cache** is disabled while jobs run and frees space when idle, and **Change…** picks a new cache folder.
- [ ] Run **Help › Show Logs** → reveals `recut.log`; run **Help › Copy Diagnostics** → copies app version, OS, FFmpeg version, and recent log lines to the clipboard.
- [ ] Save a project twice, then open **File › Open Backup…** → dated backups appear and open as a new unsaved copy.
- [ ] Open **Export** targeting a nearly full drive → Checks warns about low disk space before starting.
- [ ] Select a media item after opening its waveform → Media Inspector › Waveform shows `ready` (or `failed` for unreadable audio, decoded once per session).

### #190 Normalize Loudness

- [ ] Select two audio clips at different volumes › right-click › **Normalize Loudness…** › pick -16 LUFS › **Measure & Normalize** → both clips' gains update in one undo step (one Undo restores both).
- [ ] In **Export › Audio**, turn on **Normalize (two-pass loudnorm)** at -16 LUFS and export → pass 1 measures and pass 2 renders audio normalized to the target.

### #184, #185, #193 Electron 45, pinned FFmpeg, accessibility

- [ ] Verify multi-stream audio playback and switching still work on Electron 45 (both direct originals and all-stream proxies).
- [ ] Tab to Inspector section headers, `TimecodeField`, `NumberField`, and `Splitter` → all operate by keyboard; closing a context menu restores focus and `ArrowLeft` closes a submenu.

### #198 No false warning for a cut-short source used before its cut

- [ ] Cut an MKV to half its size (for example with `head -c`), put only its first few seconds (ending about half a second before the cut) on the timeline and export a few times → never a "may be silent or frozen" warning for it; a clip that runs past the cut still warns that the file ends early.
