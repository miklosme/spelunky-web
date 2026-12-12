import type { Builtin, GlobalVar } from "../interp.ts";
import { setterBool, setterString } from "../setters.ts";
import { argFlag as flag, argInt as int, argNum as num, argStr as str, gmString, truthy } from "../values.ts";

export interface FileFilterEntry {
  readonly label: string;
  readonly patterns: readonly string[];
}

/**
 * Parses a Game Maker / Win32 `OPENFILENAME` filter string (`"Label1|mask1|Label2|mask2|..."`),
 * where each mask may hold semicolon-separated wildcard patterns (e.g. `"*.jpg;*.png"`).
 */
export function parseFileFilter(filter: string): FileFilterEntry[] {
  if (!filter) return [];
  const parts = filter.split("|");
  const entries: FileFilterEntry[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const label = parts[i]!;
    const rawMask = parts[i + 1]!;
    const patterns = rawMask
      .split(";")
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (patterns.length > 0) entries.push({ label, patterns });
  }
  return entries;
}

function globMatchesName(pattern: string, filename: string): boolean {
  // Win32 common dialogs treat `*` and `*.*` as matching every file, including extensionless ones.
  if (pattern === "*" || pattern === "*.*") return true;
  let re = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else if (/[.+^${}()|[\]\\]/.test(ch)) re += `\\${ch}`;
    else re += ch;
  }
  return new RegExp(`${re}$`, "i").test(filename);
}

/** Returns true if `filePath`'s basename matches any pattern in `filter` (or if `filter` has no valid pairs). */
export function matchesFileFilter(filePath: string, filter: string): boolean {
  const entries = parseFileFilter(filter);
  if (entries.length === 0) return true;
  const sep = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
  const base = sep >= 0 ? filePath.slice(sep + 1) : filePath;
  for (const entry of entries) {
    for (const pat of entry.patterns) {
      if (globMatchesName(pat, base)) return true;
    }
  }
  return false;
}

export const functions: Record<string, Builtin> = {
  show_info: (g) => {
    const text = g.pack.gameInfo ?? "";
    if (g.host.showInfo) g.host.showInfo(text);
    else g.dialogs.openMessage(text);
  },
  show_menu: (g, _f, a) => {
    const options = str(a, 0).split("|").map(s => s.trim());
    const fallback = int(a, 1);
    const menu = options.map((label, index) => `${index}. ${label}`).join("\n");
    const choice = g.host.getInteger(menu, fallback);
    g.input.clearAll();
    return choice !== null && Number.isInteger(choice) && options[choice] ? choice : fallback;
  },
  show_message: (g, _f, a) => {
    g.dialogs.openMessage(gmString(a[0] ?? ""));
  },
  show_question: (g, _f, a) => {
    const text = gmString(a[0] ?? "");
    const answer = g.host.showQuestion(text);
    g.input.clearAll();
    return answer ? 1 : 0;
  },
  get_string: (g, _f, a) => {
    const text = gmString(a[0] ?? "");
    const def = str(a, 1);
    const answer = g.host.getString(text, def);
    g.input.clearAll();
    return answer ?? def;
  },
  get_integer: (g, _f, a) => {
    const text = gmString(a[0] ?? "");
    const def = num(a, 1);
    const answer = g.host.getInteger(text, def);
    g.input.clearAll();
    return answer !== null && Number.isFinite(answer) ? answer : def;
  },
  get_open_filename: (g, _f, a) => {
    const filter = str(a, 0);
    const fname = str(a, 1);
    const existing = g.files.listStoredFiles().filter((p) => matchesFileFilter(p, filter));
    const chosen = g.host.getOpenFilename(filter, fname, existing);
    g.input.clearAll();
    const trimmed = chosen.trim();
    if (!trimmed) return "";
    const resolved = g.files.resolvePath(trimmed);
    // Windows GetOpenFileName (OFN_FILEMUSTEXIST) refuses a name that does not exist;
    // return "" as a cancelled dialog would.
    return g.files.fileExists(resolved) ? resolved : "";
  },
  get_save_filename: (g, _f, a) => {
    const filter = str(a, 0);
    const fname = str(a, 1);
    // Game Maker 6/7 leaves Delphi's TSaveDialog.DefaultExt blank (OPENFILENAME.lpstrDefExt = NULL),
    // so no extension is appended automatically when the user omits one (confirmed by msoids
    // vector_editor doing `file += ".txt"` after `get_save_filename("textfiles|*.txt", "untitled")`
    // and akuchizoku editcore opening with `*.*`).
    const chosen = g.host.getSaveFilename(filter, fname);
    g.input.clearAll();
    const trimmed = chosen.trim();
    return trimmed ? g.files.resolvePath(trimmed) : "";
  },
  show_error: (g, _f, a) => {
    g.handleShowError(str(a, 0), flag(a, 1));
  },
  message_background: (g, _f, a) => {
    g.dialogs.background = int(a, 0);
  },
  message_button: (g, _f, a) => {
    g.dialogs.buttonSprite = int(a, 0);
  },
  message_alpha: (g, _f, a) => {
    g.dialogs.alpha = Math.max(0, Math.min(1, num(a, 0)));
  },
  message_text_font: (g, _f, a) => {
    g.dialogs.textFont = { name: str(a, 0), size: int(a, 1), color: int(a, 2), style: int(a, 3) };
  },
  message_button_font: (g, _f, a) => {
    g.dialogs.buttonFont = { name: str(a, 0), size: int(a, 1), color: int(a, 2), style: int(a, 3) };
  },
  message_mouse_color: (g, _f, a) => {
    g.dialogs.mouseColor = int(a, 0);
  },
  message_position: (g, _f, a) => {
    g.dialogs.posX = int(a, 0);
    g.dialogs.posY = int(a, 1);
  },
  message_size: (g, _f, a) => {
    g.dialogs.width = int(a, 0);
    g.dialogs.height = int(a, 1);
  },
  message_caption: (g, _f, a) => {
    g.dialogs.showCaption = flag(a, 0);
    g.dialogs.caption = str(a, 1);
  },
};

export const globalVars: Record<string, GlobalVar> = {
  error_occurred: {
    get: (g) => (g.errorOccurred ? 1 : 0),
    set: (g, v) => {
      g.errorOccurred = setterBool(v);
    },
  },
  error_last: {
    get: (g) => g.errorLast,
    set: (g, v) => {
      g.errorLast = setterString(v);
    },
  },
};
