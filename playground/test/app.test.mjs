import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "../src/cli.mjs";
import { createRequestHandler, parseServerArgs } from "../src/server.mjs";

const CLI_ENTRY = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));

const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "notebox-test-"));
  tempDirs.push(dir);
  return dir;
}

function createBufferIo() {
  let stdout = "";
  let stderr = "";
  return {
    stdout: {
      write: (chunk) => {
        stdout += String(chunk);
      },
    },
    stderr: {
      write: (chunk) => {
        stderr += String(chunk);
      },
    },
    read: () => ({ stdout, stderr }),
  };
}

async function invoke(
  handler,
  { method = "GET", url = "/", headers = {}, body = "" } = {},
) {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  req.method = method;
  req.url = url;
  req.headers = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );

  let statusCode = 200;
  let responseHeaders = {};
  let responseBody = "";
  const res = {
    writeHead(code, hdrs = {}) {
      statusCode = code;
      responseHeaders = hdrs;
    },
    end(chunk = "") {
      responseBody += String(chunk);
    },
  };

  await handler(req, res);
  return { statusCode, headers: responseHeaders, body: responseBody };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("notebox CLI", () => {
  it("adds, lists, toggles, and deletes notes in an isolated DATA_DIR", () => {
    const dataDir = makeTempDir();

    const addIo = createBufferIo();
    assert.equal(
      runCli(
        ["--data-dir", dataDir, "add", "Buy milk", "--tag", "home"],
        addIo,
      ),
      0,
    );
    const idMatch = addIo
      .read()
      .stdout.match(/^ADDED ([a-f0-9-]+) Buy milk \[home\]\n$/);
    assert.ok(idMatch, `unexpected add output: ${addIo.read().stdout}`);
    const noteId = idMatch[1];

    const listIo = createBufferIo();
    assert.equal(runCli(["--data-dir", dataDir, "list", "--json"], listIo), 0);
    const notes = JSON.parse(listIo.read().stdout);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].done, false);

    const toggleIo = createBufferIo();
    assert.equal(
      runCli(["--data-dir", dataDir, "toggle", noteId], toggleIo),
      0,
    );
    assert.match(toggleIo.read().stdout, /done=true/);

    const deleteIo = createBufferIo();
    assert.equal(
      runCli(["--data-dir", dataDir, "delete", noteId], deleteIo),
      0,
    );
    assert.match(deleteIo.read().stdout, new RegExp(`DELETED ${noteId}`));
  });

  it("exits non-zero when title is missing or id is unknown", () => {
    const dataDir = makeTempDir();
    const emptyIo = createBufferIo();
    assert.equal(runCli(["--data-dir", dataDir, "add"], emptyIo), 1);
    assert.match(emptyIo.read().stderr, /title is required/i);

    const missingIo = createBufferIo();
    assert.equal(
      runCli(["--data-dir", dataDir, "delete", "missing-id"], missingIo),
      1,
    );
    assert.match(missingIo.read().stderr, /note not found/i);

    const missingValIo = createBufferIo();
    assert.equal(runCli(["--data-dir"], missingValIo), 1);
    assert.match(missingValIo.read().stderr, /--data-dir requires a value/);

    const badStatusIo = createBufferIo();
    assert.equal(
      runCli(["--data-dir", dataDir, "list", "--status=bogus"], badStatusIo),
      1,
    );
    assert.match(badStatusIo.read().stderr, /invalid status/i);
  });

  it("supports --status= and --query= flags and symlinked CLI invocation", () => {
    const dataDir = makeTempDir();
    assert.equal(
      runCli(
        ["--data-dir", dataDir, "add", "Open item", "--tag=alpha"],
        createBufferIo(),
      ),
      0,
    );
    const doneAdd = createBufferIo();
    assert.equal(
      runCli(
        ["--data-dir", dataDir, "add", "Done item", "--tag=beta"],
        doneAdd,
      ),
      0,
    );
    const doneId = doneAdd.read().stdout.split(" ")[1];
    assert.equal(
      runCli(["--data-dir", dataDir, "toggle", doneId], createBufferIo()),
      0,
    );

    const filteredIo = createBufferIo();
    assert.equal(
      runCli(
        [
          "--data-dir",
          dataDir,
          "list",
          "--status=open",
          "--query=alpha",
          "--json",
        ],
        filteredIo,
      ),
      0,
    );
    const filtered = JSON.parse(filteredIo.read().stdout);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].title, "Open item");

    const linkDir = makeTempDir();
    const symlinkCli = path.join(linkDir, "cli-link.mjs");
    symlinkSync(CLI_ENTRY, symlinkCli);
    const helpOut = execFileSync(process.execPath, [symlinkCli, "--help"], {
      encoding: "utf8",
    });
    assert.match(helpOut, /Usage:/);
  });
});

