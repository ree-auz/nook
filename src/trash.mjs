// @ts-check
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NookError } from "./errors.mjs";

/**
 * Deleting a workspace folder takes long: node_modules alone can be tens of
 * thousands of files. So nk rm moves the folder into ~/nook/trash, which takes
 * one rename, and a process that outlives nk deletes it from there.
 *
 * A rename is all or nothing: when Windows refuses it because a program holds a
 * file inside, not one file was deleted. It also cannot cross disks; the caller
 * then deletes the folder in place, as before.
 */

/** The file that marks a background delete as running, with its process id. */
const LOCK = ".emptying";

/** Names of the folders waiting in the trash. */
export function trashEntries(root) {
  try {
    return readdirSync(root).filter((name) => name !== LOCK);
  } catch {
    return [];
  }
}

const stamp = (now) => new Date(now).toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");

/**
 * Moves a folder into the trash. Returns where it went, or null when it cannot
 * be renamed there (another disk) and must be deleted in place.
 */
export function moveToTrash(path, root, label, { rename = renameSync, now = Date.now() } = {}) {
  mkdirSync(root, { recursive: true });
  // Short names: a long path inside the folder must not get longer (Windows' 260-character limit).
  const short = label.replace(/[^\w.-]+/g, "-").slice(0, 40);
  let dest = join(root, `${short}-${stamp(now)}`);
  for (let n = 2; exists(dest); n++) dest = join(root, `${short}-${stamp(now)}-${n}`);
  try {
    rename(path, dest);
  } catch (error) {
    if (error.code === "EXDEV") return null;
    if (["EPERM", "EBUSY", "EACCES"].includes(error.code))
      throw new NookError(`Could not move ${path} out of the way: ${error.code}, a program holds a file in it. Nothing in it was deleted\nNext: close what uses it and run the command again`);
    throw new NookError(`Could not move ${path} to ${dest}: ${error.message}\nNext: close what uses it and run the command again`);
  }
  return dest;
}

function exists(path) {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** The process id of a background delete that is running now, or null. */
export function emptyingPid(root) {
  try {
    const pid = Number(readFileSync(join(root, LOCK), "utf8").trim());
    return pid && alive(pid) ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Deletes everything in the trash and returns the entries it could not delete,
 * with why. Runs in the background process, and in the foreground when asked.
 */
/**
 * @param {string} root
 * @param {{ log?: (text: string) => void, skip?: Set<string> }} [options]
 */
export function emptyTrash(root, options = {}) {
  const { log = () => {}, skip = new Set() } = options;
  const failed = [];
  for (const name of trashEntries(root)) {
    if (skip.has(name)) continue;
    const path = join(root, name);
    try {
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      if (exists(path)) throw new Error("still there after deleting");
      log(`deleted ${path}`);
    } catch (error) {
      failed.push({ name, error: error.message });
      log(`could not delete ${path}: ${error.message}`);
    }
  }
  return failed;
}

/**
 * Starts a process that empties the trash after nk has returned, unless one is
 * already at it or the trash is empty. Its output goes to ~/nook/logs/trash.log.
 */
export function startEmptying(root, logsDir, { start = spawn } = {}) {
  if (!trashEntries(root).length || emptyingPid(root)) return false;
  mkdirSync(logsDir, { recursive: true });
  const fd = openSync(join(logsDir, "trash.log"), "a");
  try {
    const script = fileURLToPath(new URL("./empty-trash.mjs", import.meta.url));
    // Not in nk's folder: on Windows a process's working directory cannot be deleted or renamed
    // while it runs, and that is often the repository or a workspace.
    const child = start(process.execPath, [script, root], { cwd: tmpdir(), detached: true, stdio: ["ignore", fd, fd], windowsHide: true });
    child.unref();
  } finally {
    closeSync(fd);
  }
  return true;
}

/** Claims the trash for this process. False when another live process holds it. */
export function claimTrash(root, pid = process.pid) {
  mkdirSync(root, { recursive: true });
  const lock = join(root, LOCK);
  try {
    writeFileSync(lock, `${pid}\n`, { flag: "wx" });
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  // A lock left by a process that died (killed, the machine shut down) is taken over.
  if (emptyingPid(root)) return false;
  writeFileSync(lock, `${pid}\n`);
  return true;
}

export function releaseTrash(root) {
  try {
    unlinkSync(join(root, LOCK));
  } catch {
    // already gone
  }
}
