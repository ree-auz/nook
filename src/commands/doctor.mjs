// @ts-check
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { which } from "../agents.mjs";
import { exists, samePath } from "../home.mjs";
import { gitTry, listWorktrees, readableWorktree } from "../git.mjs";
import { unknownFile } from "./rm.mjs";
import { hint, line, useColor } from "../ui.mjs";
import { dockerCli, leftoverComposeProjects } from "../compose.mjs";
import { ciChanged, uncheckedHooks } from "./check-hooks.mjs";
import { HOOK_EVENTS, findHook, trustState } from "../hooks.mjs";
import { gitVersion, toolStatus } from "../tools.mjs";
import { emptyingPid, trashEntries } from "../trash.mjs";
import { COMPINIT_FIX, profileState, profiles, scriptPath, zshCompletion } from "./shell-init.mjs";
import { DEFAULT_PORT_BASE, ephemeralRange, inEphemeral } from "../ports.mjs";

/** nk doctor: checks only, changes nothing. Exit 1 when something is broken. */
export function doctor(ctx, { docker = dockerCli, shellProfiles = profiles, completion = zshCompletion } = {}) {
  let broken = 0;
  let warnings = 0;
  const color = useColor(ctx.out, ctx.env);
  const ok = (text) => ctx.print(`  ${line("ok", text, color)}`);
  const warn = (text) => {
    warnings++;
    ctx.print(`  ${line("warn", text, color)}`);
  };
  const bad = (text) => {
    broken++;
    ctx.print(`  ${line("fail", text, color)}`);
  };

  ctx.print("Basics");
  const [major, minor] = process.versions.node.split(".").map(Number);
  const recent = major > 20 || (major === 20 && minor >= 12);
  (recent ? ok : bad)(`node ${process.versions.node}${recent ? "" : " (need 20.12 or newer)"}`);
  const gv = gitVersion();
  if (!gv) bad("git not found");
  else (gv.major > 2 || (gv.major === 2 && gv.minor >= 20) ? ok : bad)(gv.text);
  ok(`home ${ctx.paths.home}${ctx.env.NOOK_HOME ? " (from NOOK_HOME)" : ""}`);
  const trashed = trashEntries(ctx.paths.trash);
  if (trashed.length && emptyingPid(ctx.paths.trash)) ok(`trash: deleting ${trashed.length} removed workspace folder${trashed.length === 1 ? "" : "s"} in the background`);
  else if (trashed.length)
    warn(`trash: ${trashed.length} removed workspace folder${trashed.length === 1 ? "" : "s"} could not be deleted in ${ctx.paths.trash} (${trashed.slice(0, 3).join(", ")}${trashed.length > 3 ? ", ..." : ""}); ${join(ctx.paths.logs, "trash.log")} says why. Files a container wrote as root need sudo rm -rf`);
  (exists(ctx.paths.config) ? ok : warn)(`config ${ctx.paths.config}${exists(ctx.paths.config) ? "" : " (missing; run nk init)"}`);
  const tools = toolStatus(ctx.env);
  (tools.gh === "logged in" ? ok : warn)(`gh ${tools.gh}`);
  (tools.docker === "running" ? ok : warn)(`docker ${tools.docker}`);
  const range = ephemeralRange();
  const base = ctx.config.port_base ?? DEFAULT_PORT_BASE;
  // A range that starts well above the workspace ports (Linux: 32768) leaves plenty of room below it.
  if (range && range.end >= base && range.start < base + 1000) {
    const fix = process.platform === "win32" ? "; Windows' default is 49152-65535 (as administrator: netsh int ipv4 set dynamicport tcp start=49152 num=16384, then restart)" : "";
    warn(`outgoing connections take ports ${range.start}-${range.end}, which overlaps the workspace ports from ${base}; new workspaces avoid them where they can${fix}`);
  } else if (range) ok(`outgoing connections take ports ${range.start}-${range.end}`);

  ctx.print("Shell");
  checkShell(ctx, { ok, warn, find: shellProfiles, completion });

  ctx.print("Agents");
  const agents = Object.entries(ctx.config.agents);
  if (!agents.length) warn("none recorded (nk init records them)");
  for (const [name, agent] of agents) {
    const found = agent.path && exists(agent.path) ? agent.path : which(name, ctx.env);
    (found ? ok : warn)(`${name} ${found ?? "not found"}`);
  }

  for (const [repoName, repo] of Object.entries(ctx.config.repos)) {
    ctx.print(`Repository ${repoName}`);
    if (!exists(repo.path) || !gitTry(["rev-parse", "--git-dir"], { cwd: repo.path }).ok) {
      bad(`${repo.path} is not a git repository`);
      continue;
    }
    ok(repo.path);
    const shared = join(ctx.paths.shared, repoName);
    (exists(shared) ? ok : warn)(`shared folder ${shared}${exists(shared) ? "" : " (missing)"}`);
    const hooks = HOOK_EVENTS.map((event) => findHook(repo.path, event)).filter(Boolean);
    const notAllowed = hooks.filter((hook) => trustState(repo, hook) !== "trusted").length;
    const untested = uncheckedHooks(repo).length;
    const issues = [notAllowed && `${notAllowed} not allowed yet`, untested && `${untested} not tested since changed`, ciChanged(repo) && "CI changed since they were tested"].filter(Boolean);
    if (!hooks.length) ok("no hooks (nk hooks write <agent> has an agent write them)");
    else (issues.length ? warn : ok)(`hooks ${hooks.map((hook) => hook.event).join(", ")}${issues.length ? `: ${issues.join(", ")} (see nk hooks)` : ""}`);
    const worktrees = listWorktrees(repo.path);
    for (const [name, ws] of Object.entries(repo.workspaces)) {
      const known = worktrees.find((w) => samePath(w.path, ws.path));
      const label = `workspace ${name}`;
      if (!exists(ws.path)) bad(`${label} ${hint("missing", `${ws.path} is gone`, `nk rm ${name} drops its record`)}`);
      else if (!known) bad(`${label} ${hint("unknown", `${ws.path} is no longer a git worktree, so nk cannot check or back up what is in it`, `look inside; delete the folder when nothing is needed, then nk rm ${name}`)}`);
      else if (known.prunable || !readableWorktree(ws.path))
        bad(`${label} ${hint(known.prunable ? "prunable" : "unknown", `git cannot read ${ws.path}${known.prunable ? ` (${known.prunable})` : ""}`, `nk rm ${name} repairs it before removing; to keep it, git worktree repair ${ws.path}`)}`);
      else if (known.branch !== (ws.branch ?? name)) warn(`${label} ${hint("other branch", `checked out ${known.branch ?? "detached HEAD"}`)}`);
      else if (inEphemeral(ws.port, range)) warn(`${label} ${hint("ports at risk", `${ws.port}-${ws.port + 9} are among those outgoing connections take, so one may be in use by another program`)}`);
      else ok(`workspace ${name}`);
    }
    const dir = join(ctx.paths.workspaces, repoName);
    if (tools.docker === "running")
      for (const project of leftoverComposeProjects(dir, worktrees.map((w) => w.path), docker))
        warn(`Compose project ${project.name} ${hint("left behind", `started in ${project.dir}, which is no longer a workspace`, `docker compose -p ${project.name} down --volumes`)}`);
    if (exists(dir))
      for (const entry of readdirSync(dir)) {
        if (repo.workspaces[entry]) continue;
        const path = join(dir, entry);
        // A git worktree nk did not create, a folder left behind when a removal failed halfway, or one somebody put here.
        let unknown;
        if (worktrees.some((w) => samePath(w.path, path))) warn(`${path} ${hint("not made by nk", "a git worktree another tool made", `git worktree remove ${path}`)}`);
        else if (!statSync(path).isDirectory()) continue;
        else if ((unknown = unknownFile(path))) warn(`${path} ${hint("unknown folder", `not a workspace, and it holds files nk does not know (${unknown}); nk clean leaves it`, "delete it yourself when nothing in it is needed")}`);
        else warn(`${path} ${hint("leftover", "not a workspace, only what an earlier removal left", "nk clean deletes it")}`);
      }
  }

  const notes = warnings ? `, ${warnings} warning(s)` : "";
  ctx.print(broken ? `${broken} problem(s) found${notes}` : `No problems found${notes}`);
  return broken ? 1 : 0;
}

