import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { emptyingPid, trashEntries } from "../src/trash.mjs";

const bin = fileURLToPath(new URL("../bin/nk.mjs", import.meta.url));

export function tempDir(t) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "nook-test-")));
  t.after(() => {
    waitForTrash(dir);
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  return dir;
}

/**
 * Waits for the background deletes nk started in a test's folder (nk rm, nk clean):
 * deleting the folder alongside them fails on Windows with ENOTEMPTY.
 */
function waitForTrash(dir, depth = 2) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    if (entry.name === "trash") {
      // A delete just started may not have taken its lock yet: give it two seconds to show up.
      const start = Date.now();
      const busy = () => {
        const pid = emptyingPid(path);
        if (pid) return pid !== process.pid;
        return trashEntries(path).length > 0 && Date.now() - start < 2000;
      };
      while (busy() && Date.now() - start < 30000) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    } else if (depth > 0) waitForTrash(path, depth - 1);
  }
}

export function sh(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

export function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** A git repository with one commit holding `files`. Uses fake data only. */
export function makeRepo(dir, files = {}) {
  mkdirSync(dir, { recursive: true });
  sh("git", ["init", "-q", "-b", "main"], dir);
  write(dir, { "README.md": "# demo\n", ...files });
  sh("git", ["add", "-A"], dir);
  sh("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "init"], dir);
  return dir;
}

export function nk(args, { cwd, home, env = {} }) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, NOOK_HOME: home, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com", ...env },
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 120000,
  });
  return { status: result.status, out: result.stdout, err: result.stderr, all: result.stdout + result.stderr };
}
