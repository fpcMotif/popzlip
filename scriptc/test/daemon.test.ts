import { describe, expect, test } from "bun:test";
import { defaultConfig } from "../src/config.ts";
import {
  Daemon,
  type DaemonOptions,
  type DaemonPort,
  GRAB_DELAY_MS,
  PRESS_DELAY_MS,
  TIMER_EXIT,
  TIMER_GRAB_BASE,
  TIMER_PRESS,
} from "../src/daemon.ts";
import type { SystemPort } from "../src/executor.ts";
import {
  GrabGenerationTracker,
  KEY_DOWN,
  KEY_ESCAPE,
  MOUSE_DOWN,
  MOUSE_DRAGGED,
  MOUSE_UP,
  SCROLL,
} from "../src/gesture.ts";

interface ScheduledTimer {
  delayMs: number;
  timerId: number;
}

class FakeDaemonPort implements DaemonPort {
  now = 100;
  rss = 16 * 1024 * 1024;
  width = 1440;
  height = 900;
  menuBar = 25;
  monitorStarts = true;
  nextGrabText = "selected text";
  onGrabHook: (() => void) | null = null;
  scheduled: ScheduledTimer[] = [];
  grabCalls = 0;
  panelShowCalls = 0;
  panelHideCalls = 0;
  panelPressCalls: number[] = [];
  panelFrames: { x: number; y: number; width: number; height: number }[] = [];
  exitCodes: number[] = [];
  clipboard = "";
  simulateHandler: ((actionId: number) => void) | null = null;
  clickHandler: ((index: number) => void) | null = null;
  timerHandler: ((timerId: number) => void) | null = null;
  eventHandler: ((kind: number, x: number, y: number, detail: number) => void) | null = null;

  system: SystemPort = {
    readClipboard: () => this.clipboard,
    writeClipboard: (text: string) => {
      this.clipboard = text;
    },
    openUrl: () => true,
    runAppleScript: () => true,
    runShell: () => true,
  };

  appInit(): void {
    this.now += 1;
  }
  appRun(): void {
    this.now += 1;
  }
  statusItemCreate(): void {
    this.now += 1;
  }
  setSimulateHandler(handler: (actionId: number) => void): void {
    this.simulateHandler = handler;
  }
  panelCreate(): void {
    this.now += 1;
  }
  panelSetLabelColor(): void {
    this.now += 1;
  }
  setClickHandler(handler: (index: number) => void): void {
    this.clickHandler = handler;
  }
  setTimerHandler(handler: (timerId: number) => void): void {
    this.timerHandler = handler;
  }
  monitorStart(handler: (kind: number, x: number, y: number, detail: number) => void): boolean {
    this.eventHandler = handler;
    return this.monitorStarts;
  }
  settingsShow(): void {
    this.now += 1;
  }
  schedule(delayMs: number, timerId: number): void {
    this.scheduled.push({ delayMs, timerId });
  }
  nowMs(): number {
    return this.now;
  }
  rssBytes(): number {
    return this.rss;
  }
  screenWidth(): number {
    return this.width;
  }
  screenHeight(): number {
    return this.height;
  }
  menuBarHeight(): number {
    return this.menuBar;
  }
  textWidth(text: string): number {
    return text.length * 8;
  }
  panelSetFrame(x: number, y: number, width: number, height: number): void {
    this.panelFrames.push({ x, y, width, height });
  }
  panelClear(): void {
    this.now += 1;
  }
  panelAddSeparator(): void {
    this.now += 1;
  }
  panelAddButton(): void {
    this.now += 1;
  }
  panelShow(): void {
    this.panelShowCalls += 1;
  }
  panelHide(): void {
    this.panelHideCalls += 1;
  }
  panelPress(actionIndex: number): boolean {
    this.panelPressCalls.push(actionIndex);
    return true;
  }
  grabSelection(): string {
    this.grabCalls += 1;
    this.onGrabHook?.();
    return this.nextGrabText;
  }
  exit(code: number): void {
    this.exitCodes.push(code);
  }
}

function defaultOpts(overrides: Partial<DaemonOptions> = {}): DaemonOptions {
  return {
    simulateText: "",
    trace: false,
    exitAfterShowMs: 0,
    pressIndex: -1,
    ...overrides,
  };
}

function dragSelect(daemon: Daemon, startX: number, startY: number, endX: number, endY: number): void {
  daemon.onEvent(MOUSE_DOWN, startX, startY, 0);
  daemon.onEvent(MOUSE_DRAGGED, (startX + endX) / 2, (startY + endY) / 2, 0);
  daemon.onEvent(MOUSE_DRAGGED, endX, endY, 0);
  daemon.onEvent(MOUSE_UP, endX, endY, 1);
}

