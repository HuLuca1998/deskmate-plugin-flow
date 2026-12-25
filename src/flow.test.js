import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildFlow, foldStages, moments } from "../ui/shared/flow-model.js";
import { checkFlow, foldFlow, openSteps } from "../ui/shared/flow-rules.js";
import { append, fileOf, read } from "./log.js";
import { commands } from "./main.js";

const put = (log, t, ...events) => log.push({ t, flow: checkFlow(events, log) });
const turn = (session, start, end, stop = "end_turn") => [{ t: start, session, kind: "started" }, ...(end ? [{ t: end, session, kind: "stopped", stop }] : [])];
const said = (t, title) => ({ t, session: "m", kind: "said", title });
const main = { session: "m", title: "主", agent: "codex", startedAt: 0 };
const kid = (session, startedAt, job = "working", endedAt) => ({ session, parent: "m", title: session, agent: "codex", startedAt, job, ...(endedAt ? { endedAt } : {}) });
const shape = (g) => g.nodes.map((n) => [n.id, n.kind, n.state, n.col, n.row, n.from]);
const node = (g, id) => g.nodes.find((n) => n.id === id);

test("追加规则：写下的不能改，到头的不能再动，来路得真有", () => {
  const log = [];
  put(log, 1, { id: "a", name: "读" });
  for (const [e, re] of [
    [{ id: "a", name: "改名", state: "done" }, /cannot be rewritten/],
    [{ id: "a" }, /with state/],
    [{ id: "b" }, /needs a name.*Steps so far: a/],
    [{ id: "b", name: "x", from: ["z"] }, /not on the map/],
    [{ id: "b", name: "x", kind: "split" }, /automatically/],
    [{ id: "b", name: "x", lane: "y" }, /unknown field "lane"/],
    [{ id: "b", name: "x", state: "ok" }, /state must be/],
    [{ name: "x" }, /needs an id/],
  ])
    assert.throws(() => checkFlow([e], log), re);
  put(log, 2, { id: "a", state: "fail", got: "超了" });
  assert.throws(() => checkFlow([{ id: "a", state: "done" }], log), /already ended as fail/);
  put(log, 3, { id: "b", name: "重来", from: ["a"] }, { id: "m", name: "阶段", kind: "milestone" });
  assert.deepEqual(foldFlow(log).get("a"), { id: "a", kind: "step", name: "读", state: "fail", start: 1, end: 2, got: "超了" });
  assert.match(openSteps(log), /b \(run\)/);
  assert.equal(foldFlow(log).get("m").state, "done");
});

test("没人写也有骨架：这一轮有计划用计划，没计划这一轮就是一步", () => {
  const plan = (t, ...entries) => ({ t, session: "m", kind: "plan", entries: entries.map(([title, state]) => ({ title, state })) });
  const facts = [said(1, "先问问"), ...turn("m", 2, 5), said(10, "做吧"), ...turn("m", 11), plan(12, ["甲", "in_progress"], ["乙", "pending"]), plan(14, ["甲", "completed"], ["乙", "in_progress"])];
  const g = buildFlow({ lanes: [main], facts, ledgers: {} });
  assert.deepEqual(g.nodes.map((n) => [n.name, n.by, n.state, n.col]), [["先问问", "auto", "done", 0], ["甲", "plan", "done", 1], ["乙", "plan", "run", 2]]);
  assert.deepEqual(g.sections.map((s) => [s.title, s.col]), [["先问问", 0], ["做吧", 1]]);
});

test("这一轮 agent 写了步骤，计划就不再另成步骤；工具和没跑过的次数算进当时那一步", () => {
  const log = [];
  put(log, 12, { id: "a", name: "写" });
  put(log, 20, { id: "a", state: "done" }, { id: "b", name: "测" });
  const tool = (t, id, state, title = "跑", paths) => ({ t, session: "m", kind: "tool", id, title, state, ...(paths ? { paths } : {}) });
  const facts = [said(10, "做"), ...turn("m", 11), { t: 12, session: "m", kind: "plan", entries: [{ title: "甲", state: "in_progress" }] }, tool(13, "t1", "in_progress"), tool(14, "t1", "failed"), tool(15, "t2", "completed", "改", ["a.ts"]), tool(16, "x", "completed", "mcp__deskmate__flow_add"), tool(21, "t3", "completed")];
  const g = buildFlow({ lanes: [main], facts, ledgers: { m: log } });
  assert.deepEqual(shape(g), [["m/a", "step", "done", 0, 0, []], ["m/b", "step", "run", 1, 0, ["m/a"]]]);
  assert.deepEqual([node(g, "m/a").tools, node(g, "m/a").missed, node(g, "m/a").paths, node(g, "m/b").tools], [2, 1, ["a.ts"], 1]);
});

