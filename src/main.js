import fs from "node:fs";
import { checkFlow, openSteps } from "../ui/shared/flow-rules.js";
import { append, fileOf, read } from "./log.js";

/** 给 agent 看的，每个对话开场都带，只有几句 */
export const CONTEXT = `Beside this conversation the owner can watch a flow map of how the work went. Deskmate already draws its skeleton (turns, plans, sub-agents, questions to the owner); you add only what it cannot know.
Large jobs only (many steps or parallel lines); skip it for questions and small edits.
flow_add: a step the owner would recognise when it starts, and its conclusion when it ends. Say why. When something fails, close it as fail and add the redo as a new step from it. Never put secrets on it.`;

/**
 * 流程图的命令（插件接口 3.2，adr-037）：一个给 agent 的工具（经 Deskmate 的 MCP 网关）、开场带入、
 * 页面读账本、删对话时清账。写的排成一队，不互相盖。
 */
let queue = Promise.resolve();

export const commands = {
  flow_add: (p, ctx) => {
    const run = queue.then(async () => {
      const session = ctx.origin?.session;
      const file = fileOf(ctx.dataDir, session);
      const entries = read(file);
      const entry = { t: Date.now(), flow: checkFlow(p?.events, entries) };
      append(file, entry);
      await ctx.emit("changed", { session }).catch(() => {});
      return `Added. ${openSteps([...entries, entry])}`;
    });
    queue = run.catch(() => {});
    return run;
  },

  context: () => ({ text: CONTEXT }),

  /** 页面：这几条线各自的账 */
  load: (p, ctx) => Object.fromEntries((Array.isArray(p?.sessions) ? p.sessions.slice(0, 200) : []).map((s) => [s, read(fileOf(ctx.dataDir, s))])),

  /** 触发器：主人删了对话 */
  forget: (p, ctx) => {
    for (const s of p?.sessions ?? []) fs.rmSync(fileOf(ctx.dataDir, s), { force: true });
    return null;
  },
};
