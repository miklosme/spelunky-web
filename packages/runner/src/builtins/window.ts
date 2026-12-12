import type { Builtin, GlobalVar } from "../interp.ts";
import { setterInt } from "../setters.ts";
import { argFlag as flag, argInt as int, argNum as num, argStr as str, toInt, type Value } from "../values.ts";

const bool = (b: boolean): number => (b ? 1 : 0);

/**
 * Window and display built-ins.
 *
 * On the web the host page scales the canvas to fit the viewport, and games must not open real
 * fullscreen or resize/move the browser window on their own. Setters therefore update `Game.window`
 * so the game reads back consistent values without changing the host page.
 */
export const functions: Record<string, Builtin> = {
  // ---- window ----------------------------------------------------------------------------------
  window_set_visible: (g, _f, a) => {
    const visible = flag(a, 0);
    g.window.visible = visible;
    g.host.setVisible(visible);
  },
  window_get_visible: (g) => bool(g.window.visible),
  window_set_fullscreen: (g, _f, a) => {
    const fs = flag(a, 0);
    g.window.fullscreen = fs;
    g.host.setFullscreen(fs);
  },
  window_get_fullscreen: (g) => bool(g.window.fullscreen),
  window_set_showborder: (g, _f, a) => void (g.window.showBorder = flag(a, 0)),
  window_get_showborder: (g) => bool(g.window.showBorder),
  window_set_showicons: (g, _f, a) => void (g.window.showIcons = flag(a, 0)),
  window_get_showicons: (g) => bool(g.window.showIcons),
  window_set_stayontop: (g, _f, a) => void (g.window.stayOnTop = flag(a, 0)),
  window_get_stayontop: (g) => bool(g.window.stayOnTop),
  window_set_sizeable: (g, _f, a) => void (g.window.sizeable = flag(a, 0)),
  window_get_sizeable: (g) => bool(g.window.sizeable),
  window_set_caption: (g, _f, a) => void (g.window.caption = str(a, 0)),
  window_get_caption: (g) => g.window.caption,
  window_set_cursor: (g, _f, a) => {
    const cursor = int(a, 0);
    g.window.cursor = cursor;
    g.host.setCursor(cursor);
  },
  window_get_cursor: (g) => g.window.cursor,
  window_set_color: (g, _f, a) => {
    const color = int(a, 0);
    g.window.color = color;
    g.gfx.setWindowColor(color);
  },
  window_get_color: (g) => g.window.color,

  window_set_position: (g, _f, a) => {
    g.window.x = int(a, 0);
    g.window.y = int(a, 1);
  },
  window_set_size: (g, _f, a) => g.window.setSize(int(a, 0), int(a, 1)),
  window_set_rectangle: (g, _f, a) => {
    g.window.x = int(a, 0);
    g.window.y = int(a, 1);
    g.window.setSize(int(a, 2), int(a, 3));
  },
  window_center: (g) => g.window.center(),
  window_default: (g) => {
    const [w, h] = g.windowSize();
    g.window.resetDefault(w, h);
  },
  window_get_x: (g) => g.window.x,
  window_get_y: (g) => g.window.y,
  window_get_width: (g) => g.window.width,
  window_get_height: (g) => g.window.height,

  window_set_region_size: (g, _f, a) => g.window.setRegionSize(int(a, 0), int(a, 1), flag(a, 2)),
  window_get_region_width: (g) => g.window.regionWidth,
  window_get_region_height: (g) => g.window.regionHeight,
  window_set_region_scale: (g, _f, a) => g.window.setRegionScale(num(a, 0), flag(a, 1)),
  window_get_region_scale: (g) => g.window.regionScale,

  // ---- display ---------------------------------------------------------------------------------
  display_get_width: (g) => g.window.displayWidth,
  display_get_height: (g) => g.window.displayHeight,
  display_get_colordepth: (g) => g.window.colorDepth,
  display_get_frequency: (g) => g.window.frequency,
  display_set_size: (g, _f, a) => {
    const w = int(a, 0);
    const h = int(a, 1);
    if (w <= 0 || h <= 0) return 0;
    g.window.displayWidth = w;
    g.window.displayHeight = h;
    return 1;
  },
  display_set_colordepth: (g, _f, a) => {
    const d = int(a, 0);
    if (d <= 0) return 0;
    g.window.colorDepth = d;
    return 1;
  },
  display_set_frequency: (g, _f, a) => {
    const f = int(a, 0);
    if (f <= 0) return 0;
    g.window.frequency = f;
    return 1;
  },
  display_set_all: (g, _f, a) => {
    const w = int(a, 0);
    const h = int(a, 1);
    const freq = int(a, 2);
    const depth = int(a, 3);
    if (w > 0 && h > 0) {
      g.window.displayWidth = w;
      g.window.displayHeight = h;
    }
    if (freq > 0) g.window.frequency = freq;
    if (depth > 0) g.window.colorDepth = depth;
    return 1;
  },
  display_test_all: (_g, _f, a) => {
    const w = int(a, 0);
    const h = int(a, 1);
    return bool(w >= 0 && h >= 0);
  },
  display_reset: (g) => g.window.resetDisplay(),
};

export const globalVars: Record<string, GlobalVar> = {
  cursor_sprite: { get: (g) => g.window.cursorSprite, set: (g, v) => void (g.window.cursorSprite = setterInt(v)) },
};

export const constants: [string, Value][] = [
  ["cr_default", 0],
  ["cr_none", -1],
  ["cr_arrow", -2],
  ["cr_cross", -3],
  ["cr_beam", -4],
  ["cr_size_nesw", -6],
  ["cr_size_ns", -7],
  ["cr_size_nwse", -8],
  ["cr_size_we", -9],
  ["cr_uparrow", -10],
  ["cr_hourglass", -11],
  ["cr_drag", -12],
  ["cr_nodrop", -13],
  ["cr_hsplit", -14],
  ["cr_vsplit", -15],
  ["cr_multidrag", -16],
  ["cr_sqlwait", -17],
  ["cr_no", -18],
  ["cr_appstart", -19],
  ["cr_help", -20],
  ["cr_handpoint", -21],
  ["cr_size_all", -22],
];
