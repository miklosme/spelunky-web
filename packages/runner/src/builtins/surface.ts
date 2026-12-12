import type { Builtin } from "../interp.ts";
import { argInt as int, argNum as num } from "../values.ts";

const bool = (b: boolean): number => (b ? 1 : 0);

const WHITE = 0xffffff;

export const functions: Record<string, Builtin> = {
  // ---- surface lifecycle & targeting -----------------------------------------------------------
  surface_create: (g, _f, a) => g.surfaces.create(int(a, 0), int(a, 1)),
  surface_free: (g, _f, a) => {
    g.surfaces.free(int(a, 0));
    return 0;
  },
  surface_exists: (g, _f, a) => bool(g.surfaces.exists(int(a, 0))),
  surface_get_width: (g, _f, a) => g.surfaces.get(int(a, 0))?.width ?? -1,
  surface_get_height: (g, _f, a) => g.surfaces.get(int(a, 0))?.height ?? -1,
  surface_set_target: (g, _f, a) => {
    g.surfaces.setTarget(int(a, 0));
    return 0;
  },
  surface_reset_target: (g) => {
    g.surfaces.resetTarget();
    return 0;
  },
  surface_copy: (g, _f, a) => {
    const dst = int(a, 0);
    const src = int(a, 3);
    const s = g.surfaces.get(src);
    if (s) g.surfaces.copy(dst, int(a, 1), int(a, 2), src, 0, 0, s.width, s.height);
    return 0;
  },
  surface_copy_part: (g, _f, a) => {
    g.surfaces.copy(int(a, 0), int(a, 1), int(a, 2), int(a, 3), int(a, 4), int(a, 5), int(a, 6), int(a, 7));
    return 0;
  },
  surface_getpixel: (g, _f, a) => g.surfaces.getPixel(int(a, 0), int(a, 1), int(a, 2)),

  // ---- surface drawing -------------------------------------------------------------------------
  draw_surface: (g, _f, a) => {
    const id = int(a, 0);
    const s = g.surfaces.get(id);
    if (s) g.surfaces.drawGeneral(id, 0, 0, s.width, s.height, num(a, 1), num(a, 2), 1, 1, 0, WHITE, WHITE, WHITE, WHITE, 1);
    return 0;
  },
  draw_surface_ext: (g, _f, a) => {
    const id = int(a, 0);
    const s = g.surfaces.get(id);
    if (s) {
      const c = int(a, 6);
      g.surfaces.drawGeneral(id, 0, 0, s.width, s.height, num(a, 1), num(a, 2), num(a, 3), num(a, 4), num(a, 5), c, c, c, c, num(a, 7));
    }
    return 0;
  },
  draw_surface_stretched: (g, _f, a) => {
    const id = int(a, 0);
    const s = g.surfaces.get(id);
    if (s) {
      g.surfaces.drawGeneral(id, 0, 0, s.width, s.height, num(a, 1), num(a, 2), num(a, 3) / s.width, num(a, 4) / s.height, 0, WHITE, WHITE, WHITE, WHITE, 1);
    }
    return 0;
  },
  draw_surface_stretched_ext: (g, _f, a) => {
    const id = int(a, 0);
    const s = g.surfaces.get(id);
    if (s) {
      const c = int(a, 5);
      g.surfaces.drawGeneral(id, 0, 0, s.width, s.height, num(a, 1), num(a, 2), num(a, 3) / s.width, num(a, 4) / s.height, 0, c, c, c, c, num(a, 6));
    }
    return 0;
  },
  draw_surface_part: (g, _f, a) => {
    g.surfaces.drawGeneral(int(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), num(a, 5), num(a, 6), 1, 1, 0, WHITE, WHITE, WHITE, WHITE, 1);
    return 0;
  },
  draw_surface_part_ext: (g, _f, a) => {
    const c = int(a, 9);
    g.surfaces.drawGeneral(int(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), num(a, 5), num(a, 6), num(a, 7), num(a, 8), 0, c, c, c, c, num(a, 10));
    return 0;
  },
  draw_surface_tiled: (g, _f, a) => {
    g.surfaces.drawTiled(int(a, 0), num(a, 1), num(a, 2), 1, 1, WHITE, 1);
    return 0;
  },
  draw_surface_tiled_ext: (g, _f, a) => {
    g.surfaces.drawTiled(int(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), int(a, 5), num(a, 6));
    return 0;
  },
  draw_surface_general: (g, _f, a) => {
    g.surfaces.drawGeneral(
      int(a, 0),
      num(a, 1), num(a, 2), num(a, 3), num(a, 4),
      num(a, 5), num(a, 6),
      num(a, 7), num(a, 8), num(a, 9),
      int(a, 10), int(a, 11), int(a, 12), int(a, 13),
      num(a, 14),
    );
    return 0;
  },

  // ---- clearing & pixel capture ----------------------------------------------------------------
  draw_clear: (g, _f, a) => {
    g.gfx.clear(int(a, 0), 1);
    return 0;
  },
  draw_clear_alpha: (g, _f, a) => {
    g.gfx.clear(int(a, 0), num(a, 1));
    return 0;
  },
  draw_getpixel: (g, _f, a) => {
    const x = int(a, 0);
    const y = int(a, 1);
    if (g.surfaces.target !== null) return g.surfaces.getPixel(g.surfaces.target, x, y);
    const rgba = g.gfx.screenRead(x, y, 1, 1);
    return (rgba[0]! | (rgba[1]! << 8) | (rgba[2]! << 16)) >>> 0;
  },
};
