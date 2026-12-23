import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createContext } from "../src/context.mjs";
import { removeWorkspace } from "../src/commands/rm.mjs";
import { doctor } from "../src/commands/doctor.mjs";
import { claimTrash, emptyTrash, emptyingPid, moveToTrash, releaseTrash, startEmptying, trashEntries } from "../src/trash.mjs";
import { tmpdir } from "node:os";
import { makeRepo, nk, sh, tempDir, write } from "./helpers.mjs";

const emptier = fileURLToPath(new URL("../src/empty-trash.mjs", import.meta.url));

function setup(t) {
  const root = tempDir(t);
  const home = join(root, "nook-home");
  const repo = makeRepo(join(root, "demo"), { ".gitignore": "node_modules/\n" });
  const run = (args) => nk(args, { cwd: repo, home });
  assert.equal(run(["init", "--yes", "--allow-hooks"]).status, 0);
  const lines = [];
  const sink = { write: (text) => lines.push(text) };
  const ctx = () => createContext({ env: { ...process.env, NOOK_HOME: home }, cwd: repo, out: sink, err: sink });
  return { root, home, repo, run, lines, ctx, trash: join(home, "trash"), ws: (name) => join(home, "workspace", "demo", name) };
}

const noScan = () => ({ processes: [] });
const noDocker = () => ({ ok: false, out: "", err: "not installed" });

test("moving to the trash is one rename and keeps the files together", (t) => {
  const root = tempDir(t);
  const folder = join(root, "ws");
  write(folder, { "a.txt": "a\n", "node_modules/x/index.js": "x\n" });
  const dest = moveToTrash(folder, join(root, "trash"), "feature/login", { now: Date.UTC(2026, 11, 22, 14, 0, 0) });
  assert.equal(dest, join(root, "trash", "feature-login-20261222-140000"));
  assert.ok(!existsSync(folder));
  assert.equal(readFileSync(join(dest, "node_modules/x/index.js"), "utf8"), "x\n");
  write(join(root, "ws2"), { "b.txt": "b\n" });
  const second = moveToTrash(join(root, "ws2"), join(root, "trash"), "feature/login", { now: Date.UTC(2026, 11, 22, 14, 0, 0) });
  assert.equal(second, `${dest}-2`, "the same name in the same second does not collide");
});

test("another disk returns null; a held folder stops with nothing deleted", (t) => {
  const root = tempDir(t);
  const folder = join(root, "ws");
  write(folder, { "a.txt": "a\n" });
  const fail = (code) => () => {
    throw Object.assign(new Error(code), { code });
  };
  assert.equal(moveToTrash(folder, join(root, "trash"), "ws", { rename: fail("EXDEV") }), null);
  assert.throws(() => moveToTrash(folder, join(root, "trash"), "ws", { rename: fail("EBUSY") }), /a program holds a file in it\. Nothing in it was deleted/);
  assert.ok(existsSync(join(folder, "a.txt")));
});

test("emptying deletes everything but the lock; a dead process's lock is taken over", (t) => {
  const root = tempDir(t);
  const trash = join(root, "trash");
  write(join(trash, "one"), { "x/y.txt": "y\n" });
  write(join(trash, "two"), { "z.txt": "z\n" });
  assert.equal(emptyTrash(trash).length, 0);
  assert.deepEqual(trashEntries(trash), []);

  mkdirSync(trash, { recursive: true });
  writeFileSync(join(trash, ".emptying"), "999999999\n");
  assert.equal(emptyingPid(trash), null, "no such process");
  assert.ok(claimTrash(trash));
  assert.equal(emptyingPid(trash), process.pid);
  assert.ok(!claimTrash(trash, 1), "a live holder keeps it");
  releaseTrash(trash);
  assert.ok(!existsSync(join(trash, ".emptying")));
});

test("the background process empties the trash and leaves no lock", (t) => {
  const root = tempDir(t);
  const trash = join(root, "trash");
  write(join(trash, "ws-1"), { "node_modules/a/b.js": "b\n" });
  write(join(trash, "ws-2"), { "c.txt": "c\n" });
  const result = spawnSync(process.execPath, [emptier, trash], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /deleted .*ws-1/);
  assert.deepEqual(readdirSync(trash), []);
});

