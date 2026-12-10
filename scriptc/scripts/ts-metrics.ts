import type { TsToken } from "./ts-lexer.ts";
import {
  countDefaultParams,
  findArrowExprEnd,
  findMatching,
  skipTypeAnnotation,
  trySkipDecl,
} from "./ts-token-nav.ts";

export interface MetricViolation {
  check: string;
  file?: string;
  line?: number;
  message: string;
}

const MAX_FN_LINES = 60;
const MAX_DEPTH = 3;
const MAX_COMPLEXITY = 12;

const COMPLEXITY_PUNCT = new Set(["&&", "||", "??", "&&=", "||=", "??="]);
const METHOD_PREV = new Set([
  "{", "}", ";", ",", "public", "private", "protected", "static",
  "async", "readonly", "override", "get", "set", "*",
]);
const NON_METHOD_NAMES = new Set([
  "if", "for", "while", "switch", "catch", "with", "function", "return", "throw", "new",
  "typeof", "delete", "void", "await", "yield", "case", "else", "do", "try", "finally",
  "class", "interface", "type", "enum", "import", "export", "const", "let", "var",
]);
const STMT_START_KEYWORDS = new Set([
  "if", "for", "while", "do", "switch", "try", "return", "throw",
  "break", "continue", "const", "let", "var", "else", "case", "default",
]);
const LOOP_KEYWORDS = new Set(["for", "while", "do", "switch"]);

interface FnMetrics {
  name: string;
  startLine: number;
  endLine: number;
  complexity: number;
  maxDepth: number;
  depth: number;
}

interface AnalyzerCtx {
  tokens: TsToken[];
  sourceLines: string[];
  file: string;
  violations: MetricViolation[];
}

interface SimpleDelims {
  paren: number;
  bracket: number;
}

function addViolation(ctx: AnalyzerCtx, line: number, message: string): void {
  ctx.violations.push({ check: "ts-lint", file: ctx.file, line, message });
}

function countNonBlankLines(lines: string[], startLine: number, endLine: number): number {
  let count = 0;
  const maxIdx = Math.min(lines.length, endLine);
  for (let lineNo = Math.max(1, startLine); lineNo <= maxIdx; lineNo++) {
    const line = lines[lineNo - 1];
    if (line !== undefined && line.trim().length > 0) count++;
  }
  return count;
}

function reportFnMetrics(ctx: AnalyzerCtx, fn: FnMetrics): void {
  const nonBlank = countNonBlankLines(ctx.sourceLines, fn.startLine, fn.endLine);
  if (nonBlank > MAX_FN_LINES) {
    addViolation(ctx, fn.startLine, `max-lines-per-function (${fn.name}): ${nonBlank} > ${MAX_FN_LINES}`);
  }
  if (fn.maxDepth > MAX_DEPTH) addViolation(ctx, fn.startLine, `max-depth (${fn.name}): ${fn.maxDepth} > ${MAX_DEPTH}`);
  if (fn.complexity > MAX_COMPLEXITY) {
    addViolation(ctx, fn.startLine, `complexity (${fn.name}): ${fn.complexity} > ${MAX_COMPLEXITY}`);
  }
}

function analyzeBody(
  ctx: AnalyzerCtx, name: string, startLine: number, bodyStart: number, bodyEnd: number, endLine: number, base: number,
): void {
  const fn: FnMetrics = { name, startLine, endLine, complexity: base, maxDepth: 0, depth: 0 };
  scanRange(ctx, bodyStart, bodyEnd, fn);
  reportFnMetrics(ctx, fn);
}

