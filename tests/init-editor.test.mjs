import assert from "node:assert/strict";
import test from "node:test";
import { editorCommand } from "../src/commands/init.mjs";
import { tempDir, write } from "./helpers.mjs";

const file = "/home/me/nook/shared/demo/.env";

test("VISUAL or EDITOR is used and waited for, on every platform", () => {
  for (const platform of ["darwin", "win32", "linux"]) {
    assert.deepEqual(editorCommand({ EDITOR: "code --wait" }, file, platform), { command: ["code", "--wait", file], waits: true });
    assert.deepEqual(editorCommand({ VISUAL: "nano", EDITOR: "vi" }, file, platform), { command: ["nano", file], waits: true });
  }
});

test("Notepad on Windows is waited for: closing it ends the process", () => {
  assert.deepEqual(editorCommand({}, file, "win32"), { command: ["notepad", file], waits: true });
});

test("TextEdit on macOS is not waited for: it keeps running after its window closes", () => {
  const open = editorCommand({}, file, "darwin");
  assert.deepEqual(open, { command: ["open", "-t", file], waits: false });
  assert.ok(!open.command.includes("-W"));
});

test("xdg-open returns at once, so nk asks for Enter instead", (t) => {
  const bin = tempDir(t);
  write(bin, { "xdg-open": "#!/bin/sh\n" });
  assert.deepEqual(editorCommand({ PATH: bin }, file, "linux"), { command: ["xdg-open", file], waits: false });
  assert.equal(editorCommand({ PATH: "" }, file, "linux"), null);
});
