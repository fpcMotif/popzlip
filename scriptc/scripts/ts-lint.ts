import { lexTypeScript, type TsComment, type TsToken } from "./ts-lexer.ts";
import { analyzeFunctionMetrics } from "./ts-metrics.ts";

export interface LintViolation {
  check: string;
  file?: string;
  line?: number;
  message: string;
}

export type LintProfile = "src" | "test";

const MAX_LINES = 400;

const VALUE_DECL_KEYWORDS = new Set(["const", "let", "var", "function", "class", "enum", "import", "export"]);
const TYPE_PREFIX_TOKENS = new Set([
  ":",
  "as",
  "satisfies",
  "is",
  "extends",
  "readonly",
  "infer",
  "keyof",
  "|",
  "&",
  "<",
  "=>",
]);
const TYPE_SUFFIX_TOKENS = new Set([">", "|", "&"]);
const TYPE_CONTAINER_PREV = new Set([",", "[", "("]);
const PROP_KEY_PREV = new Set(["{", ",", "("]);
const NON_NULL_NEXT = new Set([".", ")", ";", ",", "]", "["]);
const NON_EXPR_END_KEYWORDS = new Set([
  "return",
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "throw",
  "typeof",
  "void",
  "delete",
  "new",
  "in",
  "of",
  "instanceof",
  "await",
  "yield",
  "as",
  "satisfies",
  "extends",
  "export",
  "import",
  "const",
  "let",
  "var",
]);
const CLOSE_TYPE_DELIMS = new Set([">", ")", "}"]);
const STOP_TYPE_SCAN = new Set([";", "{", "("]);
const CLOSE_ANGLE_DELIMS = new Set([">", "]", ")"]);
const STOP_ANGLE_SCAN = new Set([";", "{", "}"]);

function addViolation(list: LintViolation[], file: string, line: number, message: string): void {
  list.push({ check: "ts-lint", file, line, message });
}

function isTypeAliasOrGenericDefault(tokens: TsToken[], eqIdx: number): boolean {
  let depth = 0;
  for (let j = eqIdx - 1; j >= 0; j--) {
    const t = tokens[j];
    if (t === undefined) break;
    if (CLOSE_TYPE_DELIMS.has(t.text)) depth++;
    else if (t.text === "<") {
      if (depth === 0) return true;
      depth--;
    } else if (STOP_TYPE_SCAN.has(t.text)) return false;
    else if (depth === 0 && t.kind === "ident" && t.text === "type") return true;
  }
  return false;
}

function isTypeStartBeforeBracket(tokens: TsToken[], bracketIdx: number): boolean {
  const before = tokens[bracketIdx - 1];
  if (before?.text === ":") return true;
  return before?.text === "=" && isTypeAliasOrGenericDefault(tokens, bracketIdx - 1);
}

function isInsideAngleOrType(tokens: TsToken[], idx: number): boolean {
  let depth = 0;
  for (let j = idx - 1; j >= 0; j--) {
    const t = tokens[j];
    if (t === undefined) break;
    if (CLOSE_ANGLE_DELIMS.has(t.text)) depth++;
    else if (t.text === "<") {
      if (depth === 0) return true;
      depth--;
    } else if (t.text === "[" || t.text === "(") {
      if (depth === 0) return isTypeStartBeforeBracket(tokens, j);
      depth--;
    } else if (STOP_ANGLE_SCAN.has(t.text)) return false;
  }
  return false;
}

function isNonTypeContext(prev: TsToken | undefined, next: TsToken | undefined): boolean {
  if (prev?.text === "." || prev?.text === "?.") return true;
  if (prev?.kind === "ident" && VALUE_DECL_KEYWORDS.has(prev.text)) return true;
  return prev !== undefined && PROP_KEY_PREV.has(prev.text) && next?.text === ":";
}

function isTypePosition(tokens: TsToken[], i: number): boolean {
  const prev = tokens[i - 1];
  const next = tokens[i + 1];
  if (isNonTypeContext(prev, next)) return false;
  if (prev !== undefined && TYPE_PREFIX_TOKENS.has(prev.text)) return true;
  if (next !== undefined && TYPE_SUFFIX_TOKENS.has(next.text)) return true;
  if (next?.text === "[" && tokens[i + 2]?.text === "]") return true;
  if (prev?.text === "=" && isTypeAliasOrGenericDefault(tokens, i - 1)) return true;
  if (prev !== undefined && TYPE_CONTAINER_PREV.has(prev.text)) return isInsideAngleOrType(tokens, i);
  return false;
}

function isNonNullAssertion(tokens: TsToken[], i: number): boolean {
  const prev = tokens[i - 1];
  const tok = tokens[i];
  const next = tokens[i + 1];
  if (prev === undefined || tok === undefined || next === undefined) return false;
  if (!NON_NULL_NEXT.has(next.text) || prev.line !== tok.line) return false;
  if (prev.text === ")" || prev.text === "]") return true;
  return prev.kind === "ident" && !NON_EXPR_END_KEYWORDS.has(prev.text);
}

function checkImportExtension(tokens: TsToken[], i: number, file: string, out: LintViolation[]): void {
  const tok = tokens[i];
  if (tok === undefined || tok.kind !== "string") return;
  const prev = tokens[i - 1];
  const isFrom = prev?.kind === "ident" && (prev.text === "from" || prev.text === "import");
  const isDyn = prev?.text === "(" && tokens[i - 2]?.kind === "ident" && tokens[i - 2]?.text === "import";
  if (!isFrom && !isDyn) return;
  const spec = tok.text.slice(1, -1);
  if ((spec.startsWith("./") || spec.startsWith("../")) && !spec.endsWith(".ts")) {
    addViolation(out, file, tok.line, `relative import must include .ts extension: "${spec}"`);
  }
}