test("nk rm moves the folder aside, finishes at once, and the files go in the background", async (t) => {
  const { ctx, ws, repo, trash, lines } = setup(t);
  const c = ctx();
  assert.equal(nk(["-b", "feat"], { cwd: repo, home: c.paths.home }).status, 0);
  write(ws("feat"), { "node_modules/pkg/index.js": "x\n" });
  let started = 0;
  await removeWorkspace(ctx(), { name: "feat", yes: true, scan: noScan, docker: noDocker, prs: async () => ({ prs: new Map() }), empty: () => ++started > 0 });
  assert.ok(!existsSync(ws("feat")));
  assert.equal(trashEntries(trash).length, 1, "the files wait in the trash");
  assert.equal(started, 1);
  assert.match(lines.join(""), /Deleting the files in the background/);
  assert.doesNotMatch(sh("git", ["worktree", "list"], repo), /feat/);
  assert.equal(sh("git", ["branch", "--list", "feat"], repo), "");
  assert.equal(ctx().config.repos.demo.workspaces.feat, undefined);
});

test("nk rm across disks, or with --foreground, deletes the folder in place", async (t) => {
  const { ctx, ws, repo, trash } = setup(t);
  for (const name of ["far", "wait"]) assert.equal(nk(["-b", name], { cwd: repo, home: ctx().paths.home }).status, 0);
  const exdev = () => {
    throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
  };
  const options = { yes: true, scan: noScan, docker: noDocker, prs: async () => ({ prs: new Map() }), empty: () => false };
  await removeWorkspace(ctx(), { ...options, name: "far", rename: exdev });
  await removeWorkspace(ctx(), { ...options, name: "wait", foreground: true });
  for (const name of ["far", "wait"]) assert.ok(!existsSync(ws(name)));
  assert.deepEqual(trashEntries(trash), []);
  assert.doesNotMatch(sh("git", ["worktree", "list"], repo), /far|wait/);
});

test("a folder a program holds is not touched, and nk rm can finish later", async (t) => {
  const { ctx, ws, repo } = setup(t);
  assert.equal(nk(["-b", "held"], { cwd: repo, home: ctx().paths.home }).status, 0);
  write(ws("held"), { "wip.txt": "work\n" });
  const busy = () => {
    throw Object.assign(new Error("busy"), { code: "EBUSY" });
  };
  const options = { name: "held", yes: true, scan: noScan, docker: noDocker, prs: async () => ({ prs: new Map() }), empty: () => false };
  await assert.rejects(removeWorkspace(ctx(), { ...options, rename: busy }), (error) => {
    assert.match(error.message, /Nothing in it was deleted/);
    assert.match(error.message, /Already done: changes backed up to/);
    assert.match(error.message, /Next: close what uses it, then nk rm held finishes the removal$/);
    return true;
  });
  assert.equal(readFileSync(join(ws("held"), "wip.txt"), "utf8"), "work\n");
  assert.ok(ctx().config.repos.demo.workspaces.held);
  await removeWorkspace(ctx(), options);
  assert.ok(!existsSync(ws("held")));
});

test("the next nk run finishes what a killed background delete left", (t) => {
  const { home, repo, trash } = setup(t);
  write(join(trash, "left-20261222-140000"), { "node_modules/a.js": "a\n" });
  // A lock from a process that no longer runs, as a kill leaves it.
  writeFileSync(join(trash, ".emptying"), "999999999\n");
  assert.equal(nk(["ls", "--no-pr"], { cwd: repo, home }).status, 0);
  const deadline = Date.now() + 10000;
  while (trashEntries(trash).length && Date.now() < deadline) spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 100)"]);
  assert.deepEqual(trashEntries(trash), []);
});

test("nk doctor names what the trash could not delete", (t) => {
  const { trash, ctx, lines } = setup(t);
  write(join(trash, "stuck-20261222-140000"), { "a.txt": "a\n" });
  writeFileSync(join(trash, ".emptying"), `${process.pid}\n`);
  doctor(ctx(), { docker: noDocker });
  assert.match(lines.join(""), /trash: deleting 1 removed workspace folder in the background/);
  lines.length = 0;
  // No process at it any more: what is left is what it could not delete.
  writeFileSync(join(trash, ".emptying"), "999999999\n");
  doctor(ctx(), { docker: noDocker });
  assert.match(lines.join(""), /trash: 1 removed workspace folder could not be deleted in .*\(stuck-20261222-140000\); .*trash\.log says why/);
});

test("the background process does not run in nk's folder", (t) => {
  const root = tempDir(t);
  const trash = join(root, "trash");
  write(join(trash, "ws-1"), { "a.txt": "a\n" });
  let options;
  const start = (_cmd, _args, opts) => {
    options = opts;
    return { unref() {} };
  };
  assert.ok(startEmptying(trash, join(root, "logs"), { start }));
  assert.equal(options.cwd, tmpdir(), "Windows keeps a working directory from being deleted");
  assert.ok(options.detached);
});