function parseFnAfterParams(
  ctx: AnalyzerCtx, name: string, startLine: number, openParen: number, limit: number, requireBody: boolean,
): number {
  const tokens = ctx.tokens;
  const closeParen = findMatching(tokens, openParen, "(", ")");
  const defaults = countDefaultParams(tokens, openParen, closeParen);
  let after = closeParen + 1;
  if (tokens[after]?.text === ":") after = skipTypeAnnotation(tokens, after, false);
  if (tokens[after]?.text !== "{") return requireBody ? -1 : after;
  const closeBrace = findMatching(tokens, after, "{", "}");
  analyzeBody(ctx, name, startLine, after + 1, closeBrace, tokens[closeBrace]?.line ?? startLine, 1 + defaults);
  return Math.min(limit, closeBrace + 1);
}

function tryParseNamedFn(ctx: AnalyzerCtx, i: number, limit: number): number {
  const tokens = ctx.tokens;
  const tok = tokens[i];
  if (tok === undefined || tok.kind !== "ident" || tok.text !== "function") return -1;
  if (tokens[i - 1]?.text === "." || tokens[i - 1]?.text === "?.") return -1;
  let j = tokens[i + 1]?.text === "*" ? i + 2 : i + 1;
  let name = "<anonymous>";
  if (tokens[j]?.kind === "ident") {
    name = tokens[j]?.text ?? name;
    j++;
  }
  if (tokens[j]?.text === "<") j = findMatching(tokens, j, "<", ">") + 1;
  return tokens[j]?.text === "(" ? parseFnAfterParams(ctx, name, tok.line, j, limit, false) : -1;
}

function tryParseMethod(ctx: AnalyzerCtx, i: number, limit: number): number {
  const tokens = ctx.tokens;
  const tok = tokens[i];
  const prev = tokens[i - 1];
  if (tok === undefined || tok.kind !== "ident" || NON_METHOD_NAMES.has(tok.text)) return -1;
  if (prev === undefined || !METHOD_PREV.has(prev.text)) return -1;
  let j = i + 1;
  if (tokens[j]?.text === "<") j = findMatching(tokens, j, "<", ">") + 1;
  return tokens[j]?.text === "(" ? parseFnAfterParams(ctx, tok.text, tok.line, j, limit, true) : -1;
}

function findArrowHeader(tokens: TsToken[], i: number): { arrowIdx: number; defaults: number } | null {
  const tok = tokens[i];
  if (tok === undefined) return null;
  if (tok.text === "(") {
    const closeParen = findMatching(tokens, i, "(", ")");
    let after = closeParen + 1;
    if (tokens[after]?.text === ":") after = skipTypeAnnotation(tokens, after, true);
    if (tokens[after]?.text === "=>") return { arrowIdx: after, defaults: countDefaultParams(tokens, i, closeParen) };
    return null;
  }
  return tok.kind === "ident" && tokens[i + 1]?.text === "=>" ? { arrowIdx: i + 1, defaults: 0 } : null;
}

function tryParseArrow(ctx: AnalyzerCtx, i: number, limit: number): number {
  const header = findArrowHeader(ctx.tokens, i);
  if (header === null || header.arrowIdx >= limit) return -1;
  const startLine = ctx.tokens[i]?.line ?? 1;
  const name = `<arrow>@L${startLine}`;
  if (ctx.tokens[header.arrowIdx + 1]?.text === "{") {
    const closeBrace = findMatching(ctx.tokens, header.arrowIdx + 1, "{", "}");
    analyzeBody(
      ctx,
      name,
      startLine,
      header.arrowIdx + 2,
      closeBrace,
      ctx.tokens[closeBrace]?.line ?? startLine,
      1 + header.defaults,
    );
    return Math.min(limit, closeBrace + 1);
  }
  const exprEnd = findArrowExprEnd(ctx.tokens, header.arrowIdx + 1, limit);
  const endLine = ctx.tokens[Math.max(header.arrowIdx + 1, exprEnd - 1)]?.line ?? startLine;
  analyzeBody(ctx, name, startLine, header.arrowIdx + 1, exprEnd, endLine, 1 + header.defaults);
  return exprEnd;
}

