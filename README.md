# Nook

`nk` is a command-line tool that manages git worktrees, so several AI coding
agents can work on one repository side by side without stepping on each other.

It keeps every worktree under one home folder, `~/nook/`. It creates a
workspace for a branch, copies the ignored files the project needs (such as
`.env`), gives each workspace its own block of ports, runs the repository's
setup hooks, and can start a command-line agent inside it. `nk rm` backs up
what would be lost and removes it all again.

## Install

```
npm install -g @ree-auz/nook
nk doctor
```

Needs Node.js 20.12 or later and git. Docker is used when a repository's hooks
start services, and the [GitHub CLI](https://cli.github.com/) (`gh`) for pull
requests and CI in `nk ls` and `nk clean`; both are optional. `nk doctor`
checks them and changes nothing.

## Quick start

Five commands, about 30 seconds in a repository that has a CI workflow:

```
$ cd ~/code/my-app
$ nk init                    register the repository (once)
√ Registered my-app @ ~/code/my-app
√ Shared files in ~/nook/shared/my-app: .env

$ nk hooks write             setup hooks from its CI and Compose file
√ Wrote .nook/create.mjs from .github/workflows/ci.yml (job test)
○ Setup steps (create):
   ┃ npm ci

$ nk -b fix-login codex      new workspace on branch fix-login, with an agent
√ Created workspace fix-login @ ~/nook/workspace/my-app/fix-login (ports 20000–20009)
○ Copied shared files: .env
◎ Running create hook .nook/create.mjs
  > npm ci

$ nk ls                      every workspace, with its PR and CI
   NAME       REPO    PORTS        CHANGES  BASE  PR  PATH
@  main       my-app  -            clean              ~/code/my-app
+  fix-login  my-app  20000-20009  clean              ~/nook/workspace/my-app/fix-login

$ nk rm fix-login            back up and remove it when you are done
√ Removed fix-login
```

The output is shortened here. Each workspace is its own folder, branch, `.env`
and block of ten ports, so several agents can work on one repository at the
same time without touching each other or the main checkout.

Also useful:

```
nk hooks test               try the hooks in a temporary workspace
cd "$(nk fix-login)"        go to a workspace without starting an agent
nk rm fix-login -n          show what a removal would touch, change nothing
nk clean                    remove every workspace whose work is merged
```

## Commands

| Command | What it does |
|---|---|
| `nk init` | Register the current repository (once per repository; safe to rerun) |
| `nk -b <name> [agent] [-p <prompt>] [-y]` | Create a workspace; start the agent if given (`-y` keeps a converted name without asking, `--no-hooks` runs no hook this time) |
| `nk <name> [agent] [-p <prompt>]` | Open a workspace; start the agent if given (`--no-hooks` skips the open hook) |
| `nk switch [<name>]` | Print a workspace's folder and do nothing else; without a name, choose it from a list (arrows, or type to filter) |
| `nk shell-init --install` | Add one line to your shell's profile that loads `nks`: `nks` chooses a workspace and goes to its folder (`nk shell-init <shell>` only prints the function) |
| `nk ls [--json] [--no-pr] [--timing]` | List workspaces: uncommitted changes, commits ahead of and behind the default branch, what is not pushed, PR and CI, the newest commit (`--no-pr` does not ask GitHub; `--timing` says how long git and GitHub took) |
| `nk rm <name>... [-n] [-y] [--foreground]` | Remove one or more workspaces, asking once: uncommitted changes and unpushed commits are saved to `~/nook/backup/` first, then the branch is deleted and the folder is moved to `~/nook/trash/`, where a background process deletes it, so nk returns at once (`-n` shows what would happen, `-y` skips the question, `--foreground` waits until the folder is gone) |
| `nk clean [-n] [-y] [--foreground]` | Remove every workspace whose work is merged, the way `nk rm` does, and folders left from earlier removals; the rest is kept, each with its reason (`-n` only shows the list, `-y` skips the question) |
| `nk hooks` | The repository's `.nook` hooks: allowed, and tested since they last changed |
| `nk hooks write [agent]` | Write the hooks from the repository's CI; with an agent, also starts it in the same folder to finish what CI could not tell |
| `nk hooks test` | Run the hooks of the folder you are in, in a temporary workspace; fails if remove leaves anything behind |
| `nk hooks run <create\|open\|remove> [<name>] [-n]` | Run one hook in an existing workspace, the one you are in when no name is given: after `--no-hooks`, or for a hook written after the workspace was made (`-n` shows the command and the `NOOK_*` values, and runs nothing). `create` must cope with running twice |
| `nk forget [<short-name>]` | Stop knowing a repository: remove its registration and shared files; its folder and backups stay |
| `nk doctor` | Check nk's tools (node, git, gh, docker, agents) without changing anything |
| `nk doctor --workspace <name>` | Check one workspace: what a removal would touch, and what `nk clean` would do with it and why |

Like git, every command acts on the repository you are in: its main
checkout or one of its workspaces. Outside a repository, `nk -b`, opening,
`nk rm` and `nk clean` refuse to guess; pass `--repo <short-name>` to name
one. `nk ls` only reads, so outside a repository it lists all of them.

Without an agent, `nk -b` and `nk <name>` print the workspace path, so
`cd "$(nk my-branch)"` works. Arguments after `--` go to the agent.

`nk init` records the agents it finds on PATH and asks nothing about them:
each one starts with its own default command. To always pass extra
arguments to one agent, set `args` under `[agents.<name>]` in `config.toml`;
set `path` there to run a binary that is not on PATH.

## Home folder

```
~/nook/                      (set NOOK_HOME to move it)
  config.toml                repositories, agents, workspaces, allowed hooks
  workspace/<repo>/<name>/   one git worktree per workspace
  shared/<repo>/             files copied into every new workspace
  backup/<repo>/             what nk rm saved before deleting
  logs/                      output of every hook run, and trash.log
  trash/                     removed workspace folders, deleted in the background
```

## Names

A workspace name is also its branch name and folder name. It uses lowercase
letters, digits, `-` and `.` only, and cannot be a command name (`init`, `ls`,
`switch`, `shell-init`, `rm`, `clean`, `hooks`, `forget`, `doctor`, `help`,
`version`).

You can pass any branch text; `nk` turns it into a valid name and says so:
uppercase becomes lowercase, and `/`, spaces, non-ASCII and other characters
become `-`. For example `REE-12-修复登录/Login` becomes `ree-12-login`. This
way any tool that calls `nk` can pass its own branch name as it is.

When a branch with exactly the text you passed already exists (locally or on
`origin`), `nk -b` checks out that branch and only the workspace and folder use
the converted name: `nk -b feat/Login` makes workspace `feat-login` on branch
`feat/Login`, the same way worktrunk sanitizes `/` in folder names. `nk ls`,
`nk rm` and `nk clean` then use that branch for git and pull requests.

When `nk -b` runs in a terminal and had to change the name, it shows the
converted name ready to edit; press Enter to keep it. Without a terminal it uses
the converted name.

## Shared files

New worktrees do not contain ignored files such as `.env`. `nk init` prepares
`~/nook/shared/<repo>/` once, and every new workspace copies it.

- Files are picked with `.worktreeinclude` (gitignore syntax) when the
  repository has one, otherwise with `.env*`.
- Only files git ignores are used, so a shared file never replaces a tracked one.
- Every committed template for an ignored file starts a shared file: init
  copies `X.example`, `X.sample`, `X.template` or `X.dist` to the shared `X`
  (in any folder) and opens it for you to fill in once. Examples: `.env.example`,
  `.dev.vars.example`, `config/database.yml.dist`. The same file in the main
  checkout is not copied then, since it may be production.
- A template written for running the app inside Docker names Compose services:
  `DATABASE_URL=...@postgres:5432/app`. When the Compose file publishes that
  service on this machine (`127.0.0.1:5432:5432`), init points the value at
  `127.0.0.1:5432` and leaves the user, password and database name as they
  are; each workspace then moves the port to its own. Secrets stay for you to
  fill in.
- Other ignored files in the main checkout are copied only if you say yes.
- Running `nk init` again never replaces a shared file that is already there;
  it only adds new ones. Edit the files in `~/nook/shared/<repo>/` directly.

## Hooks

Put scripts in `.nook/` in the repository and commit them. Nook reads them from
the main checkout and runs them inside the workspace, so a workspace on an old
branch that predates the hooks still gets them (worktrunk likewise reads its
project config from where the command runs). The file name is the moment it
runs:

| File | Runs | On failure |
|---|---|---|
| `create` | after a workspace is created and shared files are copied | workspace is kept, agent is not started |
| `open` | every time a workspace is opened (and once after `create`) | agent is not started |
| `remove` | before a workspace is deleted | nothing is deleted |

Nook picks one file per moment: on Windows `.ps1`, then `.cmd`; on macOS and
Linux `.sh`; on every system `.mjs` (run with Node) and `.py`. One `.mjs` file
works everywhere.

Hooks see `NOOK_WORKSPACE`, `NOOK_PATH`, `NOOK_REPO`, `NOOK_SHARED` and
`NOOK_PORT` (the first of 10 ports reserved for the workspace).
Blocks start at 20000 (`port_base` in `config.toml` changes that) and skip
ports something already listens on, as well as the range the system hands to
outgoing connections, since any program could take one of those at any time.
Some software moves Windows' range down from 49152; `nk doctor` says so.

### Writing the hooks from CI and Compose

CI already says, step by step, how a clean machine gets the project running,
and it is kept working because it runs on every change. Nook turns it into
hooks without AI, and tests them.

The whole cycle:

```
nk init                     once per repository
nk hooks write              hooks from CI (GitHub Actions) and the Compose file
nk hooks test               run them in a temporary workspace; nothing may be left behind
nk -b <name> codex          new workspace; nk <name> codex reopens one
nk ls                       PR and CI of every workspace; merge or close on GitHub
nk clean | nk rm <name>     remove merged or chosen workspaces
```

nk picks the CI job most like "set up and test the project": it runs on pull
requests or pushes, runs tests, and has the most setup steps and services. Jobs
that release, deploy, lint or only build are passed over; the report lists the
others. Local composite actions (`uses: ./.github/actions/setup`) are read
step by step, as if their steps were in the job. What it takes from that job:

| In CI | In the hooks |
|---|---|
| `actions/setup-node`, `setup-python`, `pnpm/action-setup`, `astral-sh/setup-uv`... | create checks the tool is installed and warns about another version |
| `corepack enable` | also a tool check: Node 25 and later no longer include corepack (`npm install -g corepack`) |
| `run:` steps before the first test, lint or build step | create runs them in the workspace, and stops with a plain message when a step's program is not installed; an install CI skips on a cache hit (`if: steps.cache.outputs.cache-hit != 'true'`) runs, since a new workspace has no cache |
| a job that `needs:` another and downloads its artifact | the other job's installs come first |
| a setup action nk cannot read (`pnpm/setup`, a project's own) followed by `pnpm exec ...` or `npx ...` | create runs the install first (`pnpm install --frozen-lockfile`, `npm ci`...), since the action most likely did it |
| `services:` (a database, say) | create starts one container per workspace on the workspace's own ports; open starts it again; remove deletes it with its volumes |
| `env:` | added to the workspace's `.env`, with `localhost:<CI port>` changed to the workspace's port |
| `run:` steps with `if: always()` (cleanup) | remove runs them |
| checkout, caches, uploads, tests, lint, builds | left out |

When the repository has a Compose file (`compose.yaml`, `docker-compose.yml`...),
nk also reads it, together with its override file (`compose.override.yaml`...)
as `docker compose` does, since many projects start their database there rather than
in CI. A base file that cannot run on its own (a service with neither an image
nor a build) is read with its development file instead
(`docker-compose.yml` + `docker-compose.dev.yml`), as such projects document:

| In the Compose file | In the hooks |
|---|---|
| a database or similar service used as it is (`postgres`, `redis`, `rabbitmq`, `minio`, `mailpit`...) | create starts it in the workspace's own Compose project, `nook-<repo>-<workspace>`; open starts it again; remove runs `docker compose down --volumes` for that project |
| a host port written as a variable, `${API_PORT:-3001}:3001` | the variable gets one of the workspace's ports in its `.env`, so you can run that service too without a clash |
| a value it needs, `${POSTGRES_PASSWORD:?...}` | create stops and names it when `.env` does not have it; set it once in the shared `.env` |
| a service built from the repository, the project's own image (the app), or one under a profile | not started; start it yourself when you need it |
| more services than the workspace's ten ports hold | the last ones are not started, and listed |
| a fixed host port, `5432:5432` | moved to one of the workspace's ports (`127.0.0.1:<port>:5432`) by a small Compose file nk writes into the worktree's git folder; `COMPOSE_FILE` in `.env` lists it, so a `docker compose` you run there uses it too |
| a fixed `container_name`, or a network or volume with a fixed `name` | given the workspace's own name in that same file, so two workspaces never share a container, network or data; `external` ones are shared on purpose and stay |
| `network_mode: host` | the service runs on the workspace's own network instead, its ports moved to the workspace's, since on the host network it would take the main checkout's ports |

When the chosen CI job has services of its own, nk starts those and none from
Compose, so the same database is not started twice.

The workspace's `.env` also gets `COMPOSE_PROJECT_NAME` set to the
workspace's project, replacing whatever the copied file said, so a
`docker compose` you run there never reaches the main checkout's project.
Values in the copied `.env` that point at a moved port are pointed at the
workspace's port: `DATABASE_URL=postgres://...@localhost:5432/app` becomes
`localhost:<workspace port>`, and so does `DB_PORT=5432`. A service's own
port counts too: when CI publishes MySQL's 3306 on 32768, `DB_PORT=3306` in the
copied `.env` is moved as well.
Other env files at the root that many projects load after `.env`, such as
`.env.development` or `.env.test`, are pointed at the workspace's ports the
same way; templates (`.env.example`, `.env.sample`) are left alone. When the
repository commits one of these files, the workspace's copy comes from git and
is changed in place; nk marks it `skip-worktree`, so these changes never show
in `git status` or reach a commit.

CI runs on a throwaway machine; a developer machine also has the real
database and other workspaces. So nk copies less than CI does, never more:

- Only commands that install dependencies into the folder (`pnpm install`,
  `npm ci`, `uv sync`, `pip install`...) are copied. A script, a `docker`
  command or a migration is listed for review instead, since nk cannot tell
  what it would touch here.
- An `env:` value that points at a local port that is not one of CI's
  services (say `localhost:5432` when CI starts Postgres itself), or at a
  database elsewhere, is left out: on this machine it may be the real one.
- Services get containers named after the workspace, on the workspace's own
  ports, bound to 127.0.0.1. Every step runs with `COMPOSE_PROJECT_NAME` set
  to the workspace's own project.
- Generated hooks refuse to run unless nk runs them in a workspace, so they
  never run in the main checkout.

What it cannot translate (a CI expression such as `${{ secrets.X }}`, a step
that runs only under a condition, an action it does not know) is listed too,
not guessed. `nk hooks write <agent>` does the same, then starts the agent in
the same folder (usually the main checkout) to finish those parts; the agent
runs `nk hooks test` until it passes and leaves the changes for you to review.
To keep the agent out of the main checkout, run it inside a workspace instead
(`nk -b hooks`, then `nk hooks write <agent>` there). Generated hooks start with a
line saying so; `nk hooks write` replaces only those, never hooks written by
hand.

`nk hooks test` runs the hooks of the folder you are in (the agent's branch,
before it is merged) in a temporary workspace: create, open twice, then
remove. It fails when a hook fails, when open cannot run twice, when the
hooks change files git would commit (files a fresh checkout already shows as
changed, such as line endings `.gitattributes` would change, are the
repository's and do not count), or when remove leaves a Docker
container, volume, network or built image behind.

A passing test records the hooks, the setup nk reads from CI (tools, env, services, install steps)
and the Compose file. Comments, test and lint steps, and CI-only actions such as uploading artifacts
do not count. If any of them changes, `nk -b`
stops before creating a workspace (pass `--untested` to start anyway), and
`nk <name>`, `nk hooks`, `nk doctor` and `nk rm` say so: run `nk hooks write`
again for a CI or Compose change, then `nk hooks test`.

[docs/setup-hooks.md](docs/setup-hooks.md) has the rules and examples for
pnpm and npm, uv, and a Docker Compose project per workspace.
[docs/examples/](docs/examples/README.md) walks through six real repositories
(a front end, Node with PostgreSQL and Compose, Python with uv, CI services
only, Go and Rust, a large mixed one): what the report means for each, what
is left for you, and how to check that a workspace is on its own.

Before hooks run for the first time, and again after one changes, Nook lists
them (event and file, not the contents) and asks once: "Allow and remember?".
Rerunning `nk init` also asks. `nk init --yes` skips the other questions but
not this one; `nk init --allow-hooks` allows them without asking, for a person
who has read them (in a script, say). Each run's output is saved in `~/nook/logs/`.

Output lines start with ◎ (running now), ✓ (done), ▲ (needs attention) or
○ (information), as in worktrunk. Colors are used on a terminal unless
`NO_COLOR` is set.

## Removing a workspace

`nk rm <name>` refuses while you are inside the workspace. It lists
uncommitted changes, unpushed commits, an unmerged branch and programs still
running in the folder (terminals, dev servers, agents: any process whose
working directory is inside it), asks once, then:

1. stops those programs and their child processes;
2. saves changes and unpushed commits to `~/nook/backup/<repo>/<name>-<time>/`
   (`changes.patch`, `untracked/`, `commits.bundle`);
3. runs the `remove` hook, if the repository has one;
4. removes the Docker Compose projects started inside the folder: their
   containers, volumes, networks and built images;
5. deletes the folder and the branch.

Nothing has to be written down when the workspace is created. Compose labels
every container with the folder it was started from, so nk asks Docker at
removal time and also finds services an agent started later. A project that
also has containers started elsewhere (the main checkout's, for example) is
kept. `nk doctor` lists Compose projects left behind by workspaces that no
longer exist.

This is a safety net: the `remove` hook should still undo everything `create`
did, and `nk hooks test` checks that it does.

## Switching between workspaces

`nk switch` shows the workspaces of the repository you are in and prints the
folder of the one you choose:

```
nk switch · my-app

  @  main       clean
> +  fix-login  2 changed · ↑1 · #12 open passed
  +  ree-284    clean · #9 merged

↑↓ move · type to filter · Enter choose · Esc cancel
```

Arrows (or Ctrl+P and Ctrl+N) move, typing filters by name, Enter chooses, Esc
or Ctrl+C leaves. The list comes from git, so it is there at once; PR and CI
are added to the rows when GitHub answers, and a choice never waits for them.
Outside a repository it lists the workspaces of all of them.

A program cannot change the folder of the shell that started it, so the shell
does that with the path:

```
cd "$(nk switch)"                # bash, zsh
Set-Location (nk switch)         # PowerShell
```

The list is drawn on stderr and only the folder goes to stdout, which is why
this works. Leaving the list prints nothing and exits with 1 (130 after
Ctrl+C). `nk switch <name>` prints the folder without the list, for scripts;
without a terminal, `nk switch` needs the name.

Unlike `nk <name>`, `nk switch` only tells where the workspace is: the open
hook does not run, and no service or agent starts.

### `nks`: choose and go there

`nks` is a small function of your shell that runs `nk switch` and changes to
the folder it prints. `nks` shows the list and goes to the workspace you
choose; `nks <name>` goes there at once. When you leave the list, or the name
is not a workspace, you stay where you are.

`nk init` offers to add it to your shell's profile when it runs in a terminal,
and `nk shell-init --install` does the same at any time:

```
$ nk shell-init --install
√ Added nks to ~/.zshrc (one line; the function is in ~/nook/shell/nks.zsh)
○ Open a new terminal to use it: nks shows your workspaces, nks <name> goes to one
```

The line it adds loads the function from `~/nook/shell`, so a new terminal does
not start nk:

```
[ -f "$HOME/nook/shell/nks.zsh" ] && . "$HOME/nook/shell/nks.zsh"  # nk shell-init
```

When nk is updated, it rewrites that file the next time it runs, so the
profile never needs touching again.

On Windows that is the profile of PowerShell 7 and of Windows PowerShell,
whichever is installed, at the place PowerShell itself gives for `$PROFILE`.
Elsewhere it is the file of your login shell: `~/.bashrc`, `~/.zshrc` or
`~/.config/fish/config.fish`. `nk shell-init --install <shell>` names the
shell instead. nk adds its line at the end and changes nothing else in the
file; delete that line to remove `nks`. With `--yes`, `nk init` does not write
to a profile.

To load it yourself instead, `nk shell-init <shell>` prints the function:

| Shell | Line for the profile |
|---|---|
| PowerShell | `Invoke-Expression (& nk shell-init powershell \| Out-String)` |
| bash | `eval "$(nk shell-init bash)"` |
| zsh | `eval "$(nk shell-init zsh)"` |
| fish | `nk shell-init fish \| source` |

### Tab completion

The same lines bring Tab completion, so there is nothing more to set up.
After `nks`, Tab completes the names of your workspaces. After `nk` it
completes commands, workspace names, agents, repositories after `--repo`, and
the options of the command once the word starts with `-`:

```
$ nks re<Tab>        ree-281  ree-284
$ nk rm <Tab>        fix-login  ree-281  ree-284
$ nk ls --<Tab>      --json  --no-pr  --timing  --repo
```

The names come from nk itself at the moment you press Tab, so a workspace
made a second ago is there. If an older nk put the whole function in
your profile, `nk shell-init --install` replaces it with the one line;
`nk doctor` says when that is the case. In zsh, completion needs zsh's
completion system (`compinit`), which a framework such as oh-my-zsh turns on;
when nothing in `~/.zshrc` does, `nk shell-init --install` and `nk doctor`
give the line to add.

## Listing and cleaning up

`nk ls` shows each workspace's uncommitted changes, its commits ahead (↑) and
behind (↓) the default branch, whether its branch is on the remote
(`2 to push`, `1 to pull`, `pushed`, or `not pushed` once it has commits of its
own), its pull request with the CI result (`#12 open running`, `#12 merged`),
and its newest commit (`3h ago  fix the login form`), which is often the
quickest reminder of what each workspace was for. PR and CI come from the
[GitHub CLI](https://cli.github.com/) (`gh`), one request per repository. When
`gh` is missing or not logged in, the PR column stays empty and a ▲ line says
why. Merged rows are dimmed. `nk ls --json` prints the same data for scripts
and agents. On a terminal too narrow for the table, `nk ls` leaves out PATH
first, then PORTS, REPO, LAST COMMIT, BASE and REMOTE, and says which; NAME,
CHANGES and PR stay. In `--json`, `last_commit` is `{ time, subject }` and
`remote` is `{ to_push, to_pull }`, or `null` when the branch was never pushed.

git reads the workspaces several at a time, while GitHub answers. GitHub is
usually the slower of the two: `nk ls --no-pr` leaves it out and shows the
local columns at once, and `nk ls --timing` adds a line with how long git and
GitHub each took. PR data is asked for on every run and never kept, so
`nk clean` always decides on what GitHub says now.

Git is the source of truth, as in worktrunk: `nk ls` shows every worktree of
the repository, including ones made by other tools (Orca, Conductor, plain
`git worktree add`). Those have no port, and are named by their branch with
the same conversion as `nk -b` (`ree-auz/REE-228` becomes `ree-auz-ree-228`).
The first column marks the main checkout `^`, the worktree you are in `@`, and
the others `+`. `nk rm`, `nk <name>` and `nk clean` work on all of them; a name
matches the branch or the folder. The main checkout and worktrees locked with
`git worktree lock` are never removed, but `nk main [agent]` opens the main
checkout like any workspace.

`nk clean` removes workspaces whose work is merged, like worktrunk's
`wt step prune` and gh-poi. It first fetches the default branch, then counts a
workspace as merged when:

- its pull request is merged and the local branch has nothing the PR did not
  have (so squash merges count), or
- it has no pull request (or GitHub cannot be asked), its work is already in
  the default branch, and it is at least a day old (so a workspace you just
  created is kept). git alone tells a merge, a squash merge (merging the branch
  would change nothing, or its whole diff matches a commit there) and a rebase
  merge (each commit has an equal one there), as worktrunk does, so this works
  offline and without `gh`.

It keeps locked worktrees, workspaces with uncommitted changes, with commits made after the PR
was merged, the one you are inside, and any whose folder git cannot read (its
changes are unknown, so it is not counted as clean). It lists what it would remove, what it
keeps, and the programs running in the ones it removes, asks once, then stops
those programs and removes each workspace the way `nk rm` does (backup,
`remove` hook, folder and branch). `-n` only shows
the list; `-y` removes without asking, and skips none of these checks.

A workspace `nk -b` made is a development environment that goes as a whole:
files git ignores in it (a local database, `data/`, test reports,
`next-env.d.ts`) are deleted with it and not backed up; `nk clean` lists them
first. Work git does not ignore still keeps the workspace. A worktree another
tool made is kept when it holds such files, since nk cannot tell what they
are; `nk rm` removes it after listing them.

It also deletes folders left from earlier removals: on Windows, git can
remove a worktree and still leave ignored folders such as `node_modules` or
`.venv` behind. Such a folder is neither a workspace nor a git worktree any
more; `nk clean` deletes it, with any Compose project started in it, unless a
program is still running there. A folder there that holds any other file is
kept and named, since nk cannot tell where it came from. `nk rm` itself deletes
whatever git leaves and stops with the reason when Windows keeps a file open.

When `ls`, `clean`, `rm` or `doctor` keep something or stop, they say it the
same way: the state in a word or two (`merged`, `locked`, `prunable`,
`unknown`, `in use`, `changed`, ignored data), why, then `Next:` and the
command that moves on. For example:

```
▲ Kept 2:
   ┃ ree-281 (pipit)  changed: 2 uncommitted changes. Next: commit them, or nk rm ree-281 (backs them up)
   ┃ ree-290 (pipit)  locked: nk clean and nk rm leave a locked worktree. Next: git worktree unlock ...
```

When a removal stops halfway (another tool killed git, or a program held the
folder), the folder can remain without its `.git` file. `nk ls` then shows it
with CHANGES `unknown`, and `nk doctor` says why. `nk rm <name>` first restores the
link to the repository (`git worktree repair`, which touches no file of
yours), then checks, backs up and removes the workspace as usual. If git has no
record of the folder any more, `nk rm` deletes nothing and says so: look
inside, delete the folder when nothing in it is needed, and run `nk rm <name>`
again to drop the record and the branch.

Programs are found by their working directory: a terminal, dev server or agent
started in the workspace. A program started elsewhere that holds a file open
there (an editor, a scanner) is not found, and on Windows some processes cannot
be looked at. So when the folder cannot be deleted, `nk rm` names the programs
it can see, says what the check cannot see, and lists what is already done
(backup, remove hook, Compose project, git's record) and what is not; running
`nk rm <name>` again finishes the removal.

To see why a workspace was kept, or what removing it would touch, run
`nk doctor --workspace <name>`. It shows whether git can read the folder, its
uncommitted changes, unpushed commits and pull request, the programs running
in it, its Compose projects (its own, which are removed with it, and shared
ones, which are kept), the files git ignores that would be deleted with it,
and the answer `nk clean` would give with its reason. It only reads: nothing
is repaired, stopped or deleted.

## Forgetting a repository

`nk forget` (in the repository, or `nk forget <short-name>` from anywhere)
undoes `nk init`: it removes the repository's registration and its shared
files in `~/nook/shared/<short-name>/`, after one confirmation. The repository
folder and the backups `nk rm` made stay.

It refuses while the repository has workspaces, so their work is backed up by
`nk rm` first. If the repository folder is already deleted, git can no longer
remove its workspaces; then `nk forget` lists what is left in
`~/nook/workspace/<short-name>/` and deletes it too, with the containers,
volumes, networks and built images started there (Compose projects, and the
service containers generated hooks start). Their remove hooks cannot run, since
they were in the deleted folder.

## Uninstalling

`npm uninstall -g @ree-auz/nook` removes the `nk` command. What nk made stays:
workspaces, backups and `~/nook/`. To remove those too, first run, in each
repository, `nk rm` for its workspaces (or `nk clean` for the merged ones)
and then `nk forget`. Then delete `~/nook/`; it holds the backups, so look
in `~/nook/backup/` first.

## Linear

To open a Linear issue in a new workspace with one click, see
[integrations/linear](integrations/linear/README.md).

## For agents

[`skills/nook/SKILL.md`](skills/nook/SKILL.md) tells a coding agent how to work
inside a workspace: the `NOOK_*` variables, which ports to use, which files not
to commit, and which commands are safe to run. Copy the `skills/nook` folder
into your agent's skills folder (for example `~/.claude/skills/`).

## Development

```
npm ci
npm test
```

CI runs the tests on Linux, macOS and Windows.

`npm run lint` (ESLint) looks for mistakes, not style, in every file.
`npm run typecheck` (TypeScript reading the JavaScript as it is; nothing is
compiled) checks the files that start with `// @ts-check`. A new file starts
with that line; an older one gets it when its types are next worked on. Both
tools are development dependencies only: the published package still needs
nothing but its three runtime dependencies. CI runs both.

To release, set the new `version` in `package.json` on main, then publish a
GitHub Release tagged `v<version>`. `.github/workflows/release.yml` checks the
tag against `package.json`, runs the tests and publishes to npm with trusted
publishing (no npm token is stored). npm lets only an existing package trust a
workflow, so the first version was published by hand; a release whose version
is already on npm is not published again.

`npm run corpus` checks what `nk hooks write` makes of real repositories
(`tests/corpus/repos.json`, each at a pinned commit; only their CI, Compose and
env template files are fetched, and nothing in them is run) against the
reviewed results in `tests/corpus/expected/`. CI runs it too. After a change to
how hooks are written, review the lines it prints and accept them with
`npm run corpus -- --update`.

The rules hooks are written by are lists in `src/rules.mjs`: the actions that
install a tool, the commands that count as a dependency install, and the
images that count as a database or similar service. A new case is one line
there, with a test. Add one when about three repositories show the same case,
or at once when it keeps a workspace from reaching something outside itself;
until then `nk hooks write <agent>` covers it. `npm run corpus -- --rules`
lists how many of the repositories use each rule, and the rules none of them
uses.

The repositories marked `"full": true`, plus about ten popular ones nk has not
seen (`scripts/real-explore.mjs` picks different ones each time, each with a
root Compose file or CI services), also get a real run every Monday
(`.github/workflows/real-repos.yml`; start it by hand from the Actions tab with
Run workflow, optionally for some repositories only). On a fresh GitHub runner
with the tool versions its CI uses, `scripts/real-run.mjs` runs `nk init`,
`nk hooks write` and `nk hooks test`. Then, with the ports a main checkout's
services usually take (5432, 3306, 6379 and others) held as if they were
running, and a stand-in for the main checkout's own database container and
volume, it creates two workspaces, `try1` and `try2`. Each must be clean in
git, have no address or port in its `.env` files that still points at the
usual port of a service it runs itself (5432 when it has its own Postgres),
and have its own services answering. Then:

- the two share no port, container or volume, and `try1` still answers once
  `try2` runs;
- a mark written into each workspace's volumes stays in that workspace;
- with its services stopped (as after a restart), `nk try1` brings them back
  on the same ports with their data;
- `nk rm try1` leaves `try2` answering with its data, and the main checkout's
  container and volume untouched;
- after `nk rm try2`, no container, volume, network or folder is left.

The run's summary groups the failures by whose they are
(`scripts/real-cause.mjs`), nk's own first:

- **nk**: one of the checks above failed, or nk crashed. Always a defect,
  in a repository from the list and in a new one.
- **not told apart**: nothing names a failed setup command; read the output.
- **repository**: a command of the repository's own setup failed inside a hook
  (an install, a build, a service that did not become healthy), which is the
  pinned commit against today's runner and registries. The command is named,
  since nk may still have picked one it should not have.
- **runner**: the checkout failed before nk ran.

Each row has the step, the reason and the step's last lines. A repository from
the list that fails makes the run fail whatever the cause, since it passed
before. A new repository makes the run fail unless the cause is the
repository's own setup. New repositories that failed are added to
`tests/corpus/repos.json` once fixed, so the fixed list keeps growing.

## License

MIT
