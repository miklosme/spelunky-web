import { builtinConstants, functions, globalVars, instVars } from "./builtins.ts";
import { collide, collideEllipse, collideLine, collidePoint, collideRectangle, Mask, updateBbox } from "./collision.ts";
import { D3D } from "./d3d.ts";
import { Dialogs } from "./dialogs.ts";
import { Draw } from "./draw.ts";
import { DsStore } from "./ds.ts";
import { ExternalState } from "./external.ts";
import { FileSystem } from "./files.ts";
import { Fonts } from "./fonts.ts";
import { InputState, pointInInstance, screenToRoom } from "./input.ts";
import { Instance } from "./instance.ts";
import { ALL, Interp, NOONE, OTHER, SELF, type Builtin, type Code, type Frame, type GlobalVar, type InstVar } from "./interp.ts";
import { EV, EV_OTHER, type GamePack, type PackAction, type PackEvent, type PackObject, type PackSprite } from "./pack.ts";
import { PathStore } from "./paths.ts";
import {
  DeterministicClock,
  MemoryStorage,
  NullHost,
  silentAudio,
  SilentMusic,
  type AudioPort,
  type ClockPort,
  type Gfx,
  type HostPort,
  type MusicPort,
  type StoragePort,
} from "./ports.ts";
import { Surfaces } from "./surfaces.ts";
import { Sprites } from "./sprites.ts";
import { Rooms, type RoomBackground, type RoomTile, type RoomView } from "./rooms.ts";
import { loadGame, saveGame } from "./savegame.ts";
import { TimelineStore } from "./timelines.ts";
import { Timing } from "./timing.ts";
import { GmlError, gmRound, NotImplemented, Rng, truthy, type Slot, type Value } from "./values.ts";
import { WindowState } from "./window.ts";

export interface GameOptions {
  gfx: Gfx;
  audio?: AudioPort;
  music?: MusicPort;
  storage?: StoragePort;
  clock?: ClockPort;
  host?: HostPort;
  /** Seed for the random number generator; omitted, it comes from the clock as in the original. */
  seed?: number;
  /**
   * When true (the browser host), runtime `GmlError`s open Game Maker's Abort/Ignore error box
   * per `pack.settings` (`displayErrors`/`abortOnError`) instead of throwing out of `start`/`step`.
   * Runner gaps (`NotImplemented`) always throw.
   */
  errorDialog?: boolean;
  /** Called when the game ends itself (`game_end`). */
  onEnd?: () => void;
}

/** The live state of a room. A persistent room is parked in `Game.stored` while another is active. */
export interface RoomState {
  index: number;
  width: number;
  height: number;
  speed: number;
  persistent: boolean;
  bgColor: number;
  showColor: boolean;
  caption: string;
  viewsEnabled: boolean;
  views: RoomView[];
  backgrounds: RoomBackground[];
  tiles: RoomTile[];
  tilesById: Map<number, RoomTile>;
  /** Every instance, in draw order: sorted by depth at each draw, new ones appended. */
  all: Instance[];
  /** Instances by exact object, in creation order. */
  byObject: Map<number, Instance[]>;
  /** Instances by object including descendants, in creation order. */
  byFamily: Map<number, Instance[]>;
  byId: Map<number, Instance>;
}

type SceneChange =
  | { kind: "room"; room: number }
  | { kind: "restart" }
  | { kind: "end" }
  | { kind: "load"; filename: string }
  | null;

export type CompiledAction = { a: PackAction; code: Code | null };

const key = (type: number, sub: number) => type * 0x10000 + sub;
/** A frame the display falls behind by more than this is dropped instead of being caught up. */
const MAX_CATCH_UP = 0.25;
/** How close a frame time must be to the step time, as a fraction of it, to count as one step. */
const STEP_SNAP = 0.05;

/**
 * A running Game Maker 6/7 game. It owns no browser API: drawing and sound go through the ports in
 * `GameOptions`, and input and time come in through `keyDown`, `keyUp` and `advance`.
 *
 * Event order, collision pairing and room persistence follow OpenGMK's reimplementation of the
 * Game Maker 8 runner, the closest documented relative of the 6/7 runners.
 */
export class Game {
  readonly interp: Interp;
  readonly gfx: Gfx;
  readonly audio: AudioPort;
  readonly music: MusicPort;
  readonly clock: ClockPort;
  readonly host: HostPort;
  readonly externals: ExternalState;
  readonly rng: Rng;
  readonly draw: Draw;
  readonly fonts: Fonts;
  readonly dialogs: Dialogs;
  readonly ds = new DsStore();
  readonly surfaces: Surfaces;
  readonly sprites: Sprites;
  readonly rooms: Rooms;
  /** Per-game mutable copy of `pack.objects`; edits survive `game_restart` as in OpenGMK. */
  readonly objects: (PackObject | null)[];
  readonly paths: PathStore;
  readonly timelines: TimelineStore;
  readonly timing = new Timing();
  readonly d3d = new D3D(this);
  readonly files: FileSystem;
  highscores: { name: string; score: number }[] = [];

  saveHighscores(scores: typeof this.highscores): void {
    this.highscores = scores;
    this.files.writeBytes("highscores.json", new TextEncoder().encode(JSON.stringify(scores)));
  }

  readonly functions: Record<string, Builtin> = functions;
  readonly instVars: Record<string, InstVar> = instVars;
  readonly globalVars: Record<string, GlobalVar> = globalVars;
  readonly constants = new Map<string, Value>(builtinConstants);
  readonly scriptIndex = new Map<string, number>();
  readonly globals: Record<string, Slot> = Object.create(null);
  /** Names declared with `globalvar`. */
  readonly globalNames = new Set<string>();

  room!: RoomState;
  ended = false;
  waitingForProgram = false;
  errorOccurred = false;
  errorLast = "";
  /** Irreversible count of runtime GML errors silently ignored (`displayErrors=false && abortOnError=false`). */
  ignoredErrorCount = 0;
  /** First runtime GML error silently ignored during this run, or null. */
  firstIgnoredError: string | null = null;
  score = 0;
  lives = -1;
  health = 100;
  /** Steps run since the game started. */
  steps = 0;
  /** Set by drag-and-drop actions for the `action_*` functions. */
  actionRelative = false;

  readonly input = new InputState();
  readonly window: WindowState;
  get keysDown(): Set<number> {
    return this.input.keysDown;
  }
  get keysPressed(): Set<number> {
    return this.input.keysPressed;
  }
  get keysReleased(): Set<number> {
    return this.input.keysReleased;
  }
  get keyboardKey(): number {
    return this.input.keyboardKey;
  }
  set keyboardKey(v: number) {
    this.input.keyboardKey = v;
  }
  get keyboardLastKey(): number {
    return this.input.keyboardLastKey;
  }
  set keyboardLastKey(v: number) {
    this.input.keyboardLastKey = v;
  }

  private stored: RoomState[] = [];
  private sceneChange: SceneChange = null;
  private alreadyAborted = false;
  private gameStart = true;
  private nextId: number;
  private accumulator = 0;
  private anyDeleted = false;
  private readonly errorDialog: boolean;
  private readonly onEnd: (() => void) | undefined;
  private readonly scripts: (Code | null)[] = [];
  /** For each object, itself and all its descendants. */
  private readonly family: number[][];
  private readonly events: Map<number, PackEvent>[];
  /** For each event type, the objects that handle each subtype (own or inherited), ascending. */
  private readonly holders = new Map<number, Map<number, number[]>>();
  /** Ordered (obj1, obj2) pairs that trigger GM 6/7 HandleCollisions. */
  private collisionPairs: [obj1: number, obj2: number][] = [];
  private readonly compiled = new WeakMap<PackEvent, CompiledAction[]>();
  private readonly eventStack: { type: number; sub: number; owner: number }[] = [];

  constructor(
    readonly pack: GamePack,
    options: GameOptions,
  ) {
    this.gfx = options.gfx;
    this.audio = options.audio ?? silentAudio;
    this.music = options.music ?? new SilentMusic(pack.music);
    this.clock = options.clock ?? new DeterministicClock();
    this.host = options.host ?? new NullHost();
    this.externals = new ExternalState(this.music);
    this.rng = new Rng(options.seed);
    this.errorDialog = !!options.errorDialog;
    this.onEnd = options.onEnd;
    this.draw = new Draw(this);
    this.fonts = new Fonts(this);
    this.dialogs = new Dialogs(this);
    this.surfaces = new Surfaces(this);
    this.sprites = new Sprites(this);
    this.rooms = new Rooms(this);
    this.paths = new PathStore(pack.paths ?? []);
    this.timelines = new TimelineStore(this, pack.timelines ?? []);
    this.files = new FileSystem(options.storage ?? new MemoryStorage(), pack.includedFiles ?? []);
    const saved = this.files.readBytes("highscores.json");
    if (saved) {
      try {
        const scores = JSON.parse(new TextDecoder().decode(saved));
        if (Array.isArray(scores) && scores.every(s => typeof s?.name === "string" && Number.isFinite(s.score))) {
          this.highscores = scores.slice(0, 10);
        }
      } catch { /* Start with an empty table if the file is corrupt. */ }
    }
    this.interp = new Interp(this);
    this.window = new WindowState(pack.settings);

    // Resource names are constants holding the resource's index.
    // Order matches OpenGMK (game.rs:535-543, compiler.rs:68): first resource wins on collision,
    // while still overriding built-in constants.
    const seenResources = new Set<string>();
    const registerResources = (list: ({ name: string } | null)[]) => {
      list.forEach((r, i) => {
        if (r && !seenResources.has(r.name)) {
          seenResources.add(r.name);
          this.constants.set(r.name, i);
        }
      });
    };
    registerResources(pack.objects);
    registerResources(pack.sprites);
    registerResources(pack.sounds);
    registerResources(pack.backgrounds);
    registerResources(pack.paths ?? []);
    registerResources(pack.fonts);
    registerResources(pack.timelines ?? []);
    registerResources(pack.scripts);
    registerResources(pack.rooms);
    pack.scripts.forEach((s, i) => {
      if (s && !this.scriptIndex.has(s.name)) this.scriptIndex.set(s.name, i);
    });

    this.objects = pack.objects.map((o) =>
      o ? { ...o, events: o.events.map((e) => ({ ...e, actions: [...e.actions] })) } : null,
    );
    this.family = this.objects.map(() => []);
    this.objects.forEach((o, i) => {
      for (let p = o ? i : -1; p >= 0; p = this.objects[p]?.parent ?? -1) this.family[p]!.push(i);
    });
    this.events = this.objects.map((o) => new Map((o?.events ?? []).map((e) => [key(e.type, e.subtype), e])));
    this.buildHolders();

    let maxId = 100000;
    for (const r of pack.rooms) for (const i of r?.instances ?? []) if (i.id > maxId) maxId = i.id;
    this.nextId = maxId + 1;
  }

