import { describe, expect, test } from "bun:test";
import { matchesFileFilter, parseFileFilter } from "./builtins/dialogs.ts";
import { fixturePack } from "./fixture.ts";
import { Game } from "./game.ts";
import { EV, type PackAction } from "./pack.ts";
import { MemoryStorage, NullGfx, NullHost } from "./ports.ts";
import { GmlError, NotImplemented } from "./values.ts";

const gval = (g: Game, name: string) => g.globals[name];

const codeAction = (code: string): PackAction => ({
  libId: 1,
  id: 603,
  kind: 7,
  execType: 2,
  question: false,
  not: false,
  relative: false,
  appliesTo: -1,
  function: "",
  code: "",
  args: [code],
  argKinds: [1],
});

describe("error box execution flow", () => {
  test("runtime error mid-script stops remaining statements, sets error_occurred/error_last, and opens Abort/Ignore box", () => {
    const pack = fixturePack({
      objects: { o: { events: { create: `` } } },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.objects[0]!.events = [
      {
        type: EV.CREATE,
        subtype: 0,
        actions: [
          codeAction(`global.before = 1; var z; z = 1 / 0; global.after_in_action = 1;`),
          codeAction(`global.action2 = 1;`),
        ],
      },
      {
        type: EV.STEP,
        subtype: 0,
        actions: [codeAction(`global.steps = (global.steps || 0) + 1;`)],
      },
      {
        type: EV.OTHER,
        subtype: 3, // GAME_END
        actions: [codeAction(`global.game_end_ran = 1;`)],
      },
    ];
    pack.settings.displayErrors = true;
    pack.settings.abortOnError = false;

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g.start();
    expect(gval(g, "before")).toBe(1);
    expect(g.globals["after_in_action"]).toBeUndefined();
    // Accepted non-suspending trade-off: the next action (which GM 6/7 runs after Ignore) runs
    // before the modal box holds further steps.
    expect(gval(g, "action2")).toBe(1);
    expect(g.errorOccurred).toBe(true);
    expect(g.errorLast).toContain("Division by 0");
    expect(g.dialogs.isOpen).toBe(true);
    expect(g.dialogs.active?.kind).toBe("error");
    expect(g.dialogs.active?.abort).toBe(false);

    // Clicking Abort ends the game and runs Room End + Game End (GM 6/7: next_room=-400 -> EndGame -> EndRoom(true)).
    g.dialogs.dismiss(true);
    expect(g.ended).toBe(true);
    expect(gval(g, "game_end_ran")).toBe(1);
  });

  test("runtime error inside a script called from an event unwinds both the script and the calling code action", () => {
    const pack = fixturePack({
      scripts: {
        bad_script: `
          global.script_before = 1;
          var x;
          x = 1 / 0;
          global.script_after = 1;
        `,
      },
      objects: {
        o: {
          events: {
            create: `
              global.event_before = 1;
              bad_script();
              global.event_after = 1;
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.settings.displayErrors = true;
    pack.settings.abortOnError = false;

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g.start();
    expect(gval(g, "event_before")).toBe(1);
    expect(gval(g, "script_before")).toBe(1);
    expect(g.globals["script_after"]).toBeUndefined();
    expect(g.globals["event_after"]).toBeUndefined();
    expect(g.dialogs.isOpen).toBe(true);
    expect(g.errorOccurred).toBe(true);
  });

  test("runtime error inside a with block aborts remaining with iterations and statements after with", () => {
    const pack = fixturePack({
      objects: {
        item: {},
        ctrl: {
          events: {
            create: `
              global.visited = 0;
              global.completed = 0;
              with (item) {
                global.visited += 1;
                if (global.visited == 2) {
                  var bad;
                  bad = 1 / 0;
                }
                global.completed += 1;
              }
              global.after_with = 1;
            `,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["item", 0, 0],
            ["item", 10, 0],
            ["item", 20, 0],
            ["ctrl", 0, 0],
          ],
        },
      },
    });
    pack.settings.displayErrors = true;
    pack.settings.abortOnError = false;

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g.start();
    expect(gval(g, "visited")).toBe(2);
    expect(gval(g, "completed")).toBe(1);
    expect(g.globals["after_with"]).toBeUndefined();
    expect(g.dialogs.isOpen).toBe(true);
  });

  test("show_error(text, false) sets error vars, runs post-Ignore code, and holds on the error box", () => {
    const pack = fixturePack({
      scripts: {
        warn_script: `
          show_error("non-fatal warning", false);
          global.script_continued = 1;
          return 42;
        `,
      },
      objects: {
        o: {
          events: {
            create: `
              global.ret = warn_script();
              global.after_call = 1;
            `,
            step: `global.steps = 1;`,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.settings.displayErrors = true;
    pack.settings.abortOnError = false;

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g.start();
    expect(gval(g, "script_continued")).toBe(1);
    expect(gval(g, "ret")).toBe(42);
    expect(gval(g, "after_call")).toBe(1);
    expect(g.errorOccurred).toBe(true);
    expect(g.errorLast).toContain("ERROR in");
    expect(g.errorLast).toContain("non-fatal warning");
    expect(g.errorLast).not.toContain("FATAL ERROR");
    expect(g.errorLast).not.toContain("___________");
    expect(g.dialogs.isOpen).toBe(true);
    expect(g.dialogs.active?.abort).toBe(false);
    expect(g.dialogs.active?.caption).toBe("Error Messages");

    // Steps are held while the box is open.
    g.step();
    expect(g.globals["steps"]).toBeUndefined();

    // Pressing Ignore resumes gameplay.
    g.dialogs.dismiss(false);
    expect(g.ended).toBe(false);
    g.step();
    expect(gval(g, "steps")).toBe(1);
  });

  test("show_error(text, true) aborts script, caller, with, subsequent actions, and other instances", () => {
    const pack = fixturePack({
      scripts: {
        fatal_script: `
          global.in_script = 1;
          show_error("fatal stop", true);
          global.after_show_error = 1;
        `,
      },
      objects: {
        bad: { events: { create: `` } },
        other_obj: {
          events: {
            create: `global.other_ran = 1;`,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["bad", 0, 0],
            ["other_obj", 0, 0],
          ],
        },
      },
    });
    pack.objects[0]!.events = [
      {
        type: EV.CREATE,
        subtype: 0,
        actions: [
          codeAction(`
            with (all) {
              fatal_script();
              global.after_in_with = 1;
            }
            global.after_with = 1;
          `),
          codeAction(`global.action2_ran = 1;`),
        ],
      },
      {
        type: EV.OTHER,
        subtype: 3, // GAME_END
        actions: [codeAction(`global.game_end_ran = 1;`)],
      },
    ];
    pack.settings.displayErrors = true;
    pack.settings.abortOnError = false;

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g.start();
    expect(gval(g, "in_script")).toBe(1);
    expect(g.globals["after_show_error"]).toBeUndefined();
    expect(g.globals["after_in_with"]).toBeUndefined();
    expect(g.globals["after_with"]).toBeUndefined();
    expect(g.globals["action2_ran"]).toBeUndefined();
    expect(g.globals["other_ran"]).toBeUndefined();
    expect(g.errorOccurred).toBe(true);
    expect(g.errorLast).toContain("FATAL ERROR in");
    expect(g.errorLast).toContain("fatal stop");
    expect(g.dialogs.isOpen).toBe(true);
    expect(g.dialogs.active?.abort).toBe(true);
    expect(g.ended).toBe(false);

    // Dismissing fatal box ends the game and runs Room End + Game End (GM 6/7 0x540d3a -> 0x540698 -> 0x540448).
    g.keyDown(13);
    expect(g.ended).toBe(true);
    expect(gval(g, "game_end_ran")).toBe(1);
  });

  test("secondary errors inside Room End / Game End after fatal abort are suppressed (already_aborted)", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `show_error("first fatal", true);`,
            roomEnd: `
              global.room_end_ran = 1;
              show_error("secondary room end", false);
              global.room_end_after = 1;
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.objects[0]!.events.push({
      type: EV.OTHER,
      subtype: 3, // GAME_END
      actions: [
        codeAction(`
          global.game_end_ran = 1;
          var bad; bad = 1 / 0;
          global.game_end_after_bad = 1;
        `),
      ],
    });
    pack.settings.displayErrors = true;
    pack.settings.abortOnError = false;

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g.start();
    expect(g.dialogs.isOpen).toBe(true);
    expect(g.errorLast).toContain("first fatal");

    // Dismiss the fatal box -> Room End and Game End run, secondary errors are silently suppressed.
    g.keyDown(13);
    expect(g.ended).toBe(true);
    expect(g.dialogs.isOpen).toBe(false);
    expect(gval(g, "room_end_ran")).toBe(1);
    expect(gval(g, "room_end_after")).toBe(1);
    expect(gval(g, "game_end_ran")).toBe(1);
    expect(g.globals["game_end_after_bad"]).toBeUndefined();
    expect(g.errorLast).toContain("first fatal");
  });

  test("error dialog keyboard defaults: Enter aborts in GM 6/7; Escape aborts in GM 7.0 and ignores non-fatal in GM 6.x", () => {
    const makeErr = (gmVersion: string) => {
      const pack = fixturePack({
        objects: { o: { events: { create: `show_error("oops", false);`, step: `global.s = 1;` } } },
        rooms: { r: { instances: [["o", 0, 0]] } },
      });
      pack.gmVersion = gmVersion;
      pack.settings.raw = [gmVersion.startsWith("6") ? 600 : 702];
      return new Game(pack, { gfx: new NullGfx(), seed: 1, errorDialog: true });
    };

    // GM 7.0: caption "Error Messages", Enter -> Abort, Escape -> Abort.
    const g7Enter = makeErr("7.0");
    g7Enter.start();
    expect(g7Enter.dialogs.active?.caption).toBe("Error Messages");
    g7Enter.keyDown(13);
    expect(g7Enter.ended).toBe(true);

    const g7Esc = makeErr("7.0");
    g7Esc.start();
    g7Esc.keyDown(27);
    expect(g7Esc.ended).toBe(true);

    // GM 6.x: caption "Error", Enter -> Abort, Escape -> Ignore (resumes).
    const g6Enter = makeErr("6.1");
    g6Enter.start();
    expect(g6Enter.dialogs.active?.caption).toBe("Error");
    g6Enter.keyDown(13);
    expect(g6Enter.ended).toBe(true);

    const g6Esc = makeErr("6.1");
    g6Esc.start();
    g6Esc.keyDown(27);
    expect(g6Esc.ended).toBe(false);
    g6Esc.step();
    expect(gval(g6Esc, "s")).toBe(1);
  });

  test("abortOnError and displayErrors matrix for runtime errors and show_error", () => {
    const makePack = (code: string, displayErrors: boolean, abortOnError: boolean) => {
      const pack = fixturePack({
        objects: {
          first: { events: { create: `` } },
          second: { events: { create: `global.second_ran = 1;` } },
        },
        rooms: {
          r: {
            instances: [
              ["first", 0, 0],
              ["second", 0, 0],
            ],
          },
        },
      });
      pack.objects[0]!.events = [
        {
          type: EV.CREATE,
          subtype: 0,
          actions: [
            codeAction(`global.before = 1; ${code}; global.after_same = 1;`),
            codeAction(`global.action2_ran = 1;`),
          ],
        },
      ];
      pack.settings.displayErrors = displayErrors;
      pack.settings.abortOnError = abortOnError;
      return pack;
    };

    // 1. Runtime error: displayErrors=true, abortOnError=true -> fatal box, stops everything after error.
    const g1 = new Game(makePack(`var z; z = 1 / 0`, true, true), { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g1.start();
    expect(gval(g1, "before")).toBe(1);
    expect(g1.globals["after_same"]).toBeUndefined();
    expect(g1.globals["action2_ran"]).toBeUndefined();
    expect(g1.globals["second_ran"]).toBeUndefined();
    expect(g1.dialogs.isOpen).toBe(true);
    expect(g1.dialogs.active?.abort).toBe(true);
    expect(g1.ended).toBe(false);
    g1.keyDown(13);
    expect(g1.ended).toBe(true);

    // 2. Runtime error: displayErrors=false, abortOnError=true -> no box, stops everything, ends immediately.
    const g2 = new Game(makePack(`var z; z = 1 / 0`, false, true), { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g2.start();
    expect(gval(g2, "before")).toBe(1);
    expect(g2.globals["after_same"]).toBeUndefined();
    expect(g2.globals["action2_ran"]).toBeUndefined();
    expect(g2.globals["second_ran"]).toBeUndefined();
    expect(g2.dialogs.isOpen).toBe(false);
    expect(g2.ended).toBe(true);
    expect(g2.errorOccurred).toBe(true);

    // 3. Runtime error: displayErrors=false, abortOnError=false -> no box, skips rest of action 1, runs action 2 and second.
    const g3 = new Game(makePack(`var z; z = 1 / 0`, false, false), { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g3.start();
    expect(gval(g3, "before")).toBe(1);
    expect(g3.globals["after_same"]).toBeUndefined();
    expect(gval(g3, "action2_ran")).toBe(1);
    expect(gval(g3, "second_ran")).toBe(1);
    expect(g3.dialogs.isOpen).toBe(false);
    expect(g3.ended).toBe(false);
    expect(g3.ignoredErrorCount).toBe(1);

    // 4. show_error(msg, false): displayErrors=true, abortOnError=true -> escalated to fatal!
    const g4 = new Game(makePack(`show_error("soft", false)`, true, true), { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g4.start();
    expect(gval(g4, "before")).toBe(1);
    expect(g4.globals["after_same"]).toBeUndefined();
    expect(g4.globals["action2_ran"]).toBeUndefined();
    expect(g4.globals["second_ran"]).toBeUndefined();
    expect(g4.dialogs.isOpen).toBe(true);
    expect(g4.dialogs.active?.abort).toBe(true);

    // 5. show_error(msg, false): displayErrors=false, abortOnError=false -> silent, continues!
    const g5 = new Game(makePack(`show_error("soft", false)`, false, false), { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g5.start();
    expect(gval(g5, "before")).toBe(1);
    expect(gval(g5, "after_same")).toBe(1);
    expect(gval(g5, "action2_ran")).toBe(1);
    expect(gval(g5, "second_ran")).toBe(1);
    expect(g5.dialogs.isOpen).toBe(false);
    expect(g5.ended).toBe(false);
    expect(g5.errorOccurred).toBe(true);
    expect(g5.errorLast).toContain("ERROR in");
    expect(g5.errorLast).toContain("soft");

    // 6. show_error(msg, true): displayErrors=false, abortOnError=false -> still fatal, no box, ends immediately.
    const g6 = new Game(makePack(`show_error("hard", true)`, false, false), { gfx: new NullGfx(), seed: 1, errorDialog: true });
    g6.start();
    expect(gval(g6, "before")).toBe(1);
    expect(g6.globals["after_same"]).toBeUndefined();
    expect(g6.globals["action2_ran"]).toBeUndefined();
    expect(g6.globals["second_ran"]).toBeUndefined();
    expect(g6.dialogs.isOpen).toBe(false);
    expect(g6.ended).toBe(true);
    expect(g6.errorOccurred).toBe(true);
    expect(g6.errorLast).toContain("FATAL ERROR in");
    expect(g6.errorLast).toContain("hard");
  });
});

describe("real() Delphi StrToFloat / GM 6/7 rules", () => {
  const evalReal = (expr: string) => {
    const pack = fixturePack({
      objects: { o: { events: { create: `global.v = real(${expr});` } } },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    return gval(g, "v");
  };

  test("converts reals, empty/blank strings, leading/trailing ASCII blanks, signs, decimals, and exponents", () => {
    expect(evalReal(`42`)).toBe(42);
    expect(evalReal(`-3.5`)).toBe(-3.5);
    expect(evalReal(`""`)).toBe(0);
    expect(evalReal(`"   "`)).toBe(0);
    expect(evalReal(`chr(9) + " 12.5 " + chr(13) + chr(10)`)).toBe(12.5);
    expect(evalReal(`"+42"`)).toBe(42);
    expect(evalReal(`"-42"`)).toBe(-42);
    expect(evalReal(`"-0"`)).toBe(0);
    expect(evalReal(`".5"`)).toBe(0.5);
    expect(evalReal(`"+.5"`)).toBe(0.5);
    expect(evalReal(`"1."`)).toBe(1);
    expect(evalReal(`"1e5"`)).toBe(100000);
    expect(evalReal(`"1E-3"`)).toBeCloseTo(0.001, 12);
    expect(evalReal(`"-2.5e+4"`)).toBe(-25000);
    expect(evalReal(`".5e2"`)).toBe(50);
    expect(evalReal(`"1.e2"`)).toBe(100);
    expect(evalReal(`"007"`)).toBe(7);
  });

  test("raises GmlError on hex, decimal comma, inf/nan, overflow, internal spaces, and trailing garbage", () => {
    const badInputs = [
      `"$FF"`,
      `"$10"`,
      `"0xFF"`,
      `"0x10"`,
      `"1,5"`,
      `"1,000"`,
      `"inf"`,
      `"-inf"`,
      `"+inf"`,
      `"Infinity"`,
      `"nan"`,
      `"NaN"`,
      `"1e400"`,
      `"-1e400"`,
      `"12abc"`,
      `"12.5px"`,
      `"1 2"`,
      `"- 5"`,
      `"+ 5"`,
      `"."`,
      `"+"`,
      `"-"`,
      `"1e"`,
      `"1e+"`,
      `"e5"`,
      `"1.2.3"`,
      `chr(160) + "12"`,
    ];
    for (const expr of badInputs) {
      expect(() => evalReal(expr)).toThrow(GmlError);
    }
  });
});

describe("file picker filter parsing and NullHost behavior", () => {
  test("parseFileFilter and matchesFileFilter follow Game Maker / Win32 OPENFILENAME rules", () => {
    expect(parseFileFilter("Text|*.txt|All|*.*")).toEqual([
      { label: "Text", patterns: ["*.txt"] },
      { label: "All", patterns: ["*.*"] },
    ]);
    expect(parseFileFilter("Images|*.png;*.jpg; *.bmp")).toEqual([
      { label: "Images", patterns: ["*.png", "*.jpg", "*.bmp"] },
    ]);
    expect(parseFileFilter("")).toEqual([]);

    expect(matchesFileFilter("C:\\game\\notes.txt", "Text|*.txt")).toBe(true);
    expect(matchesFileFilter("C:\\game\\NOTES.TXT", "Text|*.txt")).toBe(true);
    expect(matchesFileFilter("C:\\game\\save.dat", "Text|*.txt")).toBe(false);
    expect(matchesFileFilter("C:\\game\\out_ds.dll", "WinAmp Output|out_*.dll")).toBe(true);
    expect(matchesFileFilter("C:\\game\\in_mp3.dll", "WinAmp Output|out_*.dll")).toBe(false);
    expect(matchesFileFilter("C:\\game\\pic.jpg", "Images|*.png;*.jpg")).toBe(true);
    expect(matchesFileFilter("C:\\game\\noext", "Text|*.txt|All|*.*")).toBe(true);
    expect(matchesFileFilter("C:\\game\\anything.bin", "")).toBe(true);
  });

  test("get_open_filename offers only filter-matching stored files and returns empty string for missing files", () => {
    const host = new NullHost();
    const storage = new MemoryStorage();
    storage.set("C:\\game\\notes.txt", "hello");
    storage.set("C:\\game\\boss.dat", "data");
    storage.set("C:\\game\\out_wave.dll", "dll");
    storage.set("C:\\game\\in_mp3.dll", "dll");
    storage.set("C:\\game\\readme", "plain");

    host.openFilenameAnswers.push(
      "notes.txt", // exists -> accepted
      "missing.txt", // does not exist -> ""
      "boss.dat", // multi-pair filter check
      "out_wave.dll", // wildcard prefix filter
      "readme", // All|*.* includes extensionless
    );

    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.r1 = get_open_filename("Text|*.txt", "");
              global.r2 = get_open_filename("Text|*.txt", "");
              global.r3 = get_open_filename("Text|*.txt|Data|*.dat", "");
              global.r4 = get_open_filename("WinAmp Output|out_*.dll", "");
              global.r5 = get_open_filename("Text|*.txt|All|*.*", "");
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx: new NullGfx(), host, storage, seed: 1 });
    g.start();

    expect(host.openFilenameCalls[0]!.existingFiles).toEqual(["C:\\game\\notes.txt"]);
    expect(host.openFilenameCalls[1]!.existingFiles).toEqual(["C:\\game\\notes.txt"]);
    expect(host.openFilenameCalls[2]!.existingFiles).toEqual(["C:\\game\\boss.dat", "C:\\game\\notes.txt"]);
    expect(host.openFilenameCalls[3]!.existingFiles).toEqual(["C:\\game\\out_wave.dll"]);
    expect(host.openFilenameCalls[4]!.existingFiles).toEqual([
      "C:\\game\\boss.dat",
      "C:\\game\\in_mp3.dll",
      "C:\\game\\notes.txt",
      "C:\\game\\out_wave.dll",
      "C:\\game\\readme",
    ]);

    expect(gval(g, "r1")).toBe("C:\\game\\notes.txt");
    expect(gval(g, "r2")).toBe("");
    expect(gval(g, "r3")).toBe("C:\\game\\boss.dat");
    expect(gval(g, "r4")).toBe("C:\\game\\out_wave.dll");
    expect(gval(g, "r5")).toBe("C:\\game\\readme");
  });

  test("get_save_filename preserves extensionless names (GM 6/7 TSaveDialog leaves DefaultExt blank)", () => {
    const host = new NullHost();
    host.saveFilenameAnswers.push("untitled", "enemy.txt", "");

    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.s1 = get_save_filename("textfiles|*.txt", "untitled");
              global.s2 = get_save_filename("textfiles|*.txt", "untitled");
              global.s3 = get_save_filename("textfiles|*.txt", "untitled");
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx: new NullGfx(), host, seed: 1 });
    g.start();

    expect(gval(g, "s1")).toBe("C:\\game\\untitled");
    expect(gval(g, "s2")).toBe("C:\\game\\enemy.txt");
    expect(gval(g, "s3")).toBe("");
  });
});

describe("unknown function at run time", () => {
  test("unimplemented GM built-in throws NotImplemented even with displayErrors=false and errorDialog=true", () => {
    for (const call of [`highscore_show(1)`, `show_video("intro.avi", 0, 0)`, `get_color(0)`]) {
      const pack = fixturePack({
        objects: { o: { events: { create: call } } },
        rooms: { r: { instances: [["o", 0, 0]] } },
      });
      pack.settings.displayErrors = false;
      pack.settings.abortOnError = false;
      const g = new Game(pack, { gfx: new NullGfx(), seed: 1, errorDialog: true });
      expect(() => g.start()).toThrow(NotImplemented);
    }
  });

  test("non-built-in unknown function raises GM's own GmlError (not NotImplemented)", () => {
    const pack = fixturePack({
      objects: { o: { events: { create: `totally_not_a_gm_fn(1, 2);` } } },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    // Headless (errorDialog=false): throws GmlError, NOT NotImplemented.
    let caught: unknown;
    try {
      new Game(pack, { gfx: new NullGfx(), seed: 1 }).start();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(GmlError);
    expect(caught).not.toBeInstanceOf(NotImplemented);
    expect((caught as Error).message).toContain("Unknown function or script: totally_not_a_gm_fn");

    // Browser (errorDialog=true, displayErrors=true): opens GM error box rather than crashing runner.
    const gDlg = new Game(pack, { gfx: new NullGfx(), seed: 1, errorDialog: true });
    gDlg.start();
    expect(gDlg.dialogs.isOpen).toBe(true);
    expect(gDlg.dialogs.active?.text).toContain("Unknown function or script: totally_not_a_gm_fn");

    // Ignored errors (displayErrors=false, abortOnError=false): handled as a normal GML error.
    pack.settings.displayErrors = false;
    pack.settings.abortOnError = false;
    const gIgn = new Game(pack, { gfx: new NullGfx(), seed: 1, errorDialog: true });
    gIgn.start();
    expect(gIgn.dialogs.isOpen).toBe(false);
    expect(gIgn.ignoredErrorCount).toBe(1);
    expect(gIgn.errorLast).toContain("Unknown function or script: totally_not_a_gm_fn");
  });
});
