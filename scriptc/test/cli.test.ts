import { describe, expect, test } from "bun:test";
import { CLI_COMMANDS, CLI_OPTIONS, formatUsage, parseCliArgs } from "../src/cli.ts";
import { CONFIG_KEYS } from "../src/config.ts";
import { CLI_VERSION } from "../src/version.ts";

describe("CLI formatUsage parity", () => {
  test("includes version, every command, every option, and every config key", () => {
    const text = formatUsage();
    expect(text).toContain(`popzlip ${CLI_VERSION}`);
    for (const cmd of CLI_COMMANDS) expect(text).toContain(cmd.usage);
    for (const opt of CLI_OPTIONS) expect(text).toContain(opt.usage);
    for (const key of CONFIG_KEYS) expect(text).toContain(key);
  });
});

describe("parseCliArgs daemon mode", () => {
  test("defaults with empty argv and parses daemon flags in both forms", () => {
    expect(parseCliArgs([])).toEqual({
      ok: true,
      command: { kind: "daemon", simulateText: "", trace: false, exitAfterShowMs: 0, pressIndex: -1 },
    });
    expect(parseCliArgs(["--trace", "-s", "hello", "--exit-after", "250", "--press", "1"])).toEqual({
      ok: true,
      command: { kind: "daemon", simulateText: "hello", trace: true, exitAfterShowMs: 250, pressIndex: 1 },
    });
    expect(parseCliArgs(["--simulate=world", "--exit-after=500", "--press=0"])).toEqual({
      ok: true,
      command: { kind: "daemon", simulateText: "world", trace: false, exitAfterShowMs: 500, pressIndex: 0 },
    });
  });

  test("rejects unknown flags and invalid numeric values", () => {
    expect(parseCliArgs(["--typo"]).ok).toBe(false);
    expect(parseCliArgs(["-z"]).ok).toBe(false);
    expect(parseCliArgs(["unknown-cmd"]).ok).toBe(false);
    expect(parseCliArgs(["--exit-after", "NaN"]).ok).toBe(false);
    expect(parseCliArgs(["--exit-after=-5"]).ok).toBe(false);
    expect(parseCliArgs(["--exit-after"]).ok).toBe(false);
    expect(parseCliArgs(["--press", "1.5"]).ok).toBe(false);
    expect(parseCliArgs(["--press=-1"]).ok).toBe(false);
    expect(parseCliArgs(["--press=abc"]).ok).toBe(false);
    expect(parseCliArgs(["--simulate"]).ok).toBe(false);
  });
});

describe("parseCliArgs subcommands", () => {
  test("scopes daemon flags so subcommand payloads stay intact", () => {
    expect(parseCliArgs(["append", "--trace"])).toEqual({ ok: true, command: { kind: "append", text: "--trace" } });
    expect(parseCliArgs(["actions", "--simulate"])).toEqual({
      ok: true,
      command: { kind: "actions", text: "--simulate" },
    });
    expect(parseCliArgs(["config", "set", "notes_title", "--exit-after"])).toEqual({
      ok: true,
      command: { kind: "config", config: { sub: "set", key: "notes_title", value: "--exit-after" } },
    });
  });

  test("validates config, bench-engine, permissions, settings, mcp, version and help", () => {
    expect(parseCliArgs(["config", "list"])).toEqual({
      ok: true,
      command: { kind: "config", config: { sub: "list" } },
    });
    expect(parseCliArgs(["config", "get", "theme"])).toEqual({
      ok: true,
      command: { kind: "config", config: { sub: "get", key: "theme" } },
    });
    expect(parseCliArgs(["config", "set", "theme"]).ok).toBe(false);
    expect(parseCliArgs(["config", "nope"]).ok).toBe(false);
    expect(parseCliArgs(["bench-engine", "50", "hi"])).toEqual({
      ok: true,
      command: { kind: "bench-engine", runs: 50, text: "hi" },
    });
    expect(parseCliArgs(["bench-engine", "0", "hi"]).ok).toBe(false);
    expect(parseCliArgs(["bench-engine", "-10", "hi"]).ok).toBe(false);
    expect(parseCliArgs(["bench-engine", "abc", "hi"]).ok).toBe(false);
    expect(parseCliArgs(["permissions", "--force"])).toEqual({
      ok: true,
      command: { kind: "permissions", force: true },
    });
    expect(parseCliArgs(["permissions", "-f"])).toEqual({ ok: true, command: { kind: "permissions", force: true } });
    expect(parseCliArgs(["permissions", "--bad"]).ok).toBe(false);
    expect(parseCliArgs(["settings"])).toEqual({ ok: true, command: { kind: "settings" } });
    expect(parseCliArgs(["--mcp"])).toEqual({ ok: true, command: { kind: "mcp" } });
    expect(parseCliArgs(["--version"])).toEqual({ ok: true, command: { kind: "version" } });
    expect(parseCliArgs(["--help"])).toEqual({ ok: true, command: { kind: "help" } });
  });
});