  // ---- lifecycle -----------------------------------------------------------------------------

  /** Starts the game in its first room and draws the first frame. */
  start(): void {
    const first = this.pack.roomOrder[0];
    if (first === undefined) throw new GmlError("The game has no rooms");
    this.interp.resetBudget();
    for (const [name, expr] of this.pack.constants) {
      this.constants.set(name, this.interp.eval(this.interp.compileExpr(expr), this.dummyFrame()));
    }
    this.gfx.setInterpolation(this.pack.settings.interpolate);
    this.host.setCursor(this.window.cursor);
    this.gfx.setWindowColor(this.window.color);
    try {
      this.loadRoom(first);
    } catch (e) {
      if (!(e instanceof FatalAbort)) throw e;
    }
    if (this.dialogs.isOpen && this.dialogs.needsDraw) this.drawModalOverlay();
    this.settleScene();
  }

  /**
   * Advances the game by wall-clock time, running as many steps as the room speed asks for.
   * Returns how many steps ran.
   */
  advance(seconds: number): number {
    if (this.ended) return 0;
    // A display that refreshes at about the room speed gets exactly one step per refresh, so the
    // small difference between the two rates never shows as a dropped or doubled step.
    const nominal = 1 / Math.max(1, this.room.speed);
    if (Math.abs(seconds - nominal) < nominal * STEP_SNAP) seconds = nominal;
    this.accumulator += Math.min(seconds, MAX_CATCH_UP);
    let ran = 0;
    while (!this.ended && !this.waitingForProgram) {
      const stepTime = 1 / Math.max(1, this.room.speed);
      // The tolerance keeps accumulated rounding from deferring a step that is due.
      if (this.accumulator < stepTime - 1e-9) break;
      this.accumulator -= stepTime;
      this.step();
      ran++;
    }
    return ran;
  }

  /** Runs one step: every event phase in the original order, then the draw. */
  step(): void {
    if (this.ended || this.waitingForProgram) return;
    if (this.dialogs.isOpen) {
      if (this.dialogs.needsDraw) this.drawModalOverlay();
      return;
    }
    this.interp.resetBudget();
    this.steps++;
    const dt = 1 / Math.max(1, this.room.speed);
    this.clock.step(dt * 1000);
    this.music.tick(dt);
    try {
      this.frame();
    } catch (e) {
      if (!(e instanceof FatalAbort)) throw e;
    }
    if (this.dialogs.isOpen && this.dialogs.needsDraw) this.drawModalOverlay();
    this.settleScene();
  }

  /** Requests that the host launch a child program (`execute_program`). */
  requestProgram(prog: string, arg: string, wait: boolean): boolean {
    if (!prog.trim()) return false;
    if (!wait) {
      return this.host.executeProgram(prog, arg, false, () => {});
    }
    this.waitingForProgram = true;
    let done = false;
    const ok = this.host.executeProgram(prog, arg, true, () => {
      if (done) return;
      done = true;
      this.onProgramEnded();
    });
    if (!ok) {
      this.waitingForProgram = false;
      return false;
    }
    if (!done) {
      this.input.clearInput();
    }
    return true;
  }

  /** Called by the host when a blocking child program finishes and the launcher should resume. */
  onProgramEnded(): void {
    this.waitingForProgram = false;
    this.accumulator = 0;
    this.input.clearInput();
  }

  /** Draws only the active modal dialog on top of the frozen frame. */
  private drawModalOverlay(): void {
    const [w, h] = this.windowSize();
    this.gfx.frameBegin(w, h);
    this.dialogs.draw();
    this.gfx.frameEnd();
  }

  /** Called by `Dialogs` when the last modal dialog is dismissed. */
  onDialogClosed(): void {
    if (this.ended) return;
    if (this.sceneChange) {
      this.settleScene();
    } else if (this.timing.autoDraw && this.room) {
      this.drawRoom();
      this.gfx.frameEnd();
    }
  }

  keyDown(vk: number, char?: string): void {
    if (this.waitingForProgram) return;
    if (this.dialogs.isOpen) {
      this.dialogs.onKeyDown(vk);
      return;
    }
    this.input.keyDown(vk, char);
  }

  keyType(vk: number, char?: string): void {
    if (this.waitingForProgram || this.dialogs.isOpen) return;
    this.input.keyType(vk, char);
  }

  keyUp(vk: number): void {
    if (this.waitingForProgram || this.dialogs.isOpen) return;
    this.input.keyUp(vk);
  }

  mouseMove(x: number, y: number): void {
    if (this.waitingForProgram) return;
    if (this.dialogs.isOpen) {
      this.dialogs.onMouseMove(x, y);
      return;
    }
    this.input.mouseMove(x, y);
  }

  mouseMoveDelta(dx: number, dy: number): void {
    if (this.waitingForProgram) return;
    if (this.dialogs.isOpen) {
      this.dialogs.onMouseMove(this.dialogs.mouseX + dx, this.dialogs.mouseY + dy);
      return;
    }
    this.input.mouseMoveDelta(dx, dy);
  }

  mouseDown(button: number): void {
    if (this.waitingForProgram) return;
    if (this.dialogs.isOpen) {
      this.dialogs.onMouseDown(button);
      return;
    }
    this.input.mouseDown(button);
  }

  mouseUp(button: number): void {
    if (this.waitingForProgram) return;
    if (this.dialogs.isOpen) {
      this.dialogs.onMouseUp(button);
      return;
    }
    this.input.mouseUp(button);
  }

  mouseWheelUp(): void {
    if (this.waitingForProgram || this.dialogs.isOpen) return;
    this.input.mouseWheelUp();
  }

  mouseWheelDown(): void {
    if (this.waitingForProgram || this.dialogs.isOpen) return;
    this.input.mouseWheelDown();
  }

  /** Mouse position in room coordinates, mapped through the visible view under the pointer. */
  mouseRoomPos(): [number, number] {
    return screenToRoom(this.room, this.input.mouseX, this.input.mouseY);
  }

  /** Releases every key and mouse button, for when the page loses focus. */
  clearInput(): void {
    this.input.clearInput();
  }

