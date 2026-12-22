/**
 * Paints an element to a canvas: backgrounds, borders and text, which is all the ledger is made of.
 * Browsers do not let a page draw its own HTML into a WebGL texture.
 */
export function paintDom(root: HTMLElement, scale: number, region = new DOMRect(0, 0, innerWidth, innerHeight)): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(region.width * scale);
  canvas.height = Math.round(region.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);
  ctx.translate(-region.left, -region.top);
  // A see-through element is painted over what shows behind it.
  for (const element of [document.body, root]) {
    ctx.fillStyle = getComputedStyle(element).backgroundColor;
    ctx.fillRect(region.left, region.top, region.width, region.height);
  }

  // Pinned table parts sit above the rows, so they are painted last.
  const elements = [...root.querySelectorAll<HTMLElement>("*")];
  const pinned = (el: Element) => (el.closest("thead, tfoot") ? 1 : 0);
  elements.sort((a, b) => pinned(a) - pinned(b));
  for (const el of elements) paintElement(ctx, el);
  return canvas;
}

function paintElement(ctx: CanvasRenderingContext2D, el: HTMLElement) {
  const box = el.getBoundingClientRect();
  if (box.width === 0 || box.height === 0 || box.top > innerHeight || el.tagName === "OPTION" || el.tagName === "OPTGROUP") return;
  const style = getComputedStyle(el);
  ctx.globalAlpha = Number(style.opacity);

  if (style.backgroundColor !== "rgba(0, 0, 0, 0)") {
    ctx.fillStyle = style.backgroundColor;
    ctx.beginPath();
    ctx.roundRect(box.left, box.top, box.width, box.height, parseFloat(style.borderTopLeftRadius) || 0);
    ctx.fill();
  }

  const border = (side: "Top" | "Right" | "Bottom" | "Left") => (style[`border${side}Style`] === "none" ? 0 : parseFloat(style[`border${side}Width`]));
  if (parseFloat(style.borderTopLeftRadius) > 0 && border("Top") > 0) {
    ctx.strokeStyle = style.borderTopColor;
    ctx.beginPath();
    ctx.roundRect(box.left + 0.5, box.top + 0.5, box.width - 1, box.height - 1, parseFloat(style.borderTopLeftRadius));
    ctx.stroke();
  } else {
    const line = (color: string, x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    };
    if (border("Top")) line(style.borderTopColor, box.left, box.top, box.width, border("Top"));
    if (border("Bottom")) line(style.borderBottomColor, box.left, box.bottom - border("Bottom"), box.width, border("Bottom"));
    if (border("Right")) line(style.borderRightColor, box.right - border("Right"), box.top, border("Right"), box.height);
    if (border("Left")) {
      line(style.borderLeftColor, box.left, box.top, border("Left"), box.height);
      // The second line of the red margin is a background image.
      if (style.backgroundImage !== "none" && el.matches("td, th")) line(style.borderLeftColor, box.left + 3, box.top, 1, box.height);
    }
  }

  ctx.fillStyle = style.color;
  ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  ctx.textBaseline = "alphabetic";
  const ascent = ctx.measureText("x").fontBoundingBoxAscent;

  if (el instanceof HTMLTextAreaElement) {
    ctx.fillText(el.value.split("\n")[0], box.left + parseFloat(style.paddingLeft) + 1, box.top + parseFloat(style.paddingTop) + ascent + 3, box.width - 16);
    return;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) {
    const text = el instanceof HTMLSelectElement ? (el.selectedOptions[0]?.text ?? "") : el.type === "date" ? (el.valueAsDate?.toLocaleDateString(undefined, { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" }) ?? "") : el.value || el.placeholder;
    ctx.fillText(text, box.left + parseFloat(style.paddingLeft) + 1, box.top + box.height / 2 + ascent * 0.36);
    return;
  }
  for (const node of el.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
    // Word by word, because a text node can wrap over several lines.
    for (const match of node.textContent.matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const rect = range.getBoundingClientRect();
      ctx.fillText(match[0], rect.left, rect.top + ascent);
    }
  }
}
