import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createContext } from "../src/context.mjs";
import { init } from "../src/commands/init.mjs";
import { SHELL_NAMES, installInto, installProfile, profileLine, profileState, profiles, refreshScripts, scriptPath, scriptText, shellInit, writeScript, zshCompletion } from "../src/commands/shell-init.mjs";
import { doctor } from "../src/commands/doctor.mjs";
import { samePath } from "../src/home.mjs";
import { makeRepo, nk, tempDir, write } from "./helpers.mjs";

const bin = fileURLToPath(new URL("../bin/nk.mjs", import.meta.url));
const has = (program) => !spawnSync(program, ["--version"], { stdio: "ignore", windowsHide: true }).error;

/** A repository with one workspace, and a folder that puts this checkout's nk on PATH. */
function setup(t) {
  const root = tempDir(t);
  // A space and letters outside ASCII in the workspace's path: the function must take it whole.
  const home = join(root, "nook home 工作区");
  const repo = makeRepo(join(root, "demo"));
  assert.equal(nk(["init", "--yes", "--name", "demo"], { cwd: repo, home }).status, 0);
  assert.equal(nk(["-b", "beta"], { cwd: repo, home }).status, 0);
  const tools = join(root, "tools");
  write(tools, {
    nk: `#!/bin/sh\nexec "${process.execPath}" "${bin}" "$@"\n`,
    "nk.cmd": `@ECHO off\r\n"${process.execPath}" "${bin}" %*\r\n`,
  });
  if (process.platform !== "win32") chmodSync(join(tools, "nk"), 0o755);
  const beta = join(home, "workspace", "demo", "beta");
  const env = { ...process.env, NOOK_HOME: home, NOOK_TEST_BETA: beta, PATH: `${tools}${delimiter}${process.env.PATH}` };
  const run = (program, args) => {
    const result = spawnSync(program, args, { cwd: repo, env, encoding: "utf8", timeout: 60000, windowsHide: true });
    return { status: result.status, lines: result.stdout.split(/\r?\n/).filter(Boolean), err: result.stderr };
  };
  return { repo, run, beta };
}

test("nk shell-init prints a function for each shell and the line that loads it", () => {
  assert.deepEqual(SHELL_NAMES, ["powershell", "bash", "zsh", "fish"]);
  for (const name of SHELL_NAMES) {
    const text = shellInit(name);
    assert.match(text, /nks/);
    assert.match(text, new RegExp(`nk shell-init ${name}`));
    // Loading it must not print anything: every line before the function is a comment.
    assert.ok(text.split("\n").slice(0, 5).every((line) => line.startsWith("#")), text);
  }
  // PowerShell reads this text in the console's encoding, so it keeps to ASCII.
  assert.ok([...shellInit("powershell")].every((char) => char.charCodeAt(0) < 128));
  assert.equal(shellInit("pwsh"), shellInit("powershell"));
  assert.equal(shellInit("PowerShell"), shellInit("powershell"));
  assert.throws(() => shellInit("cmd"), /Unknown shell "cmd"\nUse one of: powershell, bash, zsh, fish/);
  assert.throws(() => shellInit("constructor"), /Unknown shell/);
});

test("nk shell-init through the command line", (t) => {
  const root = tempDir(t);
  const home = join(root, "nook-home");
  const one = nk(["shell-init", "bash"], { cwd: root, home });
  assert.deepEqual({ status: one.status, out: one.out, err: one.err }, { status: 0, out: `${shellInit("bash")}\n`, err: "" });
  const none = nk(["shell-init"], { cwd: root, home });
  assert.equal(none.status, 1);
  assert.equal(none.out, "");
  assert.match(none.err, /Usage: nk shell-init <shell> \| nk shell-init --install/);
  assert.match(nk(["shell-init", "cmd"], { cwd: root, home }).err, /Unknown shell "cmd"/);
});

