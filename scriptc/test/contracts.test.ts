import { describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkBenchScriptText,
  checkCApiSync,
  checkConstantParity,
  checkDocsAntiDrift,
  checkFfiSync,
  checkMetadataSync,
  checkPopupActionToggles,
  lintTypeScriptSource,
  runAllContractChecks,
} from "../scripts/verify-contracts.ts";
import { CONFIG_KEYS, POPUP_ACTION_TOGGLES } from "../src/config.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function withTempRepoCopy(relPaths: string[], run: (tmpRoot: string) => void): void {
  const tmpRoot = mkdtempSync(join(tmpdir(), "popzlip-contracts-"));
  try {
    for (const rel of relPaths) {
      const dst = join(tmpRoot, rel);
      mkdirSync(dirname(dst), { recursive: true });
      cpSync(join(REPO_ROOT, rel), dst);
    }
    run(tmpRoot);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

describe("live repository contract checks", () => {
  test("runAllContractChecks passes 100% on the live repo", () => {
    const report = runAllContractChecks(REPO_ROOT);
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.name)).toEqual([
      "ffi-sync",
      "c-api-sync",
      "metadata-sync",
      "constant-parity",
      "ts-lint",
      "runtime-and-scripts",
      "docs-anti-drift",
    ]);
    for (const c of report.checks) {
      expect(c.ok).toBe(true);
      expect(c.failures).toEqual([]);
    }
  });

  test("verifier scripts themselves pass strict src-profile structural lint", () => {
    const scriptsDir = join(REPO_ROOT, "scriptc/scripts");
    const files = readdirSync(scriptsDir)
      .filter((f) => f.endsWith(".ts"))
      .sort();
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const src = readFileSync(join(scriptsDir, f), "utf8");
      expect(lintTypeScriptSource(src, `scriptc/scripts/${f}`, "src")).toEqual([]);
    }
  });
});

