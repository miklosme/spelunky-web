import type { Game } from "./game.ts";
import type { PackFont } from "./pack.ts";
import { BM } from "./ports.ts";

export interface ModalDialog {
  readonly kind: "message" | "error";
  readonly text: string;
  readonly caption: string;
  readonly abort: boolean;
}

export interface DialogRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DialogButton {
  readonly label: string;
  readonly action: "ok" | "ignore" | "abort";
  rect: DialogRect;
}

interface FontSpec {
  name: string;
  size: number;
  color: number;
  style: number;
}

interface CachedDialogFont {
  key: string;
  font: PackFont;
  imageId: number | null;
}

// Classic Windows / Game Maker 6/7 dialog palette (BGR).
const COL_FACE = 0xc8d0d4;
const COL_LIGHT = 0xffffff;
const COL_DARK = 0x808080;
const COL_BLACK = 0x000000;
const COL_TITLE = 0x800000; // navy blue
const COL_TITLE_ERR = 0x000080; // maroon for GM error dialog
const COL_WHITE = 0xffffff;
const ERROR_FONT_SPEC: FontSpec = { name: "Arial", size: 10, color: COL_BLACK, style: 0 };
const ERROR_MEMO_FONT_SPEC: FontSpec = { name: "Courier New", size: 9, color: COL_BLACK, style: 0 };
const GM7_ERROR_BAR = "___________________________________________\n";

/**
 * Modal message/error dialog state (`show_message`, `show_error`, runtime `GmlError`, `message_*`).
 *
 * Because the GML interpreter is synchronous, opening a dialog queues it so the calling event
 * finishes, then `Game` holds before running any further step or scene transition until the player
 * (or a headless test) dismisses it.
 */
export class Dialogs {
  background = -1;
  buttonSprite = -1;
  alpha = 1;
  textFont: FontSpec = { name: "Arial", size: 10, color: 0x000000, style: 0 };
  buttonFont: FontSpec = { name: "Arial", size: 10, color: 0x000000, style: 0 };
  mouseColor = 0x800000;
  posX = -1;
  posY = -1;
  width = -1;
  height = -1;
  showCaption = true;
  caption = "";

  readonly queue: ModalDialog[] = [];
  mouseX = 0;
  mouseY = 0;
  buttons: DialogButton[] = [];
  hoveredButtonIndex = -1;
  pressedButtonIndex = -1;
  boxRect: DialogRect = { x: 0, y: 0, w: 0, h: 0 };
  needsDraw = false;

  private cachedTextFont: CachedDialogFont | null = null;
  private cachedButtonFont: CachedDialogFont | null = null;
  private cachedErrorFont: CachedDialogFont | null = null;
  private cachedErrorMemoFont: CachedDialogFont | null = null;

  constructor(private readonly g: Game) {}

  private isGm6(): boolean {
    const v = this.g.pack.gmVersion;
    const rawVer = this.g.pack.settings.raw[0];
    if (rawVer !== undefined && rawVer > 0) return rawVer < 702;
    return v.startsWith("6");
  }

  private errorDisplayText(dialog: ModalDialog): string {
    return this.isGm6() ? dialog.text : `${GM7_ERROR_BAR}${dialog.text}`;
  }

  get active(): ModalDialog | null {
    return this.queue[0] ?? null;
  }

  get isOpen(): boolean {
    return this.queue.length > 0;
  }

  /** Primary/default button rect (`OK` for messages, `Abort` for errors). */
  get buttonRect(): DialogRect {
    return this.buttons[0]?.rect ?? { x: 0, y: 0, w: 0, h: 0 };
  }

  get buttonHovered(): boolean {
    return this.hoveredButtonIndex >= 0;
  }

  get buttonPressed(): boolean {
    return this.pressedButtonIndex >= 0;
  }

  openMessage(text: string): void {
    const wasOpen = this.isOpen;
    this.queue.push({
      kind: "message",
      text,
      caption: this.caption || this.g.room?.caption || "Message",
      abort: false,
    });
    if (!wasOpen) this.onOpen();
  }

