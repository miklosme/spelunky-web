/** Windows virtual key codes, which is what Game Maker's keyboard functions take, by `KeyboardEvent.code`. */
const BY_CODE: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, NumpadEnter: 13,
  ShiftLeft: 160, ShiftRight: 161, ControlLeft: 162, ControlRight: 163, AltLeft: 164, AltRight: 165,
  Pause: 19, Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PrintScreen: 44, Insert: 45, Delete: 46,
  NumpadMultiply: 106, NumpadAdd: 107, NumpadSubtract: 109, NumpadDecimal: 110, NumpadDivide: 111,
  Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191, Backquote: 192,
  BracketLeft: 219, Backslash: 220, BracketRight: 221, Quote: 222,
};
for (let n = 0; n < 10; n++) {
  BY_CODE[`Digit${n}`] = 48 + n;
  BY_CODE[`Numpad${n}`] = 96 + n;
}
for (let n = 1; n <= 12; n++) BY_CODE[`F${n}`] = 111 + n;
for (let c = 65; c <= 90; c++) BY_CODE[`Key${String.fromCharCode(c)}`] = c;

/** Keys the browser keeps: developer tools. F5 and F11 reach the game. */
const BROWSER_KEYS = new Set(["F12"]);
/** Ctrl+Shift+<key> shortcuts kept for developer tools (never used by the games). */
const DEVTOOLS_CTRL_SHIFT = new Set(["KeyI", "KeyJ"]);

/**
 * The virtual key code of a keyboard event, or 0 if the key has none. Letters follow the
 * keyboard layout, as on Windows; everything else follows the key's position.
 */
export function virtualKey(event: KeyboardEvent): number {
  if (/^[a-z]$/i.test(event.key)) return event.key.toUpperCase().charCodeAt(0);
  return BY_CODE[event.code] ?? 0;
}

export interface KeySink {
  keyDown(vk: number, char?: string): void;
  keyType?(vk: number, char?: string): void;
  keyUp(vk: number): void;
  clearInput(): void;
}

export interface PointerSink {
  windowSize(): [number, number];
  mouseMove(x: number, y: number): void;
  mouseMoveDelta(dx: number, dy: number): void;
  mouseDown(button: number): void;
  mouseUp(button: number): void;
  mouseWheelUp(): void;
  mouseWheelDown(): void;
}

/** Feeds the page's keyboard to a game. Returns a function that stops listening. */
export function listenKeyboard(sink: KeySink): () => void {
  // A key is released under the code it was pressed with, even if the layout or Shift changed meanwhile.
  const held = new Map<string, number>();
  const down = (e: KeyboardEvent) => {
    // Keep Meta (Cmd/Super), F12, and Ctrl+Shift+I/J for the browser. Control itself and
    // keys pressed while holding Control go to the game, since games use vk_control as a game key.
    if (e.metaKey || BROWSER_KEYS.has(e.code)) return;
    if (e.ctrlKey && e.shiftKey && DEVTOOLS_CTRL_SHIFT.has(e.code)) return;
    const vk = virtualKey(e);
    if (!vk) return;
    e.preventDefault();
    const char = e.key.length === 1 && !e.ctrlKey && !e.altKey ? e.key : undefined;
    if (e.repeat) {
      sink.keyType?.(vk, char);
      return;
    }
    held.set(e.code, vk);
    sink.keyDown(vk, char);
  };
  const up = (e: KeyboardEvent) => {
    const vk = held.get(e.code);
    if (vk === undefined) return;
    held.delete(e.code);
    // Two physical keys can share a code: release it only when the last one goes up.
    if (![...held.values()].includes(vk)) sink.keyUp(vk);
  };
  const blur = () => {
    held.clear();
    sink.clearInput();
  };
  window.addEventListener("keydown", down);
  window.addEventListener("keyup", up);
  window.addEventListener("blur", blur);
  return () => {
    window.removeEventListener("keydown", down);
    window.removeEventListener("keyup", up);
    window.removeEventListener("blur", blur);
  };
}

/** Maps DOM `MouseEvent.button` (0 left, 1 middle, 2 right) to Game Maker `mb_*` (1 left, 2 right, 3 middle). */
function gmMouseButton(button: number): number {
  if (button === 0) return 1;
  if (button === 2) return 2;
  if (button === 1) return 3;
  return 0;
}

/**
 * Distinguishes continuous per-step cursor recentering (FPS mouselook such as This Is Infinity)
 * from one-off warps (such as Xwung's spawn recenter). Pointer Lock is only wanted once the game
 * warps across at least two distinct ticks within `graceMs`, and is released once `graceMs`
 * passes without a warp (outside `sleep` waits).
 */
export class PointerLockTracker {
  private lastWarpTick = -1;
  private lastWarpMs = -1;
  private continuous = false;
  private tick = 0;

  constructor(private readonly graceMs = 250) {}

  /** Records a cursor warp request from the game at `nowMs`. */
  onWarp(nowMs: number): void {
    if (this.lastWarpTick >= 0 && this.tick !== this.lastWarpTick && nowMs - this.lastWarpMs <= this.graceMs) {
      this.continuous = true;
    }
    this.lastWarpTick = this.tick;
    this.lastWarpMs = nowMs;
  }

