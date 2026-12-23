import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createContext } from "./context.mjs";
import { NookError } from "./errors.mjs";
import { doctor } from "./commands/doctor.mjs";
import { doctorWorkspace } from "./commands/doctor-workspace.mjs";
import { init } from "./commands/init.mjs";
import { createPrompter } from "./prompt.mjs";
import { line, useColor } from "./ui.mjs";
import { cleanWorkspaces } from "./commands/clean.mjs";
import { listWorkspaces } from "./commands/ls.mjs";
import { removeWorkspace } from "./commands/rm.mjs";
import { switchWorkspace } from "./commands/switch.mjs";
import { printShellInit, refreshScripts } from "./commands/shell-init.mjs";
import { complete } from "./commands/complete.mjs";
import { createWorkspace, openWorkspace } from "./commands/workspace.mjs";
import { writeHooks } from "./commands/write-hooks.mjs";
import { listHooks, runHookCommand } from "./commands/hooks.mjs";
import { testHooks } from "./commands/check-hooks.mjs";
import { forgetRepo } from "./commands/forget.mjs";
import { startEmptying } from "./trash.mjs";

const HELP = `nk - one home for your git worktrees

Usage:
  nk init [--yes] [--allow-hooks] [--name <short-name>]   register this repository (once per repository)
  nk -b <name> [agent] [-p <prompt>] [-y] create a workspace; start the agent if given
                                         (-y: keep the converted name without asking;
                                         --untested: start even if hooks or CI changed
                                         since nk hooks test last passed; --no-hooks: run
                                         no hook this time)
  nk <name> [agent] [-p <prompt>]         open a workspace; start the agent if given
                                         (--no-hooks: do not run the open hook)
  nk ls [--json] [--no-pr] [--timing]     list workspaces: changes, commits, PR and CI
                                         (--no-pr: do not ask GitHub, for a quick local list;
                                         --timing: also say how long git and GitHub took)
  nk switch [<name>]                      print a workspace's folder and do nothing else: no hook
                                         runs, nothing starts. Without a name: choose from a
                                         list (arrows, type to filter). To go there:
                                         cd "$(nk switch)"   PowerShell: Set-Location (nk switch)
  nk shell-init --install                 add nks to your shell's profile: nks chooses a workspace
                                         and goes to its folder (nk init offers this too)
  nk shell-init <shell>                   only print the nks function, for powershell, bash, zsh
                                         or fish
  nk rm <name>... [-n] [-y]               remove workspaces: saves uncommitted changes and unpushed
                                         commits to ~/nook/backup first, then deletes the folder
                                         (in the background) and the branch (-n: only show what
                                         would happen; -y: do not ask; --foreground: wait until
                                         the folder is deleted)
  nk clean [-n] [-y]                      remove every workspace whose work is merged, the way
                                         nk rm does, and leftover folders; keeps the rest and
                                         says why (-n: only show the list; -y: do not ask;
                                         --foreground: as for nk rm)
  nk hooks                                the repository's .nook hooks: allowed? tested?
  nk hooks write [agent]                  write the hooks from the repository's CI (GitHub Actions)
                                         and Compose file; with an agent: then starts it in the
                                         same folder to finish what they could not tell
  nk hooks test                           run this folder's hooks in a temporary workspace;
                                         fails if remove leaves anything behind
  nk hooks run <event> [<name>] [-n]      run the create, open or remove hook in an existing
                                         workspace (the one you are in without a name);
                                         -n: only show what would run
  nk forget [<short-name>] [-y]           stop knowing a repository: its registration and shared
                                         files go; the repository folder and backups stay
  nk doctor                               check nk's tools: node, git, gh, docker, agents
  nk doctor --workspace <name>            check one workspace: what a removal would touch, and
                                         what nk clean would do with it and why

Options:
  --repo <short-name>   act on another registered repository (otherwise: the one you are in)
  -- <args...>          extra arguments for the agent
Home folder: ~/nook (set NOOK_HOME to move it)`;

function version() {
  return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
}

/** Splits argv at "--": everything after it goes to the agent untouched. */
function splitExtra(argv) {
  const index = argv.indexOf("--");
  return index === -1 ? [argv, []] : [argv.slice(0, index), argv.slice(index + 1)];
}

function parse(argv, options) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new NookError(`${error.message}\nRun nk --help for usage`);
  }
}

