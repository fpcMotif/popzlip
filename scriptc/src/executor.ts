import {
  appendClipboard,
  escapeForAppleScript,
  toLower,
  toMarkdownBold,
  toMarkdownCode,
  toMarkdownItalic,
  toMarkdownQuote,
  toTitleCase,
  toUpper,
  urlEncode,
} from "./actions.ts";
import type { Config } from "./config.ts";
import type { Action, ActionKind, ActionOutcome, CopyMenuResult } from "./types.ts";

export interface SystemPort {
  readClipboard(): string;
  writeClipboard(text: string): void;
  openUrl(url: string): boolean;
  runAppleScript(source: string): boolean;
  runShell(command: string): boolean;
}

export interface GrabPort {
  frontmostPid(): number;
  selfPid(): number;
  axSelectedText(pid: number): string;
  pressCopyMenu(pid: number): number;
  pbChangeCount(): number;
  pbSnapshot(): void;
  pbRestoreIfUnchanged(expected: number): boolean;
  readClipboard(): string;
  sleepMs(ms: number): void;
}

export const COPY_POLL_MS = 5;
export const COPY_POLL_TRIES = 25;
const COPY_MENU_PRESSED: CopyMenuResult = 1;

export function sanitizeNonNegativeInt(value: number | undefined, fallback: number): number {
  const safeFallback = Number.isFinite(fallback) ? Math.max(0, Math.floor(fallback)) : 0;
  if (value === undefined || !Number.isFinite(value)) return safeFallback;
  return Math.max(0, Math.floor(value));
}

export function sanitizeNonNegativeMs(value: number | undefined, fallback: number): number {
  const safeFallback = Number.isFinite(fallback) ? Math.max(0, fallback) : 0;
  if (value === undefined || !Number.isFinite(value)) return safeFallback;
  return Math.max(0, value);
}

export function grabSelectionWith(port: GrabPort): string {
  const pid = port.frontmostPid();
  if (pid < 0 || pid === port.selfPid()) return "";
  const direct = port.axSelectedText(pid);
  if (direct.length > 0) return direct;

  const before = port.pbChangeCount();
  if (port.pressCopyMenu(pid) !== COPY_MENU_PRESSED) return "";
  const afterPress = port.pbChangeCount();
  if (afterPress !== before) {
    const copied = port.readClipboard();
    port.pbRestoreIfUnchanged(afterPress);
    return copied;
  }
  for (let i = 0; i < COPY_POLL_TRIES; i++) {
    port.sleepMs(COPY_POLL_MS);
    const now = port.pbChangeCount();
    if (now !== before) {
      const copied = port.readClipboard();
      if (copied.length > 0) port.pbRestoreIfUnchanged(now);
      return copied;
    }
  }
  return "";
}

export function searchUrl(template: string, text: string): string {
  const query = urlEncode(text);
  return template.includes("{query}") ? template.split("{query}").join(query) : template + query;
}

const MAILTO_HEX = "0123456789ABCDEF";

function isAsciiAlnumByte(b: number): boolean {
  return (b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122);
}

function isSafeMailtoByte(b: number): boolean {
  return isAsciiAlnumByte(b) || b === 64 || b === 46 || b === 43 || b === 45 || b === 95;
}

export function encodeMailtoAddress(text: string): string {
  const bytes = Buffer.from(text.trim(), "utf8");
  let out = "";
  for (const b of bytes) {
    if (isSafeMailtoByte(b)) out += String.fromCharCode(b);
    else out += "%" + MAILTO_HEX.charAt(b >> 4) + MAILTO_HEX.charAt(b & 15);
  }
  return out;
}

function escapeHtml(text: string): string {
  return text.split("&").join("&amp;").split("<").join("&lt;").split(">").join("&gt;").split("\n").join("<br>");
}

function notesScript(text: string, title: string): string {
  const cleanTitle = title.trim();
  const entry = escapeForAppleScript(`<div>${escapeHtml(text)}</div>`);
  if (cleanTitle.length === 0) {
    return `tell application "Notes" to tell default account to make new note with properties {body:"${entry}"}`;
  }
  const heading = escapeForAppleScript(`<h1>${escapeHtml(cleanTitle)}</h1>`);
  return [
    'tell application "Notes"',
    `  set matches to notes of default folder of default account whose name is "${escapeForAppleScript(cleanTitle)}"`,
    "  if (count of matches) is 0 then",
    `    make new note at default folder of default account with properties {body:"${heading}${entry}"}`,
    "  else",
    "    set inbox to item 1 of matches",
    `    set body of inbox to (body of inbox) & "${entry}"`,
    "  end if",
    "end tell",
  ].join("\n");
}

