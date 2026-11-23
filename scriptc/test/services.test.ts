import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getActionsForSelection } from "../src/actions.ts";
import {
  defaultConfig,
  getConfigValue,
  loadConfig,
  loadConfigForEdit,
  parseConfig,
  popupActionIds,
  saveConfig,
  setConfigValue,
} from "../src/config.ts";
import { executeAction, type GrabPort, grabSelectionWith, searchUrl, type SystemPort } from "../src/executor.ts";
import { handleRequest, type McpHost } from "../src/mcp.ts";

class FakeSystem implements SystemPort {
  clipboard = "";
  opened: string[] = [];
  scripts: string[] = [];
  shells: string[] = [];
  readClipboard(): string {
    return this.clipboard;
  }
  writeClipboard(text: string): void {
    this.clipboard = text;
  }
  openUrl(url: string): boolean {
    this.opened.push(url);
    return true;
  }
  runAppleScript(source: string): boolean {
    this.scripts.push(source);
    return true;
  }
  runShell(command: string): boolean {
    this.shells.push(command);
    return true;
  }
}

function act(text: string, id: string) {
  const found = getActionsForSelection(text, true).find((a) => a.id === id);
  if (found === undefined) throw new Error(`no ${id} action for ${text}`);
  return found;
}

describe("config", () => {
  test("ported get/set cases", () => {
    const cfg = defaultConfig();
    expect(getConfigValue(cfg, "search_engine")).toBe("https://www.google.com/search?q={query}");
    expect(getConfigValue(cfg, "theme")).toBe("dark");
    setConfigValue(cfg, "theme", "light");
    expect(getConfigValue(cfg, "theme")).toBe("light");
    setConfigValue(cfg, "enable_math", "false");
    expect(getConfigValue(cfg, "enable_math")).toBe("false");
    expect(setConfigValue(cfg, "nope", "1")).toBe(false);
  });

  test("persists to disk, unlike the Zig version", () => {
    const path = join(mkdtempSync(join(tmpdir(), "popzlip-")), "nested", "config.json");
    const cfg = defaultConfig();
    setConfigValue(cfg, "search_engine", "https://duckduckgo.com/?q={query}");
    saveConfig(path, cfg);
    expect(loadConfig(path).searchEngine).toBe("https://duckduckgo.com/?q={query}");
  });

  test("ignores unknown keys and bad JSON", () => {
    expect(parseConfig('{"theme":"light","x":1}').theme).toBe("light");
    expect(loadConfig("/definitely/missing/config.json").theme).toBe("dark");
  });

  test("an edit refuses a file it cannot parse instead of resetting the other settings", () => {
    const dir = mkdtempSync(join(tmpdir(), "popzlip-"));
    const broken = join(dir, "broken.json");
    writeFileSync(broken, '{"theme":"light","notes_title":"Work"');
    expect(loadConfigForEdit(broken)).toBeNull();
    const notAnObject = join(dir, "array.json");
    writeFileSync(notAnObject, "[]");
    expect(loadConfigForEdit(notAnObject)).toBeNull();
    expect(readFileSync(broken, "utf8")).toBe('{"theme":"light","notes_title":"Work"');
  });

  test("an edit starts from defaults when no file exists and keeps the other settings when one does", () => {
    const path = join(mkdtempSync(join(tmpdir(), "popzlip-")), "config.json");
    expect(loadConfigForEdit(path)?.theme).toBe("dark");
    const cfg = defaultConfig();
    setConfigValue(cfg, "notes_title", "Work");
    saveConfig(path, cfg);
    const edited = loadConfigForEdit(path);
    expect(edited?.notesTitle).toBe("Work");
    expect(readdirSync(join(path, ".."))).toEqual(["config.json"]);
  });

  test("popup shows append, notes, drafts and claude by default, and respects the enable flags", () => {
    const cfg = defaultConfig();
    expect(popupActionIds(cfg)).toEqual(["append", "notes", "drafts", "claude"]);
    setConfigValue(cfg, "enable_notes", "false");
    expect(popupActionIds(cfg)).toEqual(["append", "drafts", "claude"]);
  });

  test("notes_title and drafts_tag are settings with defaults", () => {
    const cfg = defaultConfig();
    expect(getConfigValue(cfg, "notes_title")).toBe("Popzlip Inbox");
    expect(getConfigValue(cfg, "drafts_tag")).toBe("popzlip");
    expect(setConfigValue(cfg, "notes_title", "Reading")).toBe(true);
    expect(parseConfig('{"drafts_tag":"inbox"}').draftsTag).toBe("inbox");
  });
});

