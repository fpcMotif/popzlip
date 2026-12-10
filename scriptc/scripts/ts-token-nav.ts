import type { TsToken } from "./ts-lexer.ts";

const TYPE_LITERAL_PREFIX = new Set([":", "|", "&", "<", ",", "(", "[", "=>", "readonly", "keyof", "typeof"]);
const OPEN_DELIMS = new Set(["(", "{", "[", "<"]);
const CLOSE_DELIMS = new Set([")", "}", "]", ">"]);
const TYPE_STOP_PUNCT = new Set([";", ",", "="]);

interface DelimCounters {
  angle: number;
  paren: number;
  bracket: number;
}

export function findMatching(tokens: TsToken[], openIdx: number, open: string, close: string): number {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === undefined) break;
    if (t.text === open) depth++;
    else if (t.text === close && --depth === 0) return i;
  }
  return tokens.length - 1;
}

function stepTypeDelims(text: string, d: DelimCounters): "continue" | "break" | "other" {
  if (text === "(") return (d.paren++, "continue");
  if (text === ")") return d.paren === 0 ? "break" : (d.paren--, "continue");
  if (text === "[") return (d.bracket++, "continue");
  if (text === "]") return d.bracket === 0 ? "break" : (d.bracket--, "continue");
  if (text === "<") return (d.angle++, "continue");
  if (text === ">" && d.angle > 0) return (d.angle--, "continue");
  return "other";
}

function handleTopTypeToken(tokens: TsToken[], i: number, stopAtArrow: boolean): number {
  const t = tokens[i];
  if (t === undefined || TYPE_STOP_PUNCT.has(t.text) || (stopAtArrow && t.text === "=>")) return -1;
  if (t.text !== "{") return i + 1;
  const prev = tokens[i - 1];
  return prev !== undefined && TYPE_LITERAL_PREFIX.has(prev.text) ? findMatching(tokens, i, "{", "}") + 1 : -1;
}

export function skipTypeAnnotation(tokens: TsToken[], colonIdx: number, stopAtArrow: boolean): number {
  const d: DelimCounters = { angle: 0, paren: 0, bracket: 0 };
  let i = colonIdx + 1;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t === undefined) break;
    const status = stepTypeDelims(t.text, d);
    if (status === "break") break;
    if (status === "continue" || d.angle > 0 || d.paren > 0 || d.bracket > 0) {
      i++;
      continue;
    }
    const nextIdx = handleTopTypeToken(tokens, i, stopAtArrow);
    if (nextIdx < 0) break;
    i = nextIdx;
  }
  return i;
}

export function countDefaultParams(tokens: TsToken[], openParen: number, closeParen: number): number {
  let count = 0;
  let depth = 0;
  for (let i = openParen + 1; i < closeParen; i++) {
    const t = tokens[i];
    if (t === undefined) break;
    if (OPEN_DELIMS.has(t.text)) depth++;
    else if (CLOSE_DELIMS.has(t.text)) depth--;
    else if (depth === 0 && t.text === "=") count++;
  }
  return count;
}

function stepExprDelims(text: string, d: DelimCounters): "inside" | "unmatched" | "other" {
  if (text === "(") return (d.paren++, "inside");
  if (text === "[") return (d.bracket++, "inside");
  if (text === "{") return (d.angle++, "inside");
  if (text === ")") return d.paren > 0 ? (d.paren--, "inside") : "unmatched";
  if (text === "]") return d.bracket > 0 ? (d.bracket--, "inside") : "unmatched";
  if (text === "}") return d.angle > 0 ? (d.angle--, "inside") : "unmatched";
  return "other";
}

export function findArrowExprEnd(tokens: TsToken[], start: number, limit: number): number {
  const d: DelimCounters = { angle: 0, paren: 0, bracket: 0 };
  for (let i = start; i < limit; i++) {
    const t = tokens[i];
    if (t === undefined) return i;
    const status = stepExprDelims(t.text, d);
    if (status === "unmatched") return i;
    const atTop = d.angle === 0 && d.paren === 0 && d.bracket === 0;
    if (status === "other" && atTop && (t.text === "," || t.text === ";")) return i;
  }
  return limit;
}

function skipUntilSemi(tokens: TsToken[], start: number, limit: number, skipBraces: boolean): number {
  let j = start;
  while (j < limit && tokens[j]?.text !== ";") {
    if (skipBraces && tokens[j]?.text === "{") j = findMatching(tokens, j, "{", "}");
    j++;
  }
  return j + 1;
}

function skipInterfaceDecl(tokens: TsToken[], i: number, limit: number): number {
  let j = i + 1;
  while (j < limit && tokens[j]?.text !== "{") j++;
  return j < limit ? findMatching(tokens, j, "{", "}") + 1 : limit;
}

function isTypeAliasStart(tokens: TsToken[], i: number): boolean {
  const next2 = tokens[i + 2]?.text;
  return tokens[i]?.text === "type" && tokens[i + 1]?.kind === "ident" && (next2 === "=" || next2 === "<");
}

export function trySkipDecl(tokens: TsToken[], i: number, limit: number): number {
  const tok = tokens[i];
  const prev = tokens[i - 1];
  if (tok === undefined || tok.kind !== "ident" || prev?.text === "." || prev?.text === "?.") return -1;
  if (tok.text === "interface") return skipInterfaceDecl(tokens, i, limit);
  if (tok.text === "declare" || (tok.text === "import" && tokens[i + 1]?.text !== "(")) {
    return skipUntilSemi(tokens, i + 1, limit, false);
  }
  return isTypeAliasStart(tokens, i) ? skipUntilSemi(tokens, i + 2, limit, true) : -1;
}
