// ============================================================================
// PDF View Session Manager (v1.1.0)
// Compact icon-only toolbar, collapsible mode-colored floating pill,
// auto-remembered Excalidraw textbox styles, cursor stamping, and freehand ink.
// ============================================================================

import { Notice, normalizePath } from "obsidian";
import {
  generateId,
  deepClone,
  matchesKeyEvent,
  hexToRgba,
  isEditableTarget,
} from "./constants";
import {
  SVG_NS,
  renderShapeInto,
  buildSmoothPath,
  hitTestStroke,
} from "./renderer";
import { TextInspectorPanel } from "./textInspector";

// Crisp 24x24 Lucide-style icons built as safe SVG node descriptors (zero innerHTML)
const TOOL_ICON_DEFS = {
  power: {
    strokeWidth: "2.2",
    nodes: [
      ["path", { d: "M12 2v10" }],
      ["path", { d: "M18.4 6.6a9 9 0 1 1-12.77.04" }],
    ],
  },
  collapse: {
    strokeWidth: "2.2",
    nodes: [["polyline", { points: "15 18 9 12 15 6" }]],
  },
  select: {
    strokeWidth: "2.1",
    nodes: [["path", { d: "M4 4l7.07 17 2.51-7.39L21 11.07z" }]],
  },
  pen: {
    strokeWidth: "2.1",
    nodes: [["path", { d: "M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" }]],
  },
  highlighter: {
    strokeWidth: "2.1",
    nodes: [
      ["path", { d: "m9 11-6 6v3h9l3-3" }],
      ["path", { d: "m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" }],
    ],
  },
  eraser: {
    strokeWidth: "2.1",
    nodes: [
      ["path", { d: "m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" }],
      ["path", { d: "M22 21H7" }],
      ["path", { d: "m5 11 9 9" }],
    ],
  },
  text: {
    strokeWidth: "2.2",
    nodes: [
      ["polyline", { points: "4 7 4 4 20 4 20 7" }],
      ["line", { x1: "9", y1: "20", x2: "15", y2: "20" }],
      ["line", { x1: "12", y1: "4", x2: "12", y2: "20" }],
    ],
  },
  undo: {
    strokeWidth: "2.2",
    nodes: [
      ["path", { d: "M3 7v6h6" }],
      ["path", { d: "M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" }],
    ],
  },
  redo: {
    strokeWidth: "2.2",
    nodes: [
      ["path", { d: "M21 7v6h-6" }],
      ["path", { d: "M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7" }],
    ],
  },
  exportMd: {
    strokeWidth: "2.1",
    nodes: [
      ["path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }],
      ["polyline", { points: "14 2 14 8 20 8" }],
      ["path", { d: "M12 18v-6" }],
      ["path", { d: "m9 15 3 3 3-3" }],
    ],
  },
};

function createToolIconSvg(iconName) {
  const def = TOOL_ICON_DEFS[iconName] || TOOL_ICON_DEFS.select;
  const doc = activeDocument;
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", def.strokeWidth);
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const [tag, attrs] of def.nodes) {
    const child = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      child.setAttribute(k, v);
    }
    svg.appendChild(child);
  }
  return svg;
}

const MODE_COLORS = {
  off: "#3f3f46",
  select: "#16a34a",
  pen: "#2563eb",
  highlighter: "#d97706",
  eraser: "#dc2626",
  text: "#7c3aed",
};

const TEXT_STYLE_KEYS = [
  "fontFamily",
  "fontSize",
  "color",
  "backgroundColor",
  "bgTransparent",
  "bgOpacity",
  "borderColor",
  "borderStyle",
  "borderWidth",
  "borderRadius",
  "textAlign",
  "bold",
  "italic",
  "opacity",
  "padding",
  "width",
];

class PdfAnnotationSession {
  constructor(plugin, leaf, file) {
    this.plugin = plugin;
    this.leaf = leaf;
    this.file = file;
    this.pdfPath = file.path;
    this.containerEl = leaf.view.containerEl;

    const computedPos = window.getComputedStyle(this.containerEl).position;
    if (!computedPos || computedPos === "static") {
      this.containerEl.classList.add("pmcq-rel-container");
    }

    this.doc = null;
    this.annotationMode = !!plugin.pluginSettings.annotationModeDefault;
    this.activeTool = "select"; // select | pen | highlighter | eraser | stamp | text
    this.activeStampShapeId = null;
    this.toolbarCollapsed = false;
    this.toolbarPos = null; // { left, top } for expanded toolbar
    this.collapsedPos = null; // { left, top } for collapsed pill corner

    // Live cursor tracker over PDF pages
    this.cursor = { pageNum: null, nx: 0.5, ny: 0.5, inside: false };

    // Selection state
    this.selected = null; // { kind: 'stamp' | 'text', pageNum, id }

    // Undo / Redo stacks
    this.undoStack = [];
    this.redoStack = [];
    this.maxHistory = 60;

    // Active drawing state
    this.drawingState = null;

    // Mounted page overlays map: pageNum -> { pageEl, overlayEl, svgEl, resizeObserver }
    this.pageOverlays = new Map();

    // UI elements
    this.toolbarEl = null;
    this.saveDotEl = null;
    this.statsEl = null;
    this.inspector = new TextInspectorPanel(this.containerEl, {
      onChange: (patch) => this.handleSelectedTextStyleChange(patch),
      onDelete: () => this.deleteSelected(),
      onSaveDefault: (styleObj) => this.saveTextStyleAsDefault(styleObj, true),
      onClose: () => this.clearSelection(),
    });

    this._onPointerMoveGlobal = (e) => this.handleGlobalPointerMove(e);
    this._onKeyDown = (e) => this.handleKeyDown(e);
    this._onContainerPointerDown = (e) => this.handleContainerPointerDown(e);
    this._mutationObserver = null;
    this._destroyed = false;
    this._scanning = false;
    this._interactingWithInspector = false;
  }

  async init() {
    this.doc = await this.plugin.storage.load(this.pdfPath);
    if (this._destroyed) return;

    this.buildToolbar();
    this.attachObservers();
    this.scanAndMountPages();
    this.syncModeVisuals();

    this.containerEl.addEventListener("pointermove", this._onPointerMoveGlobal, true);
    this.containerEl.addEventListener("pointerdown", this._onContainerPointerDown, false);
    window.addEventListener("keydown", this._onKeyDown, true);
  }

  destroy(skipSave = false) {
    this._destroyed = true;
    if (!skipSave) {
      this.plugin.storage.saveNow(this.pdfPath, this.doc).catch(() => {});
    }

    this.containerEl.removeEventListener("pointermove", this._onPointerMoveGlobal, true);
    this.containerEl.removeEventListener("pointerdown", this._onContainerPointerDown, false);
    window.removeEventListener("keydown", this._onKeyDown, true);

    if (this._mutationObserver) {
      this._mutationObserver.disconnect();
      this._mutationObserver = null;
    }

    for (const [, entry] of this.pageOverlays.entries()) {
      if (entry.resizeObserver) entry.resizeObserver.disconnect();
      if (entry.overlayEl && entry.overlayEl.parentElement) {
        entry.overlayEl.parentElement.removeChild(entry.overlayEl);
      }
    }
    this.pageOverlays.clear();

    if (this.toolbarEl && this.toolbarEl.parentElement) {
      this.toolbarEl.parentElement.removeChild(this.toolbarEl);
    }
    this.toolbarEl = null;
    this.inspector.destroy();
  }