export async function run(argv, io = {}) {
  const [args, extra] = splitExtra(argv);
  const [first] = args;
  if (!args.length || first === "help" || first === "--help" || first === "-h") {
    (io.out ?? process.stdout).write(`${HELP}\n`);
    return 0;
  }
  if (first === "version" || first === "--version" || first === "-v") {
    (io.out ?? process.stdout).write(`${version()}\n`);
    return 0;
  }
  // What the shell functions of nk shell-init call on Tab. Its words are not options of nk.
  if (first === "__complete") return complete(createContext({ ...io, err: { write() {} } }), argv.slice(1));
  const ctx = createContext(io);
  // Folders an earlier nk rm moved aside and could not finish deleting (killed, shut down).
  if (first !== "rm" && first !== "clean") startEmptying(ctx.paths.trash, ctx.paths.logs);
  // The function files profiles load, as an older nk wrote them: brought up to this version.
  refreshScripts(ctx.paths.home);

  switch (first) {
    case "init": {
      const { values } = parse(args.slice(1), { yes: { type: "boolean", short: "y" }, "allow-hooks": { type: "boolean" }, name: { type: "string" } });
      return init(ctx, { yes: values.yes, allowHooks: values["allow-hooks"], name: values.name });
    }
    case "ls": {
      const { values } = parse(args.slice(1), { repo: { type: "string" }, json: { type: "boolean" }, "no-pr": { type: "boolean" }, timing: { type: "boolean" } });
      return listWorkspaces(ctx, values);
    }
    case "switch": {
      const { values, positionals } = parse(args.slice(1), { repo: { type: "string" } });
      if (positionals.length > 1) throw new NookError("Usage: nk switch [<name>] [--repo <short-name>]");
      return switchWorkspace(ctx, { name: positionals[0], repo: values.repo, input: io.in ?? process.stdin });
    }
    case "shell-init": {
      const { values, positionals } = parse(args.slice(1), { install: { type: "boolean" } });
      if (positionals.length > 1) throw new NookError("Usage: nk shell-init <shell> | nk shell-init --install [shell]");
      return printShellInit(ctx, { shell: positionals[0], install: values.install });
    }
    case "rm": {
      const { values, positionals } = parse(args.slice(1), {
        "dry-run": { type: "boolean", short: "n" },
        yes: { type: "boolean", short: "y" },
        repo: { type: "string" },
        foreground: { type: "boolean" },
      });
      if (!positionals.length) throw new NookError("Usage: nk rm <name>... [-n] [-y] [--foreground]");
      return removeWorkspace(ctx, { names: positionals, repo: values.repo, dryRun: values["dry-run"], yes: values.yes, foreground: values.foreground });
    }
    case "hooks": {
      const { values, positionals } = parse(args.slice(1), { repo: { type: "string" }, yes: { type: "boolean", short: "y" }, "dry-run": { type: "boolean", short: "n" } });
      const [action, agent, ...rest] = positionals;
      if (action === "run" && agent && rest.length <= 1) return runHookCommand(ctx, { event: agent, name: rest[0], repo: values.repo, dryRun: values["dry-run"] });
      if (values["dry-run"]) throw new NookError("-n goes with nk hooks run");
      if (!action && !agent) return listHooks(ctx, values);
      if (action === "write" && !rest.length) return writeHooks(ctx, { repo: values.repo, agent, extra });
      if (action === "test" && !agent) return testHooks(ctx, { repo: values.repo });
      throw new NookError("Usage: nk hooks | nk hooks write [agent] | nk hooks test | nk hooks run <create|open|remove> [<name>] [-n]");
    }
    case "forget": {
      const { values, positionals } = parse(args.slice(1), { yes: { type: "boolean", short: "y" }, repo: { type: "string" } });
      if (positionals.length > 1) throw new NookError("Usage: nk forget [<short-name>] [-y]");
      return forgetRepo(ctx, { name: positionals[0] ?? values.repo, yes: values.yes });
    }
    case "doctor": {
      const { values } = parse(args.slice(1), { workspace: { type: "string" }, repo: { type: "string" } });
      if (values.workspace) return doctorWorkspace(ctx, { name: values.workspace, repo: values.repo });
      return doctor(ctx);
    }
    case "clean": {
      const { values } = parse(args.slice(1), {
        "dry-run": { type: "boolean", short: "n" },
        yes: { type: "boolean", short: "y" },
        repo: { type: "string" },
        foreground: { type: "boolean" },
      });
      return cleanWorkspaces(ctx, { repo: values.repo, dryRun: values["dry-run"], yes: values.yes, foreground: values.foreground });
    }
    default: {
      const { values, positionals } = parse(args, {
        b: { type: "string", short: "b" },
        prompt: { type: "string", short: "p" },
        repo: { type: "string" },
        yes: { type: "boolean", short: "y" },
        untested: { type: "boolean" },
        "no-hooks": { type: "boolean" },
      });
      const create = values.b !== undefined;
      const name = create ? values.b : positionals.shift();
      if (!name || positionals.length > 1) throw new NookError("Usage: nk [-b] <name> [agent] [-p <prompt>]");
      const options = { name, repo: values.repo, agent: positionals[0], prompt: values.prompt, extra, noHooks: values["no-hooks"] };
      return create ? createWorkspace(ctx, { ...options, untested: values.untested, prompter: createPrompter({ yes: values.yes }) }) : openWorkspace(ctx, options);
    }
  }
}

export async function main(argv, io = {}) {
  try {
    return await run(argv, io);
  } catch (error) {
    if (error instanceof NookError) {
      const err = io.err ?? process.stderr;
      const color = useColor(err, io.env ?? process.env);
      // First line says what failed; later lines say why and what to do next.
      const [first, ...rest] = error.message.split("\n");
      const lines = [line("fail", first, color)];
      for (const text of rest) lines.push(/^\s/.test(text) ? line("item", text.trim(), color) : line("info", text, color));
      err.write(`${lines.join("\n")}\n`);
      return error.code;
    }
    throw error;
  }
}
