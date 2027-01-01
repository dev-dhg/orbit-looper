# Code health

**The looper could lose a finished loop whenever the audio restarted, and that is fixed together with the other bugs below. The idle window now uses about a tenth of the processor time it did. What is left needs a decision or real hardware.** 1 January 2027, from version v1.0.2, by Claude Opus 5.6.

"Seen" means a check failed on the old code and passes now. "Read" means the code was followed to the damage but not run.

## Bugs

| # | What happened | Now |
|---|---------------|-----|
| 1 | The loop disappeared when the host stopped, the audio device or buffer size changed, or Global Max Length was changed. | Fixed, seen. It is kept unless the sample rate changes. |
| 2 | Undo during an overdub started with the footswitch removed two layers. | Fixed, seen. |
| 3 | After hold-to-undo an overdub stayed armed and started by itself. | Fixed, seen. |
| 4 | With Arm off, double tap to stop left an extra layer behind. | Fixed, seen. |
| 5 | When a recording reached its maximum length, the loop started up to one audio block late and the muted input was heard for a moment. | Fixed, seen. |
| 6 | Changing the tempo while the click ran fired a burst of beats. | Fixed, seen. |
| 7 | On a mono output, panning the input left silenced it. | Fixed, seen. |
| 8 | Monitor, Arm and Bar Mode pedals did nothing while the window was closed. | Fixed, seen. Click, Pre-count and Play Click still need the window. |
| 9 | Opening the window reset the tempo and the rhythm pattern. Arm and Settings showed wrong values. | Fixed, seen. |
| 10 | The count-in could start recording one beat early, and a pedal press during it cut the recording short. | Fixed, seen. |
| 11 | The Bar Mode key did nothing. Typing a number in BPM triggered the action bound to that key. The footswitch key stuck when the window lost the focus. | Fixed, seen. |
| 12 | The MIDI activity dot from the user guide did not exist, and Help showed version 1.0.0. | Fixed, seen. |
| 13 | Export replaced an existing file without asking. On Android it saved nothing. | Fixed, read. Writing the file is tested; the save dialogs are not. |
| 14 | Without the Bluetooth permission, the phone said that no device was paired. | Fixed, read. |
| 15 | `./gradlew` could not start on Linux or macOS. | Fixed, seen. |
| 16 | Double tap was hard to trigger: the second tap had to come within 300 ms. | Changed to 400 ms, seen. Two single taps that close together now count as a double tap. |
| 17 | The fix for BLE pedals that do not appear in the scan is not in the repository. It was made by hand in a downloaded copy of JUCE. | **Open.** The documents no longer promise it. See `TechnicalAndroid.md`. |
| 18 | Linux: closing the window froze the host when the page process was slow to quit. It also blocked a release build on GitHub. | Fixed, seen: 12 of 16 forced cases froze before, none after. Tried on Ubuntu 22.04 only. |

## The big win

The program sent the page about 90 messages a second, and each one made it redraw, even when nothing had changed. Now it sends only what changed, and everything once a second as a safety net.

| | Before | After |
|---|---|---|
| Window open, loop empty, silent input | 14–17% of one core | 1–2% of one core |
| Window open, loop playing | 13–18% | 12–17% (no real change) |
| Export a 5-minute loop with 8 layers | 385–450 ms | 125–230 ms, identical file |

Windows release builds. The window figures come from four runs of 11 seconds with the old and the new version side by side. With a noisy input the level meter keeps moving and the gain is smaller.

Ruled out by measuring: the sound engine. Playing 8 layers takes about 16 µs of the 10,700 µs available per block.

## What could go

| Group | Where | Lines | Risk |
|---|---|---|---|
| Unused styles, two Bluetooth calls, one picture | `style.css`, `BluetoothClassicMidi`, `screenshots/` | 214 | Low. Removed. |
| GitLab pipeline | `.gitlab-ci.yml` | all | Owner's decision. This repository only has a GitHub address. |
| Picture and script nothing refers to | `assets/orbit_looper_repo_card.webp`, `tools/generate_icon.py` | – | Owner's decision. The picture looks like the repository's social card. |
| Hidden fullscreen button | `iconFullscreen` in both pages | ~10 | Owner's decision. It was hidden on purpose. |

Styles named `state-…` look unused in a search but are not: the name is built while the program runs.

## Tests

There were none. Now:

- `tests/LooperTests.cpp` drives the real engine in under a second.
- `tests/ui` loads both real pages in Node and needs nothing installed.

The README says how to run them. The release workflow does not run them yet.

## Checks

| Check | Result |
|---|---|
| Engine tests | 23 of 23 pass in 0.6 s (12 fail on the old code) |
| Interface tests | 40 of 40 pass (28 fail on the old code, two of them only because the page used to be sent everything all the time) |
| Windows builds | VST3 and standalone build in Debug and Release. In the real window, a tempo of 93 set before opening it is shown and kept (the old version put it back to 120). |
| Android code | The Java and all the C++ compile and link for arm64. The APK itself was not built: the Android build plugin is not on this computer. |
| Every screen, old and new side by side, desktop and phone | Only the intended changes are visible |

## Handoff

**State.** Everything is on `main`. The old `bugfix` branch was already contained in `main` except for two working notes (`plan.md`, `task.md`).

**Next task.** Bring back the BLE pedal fix as a patch file, with one of those pedals at hand.

**Open questions for the owner.**
- Should tempo, beats and bars be saved with the project? They are not today.

**For each release.** Change the version in `CMakeLists.txt`, `android/CMakeLists.txt`, `android/app/build.gradle` and `android/app/src/main/AndroidManifest.xml`. In the last two, also raise `versionCode` by one.

**Not read or not tried.** macOS, Linux, a real phone, a real pedal, a real DAW and the save dialogs. The count-in is timed by the page, so recording starts a few hundredths of a second after the beat. In the Linux web view patch only the closing part was reviewed. If its page process dies while the window opens, the host can still be ended by a broken pipe (seen once, not fixed).
