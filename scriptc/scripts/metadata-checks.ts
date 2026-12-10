import { type ContractFailure, pushFailure, readRepoText, stripCommentsOnly } from "./native-checks.ts";

function parsePlistDict(xml: string): Map<string, string | boolean> {
  const map = new Map<string, string | boolean>();
  const re = /<key>([^<]+)<\/key>\s*(?:<string>([^<]*)<\/string>|<(true|false)\s*\/>)/g;
  for (let m = re.exec(xml); m !== null; m = re.exec(xml)) {
    map.set(m[1] ?? "", m[2] !== undefined ? m[2] : m[3] === "true");
  }
  return map;
}

function matchStringConst(source: string, pattern: RegExp): string | null {
  const m = pattern.exec(source);
  return m !== null ? (m[1] ?? null) : null;
}

function parseNumberConst(source: string, pattern: RegExp): number | null {
  const m = pattern.exec(source);
  if (m === null || m[1] === undefined) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function checkScriptcBuildAndPlist(
  plist: Map<string, string | boolean>,
  buildSh: string,
  minMacos: string | null,
  out: ContractFailure[],
): void {
  const plistMin = plist.get("LSMinimumSystemVersion");
  const buildMin = matchStringConst(buildSh, /-mmacosx-version-min=([0-9.]+)/);
  if (minMacos === null || minMacos !== plistMin || minMacos !== buildMin) {
    const msg = `MIN_MACOS_VERSION drift: ts=${minMacos}, plist=${String(plistMin)}, build.sh=${buildMin}`;
    pushFailure(out, "metadata-sync", msg);
  }
  const hasCodesign = /\bcodesign\b[^\n]*--requirements\b[^\n]*designated\s*=>\s*identifier/.test(buildSh);
  const readsPlistId = /CFBundleIdentifier[^\n]*Info\.plist/.test(buildSh);
  if (!hasCodesign || !readsPlistId) {
    pushFailure(
      out,
      "metadata-sync",
      "build.sh must codesign with --requirements designated identifier reading CFBundleIdentifier from Info.plist",
      "scriptc/build.sh",
    );
  }
  const ae = plist.get("NSAppleEventsUsageDescription");
  if (plist.get("LSUIElement") !== true || typeof ae !== "string" || ae.trim().length === 0) {
    pushFailure(
      out,
      "metadata-sync",
      "scriptc/bundle/Info.plist must set LSUIElement=<true/> and NSAppleEventsUsageDescription",
      "scriptc/bundle/Info.plist",
    );
  }
}

function checkScriptcMetadata(repoRoot: string, out: ContractFailure[]): void {
  const pkg = JSON.parse(readRepoText(repoRoot, "scriptc/package.json")) as { version?: string };
  const versionTs = readRepoText(repoRoot, "scriptc/src/version.ts");
  const shimM = readRepoText(repoRoot, "scriptc/native/shim.m");
  const plist = parsePlistDict(readRepoText(repoRoot, "scriptc/bundle/Info.plist"));
  const buildSh = readRepoText(repoRoot, "scriptc/build.sh");
  const appVer = matchStringConst(versionTs, /export\s+const\s+APP_VERSION\s*=\s*"([^"]+)"/);
  const bundleId = matchStringConst(versionTs, /export\s+const\s+BUNDLE_ID\s*=\s*"([^"]+)"/);
  const minMacos = matchStringConst(versionTs, /export\s+const\s+MIN_MACOS_VERSION\s*=\s*"([^"]+)"/);
  const shimVer = matchStringConst(shimM, /#define\s+PZ_APP_VERSION\s+"([^"]+)"/);
  const plistVer = plist.get("CFBundleShortVersionString");
  if (pkg.version !== appVer || appVer !== plistVer || appVer !== shimVer) {
    const msg = `scriptc version drift: pkg=${pkg.version}, ts=${appVer}, plist=${String(plistVer)}, shim=${shimVer}`;
    pushFailure(out, "metadata-sync", msg);
  }
  if (bundleId === null || bundleId !== plist.get("CFBundleIdentifier")) {
    pushFailure(out, "metadata-sync", `BUNDLE_ID (${bundleId}) !== scriptc/bundle/Info.plist CFBundleIdentifier`);
  }
  checkScriptcBuildAndPlist(plist, buildSh, minMacos, out);
}

