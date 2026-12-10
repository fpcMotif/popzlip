import { evaluateMathExpression, formatMathValue } from "./math.ts";
import type { Action, ActionId, ActionKind, TextStats, YamlExtension } from "./types.ts";

export interface ActionSpec {
  id: ActionId;
  defaultLabel: string;
}

export const ACTION_SPECS: Record<ActionKind, ActionSpec> = {
  copy: { id: "copy", defaultLabel: "Copy" },
  cut: { id: "cut", defaultLabel: "Cut" },
  paste: { id: "paste", defaultLabel: "Paste" },
  search: { id: "search", defaultLabel: "Search" },
  open_url: { id: "open_url", defaultLabel: "Open Link" },
  email: { id: "email", defaultLabel: "Email" },
  dictionary: { id: "dictionary", defaultLabel: "Define" },
  calculate: { id: "calculate", defaultLabel: "Calculate" },
  upper_case: { id: "upper", defaultLabel: "UPPER" },
  lower_case: { id: "lower", defaultLabel: "lower" },
  title_case: { id: "title", defaultLabel: "Title" },
  markdown_bold: { id: "md_bold", defaultLabel: "**B**" },
  markdown_italic: { id: "md_italic", defaultLabel: "*I*" },
  markdown_code: { id: "md_code", defaultLabel: "`code`" },
  markdown_quote: { id: "md_quote", defaultLabel: "> Quote" },
  word_count: { id: "word_count", defaultLabel: "Word Count" },
  terminal: { id: "terminal", defaultLabel: ">_" },
  append_clipboard: { id: "append", defaultLabel: "+" },
  notes: { id: "notes", defaultLabel: "Notes" },
  drafts: { id: "drafts", defaultLabel: "Drafts" },
  claude: { id: "claude", defaultLabel: "Claude" },
};

const ACTION_KINDS: ActionKind[] = [
  "copy",
  "cut",
  "paste",
  "search",
  "open_url",
  "email",
  "dictionary",
  "calculate",
  "upper_case",
  "lower_case",
  "title_case",
  "markdown_bold",
  "markdown_italic",
  "markdown_code",
  "markdown_quote",
  "word_count",
  "terminal",
  "append_clipboard",
  "notes",
  "drafts",
  "claude",
];

export const ACTION_IDS: ActionId[] = ACTION_KINDS.map((kind) => ACTION_SPECS[kind].id);

export function isActionId(value: string): value is ActionId {
  for (const id of ACTION_IDS) {
    if (id === value) return true;
  }
  return false;
}

const URL_SCHEMES = ["http://", "https://", "ftp://"];
const TLDS = [".com", ".org", ".net", ".io", ".dev", ".ai", ".app", ".co", ".edu", ".gov", ".cn"];

function isDigit(c: string): boolean {
  return c >= "0" && c <= "9";
}

function isAsciiLetter(c: string): boolean {
  return (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");
}

function isWhitespace(c: string): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\v" || c === "\f";
}

function hasWhitespace(text: string): boolean {
  for (const c of text) {
    if (isWhitespace(c)) return true;
  }
  return false;
}

function hostEnd(text: string): number {
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === "/" || c === "?" || c === "#" || c === ":") return i;
  }
  return text.length;
}

function isValidHost(host: string): boolean {
  if (host.length < 4 || host.startsWith(".") || host.endsWith(".") || host.includes("..")) return false;
  for (const c of host) {
    if (!isAsciiLetter(c) && !isDigit(c) && c !== "." && c !== "-") return false;
  }
  return true;
}

function hasAllowedScheme(lower: string): boolean {
  for (const scheme of URL_SCHEMES) {
    if (lower.startsWith(scheme) && lower.length > scheme.length) return true;
  }
  return false;
}

function hasKnownTld(host: string): boolean {
  for (const tld of TLDS) {
    if (host.length > tld.length && host.endsWith(tld)) return true;
  }
  return false;
}

export function isUrl(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 4 || hasWhitespace(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (hasAllowedScheme(lower)) return true;
  if (lower.includes("://")) return false;
  const host = lower.slice(0, hostEnd(lower));
  if (!isValidHost(host)) return false;
  return lower.startsWith("www.") || hasKnownTld(host);
}

export function isEmail(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 5 || trimmed.includes(" ")) return false;
  const at = trimmed.indexOf("@");
  if (at <= 0 || at >= trimmed.length - 3) return false;
  const domain = trimmed.slice(at + 1);
  const dot = domain.indexOf(".");
  return dot > 0 && dot < domain.length - 1;
}

export function evaluateMath(text: string): number | null {
  return evaluateMathExpression(text);
}

export function formatMathResult(result: number): string {
  return formatMathValue(result);
}

function mapAscii(text: string, upper: boolean): string {
  let out = "";
  for (const c of text) {
    const isLowerAscii = c >= "a" && c <= "z";
    const isUpperAscii = c >= "A" && c <= "Z";
    if (upper && isLowerAscii) out += c.toUpperCase();
    else if (!upper && isUpperAscii) out += c.toLowerCase();
    else out += c;
  }
  return out;
}

export function toUpper(text: string): string {
  return mapAscii(text, true);
}

