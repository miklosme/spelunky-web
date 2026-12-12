import { describe, expect, test } from "bun:test";
import { fixturePack, global } from "./fixture.ts";
import { Game } from "./game.ts";
import { MemoryStorage, NullGfx } from "./ports.ts";
import { NotImplemented } from "./values.ts";

describe("size-only included files (omitted DLL and music bytes)", () => {
  test("preserves existence, search, size, copy/rename, delete/re-export and discard without bytes", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.exists = file_exists("fmod.dll")
              global.exists_upper = file_exists("FMOD.DLL")
              global.found = file_find_first("*.dll", 0)
              file_find_close()

              var f;
              f = file_bin_open("fmod.dll", 0)
              global.sz = file_bin_size(f)
              file_bin_close(f)

              // Closing a handle on a size-only file does not clobber its metadata.
              f = file_bin_open("fmod.dll", 2)
              global.sz_after_close = file_bin_size(f)
              file_bin_close(f)

              file_copy("fmod.dll", "fmod_copy.dll")
              f = file_bin_open("fmod_copy.dll", 0)
              global.copy_sz = file_bin_size(f)
              file_bin_close(f)

              file_rename("fmod_copy.dll", "fmod_moved.dll")
              global.copy_gone = file_exists("fmod_copy.dll")
              f = file_bin_open("fmod_moved.dll", 0)
              global.moved_sz = file_bin_size(f)
              file_bin_close(f)

              file_delete("fmod.dll")
              global.after_delete = file_exists("fmod.dll")
              export_include_file("fmod.dll")
              global.after_reexport = file_exists("fmod.dll")
              f = file_bin_open("fmod.dll", 0)
              global.reexport_sz = file_bin_size(f)
              file_bin_close(f)

              file_delete("fmod.dll")
              discard_include_file("fmod.dll")
              export_include_file("fmod.dll")
              global.after_discard = file_exists("fmod.dll")
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.includedFiles = [
      {
        name: "fmod.dll",
        exportKind: 2,
        exportFolder: "",
        overwrite: true,
        removeAtEnd: false,
        size: 162816,
      },
    ];
    const g = new Game(pack, { gfx: new NullGfx(), storage: new MemoryStorage(), seed: 1 });
    g.start();

    expect(global(g, "exists")).toBe(1);
    expect(global(g, "exists_upper")).toBe(1);
    expect(global(g, "found")).toBe("fmod.dll");
    expect(global(g, "sz")).toBe(162816);
    expect(global(g, "sz_after_close")).toBe(162816);
    expect(global(g, "copy_sz")).toBe(162816);
    expect(global(g, "copy_gone")).toBe(0);
    expect(global(g, "moved_sz")).toBe(162816);
    expect(global(g, "after_delete")).toBe(0);
    expect(global(g, "after_reexport")).toBe(1);
    expect(global(g, "reexport_sz")).toBe(162816);
    expect(global(g, "after_discard")).toBe(0);
  });

  test("reading bytes of an omitted included file throws NotImplemented", () => {
    const makeGame = (code: string) => {
      const pack = fixturePack({
        objects: { o: { events: { create: code } } },
        rooms: { r: { instances: [["o", 0, 0]] } },
      });
      pack.includedFiles = [
        { name: "fmod.dll", exportKind: 2, exportFolder: "", overwrite: true, removeAtEnd: false, size: 162816 },
      ];
      return new Game(pack, { gfx: new NullGfx(), storage: new MemoryStorage(), seed: 1 });
    };

    expect(() => {
      const g = makeGame(`var f; f = file_bin_open("fmod.dll", 0); file_bin_read_byte(f);`);
      g.start();
    }).toThrow(NotImplemented);

    expect(() => {
      const g = makeGame(`file_text_open_read("fmod.dll");`);
      g.start();
    }).toThrow(NotImplemented);
  });
});
