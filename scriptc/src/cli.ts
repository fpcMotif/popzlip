import { CONFIG_KEYS } from "./config.ts";
import { CLI_VERSION } from "./version.ts";

export interface CliCommandSpec {
  name: string;
  aliases: string[];
  usage: string;
  summary: string;
}

export interface CliOptionSpec {
  flag: string;
  aliases: string[];
  usage: string;
  summary: string;
}

export const CLI_COMMANDS: CliCommandSpec[] = [
  { name: "daemon", aliases: [], usage: "popzlip", summary: "Run the selection daemon" },
  {
    name: "simulate",
    aliases: ["--simulate", "-s"],
    usage: "popzlip --simulate <text>",
    summary: "Show the popup for <text> at screen center",
  },
  { name: "mcp", aliases: ["--mcp"], usage: "popzlip --mcp", summary: "Run the MCP server on stdio" },
  { name: "config", aliases: ["config"], usage: "popzlip config get <key>", summary: "Print one setting" },
  {
    name: "config-set",
    aliases: [],
    usage: "popzlip config set <key> <value>",
    summary: "Change and save one setting",
  },
  { name: "config-list", aliases: [], usage: "popzlip config list", summary: "Print every setting" },
  { name: "append", aliases: ["append"], usage: "popzlip append <text>", summary: "Append <text> to the clipboard" },
  {
    name: "actions",
    aliases: ["actions"],
    usage: "popzlip actions <text>",
    summary: "Print the actions for <text> as JSON",
  },
  {
    name: "bench-engine",
    aliases: ["bench-engine"],
    usage: "popzlip bench-engine <n> <text>",
    summary: "Time the action engine over <n> runs",
  },
  {
    name: "settings",
    aliases: ["settings", "setting", "preferences", "--settings"],
    usage: "popzlip settings",
    summary: "Open the settings window",
  },
  {
    name: "permissions",
    aliases: ["permissions", "permission", "--permissions"],
    usage: "popzlip permissions [--force]",
    summary: "Check and guide Accessibility permission grant",
  },
  { name: "version", aliases: ["--version", "-v"], usage: "popzlip --version", summary: "Print the version" },
  { name: "help", aliases: ["--help", "-h", "help"], usage: "popzlip --help", summary: "Print this help text" },
];

export const CLI_OPTIONS: CliOptionSpec[] = [
  { flag: "--trace", aliases: [], usage: "--trace", summary: "Print timing for each popup to stderr" },
  {
    flag: "--exit-after",
    aliases: ["--exit-after=<ms>"],
    usage: "--exit-after <ms>",
    summary: "Quit the daemon after <ms> (for benchmarks)",
  },
  {
    flag: "--press",
    aliases: ["--press=<n>"],
    usage: "--press <n>",
    summary: "Click popup button <n> after showing it (for tests)",
  },
  {
    flag: "--simulate",
    aliases: ["-s", "--simulate=<text>"],
    usage: "--simulate <text>",
    summary: "Show the popup for <text> at screen center",
  },
  {
    flag: "--force",
    aliases: ["-f"],
    usage: "--force",
    summary: "Show guidance HUD even if already granted (permissions)",
  },
];

export type ConfigCommand =
  | { sub: "list" }
  | { sub: "get"; key: string }
  | { sub: "set"; key: string; value: string };

export type CliCommand =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "mcp" }
  | { kind: "settings" }
  | { kind: "permissions"; force: boolean }
  | { kind: "config"; config: ConfigCommand }
  | { kind: "append"; text: string }
  | { kind: "actions"; text: string }
  | { kind: "bench-engine"; runs: number; text: string }
  | { kind: "daemon"; simulateText: string; trace: boolean; exitAfterShowMs: number; pressIndex: number };

export type CliParseResult = { ok: true; command: CliCommand } | { ok: false; error: string };

function padRow(left: string, right: string): string {
  const padded = left.length < 32 ? left + " ".repeat(32 - left.length) : left + "  ";
  return `  ${padded} ${right}`;
}

export function formatUsage(): string {
  const lines: string[] = [`popzlip ${CLI_VERSION}`, "", "Usage:"];
  for (const cmd of CLI_COMMANDS) lines.push(padRow(cmd.usage, cmd.summary));
  lines.push("", "Options:");
  for (const opt of CLI_OPTIONS) lines.push(padRow(opt.usage, opt.summary));
  lines.push("", `Settings: ${CONFIG_KEYS.join(", ")}`);
  return lines.join("\n");
}

function parseNonNegativeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function parseNonNegativeInt(raw: string): number | null {
  const n = parseNonNegativeNumber(raw);
  return n !== null && Number.isInteger(n) ? n : null;
}

function parsePositiveInt(raw: string): number | null {
  const n = parseNonNegativeInt(raw);
  return n !== null && n > 0 ? n : null;
}

const SIMPLE_COMMANDS: Record<string, CliCommand> = {
  "--help": { kind: "help" },
  "-h": { kind: "help" },
  help: { kind: "help" },
  "--version": { kind: "version" },
  "-v": { kind: "version" },
  "--mcp": { kind: "mcp" },
  settings: { kind: "settings" },
  setting: { kind: "settings" },
  preferences: { kind: "settings" },
  "--settings": { kind: "settings" },
};

function parseConfigArgs(args: string[]): CliParseResult {
  const sub = args[0] ?? "list";
  if (sub === "list") return { ok: true, command: { kind: "config", config: { sub: "list" } } };
  if (sub === "get") {
    return { ok: true, command: { kind: "config", config: { sub: "get", key: args[1] ?? "search_engine" } } };
  }
  if (sub === "set") {
    const key = args[1];
    const value = args[2];
    if (key === undefined || value === undefined) {
      return { ok: false, error: "Usage: popzlip config set <key> <value>" };
    }
    return { ok: true, command: { kind: "config", config: { sub: "set", key, value } } };
  }
  return { ok: false, error: `Unknown config command: ${sub}` };
}