// In each shell: load the function the way its comment says, go to a workspace by name,
// then ask for one that does not exist and see that the shell stayed where it was.
// Git Bash on Windows says /c/Users/... for pwd; pwd -W gives the path as Windows writes it.
const PWD = process.platform === "win32" ? "pwd -W" : "pwd";
const POSIX = (name) => `eval "$(nk shell-init ${name})"; nks beta; echo "status=$?"; ${PWD}; nks no-such 2>/dev/null; echo "status=$?"; ${PWD}`;
const SCRIPTS = {
  bash: ["bash", ["-c", POSIX("bash")]],
  zsh: ["zsh", ["-c", POSIX("zsh")]],
  fish: ["fish", ["-c", `nk shell-init fish | source; nks beta; echo "status=$status"; pwd; nks no-such 2>/dev/null; echo "status=$status"; pwd`]],
  pwsh: ["pwsh", ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL()]],
  // Windows PowerShell 5.1, which every Windows has.
  powershell: ["powershell", ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL()]],
};

// PowerShell compares the folders itself: what it prints goes through the console's
// encoding, which is the very thing the function has to get around.
function POWERSHELL() {
  const there = "Write-Output ((Get-Location).Path -eq $env:NOOK_TEST_BETA)";
  return ["Invoke-Expression (& nk shell-init powershell | Out-String)", "nks beta", 'Write-Output "status=$LASTEXITCODE"', there, "nks no-such 2>$null", 'Write-Output "status=$LASTEXITCODE"', there].join("; ");
}

for (const [name, [program, args]] of Object.entries(SCRIPTS)) {
  const skip = (name === "powershell" && process.platform !== "win32") || !has(program) ? `${program} is not installed` : false;
  test(`nks in ${name}: goes to the workspace, and stays put when nk switch fails`, { skip }, (t) => {
    const { run, beta } = setup(t);
    const result = run(program, args);
    assert.equal(result.lines.length, 4, `${result.lines.join("\n")}\n${result.err}`);
    const [first, there, second, still] = result.lines;
    const at = (line) => (program === "pwsh" || program === "powershell" ? line === "True" : samePath(line, beta));
    assert.equal(first, "status=0");
    assert.ok(at(there), `${there} is not ${beta}`);
    assert.equal(second, "status=1");
    assert.ok(at(still), `${still} is not ${beta}`);
  });
}

test("profiles: the login shell's file elsewhere, what PowerShell says on Windows", () => {
  const home = join("/", "home", "me");
  const at = (SHELL, more = {}) => profiles({ env: { SHELL, ...more }, platform: "linux", home });
  assert.deepEqual(at("/bin/bash"), [{ shell: "bash", file: join(home, ".bashrc") }]);
  assert.deepEqual(at("/usr/bin/zsh"), [{ shell: "zsh", file: join(home, ".zshrc") }]);
  assert.deepEqual(at("/usr/bin/zsh", { ZDOTDIR: join(home, "z") }), [{ shell: "zsh", file: join(home, "z", ".zshrc") }]);
  assert.deepEqual(at("/usr/bin/fish"), [{ shell: "fish", file: join(home, ".config", "fish", "config.fish") }]);
  assert.deepEqual(at("/usr/bin/fish", { XDG_CONFIG_HOME: join(home, "x") }), [{ shell: "fish", file: join(home, "x", "fish", "config.fish") }]);
  // A shell nk has no function for, or none named: nothing is guessed.
  assert.deepEqual(at("/bin/tcsh"), []);
  assert.deepEqual(at(undefined), []);
  // A named shell is used whatever the login shell is.
  assert.deepEqual(profiles({ env: { SHELL: "/bin/bash" }, platform: "linux", home, only: "fish" }), [{ shell: "fish", file: join(home, ".config", "fish", "config.fish") }]);
  assert.throws(() => profiles({ env: {}, platform: "linux", home, only: "cmd" }), /Unknown shell "cmd"/);
});

function posixLines(userHome) {
  assert.equal(profileLine("zsh", "/home/me/nook", userHome), '[ -f "$HOME/nook/shell/nks.zsh" ] && . "$HOME/nook/shell/nks.zsh"  # nk shell-init');
  assert.equal(profileLine("bash", "/opt/nook $x", userHome), '[ -f "/opt/nook \\$x/shell/nks.bash" ] && . "/opt/nook \\$x/shell/nks.bash"  # nk shell-init');
  assert.equal(profileLine("fish", "/home/me/nook", userHome), 'test -f "$HOME/nook/shell/nks.fish"; and source "$HOME/nook/shell/nks.fish"  # nk shell-init');
}

