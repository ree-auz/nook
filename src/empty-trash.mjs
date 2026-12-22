// @ts-check
// Run by nk in the background: node empty-trash.mjs <trash folder>. Deletes what
// nk rm and nk clean moved there, then exits. See trash.mjs.
import { claimTrash, emptyTrash, releaseTrash, trashEntries } from "./trash.mjs";

const root = process.argv[2];
const log = (text) => process.stdout.write(`${new Date().toISOString()} ${text}\n`);

if (root && claimTrash(root)) {
  try {
    // Another nk rm can add a folder while this one runs; go round until only failures are left.
    const failed = new Set();
    while (trashEntries(root).some((name) => !failed.has(name))) {
      for (const { name } of emptyTrash(root, { log, skip: failed })) failed.add(name);
    }
  } finally {
    releaseTrash(root);
  }
}
