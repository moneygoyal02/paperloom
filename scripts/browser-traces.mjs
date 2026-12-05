// What a browser under test writes into Windows for itself, and taking it away again.
//
// Found on 5 December 2026: the copy of Firefox the desktop verification drives had added itself to the
// visitor's Start menu and to the programs that start with Windows, from profiles made for a test. A
// profile of Firefox 161 takes its first run as an installation (scripts/verify-desktop.mjs holds the
// settings that keep it from that). This module is the second line: what a browser adds while the
// verification runs it is removed when the browser is closed - and only that: an entry that was there
// before, or that names another program, is left alone. The verification uses it for Firefox only. The
// other browsers it drives are installed ones, which the person at the computer may be using while a test
// runs: what is written for their folder in that time cannot be told from what the test caused.
//
// It looks at two places, for the folder of the program that is tested:
//   - the shortcuts directly in the Start menu of the user (not those of all users, which need rights
//     a test does not have);
//   - the values of HKCU\Software\Microsoft\Windows\CurrentVersion\Run.
// It does not look at the task scheduler: Firefox registers its task for updates only from its default
// profile, which the verification never uses.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

/** The folder of the Start menu where a program puts a shortcut for one user. */
export function startMenuPrograms() {
  return join(process.env.APPDATA ?? "", "Microsoft", "Windows", "Start Menu", "Programs");
}

/** The values of the Run key of the user, as { name, command }. Empty where there is no such key. */
export function runValues() {
  const listed = spawnSync("reg", ["query", RUN_KEY], { encoding: "utf8", windowsHide: true });
  const values = [];
  for (const line of (listed.stdout ?? "").split(/\r?\n/)) {
    const match = /^\s{4}(.+?)\s{4}REG_(?:EXPAND_)?SZ\s{4}(.*)$/.exec(line);
    if (match) {
      values.push({ name: match[1], command: match[2] });
    }
  }
  return values;
}

/** Whether the bytes of a shortcut name a path. A shortcut holds its target as one-byte and as two-byte text. */
function shortcutNames(bytes, path) {
  const wanted = path.toLowerCase();
  return [bytes.toString("latin1"), bytes.toString("utf16le"), bytes.subarray(1).toString("utf16le")].some((text) => text.toLowerCase().includes(wanted));
}

/**
 * What Windows holds for the program at `executable`: shortcuts in the Start menu of the user and values
 * that start it with Windows. `places` replaces where is looked, for tests.
 */
export function tracesInWindows(executable, places = {}) {
  if (process.platform !== "win32" && !places.programs) {
    return [];
  }
  const folder = dirname(executable).replaceAll("/", "\\");
  const programs = places.programs ?? startMenuPrograms();
  const found = [];
  if (existsSync(programs)) {
    for (const name of readdirSync(programs)) {
      const path = join(programs, name);
      if (name.toLowerCase().endsWith(".lnk") && shortcutNames(readFileSync(path), folder)) {
        found.push({ kind: "shortcut", name, path });
      }
    }
  }
  for (const value of places.runValues ?? runValues()) {
    if (value.command.toLowerCase().includes(folder.toLowerCase())) {
      found.push({ kind: "run", name: value.name });
    }
  }
  return found;
}

/**
 * Remove what is in `after` and was not in `before`; gives a sentence for each thing removed.
 * `remove` replaces how a value of the Run key is removed, for tests.
 */
export function removeNewTraces(before, after, remove = {}) {
  const known = new Set(before.map((entry) => `${entry.kind}:${entry.name.toLowerCase()}`));
  const removeRunValue = remove.runValue ?? ((name) => spawnSync("reg", ["delete", RUN_KEY, "/v", name, "/f"], { windowsHide: true }));
  const sentences = [];
  for (const entry of after) {
    if (known.has(`${entry.kind}:${entry.name.toLowerCase()}`)) {
      continue;
    }
    if (entry.kind === "shortcut") {
      rmSync(entry.path, { force: true });
      sentences.push(`added "${entry.name}" to the Start menu`);
    } else {
      removeRunValue(entry.name);
      sentences.push(`wrote itself into the start of Windows ("${entry.name}")`);
    }
  }
  return sentences;
}
