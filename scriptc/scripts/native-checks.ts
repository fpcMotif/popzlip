import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripCLikeStringsAndComments } from "./ts-lexer.ts";

export interface ContractFailure {
  check: string;
  file?: string;
  line?: number;
  message: string;
}

interface FfiCallbackParam {
  callback: { id: string; params: FfiParam[]; returns: string; lifetime?: string };
}

interface FfiContextParam {
  context: string;
}

type FfiParam = string | FfiCallbackParam | FfiContextParam;

interface FfiFnSpec {
  name: string;
  symbol: string;
  params: FfiParam[];
  returns: string;
}

interface FfiManifest {
  functions: FfiFnSpec[];
}

interface TsFnDecl {
  name: string;
  params: string[];
  returns: string;
  line: number;
}

interface CFnDef {
  name: string;
  isStatic: boolean;
  paramCount: number;
  rawParams: string;
  line: number;
}

interface ShimScanState {
  depth: number;
  inObjc: boolean;
  header: string;
  headerLine: number;
  line: number;
  defs: CFnDef[];
}

const OPEN_DELIMS = new Set(["(", "<", "{", "["]);
const CLOSE_DELIMS = new Set([")", ">", "}", "]"]);

export function pushFailure(
  list: ContractFailure[],
  check: string,
  message: string,
  file?: string,
  line?: number,
): void {
  list.push({ check, file, line, message });
}

export function readRepoText(repoRoot: string, relPath: string): string {
  return readFileSync(join(repoRoot, relPath), "utf8");
}

export function stripCommentsOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/\/\/[^\n]*/g, "");
}

