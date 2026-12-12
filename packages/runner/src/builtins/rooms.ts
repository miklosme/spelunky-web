import type { Game } from "../game.ts";
import type { Builtin, GlobalVar } from "../interp.ts";
import type { RoomBackground, RoomView } from "../rooms.ts";
import { setterBool, setterInt, setterReal } from "../setters.ts";
import { argInt as int, argNum as num, GmlError, toInt, toNumber, truthy, type Value } from "../values.ts";

const bool = (b: boolean): number => (b ? 1 : 0);

const bgLayer = (g: Game, idx: number): RoomBackground => g.room.backgrounds[idx] ?? g.room.backgrounds[0]!;
const viewAt = (g: Game, idx: number): RoomView => g.room.views[idx] ?? g.room.views[0]!;

const bgNum = (key: "x" | "y" | "xscale" | "yscale" | "hspeed" | "vspeed" | "alpha"): GlobalVar => ({
  get: (g, _f, idx) => bgLayer(g, idx)[key],
  set: (g, v, _f, idx) => void (bgLayer(g, idx)[key] = setterReal(v)),
});

const bgInt = (key: "background" | "blend"): GlobalVar => ({
  get: (g, _f, idx) => bgLayer(g, idx)[key],
  set: (g, v, _f, idx) => void (bgLayer(g, idx)[key] = setterInt(v)),
});

const bgBool = (key: "visible" | "foreground" | "tileH" | "tileV"): GlobalVar => ({
  get: (g, _f, idx) => bool(bgLayer(g, idx)[key]),
  set: (g, v, _f, idx) => void (bgLayer(g, idx)[key] = setterBool(v)),
});

const viewNum = (key: "angle"): GlobalVar => ({
  get: (g, _f, idx) => viewAt(g, idx)[key],
  set: (g, v, _f, idx) => void (viewAt(g, idx)[key] = setterReal(v)),
});

const viewInt = (
  key: "x" | "y" | "w" | "h" | "portX" | "portY" | "portW" | "portH" | "hborder" | "vborder" | "hspeed" | "vspeed" | "follow",
): GlobalVar => ({
  get: (g, _f, idx) => viewAt(g, idx)[key],
  set: (g, v, _f, idx) => void (viewAt(g, idx)[key] = setterInt(v)),
});

export const globalVars: Record<string, GlobalVar> = {
  // ---- room backgrounds ------------------------------------------------------------------------
  background_visible: bgBool("visible"),
  background_foreground: bgBool("foreground"),
  background_index: bgInt("background"),
  background_x: bgNum("x"),
  background_y: bgNum("y"),
  background_width: { get: (g, _f, idx) => g.pack.backgrounds[bgLayer(g, idx).background]?.width ?? 0 },
  background_height: { get: (g, _f, idx) => g.pack.backgrounds[bgLayer(g, idx).background]?.height ?? 0 },
  background_htiled: bgBool("tileH"),
  background_vtiled: bgBool("tileV"),
  background_xscale: bgNum("xscale"),
  background_yscale: bgNum("yscale"),
  background_hspeed: bgNum("hspeed"),
  background_vspeed: bgNum("vspeed"),
  background_blend: bgInt("blend"),
  background_alpha: bgNum("alpha"),

  // ---- views -----------------------------------------------------------------------------------
  view_enabled: {
    get: (g) => bool(g.room.viewsEnabled),
    set: (g, v) => void (g.room.viewsEnabled = setterBool(v)),
  },
  view_current: { get: (g) => g.rooms.viewCurrent },
  view_visible: {
    get: (g, _f, idx) => bool(viewAt(g, idx).visible),
    set: (g, v, _f, idx) => void (viewAt(g, idx).visible = setterBool(v)),
  },
  view_xview: viewInt("x"),
  view_yview: viewInt("y"),
  view_wview: viewInt("w"),
  view_hview: viewInt("h"),
  view_xport: viewInt("portX"),
  view_yport: viewInt("portY"),
  view_wport: viewInt("portW"),
  view_hport: viewInt("portH"),
  view_angle: viewNum("angle"),
  view_hborder: viewInt("hborder"),
  view_vborder: viewInt("vborder"),
  view_hspeed: viewInt("hspeed"),
  view_vspeed: viewInt("vspeed"),
  view_object: viewInt("follow"),
};

