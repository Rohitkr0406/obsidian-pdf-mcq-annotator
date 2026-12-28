// ============================================================================
// Constants, Default Settings, Palettes, and Keybinding Utilities
// ============================================================================

const DEFAULT_SHAPES = [
  {
    id: "tick",
    name: "Tick (Correct)",
    type: "svg-path",
    key: "q",
    color: "#22c55e",
    size: 26,
    strokeWidth: 0,
    opacity: 1,
    path: "M 4.0 12.6 C 6.0 12.4 7.6 11.8 8.6 10.9 C 9.2 12.9 9.7 14.8 9.9 16.2 C 12.2 11.7 15.6 7.5 19.8 4.0 L 19.8 8.8 C 15.8 10.5 12.2 14.8 9.2 20.2 C 8.0 17.2 6.2 14.6 4.0 12.6 Z",
    viewBox: "0 0 24 24",
    fill: "currentColor",
    builtin: true,
  },
  {
    id: "cross",
    name: "Cross (Wrong)",
    type: "svg-path",
    key: "w",
    color: "#ef4444",
    size: 24,
    strokeWidth: 0,
    opacity: 1,
    path: "M 3.4 4.2 L 7.0 3.0 C 9.2 6.2 10.9 8.6 12.4 10.4 C 13.9 8.2 15.1 6.0 16.0 3.7 L 19.6 2.8 C 17.9 6.8 16.1 10.0 14.3 12.5 C 16.5 14.8 18.7 17.0 21.1 19.1 L 17.4 20.4 C 15.1 18.6 13.2 16.8 11.7 15.2 C 9.9 17.3 8.1 19.1 6.2 20.7 L 2.7 21.5 C 5.3 18.6 7.9 15.6 10.3 12.6 C 8.0 9.9 5.7 7.2 3.4 4.2 Z",
    viewBox: "0 0 24 24",
    fill: "currentColor",
    builtin: true,
  },
  {
    id: "circle",
    name: "Circle (Review)",
    type: "svg-path",
    key: "e",
    color: "#3b82f6",
    size: 28,
    strokeWidth: 0,
    opacity: 1,
    path: "M 6.9 2.3 C 11.0 0.4 17.0 1.3 20.4 5.1 C 23.3 8.5 23.6 14.2 20.8 18.3 C 17.9 22.4 11.9 23.7 7.1 21.7 C 2.5 19.7 0.6 14.4 1.9 9.4 C 3.0 5.0 6.8 2.4 11.6 2.1 C 14.5 1.9 17.3 3.0 19.1 4.9 C 19.3 5.1 18.9 5.4 18.6 5.2 C 16.5 4.0 14.0 3.2 11.4 3.4 C 7.3 3.7 4.0 6.3 3.1 10.1 C 2.1 14.3 3.9 18.7 7.9 20.3 C 12.0 22.0 17.0 20.7 19.5 17.2 C 22.0 13.7 21.7 8.7 19.1 5.8 C 16.2 2.5 11.3 1.7 7.3 2.7 C 7.0 2.8 6.7 2.4 6.9 2.3 Z",
    viewBox: "0 0 24 24",
    fill: "currentColor",
    builtin: true,
  },
];

const SHAPE_TEMPLATES = [
  {
    label: "★ Star",
    name: "Star (Important)",
    type: "symbol",
    symbol: "★",
    color: "#f59e0b",
    size: 28,
    key: "s",
  },
  {
    label: "? Doubt",
    name: "Question Mark",
    type: "symbol",
    symbol: "?",
    color: "#a855f7",
    size: 28,
    key: "d",
  },
  {
    label: "! Trap",
    name: "Exclamation (Trap)",
    type: "symbol",
    symbol: "!",
    color: "#f97316",
    size: 28,
    key: "f",
  },
  {
    label: "→ Arrow",
    name: "Right Arrow",
    type: "svg-path",
    path: "M4 12 L19 12 M13 6 L19 12 L13 18",
    viewBox: "0 0 24 24",
    color: "#06b6d4",
    size: 28,
    strokeWidth: 2.8,
    key: "a",
  },
  {
    label: "◆ Diamond",
    name: "Diamond",
    type: "svg-path",
    path: "M12 3 L21 12 L12 21 L3 12 Z",
    viewBox: "0 0 24 24",
    color: "#ec4899",
    size: 26,
    strokeWidth: 2.6,
    key: "g",
  },
  {
    label: "🔥 Revisit",
    name: "Fire (Must Revise)",
    type: "symbol",
    symbol: "🔥",
    color: "#ef4444",
    size: 26,
    key: "r",
  },
];

