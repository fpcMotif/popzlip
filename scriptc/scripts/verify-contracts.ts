import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ACTION_IDS, ACTION_SPECS, isActionId } from "../src/actions.ts";
import { CLI_COMMANDS, CLI_OPTIONS, formatUsage } from "../src/cli.ts";
import {
  CONFIG_KEYS,
  CONFIG_SPEC,
  type ConfigKey,
  defaultConfig,
  getConfigValue,
  isConfigKey,
  POPUP_ACTION_TOGGLES,
  parseConfig,
  serializeConfig,
  setConfigValue,
} from "../src/config.ts";
import { executeActionResult, type SystemPort } from "../src/executor.ts";
import { handleRequest, type McpHost, TOOL_NAMES, TOOL_REGISTRY } from "../src/mcp.ts";
import type { Action, ActionKind } from "../src/types.ts";
import { checkConstantParity, checkDocsAntiDrift, checkMetadataSync } from "./metadata-checks.ts";
import { checkCApiSync, checkFfiSync, type ContractFailure } from "./native-checks.ts";
import { type LintProfile, type LintViolation, lintTypeScriptSource } from "./ts-lint.ts";

export {
  checkCApiSync,
  checkConstantParity,
  checkDocsAntiDrift,
  checkFfiSync,
  checkMetadataSync,
  type ContractFailure,
  type LintProfile,
  type LintViolation,
  lintTypeScriptSource,
};

export interface ContractCheckResult {
  name: string;
  ok: boolean;
  failures: ContractFailure[];
}

export interface ContractReport {
  ok: boolean;
  checks: ContractCheckResult[];
  failures: ContractFailure[];
}

interface ToolListResponse {
  result?: {
    tools?: {
      name: string;
      inputSchema?: { properties?: { action?: { enum?: string[] } } };
    }[];
  };
}

function fail(list: ContractFailure[], check: string, message: string, file?: string, line?: number): void {
  list.push({ check, file, line, message });
}

export function checkTypeScriptLint(repoRoot: string): ContractFailure[] {
  const out: ContractFailure[] = [];
  const dirs: [string, LintProfile][] = [
    ["scriptc/src", "src"],
    ["scriptc/test", "test"],
  ];
  for (const [relDir, profile] of dirs) {
    const entries = readdirSync(join(repoRoot, relDir))
      .filter((f) => f.endsWith(".ts"))
      .sort();
    for (const entry of entries) {
      const relFile = `${relDir}/${entry}`;
      const source = readFileSync(join(repoRoot, relFile), "utf8");
      for (const v of lintTypeScriptSource(source, relFile, profile)) out.push(v);
    }
  }
  return out;
}

export function checkBenchScriptText(scriptText: string, relFile: string): ContractFailure[] {
  const out: ContractFailure[] = [];
  const validTools = new Set<string>(Object.keys(TOOL_REGISTRY));
  if (/bun\s+test\s*\(\d+\)/.test(scriptText)) {
    fail(out, "runtime-and-scripts", `hardcoded test count found in ${relFile}`, relFile);
  }
  const callRe = /\\?"method\\?"\s*:\s*\\?"tools\/call\\?"[^\n]*?\\?"name\\?"\s*:\s*\\?"([A-Za-z0-9_-]+)\\?"/g;
  let callsFound = 0;
  for (let m = callRe.exec(scriptText); m !== null; m = callRe.exec(scriptText)) {
    callsFound++;
    const tool = m[1] ?? "";
    if (!validTools.has(tool)) fail(out, "runtime-and-scripts", `${relFile} calls invalid MCP tool "${tool}"`, relFile);
  }
  if (callsFound === 0) fail(out, "runtime-and-scripts", `${relFile} has no MCP tools/call reference`, relFile);
  const popclipRe = /\b(popclip_[a-z0-9_]+)\b/g;
  for (let m = popclipRe.exec(scriptText); m !== null; m = popclipRe.exec(scriptText)) {
    const tool = m[1] ?? "";
    if (!validTools.has(tool)) {
      fail(out, "runtime-and-scripts", `${relFile} references unknown MCP tool "${tool}"`, relFile);
    }
  }
  return out;
}