function splitTopLevel(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charAt(i);
    if (OPEN_DELIMS.has(ch)) depth++;
    else if (CLOSE_DELIMS.has(ch)) depth--;
    else if (ch === sep && depth === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function ffiScalarToTs(t: string): string {
  if (t === "void") return "void";
  if (t === "bool") return "boolean";
  if (t === "string") return "string";
  if (t === "mutable-bytes" || t === "bytes") return "Uint8Array";
  return "number";
}

function ffiParamToTs(p: FfiParam): string | null {
  if (typeof p === "string") return ffiScalarToTs(p);
  if ("context" in p) return null;
  const cbParams: string[] = [];
  for (const cp of p.callback.params) {
    const mapped = ffiParamToTs(cp);
    if (mapped !== null) cbParams.push(mapped);
  }
  return `(${cbParams.join(", ")}) => ${ffiScalarToTs(p.callback.returns)}`;
}

function ffiParamCArity(p: FfiParam): number {
  if (typeof p === "string") return p === "string" || p === "mutable-bytes" || p === "bytes" ? 2 : 1;
  return 1;
}

function normalizeTsType(raw: string): string {
  const s = raw.replace(/\s+/g, " ").trim();
  const arrowIdx = s.indexOf("=>");
  if (s.startsWith("(") && arrowIdx > 0) {
    const close = s.lastIndexOf(")", arrowIdx);
    const inner = s.slice(1, close).trim();
    const ret = s.slice(arrowIdx + 2).trim();
    const types = inner.length === 0 ? [] : splitTopLevel(inner, ",").map((p) => normalizeTsParamType(p));
    return `(${types.join(", ")}) => ${ret}`;
  }
  return s;
}

function normalizeTsParamType(param: string): string {
  const trimmed = param.trim();
  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed.charAt(i);
    if (OPEN_DELIMS.has(ch)) depth++;
    else if (CLOSE_DELIMS.has(ch)) depth--;
    else if (ch === ":" && depth === 0) return normalizeTsType(trimmed.slice(i + 1));
  }
  return normalizeTsType(trimmed);
}

function parseNativeTs(source: string): Map<string, TsFnDecl> {
  const clean = stripCLikeStringsAndComments(source);
  const map = new Map<string, TsFnDecl>();
  const re = /export\s+declare\s+function\s+([A-Za-z0-9_]+)\s*\(([\s\S]*?)\)\s*:\s*([^;]+);/g;
  for (let m = re.exec(clean); m !== null; m = re.exec(clean)) {
    const name = m[1] ?? "";
    const rawParams = (m[2] ?? "").trim();
    const ret = normalizeTsType(m[3] ?? "");
    const line = clean.slice(0, m.index).split("\n").length;
    const params =
      rawParams.length === 0
        ? []
        : splitTopLevel(rawParams, ",")
            .map((p) => p.trim())
            .filter((p) => p.length > 0)
            .map((p) => normalizeTsParamType(p));
    map.set(name, { name, params, returns: ret, line });
  }
  return map;
}

function countCParams(raw: string): number {
  const trimmed = raw.replace(/\s+/g, " ").trim();
  if (trimmed.length === 0 || trimmed === "void") return 0;
  return splitTopLevel(trimmed, ",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0).length;
}

function parseCFnHeader(header: string, line: number): CFnDef | null {
  const cleaned = header.replace(/^\s*#[^\n]*$/gm, "").trim();
  if (cleaned.length === 0 || /^(?:typedef|enum|struct|@|-|\+)/.test(cleaned)) return null;
  const m = /^(static\s+)?[\s\S]*?[\s*](pz_[A-Za-z0-9_]+)\s*\(([\s\S]*)\)$/.exec(cleaned);
  if (m === null) return null;
  const rawParams = m[3] ?? "";
  return { name: m[2] ?? "", isStatic: m[1] !== undefined, paramCount: countCParams(rawParams), rawParams, line };
}

function updateObjcState(clean: string, i: number, st: ShimScanState): void {
  if (st.depth !== 0 || clean.charAt(i) !== "@") return;
  const rest = clean.slice(i, i + 16);
  if (rest.startsWith("@interface") || rest.startsWith("@implementation")) st.inObjc = true;
  else if (rest.startsWith("@end")) {
    st.inObjc = false;
    st.header = "";
  }
}

function appendHeaderChar(ch: string, st: ShimScanState): void {
  if (ch === ";") {
    st.header = "";
    st.headerLine = st.line;
    return;
  }
  if (st.header.trim().length === 0 && ch.trim().length > 0) st.headerLine = st.line;
  st.header += ch;
}

function stepShimChar(clean: string, i: number, st: ShimScanState): void {
  const ch = clean.charAt(i);
  if (ch === "\n") st.line++;
  updateObjcState(clean, i, st);
  if (ch === "{") {
    if (st.depth === 0 && !st.inObjc) {
      const def = parseCFnHeader(st.header, st.headerLine);
      if (def !== null) st.defs.push(def);
      st.header = "";
    }
    st.depth++;
    return;
  }
  if (ch === "}") {
    if (st.depth > 0) st.depth--;
    return;
  }
  if (st.depth === 0 && !st.inObjc) appendHeaderChar(ch, st);
}

function parseShimPzFunctions(source: string): CFnDef[] {
  const clean = stripCLikeStringsAndComments(source);
  const st: ShimScanState = { depth: 0, inObjc: false, header: "", headerLine: 1, line: 1, defs: [] };
  for (let i = 0; i < clean.length; i++) stepShimChar(clean, i, st);
  return st.defs;
}

function compareFfiVsNative(specs: FfiFnSpec[], nativeMap: Map<string, TsFnDecl>, out: ContractFailure[]): void {
  const seen = new Set<string>();
  for (const spec of specs) {
    if (seen.has(spec.name)) {
      pushFailure(out, "ffi-sync", `duplicate ffi.json function "${spec.name}"`, "scriptc/native/ffi.json");
    }
    seen.add(spec.name);
    const decl = nativeMap.get(spec.name);
    if (decl === undefined) {
      pushFailure(out, "ffi-sync", `missing declaration in native.ts for "${spec.name}"`, "scriptc/src/native.ts");
      continue;
    }
    const expectedParams = spec.params.map(ffiParamToTs).filter((p): p is string => p !== null);
    const expectedRet = ffiScalarToTs(spec.returns);
    if (decl.returns !== expectedRet) {
      const msg = `${spec.name} return mismatch: ${decl.returns} vs ${expectedRet}`;
      pushFailure(out, "ffi-sync", msg, "scriptc/src/native.ts", decl.line);
    }
    if (decl.params.join("|") !== expectedParams.join("|")) {
      const msg = `${spec.name} params mismatch: (${decl.params.join(", ")}) vs (${expectedParams.join(", ")})`;
      pushFailure(out, "ffi-sync", msg, "scriptc/src/native.ts", decl.line);
    }
  }
  for (const [name, decl] of nativeMap) {
    if (!seen.has(name)) {
      pushFailure(out, "ffi-sync", `extra declaration "${name}" in native.ts`, "scriptc/src/native.ts", decl.line);
    }
  }
}

function verifyShimSymbol(spec: FfiFnSpec, def: CFnDef | undefined, out: ContractFailure[]): void {
  if (def === undefined) {
    pushFailure(out, "ffi-sync", `missing non-static C definition "${spec.symbol}" in shim.m`, "scriptc/native/shim.m");
    return;
  }
  let expectedCArity = 0;
  let hasCtx = false;
  for (const p of spec.params) {
    expectedCArity += ffiParamCArity(p);
    if (typeof p !== "string" && "context" in p) hasCtx = true;
  }
  if (def.paramCount !== expectedCArity) {
    const msg = `${spec.symbol} C arity mismatch: shim.m=${def.paramCount} vs ffi.json=${expectedCArity}`;
    pushFailure(out, "ffi-sync", msg, "scriptc/native/shim.m", def.line);
  }
  if (hasCtx && !/\bvoid\s*\*/.test(def.rawParams)) {
    const msg = `${spec.symbol} missing void *ctx parameter in shim.m`;
    pushFailure(out, "ffi-sync", msg, "scriptc/native/shim.m", def.line);
  }
}

function compareFfiVsShim(specs: FfiFnSpec[], shimDefs: CFnDef[], out: ContractFailure[]): void {
  const exportedShim = new Map<string, CFnDef>();
  for (const d of shimDefs) {
    if (d.isStatic) continue;
    if (exportedShim.has(d.name)) {
      pushFailure(out, "ffi-sync", `duplicate non-static "${d.name}" in shim.m`, "scriptc/native/shim.m", d.line);
    }
    exportedShim.set(d.name, d);
  }
  const ffiSymbols = new Set<string>();
  for (const spec of specs) {
    ffiSymbols.add(spec.symbol);
    verifyShimSymbol(spec, exportedShim.get(spec.symbol), out);
  }
  for (const [sym, def] of exportedShim) {
    if (!ffiSymbols.has(sym)) {
      const msg = `stray non-static "${sym}" in shim.m outside ffi.json`;
      pushFailure(out, "ffi-sync", msg, "scriptc/native/shim.m", def.line);
    }
  }
}

export function checkFfiSync(repoRoot: string): ContractFailure[] {
  const out: ContractFailure[] = [];
  const manifest = JSON.parse(readRepoText(repoRoot, "scriptc/native/ffi.json")) as FfiManifest;
  const nativeMap = parseNativeTs(readRepoText(repoRoot, "scriptc/src/native.ts"));
  const shimDefs = parseShimPzFunctions(readRepoText(repoRoot, "scriptc/native/shim.m"));
  compareFfiVsNative(manifest.functions, nativeMap, out);
  compareFfiVsShim(manifest.functions, shimDefs, out);
  return out;
}

function parseZigExports(zigClean: string): Map<string, number> {
  const zigFns = new Map<string, number>();
  const zigRe = /export\s+fn\s+(popclip_[A-Za-z0-9_]+)\s*\(([\s\S]*?)\)/g;
  for (let m = zigRe.exec(zigClean); m !== null; m = zigRe.exec(zigClean)) {
    const arity = splitTopLevel(m[2] ?? "", ",")
      .map((p) => p.trim())
      .filter((p) => p.length > 0).length;
    zigFns.set(m[1] ?? "", arity);
  }
  return zigFns;
}

function parseHeaderDecls(headerClean: string): Map<string, number> {
  const headerFns = new Map<string, number>();
  const headerRe = /(popclip_[A-Za-z0-9_]+)\s*\(([\s\S]*?)\)\s*;/g;
  for (let m = headerRe.exec(headerClean); m !== null; m = headerRe.exec(headerClean)) {
    headerFns.set(m[1] ?? "", countCParams(m[2] ?? ""));
  }
  return headerFns;
}

export function checkCApiSync(repoRoot: string): ContractFailure[] {
  const out: ContractFailure[] = [];
  const zigFns = parseZigExports(stripCLikeStringsAndComments(readRepoText(repoRoot, "src/c_api.zig")));
  const headerClean = stripCLikeStringsAndComments(readRepoText(repoRoot, "src/c_api.h")).replace(/^\s*#[^\n]*$/gm, "");
  const headerFns = parseHeaderDecls(headerClean);
  if (zigFns.size === 0) {
    pushFailure(out, "c-api-sync", "no export fn popclip_* found in src/c_api.zig", "src/c_api.zig");
  }
  for (const [name, zigArity] of zigFns) {
    const hArity = headerFns.get(name);
    if (hArity === undefined) {
      pushFailure(out, "c-api-sync", `missing declaration "${name}" in src/c_api.h`, "src/c_api.h");
    } else if (hArity !== zigArity) {
      pushFailure(out, "c-api-sync", `${name} arity mismatch: zig=${zigArity} vs h=${hArity}`, "src/c_api.h");
    }
  }
  for (const name of headerFns.keys()) {
    if (!zigFns.has(name)) pushFailure(out, "c-api-sync", `extra declaration "${name}" in src/c_api.h`, "src/c_api.h");
  }
  const xctest = stripCommentsOnly(readRepoText(repoRoot, "xctest/PopClipZigTests.m"));
  if (!/^\s*#\s*(?:include|import)\s+"[^"]*c_api\.h"/m.test(xctest)) {
    pushFailure(out, "c-api-sync", "xctest/PopClipZigTests.m must include c_api.h", "xctest/PopClipZigTests.m");
  }
  if (/\bextern\b[^;{}]*\bpopclip_[A-Za-z0-9_]*\s*\(/.test(xctest)) {
    const msg = "xctest/PopClipZigTests.m has hand-duplicated extern popclip_* declaration";
    pushFailure(out, "c-api-sync", msg, "xctest/PopClipZigTests.m");
  }
  return out;
}
