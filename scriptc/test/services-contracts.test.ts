import { describe, expect, test } from "bun:test";
import { ACTION_IDS, ACTION_SPECS, isActionId } from "../src/actions.ts";
import {
  CONFIG_KEYS,
  CONFIG_SPEC,
  defaultConfig,
  POPUP_ACTION_TOGGLES,
  parseConfig,
  popupActionIds,
  setConfigValue,
} from "../src/config.ts";
import { encodeMailtoAddress, executeActionResult, type SystemPort } from "../src/executor.ts";
import {
  handleRequest,
  JSONRPC_INVALID_PARAMS,
  JSONRPC_INVALID_REQUEST,
  type McpHost,
  TOOL_NAMES,
  TOOL_REGISTRY,
} from "../src/mcp.ts";
import type { Action, ActionKind } from "../src/types.ts";

class ConfigurableSystem implements SystemPort {
  clipboard = "";
  opened: string[] = [];
  scripts: string[] = [];
  allowOpen = true;
  allowScript = true;
  allowShell = true;
  readClipboard(): string {
    return this.clipboard;
  }
  writeClipboard(text: string): void {
    this.clipboard = text;
  }
  openUrl(url: string): boolean {
    this.opened.push(url);
    return this.allowOpen;
  }
  runAppleScript(source: string): boolean {
    this.scripts.push(source);
    return this.allowScript;
  }
  runShell(): boolean {
    return this.allowShell;
  }
}

function makeHost(sys: ConfigurableSystem): McpHost {
  return {
    system: sys,
    config: defaultConfig(),
    currentSelection: () => "selected text",
    rssBytes: () => 4 * 1048576,
    uptimeMs: () => 500,
  };
}

describe("config strict validation", () => {
  test("rejects invalid booleans, themes, and popup actions while preserving previous values", () => {
    const cfg = defaultConfig();
    expect(setConfigValue(cfg, "enable_math", "yes")).toBe(false);
    expect(cfg.enableMath).toBe(true);
    expect(setConfigValue(cfg, "enable_math", "0")).toBe(true);
    expect(cfg.enableMath).toBe(false);
    expect(setConfigValue(cfg, "enable_math", "1")).toBe(true);
    expect(cfg.enableMath).toBe(true);

    expect(setConfigValue(cfg, "theme", "neon")).toBe(false);
    expect(cfg.theme).toBe("dark");
    expect(setConfigValue(cfg, "theme", "light")).toBe(true);
    expect(cfg.theme).toBe("light");

    expect(setConfigValue(cfg, "popup_actions", "append,nope")).toBe(false);
    expect(cfg.popupActions).toBe("append,notes,drafts,claude");
    expect(setConfigValue(cfg, "popup_actions", "copy, notes, claude")).toBe(true);
    expect(cfg.popupActions).toBe("copy, notes, claude");
  });

  test("parseConfig accepts native JSON booleans and ignores non-object JSON", () => {
    const cfg = parseConfig('{"enable_math":false,"enable_notes":true,"theme":"light"}');
    expect(cfg.enableMath).toBe(false);
    expect(cfg.enableNotes).toBe(true);
    expect(cfg.theme).toBe("light");

    for (const raw of ["null", "123", '"hello"', "true", "[]", "[1,2]"]) {
      expect(parseConfig(raw)).toEqual(defaultConfig());
    }
    expect(Object.keys(CONFIG_SPEC)).toEqual(CONFIG_KEYS);
  });

  test("POPUP_ACTION_TOGGLES declaratively gates each toggled popup action", () => {
    const keys = Object.keys(POPUP_ACTION_TOGGLES);
    expect(keys.length).toBeGreaterThan(0);
    for (const actionId of keys) {
      if (!isActionId(actionId)) continue;
      const toggleKey = POPUP_ACTION_TOGGLES[actionId];
      if (toggleKey === undefined) continue;
      const cfg = defaultConfig();
      expect(setConfigValue(cfg, "popup_actions", `${actionId},claude`)).toBe(true);
      expect(popupActionIds(cfg)).toEqual([actionId, "claude"]);
      expect(setConfigValue(cfg, toggleKey, "false")).toBe(true);
      expect(popupActionIds(cfg)).toEqual(["claude"]);
    }
  });
});

