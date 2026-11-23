import { GestureTracker, KEY_DOWN, KEY_ESCAPE, MOUSE_DOWN, SCROLL } from "./gesture.ts";
import { rectContains } from "./placement.ts";
import type { Rect } from "./types.ts";

export const TIMER_GRAB = 1;
export const TIMER_EXIT = 2;
export const TIMER_PRESS = 3;
export const TIMER_UNMONITORED_DISMISS = 4;

const TIMER_KIND_SLOTS = 16;
const SEQ_LIMIT = 1 << 26;

export function encodeTimer(kind: number, seq: number): number {
  return kind + TIMER_KIND_SLOTS * seq;
}

export function timerKind(timerId: number): number {
  return timerId % TIMER_KIND_SLOTS;
}

export function timerSeq(timerId: number): number {
  return Math.floor(timerId / TIMER_KIND_SLOTS);
}

export interface EventOutcome {
  dismiss: boolean;
  grabSeq: number | null;
}

export class SelectionSession {
  visible = false;
  frame: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private gesture = new GestureTracker();
  private grabSeq = 0;
  private grabArmed = false;
  private pressInPopup = false;
  private showSeq = 0;

  onEvent(kind: number, x: number, y: number, detail: number): EventOutcome {
    const inPopup = this.visible && rectContains(this.frame, x, y);
    const dismiss = this.visible && this.dismisses(kind, detail, inPopup);
    if (kind === MOUSE_DOWN) {
      this.pressInPopup = inPopup;
      this.grabArmed = false;
    }
    const selected = this.gesture.handle(kind, x, y, detail) === "select" && !this.pressInPopup;
    if (!selected) return { dismiss, grabSeq: null };
    this.grabSeq = (this.grabSeq + 1) % SEQ_LIMIT;
    this.grabArmed = true;
    return { dismiss, grabSeq: this.grabSeq };
  }

  takeGrab(seq: number): boolean {
    if (!this.grabArmed || seq !== this.grabSeq) return false;
    this.grabArmed = false;
    return true;
  }

  show(frame: Rect): number {
    this.frame = frame;
    this.visible = true;
    this.showSeq = (this.showSeq + 1) % SEQ_LIMIT;
    return this.showSeq;
  }

  hide(): void {
    this.visible = false;
  }

  isShowing(seq: number): boolean {
    return this.visible && seq === this.showSeq;
  }

  private dismisses(kind: number, detail: number, inPopup: boolean): boolean {
    if (kind === MOUSE_DOWN) return !inPopup;
    if (kind === SCROLL) return true;
    return kind === KEY_DOWN && detail === KEY_ESCAPE;
  }
}
