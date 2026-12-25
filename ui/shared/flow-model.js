import { ended, foldFlow } from "./flow-rules.js";

/**
 * 把对话里发生的事（宿主的 facts）和 agent 追加的步骤（账本）合成一张图（adr-037 §2）。纯函数：
 * 给到哪一刻（at），就回那一刻的图，回看和实时用的是同一条路。
 *
 * 一条线是一个会话。线上的节点从这几处来：
 * - step：agent 写的；这一轮它没写就用计划里的条目；计划也没有，这一轮就是一步。
 * - split / join：派出去的几路和它们都交活了。ask：停下来等主人。milestone：agent 写的。
 * 工具调用不成节点，算进当时正在做的那一步。
 */

/** 我们自己的四个工具不算活 */
const OWN = new Set(["flow_add", "board_read", "board_write", "board_patch"]);
const isOwn = (title) => OWN.has(title) || [...OWN].some((n) => title?.endsWith(`__${n}`));
const JOB_OK = "done";

function turnsOf(facts) {
  const turns = [];
  let said;
  for (const f of facts) {
    if (f.kind === "said") said = f.title;
    else if (f.kind === "started") {
      turns.push({ start: f.t, said });
      said = undefined;
    } else if (f.kind === "stopped") {
      const last = turns.at(-1);
      if (last && last.end === undefined) Object.assign(last, { end: f.t, stop: f.stop });
    }
  }
  return turns;
}

/** 一轮里的计划：条目按字面认，做起来、做完各记一个时间；中途被换掉的当时就算停 */
function planSteps(facts, turn) {
  const steps = new Map();
  for (const f of facts) {
    if (f.kind !== "plan" || f.t < turn.start || (turn.end !== undefined && f.t > turn.end)) continue;
    const now = new Set(f.entries.map((e) => e.title));
    for (const [title, s] of steps) if (!now.has(title) && s.end === undefined) s.end = f.t;
    for (const e of f.entries) {
      if (e.state === "pending") continue;
      const s = steps.get(e.title) ?? { name: e.title, start: f.t };
      steps.set(e.title, s);
      if (e.state === "completed") s.end ??= f.t;
    }
  }
  return [...steps.values()];
}

/** 停在半路的一步现在算什么：那一轮正常结束就当做完，没写结论；别的算没过。还有下级在干活就照旧在做 */
function settle(step, turn, waiting) {
  if (ended(step) || !turn || turn.end === undefined || waiting) return step;
  const fine = turn.stop === "end_turn";
  return { ...step, state: fine ? "done" : "fail", end: turn.end, loose: true, ...(fine ? {} : { got: step.got ?? "这一轮停下了" }) };
}

