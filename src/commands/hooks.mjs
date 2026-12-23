// @ts-check
import { join } from "node:path";
import { repoWorkspaces, resolveRepo, resolveWorkspace, workspaceEnv } from "../context.mjs";
import { NookError } from "../errors.mjs";
import { exists, isInside } from "../home.mjs";
import { toName } from "../names.mjs";
import { createPrompter } from "../prompt.mjs";
import { hook } from "./workspace.mjs";
import { useColor, line } from "../ui.mjs";
import { HOOK_EVENTS, findHook, hookCommand, hookHash, trustState } from "../hooks.mjs";
import { readFileSync } from "node:fs";
import { ciChanged } from "./check-hooks.mjs";
import { GENERATED_MARK } from "../generate-hooks.mjs";

/** nk hooks: each hook of the repository, whether it is allowed, and whether it passed nk hooks test. */
export function listHooks(ctx, { repo: repoFlag }) {
  const { name: repoName, repo } = resolveRepo(ctx, repoFlag);
  const color = useColor(ctx.out, ctx.env);
  const hooks = HOOK_EVENTS.map((event) => findHook(repo.path, event)).filter(Boolean);
  ctx.print(`Hooks of ${repoName} (${repo.path}/.nook)`);
  if (!hooks.length) {
    ctx.print(`  ${line("info", "none yet; to have an agent write them: nk hooks write <agent>", color)}`);
    return 0;
  }
  let untested = 0;
  for (const hook of hooks) {
    const trust = trustState(repo, hook);
    const tested = repo.checked?.[hook.name] === hookHash(hook.file);
    if (!tested) untested++;
    const notes = [trust === "trusted" ? "allowed" : trust === "new" ? "not allowed yet" : "changed, will ask again", tested ? "tested" : "not tested since it changed"];
    ctx.print(`  ${line(tested && trust === "trusted" ? "ok" : "warn", `${hook.event.padEnd(6)} .nook/${hook.name}  ${notes.join(", ")}`, color)}`);
  }
  if (ciChanged(repo)) {
    // nk hooks write only replaces hooks it generated; hooks written by hand are updated by hand (or by an agent).
    const generated = hooks.every((hook) => readFileSync(hook.file, "utf8").startsWith(GENERATED_MARK));
    const update = generated ? "update them with nk hooks write" : "check whether the hooks need the change (nk hooks write <agent> can help)";
    ctx.print(`  ${line("warn", `CI changed since the hooks were tested; ${update}, then nk hooks test`, color)}`);
  }
  if (untested) ctx.print(`  ${line("info", "Test them: nk hooks test", color)}`);
  return 0;
}

/** The workspace the current folder is in, or null (the main checkout is not one). */
function workspaceAtCwd(ctx, repoFlag) {
  const { name: repoName, repo } = resolveRepo(ctx, repoFlag);
  return repoWorkspaces(repoName, repo).find((item) => !item.main && exists(item.ws.path) && isInside(ctx.cwd, item.ws.path)) ?? null;
}

/**
 * nk hooks run <event> [<name>] [-n]: runs one hook in an existing workspace,
 * the current one when no name is given. For a workspace made with --no-hooks,
 * or one made before the hook was written. -n shows what would run.
 */
export async function runHookCommand(ctx, { event, name, repo: repoFlag, dryRun = false, prompter = createPrompter() }) {
  if (!HOOK_EVENTS.includes(event)) throw new NookError(`Usage: nk hooks run <${HOOK_EVENTS.join("|")}> [<name>] [-n]`);
  const target = name ? resolveWorkspace(ctx, toName(name), repoFlag) : workspaceAtCwd(ctx, repoFlag);
  if (!target) throw new NookError(`Not inside a workspace\nNext: nk hooks run ${event} <name>, or run it from the workspace's folder`);
  if (target.main) throw new NookError(`${target.ws.path} is the main checkout of ${target.repoName}; hooks run in workspaces`);
  if (!exists(target.ws.path)) throw new NookError(`${target.ws.path} is missing. Run nk doctor`);
  const found = findHook(target.repo.path, event);
  if (!found) throw new NookError(`${target.repoName} has no ${event} hook in ${join(target.repo.path, ".nook")}\nNext: nk hooks write <agent>`);
  if (dryRun) {
    const { command, args } = hookCommand(found);
    const env = workspaceEnv(ctx, target);
    ctx.info(`Would run .nook/${found.name} in ${target.ws.path}`);
    ctx.item(`command: ${[command, ...args].join(" ")}`);
    for (const key of Object.keys(env).filter((key) => key.startsWith("NOOK_")).sort()) ctx.item(`${key}=${env[key]}`);
    ctx.info(`Allowed: ${trustState(target.repo, found) === "trusted" ? "yes" : "no, nk asks first"}`);
    ctx.info("Dry run; nothing was run");
    return 0;
  }
  // create made the workspace once already; running it again must cope with what that left.
  if (event === "create") ctx.warn(`create runs again in ${target.name}: it must cope with what an earlier run left (installed packages, a database)`);
  if (event === "remove") ctx.warn(`remove runs, but ${target.name} stays; nk rm ${target.name} removes it`);
  ctx.step(`Running .nook/${found.name} in ${target.name}`);
  await hook(ctx, target, event, { prompter });
  ctx.ok(`.nook/${found.name} passed`);
  return 0;
}