function checkComments(comments: TsComment[], file: string, out: LintViolation[]): void {
  for (const c of comments) {
    if (/@ts-(?:ignore|expect-error|nocheck)\b/.test(c.text)) {
      addViolation(out, file, c.line, `forbidden TypeScript directive comment (${c.text.trim()})`);
    }
    const warn = /\b(TODO|FIXME|HACK|XXX)\b/i.exec(c.text);
    if (warn !== null) addViolation(out, file, c.line, `forbidden warning comment (${warn[1]})`);
  }
}

function checkVarOrExportDefault(tokens: TsToken[], i: number, file: string, out: LintViolation[]): void {
  const tok = tokens[i];
  if (tok === undefined || tok.kind !== "ident") return;
  const prev = tokens[i - 1];
  const next = tokens[i + 1];
  if (tok.text === "export" && next?.kind === "ident" && next.text === "default") {
    addViolation(out, file, tok.line, "forbidden 'export default'");
  }
  if (tok.text === "var" && prev?.text !== "." && prev?.text !== "?." && next?.text !== ":") {
    addViolation(out, file, tok.line, "forbidden 'var' declaration");
  }
}

function checkCommonToken(tokens: TsToken[], i: number, file: string, out: LintViolation[]): void {
  const tok = tokens[i];
  if (tok === undefined) return;
  if (tok.kind === "ident" && tok.text === "any" && isTypePosition(tokens, i)) {
    addViolation(out, file, tok.line, "forbidden explicit 'any' type");
  }
  checkVarOrExportDefault(tokens, i, file, out);
  if (tok.kind === "punct" && (tok.text === "==" || tok.text === "!=")) {
    addViolation(out, file, tok.line, `forbidden loose equality '${tok.text}'`);
  }
}

function checkConsoleCall(tokens: TsToken[], i: number, file: string, out: LintViolation[]): void {
  const tok = tokens[i];
  if (tok === undefined || tok.kind !== "ident" || tok.text !== "console") return;
  const prev = tokens[i - 1];
  if (prev?.text === "." || prev?.text === "?.") return;
  const dot = tokens[i + 1];
  const method = tokens[i + 2];
  if ((dot?.text !== "." && dot?.text !== "?.") || method?.kind !== "ident") return;
  if (method.text !== "log" && method.text !== "error") {
    addViolation(out, file, tok.line, `forbidden console.${method.text} (only console.log and console.error allowed)`);
  }
}

function checkSrcOnlyToken(tokens: TsToken[], i: number, file: string, out: LintViolation[]): void {
  const tok = tokens[i];
  if (tok === undefined) return;
  const next = tokens[i + 1];
  if (tok.kind === "ident" && tok.text === "unknown" && isTypePosition(tokens, i)) {
    addViolation(out, file, tok.line, "forbidden 'unknown' type (scriptc --strict SC6107)");
  }
  if (tok.kind === "ident" && tok.text === "as" && next?.kind === "ident" && next.text === "const") {
    addViolation(out, file, tok.line, "forbidden 'as const' assertion (scriptc --strict SC6001)");
  }
  if (tok.kind === "punct" && tok.text === "!" && isNonNullAssertion(tokens, i)) {
    addViolation(out, file, tok.line, "forbidden non-null assertion '!'");
  }
  checkConsoleCall(tokens, i, file, out);
  checkImportExtension(tokens, i, file, out);
}

function isDotToken(tok: TsToken | undefined): boolean {
  return tok?.text === "." || tok?.text === "?.";
}

function isCallStart(tokens: TsToken[], idx: number): boolean {
  const open = tokens[idx];
  return open?.text === "(" || (open?.text === "?." && tokens[idx + 1]?.text === "(");
}

function checkTestOnlyToken(tokens: TsToken[], i: number, file: string, out: LintViolation[]): void {
  const tok = tokens[i];
  if (tok === undefined || tok.kind !== "ident" || tok.text !== "mock") return;
  const prop = tokens[i + 2];
  if (!isDotToken(tokens[i + 1]) || prop?.kind !== "ident" || prop.text !== "module") return;
  if (!isCallStart(tokens, i + 3)) return;
  addViolation(out, file, tok.line, "forbidden 'mock.module(' in tests (use dependency-injected ports instead)");
}

export function lintTypeScriptSource(source: string, file: string, profile: LintProfile): LintViolation[] {
  const violations: LintViolation[] = [];
  const sourceLines = source.length === 0 ? [] : source.replace(/\r?\n$/, "").split(/\r?\n/);
  if (sourceLines.length > MAX_LINES) {
    addViolation(violations, file, MAX_LINES + 1, `max-lines: ${sourceLines.length} > ${MAX_LINES}`);
  }
  const { tokens, comments } = lexTypeScript(source);
  checkComments(comments, file, violations);
  for (let i = 0; i < tokens.length; i++) {
    checkCommonToken(tokens, i, file, violations);
    if (profile === "src") checkSrcOnlyToken(tokens, i, file, violations);
    else checkTestOnlyToken(tokens, i, file, violations);
  }
  if (profile === "src") analyzeFunctionMetrics(tokens, sourceLines, file, violations);
  return violations;
}