export function buildFlow({ lanes, facts, ledgers }, at = Number.POSITIVE_INFINITY) {
  const live = lanes
    .filter((l) => l.startedAt <= at || !l.parent)
    .map((l) => ({ ...l, over: l.job !== undefined && l.job !== "working" && (l.endedAt ?? 0) <= at }));
  const root = live.find((l) => !l.parent);
  if (!root) return { nodes: [], lanes: [], sections: [], cols: 0, rows: 0 };
  const by = new Map(live.map((l) => [l.session, { lane: l, facts: [], nodes: [], tools: new Map() }]));
  for (const f of facts) if (f.t <= at) by.get(f.session)?.facts.push(f);
  const childrenOf = (s) => live.filter((l) => l.parent === s).sort((a, b) => a.startedAt - b.startedAt);

  for (const [session, x] of by) {
    const add = (n) => x.nodes.push({ lane: session, got: "", ...n, id: `${session}/${n.id}` });
    const turns = turnsOf(x.facts);
    const waiting = childrenOf(session).some((c) => !c.over);
    const turnAt = (t) => turns.findLast((r) => r.start <= t) ?? turns[0];
    const written = [...foldFlow((ledgers[session] ?? []).filter((e) => e.t <= at)).values()];
    // 没收尾的按最后一轮算：这一轮忘了收，下一轮还接着做的不算停
    written.forEach((s, seq) => add({ ...settle(s, turns.at(-1), waiting), by: "ai", seq }));
    turns.forEach((turn, i) => {
      if (written.some((s) => turnAt(s.start) === turn)) return;
      const plan = planSteps(x.facts, turn);
      plan.forEach((s, k) => add({ ...settle({ ...s, state: s.end === undefined ? "run" : "done" }, turn, waiting), id: `plan.${i}.${k}`, kind: "step", by: "plan", loose: false }));
      if (plan.length === 0) {
        const s = settle({ state: "run", start: turn.start }, turn, false);
        add({ ...s, id: `turn.${i}`, kind: "step", by: "auto", loose: false, name: turn.said ?? (i === 0 && x.lane.parent ? x.lane.title : "接着做") });
      }
    });
    for (const f of x.facts) {
      if (f.kind === "asked") add({ id: `ask.${f.id}`, kind: "ask", by: "auto", name: f.title, state: "wait", start: f.t, ref: f.id });
      else if (f.kind === "answered") {
        const ask = x.nodes.find((n) => n.kind === "ask" && n.ref === f.id);
        if (ask && f.state !== "pending") Object.assign(ask, { state: "done", end: f.t, answered: f.state === "answered", got: f.state === "answered" ? (f.choice ?? "已经答复") : "没等到答复" });
      } else if (f.kind === "tool" && !isOwn(f.title)) {
        const t = x.tools.get(f.id) ?? { id: f.id, start: f.t, paths: [] };
        x.tools.set(f.id, { ...t, title: f.title ?? t.title, state: f.state ?? t.state, paths: f.paths ?? t.paths });
      }
    }
  }

  // 分叉、汇合：中间上级自己没起新的一步，就算同一批派出去的
  const groups = [];
  for (const [session, x] of by) {
    let group;
    for (const c of childrenOf(session)) {
      const last = group?.kids.at(-1);
      if (!last || x.nodes.some((n) => n.start > last.startedAt && n.start < c.startedAt)) {
        group = { parent: session, kids: [], id: `${session}/split.${c.session}` };
        groups.push(group);
      }
      group.kids.push(c);
    }
  }
  for (const g of groups) {
    const x = by.get(g.parent);
    x.nodes.push({ id: g.id, lane: g.parent, kind: "split", by: "auto", state: "done", name: `派出 ${g.kids.length} 路`, got: "", start: g.kids[0].startedAt, end: g.kids[0].startedAt });
    if (!g.kids.every((k) => k.over)) continue;
    const ok = g.kids.filter((k) => k.job === JOB_OK).length;
    const t = Math.max(...g.kids.map((k) => k.endedAt ?? k.startedAt));
    const bad = g.kids.length - ok;
    x.nodes.push({ id: g.id.replace("/split.", "/join."), group: g, lane: g.parent, kind: "join", by: "auto", state: "done", name: "收回来", got: bad === 0 ? `${ok} 路都交活` : `${ok} 路交活，${bad} 路没做成`, start: t, end: t });
  }

  // 按发生的先后连线、排列。同一刻的：agent 一批写的按它写的顺序，别的先分叉再干活、先干活再汇合
  const RANK = { split: 0, step: 1, ask: 2, milestone: 3, join: 4 };
  const nodes = [...by.values()].flatMap((x) => x.nodes).sort((a, b) => a.start - b.start || (a.by === "ai" && b.by === "ai" && a.lane === b.lane ? a.seq - b.seq : 0) || (RANK[a.kind] ?? 1) - (RANK[b.kind] ?? 1));
  const ids = new Map(nodes.map((n) => [n.id, n]));
  const last = new Map();
  const used = new Set();
  for (const n of nodes) {
    const prev = last.get(n.lane);
    const from = new Set();
    for (const f of n.by === "ai" ? (n.from ?? []) : []) {
      const o = ids.get(`${n.lane}/${f}`);
      if (o && o !== n && o.col !== undefined) from.add(o.id);
    }
    if (n.kind === "join") for (const k of n.group.kids) from.add(last.get(k.session)?.id);
    // 自己点了来路的，中间冒出来的等主人、汇合也得接上，不然断在那儿
    if (prev && (from.size === 0 || n.kind === "join" || (["ask", "join", "split"].includes(prev.kind) && !used.has(prev.id)))) from.add(prev.id);
    if (!prev && from.size === 0) from.add(groups.find((g) => g.kids.some((k) => k.session === n.lane))?.id);
    n.from = [...from].filter((f) => ids.get(f)?.col !== undefined);
    for (const f of n.from) if (ids.get(f).lane === n.lane) used.add(f);
    n.col = Math.max(prev ? prev.col + 1 : 0, ...n.from.map((f) => ids.get(f).col + 1));
    delete n.group;
    last.set(n.lane, n);
  }

  countTools(by);
  const placed = placeRows(live, nodes, root);
  const cols = Math.max(-1, ...nodes.map((n) => n.col)) + 1;
  return { nodes, lanes: placed.lanes, rows: placed.rows, cols, sections: sectionsOf(by.get(root.session).facts, nodes) };
}