describe("GrabGenerationTracker", () => {
  test("starts inactive at 0, advances monotonically on next/invalidate, and flags stale generations", () => {
    const tracker = new GrabGenerationTracker();
    expect(tracker.current()).toBe(0);
    expect(tracker.isStale(0)).toBe(true);
    expect(tracker.isStale(1)).toBe(true);

    const g1 = tracker.next();
    expect(g1).toBe(1);
    expect(tracker.current()).toBe(1);
    expect(tracker.isStale(g1)).toBe(false);
    expect(tracker.isStale(0)).toBe(true);

    const g2 = tracker.next();
    expect(g2).toBe(2);
    expect(tracker.current()).toBe(2);
    expect(tracker.isStale(g1)).toBe(true);
    expect(tracker.isStale(g2)).toBe(false);

    const inv = tracker.invalidate();
    expect(inv).toBeGreaterThan(g2);
    expect(tracker.current()).toBe(inv);
    expect(tracker.isStale(g2)).toBe(true);
    expect(tracker.isStale(inv)).toBe(true);

    const g3 = tracker.next();
    expect(g3).toBeGreaterThan(inv);
    expect(tracker.isStale(g3)).toBe(false);
    expect(tracker.isStale(g2)).toBe(true);
  });
});

describe("Daemon generation-tagged grab timers with FakeDaemonPort", () => {
  test("rapid consecutive selection gestures schedule unique timer IDs and drop stale timers", () => {
    const port = new FakeDaemonPort();
    const daemon = new Daemon(defaultConfig(), defaultOpts(), port);
    daemon.start();

    dragSelect(daemon, 100, 100, 140, 100);
    dragSelect(daemon, 500, 300, 560, 300);

    expect(port.scheduled).toHaveLength(2);
    const first = port.scheduled[0];
    const second = port.scheduled[1];
    expect(first?.delayMs).toBe(GRAB_DELAY_MS);
    expect(second?.delayMs).toBe(GRAB_DELAY_MS);
    expect(first?.timerId).toBeGreaterThan(TIMER_GRAB_BASE);
    expect(second?.timerId).toBeGreaterThan(first?.timerId ?? 0);

    // Firing the older timer must drop without grabbing or presenting.
    port.timerHandler?.(first?.timerId ?? 0);
    expect(port.grabCalls).toBe(0);
    expect(port.panelShowCalls).toBe(0);
    expect(daemon.visible).toBe(false);

    // Firing the latest timer grabs and presents at the latest coordinates.
    port.nextGrabText = "second selection";
    port.timerHandler?.(second?.timerId ?? 0);
    expect(port.grabCalls).toBe(1);
    expect(port.panelShowCalls).toBe(1);
    expect(daemon.visible).toBe(true);
    expect(daemon.selectedText).toBe("second selection");
    expect(daemon.pendingX).toBe(560);
    expect(daemon.pendingY).toBe(300);
  });

  test("back-to-back double clicks without MOUSE_DOWN still supersede older timers even if dropped/reordered", () => {
    const port = new FakeDaemonPort();
    const daemon = new Daemon(defaultConfig(), defaultOpts(), port);

    daemon.onEvent(MOUSE_UP, 200, 200, 2);
    daemon.onEvent(MOUSE_UP, 400, 250, 3);
    expect(port.scheduled).toHaveLength(2);
    const id1 = port.scheduled[0]?.timerId ?? 0;
    const id2 = port.scheduled[1]?.timerId ?? 0;
    expect(id2).toBe(id1 + 1);

    // Simulate OS dropping id1 and delivering only id2: still matches exact generation.
    port.nextGrabText = "triple click text";
    daemon.onTimer(id2);
    expect(port.grabCalls).toBe(1);
    expect(daemon.selectedText).toBe("triple click text");

    // Late arrival of id1 afterwards is still rejected.
    daemon.onTimer(id1);
    expect(port.grabCalls).toBe(1);
    expect(port.panelShowCalls).toBe(1);
  });

  test("SCROLL, KEY_ESCAPE, MOUSE_DOWN, dismiss(), and simulate handler all invalidate pending grabs", () => {
    const cases: { name: string; cancel: (daemon: Daemon, port: FakeDaemonPort) => void; expectShow: number }[] = [
      {
        name: "SCROLL",
        cancel: (d) => d.onEvent(SCROLL, 200, 200, 0),
        expectShow: 0,
      },
      {
        name: "KEY_ESCAPE",
        cancel: (d) => d.onEvent(KEY_DOWN, 0, 0, KEY_ESCAPE),
        expectShow: 0,
      },
      {
        name: "MOUSE_DOWN",
        cancel: (d) => d.onEvent(MOUSE_DOWN, 300, 300, 0),
        expectShow: 0,
      },
      {
        name: "dismiss()",
        cancel: (d) => d.dismiss(),
        expectShow: 0,
      },
      {
        name: "simulate handler",
        cancel: (_d, p) => p.simulateHandler?.(0),
        expectShow: 1,
      },
    ];

    for (const tc of cases) {
      const port = new FakeDaemonPort();
      const daemon = new Daemon(defaultConfig(), defaultOpts(), port);
      daemon.start();

      dragSelect(daemon, 100, 200, 180, 200);
      const pendingId = port.scheduled[0]?.timerId ?? 0;
      expect(pendingId).toBeGreaterThan(TIMER_GRAB_BASE);

      tc.cancel(daemon, port);
      port.timerHandler?.(pendingId);

      expect(port.grabCalls).toBe(0);
      expect(port.panelShowCalls).toBe(tc.expectShow);
    }
  });

  test("non-Escape KEY_DOWN does not invalidate a pending grab, while invalidation during grab prevents present", () => {
    const port = new FakeDaemonPort();
    const daemon = new Daemon(defaultConfig(), defaultOpts(), port);
    daemon.start();

    dragSelect(daemon, 100, 200, 160, 200);
    const id1 = port.scheduled[0]?.timerId ?? 0;
    daemon.onEvent(KEY_DOWN, 0, 0, 0x00);
    port.nextGrabText = "kept selection";
    port.timerHandler?.(id1);
    expect(port.grabCalls).toBe(1);
    expect(port.panelShowCalls).toBe(1);
    expect(daemon.selectedText).toBe("kept selection");

    // Invalidation occurring mid-grab drops the stale result before present().
    daemon.dismiss();
    dragSelect(daemon, 200, 200, 260, 200);
    const id2 = port.scheduled[1]?.timerId ?? 0;
    port.onGrabHook = () => {
      daemon.onEvent(SCROLL, 260, 200, 0);
    };
    port.nextGrabText = "stale after scroll";
    port.timerHandler?.(id2);
    expect(port.grabCalls).toBe(2);
    expect(port.panelShowCalls).toBe(1);
    expect(daemon.visible).toBe(false);
  });

  test("handles simulateText startup, press/exit timers, and click execution through DaemonPort", () => {
    const port = new FakeDaemonPort();
    port.clipboard = "before";
    const daemon = new Daemon(
      defaultConfig(),
      defaultOpts({ simulateText: "hello", pressIndex: 0, exitAfterShowMs: 250 }),
      port,
    );
    daemon.start();

    expect(daemon.visible).toBe(true);
    expect(daemon.selectedText).toBe("hello");
    expect(port.scheduled).toEqual([
      { delayMs: PRESS_DELAY_MS, timerId: TIMER_PRESS },
      { delayMs: 250, timerId: TIMER_EXIT },
    ]);

    port.timerHandler?.(TIMER_PRESS);
    expect(port.panelPressCalls).toEqual([0]);

    port.clickHandler?.(0);
    expect(port.clipboard).toBe("before\nhello");
    expect(daemon.visible).toBe(false);

    // Timer IDs at or below TIMER_GRAB_BASE (excluding exit/press) are ignored safely.
    port.timerHandler?.(TIMER_GRAB_BASE);
    port.timerHandler?.(1);
    expect(port.grabCalls).toBe(0);

    port.timerHandler?.(TIMER_EXIT);
    expect(port.exitCodes).toEqual([0]);
  });

  test("visible panel ignores MOUSE_DOWN inside frame, dismisses outside/SCROLL/ESCAPE, and keeps 2-arg constructor", () => {
    const port = new FakeDaemonPort();
    const daemon = new Daemon(defaultConfig(), defaultOpts(), port);
    daemon.present("hello world", 500, 300);
    expect(daemon.visible).toBe(true);

    // Click inside visible frame must not dismiss popup.
    const insideX = daemon.frame.x + 5;
    const insideY = daemon.frame.y + 5;
    daemon.onEvent(MOUSE_DOWN, insideX, insideY, 0);
    expect(daemon.visible).toBe(true);

    // Click outside visible frame dismisses popup.
    daemon.onEvent(MOUSE_DOWN, 1, 1, 0);
    expect(daemon.visible).toBe(false);

    // SCROLL and KEY_ESCAPE dismiss visible popup.
    daemon.present("hello world", 500, 300);
    daemon.onEvent(SCROLL, 500, 300, 0);
    expect(daemon.visible).toBe(false);

    daemon.present("hello world", 500, 300);
    daemon.onEvent(KEY_DOWN, 0, 0, KEY_ESCAPE);
    expect(daemon.visible).toBe(false);

    // Existing 2-argument Daemon(cfg, opts) call signature remains valid.
    const twoArg = new Daemon(defaultConfig(), defaultOpts());
    expect(twoArg.visible).toBe(false);
  });
});
