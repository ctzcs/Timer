# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.3.0] - 2026-12-04

### Added

- **Light / Dark / System theme**: added a charcoal dark body with luminous dark-green LCD styling (`[data-theme="dark"]`) and an option to follow the Windows system appearance across both the widget and Settings window.
- **Widget size & idle opacity**: choose between Compact (`80%`), Standard (`100%`), and Large (`115%`) widget sizes (with dynamic window resizing), plus an Idle Opacity slider (`40–100%`) that restores to full opacity on hover, focus, or alarm ring.
- **Quick duration presets**: focusing the duration input in countdown mode reveals quick-pick pills (`5 / 15 / 25 / 45 / 60` min).
- **Desktop notifications & live tray tooltip**: optional Windows toast notifications when timers finish or phases change (click the notification to bring the timer forward), and live remaining countdown time in the system tray tooltip.
- **Release SHA256 verification**: `.github/workflows/release.yml` now publishes `checksums.txt`, and `ApplyUpdate` verifies the downloaded zip's SHA256 digest before extracting and swapping `timer.exe`.

### Fixed

- **Audio preview & fallback polish**: dragging the volume slider now updates active preview playback live, full custom ringtones can be previewed without an 8-second cutoff, and custom-audio fallback cleans up the prior animation interval.
- **Cycle hover tooltip & docs**: cycle-mode bar tooltips now display the active phase, timetable slot, and next phase end time (`HH:MM`); README documentation updated for all recent features.

## [0.2.5] - 2026-12-04

### Added

- **Custom ringtones & built-in sound presets**: choose from 4 synthesized presets (`chime`, `bell`, `soft`, `digital`) or import a local audio file (`.mp3`, `.wav`, `.ogg`, `.m4a`, `.flac`, `.webm`, up to 20 MB) served locally from `<userData>/sounds/`, with automatic cleanup of older imports and fallback to `chime` on load failure.
- **Volume control & instant preview**: configurable volume slider (1–100%) and a Preview/Stop button in Settings, powered by the shared `frontend/audio.js` module. Config schema bumped to v3 (`migrateV2toV3`).
- **Quick Settings button**: added a Settings (`⚙`) button directly in the floating hover control bar.

### Changed

- **Settings window redesign**: expanded to `660×500` (min `560×420`), reorganized into 3 icon-navigated sections (**General**, **Sound**, **Timetable**), card-based light studio layout, pill toggle switches, and localized labels across all four languages.
- **Main timer widget polish**: crisp inline SVG hover-bar icons, frosted pill backdrop, taller main window (`164px`) to prevent shadow/hover-bar clipping, distinct teal bar styling for long breaks (`.bar.long-rest`), glass sheen on the LCD, and a pulsing red warning animation on `.seg.warn` during the final 10 seconds.

## [0.2.4] - 2026-12-04

### Fixed

- **Alarms and phase transitions while hidden or occluded**: deadline wakeups are now scheduled on the Go side (`ScheduleWakeup` / `due` event) instead of relying solely on `requestAnimationFrame`, so timers hidden in the tray or covered by full-screen windows still ring and advance on time; blocking alarms unobtrusively reveal the window without stealing focus.
- **Switching from cycle mode back to countdown**: `remainSec` is now reset to the configured duration instead of staying at `00.00` in a blinking paused state.
- **Silent row deletion while editing the timetable**: temporarily invalid rows (e.g. changing start time before end time) are highlighted inline and held as unsaved drafts rather than being dropped by the backend; overlapping slots are also highlighted, and "+ Add time slot" after `23:55` falls back to a valid default range.
- **Paused skip & free-loop pause semantics**: skipping while paused in timetable mode now respects the scheduled `endTs` instead of shifting forward and skipping an extra phase; pausing in free-loop mode (empty timetable) now freezes remaining time; stale "Day complete" state resets automatically after midnight; live cycle/timetable edits re-align the active phase immediately.
- **Startup settings race & instant alarm stop**: startup now shares `applyState` so sound/alarm/animation preferences are never missed on cold WebView2 load; stopping or muting an alarm immediately fades out active Web Audio oscillators and resumes suspended audio contexts.
- **Single-instance duplicate forwarding**: lock retries now run only for update-restarted processes (`--wait-restart`), preventing normal second-instance launches and CLI flags from firing twice.
- **Off-screen window recovery & atomic config saves**: window bounds are validated against current displays on startup, display changes, and show; `config.json` writes are now atomic (temp file + rename) and serialized.
- **UI & update polish**: hover play/pause button reflects running state (`▶` / `⏸`), hover bar stays visible while typing (`focus-within`), `Esc` reverts duration edits instead of committing, LCD double-click avoids phantom toggles, long breaks and work rounds are shown on the LCD badge, `≥100 min` hours format shows an explicit `h.m` tag, cycle numeric inputs clamp invalid values immediately, redirect update checks avoid downloading release HTML, pre-release versions compare properly, and tray tooltips update on language switches.