  private frame(): void {
    // Game Maker global hotkeys, checked at the top of the frame before step events
    // (GM 7.0 0x53fdf4 / GM 6.x 0x4ec8b0: checks `keyboard_lastkey` in order F1 -> Esc -> F4 -> F5 -> F6 -> F9,
    // clearing `keyboard_lastkey = 0` when handled; GM 6.x has no F9 key).
    const settings = this.pack.settings;
    const f1Enabled = settings.f1HelpMenu ?? Boolean(settings.raw[16]);
    const f4Enabled = settings.f4FullscreenToggle ?? Boolean(settings.raw[15]);
    const f5F6Enabled = settings.f5SaveF6Load ?? Boolean(settings.raw[18]);
    const f9Enabled = settings.f9Screenshot ?? ((settings.raw[0] ?? 0) >= 702 && Boolean(settings.raw[19]));
    const lastKey = this.input.keyboardLastKey;
    if (f1Enabled && lastKey === 112) {
      this.input.keyboardLastKey = 0;
      throw new NotImplemented("F1 game information dialog");
    } else if (settings.escCloseGame && lastKey === 27) {
      this.input.keyboardLastKey = 0;
      this.sceneChange = { kind: "end" };
      return;
    } else if (f4Enabled && lastKey === 115) {
      this.input.keyboardLastKey = 0;
      if (!this.input.keyboardCheck(18)) {
        const next = !this.window.fullscreen;
        this.window.fullscreen = next;
        this.host.setFullscreen(next);
      }
    } else if (f5F6Enabled && lastKey === 116) {
      this.input.keyboardLastKey = 0;
      saveGame(this, `_save${settings.gameId ?? 0}.sav`);
    } else if (f5F6Enabled && lastKey === 117) {
      this.input.keyboardLastKey = 0;
      // GM 6.x (0x4ec9da) and 7.0 (0x53ff26) call DoLoadGame directly without io_clear and continue the step.
      try {
        loadGame(this, `_save${settings.gameId ?? 0}.sav`, false);
      } catch (e) {
        this.handleGmlError(e, "F6 quick load");
      }
    } else if (f9Enabled && lastKey === 120) {
      this.input.keyboardLastKey = 0;
      let n = 100;
      while (this.files.fileExists(`screenshot${n}.bmp`)) n++;
      this.sprites.screenSave(`screenshot${n}.bmp`);
    }
    const room = this.room;
    const stopFrame = () => {
      if (this.waitingForProgram) this.input.endStep();
      return !!(this.sceneChange || this.waitingForProgram);
    };
    for (const i of room.all) {
      if (!i.isActive()) continue;
      i.xprevious = i.x;
      i.yprevious = i.y;
      i.path_positionprevious = Math.max(0, Math.min(1, i.path_position));
    }
    this.runObjectEvent(EV.STEP, 1);
    if (stopFrame()) return;
    this.timelines.step();
    if (stopFrame()) return;
    this.runAlarms();
    if (stopFrame()) return;
    // GM 6.x (0x4e9608) and GM 7.0 (0x53c6d0): EV_KEYBOARD tests key_down || key_pressed.
    this.runKeyEvents(EV.KEYBOARD, this.keysDown, this.keysPressed);
    if (stopFrame()) return;
    this.runKeyEvents(EV.KEYPRESS, this.keysPressed);
    if (stopFrame()) return;
    this.runKeyEvents(EV.KEYRELEASE, this.input.keysReleased);
    if (stopFrame()) return;
    this.runMouseEvents();
    if (stopFrame()) return;
    this.runObjectEvent(EV.STEP, 0);
    if (stopFrame()) return;

    // GM 6.x (0x4ed215..0x4ed29e) and GM 7.0 (0x54083b..0x5408c2) single movement loop:
    // per instance: friction (leaving speed==0 untouched) & gravity -> path advance ->
    // End of Path -> x += hspeed, y += vspeed.
    for (const i of [...room.all]) {
      if (!i.isActive()) continue;
      if (i.friction !== 0 && i.speed !== 0) {
        if (i.speed > 0) i.setSpeed(i.speed - i.friction < 0 ? 0 : i.speed - i.friction);
        else i.setSpeed(i.speed + i.friction > 0 ? 0 : i.speed + i.friction);
      }
      if (i.gravity !== 0) {
        const a = (i.gravity_direction * Math.PI) / 180;
        i.setHV(i.hspeed + Math.cos(a) * i.gravity, i.vspeed - Math.sin(a) * i.gravity);
      }
      if (this.paths.advance(i)) {
        this.runEvent(i, EV.OTHER, EV_OTHER.END_OF_PATH);
        if (stopFrame()) return;
      }
      if (i.hspeed !== 0 || i.vspeed !== 0) {
        i.x += i.hspeed;
        i.y += i.vspeed;
        i.bboxStale = true;
      }
    }

    this.runBoundEvents();
    if (stopFrame()) return;
    this.runCollisions();
    if (stopFrame()) return;
    this.runObjectEvent(EV.STEP, 2);
    if (stopFrame()) return;

    this.removeDeleted();
    if (this.timing.autoDraw) this.drawRoom();
    this.rooms.scrollBackgrounds();

    for (const i of [...room.all]) {
      if (!i.isActive()) continue;
      i.image_index += i.image_speed;
      const frames = this.sprites.get(i.sprite_index)?.frames.length ?? 0;
      if (i.image_index >= frames) {
        i.image_index -= frames;
        this.runEvent(i, EV.OTHER, EV_OTHER.ANIMATION_END);
      }
    }
    this.window.cursorSpriteFrame++;
    if (this.timing.autoDraw && !this.sceneChange) {
      if (this.dialogs.isOpen) this.dialogs.draw();
      this.gfx.frameEnd();
    } else if (this.dialogs.isOpen) {
      this.drawModalOverlay();
    }
    this.input.endStep();
  }

  /** Carries out a pending room change, restart or end; a room's own events may ask for another. */
  private settleScene(): void {
    if (this.dialogs.isOpen) return;
    for (let guard = 0; this.sceneChange && !this.ended; guard++) {
      if (guard > 100) throw new GmlError("The game changed rooms 100 times without drawing a frame");
      const change = this.sceneChange;
      try {
        if (change.kind === "room") {
          this.loadRoom(change.room);
        } else if (change.kind === "load") {
          this.sceneChange = null;
          // Deferred game_load() calls io_clear() before DoLoadGame (GM 7.0 0x5406f4..0x54070b).
          this.input.clearAll();
          try {
            loadGame(this, change.filename);
          } catch (e) {
            this.handleGmlError(e, "game_load");
          }
        } else if (change.kind === "restart") {
          this.runGameEndEvents();
          // Match GM 6/7/8 (OpenGMK game.rs:1838-1852): drop every instance (including persistent),
          // parked rooms and globals, then reload the first room. Dynamic resources (sprites, rooms,
          // fonts, paths, timelines), surfaces and 3D state are kept across game_restart().
          this.prune(this.room, () => false);
          this.stored = [];
          for (const k of Object.keys(this.globals)) delete this.globals[k];
          this.errorOccurred = false;
          this.errorLast = "";
          this.alreadyAborted = false;
          this.gameStart = true;
          this.window.cursorSpriteFrame = 0;
          this.loadRoom(this.pack.roomOrder[0]!);
        } else {
          // Both GM 6.x (0x4ed732 -> 0x4ed094 -> 0x4ece50) and 7.0 (0x540d3a -> 0x540698 -> 0x540448)
          // run Room End and Game End even after fatal error / Abort (next_room == -400);
          // `alreadyAborted` suppresses any secondary error dialogs during cleanup.
          this.runGameEndEvents();
          this.audio.stopAll();
          this.ended = true;
          this.onEnd?.();
        }
      } catch (e) {
        if (!(e instanceof FatalAbort)) throw e;
        if (this.dialogs.isOpen) {
          if (this.dialogs.needsDraw) this.drawModalOverlay();
          return;
        }
      }
    }
  }

  private runGameEndEvents(): void {
    this.sceneChange = null;
    this.runOtherEvent(EV_OTHER.ROOM_END);
    this.runOtherEvent(EV_OTHER.GAME_END);
    this.sceneChange = null;
  }

  get hasSceneChange(): boolean {
    return this.sceneChange !== null;
  }
  requestRoom(index: number): void {
    if (!this.rooms.get(index)) throw new GmlError(`Room ${index} does not exist`);
    this.sceneChange = { kind: "room", room: index };
  }
  requestRestart(): void {
    this.sceneChange = { kind: "restart" };
  }
  requestEnd(): void {
    this.sceneChange = { kind: "end" };
  }
  /** Requests game termination from a fatal error or the Abort button (`next_room = -400`, `already_aborted = true`). */
  requestAbort(): void {
    this.alreadyAborted = true;
    this.sceneChange = { kind: "end" };
  }
  requestLoad(filename: string): void {
    this.sceneChange = { kind: "load", filename };
  }

  getStoredRooms(): RoomState[] {
    return this.stored;
  }
  setStoredRooms(rooms: RoomState[]): void {
    this.stored = rooms;
  }
  getNextId(): number {
    return this.nextId;
  }
  setNextId(id: number): void {
    this.nextId = id;
  }
  getGameStart(): boolean {
    return this.gameStart;
  }
  setGameStart(v: boolean): void {
    this.gameStart = v;
  }
  setAnyDeleted(v: boolean): void {
    this.anyDeleted = v;
  }

  // ---- rooms ---------------------------------------------------------------------------------

  private newRoomState(index: number): RoomState {
    const r = this.rooms.get(index);
    if (!r) throw new GmlError(`Room ${index} does not exist`);
    const { tiles, tilesById } = this.rooms.initTiles(r);
    return {
      index,
      width: r.width,
      height: r.height,
      speed: r.speed,
      persistent: r.persistent,
      bgColor: r.bgColor,
      showColor: r.drawBgColor,
      caption: r.caption,
      viewsEnabled: r.enableViews,
      views: this.rooms.initViews(r),
      backgrounds: this.rooms.initBackgrounds(r),
      tiles,
      tilesById,
      all: [],
      byObject: new Map(),
      byFamily: new Map(),
      byId: new Map(),
    };
  }