test("the profile line loads the function file, quoted for each shell, with $HOME where it fits", () => {
  const userHome = "/home/me";
  // POSIX paths for the POSIX shells; Windows writes the same paths with backslashes.
  if (process.platform !== "win32") posixLines(userHome);
  const sep = process.platform === "win32" ? "\\" : "/";
  const ps = profileLine("powershell", "C:\\Users\\o'neil\\nook", userHome);
  const file = `'C:\\Users\\o''neil\\nook${sep}shell${sep}nks.ps1'`;
  assert.equal(ps, `if (Test-Path -LiteralPath ${file}) { . ${file} }  # nk shell-init`);
  // PowerShell reads its profile in the console's encoding: nk's line keeps to ASCII where the path does.
  assert.ok([...profileLine("powershell", "C:\\nook")].every((char) => char.charCodeAt(0) < 128));
});

test("installProfile adds one line, keeps the rest of the file, and replaces what an older nk wrote", (t) => {
  const dir = tempDir(t);
  const home = join(dir, "nook");
  const file = join(dir, "deep", "profile");
  const line = (shell) => profileLine(shell, home, dir);
  // No file and no folder yet.
  assert.equal(profileState(file, "bash", home, dir), "missing");
  assert.equal(installProfile(file, "bash", home, dir), "added");
  assert.equal(readFileSync(file, "utf8"), `${line("bash")}\n`);
  assert.equal(installProfile(file, "bash", home, dir), "current");

  // A file with content of its own, no newline at its end, Windows line endings and a letter outside ASCII.
  const mine = "Set-Alias g git\r\n# 我的配置";
  writeFileSync(file, mine);
  assert.equal(installProfile(file, "powershell", home, dir), "added");
  assert.equal(readFileSync(file, "utf8"), `${mine}\r\n${line("powershell")}\r\n`);
  assert.equal(profileState(file, "powershell", home, dir), "current");

  // The whole function an older nk wrote becomes the one line, where it was; what is around it stays.
  writeFileSync(file, `before\n# >>> nk shell-init >>>\nnks() { old; }\n# <<< nk shell-init <<<\nafter\n`);
  assert.equal(profileState(file, "zsh", home, dir), "old");
  assert.equal(installProfile(file, "zsh", home, dir), "updated");
  assert.equal(readFileSync(file, "utf8"), `before\n${line("zsh")}\nafter\n`);

  // A line for another nk home (NOOK_HOME moved) is replaced, not added twice.
  writeFileSync(file, `a\r\n${profileLine("zsh", join(dir, "elsewhere"), dir)}\r\nb\r\n`);
  assert.equal(profileState(file, "zsh", home, dir), "outdated");
  assert.equal(installProfile(file, "zsh", home, dir), "updated");
  assert.equal(readFileSync(file, "utf8"), `a\r\n${line("zsh")}\r\nb\r\n`);

  // A UTF-16 profile, as Notepad on older Windows saves them, stays UTF-16.
  writeFileSync(file, Buffer.from("\ufeff# 我的配置\r\n", "utf16le"));
  assert.equal(installProfile(file, "powershell", home, dir), "added");
  const bytes = readFileSync(file);
  assert.deepEqual([bytes[0], bytes[1]], [0xff, 0xfe]);
  assert.equal(bytes.subarray(2).toString("utf16le"), `# 我的配置\r\n${line("powershell")}\r\n`);
});

test("the function file is rewritten when nk is updated, and only if it is there", (t) => {
  const home = tempDir(t);
  refreshScripts(home, "1.0.0");
  assert.ok(!existsSync(scriptPath(home, "zsh")), "nothing is written for a shell that was never set up");
  assert.ok(writeScript(home, "zsh", "1.0.0"));
  assert.ok(!writeScript(home, "zsh", "1.0.0"), "the same text is not written again");
  assert.match(readFileSync(scriptPath(home, "zsh"), "utf8"), /written by nk 1\.0\.0/);
  refreshScripts(home, "1.1.0");
  assert.equal(readFileSync(scriptPath(home, "zsh"), "utf8"), scriptText("zsh", "1.1.0"));
  assert.ok(!existsSync(scriptPath(home, "fish")));
});

