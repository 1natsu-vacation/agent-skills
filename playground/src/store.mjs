import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
  }
}

export function resolveDataDir(explicitDir) {
  return path.resolve(explicitDir || process.env.DATA_DIR || "./data");
}

function storeFilePath(dataDir) {
  return path.join(resolveDataDir(dataDir), "notes.json");
}

export function ensureDataDir(dataDir) {
  const dir = resolveDataDir(dataDir);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function listNotes(dataDir) {
  const filePath = storeFilePath(dataDir);
  if (!existsSync(filePath)) {
    return [];
  }
  const raw = readFileSync(filePath, "utf8").trim();
  if (!raw) {
    return [];
  }
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Invalid notes store format at ${filePath}`);
  }
  return parsed;
}

function saveNotes(dataDir, notes) {
  const dir = ensureDataDir(dataDir);
  const filePath = path.join(dir, "notes.json");
  const tempPath = path.join(
    dir,
    `.notes.${process.pid}.${randomUUID().slice(0, 8)}.tmp`,
  );
  writeFileSync(tempPath, `${JSON.stringify(notes, null, 2)}\n`, "utf8");
  renameSync(tempPath, filePath);
}

export function addNote(dataDir, { title, tag = "" }) {
  const cleanTitle = typeof title === "string" ? title.trim() : "";
  if (!cleanTitle) {
    throw new ValidationError("Note title is required");
  }
  const cleanTag = typeof tag === "string" ? tag.trim() : "";
  const notes = listNotes(dataDir);
  const note = {
    id: randomUUID().slice(0, 8),
    title: cleanTitle,
    tag: cleanTag,
    done: false,
    createdAt: new Date().toISOString(),
  };
  notes.push(note);
  saveNotes(dataDir, notes);
  return note;
}

export function toggleNote(dataDir, id) {
  const notes = listNotes(dataDir);
  const note = notes.find((item) => item.id === id);
  if (!note) {
    return null;
  }
  note.done = !note.done;
  saveNotes(dataDir, notes);
  return note;
}

export function deleteNote(dataDir, id) {
  const notes = listNotes(dataDir);
  const index = notes.findIndex((item) => item.id === id);
  if (index === -1) {
    return null;
  }
  const [removed] = notes.splice(index, 1);
  saveNotes(dataDir, notes);
  return removed;
}

export function filterNotes(notes, { query = "", status = "all" } = {}) {
  const normalizedQuery = query.trim().toLowerCase();
  return notes.filter((note) => {
    if (status === "open" && note.done) return false;
    if (status === "done" && !note.done) return false;
    if (!normalizedQuery) return true;
    return (
      note.title.toLowerCase().includes(normalizedQuery) ||
      note.tag.toLowerCase().includes(normalizedQuery)
    );
  });
}
