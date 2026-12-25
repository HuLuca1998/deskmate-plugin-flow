import fs from "node:fs";
import path from "node:path";

/**
 * 一个对话一本账（dataDir/<对话>.jsonl），一行一次追加 { t, flow }，写下的不改不删（adr-037 §6）
 */
export const MAX_FILE = 6_000_000;
const SESSION = /^[\w-]{1,80}$/;

export function fileOf(dir, session) {
  if (typeof session !== "string" || !SESSION.test(session)) throw new Error("This only works inside a Deskmate conversation.");
  return path.join(dir, `${session}.jsonl`);
}

export function read(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const e = JSON.parse(line);
      if (typeof e?.t === "number" && Array.isArray(e.flow)) out.push(e);
    } catch {
      // 写到一半断掉的那一行，跳过
    }
  }
  return out;
}

/** 追加一行。满了就不再收：流程图一条不能丢 */
export function append(file, entry, max = MAX_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const line = `${JSON.stringify(entry)}\n`;
  const old = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0);
  if (old.length + Buffer.byteLength(line) > max) throw new Error("This flow map is full. Carry on without it.");
  // 上次写到一半断了：先换行，别接在坏行后面
  fs.appendFileSync(file, old.length === 0 || old.at(-1) === 10 ? line : `\n${line}`);
}
