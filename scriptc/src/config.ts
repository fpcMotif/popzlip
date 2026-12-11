import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isActionId } from "./actions.ts";
import type { ActionId, ThemeName } from "./types.ts";

export interface Config {
  searchEngine: string;
  terminalApp: string;
  theme: ThemeName;
  enableAppend: boolean;
  enableNotes: boolean;
  enableMath: boolean;
  popupActions: string;
  notesTitle: string;
  draftsTag: string;
}

export type ConfigKey =
  | "search_engine"
  | "terminal_app"
  | "theme"
  | "enable_append"
  | "enable_notes"
  | "enable_math"
  | "popup_actions"
  | "notes_title"
  | "drafts_tag";

export type ConfigFieldKind = "string" | "boolean" | "theme" | "action_list";

export interface ConfigFieldSpec {
  kind: ConfigFieldKind;
  defaultValue: string;
  get(cfg: Config): string;
  set(cfg: Config, value: string): boolean;
}

type JsonScalar = string | number | boolean | null;
type ConfigFile = { [K in ConfigKey]?: JsonScalar };
type ParsedConfig = ConfigFile | JsonScalar | JsonScalar[];

export const CONFIG_KEYS: ConfigKey[] = [
  "search_engine",
  "terminal_app",
  "theme",
  "enable_append",
  "enable_notes",
  "enable_math",
  "popup_actions",
  "notes_title",
  "drafts_tag",
];

function parseStrictBool(value: string): boolean | null {
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return null;
}

function parseTheme(value: string): ThemeName | null {
  if (value === "dark" || value === "light") return value;
  return null;
}

function isValidActionList(value: string): boolean {
  for (const raw of value.split(",")) {
    const id = raw.trim();
    if (id.length > 0 && !isActionId(id)) return false;
  }
  return true;
}

function boolText(value: boolean): string {
  return value ? "true" : "false";
}

export const CONFIG_SPEC: Record<ConfigKey, ConfigFieldSpec> = {
  search_engine: {
    kind: "string",
    defaultValue: "https://www.google.com/search?q={query}",
    get: (cfg) => cfg.searchEngine,
    set: (cfg, value) => {
      cfg.searchEngine = value;
      return true;
    },
  },
  terminal_app: {
    kind: "string",
    defaultValue: "Terminal",
    get: (cfg) => cfg.terminalApp,
    set: (cfg, value) => {
      cfg.terminalApp = value;
      return true;
    },
  },
  theme: {
    kind: "theme",
    defaultValue: "dark",
    get: (cfg) => cfg.theme,
    set: (cfg, value) => {
      const parsed = parseTheme(value);
      if (parsed === null) return false;
      cfg.theme = parsed;
      return true;
    },
  },
  enable_append: {
    kind: "boolean",
    defaultValue: "true",
    get: (cfg) => boolText(cfg.enableAppend),
    set: (cfg, value) => {
      const parsed = parseStrictBool(value);
      if (parsed === null) return false;
      cfg.enableAppend = parsed;
      return true;
    },
  },
  enable_notes: {
    kind: "boolean",
    defaultValue: "true",
    get: (cfg) => boolText(cfg.enableNotes),
    set: (cfg, value) => {
      const parsed = parseStrictBool(value);
      if (parsed === null) return false;
      cfg.enableNotes = parsed;
      return true;
    },
  },
  enable_math: {
    kind: "boolean",
    defaultValue: "true",
    get: (cfg) => boolText(cfg.enableMath),
    set: (cfg, value) => {
      const parsed = parseStrictBool(value);
      if (parsed === null) return false;
      cfg.enableMath = parsed;
      return true;
    },
  },
  popup_actions: {
    kind: "action_list",
    defaultValue: "append,notes,drafts,claude",
    get: (cfg) => cfg.popupActions,
    set: (cfg, value) => {
      if (!isValidActionList(value)) return false;
      cfg.popupActions = value;
      return true;
    },
  },
  notes_title: {
    kind: "string",
    defaultValue: "Popzlip Inbox",
    get: (cfg) => cfg.notesTitle,
    set: (cfg, value) => {
      cfg.notesTitle = value;
      return true;
    },
  },
  drafts_tag: {
    kind: "string",
    defaultValue: "popzlip",
    get: (cfg) => cfg.draftsTag,
    set: (cfg, value) => {
      cfg.draftsTag = value;
      return true;
    },
  },
};

export function isConfigKey(key: string): key is ConfigKey {
  for (const k of CONFIG_KEYS) {
    if (k === key) return true;
  }
  return false;
}

export function defaultConfig(): Config {
  return {
    searchEngine: CONFIG_SPEC.search_engine.defaultValue,
    terminalApp: CONFIG_SPEC.terminal_app.defaultValue,
    theme: "dark",
    enableAppend: true,
    enableNotes: true,
    enableMath: true,
    popupActions: CONFIG_SPEC.popup_actions.defaultValue,
    notesTitle: CONFIG_SPEC.notes_title.defaultValue,
    draftsTag: CONFIG_SPEC.drafts_tag.defaultValue,
  };
}

export function getConfigValue(cfg: Config, key: string): string | null {
  if (!isConfigKey(key)) return null;
  return CONFIG_SPEC[key].get(cfg);
}

export function setConfigValue(cfg: Config, key: string, value: string): boolean {
  if (!isConfigKey(key)) return false;
  return CONFIG_SPEC[key].set(cfg, value);
}

export const POPUP_ACTION_TOGGLES: Partial<Record<ActionId, ConfigKey>> = {
  append: "enable_append",
  notes: "enable_notes",
  calculate: "enable_math",
};

function isPopupActionEnabled(cfg: Config, id: ActionId): boolean {
  const toggleKey = POPUP_ACTION_TOGGLES[id];
  if (toggleKey === undefined) return true;
  return CONFIG_SPEC[toggleKey].get(cfg) === "true";
}

export function popupActionIds(cfg: Config): ActionId[] {
  const ids: ActionId[] = [];
  for (const raw of cfg.popupActions.split(",")) {
    const id = raw.trim();
    if (id.length === 0 || !isActionId(id)) continue;
    if (!isPopupActionEnabled(cfg, id)) continue;
    ids.push(id);
  }
  return ids;
}

export function configPath(): string {
  const xdg = process.env["XDG_CONFIG_HOME"];
  const base = xdg !== undefined && xdg.length > 0 ? xdg : join(homedir(), ".config");
  return join(base, "popzlip", "config.json");
}

export function serializeConfig(cfg: Config): string {
  const out: Record<string, string> = {};
  for (const key of CONFIG_KEYS) out[key] = CONFIG_SPEC[key].get(cfg);
  return JSON.stringify(out, null, 2) + "\n";
}

export function parseConfig(json: string): Config {
  const cfg = defaultConfig();
  const file = JSON.parse(json) as ParsedConfig;
  if (file === null || typeof file !== "object" || Array.isArray(file)) return cfg;
  for (const key of CONFIG_KEYS) {
    const value = file[key];
    if (typeof value === "string") CONFIG_SPEC[key].set(cfg, value);
    else if (typeof value === "boolean" && CONFIG_SPEC[key].kind === "boolean") {
      CONFIG_SPEC[key].set(cfg, boolText(value));
    }
  }
  return cfg;
}

export function loadConfig(path: string): Config {
  if (!existsSync(path)) return defaultConfig();
  try {
    return parseConfig(readFileSync(path, "utf8"));
  } catch {
    return defaultConfig();
  }
}

export function saveConfig(path: string, cfg: Config): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, serializeConfig(cfg));
}
