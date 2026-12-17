import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ValidationError,
  addNote,
  deleteNote,
  ensureDataDir,
  filterNotes,
  listNotes,
  resolveDataDir,
  toggleNote,
} from "./store.mjs";

const APP_VERSION = "1.0.0";

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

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

function decodeNoteId(rawId) {
  try {
    return decodeURIComponent(rawId);
  } catch {
    throw new HttpError(400, "Invalid note id encoding");
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function assertSameOrigin(req) {
  const secFetchSite = String(
    req.headers["sec-fetch-site"] || "",
  ).toLowerCase();
  if (secFetchSite === "cross-site") {
    throw new HttpError(403, "Cross-site requests are not allowed");
  }
  const origin = req.headers.origin;
  if (!origin) {
    return;
  }
  let originHost = "";
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new HttpError(403, "Invalid request origin");
  }
  if (!req.headers.host || originHost !== req.headers.host) {
    throw new HttpError(403, "Cross-origin requests are not allowed");
  }
}

function sendJson(res, statusCode, payload) {
  const body = `${JSON.stringify(payload)}\n`;
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendHtml(res, statusCode, html) {
  res.writeHead(statusCode, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(html),
  });
  res.end(html);
}

function redirectHome(res, location = "/") {
  res.writeHead(303, { location });
  res.end();
}

async function readBody(req) {
  const chunks = [];
  let totalBytes = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > 64 * 1024) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    if (!tooLarge) {
      chunks.push(chunk);
    }
  }
  if (tooLarge) {
    throw new HttpError(413, "Request body too large");
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function parsePayload(req) {
  const raw = await readBody(req);
  const contentType = (req.headers["content-type"] || "").toLowerCase();
  if (contentType.includes("application/json")) {
    let parsed = {};
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new HttpError(400, "Invalid JSON body");
      }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HttpError(400, "Request body must be a JSON object");
    }
    return { format: "json", data: parsed };
  }
  const params = new URLSearchParams(raw);
  return {
    format: "form",
    data: {
      title: params.get("title") ?? "",
      tag: params.get("tag") ?? "",
    },
  };
}

function renderPage(notes, { query = "", status = "all", error = "" } = {}) {
  const itemsHtml =
    notes.length === 0
      ? '<p data-testid="empty-state">No notes found.</p>'
      : `<ul role="list" aria-label="Notes list">${notes
          .map((note) => {
            const stateLabel = note.done ? "done" : "open";
            const tagHtml = note.tag
              ? ` <span class="tag">[${escapeHtml(note.tag)}]</span>`
              : "";
            return `<li data-note-id="${escapeHtml(note.id)}" data-note-status="${stateLabel}">
  <span class="status">${stateLabel}</span>
  <span class="title">${escapeHtml(note.title)}</span>${tagHtml}
  <form method="post" action="/api/notes/${encodeURIComponent(note.id)}/toggle" style="display:inline">
    <button type="submit" aria-label="Toggle ${escapeHtml(note.title)}">Toggle</button>
  </form>
  <form method="post" action="/api/notes/${encodeURIComponent(note.id)}/delete" style="display:inline">
    <button type="submit" aria-label="Delete ${escapeHtml(note.title)}">Delete</button>
  </form>
</li>`;
          })
          .join("\n")}</ul>`;

  const errorHtml = error
    ? `<p role="alert" data-testid="error-message">${escapeHtml(error)}</p>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Notebox</title>
</head>
<body>
  <main>
    <h1>Notebox</h1>
    ${errorHtml}
    <section aria-label="Create note section">
      <form method="post" action="/api/notes" aria-label="Add note">
        <label>Title <input type="text" name="title" aria-label="Note title" required></label>
        <label>Tag <input type="text" name="tag" aria-label="Note tag"></label>
        <button type="submit">Add Note</button>
      </form>
    </section>
    <section aria-label="Filter notes section">
      <form method="get" action="/" aria-label="Filter notes">
        <label>Search <input type="search" name="q" aria-label="Search notes" value="${escapeHtml(query)}"></label>
        <label>Status
          <select name="status" aria-label="Status filter">
            <option value="all"${status === "all" ? " selected" : ""}>All</option>
            <option value="open"${status === "open" ? " selected" : ""}>Open</option>
            <option value="done"${status === "done" ? " selected" : ""}>Done</option>
          </select>
        </label>
        <button type="submit">Apply Filter</button>
      </form>
    </section>
    <section aria-label="Notes section">
      ${itemsHtml}
    </section>
  </main>
</body>
</html>
`;
}

