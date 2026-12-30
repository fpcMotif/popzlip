export type TokenKind = "ident" | "number" | "string" | "template" | "regex" | "punct";

export interface TsToken {
  kind: TokenKind;
  text: string;
  line: number;
}

export interface TsComment {
  text: string;
  line: number;
}

export interface TsLexResult {
  tokens: TsToken[];
  comments: TsComment[];
}

interface LexState {
  src: string;
  pos: number;
  line: number;
  tokens: TsToken[];
  comments: TsComment[];
  templateBraces: number[];
  parenIsControl: boolean[];
  lastParenWasControl: boolean;
}

const REGEX_PREFIX_KEYWORDS = new Set([
  "return", "case", "throw", "in", "instanceof", "typeof", "void", "delete",
  "new", "yield", "await", "of", "else", "do", "as", "satisfies",
  "extends", "keyof", "readonly", "infer", "is", "asserts",
]);

const CONTROL_PAREN_KEYWORDS = new Set(["if", "for", "while", "with"]);
const PUNCT_3 = new Set(["===", "!==", ">>>", "<<=", ">>=", "**=", "&&=", "||=", "??=", "..."]);
const PUNCT_2 = new Set([
  "==", "!=", "<=", ">=", "=>", "&&", "||", "??", "?.", "++", "--",
  "**", "<<", ">>", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=",
]);

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function scanQuotedString(st: LexState, quote: string): void {
  const start = st.pos;
  const line = st.line;
  st.pos++;
  while (st.pos < st.src.length) {
    const ch = st.src.charAt(st.pos);
    if (ch === "\\") {
      if (st.src.charAt(st.pos + 1) === "\n") st.line++;
      st.pos += 2;
      continue;
    }
    if (ch === "\n") st.line++;
    st.pos++;
    if (ch === quote) break;
  }
  st.tokens.push({ kind: "string", text: st.src.slice(start, st.pos), line });
}

function scanTemplateSegment(st: LexState, resuming: boolean): void {
  const line = st.line;
  st.pos++;
  while (st.pos < st.src.length) {
    const ch = st.src.charAt(st.pos);
    if (ch === "\\") {
      if (st.src.charAt(st.pos + 1) === "\n") st.line++;
      st.pos += 2;
      continue;
    }
    if (ch === "\n") st.line++;
    if (ch === "`") {
      st.pos++;
      st.tokens.push({ kind: "template", text: resuming ? "}`" : "``", line });
      return;
    }
    if (ch === "$" && st.src.charAt(st.pos + 1) === "{") {
      st.pos += 2;
      st.templateBraces.push(0);
      st.tokens.push({ kind: "template", text: resuming ? "}${" : "`${", line });
      return;
    }
    st.pos++;
  }
  st.tokens.push({ kind: "template", text: "``", line });
}

function canStartRegex(st: LexState): boolean {
  const prev = st.tokens[st.tokens.length - 1];
  if (prev === undefined) return true;
  if (prev.kind === "number" || prev.kind === "string" || prev.kind === "regex") return false;
  if (prev.kind === "template") return prev.text.endsWith("${");
  if (prev.kind === "ident") return REGEX_PREFIX_KEYWORDS.has(prev.text);
  if (prev.text === ")") return st.lastParenWasControl;
  return prev.text !== "]" && prev.text !== "++" && prev.text !== "--";
}

function advanceRegexBody(src: string, start: number): number {
  let pos = start + 1;
  let inClass = false;
  while (pos < src.length) {
    const ch = src.charAt(pos);
    if (ch === "\n" || ch === "\r") return -1;
    if (ch === "\\") {
      const next = src.charAt(pos + 1);
      if (next === "\n" || next === "\r" || next === "") return -1;
      pos += 2;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) return pos + 1;
    pos++;
  }
  return -1;
}

function tryScanRegex(st: LexState): boolean {
  if (!canStartRegex(st)) return false;
  const end = advanceRegexBody(st.src, st.pos);
  if (end < 0) return false;
  const line = st.line;
  st.pos = end;
  while (st.pos < st.src.length && isIdentStart(st.src.charAt(st.pos))) st.pos++;
  st.tokens.push({ kind: "regex", text: "/re/", line });
  return true;
}

function scanBlockComment(st: LexState): void {
  const start = st.pos;
  const line = st.line;
  st.pos += 2;
  while (st.pos < st.src.length) {
    if (st.src.charAt(st.pos) === "*" && st.src.charAt(st.pos + 1) === "/") {
      st.pos += 2;
      break;
    }
    if (st.src.charAt(st.pos) === "\n") st.line++;
    st.pos++;
  }
  st.comments.push({ text: st.src.slice(start, st.pos), line });
}

function scanSlash(st: LexState): void {
  const next = st.src.charAt(st.pos + 1);
  const line = st.line;
  if (next === "/") {
    const start = st.pos;
    st.pos += 2;
    while (st.pos < st.src.length && st.src.charAt(st.pos) !== "\n") st.pos++;
    st.comments.push({ text: st.src.slice(start, st.pos), line });
    return;
  }
  if (next === "*") return scanBlockComment(st);
  if (tryScanRegex(st)) return;
  if (next === "=") {
    st.pos += 2;
    st.tokens.push({ kind: "punct", text: "/=", line });
    return;
  }
  st.pos++;
  st.tokens.push({ kind: "punct", text: "/", line });
}