describe("TypeScript structural linter self-tests", () => {
  test("catches unknown in src (SC6107) while allowing it in test", () => {
    const snippet = [
      "export function parse(input: unknown): Record<string, unknown> {",
      "  return input as Record<string, unknown>;",
      "}",
    ].join("\n");
    const srcHits = lintTypeScriptSource(snippet, "synthetic.ts", "src");
    expect(srcHits.length).toBeGreaterThanOrEqual(3);
    expect(srcHits.every((v) => v.message.includes("unknown"))).toBe(true);
    expect(lintTypeScriptSource(snippet, "synthetic.test.ts", "test")).toEqual([]);
  });

  test("catches as const (SC6001) and explicit any in src and test", () => {
    const asConst = "export const ITEMS = [1, 2] as const;\n";
    expect(lintTypeScriptSource(asConst, "a.ts", "src").some((v) => v.message.includes("as const"))).toBe(true);

    const anySnippet = "export function f(x: any): number { return (x as any) + 1; }\n";
    expect(lintTypeScriptSource(anySnippet, "a.ts", "src").length).toBe(2);
    expect(lintTypeScriptSource(anySnippet, "a.test.ts", "test").length).toBe(2);
  });

  test("catches non-null assertions without flagging prefix logical NOT", () => {
    const bad = [
      "export function f(a: string[] | null, x: { k: number } | null): number {",
      "  const s = x!.k;",
      "  const b = a![0];",
      "  const c = a[s!];",
      "  const d = [b!, s];",
      "  const e = Number(b!);",
      "  return e!;",
      "}",
    ].join("\n");
    const hits = lintTypeScriptSource(bad, "nn.ts", "src").filter((v) => v.message.includes("non-null"));
    expect(hits.length).toBe(6);

    const good = "export function ok(x: number): boolean { return ![1, 2].includes(x); }\n";
    expect(lintTypeScriptSource(good, "ok.ts", "src")).toEqual([]);
  });

  test("catches ts-comments, warning comments, export default, var, loose eq, console, and import ext", () => {
    const bad = [
      'import { foo } from "./foo";',
      "// @ts-ignore",
      "/* @ts-expect-error */",
      "// @ts-nocheck",
      "// TODO: clean up",
      "/* FIXME later */",
      "// HACK around bug",
      "// XXX check",
      "export default function bad(): boolean {",
      "  var n = 1;",
      "  console.warn(foo);",
      "  console.info(n);",
      "  return n == 1 && n != 2;",
      "}",
    ].join("\n");
    const msgs = lintTypeScriptSource(bad, "bad.ts", "src").map((v) => v.message);
    expect(msgs.some((m) => m.includes(".ts extension"))).toBe(true);
    expect(msgs.filter((m) => m.includes("directive comment")).length).toBe(3);
    expect(msgs.filter((m) => m.includes("warning comment")).length).toBe(4);
    expect(msgs.some((m) => m.includes("export default"))).toBe(true);
    expect(msgs.some((m) => m.includes("'var'"))).toBe(true);
    expect(msgs.some((m) => m.includes("console.warn"))).toBe(true);
    expect(msgs.some((m) => m.includes("console.info"))).toBe(true);
    expect(msgs.filter((m) => m.includes("loose equality")).length).toBe(2);

    const allowedConsole = [
      'import { join } from "node:path";',
      'import { x } from "./x.ts";',
      "export function ok(a: number): boolean {",
      "  console.log(join(x));",
      "  console.error(a);",
      "  return a === 1 && a !== 2;",
      "}",
    ].join("\n");
    expect(lintTypeScriptSource(allowedConsole, "ok.ts", "src")).toEqual([]);
  });

  test("catches complexity > 12 while scoping nested arrows separately", () => {
    const complex = [
      "export function tooComplex(a: number): number {",
      "  if (a === 1 || a === 2 || a === 3 || a === 4 || a === 5 || a === 6) return 1;",
      "  if (a === 7 || a === 8 || a === 9 || a === 10 || a === 11 || a === 12) return 2;",
      "  return 0;",
      "}",
    ].join("\n");
    const hits = lintTypeScriptSource(complex, "c.ts", "src");
    expect(hits.some((v) => v.message.includes("complexity (tooComplex): 13 > 12"))).toBe(true);

    const nestedArrows = [
      "export function ok(x: number | null, y: number | null): number {",
      "  const a = x ?? (() => y ?? 0)();",
      "  const b = x ?? (() => y ?? 1)();",
      "  const c = x ?? (() => y ?? 2)();",
      "  const d = x ?? y ?? a ?? b ?? c ?? 3;",
      "  return d;",
      "}",
    ].join("\n");
    expect(lintTypeScriptSource(nestedArrows, "ok.ts", "src")).toEqual([]);
  });

  test("catches max-depth > 3 while allowing flat else-if chains", () => {
    const deep = [
      "export function tooDeep(a: boolean, b: boolean, c: boolean, d: boolean): number {",
      "  if (a) {",
      "    if (b) {",
      "      if (c) {",
      "        if (d) return 1;",
      "      }",
      "    }",
      "  }",
      "  return 0;",
      "}",
    ].join("\n");
    const hits = lintTypeScriptSource(deep, "d.ts", "src");
    expect(hits.some((v) => v.message.includes("max-depth (tooDeep): 4 > 3"))).toBe(true);

    const flatChain = [
      "export function chain(items: number[]): number {",
      "  let out = 0;",
      "  for (const x of items) {",
      "    if (x === 1) out += 1;",
      "    else if (x === 2) out += 2;",
      "    else if (x === 3) out += 3;",
      "    else if (x === 4) out += 4;",
      "    else if (x === 5) out += 5;",
      "    else out += 6;",
      "  }",
      "  return out;",
      "}",
    ].join("\n");
    expect(lintTypeScriptSource(flatChain, "flat.ts", "src")).toEqual([]);
  });

  test("catches max-lines-per-function > 60 (skipping blank lines) and max-lines > 400", () => {
    const body56 = Array.from({ length: 56 }, (_, i) => `  x += ${i};`).join("\n");
    const blanks = "\n".repeat(15);
    const okFn = `export function okLen(): number {\n  let x = 0;\n${blanks}${body56}\n  return x;\n}\n`;
    expect(lintTypeScriptSource(okFn, "len.ts", "src")).toEqual([]);

    const body57 = Array.from({ length: 57 }, (_, i) => `  x += ${i};`).join("\n");
    const tooLongFn = `export function longFn(): number {\n  let x = 0;\n${body57}\n  return x;\n}\n`;
    const fnHits = lintTypeScriptSource(tooLongFn, "len.ts", "src");
    expect(fnHits.some((v) => v.message.includes("max-lines-per-function (longFn): 61 > 60"))).toBe(true);

    const file401 = Array.from({ length: 401 }, (_, i) => `export const c${i} = ${i};`).join("\n");
    expect(lintTypeScriptSource(file401, "big.ts", "src").some((v) => v.message.includes("max-lines"))).toBe(true);
    const testHits = lintTypeScriptSource(file401, "big.test.ts", "test");
    expect(testHits.some((v) => v.message.includes("max-lines"))).toBe(true);
  });

  test("ignores strings, template text, regexes, and normal comments while catching template expressions", () => {
    const clean = [
      "// Normal prose mentioning any, unknown, as const, ==, !=, var, export default, console.warn, x!.y",
      'export const s1 = "let x: any = y as unknown; var z = 1 == 2; // @ts-ignore TODO";',
      "export const s2 = `template text with any unknown as const == != var console.warn`;",
      "export const re = /any|unknown|==|!=|var|TODO/g;",
      "export function ratio(a: number, b: number): number { return (a + b) / 2; }",
    ].join("\n");
    expect(lintTypeScriptSource(clean, "clean.ts", "src")).toEqual([]);

    const badInterp = "export function interp(x: number): string { return `v=${x as unknown}`; }\n";
    expect(lintTypeScriptSource(badInterp, "interp.ts", "src").some((v) => v.message.includes("unknown"))).toBe(true);
  });

  test("forbids process-global mock.module( in test profile while ignoring strings, comments, and local mock()", () => {
    const bad = [
      'import { mock } from "bun:test";',
      'mock.module("../src/native.ts", () => ({}));',
      'mock?.module("../src/system.ts", () => ({}));',
    ].join("\n");
    const hits = lintTypeScriptSource(bad, "bad.test.ts", "test");
    expect(hits.filter((v) => v.message.includes("mock.module(")).length).toBe(2);

    const ok = [
      'import { mock } from "bun:test";',
      "// Never call mock.module( in tests",
      'const note = "mock.module(\'x\')";',
      "const fn = mock(() => 1);",
      "export const res = fn() + note.length;",
    ].join("\n");
    expect(lintTypeScriptSource(ok, "ok.test.ts", "test")).toEqual([]);
  });
});