export function createRequestHandler({ dataDir } = {}) {
  const resolvedDataDir = ensureDataDir(dataDir);

  return async function handleRequest(req, res) {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const { pathname, searchParams } = url;
      const method = req.method || "GET";

      if (method !== "GET" && method !== "HEAD") {
        assertSameOrigin(req);
      }

      if (method === "GET" && pathname === "/healthz") {
        const notes = listNotes(resolvedDataDir);
        sendJson(res, 200, {
          status: "ok",
          app: "notebox",
          version: APP_VERSION,
          pid: process.pid,
          dataDir: resolvedDataDir,
          noteCount: notes.length,
        });
        return;
      }

      if (method === "GET" && pathname === "/") {
        const query = searchParams.get("q") || "";
        const status = searchParams.get("status") || "all";
        const notes = filterNotes(listNotes(resolvedDataDir), {
          query,
          status,
        });
        sendHtml(res, 200, renderPage(notes, { query, status }));
        return;
      }

      if (method === "GET" && pathname === "/api/notes") {
        const query = searchParams.get("q") || "";
        const status = searchParams.get("status") || "all";
        const notes = filterNotes(listNotes(resolvedDataDir), {
          query,
          status,
        });
        sendJson(res, 200, { notes });
        return;
      }

      if (method === "POST" && pathname === "/api/notes") {
        const { format, data } = await parsePayload(req);
        try {
          const note = addNote(resolvedDataDir, {
            title: data.title,
            tag: data.tag,
          });
          if (format === "json") {
            sendJson(res, 201, { note });
          } else {
            redirectHome(res);
          }
        } catch (err) {
          if (!(err instanceof ValidationError)) {
            throw err;
          }
          const message = err.message;
          if (format === "json") {
            sendJson(res, 400, { error: message });
          } else {
            sendHtml(
              res,
              400,
              renderPage(listNotes(resolvedDataDir), { error: message }),
            );
          }
        }
        return;
      }

      const toggleMatch = pathname.match(/^\/api\/notes\/([^/]+)\/toggle$/);
      if (method === "POST" && toggleMatch) {
        const note = toggleNote(resolvedDataDir, decodeNoteId(toggleMatch[1]));
        const wantsJson = (req.headers.accept || "").includes(
          "application/json",
        );
        if (!note) {
          sendJson(res, 404, { error: "Note not found" });
          return;
        }
        if (wantsJson) {
          sendJson(res, 200, { note });
        } else {
          redirectHome(res);
        }
        return;
      }

      const deleteMatch = pathname.match(
        /^\/api\/notes\/([^/]+)(?:\/delete)?$/,
      );
      if (
        deleteMatch &&
        ((method === "DELETE" && !pathname.endsWith("/delete")) ||
          (method === "POST" && pathname.endsWith("/delete")))
      ) {
        const removed = deleteNote(
          resolvedDataDir,
          decodeNoteId(deleteMatch[1]),
        );
        const wantsJson =
          method === "DELETE" ||
          (req.headers.accept || "").includes("application/json");
        if (!removed) {
          sendJson(res, 404, { error: "Note not found" });
          return;
        }
        if (wantsJson) {
          sendJson(res, 200, { deleted: removed });
        } else {
          redirectHome(res);
        }
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const statusCode = err instanceof HttpError ? err.statusCode : 500;
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, statusCode, { error: message });
    }
  };
}

export function createAppServer({ dataDir } = {}) {
  return createServer(createRequestHandler({ dataDir }));
}

export function parseServerArgs(argv) {
  const envPort = process.env.PORT?.trim();
  let port = envPort ? Number(envPort) : 3000;
  let dataDir = process.env.DATA_DIR || "";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port") {
      if (i + 1 >= argv.length) {
        throw new Error("--port requires a value");
      }
      port = Number(argv[++i]);
    } else if (arg.startsWith("--port=")) {
      const rawPort = arg.slice("--port=".length);
      if (!rawPort) {
        throw new Error("--port requires a value");
      }
      port = Number(rawPort);
    } else if (arg === "--data-dir") {
      if (i + 1 >= argv.length) {
        throw new Error("--data-dir requires a value");
      }
      dataDir = argv[++i];
    } else if (arg.startsWith("--data-dir=")) {
      dataDir = arg.slice("--data-dir=".length);
    }
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${port}`);
  }
  return { port, dataDir: resolveDataDir(dataDir) };
}

if (isMainModule(import.meta.url)) {
  const { port, dataDir } = parseServerArgs(process.argv.slice(2));
  const server = createAppServer({ dataDir });

  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    const actualPort =
      typeof address === "object" && address ? address.port : port;
    process.stdout.write(
      `READY url=http://127.0.0.1:${actualPort} dataDir=${dataDir} pid=${process.pid}\n`,
    );
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