/** nks in the login shell's profile, and zsh's completion system that nk's Tab completion needs. */
function checkShell(ctx, { ok, warn, find, completion }) {
  const targets = find({ env: ctx.env });
  if (!targets.length) {
    ctx.print(`  nks: no profile for this shell${ctx.env.SHELL ? ` (${ctx.env.SHELL})` : ""}; nk shell-init <shell> prints the function`);
    return;
  }
  for (const { shell, file } of targets) {
    const state = profileState(file, shell, ctx.paths.home, ctx.env.HOME);
    const script = scriptPath(ctx.paths.home, shell);
    if (state === "missing") warn(`nks is not in ${file} (nk shell-init --install adds one line)`);
    else if (state === "old") warn(`${file} holds the whole nks function an older nk wrote; nk shell-init --install turns it into one line`);
    else if (state === "outdated") warn(`nk's line in ${file} loads a file from another nk home; nk shell-init --install fixes it`);
    else if (!exists(script)) warn(`${file} loads ${script}, which is missing; nk shell-init --install writes it again`);
    else ok(`nks: ${file} loads ${script}`);
    if (shell === "zsh" && state !== "missing" && completion(ctx.env) === "off")
      warn(`Tab completion for nk is off: nothing in ${file} turns on zsh's completion system. Add this line above nk's: ${COMPINIT_FIX}`);
  }
}
