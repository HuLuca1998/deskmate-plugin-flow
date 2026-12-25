import { connect } from "/__deskmate/sdk.js";
import { iconButton } from "./dom.js";
import { flowView } from "./flow-view.js";
import { buildFlow, moments } from "./shared/flow-model.js";
import { merged, timeline } from "./timeline.js";

/** 外壳：宿主的 facts 加 agent 追加的，合成一张图；底下一条时间轴 */
const $ = (id) => document.getElementById(id);
const I = { tight: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5", fold: "M4 6h16M4 12h10M4 18h6M17 15l3 3-3 3", follow: "M12 3v3M12 18v3M3 12h3M18 12h3M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" };

const ctx = await connect();
const session = ctx.view?.session;
let facts;
let ledgers = {};

const flow = flowView($("flow"), { onReveal: (where) => ctx.chat.reveal(where).catch(() => {}) });
const time = timeline(draw);

const press = (b, on) => {
  b.setAttribute("aria-pressed", String(on));
  return b;
};
function tools() {
  const s = flow.state();
  const button = (what, label, on) => press(iconButton(I[what], label, () => {
    flow.toggle(what);
    tools();
  }), on);
  $("tools").replaceChildren(button("follow", "跟着正在做的走", s.follow), ...(flow.canFold() ? [button("fold", "收起做完的阶段", s.folded)] : []), button("tight", "看全图", s.tight));
}

function draw() {
  flow.set(buildFlow({ lanes: facts.lanes, facts: facts.facts, ledgers }, time.until()), !time.live());
}

const refresh = merged(async () => {
  if (!facts) return;
  ledgers = await ctx.call("load", { sessions: facts.lanes.map((l) => l.session) });
  const marks = moments({ lanes: facts.lanes, facts: facts.facts, ledgers });
  const any = marks.length > 0;
  $("empty").hidden = any;
  $("bar").hidden = !any;
  $("flow").hidden = !any;
  if (!any) return;
  time.set(marks);
  draw();
  tools();
});

if (!session) $("empty").hidden = false;
else {
  ctx.chat.onFacts((all) => {
    facts = all;
    refresh();
  });
  ctx.onMessage("changed", (d) => {
    if (facts?.lanes.some((l) => l.session === d?.session)) refresh();
  });
  ctx.ui.onVisibility((v) => {
    if (!v) time.stop();
  });
}
