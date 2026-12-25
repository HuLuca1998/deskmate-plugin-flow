import { icon } from "./dom.js";

/**
 * 底下那条时间轴：一格是一次变化，拖到哪看哪。主人在往回看时来了新的照样记着，不把他拽回来。
 * onMove(flash)：看的时刻变了，页面按 until() 重画。
 */
const I = { play: "M8 5v14l11-7Z", pause: "M8 5v14M16 5v14", live: "M5 5l8 7-8 7ZM18 5v14" };
const $ = (id) => document.getElementById(id);

export function timeline(onMove) {
  let marks = [];
  /** 看到第几格；null 是跟着最新的 */
  let at = null;
  let timer;
  const input = $("track").querySelector("input");

  function draw() {
    const n = marks.length;
    const now = at ?? n - 1;
    $("tape").hidden = n < 2;
    $("live").style.visibility = at === null ? "hidden" : "visible";
    input.max = Math.max(0, n - 1);
    input.value = now;
    const ticks = $("ticks");
    while (ticks.children.length > n) ticks.lastChild.remove();
    while (ticks.children.length < n) ticks.append(document.createElement("i"));
    for (let i = 0; i < n; i++) {
      const e = ticks.children[i];
      e.style.left = `${n > 1 ? (i / (n - 1)) * 100 : 0}%`;
      e.className = `${i <= now ? "on" : ""}${i === now ? " at" : ""}`;
    }
    const m = marks[now];
    $("note").firstElementChild.textContent = m?.note ?? "";
    $("note").lastElementChild.textContent = m ? new Date(m.t).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : "";
  }
  function face() {
    $("play").replaceChildren(icon(timer ? I.pause : I.play));
    const label = timer ? "暂停" : "从头回放";
    $("play").title = label;
    $("play").setAttribute("aria-label", label);
  }
  function stop() {
    clearInterval(timer);
    timer = undefined;
    face();
  }
  function go(i, flash) {
    at = i >= marks.length - 1 ? null : i;
    draw();
    onMove(flash);
  }
  $("play").onclick = () => {
    if (timer) return stop();
    go(at === null ? 0 : at + 1, true);
    timer = setInterval(() => (at === null ? stop() : go(at + 1, true)), 700);
    face();
  };
  $("live").append(icon(I.live));
  $("live").onclick = () => {
    stop();
    go(marks.length - 1, false);
  };
  input.oninput = () => {
    stop();
    go(Number(input.value), false);
  };
  face();

  return {
    stop,
    live: () => at === null,
    until: () => (at === null ? Number.POSITIVE_INFINITY : (marks[at]?.t ?? Number.POSITIVE_INFINITY)),
    /** 换一批格子；正在往回看的停在原来那一刻 */
    set(next) {
      const kept = at === null ? undefined : marks[at];
      marks = next;
      if (kept) at = Math.max(0, marks.findLastIndex((m) => m.t <= kept.t));
      draw();
    },
  };
}

/** 重取再画的都走这里：正在取时又来了，取完再来一次，不叠着跑 */
export function merged(work) {
  let running;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await work();
      } while (again);
    })().finally(() => {
      running = undefined;
    });
    return running;
  };
}
