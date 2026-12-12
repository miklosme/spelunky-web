import { describe, expect, test } from "bun:test";
import { fixturePack, global, run } from "./fixture.ts";
import { Game } from "./game.ts";
import { MemoryStorage, NullGfx } from "./ports.ts";

describe("file I/O and virtual file system", () => {
  test("directory variables follow GM6/7 Windows paths without trailing backslash", () => {
    const g = run(`
      global.wd = working_directory
      global.pd = program_directory
      global.td = temp_directory
      global.wd_exists = directory_exists(working_directory)
      global.td_exists = directory_exists(temp_directory)
    `);
    expect(global(g, "wd")).toBe("C:\\game");
    expect(global(g, "pd")).toBe("C:\\game");
    expect(global(g, "td")).toBe("C:\\temp");
    expect(global(g, "wd_exists")).toBe(1);
    expect(global(g, "td_exists")).toBe(1);
  });

  test("text files: write, read string/real, readln, eof, eoln, append, missing file", () => {
    const g = run(`
      global.missing = file_text_open_read("does_not_exist.txt")

      var f;
      f = file_text_open_write("data.txt")
      file_text_write_string(f, "Alice")
      file_text_writeln(f)
      file_text_write_real(f, 42)
      file_text_write_real(f, -3.5)
      file_text_writeln(f)
      file_text_write_string(f, "end")
      file_text_close(f)

      f = file_text_open_append("data.txt")
      file_text_writeln(f)
      file_text_write_string(f, "appended")
      file_text_close(f)

      f = file_text_open_read("DATA.TXT")
      global.eof0 = file_text_eof(f)
      global.s1 = file_text_read_string(f)
      global.eoln1 = file_text_eoln(f)
      global.s1_again = file_text_read_string(f)
      file_text_readln(f)
      global.r1 = file_text_read_real(f)
      global.r2 = file_text_read_real(f)
      file_text_readln(f)
      global.s2 = file_text_read_string(f)
      file_text_readln(f)
      global.s3 = file_text_read_string(f)
      global.eof_end = file_text_eof(f)
      file_text_close(f)
    `);
    expect(global(g, "missing")).toBe(-1);
    expect(global(g, "eof0")).toBe(0);
    expect(global(g, "s1")).toBe("Alice");
    expect(global(g, "eoln1")).toBe(1);
    // file_text_read_string does not consume the line ending.
    expect(global(g, "s1_again")).toBe("");
    expect(global(g, "r1")).toBe(42);
    expect(global(g, "r2")).toBe(-3.5);
    expect(global(g, "s2")).toBe("end");
    expect(global(g, "s3")).toBe("appended");
    expect(global(g, "eof_end")).toBe(1);
  });

  test("file_exists, file_delete, file_rename, file_copy, directory_exists, directory_create", () => {
    const g = run(`
      global.before = file_exists("a.txt")
      global.num_arg = file_exists(0)

      var f;
      f = file_text_open_write("a.txt")
      file_text_write_string(f, "hello")
      file_text_close(f)

      global.after = file_exists("A.TXT")
      global.abs = file_exists(working_directory + "\\a.txt")
      global.rel = file_exists("./sub/../a.txt")

      file_copy("a.txt", "b.txt")
      file_rename("a.txt", "c.txt")
      global.a_gone = file_exists("a.txt")
      global.b_exists = file_exists("b.txt")
      global.c_exists = file_exists("c.txt")

      // file_rename does not overwrite an existing target.
      file_rename("b.txt", "c.txt")
      global.b_still = file_exists("b.txt")

      file_delete("b.txt")
      file_delete("nonexistent.txt")
      global.b_deleted = file_exists("b.txt")

      global.dir_before = directory_exists("saves/slot1")
      directory_create("saves\\slot1")
      global.dir_after = directory_exists("SAVES\\SLOT1")
      global.dir_parent = directory_exists("saves")
    `);
    expect(global(g, "before")).toBe(0);
    expect(global(g, "num_arg")).toBe(0);
    expect(global(g, "after")).toBe(1);
    expect(global(g, "abs")).toBe(1);
    expect(global(g, "rel")).toBe(1);
    expect(global(g, "a_gone")).toBe(0);
    expect(global(g, "b_exists")).toBe(1);
    expect(global(g, "c_exists")).toBe(1);
    expect(global(g, "b_still")).toBe(1);
    expect(global(g, "b_deleted")).toBe(0);
    expect(global(g, "dir_before")).toBe(0);
    expect(global(g, "dir_after")).toBe(1);
    expect(global(g, "dir_parent")).toBe(1);
  });

  test("file_find_first, file_find_next, file_find_close and fa_* constants", () => {
    const g = run(`
      var f;
      f = file_text_open_write("Alpha.xpl") file_text_close(f)
      f = file_text_open_write("beta.xpl") file_text_close(f)
      f = file_text_open_write("other.xol") file_text_close(f)
      directory_create("maps")

      var first, second, third;
      first = file_find_first(working_directory + "\\*.xpl", fa_hidden)
      second = file_find_next()
      third = file_find_next()
      file_find_close()

      global.f1 = first
      global.f2 = second
      global.f3 = third

      global.dir_only = file_find_first(working_directory + "\\m*", fa_directory)
      file_find_close()
      global.no_dir = file_find_first(working_directory + "\\m*", 0)
      file_find_close()

      global.fa_vals = fa_readonly + fa_hidden + fa_sysfile + fa_volumeid + fa_directory + fa_archive
    `);
    expect(global(g, "f1")).toBe("Alpha.xpl");
    expect(global(g, "f2")).toBe("beta.xpl");
    expect(global(g, "f3")).toBe("");
    expect(global(g, "dir_only")).toBe("maps");
    expect(global(g, "no_dir")).toBe("");
    expect(global(g, "fa_vals")).toBe(1 + 2 + 4 + 8 + 16 + 32);
  });

  test("filename_* path manipulation", () => {
    const g = run(`
      var p;
      p = "C:\\games\\cactus\\song.xm"
      global.name = filename_name(p)
      global.path = filename_path(p)
      global.dir = filename_dir(p)
      global.drive = filename_drive(p)
      global.ext = filename_ext(p)
      global.changed = filename_change_ext(p, ".ogg")
      global.no_ext = filename_ext("C:\\dir.v1\\plain")
      global.no_drive = filename_drive("relative\\file.txt")
    `);
    expect(global(g, "name")).toBe("song.xm");
    expect(global(g, "path")).toBe("C:\\games\\cactus\\");
    expect(global(g, "dir")).toBe("C:\\games\\cactus");
    expect(global(g, "drive")).toBe("C:");
    expect(global(g, "ext")).toBe(".xm");
    expect(global(g, "changed")).toBe("C:\\games\\cactus\\song.ogg");
    expect(global(g, "no_ext")).toBe(".v1\\plain");
    expect(global(g, "no_drive")).toBe("");
  });

  test("binary files and ini files", () => {
    const g = run(`
      var b;
      b = file_bin_open("raw.bin", 2)
      file_bin_write_byte(b, 65)
      file_bin_write_byte(b, 255)
      global.bsize = file_bin_size(b)
      global.bpos = file_bin_position(b)
      file_bin_seek(b, 0)
      global.b0 = file_bin_read_byte(b)
      global.b1 = file_bin_read_byte(b)
      file_bin_rewrite(b)
      global.bafter = file_bin_size(b)
      file_bin_close(b)

      ini_open("cfg.ini")
      ini_write_string("player", "name", "cactus")
      ini_write_real("player", "best", 1234)
      ini_close()

      ini_open("cfg.ini")
      global.ini_sec = ini_section_exists("player")
      global.ini_key = ini_key_exists("player", "name")
      global.ini_name = ini_read_string("player", "name", "none")
      global.ini_best = ini_read_real("player", "best", 0)
      ini_key_delete("player", "name")
      global.ini_deleted = ini_key_exists("player", "name")
      ini_close()
    `);
    expect(global(g, "bsize")).toBe(2);
    expect(global(g, "bpos")).toBe(2);
    expect(global(g, "b0")).toBe(65);
    expect(global(g, "b1")).toBe(255);
    expect(global(g, "bafter")).toBe(0);
    expect(global(g, "ini_sec")).toBe(1);
    expect(global(g, "ini_key")).toBe(1);
    expect(global(g, "ini_name")).toBe("cactus");
    expect(global(g, "ini_best")).toBe(1234);
    expect(global(g, "ini_deleted")).toBe(0);
  });

  test("included files export according to flags and do not pollute storage", () => {
    const storage = new MemoryStorage();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.has_dll = file_exists("fmod.dll")
              global.has_music = file_exists("track.xm")
              global.has_noexport = file_exists("hidden.txt")
              global.has_temp = file_exists(temp_directory + "\\temp.txt")

              var f, i;
              f = file_text_open_read("names")
              i = 0
              while !file_text_eof(f) {
                global.n[i] = file_text_read_string(f)
                i += 1
                file_text_readln(f)
              }
              file_text_close(f)
              global.count = i
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.includedFiles = [
      { name: "fmod.dll", exportKind: 2, exportFolder: "", overwrite: false, removeAtEnd: false },
      { name: "track.xm", exportKind: 2, exportFolder: "", overwrite: false, removeAtEnd: false },
      { name: "names", exportKind: 2, exportFolder: "", overwrite: false, removeAtEnd: true, content: "Smirnov\r\nIvanov\r\n" },
      { name: "hidden.txt", exportKind: 0, exportFolder: "", overwrite: false, removeAtEnd: false, content: "secret" },
      { name: "temp.txt", exportKind: 1, exportFolder: "", overwrite: false, removeAtEnd: true, content: "tmp" },
    ];
    const game = new Game(pack, { gfx: new NullGfx(), storage, seed: 1 });
    game.start();

    expect(global(game, "has_dll")).toBe(1);
    expect(global(game, "has_music")).toBe(1);
    expect(global(game, "has_noexport")).toBe(0);
    expect(global(game, "has_temp")).toBe(1);
    expect(global(game, "count")).toBe(2);
    expect((game.globals["n"] as string[])[0]).toBe("Smirnov");
    expect((game.globals["n"] as string[])[1]).toBe("Ivanov");
    // Included files stay in the overlay and are not written to persistent storage.
    expect(storage.keys()).toEqual([]);
  });

  test("persists a written score file across two game sessions sharing storage", () => {
    const storage = new MemoryStorage();

    const writerPack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              var f;
              f = file_text_open_write("profile")
              file_text_write_string(f, "JONATAN")
              file_text_close(f)

              f = file_text_open_write("times")
              file_text_write_string(f, "12345")
              file_text_close(f)
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const session1 = new Game(writerPack, { gfx: new NullGfx(), storage, seed: 1 });
    session1.start();

    const readerPack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.has_profile = file_exists("PROFILE")
              var f;
              f = file_text_open_read("profile")
              global.name = file_text_read_string(f)
              file_text_close(f)

              f = file_text_open_read("times")
              global.besttime = file_text_read_real(f)
              file_text_close(f)
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const session2 = new Game(readerPack, { gfx: new NullGfx(), storage, seed: 1 });
    session2.start();

    expect(global(session2, "has_profile")).toBe(1);
    expect(global(session2, "name")).toBe("JONATAN");
    expect(global(session2, "besttime")).toBe(12345);
  });
});