test("nk shell-init --install writes one line to the profile of the login shell, or of the shell named", { skip: process.platform === "win32" ? "asks PowerShell, which the PowerShell tests cover" : false }, (t) => {
  const root = tempDir(t);
  const home = join(root, "nook-home");
  const env = { HOME: root, SHELL: "/bin/bash", ZDOTDIR: "", XDG_CONFIG_HOME: "" };
  const first = nk(["shell-init", "--install"], { cwd: root, home, env });
  assert.equal(first.status, 0);
  assert.equal(first.out, "");
  assert.match(first.err, /Added nks to .*\.bashrc \(one line; the function is in .*nks\.bash\)/);
  assert.equal(readFileSync(join(root, ".bashrc"), "utf8"), `${profileLine("bash", home, root)}\n`);
  assert.equal(readFileSync(scriptPath(home, "bash"), "utf8"), scriptText("bash"));
  assert.match(nk(["shell-init", "--install"], { cwd: root, home, env }).err, /nks is already in .*\.bashrc/);
  assert.match(nk(["shell-init", "--install", "fish"], { cwd: root, home, env }).err, /Added nks to .*config\.fish/);
  const unknown = nk(["shell-init", "--install"], { cwd: root, home, env: { ...env, SHELL: "/bin/tcsh" } });
  assert.equal(unknown.status, 1);
  assert.match(unknown.err, /Cannot tell which shell you use \(\/bin\/tcsh\)/);

  // The line works: a new bash loads the function from the file.
  if (has("bash")) {
    const loaded = spawnSync("bash", ["-c", `. "${join(root, ".bashrc")}"; type -t nks`], { env: { ...process.env, ...env }, encoding: "utf8" });
    assert.equal(loaded.stdout.trim(), "function");
  }
});