  /** Advances one active (non-waiting) host frame; returns `true` when Pointer Lock should be released. */
  onTick(nowMs: number): boolean {
    this.tick++;
    if (this.continuous && nowMs - this.lastWarpMs > this.graceMs) {
      this.continuous = false;
      return true;
    }
    return false;
  }

  /** Whether a canvas click at `nowMs` should take Pointer Lock. */
  wantsLock(nowMs: number): boolean {
    return this.continuous && nowMs - this.lastWarpMs <= this.graceMs;
  }
}

/**
 * Feeds pointer and wheel events on `canvas` to a game, mapping CSS pixels through the canvas's
 * aspect-preserving letterbox into game window pixels. Returns a function that stops listening.
 * When `wantsPointerLock` returns true, the next click on `canvas` requests Pointer Lock so games
 * that warp the cursor every step receive relative motion deltas in game window units.
 */
export function listenPointer(
  canvas: HTMLCanvasElement,
  sink: PointerSink,
  wantsPointerLock?: () => boolean,
): () => void {
  const held = new Set<number>();
  const layout = (): { rect: DOMRect; scale: number; left: number; top: number } | null => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const [winW, winH] = sink.windowSize();
    if (winW <= 0 || winH <= 0) return null;
    const scale = Math.min(rect.width / winW, rect.height / winH);
    const left = (rect.width - winW * scale) / 2;
    const top = (rect.height - winH * scale) / 2;
    return { rect, scale, left, top };
  };
  const toWindow = (clientX: number, clientY: number): [number, number] | null => {
    const l = layout();
    if (!l) return null;
    return [Math.floor((clientX - l.rect.left - l.left) / l.scale), Math.floor((clientY - l.rect.top - l.top) / l.scale)];
  };
  const releaseAll = () => {
    for (const mb of held) sink.mouseUp(mb);
    held.clear();
  };
  const move = (e: PointerEvent) => {
    const locked = document.pointerLockElement === canvas;
    if (locked) {
      const l = layout();
      const scale = l && l.scale > 0 ? l.scale : 1;
      sink.mouseMoveDelta(e.movementX / scale, e.movementY / scale);
    } else {
      const pos = toWindow(e.clientX, e.clientY);
      if (pos) sink.mouseMove(pos[0], pos[1]);
    }
    // A button pressed or released while another is held arrives as a `pointermove` naming the
    // changed button (Pointer Events "chorded button interactions"), not as pointerdown/pointerup.
    // It follows the position update, as a pointerdown does. A press counts only when it belongs
    // to the canvas: the pointer is locked, or the event targets the canvas (pointer capture, taken
    // on the first press, routes the rest of that pointer's events there).
    const mb = e.button >= 0 ? gmMouseButton(e.button) : 0;
    if (!mb) return;
    const isDown = (e.buttons & [1, 4, 2][e.button]!) !== 0;
    if (isDown && !held.has(mb) && (locked || e.target === canvas)) {
      held.add(mb);
      sink.mouseDown(mb);
    } else if (!isDown && held.has(mb)) {
      held.delete(mb);
      sink.mouseUp(mb);
    }
  };
  const down = (e: PointerEvent) => {
    if (wantsPointerLock?.() && document.pointerLockElement !== canvas) {
      try {
        const res = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
        res?.catch?.(() => {});
      } catch {
        // Ignore browser rejections (e.g. shortly after Escape).
      }
    }
    const mb = gmMouseButton(e.button);
    if (!mb) return;
    e.preventDefault();
    if (document.pointerLockElement !== canvas) {
      try {
        canvas.setPointerCapture?.(e.pointerId);
      } catch {
        // Synthetic events or unsupported pointer types may reject capture.
      }
      const pos = toWindow(e.clientX, e.clientY);
      if (pos) sink.mouseMove(pos[0], pos[1]);
    }
    held.add(mb);
    sink.mouseDown(mb);
  };
  const up = (e: PointerEvent) => {
    const mb = gmMouseButton(e.button);
    if (!mb) return;
    if (document.pointerLockElement !== canvas) {
      const pos = toWindow(e.clientX, e.clientY);
      if (pos) sink.mouseMove(pos[0], pos[1]);
    }
    held.delete(mb);
    sink.mouseUp(mb);
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.deltaY < 0) sink.mouseWheelUp();
    else if (e.deltaY > 0) sink.mouseWheelDown();
  };
  const contextmenu = (e: MouseEvent) => e.preventDefault();

  window.addEventListener("pointermove", move);
  canvas.addEventListener("pointerdown", down);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", releaseAll);
  canvas.addEventListener("lostpointercapture", releaseAll);
  canvas.addEventListener("wheel", wheel, { passive: false });
  canvas.addEventListener("contextmenu", contextmenu);
  return () => {
    window.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerdown", down);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", releaseAll);
    canvas.removeEventListener("lostpointercapture", releaseAll);
    canvas.removeEventListener("wheel", wheel);
    canvas.removeEventListener("contextmenu", contextmenu);
  };
}