  /**
   * Enters a room. A persistent room that was left before comes back as it was; note that
   * restarting a persistent room parks the current state and builds (or restores) another one.
   */
  private loadRoom(index: number): void {
    const def = this.rooms.get(index);
    if (!def) throw new GmlError(`Room ${index} does not exist`);
    const storedAt = this.stored.findIndex((s) => s.index === index);
    const isStored = storedAt >= 0;
    const next = isStored ? this.stored.splice(storedAt, 1)[0]! : this.newRoomState(index);

    this.sceneChange = null;
    const leaving: RoomState | undefined = this.room;
    let persistent: Instance[] = [];
    if (leaving) {
      // GM 6/7 EndRoom (GM6 0x4ece70, GM7 0x540468): remove deleted instances before Room End.
      this.removeDeleted();
      this.runOtherEvent(EV_OTHER.ROOM_END);
      // A room change asked for during Room End is ignored.
      this.sceneChange = null;
      persistent = leaving.all.filter((i) => i.exists && i.persistent && i.active);
      if (persistent.length > 0) this.prune(leaving, (i) => !(i.exists && i.persistent && i.active));
      if (leaving.persistent && !this.gameStart) this.stored.push(leaving);
    }
    this.room = next;
    const [w, h] = this.windowSize();
    this.window.syncRoom(w, h, next.caption);
    this.input.endStep();
    this.gfx.frameBegin(w, h);
    this.gfx.setView(0, 0, w, h, 0, 0, w, h, 0);

    const created: { inst: Instance; code: string }[] = [];
    if (!isStored) {
      for (const d of def.instances) {
        if (next.byId.has(d.id)) continue;
        const obj = this.objects[d.object];
        if (!obj) throw new GmlError(`Room ${def.name} places an instance of missing object ${d.object}`);
        const inst = new Instance(d.id, d.object, obj, d.x, d.y);
        this.insert(inst);
        created.push({ inst, code: d.creationCode });
      }
    }
    for (const p of persistent) {
      // A persistent instance replaces the room's own copy of it.
      const twin = next.byId.get(p.id);
      if (twin) {
        twin.exists = false;
        this.anyDeleted = true;
        this.removeDeleted();
      }
      this.insert(p);
    }
    for (const { inst, code } of created) {
      if (!inst.exists) continue;
      // GM 6.x (0x4ecc89->0x4ecca3) and GM 7.0 (0x54028e->0x5402a8) run instance creation code
      // before the object's Create event (`swap_creation_events` was added only in GM 8.1).
      if (code.trim()) {
        const where = `creation code of instance ${inst.id}`;
        try {
          this.interp.run(this.interp.compile(code, where), inst, inst);
        } catch (e) {
          this.handleGmlError(e, where);
        }
      }
      this.runEvent(inst, EV.CREATE, 0);
    }
    if (this.gameStart) {
      this.runOtherEvent(EV_OTHER.GAME_START);
      this.gameStart = false;
    }
    if (!isStored && def.creationCode.trim()) {
      const dummy = new Instance(0, -1, DUMMY_OBJECT, 0, 0);
      const where = `creation code of room ${def.name}`;
      try {
        this.interp.run(this.interp.compile(def.creationCode, where), dummy, dummy);
      } catch (e) {
        this.handleGmlError(e, where);
      }
    }
    this.runOtherEvent(EV_OTHER.ROOM_START);
    if (!this.sceneChange || this.dialogs.isOpen) {
      this.removeDeleted();
      if (this.timing.autoDraw) {
        this.drawRoom();
        if (this.dialogs.isOpen) this.dialogs.draw();
        this.gfx.frameEnd();
      } else if (this.dialogs.isOpen) {
        this.drawModalOverlay();
      }
    }
  }

  // ---- instances -----------------------------------------------------------------------------

  private insert(inst: Instance): void {
    const room = this.room;
    room.all.push(inst);
    room.byId.set(inst.id, inst);
    push(room.byObject, inst.object, inst);
    for (let o = inst.object; o >= 0; o = this.objects[o]?.parent ?? -1) push(room.byFamily, o, inst);
  }

  /**
   * Drops the instances that fail the test from `room.all` and rebuilds `byObject`/`byFamily` in
   * `room.all` order, matching GM 6/7 `TRoom.RemoveDeleted` (GM 7.0 0x4b05c0 -> 0x4aece4/0x4aee7c,
   * GM 6.x 0x4a5118 -> 0x4a383c/0x4a39d4). Guards `byId` deletion so a live replacement from
   * `instance_change` with the same `id` is not removed.
   */
  private prune(room: RoomState, keep: (i: Instance) => boolean): void {
    for (const i of room.all) if (!keep(i) && room.byId.get(i.id) === i) room.byId.delete(i.id);
    room.all = room.all.filter(keep);
    room.byObject.clear();
    room.byFamily.clear();
    for (const inst of room.all) {
      push(room.byObject, inst.object, inst);
      for (let o = inst.object; o >= 0; o = this.objects[o]?.parent ?? -1) push(room.byFamily, o, inst);
    }
  }

  private removeDeleted(): void {
    if (!this.anyDeleted) return;
    this.anyDeleted = false;
    this.prune(this.room, (i) => i.exists);
  }

  /** `instance_create`: makes the instance and runs its Create event at once. */
  createInstance(x: number, y: number, object: number, beforeCreate?: (inst: Instance) => void): Instance {
    const def = this.objects[object];
    if (!def) throw new GmlError(`Creating instance for non-existing object: ${object}`);
    const inst = new Instance(this.nextId++, object, def, x, y);
    beforeCreate?.(inst);
    this.insert(inst);
    this.runEvent(inst, EV.CREATE, 0);
    return inst;
  }

  /**
   * `instance_destroy` (GM 7.0 0x4d86c0, GM 6.x 0x4ccfe8): runs the Destroy event unconditionally
   * (even if already marked destroyed earlier in the same step, e.g. by a reciprocal collision),
   * then marks the instance gone without splicing it from active lists until step-end compaction.
   */
  destroyInstance(inst: Instance): void {
    this.runEvent(inst, EV.DESTROY, 0);
    inst.exists = false;
    this.anyDeleted = true;
  }

  /** The instances a value before a dot or in `with` stands for. */
  targets(t: number, f: Frame): Instance[] {
    if (t === SELF) return [f.self];
    if (t === OTHER) return [f.other];
    if (t === NOONE) return [];
    if (t === ALL) return this.room.all.filter((i) => i.isActive());
    if (t >= 100000) {
      const i = this.room.byId.get(t);
      return i?.isActive() ? [i] : [];
    }
    return (this.room.byFamily.get(t) ?? []).filter((i) => i.isActive());
  }

  /** The single instance a dot expression reads from: the first one that matches. */
  target(t: number, f: Frame): Instance | undefined {
    if (t === SELF) return f.self;
    if (t === OTHER) return f.other;
    if (t === NOONE) return undefined;
    if (t >= 100000) {
      const i = this.room.byId.get(t);
      return i?.isActive() ? i : undefined;
    }
    const list = t === ALL ? this.room.all : this.room.byFamily.get(t);
    if (list) for (const i of list) if (i.isActive()) return i;
    return undefined;
  }

  describeTarget(t: number): string {
    if (t >= 100000) return `instance ${t}`;
    return this.objects[t]?.name ?? `object ${t}`;
  }

  isFamily(object: number, ancestor: number): boolean {
    for (let o = object; o >= 0; o = this.objects[o]?.parent ?? -1) if (o === ancestor) return true;
    return false;
  }

  // ---- events --------------------------------------------------------------------------------

  private buildHolders(): void {
    this.holders.clear();
    const objects = this.objects;
    const add = (map: Map<number, number[]>, sub: number, ids: number[]) => {
      let list = map.get(sub);
      if (!list) map.set(sub, (list = []));
      for (const id of ids) if (!list.includes(id)) list.push(id);
      return list;
    };
    objects.forEach((o, i) => {
      for (const e of o?.events ?? []) {
        let map = this.holders.get(e.type);
        if (!map) this.holders.set(e.type, (map = new Map()));
        add(map, e.subtype, this.family[i]!);
      }
    });
    // Game Maker 6.x / 7.0 BuildCollisionPairs (GM 6.x 0x4e8eb8, GM 7.0 0x53bf80):
    // Flat list of (obj1, obj2) in ascending (obj1, obj2) order for every pair where obj1
    // (or an ancestor) defines a collision event with obj2 (or an ancestor). Unlike GM 8 /
    // OpenGMK, pairs are neither mirrored nor deduplicated (obj2 >= obj1): if both objects
    // define collision events with each other, both (obj1, obj2) and (obj2, obj1) are listed,
    // and HandleCollisions runs both events for each listed pair.
    const pairs: [number, number][] = [];
    for (let obj1 = 0; obj1 < objects.length; obj1++) {
      if (!objects[obj1]) continue;
      for (let obj2 = 0; obj2 < objects.length; obj2++) {
        if (!objects[obj2]) continue;
        if (this.findEvent(obj1, EV.COLLISION, obj2)) pairs.push([obj1, obj2]);
      }
    }
    this.collisionPairs = pairs;
    for (const map of this.holders.values()) for (const list of map.values()) list.sort((a, b) => a - b);
  }

  /** Finds the event an object answers to, searching its parents. */
  private findEvent(object: number, type: number, sub: number): { ev: PackEvent; owner: number } | null {
    for (let s = sub; ; ) {
      for (let o = object; o >= 0; o = this.objects[o]?.parent ?? -1) {
        const ev = this.events[o]?.get(key(type, s));
        if (ev) return { ev, owner: o };
      }
      // A collision event with an object also answers for that object's descendants.
      if (type !== EV.COLLISION) return null;
      s = this.objects[s]?.parent ?? -1;
      if (s < 0) return null;
    }
  }

  /** Runs an event for one instance, if its object has it. Nothing runs while a room change is pending. */
  runEvent(inst: Instance, type: number, sub: number, other: Instance = inst): void {
    if (this.sceneChange) return;
    const found = this.findEvent(inst.object, type, sub);
    if (found) this.execEvent(found.ev, found.owner, inst, other);
  }

  /** `event_inherited`: runs the parent's version of the event being executed. */
  runInherited(inst: Instance, other: Instance): void {
    const cur = this.eventStack[this.eventStack.length - 1];
    if (!cur) return;
    const parent = this.objects[cur.owner]?.parent ?? -1;
    if (parent < 0) return;
    const found = this.findEvent(parent, cur.type, cur.sub);
    if (found) this.execEvent(found.ev, found.owner, inst, other);
  }

