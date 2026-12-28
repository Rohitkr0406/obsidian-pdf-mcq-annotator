// ============================================================================
// PDF MCQ Annotator — Main Obsidian Plugin Entry Point
// ============================================================================

import { Plugin, Notice } from "obsidian";
import { DEFAULT_SETTINGS, DEFAULT_SHAPES, DEFAULT_TEXT_STYLE, deepClone } from "./constants";
import { AnnotationStorage } from "./storage";
import { PdfAnnotationSession } from "./pdfSession";
import { PdfMcqSettingTab } from "./settings";

class PDFMcqAnnotatorPlugin extends Plugin {
  async onload() {
    await this.loadSettings();

    this.storage = new AnnotationStorage(this.app, () => this.pluginSettings);
    this.sessions = new Map(); // leaf -> PdfAnnotationSession

    // Settings tab
    this.addSettingTab(new PdfMcqSettingTab(this.app, this));

    // Ribbon icon to toggle annotation mode on active PDF
    this.addRibbonIcon("check-square", "Toggle PDF MCQ annotation mode", () => {
      const session = this.getActiveSession();
      if (session) {
        session.toggleAnnotationMode();
      } else {
        new Notice("Open a PDF file first to toggle PDF MCQ annotation mode.");
      }
    });

    // Command Palette commands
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
        if (session) session.exportMistakeNotes();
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

    // Sync sessions whenever workspace layout or open files change
    this.registerEvent(
      this.app.workspace.on("layout-change", () => this.syncPdfLeaves())
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => this.syncPdfLeaves())
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => this.syncPdfLeaves())
    );

    // Automatically migrate sidecar JSON when a PDF is renamed/moved in the vault
    this.registerEvent(
      this.app.vault.on("rename", async (file, oldPath) => {
        if (file && file.path && file.path.toLowerCase().endsWith(".pdf")) {
          await this.storage.handlePdfRename(oldPath, file.path);
          // Re-sync any open session pointing to oldPath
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

    // Mount on already-open PDF leaves once workspace layout is ready
    this.app.workspace.onLayoutReady(() => {
      this.syncPdfLeaves();
    });
  }

  async onunload() {
    for (const [, session] of this.sessions.entries()) {
      session.destroy();
    }
    this.sessions.clear();
    if (this.storage) {
      await this.storage.flushAll();
    }
  }

  async loadSettings() {
    const saved = (await this.loadData()) || {};
    this.pluginSettings = Object.assign(deepClone(DEFAULT_SETTINGS), saved);
    if (!Array.isArray(this.pluginSettings.shapes) || this.pluginSettings.shapes.length === 0) {
      this.pluginSettings.shapes = deepClone(DEFAULT_SHAPES);
    }
    this.pluginSettings.defaultTextStyle = Object.assign(
      deepClone(DEFAULT_TEXT_STYLE),
      saved.defaultTextStyle || {}
    );

    // One-time migration: update built-in tick/cross/circle shapes to hand-drawn calligraphic SVGs while keeping existing colors & keys untouched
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

  async saveSettings() {
    await this.saveData(this.pluginSettings);
  }

  getActiveSession() {
    const activeLeaf = this.app.workspace.getMostRecentLeaf();
    if (activeLeaf && this.sessions.has(activeLeaf)) {
      return this.sessions.get(activeLeaf);
    }
    // Fallback: if only one PDF session is open, return it
    if (this.sessions.size === 1) {
      return Array.from(this.sessions.values())[0];
    }
    return null;
  }

  syncPdfLeaves() {
    const openPdfLeaves = new Set();
    const pdfLeaves = this.app.workspace.getLeavesOfType
      ? this.app.workspace.getLeavesOfType("pdf")
      : [];

    for (const leaf of pdfLeaves) {
      const file = leaf.view && leaf.view.file;
      if (!file || !file.path) continue;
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
      session.init();
    }

    // Destroy sessions for closed PDF leaves
    for (const [leaf, session] of this.sessions.entries()) {
      if (!openPdfLeaves.has(leaf)) {
        session.destroy();
        this.sessions.delete(leaf);
      }
    }
  }

  refreshAllSessions() {
    for (const [, session] of this.sessions.entries()) {
      session.buildToolbar();
      session.renderAllPages();
    }
  }
}

export default PDFMcqAnnotatorPlugin;
