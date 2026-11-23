import { AccessibilityGrantCoordinator } from "./permission.ts";
import { filterActions, getActionsForSelection } from "./actions.ts";
import { type Config, popupActionIds } from "./config.ts";
import { executeAction } from "./executor.ts";
import { MonitorGate } from "./monitor-gate.ts";
import {
  pzAppInit,
  pzAppRun,
  pzGuidancePanelHide,
  pzIsTrusted,
  pzMenuBarHeight,
  pzMonitorStart,
  pzNowMs,
  pzPanelAddButton,
  pzPanelAddSeparator,
  pzPanelClear,
  pzPanelCreate,
  pzPanelHide,
  pzPanelPress,
  pzPanelSetFrame,
  pzPanelSetLabelColor,
  pzPanelShow,
  pzRssBytes,
  pzSchedule,
  pzScreenHeight,
  pzScreenWidth,
  pzSetClickHandler,
  pzSetSimulateHandler,
  pzSetTimerHandler,
  pzSettingsShow,
  pzStatusItemCreate,
  pzTextWidth,
} from "./native.ts";
import { calculatePlacement } from "./placement.ts";
import { layoutPopup, type Theme, themeFor } from "./popup.ts";
import {
  encodeTimer,
  SelectionSession,
  TIMER_EXIT,
  TIMER_GRAB,
  TIMER_PRESS,
  TIMER_UNMONITORED_DISMISS,
  timerKind,
  timerSeq,
} from "./selection-session.ts";
import { grabSelection, nativeGuidancePort, nativeSchedule, nativeSystem } from "./system.ts";
import type { Action } from "./types.ts";

export const DEFAULT_GRAB_DELAY_MS = 45;
const PRESS_DELAY_MS = 300;
const UNMONITORED_DISMISS_MS = 8000;

export interface DaemonOptions {
  simulateText: string;
  trace: boolean;
  exitAfterShowMs: number;
  pressIndex: number;
  grabDelayMs: number;
}

export class Daemon {
  cfg: Config;
  theme: Theme;
  opts: DaemonOptions;
  session = new SelectionSession();
  gate: MonitorGate;
  actions: Action[] = [];
  selectedText = "";
  pendingX = 0;
  pendingY = 0;
  mouseUpAt = 0;
  grantCoordinator: AccessibilityGrantCoordinator | null = null;
  constructor(cfg: Config, opts: DaemonOptions) {
    this.cfg = cfg;
    this.theme = themeFor(cfg.theme);
    this.opts = opts;
    this.gate = new MonitorGate({
      isTrusted: () => pzIsTrusted(),
      startMonitor: () =>
        pzMonitorStart((kind: number, x: number, y: number, detail: number) => this.onEvent(kind, x, y, detail)),
      schedule: nativeSchedule,
      onActive: () => this.onMonitorActive(),
    });
  }

  trace(message: string): void {
    if (this.opts.trace) console.error(`[popzlip] ${message}`);
  }

  start(): void {
    const startedAt = pzNowMs();
    pzAppInit();
    pzStatusItemCreate();
    pzSetSimulateHandler((_actionId: number) => {
      this.present("Popzlip selection test", pzScreenWidth() / 2, pzScreenHeight() / 2);
    });
    const bg = this.theme.background;
    pzPanelCreate(this.theme.radius, bg.r, bg.g, bg.b, bg.a);
    const label = this.theme.label;
    pzPanelSetLabelColor(label.r, label.g, label.b, label.a);
    pzSetClickHandler((index: number) => this.onClick(index));
    pzSetTimerHandler((timerId: number) => this.onTimer(timerId));

    if (this.opts.simulateText.length > 0) {
      this.present(this.opts.simulateText, pzScreenWidth() / 2, pzScreenHeight() / 2);
      this.trace(`startup to popup: ${(pzNowMs() - startedAt).toFixed(2)} ms`);
    } else if (!this.gate.ensure()) {
      this.beginGrantFlow();
    }
    if (this.opts.pressIndex >= 0) pzSchedule(PRESS_DELAY_MS, encodeTimer(TIMER_PRESS, 0));
    if (this.opts.exitAfterShowMs > 0) pzSchedule(this.opts.exitAfterShowMs, encodeTimer(TIMER_EXIT, 0));
    pzAppRun();
  }

