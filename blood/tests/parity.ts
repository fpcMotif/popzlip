// Sends the same MCP requests to scriptc's code and to the Blood binary, and compares every reply and every effect.
// Run on Linux, where the Blood build has a pretend Mac: bun tests/parity.ts build/popzlip [count] [seed]
import { handleRequest } from "../../scriptc/src/mcp.ts";
import { defaultConfig } from "../../scriptc/src/config.ts";
import { getActionsForSelection } from "../../scriptc/src/actions.ts";

if (process.platform !== "linux") throw new Error("Linux only: on a Mac this would open links and run commands for real.");
const [binary = "build/popzlip", countText = "4000", seedText = "1"] = process.argv.slice(2);
let state = Number(seedText) >>> 0;
const pick = (n: number): number => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return Math.floor((state / 2 ** 32) * n);
};
const one = <T>(list: T[]): T => list[pick(list.length)] as T;

const PIECES = [
  "hello", "World", "it's", "a.b", ".com", "github.com/x", "https://", "www.", "ftp://", "@", "me@x.io", "é", "™", "你好", "世界",
  "📷", "ß", "\u00a0", "\u3000", "\u200b", "\u2028", "\ufeff", " ", "  ", "\t", "\n", "\r\n", "\v", '"', "\\", "'", "<b>", "&", "%", "+", "$(x)",
  "`", "~", "_", "-", "…", "\u0001", "\u007f", "{query}", "co", ".", "..", "://",
];
// Powers are not random: JavaScript and Blood round the last digit of a huge power differently.
const MATH = ["0", "1", "2", "7", "12", "125", "0.1", ".5", "3.", "99999999999999999999", "1.00005", "0.00005", "+", "-", "*", "/", "%", "(", ")", " ", "\t"];

function sample(): string {
  const roll = pick(10);
  const from = roll < 4 ? MATH : PIECES;
  if (roll === 0) {
    const n = () => (pick(2) ? String(pick(100000) / one([1, 10, 100, 1000, 100000])) : String(pick(50)));
    let text = n();
    for (let i = pick(4) + 1; i > 0; i--) text += one([" + ", "-", " * ", "/", "%", " - "]) + n();
    return text;
  }
  let text = "";
  for (let i = pick(9); i >= 0; i--) text += one(from);
  return text;
}

const requests: string[] = [
  '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
  '{"jsonrpc":"2.0","id":"a\\u00e9","method":"nope"}',
  '{"jsonrpc":"2.0","method":"notifications/initialized"}',
  '{"jsonrpc":"2.0","id":null,"method":"tools/call"}',
  '{"jsonrpc":"2.0","id":2,"method":5}',
  "not json",
  "[1,2]",
  "7",
  '{"id":3,"method":"tools/call","params":{"name":"popclip_list_actions","arguments":{"text":5}}}',
  '{"id":4,"method":"tools/call","params":{"name":"popclip_get_selection","arguments":[]}}',
];
const texts = ["2^3^2", "-2 ^ 2", "1/3", "2/3", "10/4", "-1/8", "0 * -1", "10^20 + 0", "10^21 + 0", "10^23 * 1", "2^1024", "-(2)", "5 % 0", "0/0", "1.00005*1", "0.1+0.2", "2^-1", "-8^0.5", "a@b.c", "x.co", ".com", "😀😀.com"];
for (let a = 0; a < 13; a++) for (let b = 0; b < 13; b++) texts.push(`${a} ^ ${b}`, `(${a} - 7)^${b} + 0.5`);
for (let i = 0; i < Number(countText); i++) texts.push(sample());
let id = 10;
const call = (name: string, args: unknown): void => {
  requests.push(JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } }));
};
for (const text of texts) {
  call("popclip_list_actions", { text });
  for (const a of getActionsForSelection(text, true)) call("popclip_trigger_action", { action: pick(2) ? a.id : a.kind, text });
  if (pick(4) === 0) call("popclip_append_clipboard", { text });
  if (pick(8) === 0) call("popclip_read_clipboard", {});
  if (pick(20) === 0) call("popclip_trigger_action", { action: "nope", text });
}

const effects: string[] = [];
let clipboard = "";
const log = (line: string): boolean => effects.push(`mac: ${line}\n`) > 0;
const host = {
  system: {
    readClipboard: () => clipboard,
    writeClipboard: (text: string) => void log(`clipboard = ${(clipboard = text)}`),
    openUrl: (url: string) => log(`open ${url}`),
    runAppleScript: (source: string) => log(`applescript ${source}`),
    runShell: (command: string) => log(`shell ${command}`),
  },
  config: defaultConfig(),
  currentSelection: () => "",
  rssBytes: () => 0,
  uptimeMs: () => 0,
};
const replies = requests.map((line) => handleRequest(host, line)).filter((line): line is string => line !== null);

const env = { ...process.env, XDG_CONFIG_HOME: "/nonexistent" };
const ran = Bun.spawnSync([binary, "--mcp"], { stdin: Buffer.from(requests.join("\n")), env, maxBuffer: 1 << 30 });
const blood = ran.stdout.toString().split("\n").slice(0, -1);
let different = 0;
for (let i = 0; i < Math.max(replies.length, blood.length); i++) {
  if (replies[i] === blood[i]) continue;
  if (different++ < 8) console.log(`reply ${i}\n  scriptc ${replies[i]}\n  blood   ${blood[i]}`);
}
const want = effects.join("");
const got = ran.stderr.toString();
const sameEffects = want === got;
if (!sameEffects) {
  let at = 0;
  while (want[at] === got[at]) at++;
  console.log(`effects differ at ${at}\n  scriptc ${JSON.stringify(want.slice(at - 60, at + 60))}\n  blood   ${JSON.stringify(got.slice(at - 60, at + 60))}`);
}
console.log(`${texts.length} texts, ${requests.length} requests, ${different} different replies, ${effects.length} effects ${sameEffects ? "identical" : "DIFFERENT"}, exit ${ran.exitCode}`);
process.exit(different === 0 && sameEffects && ran.exitCode === 0 ? 0 : 1);
