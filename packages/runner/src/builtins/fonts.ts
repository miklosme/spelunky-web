import type { Builtin } from "../interp.ts";
import { argFlag as flag, argInt as int, argStr as str } from "../values.ts";

const bool = (b: boolean): number => (b ? 1 : 0);

export const functions: Record<string, Builtin> = {
  font_add_sprite: (g, _f, a) => g.fonts.addSprite(int(a, 0), int(a, 1), flag(a, 2), int(a, 3)),
  font_exists: (g, _f, a) => bool(g.fonts.exists(int(a, 0))),
  font_get_name: (g, _f, a) => g.fonts.get(int(a, 0))?.name ?? "<undefined>",
  font_get_fontname: (g, _f, a) => g.fonts.get(int(a, 0))?.fontName ?? "",
  font_get_size: (g, _f, a) => g.fonts.get(int(a, 0))?.size ?? -1,
  font_get_bold: (g, _f, a) => {
    const font = g.fonts.get(int(a, 0));
    return font ? bool(!!font.bold) : -1;
  },
  font_get_italic: (g, _f, a) => {
    const font = g.fonts.get(int(a, 0));
    return font ? bool(!!font.italic) : -1;
  },
  font_get_first: (g, _f, a) => g.fonts.get(int(a, 0))?.rangeStart ?? -1,
  font_get_last: (g, _f, a) => g.fonts.get(int(a, 0))?.rangeEnd ?? -1,
  font_add: (g, _f, a) => g.fonts.add(str(a, 0), int(a, 1), flag(a, 2), flag(a, 3), int(a, 4), int(a, 5)),
  font_replace: (g, _f, a) => {
    g.fonts.replace(int(a, 0), str(a, 1), int(a, 2), flag(a, 3), flag(a, 4), int(a, 5), int(a, 6));
  },
  font_delete: (g, _f, a) => {
    g.fonts.delete(int(a, 0));
  },
};