  private formatErrorText(message: string, where: string, actionNum: number | undefined, fatalHeader: boolean): string {
    const header = fatalHeader ? "FATAL ERROR in" : "ERROR in";
    const loc = actionNum !== undefined ? `action number ${actionNum}\nof ${where}` : where;
    return `${header}\n${loc}:\n\n${message}`;
  }

  /**
   * Handles a runtime error from GML execution per Game Maker 6/7 (`0x52cb58` -> `0x541570` -> `0x5413d0`):
   * - `NotImplemented` (runner gaps) always rethrows.
   * - If `alreadyAborted` (`0x589790` / `0x5385ac`) is already set, silently ignores secondary errors.
   * - `GmlError` has already unwound the current code action, script call chain, and any `with`
   *   loop, so nothing remaining in the failing action executes.
   * - Formats with `"ERROR in"` (GM 6/7 passes `abort=false` to `ShowFormattedError` at `0x52cb56`,
   *   then applies `abortOnError` inside `ShowError` at `0x541405`), and sets `error_occurred` and `error_last`.
   * - With `displayErrors=false && abortOnError=false`, skips the failing action and continues
   *   with the next action in the event.
   * - With `errorDialog=true` (browser host):
   *   - If `abortOnError=true`, sets `alreadyAborted`, opens the fatal Abort box when `displayErrors=true`
   *     else requests abort, and unwinds via `FatalAbort` so no subsequent action/instance/event runs;
   *     `settleScene()` then runs Room End and Game End (with secondary errors suppressed).
   *   - If `abortOnError=false` (`displayErrors=true`), opens GM's Abort/Ignore box and continues
   *     to the next action (accepted non-suspending trade-off), then holds the game on the error box.
   * - With `errorDialog=false` (headless tests / status), rethrows so failures remain visible.
   */
  private handleGmlError(e: unknown, where: string, actionNum?: number): "continue" | "stop" {
    if (e instanceof NotImplemented) throw e;
    if (!(e instanceof GmlError)) throw e;
    if (this.alreadyAborted) return "continue";
    const { displayErrors = true, abortOnError = false } = this.pack.settings;
    const formatted = this.formatErrorText(e.message, where, actionNum, false);
    this.errorOccurred = true;
    this.errorLast = formatted;
    if (!displayErrors && !abortOnError) {
      this.ignoredErrorCount++;
      if (this.firstIgnoredError === null) this.firstIgnoredError = formatted;
      return "continue";
    }
    if (this.errorDialog) {
      if (abortOnError) {
        this.alreadyAborted = true;
        if (displayErrors) {
          this.dialogs.openError(formatted, true);
        } else {
          this.input.clearAll();
          this.requestAbort();
        }
        throw new FatalAbort();
      }
      this.dialogs.openError(formatted, false);
      return "continue";
    }
    throw e;
  }

  /**
   * Handles `show_error(text, abort)` per Game Maker 6/7 (`0x564534` -> `0x541570` -> `0x5413d0`):
   * - If `alreadyAborted` is already set, returns immediately (`0x5413f8` / `0x4eda54`).
   * - Formats `text` via `ShowFormattedError(text, abort)` using the active event context
   *   (`"FATAL ERROR in"` iff `abort` arg is true, before `abortOnError` escalation) and sets
   *   `error_occurred = true` and `error_last = formatted`.
   * - Effective fatality is `abort || abortOnError`.
   * - When fatal: sets `alreadyAborted = true`, opens the fatal Abort box if `displayErrors` is on
   *   else calls `requestAbort()`, and unwinds via `FatalAbort` so no subsequent action/instance/event
   *   runs; `settleScene()` then runs Room End and Game End (with secondary errors suppressed).
   * - When non-fatal: opens the Abort/Ignore box if `displayErrors` is on, then returns.
   */
  handleShowError(text: string, abort: boolean): void {
    if (this.alreadyAborted) return;
    const { displayErrors = true, abortOnError = false } = this.pack.settings;
    const cur = this.eventStack[this.eventStack.length - 1];
    const formatted = cur
      ? this.formatErrorText(
          text,
          `${eventName({ type: cur.type, subtype: cur.sub, actions: [] }, this.objects)} Event\nfor object ${this.objects[cur.owner]?.name ?? cur.owner}`,
          1,
          abort,
        )
      : `${abort ? "FATAL ERROR in" : "ERROR in"}:\n\n${text}`;
    const fatal = abort || abortOnError;
    this.errorOccurred = true;
    this.errorLast = formatted;
    if (fatal) {
      this.alreadyAborted = true;
      if (displayErrors) {
        this.dialogs.openError(formatted, true);
      } else {
        this.input.clearAll();
        this.requestAbort();
      }
      throw new FatalAbort();
    }
    if (displayErrors) {
      this.dialogs.openError(formatted, false);
    } else {
      this.input.clearAll();
    }
  }

  private execEvent(ev: PackEvent, owner: number, inst: Instance, other: Instance): void {
    this.eventStack.push({ type: ev.type, sub: ev.subtype, owner });
    const where = `${eventName(ev, this.objects)} Event\nfor object ${this.objects[owner]?.name ?? owner}`;
    try {
      this.runActions(this.compileActions(ev, owner), inst, other, where);
    } finally {
      this.eventStack.pop();
    }
  }

  /** Runs an event for every instance whose object handles it, grouped by object in ascending order. */
  private runObjectEvent(type: number, sub: number): void {
    const objects = this.holders.get(type)?.get(sub);
    if (!objects) return;
    for (const o of objects) {
      const list = this.room.byObject.get(o);
      if (!list) continue;
      for (let i = 0, n = list.length; i < n; i++) {
        const inst = list[i]!;
        if (inst.isActive()) this.runEvent(inst, type, sub);
      }
    }
  }

  /** Runs an Other event for every instance, in draw order. */
  runOtherEvent(sub: number): void {
    for (const inst of [...this.room.all]) if (inst.isActive()) this.runEvent(inst, EV.OTHER, sub);
  }

  private runAlarms(): void {
    const map = this.holders.get(EV.ALARM);
    if (!map) return;
    for (const alarm of [...map.keys()].sort((a, b) => a - b)) {
      for (const o of map.get(alarm) ?? []) {
        const list = this.room.byObject.get(o);
        if (!list) continue;
        for (let i = 0, n = list.length; i < n; i++) {
          const inst = list[i]!;
          const cur = inst.alarm[alarm] ?? -1;
          if (!inst.isActive() || cur < 0) continue;
          inst.alarm[alarm] = cur - 1;
          if (cur - 1 === 0) this.runEvent(inst, EV.ALARM, alarm);
        }
      }
    }
  }

  private runKeyEvents(type: number, keys: Set<number>, also?: Set<number>): void {
    const map = this.holders.get(type);
    if (!map) return;
    for (const sub of [...map.keys()].sort((a, b) => a - b)) {
      if (sub > 1 && (this.input.checkIndirect(keys, sub) || (also !== undefined && this.input.checkIndirect(also, sub)))) {
        this.runObjectEvent(type, sub);
        if (this.sceneChange) return;
      }
    }
    // Subtype 1 is "any key", subtype 0 "no key".
    const any = keys.size > 0 || (also !== undefined && also.size > 0);
    this.runObjectEvent(type, any ? 1 : 0);
  }

  private pointHits(inst: Instance, px: number, py: number): boolean {
    const s = this.maskSprite(inst);
    if (!s) return false;
    updateBbox(inst, s);
    const mask = this.sprites.getMask(inst.mask_index < 0 ? inst.sprite_index : inst.mask_index);
    return pointInInstance(inst, mask, px, py);
  }

  /**
   * Dispatches mouse events in GM 6.x (`0x4e99dc`) / GM 7.0 (`0x53caa4`) order:
   * per-button held (down || pressed: instance then global), no-button,
   * per-button pressed (instance, global any 12, global button 53..55),
   * per-button released (instance, global any 13, global button 56..58),
   * enter/leave, wheel.
   */
  private runMouseEvents(): void {
    const map = this.holders.get(EV.MOUSE);
    if (!map) return;
    const [mx, my] = screenToRoom(this.room, this.input.mouseX, this.input.mouseY);
    const [pmx, pmy] = screenToRoom(this.room, this.input.mousePrevX, this.input.mousePrevY);

    const runAtPoint = (sub: number, test: (inst: Instance) => boolean) => {
      const objects = map.get(sub);
      if (!objects) return;
      for (const o of objects) {
        const list = this.room.byObject.get(o);
        if (!list) continue;
        for (let i = 0, n = list.length; i < n; i++) {
          const inst = list[i]!;
          if (inst.isActive() && test(inst)) {
            this.runEvent(inst, EV.MOUSE, sub);
            if (this.sceneChange) return;
          }
        }
      }
    };
    const overNow = (inst: Instance) => this.pointHits(inst, mx, my);

    let anyHeld = false;
    for (let btn = 1; btn <= 3; btn++) {
      if (this.input.mouseCheckButton(btn) || this.input.mouseCheckButtonPressed(btn)) {
        anyHeld = true;
        runAtPoint(btn - 1, overNow);
        if (this.sceneChange) return;
        this.runObjectEvent(EV.MOUSE, 49 + btn);
        if (this.sceneChange) return;
      }
    }
    if (!anyHeld) {
      runAtPoint(3, overNow);
      if (this.sceneChange) return;
    }

    for (let btn = 1; btn <= 3; btn++) {
      if (this.input.mouseCheckButtonPressed(btn)) {
        runAtPoint(btn + 3, overNow);
        if (this.sceneChange) return;
        this.runObjectEvent(EV.MOUSE, 12);
        if (this.sceneChange) return;
        this.runObjectEvent(EV.MOUSE, 52 + btn);
        if (this.sceneChange) return;
      }
    }

    for (let btn = 1; btn <= 3; btn++) {
      if (this.input.mouseCheckButtonReleased(btn)) {
        runAtPoint(btn + 6, overNow);
        if (this.sceneChange) return;
        this.runObjectEvent(EV.MOUSE, 13);
        if (this.sceneChange) return;
        this.runObjectEvent(EV.MOUSE, 55 + btn);
        if (this.sceneChange) return;
      }
    }

    runAtPoint(10, (inst) => this.pointHits(inst, mx, my) && !this.pointHits(inst, pmx, pmy));
    if (this.sceneChange) return;
    runAtPoint(11, (inst) => !this.pointHits(inst, mx, my) && this.pointHits(inst, pmx, pmy));
    if (this.sceneChange) return;

    if (this.input.wheelUp) this.runObjectEvent(EV.MOUSE, 60);
    if (this.sceneChange) return;
    if (this.input.wheelDown) this.runObjectEvent(EV.MOUSE, 61);
  }

