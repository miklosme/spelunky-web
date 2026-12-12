import type { Builtin, GlobalVar } from "../interp.ts";
import { argInt as int, argNum as num, argStr as str, type Value } from "../values.ts";

const bool = (b: boolean): number => (b ? 1 : 0);

const lastSep = (p: string): number => Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));

export const functions: Record<string, Builtin> = {
  // ---- file & directory operations -----------------------------------------------------------
  file_exists: (g, _f, a) => (typeof a[0] === "string" ? bool(g.files.fileExists(a[0])) : 0),
  file_delete: (g, _f, a) => { g.files.fileDelete(str(a, 0)); return 0; },
  file_rename: (g, _f, a) => { g.files.fileRename(str(a, 0), str(a, 1)); return 0; },
  file_copy: (g, _f, a) => { g.files.fileCopy(str(a, 0), str(a, 1)); return 0; },
  directory_exists: (g, _f, a) => (typeof a[0] === "string" ? bool(g.files.dirExists(a[0])) : 0),
  directory_create: (g, _f, a) => { g.files.dirCreate(str(a, 0)); return 0; },

  // ---- text files ----------------------------------------------------------------------------
  file_text_open_read: (g, _f, a) => g.files.textOpenRead(str(a, 0)),
  file_text_open_write: (g, _f, a) => g.files.textOpenWrite(str(a, 0)),
  file_text_open_append: (g, _f, a) => g.files.textOpenAppend(str(a, 0)),
  file_text_close: (g, _f, a) => { g.files.textClose(int(a, 0)); return 0; },
  file_text_read_string: (g, _f, a) => g.files.textReadString(int(a, 0)),
  file_text_read_real: (g, _f, a) => g.files.textReadReal(int(a, 0)),
  file_text_readln: (g, _f, a) => { g.files.textReadln(int(a, 0)); return 0; },
  file_text_write_string: (g, _f, a) => { g.files.textWriteString(int(a, 0), str(a, 1)); return 0; },
  file_text_write_real: (g, _f, a) => { g.files.textWriteReal(int(a, 0), num(a, 1)); return 0; },
  file_text_writeln: (g, _f, a) => { g.files.textWriteln(int(a, 0)); return 0; },
  file_text_eof: (g, _f, a) => bool(g.files.textEof(int(a, 0))),
  file_text_eoln: (g, _f, a) => bool(g.files.textEoln(int(a, 0))),

  // ---- legacy single-file text API -----------------------------------------------------------
  file_open_read: (g, _f, a) => { g.files.legacyOpenRead(str(a, 0)); return 0; },
  file_open_write: (g, _f, a) => { g.files.legacyOpenWrite(str(a, 0)); return 0; },
  file_open_append: (g, _f, a) => { g.files.legacyOpenAppend(str(a, 0)); return 0; },
  file_close: (g) => { g.files.legacyClose(); return 0; },
  file_read_string: (g) => g.files.legacyReadString(),
  file_read_real: (g) => g.files.legacyReadReal(),
  file_readln: (g) => { g.files.legacyReadln(); return 0; },
  file_write_string: (g, _f, a) => { g.files.legacyWriteString(str(a, 0)); return 0; },
  file_write_real: (g, _f, a) => { g.files.legacyWriteReal(num(a, 0)); return 0; },
  file_writeln: (g) => { g.files.legacyWriteln(); return 0; },
  file_eof: (g) => bool(g.files.legacyEof()),
  file_eoln: (g) => bool(g.files.legacyEoln()),

  // ---- binary files --------------------------------------------------------------------------
  file_bin_open: (g, _f, a) => g.files.binOpen(str(a, 0), int(a, 1)),
  file_bin_rewrite: (g, _f, a) => { g.files.binRewrite(int(a, 0)); return 0; },
  file_bin_close: (g, _f, a) => { g.files.binClose(int(a, 0)); return 0; },
  file_bin_size: (g, _f, a) => g.files.binSize(int(a, 0)),
  file_bin_position: (g, _f, a) => g.files.binPosition(int(a, 0)),
  file_bin_seek: (g, _f, a) => { g.files.binSeek(int(a, 0), int(a, 1)); return 0; },
  file_bin_read_byte: (g, _f, a) => g.files.binReadByte(int(a, 0)),
  file_bin_write_byte: (g, _f, a) => { g.files.binWriteByte(int(a, 0), int(a, 1)); return 0; },

  // ---- file search ---------------------------------------------------------------------------
  file_find_first: (g, _f, a) => g.files.findFirst(str(a, 0), int(a, 1)),
  file_find_next: (g) => g.files.findNext(),
  file_find_close: (g) => { g.files.findClose(); return 0; },

  // ---- filename manipulation -----------------------------------------------------------------
  filename_name: (_g, _f, a) => {
    const p = str(a, 0);
    const sep = lastSep(p);
    return sep >= 0 ? p.slice(sep + 1) : p;
  },
  filename_path: (_g, _f, a) => {
    const p = str(a, 0);
    const sep = lastSep(p);
    return sep >= 0 ? p.slice(0, sep + 1) : "";
  },
  filename_dir: (_g, _f, a) => {
    const p = str(a, 0);
    const sep = lastSep(p);
    return sep >= 0 ? p.slice(0, sep) : "";
  },
  filename_drive: (_g, _f, a) => {
    const p = str(a, 0);
    return p.length >= 2 && p[0] !== ":" && p[1] === ":" ? p.slice(0, 2) : "";
  },
  filename_ext: (_g, _f, a) => {
    const p = str(a, 0);
    const dot = p.lastIndexOf(".");
    return dot >= 0 ? p.slice(dot) : "";
  },
  filename_change_ext: (_g, _f, a) => {
    const p = str(a, 0);
    const ext = str(a, 1);
    const dot = p.lastIndexOf(".");
    return (dot >= 0 ? p.slice(0, dot) : p) + ext;
  },

  // ---- included files ------------------------------------------------------------------------
  export_include_file: (g, _f, a) => { g.files.exportIncludeFile(str(a, 0)); return 0; },
  export_include_file_location: (g, _f, a) => { g.files.exportIncludeFileLocation(str(a, 0), str(a, 1)); return 0; },
  discard_include_file: (g, _f, a) => { g.files.discardIncludeFile(str(a, 0)); return 0; },

  // ---- ini files -----------------------------------------------------------------------------
  ini_open: (g, _f, a) => { g.files.iniOpen(str(a, 0)); return 0; },
  ini_close: (g) => { g.files.iniClose(); return 0; },
  ini_read_string: (g, _f, a) => g.files.iniReadString(str(a, 0), str(a, 1), str(a, 2)),
  ini_read_real: (g, _f, a) => g.files.iniReadReal(str(a, 0), str(a, 1), num(a, 2)),
  ini_write_string: (g, _f, a) => { g.files.iniWriteString(str(a, 0), str(a, 1), str(a, 2)); return 0; },
  ini_write_real: (g, _f, a) => { g.files.iniWriteReal(str(a, 0), str(a, 1), num(a, 2)); return 0; },
  ini_key_exists: (g, _f, a) => bool(g.files.iniKeyExists(str(a, 0), str(a, 1))),
  ini_section_exists: (g, _f, a) => bool(g.files.iniSectionExists(str(a, 0))),
  ini_key_delete: (g, _f, a) => { g.files.iniKeyDelete(str(a, 0), str(a, 1)); return 0; },
  ini_section_delete: (g, _f, a) => { g.files.iniSectionDelete(str(a, 0)); return 0; },
};

export const globalVars: Record<string, GlobalVar> = {
  working_directory: { get: (g) => g.files.workingDirectory },
  program_directory: { get: (g) => g.files.programDirectory },
  temp_directory: { get: (g) => g.files.tempDirectory },
};

export const constants: [string, Value][] = [
  ["fa_readonly", 1],
  ["fa_hidden", 2],
  ["fa_sysfile", 4],
  ["fa_volumeid", 8],
  ["fa_directory", 16],
  ["fa_archive", 32],
];
