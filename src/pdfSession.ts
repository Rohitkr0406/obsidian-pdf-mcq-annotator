// ============================================================================
// PDF View Session Manager
// Compact icon-only toolbar, collapsible mode-colored floating pill,
// auto-remembered Excalidraw textbox styles, cursor stamping, and freehand ink.
// Hardened for strict pointer/keyboard ownership, pop-out windows, grouped
// per-page undo/redo, live-edit preservation, incremental ink updates,
// truthful save states, conflict/corruption recovery, and safe export.
// ============================================================================

import { Notice, TFile, WorkspaceLeaf, normalizePath } from "obsidian";
import {
  deepClone,
  generateId,
  hexToRgba,
  isEditableTarget,
  matchesKeyEvent,
} from "./constants";
import {
  ConflictResolutionModal,
  CorruptSidecarModal,
  ExportConflictModal,
  type ExportConflictChoice,
} from "./modals";
import {
  SVG_NS,
  buildSmoothPath,
  hitTestStroke,
  renderShapeInto,
} from "./renderer";
import { hasExportMarkers, replaceMarkedExportSection } from "./storage";
import { TextInspectorPanel } from "./textInspector";
import type PDFMcqAnnotatorPlugin from "./main";
import type {
  AnnotationDoc,
  CursorState,
  DocumentStateEvent,
  DrawingState,
  HistoryEntry,
  PageAnnotations,
  PageOverlayEntry,
  SaveStatus,
  SelectionState,
  ShapeDef,
  StampItem,
  StrokeItem,
  TextItem,
  TextStyle,
  ToolbarPos,
  ToolId,
} from "./types";

interface SvgIconDescriptor {
  strokeWidth: string;
  nodes: Array<[string, Record<string, string>]>;
}