  // --------------------------------------------------------------------------
  // Page Discovery & Overlay Mounting
  // --------------------------------------------------------------------------

  attachObservers() {
    this._mutationObserver = new MutationObserver((mutations) => {
      if (this._destroyed) return;
      const relevant =
        !mutations ||
        mutations.some((m) => {
          const t = m.target;
          if (
            t &&
            t.closest &&
            (t.closest(".pmcq-page-overlay") ||
              t.closest(".pmcq-toolbar") ||
              t.closest(".pmcq-text-inspector"))
          ) {
            return false;
          }
          return true;
        });
      if (relevant) {
        this.scanAndMountPages();
      }
    });
    this._mutationObserver.observe(this.containerEl, {
      childList: true,
      subtree: true,
    });
  }

  scanAndMountPages() {
    if (this._scanning) return;
    this._scanning = true;
    try {
      const pages = this.containerEl.querySelectorAll(".page[data-page-number]");
      const activePageNums = new Set();

      pages.forEach((pageEl) => {
        const pageNum = pageEl.getAttribute("data-page-number");
        if (!pageNum) return;
        activePageNums.add(pageNum);

        const existing = this.pageOverlays.get(pageNum);
        if (existing && existing.pageEl === pageEl && pageEl.contains(existing.overlayEl)) {
          return;
        }
        if (existing) {
          if (existing.resizeObserver) existing.resizeObserver.disconnect();
          this.pageOverlays.delete(pageNum);
        }
        this.mountPageOverlay(pageEl, pageNum);
      });

      for (const [pageNum, entry] of this.pageOverlays.entries()) {
        if (!activePageNums.has(pageNum) || !this.containerEl.contains(entry.pageEl)) {
          if (entry.resizeObserver) entry.resizeObserver.disconnect();
          this.pageOverlays.delete(pageNum);
        }
      }
    } finally {
      this._scanning = false;
    }
  }

  mountPageOverlay(pageEl, pageNum) {
    const pos = window.getComputedStyle(pageEl).position;
    if (!pos || pos === "static") {
      pageEl.classList.add("pmcq-rel-container");
    }

    const stale = pageEl.querySelectorAll(".pmcq-page-overlay");
    stale.forEach((el) => el.remove());

    const overlayEl = activeDocument.createElement("div");
    overlayEl.className = "pmcq-page-overlay";
    overlayEl.dataset.pmcqPage = String(pageNum);

    const svgEl = activeDocument.createElementNS(SVG_NS, "svg");
    svgEl.classList.add("pmcq-ink-layer");
    overlayEl.appendChild(svgEl);

    overlayEl.addEventListener("pointerdown", (e) => this.handleOverlayPointerDown(e, pageNum, overlayEl));
    overlayEl.addEventListener("pointermove", (e) => this.handleOverlayPointerMove(e, pageNum, overlayEl));
    overlayEl.addEventListener("pointerup", (e) => this.handleOverlayPointerUp(e, pageNum, overlayEl));
    overlayEl.addEventListener("pointercancel", (e) => this.handleOverlayPointerUp(e, pageNum, overlayEl));

    const resizeObserver = new ResizeObserver(() => {
      if (!this._destroyed) {
        this.renderPage(pageNum);
      }
    });
    resizeObserver.observe(pageEl);

    this.pageOverlays.set(pageNum, { pageEl, overlayEl, svgEl, resizeObserver });
    pageEl.appendChild(overlayEl);
    this.syncOverlayClasses(overlayEl);
    this.renderPage(pageNum);
  }

  // --------------------------------------------------------------------------
  // Document Data Helpers & Undo/Redo
  // --------------------------------------------------------------------------

  getPageData(pageNum, create = false) {
    const key = String(pageNum);
    if (!this.doc.pages[key] && create) {
      this.doc.pages[key] = { stamps: [], texts: [], strokes: [] };
    }
    return this.doc.pages[key] || { stamps: [], texts: [], strokes: [] };
  }