function parsePermissionsArgs(args: string[]): CliParseResult {
  let force = false;
  for (const arg of args) {
    if (arg === "--force" || arg === "-f") {
      force = true;
      continue;
    }
    return { ok: false, error: `Unknown option for permissions: ${arg}` };
  }
  return { ok: true, command: { kind: "permissions", force } };
}

function parseBenchEngineArgs(args: string[]): CliParseResult {
  const rawRuns = args[0] ?? "100000";
  const runs = parsePositiveInt(rawRuns);
  if (runs === null) return { ok: false, error: `Invalid bench-engine run count: ${rawRuns}` };
  const text = args[1] ?? "https://github.com/vercel-labs/scriptc";
  return { ok: true, command: { kind: "bench-engine", runs, text } };
}

function isPermissionsAlias(name: string): boolean {
  return name === "permissions" || name === "permission" || name === "--permissions";
}

function parseSubcommand(first: string, rest: string[]): CliParseResult | null {
  const simple = Object.hasOwn(SIMPLE_COMMANDS, first) ? SIMPLE_COMMANDS[first] : undefined;
  if (simple !== undefined) return { ok: true, command: simple };
  if (first === "config") return parseConfigArgs(rest);
  if (first === "append") return { ok: true, command: { kind: "append", text: rest[0] ?? "" } };
  if (first === "actions") return { ok: true, command: { kind: "actions", text: rest[0] ?? "" } };
  if (first === "bench-engine") return parseBenchEngineArgs(rest);
  if (isPermissionsAlias(first)) return parsePermissionsArgs(rest);
  return null;
}

interface DaemonDraft {
  simulateText: string;
  trace: boolean;
  exitAfterShowMs: number;
  pressIndex: number;
}

type OptionRead =
  | { matched: false }
  | { matched: true; ok: true; value: string; nextIndex: number }
  | { matched: true; ok: false; error: string };

type StepResult = { ok: true; nextIndex: number } | { ok: false; error: string };

function readOptionValue(argv: string[], i: number, flag: string, shortFlag?: string): OptionRead {
  const arg = argv[i];
  if (arg === undefined) return { matched: false };
  if (arg === flag || (shortFlag !== undefined && arg === shortFlag)) {
    const next = argv[i + 1];
    if (next === undefined) return { matched: true, ok: false, error: `Missing value for ${arg}` };
    return { matched: true, ok: true, value: next, nextIndex: i + 2 };
  }
  const prefix = `${flag}=`;
  if (arg.startsWith(prefix)) {
    return { matched: true, ok: true, value: arg.slice(prefix.length), nextIndex: i + 1 };
  }
  return { matched: false };
}

function applyDaemonNumericArg(argv: string[], i: number, arg: string, draft: DaemonDraft): StepResult {
  const exitOpt = readOptionValue(argv, i, "--exit-after");
  if (exitOpt.matched) {
    if (!exitOpt.ok) return exitOpt;
    const ms = parseNonNegativeNumber(exitOpt.value);
    if (ms === null) return { ok: false, error: `Invalid value for --exit-after: ${exitOpt.value}` };
    draft.exitAfterShowMs = ms;
    return { ok: true, nextIndex: exitOpt.nextIndex };
  }
  const pressOpt = readOptionValue(argv, i, "--press");
  if (pressOpt.matched) {
    if (!pressOpt.ok) return pressOpt;
    const idx = parseNonNegativeInt(pressOpt.value);
    if (idx === null) return { ok: false, error: `Invalid value for --press: ${pressOpt.value}` };
    draft.pressIndex = idx;
    return { ok: true, nextIndex: pressOpt.nextIndex };
  }
  if (arg.startsWith("-")) return { ok: false, error: `Unknown option: ${arg}` };
  return { ok: false, error: `Unknown command: ${arg}` };
}

function applyDaemonArg(argv: string[], i: number, draft: DaemonDraft): StepResult {
  const arg = argv[i];
  if (arg === undefined) return { ok: true, nextIndex: i + 1 };
  if (arg === "--trace") {
    draft.trace = true;
    return { ok: true, nextIndex: i + 1 };
  }
  const sim = readOptionValue(argv, i, "--simulate", "-s");
  if (sim.matched) {
    if (!sim.ok) return sim;
    draft.simulateText = sim.value;
    return { ok: true, nextIndex: sim.nextIndex };
  }
  return applyDaemonNumericArg(argv, i, arg, draft);
}

function parseDaemonArgs(argv: string[]): CliParseResult {
  const draft: DaemonDraft = { simulateText: "", trace: false, exitAfterShowMs: 0, pressIndex: -1 };
  for (let i = 0; i < argv.length; ) {
    const step = applyDaemonArg(argv, i, draft);
    if (!step.ok) return step;
    i = step.nextIndex;
  }
  return {
    ok: true,
    command: {
      kind: "daemon",
      simulateText: draft.simulateText,
      trace: draft.trace,
      exitAfterShowMs: draft.exitAfterShowMs,
      pressIndex: draft.pressIndex,
    },
  };
}

export function parseCliArgs(argv: string[]): CliParseResult {
  const first = argv[0];
  if (first === undefined) return parseDaemonArgs(argv);
  const sub = parseSubcommand(first, argv.slice(1));
  if (sub !== null) return sub;
  return parseDaemonArgs(argv);
}