  beginGrantFlow(): void {
    console.log("Accessibility access required. Presenting Settings and guidance HUD...");
    pzSettingsShow();
    this.grantCoordinator = new AccessibilityGrantCoordinator({
      port: nativeGuidancePort,
      schedule: nativeSchedule,
      onGranted: () => {
        console.log("Accessibility access granted.");
        this.gate.ensure();
      },
      onDismissed: () => {
        this.trace("Permission guidance dismissed.");
      },
    });
    this.grantCoordinator.beginGrantFlow();
  }

  onMonitorActive(): void {
    console.log("popzlip daemon active: listening for text selections.");
    const coordinator = this.grantCoordinator;
    if (coordinator === null) return;
    if (coordinator.phase === "presentingGuidance") coordinator.poll();
    else if (coordinator.phase === "dismissed") pzGuidancePanelHide();
  }

  onEvent(kind: number, x: number, y: number, detail: number): void {
    const outcome = this.session.onEvent(kind, x, y, detail);
    if (outcome.dismiss) this.dismiss();
    if (outcome.grabSeq === null) return;
    this.trace(`select gesture at ${x.toFixed(0)},${y.toFixed(0)}`);
    this.pendingX = x;
    this.pendingY = y;
    this.mouseUpAt = pzNowMs();
    pzSchedule(this.opts.grabDelayMs, encodeTimer(TIMER_GRAB, outcome.grabSeq));
  }

  onTimer(timerId: number): void {
    const kind = timerKind(timerId);
    const seq = timerSeq(timerId);
    if (kind === TIMER_EXIT) process.exit(0);
    if (kind === TIMER_PRESS && !(this.session.visible && pzPanelPress(this.opts.pressIndex))) {
      this.trace("no button to press");
    }
    if (kind === TIMER_UNMONITORED_DISMISS && this.session.isShowing(seq) && !this.gate.active) this.dismiss();
    if (kind !== TIMER_GRAB || !this.session.takeGrab(seq)) return;
    const grabStart = pzNowMs();
    const text = grabSelection();
    const grabMs = pzNowMs() - grabStart;
    if (text.length === 0) {
      this.trace(`grab ${grabMs.toFixed(2)} ms: no selected text`);
      return;
    }
    this.present(text, this.pendingX, this.pendingY);
    this.trace(
      `grab ${grabMs.toFixed(2)} ms, ${text.length} chars, mouse-up to popup ${(pzNowMs() - this.mouseUpAt).toFixed(2)} ms, rss ${(pzRssBytes() / 1048576).toFixed(1)} MB`,
    );
  }

  present(text: string, x: number, y: number): void {
    const ids = popupActionIds(this.cfg);
    const shown = filterActions(getActionsForSelection(text, true, ids), ids);
    if (shown.length === 0) return;
    this.selectedText = text;
    this.actions = shown;
    const theme = this.theme;
    const layout = layoutPopup(shown, theme, (s: string) => pzTextWidth(s, theme.fontSize, false));
    const placement = calculatePlacement({ x, y, width: 1, height: 1 }, layout.width, layout.height, {
      width: pzScreenWidth(),
      height: pzScreenHeight(),
      menuBarHeight: pzMenuBarHeight(),
      margin: 12,
    });
    pzPanelSetFrame(placement.x, placement.y, layout.width, layout.height);
    pzPanelClear();
    const sep = theme.separator;
    for (const s of layout.separators) pzPanelAddSeparator(s.x, s.y, s.height, sep.r, sep.g, sep.b, sep.a);
    for (const b of layout.buttons)
      pzPanelAddButton(b.actionIndex, b.label, b.x, b.y, b.width, b.height, theme.fontSize);
    pzPanelShow();
    const showSeq = this.session.show({ x: placement.x, y: placement.y, width: layout.width, height: layout.height });
    if (!this.gate.active) pzSchedule(UNMONITORED_DISMISS_MS, encodeTimer(TIMER_UNMONITORED_DISMISS, showSeq));
  }

  onClick(index: number): void {
    const act = this.actions[index];
    if (act === undefined) return;
    const result = executeAction(act, this.selectedText, this.cfg, nativeSystem);
    this.trace(`${act.id}: ${result}`);
    this.dismiss();
  }

  dismiss(): void {
    pzPanelHide();
    this.session.hide();
  }
}