export function checkMetadataSync(repoRoot: string): ContractFailure[] {
  const out: ContractFailure[] = [];
  checkScriptcMetadata(repoRoot, out);
  const zigPlist = parsePlistDict(readRepoText(repoRoot, "bundle/Info.plist"));
  const zonVer = matchStringConst(readRepoText(repoRoot, "build.zig.zon"), /\.version\s*=\s*"([^"]+)"/);
  if (zonVer === null || zonVer !== zigPlist.get("CFBundleShortVersionString")) {
    pushFailure(
      out,
      "metadata-sync",
      `build.zig.zon .version (${zonVer}) !== bundle/Info.plist CFBundleShortVersionString`,
    );
  }
  const zigAe = zigPlist.get("NSAppleEventsUsageDescription");
  if (typeof zigAe !== "string" || zigAe.trim().length === 0) {
    pushFailure(out, "metadata-sync", "bundle/Info.plist missing NSAppleEventsUsageDescription", "bundle/Info.plist");
  }
  const xctestId = parsePlistDict(readRepoText(repoRoot, "xctest/Info.plist")).get("CFBundleIdentifier");
  if (typeof xctestId !== "string" || !xctestId.startsWith("com.fpc.popzlip.") || xctestId.includes("com.pilotmoon.")) {
    pushFailure(
      out,
      "metadata-sync",
      `xctest/Info.plist CFBundleIdentifier must start with com.fpc.popzlip. (got ${String(xctestId)})`,
      "xctest/Info.plist",
    );
  }
  return out;
}

function checkGuidanceGeometry(guidanceTs: string, shimM: string, out: ContractFailure[]): void {
  const w = parseNumberConst(guidanceTs, /export\s+const\s+GUIDANCE_PANEL_WIDTH\s*=\s*(\d+)/);
  const h = parseNumberConst(guidanceTs, /export\s+const\s+GUIDANCE_PANEL_HEIGHT\s*=\s*(\d+)/);
  if (w !== 380 || h !== 110) {
    pushFailure(out, "constant-parity", `guidance-policy.ts expected 380x110, got ${String(w)}x${String(h)}`);
  }
  const rectRe = new RegExp(
    "(?:g_guidance_panel|effect|g_guidance_view|g_granted_view)\\s*=[\\s\\S]*?" +
      "NSMakeRect\\(\\s*0\\s*,\\s*0\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)\\s*\\)",
    "g",
  );
  let rectCount = 0;
  for (let m = rectRe.exec(shimM); m !== null; m = rectRe.exec(shimM)) {
    rectCount++;
    if (Number(m[1]) !== w || Number(m[2]) !== h) {
      const msg = `shim.m guidance rect ${m[1]}x${m[2]} !== ${String(w)}x${String(h)}`;
      pushFailure(out, "constant-parity", msg, "scriptc/native/shim.m");
    }
  }
  if (rectCount < 4) {
    const msg = `expected >= 4 guidance panel rects in shim.m, found ${rectCount}`;
    pushFailure(out, "constant-parity", msg, "scriptc/native/shim.m");
  }
  const showRe = /pz_guidance_panel_show\([^,]+,[^,]+,\s*(\d+)\s*,\s*(\d+)\s*\)/g;
  let showCount = 0;
  for (let m = showRe.exec(shimM); m !== null; m = showRe.exec(shimM)) {
    showCount++;
    if (Number(m[1]) !== w || Number(m[2]) !== h) {
      const msg = `shim.m pz_guidance_panel_show ${m[1]}x${m[2]} !== ${String(w)}x${String(h)}`;
      pushFailure(out, "constant-parity", msg, "scriptc/native/shim.m");
    }
  }
  if (showCount === 0) {
    pushFailure(out, "constant-parity", "no pz_guidance_panel_show calls found in shim.m", "scriptc/native/shim.m");
  }
}

