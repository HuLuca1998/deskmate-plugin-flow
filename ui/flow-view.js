import { ended } from "./shared/flow-rules.js";
import { foldStages } from "./shared/flow-model.js";
import { el, icon, SVG, svgEl } from "./dom.js";

/** 流程图怎么画：位置只由列、行算，拖时间轴、来新的都整张重画；所有字按纯文本 */
const ICONS = { done: "M5 12.5l4.500 4.500L19 7.500", run: "M6 12h.01M12 12h.01M18 12h.01", fail: "M7 7l10 10M17 7L7 17", wait: "M12 7v6M12 17h.01", flag: "M6 21V4h12l-3 4 3 4H6" };
const HUES = 6;
const LEFT = 96;
const minutes = (ms) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} 秒` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} 分钟` : `${(ms / 3_600_000).toFixed(1)} 小时`);

function subOf(n) {
  if (n.kind === "split") return "";
  if (n.kind === "join" || n.kind === "ask") return n.state === "wait" ? "等你答复" : n.got;
  if (n.kind === "milestone") return "";
  if (n.state === "run") return "正在做";
  if (n.state === "wait") return "等着";
  const took = n.end === undefined ? "" : minutes(n.end - n.start);
  return n.state === "fail" ? `没过${took ? ` · ${took}` : ""}` : took;
}

