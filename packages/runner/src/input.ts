import type { Mask } from "./collision.ts";
import type { Instance } from "./instance.ts";
import type { PackView } from "./pack.ts";
import { gmRound } from "./values.ts";

const DEG = Math.PI / 180;
const MAX_KEYBOARD_STRING = 1024;

// Windows virtual key codes for modifiers and direct-only keys.
const VK_SHIFT = 16;
const VK_CONTROL = 17;
const VK_ALT = 18;
const VK_LSHIFT = 160;
const VK_RSHIFT = 161;
const VK_LCONTROL = 162;
const VK_RCONTROL = 163;
const VK_LALT = 164;
const VK_RALT = 165;

const DIRECT_ONLY = new Set([VK_LSHIFT, VK_RSHIFT, VK_LCONTROL, VK_RCONTROL, VK_LALT, VK_RALT]);

/** Maps left/right modifier codes to their generic Windows VK code for `keyboard_key` / `keyboard_lastkey`. */
function genericVk(vk: number): number {
  if (vk === VK_LSHIFT || vk === VK_RSHIFT) return VK_SHIFT;
  if (vk === VK_LCONTROL || vk === VK_RCONTROL) return VK_CONTROL;
  if (vk === VK_LALT || vk === VK_RALT) return VK_ALT;
  return vk;
}

function modifierVariants(vk: number): readonly number[] {
  if (vk === VK_SHIFT) return [VK_SHIFT, VK_LSHIFT, VK_RSHIFT];
  if (vk === VK_CONTROL) return [VK_CONTROL, VK_LCONTROL, VK_RCONTROL];
  if (vk === VK_ALT) return [VK_ALT, VK_LALT, VK_RALT];
  return [vk];
}

/**
 * Keyboard and mouse state for a running Game Maker 6/7 game, following OpenGMK's `input.rs`
 * and GM 6/7 semantics.
 */
export class InputState {
  readonly keysDown = new Set<number>();
  readonly keysPressed = new Set<number>();
  readonly keysReleased = new Set<number>();
  readonly keyMap = new Map<number, number>();
  keyboardKey = 0;
  keyboardLastKey = 0;
  keyboardLastChar = "";
  keyboardString = "";
  numlock = false;

  readonly mouseButtonsDown = new Set<number>();
  readonly mouseButtonsPressed = new Set<number>();
  readonly mouseButtonsReleased = new Set<number>();
  mouseButton = 0;
  mouseLastButton = 0;
  /** Mouse position in game window pixels. */
  mouseX = 0;
  mouseY = 0;
  /** Mouse position in game window pixels from the previous step (for mouse enter/leave). */
  mousePrevX = 0;
  mousePrevY = 0;
  wheelUp = false;
  wheelDown = false;

  // ---- keyboard input --------------------------------------------------------------------------

  private remap(vk: number): number {
    return this.keyMap.get(vk) ?? vk;
  }

  keyDown(rawVk: number, char?: string): void {
    const vk = this.remap(rawVk);
    const gen = genericVk(vk);
    if (!this.keysDown.has(vk)) this.keysPressed.add(vk);
    this.keysDown.add(vk);
    this.keyboardKey = this.keyboardLastKey = gen;
    this.applyKeyTyping(vk, char);
  }

  /**
   * Handles repeated character typing (from OS key repeat) without re-triggering `keysPressed`.
   * Backspace deletes the last character from `keyboard_string`.
   */
  keyType(rawVk: number, char?: string): void {
    this.applyKeyTyping(this.remap(rawVk), char);
  }

  private applyKeyTyping(vk: number, char?: string): void {
    if (vk === 8) {
      // Backspace removes the last character of keyboard_string.
      if (this.keyboardString.length > 0) {
        this.keyboardString = this.keyboardString.slice(0, -1);
      }
      return;
    }
    let ch = char;
    if (ch === undefined) {
      if (vk === 32) {
        ch = " ";
      } else if (vk >= 48 && vk <= 57) {
        ch = String.fromCharCode(vk);
      } else if (vk >= 65 && vk <= 90) {
        const shift = this.hasKey(this.keysDown, VK_SHIFT);
        ch = String.fromCharCode(shift ? vk : vk + 32);
      }
    }
    if (ch && ch.length === 1 && ch.charCodeAt(0) >= 32) {
      this.keyboardLastChar = ch;
      this.keyboardString += ch;
      if (this.keyboardString.length > MAX_KEYBOARD_STRING) {
        this.keyboardString = this.keyboardString.slice(-MAX_KEYBOARD_STRING);
      }
    }
  }

  keyUp(rawVk: number): void {
    const vk = this.remap(rawVk);
    const gen = genericVk(vk);
    if (this.keysDown.delete(vk)) this.keysReleased.add(vk);
    if (this.keyboardKey === gen && !this.hasKey(this.keysDown, gen)) {
      this.keyboardKey = 0;
    }
  }

