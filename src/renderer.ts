// ============================================================================
// Shape, SVG, and Smooth Freehand Stroke Renderer
// Hardened with strict SVG element/attribute allowlist, local-only fragment
// reference checks (scoped IDs), no CSS url()/external resources, and
// ownerDocument/defaultView compatibility for pop-out windows.
// ============================================================================

import type {
  ShapeDef,
  ShapeRenderOverrides,
  ShapeSnapshot,
  StrokeItem,
  StrokePoint,
} from "./types";

export const SVG_NS = "http://www.w3.org/2000/svg";

const COMMON_ALLOWED_ATTRS = new Set<string>([
  "id",
  "class",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "opacity",
  "transform",
  "clip-rule",
  "clip-path",
  "color",
  "vector-effect",
  "display",
  "visibility",
]);

const ALLOWED_SVG_ELEMENTS: Record<string, ReadonlySet<string>> = {
  svg: new Set(["viewbox", "width", "height", "preserveaspectratio", "xmlns"]),
  g: new Set([]),
  path: new Set(["d"]),
  circle: new Set(["cx", "cy", "r"]),
  ellipse: new Set(["cx", "cy", "rx", "ry"]),
  rect: new Set(["x", "y", "width", "height", "rx", "ry"]),
  line: new Set(["x1", "y1", "x2", "y2"]),
  polyline: new Set(["points"]),
  polygon: new Set(["points"]),
  defs: new Set([]),
  lineargradient: new Set(["x1", "y1", "x2", "y2", "gradientunits", "gradienttransform", "spreadmethod"]),
  radialgradient: new Set(["cx", "cy", "r", "fx", "fy", "fr", "gradientunits", "gradienttransform", "spreadmethod"]),
  stop: new Set(["offset", "stop-color", "stop-opacity"]),
  clippath: new Set(["clippathunits"]),
  title: new Set([]),
  desc: new Set([]),
};

const PAINT_OR_REF_ATTRS = new Set(["fill", "stroke", "clip-path", "stop-color"]);
const SAFE_COLOR_VALUE = /^(none|currentcolor|transparent|#[0-9a-f]{3,8}|[a-z]+|(rgb|rgba|hsl|hsla)\([0-9.,%\s/+]+\))$/i;
const SAFE_LOCAL_URL = /^url\(\s*#([a-zA-Z_][\w-]*)\s*\)$/;
const SAFE_TRANSFORM = /^(matrix|translate|scale|rotate|skewx|skewy|[\s,0-9.e+-]|\(|\))+$/i;
const DANGEROUS_XML_DECL = /<!\s*(doctype|entity)\b/i;

let svgIdScopeCounter = 0;

function stripControlCharsAndWhitespace(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code > 32) out += raw[i];
  }
  return out;
}

/**
 * Strips script/foreignObject/XML declarations before parsing.
 * Strict allowlist enforcement happens during DOM reconstruction.
 */
export function sanitizeSvgMarkup(raw: string): string {
  if (!raw || typeof raw !== "string") return "";
  if (DANGEROUS_XML_DECL.test(raw)) return "";
  return raw
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?>[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, "")
    .trim();
}

function collectDefinedIds(node: Element, out: Set<string>): void {
  const tag = (node.tagName || "").toLowerCase();
  if (tag in ALLOWED_SVG_ELEMENTS) {
    const id = node.getAttribute("id");
    if (id && /^[a-zA-Z_][\w-]*$/.test(id)) {
      out.add(id);
    }
    for (const child of Array.from(node.children)) {
      collectDefinedIds(child, out);
    }
  }
}

function isSafePaintOrRefValue(
  attrName: string,
  rawVal: string,
  definedIds: Set<string>,
  scopePrefix: string
): { safe: boolean; value: string } {
  const trimmed = rawVal.trim();
  const compactLower = stripControlCharsAndWhitespace(trimmed).toLowerCase();

  if (compactLower.includes("javascript:") || compactLower.includes("vbscript:") || compactLower.includes("data:") || compactLower.includes("expression(")) {
    return { safe: false, value: "" };
  }

  const urlMatch = trimmed.match(SAFE_LOCAL_URL);
  if (urlMatch) {
    if (attrName === "stop-color") return { safe: false, value: "" };
    const refId = urlMatch[1];
    if (!definedIds.has(refId)) return { safe: false, value: "" };
    return { safe: true, value: `url(#${scopePrefix}${refId})` };
  }

  if (compactLower.includes("url(") || compactLower.includes("@import")) {
    return { safe: false, value: "" };
  }

  if (attrName === "clip-path") {
    return trimmed.toLowerCase() === "none"
      ? { safe: true, value: "none" }
      : { safe: false, value: "" };
  }

  if (SAFE_COLOR_VALUE.test(trimmed)) {
    return { safe: true, value: trimmed };
  }
  return { safe: false, value: "" };
}