describe("executeAction", () => {
  const cfg = defaultConfig();

  test("append adds the selection on a new line after the clipboard", () => {
    const sys = new FakeSystem();
    sys.clipboard = "Initial Line";
    executeAction(act("Appended Line (™)", "append"), "Appended Line (™)", cfg, sys);
    expect(sys.clipboard).toBe("Initial Line\nAppended Line (™)");
  });
});

describe("send to apps", () => {
  const cfg = defaultConfig();

  test("notes appends the selection as escaped HTML to the inbox note without activating Notes", () => {
    const sys = new FakeSystem();
    const text = 'a <b> & "c"\nd';
    executeAction(act(text, "notes"), text, cfg, sys);
    const script = sys.scripts[0] ?? "";
    expect(sys.scripts).toHaveLength(1);
    expect(script).toContain('notes of default folder of default account whose name is "Popzlip Inbox"');
    expect(script).toContain("make new note at default folder of default account");
    expect(script).toContain('<div>a &lt;b&gt; &amp; \\"c\\"<br>d</div>');
    expect(script).not.toContain("activate");
  });

  test("notes makes a new note per selection when notes_title is empty", () => {
    const sys = new FakeSystem();
    const own = defaultConfig();
    setConfigValue(own, "notes_title", "");
    executeAction(act("hi", "notes"), "hi", own, sys);
    expect(sys.scripts).toEqual([
      'tell application "Notes" to tell default account to make new note with properties {body:"<div>hi</div>"}',
    ]);
  });

  test("drafts creates a tagged draft through AppleScript without opening Drafts", () => {
    const sys = new FakeSystem();
    executeAction(act('say "hi"', "drafts"), 'say "hi"', cfg, sys);
    expect(sys.scripts).toEqual([
      'tell application "Drafts" to make new draft with properties {content:"say \\"hi\\"", flagged:false, tag list:{"popzlip"}}',
    ]);
    expect(sys.opened).toEqual([]);
  });

  test("claude opens a new Claude chat with the selection filled in", () => {
    const sys = new FakeSystem();
    executeAction(act("hello world!", "claude"), "hello world!", cfg, sys);
    expect(sys.opened).toEqual(["claude://claude.ai/new?q=hello+world%21"]);
  });

  test("search uses the configured engine template", () => {
    const sys = new FakeSystem();
    const custom = defaultConfig();
    setConfigValue(custom, "search_engine", "https://kagi.com/search?q={query}");
    executeAction(act("zig vs ts", "search"), "zig vs ts", custom, sys);
    expect(sys.opened).toEqual(["https://kagi.com/search?q=zig+vs+ts"]);
    expect(searchUrl("https://x.test/?q=", "a b")).toBe("https://x.test/?q=a+b");
  });

  test("open_url adds a scheme to bare domains", () => {
    const sys = new FakeSystem();
    executeAction(act("github.com", "open_url"), "github.com", cfg, sys);
    expect(sys.opened).toEqual(["https://github.com"]);
  });

  test("transforms and calculate write the result to the clipboard", () => {
    const sys = new FakeSystem();
    executeAction(act("hello", "upper"), "hello", cfg, sys);
    expect(sys.clipboard).toBe("HELLO");
    executeAction(act("12 * 8", "calculate"), "12 * 8", cfg, sys);
    expect(sys.clipboard).toBe("= 96");
  });
});

function host(sys: FakeSystem): McpHost {
  return {
    system: sys,
    config: defaultConfig(),
    currentSelection: () => "selected text",
    rssBytes: () => 8 * 1048576,
    uptimeMs: () => 1500,
  };
}

function call(h: McpHost, name: string, args: Record<string, unknown>): Record<string, unknown> {
  const line = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });
  return JSON.parse(handleRequest(h, line) ?? "null") as Record<string, unknown>;
}

function replyText(reply: Record<string, unknown>): string {
  const result = reply["result"] as { content: { text: string }[] };
  return result.content[0]?.text ?? "";
}

function parseReply(h: McpHost, line: string): unknown {
  return JSON.parse(handleRequest(h, line) ?? "{}");
}

