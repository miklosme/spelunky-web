import { describe, expect, test } from "bun:test";
import { fixturePack } from "./fixture.ts";
import { Game } from "./game.ts";
import { MemoryStorage, NullGfx, NullHost } from "./ports.ts";

const gval = (g: Game, name: string) => g.globals[name];

describe("answer dialogs and file-name pickers", () => {
  test("show_question returns 1/0 from host and clears held keys (io_clear)", () => {
    const host = new NullHost();
    host.questionAnswers.push(true, false);
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            step: `
              if (keyboard_check_pressed(65)) {
                global.q1 = show_question("Continue?");
                global.down_after = keyboard_check(65);
                global.pressed_after = keyboard_check_pressed(65);
                global.q2 = show_question("Really?");
              }
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx: new NullGfx(), host, seed: 1 });
    g.start();
    g.keyDown(65, "a");
    g.step();

    expect(host.questionCalls).toEqual(["Continue?", "Really?"]);
    expect(gval(g, "q1")).toBe(1);
    expect(gval(g, "q2")).toBe(0);
    expect(gval(g, "down_after")).toBe(0);
    expect(gval(g, "pressed_after")).toBe(0);
  });

  test("get_string returns user input or default on cancel and clears input", () => {
    const host = new NullHost();
    host.stringAnswers.push("cactus", null, "");
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            step: `
              if (keyboard_check_pressed(66)) {
                global.s1 = get_string("Name?", "def1");
                global.s2 = get_string("Cancel me", "def2");
                global.s3 = get_string("Empty ok", "def3");
                global.down_after = keyboard_check(66);
              }
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx: new NullGfx(), host, seed: 1 });
    g.start();
    g.keyDown(66, "b");
    g.step();

    expect(host.stringCalls).toEqual([
      { text: "Name?", def: "def1" },
      { text: "Cancel me", def: "def2" },
      { text: "Empty ok", def: "def3" },
    ]);
    expect(gval(g, "s1")).toBe("cactus");
    expect(gval(g, "s2")).toBe("def2");
    expect(gval(g, "s3")).toBe("");
    expect(gval(g, "down_after")).toBe(0);
  });

  test("get_integer returns entered number or default on cancel/NaN and clears input", () => {
    const host = new NullHost();
    host.integerAnswers.push(3, 2.5, null, Number.NaN);
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            step: `
              if (keyboard_check_pressed(67)) {
                global.i1 = get_integer("Example?", 1);
                global.i2 = get_integer("Float?", 1);
                global.i3 = get_integer("Cancel?", 7);
                global.i4 = get_integer("NaN?", 9);
                global.down_after = keyboard_check(67);
              }
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx: new NullGfx(), host, seed: 1 });
    g.start();
    g.keyDown(67, "c");
    g.step();

    expect(host.integerCalls).toEqual([
      { text: "Example?", def: 1 },
      { text: "Float?", def: 1 },
      { text: "Cancel?", def: 7 },
      { text: "NaN?", def: 9 },
    ]);
    expect(gval(g, "i1")).toBe(3);
    expect(gval(g, "i2")).toBe(2.5);
    expect(gval(g, "i3")).toBe(7);
    expect(gval(g, "i4")).toBe(9);
    expect(gval(g, "down_after")).toBe(0);
  });

  test("get_save_filename and get_open_filename round-trip with StoragePort file functions", () => {
    const host = new NullHost();
    const storage = new MemoryStorage();
    host.saveFilenameAnswers.push("enemy.txt", "");
    host.openFilenameAnswers.push("enemy.txt", "");
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            step: `
              if (keyboard_check_pressed(68)) {
                var save_path;
                save_path = get_save_filename("textfiles|*.txt", "untitled.txt");
                global.save_path = save_path;
                var f;
                f = file_text_open_write(save_path);
                file_text_write_string(f, "boss_hp=42");
                file_text_close(f);

                global.save_cancel = get_save_filename("textfiles|*.txt", "untitled.txt");

                var open_path;
                open_path = get_open_filename("textfiles|*.txt", "");
                global.open_path = open_path;
                global.open_exists = file_exists(open_path);
                f = file_text_open_read(open_path);
                global.loaded = file_text_read_string(f);
                file_text_close(f);

                global.open_cancel = get_open_filename("textfiles|*.txt", "");
                global.down_after = keyboard_check(68);
              }
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx: new NullGfx(), host, storage, seed: 1 });
    g.start();
    g.keyDown(68, "d");
    g.step();

    expect(gval(g, "save_path")).toBe("C:\\game\\enemy.txt");
    expect(gval(g, "save_cancel")).toBe("");
    expect(gval(g, "open_path")).toBe("C:\\game\\enemy.txt");
    expect(gval(g, "open_exists")).toBe(1);
    expect(gval(g, "loaded")).toBe("boss_hp=42");
    expect(gval(g, "open_cancel")).toBe("");
    expect(gval(g, "down_after")).toBe(0);
    expect(host.openFilenameCalls[0]!.existingFiles).toEqual(["C:\\game\\enemy.txt"]);
  });
});
