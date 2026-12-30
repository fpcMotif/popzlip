import { type DaemonPort, setDefaultDaemonPort } from "./daemon.ts";
import { type GrabPort, grabSelectionWith, type SystemPort } from "./executor.ts";
import {
  pzAppInit,
  pzAppRun,
  pzAxSelectedText,
  pzFrontmostPid,
  pzGuidancePanelCreate,
  pzGuidancePanelHide,
  pzGuidancePanelSetFrame,
  pzGuidancePanelSetPhase,
  pzGuidancePanelShow,
  pzGuidancePanelVisible,
  pzGuidanceSchedule,
  pzIsTrusted,
  pzLocateSettingsWindow,
  pzMenuBarHeight,
  pzMonitorStart,
  pzNowMs,
  pzOpenAccessibilitySettings,
  pzOpenUrl,
  pzPanelAddButton,
  pzPanelAddSeparator,
  pzPanelClear,
  pzPanelCreate,
  pzPanelHide,
  pzPanelPress,
  pzPanelSetFrame,
  pzPanelSetLabelColor,
  pzPanelShow,
  pzPbChangeCount,
  pzPbRead,
  pzPbRestoreIfUnchanged,
  pzPbSnapshot,
  pzPbWrite,
  pzPressCopyMenu,
  pzRssBytes,
  pzRunAppleScript,
  pzRunShell,
  pzSchedule,
  pzScreenHeight,
  pzScreenWidth,
  pzSelfPid,
  pzSetActivationHandler,
  pzSetClickHandler,
  pzSetGuidanceDismissHandler,
  pzSetGuidanceTimerHandler,
  pzSetSimulateHandler,
  pzSetTimerHandler,
  pzSettingsShow,
  pzSleepMs,
  pzStatusItemCreate,
  pzTextWidth,
} from "./native.ts";
import type { GuidancePort, Schedule } from "./permission.ts";
import type { GuidancePhaseCode, Rect } from "./types.ts";

const READ_CAPACITY = 1 << 20;
const MAX_READ_ATTEMPTS = 3;

let scratch = new Uint8Array(READ_CAPACITY);

function readInto(read: (out: Uint8Array) => number): string {
  for (let attempt = 0; attempt < MAX_READ_ATTEMPTS; attempt++) {
    const n = read(scratch);
    if (n >= 0) return n > 0 ? Buffer.from(scratch.subarray(0, n)).toString("utf8") : "";
    scratch = new Uint8Array(-n);
  }
  return "";
}

export function readClipboard(): string {
  return readInto((out) => pzPbRead(out));
}

export const nativeSystem: SystemPort = {
  readClipboard,
  writeClipboard: (text: string) => pzPbWrite(text),
  openUrl: (url: string) => pzOpenUrl(url),
  runAppleScript: (source: string) => pzRunAppleScript(source),
  runShell: (command: string) => pzRunShell(command),
};

export function accessibilitySelection(): string {
  const pid = pzFrontmostPid();
  if (pid < 0 || pid === pzSelfPid()) return "";
  return readInto((out) => pzAxSelectedText(pid, out));
}

export const nativeGrabPort: GrabPort = {
  frontmostPid: () => pzFrontmostPid(),
  selfPid: () => pzSelfPid(),
  axSelectedText: (pid: number) => readInto((out) => pzAxSelectedText(pid, out)),
  pressCopyMenu: (pid: number) => pzPressCopyMenu(pid),
  pbChangeCount: () => pzPbChangeCount(),
  pbSnapshot: () => pzPbSnapshot(),
  pbRestoreIfUnchanged: (expected: number) => pzPbRestoreIfUnchanged(expected),
  readClipboard,
  sleepMs: (ms: number) => pzSleepMs(ms),
};

export function grabSelection(): string {
  return grabSelectionWith(nativeGrabPort);
}

const guidanceTimers = new Map<number, () => void>();
let nextGuidanceTimerId = 0;

