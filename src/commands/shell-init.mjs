// @ts-check
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { which } from "../agents.mjs";
import { NookError } from "../errors.mjs";

/**
 * A program cannot change the folder of the shell that started it, so going
 * to a workspace takes a function of the shell itself: nks. It runs
 * nk switch, which draws its list on stderr, and changes to the folder that
 * comes back on stdout. Nothing comes back when the list was left or nk
 * failed, and the function then stays where it is.
 *
 * nk shell-init <shell> prints the function. nk shell-init --install, and
 * nk init after asking, write it to a file in ~/nook/shell and add one line
 * to the shell's profile that loads that file, so that a new terminal has nks
 * without starting nk first. nk rewrites the file when it is updated.
 */
const SHELLS = {
  powershell: {
    load: "Invoke-Expression (& nk shell-init powershell | Out-String)",
    profile: "$PROFILE",
    // nk prints the folder as UTF-8. PowerShell reads a program's output in the console's
    // encoding, which on Windows is often another one, so it is set for this one call:
    // otherwise a folder with letters outside ASCII would come back garbled.
    // Completion: nk tells what can come next (nk __complete). The current word goes first
    // behind "=", since PowerShell drops an empty argument to a program.
    code: `function nks {
    param([string]$NookName)
    $nookArgs = @(@($NookName) + $args | Where-Object { $_ })
    $nookEncoding = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        $nookPath = & nk switch @nookArgs
    } finally {
        [Console]::OutputEncoding = $nookEncoding
    }
    if ($LASTEXITCODE -eq 0 -and $nookPath) {
        Set-Location -LiteralPath $nookPath
    }
}
Register-ArgumentCompleter -CommandName nks -ParameterName NookName -ScriptBlock {
    param($commandName, $parameterName, $wordToComplete)
    & nk __complete "=$wordToComplete" switch 2>$null | ForEach-Object {
        [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
    }
}
Register-ArgumentCompleter -Native -CommandName nk -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $nookBefore = @($commandAst.CommandElements | Select-Object -Skip 1 |
        Where-Object { $_.Extent.EndOffset -lt $cursorPosition } | ForEach-Object { $_.ToString() })
    & nk __complete "=$wordToComplete" @nookBefore 2>$null | ForEach-Object {
        [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
    }
}`,
  },
  bash: {
    load: 'eval "$(nk shell-init bash)"',
    profile: "~/.bashrc",
    code: `nks() {
  local nook_path
  nook_path="$(command nk switch "$@")" || return
  [ -n "$nook_path" ] && cd -- "$nook_path"
}
_nk_complete() {
  local IFS=$'\\n'
  COMPREPLY=($(command nk __complete "=\${COMP_WORDS[COMP_CWORD]}" "\${COMP_WORDS[@]:1:COMP_CWORD-1}" 2>/dev/null))
}
_nks_complete() {
  local IFS=$'\\n'
  COMPREPLY=($(command nk __complete "=\${COMP_WORDS[COMP_CWORD]}" switch "\${COMP_WORDS[@]:1:COMP_CWORD-1}" 2>/dev/null))
}
complete -F _nk_complete nk
complete -F _nks_complete nks`,
  },
  zsh: {
    load: 'eval "$(nk shell-init zsh)"',
    profile: "~/.zshrc",
    code: `nks() {
  local nook_path
  nook_path="$(command nk switch "$@")" || return
  [ -n "$nook_path" ] && cd -- "$nook_path"
}
_nk_complete() {
  local -a nook_found
  nook_found=(\${(f)"$(command nk __complete "=\${words[CURRENT]}" "\${(@)words[2,CURRENT-1]}" 2>/dev/null)"})
  compadd -a nook_found
}
_nks_complete() {
  local -a nook_found
  nook_found=(\${(f)"$(command nk __complete "=\${words[CURRENT]}" switch "\${(@)words[2,CURRENT-1]}" 2>/dev/null)"})
  compadd -a nook_found
}
# compdef exists once compinit has run. When it runs later in ~/.zshrc, completion is
# registered at the first prompt instead.
_nk_compdef() {
  (( $+functions[compdef] )) || return 1
  compdef _nk_complete nk
  compdef _nks_complete nks
}
if ! _nk_compdef; then
  _nk_compdef_later() {
    _nk_compdef
    add-zsh-hook -d precmd _nk_compdef_later
  }
  autoload -Uz add-zsh-hook && add-zsh-hook precmd _nk_compdef_later
fi`,
  },
  fish: {
    load: "nk shell-init fish | source",
    profile: "~/.config/fish/config.fish",
    code: `function nks --description "Go to a nk workspace"
    set -l nook_path (command nk switch $argv)
    or return
    test -n "$nook_path"; and cd -- $nook_path
end
function __nk_complete
    set -l nook_before (commandline -opc)
    command nk __complete "="(commandline -ct) $argv $nook_before[2..-1] 2>/dev/null
end
complete -c nk -f -a '(__nk_complete)'
complete -c nks -f -a '(__nk_complete switch)'`,
  },
};

