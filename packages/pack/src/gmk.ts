import { inflateSync } from "node:zlib";
import type { GamePack, PackAction, PackEvent, PackObject, PackRoom, PackSprite } from "@cactusquid/runner";
import { Atlas, maskOf } from "./pack.ts";
import type { Image } from "./png.ts";

// The GM8 project format stores each resource in its own zlib stream, including
// empty slots. IDs in GML, room instances and drag-and-drop actions use those slots.
class Reader {
  private at = 0;
  constructor(private data: Buffer) {}
  int() {
    const n = this.data.readInt32LE(this.at);
    this.at += 4;
    return n;
  }
  expect(value: number) {
    const n = this.int();
    if (n !== value) throw new Error(`GMK offset ${this.at - 4}: expected ${value}, found ${n}`);
  }
  bool() { return this.int() !== 0; }
  bytes(length = this.int()) {
    if (length < 0 || this.at + length > this.data.length) throw new Error("Invalid GMK block size");
    const start = this.at;
    this.at += length;
    return this.data.subarray(start, this.at);
  }
  string() { return this.bytes().toString("latin1"); }
  compressed() { return new Reader(inflateSync(this.bytes())); }
  list<T>(read: () => T) {
    return Array.from({ length: this.int() }, read);
  }
  resources<T>(version: number, read: (r: Reader, name: string) => T) {
    this.expect(800);
    return this.list(() => {
      const r = this.compressed();
      if (!r.bool()) return null;
      const name = r.string();
      r.bytes(8); // modification time
      r.expect(version);
      return read(r, name);
    });
  }
  emptyResources(kind: string): null[] {
    return this.resources(800, (_, name): never => { throw new Error(`Unsupported GMK ${kind} ${name}`); });
  }
}

function frame(r: Reader): Image {
  r.expect(800);
  const width = r.int(), height = r.int();
  const data = width && height ? r.bytes() : Buffer.alloc(0);
  if (data.length !== width * height * 4) throw new Error("Invalid GMK frame size");
  // The runner and PNG writer consume RGBA. GMK frames are top-down BGRA.
  for (let i = 0; i < data.length; i += 4) {
    const b = data[i]!;
    data[i] = data[i + 2]!;
    data[i + 2] = b;
  }
  return { width, height, data };
}

function sprite(r: Reader, name: string, atlas: Atlas): PackSprite {
  const originX = r.int(), originY = r.int();
  const images = r.list(() => frame(r));
  const shape = r.int();
  if (shape !== 0 && shape !== 1) throw new Error(`Unsupported mask shape for ${name}`);
  r.expect(0); // alpha threshold
  r.expect(1); // separate mask per frame
  r.int(); // editor bounding box mode
  const bbox = { left: r.int(), right: r.int(), bottom: r.int(), top: r.int() };
  return {
    name, originX, originY, bbox, width: images[0]?.width ?? 0, height: images[0]?.height ?? 0,
    precise: shape === 0, frames: images.map(image => atlas.add(image)),
    masks: shape === 0 ? images.map(maskOf) : [],
  };
}

function action(r: Reader): PackAction {
  r.expect(440);
  const libId = r.int(), id = r.int(), kind = r.int();
  r.bool(); // relative mode allowed
  const question = r.bool();
  r.bool(); // can choose target
  const execType = r.int(), fn = r.string(), code = r.string(), count = r.int();
  const argKinds = r.list(() => r.int()).slice(0, count);
  const appliesTo = r.int(), relative = r.bool();
  const args = r.list(() => r.string()).slice(0, kind === 7 ? 1 : count);
  return { libId, id, kind, question, execType, function: fn, code, argKinds, appliesTo, relative, args, not: r.bool() };
}

function object(r: Reader, name: string): PackObject {
  const sprite = r.int(), solid = r.bool(), visible = r.bool(), depth = r.int(), persistent = r.bool();
  const parent = Math.max(-1, r.int()), mask = r.int(), lastType = r.int();
  const events: PackEvent[] = [];
  for (let type = 0; type <= lastType; type++) {
    for (let subtype = r.int(); subtype !== -1; subtype = r.int()) {
      r.expect(400);
      events.push({ type, subtype, actions: r.list(() => action(r)) });
    }
  }
  return { name, sprite, solid, visible, depth, persistent, parent, mask, events };
}

