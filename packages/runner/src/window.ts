import type { PackSettings } from "./pack.ts";

const DEFAULT_DISPLAY_WIDTH = 1024;
const DEFAULT_DISPLAY_HEIGHT = 768;
const DEFAULT_COLOR_DEPTH = 32;
const DEFAULT_FREQUENCY = 60;

/**
 * Window and display state tracked by the runner.
 *
 * On the web, the host page scales the canvas to fit the viewport, and games must not open real
 * fullscreen or resize/move the browser window on their own. Window and display setters therefore
 * keep this state consistent for the game to read back without altering the browser window.
 */
export class WindowState {
  displayWidth = DEFAULT_DISPLAY_WIDTH;
  displayHeight = DEFAULT_DISPLAY_HEIGHT;
  colorDepth = DEFAULT_COLOR_DEPTH;
  frequency = DEFAULT_FREQUENCY;

  fullscreen: boolean;
  caption = "";
  cursor: number;
  cursorSprite = -1;
  cursorSpriteFrame = 0;
  showBorder = true;
  showIcons = true;
  stayOnTop = false;
  sizeable = false;
  visible = true;
  color = 0;

  x = 0;
  y = 0;
  width = 640;
  height = 480;
  regionWidth = 640;
  regionHeight = 480;
  regionScale = 1;

  private customSize = false;

  constructor(settings: PackSettings) {
    this.fullscreen = settings.startFullscreen;
    this.cursor = settings.showCursor ? 0 : -1;
  }

  /** Syncs default window/region size and caption when entering a room. */
  syncRoom(winW: number, winH: number, caption: string): void {
    if (!this.customSize) {
      this.width = winW;
      this.height = winH;
      this.regionWidth = winW;
      this.regionHeight = winH;
    }
    if (caption) this.caption = caption;
  }

  /** Effective window origin on the virtual display (0, 0 in fullscreen). */
  originX(): number {
    return this.fullscreen ? 0 : this.x;
  }

  originY(): number {
    return this.fullscreen ? 0 : this.y;
  }

  setSize(w: number, h: number): void {
    if (w > 0 && h > 0) {
      this.width = w;
      this.height = h;
      this.customSize = true;
    }
  }

  setRegionSize(w: number, h: number, adaptWindow: boolean): void {
    if (w > 0 && h > 0) {
      this.regionWidth = w;
      this.regionHeight = h;
      if (adaptWindow) {
        this.width = Math.max(this.width, w);
        this.height = Math.max(this.height, h);
        this.customSize = true;
      }
    }
  }

  setRegionScale(scale: number, adaptWindow: boolean): void {
    this.regionScale = scale;
    if (scale > 0 && adaptWindow) {
      const rw = Math.round(this.regionWidth * scale);
      const rh = Math.round(this.regionHeight * scale);
      if (rw > 0 && rh > 0) {
        this.width = Math.max(this.width, rw);
        this.height = Math.max(this.height, rh);
        this.customSize = true;
      }
    }
  }

  resetDefault(winW: number, winH: number): void {
    this.width = winW;
    this.height = winH;
    this.regionWidth = winW;
    this.regionHeight = winH;
    this.regionScale = 1;
    this.customSize = false;
    this.center();
  }

  center(): void {
    this.x = Math.floor((this.displayWidth - this.width) / 2);
    this.y = Math.floor((this.displayHeight - this.height) / 2);
  }

  resetDisplay(): void {
    this.displayWidth = DEFAULT_DISPLAY_WIDTH;
    this.displayHeight = DEFAULT_DISPLAY_HEIGHT;
    this.colorDepth = DEFAULT_COLOR_DEPTH;
    this.frequency = DEFAULT_FREQUENCY;
  }
}