function cloneSafeSvgNode(
  node: Node,
  doc: Document,
  definedIds: Set<string>,
  scopePrefix: string
): Node | null {
  if (node.nodeType === 3) {
    return doc.createTextNode(node.textContent ?? "");
  }
  if (node.nodeType !== 1) return null;

  const srcEl = node as Element;
  const tagName = (srcEl.tagName || "").toLowerCase();
  const tagAllowedAttrs = ALLOWED_SVG_ELEMENTS[tagName];
  if (!tagAllowedAttrs) return null;

  const el = doc.createElementNS(SVG_NS, tagName === "lineargradient"
    ? "linearGradient"
    : tagName === "radialgradient"
    ? "radialGradient"
    : tagName === "clippath"
    ? "clipPath"
    : tagName);

  for (const attr of Array.from(srcEl.attributes)) {
    const name = attr.name.toLowerCase();
    if (name.startsWith("on") || name === "style" || name === "href" || name === "xlink:href" || name === "src") {
      continue;
    }
    if (!COMMON_ALLOWED_ATTRS.has(name) && !tagAllowedAttrs.has(name)) {
      continue;
    }

    if (name === "id") {
      const id = attr.value.trim();
      if (/^[a-zA-Z_][\w-]*$/.test(id) && definedIds.has(id)) {
        el.setAttribute("id", `${scopePrefix}${id}`);
      }
      continue;
    }

    if (name === "transform" || name === "gradienttransform") {
      if (!SAFE_TRANSFORM.test(attr.value)) continue;
      el.setAttribute(attr.name, attr.value);
      continue;
    }

    if (PAINT_OR_REF_ATTRS.has(name)) {
      const checked = isSafePaintOrRefValue(name, attr.value, definedIds, scopePrefix);
      if (!checked.safe) continue;
      el.setAttribute(name, checked.value);
      continue;
    }

    // Reject any url(...) / remote scheme sneaking into other attributes
    const compact = stripControlCharsAndWhitespace(attr.value).toLowerCase();
    if (
      compact.includes("url(") ||
      compact.includes("http://") ||
      compact.includes("https://") ||
      compact.includes("data:") ||
      compact.includes("javascript:") ||
      compact.includes("vbscript:")
    ) {
      continue;
    }

    el.setAttribute(attr.name, attr.value);
  }

  for (const child of Array.from(srcEl.childNodes)) {
    const safeChild = cloneSafeSvgNode(child, doc, definedIds, scopePrefix);
    if (safeChild) el.appendChild(safeChild);
  }
  return el;
}

/**
 * Safely parses SVG markup using ownerDocument/defaultView DOMParser and strict allowlisting.
 */
function parseSafeSvgElement(raw: string, doc: Document): SVGSVGElement | null {
  const safe = sanitizeSvgMarkup(raw);
  if (!safe) return null;
  const wrapped = safe.toLowerCase().startsWith("<svg")
    ? safe
    : `<svg xmlns="${SVG_NS}">${safe}</svg>`;

  const ParserCtor = doc.defaultView?.DOMParser ?? DOMParser;
  const parser = new ParserCtor();
  const parsed = parser.parseFromString(wrapped, "image/svg+xml");
  if (parsed.querySelector("parsererror")) return null;

  const root = parsed.documentElement;
  if (!root || (root.tagName || "").toLowerCase() !== "svg") return null;

  const definedIds = new Set<string>();
  collectDefinedIds(root, definedIds);
  const scopePrefix = `pmcq_s${++svgIdScopeCounter}_`;

  const cloned = cloneSafeSvgNode(root, doc, definedIds, scopePrefix);
  if (!cloned || cloned.nodeType !== 1) return null;
  const tag = (cloned as Element).tagName.toLowerCase();
  return tag === "svg" ? (cloned as SVGSVGElement) : null;
}

/**
 * Renders a shape (svg-path, svg-code, or symbol) into a target container element.
 * Uses container.ownerDocument for pop-out window safety.
 */
export function renderShapeInto(
  container: HTMLElement,
  shape: Partial<ShapeDef> & Pick<ShapeSnapshot, "type">,
  overrides: ShapeRenderOverrides = {}
): void {
  const doc = container.ownerDocument ?? activeDocument;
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