test("派出去、都交活了：分叉、每路一行、汇合，后面接着走", () => {
  const log = [];
  put(log, 5, { id: "plan", name: "定" });
  put(log, 9, { id: "plan", state: "done" });
  put(log, 60, { id: "merge", name: "合" });
  const facts = [said(1, "做"), ...turn("m", 2), ...turn("k1", 11, 40), ...turn("k2", 12, 50, "error")];
  const lanes = [main, kid("k1", 10, "done", 40), kid("k2", 12, "failed", 50)];
  const all = { lanes, facts, ledgers: { m: log } };
  const g = buildFlow(all);
  assert.deepEqual(shape(g), [
    ["m/plan", "step", "done", 0, 0, []],
    ["m/split.k1", "split", "done", 1, 0, ["m/plan"]],
    ["k1/turn.0", "step", "done", 2, 1, ["m/split.k1"]],
    ["k2/turn.0", "step", "fail", 2, 2, ["m/split.k1"]],
    ["m/join.k1", "join", "done", 3, 0, ["k1/turn.0", "k2/turn.0", "m/split.k1"]],
    ["m/merge", "step", "run", 4, 0, ["m/join.k1"]],
  ]);
  assert.equal(node(g, "m/join.k1").got, "1 路交活，1 路没做成");
  // 回看到一半：k1 还在做，没有汇合
  const mid = buildFlow(all, 30);
  assert.deepEqual(mid.nodes.map((n) => [n.id, n.state]), [["m/plan", "done"], ["m/split.k1", "done"], ["k1/turn.0", "run"], ["k2/turn.0", "run"]]);
});

test("一路做完让出那一行；还在做的不让", () => {
  const facts = [...turn("m", 1), ...turn("k1", 11, 20), ...turn("k2", 41, 50), ...turn("k3", 45)];
  const log = [];
  put(log, 2, { id: "a", name: "一" });
  put(log, 30, { id: "b", name: "二" });
  put(log, 35, { id: "c", name: "三" });
  const g = buildFlow({ lanes: [main, kid("k1", 10, "done", 20), kid("k2", 40, "done", 50), kid("k3", 40)], facts, ledgers: { m: log } });
  assert.deepEqual(g.lanes.map((l) => [l.session, l.row]), [["m", 0], ["k1", 1], ["k2", 1], ["k3", 2]]);
});

test("等主人、答了；点了来路的步骤也接上中间的等待", () => {
  const log = [];
  put(log, 2, { id: "a", name: "一" });
  put(log, 3, { id: "a", state: "done" });
  const facts = [...turn("m", 1), { t: 5, session: "m", kind: "asked", id: "q", title: "写入下载" }];
  const wait = buildFlow({ lanes: [main], facts, ledgers: { m: log } });
  assert.deepEqual([node(wait, "m/ask.q").state, node(wait, "m/ask.q").from], ["wait", ["m/a"]]);
  put(log, 9, { id: "b", name: "二", from: ["a"] });
  const g = buildFlow({ lanes: [main], facts: [...facts, { t: 8, session: "m", kind: "answered", id: "q", state: "answered", choice: "允许一次" }], ledgers: { m: log } });
  assert.equal(node(g, "m/ask.q").got, "允许一次");
  assert.deepEqual(node(g, "m/b").from, ["m/a", "m/ask.q"]);
});