function draftsScript(text: string, tag: string): string {
  const cleanTag = tag.trim();
  const tags = cleanTag.length > 0 ? `, tag list:{"${escapeForAppleScript(cleanTag)}"}` : "";
  return `tell application "Drafts" to make new draft with properties {content:"${escapeForAppleScript(text)}", flagged:false${tags}}`;
}

function linkUrl(act: Action, text: string): string {
  const target = act.payload.length > 0 ? act.payload : text.trim();
  return target.includes("://") ? target : `https://${target}`;
}

type ActionHandler = (act: Action, text: string, cfg: Config, sys: SystemPort) => ActionOutcome;

function ok(message: string): ActionOutcome {
  return { ok: true, message };
}

function fail(message: string): ActionOutcome {
  return { ok: false, message };
}

function fromBool(succeeded: boolean, successMsg: string, failureMsg: string): ActionOutcome {
  return succeeded ? ok(successMsg) : fail(failureMsg);
}

function runTransform(transform: (text: string) => string): ActionHandler {
  return (_act, text, _cfg, sys) => {
    const result = transform(text);
    sys.writeClipboard(result);
    return ok(result);
  };
}

const ACTION_HANDLERS: Record<ActionKind, ActionHandler> = {
  copy: (_act, text, _cfg, sys) => {
    sys.writeClipboard(text);
    return ok("Copied to clipboard.");
  },
  cut: (_act, text, _cfg, sys) => {
    sys.writeClipboard(text);
    return ok("Copied to clipboard.");
  },
  paste: () => ok("No change."),
  search: (_act, text, cfg, sys) =>
    fromBool(sys.openUrl(searchUrl(cfg.searchEngine, text)), "Opened the search.", "Could not open the search."),
  open_url: (act, text, _cfg, sys) =>
    fromBool(sys.openUrl(linkUrl(act, text)), "Opened the link.", "Could not open the link."),
  email: (_act, text, _cfg, sys) =>
    fromBool(sys.openUrl(`mailto:${encodeMailtoAddress(text)}`), "Opened a new email.", "Could not open Mail."),
  dictionary: (_act, text, _cfg, sys) =>
    fromBool(sys.openUrl(`dict://${urlEncode(text.trim())}`), "Opened Dictionary.", "Could not open Dictionary."),
  calculate: (act, _text, _cfg, sys) => {
    sys.writeClipboard(act.payload);
    return ok(act.payload);
  },
  upper_case: runTransform(toUpper),
  lower_case: runTransform(toLower),
  title_case: runTransform(toTitleCase),
  markdown_bold: runTransform(toMarkdownBold),
  markdown_italic: runTransform(toMarkdownItalic),
  markdown_code: runTransform(toMarkdownCode),
  markdown_quote: runTransform(toMarkdownQuote),
  word_count: () => ok("No change."),
  terminal: (_act, text, _cfg, sys) =>
    fromBool(sys.runShell(text), "Started the command.", "Could not start the command."),
  append_clipboard: (_act, text, _cfg, sys) => {
    sys.writeClipboard(appendClipboard(sys.readClipboard(), text));
    return ok("Appended to clipboard.");
  },
  notes: (_act, text, cfg, sys) =>
    fromBool(
      sys.runAppleScript(notesScript(text, cfg.notesTitle)),
      "Saved to Notes.",
      "Notes did not accept the text.",
    ),
  drafts: (_act, text, cfg, sys) =>
    fromBool(
      sys.runAppleScript(draftsScript(text, cfg.draftsTag)),
      "Saved to Drafts.",
      "Drafts did not accept the text.",
    ),
  claude: (_act, text, _cfg, sys) =>
    fromBool(sys.openUrl(`claude://claude.ai/new?q=${urlEncode(text)}`), "Opened Claude.", "Could not open Claude."),
};

export function executeActionResult(act: Action, text: string, cfg: Config, sys: SystemPort): ActionOutcome {
  return ACTION_HANDLERS[act.kind](act, text, cfg, sys);
}

export function executeAction(act: Action, text: string, cfg: Config, sys: SystemPort): string {
  return executeActionResult(act, text, cfg, sys).message;
}
