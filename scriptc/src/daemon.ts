import { filterActions, getActionsForSelection } from "./actions.ts";
import { type Config, popupActionIds } from "./config.ts";
import { executeAction, type SystemPort } from "./executor.ts";
import { GestureTracker, GrabGenerationTracker, KEY_DOWN, KEY_ESCAPE, MOUSE_DOWN, SCROLL } from "./gesture.ts";
import { AccessibilityGrantCoordinator, type GuidancePort, type Schedule } from "./permission.ts";
import { calculatePlacement, rectContains } from "./placement.ts";
import { layoutPopup, type Theme, themeFor } from "./popup.ts";
import type { Action, DaemonTimerId, Rect } from "./types.ts";
import { BYTES_PER_MIB } from "./version.ts";

export const GRAB_DELAY_MS = 45;
export const PRESS_DELAY_MS = 300;
export const TIMER_EXIT: DaemonTimerId = 2;
export const TIMER_PRESS: DaemonTimerId = 3;
export const TIMER_GRAB_BASE = 1000;

export interface DaemonOptions {
  simulateText: string;
  trace: boolean;
  exitAfterShowMs: number;
  pressIndex: number;
}

export interface DaemonPort {
  appInit(): void;
  appRun(): void;
  statusItemCreate(): void;
  setSimulateHandler(handler: (actionId: number) => void): void;
  panelCreate(radius: number, r: number, g: number, b: number, a: number): void;
  panelSetLabelColor(r: number, g: number, b: number, a: number): void;
  setClickHandler(handler: (index: number) => void): void;
  setTimerHandler(handler: (timerId: number) => void): void;
  monitorStart(handler: (kind: number, x: number, y: number, detail: number) => void): boolean;
  settingsShow(): void;
  schedule(delayMs: number, timerId: number): void;
  nowMs(): number;
  rssBytes(): number;
  screenWidth(): number;
  screenHeight(): number;
  menuBarHeight(): number;
  textWidth(text: string, size: number, bold: boolean): number;
  panelSetFrame(x: number, y: number, width: number, height: number): void;
  panelClear(): void;
  panelAddSeparator(x: number, y: number, height: number, r: number, g: number, b: number, a: number): void;
  panelAddButton(
    actionIndex: number,
    label: string,
    x: number,
    y: number,
    width: number,
    height: number,
    fontSize: number,
  ): void;
  panelShow(): void;
  panelHide(): void;
  panelPress(actionIndex: number): boolean;
  grabSelection(): string;
  system: SystemPort;
  guidancePort?: GuidancePort;
  guidanceSchedule?: Schedule;
  exit(code: number): void;
}

let defaultDaemonPort: DaemonPort | null = null;

export function setDefaultDaemonPort(port: DaemonPort): void {
  defaultDaemonPort = port;
}

export class Daemon {
  cfg: Config;
  theme: Theme;
  opts: DaemonOptions;
  gesture = new GestureTracker();
  grabGen = new GrabGenerationTracker();
  actions: Action[] = [];
  selectedText = "";
  frame: Rect = { x: 0, y: 0, width: 0, height: 0 };
  visible = false;
  pendingX = 0;
  pendingY = 0;
  mouseUpAt = 0;
  monitorActive = false;
  grantCoordinator: AccessibilityGrantCoordinator | null = null;
  private port: DaemonPort | null;

  constructor(cfg: Config, opts: DaemonOptions, port?: DaemonPort) {
    this.cfg = cfg;
    this.theme = themeFor(cfg.theme);
    this.opts = opts;
    this.port = port ?? defaultDaemonPort;
  }

  private activePort(): DaemonPort {
    const port = this.port ?? defaultDaemonPort;
    if (port === null) throw new Error("DaemonPort is not configured");
    return port;
  }

  trace(message: string): void {
    if (this.opts.trace) console.error(`[popzlip] ${message}`);
  }

  start(): void {
    const port = this.activePort();
    const startedAt = port.nowMs();
    port.appInit();
    port.statusItemCreate();
    port.setSimulateHandler((_actionId: number) => {
      this.grabGen.invalidate();
      this.present("Popzlip selection test", port.screenWidth() / 2, port.screenHeight() / 2);
    });
    const bg = this.theme.background;
    port.panelCreate(this.theme.radius, bg.r, bg.g, bg.b, bg.a);
    const label = this.theme.label;
    port.panelSetLabelColor(label.r, label.g, label.b, label.a);
    port.setClickHandler((index: number) => this.onClick(index));
    port.setTimerHandler((timerId: number) => this.onTimer(timerId));

    if (this.opts.simulateText.length > 0) {
      this.grabGen.invalidate();
      this.present(this.opts.simulateText, port.screenWidth() / 2, port.screenHeight() / 2);
      this.trace(`startup to popup: ${(port.nowMs() - startedAt).toFixed(2)} ms`);
    } else if (
      port.monitorStart((kind: number, x: number, y: number, detail: number) => this.onEvent(kind, x, y, detail))
    ) {
      this.monitorActive = true;
      console.log("popzlip daemon active: listening for text selections.");
    } else {
      this.beginPermissionFlow(port);
    }
    if (this.opts.pressIndex >= 0) port.schedule(PRESS_DELAY_MS, TIMER_PRESS);
    if (this.opts.exitAfterShowMs > 0) port.schedule(this.opts.exitAfterShowMs, TIMER_EXIT);
    port.appRun();
  }