  private maskSprite(inst: Instance): PackSprite | null {
    return this.sprites.get(inst.mask_index < 0 ? inst.sprite_index : inst.mask_index);
  }

  /** Whether the instance currently has a collision mask sprite. */
  hasMaskSprite(inst: Instance): boolean {
    return this.maskSprite(inst) !== null;
  }

  /** Brings an instance's `bbox_*` values up to date. */
  refreshBbox(inst: Instance): void {
    updateBbox(inst, this.maskSprite(inst));
  }

  private runBoundEvents(): void {
    const map = this.holders.get(EV.OTHER);
    if (!map) return;
    const { width, height } = this.room;
    for (const sub of [EV_OTHER.OUTSIDE_ROOM, EV_OTHER.BOUNDARY]) {
      for (const o of map.get(sub) ?? []) {
        const list = this.room.byObject.get(o);
        if (!list) continue;
        for (let i = 0, n = list.length; i < n; i++) {
          const inst = list[i]!;
          if (!inst.isActive()) continue;
          let hit: boolean;
          if (this.maskSprite(inst)) {
            this.refreshBbox(inst);
            hit =
              sub === EV_OTHER.OUTSIDE_ROOM
                ? inst.bboxRight < 0 || inst.bboxBottom < 0 || inst.bboxLeft > width || inst.bboxTop > height
                : inst.bboxLeft < 0 || inst.bboxTop < 0 || inst.bboxRight > width || inst.bboxBottom > height;
          } else {
            // GM 7.0 (0x53d0e5, 0x53d211): spriteless instances compare raw double x/y.
            hit = inst.x < 0 || inst.y < 0 || inst.x > width || inst.y > height;
          }
          if (hit) this.runEvent(inst, EV.OTHER, sub);
        }
      }
    }
    if (!this.room.viewsEnabled) return;
    for (const [base, outside] of [
      [40, true],
      [50, false],
    ] as const) {
      for (let v = 0; v < 8; v++) {
        const view = this.room.views[v];
        if (!view?.visible) continue;
        const sub = base + v;
        const objects = map.get(sub);
        if (!objects) continue;
        const left = view.x;
        const top = view.y;
        const right = view.x + view.w;
        const bottom = view.y + view.h;
        for (const o of objects) {
          const list = this.room.byObject.get(o);
          if (!list) continue;
          for (let i = 0, n = list.length; i < n; i++) {
            const inst = list[i]!;
            if (!inst.isActive()) continue;
            let hit: boolean;
            if (this.maskSprite(inst)) {
              this.refreshBbox(inst);
              hit = outside
                ? inst.bboxRight < left || inst.bboxBottom < top || inst.bboxLeft > right || inst.bboxTop > bottom
                : inst.bboxLeft < left || inst.bboxTop < top || inst.bboxRight > right || inst.bboxBottom > bottom;
            } else {
              hit = inst.x < left || inst.y < top || inst.x > right || inst.y > bottom;
            }
            if (hit) this.runEvent(inst, EV.OTHER, sub);
          }
        }
      }
    }
  }

  private maskOf(inst: Instance): Mask | null {
    const s = this.maskSprite(inst);
    updateBbox(inst, s);
    return s ? this.sprites.getMask(inst.mask_index < 0 ? inst.sprite_index : inst.mask_index) : null;
  }

  /** Whether two instances overlap right now. */
  overlaps(a: Instance, b: Instance): boolean {
    const ma = this.maskOf(a);
    const mb = this.maskOf(b);
    return collide(a, ma, b, mb);
  }

  collidePoint(inst: Instance, x: number, y: number, precise: boolean): boolean {
    return collidePoint(inst, this.maskOf(inst), x, y, precise);
  }

  collideRectangle(inst: Instance, x1: number, y1: number, x2: number, y2: number, precise: boolean): boolean {
    return collideRectangle(inst, this.maskOf(inst), x1, y1, x2, y2, precise);
  }

  collideEllipse(inst: Instance, x1: number, y1: number, x2: number, y2: number, precise: boolean): boolean {
    return collideEllipse(inst, this.maskOf(inst), x1, y1, x2, y2, precise);
  }

  collideLine(inst: Instance, x1: number, y1: number, x2: number, y2: number, precise: boolean): boolean {
    return collideLine(inst, this.maskOf(inst), x1, y1, x2, y2, precise);
  }

  /** First active solid instance overlapping `inst`, in draw order. */
  checkCollisionSolid(inst: Instance): Instance | undefined {
    for (const target of this.room.all) {
      if (target.isActive() && target.solid && this.overlaps(inst, target)) return target;
    }
    return undefined;
  }

  /** First active instance (other than `inst`) overlapping `inst`, in draw order. */
  checkCollisionAny(inst: Instance): Instance | undefined {
    for (const target of this.room.all) {
      if (target !== inst && target.isActive() && this.overlaps(inst, target)) return target;
    }
    return undefined;
  }

  /** Finds the first active instance matching `obj` (ALL, object index, or instance ID) for which `pred` holds. */
  findInstanceWith(obj: number, pred: (inst: Instance) => boolean): Instance | undefined {
    if (obj === ALL) {
      for (const inst of this.room.all) if (inst.isActive() && pred(inst)) return inst;
      return undefined;
    }
    if (obj < 0) return undefined;
    if (obj < 100000) {
      const list = this.room.byFamily.get(obj);
      if (list) for (const inst of list) if (inst.isActive() && pred(inst)) return inst;
      return undefined;
    }
    const inst = this.room.byId.get(obj);
    return inst && inst.isActive() && pred(inst) ? inst : undefined;
  }

  /**
   * Game Maker 6.x / 7.0 HandleCollisions (GM 6.x 0x4e9164, GM 7.0 0x53c22c):
   * Outer loop over `collisionPairs` `(obj1, obj2)` in ascending `(obj1, obj2)` order; middle loop
   * captures `ExactCount(obj1)` once per pair and fetches `ExactGet(obj1, i)` each iteration; inner
   * loop captures `ExactCount(obj2)` once per live `inst1` and fetches `ExactGet(obj2, j)` each
   * iteration. Runs both sides' collision events together for each overlap, then on solid retry
   * advances paths (`AdaptPath` 0x4ada80) before adding `hspeed`/`vspeed` and re-checks overlap.
   */
  private runCollisions(): void {
    for (const [obj1, obj2] of this.collisionPairs) {
      const n = this.room.byObject.get(obj1)?.length ?? 0;
      for (let i = 0; i < n; i++) {
        const inst1 = this.room.byObject.get(obj1)?.[i];
        if (!inst1 || !inst1.isActive()) continue;
        const m = this.room.byObject.get(obj2)?.length ?? 0;
        for (let j = 0; j < m; j++) {
          const inst2 = this.room.byObject.get(obj2)?.[j];
          if (!inst2 || !inst2.isActive() || !this.overlaps(inst1, inst2)) continue;
          if (inst1.solid || inst2.solid) {
            for (const k of [inst1, inst2]) {
              k.x = k.xprevious;
              k.y = k.yprevious;
              k.bboxStale = true;
              k.path_position = k.path_positionprevious;
            }
          }
          this.runEvent(inst1, EV.COLLISION, inst2.object, inst2);
          this.runEvent(inst2, EV.COLLISION, inst1.object, inst1);
          if (inst1.solid || inst2.solid) {
            this.paths.advance(inst1);
            this.paths.advance(inst2);
            for (const k of [inst1, inst2]) {
              if (k.hspeed !== 0 || k.vspeed !== 0) {
                k.x += k.hspeed;
                k.y += k.vspeed;
                k.bboxStale = true;
              }
            }
            if (inst1.isActive() && inst2.isActive() && this.overlaps(inst1, inst2)) {
              for (const k of [inst1, inst2]) {
                k.x = k.xprevious;
                k.y = k.yprevious;
                k.bboxStale = true;
                k.path_position = k.path_positionprevious;
              }
            }
          }
          if (!inst1.isActive()) break;
        }
      }
    }
  }