test("zsh without compinit: --install and doctor say which line to add", (t) => {
  const root = tempDir(t);
  const lines = [];
  const sink = { write: (text) => lines.push(text) };
  const ctx = createContext({ env: { ...process.env, NOOK_HOME: join(root, "nook"), HOME: root, SHELL: "/bin/zsh" }, cwd: root, out: sink, err: sink });
  const file = join(root, ".zshrc");
  installInto(ctx, [{ shell: "zsh", file }], { completion: () => "off" });
  assert.match(lines.join(""), /Add this line to .*\.zshrc, above nk's line: autoload -Uz compinit && compinit/);
  lines.length = 0;
  doctor(ctx, { shellProfiles: () => [{ shell: "zsh", file }], completion: () => "off" });
  assert.match(lines.join(""), /nks: .*\.zshrc loads .*nks\.zsh/);
  assert.match(lines.join(""), /Tab completion for nk is off: .*Add this line above nk's: autoload -Uz compinit && compinit/);
  lines.length = 0;
  writeFileSync(file, "# >>> nk shell-init >>>\nnks() { :; }\n# <<< nk shell-init <<<\n");
  doctor(ctx, { shellProfiles: () => [{ shell: "zsh", file }], completion: () => "on" });
  assert.match(lines.join(""), /holds the whole nks function an older nk wrote; nk shell-init --install turns it into one line/);
});

test("zsh: compinit after nk's line still gets completion; zshCompletion asks zsh itself", { skip: has("zsh") ? false : "zsh is not installed" }, (t) => {
  const root = tempDir(t);
  const home = join(root, "nook");
  writeScript(home, "zsh");
  const env = { ...process.env, HOME: root, ZDOTDIR: root };
  writeFileSync(join(root, ".zshrc"), `${profileLine("zsh", home, root)}\n`);
  assert.equal(zshCompletion(env), "off");
  writeFileSync(join(root, ".zshrc"), `${profileLine("zsh", home, root)}\nautoload -Uz compinit && compinit -u\n`);
  assert.equal(zshCompletion(env), "on");
  // compinit ran after nk's line: completion is registered at the first prompt.
  const result = spawnSync("zsh", ["-ic", "_nk_compdef_later 2>/dev/null; print -r -- ${_comps[nks]}"], { env, encoding: "utf8", timeout: 15000 });
  assert.equal(result.stdout.trim().split("\n").pop(), "_nks_complete");
});

test("nk init offers nks in a terminal, once; with --yes it only says how", async (t) => {
  const root = tempDir(t);
  const home = join(root, "nook-home");
  const repo = makeRepo(join(root, "demo"));
  const file = join(root, "profile.ps1");
  const shellProfiles = () => [{ shell: "powershell", file }];
  const session = (answer) => {
    const err = [];
    const asked = [];
    const ctx = createContext({ env: { ...process.env, NOOK_HOME: home }, cwd: repo, out: { write() {} }, err: { write: (text) => err.push(text) } });
    const prompter = {
      interactive: true,
      yes: false,
      ask: async (question, fallback) => fallback,
      confirm: async (question, fallback) => (asked.push(question), /Add nks/.test(question) ? answer : fallback),
    };
    return { ctx, prompter, asked: () => asked.filter((question) => /nks/.test(question)), err: () => err.join("") };
  };

  // Declined: nothing is written, and the next init asks again.
  let run = session(false);
  assert.equal(await init(run.ctx, { prompter: run.prompter, shellProfiles }), 0);
  assert.equal(run.asked().length, 1);
  assert.match(run.asked()[0], /Add nks to .*profile\.ps1\?/);
  assert.equal(profileState(file, "powershell", home), "missing");
  assert.match(run.err(), /nk shell-init --install/);

  run = session(true);
  assert.equal(await init(run.ctx, { prompter: run.prompter, shellProfiles }), 0);
  assert.equal(profileState(file, "powershell", home), "current");
  assert.match(run.err(), /Added nks to .*profile\.ps1/);

  // It is in: init does not ask again.
  run = session(true);
  assert.equal(await init(run.ctx, { prompter: run.prompter, shellProfiles }), 0);
  assert.equal(run.asked().length, 0);

  // --yes is a script or an agent: the profile is not looked for and not written.
  const other = join(root, "other.ps1");
  run = session(true);
  const never = () => assert.fail("looked for a profile");
  assert.equal(await init(run.ctx, { yes: true, prompter: { ...run.prompter, yes: true }, shellProfiles: never }), 0);
  assert.equal(profileState(other, "powershell"), "missing");
  assert.match(run.err(), /To go to a workspace from your shell \(nks\): nk shell-init --install/);
});

// Tab in each shell, asked the way the shell itself asks: a command, a workspace for nks,
// and what follows a finished word (the current word is then empty).
const BASH_TAB = (words) => `COMP_WORDS=(${words.map((word) => `"${word}"`).join(" ")}); COMP_CWORD=${words.length - 1}; _${words[0]}_complete; printf '%s\\n' "\${COMPREPLY[@]}"; echo --`;
const ZSH_TAB = (words) => `words=(${words.map((word) => `"${word}"`).join(" ")}); CURRENT=${words.length}; _${words[0]}_complete; echo --`;
const PS_TAB = (line) => `(TabExpansion2 '${line}' ${line.length}).CompletionMatches | ForEach-Object { $_.CompletionText }; Write-Output '--'`;
const QUERIES = [["nk", "sw"], ["nks", "b"], ["nk", "rm", ""]];
const POWERSHELL_TAB = ["Invoke-Expression (& nk shell-init powershell | Out-String)", ...QUERIES.map((words) => PS_TAB(words.join(" ")))].join("; ");
const TABS = {
  bash: ["bash", ["-c", `eval "$(nk shell-init bash)"; ${QUERIES.map(BASH_TAB).join("; ")}`]],
  // Outside the line editor zsh has no compadd; a stand-in prints what it was given.
  zsh: ["zsh", ["-c", `eval "$(nk shell-init zsh)"; compadd() { print -l -- \${(P)2} }; ${QUERIES.map(ZSH_TAB).join("; ")}`]],
  // fish's echo takes a lone -- as the end of its options, so the divider is given behind one.
  fish: ["fish", ["-c", `nk shell-init fish | source; ${QUERIES.map((words) => `complete -C "${words.join(" ")}"; echo -- --`).join("; ")}`]],
  pwsh: ["pwsh", ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL_TAB]],
  powershell: ["powershell", ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL_TAB]],
};

for (const [name, [program, args]] of Object.entries(TABS)) {
  const skip = (name === "powershell" && process.platform !== "win32") || !has(program) ? `${program} is not installed` : false;
  test(`Tab in ${name}: commands and workspace names for nk, workspace names for nks`, { skip }, (t) => {
    const { run } = setup(t);
    const result = run(program, args);
    // fish puts a description after a tab; only the word counts.
    const groups = result.lines.join("\n").split("--").map((group) => group.split("\n").map((line) => line.split("\t")[0].trim()).filter(Boolean));
    assert.deepEqual(groups.slice(0, 3), [["switch"], ["beta"], ["beta"]], `${result.lines.join("\n")}\n${result.err}`);
  });
}