  private beginPermissionFlow(port: DaemonPort): void {
    console.log("Accessibility access required. Presenting Settings and guidance HUD...");
    port.settingsShow();
    this.grantCoordinator = new AccessibilityGrantCoordinator({
      port: port.guidancePort,
      schedule: port.guidanceSchedule,
      onGranted: () => {
        console.log("Accessibility access granted.");
        if (
          !this.monitorActive &&
          port.monitorStart((kind: number, x: number, y: number, detail: number) => this.onEvent(kind, x, y, detail))
        ) {
          this.monitorActive = true;
          console.log("popzlip daemon active: listening for text selections.");
        }
      },
      onDismissed: () => {
        this.trace("Permission guidance dismissed.");
      },
    });
    this.grantCoordinator.beginGrantFlow();
  }

  private handleCancelEvent(kind: number, x: number, y: number, detail: number): void {
    if (kind === MOUSE_DOWN) {
      if (this.visible && !rectContains(this.frame, x, y)) this.dismiss();
      else this.grabGen.invalidate();
      return;
    }
    if (kind === SCROLL || (kind === KEY_DOWN && detail === KEY_ESCAPE)) {
      if (this.visible) this.dismiss();
      else this.grabGen.invalidate();
    }
  }

  onEvent(kind: number, x: number, y: number, detail: number): void {
    this.handleCancelEvent(kind, x, y, detail);
    if (this.gesture.handle(kind, x, y, detail) === "select") {
      const port = this.activePort();
      const gen = this.grabGen.next();
      this.trace(`select gesture at ${x.toFixed(0)},${y.toFixed(0)} (gen ${gen})`);
      this.pendingX = x;
      this.pendingY = y;
      this.mouseUpAt = port.nowMs();
      port.schedule(GRAB_DELAY_MS, TIMER_GRAB_BASE + gen);
    }
  }

  onTimer(timerId: number): void {
    const port = this.activePort();
    if (timerId === TIMER_EXIT) {
      port.exit(0);
      return;
    }
    if (timerId === TIMER_PRESS) {
      if (!port.panelPress(this.opts.pressIndex)) this.trace("no button to press");
      return;
    }
    if (timerId <= TIMER_GRAB_BASE) return;
    const gen = timerId - TIMER_GRAB_BASE;
    if (this.grabGen.isStale(gen)) {
      this.trace(`drop stale grab gen ${gen} (current ${this.grabGen.current()})`);
      return;
    }
    const grabStart = port.nowMs();
    const text = port.grabSelection();
    const grabMs = port.nowMs() - grabStart;
    if (this.grabGen.isStale(gen)) return;
    if (text.length === 0) {
      this.trace(`grab ${grabMs.toFixed(2)} ms: no selected text`);
      return;
    }
    this.present(text, this.pendingX, this.pendingY);
    this.trace(
      `grab ${grabMs.toFixed(2)} ms, mouse-up to popup ${(port.nowMs() - this.mouseUpAt).toFixed(2)} ms, rss ${(port.rssBytes() / BYTES_PER_MIB).toFixed(1)} MB`,
    );
  }

  present(text: string, x: number, y: number): void {
    const all = getActionsForSelection(text, true);
    const shown = filterActions(all, popupActionIds(this.cfg));
    if (shown.length === 0) return;
    const port = this.activePort();
    this.selectedText = text;
    this.actions = shown;
    const theme = this.theme;
    const layout = layoutPopup(shown, theme, (s: string) => port.textWidth(s, theme.fontSize, false));
    const placement = calculatePlacement({ x, y, width: 1, height: 1 }, layout.width, layout.height, {
      width: port.screenWidth(),
      height: port.screenHeight(),
      menuBarHeight: port.menuBarHeight(),
      margin: 12,
    });
    port.panelSetFrame(placement.x, placement.y, layout.width, layout.height);
    port.panelClear();
    const sep = theme.separator;
    for (const s of layout.separators) port.panelAddSeparator(s.x, s.y, s.height, sep.r, sep.g, sep.b, sep.a);
    for (const b of layout.buttons) {
      port.panelAddButton(b.actionIndex, b.label, b.x, b.y, b.width, b.height, theme.fontSize);
    }
    port.panelShow();
    this.frame = { x: placement.x, y: placement.y, width: layout.width, height: layout.height };
    this.visible = true;
  }

  onClick(index: number): void {
    const act = this.actions[index];
    if (act === undefined) return;
    const result = executeAction(act, this.selectedText, this.cfg, this.activePort().system);
    this.trace(`${act.id}: ${result}`);
    this.dismiss();
  }

  dismiss(): void {
    this.grabGen.invalidate();
    this.activePort().panelHide();
    this.visible = false;
  }
}