export function flowView(host, { onReveal }) {
  let graph = { nodes: [], lanes: [], sections: [], cols: 0, rows: 0 };
  let tight = false;
  let folded = false;
  let follow = true;
  let sel;
  const open = new Set();
  const seen = new Set();
  const scroll = el("div", "scroll");
  const map = el("div", "map");
  scroll.append(map);
  host.append(scroll);
  let detail;
  scroll.addEventListener("wheel", () => {
    follow = false;
  }, { passive: true });
  scroll.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    follow = false;
    const from = { x: e.clientX + scroll.scrollLeft, y: e.clientY + scroll.scrollTop };
    const move = (m) => scroll.scrollTo(from.x - m.clientX, from.y - m.clientY);
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  });

  function draw(quiet = false) {
    const g = folded ? foldStages(graph, open) : graph;
    const wide = host.clientWidth;
    // 看全图：正好排满一屏；步骤多到挤不下时节点跟着缩小
    const w = tight ? Math.max(22, Math.min(96, (wide - LEFT - 40) / Math.max(1, g.cols - 1))) : 150;
    const small = w < 48;
    const h = small ? 60 : tight ? 78 : 112;
    const top = g.sections.length > 0 ? 88 : 64;
    const x = (n) => LEFT + n.col * w;
    const y = (n) => top + n.row * h;
    map.classList.toggle("tight", tight);
    map.classList.toggle("small", small);
    map.style.width = `${LEFT + Math.max(0, g.cols - 1) * w + (tight ? 40 : 96)}px`;
    map.style.height = `${top + (g.rows - 1) * h + 76}px`;
    const by = new Map(g.nodes.map((n) => [n.id, n]));
    const back = [];
    const front = [];
    for (const n of g.nodes)
      for (const f of n.from) {
        const a = by.get(f);
        if (!a) continue;
        const [x1, y1, x2, y2] = [x(a), y(a), x(n), y(n)];
        const k = tight ? 14 : 46;
        const s = Math.min(62, Math.max(12, w - k - 10));
        const d = y1 === y2 ? `M${x1} ${y1}H${x2}` : y2 < y1 ? `M${x1} ${y1}H${x2 - s - k}C${x2 - s / 2 - k} ${y1} ${x2 - s / 2 - k} ${y2} ${x2 - k} ${y2}H${x2}` : `M${x1} ${y1}H${x1 + k}C${x1 + k + s / 2} ${y1} ${x1 + k + s / 2} ${y2} ${x1 + k + s} ${y2}H${x2}`;
        const c = a.state === "fail" ? "var(--destructive)" : `var(--c${(a.row === 0 ? n.hue : a.hue) % HUES})`;
        const hot = !ended(n);
        if (hot) back.push(svgEl("path", { class: "h", d, style: `--c:${c}` }));
        const line = svgEl("path", { class: hot ? "e hot" : "e", d, style: `--c:${c}` });
        line.ends = [f, n.id];
        front.push(line);
        if (hot && !quiet) {
          const p = svgEl("circle", { class: "pt", r: 4, style: `--c:${c}` });
          p.append(svgEl("animateMotion", { dur: "1.6s", repeatCount: "indefinite", path: d }));
          front.push(p);
        }
      }
    const lines = document.createElementNS(SVG, "svg");
    lines.append(...back, ...front);
    const sections = tight && g.sections.length > 12 ? [] : g.sections.map((s, i) => {
      const e = el("div", "sec", s.title);
      const to = g.sections[i + 1]?.col ?? g.cols;
      e.style.left = `${x(s) - w / 2}px`;
      e.style.width = `${Math.max(1, to - s.col) * w}px`;
      e.title = s.title;
      return e;
    });
    const lanes = g.lanes.filter((l) => g.lanes.length > 1).map((l) => {
      const e = el("div", "lane");
      e.style.cssText = `--c:var(--c${l.hue % HUES});left:${l.row === 0 ? 10 : x(l) - 30}px;top:${y(l) - 38}px`;
      // 同一行后面还有别的线：名字别伸到它那儿去
      const next = Math.min(...g.lanes.filter((o) => o.row === l.row && o.col > l.col).map((o) => o.col), Number.POSITIVE_INFINITY);
      e.style.maxWidth = `${Math.min(l.row === 0 ? 90 : 220, (next - l.col) * w - 12)}px`;
      e.title = l.title;
      e.append(el("i"), el("span", "", l.row === 0 ? "主会话" : l.role ? `${l.role} · ${l.title}` : l.title));
      return e;
    });
    map.replaceChildren(...sections, lines, ...lanes, ...g.nodes.map((n) => nodeEl(n, x(n), y(n), quiet)));
    for (const n of g.nodes) seen.add(n.id);
    mark(g);
    if (follow) {
      const now = g.nodes.filter((n) => !ended(n));
      const to = (now.length ? Math.max(...now.map(x)) : LEFT + g.cols * w) - wide * 0.68;
      scroll.scrollTo({ left: Math.max(0, to), behavior: quiet || matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" });
    }
  }

  function nodeEl(n, x, y, quiet) {
    const box = el("div", `n k-${n.kind} s-${n.state} by-${n.by}${seen.has(n.id) || quiet ? "" : " in"}`);
    box.style.cssText = `left:${x}px;top:${y}px;--c:var(--c${n.hue % HUES})`;
    box.dataset.id = n.id;
    const d = el("button", "d");
    d.type = "button";
    d.title = n.name;
    d.setAttribute("aria-label", `${n.name}${subOf(n) ? `，${subOf(n)}` : ""}`);
    if (n.kind === "fold") {
      const small = el("small", "", `${n.count} 步`);
      if (n.redo) small.append(" · ", el("em", "", `没过 ${n.redo}`));
      d.append(el("span", "", n.name), small);
      d.onclick = () => {
        open.add(n.of);
        draw();
      };
    } else {
      if (n.kind === "milestone") d.append(icon(ICONS.flag), el("span", "", n.name));
      else if (n.kind === "ask") d.append(icon(n.state === "wait" ? ICONS.wait : n.answered ? ICONS.done : ICONS.fail));
      else if (n.kind === "step") d.append(icon(ICONS[n.state]));
      d.onclick = () => pick(n.id);
    }
    box.append(d);
    if (n.missed) {
      const m = el("span", "miss", String(n.missed));
      m.title = `中途有 ${n.missed} 次命令没跑过`;
      box.append(m);
    }
    if (n.kind !== "fold") {
      const t = el("span", "t", n.kind === "milestone" ? "" : n.name);
      const sub = subOf(n);
      if (sub) t.append(el("small", "", sub));
      box.append(t);
    }
    return box;
  }

  /** 点一步：它从哪几步走来的一路点亮，别的压暗 */
  function mark(g = graph) {
    const by = new Map(g.nodes.map((n) => [n.id, n]));
    if (sel && !by.has(sel)) sel = undefined;
    const path = new Set();
    const walk = (id) => {
      if (path.has(id) || !by.has(id)) return;
      path.add(id);
      by.get(id).from.forEach(walk);
    };
    if (sel) walk(sel);
    map.classList.toggle("dim", Boolean(sel));
    for (const e of map.querySelectorAll(".n")) {
      e.classList.toggle("p", path.has(e.dataset.id));
      e.classList.toggle("sel", e.dataset.id === sel);
    }
    for (const e of map.querySelectorAll(".e")) e.classList.toggle("p", e.ends.every((i) => path.has(i)));
    detail?.remove();
    detail = sel ? detailEl(by.get(sel)) : undefined;
    if (detail) host.append(detail);
  }

  function pick(id) {
    sel = sel === id ? undefined : id;
    if (sel) follow = false;
    mark(folded ? foldStages(graph, open) : graph);
    // 详情在右边或底下占了一块：点的那一步别被盖住
    const at = sel && map.querySelector(".n.sel");
    if (!at) return;
    const sheet = host.clientWidth < 760;
    const room = sheet ? host.clientWidth : host.clientWidth - 310;
    const x = at.offsetLeft - scroll.scrollLeft;
    const y = at.offsetTop - scroll.scrollTop;
    scroll.scrollTo({
      left: x > room - 70 || x < 50 ? at.offsetLeft - room / 2 : scroll.scrollLeft,
      top: sheet && y > host.clientHeight / 2 - 60 ? at.offsetTop - 110 : scroll.scrollTop,
      behavior: "smooth",
    });
  }

  function detailEl(n) {
    const box = el("aside", "det");
    const lane = graph.lanes.find((l) => l.session === n.lane);
    const x = el("button", "ib x");
    x.type = "button";
    x.title = "关闭";
    x.setAttribute("aria-label", "关闭");
    x.append(icon("M6 6l12 12M18 6L6 18"));
    x.onclick = () => pick(n.id);
    const sub = [graph.lanes.length > 1 ? (lane?.row === 0 ? "主会话" : lane?.title) : "", subOf(n)].filter(Boolean).join(" · ");
    box.append(x, el("h2", "", n.name), el("div", "mu", sub));
    const dl = el("dl");
    const row = (k, who, v) => {
      const dt = el("dt", "", k);
      dt.append(el("span", "", who));
      const dd = el("dd");
      dd.append(v);
      dl.append(dt, dd);
    };
    if (n.why) row("为什么做", "AI 写的", n.why);
    if (n.kind === "step" && n.by === "ai") row("结论", "AI 写的", n.got || (ended(n) ? "它没写" : "做完才有"));
    else if (n.got) row(n.kind === "ask" ? "你的答复" : "结果", "自动记下的", n.got);
    if (n.tools) {
      const ul = el("ul");
      for (const t of n.log.slice(-12)) ul.append(el("li", t.failed ? "f" : "", t.title || "工具"));
      row(`${n.tools} 次工具调用${n.missed ? `，${n.missed} 次没跑过` : ""}`, "自动记下的", ul);
    }
    if (n.paths?.length) {
      const ul = el("ul");
      for (const p of n.paths.slice(0, 12)) ul.append(el("li", "", p));
      row(`碰过 ${n.paths.length} 个文件`, "自动记下的", ul);
    }
    box.append(dl);
    // 只有视图所在的这个对话开着，别的几路要到它自己的对话里看
    if (lane?.row === 0) {
      const go = el("button", "go", "在对话里看这一步");
      go.type = "button";
      go.onclick = () => onReveal({ t: n.start, ...(n.ref ? { id: n.ref } : n.log?.[0] ? { id: n.log[0].id } : {}) });
      box.append(go);
    }
    return box;
  }

  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && sel) pick(sel);
  });
  let lastWidth = 0;
  new ResizeObserver(() => {
    if (host.clientWidth === lastWidth || host.hidden) return;
    lastWidth = host.clientWidth;
    draw(true);
  }).observe(host);

  return {
    set(next, quiet) {
      graph = next;
      if (!host.hidden) draw(quiet);
    },
    show: () => draw(true),
    canFold: () => graph.nodes.some((n) => n.kind === "milestone" && n.row === 0),
    toggle(what) {
      if (what === "tight") tight = !tight;
      else if (what === "fold") {
        folded = !folded;
        open.clear();
      } else follow = !follow;
      if (what === "tight" && tight) follow = false;
      draw(what !== "follow");
      if (what === "tight" && tight) scroll.scrollTo(0, 0);
      return { tight, folded, follow };
    },
    state: () => ({ tight, folded, follow }),
  };
}
