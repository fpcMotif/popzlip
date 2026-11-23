# State machines in the scriptc app

## At a glance

The scriptc app has six state machines, and only one of them (the grant coordinator) names its states in code. An audit at commit `bc17bcf` found four groups of reachable invalid states. All four are fixed and have regression tests. Five more findings stay open, because each one needs a native change or a product decision.

Scope: `scriptc/src/*.ts` and `scriptc/native/shim.m`. The Zig app in `src/` is not covered.

Evidence level: each fixed bug has a code trace and a test that fails without the fix. No bug was reproduced in the built app, because the `scriptc` compiler is not installed on the audit machine.

## 1. Gesture

Code: `GestureTracker` in `src/gesture.ts`.

| State   | Meaning                                    |
| ------- | ------------------------------------------ |
| Idle    | No press is in progress. `pressed = false` |
| Pressed | A press is in progress. `pressed = true`   |

| From    | Event      | To      | Output                                                              |
| ------- | ---------- | ------- | ------------------------------------------------------------------- |
| any     | MOUSE_DOWN | Pressed | `press`. Stores the origin and sets `dragEvents = 0`                |
| Pressed | DRAGGED    | Pressed | `none`. Adds 1 to `dragEvents`                                      |
| Pressed | MOUSE_UP   | Idle    | `select` if (2 or more drags and 4 px or more) or click count is 2+ |
| Idle    | DRAGGED    | Idle    | `none`. The event is ignored                                        |
| Idle    | MOUSE_UP   | Idle    | `none`. The event is ignored                                        |
| any     | other      | same    | `none`                                                              |

Invariants:

- G1: `dragEvents` counts only drags that follow the current press.
- G2: One press gives at most one `select`.

The event source can drop a press. While a screenshot tool runs, `pz_tap_callback` does not forward MOUSE_DOWN and MOUSE_UP. It still forwards DRAGGED (`native/shim.m:144-151`). macOS also disables the tap after a slow callback. macOS then drops events until the callback enables the tap again (`native/shim.m:136-138`).

## 2. Selection session (popup and grab)

Code: `SelectionSession` in `src/selection-session.ts`, driven by `Daemon` in `src/daemon.ts`.

The session has two independent parts.

Popup part:

| From    | Event                              | To      | Action                           |
| ------- | ---------------------------------- | ------- | -------------------------------- |
| Hidden  | grab returns text with actions     | Visible | `present()` builds and shows it  |
| Hidden  | Simulate menu item or `--simulate` | Visible | `present()`                      |
| Visible | MOUSE_DOWN outside the frame       | Hidden  | `dismiss()`                      |
| Visible | SCROLL                             | Hidden  | `dismiss()`                      |
| Visible | KEY_DOWN Escape                    | Hidden  | `dismiss()`                      |
| Visible | button click                       | Hidden  | run the action, then `dismiss()` |
| Visible | unmonitored timer, 8000 ms         | Hidden  | `dismiss()` if no monitor runs   |
| Visible | `present()` again                  | Visible | new frame, new `showSeq`         |

Grab part:

| From     | Event                                      | To         | Action                                      |
| -------- | ------------------------------------------ | ---------- | ------------------------------------------- |
| Disarmed | gesture gives `select`, press not in popup | Armed(n)   | schedule `TIMER_GRAB` with `n`, 45 ms       |
| Armed(n) | MOUSE_DOWN                                 | Disarmed   | the scheduled timer becomes stale           |
| Armed(n) | gesture gives `select`                     | Armed(n+1) | schedule a second timer                     |
| Armed(n) | `TIMER_GRAB` with `n`                      | Disarmed   | `grabSelection()`, then `present()` on text |
| any      | `TIMER_GRAB` with a different number       | same       | ignored                                     |

A timer id holds a kind and a sequence number: `id = kind + 16 * seq` (`encodeTimer`).

Invariants:

- S1: A grab runs only for the newest `select`, and only if no press followed it.
- S2: A press that starts in the popup never arms a grab.
- S3: A visible popup always has a dismiss path that runs no action.
- S4: `--press` clicks a button only while the popup is visible.
- S5: `actions` and `selectedText` belong to the newest `present()`.

## 3. Clipboard probe

Code: `grabSelectionWith` in `src/executor.ts`, `pz_press_copy_menu`, `pz_pb_snapshot` and `pz_pb_restore` in `native/shim.m:304-364`.