// What people type for the same shells.
const ALIASES = { pwsh: "powershell", ps: "powershell", ps1: "powershell" };

export const SHELL_NAMES = Object.keys(SHELLS);

/** The text nk shell-init prints for a shell: comments on how to load it, then the function. */
export function shellInit(name) {
  const key = resolve(name);
  const shell = SHELLS[key];
  return `# nks: choose a nk workspace and go to its folder (nks <name> goes there without the list).
# Tab completes workspace names for nks, and commands, names and options for nk.
# To have it in every new ${key} session: nk shell-init --install
# Or add this line to ${shell.profile} yourself:
#   ${shell.load}
${shell.code}`;
}

function resolve(name) {
  const key = ALIASES[String(name).toLowerCase()] ?? String(name).toLowerCase();
  if (!Object.hasOwn(SHELLS, key)) throw new NookError(`Unknown shell "${name}"\nUse one of: ${SHELL_NAMES.join(", ")}`);
  return key;
}

/** PowerShell's own answer to where its profile is: the Documents folder can be moved (OneDrive), so it is not worked out here. */
function askPowerShell(program) {
  const result = spawnSync(program, ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $PROFILE"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
  });
  return result.status === 0 ? result.stdout.trim() || null : null;
}

/**
 * The profiles nks belongs in on this machine, as [{ shell, file }].
 * Windows: PowerShell 7 and Windows PowerShell, whichever is installed.
 * Elsewhere: the login shell ($SHELL). `only` names one shell instead.
 *
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string, home?: string, ask?: (program: string) => string | null, only?: string }} [options]
 * @returns {{ shell: string, file: string }[]}
 */
export function profiles({ env = process.env, platform = process.platform, home = env.HOME || homedir(), ask = askPowerShell, only } = {}) {
  const posix = {
    bash: join(home, ".bashrc"),
    zsh: join(env.ZDOTDIR || home, ".zshrc"),
    fish: join(env.XDG_CONFIG_HOME || join(home, ".config"), "fish", "config.fish"),
  };
  const powershell = (programs) =>
    programs.flatMap((program) => {
      const file = which(program, env) ? ask(program) : null;
      return file ? [{ shell: "powershell", file }] : [];
    });
  const key = only ? resolve(only) : platform === "win32" ? "powershell" : basename(env.SHELL || "");
  if (key === "powershell" || key === "pwsh") return powershell(platform === "win32" ? ["pwsh", "powershell"] : ["pwsh"]);
  return Object.hasOwn(posix, key) ? [{ shell: key, file: posix[key] }] : [];
}

// What an older nk wrote into a profile: the whole function, between these markers.
const BEGIN = "# >>> nk shell-init >>>";
const END = "# <<< nk shell-init <<<";
// What ends the one line nk keeps in a profile now.
const MARK = "# nk shell-init";
const EXTENSIONS = { powershell: "ps1", bash: "bash", zsh: "zsh", fish: "fish" };

function nkVersion() {
  return JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
}

/** Where the function for a shell is kept: ~/nook/shell/nks.<shell>. */
export function scriptPath(home, shell) {
  return join(home, "shell", `nks.${EXTENSIONS[resolve(shell)]}`);
}

/** The file a profile loads: the function, under a line that says which nk wrote it. */
export function scriptText(shell, version = nkVersion()) {
  return `# nks for ${resolve(shell)}, written by nk ${version}. nk rewrites this file when it is updated;\n# your profile loads it with one line (nk shell-init --install).\n${SHELLS[resolve(shell)].code}\n`;
}

/** Writes the file for a shell when it is missing or another nk wrote it. True when written. */
export function writeScript(home, shell, version = nkVersion()) {
  const file = scriptPath(home, shell);
  const text = scriptText(shell, version);
  if (existsSync(file) && readFileSync(file, "utf8") === text) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return true;
}

/**
 * Rewrites the files in ~/nook/shell an older nk wrote, so an update reaches
 * every terminal opened after it. Only files already there; cheap when none are.
 */
export function refreshScripts(home, version = nkVersion()) {
  for (const shell of SHELL_NAMES) {
    try {
      if (existsSync(scriptPath(home, shell))) writeScript(home, shell, version);
    } catch {
      // A read-only home, say: the old function keeps working.
    }
  }
}