/** 工具算进当时正在做的那一步；几步同时开着算最晚开的 */
function countTools(by) {
  for (const { nodes, tools } of by.values()) {
    const steps = nodes.filter((n) => n.kind === "step").sort((a, b) => a.start - b.start);
    for (const s of steps) Object.assign(s, { tools: 0, missed: 0, log: [], paths: [] });
    for (const t of tools.values()) {
      const open = steps.filter((s) => s.start <= t.start && (s.end === undefined || s.end >= t.start));
      const s = open.at(-1) ?? steps.findLast((n) => n.start <= t.start) ?? steps[0];
      if (!s) continue;
      s.tools += 1;
      if (t.state === "failed") s.missed += 1;
      s.log.push({ id: t.id, t: t.start, title: t.title ?? "", failed: t.state === "failed" });
      for (const p of t.paths) if (!s.paths.includes(p)) s.paths.push(p);
    }
  }
}

/** 每条线占哪一行：做完的那几路让出来的行给后面的用，图不会越派越高 */
function placeRows(live, nodes, root) {
  const taken = [];
  const lanes = [];
  const order = [root, ...live.filter((l) => l !== root).sort((a, b) => a.startedAt - b.startedAt)];
  order.forEach((l, index) => {
    const mine = nodes.filter((n) => n.lane === l.session);
    if (mine.length === 0 && l !== root) return;
    const from = Math.min(...mine.map((n) => n.col), Number.POSITIVE_INFINITY);
    const to = l.over ? Math.max(...mine.map((n) => n.col), 0) : Number.POSITIVE_INFINITY;
    const up = lanes.find((x) => x.session === l.parent)?.row ?? -1;
    let row = l === root ? 0 : Math.max(1, up + 1);
    while (l !== root && (row === 0 || (taken[row] ?? []).some(([a, b]) => from <= b + 1 && to >= a - 1))) row++;
    (taken[row] ??= []).push([from, to]);
    for (const n of mine) Object.assign(n, { row, hue: index });
    lanes.push({ session: l.session, title: l.title, role: l.role, agent: l.agent, over: l.over, job: l.job, row, hue: index, col: Number.isFinite(from) ? from : 0 });
  });
  return { lanes, rows: Math.max(0, ...lanes.map((l) => l.row)) + 1 };
}

/** 主人每说一句，后面那些步骤是一段 */
function sectionsOf(facts, nodes) {
  const out = [];
  for (const f of facts) {
    if (f.kind !== "said") continue;
    const col = Math.min(...nodes.filter((n) => n.start >= f.t).map((n) => n.col), Number.POSITIVE_INFINITY);
    if (!Number.isFinite(col)) continue;
    if (out.at(-1)?.col === col) out.pop();
    out.push({ title: f.title, col, t: f.t });
  }
  return out;
}