function checkGestureAndTimingParity(
  gestureTs: string,
  daemonTs: string,
  eventTapM: string,
  out: ContractFailure[],
): void {
  const pairs: [string, number | null, number | null, number][] = [
    [
      "KEY_ESCAPE",
      parseNumberConst(gestureTs, /export\s+const\s+KEY_ESCAPE[^=]*=\s*(0x[0-9a-fA-F]+|\d+)/),
      parseNumberConst(eventTapM, /keycode\s*==\s*(0x[0-9a-fA-F]+|\d+)/),
      0x35,
    ],
    [
      "MIN_DRAG_DISTANCE_SQ",
      parseNumberConst(gestureTs, /export\s+const\s+MIN_DRAG_DISTANCE_SQ[^=]*=\s*(\d+(?:\.\d+)?)/),
      parseNumberConst(eventTapM, /dx\s*\*\s*dx\s*\+\s*dy\s*\*\s*dy\s*>=\s*(\d+(?:\.\d+)?)/),
      16,
    ],
    [
      "MIN_DRAG_EVENTS",
      parseNumberConst(gestureTs, /export\s+const\s+MIN_DRAG_EVENTS[^=]*=\s*(\d+)/),
      parseNumberConst(eventTapM, /g_drag_count\s*>=\s*(\d+)/),
      2,
    ],
    [
      "GRAB_DELAY_MS",
      parseNumberConst(daemonTs, /export\s+const\s+GRAB_DELAY_MS[^=]*=\s*(\d+)/),
      parseNumberConst(eventTapM, /(\d+)\s*\*\s*NSEC_PER_MSEC/),
      45,
    ],
  ];
  for (const [label, tsVal, objcVal, expected] of pairs) {
    if (tsVal !== expected || objcVal !== expected) {
      pushFailure(out, "constant-parity", `${label} mismatch: ts=${String(tsVal)}, event_tap.m=${String(objcVal)}`);
    }
  }
}

export function checkConstantParity(repoRoot: string): ContractFailure[] {
  const out: ContractFailure[] = [];
  const gestureTs = readRepoText(repoRoot, "scriptc/src/gesture.ts");
  const daemonTs = readRepoText(repoRoot, "scriptc/src/daemon.ts");
  const guidanceTs = readRepoText(repoRoot, "scriptc/src/guidance-policy.ts");
  const shimM = stripCommentsOnly(readRepoText(repoRoot, "scriptc/native/shim.m"));
  const eventTapM = stripCommentsOnly(readRepoText(repoRoot, "src/event_tap.m"));
  const buildZig = stripCommentsOnly(readRepoText(repoRoot, "build.zig"));
  const events: [string, string, number][] = [
    ["MOUSE_DOWN", "PZ_MOUSE_DOWN", 1],
    ["MOUSE_DRAGGED", "PZ_MOUSE_DRAGGED", 2],
    ["MOUSE_UP", "PZ_MOUSE_UP", 3],
    ["SCROLL", "PZ_SCROLL", 4],
    ["KEY_DOWN", "PZ_KEY_DOWN", 5],
  ];
  for (const [tsName, cName, expected] of events) {
    const tsRe = new RegExp(`export\\s+const\\s+${tsName}[^=]*=\\s*(0x[0-9a-fA-F]+|\\d+)`);
    const tsVal = parseNumberConst(gestureTs, tsRe);
    const cVal = parseNumberConst(shimM, new RegExp(`\\b${cName}\\s*=\\s*(0x[0-9a-fA-F]+|\\d+)`));
    if (tsVal !== expected || cVal !== expected) {
      pushFailure(out, "constant-parity", `${tsName}/${cName} mismatch: ts=${String(tsVal)}, shim=${String(cVal)}`);
    }
  }
  checkGestureAndTimingParity(gestureTs, daemonTs, eventTapM, out);
  checkGuidanceGeometry(guidanceTs, shimM, out);
  const testSection = buildZig.slice(Math.max(0, buildZig.indexOf('b.step("test"')));
  for (const zigTest of ["src/actions.zig", "src/placement.zig", "src/config.zig", "src/macos.zig", "src/mcp.zig"]) {
    if (!testSection.includes(`"${zigTest}"`)) {
      pushFailure(out, "constant-parity", `build.zig test step missing "${zigTest}"`, "build.zig");
    }
  }
  return out;
}
