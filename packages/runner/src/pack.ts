/**
 * The game pack: everything the runner needs from one decompiled game, as written by
 * `@cactusquid/pack` into `game.json`. Resource arrays are indexed by the original resource index,
 * so a deleted resource leaves a `null` gap. Colours are Game Maker BGR integers.
 */
export interface GamePack {
  format: 1;
  gmVersion: string;
  /** Plain text equivalent of the project information dialog, when provided by the app. */
  gameInfo?: string;
  settings: PackSettings;
  /** User-defined constants: name and GML expression. */
  constants: [name: string, expression: string][];
  roomOrder: number[];
  atlas: { file: string; width: number; height: number }[];
  sprites: (PackSprite | null)[];
  backgrounds: (PackBackground | null)[];
  sounds: (PackSound | null)[];
  fonts: (PackFont | null)[];
  /** Built-in default font (Arial 12pt via Liberation Sans), baked onto an atlas page at pack time. */
  defaultFont?: PackFont;
  scripts: (PackScript | null)[];
  objects: (PackObject | null)[];
  rooms: (PackRoom | null)[];
  paths?: (PackPath | null)[];
  timelines?: (PackTimeline | null)[];
  /** Music files carried in the pack's `music/` folder (from `dump/included/` and loose game audio). */
  music?: PackMusic[];
  /** Included files exported by the game on startup. */
  includedFiles?: PackIncludedFile[];
  /** Child programs reachable from this launcher via `execute_program`, keyed by normalized path. */
  programs?: Record<string, { pack: string }>;
  /**
   * Optional relative or absolute base URL for content-addressed asset files (`<file>`, `sounds/<file>`,
   * `music/<file>`). When omitted, assets are resolved relative to the pack's own folder.
   */
  assetBase?: string;
  /** Resource kinds present in the dump that the pack does not carry yet. */
  unsupported: string[];
}

export interface PackMusicMeta {
  /** FMOD module type constant: 1=MOD, 2=S3M, 3=XM, 4=IT, 5=MIDI. */
  type?: number;
  numOrders?: number;
  numPatterns?: number;
  numChannels?: number;
  numInstruments?: number;
  numSamples?: number;
  /** Row count of pattern 0 (initial pattern length). */
  firstPatternRows?: number;
  /** Initial tracker BPM / tempo. */
  bpm?: number;
  /** Initial tracker speed (ticks per row). */
  speed?: number;
  /** Track duration in seconds (for streams when known at pack time). */
  duration?: number;
}

export interface PackMusic {
  name: string;
  file: string;
  meta?: PackMusicMeta;
}

export interface PackIncludedFile {
  name: string;
  /** 0 don't export, 1 temp folder, 2 working/game folder, 3 custom folder. */
  exportKind: number;
  exportFolder: string;
  overwrite: boolean;
  removeAtEnd: boolean;
  /** Text/latin1 contents of included files. */
  content?: string;
  /** Base64-encoded bytes of binary included files (preserves exact bytes in JSON). */
  contentBase64?: string;
  /** Byte length of the file when its bytes are omitted from the pack (DLLs, music served under `music/`). */
  size?: number;
}

export interface PackSettings {
  startFullscreen: boolean;
  interpolate: boolean;
  showCursor: boolean;
  displayErrors?: boolean;
  abortOnError?: boolean;
  zeroUninitializedVars?: boolean;
  /** Game Maker's "Let <F4> switch between screen modes" global game setting (raw[15]). */
  f4FullscreenToggle?: boolean;
  /** Game Maker's "Let <F1> show the game information" global game setting (raw[16]). */
  f1HelpMenu?: boolean;
  /** Game Maker's "Let <Esc> end the game" global game setting (raw[17]). */
  escCloseGame?: boolean;
  /** Game Maker's "Let <F5> save the game and <F6> load a game" global game setting (raw[18]). */
  f5SaveF6Load?: boolean;
  /** Game Maker's "Let <F9> take a screenshot of the game" global game setting (GM 7.0 raw[19]). */
  f9Screenshot?: boolean;
  /** Executable's numeric `game_id` (used for the F5/F6 quicksave filename `_save<game_id>.sav`). */
  gameId?: number;
  /** Raw settings integers from the executable, for fields not decoded yet. */
  raw: number[];
}