  // ---- actions -------------------------------------------------------------------------------

  compileActionList(actions: PackAction[], where: string): CompiledAction[] {
    return actions.map((a) => {
      const src =
        a.kind === 7
          ? a.args[0]!
          : a.kind === 6
            ? `${a.args[0]} ${a.relative ? "+=" : "="} ${a.args[1]}`
            : a.execType === 2
              ? a.code
              : null;
      return { a, code: src === null ? null : this.interp.compile(src, where) };
    });
  }

  runActionList(list: CompiledAction[], self: Instance, where = "action list"): void {
    this.runActions(list, self, self, where);
  }

  private compileActions(ev: PackEvent, owner: number): CompiledAction[] {
    let list = this.compiled.get(ev);
    if (!list) {
      const where = `${this.objects[owner]?.name ?? owner}, ${eventName(ev, this.objects)} event`;
      list = this.compileActionList(ev.actions, where);
      this.compiled.set(ev, list);
    }
    return list;
  }

  /**
   * Runs an event's action list per Game Maker 6/7 (`RunAction` GM 7.0 `0x4b3498` / GM 6.x `0x4a7f90`).
   * Almost every action in these games is a single code action; the rest are drag-and-drop actions,
   * whose questions, blocks, `else`, `repeat` and `exit` are handled here. Stops immediately once a
   * room change, restart, load or end (`sceneChange`) is pending.
   */
  private runActions(list: CompiledAction[], self: Instance, other: Instance, where: string): void {
    let i = 0;
    const n = list.length;
    const frame = (): Frame => ({ self, other, ctx: { locals: Object.create(null), args: [], ret: 0 } });
    /** Skips one statement (`SkipAction`, GM 7.0 `0x4b2fb0` / GM 6.x `0x4a7ac0`). */
    const skip = (): void => {
      const { a } = list[i++] ?? {};
      if (!a) return;
      if (a.kind === 1) {
        while (i < n && list[i]!.a.kind !== 2) skip();
        if (i < n) i++;
      } else if (a.kind === 5 || a.question) {
        skip();
      }
    };
    /** Runs one statement. Returns true if the event should stop (Exit, pending sceneChange, or fatal error). */
    const runOne = (): boolean => {
      if (this.sceneChange) return true;
      const actionNum = i + 1;
      const item = list[i++];
      if (!item) return false;
      const { a } = item;
      switch (a.kind) {
        case 1:
          while (i < n && list[i]!.a.kind !== 2) if (runOne() || this.sceneChange) return true;
          if (i < n) i++;
          return !!this.sceneChange;
        case 2:
          return false;
        case 3:
          // An `else` reached outside a governing question does nothing (execType === 0 in GM 6/7).
          return false;
        case 4:
          return true;
        case 5: {
          let count: number;
          try {
            count = gmRound(Number(this.interp.eval(this.interp.compileExpr(a.args[0] ?? "0"), frame())));
          } catch (e) {
            if (this.handleGmlError(e, where, actionNum) === "stop") return true;
            skip();
            return !!this.sceneChange;
          }
          if (this.sceneChange) return true;
          const start = i;
          if (count <= 0) skip();
          for (let k = 0; k < count; k++) {
            i = start;
            if (runOne() || this.sceneChange) return true;
          }
          return !!this.sceneChange;
        }
      }
      let cond: boolean;
      try {
        cond = this.runAction(item, self, other);
      } catch (e) {
        // GM 6/7 catches per action: the rest of the failing action is aborted, and after Ignore
        // (or with displayErrors=false) the event continues with the next action.
        if (this.handleGmlError(e, where, actionNum) === "stop") return true;
        if (a.question) {
          skip();
          if (list[i]?.a.kind === 3) {
            i++;
            skip();
          }
        }
        return !!this.sceneChange;
      }
      if (this.sceneChange) return true;
      if (!a.question) return false;
      if (cond) {
        if (runOne() || this.sceneChange) return true;
        if (list[i]?.a.kind === 3) {
          i++;
          skip();
        }
      } else {
        skip();
        if (list[i]?.a.kind === 3) {
          i++;
          if (runOne() || this.sceneChange) return true;
        }
      }
      return !!this.sceneChange;
    };
    while (i < n) if (runOne()) return;
  }

