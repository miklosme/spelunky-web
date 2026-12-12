import { Game } from "./game.ts";
import { EV, type GamePack, type PackAction, type PackEvent, type PackObject, type PackRoom } from "./pack.ts";
import { NullGfx } from "./ports.ts";
import type { Value } from "./values.ts";

/** Builds small games out of GML snippets, for the runner's tests. */

const EVENT_KEYS: Record<string, [type: number, subtype: number]> = {
  create: [EV.CREATE, 0],
  destroy: [EV.DESTROY, 0],
  step: [EV.STEP, 0],
  beginStep: [EV.STEP, 1],
  endStep: [EV.STEP, 2],
  draw: [EV.DRAW, 0],
  roomStart: [EV.OTHER, 4],
  roomEnd: [EV.OTHER, 5],
};

export interface ObjectSpec {
  parent?: string;
  persistent?: boolean;
  solid?: boolean;
  sprite?: number;
  /**
   * GML per event. Keys: `create`, `destroy`, `step`, `beginStep`, `endStep`, `draw`, `roomStart`,
   * `roomEnd`, `alarm<n>`, `press<vk>`, `key<vk>`, `release<vk>`, `collision:<object name>`.
   */
  events?: Record<string, string>;
}

export interface RoomSpec {
  speed?: number;
  persistent?: boolean;
  width?: number;
  height?: number;
  creationCode?: string;
  /** Instances as `[object name, x, y]`. */
  instances?: [string, number, number][];
}

export interface FixtureSpec {
  objects: Record<string, ObjectSpec>;
  rooms: Record<string, RoomSpec>;
  scripts?: Record<string, string>;
  sprites?: GamePack["sprites"];
}

const codeAction = (code: string): PackAction => ({
  libId: 1, id: 603, kind: 7, execType: 2, question: false, not: false, relative: false, appliesTo: -1,
  function: "", code: "", args: [code], argKinds: [1],
});

export function fixturePack(spec: FixtureSpec): GamePack {
  const objectNames = Object.keys(spec.objects);
  const index = (name: string) => {
    const i = objectNames.indexOf(name);
    if (i < 0) throw new Error(`The fixture has no object ${name}`);
    return i;
  };
  const eventKey = (key: string): [number, number] => {
    const fixed = EVENT_KEYS[key];
    if (fixed) return fixed;
    const numbered = /^(alarm|press|key|release)(\d+)$/.exec(key);
    if (numbered) {
      const type = { alarm: EV.ALARM, press: EV.KEYPRESS, key: EV.KEYBOARD, release: EV.KEYRELEASE }[numbered[1] as "alarm"];
      return [type, Number(numbered[2])];
    }
    if (key.startsWith("collision:")) return [EV.COLLISION, index(key.slice(10))];
    throw new Error(`Unknown fixture event ${key}`);
  };
  const objects: PackObject[] = objectNames.map((name) => {
    const o = spec.objects[name]!;
    const events: PackEvent[] = Object.entries(o.events ?? {}).map(([key, code]) => {
      const [type, subtype] = eventKey(key);
      return { type, subtype, actions: [codeAction(code)] };
    });
    return {
      name, sprite: o.sprite ?? -1, mask: -1, parent: o.parent ? index(o.parent) : -1, depth: 0,
      solid: !!o.solid, visible: true, persistent: !!o.persistent, events,
    };
  });
  let id = 100001;
  const rooms: PackRoom[] = Object.entries(spec.rooms).map(([name, r]) => ({
    name, caption: "", width: r.width ?? 640, height: r.height ?? 480, speed: r.speed ?? 30, persistent: !!r.persistent,
    bgColor: 0, drawBgColor: true, creationCode: r.creationCode ?? "", enableViews: false, views: [], backgrounds: [],
    instances: (r.instances ?? []).map(([object, x, y]) => ({ id: id++, x, y, object: index(object), creationCode: "" })),
    tileCount: 0,
  }));
  return {
    format: 1,
    gmVersion: "7.0",
    settings: { startFullscreen: false, interpolate: false, showCursor: true, raw: [] },
    constants: [],
    roomOrder: rooms.map((_, i) => i),
    atlas: [],
    sprites: spec.sprites ?? [],
    backgrounds: [],
    sounds: [],
    fonts: [],
    scripts: Object.entries(spec.scripts ?? {}).map(([name, code]) => ({ name, code })),
    objects,
    rooms,
    unsupported: [],
  };
}

/** Starts a fixture game with a fixed random seed and a renderer that draws nothing. */
export function fixtureGame(spec: FixtureSpec): Game {
  const game = new Game(fixturePack(spec), { gfx: new NullGfx(), seed: 1 });
  game.start();
  return game;
}

/**
 * Runs a snippet in the Create event of a lone instance and returns the game. The snippet
 * reports results by assigning to `global.<name>`; read them with `global(game, name)`.
 */
export function run(code: string, scripts?: Record<string, string>): Game {
  return fixtureGame({ objects: { o: { events: { create: code } } }, rooms: { r: { instances: [["o", 0, 0]] } }, scripts });
}

export function global(game: Game, name: string): Value | undefined {
  const slot = game.globals[name];
  return Array.isArray(slot) ? slot[0] : slot;
}