/** A rectangle of pixels on an atlas page. */
export interface AtlasRect {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PackSprite {
  name: string;
  width: number;
  height: number;
  originX: number;
  originY: number;
  bbox: { left: number; right: number; top: number; bottom: number };
  precise: boolean;
  frames: AtlasRect[];
  /**
   * Collision masks, one per frame, as base64 of `width * height` bits in row order (bit 0 of
   * byte 0 is the top-left pixel). A set bit is a solid pixel. For a sprite without precise
   * collision the stored bounding box is the mask and this is empty.
   */
  masks: string[];
}

export interface PackBackground {
  name: string;
  width: number;
  height: number;
  image: AtlasRect | null;
}

export interface PackSound {
  name: string;
  /** 0 normal, 1 background music, 2 3D, 3 media player. */
  kind: number;
  /** File inside the pack's `sounds/` folder, or null when the dump has no data. */
  file: string | null;
  volume: number;
  pan: number;
  /** DirectSound effect flags: 1 chorus, 2 echo, 4 flanger, 8 gargle, 16 reverb. */
  effects: number;
}

export interface PackFont {
  name: string;
  fontName?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  image: AtlasRect;
  rangeStart: number;
  rangeEnd: number;
  /** Indexed by character code: `[x, y, w, h, advance, offset]` within `image`, or null. */
  glyphs: ([number, number, number, number, number, number] | null)[];
  /**
   * Optional runtime-only per-glyph source rectangles (used when a dynamic font combines baked
   * pack glyphs—possibly integer-scaled—with a runtime fallback atlas for uncovered codes).
   */
  glyphRects?: (AtlasRect | null)[];
}

export interface PackScript {
  name: string;
  code: string;
}

export interface PackObject {
  name: string;
  sprite: number;
  mask: number;
  parent: number;
  depth: number;
  solid: boolean;
  visible: boolean;
  persistent: boolean;
  events: PackEvent[];
}

export interface PackEvent {
  type: number;
  subtype: number;
  actions: PackAction[];
}

/** One action of an event, as stored by Game Maker. A code action has `kind` 7 and its GML in `args[0]`. */
export interface PackAction {
  libId: number;
  id: number;
  /** 0 normal, 1 begin group, 2 end group, 3 else, 4 exit, 5 repeat, 6 variable, 7 code. */
  kind: number;
  /** 0 nothing, 1 function, 2 code. */
  execType: number;
  question: boolean;
  not: boolean;
  relative: boolean;
  /** -1 self, -2 other, otherwise an object index. */
  appliesTo: number;
  function: string;
  code: string;
  args: string[];
  argKinds: number[];
}

export interface PackRoom {
  name: string;
  caption: string;
  width: number;
  height: number;
  speed: number;
  persistent: boolean;
  bgColor: number;
  drawBgColor: boolean;
  creationCode: string;
  enableViews: boolean;
  views: PackView[];
  backgrounds: PackRoomBackground[];
  instances: { id: number; x: number; y: number; object: number; creationCode: string }[];
  tileCount: number;
  tiles?: PackTile[];
}

export interface PackTile {
  id: number;
  x: number;
  y: number;
  background: number;
  tileX: number;
  tileY: number;
  width: number;
  height: number;
  depth: number;
}

export interface PackView {
  visible: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  portX: number;
  portY: number;
  portW: number;
  portH: number;
  hborder: number;
  vborder: number;
  hspeed: number;
  vspeed: number;
  follow: number;
}

export interface PackRoomBackground {
  visible: boolean;
  foreground: boolean;
  background: number;
  x: number;
  y: number;
  tileH: boolean;
  tileV: boolean;
  hspeed: number;
  vspeed: number;
  stretch: boolean;
}

export interface PackPathPoint {
  x: number;
  y: number;
  speed: number;
}

export interface PackPath {
  name: string;
  /** 0 straight lines, 1 smooth curve. */
  kind: number;
  closed: boolean;
  precision: number;
  points: PackPathPoint[];
}

export interface PackTimelineMoment {
  step: number;
  actions: PackAction[];
}

export interface PackTimeline {
  name: string;
  moments: PackTimelineMoment[];
}

/** Event type numbers. */
export const EV = {
  CREATE: 0,
  DESTROY: 1,
  ALARM: 2,
  STEP: 3,
  COLLISION: 4,
  KEYBOARD: 5,
  MOUSE: 6,
  OTHER: 7,
  DRAW: 8,
  KEYPRESS: 9,
  KEYRELEASE: 10,
} as const;

/** Subtypes of the Other event. */
export const EV_OTHER = {
  OUTSIDE_ROOM: 0,
  BOUNDARY: 1,
  GAME_START: 2,
  GAME_END: 3,
  ROOM_START: 4,
  ROOM_END: 5,
  ANIMATION_END: 7,
  END_OF_PATH: 8,
} as const;