### Added

- Unit tests for atomic config writes, semver pre-release comparison, multi-monitor bounds checking (`app_test.go`), and the extracted pure timer/schedule engine (`frontend/engine.js`, `tools/engine_test.js`).

## [0.2.3] - 2026-11-13

### Added

- **Application icon embedded in the exe**: `timer.exe` (and any shortcut to it) now shows the timer icon in Explorer and shortcuts instead of the generic Windows application icon. The icon is generated from the tray icon (`tools/make_icon.py` → `assets/timer.ico`) and linked in as a Windows resource (`rsrc_windows_amd64.syso`, picked up by `go build` automatically).

## [0.2.2] - 2026-10-20

### Fixed

- **Timetable drag-and-drop was unreliable**: swapping a row with the one above detached the dragged row from the DOM, which silently releases pointer capture — dragging up froze the row mid-air (the drop was never delivered), so the row looked stuck. Swaps now move the neighbour instead of the dragged row, keeping capture alive for the whole drag. As a safety net the drag also finishes via window-level pointerup/pointercancel, `lostpointercapture` and window blur, and pending state broadcasts no longer rebuild the list mid-drag.

## [0.2.1] - 2026-10-20

### Added

- **Long break in cycle slots**: after every N work rounds the following break becomes a long one (length configurable, default 15 min; set the interval to 0 to disable). Works in timetable cycle slots and in the no-timetable endless loop.

### Changed

- **Timetable rows keep your order**: each slot has a drag handle (⋮⋮) to rearrange the day, and rows are saved as arranged instead of being force-sorted by start time (timing still processes slots chronologically; overlapping slots resolve to the earlier-starting one). Config schema moves to v2; 0.2.0 configs migrate transparently and long breaks stay off until enabled.

### Fixed

- New timetable slots no longer jump into the middle of the list — "+ Add time slot" appends at the end, starting from the last slot's end time, alternating cycle/break.

## [0.2.0] - 2026-10-20

### Added

- **Daily cycle mode** (∞ button in the top bar, or "Timer Mode" in Settings): like a school timetable, you lay out your day in Settings as time slots — **cycle** slots alternate work/break (default 45 + 10 min, configurable) and **break** slots are plain rest (lunch, a nap). Everything is anchored to clock times: click start at any moment and the timer joins the slot in progress; gaps count down as break; starting after the last slot ends the day with a "day complete" chime. Rest phases light the segment bar green, an LCD badge shows work / break / day complete, and `»` / `S` skips to the next phase while keeping its scheduled end time. With no slots configured the mode is an endless work/break loop. Auto-advance (on by default) rings once and moves on; turn it off to confirm each phase with a click.
- **Schedule persistence with schema versioning**: `config.json` now carries a `version` field with a migration chain, so upgrades never destroy user data (0.1.x configs migrate transparently); corrupt config files are backed up as `config.json.bak` instead of being overwritten.
- New debug flags: `--set mode=countdown|cycle`, `--set cyclework=1`, `--set cyclerest=1`, `--set schedule=09:00-12:00:cycle,12:00-13:30:break`.
- The settings window now uses a two-pane layout — a sidebar with "General" and "Timetable" sections instead of one long form — and is resizable with scrollable content. The daily schedule UI is called "Timetable" throughout.
- The release CI runs `go vet` + `go test` before building.

## [0.1.5] - 2026-10-14