test("忘了收尾的：那一轮正常结束算做完、标出没写结论；被停掉算没过；下级还在做就照旧", () => {
  const log = [];
  put(log, 2, { id: "a", name: "一" });
  const of = (stop, lanes = [main]) => node(buildFlow({ lanes, facts: turn("m", 1, 9, stop), ledgers: { m: log } }), "m/a");
  assert.deepEqual([of("end_turn").state, of("end_turn").loose], ["done", true]);
  assert.equal(of("cancelled").state, "fail");
  assert.equal(of("end_turn", [main, kid("k1", 3)]).state, "run");
});

test("做完的阶段收成一块，线接到块上；点开的、没做完的不收", () => {
  const log = [];
  put(log, 2, { id: "a", name: "一" });
  put(log, 3, { id: "a", state: "fail" });
  put(log, 4, { id: "b", name: "二", from: ["a"] });
  put(log, 5, { id: "b", state: "done" }, { id: "m1", name: "阶段一", kind: "milestone" });
  put(log, 6, { id: "c", name: "三" });
  put(log, 7, { id: "m2", name: "阶段二", kind: "milestone" });
  const g = buildFlow({ lanes: [main], facts: turn("m", 1), ledgers: { m: log } });
  const f = foldStages(g);
  assert.deepEqual(f.nodes.map((n) => [n.id, n.col, n.from]), [["fold:m/m1", 0, []], ["m/c", 1, ["fold:m/m1"]], ["m/m2", 2, ["m/c"]]]);
  assert.deepEqual([f.nodes[0].count, f.nodes[0].redo, f.cols], [2, 1, 3]);
  assert.equal(foldStages(g, new Set(["m/m1"])), g);
});

test("一批里写的按写的顺序：里程碑后面接下一步", () => {
  const log = [];
  put(log, 2, { id: "a", name: "一", state: "done" }, { id: "m1", name: "阶段", kind: "milestone" }, { id: "b", name: "二" });
  const g = buildFlow({ lanes: [main], facts: turn("m", 1), ledgers: { m: log } });
  assert.deepEqual(g.nodes.map((n) => [n.id, n.col]), [["m/a", 0], ["m/m1", 1], ["m/b", 2]]);
});

test("时间轴：每次变化一格，按时间排", () => {
  const log = [];
  put(log, 5, { id: "a", name: "一" });
  put(log, 7, { id: "a", state: "fail" });
  assert.deepEqual(moments({ lanes: [main, kid("k1", 3, "done", 8)], facts: [said(1, "做")], ledgers: { m: log } }).map((m) => m.note), ["你说：做", "派出：k1", "开始：一", "没过：一", "交活：k1"]);
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "flow-"));
const ctxOf = (dir, session = "s1") => ({ dataDir: dir, origin: { session }, emit: async () => {} });

test("同时来的几次追加一条不丢；另一个对话的账分开；删对话清掉", async () => {
  const dir = tmp();
  const ctx = ctxOf(dir);
  await Promise.all(Array.from({ length: 20 }, (_, i) => commands.flow_add({ events: [{ id: `s${i}`, name: `第 ${i}` }] }, ctx)));
  await commands.flow_add({ events: [{ id: "x", name: "别的" }] }, ctxOf(dir, "s2"));
  const all = commands.load({ sessions: ["s1", "s2"] }, ctx);
  assert.deepEqual([all.s1.length, all.s2.length], [20, 1]);
  commands.forget({ sessions: ["s1"] }, ctx);
  assert.deepEqual(fs.readdirSync(dir), ["s2.jsonl"]);
  await assert.rejects(commands.flow_add({ events: [{ id: "x", name: "y" }] }, ctxOf(dir, "../etc")), /only works inside/);
});

test("账本：坏行跳过，断行后还能接着写；满了退回，已有的一条不丢", () => {
  const f = fileOf(tmp(), "s");
  append(f, { t: 1, flow: [{ id: "a" }] });
  fs.appendFileSync(f, '{"t":2,"fl');
  append(f, { t: 3, flow: [{ id: "b" }] });
  assert.deepEqual(read(f).map((e) => e.t), [1, 3]);
  assert.throws(() => append(f, { t: 4, flow: [{ id: "c" }] }, 60), /is full/);
  assert.deepEqual(read(f).map((e) => e.t), [1, 3]);
});
