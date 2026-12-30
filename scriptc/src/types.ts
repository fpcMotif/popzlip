export type ActionKind =
  | "copy"
  | "cut"
  | "paste"
  | "search"
  | "open_url"
  | "email"
  | "dictionary"
  | "calculate"
  | "upper_case"
  | "lower_case"
  | "title_case"
  | "markdown_bold"
  | "markdown_italic"
  | "markdown_code"
  | "markdown_quote"
  | "word_count"
  | "terminal"
  | "append_clipboard"
  | "notes"
  | "drafts"
  | "claude";

export type ActionId =
  | "copy"
  | "cut"
  | "paste"
  | "search"
  | "open_url"
  | "email"
  | "dictionary"
  | "calculate"
  | "upper"
  | "lower"
  | "title"
  | "md_bold"
  | "md_italic"
  | "md_code"
  | "md_quote"
  | "word_count"
  | "terminal"
  | "append"
  | "notes"
  | "drafts"
  | "claude";

export type ThemeName = "dark" | "light";

export type EventKind = 1 | 2 | 3 | 4 | 5;
export type CopyMenuResult = -1 | 0 | 1;
export type GuidancePhaseCode = 0 | 1;
export type DaemonTimerId = 1 | 2 | 3;

export type ActionOutcome = { ok: true; message: string } | { ok: false; message: string };

export interface Action {
  id: ActionId;
  label: string;
  kind: ActionKind;
  payload: string;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface QuartzScreenBounds {
  width: number;
  height: number;
  menuBarHeight: number;
  margin: number;
}

export type ScreenBounds = QuartzScreenBounds;

export interface Placement {
  x: number;
  y: number;
  width: number;
  height: number;
  arrowBelow: boolean;
}

export interface TextStats {
  words: number;
  chars: number;
  lines: number;
}

export interface YamlExtension {
  name: string;
  icon: string;
  url: string;
  shellScript: string;
  keyCombo: string;
}