export function toLower(text: string): string {
  return mapAscii(text, false);
}

export function toTitleCase(text: string): string {
  let out = "";
  let capNext = true;
  for (const c of text) {
    if (isAsciiLetter(c)) {
      out += capNext ? c.toUpperCase() : c.toLowerCase();
      capNext = false;
    } else {
      out += c;
      capNext = true;
    }
  }
  return out;
}

export function toMarkdownBold(text: string): string {
  return `**${text}**`;
}

export function toMarkdownItalic(text: string): string {
  return `*${text}*`;
}

export function toMarkdownCode(text: string): string {
  return `\`${text}\``;
}

export function toMarkdownQuote(text: string): string {
  return `> ${text}`;
}

export function appendClipboard(current: string, addition: string): string {
  return current.length > 0 ? `${current}\n${addition}` : addition;
}

const HEX = "0123456789ABCDEF";

function isUnreservedByte(b: number): boolean {
  const isAlnum = (b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122);
  return isAlnum || b === 45 || b === 95 || b === 46 || b === 126;
}

export function urlEncode(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  let out = "";
  for (const b of bytes) {
    if (isUnreservedByte(b)) out += String.fromCharCode(b);
    else if (b === 32) out += "+";
    else out += "%" + HEX.charAt(b >> 4) + HEX.charAt(b & 15);
  }
  return out;
}

export function escapeForAppleScript(text: string): string {
  let out = "";
  for (const c of text) {
    if (c === '"' || c === "\\") out += "\\" + c;
    else if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c === "\t") out += "\\t";
    else if (c === "\0") continue;
    else if (c === "\u2028" || c === "\u2029") out += "\\n";
    else out += c;
  }
  return out;
}

export function countStats(text: string): TextStats {
  let words = 0;
  let lines = text.length > 0 ? 1 : 0;
  let inWord = false;
  for (const c of text) {
    if (c === "\n") lines++;
    if (isWhitespace(c)) inWord = false;
    else if (!inWord) {
      words++;
      inWord = true;
    }
  }
  return { words, chars: Buffer.byteLength(text, "utf8"), lines };
}

function stripQuotes(value: string): string {
  let v = value.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    v = v.slice(1, v.length - 1);
  }
  return v;
}

const YAML_HEADERS = ["#popclip", "# popclip", "#xpop", "# xpop"];

function setYamlField(ext: YamlExtension, key: string, value: string): void {
  if (key === "name") ext.name = value;
  else if (key === "icon") ext.icon = value;
  else if (key === "url") ext.url = value;
  else if (key === "shell script") ext.shellScript = value;
  else if (key === "key combo") ext.keyCombo = value;
}

export function parseYamlExtension(yaml: string): YamlExtension | null {
  const trimmed = yaml.trim();
  if (!YAML_HEADERS.some((h) => trimmed.startsWith(h))) return null;
  const ext: YamlExtension = { name: "", icon: "", url: "", shellScript: "", keyCombo: "" };
  for (const raw of trimmed.split("\n")) {
    const line = raw.trim();
    const colon = line.indexOf(":");
    if (line.startsWith("#") || colon < 0) continue;
    setYamlField(ext, line.slice(0, colon).trim(), stripQuotes(line.slice(colon + 1)));
  }
  return ext.name.length > 0 ? ext : null;
}

function makeAction(kind: ActionKind, label = ACTION_SPECS[kind].defaultLabel, payload = ""): Action {
  return { id: ACTION_SPECS[kind].id, label, kind, payload };
}

export function getActionsForSelection(text: string, canPaste: boolean): Action[] {
  const list: Action[] = [];
  const trimmed = text.trim();
  if (trimmed.length > 0) {
    list.push(makeAction("copy"), makeAction("cut"), makeAction("terminal"), makeAction("append_clipboard"));
    list.push(makeAction("notes"), makeAction("drafts"), makeAction("claude"), makeAction("search"));
    if (isUrl(trimmed)) list.push(makeAction("open_url", ACTION_SPECS.open_url.defaultLabel, trimmed));
    if (isEmail(trimmed)) list.push(makeAction("email", ACTION_SPECS.email.defaultLabel, trimmed));
    const math = evaluateMath(trimmed);
    if (math !== null) {
      const label = formatMathResult(math);
      list.push(makeAction("calculate", label, label));
    }
    if (!trimmed.includes(" ") && trimmed.length <= 30) list.push(makeAction("dictionary"));
    list.push(makeAction("upper_case"), makeAction("lower_case"), makeAction("title_case"));
    list.push(makeAction("markdown_bold"), makeAction("markdown_code"));
    const stats = countStats(trimmed);
    const count = `${stats.words}w, ${stats.chars}c`;
    list.push(makeAction("word_count", count, count));
  }
  if (canPaste) list.push(makeAction("paste"));
  return list;
}

export function filterActions(list: Action[], ids: string[]): Action[] {
  if (ids.length === 0) return list;
  const seen: string[] = [];
  const out: Action[] = [];
  for (const id of ids) {
    if (seen.includes(id)) continue;
    seen.push(id);
    for (const a of list) {
      if (a.id === id) out.push(a);
    }
  }
  return out;
}
