import { NookError } from "../errors.mjs";
import { baseRef, remoteUrl } from "../git.mjs";
import { githubPrs } from "../forge.mjs";
import { localState } from "../status.mjs";
import { fitColumns, hint, useColor } from "../ui.mjs";
import { branchOf, repoFromCwd, repoWorkspaces } from "../context.mjs";
import { exists, isInside } from "../home.mjs";

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  return rows.map((row) => row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]))).join("  "));
}

/** How many workspaces git reads at the same time: more gains little and loads the disk. */
const AT_ONCE = 6;

/** Runs `fn` on every item, at most `limit` at a time, keeping the order. */
async function each(list, limit, fn) {
  const results = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      results[i] = await fn(list[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return results;
}

/**
 * Every workspace with its local state and, when gh can tell, its PR.
 * GitHub is asked first and git reads the workspaces while it answers.
 * `prs: false` leaves GitHub out. `timing` is how long each took, in ms.
 *
 * @param {any} ctx
 * @param {{ repo?: string, prs?: Function | false }} [options]
 */
export async function collect(ctx, { repo: repoFlag, prs: lookup = githubPrs } = {}) {
  const only = repoFlag ?? repoFromCwd(ctx);
  if (only && !ctx.config.repos[only]) throw new NookError(`Unknown repository "${only}"`);
  const repos = Object.entries(ctx.config.repos).filter(([name]) => !only || name === only);
  const started = Date.now();
  let ghDone = started;
  const asked = Promise.all(repos.map(([, repo]) => (lookup && remoteUrl(repo.path) ? lookup(repo.path, ctx.env) : { prs: null }))).then((result) => {
    ghDone = Date.now();
    return result;
  });
  const rows = repos.flatMap(([repoName, repo], i) => {
    const base = baseRef(repo.path, repo.default_branch);
    return repoWorkspaces(repoName, repo).map((item) => ({ ...item, branch: branchOf(item.name, item.ws), base, repoIndex: i }));
  });
  const local = await each(rows, AT_ONCE, (row) => localState(row.repo.path, row.ws.path, row.main ? null : row.branch, row.base));
  const gitDone = Date.now();
  const fetched = await asked;
  const problems = new Set();
  for (const { error } of fetched) if (error) problems.add(error);
  const items = rows.map(({ repoIndex, ...row }, i) => {
    const pr = row.main || !row.branch ? null : (fetched[repoIndex].prs?.get(row.branch) ?? null);
    return { ...row, changes: local[i].changes, commits: local[i].commits, last: local[i].last, remote: local[i].remote, pr };
  });
  return { items, problems: [...problems], timing: { git: gitDone - started, gh: lookup ? ghDone - started : null, total: Date.now() - started } };
}

const portsText = (ws) => (Number.isInteger(ws.port) ? `${ws.port}-${ws.port + 9}` : "-");

export function changesText(n, path) {
  // No count: the folder is gone, or it is there and git cannot read it (a removal that stopped halfway),
  // so what changed in it is unknown.
  if (n === null) return exists(path) ? "unknown" : "missing";
  return n ? `${n} changed` : "clean";
}

export function commitsText(c) {
  if (!c) return "";
  return [c.ahead && `↑${c.ahead}`, c.behind && `↓${c.behind}`].filter(Boolean).join(" ");
}

/** How long ago, in the largest unit that fits: 40s, 5m, 3h, 2d, 6w, then the date. */
export function ago(seconds, now = Date.now()) {
  const s = Math.max(0, Math.round(now / 1000 - seconds));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 14 * 86400) return `${Math.floor(s / 86400)}d ago`;
  if (s < 60 * 86400) return `${Math.floor(s / (7 * 86400))}w ago`;
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

const SUBJECT = 40;

/** The newest commit: when, and the first words of its message. */
export function lastText(last, now = Date.now()) {
  if (!last) return "";
  const subject = last.subject.length > SUBJECT ? `${last.subject.slice(0, SUBJECT - 3)}...` : last.subject;
  return `${ago(last.time, now)}  ${subject}`;
}

/**
 * How the branch stands with its remote copy, in words. A branch never pushed
 * says so once it has commits of its own; before that there is nothing to push.
 * One with a PR was pushed: GitHub usually deletes the remote branch on merge.
 */
export function remoteText(remote, commits, pr = null) {
  if (!remote) return commits?.ahead && !pr ? "not pushed" : "";
  const parts = [remote.ahead && `${remote.ahead} to push`, remote.behind && `${remote.behind} to pull`].filter(Boolean);
  return parts.length ? parts.join(", ") : "pushed";
}

export function prText(pr) {
  if (!pr) return "";
  return `#${pr.number} ${pr.state}${pr.ci ? ` ${pr.ci}` : ""}`;
}

/** The gutter, as in worktrunk: ^ main checkout, @ where you are, + another worktree. */
export function markOf(ctx, items, item) {
  const here = isInside(ctx.cwd, item.ws.path) && !items.some((o) => o !== item && o.ws.path.length > item.ws.path.length && isInside(ctx.cwd, o.ws.path));
  return here ? "@" : item.main ? "^" : "+";
}

/** nk ls [--json] [--no-pr] [--timing] */
export async function listWorkspaces(ctx, { repo: repoFlag, json = false, prs, "no-pr": noPr = false, timing: showTiming = false } = {}) {
  const { items, problems, timing } = await collect(ctx, { repo: repoFlag, prs: noPr ? false : prs });
  // On stderr, so --json output stays as it is.
  const timed = () => showTiming && ctx.info(`Took ${timing.total} ms: git ${timing.git} ms${timing.gh === null ? "" : `, GitHub ${timing.gh} ms (at the same time)`}`);
  if (json) {
    const data = items.map(({ name, branch, repoName, ws, base, changes, commits, pr, main, managed, last, remote }) => ({
      name,
      branch,
      main,
      managed,
      locked: Boolean(ws.locked),
      repo: repoName,
      path: ws.path,
      port: ws.port ?? null,
      base,
      changes,
      ahead: commits?.ahead ?? null,
      behind: commits?.behind ?? null,
      pr,
      last_commit: last ? { time: new Date(last.time * 1000).toISOString(), subject: last.subject } : null,
      remote: remote ? { to_push: remote.ahead, to_pull: remote.behind } : null,
    }));
    ctx.print(JSON.stringify(data, null, 2));
    timed();
    return 0;
  }
  if (!items.length) {
    ctx.info("No repositories yet. Run nk init inside one");
    return 0;
  }
  const mark = (item) => markOf(ctx, items, item);
  const rows = [["", "NAME", "REPO", "PORTS", "CHANGES", "BASE", "REMOTE", "PR", "LAST COMMIT", "PATH"]];
  for (const item of items) {
    const name = item.ws.locked ? `${item.name} (locked)` : item.name;
    rows.push([
      mark(item),
      name,
      item.repoName,
      portsText(item.ws),
      changesText(item.changes, item.ws.path),
      commitsText(item.commits),
      remoteText(item.remote, item.commits, item.pr),
      prText(item.pr),
      lastText(item.last),
      item.ws.path,
    ]);
  }
  // A narrow terminal gets the state columns whole; the path goes first, as nk switch <name> prints it.
  const fitted = fitColumns(rows, ctx.out?.isTTY ? ctx.out.columns : 0, ["PATH", "PORTS", "REPO", "LAST COMMIT", "BASE", "REMOTE"]);
  const lines = table(fitted.rows);
  // Merged rows are dimmed, as worktrunk does for branches that are safe to delete.
  const dim = useColor(ctx.out, ctx.env);
  items.forEach((item, i) => {
    if (dim && item.pr?.state === "merged") lines[i + 1] = `\x1b[2m${lines[i + 1]}\x1b[0m`;
  });
  ctx.print(lines.join("\n"));

  const workspaces = items.filter((item) => !item.main);
  const changed = workspaces.filter((item) => item.changes).length;
  const merged = workspaces.filter((item) => item.pr?.state === "merged").length;
  const outside = workspaces.filter((item) => !item.managed).length;
  const parts = [`Showing ${plural(workspaces.length, "workspace")} and the main checkout`];
  if (outside) parts.push(`${outside} made by other tools`);
  if (changed) parts.push(`${changed} with changes`);
  if (merged) parts.push(`${merged} merged (nk clean removes them)`);
  ctx.info(parts.join(", "));
  if (fitted.dropped.length) ctx.info(`Left out to fit the terminal: ${fitted.dropped.join(", ")}. nk ls --json has them all; nk switch <name> prints a path`);
  for (const problem of problems) ctx.warn(hint("PR status unknown", problem, "nk doctor checks gh; nk ls --no-pr skips GitHub"));
  timed();
  return 0;
}