| From    | Event                                             | To      | Action                                |
| ------- | ------------------------------------------------- | ------- | ------------------------------------- |
| Idle    | AX returns selected text                          | Idle    | return the text. Clipboard untouched  |
| Idle    | no AX text, Copy is disabled or focus is not text | Idle    | return `""`                           |
| Idle    | no AX text, Copy is enabled                       | Probing | snapshot the clipboard, press Copy    |
| Probing | change count moves, clipboard has text            | Idle    | restore the snapshot, return the text |
| Probing | change count moves, clipboard has no text         | Idle    | no restore, return `""`               |
| Probing | 25 polls of 5 ms pass with no change              | Idle    | no restore, return `""`               |

Invariants:

- C1: A restore always follows a snapshot from the same probe.
- C2: The probe never writes the snapshot over data that another program wrote.
- C3: The clipboard after a probe equals the clipboard before it.

The code holds C1. The code cannot hold C2 and C3 together. The change count is the only signal, and it does not say which program wrote. See open finding O1.

## 4. Accessibility grant

Code: `AccessibilityGrantCoordinator` in `src/permission.ts`.

| From               | Event                              | To                 | Action                                           |
| ------------------ | ---------------------------------- | ------------------ | ------------------------------------------------ |
| any                | `beginGrantFlow()`, access granted | granted            | `onGranted()`                                    |
| idle, dismissed    | `beginGrantFlow()`, no access      | presentingGuidance | open System Settings, show the HUD, start polls  |
| presentingGuidance | `beginGrantFlow()`, no access      | presentingGuidance | show the HUD again                               |
| presentingGuidance | poll or app activation, no access  | presentingGuidance | move the HUD if the target window moved          |
| presentingGuidance | poll or app activation, access     | granted            | stop polls, `onGranted()`, show the granted view |
| granted            | HUD timer, 1500 ms                 | dismissed          | hide the HUD, `onDismissed()`                    |
| any but dismissed  | `dismiss()` (close button)         | dismissed          | stop polls, hide the HUD, `onDismissed()`        |

Invariants:

- P1: Polls run only in `presentingGuidance`. Each `stopPolling()` adds 1 to `timerGeneration`, so a stale timer does nothing.
- P2: At most one poll chain runs.
- P3: `onGranted()` runs once per detected grant.

`dismissed` is the last state after a grant and after a close. The coordinator does not watch for access in `dismissed`. The monitor gate does that.

## 5. Monitor gate

Code: `MonitorGate` in `src/monitor-gate.ts`, owned by `Daemon`.

| From     | Event                                    | To       | Action                        |
| -------- | ---------------------------------------- | -------- | ----------------------------- |
| Inactive | `ensure()`, trusted and the tap starts   | Active   | `onActive()`                  |
| Inactive | `ensure()`, not trusted or the tap fails | Inactive | schedule one retry in 1000 ms |
| Inactive | retry timer                              | either   | `ensure()` again              |
| Active   | `ensure()`                               | Active   | none                          |

Invariants:

- M1: After access is granted, the event tap starts within one retry interval, whatever the HUD state is.
- M2: The gate creates an event tap only while access is granted, and it creates one tap at most.
- M3: At most one retry timer is pending.

When the gate becomes active, `Daemon.onMonitorActive` polls a coordinator in `presentingGuidance`. It hides the HUD if the coordinator is `dismissed`.

## 6. Config file

Code: `src/config.ts`, `setConfig` in `src/main.ts`.

| File state  | `loadConfig` (daemon, MCP, get, list) | `config set`                              |
| ----------- | ------------------------------------- | ----------------------------------------- |
| Missing     | defaults                              | defaults plus the new value, file created |
| Valid       | file values                           | file values plus the new value            |
| Unparseable | defaults, file untouched              | refused with exit code 1, file untouched  |

Invariants:

- F1: `config set` changes one key and keeps all other keys.
- F2: A reader sees the old file or the new file, never a part of one. `saveConfig` writes a staged file and renames it.

## 7. MCP server

Code: `src/mcp.ts`. The server keeps no state between requests. It accepts `tools/call` before `initialize`. No invalid state was found.

## Fixed issues

Priority is by user impact.

### Issue 1 (high): the daemon stays dead after the user closes the guidance HUD

- Invariant: M1.
- Path before the fix: the daemon starts without access and shows the HUD. The user closes the HUD, or it is dismissed. `dismiss()` stops the polls (`src/permission.ts:148-156`). The user grants access. No code calls `pzMonitorStart` again, because the only caller was `onGranted` (`daemon.ts:102-111` at `bc17bcf`).
- Result: `monitorActive` stays `false` until a restart. The settings window shows "Daemon Active in Background", because it reads `AXIsProcessTrusted()` and not the tap state (`native/shim.m:921-931`).
- Same result on a retry path: access is granted but `CGEventTapCreate` fails once. The coordinator goes to `granted` and nothing tries again.
- Same result on a parallel path: the settings button "Grant Access…" shows the HUD from native code and starts no polls (`native/shim.m:964-977`).
- Fix: `MonitorGate` retries every 1000 ms until the tap starts. `Daemon` uses the gate for each start.
- Tests: `test/selection.test.ts`, group `MonitorGate` (5 tests).

