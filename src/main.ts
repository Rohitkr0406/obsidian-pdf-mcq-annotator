// ============================================================================
// PDF MCQ Annotator — Main Obsidian Plugin Entry Point
// Centralized keyboard routing (main + pop-out windows), safe rename handling,
// lifecycle flush via workspace.on("quit"), and non-destructive icon migration.
// ============================================================================

import { FileView, Notice, Plugin, TFile, WorkspaceLeaf, normalizePath } from "obsidian";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHAPES,
  DEFAULT_TEXT_STYLE,
  deepClone,
} from "./constants";
import { PdfAnnotationSession } from "./pdfSession";
import { PdfMcqSettingTab } from "./settings";
import { AnnotationStorage } from "./storage";
import type { PluginSettings, ShapeDef, TextStyle } from "./types";

/**
 * Only known unchanged legacy defaults may be auto-upgraded to calligraphic SVGs.
 * Customized shapes are strictly preserved.
 */
const LEGACY_BUILTIN_PATHS: Partial<Record<string, string[]>> = {
  tick: ["M4 13.5 L9.5 19 L20 6"],
};

function isUnchangedLegacyShape(sh: ShapeDef): boolean {
  const knownPaths = LEGACY_BUILTIN_PATHS[sh.id];
  if (!knownPaths) return false;
  if (sh.type !== "svg-path") return false;
  if (sh.symbol && sh.symbol.trim() !== "") return false;
  if (sh.svgCode && sh.svgCode.trim() !== "") return false;
  if (sh.fill && sh.fill !== "none") return false;
  const trimmedPath = (sh.path ?? "").trim();
  return knownPaths.includes(trimmedPath);
}

function isPartialSettings(value: unknown): value is Partial<PluginSettings> {
  return typeof value === "object" && value !== null;
}

function isPartialTextStyle(value: unknown): value is Partial<TextStyle> {
  return typeof value === "object" && value !== null;
}

export default class PDFMcqAnnotatorPlugin extends Plugin {
  public pluginSettings: PluginSettings = deepClone(DEFAULT_SETTINGS);
  public storage!: AnnotationStorage;
  private sessions = new Map<WorkspaceLeaf, PdfAnnotationSession>();
  private keydownListeners = new Map<Window, (e: KeyboardEvent) => void>();
  private readonly _onVisibilityChange = (): void => {
    const doc = activeDocument;
    if (doc.visibilityState === "hidden") {
      void this.storage.flushAll();
    } else {
      const session = this.getActiveSession();
      if (session) {
        void this.storage.checkForExternalChange(session.pdfPath);
      }
    }
  };
  private readonly _onPageHide = (): void => {
    void this.storage.flushAll();
  };

