import { describe, expect, test } from "bun:test";
import { normalizeProgramPath } from "./builtins/process.ts";
import { fixturePack } from "./fixture.ts";
import { Game } from "./game.ts";
import { NullGfx, NullHost } from "./ports.ts";

describe("execute_program and escCloseGame", () => {
  test("normalizeProgramPath strips working_directory, quotes and slashes", () => {
    expect(normalizeProgramPath('C:\\game\\games\\trash.exe')).toBe("games/trash.exe");
    expect(normalizeProgramPath('"C:\\Game\\GAMES\\Trash.EXE"')).toBe("games/trash.exe");
    expect(normalizeProgramPath("./games\\blockon.exe")).toBe("games/blockon.exe");
    expect(normalizeProgramPath("/games//evac.exe")).toBe("games/evac.exe");
  });

  test("blocking execute_program finishes calling event, holds launcher, then resumes", () => {
    const pack = fixturePack({
      objects: {
        launcher: {
          events: {
            create: "global.after = 0; global.steps = 0; global.draws = 0;",
            press13: `
              execute_program(working_directory + "\\games\\child.exe", 0, 1);
              global.after = 1;
            `,
            step: "global.steps += 1;",
            draw: "global.draws += 1;",
          },
        },
      },
      rooms: { main: { instances: [["launcher", 0, 0]] } },
    });

    let resume: (() => void) | null = null;
    const calls: { prog: string; arg: string; wait: boolean }[] = [];
    const host = new (class extends NullHost {
      override executeProgram(prog: string, arg: string, wait: boolean, onDone: () => void): boolean {
        calls.push({ prog, arg, wait });
        if (normalizeProgramPath(prog) !== "games/child.exe") return false;
        resume = onDone;
        return true;
      }
    })();

    const game = new Game(pack, { gfx: new NullGfx(), host });
    game.start();
    game.step();
    expect(game.globals.steps).toBe(1);
    expect(game.globals.draws).toBe(2);

    // Pressing Enter triggers execute_program(..., 0, 1) during KEYPRESS.
    game.keyDown(13);
    game.step();
    expect(calls).toEqual([{ prog: "C:\\game\\games\\child.exe", arg: "", wait: true }]);
    // Calling event ran to completion, but subsequent phases of that step (step, draw) were held.
    expect(game.globals.after).toBe(1);
    expect(game.globals.steps).toBe(1);
    expect(game.globals.draws).toBe(2);
    expect(game.waitingForProgram).toBe(true);

    // While waiting, steps and input are ignored.
    const stepsBefore = game.steps;
    game.keyDown(13);
    game.step();
    game.advance(0.5);
    expect(game.steps).toBe(stepsBefore);
    expect(game.globals.steps).toBe(1);

    // When the child finishes, the launcher resumes cleanly.
    expect(resume).not.toBeNull();
    resume!();
    expect(game.waitingForProgram).toBe(false);

    game.step();
    expect(game.globals.steps).toBe(2);
    expect(game.globals.draws).toBe(3);
    expect(calls.length).toBe(1);
  });

  test("unmapped or empty execute_program fails silently without holding", () => {
    const pack = fixturePack({
      objects: {
        launcher: {
          events: {
            create: "global.ran = 0;",
            step: `
              execute_program("", 0, 1);
              execute_program("games\\missing.exe", "", 1);
              global.ran += 1;
            `,
          },
        },
      },
      rooms: { main: { instances: [["launcher", 0, 0]] } },
    });

    const host = new NullHost();
    const game = new Game(pack, { gfx: new NullGfx(), host });
    game.start();
    game.step();
    expect(game.waitingForProgram).toBe(false);
    expect(game.globals.ran).toBe(1);
    expect(host.executedPrograms).toEqual([{ prog: "games\\missing.exe", arg: "", wait: true }]);
  });

  test("non-blocking execute_program (wait=0) does not hold the launcher", () => {
    const pack = fixturePack({
      objects: {
        launcher: {
          events: {
            create: "global.steps = 0;",
            step: `
              if (global.steps == 0) execute_program("games\\bg.exe", "-v", 0);
              global.steps += 1;
            `,
          },
        },
      },
      rooms: { main: { instances: [["launcher", 0, 0]] } },
    });

    const launched: string[] = [];
    const host = new (class extends NullHost {
      override executeProgram(prog: string, _arg: string, wait: boolean): boolean {
        launched.push(`${prog}:${wait}`);
        return true;
      }
    })();

    const game = new Game(pack, { gfx: new NullGfx(), host });
    game.start();
    game.step();
    expect(game.waitingForProgram).toBe(false);
    game.step();
    expect(game.globals.steps).toBe(2);
    expect(launched).toEqual(["games\\bg.exe:false"]);
  });

  test("escCloseGame ends the game when Escape is pressed", () => {
    const pack = fixturePack({
      objects: { obj: { events: { create: "global.x = 1;" } } },
      rooms: { main: { instances: [["obj", 0, 0]] } },
    });
    pack.settings.escCloseGame = true;
    let ended = false;
    const game = new Game(pack, { gfx: new NullGfx(), onEnd: () => (ended = true) });
    game.start();
    game.step();
    expect(ended).toBe(false);
    game.keyDown(27);
    game.step();
    expect(ended).toBe(true);
    expect(game.ended).toBe(true);
  });
});