  openError(text: string, abort: boolean): void {
    this.g.host.errorDialog?.(text, abort);
    const wasOpen = this.isOpen;
    this.queue.push({
      kind: "error",
      text,
      // GM 7.0 TErrorForm DFM Caption = 'Error Messages'; GM 6.x MessageDlg(mtError) = 'Error'.
      caption: this.isGm6() ? "Error" : "Error Messages",
      abort,
    });
    if (!wasOpen) this.onOpen();
  }

  private onOpen(): void {
    this.g.input.clearInput();
    this.hoveredButtonIndex = -1;
    this.pressedButtonIndex = -1;
    this.needsDraw = true;
    this.computeLayout();
  }

  /**
   * Dismisses the currently active dialog. `chooseAbort` overrides whether the game ends
   * (e.g. clicking the Abort button on a non-fatal error box); omitted, uses `dialog.abort`.
   */
  dismiss(chooseAbort?: boolean): ModalDialog | null {
    const closed = this.queue.shift() ?? null;
    if (!closed) return null;
    this.hoveredButtonIndex = -1;
    this.pressedButtonIndex = -1;
    if (chooseAbort ?? closed.abort) {
      this.queue.length = 0;
      this.g.requestAbort();
    }
    if (this.queue.length > 0) {
      this.needsDraw = true;
      this.computeLayout();
    } else {
      this.needsDraw = false;
      this.g.onDialogClosed();
    }
    return closed;
  }

  onKeyDown(vk: number): void {
    const dialog = this.active;
    if (!dialog) return;
    if (dialog.kind === "message") {
      if (vk === 13 || vk === 32 || vk === 27) this.dismiss(false);
      return;
    }
    // Error dialog:
    // - Enter activates the default button: Abort (GM 7.0 TErrorForm AbortBtn.Default=True, 0x541361;
    //   GM 6.x MessageDlg first/focused button mbAbort, 0x4edaa7).
    // - Escape / close: GM 7.0 returns mrCancel <> mrIgnore -> Abort (0x541361);
    //   GM 6.x returns mrCancel <> mrAbort -> Ignore when non-fatal (0x4edaa7).
    // - Space: activates Abort when fatal.
    if (vk === 13) {
      this.dismiss(true);
    } else if (vk === 27) {
      this.dismiss(this.isGm6() ? dialog.abort : true);
    } else if (vk === 32 && dialog.abort) {
      this.dismiss(true);
    }
  }

  onMouseMove(x: number, y: number): void {
    this.mouseX = x;
    this.mouseY = y;
    const hit = this.hitButton(x, y);
    if (hit !== this.hoveredButtonIndex) {
      this.hoveredButtonIndex = hit;
      this.needsDraw = true;
    }
  }

  onMouseDown(button: number): void {
    if (button !== 1) return;
    const hit = this.hitButton(this.mouseX, this.mouseY);
    if (hit >= 0) {
      this.pressedButtonIndex = hit;
      this.needsDraw = true;
    }
  }

  onMouseUp(button: number): void {
    if (button !== 1) return;
    const pressed = this.pressedButtonIndex;
    this.pressedButtonIndex = -1;
    if (pressed >= 0 && this.hitButton(this.mouseX, this.mouseY) === pressed) {
      const btn = this.buttons[pressed];
      this.dismiss(btn?.action === "abort");
    } else if (pressed >= 0) {
      this.needsDraw = true;
    }
  }

