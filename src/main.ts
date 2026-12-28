// ============================================================================
// PDF MCQ Annotator — Main Obsidian Plugin Entry Point
// ============================================================================

import { FileView, Notice, Plugin, WorkspaceLeaf } from "obsidian";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHAPES,
  DEFAULT_TEXT_STYLE,
  deepClone,
} from "./constants";
import { PdfAnnotationSession } from "./pdfSession";
import { PdfMcqSettingTab } from "./settings";
import { AnnotationStorage } from "./storage";
import type { PluginSettings, TextStyle } from "./types";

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
      this.app.workspace.on("active-leaf-change", () => this.syncPdfLeaves())
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => this.syncPdfLeaves())
    );

    this.registerEvent(
      this.app.vault.on("rename", async (file, oldPath) => {
        if (file.path.toLowerCase().endsWith(".pdf")) {
          await this.storage.handlePdfRename(oldPath, file.path);
          for (const [leaf, session] of this.sessions.entries()) {
            if (session.pdfPath === oldPath) {
              session.destroy(true);
              this.sessions.delete(leaf);
            }
          }
          this.syncPdfLeaves();
        }
      })
    );

    this.app.workspace.onLayoutReady(() => {
      this.syncPdfLeaves();
    });
  }

  onunload(): void {
    for (const [, session] of this.sessions.entries()) {
      session.destroy();
    }
    this.sessions.clear();
    void this.storage.flushAll();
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

    // One-time migration: update built-in tick/cross/circle shapes to hand-drawn calligraphic SVGs
    if (!this.pluginSettings._calligraphicIconsV113) {
      let migrated = false;
      for (const sh of this.pluginSettings.shapes) {
        if (sh.id === "tick" || sh.id === "cross" || sh.id === "circle") {
          const def = DEFAULT_SHAPES.find((d) => d.id === sh.id);
          if (def) {
            sh.type = def.type;
            sh.path = def.path;
            sh.viewBox = def.viewBox;
            sh.fill = def.fill;
            migrated = true;
          }
        }
      }
      this.pluginSettings._calligraphicIconsV113 = true;
      if (migrated) {
        await this.saveSettings();
      }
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
      openPdfLeaves.add(leaf);

      const existing = this.sessions.get(leaf);
      if (existing && existing.pdfPath === file.path) {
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
  }

  refreshAllSessions(): void {
    for (const [, session] of this.sessions.entries()) {
      session.buildToolbar();
      session.renderAllPages();
    }
  }
}
