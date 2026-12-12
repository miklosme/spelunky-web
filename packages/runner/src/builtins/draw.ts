import { PR } from "../draw.ts";
import type { Builtin } from "../interp.ts";
import { argFlag as flag, argInt as int, argNum as num, argStr as str, gmRound, gmString, type Value } from "../values.ts";

/** Converts a Game Maker BGR colour to `[h, s, v]` in `0..255`, matching GM 6/7/8. */
function rgbToHsv(color: number): [number, number, number] {
  const r = color & 0xff;
  const g = (color >> 8) & 0xff;
  const b = (color >> 16) & 0xff;
  const min = Math.min(r, g, b);
  const max = Math.max(r, g, b);
  const v = max;
  if (max === min) return [0, 0, v];
  const diff = max - min;
  const s = gmRound((diff / max) * 255);
  let hDeg: number;
  if (max === g) hDeg = 60 * ((b - r) / diff) + 120;
  else if (max === b) hDeg = 60 * ((r - g) / diff) + 240;
  else hDeg = 60 * ((g - b) / diff) + 360;
  hDeg = ((hDeg % 360) + 360) % 360;
  const h = gmRound((hDeg / 360) * 255);
  return [h, s, v];
}

export const functions: Record<string, Builtin> = {
  // ---- 2D primitives ---------------------------------------------------------------------------
  draw_point: (g, _f, a) => g.draw.point(num(a, 0), num(a, 1)),
  draw_point_color: (g, _f, a) => g.draw.point(num(a, 0), num(a, 1), int(a, 2)),
  draw_line: (g, _f, a) => g.draw.line(num(a, 0), num(a, 1), num(a, 2), num(a, 3)),
  draw_line_color: (g, _f, a) => g.draw.line(num(a, 0), num(a, 1), num(a, 2), num(a, 3), int(a, 4), int(a, 5)),
  draw_line_width: (g, _f, a) => g.draw.lineWidth(num(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4)),
  draw_line_width_color: (g, _f, a) =>
    g.draw.lineWidth(num(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), int(a, 5), int(a, 6)),
  draw_rectangle: (g, _f, a) => {
    const c = g.draw.color;
    g.draw.rectangle(num(a, 0), num(a, 1), num(a, 2), num(a, 3), c, c, c, c, flag(a, 4));
  },
  draw_rectangle_color: (g, _f, a) =>
    g.draw.rectangle(num(a, 0), num(a, 1), num(a, 2), num(a, 3), int(a, 4), int(a, 5), int(a, 6), int(a, 7), flag(a, 8)),
  draw_roundrect: (g, _f, a) => {
    const c = g.draw.color;
    g.draw.roundrect(num(a, 0), num(a, 1), num(a, 2), num(a, 3), c, c, flag(a, 4));
  },
  draw_roundrect_color: (g, _f, a) =>
    g.draw.roundrect(num(a, 0), num(a, 1), num(a, 2), num(a, 3), int(a, 4), int(a, 5), flag(a, 6)),
  draw_triangle: (g, _f, a) => {
    const c = g.draw.color;
    g.draw.triangle(num(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), num(a, 5), c, c, c, flag(a, 6));
  },
  draw_triangle_color: (g, _f, a) =>
    g.draw.triangle(num(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), num(a, 5), int(a, 6), int(a, 7), int(a, 8), flag(a, 9)),
  draw_circle: (g, _f, a) => {
    const c = g.draw.color;
    const r = num(a, 2);
    g.draw.ellipse(num(a, 0), num(a, 1), r, r, c, c, flag(a, 3));
  },
  draw_circle_color: (g, _f, a) => {
    const r = num(a, 2);
    g.draw.ellipse(num(a, 0), num(a, 1), r, r, int(a, 3), int(a, 4), flag(a, 5));
  },
  draw_ellipse: (g, _f, a) => {
    const c = g.draw.color;
    const x1 = num(a, 0), y1 = num(a, 1), x2 = num(a, 2), y2 = num(a, 3);
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
    g.draw.ellipse(cx, cy, Math.abs(cx - x1), Math.abs(cy - y1), c, c, flag(a, 4));
  },
  draw_ellipse_color: (g, _f, a) => {
    const x1 = num(a, 0), y1 = num(a, 1), x2 = num(a, 2), y2 = num(a, 3);
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
    g.draw.ellipse(cx, cy, Math.abs(cx - x1), Math.abs(cy - y1), int(a, 4), int(a, 5), flag(a, 6));
  },
  draw_arrow: (g, _f, a) => g.draw.arrow(num(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4)),
  draw_set_circle_precision: (g, _f, a) => g.draw.setCirclePrecision(int(a, 0)),
  draw_primitive_begin: (g, _f, a) => g.draw.primitiveBegin(int(a, 0)),
  draw_vertex: (g, _f, a) => g.draw.vertex(num(a, 0), num(a, 1)),
  draw_vertex_color: (g, _f, a) => g.draw.vertex(num(a, 0), num(a, 1), int(a, 2), num(a, 3)),
  draw_primitive_end: (g) => g.draw.primitiveEnd(),

  // ---- sprite draw variants --------------------------------------------------------------------
  draw_sprite_tiled: (g, f, a) => {
    const sub = num(a, 1);
    g.draw.spriteTiled(int(a, 0), sub < 0 ? f.self.image_index : sub, num(a, 2), num(a, 3), 1, 1, 0xffffff, 1);
  },
  draw_sprite_tiled_ext: (g, f, a) => {
    const sub = num(a, 1);
    g.draw.spriteTiled(int(a, 0), sub < 0 ? f.self.image_index : sub, num(a, 2), num(a, 3), num(a, 4), num(a, 5), int(a, 6), num(a, 7));
  },
  draw_sprite_part: (g, f, a) => {
    const sub = num(a, 1);
    g.draw.spriteGeneral(
      int(a, 0), sub < 0 ? f.self.image_index : sub,
      num(a, 2), num(a, 3), num(a, 4), num(a, 5),
      num(a, 6), num(a, 7), 1, 1, 0,
      0xffffff, 0xffffff, 0xffffff, 0xffffff, 1,
    );
  },
  draw_sprite_part_ext: (g, f, a) => {
    const sub = num(a, 1);
    const col = int(a, 10);
    g.draw.spriteGeneral(
      int(a, 0), sub < 0 ? f.self.image_index : sub,
      num(a, 2), num(a, 3), num(a, 4), num(a, 5),
      num(a, 6), num(a, 7), num(a, 8), num(a, 9), 0,
      col, col, col, col, num(a, 11),
    );
  },
  draw_sprite_stretched: (g, f, a) => {
    const sub = num(a, 1);
    g.draw.spriteStretched(int(a, 0), sub < 0 ? f.self.image_index : sub, num(a, 2), num(a, 3), num(a, 4), num(a, 5), 0xffffff, 1);
  },
  draw_sprite_stretched_ext: (g, f, a) => {
    const sub = num(a, 1);
    g.draw.spriteStretched(int(a, 0), sub < 0 ? f.self.image_index : sub, num(a, 2), num(a, 3), num(a, 4), num(a, 5), int(a, 6), num(a, 7));
  },
  draw_sprite_general: (g, f, a) => {
    const sub = num(a, 1);
    g.draw.spriteGeneral(
      int(a, 0), sub < 0 ? f.self.image_index : sub,
      num(a, 2), num(a, 3), num(a, 4), num(a, 5),
      num(a, 6), num(a, 7), num(a, 8), num(a, 9), num(a, 10),
      int(a, 11), int(a, 12), int(a, 13), int(a, 14), num(a, 15),
    );
  },

  // ---- sprite getters --------------------------------------------------------------------------
  sprite_get_name: (g, _f, a) => g.sprites.get(int(a, 0))?.name ?? "<undefined>",
  sprite_get_number: (g, _f, a) => g.sprites.get(int(a, 0))?.frames.length ?? -1,
  sprite_get_width: (g, _f, a) => g.sprites.get(int(a, 0))?.width ?? -1,
  sprite_get_height: (g, _f, a) => g.sprites.get(int(a, 0))?.height ?? -1,
  sprite_get_xoffset: (g, _f, a) => g.sprites.get(int(a, 0))?.originX ?? -1,
  sprite_get_yoffset: (g, _f, a) => g.sprites.get(int(a, 0))?.originY ?? -1,
  sprite_get_bbox_left: (g, _f, a) => g.sprites.get(int(a, 0))?.bbox.left ?? -1,
  sprite_get_bbox_right: (g, _f, a) => g.sprites.get(int(a, 0))?.bbox.right ?? -1,
  sprite_get_bbox_top: (g, _f, a) => g.sprites.get(int(a, 0))?.bbox.top ?? -1,
  sprite_get_bbox_bottom: (g, _f, a) => g.sprites.get(int(a, 0))?.bbox.bottom ?? -1,

  // ---- text colour and metrics -----------------------------------------------------------------
  draw_text_color: (g, _f, a) =>
    g.draw.text(num(a, 0), num(a, 1), gmString(a[2] ?? ""), -1, -1, 1, 1, 0, [int(a, 3), int(a, 4), int(a, 5), int(a, 6)], num(a, 7)),
  draw_text_ext_color: (g, _f, a) =>
    g.draw.text(num(a, 0), num(a, 1), gmString(a[2] ?? ""), int(a, 3), int(a, 4), 1, 1, 0, [int(a, 5), int(a, 6), int(a, 7), int(a, 8)], num(a, 9)),
  draw_text_transformed_color: (g, _f, a) =>
    g.draw.text(num(a, 0), num(a, 1), gmString(a[2] ?? ""), -1, -1, num(a, 3), num(a, 4), num(a, 5), [int(a, 6), int(a, 7), int(a, 8), int(a, 9)], num(a, 10)),
  draw_text_ext_transformed_color: (g, _f, a) =>
    g.draw.text(num(a, 0), num(a, 1), gmString(a[2] ?? ""), int(a, 3), int(a, 4), num(a, 5), num(a, 6), num(a, 7), [int(a, 8), int(a, 9), int(a, 10), int(a, 11)], num(a, 12)),
  string_width: (g, _f, a) => g.draw.stringSize(str(a, 0), -1, -1).width,
  string_height: (g, _f, a) => g.draw.stringSize(str(a, 0), -1, -1).height,
  string_width_ext: (g, _f, a) => g.draw.stringSize(str(a, 0), int(a, 1), int(a, 2)).width,
  string_height_ext: (g, _f, a) => g.draw.stringSize(str(a, 0), int(a, 1), int(a, 2)).height,

  // ---- colour getters --------------------------------------------------------------------------
  color_get_hue: (_g, _f, a) => rgbToHsv(int(a, 0))[0],
  color_get_saturation: (_g, _f, a) => rgbToHsv(int(a, 0))[1],
  color_get_value: (_g, _f, a) => rgbToHsv(int(a, 0))[2],

  // ---- texture ---------------------------------------------------------------------------------
  texture_set_interpolation: (g, _f, a) => g.gfx.setInterpolation(flag(a, 0)),
};

export const constants: [string, Value][] = [
  ["pr_pointlist", PR.POINTLIST],
  ["pr_linelist", PR.LINELIST],
  ["pr_linestrip", PR.LINESTRIP],
  ["pr_trianglelist", PR.TRIANGLELIST],
  ["pr_trianglestrip", PR.TRIANGLESTRIP],
  ["pr_trianglefan", PR.TRIANGLEFAN],
];
