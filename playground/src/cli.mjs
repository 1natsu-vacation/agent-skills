import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  addNote,
  deleteNote,
  filterNotes,
  listNotes,
  resolveDataDir,
  toggleNote,
} from "./store.mjs";

const USAGE = `Usage:
  node src/cli.mjs [--data-dir <dir>] add <title> [--tag <tag>]
  node src/cli.mjs [--data-dir <dir>] list [--status all|open|done] [--query <text>] [--json]
  node src/cli.mjs [--data-dir <dir>] toggle <id>
  node src/cli.mjs [--data-dir <dir>] delete <id>
`;

const VALID_STATUSES = new Set(["all", "open", "done"]);

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(fileURLToPath(metaUrl)) ===
      realpathSync(path.resolve(process.argv[1]))
    );
  } catch {
    return fileURLToPath(metaUrl) === path.resolve(process.argv[1]);
  }
}

export function runCli(
  argv,
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  const args = [...argv];
  let dataDir = process.env.DATA_DIR || "";
  const rest = [];

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === "--data-dir") {
      if (i + 1 >= args.length) {
        io.stderr.write("Error: --data-dir requires a value\n");
        return 1;
      }
      dataDir = args[++i];
    } else if (token.startsWith("--data-dir=")) {
      dataDir = token.slice("--data-dir=".length);
    } else {
      rest.push(token);
    }
  }

  const resolvedDataDir = resolveDataDir(dataDir);
  const [command, ...cmdArgs] = rest;

  if (
    !command ||
    command === "help" ||
    command === "--help" ||
    command === "-h"
  ) {
    io.stdout.write(USAGE);
    return 0;
  }

  try {
    if (command === "add") {
      let tag = "";
      const titleParts = [];
      for (let i = 0; i < cmdArgs.length; i++) {
        if (cmdArgs[i] === "--tag") {
          if (i + 1 >= cmdArgs.length) {
            io.stderr.write("Error: --tag requires a value\n");
            return 1;
          }
          tag = cmdArgs[++i];
        } else if (cmdArgs[i].startsWith("--tag=")) {
          tag = cmdArgs[i].slice("--tag=".length);
        } else {
          titleParts.push(cmdArgs[i]);
        }
      }
      const note = addNote(resolvedDataDir, {
        title: titleParts.join(" "),
        tag,
      });
      io.stdout.write(
        `ADDED ${note.id} ${note.title}${note.tag ? ` [${note.tag}]` : ""}\n`,
      );
      return 0;
    }

    if (command === "list") {
      let status = "all";
      let query = "";
      let asJson = false;
      for (let i = 0; i < cmdArgs.length; i++) {
        const arg = cmdArgs[i];
        if (arg === "--status") {
          if (i + 1 >= cmdArgs.length) {
            io.stderr.write("Error: --status requires a value\n");
            return 1;
          }
          status = cmdArgs[++i];
        } else if (arg.startsWith("--status=")) {
          status = arg.slice("--status=".length);
        } else if (arg === "--query") {
          if (i + 1 >= cmdArgs.length) {
            io.stderr.write("Error: --query requires a value\n");
            return 1;
          }
          query = cmdArgs[++i];
        } else if (arg.startsWith("--query=")) {
          query = arg.slice("--query=".length);
        } else if (arg === "--json") {
          asJson = true;
        } else {
          io.stderr.write(`Error: unknown option for list: ${arg}\n`);
          return 1;
        }
      }
      if (!VALID_STATUSES.has(status)) {
        io.stderr.write(
          `Error: invalid status: ${status} (expected all, open, or done)\n`,
        );
        return 1;
      }
      const notes = filterNotes(listNotes(resolvedDataDir), { query, status });
      if (asJson) {
        io.stdout.write(`${JSON.stringify(notes)}\n`);
        return 0;
      }
      if (notes.length === 0) {
        io.stdout.write("No notes.\n");
        return 0;
      }
      for (const note of notes) {
        const mark = note.done ? "[x]" : "[ ]";
        const tag = note.tag ? ` (${note.tag})` : "";
        io.stdout.write(`${mark} ${note.id} ${note.title}${tag}\n`);
      }
      return 0;
    }

    if (command === "toggle") {
      const id = cmdArgs[0];
      if (!id) {
        io.stderr.write("Error: note id is required\n");
        return 1;
      }
      const note = toggleNote(resolvedDataDir, id);
      if (!note) {
        io.stderr.write(`Error: note not found: ${id}\n`);
        return 1;
      }
      io.stdout.write(`TOGGLED ${note.id} done=${note.done}\n`);
      return 0;
    }

    if (command === "delete") {
      const id = cmdArgs[0];
      if (!id) {
        io.stderr.write("Error: note id is required\n");
        return 1;
      }
      const removed = deleteNote(resolvedDataDir, id);
      if (!removed) {
        io.stderr.write(`Error: note not found: ${id}\n`);
        return 1;
      }
      io.stdout.write(`DELETED ${removed.id}\n`);
      return 0;
    }

    io.stderr.write(`Error: unknown command: ${command}\n`);
    return 1;
  } catch (err) {
    io.stderr.write(
      `Error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