function tryParseNestedFn(ctx: AnalyzerCtx, i: number, limit: number): number {
  const named = tryParseNamedFn(ctx, i, limit);
  if (named >= 0) return named;
  const arrow = tryParseArrow(ctx, i, limit);
  return arrow >= 0 ? arrow : tryParseMethod(ctx, i, limit);
}

function isSimpleStmtStop(tokens: TsToken[], i: number, start: number): boolean {
  const t = tokens[i];
  if (t === undefined || t.text === ";" || t.text === "}") return true;
  if (i <= start || t.kind !== "ident") return false;
  return t.line > (tokens[i - 1]?.line ?? t.line) && STMT_START_KEYWORDS.has(t.text);
}

function updateSimpleDelims(text: string, d: SimpleDelims): void {
  if (text === "(") d.paren++;
  else if (text === ")" && d.paren > 0) d.paren--;
  else if (text === "[") d.bracket++;
  else if (text === "]" && d.bracket > 0) d.bracket--;
}

function scanSimpleStmtTokens(ctx: AnalyzerCtx, start: number, limit: number, fn: FnMetrics): number {
  const tokens = ctx.tokens;
  const d: SimpleDelims = { paren: 0, bracket: 0 };
  let i = start;
  while (i < limit) {
    const t = tokens[i];
    if (t === undefined) break;
    const atTop = d.paren === 0 && d.bracket === 0;
    if (atTop && isSimpleStmtStop(tokens, i, start)) return t.text === ";" ? i + 1 : i;
    const nested = tryParseNestedFn(ctx, i, limit);
    if (nested >= 0) {
      i = nested;
      continue;
    }
    if (atTop && t.text === "{") {
      const closeBrace = findMatching(tokens, i, "{", "}");
      scanRange(ctx, i + 1, Math.min(limit, closeBrace), fn);
      i = Math.min(limit, closeBrace + 1);
      continue;
    }
    countComplexityToken(tokens, i, fn);
    updateSimpleDelims(t.text, d);
    i++;
  }
  return i;
}

function scanSingleStatement(ctx: AnalyzerCtx, start: number, limit: number, fn: FnMetrics): number {
  const first = ctx.tokens[start];
  if (first === undefined || start >= limit) return start;
  if (first.text === "{") {
    const closeBrace = findMatching(ctx.tokens, start, "{", "}");
    scanRange(ctx, start + 1, Math.min(limit, closeBrace), fn);
    return Math.min(limit, closeBrace + 1);
  }
  const ctrlNext = tryParseControlFlow(ctx, start, limit, fn);
  return ctrlNext >= 0 ? ctrlNext : scanSimpleStmtTokens(ctx, start, limit, fn);
}

function parseIfChain(ctx: AnalyzerCtx, start: number, limit: number, fn: FnMetrics): number {
  const tokens = ctx.tokens;
  const prevDepth = fn.depth;
  fn.depth = prevDepth + 1;
  if (fn.depth > fn.maxDepth) fn.maxDepth = fn.depth;
  let i = start;
  while (i < limit) {
    fn.complexity++;
    if (tokens[i + 1]?.text !== "(") {
      i++;
      break;
    }
    const closeParen = findMatching(tokens, i + 1, "(", ")");
    scanRange(ctx, i + 2, Math.min(limit, closeParen), fn);
    i = scanSingleStatement(ctx, closeParen + 1, limit, fn);
    if (tokens[i]?.kind !== "ident" || tokens[i]?.text !== "else") break;
    i++;
    if (tokens[i]?.kind === "ident" && tokens[i]?.text === "if") continue;
    i = scanSingleStatement(ctx, i, limit, fn);
    break;
  }
  fn.depth = prevDepth;
  return i;
}

