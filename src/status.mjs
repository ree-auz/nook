// @ts-check
import { exists } from "./home.mjs";
import { gitRun, gitTry } from "./git.mjs";

const AHEAD_BEHIND = (base, branch) => ["rev-list", "--left-right", "--count", `${base}...refs/heads/${branch}`];

function counts(result) {
  if (!result.ok) return null;
  const [behind, ahead] = result.out.split(/\s+/).map(Number);
  return Number.isInteger(ahead) && Number.isInteger(behind) ? { ahead, behind } : null;
}

/** The commit `ref` points to, as { time (seconds), subject }, or null. */
function lastCommit(result) {
  if (!result?.ok || !result.out) return null;
  const tab = result.out.indexOf("\t");
  const time = Number(result.out.slice(0, tab));
  return Number.isInteger(time) ? { time, subject: result.out.slice(tab + 1) } : null;
}

/**
 * How a branch stands with its remote copy: commits to push (ahead) and to pull
 * (behind). The branch's upstream when it has one, else origin/<branch> (pushed
 * without -u); null when neither exists, that is, never pushed.
 */
async function remoteState(cwd, ref, branch) {
  const upstream = await gitRun(["rev-list", "--left-right", "--count", `${ref}@{upstream}...${ref}`], { cwd });
  if (upstream.ok) return counts(upstream);
  if (!branch) return null;
  const origin = await gitRun(["rev-list", "--left-right", "--count", `refs/remotes/origin/${branch}...refs/heads/${branch}`], { cwd });
  return origin.ok ? counts(origin) : null;
}

/**
 * What nk ls shows of a workspace from git alone, read without blocking so
 * that several workspaces are read at the same time.
 * changes: uncommitted changes, or null when the folder is missing or not readable.
 * commits: what the branch has that `base` lacks (ahead) and the reverse (behind);
 * null without a branch, or when the branch does not exist.
 * last: the newest commit, { time, subject }. remote: commits to push (ahead)
 * and to pull (behind) against the remote copy, null when never pushed.
 * Without a branch (the main checkout) both are read from its HEAD.
 */
export async function localState(repo, path, branch, base) {
  const present = exists(path);
  // The main checkout, or a branch: read in the repository, so a missing folder does not matter.
  const [cwd, ref] = branch ? [repo, `refs/heads/${branch}`] : [path, "HEAD"];
  const readable = branch ? true : present;
  const [status, commits, last, remote] = await Promise.all([
    present ? gitRun(["status", "--porcelain", "--untracked-files=normal"], { cwd: path }) : null,
    branch ? gitRun(AHEAD_BEHIND(base, branch), { cwd: repo }) : null,
    readable ? gitRun(["log", "-1", "--format=%ct%x09%s", ref, "--"], { cwd }) : null,
    readable ? remoteState(cwd, branch ?? "HEAD", branch) : null,
  ]);
  const changes = status?.ok ? (status.out ? status.out.split(/\r?\n/).length : 0) : null;
  return { changes, commits: commits ? counts(commits) : null, last: lastCommit(last), remote };
}

export function branchTip(repo, branch) {
  const result = gitTry(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: repo });
  return result.ok ? result.out : null;
}

/** True when `commit` is `other` or one of its ancestors (false when either is unknown). */
export function contains(repo, other, commit) {
  if (commit === other) return true;
  return gitTry(["merge-base", "--is-ancestor", commit, other], { cwd: repo }).ok;
}
