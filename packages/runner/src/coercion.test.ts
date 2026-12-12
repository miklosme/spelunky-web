import { describe, expect, test } from "bun:test";
import { fixturePack } from "./fixture.ts";
import { Game } from "./game.ts";
import { MemoryStorage, NullGfx, NullHost } from "./ports.ts";
import { GmlError, type Value } from "./values.ts";

function runGml(code: string, scripts?: Record<string, string>, opts?: { host?: NullHost; storage?: MemoryStorage }): Game {
  const pack = fixturePack({
    scripts,
    objects: { o: { events: { create: code } } },
    rooms: { r: { instances: [["o", 0, 0]] } },
  });
  const game = new Game(pack, { gfx: new NullGfx(), host: opts?.host, storage: opts?.storage });
  game.start();
  return game;
}

function evalExpr(expr: string): Value {
  return runGml(`global.res = (${expr});`).globals.res as Value;
}

describe("built-in argument coercion (OpenGMK semantics)", () => {
  test("real passed to string-typed built-in arguments coerces to empty string", () => {
    const g = runGml(`
      global.len = string_length(123);
      global.up = string_upper(42);
      global.ord0 = ord(99);
      global.pos = string_pos(0, "abc");
      global.fname = filename_name(456);
      global.sw = string_width(123);
      global.sh = string_height(123);
      global.shEmpty = string_height("");
      window_set_caption(789);
      global.cap = window_get_caption();
    `);
    expect(g.globals.len).toBe(0);
    expect(g.globals.up).toBe("");
    expect(g.globals.ord0).toBe(0);
    expect(g.globals.pos).toBe(1);
    expect(g.globals.fname).toBe("");
    expect(g.globals.sw).toBe(0);
    expect(g.globals.sh).toBe(g.globals.shEmpty);
    expect(g.globals.cap).toBe("");
  });

  test("string passed to real/int/bool-typed built-in arguments coerces to 0 / false", () => {
    const g = runGml(`
      global.a = abs("hello");
      global.fl = floor("123");
      global.rd = round("9.9");
      global.mn = mean("10", 20);
      global.md = median("99", 5, 10);
      global.ch = ord(chr("65"));
      global.rep = string_repeat("hi", "3");
      global.dist = point_distance("10", "20", 3, 4);
      window_set_visible("1");
      global.vis = window_get_visible();
      sleep("100");
      global.afterSleep = 1;
    `);
    expect(g.globals.a).toBe(0);
    expect(g.globals.fl).toBe(0);
    expect(g.globals.rd).toBe(0);
    expect(g.globals.mn).toBe(10);
    expect(g.globals.md).toBe(5);
    expect(g.globals.ch).toBe(0);
    expect(g.globals.rep).toBe("");
    expect(g.globals.dist).toBe(5);
    expect(g.globals.vis).toBe(0);
    expect(g.globals.afterSleep).toBe(1);
  });

  test("min and max follow OpenGMK Value::min / Value::max rules", () => {
    expect(evalExpr('min("b", "a")')).toBe("a");
    expect(evalExpr('max("b", "a")')).toBe("b");
    expect(evalExpr('min(5, "a")')).toBe("a");
    expect(evalExpr('min(-5, "a")')).toBe(-5);
    expect(evalExpr('max(-5, "a")')).toBe("a");
    expect(evalExpr('max(5, "a")')).toBe(5);
  });

  test("functions taking any keep formatting or parsing", () => {
    const debugMessages: string[] = [];
    const host = new (class extends NullHost {
      override debugMessage(text: string): void {
        debugMessages.push(text);
      }
    })();

    const g = runGml(
      `
      global.s1 = string(42);
      global.s2 = string(1.5);
      global.r1 = real("12.5");
      global.r2 = real(7);
      global.sfStr = string_format("abc", 5, 2);
      global.sfNum = string_format(3.5, 4, 1);
      show_debug_message(42);
      show_message(99);
      `,
      undefined,
      { host },
    );
    expect(g.globals.s1).toBe("42");
    expect(g.globals.s2).toBe("1.50");
    expect(g.globals.r1).toBe(12.5);
    expect(g.globals.r2).toBe(7);
    expect(g.globals.sfStr).toBe("abc");
    expect(g.globals.sfNum).toBe("   3.5");
    expect(debugMessages).toEqual(["42"]);
    expect(g.dialogs.active?.text).toBe("99");
  });

  test("draw_text formats real values rather than coercing to empty string", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            draw: "draw_text(10, 20, 123);",
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const gfx = new NullGfx();
    const game = new Game(pack, { gfx });
    game.start();
    // "123" has 3 non-space glyphs, so draw_text emits 3 quads (unlike "" which emits 0).
    expect(gfx.quads).toBe(3);
  });

  test("GML operators stay strict and still throw GmlError on type mismatch", () => {
    expect(() => evalExpr('1 + "a"')).toThrow(GmlError);
    expect(() => evalExpr('"a" - 1')).toThrow(GmlError);
    expect(() => evalExpr('1 * "2"')).toThrow(GmlError);
    expect(() => evalExpr('1 < "2"')).toThrow(GmlError);
    expect(() => evalExpr('-"a"')).toThrow(GmlError);
    expect(() => evalExpr('action_if_variable(1, "1", 0)')).toThrow(GmlError);
  });

  test("krebswelte case: script without return yields 0 and writes empty string via file_text_write_string", () => {
    const storage = new MemoryStorage();
    const g = runGml(
      `
      var f;
      f = file_text_open_write("gamedata");
      file_text_write_string(f, "header");
      file_text_writeln(f);
      file_text_write_string(f, add_zeros(42));
      file_text_writeln(f);
      file_text_write_string(f, "tail");
      file_text_close(f);

      f = file_text_open_read("gamedata");
      global.l1 = file_text_read_string(f);
      file_text_readln(f);
      global.l2 = file_text_read_string(f);
      file_text_readln(f);
      global.l3 = file_text_read_string(f);
      file_text_close(f);

      file_open_write("legacydata");
      file_write_string(add_zeros(7));
      file_close();
      file_open_read("legacydata");
      global.leg = file_read_string();
      file_close();
      `,
      {
        add_zeros: `
          var thestring;
          thestring = string(argument0);
          while (string_length(thestring) < 4) thestring = "0" + thestring;
          // intentionally omits return, matching decompiled/krebswelte/dump/scripts/add_zeros.gml
        `,
      },
      { storage },
    );
    expect(g.globals.l1).toBe("header");
    expect(g.globals.l2).toBe("");
    expect(g.globals.l3).toBe("tail");
    expect(g.globals.leg).toBe("");
  });
});