  /** Checks a key set, resolving generic Shift/Control/Alt against their left/right variants. */
  hasKey(set: Set<number>, vk: number): boolean {
    if (vk === VK_SHIFT) return set.has(VK_SHIFT) || set.has(VK_LSHIFT) || set.has(VK_RSHIFT);
    if (vk === VK_CONTROL) return set.has(VK_CONTROL) || set.has(VK_LCONTROL) || set.has(VK_RCONTROL);
    if (vk === VK_ALT) return set.has(VK_ALT) || set.has(VK_LALT) || set.has(VK_RALT);
    return set.has(vk);
  }

  /** Indirect keyboard check (used by `keyboard_check*` and keyboard events). */
  checkIndirect(set: Set<number>, vk: number): boolean {
    if (vk === 1) return set.size > 0; // vk_anykey
    if (vk === 0) return set.size === 0; // vk_nokey
    if (DIRECT_ONLY.has(vk)) return false;
    return this.hasKey(set, vk);
  }

  keyboardCheck(vk: number): boolean {
    return this.checkIndirect(this.keysDown, vk);
  }

  keyboardCheckPressed(vk: number): boolean {
    return this.checkIndirect(this.keysPressed, vk);
  }

  keyboardCheckReleased(vk: number): boolean {
    return this.checkIndirect(this.keysReleased, vk);
  }

  /** Direct keyboard check: supports left/right modifiers and Windows mouse button VKs (1, 2, 4). */
  keyboardCheckDirect(vk: number): boolean {
    if (vk === 1) return this.mouseButtonsDown.has(1);
    if (vk === 2) return this.mouseButtonsDown.has(2);
    if (vk === 4) return this.mouseButtonsDown.has(3);
    return this.hasKey(this.keysDown, vk);
  }

  keyboardClear(vk: number): void {
    const gen = genericVk(vk);
    for (const code of modifierVariants(vk)) {
      this.keysDown.delete(code);
      this.keysPressed.delete(code);
      this.keysReleased.delete(code);
    }
    if (this.keyboardKey === gen) this.keyboardKey = 0;
  }

  keyboardClearAll(): void {
    this.keysDown.clear();
    this.keysPressed.clear();
    this.keysReleased.clear();
    this.keyboardKey = 0;
    this.keyboardLastKey = 0;
    this.keyboardLastChar = "";
    this.keyboardString = "";
  }

  // ---- mouse input -----------------------------------------------------------------------------

  mouseMove(x: number, y: number): void {
    this.mouseX = gmRound(x);
    this.mouseY = gmRound(y);
  }

  mouseMoveDelta(dx: number, dy: number): void {
    this.mouseX = gmRound(this.mouseX + dx);
    this.mouseY = gmRound(this.mouseY + dy);
  }

  /** Press a Game Maker mouse button: `mb_left` (1), `mb_right` (2), `mb_middle` (3). */
  mouseDown(button: number): void {
    if (button < 1 || button > 3) return;
    if (!this.mouseButtonsDown.has(button)) this.mouseButtonsPressed.add(button);
    this.mouseButtonsDown.add(button);
    this.mouseButton = this.mouseLastButton = button;
  }

  mouseUp(button: number): void {
    if (button < 1 || button > 3) return;
    if (this.mouseButtonsDown.delete(button)) this.mouseButtonsReleased.add(button);
    if (this.mouseButton === button) this.mouseButton = 0;
  }

  mouseWheelUp(): void {
    this.wheelUp = true;
  }

  mouseWheelDown(): void {
    this.wheelDown = true;
  }

  private checkMouse(set: Set<number>, mb: number): boolean {
    if (mb === -1) return set.size > 0; // mb_any
    if (mb === 0) return set.size === 0; // mb_none
    return set.has(mb);
  }

  mouseCheckButton(mb: number): boolean {
    return this.checkMouse(this.mouseButtonsDown, mb);
  }

  mouseCheckButtonPressed(mb: number): boolean {
    return this.checkMouse(this.mouseButtonsPressed, mb);
  }

  mouseCheckButtonReleased(mb: number): boolean {
    return this.checkMouse(this.mouseButtonsReleased, mb);
  }

  mouseClear(mb: number): void {
    if (mb === -1) {
      this.mouseButtonsDown.clear();
      this.mouseButtonsPressed.clear();
      this.mouseButtonsReleased.clear();
      this.mouseButton = 0;
      return;
    }
    if (mb < 1 || mb > 3) return;
    this.mouseButtonsDown.delete(mb);
    this.mouseButtonsPressed.delete(mb);
    this.mouseButtonsReleased.delete(mb);
    if (this.mouseButton === mb) this.mouseButton = 0;
  }

