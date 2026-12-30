import { createInterface } from "node:readline";
import { ACTION_IDS, getActionsForSelection } from "./actions.ts";
import type { Config } from "./config.ts";
import { executeActionResult, type SystemPort } from "./executor.ts";
import type { Action } from "./types.ts";
import { APP_VERSION, BYTES_PER_MIB } from "./version.ts";

export const JSONRPC_PARSE_ERROR = -32700;
export const JSONRPC_INVALID_REQUEST = -32600;
export const JSONRPC_METHOD_NOT_FOUND = -32601;
export const JSONRPC_INVALID_PARAMS = -32602;

export interface McpHost {
  system: SystemPort;
  config: Config;
  currentSelection(): string;
  rssBytes(): number;
  uptimeMs(): number;
}

export type ToolName =
  | "popclip_get_selection"
  | "popclip_list_actions"
  | "popclip_trigger_action"
  | "popclip_read_clipboard"
  | "popclip_append_clipboard"
  | "popclip_get_stats";

export const TOOL_NAMES: ToolName[] = [
  "popclip_get_selection",
  "popclip_list_actions",
  "popclip_trigger_action",
  "popclip_read_clipboard",
  "popclip_append_clipboard",
  "popclip_get_stats",
];

export interface PropertySchema {
  type: "string";
  enum?: string[];
}

export interface ToolSchema {
  name: ToolName;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, PropertySchema>; required: string[] };
}

export type JsonScalar = string | number | boolean | null;
export type RequestId = string | number | null;

export interface ToolArguments {
  text?: JsonScalar;
  action?: JsonScalar;
}

export interface ToolCallResult {
  text: string;
  isError: boolean;
}

export interface ToolEntry {
  description: string;
  properties: Record<string, PropertySchema>;
  required: string[];
  run(host: McpHost, args: ToolArguments): ToolCallResult;
}

interface ToolCallParams {
  name?: JsonScalar;
  arguments?: ToolArguments | JsonScalar | JsonScalar[];
}

interface McpRequest {
  jsonrpc?: JsonScalar;
  id?: JsonScalar;
  method?: JsonScalar;
  params?: ToolCallParams | JsonScalar | JsonScalar[];
}

type ParsedMcpPayload = McpRequest | JsonScalar | JsonScalar[];

type ParseOutcome =
  | { kind: "parse_error" }
  | { kind: "invalid_request" }
  | { kind: "ok"; req: McpRequest };

interface InitializeResult {
  protocolVersion: string;
  capabilities: { tools: Record<string, never> };
  serverInfo: { name: string; version: string };
}

function requireStringArg(args: ToolArguments, key: "text" | "action"): string {
  const value = key === "text" ? args.text : args.action;
  if (typeof value !== "string") throw new Error(`Missing required string argument: ${key}`);
  return value;
}

function findAction(list: Action[], id: string): Action | null {
  for (const a of list) {
    if (a.id === id || a.kind === id) return a;
  }
  return null;
}

export const TOOL_REGISTRY: Record<ToolName, ToolEntry> = {
  popclip_get_selection: {
    description: "Get the text selected in the frontmost macOS app.",
    properties: {},
    required: [],
    run: (host) => ({ text: host.currentSelection(), isError: false }),
  },
  popclip_list_actions: {
    description: "List the PopClip actions available for a text.",
    properties: { text: { type: "string" } },
    required: ["text"],
    run: (_host, args) => {
      const text = requireStringArg(args, "text");
      const parts: string[] = [];
      for (const a of getActionsForSelection(text, true)) parts.push(`${a.label} (id: ${a.id})`);
      return { text: `Available actions: ${parts.join(", ")}`, isError: false };
    },
  },
  popclip_trigger_action: {
    description: `Run a PopClip action (${ACTION_IDS.join(", ")}) on a text.`,
    properties: { action: { type: "string", enum: ACTION_IDS }, text: { type: "string" } },
    required: ["action", "text"],
    run: (host, args) => {
      const text = requireStringArg(args, "text");
      const actionName = requireStringArg(args, "action");
      const act = findAction(getActionsForSelection(text, true), actionName);
      if (act === null) return { text: `Unknown action for this text: ${actionName}`, isError: true };
      const outcome = executeActionResult(act, text, host.config, host.system);
      return { text: outcome.message, isError: !outcome.ok };
    },
  },
  popclip_read_clipboard: {
    description: "Read the current text on the clipboard.",
    properties: {},
    required: [],
    run: (host) => ({ text: host.system.readClipboard(), isError: false }),
  },
  popclip_append_clipboard: {
    description: "Append a text to the clipboard on a new line.",
    properties: { text: { type: "string" } },
    required: ["text"],
    run: (host, args) => {
      const text = requireStringArg(args, "text");
      const append = findAction(getActionsForSelection(text, false), "append");
      if (append === null) return { text: "Nothing to append.", isError: true };
      const outcome = executeActionResult(append, text, host.config, host.system);
      return { text: outcome.message, isError: !outcome.ok };
    },
  },
  popclip_get_stats: {
    description: "Get live process stats: memory RSS and uptime.",
    properties: {},
    required: [],
    run: (host) => {
      const rssMb = (host.rssBytes() / BYTES_PER_MIB).toFixed(2);
      const uptime = (host.uptimeMs() / 1000).toFixed(1);
      return { text: `popzlip (scriptc) running. Memory RSS: ${rssMb} MB. Uptime: ${uptime} s.`, isError: false };
    },
  },
};