describe("cross-file contract check self-tests", () => {
  test("checkBenchScriptText catches stale MCP tool names and hardcoded test counts", () => {
    const stale = [
      '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_actions","arguments":{}}}',
      'echo "bun test (43)"',
    ].join("\n");
    const hits = checkBenchScriptText(stale, "scriptc/bench/run.sh");
    expect(hits.some((h) => h.message.includes("list_actions"))).toBe(true);
    expect(hits.some((h) => h.message.includes("hardcoded test count"))).toBe(true);
  });

  test("checkPopupActionToggles verifies every enable_* boolean key maps to a valid ActionId", () => {
    expect(checkPopupActionToggles(POPUP_ACTION_TOGGLES, CONFIG_KEYS)).toEqual([]);

    const missing = checkPopupActionToggles({ append: "enable_append", notes: "enable_notes" }, CONFIG_KEYS);
    expect(missing.some((h) => h.message.includes("enable_math"))).toBe(true);

    const bad = checkPopupActionToggles(
      { nope: "enable_append", notes: "theme", calculate: "enable_math" },
      CONFIG_KEYS,
    );
    expect(bad.some((h) => h.message.includes('"nope"'))).toBe(true);
    expect(bad.some((h) => h.message.includes('POPUP_ACTION_TOGGLES["notes"]'))).toBe(true);
    expect(bad.some((h) => h.message.includes("enable_notes"))).toBe(true);
  });

  test("checkFfiSync catches stray non-static pz_* symbol and native.ts type drift", () => {
    const files = ["scriptc/native/ffi.json", "scriptc/src/native.ts", "scriptc/native/shim.m"];
    withTempRepoCopy(files, (root) => {
      const shimPath = join(root, "scriptc/native/shim.m");
      writeFileSync(shimPath, readFileSync(shimPath, "utf8") + "\nvoid pz_stray_helper(void) {}\n");
      const nativePath = join(root, "scriptc/src/native.ts");
      writeFileSync(nativePath, readFileSync(nativePath, "utf8").replace("pzNowMs(): number;", "pzNowMs(): string;"));
      const hits = checkFfiSync(root);
      expect(hits.some((h) => h.message.includes("pz_stray_helper"))).toBe(true);
      expect(hits.some((h) => h.message.includes("pzNowMs"))).toBe(true);
    });
  });

  test("checkCApiSync catches missing header prototype and hand-duplicated extern in XCTest", () => {
    const files = ["src/c_api.zig", "src/c_api.h", "xctest/PopClipZigTests.m"];
    withTempRepoCopy(files, (root) => {
      const hPath = join(root, "src/c_api.h");
      writeFileSync(hPath, readFileSync(hPath, "utf8").replace("void popclip_init(void);", ""));
      const mPath = join(root, "xctest/PopClipZigTests.m");
      writeFileSync(mPath, readFileSync(mPath, "utf8") + "\nextern void popclip_init(void);\n");
      const hits = checkCApiSync(root);
      expect(hits.some((h) => h.message.includes("popclip_init"))).toBe(true);
      expect(hits.some((h) => h.message.includes("extern popclip_*"))).toBe(true);
    });
  });

  test("checkMetadataSync and checkConstantParity catch version, plist, geometry, and build.zig drift", () => {
    const files = [
      "scriptc/package.json",
      "scriptc/src/version.ts",
      "scriptc/bundle/Info.plist",
      "scriptc/native/shim.m",
      "scriptc/build.sh",
      "build.zig.zon",
      "bundle/Info.plist",
      "xctest/Info.plist",
      "scriptc/src/gesture.ts",
      "scriptc/src/daemon.ts",
      "scriptc/src/guidance-policy.ts",
      "src/event_tap.m",
      "build.zig",
    ];
    withTempRepoCopy(files, (root) => {
      const xctestPlist = join(root, "xctest/Info.plist");
      const badPlist = readFileSync(xctestPlist, "utf8").replace("com.fpc.popzlip.tests", "com.pilotmoon.old");
      writeFileSync(xctestPlist, badPlist);
      const metaHits = checkMetadataSync(root);
      expect(metaHits.some((h) => h.message.includes("com.fpc.popzlip."))).toBe(true);

      const daemonPath = join(root, "scriptc/src/daemon.ts");
      writeFileSync(daemonPath, readFileSync(daemonPath, "utf8").replace("GRAB_DELAY_MS = 45", "GRAB_DELAY_MS = 99"));
      const buildZigPath = join(root, "build.zig");
      writeFileSync(buildZigPath, readFileSync(buildZigPath, "utf8").replace('"src/mcp.zig"', '"src/other.zig"'));
      const constHits = checkConstantParity(root);
      expect(constHits.some((h) => h.message.includes("GRAB_DELAY_MS"))).toBe(true);
      expect(constHits.some((h) => h.message.includes("src/mcp.zig"))).toBe(true);
    });
  });

  test("checkDocsAntiDrift catches missing/oversized/stale README, dead artifacts, and unverified prose files", () => {
    withTempRepoCopy([], (root) => {
      expect(checkDocsAntiDrift(root).some((h) => h.message.includes("README.md is missing"))).toBe(true);
    });

    withTempRepoCopy(["README.md"], (root) => {
      const badReadme = `${"x".repeat(1600)}\npopclip-zig 0.16.0 issue #16 porting-plans/harness/app-bench.ts bun test (43) <1ms latency < 1 ms 5x–16x PID 5958\n`;
      writeFileSync(join(root, "README.md"), badReadme);
      mkdirSync(join(root, "scriptc/bench"), { recursive: true });
      writeFileSync(join(root, "scriptc/bench/results.txt"), "stale");
      writeFileSync(join(root, "scriptc/bench/popzlip.profdata"), "stale");
      writeFileSync(join(root, "AGENTS.md"), "# prose");
      writeFileSync(join(root, "CLAUDE.md"), "# prose");
      writeFileSync(join(root, ".cursorrules"), "prose");

      const msgs = checkDocsAntiDrift(root).map((h) => h.message);
      expect(msgs.some((m) => m.includes("too large"))).toBe(true);
      for (const cmd of ["verify:contracts", "bun test test", "zig build"]) {
        expect(msgs.some((m) => m.includes(`missing required command "${cmd}"`))).toBe(true);
      }
      const staleStrings = [
        "popclip-zig",
        "0.16.0",
        "issue #16",
        "porting-plans/harness/app-bench.ts",
        "bun test (43)",
        "<1ms latency",
        "< 1 ms",
        "5x–16x",
        "PID 5958",
      ];
      for (const stale of staleStrings) {
        expect(msgs.some((m) => m.includes(stale))).toBe(true);
      }
      expect(msgs.some((m) => m.includes("scriptc/bench/results.txt"))).toBe(true);
      expect(msgs.some((m) => m.includes("scriptc/bench/popzlip.profdata"))).toBe(true);
      expect(msgs.some((m) => m.includes("AGENTS.md"))).toBe(true);
      expect(msgs.some((m) => m.includes("CLAUDE.md"))).toBe(true);
      expect(msgs.some((m) => m.includes(".cursorrules"))).toBe(true);
    });
  });
});