/** A path as the shell's double quotes take it, with ~ as $HOME where it fits. */
function quoted(path, shell, userHome) {
  if (shell === "powershell") return `'${path.replace(/'/g, "''")}'`;
  const rel = userHome && path.startsWith(userHome + "/") ? path.slice(userHome.length) : null;
  const escape = (text) => text.replace(/[\\"$`]/g, (char) => `\\${char}`);
  return rel === null ? `"${escape(path)}"` : `"$HOME${escape(rel)}"`;
}

/** The one line nk keeps in a profile: it loads the file, when there is one. */
export function profileLine(shell, home, userHome = process.env.HOME || homedir()) {
  const key = resolve(shell);
  const file = quoted(scriptPath(home, key), key, userHome);
  if (key === "powershell") return `if (Test-Path -LiteralPath ${file}) { . ${file} }  ${MARK}`;
  if (key === "fish") return `test -f ${file}; and source ${file}  ${MARK}`;
  return `[ -f ${file} ] && . ${file}  ${MARK}`;
}

/** A profile as text and how to write it back: Windows PowerShell profiles made in Notepad can be UTF-16. */
function readProfile(file) {
  if (!existsSync(file)) return { text: "", encoding: "latin1", bom: "" };
  const bytes = readFileSync(file);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: bytes.subarray(2).toString("utf16le"), encoding: "utf16le", bom: "\ufeff" };
  // Every byte is kept as it is; what nk adds is ASCII, which is the same in every encoding in use.
  return { text: bytes.toString("latin1"), encoding: "latin1", bom: "" };
}

/** Where nk's lines are in a profile's text, old block or one line: [start, end) or null. */
function findOwn(text) {
  const start = text.indexOf(BEGIN);
  if (start !== -1) {
    const end = text.indexOf(END, start);
    return [start, end === -1 ? text.length : end + END.length];
  }
  const match = /^.*# nk shell-init[ \t]*$/m.exec(text);
  return match ? [match.index, match.index + match[0].replace(/\r$/, "").length] : null;
}

/**
 * Whether a profile already has nk's line, as it is now: "missing", "current",
 * "outdated" (a line for another nk home) or "old" (the whole function, as an
 * nk before 0.6 wrote it).
 */
export function profileState(file, shell, home, userHome) {
  const { text } = readProfile(file);
  const own = findOwn(text);
  if (!own) return "missing";
  if (text.includes(BEGIN)) return "old";
  return text.slice(own[0], own[1]) === profileLine(shell, home, userHome) ? "current" : "outdated";
}

/**
 * Puts nk's line into a profile: added at the end, or in place of the line or
 * the block an older nk wrote. Nothing else in the file changes. Returns
 * "added", "updated" or "current".
 */
export function installProfile(file, shell, home, userHome) {
  const state = profileState(file, shell, home, userHome);
  if (state === "current") return "current";
  const { text, encoding, bom } = readProfile(file);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const line = profileLine(shell, home, userHome);
  let next;
  if (state !== "missing") {
    const [start, end] = /** @type {[number, number]} */ (findOwn(text));
    next = text.slice(0, start) + line + text.slice(end);
  } else next = text + (text && !text.endsWith("\n") ? eol : "") + line + eol;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(bom + next, /** @type {BufferEncoding} */ (encoding)));
  return state === "missing" ? "added" : "updated";
}

/**
 * Whether zsh has completion turned on (compinit) once ~/.zshrc has run: nk's
 * completion needs it. Asks zsh itself, which sees what frameworks and sourced
 * files do. "on", "off", or null when zsh cannot be asked.
 */
export function zshCompletion(env = process.env, run = spawnSync) {
  const result = run("zsh", ["-ic", "print -r -- nk-compdef=$+functions[compdef]"], { env, encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] });
  const found = /nk-compdef=(\d)/.exec(result.stdout ?? "");
  return found ? (found[1] === "1" ? "on" : "off") : null;
}

export const COMPINIT_FIX = "autoload -Uz compinit && compinit";

/** Writes nks into the given profiles and says what happened to each. */
export function installInto(ctx, targets, { completion = zshCompletion } = {}) {
  for (const { shell, file } of targets) {
    writeScript(ctx.paths.home, shell);
    const done = installProfile(file, shell, ctx.paths.home, ctx.env.HOME);
    if (done === "current") ctx.info(`nks is already in ${file}`);
    else ctx.ok(`${done === "added" ? "Added nks to" : "Updated nks in"} ${file} (one line; the function is in ${scriptPath(ctx.paths.home, shell)})`);
    if (shell === "zsh" && completion(ctx.env) === "off")
      ctx.warn(`Tab completion for nk needs zsh's completion system, and nothing in ${file} turns it on\nAdd this line to ${file}, above nk's line: ${COMPINIT_FIX}`);
  }
  if (targets.length) ctx.info("Open a new terminal to use it: nks shows your workspaces, nks <name> goes to one");
}

/** nk shell-init <shell> | nk shell-init --install [shell] */
export function printShellInit(ctx, { shell, install = false, find = profiles }) {
  if (install) {
    const targets = find({ env: ctx.env, only: shell });
    if (!targets.length)
      throw new NookError(
        shell
          ? `${shell} is not installed here, so it has no profile to write to`
          : `Cannot tell which shell you use${ctx.env.SHELL ? ` (${ctx.env.SHELL})` : ""}\nName it: nk shell-init --install <shell> (${SHELL_NAMES.join(", ")})`,
      );
    installInto(ctx, targets);
    return 0;
  }
  if (!shell) throw new NookError(`Usage: nk shell-init <shell> | nk shell-init --install [shell]\nShells: ${SHELL_NAMES.join(", ")}`);
  ctx.print(shellInit(shell));
  return 0;
}