function scanNumber(st: LexState): void {
  const start = st.pos;
  const line = st.line;
  st.pos++;
  while (st.pos < st.src.length) {
    const ch = st.src.charAt(st.pos);
    const next = st.src.charAt(st.pos + 1);
    if ((ch === "e" || ch === "E") && (next === "+" || next === "-")) {
      st.pos += 2;
      continue;
    }
    if (!isIdentPart(ch) && ch !== ".") break;
    st.pos++;
  }
  st.tokens.push({ kind: "number", text: st.src.slice(start, st.pos), line });
}

function scanIdent(st: LexState): void {
  const start = st.pos;
  const line = st.line;
  st.pos++;
  while (st.pos < st.src.length && isIdentPart(st.src.charAt(st.pos))) st.pos++;
  st.tokens.push({ kind: "ident", text: st.src.slice(start, st.pos), line });
}

function scanBraceOrParen(st: LexState, ch: string): boolean {
  const line = st.line;
  if (ch === "{") {
    const top = st.templateBraces[st.templateBraces.length - 1];
    if (top !== undefined) st.templateBraces[st.templateBraces.length - 1] = top + 1;
    st.pos++;
    st.tokens.push({ kind: "punct", text: "{", line });
    return true;
  }
  if (ch === "}") {
    const top = st.templateBraces[st.templateBraces.length - 1];
    if (top === 0) {
      st.templateBraces.pop();
      scanTemplateSegment(st, true);
      return true;
    }
    if (top !== undefined) st.templateBraces[st.templateBraces.length - 1] = top - 1;
    st.pos++;
    st.tokens.push({ kind: "punct", text: "}", line });
    return true;
  }
  if (ch === "(") {
    const prev = st.tokens[st.tokens.length - 1];
    st.parenIsControl.push(prev !== undefined && prev.kind === "ident" && CONTROL_PAREN_KEYWORDS.has(prev.text));
    st.pos++;
    st.tokens.push({ kind: "punct", text: "(", line });
    return true;
  }
  if (ch === ")") {
    st.lastParenWasControl = st.parenIsControl.pop() ?? false;
    st.pos++;
    st.tokens.push({ kind: "punct", text: ")", line });
    return true;
  }
  return false;
}

function scanOperator(st: LexState): void {
  const line = st.line;
  const s4 = st.src.slice(st.pos, st.pos + 4);
  if (s4 === ">>>=") {
    st.pos += 4;
    st.tokens.push({ kind: "punct", text: s4, line });
    return;
  }
  const s3 = st.src.slice(st.pos, st.pos + 3);
  if (PUNCT_3.has(s3)) {
    st.pos += 3;
    st.tokens.push({ kind: "punct", text: s3, line });
    return;
  }
  const s2 = st.src.slice(st.pos, st.pos + 2);
  if (PUNCT_2.has(s2)) {
    st.pos += 2;
    st.tokens.push({ kind: "punct", text: s2, line });
    return;
  }
  st.tokens.push({ kind: "punct", text: st.src.charAt(st.pos), line });
  st.pos++;
}

function tryScanWhitespaceOrLiteral(st: LexState, ch: string): boolean {
  if (ch === " " || ch === "\t" || ch === "\r") {
    st.pos++;
    return true;
  }
  if (ch === "\n") {
    st.line++;
    st.pos++;
    return true;
  }
  if (ch === "'" || ch === '"') {
    scanQuotedString(st, ch);
    return true;
  }
  if (ch === "`") {
    scanTemplateSegment(st, false);
    return true;
  }
  return false;
}

function stepLex(st: LexState): void {
  const ch = st.src.charAt(st.pos);
  if (tryScanWhitespaceOrLiteral(st, ch)) return;
  if (ch === "/") return scanSlash(st);
  if (isIdentStart(ch)) return scanIdent(st);
  if (isDigit(ch) || (ch === "." && isDigit(st.src.charAt(st.pos + 1)))) return scanNumber(st);
  if (!scanBraceOrParen(st, ch)) scanOperator(st);
}

export function lexTypeScript(source: string): TsLexResult {
  const st: LexState = {
    src: source,
    pos: 0,
    line: 1,
    tokens: [],
    comments: [],
    templateBraces: [],
    parenIsControl: [],
    lastParenWasControl: false,
  };
  while (st.pos < st.src.length) stepLex(st);
  return { tokens: st.tokens, comments: st.comments };
}

function skipCBlockComment(source: string, start: number): { next: number; newlines: string } {
  let i = start + 2;
  let newlines = "";
  while (i < source.length) {
    if (source.charAt(i) === "*" && source.charAt(i + 1) === "/") return { next: i + 2, newlines };
    if (source.charAt(i) === "\n") newlines += "\n";
    i++;
  }
  return { next: i, newlines };
}

function skipCString(source: string, start: number, quote: string): { next: number; text: string } {
  let i = start + 1;
  let text = " ";
  while (i < source.length) {
    const ch = source.charAt(i);
    if (ch === "\\") {
      if (source.charAt(i + 1) === "\n") text += "\n";
      i += 2;
      continue;
    }
    if (ch === "\n") text += "\n";
    i++;
    if (ch === quote) break;
  }
  return { next: i, text };
}

export function stripCLikeStringsAndComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source.charAt(i);
    const next = source.charAt(i + 1);
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source.charAt(i) !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      const skipped = skipCBlockComment(source, i);
      out += skipped.newlines;
      i = skipped.next;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const skipped = skipCString(source, i, ch);
      out += skipped.text;
      i = skipped.next;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}
