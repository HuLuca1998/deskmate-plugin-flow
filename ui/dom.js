export const SVG = "http://www.w3.org/2000/svg";
/** 文字一律 textContent：agent 写的字不当 HTML */
export function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
export function svgEl(tag, attrs, text) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
}
export function icon(d) {
  const s = svgEl("svg", { viewBox: "0 0 24 24", class: "i", "aria-hidden": "true" });
  s.append(svgEl("path", { d }));
  return s;
}
export function iconButton(d, label, onclick) {
  const b = el("button", "ib");
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.append(icon(d));
  b.onclick = onclick;
  return b;
}
