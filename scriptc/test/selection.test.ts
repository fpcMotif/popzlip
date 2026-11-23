import { describe, expect, test } from "bun:test";
import { KEY_DOWN, KEY_ESCAPE, MOUSE_DOWN, MOUSE_DRAGGED, MOUSE_UP, SCROLL } from "../src/gesture.ts";
import { MonitorGate } from "../src/monitor-gate.ts";
import {
  encodeTimer,
  SelectionSession,
  TIMER_EXIT,
  TIMER_GRAB,
  TIMER_UNMONITORED_DISMISS,
  timerKind,
  timerSeq,
} from "../src/selection-session.ts";

const POPUP = { x: 200, y: 100, width: 160, height: 30 };

function dragSelect(session: SelectionSession, fromX: number, toX: number, y: number): number | null {
  session.onEvent(MOUSE_DOWN, fromX, y, 0);
  session.onEvent(MOUSE_DRAGGED, (fromX + toX) / 2, y, 0);
  session.onEvent(MOUSE_DRAGGED, toX, y, 0);
  return session.onEvent(MOUSE_UP, toX, y, 1).grabSeq;
}

describe("timer ids", () => {
  test("carry a kind and a sequence number through one integer", () => {
    const id = encodeTimer(TIMER_GRAB, 41);
    expect(timerKind(id)).toBe(TIMER_GRAB);
    expect(timerSeq(id)).toBe(41);
    expect(timerKind(encodeTimer(TIMER_EXIT, 0))).toBe(TIMER_EXIT);
    expect(timerKind(encodeTimer(TIMER_UNMONITORED_DISMISS, 7))).toBe(TIMER_UNMONITORED_DISMISS);
  });
});

describe("SelectionSession grab scheduling", () => {
  test("a drag selection arms one grab that runs once", () => {
    const session = new SelectionSession();
    const seq = dragSelect(session, 10, 60, 400);
    expect(seq).not.toBeNull();
    expect(session.takeGrab(seq as number)).toBe(true);
    expect(session.takeGrab(seq as number)).toBe(false);
  });

  test("a new press cancels the grab that the previous release scheduled", () => {
    const session = new SelectionSession();
    const seq = dragSelect(session, 10, 60, 400) as number;
    session.onEvent(MOUSE_DOWN, 300, 300, 0);
    expect(session.takeGrab(seq)).toBe(false);
  });

  test("only the newest of two scheduled grabs runs", () => {
    const session = new SelectionSession();
    const first = dragSelect(session, 10, 60, 400) as number;
    session.onEvent(MOUSE_DOWN, 60, 400, 0);
    const second = session.onEvent(MOUSE_UP, 60, 400, 2).grabSeq as number;
    expect(second).not.toBe(first);
    expect(session.takeGrab(first)).toBe(false);
    expect(session.takeGrab(second)).toBe(true);
  });
});

describe("SelectionSession popup", () => {
  test("a press outside the popup, a scroll, or Escape dismisses it", () => {
    const session = new SelectionSession();
    session.show(POPUP);
    expect(session.onEvent(MOUSE_DOWN, 10, 10, 0).dismiss).toBe(true);
    expect(session.onEvent(SCROLL, 250, 110, 0).dismiss).toBe(true);
    expect(session.onEvent(KEY_DOWN, 0, 0, KEY_ESCAPE).dismiss).toBe(true);
    expect(session.onEvent(KEY_DOWN, 0, 0, 0x00).dismiss).toBe(false);
  });

  test("nothing dismisses a hidden popup", () => {
    const session = new SelectionSession();
    expect(session.onEvent(MOUSE_DOWN, 10, 10, 0).dismiss).toBe(false);
    expect(session.onEvent(SCROLL, 10, 10, 0).dismiss).toBe(false);
  });

  test("a jittery press on a popup button does not count as a new text selection", () => {
    const session = new SelectionSession();
    session.show(POPUP);
    expect(session.onEvent(MOUSE_DOWN, 210, 110, 0).dismiss).toBe(false);
    session.onEvent(MOUSE_DRAGGED, 213, 110, 0);
    session.onEvent(MOUSE_DRAGGED, 216, 110, 0);
    session.hide();
    expect(session.onEvent(MOUSE_UP, 216, 110, 1).grabSeq).toBeNull();
  });

  test("a double click on a popup button does not count as a new text selection", () => {
    const session = new SelectionSession();
    session.show(POPUP);
    session.onEvent(MOUSE_DOWN, 210, 110, 0);
    expect(session.onEvent(MOUSE_UP, 210, 110, 2).grabSeq).toBeNull();
  });

  test("a presentation is current until the popup hides or shows again", () => {
    const session = new SelectionSession();
    const first = session.show(POPUP);
    expect(session.isShowing(first)).toBe(true);
    const second = session.show(POPUP);
    expect(session.isShowing(first)).toBe(false);
    expect(session.isShowing(second)).toBe(true);
    session.hide();
    expect(session.isShowing(second)).toBe(false);
  });
});

function makeGate(state: { trusted: boolean; tapWorks: boolean }) {
  const pending: (() => void)[] = [];
  const log = { starts: 0, activations: 0 };
  const gate = new MonitorGate({
    isTrusted: () => state.trusted,
    startMonitor: () => {
      log.starts++;
      return state.tapWorks;
    },
    schedule: (_delayMs, run) => pending.push(run),
    onActive: () => {
      log.activations++;
    },
  });
  return { gate, pending, log };
}

describe("MonitorGate", () => {
  test("starts the monitor at once when access is already granted", () => {
    const { gate, pending, log } = makeGate({ trusted: true, tapWorks: true });
    expect(gate.ensure()).toBe(true);
    expect(gate.active).toBe(true);
    expect(log.activations).toBe(1);
    expect(pending.length).toBe(0);
  });

  test("does not create an event tap while access is missing", () => {
    const { gate, log } = makeGate({ trusted: false, tapWorks: true });
    expect(gate.ensure()).toBe(false);
    expect(log.starts).toBe(0);
  });

  test("starts the monitor when access arrives after the guidance was dismissed", () => {
    const state = { trusted: false, tapWorks: true };
    const { gate, pending, log } = makeGate(state);
    gate.ensure();
    pending.shift()?.();
    expect(gate.active).toBe(false);
    expect(pending.length).toBe(1);

    state.trusted = true;
    pending.shift()?.();
    expect(gate.active).toBe(true);
    expect(log.activations).toBe(1);
    expect(pending.length).toBe(0);
  });

  test("retries when access is granted but the event tap fails to start", () => {
    const state = { trusted: true, tapWorks: false };
    const { gate, pending, log } = makeGate(state);
    expect(gate.ensure()).toBe(false);
    state.tapWorks = true;
    pending.shift()?.();
    expect(gate.active).toBe(true);
    expect(log.starts).toBe(2);
  });

  test("keeps one retry chain and one monitor however often it is asked", () => {
    const state = { trusted: false, tapWorks: true };
    const { gate, pending, log } = makeGate(state);
    gate.ensure();
    gate.ensure();
    gate.ensure();
    expect(pending.length).toBe(1);

    state.trusted = true;
    gate.ensure();
    gate.ensure();
    pending.shift()?.();
    expect(log.starts).toBe(1);
    expect(log.activations).toBe(1);
    expect(pending.length).toBe(0);
  });
});
