// ============================================================================
// Shape, SVG, and Smooth Freehand Stroke Renderer
// ============================================================================

import type {
  ShapeDef,
  ShapeRenderOverrides,
  ShapeSnapshot,
  StrokeItem,
  StrokePoint,
} from "./types";

export const SVG_NS = "http://www.w3.org/2000/svg";

const BLOCKED_SVG_TAGS = new Set<string>([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "style",
  "animate",
  "set",
]);

/**
 * Sanitizes custom SVG markup by removing scripts and foreignObject blocks.
 * Attribute-level sanitization (on* handlers, unsafe hrefs) runs during DOM cloning.
 */
export function sanitizeSvgMarkup(raw: string): string {
  if (!raw || typeof raw !== "string") return "";
  return raw
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?>[\s\S]*?<\/foreignObject>/gi, "")
    .trim();
}

/**
 * Recursively clones an XML/SVG DOM node into activeDocument while stripping
 * unsafe elements and attributes.
 */
function cloneSafeSvgNode(node: Node, doc: Document): Node | null {
  if (node.nodeType === 3) {
    return doc.createTextNode(node.textContent ?? "");
  }
  if (node.nodeType !== 1 || !(node instanceof Element)) return null;

  const tagName = (node.tagName || "").toLowerCase();
  if (BLOCKED_SVG_TAGS.has(tagName)) return null;

  const el = doc.createElementNS(SVG_NS, node.tagName);
  for (const attr of Array.from(node.attributes)) {
    const name = attr.name.toLowerCase();
    const rawVal = attr.value || "";
    let val = "";
    for (let i = 0; i < rawVal.length; i++) {
      const code = rawVal.charCodeAt(i);
      if (code > 32) val += rawVal[i];
    }
    val = val.toLowerCase();
    if (name.startsWith("on")) continue;
    if (
      (name === "href" || name === "xlink:href" || name === "src") &&
      !val.startsWith("#") &&
      (val.startsWith("javascript:") || val.startsWith("vbscript:") || val.startsWith("data:"))
    ) {
      continue;
    }
    el.setAttribute(attr.name, attr.value);
  }
  for (const child of Array.from(node.childNodes)) {
    const safeChild = cloneSafeSvgNode(child, doc);
    if (safeChild) el.appendChild(safeChild);
  }
  return el;
}

/**
 * Safely parses SVG markup using DOMParser without writing innerHTML.
 */
function parseSafeSvgElement(raw: string, doc: Document): SVGSVGElement | null {
  const safe = sanitizeSvgMarkup(raw);
  if (!safe) return null;
  const wrapped = safe.toLowerCase().startsWith("<svg")
    ? safe
    : `<svg xmlns="${SVG_NS}">${safe}</svg>`;
  const parser = new DOMParser();
  const parsed = parser.parseFromString(wrapped, "image/svg+xml");
  if (parsed.querySelector("parsererror")) return null;
  const root = parsed.documentElement;
  if (!root || root.tagName.toLowerCase() !== "svg") return null;
  const cloned = cloneSafeSvgNode(root, doc);
  return cloned instanceof SVGSVGElement ? cloned : null;
}

/**
 * Renders a shape (svg-path, svg-code, or symbol) into a target container element.
 */
export function renderShapeInto(
  container: HTMLElement,
  shape: Partial<ShapeDef> & Pick<ShapeSnapshot, "type">,
  overrides: ShapeRenderOverrides = {}
): void {
  const doc = activeDocument;
  container.replaceChildren();
  const color = overrides.color ?? shape.color ?? "#22c55e";
  const strokeWidth = overrides.strokeWidth ?? shape.strokeWidth ?? 3;
  const opacity = overrides.opacity ?? shape.opacity ?? 1;

  container.style.opacity = String(opacity);
  container.style.color = color;

  if (shape.type === "symbol") {
    const span = doc.createElement("span");
    span.className = "pmcq-stamp-symbol";
    span.textContent = shape.symbol || "★";
    span.style.color = color;
    span.style.fontSize = overrides.pixelSize
      ? `${Math.round(overrides.pixelSize * 0.85)}px`
      : "22px";
    container.appendChild(span);
    return;
  }

  if (shape.type === "svg-code") {
    const safe = sanitizeSvgMarkup(shape.svgCode || "");
    const parsedSvg = parseSafeSvgElement(safe, doc);
    if (parsedSvg) {
      if (safe.toLowerCase().startsWith("<svg")) {
        parsedSvg.classList.add("pmcq-svg-fit");
        parsedSvg.style.color = color;
        if (!parsedSvg.getAttribute("stroke") && !parsedSvg.getAttribute("fill")) {
          parsedSvg.setAttribute("stroke", color);
          parsedSvg.setAttribute("fill", "none");
        }
      } else {
        parsedSvg.setAttribute("viewBox", shape.viewBox || "0 0 24 24");
        parsedSvg.setAttribute("fill", "none");
        parsedSvg.setAttribute("stroke", color);
        parsedSvg.setAttribute("stroke-width", String(strokeWidth));
        parsedSvg.setAttribute("stroke-linecap", "round");
        parsedSvg.setAttribute("stroke-linejoin", "round");
      }
      container.appendChild(parsedSvg);
      return;
    }
  }

  // Default: svg-path
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", shape.viewBox || "0 0 24 24");
  const isFilled = Boolean(shape.fill && shape.fill !== "none");
  if (isFilled) {
    svg.setAttribute("fill", color);
    svg.setAttribute("stroke", "none");
  } else {
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", color);
    svg.setAttribute("stroke-width", String(strokeWidth));
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
  }

  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", shape.path || "M4 13.5 L9.5 19 L20 6");
  svg.appendChild(path);
  container.appendChild(svg);
}

/**
 * Converts normalized stroke points [[nx, ny], ...] to a smooth SVG quadratic Bezier path
 * scaled to the current page width and height.
 */
export function buildSmoothPath(
  points: StrokePoint[],
  width: number,
  height: number
): string {
  if (!points || points.length === 0) return "";
  if (points.length === 1) {
    const x = points[0][0] * width;
    const y = points[0][1] * height;
    return `M ${x.toFixed(1)} ${y.toFixed(1)} L ${(x + 0.1).toFixed(1)} ${(y + 0.1).toFixed(1)}`;
  }

  const pts = points.map(([nx, ny]): [number, number] => [nx * width, ny * height]);
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;

  for (let i = 1; i < pts.length - 1; i++) {
    const midX = (pts[i][0] + pts[i + 1][0]) / 2;
    const midY = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q ${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`;
  }

  const last = pts[pts.length - 1];
  d += ` L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
  return d;
}

/**
 * Distance from point (px, py) to line segment (x1, y1)-(x2, y2).
 */
export function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * Checks whether a normalized cursor point (nx, ny) hits a stroke within threshold (normalized).
 */
export function hitTestStroke(
  stroke: StrokeItem,
  nx: number,
  ny: number,
  threshold = 0.015
): boolean {
  const pts = stroke.points;
  if (!pts || pts.length === 0) return false;
  if (pts.length === 1) {
    return Math.hypot(nx - pts[0][0], ny - pts[0][1]) <= threshold;
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const d = pointToSegmentDist(nx, ny, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    if (d <= threshold) return true;
  }
  return false;
}