describe("executeActionResult and mailto encoding", () => {
  test("encodes mailto targets safely while preserving valid email characters", () => {
    expect(encodeMailtoAddress("user+tag_1-a@sub.example.com")).toBe("user+tag_1-a@sub.example.com");
    expect(encodeMailtoAddress("a@b.com?subject=hi&body=x#frag")).toBe("a@b.com%3Fsubject%3Dhi%26body%3Dx%23frag");
    expect(encodeMailtoAddress("a@b.com evil")).toBe("a@b.com%20evil");
  });

  test("trims whitespace-only notes_title and drafts_tag to empty/untagged fallbacks", () => {
    const sys = new ConfigurableSystem();
    const cfg = defaultConfig();
    const notesAct: Action = { id: "notes", label: "Notes", kind: "notes", payload: "" };
    const draftsAct: Action = { id: "drafts", label: "Drafts", kind: "drafts", payload: "" };

    setConfigValue(cfg, "notes_title", "   \t\n  ");
    expect(executeActionResult(notesAct, "hello", cfg, sys).ok).toBe(true);
    expect(sys.scripts[0]).toBe(
      'tell application "Notes" to tell default account to make new note with properties {body:"<div>hello</div>"}',
    );
    expect(sys.scripts[0]).not.toContain("whose name is");

    setConfigValue(cfg, "notes_title", "  Inbox  ");
    expect(executeActionResult(notesAct, "hello", cfg, sys).ok).toBe(true);
    expect(sys.scripts[1]).toContain('whose name is "Inbox"');
    expect(sys.scripts[1]).toContain("<h1>Inbox</h1>");

    setConfigValue(cfg, "drafts_tag", "   \t  ");
    expect(executeActionResult(draftsAct, "hello", cfg, sys).ok).toBe(true);
    expect(sys.scripts[2]).toBe(
      'tell application "Drafts" to make new draft with properties {content:"hello", flagged:false}',
    );
    expect(sys.scripts[2]).not.toContain("tag list:");

    setConfigValue(cfg, "drafts_tag", "  inbox  ");
    expect(executeActionResult(draftsAct, "hello", cfg, sys).ok).toBe(true);
    expect(sys.scripts[3]).toBe(
      'tell application "Drafts" to make new draft with properties {content:"hello", flagged:false, tag list:{"inbox"}}',
    );
  });

  test("dispatches every ActionKind exhaustively and reports ok/failure outcomes", () => {
    const cfg = defaultConfig();
    const sys = new ConfigurableSystem();
    const kinds = Object.keys(ACTION_SPECS) as ActionKind[];
    for (const kind of kinds) {
      const spec = ACTION_SPECS[kind];
      const act: Action = { id: spec.id, label: spec.defaultLabel, kind, payload: "= 4" };
      expect(executeActionResult(act, "user@example.com", cfg, sys).ok).toBe(true);
    }

    sys.allowOpen = false;
    const emailAct: Action = { id: "email", label: "Email", kind: "email", payload: "user+1@example.com?bcc=x" };
    expect(executeActionResult(emailAct, "user+1@example.com?bcc=x", cfg, sys)).toEqual({
      ok: false,
      message: "Could not open Mail.",
    });
    expect(sys.opened[sys.opened.length - 1]).toBe("mailto:user+1@example.com%3Fbcc%3Dx");
  });
});

function toolCallLine(id: number, name: string, args: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
}

interface ToolListReply {
  result: {
    tools: {
      name: string;
      description: string;
      inputSchema: { properties: { action?: { enum?: string[] } } };
    }[];
  };
}

describe("MCP strict validation and derived schema", () => {
  test("returns -32600 for non-object JSON and missing or non-string method", () => {
    const h = makeHost(new ConfigurableSystem());
    for (const raw of ["null", "42", '"hi"', "true", "[]", '{"id":1}', '{"id":1,"method":99}', "{}"]) {
      const reply = JSON.parse(handleRequest(h, raw) ?? "{}") as { error: { code: number } };
      expect(reply.error.code).toBe(JSONRPC_INVALID_REQUEST);
    }
  });

  test("returns -32602 for missing or non-string required tool arguments", () => {
    const h = makeHost(new ConfigurableSystem());
    const badCalls = [
      toolCallLine(1, "popclip_list_actions", {}),
      toolCallLine(2, "popclip_list_actions", { text: 123 }),
      toolCallLine(3, "popclip_trigger_action", { text: "hi" }),
      toolCallLine(4, "popclip_append_clipboard", {}),
    ];
    for (const line of badCalls) {
      const reply = JSON.parse(handleRequest(h, line) ?? "{}") as { error: { code: number } };
      expect(reply.error.code).toBe(JSONRPC_INVALID_PARAMS);
    }
  });

  test("marks failed actions with isError and derives trigger_action enum from ACTION_IDS", () => {
    const sys = new ConfigurableSystem();
    sys.allowOpen = false;
    const h = makeHost(sys);
    const failedLine = toolCallLine(5, "popclip_trigger_action", { action: "search", text: "hi" });
    const failed = JSON.parse(handleRequest(h, failedLine) ?? "{}") as {
      result: { isError?: boolean; content: { text: string }[] };
    };
    expect(failed.result.isError).toBe(true);
    expect(failed.result.content[0]?.text).toBe("Could not open the search.");

    const unknownLine = toolCallLine(6, "popclip_trigger_action", { action: "nope", text: "hi" });
    const unknownAct = JSON.parse(handleRequest(h, unknownLine) ?? "{}") as { result: { isError?: boolean } };
    expect(unknownAct.result.isError).toBe(true);

    const listReq = '{"jsonrpc":"2.0","id":7,"method":"tools/list"}';
    const list = JSON.parse(handleRequest(h, listReq) ?? "{}") as ToolListReply;
    const trigger = list.result.tools.find((t) => t.name === "popclip_trigger_action");
    expect(trigger?.inputSchema.properties.action?.enum).toEqual(ACTION_IDS);
    expect(trigger?.description).toContain("claude");
    expect(Object.keys(TOOL_REGISTRY)).toEqual(TOOL_NAMES);
  });
});
