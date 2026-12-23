import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { backupDir, createBackup, inspectWorkspace, mergedHow, needsBackup } from "../src/backup.mjs";
import { makeRepo, sh, tempDir, write } from "./helpers.mjs";

const commit = (cwd, message) =>
  sh("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-qam", message], cwd);

test("reports changes, unpushed commits and unmerged branches, then backs them up", (t) => {
  const root = tempDir(t);
  const repo = makeRepo(join(root, "demo"), { "a.txt": "a\n" });
  const ws = join(root, "ws");
  sh("git", ["worktree", "add", "-q", "-b", "feature", ws, "main"], repo);

  let state = inspectWorkspace({ repo, path: ws, branch: "feature", base: "main" });
  assert.deepEqual([state.changes, state.unpushed, state.merged], [[], [], true]);
  assert.equal(needsBackup(state), false);

  write(ws, { "a.txt": "a2\n" });
  commit(ws, "work");
  write(ws, { "a.txt": "a3\n", "new.txt": "n\n" });
  state = inspectWorkspace({ repo, path: ws, branch: "feature", base: "main" });
  assert.equal(state.changes.length, 2);
  assert.equal(state.unpushed.length, 1);
  assert.equal(state.merged, false);
  assert.equal(needsBackup(state), true);

  const dir = createBackup({ repo, path: ws, branch: "feature", base: "main", state, dir: backupDir(join(root, "backup"), "feature") });
  assert.match(readFileSync(join(dir, "changes.patch"), "utf8"), /a3/);
  assert.equal(readFileSync(join(dir, "untracked", "new.txt"), "utf8"), "n\n");
  assert.ok(existsSync(join(dir, "commits.bundle")));
  assert.match(sh("git", ["bundle", "list-heads", join(dir, "commits.bundle")], repo), /refs\/heads\/feature/);
  assert.notEqual(backupDir(join(root, "backup"), "feature"), dir, "a second backup gets its own folder");
});

test("knows a squash, a rebase or the same content as merged without GitHub; real work is not", (t) => {
  const root = tempDir(t);
  const repo = makeRepo(join(root, "demo"), { "a.txt": "a\n", "b.txt": "b\n" });
  const git = (args, cwd = repo) => sh("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], cwd);
  const branch = (name, edits) => {
    git(["checkout", "-q", "-b", name, "main"]);
    for (const [file, text] of edits) {
      write(repo, { [file]: text });
      git(["commit", "-qam", `${name} ${file}`]);
    }
    git(["checkout", "-q", "main"]);
  };
  // Two commits, squashed into one on main, then main moves on.
  branch("squashed", [["a.txt", "a2\n"], ["b.txt", "b2\n"]]);
  git(["merge", "-q", "--squash", "squashed"]);
  git(["commit", "-qm", "squash"]);
  write(repo, { "c.txt": "c\n" });
  git(["add", "c.txt"]);
  git(["commit", "-qm", "later"]);
  // One commit, picked onto main as a rebase merge does.
  branch("rebased", [["c.txt", "c2\n"]]);
  write(repo, { "d.txt": "d\n" });
  git(["add", "d.txt"]);
  git(["commit", "-qm", "main moves on"]);
  git(["cherry-pick", "rebased"]);
  // Work main does not have, and a branch whose change main undid since.
  branch("open", [["b.txt", "b3\n"]]);

  assert.equal(mergedHow(repo, "squashed", "main"), "squash");
  assert.equal(mergedHow(repo, "rebased", "main"), "squash", "the merge would change nothing either");
  assert.equal(mergedHow(repo, "open", "main"), null);
  assert.equal(mergedHow(repo, "main", "main"), "ancestor");
  assert.equal(mergedHow(repo, "gone", "main"), "ancestor", "a branch that is gone has nothing to lose");

  // The same files on both sides, with a history of their own.
  git(["checkout", "-q", "--orphan", "copy"]);
  git(["commit", "-qm", "same files, other history"]);
  git(["checkout", "-q", "main"]);
  assert.equal(mergedHow(repo, "copy", "main"), "same content");
  assert.equal(inspectWorkspace({ repo, path: join(root, "none"), branch: "squashed", base: "main" }).merged, true);
});

test("a squash that a simulated merge cannot see (main changed the same file since) is found by its patch-id", (t) => {
  const root = tempDir(t);
  const repo = makeRepo(join(root, "demo"), { "a.txt": "a\n", "b.txt": "b\n" });
  const git = (args) => sh("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], repo);
  git(["checkout", "-q", "-b", "two"]);
  write(repo, { "a.txt": "a2\n" });
  git(["commit", "-qam", "one"]);
  write(repo, { "b.txt": "b2\n" });
  git(["commit", "-qam", "two"]);
  git(["checkout", "-q", "main"]);
  // main changes a.txt again after the squash, so a simulated merge would no longer equal main.
  git(["merge", "-q", "--squash", "two"]);
  git(["commit", "-qm", "squash"]);
  write(repo, { "a.txt": "a3\n" });
  git(["commit", "-qam", "after"]);
  assert.equal(mergedHow(repo, "two", "main"), "squash");
});