/** 做完的阶段收成一块：里程碑和它前面那一段。open 里的（主人点开的）不收；段里还有没收尾的不收 */
export function foldStages(graph, open = new Set()) {
  const top = graph.nodes.filter((n) => n.kind === "milestone" && n.row === 0).sort((a, b) => a.col - b.col);
  const into = new Map();
  const folds = [];
  let from = 0;
  for (const m of top) {
    const inside = graph.nodes.filter((n) => n.col >= from && n.col <= m.col);
    const start = from;
    from = m.col + 1;
    if (open.has(m.id) || inside.length < 2 || inside.some((n) => !ended(n))) continue;
    const steps = inside.filter((n) => n.kind === "step");
    const fold = { ...m, id: `fold:${m.id}`, of: m.id, kind: "fold", state: "done", count: steps.length, redo: steps.filter((n) => n.state === "fail").length, start: Math.min(...inside.map((n) => n.start)), col: start, from: [], tools: 0 };
    folds.push(fold);
    for (const n of inside) into.set(n.id, fold);
  }
  if (folds.length === 0) return graph;
  const kept = graph.nodes.filter((n) => !into.has(n.id)).map((n) => ({ ...n }));
  const to = (id) => into.get(id)?.id ?? id;
  for (const n of graph.nodes) {
    const target = into.get(n.id) ?? kept.find((k) => k.id === n.id);
    const next = n.from.map(to).filter((f) => f !== target.id);
    target.from = into.has(n.id) ? [...new Set([...target.from, ...next])] : [...new Set(next)];
  }
  const nodes = [...folds, ...kept].sort((a, b) => a.col - b.col);
  const at = [...new Set(nodes.map((n) => n.col))].sort((a, b) => a - b);
  const shift = (col) => Math.max(0, at.findLastIndex((c) => c <= col));
  for (const n of nodes) n.col = shift(n.col);
  const lanes = graph.lanes.filter((l) => nodes.some((n) => n.lane === l.session)).map((l) => ({ ...l, col: Math.min(...nodes.filter((n) => n.lane === l.session).map((n) => n.col)) }));
  const sections = [];
  for (const s of graph.sections) {
    const col = shift(s.col);
    if (sections.at(-1)?.col !== col) sections.push({ ...s, col });
  }
  return { nodes, lanes, sections, cols: at.length, rows: Math.max(0, ...nodes.map((n) => n.row)) + 1 };
}

/** 时间轴上的一格格：主人说话、等主人、派活交活、agent 每次追加 */
export function moments({ lanes, facts, ledgers }) {
  const out = [];
  const add = (t, note) => out.push({ t, note });
  for (const f of facts) {
    if (f.kind === "said") add(f.t, `你说：${f.title}`);
    else if (f.kind === "asked") add(f.t, `等你：${f.title}`);
    else if (f.kind === "answered" && f.state === "answered") add(f.t, f.choice ? `你选了：${f.choice}` : "你答复了");
  }
  for (const l of lanes) {
    if (!l.parent) continue;
    add(l.startedAt, `派出：${l.title}`);
    if (l.endedAt !== undefined) add(l.endedAt, `${l.job === JOB_OK ? "交活" : "没做成"}：${l.title}`);
  }
  for (const entries of Object.values(ledgers)) {
    const names = new Map();
    for (const e of entries) {
      for (const f of e.flow) if (f.name) names.set(f.id, f.name);
      const f = e.flow.findLast((x) => x.name) ?? e.flow.at(-1);
      const name = names.get(f.id) ?? f.id;
      const word = f.name ? (f.kind === "milestone" ? "到了" : "开始") : f.state === "done" ? "做完" : f.state === "fail" ? "没过" : f.state === "wait" ? "等着" : "接着做";
      add(e.t, `${word}：${name}`);
    }
  }
  return out.sort((a, b) => a.t - b.t);
}