  private hitButton(x: number, y: number): number {
    for (let i = 0; i < this.buttons.length; i++) {
      const r = this.buttons[i]!.rect;
      if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) return i;
    }
    return -1;
  }

  private resolveDialogFont(spec: FontSpec, slot: "text" | "button" | "error" | "errorMemo"): PackFont {
    const bold = (spec.style & 1) !== 0;
    const italic = (spec.style & 2) !== 0;
    const key = `${spec.name}|${spec.size}|${bold ? 1 : 0}|${italic ? 1 : 0}`;
    const existing =
      slot === "text"
        ? this.cachedTextFont
        : slot === "button"
          ? this.cachedButtonFont
          : slot === "error"
            ? this.cachedErrorFont
            : this.cachedErrorMemoFont;
    if (existing && existing.key === key) return existing.font;
    if (existing && existing.imageId !== null) this.g.gfx.imageFree(existing.imageId);
    const entry = this.g.fonts.createDynamic(`__msg_${slot}`, spec.name, spec.size, bold, italic, 32, 255);
    const cached: CachedDialogFont = { key, font: entry.font, imageId: entry.imageId };
    if (slot === "text") this.cachedTextFont = cached;
    else if (slot === "button") this.cachedButtonFont = cached;
    else if (slot === "error") this.cachedErrorFont = cached;
    else this.cachedErrorMemoFont = cached;
    return cached.font;
  }

  private computeLayout(): {
    winW: number;
    winH: number;
    titleH: number;
    textFont: PackFont;
    btnFont: PackFont;
    wrapW: number;
    panelRect: DialogRect | null;
  } {
    const dialog = this.active;
    const [winW, winH] = this.g.room ? this.g.windowSize() : [640, 480];
    const isErr = dialog?.kind === "error";

    if (isErr && dialog) {
      const btnFont = this.resolveDialogFont(ERROR_FONT_SPEC, "error");
      const textFont = this.isGm6() ? btnFont : this.resolveDialogFont(ERROR_MEMO_FONT_SPEC, "errorMemo");
      const titleH = 22;
      const btnW = 75;
      const btnH = 24;
      const btnGap = 12;
      const maxAutoW = Math.max(220, Math.min(winW - 24, 480));
      const measured = this.g.draw.measureWithFont(textFont, this.errorDisplayText(dialog), -1, maxAutoW - 36);
      const minW = dialog.abort ? 240 : 260;
      const boxW = Math.max(minW, Math.min(maxAutoW, measured.width + 40));
      const panelH = Math.max(48, Math.min(winH - titleH - btnH - 44, measured.height + 16));
      const boxH = Math.min(winH - 16, titleH + panelH + btnH + 26);
      const bx = Math.floor((winW - boxW) / 2);
      const by = Math.floor((winH - boxH) / 2);
      const panelRect: DialogRect = { x: bx + 8, y: by + titleH + 6, w: boxW - 16, h: panelH };
      const btnY = Math.floor(by + boxH - btnH - 8);

      const defs: { label: string; action: "ignore" | "abort" }[] = dialog.abort
        ? [{ label: "Abort", action: "abort" }]
        : [
            { label: "Abort", action: "abort" },
            { label: "Ignore", action: "ignore" },
          ];
      const totalBtnW = defs.length * btnW + (defs.length - 1) * btnGap;
      const startX = Math.floor(bx + (boxW - totalBtnW) / 2);
      this.buttons = defs.map((d, idx) => ({
        label: d.label,
        action: d.action,
        rect: { x: startX + idx * (btnW + btnGap), y: btnY, w: btnW, h: btnH },
      }));
      this.boxRect = { x: bx, y: by, w: boxW, h: boxH };
      return { winW, winH, titleH, textFont, btnFont, wrapW: Math.max(32, panelRect.w - 14), panelRect };
    }

    const textFont = this.resolveDialogFont(this.textFont, "text");
    const btnFont = this.resolveDialogFont(this.buttonFont, "button");
    const bg = this.background >= 0 ? this.g.pack.backgrounds[this.background] : null;
    const btnSpr = this.buttonSprite >= 0 ? this.g.sprites.get(this.buttonSprite) : null;
    const hasCustomBg = !!(bg && bg.image);
    const titleH = !hasCustomBg && this.showCaption ? 22 : 0;
    const btnW = btnSpr && btnSpr.frames.length > 0 ? Math.max(16, btnSpr.width) : 75;
    const btnH = btnSpr && btnSpr.frames.length > 0 ? Math.max(16, btnSpr.height) : 24;

    const maxAutoW = Math.max(160, Math.min(winW - 32, 460));
    const measured = dialog ? this.g.draw.measureWithFont(textFont, dialog.text, -1, maxAutoW - 28) : { width: 0, height: 0 };

    let boxW: number;
    let boxH: number;
    if (this.width > 0) {
      boxW = this.width;
    } else if (hasCustomBg) {
      boxW = bg.width;
    } else {
      boxW = Math.max(220, Math.min(maxAutoW, measured.width + 32));
    }
    if (this.height > 0) {
      boxH = this.height;
    } else if (hasCustomBg) {
      boxH = bg.height;
    } else {
      boxH = Math.max(100, Math.min(winH - 32, titleH + measured.height + btnH + 36));
    }

    const bx = this.posX >= 0 ? this.posX : Math.floor((winW - boxW) / 2);
    const by = this.posY >= 0 ? this.posY : Math.floor((winH - boxH) / 2);
    const btnX = Math.floor(bx + (boxW - btnW) / 2);
    const btnY = Math.floor(by + boxH - btnH - 10);

    this.boxRect = { x: bx, y: by, w: boxW, h: boxH };
    this.buttons = [{ label: "OK", action: "ok", rect: { x: btnX, y: btnY, w: btnW, h: btnH } }];
    return { winW, winH, titleH, textFont, btnFont, wrapW: Math.max(32, boxW - 24), panelRect: null };
  }

  /** Draws the active modal dialog over the current frame in window coordinates. */
  draw(): void {
    const dialog = this.active;
    if (!dialog) return;
    const { winW, winH, titleH, textFont, btnFont, wrapW, panelRect } = this.computeLayout();
    const { x: bx, y: by, w: boxW, h: boxH } = this.boxRect;
    const isErr = dialog.kind === "error";

    const draw = this.g.draw;
    const gfx = this.g.gfx;
    const savedColor = draw.color;
    const savedAlpha = draw.alpha;
    const savedHalign = draw.halign;
    const savedValign = draw.valign;

    gfx.setView(0, 0, winW, winH, 0, 0, winW, winH, 0);
    gfx.setBlendMode(BM.NORMAL);
    const a = isErr ? 1 : Math.max(0, Math.min(1, this.alpha));

    const bg = !isErr && this.background >= 0 ? this.g.pack.backgrounds[this.background] : null;
    if (bg && bg.image) {
      gfx.quad(
        bg.image,
        bx, by, bx + boxW, by, bx + boxW, by + boxH, bx, by + boxH,
        COL_WHITE, COL_WHITE, COL_WHITE, COL_WHITE,
        a,
      );
    } else {
      // Outer black border + 3D Windows bevel + gray body.
      this.fillRect(bx, by, boxW, boxH, COL_FACE, a);
      this.drawBevel(bx, by, boxW, boxH, false, a);
      if (titleH > 0) {
        const titleCol = isErr ? COL_TITLE_ERR : COL_TITLE;
        this.fillRect(bx + 2, by + 2, boxW - 4, titleH - 2, titleCol, a);
        draw.color = COL_WHITE;
        draw.alpha = a;
        draw.halign = 0;
        draw.valign = 1;
        draw.drawTextWithFont(this.g.fonts.getDefault(), bx + 8, by + 2 + (titleH - 2) / 2, dialog.caption, -1, boxW - 16);
      }
    }

    if (isErr && panelRect) {
      // GM 6/7 error box: white sunken inset panel with left-aligned black error text.
      this.fillRect(panelRect.x, panelRect.y, panelRect.w, panelRect.h, COL_WHITE, a);
      this.drawBevel(panelRect.x, panelRect.y, panelRect.w, panelRect.h, true, a);
      draw.color = COL_BLACK;
      draw.alpha = a;
      draw.halign = 0;
      draw.valign = 0;
      draw.drawTextWithFont(textFont, panelRect.x + 7, panelRect.y + 6, this.errorDisplayText(dialog), -1, wrapW);
    } else {
      // Message text centered in the area above the button.
      const btnY = this.buttons[0]?.rect.y ?? by + boxH - 34;
      const textTop = by + titleH + 8;
      const textBottom = btnY - 6;
      const textCenterY = Math.floor((textTop + textBottom) / 2);
      draw.color = this.textFont.color;
      draw.alpha = a;
      draw.halign = 1;
      draw.valign = 1;
      draw.drawTextWithFont(textFont, Math.floor(bx + boxW / 2), textCenterY, dialog.text, -1, wrapW);
    }

    // Buttons (OK for messages; Abort / Ignore for errors).
    const btnSpr = !isErr && this.buttonSprite >= 0 ? this.g.sprites.get(this.buttonSprite) : null;
    for (let i = 0; i < this.buttons.length; i++) {
      const btn = this.buttons[i]!;
      const { x: btnX, y: btnY, w: btnW, h: btnH } = btn.rect;
      const hovered = this.hoveredButtonIndex === i;
      const pressed = this.pressedButtonIndex === i;
      if (btnSpr && btnSpr.frames.length > 0) {
        let sub = 0;
        if (pressed && btnSpr.frames.length > 2) sub = 2;
        else if (hovered && btnSpr.frames.length > 1) sub = 1;
        const frame = btnSpr.frames[sub]!;
        gfx.quad(
          frame,
          btnX, btnY, btnX + btnW, btnY, btnX + btnW, btnY + btnH, btnX, btnY + btnH,
          COL_WHITE, COL_WHITE, COL_WHITE, COL_WHITE,
          a,
        );
      } else {
        this.fillRect(btnX, btnY, btnW, btnH, COL_FACE, a);
        this.drawBevel(btnX, btnY, btnW, btnH, pressed, a);
      }

      draw.color = isErr ? COL_BLACK : hovered ? this.mouseColor : this.buttonFont.color;
      draw.alpha = a;
      draw.halign = 1;
      draw.valign = 1;
      const pressShift = pressed ? 1 : 0;
      draw.drawTextWithFont(btnFont, Math.floor(btnX + btnW / 2) + pressShift, Math.floor(btnY + btnH / 2) + pressShift, btn.label, -1, -1);
    }

    draw.color = savedColor;
    draw.alpha = savedAlpha;
    draw.halign = savedHalign;
    draw.valign = savedValign;
    this.needsDraw = false;
  }

  private fillRect(x: number, y: number, w: number, h: number, color: number, alpha: number): void {
    this.g.gfx.quad(null, x, y, x + w, y, x + w, y + h, x, y + h, color, color, color, color, alpha);
  }

  private drawBevel(x: number, y: number, w: number, h: number, sunken: boolean, alpha: number): void {
    const tl = sunken ? COL_DARK : COL_LIGHT;
    const br = sunken ? COL_LIGHT : COL_DARK;
    const gfx = this.g.gfx;
    // Outer black frame.
    gfx.line(x, y, COL_BLACK, alpha, x + w - 1, y, COL_BLACK, alpha);
    gfx.line(x + w - 1, y, COL_BLACK, alpha, x + w - 1, y + h - 1, COL_BLACK, alpha);
    gfx.line(x + w - 1, y + h - 1, COL_BLACK, alpha, x, y + h - 1, COL_BLACK, alpha);
    gfx.line(x, y + h - 1, COL_BLACK, alpha, x, y, COL_BLACK, alpha);
    // Inner 3D highlight/shadow.
    gfx.line(x + 1, y + 1, tl, alpha, x + w - 2, y + 1, tl, alpha);
    gfx.line(x + 1, y + 1, tl, alpha, x + 1, y + h - 2, tl, alpha);
    gfx.line(x + w - 2, y + 1, br, alpha, x + w - 2, y + h - 2, br, alpha);
    gfx.line(x + 1, y + h - 2, br, alpha, x + w - 2, y + h - 2, br, alpha);
  }
}