describe("MCP", () => {
  test("initialize and tools/list", () => {
    const h = host(new FakeSystem());
    const init = parseReply(h, '{"jsonrpc":"2.0","id":1,"method":"initialize"}') as {
      result: { serverInfo: { name: string } };
    };
    expect(init.result.serverInfo.name).toBe("popzlip-scriptc-mcp");
    const list = parseReply(h, '{"jsonrpc":"2.0","id":"a","method":"tools/list"}') as {
      id: string;
      result: { tools: { name: string }[] };
    };
    expect(list.id).toBe("a");
    expect(list.result.tools.map((t) => t.name)).toContain("popclip_append_clipboard");
  });

  test("notifications get no reply and bad JSON gets a parse error", () => {
    const h = host(new FakeSystem());
    expect(handleRequest(h, '{"jsonrpc":"2.0","method":"notifications/initialized"}')).toBeNull();
    expect((parseReply(h, "{oops") as { error: { code: number } }).error.code).toBe(-32700);
  });

  test("clipboard text with quotes stays valid JSON", () => {
    const sys = new FakeSystem();
    sys.clipboard = 'say "hi"\n\tbye';
    expect(replyText(call(host(sys), "popclip_read_clipboard", {}))).toBe('say "hi"\n\tbye');
  });

  test("append keeps the existing clipboard", () => {
    const sys = new FakeSystem();
    sys.clipboard = "one";
    call(host(sys), "popclip_append_clipboard", { text: "two" });
    expect(sys.clipboard).toBe("one\ntwo");
  });

  test("trigger_action runs any action by id or kind", () => {
    const sys = new FakeSystem();
    expect(replyText(call(host(sys), "popclip_trigger_action", { action: "calculate", text: "2 ^ 10" }))).toBe(
      "= 1024",
    );
    call(host(sys), "popclip_trigger_action", { action: "title_case", text: "a b" });
    expect(sys.clipboard).toBe("A B");
  });

  test("selection, stats and unknown tools", () => {
    const h = host(new FakeSystem());
    expect(replyText(call(h, "popclip_get_selection", {}))).toBe("selected text");
    expect(replyText(call(h, "popclip_get_stats", {}))).toContain("8.00 MB");
    expect((call(h, "nope", {})["error"] as { code: number }).code).toBe(-32602);
  });
});

function makeGrabPort(overrides: Partial<GrabPort>): GrabPort {
  return {
    frontmostPid: () => 1327,
    selfPid: () => 48286,
    axSelectedText: () => "",
    pressCopyMenu: () => 1,
    pbChangeCount: () => 10,
    pbSnapshot: () => undefined,
    pbRestore: () => undefined,
    readClipboard: () => "",
    sleepMs: () => undefined,
    ...overrides,
  };
}

describe("grabSelectionWith", () => {
  test("does not restore old text over a newly copied screenshot image when clipboard has no string", () => {
    let state = { count: 151, kind: "text", restored: 0, polls: 0 };
    const port = makeGrabPort({
      pbChangeCount: () => state.count,
      pbRestore: () => {
        state = { ...state, restored: state.restored + 1, kind: "text" };
      },
      readClipboard: () => (state.kind === "text" ? "old text" : ""),
      sleepMs: () => {
        state = { ...state, polls: state.polls + 1 };
        if (state.polls === 3) {
          state = { ...state, count: 152, kind: "image" };
        }
      },
    });
    expect(grabSelectionWith(port)).toBe("");
    expect(state.restored).toBe(0);
    expect(state.kind).toBe("image");
  });

  test("does not snapshot the pasteboard when Copy menu is disabled or skipped", () => {
    let snapshots = 0;
    const port = makeGrabPort({ pressCopyMenu: () => 0, pbSnapshot: () => void snapshots++ });
    expect(grabSelectionWith(port)).toBe("");
    expect(snapshots).toBe(0);
  });

  test("restores an existing image clipboard even when the target app takes 110ms to finish Copy", () => {
    let state = { count: 144, kind: "image", text: "", restored: 0, elapsedMs: 0 };
    const port = makeGrabPort({
      pbChangeCount: () => state.count,
      pbRestore: () => {
        state = { ...state, restored: state.restored + 1, kind: "image" };
      },
      readClipboard: () => state.text,
      sleepMs: (ms: number) => {
        state.elapsedMs += ms;
        if (state.elapsedMs >= 110 && state.count === 144) {
          state = { ...state, count: 145, kind: "text", text: "selected web text" };
        }
      },
    });
    expect(grabSelectionWith(port)).toBe("selected web text");
    expect(state.restored).toBe(1);
    expect(state.kind).toBe("image");
  });
});
