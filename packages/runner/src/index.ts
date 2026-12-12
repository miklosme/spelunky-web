export { Game, type GameOptions } from "./game.ts";
export { Instance } from "./instance.ts";
export { functions, globalVars, instVars, builtinConstants, registerBuiltins, registerConstants } from "./builtins.ts";
export { GM_BUILTIN_VARS } from "./builtins/known-vars.ts";
export {
  BM,
  DeterministicClock,
  MemoryStorage,
  musicBaseKey,
  NullGfx,
  NullHost,
  silentAudio,
  SilentMusic,
  SPECTRUM_WINDOW,
  SystemClock,
  type AudioPort,
  type ClockPort,
  type Gfx,
  type HostPort,
  type MusicPort,
  type StoragePort,
} from "./ports.ts";
export { GmlError, NotImplemented, Rng, gmRound, type Value } from "./values.ts";
export { BakedOutlineFont, TtfFont, encodeBakedFont, rasterizeFontAtlas, type OutlineFont, type RasterizedFont } from "./ttf.ts";
export { getBakedFont, resolveSystemFont } from "./fonts-data.ts";
export { mat4Identity, mat4LookAt, mat4MakeView, mat4Multiply, mat4Ortho, mat4Perspective, mat4PerspectiveExt } from "./d3d.ts";
export { normalizeProgramPath } from "./builtins/process.ts";
export * from "./pack.ts";

/** One child program reachable from a launcher game through `execute_program`. */
export interface GameProgram {
  /** Path passed to `execute_program`, relative to `working_directory` (e.g. `"games/trash.exe"`). */
  path: string;
  /** The child dump to run, relative to `decompiled/`. */
  dump: string;
}

/** How an app in `apps/` describes its game to the build and to the runner's hosts. */
export interface GameDefinition {
  /** The game's `folder` in `games.json`; also its address on the site. */
  folder: string;
  /** The dump to run, relative to `decompiled/`. */
  dump: string;
  /** Child programs launched by this game through `execute_program`, keyed by child directory id. */
  programs?: Record<string, GameProgram>;
}

export function defineGame(definition: GameDefinition): GameDefinition {
  return definition;
}
