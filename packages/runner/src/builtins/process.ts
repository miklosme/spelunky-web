import type { Builtin } from "../interp.ts";
import { argFlag as flag, argStr as str } from "../values.ts";

/**
 * Normalizes a Windows/Game Maker program path relative to `workingDirectory` for bundle lookup.
 * Strips surrounding quotes, converts backslashes to forward slashes, removes a leading
 * `workingDirectory` prefix (case-insensitively), and lowercases the result.
 */
export function normalizeProgramPath(prog: string, workingDirectory = "C:\\game"): string {
  let s = prog.trim().replace(/^"(.*)"$/, "$1").replace(/\\/g, "/");
  const wd = workingDirectory.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (s.toLowerCase().startsWith(`${wd}/`)) s = s.slice(wd.length + 1);
  return s.replace(/^\.?\//, "").replace(/\/+/g, "/").toLowerCase();
}

/**
 * Process launching built-ins (`execute_program`).
 *
 * In Game Maker 6/7 (Win32 `CreateProcess`), launching a missing or empty program path does not
 * raise a fatal error: `CreateProcess` returns FALSE, `WaitForSingleObject` is skipped, and the
 * game continues (unlike OpenGMK, which maps Rust `Command::spawn` errors to `FunctionError`).
 *
 * Because the GML interpreter is synchronous, a blocking launch (`wait` truthy) lets the calling
 * event finish, then holds the launcher until the host signals that the child program has ended.
 */
export const functions: Record<string, Builtin> = {
  execute_program: (g, _f, a) => {
    const prog = str(a, 0);
    const arg = str(a, 1);
    const wait = flag(a, 2);
    g.requestProgram(prog, arg, wait);
    return 0;
  },
};
