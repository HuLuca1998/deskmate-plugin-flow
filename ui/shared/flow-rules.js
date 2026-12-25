/**
 * 流程图的追加规则（adr-037 §2.3）：命令收 agent 的、页面回放，用的是同一份。
 * 只追加：新 id 加一步，已有的 id 只能带来新状态和结论；做完、没过之后不能再变。
 */
export const KINDS = ["step", "milestone"];
export const STATES = ["run", "wait", "done", "fail"];
export const MAX_STEPS = 400;
const ID = /^[\w.-]{1,40}$/;
const str = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
export const ended = (s) => s.state === "done" || s.state === "fail";

/** 账本里的 flow 叠成一步一条；start、end 是写下和收尾的时间 */
export function foldFlow(entries) {
  const steps = new Map();
  for (const e of entries)
    for (const f of e.flow ?? []) {
      const old = steps.get(f.id);
      const next = { ...old, ...f, start: old?.start ?? e.t };
      if (ended(next) && next.end === undefined) next.end = e.t;
      steps.set(f.id, next);
    }
  return steps;
}

const NEW_ONLY = ["name", "kind", "from", "why"];
const FIELDS = ["id", ...NEW_ONLY, "state", "got"];

/** 查一批追加；一条不对整批不收。出错的话是写给 agent 看的 */
export function checkFlow(raw, entries) {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("events must be a non-empty list.");
  const steps = foldFlow(entries);
  const known = () => [...steps.keys()].slice(-40).join(", ") || "none";
  return raw.map((e, n) => {
    if (typeof e?.id !== "string" || !ID.test(e.id)) throw new Error(`events[${n}] needs an id: letters, digits, dot, - or _, up to 40.`);
    for (const k of Object.keys(e)) if (!FIELDS.includes(k)) throw new Error(`events[${n}]: unknown field "${k}". Fields: ${FIELDS.join(", ")}.`);
    if (e.state !== undefined && !STATES.includes(e.state)) throw new Error(`events[${n}]: state must be one of ${STATES.join(", ")}.`);
    const old = steps.get(e.id);
    const got = str(e.got, 200);
    let out;
    if (old) {
      for (const k of NEW_ONLY) if (e[k] !== undefined) throw new Error(`"${e.id}" is already on the map and cannot be rewritten; only state and got can follow. For something new, use a new id.`);
      if (ended(old)) throw new Error(`"${e.id}" already ended as ${old.state}. For a redo, add a new step with from: ["${e.id}"].`);
      if (!e.state) throw new Error(`"${e.id}": say how it moved on with state.`);
      out = { id: e.id, state: e.state };
    } else {
      const name = str(e.name, 40);
      if (!name) throw new Error(`"${e.id}" is new, so it needs a name. Steps so far: ${known()}.`);
      if (e.kind !== undefined && !KINDS.includes(e.kind)) throw new Error(`"${e.id}": kind must be step or milestone. Splits, joins and questions to the owner are drawn automatically.`);
      if (e.from !== undefined && (!Array.isArray(e.from) || e.from.length > 8)) throw new Error(`"${e.id}": from must be a short list of ids.`);
      for (const f of e.from ?? []) if (!steps.has(f)) throw new Error(`"${e.id}" follows "${f}", which is not on the map. Steps so far: ${known()}.`);
      if (steps.size >= MAX_STEPS) throw new Error(`The map is full (${MAX_STEPS} steps). Record coarser steps.`);
      const kind = e.kind ?? "step";
      const why = str(e.why, 200);
      out = { id: e.id, kind, name, state: e.state ?? (kind === "milestone" ? "done" : "run"), ...(e.from?.length ? { from: [...new Set(e.from)] } : {}), ...(why ? { why } : {}) };
    }
    if (got) out.got = got;
    steps.set(e.id, { ...old, ...out });
    return out;
  });
}

export function openSteps(entries) {
  const open = [...foldFlow(entries).values()].filter((s) => !ended(s));
  return open.length ? `Still open: ${open.map((s) => `${s.id} (${s.state})`).join(", ")}.` : "Nothing left open.";
}