export const nativeSchedule: Schedule = (delayMs, run) => {
  if (nextGuidanceTimerId === 0) {
    pzSetGuidanceTimerHandler((timerId: number) => {
      const timer = guidanceTimers.get(timerId);
      guidanceTimers.delete(timerId);
      timer?.();
    });
  }
  nextGuidanceTimerId += 1;
  guidanceTimers.set(nextGuidanceTimerId, run);
  pzGuidanceSchedule(delayMs, nextGuidanceTimerId);
};

export function locateSettingsWindow(): Rect | null {
  const buf = new Uint8Array(32);
  if (!pzLocateSettingsWindow(buf)) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, 32);
  return {
    x: view.getFloat64(0, true),
    y: view.getFloat64(8, true),
    width: view.getFloat64(16, true),
    height: view.getFloat64(24, true),
  };
}

export const nativeGuidancePort: GuidancePort = {
  createPanel: (bundleUrl: string) => pzGuidancePanelCreate(bundleUrl),
  showPanel: (x: number, y: number, width: number, height: number) => pzGuidancePanelShow(x, y, width, height),
  setPanelFrame: (x: number, y: number, width: number, height: number, animate: boolean) =>
    pzGuidancePanelSetFrame(x, y, width, height, animate),
  setPanelPhase: (phase: GuidancePhaseCode) => pzGuidancePanelSetPhase(phase),
  hidePanel: () => pzGuidancePanelHide(),
  isPanelVisible: () => pzGuidancePanelVisible(),
  setDismissHandler: (handler: (actionId: number) => void) => pzSetGuidanceDismissHandler(handler),
  setActivationHandler: (handler: (actionId: number) => void) => pzSetActivationHandler(handler),
  locateSettingsWindow: () => locateSettingsWindow(),
  openAccessibilitySettings: () => pzOpenAccessibilitySettings(),
  isTrusted: () => pzIsTrusted(),
  screenWidth: () => pzScreenWidth(),
  screenHeight: () => pzScreenHeight(),
};

export const nativeDaemonPort: DaemonPort = {
  appInit: () => pzAppInit(),
  appRun: () => pzAppRun(),
  statusItemCreate: () => pzStatusItemCreate(),
  setSimulateHandler: (handler: (actionId: number) => void) => pzSetSimulateHandler(handler),
  panelCreate: (radius: number, r: number, g: number, b: number, a: number) => pzPanelCreate(radius, r, g, b, a),
  panelSetLabelColor: (r: number, g: number, b: number, a: number) => pzPanelSetLabelColor(r, g, b, a),
  setClickHandler: (handler: (index: number) => void) => pzSetClickHandler(handler),
  setTimerHandler: (handler: (timerId: number) => void) => pzSetTimerHandler(handler),
  monitorStart: (handler: (kind: number, x: number, y: number, detail: number) => void) => pzMonitorStart(handler),
  settingsShow: () => pzSettingsShow(),
  schedule: (delayMs: number, timerId: number) => pzSchedule(delayMs, timerId),
  nowMs: () => pzNowMs(),
  rssBytes: () => pzRssBytes(),
  screenWidth: () => pzScreenWidth(),
  screenHeight: () => pzScreenHeight(),
  menuBarHeight: () => pzMenuBarHeight(),
  textWidth: (text: string, size: number, bold: boolean) => pzTextWidth(text, size, bold),
  panelSetFrame: (x: number, y: number, width: number, height: number) => pzPanelSetFrame(x, y, width, height),
  panelClear: () => pzPanelClear(),
  panelAddSeparator: (x: number, y: number, height: number, r: number, g: number, b: number, a: number) =>
    pzPanelAddSeparator(x, y, height, r, g, b, a),
  panelAddButton: (
    actionIndex: number,
    label: string,
    x: number,
    y: number,
    width: number,
    height: number,
    fontSize: number,
  ) => pzPanelAddButton(actionIndex, label, x, y, width, height, fontSize),
  panelShow: () => pzPanelShow(),
  panelHide: () => pzPanelHide(),
  panelPress: (actionIndex: number) => pzPanelPress(actionIndex),
  grabSelection,
  system: nativeSystem,
  guidancePort: nativeGuidancePort,
  guidanceSchedule: nativeSchedule,
  exit: (code: number) => process.exit(code),
};

setDefaultDaemonPort(nativeDaemonPort);