export const TOOL_ICON_DEFS: Record<string, SvgIconDescriptor> = {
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

export function createToolIconSvg(
  iconName: string,
  doc: Document = activeDocument
): SVGSVGElement {
  const def = TOOL_ICON_DEFS[iconName] ?? TOOL_ICON_DEFS.select;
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

export const MODE_COLORS: Record<"off" | "select" | "pen" | "highlighter" | "eraser" | "text", string> = {
  off: "#3f3f46",
  select: "#16a34a",
  pen: "#2563eb",
  highlighter: "#d97706",
  eraser: "#dc2626",
  text: "#7c3aed",
};

const STYLE_UNDO_GROUP_MS = 500;

interface CollapsedVisuals {
  bg: string;
  iconName: string | null;
  badge: string;
  title: string;
  shape: ShapeDef | null;
}

function getEventElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") return null;
  return "closest" in target && typeof target.closest === "function"
    ? (target as Element)
    : null;
}

function clonePage(page: PageAnnotations | undefined): PageAnnotations | null {
  if (!page) return null;
  return deepClone(page);
}

function copyTextStyleFields(source: Partial<TextStyle>, target: TextStyle): void {
  if (source.fontFamily !== undefined) target.fontFamily = source.fontFamily;
  if (source.fontSize !== undefined) target.fontSize = source.fontSize;
  if (source.color !== undefined) target.color = source.color;
  if (source.backgroundColor !== undefined) target.backgroundColor = source.backgroundColor;
  if (source.bgTransparent !== undefined) target.bgTransparent = source.bgTransparent;
  if (source.bgOpacity !== undefined) target.bgOpacity = source.bgOpacity;
  if (source.borderColor !== undefined) target.borderColor = source.borderColor;
  if (source.borderStyle !== undefined) target.borderStyle = source.borderStyle;
  if (source.borderWidth !== undefined) target.borderWidth = source.borderWidth;
  if (source.borderRadius !== undefined) target.borderRadius = source.borderRadius;
  if (source.textAlign !== undefined) target.textAlign = source.textAlign;
  if (source.bold !== undefined) target.bold = source.bold;
  if (source.italic !== undefined) target.italic = source.italic;
  if (source.opacity !== undefined) target.opacity = source.opacity;
  if (source.padding !== undefined) target.padding = source.padding;
  if (source.width !== undefined) target.width = source.width;
}

export class PdfAnnotationSession {
  public readonly plugin: PDFMcqAnnotatorPlugin;
  public readonly leaf: WorkspaceLeaf;
  public readonly file: TFile;
  public readonly pdfPath: string;
  public readonly containerEl: HTMLElement;

  public doc: AnnotationDoc | null = null;
  public annotationMode: boolean;
  public activeTool: ToolId = "select";
  public activeStampShapeId: string | null = null;
  public toolbarCollapsed = false;
  public toolbarPos: ToolbarPos | null = null;
  public collapsedPos: ToolbarPos | null = null;

  public cursor: CursorState = { pageNum: null, nx: 0.5, ny: 0.5, inside: false };
  public selected: SelectionState | null = null;

  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private readonly maxHistory = 60;
  private editingTextPage: string | null = null;
  private editingTextId: string | null = null;
  private editingBeforePage: PageAnnotations | null = null;
  private styleGroupPage: string | null = null;
  private styleGroupTextId: string | null = null;
  private styleGroupBeforePage: PageAnnotations | null = null;
  private styleGroupTimer: number | null = null;

  private drawingState: DrawingState | null = null;
  private readonly pageOverlays = new Map<string, PageOverlayEntry>();
  private cleanupActiveGesture: (() => void) | null = null;

  public toolbarEl: HTMLDivElement | null = null;
  private saveDotEl: HTMLSpanElement | null = null;
  private statsEl: HTMLSpanElement | null = null;
  public readonly inspector: TextInspectorPanel;

  private readonly _onPointerMoveGlobal: (e: PointerEvent) => void;
  private readonly _onPointerLeaveContainer: () => void;
  private readonly _onWindowBlur: () => void;
  private readonly _onContainerPointerDown: (e: PointerEvent) => void;
  private _mutationObserver: MutationObserver | null = null;
  private _unsubscribeStorage: (() => void) | null = null;
  private _destroyed = false;
  private _scanning = false;
  private _notifiedCorrupt = false;
  private _notifiedConflict = false;

  constructor(plugin: PDFMcqAnnotatorPlugin, leaf: WorkspaceLeaf, file: TFile) {
    this.plugin = plugin;
    this.leaf = leaf;
    this.file = file;
    this.pdfPath = normalizePath(file.path);
    this.containerEl = leaf.view.containerEl;

    const computedPos = this.getWin().getComputedStyle(this.containerEl).position;
    if (!computedPos || computedPos === "static") {
      this.containerEl.classList.add("pmcq-rel-container");
    }

    this.annotationMode = Boolean(plugin.pluginSettings.annotationModeDefault);
    this.inspector = new TextInspectorPanel(this.containerEl, {
      onChange: (patch) => this.handleSelectedTextStyleChange(patch),
      onDelete: () => this.deleteSelected(),
      onSaveDefault: (styleObj) => {
        void this.saveTextStyleAsDefault(styleObj, true);
      },
      onClose: () => this.clearSelection(),
    });

    this._onPointerMoveGlobal = (e: PointerEvent) => this.handleGlobalPointerMove(e);
    this._onPointerLeaveContainer = () => this.clearCursor();
    this._onWindowBlur = () => {
      this.clearCursor();
      this.cancelActiveGesture();
    };
    this._onContainerPointerDown = (e: PointerEvent) => this.handleContainerPointerDown(e);
  }

  private getDoc(): Document {
    return this.containerEl.ownerDocument ?? activeDocument;
  }

  private getWin(): Window {
    return this.getDoc().defaultView ?? window;
  }

  async init(): Promise<void> {
    this.doc = await this.plugin.storage.load(this.pdfPath);
    if (this._destroyed) return;

    this._unsubscribeStorage = this.plugin.storage.onStateChange((event) => {
      this.handleStorageStateEvent(event);
    });

    this.buildToolbar();
    this.attachObservers();
    this.scanAndMountPages();
    this.syncModeVisuals();
    this.updateSaveIndicator(
      this.plugin.storage.getStatus(this.pdfPath),
      this.plugin.storage.getLastError(this.pdfPath)
    );

    if (this.plugin.storage.isCorrupt(this.pdfPath) && !this._notifiedCorrupt) {
      this._notifiedCorrupt = true;
      new Notice(
        "Annotation file could not be loaded and is protected as read-only. Click the red ring icon on the toolbar for recovery options."
      );
    }

    this.containerEl.addEventListener("pointermove", this._onPointerMoveGlobal, true);
    this.containerEl.addEventListener("pointerleave", this._onPointerLeaveContainer, false);
    this.containerEl.addEventListener("pointerdown", this._onContainerPointerDown, false);
    this.getWin().addEventListener("blur", this._onWindowBlur, false);
  }

  destroy(skipSave = false): void {
    this._destroyed = true;
    this.flushStyleUndoGroup();
    this.cancelActiveGesture();

    if (this._unsubscribeStorage) {
      this._unsubscribeStorage();
      this._unsubscribeStorage = null;
    }

    // Only write when dirty; read-only open/close never overwrites synced data.
    if (!skipSave && this.doc && this.plugin.storage.isDirty(this.pdfPath)) {
      void this.plugin.storage.saveNow(this.pdfPath, this.doc);
    }

    this.containerEl.removeEventListener("pointermove", this._onPointerMoveGlobal, true);
    this.containerEl.removeEventListener("pointerleave", this._onPointerLeaveContainer, false);
    this.containerEl.removeEventListener("pointerdown", this._onContainerPointerDown, false);
    this.getWin().removeEventListener("blur", this._onWindowBlur, false);

    if (this._mutationObserver) {
      this._mutationObserver.disconnect();
      this._mutationObserver = null;
    }

    for (const [, entry] of this.pageOverlays.entries()) {
      entry.resizeObserver.disconnect();
      if (entry.overlayEl.parentElement) {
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

  clearCursor(): void {
    this.cursor.inside = false;
    this.cursor.pageNum = null;
  }

  private cancelActiveGesture(): void {
    if (this.cleanupActiveGesture) {
      const fn = this.cleanupActiveGesture;
      this.cleanupActiveGesture = null;
      fn();
    }
    if (this.drawingState) {
      const wasDraw = this.drawingState.mode === "draw";
      const erasedAny = this.drawingState.mode === "erase" && this.drawingState.erasedAny;
      this.drawingState = null;
      if (wasDraw || erasedAny) {
        this.persist();
      }
    }
  }

  private handleStorageStateEvent(event: DocumentStateEvent): void {
    if (this._destroyed || event.pdfPath !== this.pdfPath) return;

    if (event.reloaded) {
      void this.reloadFromStorageCache();
    }

    this.updateSaveIndicator(event.status, event.error);

    if (event.status === "corrupt" && !this._notifiedCorrupt) {
      this._notifiedCorrupt = true;
      new Notice(
        event.error ??
          "Annotation file could not be loaded and is protected as read-only."
      );
    } else if (event.status === "conflict" && !this._notifiedConflict) {
      this._notifiedConflict = true;
      new Notice(
        "Annotation sync conflict detected. Click the purple dot on the toolbar to resolve without losing edits."
      );
    } else if (event.status === "saved") {
      this._notifiedConflict = false;
      if (!this.plugin.storage.isCorrupt(this.pdfPath)) {
        this._notifiedCorrupt = false;
      }
    }
  }

  private async reloadFromStorageCache(): Promise<void> {
    if (this._destroyed) return;
    const latest = await this.plugin.storage.load(this.pdfPath);
    if (this._destroyed) return;
    if (this.doc !== latest) {
      this.doc = latest;
      this.clearSelection();
      this.undoStack = [];
      this.redoStack = [];
      this.renderAllPages();
    }
  }

  private updateSaveIndicator(status: SaveStatus, error?: string): void {
    if (!this.saveDotEl) return;
    this.saveDotEl.classList.remove(
      "pmcq-saving",
      "pmcq-dirty",
      "pmcq-error",
      "pmcq-conflict",
      "pmcq-corrupt"
    );
    switch (status) {
      case "dirty":
        this.saveDotEl.classList.add("pmcq-dirty");
        this.saveDotEl.title = "Unsaved changes…";
        break;
      case "saving":
        this.saveDotEl.classList.add("pmcq-saving");
        this.saveDotEl.title = "Saving…";
        break;
      case "error":
        this.saveDotEl.classList.add("pmcq-error");
        this.saveDotEl.title = `${error ?? "Save failed"} · Click to retry`;
        break;
      case "conflict":
        this.saveDotEl.classList.add("pmcq-conflict");
        this.saveDotEl.title = `${error ?? "Sync conflict"} · Click to resolve`;
        break;
      case "corrupt":
        this.saveDotEl.classList.add("pmcq-corrupt");
        this.saveDotEl.title = `${error ?? "Corrupt sidecar (read-only)"} · Click for recovery`;
        break;
      default:
        this.saveDotEl.title = "Saved ✓";
        break;
    }
  }

  private handleSaveDotClick(): void {
    const status = this.plugin.storage.getStatus(this.pdfPath);
    if (status === "error") {
      void this.plugin.storage.retrySave(this.pdfPath).then((ok) => {
        new Notice(ok ? "Annotations saved successfully." : "Save retry failed. See console.");
      });
      return;
    }
    if (status === "conflict") {
      const conflict = this.plugin.storage.getConflict(this.pdfPath);
      if (!conflict) return;
      new ConflictResolutionModal(this.plugin.app, this.pdfPath, conflict, (choice) => {
        void this.plugin.storage.resolveConflict(this.pdfPath, choice).then((res) => {
          if (!res.ok) {
            new Notice(res.error ?? "Failed to resolve conflict.");
            return;
          }
          new Notice(
            res.backupPath
              ? `Conflict resolved. Backup saved to: ${res.backupPath}`
              : "Conflict resolved."
          );
        });
      }).open();
      return;
    }
    if (status === "corrupt") {
      const reason = this.plugin.storage.getLastError(this.pdfPath) ?? "Unreadable sidecar file.";
      new CorruptSidecarModal(this.plugin.app, this.pdfPath, reason, () => {
        void this.plugin.storage.backupAndResetCorrupt(this.pdfPath).then((res) => {
          if (!res.ok) {
            new Notice(`Recovery failed: ${res.error ?? "unknown error"}`);
            return;
          }
          new Notice(
            res.backupPath
              ? `Original file backed up to: ${res.backupPath}`
              : "Annotation state reset."
          );
        });
      }).open();
    }
  }

  // --------------------------------------------------------------------------
  // Page Discovery & Overlay Mounting
  // --------------------------------------------------------------------------

  private attachObservers(): void {
    this._mutationObserver = new MutationObserver((mutations: MutationRecord[]) => {
      if (this._destroyed) return;
      const relevant =
        !mutations ||
        mutations.some((m) => {
          const t = getEventElement(m.target);
          if (
            t &&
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

  scanAndMountPages(): void {
    if (this._scanning) return;
    this._scanning = true;
    try {
      const pages = this.containerEl.querySelectorAll<HTMLElement>(".page[data-page-number]");
      const activePageNums = new Set<string>();

      pages.forEach((pageEl) => {
        const pageNum = pageEl.getAttribute("data-page-number");
        if (!pageNum) return;
        activePageNums.add(pageNum);

        const existing = this.pageOverlays.get(pageNum);
        if (existing && existing.pageEl === pageEl && pageEl.contains(existing.overlayEl)) {
          return;
        }
        if (existing) {
          existing.resizeObserver.disconnect();
          this.pageOverlays.delete(pageNum);
        }
        this.mountPageOverlay(pageEl, pageNum);
      });

      for (const [pageNum, entry] of this.pageOverlays.entries()) {
        if (!activePageNums.has(pageNum) || !this.containerEl.contains(entry.pageEl)) {
          entry.resizeObserver.disconnect();
          this.pageOverlays.delete(pageNum);
        }
      }
    } finally {
      this._scanning = false;
    }
  }

  private mountPageOverlay(pageEl: HTMLElement, pageNum: string): void {
    const doc = this.getDoc();
    const win = this.getWin();
    const pos = win.getComputedStyle(pageEl).position;
    if (!pos || pos === "static") {
      pageEl.classList.add("pmcq-rel-container");
    }

    const stale = pageEl.querySelectorAll(".pmcq-page-overlay");
    stale.forEach((el) => el.remove());

    const overlayEl = doc.createElement("div");
    overlayEl.className = "pmcq-page-overlay";
    overlayEl.dataset.pmcqPage = String(pageNum);

    const svgEl = doc.createElementNS(SVG_NS, "svg");
    svgEl.classList.add("pmcq-ink-layer");
    overlayEl.appendChild(svgEl);

    overlayEl.addEventListener("pointerdown", (e) =>
      this.handleOverlayPointerDown(e, pageNum, overlayEl)
    );
    overlayEl.addEventListener("pointermove", (e) =>
      this.handleOverlayPointerMove(e, pageNum, overlayEl)
    );
    overlayEl.addEventListener("pointerup", (e) =>
      this.handleOverlayPointerUp(e, pageNum, overlayEl)
    );
    overlayEl.addEventListener("pointercancel", (e) =>
      this.handleOverlayPointerUp(e, pageNum, overlayEl)
    );
    overlayEl.addEventListener("lostpointercapture", (e) =>
      this.handleOverlayLostCapture(e, pageNum)
    );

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
  // Document Data Helpers & Per-Page Grouped Undo/Redo
  // --------------------------------------------------------------------------

  private getPageData(pageNum: string, create = false): PageAnnotations {
    const key = String(pageNum);
    if (!this.doc) {
      return { stamps: [], texts: [], strokes: [] };
    }
    if (!this.doc.pages[key] && create) {
      this.doc.pages[key] = { stamps: [], texts: [], strokes: [] };
    }
    return this.doc.pages[key] ?? { stamps: [], texts: [], strokes: [] };
  }

  private pushPageHistory(pageNum: string, beforeSnapshot?: PageAnnotations | null): void {
    if (!this.doc) return;
    const key = String(pageNum);
    const before = beforeSnapshot !== undefined ? beforeSnapshot : clonePage(this.doc.pages[key]);
    this.undoStack.push({ kind: "page", pages: { [key]: before } });
    if (this.undoStack.length > this.maxHistory) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  private applyHistoryEntry(entry: HistoryEntry): HistoryEntry {
    const inverse: Record<string, PageAnnotations | null> = {};
    if (!this.doc) return { kind: entry.kind, pages: inverse };
    for (const [pageNum, snapshot] of Object.entries(entry.pages)) {
      inverse[pageNum] = clonePage(this.doc.pages[pageNum]);
      if (snapshot === null) {
        delete this.doc.pages[pageNum];
      } else {
        this.doc.pages[pageNum] = deepClone(snapshot);
      }
    }
    return { kind: entry.kind, pages: inverse };
  }

  private flushStyleUndoGroup(): void {
    if (this.styleGroupTimer !== null) {
      this.getWin().clearTimeout(this.styleGroupTimer);
      this.styleGroupTimer = null;
    }
    if (this.styleGroupPage && this.styleGroupBeforePage !== null) {
      const pageKey = this.styleGroupPage;
      const before = this.styleGroupBeforePage;
      this.styleGroupPage = null;
      this.styleGroupTextId = null;
      this.styleGroupBeforePage = null;
      this.pushPageHistory(pageKey, before);
    } else {
      this.styleGroupPage = null;
      this.styleGroupTextId = null;
      this.styleGroupBeforePage = null;
    }
  }

  undo(): void {
    if (!this.doc) return;
    this.flushStyleUndoGroup();
    if (this.undoStack.length === 0) return;
    const entry = this.undoStack.pop();
    if (!entry) return;
    const inverse = this.applyHistoryEntry(entry);
    this.redoStack.push(inverse);
    this.clearSelection();
    for (const pageNum of Object.keys(entry.pages)) {
      this.renderPage(pageNum);
    }
    this.updateStatsBadge();
    this.persist();
  }

  redo(): void {
    if (!this.doc) return;
    this.flushStyleUndoGroup();
    if (this.redoStack.length === 0) return;
    const entry = this.redoStack.pop();
    if (!entry) return;
    const inverse = this.applyHistoryEntry(entry);
    this.undoStack.push(inverse);
    this.clearSelection();
    for (const pageNum of Object.keys(entry.pages)) {
      this.renderPage(pageNum);
    }
    this.updateStatsBadge();
    this.persist();
  }

  private persist(): void {
    if (!this.doc) return;
    this.updateStatsBadge();
    this.plugin.storage.scheduleSave(this.pdfPath, this.doc, (status, error) => {
      if (!this._destroyed) {
        this.updateSaveIndicator(status, error);
      }
    });
  }

  // --------------------------------------------------------------------------
  // Mode & Tool Management
  // --------------------------------------------------------------------------

  setAnnotationMode(enabled: boolean): void {
    this.annotationMode = Boolean(enabled);
    if (!this.annotationMode) {
      this.cancelActiveGesture();
      this.clearSelection();
    }
    this.syncModeVisuals();
  }

  toggleAnnotationMode(): void {
    this.setAnnotationMode(!this.annotationMode);
    new Notice(
      this.annotationMode
        ? "PDF annotation mode: on (hotkeys active)"
        : "PDF annotation mode: off"
    );
  }

  setActiveTool(tool: ToolId, stampShapeId: string | null = null): void {
    this.cancelActiveGesture();
    this.activeTool = tool;
    this.activeStampShapeId = tool === "stamp" ? stampShapeId : null;
    if (tool !== "select" && tool !== "text") {
      this.clearSelection();
    }
    this.syncModeVisuals();
  }

  toggleToolbarCollapsed(): void {
    this.toolbarCollapsed = !this.toolbarCollapsed;
    this.buildToolbar(true);
  }

  private syncModeVisuals(): void {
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

  private syncOverlayClasses(overlayEl: HTMLDivElement): void {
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
  // Cursor Tracking & Routed Keyboard Shortcuts
  // --------------------------------------------------------------------------

  private handleGlobalPointerMove(e: PointerEvent): void {
    const target = getEventElement(e.target);
    const pageEl = target ? target.closest(".page[data-page-number]") : null;
    if (!pageEl || !this.containerEl.contains(pageEl)) {
      this.clearCursor();
      return;
    }
    const rect = pageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    this.cursor.pageNum = pageEl.getAttribute("data-page-number");
    this.cursor.nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    this.cursor.ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    this.cursor.inside = true;
  }

  /**
   * Handles a keyboard event routed exclusively to this session by the plugin.
   */
  handleKeyDown(e: KeyboardEvent): boolean {
    if (this._destroyed || !this.annotationMode) return false;
    if (e.isComposing || e.key === "Process") return false;

    const targetEl = getEventElement(e.target);
    const inThisEditable =
      targetEl &&
      this.containerEl.contains(targetEl) &&
      targetEl.closest(".pmcq-textbox-content");

    if (isEditableTarget(e.target)) {
      if (e.key === "Escape" && inThisEditable && inThisEditable instanceof HTMLElement) {
        e.preventDefault();
        e.stopPropagation();
        inThisEditable.dataset.pmcqEscape = "1";
        inThisEditable.blur();
        this.clearSelection();
        return true;
      }
      return false;
    }

    // Undo / redo (allow autorepeat)
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = (e.key || "").toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        this.undo();
        return true;
      }
      if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        this.redo();
        return true;
      }
      return false;
    }

    // Ignore held-key autorepeat for placement & tool switching
    if (e.repeat) return false;

    if (e.key === "Escape") {
      this.cancelActiveGesture();
      this.clearSelection();
      this.setActiveTool("select");
      return true;
    }

    if ((e.key === "Delete" || e.key === "Backspace") && this.selected) {
      e.preventDefault();
      e.stopPropagation();
      this.deleteSelected();
      return true;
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
        return true;
      }
    }

    // 2. Textbox hotkey — open Excalidraw textbox right at cursor
    if (settings.textboxKey && matchesKeyEvent(e, settings.textboxKey)) {
      e.preventDefault();
      e.stopPropagation();
      const pageNum = this.cursor.pageNum ?? this.getFirstVisiblePageNum();
      if (pageNum) {
        const nx = this.cursor.pageNum ? this.cursor.nx : 0.35;
        const ny = this.cursor.pageNum ? this.cursor.ny : 0.35;
        this.addTextbox(pageNum, nx, ny, true);
      } else {
        new Notice("Move cursor over a PDF page to add a textbox.");
      }
      return true;
    }

    // 3. Tool switching hotkeys
    if (settings.selectKey && matchesKeyEvent(e, settings.selectKey)) {
      e.preventDefault();
      this.setActiveTool("select");
      return true;
    }
    if (settings.penKey && matchesKeyEvent(e, settings.penKey)) {
      e.preventDefault();
      this.setActiveTool("pen");
      return true;
    }
    if (settings.highlighterKey && matchesKeyEvent(e, settings.highlighterKey)) {
      e.preventDefault();
      this.setActiveTool("highlighter");
      return true;
    }
    if (settings.eraserKey && matchesKeyEvent(e, settings.eraserKey)) {
      e.preventDefault();
      this.setActiveTool("eraser");
      return true;
    }
    return false;
  }

  private getFirstVisiblePageNum(): string | null {
    const containerRect = this.containerEl.getBoundingClientRect();
    let best: string | null = null;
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
    return best ?? (this.pageOverlays.size > 0 ? Array.from(this.pageOverlays.keys())[0] : null);
  }

  // --------------------------------------------------------------------------
  // Adding Stamps, Textboxes, and Strokes
  // --------------------------------------------------------------------------

  private guardWritable(): boolean {
    if (this.plugin.storage.isCorrupt(this.pdfPath)) {
      new Notice("Annotations are read-only because the sidecar file could not be validated.");
      return false;
    }
    return true;
  }

  addStamp(pageNum: string, nx: number, ny: number, shape: ShapeDef): StampItem | null {
    if (!this.guardWritable()) return null;
    this.flushStyleUndoGroup();
    this.pushPageHistory(pageNum);
    const page = this.getPageData(pageNum, true);
    const stamp: StampItem = {
      id: generateId("st"),
      shapeId: shape.id,
      x: Math.max(0.01, Math.min(0.99, nx)),
      y: Math.max(0.01, Math.min(0.99, ny)),
      size: shape.size || 28,
      color: shape.color || "#22c55e",
      strokeWidth: shape.strokeWidth ?? 3,
      opacity: shape.opacity ?? 1,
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

  addTextbox(pageNum: string, nx: number, ny: number, autoFocus = true): TextItem | null {
    if (!this.guardWritable()) return null;
    this.flushStyleUndoGroup();
    this.pushPageHistory(pageNum);
    const page = this.getPageData(pageNum, true);
    const def = this.plugin.pluginSettings.defaultTextStyle;
    const boxWidth = def.width ?? 0.28;
    const clampedX = Math.max(0.02, Math.min(0.98 - boxWidth, nx));
    const clampedY = Math.max(0.02, Math.min(0.92, ny));

    const textObj: TextItem = {
      id: generateId("tx"),
      x: clampedX,
      y: clampedY,
      width: boxWidth,
      text: "",
      fontFamily: def.fontFamily || "hand",
      fontSize: def.fontSize || 16,
      color: def.color || "#ef4444",
      backgroundColor: def.backgroundColor || "#fef3c7",
      bgTransparent: Boolean(def.bgTransparent),
      bgOpacity: def.bgOpacity ?? 0.92,
      borderColor: def.borderColor || "#f59e0b",
      borderStyle: def.borderStyle ?? "solid",
      borderWidth: def.borderWidth ?? 1.5,
      borderRadius: def.borderRadius ?? 6,
      textAlign: def.textAlign || "left",
      bold: Boolean(def.bold),
      italic: Boolean(def.italic),
      opacity: def.opacity ?? 1,
      padding: def.padding ?? 8,
    };
    page.texts.push(textObj);
    this.selected = { kind: "text", pageNum: String(pageNum), id: textObj.id };
    this.renderPage(pageNum);
    this.inspector.show(textObj);
    this.persist();

    if (autoFocus) {
      const entry = this.pageOverlays.get(String(pageNum));
      if (entry) {
        const boxEl = entry.overlayEl.querySelector<HTMLDivElement>(
          `[data-pmcq-text-id="${textObj.id}"]`
        );
        if (boxEl) {
          this.enterTextEditMode(boxEl, pageNum, textObj);
        }
      }
    }
    return textObj;
  }

  // --------------------------------------------------------------------------
  // Pointer Interaction on Overlay (Strict pointerId tracking)
  // --------------------------------------------------------------------------

  private handleContainerPointerDown(e: PointerEvent): void {
    if (!this.annotationMode) return;
    const target = getEventElement(e.target);
    if (
      target &&
      (target.closest(".pmcq-toolbar") ||
        target.closest(".pmcq-text-inspector") ||
        target.closest(".pmcq-stamp") ||
        target.closest(".pmcq-textbox"))
    ) {
      return;
    }
    this.clearSelection();
  }

  private getNormalizedCoords(
    e: PointerEvent,
    overlayEl: HTMLDivElement
  ): { nx: number; ny: number; rect: DOMRect } {
    const rect = overlayEl.getBoundingClientRect();
    return {
      nx: Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1))),
      ny: Math.max(0, Math.min(1, (e.clientY - rect.top) / (rect.height || 1))),
      rect,
    };
  }

  private handleOverlayPointerDown(
    e: PointerEvent,
    pageNum: string,
    overlayEl: HTMLDivElement
  ): void {
    if (!this.annotationMode || e.button !== 0) return;
    // Ignore secondary touches so a second finger never interrupts an active stroke
    if (this.drawingState !== null) return;
    if (e.pointerType === "touch" && e.isPrimary === false) return;

    const target = getEventElement(e.target);
    if (target && (target.closest(".pmcq-stamp") || target.closest(".pmcq-textbox"))) return;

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
      if (!this.guardWritable()) return;
      e.preventDefault();
      e.stopPropagation();
      this.flushStyleUndoGroup();
      if (typeof overlayEl.setPointerCapture === "function") {
        try {
          overlayEl.setPointerCapture(e.pointerId);
        } catch {
          // Ignore when pointer capture is unavailable for synthetic events.
        }
      }
      this.pushPageHistory(pageNum);
      const isHighlighter = this.activeTool === "highlighter";
      const stroke: StrokeItem = {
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
      const activePathEl = this.appendStrokeElement(pageNum, stroke);
      this.drawingState = {
        mode: "draw",
        pageNum,
        stroke,
        activePathEl,
        pointerId: e.pointerId,
      };
      return;
    }

    if (this.activeTool === "eraser") {
      if (!this.guardWritable()) return;
      e.preventDefault();
      e.stopPropagation();
      this.flushStyleUndoGroup();
      if (typeof overlayEl.setPointerCapture === "function") {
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

  private handleOverlayPointerMove(
    e: PointerEvent,
    pageNum: string,
    overlayEl: HTMLDivElement
  ): void {
    if (
      !this.drawingState ||
      this.drawingState.pageNum !== pageNum ||
      this.drawingState.pointerId !== e.pointerId
    ) {
      return;
    }
    const { nx, ny, rect } = this.getNormalizedCoords(e, overlayEl);

    if (this.drawingState.mode === "draw") {
      const pts = this.drawingState.stroke.points;
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(nx - prev[0], ny - prev[1]) > 0.002) {
        pts.push([nx, ny]);
        // Fast incremental update: mutate only the active stroke <path> element
        if (this.drawingState.activePathEl) {
          const w = rect.width || 800;
          const h = rect.height || 1000;
          this.drawingState.activePathEl.setAttribute("d", buildSmoothPath(pts, w, h));
        } else {
          this.renderInkLayer(pageNum);
        }
      }
    } else if (this.drawingState.mode === "erase") {
      this.eraseAtPoint(pageNum, nx, ny);
    }
  }

  private handleOverlayPointerUp(
    e: PointerEvent,
    pageNum: string,
    overlayEl: HTMLDivElement
  ): void {
    if (
      !this.drawingState ||
      this.drawingState.pageNum !== pageNum ||
      this.drawingState.pointerId !== e.pointerId
    ) {
      return;
    }
    if (typeof overlayEl.releasePointerCapture === "function") {
      try {
        overlayEl.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore when pointer capture was already released.
      }
    }
    const wasDraw = this.drawingState.mode === "draw";
    const erasedAny = this.drawingState.mode === "erase" && this.drawingState.erasedAny;
    this.drawingState = null;

    if (wasDraw || erasedAny) {
      this.persist();
    }
  }

  private handleOverlayLostCapture(e: PointerEvent, pageNum: string): void {
    if (
      !this.drawingState ||
      this.drawingState.pageNum !== pageNum ||
      this.drawingState.pointerId !== e.pointerId
    ) {
      return;
    }
    const wasDraw = this.drawingState.mode === "draw";
    const erasedAny = this.drawingState.mode === "erase" && this.drawingState.erasedAny;
    this.drawingState = null;
    if (wasDraw || erasedAny) {
      this.persist();
    }
  }

  private eraseAtPoint(pageNum: string, nx: number, ny: number): void {
    if (!this.drawingState || this.drawingState.mode !== "erase") return;
    const page = this.getPageData(pageNum, false);
    let changed = false;

    const beforeStrokes = page.strokes.length;
    const remainingStrokes = page.strokes.filter((s) => !hitTestStroke(s, nx, ny, 0.018));
    if (remainingStrokes.length !== beforeStrokes) {
      if (!this.drawingState.erasedAny) this.pushPageHistory(pageNum);
      page.strokes = remainingStrokes;
      changed = true;
    }

    const beforeStamps = page.stamps.length;
    const remainingStamps = page.stamps.filter(
      (st) => Math.hypot(st.x - nx, st.y - ny) > 0.025
    );
    if (remainingStamps.length !== beforeStamps) {
      if (!this.drawingState.erasedAny && !changed) this.pushPageHistory(pageNum);
      page.stamps = remainingStamps;
      changed = true;
    }

    if (changed) {
      this.drawingState.erasedAny = true;
      this.renderPage(pageNum);
    }
  }

  // --------------------------------------------------------------------------
  // Rendering Page Overlays (Preserves Active Editing Textbox!)
  // --------------------------------------------------------------------------

  renderAllPages(): void {
    for (const [pageNum] of this.pageOverlays.entries()) {
      this.renderPage(pageNum);
    }
    this.updateStatsBadge();
  }

  renderPage(pageNum: string, justPlacedStampId: string | null = null): void {
    const entry = this.pageOverlays.get(String(pageNum));
    if (!entry) return;
    const { pageEl, overlayEl } = entry;
    const rect = pageEl.getBoundingClientRect();
    const pageWidth = rect.width || 800;
    const scale = pageWidth / 800;

    // Remove stamps & non-editing textboxes; preserve any currently focused editing textbox!
    const preservedBoxes = new Map<string, HTMLDivElement>();
    overlayEl.querySelectorAll(".pmcq-stamp").forEach((el) => el.remove());
    overlayEl.querySelectorAll<HTMLDivElement>(".pmcq-textbox").forEach((el) => {
      const id = el.dataset.pmcqTextId;
      if (id && el.classList.contains("pmcq-editing")) {
        preservedBoxes.set(id, el);
      } else {
        el.remove();
      }
    });

    this.renderInkLayer(pageNum);

    const page = this.getPageData(pageNum, false);

    for (const stamp of page.stamps || []) {
      const el = this.createStampElement(pageNum, stamp, scale, stamp.id === justPlacedStampId);
      overlayEl.appendChild(el);
    }

    const activeTextIds = new Set<string>();
    for (const textObj of page.texts || []) {
      activeTextIds.add(textObj.id);
      const preserved = preservedBoxes.get(textObj.id);
      if (preserved) {
        this.applyTextboxStyles(preserved, textObj, scale);
        preserved.classList.toggle(
          "pmcq-selected",
          Boolean(this.selected && this.selected.kind === "text" && this.selected.id === textObj.id)
        );
      } else {
        const el = this.createTextboxElement(pageNum, textObj, scale);
        overlayEl.appendChild(el);
      }
    }

    // Remove preserved box only if its underlying data was deleted (e.g., undo/reload)
    for (const [id, el] of preservedBoxes.entries()) {
      if (!activeTextIds.has(id)) {
        el.remove();
      }
    }
  }

  private appendStrokeElement(pageNum: string, stroke: StrokeItem): SVGPathElement | null {
    const entry = this.pageOverlays.get(String(pageNum));
    if (!entry) return null;
    const { pageEl, svgEl } = entry;
    const rect = pageEl.getBoundingClientRect();
    const w = rect.width || 800;
    const h = rect.height || 1000;
    const scale = w / 800;

    svgEl.setAttribute("viewBox", `0 0 ${w} ${h}`);
    const pathEl = this.getDoc().createElementNS(SVG_NS, "path");
    pathEl.classList.add("pmcq-stroke");
    if (stroke.tool === "highlighter") {
      pathEl.classList.add("pmcq-highlighter");
    }
    pathEl.setAttribute("d", buildSmoothPath(stroke.points, w, h));
    pathEl.setAttribute("stroke", stroke.color || "#3b82f6");
    pathEl.setAttribute("stroke-width", String((stroke.width || 2.5) * scale));
    pathEl.setAttribute("stroke-opacity", String(stroke.opacity ?? 1));
    svgEl.appendChild(pathEl);
    return pathEl;
  }

  renderInkLayer(pageNum: string): void {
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
    const doc = this.getDoc();

    for (const stroke of page.strokes || []) {
      const pathEl = doc.createElementNS(SVG_NS, "path");
      pathEl.classList.add("pmcq-stroke");
      if (stroke.tool === "highlighter") {
        pathEl.classList.add("pmcq-highlighter");
      }
      pathEl.setAttribute("d", buildSmoothPath(stroke.points, w, h));
      pathEl.setAttribute("stroke", stroke.color || "#3b82f6");
      pathEl.setAttribute("stroke-width", String((stroke.width || 2.5) * scale));
      pathEl.setAttribute("stroke-opacity", String(stroke.opacity ?? 1));
      svgEl.appendChild(pathEl);

      if (
        this.drawingState &&
        this.drawingState.mode === "draw" &&
        this.drawingState.pageNum === pageNum &&
        this.drawingState.stroke.id === stroke.id
      ) {
        this.drawingState.activePathEl = pathEl;
      }
    }
  }

  private createStampElement(
    pageNum: string,
    stamp: StampItem,
    scale: number,
    justPlaced = false
  ): HTMLDivElement {
    const el = this.getDoc().createElement("div");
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
    const shapeDef = configuredShape ?? stamp.shapeSnapshot ?? { type: "svg-path" };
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
        if (!this.guardWritable()) return;
        this.flushStyleUndoGroup();
        this.pushPageHistory(pageNum);
        const page = this.getPageData(pageNum, false);
        page.stamps = page.stamps.filter((s) => s.id !== stamp.id);
        this.renderPage(pageNum);
        this.persist();
        return;
      }

      this.selectItem("stamp", pageNum, stamp.id);
      this.startDragItem(e, pageNum, stamp, el, "stamp");
    });

    return el;
  }

  private createTextboxElement(
    pageNum: string,
    textObj: TextItem,
    scale: number
  ): HTMLDivElement {
    const doc = this.getDoc();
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
      this.startDragItem(e, pageNum, textObj, box, "text");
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
        if (!this.guardWritable()) return;
        this.flushStyleUndoGroup();
        this.pushPageHistory(pageNum);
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
      this.startDragItem(e, pageNum, textObj, box, "text");
    });

    box.addEventListener("dblclick", (e) => {
      if (!this.annotationMode) return;
      e.stopPropagation();
      this.selectItem("text", pageNum, textObj.id, textObj);
      this.enterTextEditMode(box, pageNum, textObj);
    });

    content.addEventListener("input", () => {
      if (!this.guardWritable()) return;
      textObj.text = content.innerText;
      this.persist();
    });

    content.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        content.dataset.pmcqEscape = "1";
        content.blur();
      }
    });

    content.addEventListener("blur", (e) => {
      box.classList.remove("pmcq-editing");
      content.contentEditable = "false";
      const rawText = content.innerText || "";
      const isEmpty = rawText.trim().length === 0;
      const escaped = content.dataset.pmcqEscape === "1";
      delete content.dataset.pmcqEscape;

      const hadEditSnapshot =
        this.editingTextPage === String(pageNum) &&
        this.editingTextId === textObj.id &&
        this.editingBeforePage !== null;
      const beforeSnapshot = hadEditSnapshot ? this.editingBeforePage : null;
      const beforeText =
        beforeSnapshot?.texts.find((t) => t.id === textObj.id)?.text ?? null;
      if (hadEditSnapshot) {
        this.editingTextPage = null;
        this.editingTextId = null;
        this.editingBeforePage = null;
      }

      // Keep empty textbox alive only if user clicked into the Text Style Inspector (not Escape)
      const related = getEventElement(e.relatedTarget);
      const movedToInspector =
        !escaped && Boolean(related && related.closest(".pmcq-text-inspector"));

      if (isEmpty && !movedToInspector) {
        const page = this.getPageData(pageNum, false);
        page.texts = page.texts.filter((t) => t.id !== textObj.id);
        if (this.selected && this.selected.kind === "text" && this.selected.id === textObj.id) {
          this.clearSelection();
        }
        this.renderPage(pageNum);
        this.persist();
        return;
      }

      textObj.text = rawText;
      // Commit ONE grouped undo entry for the whole text-editing session when text changed
      if (hadEditSnapshot && beforeText !== null && beforeText !== rawText) {
        this.pushPageHistory(pageNum, beforeSnapshot);
      }

      if (escaped && this.selected && this.selected.kind === "text" && this.selected.id === textObj.id) {
        this.clearSelection();
      }
      this.persist();
    });

    return box;
  }

  private applyTextboxStyles(box: HTMLDivElement, textObj: TextItem, scale = 1): void {
    box.style.left = `${textObj.x * 100}%`;
    box.style.top = `${textObj.y * 100}%`;
    box.style.width = `${(textObj.width || 0.28) * 100}%`;
    box.style.padding = `${Math.max(4, (textObj.padding || 8) * scale)}px`;
    box.style.borderRadius = `${(textObj.borderRadius || 6) * scale}px`;
    box.style.opacity = String(textObj.opacity ?? 1);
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
        textObj.bgOpacity ?? 0.92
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

  private enterTextEditMode(boxEl: HTMLDivElement, pageNum: string, textObj: TextItem): void {
    const content = boxEl.querySelector<HTMLDivElement>(".pmcq-textbox-content");
    if (!content) return;
    this.flushStyleUndoGroup();
    if (this.editingTextId !== textObj.id) {
      this.editingTextPage = String(pageNum);
      this.editingTextId = textObj.id;
      this.editingBeforePage = clonePage(this.getPageData(pageNum, false));
    }

    boxEl.classList.add("pmcq-editing");
    content.contentEditable = "true";
    content.focus();

    try {
      const doc = this.getDoc();
      const win = this.getWin();
      const range = doc.createRange();
      range.selectNodeContents(content);
      range.collapse(false);
      const sel = win.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch {
      // Ignore selection API errors when element is detached or unfocused.
    }
  }

  // --------------------------------------------------------------------------
  // Selection, Dragging, Resizing, and Grouped Auto-Remembered Text Style
  // --------------------------------------------------------------------------

  selectItem(
    kind: "stamp" | "text",
    pageNum: string,
    id: string,
    textObj: TextItem | null = null
  ): void {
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
      const obj = textObj ?? page.texts.find((t) => t.id === id) ?? null;
      if (obj) this.inspector.show(obj);
    } else {
      this.inspector.hide();
    }
  }

  clearSelection(): void {
    this.flushStyleUndoGroup();
    this.selected = null;
    this.containerEl.querySelectorAll(".pmcq-selected").forEach((el) => {
      el.classList.remove("pmcq-selected");
    });
    this.inspector.hide();
  }

  deleteSelected(): void {
    if (!this.selected || !this.guardWritable()) return;
    this.flushStyleUndoGroup();
    const { kind, pageNum, id } = this.selected;
    const page = this.getPageData(pageNum, false);
    this.pushPageHistory(pageNum);
    if (kind === "stamp") {
      page.stamps = page.stamps.filter((s) => s.id !== id);
    } else {
      page.texts = page.texts.filter((t) => t.id !== id);
    }
    this.clearSelection();
    this.renderPage(pageNum);
    this.persist();
  }

  handleSelectedTextStyleChange(patch: Partial<TextStyle>): void {
    if (!this.selected || this.selected.kind !== "text") return;
    if (!this.guardWritable()) return;
    const { pageNum, id } = this.selected;
    const page = this.getPageData(pageNum, false);
    const textObj = page.texts.find((t) => t.id === id);
    if (!textObj) return;

    // Group rapid consecutive formatting changes (e.g., sliders) into one undo entry
    if (this.styleGroupPage !== pageNum || this.styleGroupTextId !== id) {
      this.flushStyleUndoGroup();
      this.styleGroupPage = pageNum;
      this.styleGroupTextId = id;
      this.styleGroupBeforePage = clonePage(page);
    }
    const win = this.getWin();
    if (this.styleGroupTimer !== null) {
      win.clearTimeout(this.styleGroupTimer);
    }
    this.styleGroupTimer = win.setTimeout(() => {
      this.flushStyleUndoGroup();
    }, STYLE_UNDO_GROUP_MS);

    Object.assign(textObj, patch);
    void this.saveTextStyleAsDefault(textObj, false);

    const entry = this.pageOverlays.get(String(pageNum));
    if (entry) {
      const box = entry.overlayEl.querySelector<HTMLDivElement>(`[data-pmcq-text-id="${id}"]`);
      const scale = (entry.pageEl.getBoundingClientRect().width || 800) / 800;
      if (box) this.applyTextboxStyles(box, textObj, scale);
    }
    this.persist();
  }

  async saveTextStyleAsDefault(styleObj: Partial<TextStyle>, showNotice = false): Promise<void> {
    copyTextStyleFields(styleObj, this.plugin.pluginSettings.defaultTextStyle);
    await this.plugin.saveSettings();
    if (showNotice) {
      new Notice("Saved current text style as default!");
    }
  }

  private startDragItem(
    e: PointerEvent,
    pageNum: string,
    item: { x: number; y: number; width?: number },
    el: HTMLDivElement,
    kind: "stamp" | "text"
  ): void {
    if (e.button !== 0 || !this.guardWritable()) return;
    if (e.pointerType === "touch" && e.isPrimary === false) return;
    this.cancelActiveGesture();

    const entry = this.pageOverlays.get(String(pageNum));
    if (!entry) return;
    const rect = entry.pageEl.getBoundingClientRect();
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = item.x;
    const origY = item.y;
    const beforeSnapshot = clonePage(this.getPageData(pageNum, false));
    let moved = false;
    const win = this.getWin();

    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 3) {
        moved = true;
      }
      if (!moved) return;
      const maxX = kind === "text" ? Math.max(0.01, 0.99 - (item.width ?? 0.28)) : 0.99;
      const maxY = kind === "text" ? 0.95 : 0.99;
      item.x = Math.max(0.01, Math.min(maxX, origX + dx / (rect.width || 1)));
      item.y = Math.max(0.01, Math.min(maxY, origY + dy / (rect.height || 1)));
      el.style.left = `${item.x * 100}%`;
      el.style.top = `${item.y * 100}%`;
    };

    const cleanup = (): void => {
      win.removeEventListener("pointermove", onMove);
      win.removeEventListener("pointerup", onUp);
      win.removeEventListener("pointercancel", onUp);
      if (this.cleanupActiveGesture === cleanup) {
        this.cleanupActiveGesture = null;
      }
    };

    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (moved) {
        this.flushStyleUndoGroup();
        this.pushPageHistory(pageNum, beforeSnapshot);
        this.persist();
      }
    };

    this.cleanupActiveGesture = cleanup;
    win.addEventListener("pointermove", onMove);
    win.addEventListener("pointerup", onUp);
    win.addEventListener("pointercancel", onUp);
  }

  private startResizeTextbox(
    e: PointerEvent,
    pageNum: string,
    textObj: TextItem,
    box: HTMLDivElement
  ): void {
    if (e.button !== 0 || !this.guardWritable()) return;
    if (e.pointerType === "touch" && e.isPrimary === false) return;
    this.cancelActiveGesture();

    const entry = this.pageOverlays.get(String(pageNum));
    if (!entry) return;
    const rect = entry.pageEl.getBoundingClientRect();
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const origWidth = textObj.width || 0.28;
    const beforeSnapshot = clonePage(this.getPageData(pageNum, false));
    let resized = false;
    const win = this.getWin();

    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      if (!resized && Math.abs(dx) > 2) {
        resized = true;
      }
      if (!resized) return;
      const maxWidth = Math.max(0.1, 0.99 - textObj.x);
      textObj.width = Math.max(0.1, Math.min(maxWidth, origWidth + dx / (rect.width || 1)));
      box.style.width = `${textObj.width * 100}%`;
    };

    const cleanup = (): void => {
      win.removeEventListener("pointermove", onMove);
      win.removeEventListener("pointerup", onUp);
      win.removeEventListener("pointercancel", onUp);
      if (this.cleanupActiveGesture === cleanup) {
        this.cleanupActiveGesture = null;
      }
    };

    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (resized) {
        this.flushStyleUndoGroup();
        this.pushPageHistory(pageNum, beforeSnapshot);
        void this.saveTextStyleAsDefault({ width: textObj.width }, false);
        this.persist();
      }
    };

    this.cleanupActiveGesture = cleanup;
    win.addEventListener("pointermove", onMove);
    win.addEventListener("pointerup", onUp);
    win.addEventListener("pointercancel", onUp);
  }

  // --------------------------------------------------------------------------
  // Compact Icon-Only Floating Toolbar + Collapsible Mode-Colored Pill
  // --------------------------------------------------------------------------

  private getCollapsedModeVisuals(): CollapsedVisuals {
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

    const modeMap: Record<string, { bg: string; iconName: string; key: string; label: string }> = {
      select: { bg: MODE_COLORS.select, iconName: "select", key: s.selectKey, label: "Select" },
      pen: { bg: MODE_COLORS.pen, iconName: "pen", key: s.penKey, label: "Pen" },
      highlighter: {
        bg: MODE_COLORS.highlighter,
        iconName: "highlighter",
        key: s.highlighterKey,
        label: "Highlighter",
      },
      eraser: { bg: MODE_COLORS.eraser, iconName: "eraser", key: s.eraserKey, label: "Eraser" },
      text: { bg: MODE_COLORS.text, iconName: "text", key: s.textboxKey, label: "Text" },
    };
    const m = modeMap[this.activeTool] ?? modeMap.select;
    return {
      bg: m.bg,
      iconName: m.iconName,
      badge: m.key || "",
      title: `PDF annotator: on — ${m.label} (${(m.key || "").toUpperCase()}) · Click to expand`,
      shape: null,
    };
  }

  private updateCollapsedPillVisuals(): void {
    if (!this.toolbarEl || !this.toolbarCollapsed) return;
    const doc = this.getDoc();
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
      const iconWrap = doc.createElement("span");
      iconWrap.className = "pmcq-icon-wrap-18";
      renderShapeInto(iconWrap, vis.shape, { color: "#ffffff", pixelSize: 18 });
      inner.appendChild(iconWrap);
    } else if (vis.iconName) {
      inner.appendChild(createToolIconSvg(vis.iconName, doc));
    }

    if (vis.badge) {
      const badge = doc.createElement("span");
      badge.className = "pmcq-collapsed-badge";
      badge.textContent = vis.badge;
      inner.appendChild(badge);
    }
  }

  buildToolbar(animate = false): void {
    const doc = this.getDoc();
    const win = this.getWin();
    if (this.toolbarEl && this.toolbarEl.parentElement) {
      this.toolbarEl.parentElement.removeChild(this.toolbarEl);
    }

    const bar = doc.createElement("div");
    bar.className = "pmcq-toolbar";
    bar.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.toolbarEl = bar;

    if (this.toolbarCollapsed) {
      bar.classList.add("pmcq-collapsed");
      const targetPos = this.collapsedPos ?? this.toolbarPos;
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

    const expandPos = this.collapsedPos ?? this.toolbarPos;
    if (expandPos) {
      bar.classList.add("pmcq-dragged");
      bar.style.left = `${expandPos.left}px`;
      bar.style.top = `${expandPos.top}px`;
    }

    const grip = doc.createElement("span");
    grip.className = "pmcq-toolbar-drag";
    grip.textContent = "⋮⋮";
    grip.title = "Drag toolbar";
    this.makeToolbarDraggable(bar, grip);
    bar.appendChild(grip);

    const collapseBtn = doc.createElement("button");
    collapseBtn.className = "pmcq-btn";
    collapseBtn.dataset.pmcqRole = "collapse";
    collapseBtn.title = "Collapse toolbar to floating icon";
    collapseBtn.appendChild(createToolIconSvg("collapse", doc));
    collapseBtn.onclick = () => this.toggleToolbarCollapsed();
    bar.appendChild(collapseBtn);

    const toggleBtn = doc.createElement("button");
    toggleBtn.className = "pmcq-btn pmcq-toggle-btn";
    toggleBtn.dataset.pmcqRole = "toggle";
    toggleBtn.appendChild(createToolIconSvg("power", doc));
    toggleBtn.onclick = () => this.toggleAnnotationMode();
    bar.appendChild(toggleBtn);

    bar.appendChild(this.createSep());

    const s = this.plugin.pluginSettings;
    const tools: Array<{ id: ToolId; label: string; iconName: string; key: string }> = [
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
      btn.appendChild(createToolIconSvg(t.iconName, doc));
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

    const penControls = doc.createElement("span");
    penControls.className = "pmcq-pen-controls";
    const penColor = doc.createElement("input");
    penColor.type = "color";
    penColor.className = "pmcq-color-input";
    penColor.value = s.penColor || "#3b82f6";
    penColor.title = "Pen color";
    penColor.oninput = () => {
      this.plugin.pluginSettings.penColor = penColor.value;
      void this.plugin.saveSettings();
    };
    const penWidth = doc.createElement("input");
    penWidth.type = "range";
    penWidth.className = "pmcq-width-slider";
    penWidth.min = "1";
    penWidth.max = "10";
    penWidth.step = "0.5";
    penWidth.value = String(s.penWidth || 2.5);
    penWidth.title = "Pen width";
    penWidth.oninput = () => {
      this.plugin.pluginSettings.penWidth = Number(penWidth.value);
      void this.plugin.saveSettings();
    };
    penControls.appendChild(penColor);
    penControls.appendChild(penWidth);
    bar.appendChild(penControls);

    bar.appendChild(this.createSep());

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

    const undoBtn = doc.createElement("button");
    undoBtn.className = "pmcq-btn";
    undoBtn.appendChild(createToolIconSvg("undo", doc));
    undoBtn.title = "Undo (Ctrl+Z)";
    undoBtn.onclick = () => this.undo();
    bar.appendChild(undoBtn);

    const redoBtn = doc.createElement("button");
    redoBtn.className = "pmcq-btn";
    redoBtn.appendChild(createToolIconSvg("redo", doc));
    redoBtn.title = "Redo (Ctrl+Y)";
    redoBtn.onclick = () => this.redo();
    bar.appendChild(redoBtn);

    const exportBtn = doc.createElement("button");
    exportBtn.className = "pmcq-btn";
    exportBtn.appendChild(createToolIconSvg("exportMd", doc));
    exportBtn.title = "Export mistake notes to Markdown";
    exportBtn.onclick = () => {
      void this.exportMistakeNotes();
    };
    bar.appendChild(exportBtn);

    if (s.showStatsBadge) {
      this.statsEl = doc.createElement("span");
      this.statsEl.className = "pmcq-stats-compact";
      bar.appendChild(this.statsEl);
      this.updateStatsBadge();
    }

    this.saveDotEl = doc.createElement("span");
    this.saveDotEl.className = "pmcq-save-dot";
    this.saveDotEl.addEventListener("click", (e) => {
      e.stopPropagation();
      this.handleSaveDotClick();
    });
    bar.appendChild(this.saveDotEl);
    this.updateSaveIndicator(
      this.plugin.storage.getStatus(this.pdfPath),
      this.plugin.storage.getLastError(this.pdfPath)
    );

    this.containerEl.appendChild(bar);
    this.refreshToolbarState();
    this.clampToolbarToContainer();
    if (animate) {
      this.applyToolbarAnimationOrigin(bar);
      bar.classList.add("pmcq-anim-expand");
    }
    if (typeof win.requestAnimationFrame === "function") {
      win.requestAnimationFrame(() => this.clampToolbarToContainer());
    }
  }

  private applyToolbarAnimationOrigin(bar: HTMLDivElement): void {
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

  private clampToolbarToContainer(): void {
    if (!this.toolbarEl || !this.toolbarEl.classList.contains("pmcq-dragged")) return;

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

  private createSep(): HTMLSpanElement {
    const sep = this.getDoc().createElement("span");
    sep.className = "pmcq-toolbar-sep";
    return sep;
  }

  private refreshToolbarState(): void {
    if (!this.toolbarEl || this.toolbarCollapsed) return;
    const toggleBtn = this.toolbarEl.querySelector<HTMLButtonElement>('[data-pmcq-role="toggle"]');
    if (toggleBtn) {
      toggleBtn.title = this.annotationMode
        ? "Annotation mode: on (click to turn off)"
        : "Annotation mode: off (click to turn on)";
      toggleBtn.classList.toggle("pmcq-on", this.annotationMode);
    }

    this.toolbarEl.querySelectorAll<HTMLButtonElement>("[data-pmcq-tool]").forEach((btn) => {
      btn.classList.toggle(
        "pmcq-btn-active",
        this.annotationMode && btn.dataset.pmcqTool === this.activeTool
      );
    });

    this.toolbarEl.querySelectorAll<HTMLButtonElement>("[data-pmcq-shape-btn]").forEach((btn) => {
      btn.classList.toggle(
        "pmcq-btn-active",
        this.annotationMode &&
          this.activeTool === "stamp" &&
          btn.dataset.pmcqShapeBtn === this.activeStampShapeId
      );
    });
  }

  private updateStatsBadge(): void {
    if (!this.statsEl || !this.doc) return;
    let ticks = 0;
    let crosses = 0;
    let notes = 0;
    for (const page of Object.values(this.doc.pages)) {
      for (const st of page.stamps || []) {
        if (st.shapeId === "tick") ticks++;
        else if (st.shapeId === "cross") crosses++;
      }
      notes += (page.texts || []).filter((t) => (t.text || "").trim().length > 0).length;
    }
    this.statsEl.textContent = `✓${ticks} ✗${crosses} ✎${notes}`;
    this.statsEl.title = `Ticks: ${ticks} · Crosses: ${crosses} · Mistake notes: ${notes}`;
  }

  private makeToolbarDraggable(bar: HTMLDivElement, grip: HTMLSpanElement): void {
    grip.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.cancelActiveGesture();

      const parentRect = this.containerEl.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      const pointerId = e.pointerId;
      const offsetX = e.clientX - barRect.left;
      const offsetY = e.clientY - barRect.top;
      const win = this.getWin();

      bar.classList.add("pmcq-dragged");
      bar.style.left = `${barRect.left - parentRect.left}px`;
      bar.style.top = `${barRect.top - parentRect.top}px`;

      const onMove = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
        const left = Math.max(
          8,
          Math.min(parentRect.width - barRect.width - 8, ev.clientX - parentRect.left - offsetX)
        );
        const top = Math.max(
          8,
          Math.min(parentRect.height - barRect.height - 8, ev.clientY - parentRect.top - offsetY)
        );
        bar.style.left = `${left}px`;
        bar.style.top = `${top}px`;
        this.toolbarPos = { left, top };
        this.collapsedPos = null;
      };
      const cleanup = (): void => {
        win.removeEventListener("pointermove", onMove);
        win.removeEventListener("pointerup", onUp);
        win.removeEventListener("pointercancel", onUp);
        if (this.cleanupActiveGesture === cleanup) {
          this.cleanupActiveGesture = null;
        }
      };
      const onUp = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
      };
      this.cleanupActiveGesture = cleanup;
      win.addEventListener("pointermove", onMove);
      win.addEventListener("pointerup", onUp);
      win.addEventListener("pointercancel", onUp);
    });
  }

  private makeCollapsedPillInteractive(bar: HTMLDivElement): void {
    bar.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.cancelActiveGesture();

      const parentRect = this.containerEl.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const offsetX = e.clientX - barRect.left;
      const offsetY = e.clientY - barRect.top;
      let dragged = false;
      const win = this.getWin();

      const onMove = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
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

      const cleanup = (): void => {
        win.removeEventListener("pointermove", onMove);
        win.removeEventListener("pointerup", onUp);
        win.removeEventListener("pointercancel", onUp);
        if (this.cleanupActiveGesture === cleanup) {
          this.cleanupActiveGesture = null;
        }
      };

      const onUp = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
        if (!dragged && ev.type === "pointerup") {
          this.toggleToolbarCollapsed();
        }
      };

      this.cleanupActiveGesture = cleanup;
      win.addEventListener("pointermove", onMove);
      win.addEventListener("pointerup", onUp);
      win.addEventListener("pointercancel", onUp);
    });
  }

  /**
   * Non-destructive Markdown review export using managed markers.
   * Preserves handwritten notes in existing files or prompts before modifying unmarked files.
   */
  async exportMistakeNotes(conflictChoiceOverride?: ExportConflictChoice): Promise<void> {
    if (!this.doc) return;
    const body = this.plugin.storage.buildMistakeNotesMarkdown(
      this.pdfPath,
      this.doc,
      this.plugin.pluginSettings.shapes
    );
    const baseName = this.pdfPath.replace(/\.pdf$/i, "");
    const targetPath = normalizePath(`${baseName} - MCQ Review Notes.md`);

    try {
      const existing = this.plugin.app.vault.getAbstractFileByPath(targetPath);
      if (existing instanceof TFile) {
        const existingContent = await this.plugin.app.vault.read(existing);
        if (hasExportMarkers(existingContent)) {
          const updated = replaceMarkedExportSection(existingContent, body);
          await this.plugin.app.vault.modify(existing, updated);
          new Notice(`Updated MCQ review notes in: ${targetPath}`);
          return;
        }

        const choice =
          conflictChoiceOverride ??
          (await new Promise<ExportConflictChoice>((resolve) => {
            new ExportConflictModal(this.plugin.app, targetPath, resolve).open();
          }));

        if (choice === "cancel") return;
        if (choice === "append") {
          const updated = replaceMarkedExportSection(existingContent, body);
          await this.plugin.app.vault.modify(existing, updated);
          new Notice(`Appended MCQ review section to: ${targetPath}`);
          return;
        }
        if (choice === "new-copy") {
          const copyPath = this.plugin.storage.getNextAvailableExportPath(targetPath);
          const content = replaceMarkedExportSection("", body);
          await this.plugin.app.vault.create(copyPath, content);
          new Notice(`Exported MCQ review notes to: ${copyPath}`);
          return;
        }
        // choice === "replace" (explicitly confirmed by user)
        const content = replaceMarkedExportSection("", body);
        await this.plugin.app.vault.modify(existing, content);
        new Notice(`Replaced MCQ review notes in: ${targetPath}`);
        return;
      }

      const content = replaceMarkedExportSection("", body);
      await this.plugin.app.vault.create(targetPath, content);
      new Notice(`Exported MCQ review notes to: ${targetPath}`);
    } catch (err) {
      console.error("[PDF MCQ Annotator] Export failed:", err);
      new Notice("Failed to export mistake notes. See console for details.");
    }
  }
}