  pushHistory() {
    this.undoStack.push(deepClone(this.doc.pages));
    if (this.undoStack.length > this.maxHistory) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  undo() {
    if (this.undoStack.length === 0) return;
    this.redoStack.push(deepClone(this.doc.pages));
    this.doc.pages = this.undoStack.pop();
    this.clearSelection();
    this.renderAllPages();
    this.persist();
  }

  redo() {
    if (this.redoStack.length === 0) return;
    this.undoStack.push(deepClone(this.doc.pages));
    this.doc.pages = this.redoStack.pop();
    this.clearSelection();
    this.renderAllPages();
    this.persist();
  }

  persist() {
    this.updateStatsBadge();
    if (this.saveDotEl) {
      this.saveDotEl.classList.add("pmcq-saving");
      this.saveDotEl.title = "Saving…";
    }
    this.plugin.storage.scheduleSave(this.pdfPath, this.doc, () => {
      if (!this._destroyed && this.saveDotEl) {
        this.saveDotEl.classList.remove("pmcq-saving");
        this.saveDotEl.title = "Saved ✓";
      }
    });
  }

  // --------------------------------------------------------------------------
  // Mode & Tool Management
  // --------------------------------------------------------------------------

  setAnnotationMode(enabled) {
    this.annotationMode = !!enabled;
    if (!this.annotationMode) {
      this.clearSelection();
    }
    this.syncModeVisuals();
  }

  toggleAnnotationMode() {
    this.setAnnotationMode(!this.annotationMode);
    new Notice(
      this.annotationMode
        ? "PDF Annotation Mode: ON (Hotkeys active)"
        : "PDF Annotation Mode: OFF"
    );
  }

  setActiveTool(tool, stampShapeId = null) {
    this.activeTool = tool;
    this.activeStampShapeId = tool === "stamp" ? stampShapeId : null;
    if (tool !== "select" && tool !== "text") {
      this.clearSelection();
    }
    this.syncModeVisuals();
  }

  toggleToolbarCollapsed() {
    this.toolbarCollapsed = !this.toolbarCollapsed;
    this.buildToolbar(true);
  }

  syncModeVisuals() {
    if (this.annotationMode) {
      this.containerEl.classList.add("pmcq-active");
    } else {
      this.containerEl.classList.remove("pmcq-active");
    }

    for (const [, entry] of this.pageOverlays.entries()) {
      this.syncOverlayClasses(entry.overlayEl);
    }

    if (this.toolbarCollapsed) {
      this.updateCollapsedPillVisuals();
    } else {
      this.refreshToolbarState();
    }
  }

  syncOverlayClasses(overlayEl) {
    overlayEl.classList.remove(
      "pmcq-mode-draw",
      "pmcq-mode-eraser",
      "pmcq-mode-stamp",
      "pmcq-mode-text"
    );
    if (!this.annotationMode) return;
    if (this.activeTool === "pen" || this.activeTool === "highlighter") {
      overlayEl.classList.add("pmcq-mode-draw");
    } else if (this.activeTool === "eraser") {
      overlayEl.classList.add("pmcq-mode-eraser");
    } else if (this.activeTool === "stamp") {
      overlayEl.classList.add("pmcq-mode-stamp");
    } else if (this.activeTool === "text") {
      overlayEl.classList.add("pmcq-mode-text");
    }
  }

  // --------------------------------------------------------------------------
  // Cursor Tracking & Keyboard Shortcuts
  // --------------------------------------------------------------------------

  handleGlobalPointerMove(e) {
    const target = e.target;
    const pageEl = target && target.closest ? target.closest(".page[data-page-number]") : null;
    if (!pageEl || !this.containerEl.contains(pageEl)) {
      this.cursor.inside = false;
      return;
    }
    const rect = pageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    this.cursor.pageNum = pageEl.getAttribute("data-page-number");
    this.cursor.nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    this.cursor.ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    this.cursor.inside = true;
  }

  isThisLeafActive() {
    const activeLeaf = this.plugin.app.workspace.getMostRecentLeaf();
    if (activeLeaf && activeLeaf === this.leaf) return true;
    return this.cursor.inside;
  }

  handleKeyDown(e) {
    if (this._destroyed || !this.annotationMode) return;
    if (!this.isThisLeafActive()) return;

    if (isEditableTarget(e.target)) {
      if (e.key === "Escape") {
        const editable = e.target.closest
          ? e.target.closest(".pmcq-textbox-content")
          : null;
        if (editable) {
          e.preventDefault();
          e.stopPropagation();
          editable._escapePressed = true;
          editable.blur();
          this.clearSelection();
        } else if (e.target && typeof e.target.blur === "function") {
          e.target.blur();
        }
      }
      return;
    }

    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = (e.key || "").toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        this.undo();
        return;
      }
      if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        this.redo();
        return;
      }
    }

    if (e.key === "Escape") {
      this.clearSelection();
      this.setActiveTool("select");
      return;
    }

    if ((e.key === "Delete" || e.key === "Backspace") && this.selected) {
      e.preventDefault();
      e.stopPropagation();
      this.deleteSelected();
      return;
    }

    const settings = this.plugin.pluginSettings;

    // 1. Shape hotkeys — stamp immediately at cursor
    for (const shape of settings.shapes || []) {
      if (shape.key && matchesKeyEvent(e, shape.key)) {
        e.preventDefault();
        e.stopPropagation();
        if (this.cursor.pageNum) {
          this.addStamp(this.cursor.pageNum, this.cursor.nx, this.cursor.ny, shape);
        } else {
          const fallbackPage = this.getFirstVisiblePageNum();
          if (fallbackPage) {
            this.addStamp(fallbackPage, 0.5, 0.5, shape);
          } else {
            new Notice("Move cursor over a PDF page to place a mark.");
          }
        }
        return;
      }
    }

    // 2. Textbox hotkey — open Excalidraw textbox right at cursor
    if (settings.textboxKey && matchesKeyEvent(e, settings.textboxKey)) {
      e.preventDefault();
      e.stopPropagation();
      const pageNum = this.cursor.pageNum || this.getFirstVisiblePageNum();
      if (pageNum) {
        const nx = this.cursor.pageNum ? this.cursor.nx : 0.35;
        const ny = this.cursor.pageNum ? this.cursor.ny : 0.35;
        this.addTextbox(pageNum, nx, ny, true);
      } else {
        new Notice("Move cursor over a PDF page to add a textbox.");
      }
      return;
    }

    // 3. Tool switching hotkeys
    if (settings.selectKey && matchesKeyEvent(e, settings.selectKey)) {
      e.preventDefault();
      this.setActiveTool("select");
    } else if (settings.penKey && matchesKeyEvent(e, settings.penKey)) {
      e.preventDefault();
      this.setActiveTool("pen");
    } else if (settings.highlighterKey && matchesKeyEvent(e, settings.highlighterKey)) {
      e.preventDefault();
      this.setActiveTool("highlighter");
    } else if (settings.eraserKey && matchesKeyEvent(e, settings.eraserKey)) {
      e.preventDefault();
      this.setActiveTool("eraser");
    }
  }

  getFirstVisiblePageNum() {
    const containerRect = this.containerEl.getBoundingClientRect();
    let best = null;
    let bestDist = Infinity;
    for (const [pageNum, entry] of this.pageOverlays.entries()) {
      const r = entry.pageEl.getBoundingClientRect();
      if (r.bottom >= containerRect.top && r.top <= containerRect.bottom) {
        const dist = Math.abs(r.top - containerRect.top);
        if (dist < bestDist) {
          bestDist = dist;
          best = pageNum;
        }
      }
    }
    return best || (this.pageOverlays.size > 0 ? Array.from(this.pageOverlays.keys())[0] : null);
  }

  // --------------------------------------------------------------------------
  // Adding Stamps, Textboxes, and Strokes
  // --------------------------------------------------------------------------

  addStamp(pageNum, nx, ny, shape) {
    this.pushHistory();
    const page = this.getPageData(pageNum, true);
    const stamp = {
      id: generateId("st"),
      shapeId: shape.id,
      x: nx,
      y: ny,
      size: shape.size || 28,
      color: shape.color || "#22c55e",
      strokeWidth: shape.strokeWidth !== undefined ? shape.strokeWidth : 3,
      opacity: shape.opacity !== undefined ? shape.opacity : 1,
      rotation: 0,
      shapeSnapshot: {
        type: shape.type || "svg-path",
        path: shape.path || "",
        svgCode: shape.svgCode || "",
        symbol: shape.symbol || "",
        viewBox: shape.viewBox || "0 0 24 24",
        fill: shape.fill || "none",
      },
    };
    page.stamps.push(stamp);
    this.renderPage(pageNum, stamp.id);
    this.persist();
    return stamp;
  }

  addTextbox(pageNum, nx, ny, autoFocus = true) {
    this.pushHistory();
    const page = this.getPageData(pageNum, true);
    const def = this.plugin.pluginSettings.defaultTextStyle || {};
    const boxWidth = def.width || 0.28;
    const clampedX = Math.max(0.02, Math.min(0.96 - boxWidth, nx));
    const clampedY = Math.max(0.02, Math.min(0.92, ny));

    const textObj = {
      id: generateId("tx"),
      x: clampedX,
      y: clampedY,
      width: boxWidth,
      text: "",
      fontFamily: def.fontFamily || "hand",
      fontSize: def.fontSize || 16,
      color: def.color || "#ef4444",
      backgroundColor: def.backgroundColor || "#fef3c7",
      bgTransparent: !!def.bgTransparent,
      bgOpacity: def.bgOpacity !== undefined ? def.bgOpacity : 0.92,
      borderColor: def.borderColor || "#f59e0b",
      borderStyle: def.borderStyle !== undefined ? def.borderStyle : "solid",
      borderWidth: def.borderWidth !== undefined ? def.borderWidth : 1.5,
      borderRadius: def.borderRadius !== undefined ? def.borderRadius : 6,
      textAlign: def.textAlign || "left",
      bold: !!def.bold,
      italic: !!def.italic,
      opacity: def.opacity !== undefined ? def.opacity : 1,
      padding: def.padding !== undefined ? def.padding : 8,
    };
    page.texts.push(textObj);
    this.selected = { kind: "text", pageNum: String(pageNum), id: textObj.id };
    this.renderPage(pageNum);
    this.inspector.show(textObj);
    this.persist();

    if (autoFocus) {
      const entry = this.pageOverlays.get(String(pageNum));
      if (entry) {
        const boxEl = entry.overlayEl.querySelector(`[data-pmcq-text-id="${textObj.id}"]`);
        if (boxEl) {
          this.enterTextEditMode(boxEl, textObj);
        }
      }
    }
    return textObj;
  }

  // --------------------------------------------------------------------------
  // Pointer Interaction on Overlay (Draw, Erase, Click-Stamp, Click-Text)
  // --------------------------------------------------------------------------

  handleContainerPointerDown(e) {
    if (!this.annotationMode) return;
    if (
      e.target.closest(".pmcq-toolbar") ||
      e.target.closest(".pmcq-text-inspector") ||
      e.target.closest(".pmcq-stamp") ||
      e.target.closest(".pmcq-textbox")
    ) {
      return;
    }
    this.clearSelection();
  }

  getNormalizedCoords(e, overlayEl) {
    const rect = overlayEl.getBoundingClientRect();
    return {
      nx: Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1))),
      ny: Math.max(0, Math.min(1, (e.clientY - rect.top) / (rect.height || 1))),
      rect,
    };
  }

  handleOverlayPointerDown(e, pageNum, overlayEl) {
    if (!this.annotationMode || e.button !== 0) return;
    if (e.target.closest(".pmcq-stamp") || e.target.closest(".pmcq-textbox")) return;

    const { nx, ny } = this.getNormalizedCoords(e, overlayEl);

    if (this.activeTool === "stamp" && this.activeStampShapeId) {
      e.preventDefault();
      e.stopPropagation();
      const shape = (this.plugin.pluginSettings.shapes || []).find(
        (s) => s.id === this.activeStampShapeId
      );
      if (shape) {
        this.addStamp(pageNum, nx, ny, shape);
      }
      return;
    }

    if (this.activeTool === "text") {
      e.preventDefault();
      e.stopPropagation();
      this.addTextbox(pageNum, nx, ny, true);
      return;
    }

    if (this.activeTool === "pen" || this.activeTool === "highlighter") {
      e.preventDefault();
      e.stopPropagation();
      if (overlayEl.setPointerCapture) {
        try {
          overlayEl.setPointerCapture(e.pointerId);
        } catch {
          // Ignore when pointer capture is unavailable for synthetic events.
        }
      }
      this.pushHistory();
      const isHighlighter = this.activeTool === "highlighter";
      const stroke = {
        id: generateId("sk"),
        tool: this.activeTool,
        color: isHighlighter
          ? this.plugin.pluginSettings.highlighterColor
          : this.plugin.pluginSettings.penColor,
        width: isHighlighter
          ? this.plugin.pluginSettings.highlighterWidth
          : this.plugin.pluginSettings.penWidth,
        opacity: isHighlighter ? this.plugin.pluginSettings.highlighterOpacity : 1,
        points: [[nx, ny]],
      };
      const page = this.getPageData(pageNum, true);
      page.strokes.push(stroke);
      this.drawingState = { mode: "draw", pageNum, stroke, pointerId: e.pointerId };
      this.renderInkLayer(pageNum);
      return;
    }

    if (this.activeTool === "eraser") {
      e.preventDefault();
      e.stopPropagation();
      if (overlayEl.setPointerCapture) {
        try {
          overlayEl.setPointerCapture(e.pointerId);
        } catch {
          // Ignore when pointer capture is unavailable for synthetic events.
        }
      }
      this.drawingState = { mode: "erase", pageNum, erasedAny: false, pointerId: e.pointerId };
      this.eraseAtPoint(pageNum, nx, ny);
    }
  }

  handleOverlayPointerMove(e, pageNum, overlayEl) {
    if (!this.drawingState || this.drawingState.pageNum !== pageNum) return;
    const { nx, ny } = this.getNormalizedCoords(e, overlayEl);

    if (this.drawingState.mode === "draw") {
      const pts = this.drawingState.stroke.points;
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(nx - prev[0], ny - prev[1]) > 0.002) {
        pts.push([nx, ny]);
        this.renderInkLayer(pageNum);
      }
    } else if (this.drawingState.mode === "erase") {
      this.eraseAtPoint(pageNum, nx, ny);
    }
  }

  handleOverlayPointerUp(e, pageNum, overlayEl) {
    if (!this.drawingState || this.drawingState.pageNum !== pageNum) return;
    if (overlayEl.releasePointerCapture) {
      try {
        overlayEl.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore when pointer capture was already released.
      }
    }
    const wasDraw = this.drawingState.mode === "draw";
    const erasedAny = this.drawingState.erasedAny;
    this.drawingState = null;

    if (wasDraw || erasedAny) {
      this.persist();
    }
  }

  eraseAtPoint(pageNum, nx, ny) {
    const page = this.getPageData(pageNum, false);
    if (!page) return;
    let changed = false;

    const beforeStrokes = page.strokes.length;
    const remainingStrokes = page.strokes.filter((s) => !hitTestStroke(s, nx, ny, 0.018));
    if (remainingStrokes.length !== beforeStrokes) {
      if (!this.drawingState.erasedAny) this.pushHistory();
      page.strokes = remainingStrokes;
      changed = true;
    }

    const beforeStamps = page.stamps.length;
    const remainingStamps = page.stamps.filter(
      (st) => Math.hypot(st.x - nx, st.y - ny) > 0.025
    );
    if (remainingStamps.length !== beforeStamps) {
      if (!this.drawingState.erasedAny && !changed) this.pushHistory();
      page.stamps = remainingStamps;
      changed = true;
    }

    if (changed) {
      this.drawingState.erasedAny = true;
      this.renderPage(pageNum);
    }
  }

  // --------------------------------------------------------------------------
  // Rendering Page Overlays
  // --------------------------------------------------------------------------

  renderAllPages() {
    for (const [pageNum] of this.pageOverlays.entries()) {
      this.renderPage(pageNum);
    }
    this.updateStatsBadge();
  }

  renderPage(pageNum, justPlacedStampId = null) {
    const entry = this.pageOverlays.get(String(pageNum));
    if (!entry) return;
    const { pageEl, overlayEl } = entry;
    const rect = pageEl.getBoundingClientRect();
    const pageWidth = rect.width || 800;
    const scale = pageWidth / 800;

    overlayEl.querySelectorAll(".pmcq-stamp, .pmcq-textbox").forEach((el) => el.remove());

    this.renderInkLayer(pageNum);

    const page = this.getPageData(pageNum, false);
    if (!page) return;

    for (const stamp of page.stamps || []) {
      const el = this.createStampElement(pageNum, stamp, scale, stamp.id === justPlacedStampId);
      overlayEl.appendChild(el);
    }

    for (const textObj of page.texts || []) {
      const el = this.createTextboxElement(pageNum, textObj, scale);
      overlayEl.appendChild(el);
    }
  }

  renderInkLayer(pageNum) {
    const entry = this.pageOverlays.get(String(pageNum));
    if (!entry) return;
    const { pageEl, svgEl } = entry;
    const rect = pageEl.getBoundingClientRect();
    const w = rect.width || 800;
    const h = rect.height || 1000;
    const scale = w / 800;

    svgEl.setAttribute("viewBox", `0 0 ${w} ${h}`);
    svgEl.replaceChildren();

    const page = this.getPageData(pageNum, false);
    if (!page || !page.strokes) return;

    for (const stroke of page.strokes) {
      const pathEl = activeDocument.createElementNS(SVG_NS, "path");
      pathEl.classList.add("pmcq-stroke");
      if (stroke.tool === "highlighter") {
        pathEl.classList.add("pmcq-highlighter");
      }
      pathEl.setAttribute("d", buildSmoothPath(stroke.points, w, h));
      pathEl.setAttribute("stroke", stroke.color || "#3b82f6");
      pathEl.setAttribute("stroke-width", String((stroke.width || 2.5) * scale));
      pathEl.setAttribute("stroke-opacity", String(stroke.opacity !== undefined ? stroke.opacity : 1));
      svgEl.appendChild(pathEl);
    }
  }

  createStampElement(pageNum, stamp, scale, justPlaced = false) {
    const el = activeDocument.createElement("div");
    el.className = "pmcq-stamp";
    if (justPlaced) el.classList.add("pmcq-just-placed");
    if (this.selected && this.selected.kind === "stamp" && this.selected.id === stamp.id) {
      el.classList.add("pmcq-selected");
    }
    el.dataset.pmcqStampId = stamp.id;

    const pixelSize = Math.max(12, (stamp.size || 28) * scale);
    el.style.left = `${stamp.x * 100}%`;
    el.style.top = `${stamp.y * 100}%`;
    el.style.width = `${pixelSize}px`;
    el.style.height = `${pixelSize}px`;

    const configuredShape = (this.plugin.pluginSettings.shapes || []).find(
      (s) => s.id === stamp.shapeId
    );
    const shapeDef = configuredShape || stamp.shapeSnapshot || { type: "svg-path" };
    renderShapeInto(el, shapeDef, {
      color: stamp.color,
      strokeWidth: stamp.strokeWidth,
      opacity: stamp.opacity,
      pixelSize,
    });

    el.addEventListener("pointerdown", (e) => {
      if (!this.annotationMode) return;
      e.stopPropagation();
      if (this.activeTool === "eraser") {
        this.pushHistory();
        const page = this.getPageData(pageNum, false);
        page.stamps = page.stamps.filter((s) => s.id !== stamp.id);
        this.renderPage(pageNum);
        this.persist();
        return;
      }

      this.selectItem("stamp", pageNum, stamp.id);
      this.startDragItem(e, pageNum, stamp, el);
    });

    return el;
  }

  createTextboxElement(pageNum, textObj, scale) {
    const doc = activeDocument;
    const box = doc.createElement("div");
    box.className = "pmcq-textbox";
    box.dataset.pmcqTextId = textObj.id;

    if (this.selected && this.selected.kind === "text" && this.selected.id === textObj.id) {
      box.classList.add("pmcq-selected");
    }

    this.applyTextboxStyles(box, textObj, scale);

    const handle = doc.createElement("div");
    handle.className = "pmcq-textbox-drag-handle";
    handle.title = "Drag to move note";
    handle.addEventListener("pointerdown", (e) => {
      if (!this.annotationMode) return;
      e.stopPropagation();
      this.selectItem("text", pageNum, textObj.id, textObj);
      this.startDragItem(e, pageNum, textObj, box);
    });
    box.appendChild(handle);

    const content = doc.createElement("div");
    content.className = "pmcq-textbox-content";
    content.dataset.placeholder = "enter note...";
    content.textContent = textObj.text || "";
    content.contentEditable = "false";
    box.appendChild(content);

    const resizer = doc.createElement("div");
    resizer.className = "pmcq-textbox-resize";
    resizer.title = "Drag to resize width";
    resizer.addEventListener("pointerdown", (e) => {
      if (!this.annotationMode) return;
      e.stopPropagation();
      e.preventDefault();
      this.startResizeTextbox(e, pageNum, textObj, box);
    });
    box.appendChild(resizer);

    box.addEventListener("pointerdown", (e) => {
      if (!this.annotationMode) return;
      e.stopPropagation();

      if (this.activeTool === "eraser") {
        this.pushHistory();
        const page = this.getPageData(pageNum, false);
        page.texts = page.texts.filter((t) => t.id !== textObj.id);
        this.clearSelection();
        this.renderPage(pageNum);
        this.persist();
        return;
      }

      if (box.classList.contains("pmcq-editing")) {
        return;
      }

      this.selectItem("text", pageNum, textObj.id, textObj);
      this.startDragItem(e, pageNum, textObj, box);
    });

    box.addEventListener("dblclick", (e) => {
      if (!this.annotationMode) return;
      e.stopPropagation();
      this.selectItem("text", pageNum, textObj.id, textObj);
      this.enterTextEditMode(box, textObj);
    });

    content.addEventListener("input", () => {
      textObj.text = content.innerText;
      this.persist();
    });

    content.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        content._escapePressed = true;
        content.blur();
      }
    });

    content.addEventListener("blur", (e) => {
      box.classList.remove("pmcq-editing");
      content.contentEditable = "false";
      const rawText = content.innerText || "";
      const isEmpty = rawText.trim().length === 0;
      const escaped = !!content._escapePressed;
      content._escapePressed = false;

      // Keep empty textbox alive only if user clicked into the Text Style Inspector (not Escape)
      const related = e && e.relatedTarget;
      const movedToInspector =
        !escaped &&
        related &&
        related.closest &&
        related.closest(".pmcq-text-inspector");

      if (isEmpty && !movedToInspector) {
        const page = this.getPageData(pageNum, false);
        if (page) {
          page.texts = page.texts.filter((t) => t.id !== textObj.id);
        }
        if (this.selected && this.selected.kind === "text" && this.selected.id === textObj.id) {
          this.clearSelection();
        }
        this.renderPage(pageNum);
        this.persist();
        return;
      }

      textObj.text = rawText;
      if (escaped && this.selected && this.selected.kind === "text" && this.selected.id === textObj.id) {
        this.clearSelection();
      }
      this.persist();
    });

    return box;
  }

  applyTextboxStyles(box, textObj, scale = 1) {
    box.style.left = `${textObj.x * 100}%`;
    box.style.top = `${textObj.y * 100}%`;
    box.style.width = `${(textObj.width || 0.28) * 100}%`;
    box.style.padding = `${Math.max(4, (textObj.padding || 8) * scale)}px`;
    box.style.borderRadius = `${(textObj.borderRadius || 6) * scale}px`;
    box.style.opacity = String(textObj.opacity !== undefined ? textObj.opacity : 1);
    box.style.color = textObj.color || "#ef4444";
    box.style.fontSize = `${Math.max(9, (textObj.fontSize || 16) * scale)}px`;
    box.style.textAlign = textObj.textAlign || "left";
    box.style.fontWeight = textObj.bold ? "700" : "400";
    box.style.fontStyle = textObj.italic ? "italic" : "normal";

    box.classList.remove("pmcq-font-hand", "pmcq-font-sans", "pmcq-font-mono", "pmcq-font-serif");
    box.classList.add(`pmcq-font-${textObj.fontFamily || "hand"}`);

    if (textObj.bgTransparent) {
      box.classList.add("pmcq-bg-transparent");
      box.style.removeProperty("background-color");
    } else {
      box.classList.remove("pmcq-bg-transparent");
      box.style.backgroundColor = hexToRgba(
        textObj.backgroundColor || "#fef3c7",
        textObj.bgOpacity !== undefined ? textObj.bgOpacity : 0.92
      );
    }

    if (!textObj.borderStyle || textObj.borderStyle === "none") {
      box.classList.add("pmcq-border-none");
      box.style.removeProperty("border");
    } else {
      box.classList.remove("pmcq-border-none");
      const bw = Math.max(1, (textObj.borderWidth || 1.5) * scale);
      box.style.border = `${bw}px ${textObj.borderStyle} ${textObj.borderColor || "#f59e0b"}`;
    }
  }

  enterTextEditMode(boxEl, textObj) {
    const content = boxEl.querySelector(".pmcq-textbox-content");
    if (!content) return;
    boxEl.classList.add("pmcq-editing");
    content.contentEditable = "true";
    content.focus();

    try {
      const range = activeDocument.createRange();
      range.selectNodeContents(content);
      range.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      // Ignore selection API errors when element is detached or unfocused.
    }
  }

  // --------------------------------------------------------------------------
  // Selection, Dragging, Resizing, and Auto-Remembered Text Style
  // --------------------------------------------------------------------------

  selectItem(kind, pageNum, id, textObj = null) {
    this.selected = { kind, pageNum: String(pageNum), id };
    this.containerEl.querySelectorAll(".pmcq-selected").forEach((el) => {
      el.classList.remove("pmcq-selected");
    });

    const entry = this.pageOverlays.get(String(pageNum));
    if (entry) {
      const selector =
        kind === "stamp" ? `[data-pmcq-stamp-id="${id}"]` : `[data-pmcq-text-id="${id}"]`;
      const el = entry.overlayEl.querySelector(selector);
      if (el) el.classList.add("pmcq-selected");
    }

    if (kind === "text") {
      const page = this.getPageData(pageNum, false);
      const obj = textObj || (page && page.texts.find((t) => t.id === id));
      if (obj) this.inspector.show(obj);
    } else {
      this.inspector.hide();
    }
  }

  clearSelection() {
    this.selected = null;
    this.containerEl.querySelectorAll(".pmcq-selected").forEach((el) => {
      el.classList.remove("pmcq-selected");
    });
    this.inspector.hide();
  }

  deleteSelected() {
    if (!this.selected) return;
    const { kind, pageNum, id } = this.selected;
    const page = this.getPageData(pageNum, false);
    if (!page) return;
    this.pushHistory();
    if (kind === "stamp") {
      page.stamps = page.stamps.filter((s) => s.id !== id);
    } else if (kind === "text") {
      page.texts = page.texts.filter((t) => t.id !== id);
    }
    this.clearSelection();
    this.renderPage(pageNum);
    this.persist();
  }

  handleSelectedTextStyleChange(patch) {
    if (!this.selected || this.selected.kind !== "text") return;
    const { pageNum, id } = this.selected;
    const page = this.getPageData(pageNum, false);
    if (!page) return;
    const textObj = page.texts.find((t) => t.id === id);
    if (!textObj) return;
    Object.assign(textObj, patch);

    // Auto-remember every formatting change for all future textboxes!
    this.saveTextStyleAsDefault(textObj, false);

    const entry = this.pageOverlays.get(String(pageNum));
    if (entry) {
      const box = entry.overlayEl.querySelector(`[data-pmcq-text-id="${id}"]`);
      const scale = (entry.pageEl.getBoundingClientRect().width || 800) / 800;
      if (box) this.applyTextboxStyles(box, textObj, scale);
    }
    this.persist();
  }

  async saveTextStyleAsDefault(styleObj, showNotice = false) {
    if (!this.plugin.pluginSettings.defaultTextStyle) {
      this.plugin.pluginSettings.defaultTextStyle = {};
    }
    for (const k of TEXT_STYLE_KEYS) {
      if (styleObj[k] !== undefined) {
        this.plugin.pluginSettings.defaultTextStyle[k] = styleObj[k];
      }
    }
    await this.plugin.saveSettings();
    if (showNotice) {
      new Notice("Saved current text style as default!");
    }
  }

  startDragItem(e, pageNum, item, el) {
    const entry = this.pageOverlays.get(String(pageNum));
    if (!entry) return;
    const rect = entry.pageEl.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = item.x;
    const origY = item.y;
    let moved = false;

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 3) {
        moved = true;
        this.pushHistory();
      }
      if (!moved) return;
      item.x = Math.max(0.01, Math.min(0.98, origX + dx / (rect.width || 1)));
      item.y = Math.max(0.01, Math.min(0.98, origY + dy / (rect.height || 1)));
      el.style.left = `${item.x * 100}%`;
      el.style.top = `${item.y * 100}%`;
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (moved) this.persist();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  startResizeTextbox(e, pageNum, textObj, box) {
    const entry = this.pageOverlays.get(String(pageNum));
    if (!entry) return;
    const rect = entry.pageEl.getBoundingClientRect();
    const startX = e.clientX;
    const origWidth = textObj.width || 0.28;
    let resized = false;

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      if (!resized && Math.abs(dx) > 2) {
        resized = true;
        this.pushHistory();
      }
      if (!resized) return;
      textObj.width = Math.max(0.1, Math.min(0.95 - textObj.x, origWidth + dx / (rect.width || 1)));
      box.style.width = `${textObj.width * 100}%`;
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (resized) {
        this.saveTextStyleAsDefault({ width: textObj.width }, false);
        this.persist();
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // --------------------------------------------------------------------------
  // Compact Icon-Only Floating Toolbar + Collapsible Mode-Colored Pill
  // --------------------------------------------------------------------------

  getCollapsedModeVisuals() {
    if (!this.annotationMode) {
      return {
        bg: MODE_COLORS.off,
        iconName: "power",
        badge: "",
        title: "PDF annotator: off · Click to expand",
        shape: null,
      };
    }

    const s = this.plugin.pluginSettings;
    if (this.activeTool === "stamp" && this.activeStampShapeId) {
      const shape = (s.shapes || []).find((sh) => sh.id === this.activeStampShapeId);
      if (shape) {
        return {
          bg: shape.color || "#22c55e",
          iconName: null,
          badge: shape.key || "",
          title: `PDF annotator: on — ${shape.name} (${(shape.key || "").toUpperCase()}) · Click to expand`,
          shape,
        };
      }
    }

    const modeMap = {
      select: { bg: MODE_COLORS.select, iconName: "select", key: s.selectKey, label: "Select" },
      pen: { bg: MODE_COLORS.pen, iconName: "pen", key: s.penKey, label: "Pen" },
      highlighter: { bg: MODE_COLORS.highlighter, iconName: "highlighter", key: s.highlighterKey, label: "Highlighter" },
      eraser: { bg: MODE_COLORS.eraser, iconName: "eraser", key: s.eraserKey, label: "Eraser" },
      text: { bg: MODE_COLORS.text, iconName: "text", key: s.textboxKey, label: "Text" },
    };
    const m = modeMap[this.activeTool] || modeMap.select;
    return {
      bg: m.bg,
      iconName: m.iconName,
      badge: m.key || "",
      title: `PDF annotator: on — ${m.label} (${(m.key || "").toUpperCase()}) · Click to expand`,
      shape: null,
    };
  }

  updateCollapsedPillVisuals() {
    if (!this.toolbarEl || !this.toolbarCollapsed) return;
    const vis = this.getCollapsedModeVisuals();
    this.toolbarEl.style.backgroundColor = vis.bg;
    this.toolbarEl.style.boxShadow = this.annotationMode
      ? `0 0 0 2px ${hexToRgba(vis.bg, 0.45)}, 0 4px 14px rgba(0,0,0,0.45)`
      : "0 4px 12px rgba(0,0,0,0.38)";
    this.toolbarEl.title = vis.title;

    const inner = this.toolbarEl.querySelector(".pmcq-collapsed-inner");
    if (!inner) return;
    inner.replaceChildren();

    if (vis.shape) {
      const iconWrap = activeDocument.createElement("span");
      iconWrap.className = "pmcq-icon-wrap-18";
      renderShapeInto(iconWrap, vis.shape, { color: "#ffffff", pixelSize: 18 });
      inner.appendChild(iconWrap);
    } else {
      inner.appendChild(createToolIconSvg(vis.iconName));
    }

    if (vis.badge) {
      const badge = activeDocument.createElement("span");
      badge.className = "pmcq-collapsed-badge";
      badge.textContent = vis.badge;
      inner.appendChild(badge);
    }
  }

  buildToolbar(animate = false) {
    const doc = activeDocument;
    if (this.toolbarEl && this.toolbarEl.parentElement) {
      this.toolbarEl.parentElement.removeChild(this.toolbarEl);
    }

    const bar = doc.createElement("div");
    bar.className = "pmcq-toolbar";
    bar.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.toolbarEl = bar;

    // ---- Collapsed Single Rounded Icon Mode ----
    if (this.toolbarCollapsed) {
      bar.classList.add("pmcq-collapsed");
      const targetPos = this.collapsedPos || this.toolbarPos;
      if (targetPos) {
        bar.classList.add("pmcq-dragged");
        bar.style.left = `${targetPos.left}px`;
        bar.style.top = `${targetPos.top}px`;
      }
      const inner = doc.createElement("div");
      inner.className = "pmcq-collapsed-inner";
      bar.appendChild(inner);
      this.containerEl.appendChild(bar);
      this.updateCollapsedPillVisuals();
      this.clampToolbarToContainer();
      if (animate) {
        this.applyToolbarAnimationOrigin(bar);
        bar.classList.add("pmcq-anim-collapse");
      }
      this.makeCollapsedPillInteractive(bar);
      return;
    }

    const expandPos = this.collapsedPos || this.toolbarPos;
    if (expandPos) {
      bar.classList.add("pmcq-dragged");
      bar.style.left = `${expandPos.left}px`;
      bar.style.top = `${expandPos.top}px`;
    }

    // ---- Expanded Compact Icon-Only Toolbar ----
    const grip = doc.createElement("span");
    grip.className = "pmcq-toolbar-drag";
    grip.textContent = "⋮⋮";
    grip.title = "Drag toolbar";
    this.makeToolbarDraggable(bar, grip);
    bar.appendChild(grip);

    // Collapse button
    const collapseBtn = doc.createElement("button");
    collapseBtn.className = "pmcq-btn";
    collapseBtn.dataset.pmcqRole = "collapse";
    collapseBtn.title = "Collapse toolbar to floating icon";
    collapseBtn.appendChild(createToolIconSvg("collapse"));
    collapseBtn.onclick = () => this.toggleToolbarCollapsed();
    bar.appendChild(collapseBtn);

    // Annotation mode on/off icon toggle
    const toggleBtn = doc.createElement("button");
    toggleBtn.className = "pmcq-btn pmcq-toggle-btn";
    toggleBtn.dataset.pmcqRole = "toggle";
    toggleBtn.appendChild(createToolIconSvg("power"));
    toggleBtn.onclick = () => this.toggleAnnotationMode();
    bar.appendChild(toggleBtn);

    bar.appendChild(this.createSep());

    // Icon-only core tools with shortcut badges kept
    const s = this.plugin.pluginSettings;
    const tools = [
      { id: "select", label: "Select", iconName: "select", key: s.selectKey },
      { id: "pen", label: "Pen", iconName: "pen", key: s.penKey },
      { id: "highlighter", label: "Highlighter", iconName: "highlighter", key: s.highlighterKey },
      { id: "eraser", label: "Eraser", iconName: "eraser", key: s.eraserKey },
      { id: "text", label: "Textbox", iconName: "text", key: s.textboxKey },
    ];

    for (const t of tools) {
      const btn = doc.createElement("button");
      btn.className = "pmcq-btn";
      btn.dataset.pmcqTool = t.id;
      btn.title = `${t.label}${t.key ? ` (${t.key.toUpperCase()})` : ""}`;
      btn.appendChild(createToolIconSvg(t.iconName));
      if (t.key) {
        const badge = doc.createElement("span");
        badge.className = "pmcq-key-badge";
        badge.textContent = t.key;
        btn.appendChild(badge);
      }
      btn.onclick = () => {
        if (!this.annotationMode) this.setAnnotationMode(true);
        this.setActiveTool(t.id);
      };
      bar.appendChild(btn);
    }

    // Compact pen color & width controls
    const penControls = doc.createElement("span");
    penControls.className = "pmcq-pen-controls";
    const penColor = doc.createElement("input");
    penColor.type = "color";
    penColor.className = "pmcq-color-input";
    penColor.value = s.penColor || "#3b82f6";
    penColor.title = "Pen color";
    penColor.oninput = (e) => {
      this.plugin.pluginSettings.penColor = e.target.value;
      this.plugin.saveSettings();
    };
    const penWidth = doc.createElement("input");
    penWidth.type = "range";
    penWidth.className = "pmcq-width-slider";
    penWidth.min = "1";
    penWidth.max = "10";
    penWidth.step = "0.5";
    penWidth.value = String(s.penWidth || 2.5);
    penWidth.title = "Pen width";
    penWidth.oninput = (e) => {
      this.plugin.pluginSettings.penWidth = Number(e.target.value);
      this.plugin.saveSettings();
    };
    penControls.appendChild(penColor);
    penControls.appendChild(penWidth);
    bar.appendChild(penControls);

    bar.appendChild(this.createSep());

    // Quick Stamp icon buttons with key badges
    for (const shape of s.shapes || []) {
      const btn = doc.createElement("button");
      btn.className = "pmcq-btn";
      btn.dataset.pmcqShapeBtn = shape.id;
      btn.title = `${shape.name} — hover PDF & press [${(shape.key || "").toUpperCase()}]`;

      const iconWrap = doc.createElement("span");
      iconWrap.className = "pmcq-icon-wrap-14";
      renderShapeInto(iconWrap, shape, { pixelSize: 14 });
      btn.appendChild(iconWrap);

      if (shape.key) {
        const badge = doc.createElement("span");
        badge.className = "pmcq-key-badge";
        badge.textContent = shape.key;
        btn.appendChild(badge);
      }

      btn.onclick = () => {
        if (!this.annotationMode) this.setAnnotationMode(true);
        this.setActiveTool("stamp", shape.id);
      };
      bar.appendChild(btn);
    }

    bar.appendChild(this.createSep());

    // Undo / Redo / Export MD icons
    const undoBtn = doc.createElement("button");
    undoBtn.className = "pmcq-btn";
    undoBtn.appendChild(createToolIconSvg("undo"));
    undoBtn.title = "Undo (Ctrl+Z)";
    undoBtn.onclick = () => this.undo();
    bar.appendChild(undoBtn);

    const redoBtn = doc.createElement("button");
    redoBtn.className = "pmcq-btn";
    redoBtn.appendChild(createToolIconSvg("redo"));
    redoBtn.title = "Redo (Ctrl+Y)";
    redoBtn.onclick = () => this.redo();
    bar.appendChild(redoBtn);

    const exportBtn = doc.createElement("button");
    exportBtn.className = "pmcq-btn";
    exportBtn.appendChild(createToolIconSvg("exportMd"));
    exportBtn.title = "Export mistake notes to Markdown";
    exportBtn.onclick = () => this.exportMistakeNotes();
    bar.appendChild(exportBtn);

    // Ultra-compact live MCQ stats
    if (s.showStatsBadge) {
      this.statsEl = doc.createElement("span");
      this.statsEl.className = "pmcq-stats-compact";
      bar.appendChild(this.statsEl);
      this.updateStatsBadge();
    }

    // Tiny Save Status Dot (zero text bloat)
    this.saveDotEl = doc.createElement("span");
    this.saveDotEl.className = "pmcq-save-dot";
    this.saveDotEl.title = "Saved ✓";
    bar.appendChild(this.saveDotEl);

    this.containerEl.appendChild(bar);
    this.refreshToolbarState();
    this.clampToolbarToContainer();
    if (animate) {
      this.applyToolbarAnimationOrigin(bar);
      bar.classList.add("pmcq-anim-expand");
    }
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => this.clampToolbarToContainer());
    }
  }

  applyToolbarAnimationOrigin(bar) {
    if (!bar || !this.containerEl) return;
    bar.classList.remove("pmcq-origin-left", "pmcq-origin-right", "pmcq-origin-center");
    if (!bar.classList.contains("pmcq-dragged")) {
      bar.classList.add("pmcq-origin-center");
      return;
    }
    const parentW = this.containerEl.getBoundingClientRect().width || 960;
    const anchorX =
      (this.collapsedPos && this.collapsedPos.left) ||
      parseFloat(bar.style.left) ||
      0;
    if (anchorX > parentW * 0.6) {
      bar.classList.add("pmcq-origin-right");
    } else if (anchorX < parentW * 0.4) {
      bar.classList.add("pmcq-origin-left");
    } else {
      bar.classList.add("pmcq-origin-center");
    }
  }

  clampToolbarToContainer() {
    if (!this.toolbarEl || !this.containerEl) return;
    if (!this.toolbarEl.classList.contains("pmcq-dragged")) return;

    const parentRect = this.containerEl.getBoundingClientRect();
    const barRect = this.toolbarEl.getBoundingClientRect();
    const parentW = parentRect.width || this.containerEl.clientWidth || 0;
    const parentH = parentRect.height || this.containerEl.clientHeight || 0;
    const barW = barRect.width || this.toolbarEl.offsetWidth || (this.toolbarCollapsed ? 36 : 420);
    const barH = barRect.height || this.toolbarEl.offsetHeight || 36;
    if (parentW <= 0 || parentH <= 0) return;

    const curLeft = parseFloat(this.toolbarEl.style.left) || 0;
    const curTop = parseFloat(this.toolbarEl.style.top) || 0;
    const margin = 8;
    const maxLeft = Math.max(margin, parentW - barW - margin);
    const maxTop = Math.max(margin, parentH - barH - margin);

    const clampedLeft = Math.max(margin, Math.min(maxLeft, curLeft));
    const clampedTop = Math.max(margin, Math.min(maxTop, curTop));

    this.toolbarEl.style.left = `${clampedLeft}px`;
    this.toolbarEl.style.top = `${clampedTop}px`;
  }

  createSep() {
    const sep = activeDocument.createElement("span");
    sep.className = "pmcq-toolbar-sep";
    return sep;
  }

  refreshToolbarState() {
    if (!this.toolbarEl || this.toolbarCollapsed) return;
    const toggleBtn = this.toolbarEl.querySelector('[data-pmcq-role="toggle"]');
    if (toggleBtn) {
      toggleBtn.title = this.annotationMode
        ? "Annotation Mode: ON (Click to turn OFF)"
        : "Annotation Mode: OFF (Click to turn ON)";
      toggleBtn.classList.toggle("pmcq-on", this.annotationMode);
    }

    this.toolbarEl.querySelectorAll("[data-pmcq-tool]").forEach((btn) => {
      btn.classList.toggle(
        "pmcq-btn-active",
        this.annotationMode && btn.dataset.pmcqTool === this.activeTool
      );
    });

    this.toolbarEl.querySelectorAll("[data-pmcq-shape-btn]").forEach((btn) => {
      btn.classList.toggle(
        "pmcq-btn-active",
        this.annotationMode &&
          this.activeTool === "stamp" &&
          btn.dataset.pmcqShapeBtn === this.activeStampShapeId
      );
    });
  }

  updateStatsBadge() {
    if (!this.statsEl || !this.doc) return;
    let ticks = 0;
    let crosses = 0;
    let notes = 0;
    for (const page of Object.values(this.doc.pages || {})) {
      for (const st of page.stamps || []) {
        if (st.shapeId === "tick") ticks++;
        else if (st.shapeId === "cross") crosses++;
      }
      notes += (page.texts || []).filter((t) => (t.text || "").trim().length > 0).length;
    }
    this.statsEl.textContent = `✓${ticks} ✗${crosses} ✎${notes}`;
    this.statsEl.title = `Ticks: ${ticks} · Crosses: ${crosses} · Mistake Notes: ${notes}`;
  }

  makeToolbarDraggable(bar, grip) {
    grip.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const parentRect = this.containerEl.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      const offsetX = e.clientX - barRect.left;
      const offsetY = e.clientY - barRect.top;

      bar.classList.add("pmcq-dragged");
      bar.style.left = `${barRect.left - parentRect.left}px`;
      bar.style.top = `${barRect.top - parentRect.top}px`;

      const onMove = (ev) => {
        const left = Math.max(8, Math.min(parentRect.width - barRect.width - 8, ev.clientX - parentRect.left - offsetX));
        const top = Math.max(8, Math.min(parentRect.height - barRect.height - 8, ev.clientY - parentRect.top - offsetY));
        bar.style.left = `${left}px`;
        bar.style.top = `${top}px`;
        this.toolbarPos = { left, top };
        this.collapsedPos = null;
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
  }

  makeCollapsedPillInteractive(bar) {
    bar.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const parentRect = this.containerEl.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const offsetX = e.clientX - barRect.left;
      const offsetY = e.clientY - barRect.top;
      let dragged = false;

      const onMove = (ev) => {
        if (!dragged && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 4) {
          dragged = true;
          bar.classList.add("pmcq-dragged");
        }
        if (!dragged) return;
        const left = Math.max(8, Math.min(parentRect.width - 44, ev.clientX - parentRect.left - offsetX));
        const top = Math.max(8, Math.min(parentRect.height - 44, ev.clientY - parentRect.top - offsetY));
        bar.style.left = `${left}px`;
        bar.style.top = `${top}px`;
        this.collapsedPos = { left, top };
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        if (!dragged) {
          this.toggleToolbarCollapsed();
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
  }

  async exportMistakeNotes() {
    const md = this.plugin.storage.buildMistakeNotesMarkdown(
      this.pdfPath,
      this.doc,
      this.plugin.pluginSettings.shapes
    );
    const baseName = this.pdfPath.replace(/\.pdf$/i, "");
    const targetPath = normalizePath(`${baseName} - MCQ Review Notes.md`);
    try {
      const existing = this.plugin.app.vault.getAbstractFileByPath(targetPath);
      if (existing) {
        await this.plugin.app.vault.modify(existing, md);
      } else {
        await this.plugin.app.vault.create(targetPath, md);
      }
      new Notice(`Exported MCQ review notes to: ${targetPath}`);
    } catch (err) {
      console.error("[PDF MCQ Annotator] Export failed:", err);
      new Notice("Failed to export mistake notes. See console for details.");
    }
  }
}

export { PdfAnnotationSession, TOOL_ICON_DEFS, createToolIconSvg, MODE_COLORS };