describe("notebox Web UI and HTTP API", () => {
  it("serves /healthz, ARIA-labeled HTML forms, and isolated JSON CRUD", async () => {
    const dataDir = makeTempDir();
    const handler = createRequestHandler({ dataDir });

    const healthRes = await invoke(handler, { method: "GET", url: "/healthz" });
    assert.equal(healthRes.statusCode, 200);
    const health = JSON.parse(healthRes.body);
    assert.equal(health.status, "ok");
    assert.equal(health.app, "notebox");
    assert.equal(health.noteCount, 0);

    const createRes = await invoke(handler, {
      method: "POST",
      url: "/api/notes",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Ship M1", tag: "work" }),
    });
    assert.equal(createRes.statusCode, 201);
    const { note } = JSON.parse(createRes.body);
    assert.equal(note.title, "Ship M1");

    const htmlRes = await invoke(handler, { method: "GET", url: "/" });
    assert.equal(htmlRes.statusCode, 200);
    assert.match(htmlRes.body, /aria-label="Add note"/);
    assert.match(htmlRes.body, /aria-label="Note title"/);
    assert.match(htmlRes.body, /aria-label="Filter notes"/);
    assert.match(htmlRes.body, /Ship M1/);

    const formRes = await invoke(handler, {
      method: "POST",
      url: "/api/notes",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "title=Form+Note&tag=ui",
    });
    assert.equal(formRes.statusCode, 303);

    const toggleRes = await invoke(handler, {
      method: "POST",
      url: `/api/notes/${note.id}/toggle`,
      headers: { accept: "application/json" },
    });
    assert.equal(toggleRes.statusCode, 200);
    const toggled = JSON.parse(toggleRes.body);
    assert.equal(toggled.note.done, true);

    const deleteRes = await invoke(handler, {
      method: "DELETE",
      url: `/api/notes/${note.id}`,
    });
    assert.equal(deleteRes.statusCode, 200);

    const listRes = await invoke(handler, {
      method: "GET",
      url: "/api/notes?status=open",
    });
    const list = JSON.parse(listRes.body);
    assert.equal(list.notes.length, 1);
    assert.equal(list.notes[0].title, "Form Note");
  });

  it("returns 4xx for malformed JSON, non-object JSON, oversize bodies, and invalid URI encoding", async () => {
    const dataDir = makeTempDir();
    const handler = createRequestHandler({ dataDir });

    const badJson = await invoke(handler, {
      method: "POST",
      url: "/api/notes",
      headers: { "content-type": "application/json" },
      body: "{invalid",
    });
    assert.equal(badJson.statusCode, 400);
    assert.match(badJson.body, /Invalid JSON body/);

    const nullJson = await invoke(handler, {
      method: "POST",
      url: "/api/notes",
      headers: { "content-type": "application/json" },
      body: "null",
    });
    assert.equal(nullJson.statusCode, 400);
    assert.match(nullJson.body, /JSON object/);

    const tooLarge = await invoke(handler, {
      method: "POST",
      url: "/api/notes",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "a".repeat(70 * 1024) }),
    });
    assert.equal(tooLarge.statusCode, 413);

    const badUri = await invoke(handler, {
      method: "POST",
      url: "/api/notes/%E0%A4%A/toggle",
    });
    assert.equal(badUri.statusCode, 400);
    assert.match(badUri.body, /Invalid note id encoding/);

    const emptyTitle = await invoke(handler, {
      method: "POST",
      url: "/api/notes",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "   " }),
    });
    assert.equal(emptyTitle.statusCode, 400);
    assert.match(emptyTitle.body, /title is required/i);
  });

  it("returns 500 on storage failure and enforces same-origin and HTML escaping", async () => {
    const dataDir = makeTempDir();
    const handler = createRequestHandler({ dataDir });

    const crossOriginPost = await invoke(handler, {
      method: "POST",
      url: "/api/notes",
      headers: {
        host: "127.0.0.1:3000",
        origin: "https://evil.example",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "title=CSRF",
    });
    assert.equal(crossOriginPost.statusCode, 403);

    const crossSiteToggle = await invoke(handler, {
      method: "POST",
      url: "/api/notes/abc/toggle",
      headers: { "sec-fetch-site": "cross-site" },
    });
    assert.equal(crossSiteToggle.statusCode, 403);

    const sameOriginCreate = await invoke(handler, {
      method: "POST",
      url: "/api/notes",
      headers: {
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "Safe <script>\"'& note" }),
    });
    assert.equal(sameOriginCreate.statusCode, 201);

    const xssCheck = await invoke(handler, {
      method: "GET",
      url: "/?q=%3Cscript%3E%22%27%26",
    });
    assert.equal(xssCheck.statusCode, 200);
    assert.doesNotMatch(xssCheck.body, /<script>"'&/);
    assert.match(xssCheck.body, /&lt;script&gt;&quot;&#39;&amp;/);

    writeFileSync(path.join(dataDir, "notes.json"), "{corrupt", "utf8");
    const storageFailure = await invoke(handler, {
      method: "POST",
      url: "/api/notes",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Valid title" }),
    });
    assert.equal(storageFailure.statusCode, 500);
  });

  it("parses --port and --data-dir CLI flags and rejects missing values", () => {
    const parsed = parseServerArgs([
      "--port",
      "4123",
      "--data-dir",
      "/tmp/notebox-custom",
    ]);
    assert.equal(parsed.port, 4123);
    assert.equal(parsed.dataDir, "/tmp/notebox-custom");

    const prevPort = process.env.PORT;
    try {
      process.env.PORT = "";
      assert.equal(parseServerArgs([]).port, 3000);
    } finally {
      if (prevPort === undefined) {
        delete process.env.PORT;
      } else {
        process.env.PORT = prevPort;
      }
    }

    assert.throws(() => parseServerArgs(["--port"]), /--port requires a value/);
    assert.throws(
      () => parseServerArgs(["--port="]),
      /--port requires a value/,
    );
    assert.throws(
      () => parseServerArgs(["--data-dir"]),
      /--data-dir requires a value/,
    );
  });
});