  async onload(): Promise<void> {
    await this.loadSettings();

    this.storage = new AnnotationStorage(this.app, () => this.pluginSettings);
    this.sessions = new Map<WorkspaceLeaf, PdfAnnotationSession>();

    this.addSettingTab(new PdfMcqSettingTab(this.app, this));

    this.addRibbonIcon("check-square", "Toggle PDF MCQ annotation mode", () => {
      const session = this.getActiveSession();
      if (session) {
        session.toggleAnnotationMode();
      } else {
        new Notice("Open a PDF file first to toggle PDF MCQ annotation mode.");
      }
    });

    this.addCommand({
      id: "toggle-pdf-annotation-mode",
      name: "Toggle PDF annotation mode",
      callback: () => {
        const session = this.getActiveSession();
        if (session) session.toggleAnnotationMode();
        else new Notice("No active PDF view found.");
      },
    });

    this.addCommand({
      id: "export-pdf-mistake-notes",
      name: "Export PDF MCQ mistake notes to Markdown",
      callback: () => {
        const session = this.getActiveSession();
        if (session) void session.exportMistakeNotes();
        else new Notice("Open a PDF file first to export mistake notes.");
      },
    });

    this.addCommand({
      id: "pdf-annotator-undo",
      name: "Undo last PDF annotation",
      callback: () => {
        const session = this.getActiveSession();
        if (session) session.undo();
      },
    });

    this.addCommand({
      id: "pdf-annotator-redo",
      name: "Redo PDF annotation",
      callback: () => {
        const session = this.getActiveSession();
        if (session) session.redo();
      },
    });

    this.registerEvent(
      this.app.workspace.on("layout-change", () => this.syncPdfLeaves())
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        for (const [sLeaf, session] of this.sessions.entries()) {
          if (sLeaf !== leaf) {
            session.clearCursor();
          } else {
            void this.storage.checkForExternalChange(session.pdfPath);
          }
        }
        this.syncPdfLeaves();
      })
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => this.syncPdfLeaves())
    );

    this.registerEvent(
      this.app.vault.on("rename", async (file, oldPath) => {
        if (!(file instanceof TFile) || !file.path.toLowerCase().endsWith(".pdf")) {
          return;
        }
        const normalizedOld = normalizePath(oldPath);
        const res = await this.storage.handlePdfRename(normalizedOld, file.path);
        if (res.conflict) {
          new Notice(
            res.error ??
              "Rename detected an existing annotation file; both copies were preserved."
          );
        } else if (!res.ok) {
          new Notice(
            `Failed to migrate annotations on rename: ${res.error ?? "unknown error"}`
          );
        }
        for (const [leaf, session] of this.sessions.entries()) {
          if (session.pdfPath === normalizedOld) {
            // Storage already reconciled & saved/re-keyed under file.path; skip saving under oldPath
            session.destroy(true);
            this.sessions.delete(leaf);
          }
        }
        this.syncPdfLeaves();
      })
    );

    this.registerEvent(
      this.app.workspace.on("quit", (tasks) => {
        tasks.addPromise(this.storage.flushAll());
      })
    );

    activeDocument.addEventListener("visibilitychange", this._onVisibilityChange);
    window.addEventListener("pagehide", this._onPageHide);

    this.app.workspace.onLayoutReady(() => {
      this.syncPdfLeaves();
    });
  }

  onunload(): void {
    activeDocument.removeEventListener("visibilitychange", this._onVisibilityChange);
    window.removeEventListener("pagehide", this._onPageHide);

    for (const [win, handler] of this.keydownListeners.entries()) {
      win.removeEventListener("keydown", handler, true);
    }
    this.keydownListeners.clear();

    for (const [, session] of this.sessions.entries()) {
      session.destroy();
    }
    this.sessions.clear();
    void this.storage.flushAll();
  }

  private syncWindowKeyListeners(): void {
    const neededWindows = new Set<Window>();
    for (const [, session] of this.sessions.entries()) {
      const win = session.containerEl.ownerDocument?.defaultView ?? window;
      neededWindows.add(win);
    }

    for (const [win, handler] of this.keydownListeners.entries()) {
      if (!neededWindows.has(win)) {
        win.removeEventListener("keydown", handler, true);
        this.keydownListeners.delete(win);
      }
    }

    for (const win of neededWindows) {
      if (!this.keydownListeners.has(win)) {
        const handler = (e: KeyboardEvent): void => this.routeKeyDown(e, win);
        win.addEventListener("keydown", handler, true);
        this.keydownListeners.set(win, handler);
      }
    }
  }

  /**
   * Routes a keydown event to EXACTLY ONE intended PDF session in the event's window.
   */
  routeKeyDown(e: KeyboardEvent, eventWindow?: Window): void {
    const targetSession = this.resolveTargetSession(e.target, eventWindow);
    if (!targetSession) return;
    targetSession.handleKeyDown(e);
  }

  private resolveTargetSession(
    target: EventTarget | null,
    eventWindow?: Window
  ): PdfAnnotationSession | null {
    const targetEl =
      target && typeof target === "object" && "closest" in target && typeof target.closest === "function"
        ? (target as Element)
        : null;

    // 1. Explicit DOM containment wins (e.g., typing Escape inside a textbox or focusing a split pane)
    if (targetEl) {
      for (const [, session] of this.sessions.entries()) {
        if (session.containerEl.contains(targetEl)) {
          return session;
        }
      }
    }

    // 2. Most recently active leaf (when matching the event's window if known)
    const activeLeaf = this.app.workspace.getMostRecentLeaf();
    if (activeLeaf) {
      const activeSession = this.sessions.get(activeLeaf);
      if (activeSession) {
        const sessionWin = activeSession.containerEl.ownerDocument?.defaultView ?? window;
        if (!eventWindow || sessionWin === eventWindow) {
          return activeSession;
        }
      }
    }

    // 3. Hovered session inside the same window
    for (const [, session] of this.sessions.entries()) {
      const sessionWin = session.containerEl.ownerDocument?.defaultView ?? window;
      if (session.cursor.inside && (!eventWindow || sessionWin === eventWindow)) {
        return session;
      }
    }

    return null;
  }

  async loadSettings(): Promise<void> {
    const raw: unknown = await this.loadData();
    const saved: Partial<PluginSettings> = isPartialSettings(raw) ? raw : {};
    this.pluginSettings = Object.assign(deepClone(DEFAULT_SETTINGS), saved);

    if (!Array.isArray(this.pluginSettings.shapes) || this.pluginSettings.shapes.length === 0) {
      this.pluginSettings.shapes = deepClone(DEFAULT_SHAPES);
    }

    const savedStyle: Partial<TextStyle> = isPartialTextStyle(saved.defaultTextStyle)
      ? saved.defaultTextStyle
      : {};
    this.pluginSettings.defaultTextStyle = Object.assign(
      deepClone(DEFAULT_TEXT_STYLE),
      savedStyle
    );

    // One-time conservative migration: only upgrade unchanged legacy defaults.
    // Customized icons are strictly preserved, and the flag is always saved once.
    if (!this.pluginSettings._calligraphicIconsV113) {
      for (const sh of this.pluginSettings.shapes) {
        if (isUnchangedLegacyShape(sh)) {
          const def = DEFAULT_SHAPES.find((d) => d.id === sh.id);
          if (def) {
            sh.type = def.type;
            sh.path = def.path;
            sh.viewBox = def.viewBox;
            sh.fill = def.fill;
          }
        }
      }
      this.pluginSettings._calligraphicIconsV113 = true;
      await this.saveSettings();
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.pluginSettings);
  }

  getActiveSession(): PdfAnnotationSession | null {
    const activeLeaf = this.app.workspace.getMostRecentLeaf();
    if (activeLeaf) {
      const existing = this.sessions.get(activeLeaf);
      if (existing) return existing;
    }
    if (this.sessions.size === 1) {
      return Array.from(this.sessions.values())[0];
    }
    return null;
  }

  syncPdfLeaves(): void {
    const openPdfLeaves = new Set<WorkspaceLeaf>();
    const pdfLeaves = this.app.workspace.getLeavesOfType("pdf");

    for (const leaf of pdfLeaves) {
      if (!(leaf.view instanceof FileView) || !leaf.view.file) continue;
      const file = leaf.view.file;
      const normalizedFilePath = normalizePath(file.path);
      openPdfLeaves.add(leaf);

      const existing = this.sessions.get(leaf);
      if (existing && existing.pdfPath === normalizedFilePath) {
        existing.scanAndMountPages();
        continue;
      }
      if (existing) {
        existing.destroy();
        this.sessions.delete(leaf);
      }

      const session = new PdfAnnotationSession(this, leaf, file);
      this.sessions.set(leaf, session);
      void session.init();
    }

    for (const [leaf, session] of this.sessions.entries()) {
      if (!openPdfLeaves.has(leaf)) {
        session.destroy();
        this.sessions.delete(leaf);
      }
    }

    this.syncWindowKeyListeners();
  }

  refreshAllSessions(): void {
    for (const [, session] of this.sessions.entries()) {
      session.buildToolbar();
      session.renderAllPages();
    }
  }
}
