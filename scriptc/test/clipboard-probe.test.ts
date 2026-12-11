import { describe, expect, test } from "bun:test";
import {
  type GrabPort,
  grabSelectionWith,
  sanitizeNonNegativeInt,
  sanitizeNonNegativeMs,
} from "../src/executor.ts";

interface Clip {
  kind: "text" | "image";
  data: string;
}

interface Write {
  atMs: number;
  clip: Clip;
}

const text = (data: string): Clip => ({ kind: "text", data });
const image = (data: string): Clip => ({ kind: "image", data });

class FakePasteboard implements GrabPort {
  count = 100;
  elapsedMs = 0;
  saved: Clip | null = null;
  pending: Write[] = [];
  copyDuringPress: Clip | null = null;
  writeOnRead: Clip | null = null;

  constructor(public clip: Clip) {}

  write(clip: Clip): void {
    this.clip = clip;
    this.count += 1;
  }

  later(atMs: number, clip: Clip): this {
    this.pending.push({ atMs, clip });
    return this;
  }

  flush(): void {
    for (const w of this.pending) this.write(w.clip);
    this.pending = [];
  }

  frontmostPid(): number {
    return 1327;
  }

  selfPid(): number {
    return 48286;
  }

  axSelectedText(): string {
    return "";
  }

  pressCopyMenu(): number {
    this.saved = this.clip;
    if (this.copyDuringPress !== null) this.write(this.copyDuringPress);
    return 1;
  }

  pbChangeCount(): number {
    return this.count;
  }

  pbSnapshot(): void {
    this.saved = this.clip;
  }

  pbRestoreIfUnchanged(expected: number): boolean {
    const saved = this.saved;
    this.saved = null;
    if (saved === null || this.count !== expected) return false;
    this.write(saved);
    return true;
  }

  readClipboard(): string {
    const read = this.clip.kind === "text" ? this.clip.data : "";
    if (this.writeOnRead !== null) this.write(this.writeOnRead);
    return read;
  }

  sleepMs(ms: number): void {
    this.elapsedMs += ms;
    const due = this.pending.filter((w) => w.atMs <= this.elapsedMs);
    this.pending = this.pending.filter((w) => w.atMs > this.elapsedMs);
    for (const w of due) this.write(w.clip);
  }
}

describe("clipboard probe ownership", () => {
  test("an image on the clipboard survives a probe whose Copy writes an image", () => {
    const pb = new FakePasteboard(image("user screenshot"));
    pb.copyDuringPress = image("selected picture");
    expect(grabSelectionWith(pb)).toBe("");
    expect(pb.clip).toEqual(image("user screenshot"));
  });

  test("an image on the clipboard survives a probe whose Copy writes text", () => {
    const pb = new FakePasteboard(image("user screenshot"));
    pb.copyDuringPress = text("selected words");
    expect(grabSelectionWith(pb)).toBe("selected words");
    expect(pb.clip).toEqual(image("user screenshot"));
  });

  test("a write from another program just after the probe's Copy is kept", () => {
    const pb = new FakePasteboard(text("user text")).later(5, text("other program"));
    pb.copyDuringPress = text("selected words");
    expect(grabSelectionWith(pb)).toBe("selected words");
    pb.flush();
    expect(pb.clip).toEqual(text("other program"));
  });

  test("a write that lands between the read and the restore is kept", () => {
    const pb = new FakePasteboard(text("user text"));
    pb.copyDuringPress = text("selected words");
    pb.writeOnRead = image("screenshot");
    expect(grabSelectionWith(pb)).toBe("selected words");
    expect(pb.clip).toEqual(image("screenshot"));
  });

  test("a late Copy in another process is restored when nothing else wrote", () => {
    const pb = new FakePasteboard(image("user screenshot")).later(110, text("selected web text"));
    expect(grabSelectionWith(pb)).toBe("selected web text");
    expect(pb.clip).toEqual(image("user screenshot"));
  });

  test("a late Copy is not restored over a write that lands during the read", () => {
    const pb = new FakePasteboard(text("user text")).later(20, text("selected web text"));
    pb.writeOnRead = image("screenshot");
    expect(grabSelectionWith(pb)).toBe("selected web text");
    expect(pb.clip).toEqual(image("screenshot"));
  });

  test("an image another program writes while the probe waits is kept", () => {
    const pb = new FakePasteboard(text("user text")).later(15, image("screenshot"));
    expect(grabSelectionWith(pb)).toBe("");
    expect(pb.clip).toEqual(image("screenshot"));
  });
});

describe("timing-budget sanitization helpers", () => {
  test("sanitizeNonNegativeInt floors finite non-negative counts and rejects NaN, infinities, and negatives", () => {
    expect(sanitizeNonNegativeInt(undefined, 25)).toBe(25);
    expect(sanitizeNonNegativeInt(Number.NaN, 25)).toBe(25);
    expect(sanitizeNonNegativeInt(Number.POSITIVE_INFINITY, 25)).toBe(25);
    expect(sanitizeNonNegativeInt(Number.NEGATIVE_INFINITY, 25)).toBe(25);
    expect(sanitizeNonNegativeInt(-5, 25)).toBe(0);
    expect(sanitizeNonNegativeInt(-0, 25)).toBe(0);
    expect(sanitizeNonNegativeInt(0, 25)).toBe(0);
    expect(sanitizeNonNegativeInt(2.9, 25)).toBe(2);
    expect(sanitizeNonNegativeInt(7, 25)).toBe(7);
    expect(sanitizeNonNegativeInt(Number.NaN, Number.POSITIVE_INFINITY)).toBe(0);
    expect(sanitizeNonNegativeInt(undefined, 4.8)).toBe(4);
  });

  test("sanitizeNonNegativeMs clamps negatives to 0, preserves finite fractional ms, and falls back on non-finite", () => {
    expect(sanitizeNonNegativeMs(undefined, 5)).toBe(5);
    expect(sanitizeNonNegativeMs(Number.NaN, 5)).toBe(5);
    expect(sanitizeNonNegativeMs(Number.POSITIVE_INFINITY, 5)).toBe(5);
    expect(sanitizeNonNegativeMs(Number.NEGATIVE_INFINITY, 5)).toBe(5);
    expect(sanitizeNonNegativeMs(-5, 5)).toBe(0);
    expect(sanitizeNonNegativeMs(-0, 5)).toBe(0);
    expect(sanitizeNonNegativeMs(0, 5)).toBe(0);
    expect(sanitizeNonNegativeMs(2.9, 5)).toBe(2.9);
    expect(sanitizeNonNegativeMs(12, 5)).toBe(12);
    expect(sanitizeNonNegativeMs(Number.NaN, Number.NaN)).toBe(0);
    expect(sanitizeNonNegativeMs(undefined, -3)).toBe(0);
  });
});