const DEFAULT_TEXT_STYLE = {
  fontFamily: "hand", // hand | sans | mono | serif
  fontSize: 16,
  color: "#ef4444",
  backgroundColor: "#fef3c7",
  bgTransparent: false,
  bgOpacity: 0.92,
  borderColor: "#f59e0b",
  borderStyle: "solid", // none | solid | dashed | dotted
  borderWidth: 1.5,
  borderRadius: 6,
  textAlign: "left", // left | center | right
  bold: false,
  italic: false,
  opacity: 1,
  padding: 8,
};

const EXCALIDRAW_TEXT_COLORS = [
  "#1e1e1e",
  "#e5e7eb",
  "#ef4444",
  "#22c55e",
  "#3b82f6",
  "#f59e0b",
  "#a855f7",
  "#06b6d4",
];

const EXCALIDRAW_BG_COLORS = [
  "transparent",
  "#fef3c7",
  "#fee2e2",
  "#dcfce7",
  "#dbeafe",
  "#f3e8ff",
  "#ffffff",
  "#1f2937",
];

const DEFAULT_SETTINGS = {
  storageFolder: ".pdf-mcq-annotations",
  annotationModeDefault: false,
  textboxKey: "t",
  selectKey: "v",
  penKey: "p",
  highlighterKey: "h",
  eraserKey: "x",
  penColor: "#3b82f6",
  penWidth: 2.5,
  highlighterColor: "#facc15",
  highlighterWidth: 16,
  highlighterOpacity: 0.35,
  showStatsBadge: true,
  shapes: DEFAULT_SHAPES,
  defaultTextStyle: DEFAULT_TEXT_STYLE,
};

function generateId(prefix = "id") {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function normalizeKeyCombo(raw) {
  if (!raw || typeof raw !== "string") return "";
  const parts = raw
    .trim()
    .toLowerCase()
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return "";
  const mods = [];
  let key = "";
  for (const p of parts) {
    if (p === "ctrl" || p === "control") mods.push("ctrl");
    else if (p === "alt" || p === "option") mods.push("alt");
    else if (p === "shift") mods.push("shift");
    else if (p === "meta" || p === "cmd" || p === "command") mods.push("meta");
    else key = p;
  }
  const uniqueMods = Array.from(new Set(mods)).sort();
  return [...uniqueMods, key].filter(Boolean).join("+");
}

function eventToKeyCombo(e) {
  const mods = [];
  if (e.ctrlKey) mods.push("ctrl");
  if (e.altKey) mods.push("alt");
  if (e.shiftKey && e.key.length > 1) mods.push("shift");
  else if (e.shiftKey && /^[a-zA-Z]$/.test(e.key)) mods.push("shift");
  if (e.metaKey) mods.push("meta");
  const k = (e.key || "").toLowerCase();
  if (["control", "alt", "shift", "meta"].includes(k)) return "";
  return [...mods.sort(), k].join("+");
}

function matchesKeyEvent(e, configuredKey) {
  const target = normalizeKeyCombo(configuredKey);
  if (!target) return false;
  // If target has no modifiers, ignore when Ctrl/Alt/Meta are pressed
  const targetParts = target.split("+");
  const targetKey = targetParts[targetParts.length - 1];
  const needsCtrl = targetParts.includes("ctrl");
  const needsAlt = targetParts.includes("alt");
  const needsShift = targetParts.includes("shift");
  const needsMeta = targetParts.includes("meta");

  if (!!e.ctrlKey !== needsCtrl) return false;
  if (!!e.altKey !== needsAlt) return false;
  if (!!e.metaKey !== needsMeta) return false;
  if (needsShift && !e.shiftKey) return false;
  if (!needsShift && e.shiftKey && /^[a-zA-Z]$/.test(targetKey)) return false;

  return (e.key || "").toLowerCase() === targetKey;
}

function hexToRgba(hex, alpha = 1) {
  if (!hex || hex === "transparent") return "transparent";
  const clean = hex.replace("#", "").trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return hex;
}

function isEditableTarget(el) {
  if (!el) return false;
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  if (el.closest && el.closest('[contenteditable="true"]')) return true;
  return false;
}

module.exports = {
  DEFAULT_SHAPES,
  SHAPE_TEMPLATES,
  DEFAULT_TEXT_STYLE,
  EXCALIDRAW_TEXT_COLORS,
  EXCALIDRAW_BG_COLORS,
  DEFAULT_SETTINGS,
  generateId,
  deepClone,
  normalizeKeyCombo,
  eventToKeyCombo,
  matchesKeyEvent,
  hexToRgba,
  isEditableTarget,
};