### Issue 2 (medium): `config set` resets all other settings when the file does not parse

- Invariant: F1, F2.
- Path before the fix: `runConfig` called `loadConfig`, which returns defaults for bad JSON (`src/config.ts:115-122`). `set` then saved defaults plus one key over the file.
- Second path: `writeFileSync` truncates before it writes. A daemon that starts in that window reads a partial file and runs on defaults.
- Fix: `loadConfigForEdit` returns `null` for an unparseable file and `set` stops. `saveConfig` writes a staged file and renames it.
- Tests: `test/services.test.ts`, 2 tests named "an edit …". The rename has no direct test.

### Issue 3 (medium): gestures that the app does not own arm a grab

- Invariants: G1, G2, S1, S2.
- Path A, press in the popup: the user presses a popup button and the pointer moves 4 px with 2 drag events. The tracker returned `select`. The click ran the action and hid the popup. 45 ms later the grab found the same selection and showed the popup again.
- Path B, release without a press: the tap drops MOUSE_DOWN (screenshot tool, or tap timeout during a slow AppleScript action). The later DRAGGED and MOUSE_UP events gave `select` with a stale origin. A MOUSE_UP with click count 2 gave `select` with no press at all.
- Path C, stale timer: a press within 45 ms of a release did not cancel the scheduled grab. The grab ran while the button was down. Two releases within 45 ms ran two grabs, and each grab can press Copy. This path needs a press faster than a person usually makes, so its impact is low.
- Fix: `GestureTracker.pressed` ignores drags and releases with no press. `SelectionSession` ignores a `select` from a press in the popup, disarms on MOUSE_DOWN, and gives each grab a sequence number.
- Tests: `test/ui.test.ts` (3 tests in `GestureTracker`), `test/selection.test.ts` groups `SelectionSession grab scheduling` and `SelectionSession popup`.

### Issue 4 (low): a popup with no monitor cannot be closed without an action

- Invariants: S3, S4.
- Path: the daemon has no access. The user clicks "Simulate Selection Popup" in the settings window. No event tap runs, so no outside click, scroll or Escape reaches `onEvent`. The popup stays until the user clicks an action, and each action changes the clipboard, Notes, Drafts or Claude.
- Second path: `--press` ran `pzPanelPress` on a hidden panel that still held the buttons of the last popup.
- Fix: `present()` schedules `TIMER_UNMONITORED_DISMISS` when the gate is inactive. `TIMER_PRESS` needs a visible popup.
- Tests: `test/selection.test.ts`, "a presentation is current until the popup hides or shows again". The daemon wiring has no test, because `daemon.ts` imports native functions that Bun cannot load.

## Open findings

These are not fixed. Each one is reachable by the code path shown.

- O1, clipboard probe, two writers: the change count cannot tell the probe's Copy from another program's write. If the probe copies an image selection, the clipboard has no text, so the probe does not restore and the user's clipboard is lost. If another program writes text during the 125 ms window, the probe shows a popup for that text and then restores over it. Commit `bc17bcf` chose this trade to keep screenshots. A fix needs an ownership signal, for example a marker type on the probe's own snapshot.
- O2, clipboard probe, late Copy: if the target app writes after 125 ms, the probe has returned. The Copy result then replaces the user's clipboard, and no restore runs.
- O3, clipboard probe, kept snapshot: on both no-restore branches `g_saved_items` keeps a copy of the old clipboard until the next probe (`native/shim.m:346-364`). The effect is memory only.
- O4, guidance HUD, second driver: `grantClicked`, `testGuidanceClicked` and `statusShowPermissions` show the HUD from native code without the coordinator (`native/shim.m:951-988`). The HUD then shows the drag guidance when access is already granted. The settings label refreshes only on show, so it can read "Waiting for Accessibility" after a grant.
- O5, access revoked: no transition handles a revoke while the tap runs. The gate stays Active and the tap delivers no events.
- O6, stale popup text: only Escape dismisses on a key. If the user types over the selection, the popup still acts on the old `selectedText`.

## Checks

Run from `scriptc/`:

| Command           | Covers                      |
| ----------------- | --------------------------- |
| `bun test test`   | all state machine tests     |
| `bun check`       | types                       |
| `bun lint`        | lint rules in `bunfig.toml` |
| `bun fmt --check` | format                      |
