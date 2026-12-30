import { appendClipboard, getActionsForSelection } from "./actions.ts";
import { type CliCommand, type ConfigCommand, formatUsage, parseCliArgs } from "./cli.ts";
import {
  CONFIG_KEYS,
  configPath,
  getConfigValue,
  isConfigKey,
  loadConfig,
  saveConfig,
  setConfigValue,
} from "./config.ts";
import { Daemon } from "./daemon.ts";
import { runMcpServer } from "./mcp.ts";
import {
  pzAppInit,
  pzAppQuit,
  pzAppRun,
  pzNowMs,
  pzPbWrite,
  pzRssBytes,
  pzSettingsShow,
  pzStatusItemCreate,
} from "./native.ts";
import { AccessibilityGrantCoordinator } from "./permission.ts";
import { accessibilitySelection, nativeGuidancePort, nativeSchedule, nativeSystem, readClipboard } from "./system.ts";
import { BYTES_PER_MIB, CLI_VERSION } from "./version.ts";

export type MainOutcome = { kind: "exit"; code: number } | { kind: "running" };

function exitCode(code: number): MainOutcome {
  return { kind: "exit", code };
}

function runConfig(cmd: ConfigCommand): MainOutcome {
  const path = configPath();
  const cfg = loadConfig(path);
  if (cmd.sub === "list") {
    for (const key of CONFIG_KEYS) console.log(`${key} = ${getConfigValue(cfg, key) ?? ""}`);
    return exitCode(0);
  }
  if (cmd.sub === "get") {
    const value = getConfigValue(cfg, cmd.key);
    if (value === null) {
      console.error(`Unknown setting: ${cmd.key}`);
      return exitCode(1);
    }
    console.log(`${cmd.key} = ${value}`);
    return exitCode(0);
  }
  if (!isConfigKey(cmd.key)) {
    console.error(`Unknown setting: ${cmd.key}`);
    return exitCode(1);
  }
  if (!setConfigValue(cfg, cmd.key, cmd.value)) {
    console.error(`Invalid value for ${cmd.key}: ${cmd.value}`);
    return exitCode(1);
  }
  saveConfig(path, cfg);
  console.log(`Set ${cmd.key} = ${getConfigValue(cfg, cmd.key) ?? cmd.value}`);
  return exitCode(0);
}

function runBenchEngine(runs: number, text: string): MainOutcome {
  let total = 0;
  const start = pzNowMs();
  for (let i = 0; i < runs; i++) total += getActionsForSelection(text, true).length;
  const elapsedMs = pzNowMs() - start;
  console.log(
    JSON.stringify({
      runs,
      actions: total / runs,
      ns_per_op: (elapsedMs * 1e6) / runs,
      rss_mb: pzRssBytes() / BYTES_PER_MIB,
    }),
  );
  return exitCode(0);
}

function runAppend(text: string): MainOutcome {
  pzPbWrite(appendClipboard(readClipboard(), text));
  console.log(`Appended ${Buffer.byteLength(text, "utf8")} bytes to the clipboard.`);
  return exitCode(0);
}

function runActions(text: string): MainOutcome {
  console.log(JSON.stringify(getActionsForSelection(text, true)));
  return exitCode(0);
}

function startMcp(): MainOutcome {
  const startedAt = pzNowMs();
  runMcpServer({
    system: nativeSystem,
    config: loadConfig(configPath()),
    currentSelection: accessibilitySelection,
    rssBytes: () => pzRssBytes(),
    uptimeMs: () => pzNowMs() - startedAt,
  });
  return { kind: "running" };
}

function runPermissions(force: boolean): MainOutcome {
  pzAppInit();
  const coordinator = new AccessibilityGrantCoordinator({
    port: nativeGuidancePort,
    schedule: nativeSchedule,
    isGranted: force ? () => false : undefined,
    onGranted: () => {
      console.log("Accessibility access granted.");
    },
    onDismissed: () => {
      console.log("Permission guidance dismissed.");
      pzAppQuit();
    },
  });
  if (!force && coordinator.isGranted()) {
    console.log("Accessibility access is already granted.");
    return exitCode(0);
  }
  console.log("Opening System Settings and presenting guidance HUD...");
  coordinator.beginGrantFlow();
  pzAppRun();
  return exitCode(0);
}

function runSettings(): MainOutcome {
  pzAppInit();
  pzStatusItemCreate();
  pzSettingsShow();
  pzAppRun();
  return exitCode(0);
}

function runCliCommand(cmd: CliCommand): MainOutcome {
  if (cmd.kind === "help") {
    console.log(formatUsage());
    return exitCode(0);
  }
  if (cmd.kind === "version") {
    console.log(CLI_VERSION);
    return exitCode(0);
  }
  if (cmd.kind === "mcp") return startMcp();
  if (cmd.kind === "config") return runConfig(cmd.config);
  if (cmd.kind === "append") return runAppend(cmd.text);
  if (cmd.kind === "actions") return runActions(cmd.text);
  if (cmd.kind === "bench-engine") return runBenchEngine(cmd.runs, cmd.text);
  if (cmd.kind === "settings") return runSettings();
  if (cmd.kind === "permissions") return runPermissions(cmd.force);
  new Daemon(loadConfig(configPath()), {
    simulateText: cmd.simulateText,
    trace: cmd.trace,
    exitAfterShowMs: cmd.exitAfterShowMs,
    pressIndex: cmd.pressIndex,
  }).start();
  return exitCode(0);
}

function main(argv: string[]): MainOutcome {
  const parsed = parseCliArgs(argv);
  if (!parsed.ok) {
    console.error(parsed.error);
    return exitCode(1);
  }
  return runCliCommand(parsed.command);
}

const outcome = main(process.argv.slice(2));
if (outcome.kind === "exit") process.exitCode = outcome.code;