export const functions: Record<string, Builtin> = {
  // ---- background queries ----------------------------------------------------------------------
  background_exists: (g, _f, a) => bool(Boolean(g.pack.backgrounds[int(a, 0)])),
  background_get_name: (g, _f, a) => g.pack.backgrounds[int(a, 0)]?.name ?? "<undefined>",
  background_get_width: (g, _f, a) => {
    const bg = g.pack.backgrounds[int(a, 0)];
    if (!bg) throw new GmlError(`Background ${int(a, 0)} does not exist`);
    return bg.width;
  },
  background_get_height: (g, _f, a) => {
    const bg = g.pack.backgrounds[int(a, 0)];
    if (!bg) throw new GmlError(`Background ${int(a, 0)} does not exist`);
    return bg.height;
  },

  // ---- background drawing ----------------------------------------------------------------------
  draw_background: (g, _f, a) => g.rooms.drawBackgroundExt(int(a, 0), num(a, 1), num(a, 2), 1, 1, 0, 0xffffff, 1),
  draw_background_ext: (g, _f, a) =>
    g.rooms.drawBackgroundExt(int(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), num(a, 5), int(a, 6), num(a, 7)),
  draw_background_stretched: (g, _f, a) =>
    g.rooms.drawBackgroundStretched(int(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), 0xffffff, 1),
  draw_background_stretched_ext: (g, _f, a) =>
    g.rooms.drawBackgroundStretched(int(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), int(a, 5), num(a, 6)),
  draw_background_tiled: (g, _f, a) => g.rooms.drawBackgroundTiled(int(a, 0), num(a, 1), num(a, 2), 1, 1, 0xffffff, 1, true, true),
  draw_background_tiled_ext: (g, _f, a) =>
    g.rooms.drawBackgroundTiled(int(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), int(a, 5), num(a, 6), true, true),
  draw_background_part: (g, _f, a) =>
    g.rooms.drawBackgroundGeneral(int(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), num(a, 5), num(a, 6), 1, 1, 0, 0xffffff, 0xffffff, 0xffffff, 0xffffff, 1),
  draw_background_part_ext: (g, _f, a) => {
    const c = int(a, 9);
    g.rooms.drawBackgroundGeneral(int(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4), num(a, 5), num(a, 6), num(a, 7), num(a, 8), 0, c, c, c, c, num(a, 10));
  },
  draw_background_general: (g, _f, a) =>
    g.rooms.drawBackgroundGeneral(
      int(a, 0), num(a, 1), num(a, 2), num(a, 3), num(a, 4),
      num(a, 5), num(a, 6), num(a, 7), num(a, 8), num(a, 9),
      int(a, 10), int(a, 11), int(a, 12), int(a, 13), num(a, 14),
    ),

  // ---- tiles -----------------------------------------------------------------------------------
  tile_add: (g, _f, a) => g.rooms.addTile(int(a, 0), int(a, 1), int(a, 2), int(a, 3), int(a, 4), num(a, 5), num(a, 6), num(a, 7)),
  tile_delete: (g, _f, a) => g.rooms.deleteTile(int(a, 0)),
  tile_exists: (g, _f, a) => bool(g.room.tilesById.has(int(a, 0))),

  tile_get_x: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_x").x,
  tile_get_y: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_y").y,
  tile_get_left: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_left").tileX,
  tile_get_top: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_top").tileY,
  tile_get_width: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_width").width,
  tile_get_height: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_height").height,
  tile_get_depth: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_depth").depth,
  tile_get_visible: (g, _f, a) => bool(g.rooms.requireTile(int(a, 0), "tile_get_visible").visible),
  tile_get_xscale: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_xscale").xscale,
  tile_get_yscale: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_yscale").yscale,
  tile_get_blend: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_blend").blend,
  tile_get_alpha: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_alpha").alpha,
  tile_get_background: (g, _f, a) => g.rooms.requireTile(int(a, 0), "tile_get_background").background,

  tile_set_visible: (g, _f, a) => void (g.rooms.requireTile(int(a, 0), "tile_set_visible").visible = truthy(a[1] ?? 0)),
  tile_set_background: (g, _f, a) => void (g.rooms.requireTile(int(a, 0), "tile_set_background").background = int(a, 1)),
  tile_set_region: (g, _f, a) => {
    const t = g.rooms.requireTile(int(a, 0), "tile_set_region");
    t.tileX = int(a, 1);
    t.tileY = int(a, 2);
    t.width = int(a, 3);
    t.height = int(a, 4);
  },
  tile_set_position: (g, _f, a) => {
    const t = g.rooms.requireTile(int(a, 0), "tile_set_position");
    t.x = num(a, 1);
    t.y = num(a, 2);
  },
  tile_set_depth: (g, _f, a) => void (g.rooms.requireTile(int(a, 0), "tile_set_depth").depth = num(a, 1)),
  tile_set_scale: (g, _f, a) => {
    const t = g.rooms.requireTile(int(a, 0), "tile_set_scale");
    t.xscale = num(a, 1);
    t.yscale = num(a, 2);
  },
  tile_set_blend: (g, _f, a) => void (g.rooms.requireTile(int(a, 0), "tile_set_blend").blend = int(a, 1)),
  tile_set_alpha: (g, _f, a) => void (g.rooms.requireTile(int(a, 0), "tile_set_alpha").alpha = num(a, 1)),

  tile_layer_hide: (g, _f, a) => {
    const d = num(a, 0);
    for (const t of g.room.tiles) if (t.depth === d) t.visible = false;
  },
  tile_layer_show: (g, _f, a) => {
    const d = num(a, 0);
    for (const t of g.room.tiles) if (t.depth === d) t.visible = true;
  },
  tile_layer_delete: (g, _f, a) => g.rooms.deleteTilesInLayer(num(a, 0)),
  tile_layer_shift: (g, _f, a) => {
    const d = num(a, 0), dx = num(a, 1), dy = num(a, 2);
    for (const t of g.room.tiles) if (t.depth === d) { t.x += dx; t.y += dy; }
  },
  tile_layer_find: (g, _f, a) => g.rooms.findTileInLayer(num(a, 0), num(a, 1), num(a, 2)),
  tile_layer_delete_at: (g, _f, a) => g.rooms.deleteTilesInLayerAt(num(a, 0), num(a, 1), num(a, 2)),
  tile_layer_depth: (g, _f, a) => {
    const oldD = num(a, 0), newD = num(a, 1);
    for (const t of g.room.tiles) if (t.depth === oldD) t.depth = newD;
  },
};
