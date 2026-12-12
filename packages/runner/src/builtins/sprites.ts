import type { Builtin } from "../interp.ts";
import { argFlag as flag, argInt as int, argStr as str } from "../values.ts";

const bool = (b: boolean): number => (b ? 1 : 0);

export const functions: Record<string, Builtin> = {
  sprite_exists: (g, _f, a) => bool(g.sprites.exists(int(a, 0))),

  // GM 6/7: sprite_create_from_screen(x, y, w, h, precise, transparent, smooth, preload, xorig, yorig)
  // GM 8:   sprite_create_from_screen(x, y, w, h, removeback, smooth, xorig, yorig)
  sprite_create_from_screen: (g, _f, a) => {
    if (a.length >= 10) {
      return g.sprites.createFromScreen(
        int(a, 0), int(a, 1), int(a, 2), int(a, 3),
        flag(a, 4), flag(a, 5), flag(a, 6), flag(a, 7),
        int(a, 8), int(a, 9),
      );
    }
    return g.sprites.createFromScreen(
      int(a, 0), int(a, 1), int(a, 2), int(a, 3),
      true, flag(a, 4), flag(a, 5), true,
      int(a, 6), int(a, 7),
    );
  },

  // GM 6/7: sprite_add_from_screen(ind, x, y, w, h)
  // GM 8:   sprite_add_from_screen(ind, x, y, w, h, removeback, smooth)
  sprite_add_from_screen: (g, _f, a) => {
    if (a.length >= 7) {
      g.sprites.addFromScreen(int(a, 0), int(a, 1), int(a, 2), int(a, 3), int(a, 4), flag(a, 5), flag(a, 6));
    } else {
      g.sprites.addFromScreen(int(a, 0), int(a, 1), int(a, 2), int(a, 3), int(a, 4));
    }
    return 0;
  },

  // GM 6/7: sprite_add(fname, imgnumb, precise, transparent, smooth, preload, xorig, yorig)
  // GM 8:   sprite_add(fname, imgnumb, removeback, smooth, xorig, yorig)
  sprite_add: (g, _f, a) => {
    if (a.length >= 8) {
      return g.sprites.addFromFile(
        str(a, 0), int(a, 1),
        flag(a, 2), flag(a, 3), flag(a, 4), flag(a, 5),
        int(a, 6), int(a, 7),
      );
    }
    return g.sprites.addFromFile(
      str(a, 0), int(a, 1),
      true, flag(a, 2), flag(a, 3), true,
      int(a, 4), int(a, 5),
    );
  },

  // GM 6/7: sprite_replace(ind, fname, imgnumb, precise, transparent, smooth, preload, xorig, yorig)
  // GM 8:   sprite_replace(ind, fname, imgnumb, removeback, smooth, xorig, yorig)
  sprite_replace: (g, _f, a) => {
    if (a.length >= 9) {
      return g.sprites.replaceFromFile(
        int(a, 0), str(a, 1), int(a, 2),
        flag(a, 3), flag(a, 4), flag(a, 5), flag(a, 6),
        int(a, 7), int(a, 8),
      );
    }
    return g.sprites.replaceFromFile(
      int(a, 0), str(a, 1), int(a, 2),
      true, flag(a, 3), flag(a, 4), true,
      int(a, 5), int(a, 6),
    );
  },

  sprite_delete: (g, _f, a) => {
    g.sprites.delete(int(a, 0));
    return 0;
  },

  sprite_duplicate: (g, _f, a) => g.sprites.duplicate(int(a, 0)),

  sprite_assign: (g, _f, a) => {
    g.sprites.assign(int(a, 0), int(a, 1));
    return 0;
  },

  sprite_merge: (g, _f, a) => {
    g.sprites.merge(int(a, 0), int(a, 1));
    return 0;
  },

  sprite_set_offset: (g, _f, a) => {
    g.sprites.setOffset(int(a, 0), int(a, 1), int(a, 2));
    return 0;
  },

  sprite_set_bbox: (g, _f, a) => {
    g.sprites.setBbox(int(a, 0), int(a, 1), int(a, 2), int(a, 3), int(a, 4));
    return 0;
  },

  sprite_set_precise: (g, _f, a) => {
    g.sprites.setPrecise(int(a, 0), flag(a, 1));
    return 0;
  },

  screen_save: (g, _f, a) => {
    g.sprites.screenSave(str(a, 0));
    return 0;
  },

  screen_save_part: (g, _f, a) => {
    g.sprites.screenSavePart(str(a, 0), int(a, 1), int(a, 2), int(a, 3), int(a, 4));
    return 0;
  },
};