function parseLoopOrSwitch(ctx: AnalyzerCtx, start: number, limit: number, fn: FnMetrics): number {
  const tokens = ctx.tokens;
  const kw = tokens[start]?.text ?? "";
  const prevDepth = fn.depth;
  fn.depth = prevDepth + 1;
  if (fn.depth > fn.maxDepth) fn.maxDepth = fn.depth;
  if (kw !== "switch") fn.complexity++;
  let i = start + 1;
  if (kw === "do") {
    i = scanSingleStatement(ctx, i, limit, fn);
    if (tokens[i]?.text === "while" && tokens[i + 1]?.text === "(") {
      const closeParen = findMatching(tokens, i + 1, "(", ")");
      scanRange(ctx, i + 2, Math.min(limit, closeParen), fn);
      i = tokens[closeParen + 1]?.text === ";" ? closeParen + 2 : closeParen + 1;
    }
    fn.depth = prevDepth;
    return i;
  }
  if (tokens[i]?.text === "(") {
    const closeParen = findMatching(tokens, i, "(", ")");
    scanRange(ctx, i + 1, Math.min(limit, closeParen), fn);
    i = closeParen + 1;
  }
  i = scanSingleStatement(ctx, i, limit, fn);
  fn.depth = prevDepth;
  return i;
}

function tryParseControlFlow(ctx: AnalyzerCtx, i: number, limit: number, fn: FnMetrics): number {
  const tok = ctx.tokens[i];
  const prev = ctx.tokens[i - 1];
  if (tok === undefined || tok.kind !== "ident" || prev?.text === "." || prev?.text === "?.") return -1;
  if (tok.text === "if") return parseIfChain(ctx, i, limit, fn);
  return LOOP_KEYWORDS.has(tok.text) ? parseLoopOrSwitch(ctx, i, limit, fn) : -1;
}

function isTernaryQuestion(tokens: TsToken[], i: number): boolean {
  const tok = tokens[i];
  if (tok === undefined || tok.kind !== "punct" || tok.text !== "?") return false;
  const next = tokens[i + 1]?.text;
  return next !== ":" && next !== "," && next !== ")";
}

function countComplexityToken(tokens: TsToken[], i: number, fn: FnMetrics): void {
  const tok = tokens[i];
  if (tok === undefined) return;
  if (tok.kind === "punct" && COMPLEXITY_PUNCT.has(tok.text)) {
    fn.complexity++;
    return;
  }
  if (isTernaryQuestion(tokens, i)) {
    fn.complexity++;
    return;
  }
  if (tok.kind === "ident" && (tok.text === "case" || tok.text === "catch") && tokens[i - 1]?.text !== ".") {
    fn.complexity++;
  }
}

function isTypedVarDecl(tokens: TsToken[], i: number): boolean {
  const tok = tokens[i];
  const isVarKw = tok !== undefined && (tok.text === "const" || tok.text === "let");
  return isVarKw && tokens[i + 1]?.kind === "ident" && tokens[i + 2]?.text === ":";
}

function scanRange(ctx: AnalyzerCtx, start: number, limit: number, fn: FnMetrics | null): void {
  const tokens = ctx.tokens;
  let i = start;
  while (i < limit) {
    const skipped = trySkipDecl(tokens, i, limit);
    if (skipped >= 0) {
      i = skipped;
      continue;
    }
    if (isTypedVarDecl(tokens, i)) {
      i = skipTypeAnnotation(tokens, i + 2, false);
      continue;
    }
    const nested = tryParseNestedFn(ctx, i, limit);
    if (nested >= 0) {
      i = nested;
      continue;
    }
    if (fn !== null) {
      const ctrl = tryParseControlFlow(ctx, i, limit, fn);
      if (ctrl >= 0) {
        i = ctrl;
        continue;
      }
      countComplexityToken(tokens, i, fn);
    }
    i++;
  }
}

export function analyzeFunctionMetrics(
  tokens: TsToken[], sourceLines: string[], file: string, violations: MetricViolation[],
): void {
  scanRange({ tokens, sourceLines, file, violations }, 0, tokens.length, null);
}