### Fixed

- **In-app update restart silently failed**: the new version was downloaded and swapped in, but the app never relaunched itself (`os.StartProcess` without std handles fails on Windows). After updating, users had to reopen the app manually. From this version on, the app restarts itself automatically.
- The leftover `timer.exe.old` from an update is now removed by a background retry instead of a single attempt that could race the old process shutting down (or a transient antivirus scan).

## [0.1.4] - 2026-10-14

### Changed

- Device animations no longer follow the system "reduced motion" preference — they always play unless disabled in Settings (the sway is subtle by design).

## [0.1.3] - 2026-10-13

### Added

- **Device animations** (toggle in Settings, on by default): a pendulum-like sway when the timer starts, and a ring-style shake with each chime round when the countdown finishes.
- **CI release automation**: pushing a `v*` tag builds the Windows exe on GitHub Actions, injects the tag as the app version, packages the zip and publishes the GitHub Release with notes from this changelog.

## [0.1.2] - 2026-10-13

### Added

- **In-app updates**: a "Check for updates" button in the settings window queries GitHub Releases; when a newer version is found it offers "Download & update", which downloads the release zip, swaps in the new exe after quit and restarts the app automatically. Old files are cleaned up on the next launch, and the single-instance lock is retried briefly so the restarted instance takes over cleanly.
- The settings window footer shows the running version (served by the app, not hardcoded in the page).
- `--update` debug flag and the `TIMER_RELEASE_API` environment variable to override the update feed.
- Fallback update check: when `api.github.com` is rate-limited or blocked (HTTP 403), the latest tag is resolved from the `releases/latest` page redirect and the asset URL is constructed from the release naming convention.

## [0.1.1] - 2026-10-13

### Added

- **Settings window** (tray → "Settings…"): UI language, alarm duration, sound, always-on-top and launch-at-login in one place, with the app version shown at the bottom.
- **UI localization**: Chinese, English, Japanese and Russian across the tray menu, window titles, the settings window and top-bar hints. Adding a language only requires one entry in Go's `i18n()` and one in `frontend/i18n.js`.
- **Looping completion alarm**: when the countdown reaches zero, the chime keeps playing until you click the timer (or press Space/R, hide to tray, or mute). The default is "loop until clicked"; "play once / 10 s / 30 s" are available in Settings, and the choice persists across launches.
- **Custom duration input** in the hover bar: type 1–99 and press Enter; the wheel and ±1/±5 buttons still work, and the input locks while running.
- `--settings` / `--shot-settings` / `--set sound|pin|autostart|lang|alarm=…` debug flags for driving a running instance externally.

### Changed

- **Clearer layering between the hover bar and the tray**: the hover bar now only holds high-frequency actions (duration, ±, start/pause, reset, hide); infrequent toggles (sound, always-on-top, launch at login) moved to the tray menu and the settings window. All entry points share one state and stay in sync instantly (Go is the single source of truth, changes broadcast as `state` events).
- More formal wording for the alarm-duration options in all four languages.

### Fixed

- Tray menu checkboxes and labels did not refresh after state changes: MyGo installs a tray-menu snapshot, and `SetChecked`/`SetLabel` only update application/window menus. The menu is now re-installed after every change.
- The bound service used a separate struct instance, so preferences loaded at startup never reached the frontend (the UI fell back to defaults). The global app instance is now bound directly.
- The settings window (and some WebView2 states of the main window) could still show a taskbar/Alt+Tab entry despite `SkipTaskbar`: both windows now set `WS_EX_TOOLWINDOW`, so the app lives only in the tray. The settings window also disables minimize (nothing to restore it from) and shows the app icon in Alt+Tab.

## [0.1.0] - 2026-10-12

### Added

- Initial release: frameless, transparent, always-on-top desktop timer styled after a physical visual timer — a 30-segment depleting bar and a seven-segment `min.sec` LCD on a white rounded body.
- Tray with show/hide, always-on-top, quit; close/Esc hides to tray; single instance; window position and duration remembered across launches.
- Hover controls (duration ±, start/pause, reset, hide), wheel adjustment, keyboard shortcuts, last-10-seconds red flash and a completion chime.