  mouseClearAll(): void {
    this.mouseButtonsDown.clear();
    this.mouseButtonsPressed.clear();
    this.mouseButtonsReleased.clear();
    this.mouseButton = 0;
    this.mouseLastButton = 0;
    this.wheelUp = false;
    this.wheelDown = false;
  }

  // ---- lifecycle -------------------------------------------------------------------------------

  /** Releases every held key and mouse button (e.g. when the browser window loses focus). */
  clearInput(): void {
    for (const vk of [...this.keysDown]) this.keyUp(vk);
    for (const mb of [...this.mouseButtonsDown]) this.mouseUp(mb);
  }

  /** `io_clear`: clears all keyboard and mouse state. */
  clearAll(): void {
    this.keyboardClearAll();
    this.mouseClearAll();
  }

  /** Clears per-step press/release/wheel flags and advances previous mouse position. */
  endStep(): void {
    this.keysPressed.clear();
    this.keysReleased.clear();
    this.mouseButtonsPressed.clear();
    this.mouseButtonsReleased.clear();
    this.wheelUp = false;
    this.wheelDown = false;
    this.mousePrevX = this.mouseX;
    this.mousePrevY = this.mouseY;
  }
}

// ---- view coordinate transforms and point hit-testing ------------------------------------------

type ViewWithAngle = PackView & { angle?: number };

/** Transforms a window pixel `(wx, wy)` through a view into room coordinates (OpenGMK `View::transform_point`). */
export function transformViewPoint(v: ViewWithAngle, wx: number, wy: number): [number, number] {
  if (v.portW <= 0 || v.portH <= 0) return [wx, wy];
  let rx = v.x + (v.w * (wx - v.portX)) / v.portW;
  let ry = v.y + (v.h * (wy - v.portY)) / v.portH;
  const angle = v.angle ?? 0;
  if (angle !== 0) {
    const rad = angle * DEG;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    const cx = v.x + v.w / 2;
    const cy = v.y + v.h / 2;
    const dx = rx - cx;
    const dy = ry - cy;
    rx = cx + dx * cos - dy * sin;
    ry = cy + dx * sin + dy * cos;
  }
  return [gmRound(rx), gmRound(ry)];
}

/** Inverse of `transformViewPoint`: maps room coordinates `(rx, ry)` back to window pixels for `window_view_mouse_set`. */
export function inverseViewPoint(v: ViewWithAngle, rx: number, ry: number): [number, number] {
  if (v.w === 0 || v.h === 0) return [rx, ry];
  let x = rx;
  let y = ry;
  const angle = v.angle ?? 0;
  if (angle !== 0) {
    const rad = -angle * DEG;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    const cx = v.x + v.w / 2;
    const cy = v.y + v.h / 2;
    const dx = x - cx;
    const dy = y - cy;
    x = cx + dx * cos - dy * sin;
    y = cy + dx * sin + dy * cos;
  }
  const wx = v.portX + ((x - v.x) * v.portW) / v.w;
  const wy = v.portY + ((y - v.y) * v.portH) / v.h;
  return [gmRound(wx), gmRound(wy)];
}

/** Maps a window pixel `(wx, wy)` into room coordinates through the visible view under it (OpenGMK `translate_screen_to_room`). */
export function screenToRoom(room: { viewsEnabled: boolean; views: PackView[] }, wx: number, wy: number): [number, number] {
  if (!room.viewsEnabled) return [wx, wy];
  for (let i = room.views.length - 1; i >= 0; i--) {
    const v = room.views[i]!;
    if (v.visible && wx >= v.portX && wy >= v.portY && wx < v.portX + v.portW && wy < v.portY + v.portH) {
      return transformViewPoint(v, wx, wy);
    }
  }
  const first = room.views.find((v) => v.visible);
  return first ? transformViewPoint(first, wx, wy) : [wx, wy];
}

/**
 * Whether room point `(px, py)` hits an instance's collision mask.
 * Matches `collision.ts` and OpenGMK's `check_collision_point(..., prec=true)`.
 * Caller must ensure the instance's bbox is up to date.
 */
export function pointInInstance(inst: Instance, mask: Mask | null, px: number, py: number): boolean {
  if (!mask) return false;
  const rx = gmRound(px);
  const ry = gmRound(py);
  if (rx < inst.bboxLeft || rx > inst.bboxRight || ry < inst.bboxTop || ry > inst.bboxBottom) return false;
  const a = inst.image_angle * DEG;
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  const dx = rx - gmRound(inst.x);
  const dy = ry - gmRound(inst.y);
  const lx = Math.floor(mask.sprite.originX + (dx * cos - dy * sin) / inst.image_xscale);
  const ly = Math.floor(mask.sprite.originY + (dx * sin + dy * cos) / inst.image_yscale);
  if (!Number.isFinite(lx) || !Number.isFinite(ly)) return false;
  return mask.solid(Math.floor(inst.image_index), lx, ly);
}