  /**
   * Executes one Normal (`0`), Variable (`6`), or Code (`7`) action against its `appliesTo` target(s)
   * per GM 6/7 (`ExecNormal` `0x4b301c` / `0x4a7b2c`, `ExecQuestion` `0x4b316c` / `0x4a7c7c`):
   * - `-1` (`self`): runs on `(self, other)`
   * - `-2` (`other`): runs on `(other, self)` (swapped)
   * - `>= 0` (object index): snapshots `byFamily[obj]`, skips destroyed instances, runs each with
   *   `(inst, original_other)`, stops on pending `sceneChange`, and for questions short-circuit ANDs
   *   per-instance results after applying `not` (vacuously true when 0 active instances match).
   */
  private runAction(item: CompiledAction, self: Instance, other: Instance): boolean {
    const { a, code } = item;
    const isCodeOrVar = a.kind === 6 || a.kind === 7;
    if (!isCodeOrVar && a.execType === 0) return false;

    const execOne = (inst: Instance, o: Instance): boolean => {
      const f: Frame = { self: inst, other: o, ctx: { locals: Object.create(null), args: [], ret: 0 } };
      const args = isCodeOrVar
        ? []
        : a.args.slice(0, a.argKinds.length).map((raw, k): Value => {
            const kind = a.argKinds[k]!;
            if (kind === 1 || (kind === 2 && !/^\s*['"]/.test(raw))) return raw;
            if (kind === 0 || kind === 2) return this.interp.eval(this.interp.compileExpr(raw), f);
            return Number(raw);
          });
      const prevRelative = this.actionRelative;
      this.actionRelative = a.relative;
      let result: Value = 0;
      try {
        if (isCodeOrVar || a.execType === 2) {
          result = this.interp.run(code!, inst, o, args);
        } else {
          const fn = this.functions[a.function];
          if (!fn) throw new NotImplemented(`the drag-and-drop action ${a.function}`);
          result = fn(this, f, args) ?? 0;
        }
      } finally {
        this.actionRelative = prevRelative;
      }
      return a.question ? truthy(result) !== a.not : false;
    };

    if (a.appliesTo === SELF) return execOne(self, other);
    if (a.appliesTo === OTHER) return execOne(other, self);
    if (a.appliesTo < 0) return a.question;

    const list = this.room.byFamily.get(a.appliesTo);
    if (!list || list.length === 0) return a.question;
    const snapshot = list.slice();
    let allTrue = true;
    for (const inst of snapshot) {
      if (!inst.isActive()) continue;
      const ok = execOne(inst, other);
      if (a.question && !ok) {
        allTrue = false;
        break;
      }
      if (this.sceneChange) break;
    }
    return a.question ? allTrue : false;
  }

  /** Calls a script by index with the caller's `self` and `other`. */
  callScript(index: number, f: Frame, args: Value[]): Value {
    let code = this.scripts[index];
    if (!code) {
      const s = this.pack.scripts[index];
      if (!s) throw new GmlError(`Script ${index} does not exist`);
      code = this.scripts[index] = this.interp.compile(s.code, `script ${s.name}`);
    }
    return this.interp.run(code, f.self, f.other, args);
  }

  private dummyFrame(): Frame {
    const dummy = new Instance(0, -1, DUMMY_OBJECT, 0, 0);
    return { self: dummy, other: dummy, ctx: { locals: Object.create(null), args: [], ret: 0 } };
  }

  // ---- drawing -------------------------------------------------------------------------------

  /** The size of the game window in game pixels: the room, or the extent of the visible view ports. */
  windowSize(): [number, number] {
    const r = this.room;
    if (!r.viewsEnabled) return [r.width, r.height];
    let w = 0;
    let h = 0;
    for (const v of r.views) {
      if (!v.visible) continue;
      w = Math.max(w, v.portX + v.portW);
      h = Math.max(h, v.portY + v.portH);
    }
    return w > 0 && h > 0 ? [w, h] : [r.width, r.height];
  }

  /** Draws the room into the backbuffer. Draw events run here because game code in them has side effects. */
  drawRoom(): void {
    const r = this.room;
    if (r.viewsEnabled) this.rooms.updateViews();
    const [w, h] = this.windowSize();
    this.gfx.frameBegin(w, h);
    // A stable sort keeps creation order among instances and tiles of equal depth.
    r.all.sort((a, b) => b.depth - a.depth);
    r.tiles.sort((a, b) => b.depth - a.depth);
    if (r.viewsEnabled) {
      this.gfx.setView(0, 0, w, h, 0, 0, w, h, 0);
      this.gfx.clear(this.window.color, 1);
      for (let i = 0; i < r.views.length; i++) {
        const v = r.views[i]!;
        if (!v.visible) continue;
        this.rooms.viewCurrent = i;
        this.drawView(v.x, v.y, v.w, v.h, v.portX, v.portY, v.portW, v.portH, v.angle);
      }
      this.rooms.viewCurrent = 0;
    } else {
      this.rooms.viewCurrent = 0;
      this.drawView(0, 0, r.width, r.height, 0, 0, r.width, r.height, 0);
    }
    this.gfx.setView(0, 0, w, h, 0, 0, w, h, 0);
  }

  private drawView(x: number, y: number, w: number, h: number, px: number, py: number, pw: number, ph: number, angle: number): void {
    this.gfx.setView(x, y, w, h, px, py, pw, ph, angle);
    if (this.room.showColor) this.gfx.clear(this.room.bgColor, 1);
    else this.gfx.d3dClearDepth();
    if (this.d3d.active) this.d3d.setDepth(12000);
    this.rooms.drawRoomBackgrounds(false, x, y, w, h, angle);
    const custom = this.holders.get(EV.DRAW)?.get(0);
    // GM 6.x (0x4b4fce) and GM 7.0 (0x4c057c): iterate live room.all so instances created
    // during a Draw event (appended to room.all) are drawn in the same view pass.
    const insts = this.room.all;
    const tiles = [...this.room.tiles];
    let ii = 0;
    let ti = 0;
    while (ii < insts.length || ti < tiles.length) {
      if (ti < tiles.length && (ii >= insts.length || tiles[ti]!.depth > insts[ii]!.depth)) {
        const tile = tiles[ti++]!;
        if (this.room.tilesById.has(tile.id)) {
          if (this.d3d.active) this.d3d.setDepth(tile.depth);
          this.rooms.drawTile(tile);
        }
      } else {
        const inst = insts[ii++]!;
        if (!inst.isActive() || !inst.visible) continue;
        if (this.d3d.active) this.d3d.setDepth(inst.depth);
        if (custom?.includes(inst.object)) {
          this.runEvent(inst, EV.DRAW, 0);
        } else {
          this.draw.sprite(inst.sprite_index, inst.image_index, inst.x, inst.y, inst.image_xscale, inst.image_yscale, inst.image_angle, inst.image_blend, inst.image_alpha);
        }
      }
    }
    if (this.d3d.active) this.d3d.setDepth(-12000);
    this.rooms.drawRoomBackgrounds(true, x, y, w, h, angle);
    if (this.window.cursorSprite >= 0 && this.sprites.get(this.window.cursorSprite)) {
      if (this.d3d.active) this.d3d.setDepth(-13000);
      const [mx, my] = this.mouseRoomPos();
      this.draw.sprite(this.window.cursorSprite, this.window.cursorSpriteFrame, mx, my, 1, 1, 0, 0xffffff, 1);
    }
  }

  // ---- dynamic objects and instances ---------------------------------------------------------

  rebuildObjects(): void {
    this.family.length = 0;
    for (let i = 0; i < this.objects.length; i++) this.family.push([]);
    this.objects.forEach((o, i) => {
      for (let p = o ? i : -1; p >= 0; p = this.objects[p]?.parent ?? -1) this.family[p]!.push(i);
    });
    this.buildHolders();
  }

  addObject(): number {
    const id = this.objects.length;
    this.objects.push({
      name: `__newobject${id}`,
      sprite: -1,
      mask: -1,
      parent: -1,
      depth: 0,
      solid: false,
      visible: true,
      persistent: false,
      events: [],
    });
    this.events.push(new Map());
    this.family.push([id]);
    return id;
  }

  deleteObject(id: number): void {
    if (id < 0 || id >= this.objects.length || !this.objects[id]) return;
    this.objects[id] = null;
    this.events[id] = new Map();
    this.rebuildObjects();
  }

  addObjectEvent(id: number, type: number, sub: number, code: string): void {
    const obj = this.objects[id];
    if (!obj) return;
    const action: PackAction = {
      libId: 1, id: 603, kind: 7, execType: 2, question: false, not: false, relative: false, appliesTo: -1,
      function: "", code: "", args: [code], argKinds: [1],
    };
    const k = key(type, sub);
    let ev = this.events[id]?.get(k);
    if (ev) {
      ev.actions.push(action);
      this.compiled.delete(ev);
    } else {
      ev = { type, subtype: sub, actions: [action] };
      obj.events.push(ev);
      this.events[id]!.set(k, ev);
      this.buildHolders();
    }
  }

  clearObjectEvent(id: number, type: number, sub: number): void {
    const obj = this.objects[id];
    if (!obj) return;
    const k = key(type, sub);
    const ev = this.events[id]?.get(k);
    if (!ev) return;
    this.events[id]!.delete(k);
    this.compiled.delete(ev);
    const at = obj.events.indexOf(ev);
    if (at >= 0) obj.events.splice(at, 1);
    this.buildHolders();
  }

  runEventOfObject(inst: Instance, obj: number, type: number, sub: number, other: Instance = inst): void {
    if (this.sceneChange) return;
    const found = this.findEvent(obj, type, sub);
    if (found) this.execEvent(found.ev, found.owner, inst, other);
  }

  private cloneInstance(src: Instance, id: number, object: number, def: PackObject): Instance {
    const copy = new Instance(id, object, def, src.x, src.y);
    copy.xprevious = src.xprevious;
    copy.yprevious = src.yprevious;
    copy.xstart = src.xstart;
    copy.ystart = src.ystart;
    copy.hspeed = src.hspeed;
    copy.vspeed = src.vspeed;
    copy.speed = src.speed;
    copy.direction = src.direction;
    copy.friction = src.friction;
    copy.gravity = src.gravity;
    copy.gravity_direction = src.gravity_direction;
    copy.sprite_index = src.sprite_index;
    copy.mask_index = src.mask_index;
    copy.image_index = src.image_index;
    copy.image_speed = src.image_speed;
    copy.image_xscale = src.image_xscale;
    copy.image_yscale = src.image_yscale;
    copy.image_angle = src.image_angle;
    copy.image_alpha = src.image_alpha;
    copy.image_blend = src.image_blend;
    copy.depth = src.depth;
    copy.solid = src.solid;
    copy.visible = src.visible;
    copy.persistent = src.persistent;
    copy.alarm = [...src.alarm];
    copy.path_index = src.path_index;
    copy.path_position = src.path_position;
    copy.path_positionprevious = src.path_positionprevious;
    copy.path_speed = src.path_speed;
    copy.path_scale = src.path_scale;
    copy.path_orientation = src.path_orientation;
    copy.path_endaction = src.path_endaction;
    copy.path_xstart = src.path_xstart;
    copy.path_ystart = src.path_ystart;
    copy.timeline_index = src.timeline_index;
    copy.timeline_position = src.timeline_position;
    copy.timeline_speed = src.timeline_speed;
    copy.exists = src.exists;
    copy.active = src.active;
    for (const [k, v] of Object.entries(src.vars)) copy.vars[k] = typeof v === "object" ? [...v] : v;
    return copy;
  }

  copyInstance(src: Instance, perf: boolean): Instance {
    const def = this.objects[src.object] ?? DUMMY_OBJECT;
    const copy = this.cloneInstance(src, this.nextId++, src.object, def);
    this.insert(copy);
    if (perf) this.runEvent(copy, EV.CREATE, 0);
    return copy;
  }

  /**
   * `instance_change` (GM 7.0 0x4d86dc, GM 6.x 0x4cd004):
   * Runs Destroy on the old instance (if `perf`), clones it into a new `Instance` with the same
   * `id` (still advancing `nextId` as `TRoom.AddInstance` does) and the new object's defaults,
   * appends the replacement to `room.all`/`byObject`/`byFamily`, marks the old instance destroyed
   * in place without splicing it out of active lists, and runs Create on the replacement (if `perf`).
   */
  changeInstance(inst: Instance, object: number, perf: boolean): void {
    const def = this.objects[object];
    if (!def) throw new GmlError(`Changing instance to non-existing object: ${object}`);
    if (perf) this.runEvent(inst, EV.DESTROY, 0);
    // TRoom.AddInstance increments nextId before TInstance.Assign copies old inst.id over it.
    this.nextId++;
    const next = this.cloneInstance(inst, inst.id, object, def);
    next.object = object;
    next.sprite_index = def.sprite;
    next.mask_index = def.mask;
    next.depth = def.depth;
    next.solid = def.solid;
    next.visible = def.visible;
    next.persistent = def.persistent;
    next.bboxStale = true;
    const frames = this.sprites.get(next.sprite_index)?.frames.length ?? 0;
    if (frames <= Math.floor(next.image_index)) next.image_index = 0;
    this.insert(next);
    inst.exists = false;
    this.anyDeleted = true;
    if (perf) this.runEvent(next, EV.CREATE, 0);
  }
}

/** Internal unwind sentinel for fatal errors (`abortOnError=true` or `show_error(..., true)`). */
class FatalAbort extends Error {
  constructor() {
    super("Fatal GML error");
  }
}

const DUMMY_OBJECT: PackObject = { name: "", sprite: -1, mask: -1, parent: -1, depth: 0, solid: false, visible: false, persistent: false, events: [] };

function push<K, V>(map: Map<K, V[]>, k: K, v: V): void {
  const list = map.get(k);
  if (list) list.push(v);
  else map.set(k, [v]);
}

const EVENT_NAMES = ["Create", "Destroy", "Alarm", "Step", "Collision", "Keyboard", "Mouse", "Other", "Draw", "Key Press", "Key Release"];

function eventName(ev: PackEvent, objects: (PackObject | null)[]): string {
  const base = EVENT_NAMES[ev.type] ?? `type ${ev.type}`;
  if (ev.type === EV.COLLISION) return `${base} with ${objects[ev.subtype]?.name ?? ev.subtype}`;
  return ev.type === EV.CREATE || ev.type === EV.DESTROY || ev.type === EV.DRAW ? base : `${base} ${ev.subtype}`;
}