function room(r: Reader, name: string): PackRoom {
  const caption = r.string(), width = r.int(), height = r.int();
  r.bytes(12); // editor grid
  const speed = r.int(), persistent = r.bool(), bgColor = r.int(), drawBgColor = r.bool(), creationCode = r.string();
  const backgrounds = r.list(() => ({
    visible: r.bool(), foreground: r.bool(), background: r.int(), x: r.int(), y: r.int(),
    tileH: r.bool(), tileV: r.bool(), hspeed: r.int(), vspeed: r.int(), stretch: r.bool(),
  }));
  const enableViews = r.bool();
  const views = r.list(() => ({
    visible: r.bool(), x: r.int(), y: r.int(), w: r.int(), h: r.int(),
    portX: r.int(), portY: r.int(), portW: r.int(), portH: r.int(),
    hborder: r.int(), vborder: r.int(), hspeed: r.int(), vspeed: r.int(), follow: r.int(),
  }));
  const instances = r.list(() => {
    const instance = { x: r.int(), y: r.int(), object: r.int(), id: r.int(), creationCode: r.string() };
    r.bool(); // locked in editor
    return instance;
  });
  const tiles = r.list(() => {
    const tile = {
      x: r.int(), y: r.int(), background: r.int(), tileX: r.int(), tileY: r.int(),
      width: r.int(), height: r.int(), depth: r.int(), id: r.int(),
    };
    r.bool();
    return tile;
  });
  return { name, caption, width, height, speed, persistent, bgColor, drawBgColor, creationCode,
    backgrounds, enableViews, views, instances, tiles, tileCount: tiles.length };
}

/** Read the GM 8.0 project features used by Spelunky. Reject unsupported resources explicitly. */
export function readGmk(data: Buffer): { pack: GamePack; pages: Image[] } {
  const r = new Reader(data);
  r.expect(1234321);
  r.expect(800);
  const gameId = r.int();
  r.bytes(16); // GUID
  r.expect(800);
  const s = r.compressed();
  const raw = [800, ...Array.from({ length: 23 }, () => s.int())];
  if (s.int() === 2) {
    if (s.bool()) s.bytes();
    if (s.bool()) s.bytes();
  }
  if (s.bool() && s.bool()) s.bytes();
  s.bytes(12); // loading image options
  s.bytes(); // icon
  const displayErrors = s.bool();
  s.bool(); // log to file
  const abortOnError = s.bool(), zeroUninitializedVars = s.bool();
  r.expect(800);
  r.expect(0); // triggers
  r.bytes(8);
  r.expect(800);
  const constants = r.list<[string, string]>(() => [r.string(), r.string()]);
  r.bytes(8);
  const atlas = new Atlas();
  const sounds = r.emptyResources("sound");
  const sprites = r.resources(800, (r, name) => sprite(r, name, atlas));
  const backgrounds = r.resources(710, (r, name) => {
    r.bytes(28); // editor tileset options
    const image = frame(r);
    return { name, width: image.width, height: image.height, image: atlas.add(image) };
  });
  const paths = r.emptyResources("path");
  const scripts = r.resources(800, (r, name) => ({ name, code: r.string() }));
  const fonts = r.emptyResources("font");
  const timelines = r.emptyResources("timeline");
  const objects = r.resources(430, object);
  const rooms = r.resources(541, room);
  r.bytes(8); // last instance and tile IDs
  r.expect(800);
  r.expect(0); // included files
  r.expect(700);
  r.expect(0); // extensions
  r.expect(800);
  r.bytes(); // game information
  r.expect(500);
  r.list(() => r.expect(0)); // empty library initializers
  r.expect(700);
  const roomOrder = r.list(() => r.int());
  atlas.build();
  const pack: GamePack = {
    format: 1, gmVersion: "8.0", constants, roomOrder, sounds, sprites, backgrounds, paths,
    scripts, fonts, timelines, objects, rooms, unsupported: [],
    settings: {
      gameId, raw, startFullscreen: !!raw[1], interpolate: !!raw[2], showCursor: !!raw[4],
      displayErrors, abortOnError, zeroUninitializedVars, f4FullscreenToggle: !!raw[16],
      f1HelpMenu: !!raw[17], escCloseGame: !!raw[18], f5SaveF6Load: !!raw[19], f9Screenshot: !!raw[20],
    },
    atlas: atlas.pages.map(({ width, height }, i) => ({ file: `atlas-${i}.png`, width, height })),
  };
  return { pack, pages: atlas.pages };
}