function makeMockSystem(): SystemPort {
  let clip = "seed";
  return {
    readClipboard: () => clip,
    writeClipboard: (t: string) => {
      clip = t;
    },
    openUrl: () => true,
    runAppleScript: () => true,
    runShell: () => true,
  };
}

function checkActionsExecute(mockSys: SystemPort, out: ContractFailure[]): void {
  const cfg = defaultConfig();
  for (const kind of Object.keys(ACTION_SPECS) as ActionKind[]) {
    const spec = ACTION_SPECS[kind];
    const act: Action = { id: spec.id, label: spec.defaultLabel, kind, payload: "= 4" };
    try {
      const outcome = executeActionResult(act, "user@example.com", cfg, mockSys);
      if (!outcome.ok || outcome.message.length === 0) {
        fail(out, "runtime-and-scripts", `action "${kind}" returned unexpected outcome`);
      }
    } catch (err) {
      fail(out, "runtime-and-scripts", `action "${kind}" threw: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

function sampleConfigValue(kind: string, key: string): string {
  if (kind === "boolean") return "false";
  if (kind === "theme") return "light";
  if (kind === "action_list") return "copy,notes";
  return `val-${key}`;
}

function checkConfigRoundTrip(out: ContractFailure[]): void {
  const cfg = defaultConfig();
  for (const key of CONFIG_KEYS) {
    if (!(key in CONFIG_SPEC)) {
      fail(out, "runtime-and-scripts", `CONFIG_KEYS entry "${key}" missing from CONFIG_SPEC`);
      continue;
    }
    const sample = sampleConfigValue(CONFIG_SPEC[key].kind, key);
    if (!setConfigValue(cfg, key, sample) || getConfigValue(cfg, key) !== sample) {
      fail(out, "runtime-and-scripts", `config key "${key}" failed set/get for "${sample}"`);
    }
  }
  const reparsed = parseConfig(serializeConfig(cfg));
  for (const key of CONFIG_KEYS) {
    if (getConfigValue(reparsed, key) !== getConfigValue(cfg, key)) {
      fail(out, "runtime-and-scripts", `config key "${key}" failed serialize/parse round-trip`);
    }
  }
}

function checkMcpParity(mockSys: SystemPort, out: ContractFailure[]): void {
  const host: McpHost = {
    system: mockSys,
    config: defaultConfig(),
    currentSelection: () => "hi",
    rssBytes: () => 1048576,
    uptimeMs: () => 100,
  };
  const listRaw = handleRequest(host, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}') ?? "{}";
  const tools = (JSON.parse(listRaw) as ToolListResponse).result?.tools ?? [];
  const listedNames = tools.map((t) => t.name);
  for (const toolName of Object.keys(TOOL_REGISTRY)) {
    if (!listedNames.includes(toolName)) fail(out, "runtime-and-scripts", `MCP tools/list missing "${toolName}"`);
  }
  if (listedNames.length !== TOOL_NAMES.length) {
    fail(out, "runtime-and-scripts", `MCP tools/list count ${listedNames.length} !== ${TOOL_NAMES.length}`);
  }
  const trigger = tools.find((t) => t.name === "popclip_trigger_action");
  const enumIds = trigger?.inputSchema?.properties?.action?.enum ?? [];
  if (enumIds.join(",") !== ACTION_IDS.join(",")) {
    fail(out, "runtime-and-scripts", "popclip_trigger_action schema enum !== ACTION_IDS");
  }
}

function checkCliUsageParity(out: ContractFailure[]): void {
  const usage = formatUsage();
  for (const cmd of CLI_COMMANDS) {
    if (!usage.includes(cmd.usage)) fail(out, "runtime-and-scripts", `formatUsage() missing command "${cmd.usage}"`);
  }
  for (const opt of CLI_OPTIONS) {
    if (!usage.includes(opt.usage)) fail(out, "runtime-and-scripts", `formatUsage() missing option "${opt.usage}"`);
  }
  for (const key of CONFIG_KEYS) {
    if (!usage.includes(key)) fail(out, "runtime-and-scripts", `formatUsage() missing config key "${key}"`);
  }
}

function isBooleanConfigKey(key: string | undefined): key is ConfigKey {
  return key !== undefined && isConfigKey(key) && CONFIG_SPEC[key].kind === "boolean";
}

export function checkPopupActionToggles(
  toggles: Partial<Record<string, string>>,
  configKeys: ConfigKey[],
): ContractFailure[] {
  const out: ContractFailure[] = [];
  const mappedKeys = new Set<string>();
  for (const actionId of Object.keys(toggles)) {
    const key = toggles[actionId];
    if (!isActionId(actionId)) {
      fail(out, "runtime-and-scripts", `POPUP_ACTION_TOGGLES key "${actionId}" is not a valid ActionId`);
    }
    if (!isBooleanConfigKey(key)) {
      fail(out, "runtime-and-scripts", `POPUP_ACTION_TOGGLES["${actionId}"] must map to a boolean ConfigKey`);
    } else {
      mappedKeys.add(key);
    }
  }
  for (const key of configKeys) {
    if (!key.startsWith("enable_")) continue;
    if (CONFIG_SPEC[key].kind === "boolean" && !mappedKeys.has(key)) {
      fail(out, "runtime-and-scripts", `enable_* boolean config key "${key}" missing from POPUP_ACTION_TOGGLES`);
    }
  }
  return out;
}

export function checkRuntimeAndScripts(repoRoot: string): ContractFailure[] {
  const out: ContractFailure[] = [];
  const mockSys = makeMockSystem();
  checkActionsExecute(mockSys, out);
  checkConfigRoundTrip(out);
  for (const f of checkPopupActionToggles(POPUP_ACTION_TOGGLES, CONFIG_KEYS)) out.push(f);
  checkMcpParity(mockSys, out);
  checkCliUsageParity(out);
  for (const rel of ["scriptc/bench/run.sh", "scriptc/bench/pgo.sh"]) {
    const text = readFileSync(join(repoRoot, rel), "utf8");
    for (const f of checkBenchScriptText(text, rel)) out.push(f);
  }
  return out;
}

export function runAllContractChecks(repoRoot: string): ContractReport {
  const specs: [string, (root: string) => ContractFailure[]][] = [
    ["ffi-sync", checkFfiSync],
    ["c-api-sync", checkCApiSync],
    ["metadata-sync", checkMetadataSync],
    ["constant-parity", checkConstantParity],
    ["ts-lint", checkTypeScriptLint],
    ["runtime-and-scripts", checkRuntimeAndScripts],
    ["docs-anti-drift", checkDocsAntiDrift],
  ];
  const checks: ContractCheckResult[] = [];
  const allFailures: ContractFailure[] = [];
  for (const [name, run] of specs) {
    const failures = run(repoRoot);
    checks.push({ name, ok: failures.length === 0, failures });
    for (const f of failures) allFailures.push(f);
  }
  return { ok: allFailures.length === 0, checks, failures: allFailures };
}

if (import.meta.main) {
  const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const repoRoot = process.argv[2] !== undefined ? resolve(process.argv[2]) : defaultRoot;
  const report = runAllContractChecks(repoRoot);
  for (const c of report.checks) {
    const status = c.ok ? "PASS" : `FAIL (${c.failures.length})`;
    console.log(`[${status}] ${c.name}`);
    for (const f of c.failures) {
      const loc = f.file !== undefined ? (f.line !== undefined ? `${f.file}:${f.line}` : f.file) : c.name;
      console.error(`  - ${loc}: ${f.message}`);
    }
  }
  if (!report.ok) process.exitCode = 1;
}