function isToolName(name: string): name is ToolName {
  for (const t of TOOL_NAMES) {
    if (t === name) return true;
  }
  return false;
}

function toolSchema(name: ToolName): ToolSchema {
  const entry = TOOL_REGISTRY[name];
  return {
    name,
    description: entry.description,
    inputSchema: { type: "object", properties: entry.properties, required: entry.required },
  };
}

export function callToolResult(host: McpHost, name: string, args: ToolArguments): ToolCallResult {
  if (!isToolName(name)) throw new Error(`Unknown tool: ${name}`);
  return TOOL_REGISTRY[name].run(host, args);
}

export function callTool(host: McpHost, name: string, args: ToolArguments): string {
  return callToolResult(host, name, args).text;
}

function parseMessage(line: string): ParseOutcome {
  let parsed: ParsedMcpPayload;
  try {
    parsed = JSON.parse(line) as ParsedMcpPayload;
  } catch {
    return { kind: "parse_error" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { kind: "invalid_request" };
  }
  return { kind: "ok", req: parsed };
}

function initializeResult(): InitializeResult {
  return {
    protocolVersion: "2024-11-05",
    capabilities: { tools: {} },
    serverInfo: { name: "popzlip-scriptc-mcp", version: APP_VERSION },
  };
}

function errorReply(id: RequestId, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
}

function validRequestId(id: JsonScalar | undefined): RequestId | undefined {
  if (typeof id === "string" || typeof id === "number" || id === null) return id;
  return undefined;
}

function extractParams(params: ToolCallParams | JsonScalar | JsonScalar[] | undefined): ToolCallParams | null {
  if (params === undefined || params === null || typeof params !== "object" || Array.isArray(params)) return null;
  return params;
}

function extractArguments(raw: ToolArguments | JsonScalar | JsonScalar[] | undefined): ToolArguments | null {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw;
}

function toolCallReply(
  host: McpHost,
  id: RequestId,
  rawParams: ToolCallParams | JsonScalar | JsonScalar[] | undefined,
): string {
  const params = extractParams(rawParams);
  if (params === null || typeof params.name !== "string") {
    return errorReply(id, JSONRPC_INVALID_PARAMS, "Invalid params");
  }
  const args = extractArguments(params.arguments);
  if (args === null) return errorReply(id, JSONRPC_INVALID_PARAMS, "Invalid tool arguments");
  try {
    const res = callToolResult(host, params.name, args);
    const result = res.isError
      ? { content: [{ type: "text", text: res.text }], isError: true }
      : { content: [{ type: "text", text: res.text }] };
    return JSON.stringify({ jsonrpc: "2.0", id, result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Tool failed";
    return errorReply(id, JSONRPC_INVALID_PARAMS, msg);
  }
}

function dispatchRequest(host: McpHost, id: RequestId, method: string, req: McpRequest): string {
  if (method === "initialize") return JSON.stringify({ jsonrpc: "2.0", id, result: initializeResult() });
  if (method === "tools/list") {
    return JSON.stringify({ jsonrpc: "2.0", id, result: { tools: TOOL_NAMES.map((name) => toolSchema(name)) } });
  }
  if (method === "tools/call") return toolCallReply(host, id, req.params);
  return errorReply(id, JSONRPC_METHOD_NOT_FOUND, "Method not found");
}

export function handleRequest(host: McpHost, line: string): string | null {
  const parsed = parseMessage(line);
  if (parsed.kind === "parse_error") return errorReply(null, JSONRPC_PARSE_ERROR, "Parse error");
  if (parsed.kind === "invalid_request") return errorReply(null, JSONRPC_INVALID_REQUEST, "Invalid Request");
  const req = parsed.req;
  const hasId = req.id !== undefined;
  const id = validRequestId(req.id);
  if (hasId && id === undefined) return errorReply(null, JSONRPC_INVALID_REQUEST, "Invalid Request");
  if (typeof req.method !== "string") return errorReply(id ?? null, JSONRPC_INVALID_REQUEST, "Invalid Request");
  if (id === undefined) return null;
  return dispatchRequest(host, id, req.method, req);
}

export function runMcpServer(host: McpHost): void {
  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on("line", (line: string) => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    const reply = handleRequest(host, trimmed);
    if (reply !== null) process.stdout.write(reply + "\n");
  });
}
