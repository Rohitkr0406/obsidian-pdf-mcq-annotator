// ============================================================================
// JSON Sidecar Storage Backend (Handwriting-Natively-style)
// ============================================================================

import { App, normalizePath } from "obsidian";
import type { AnnotationDoc, PluginSettings, ShapeDef } from "./types";

function isAnnotationDoc(value: unknown): value is AnnotationDoc {
  if (typeof value !== "object" || value === null) return false;
  return "pages" in value && typeof value.pages === "object" && value.pages !== null;
}

export function fnv1aHash(str: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function createEmptyAnnotationDoc(pdfPath: string): AnnotationDoc {
  return {
    version: 1,
    pdfPath,
    updatedAt: new Date().toISOString(),
    pages: {},
  };
}

export class AnnotationStorage {
  private readonly app: App;
  private readonly getSettings: () => PluginSettings;
  private readonly cache = new Map<string, AnnotationDoc>();
  private readonly saveTimers = new Map<string, number>();

  constructor(app: App, getSettings: () => PluginSettings) {
    this.app = app;
    this.getSettings = getSettings;
  }

  getStorageFolder(): string {
    const raw = (this.getSettings().storageFolder || ".pdf-mcq-annotations").trim();
    const cleaned = raw.replace(/^\/+|\/+$/g, "") || ".pdf-mcq-annotations";
    return normalizePath(cleaned);
  }

  getSidecarPath(pdfPath: string): string {
    const normalizedPdf = normalizePath(pdfPath);
    const folder = this.getStorageFolder();
    const baseName = normalizedPdf
      .replace(/\.pdf$/i, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .slice(-64);
    const hash = fnv1aHash(normalizedPdf);
    return normalizePath(`${folder}/${baseName}__${hash}.json`);
  }

  async ensureFolderExists(): Promise<void> {
    const folder = this.getStorageFolder();
    const adapter = this.app.vault.adapter;
    const exists = await adapter.exists(folder);
    if (!exists) {
      const parts = folder.split("/").filter(Boolean);
      let current = "";
      for (const part of parts) {
        current = normalizePath(current ? `${current}/${part}` : part);
        if (!(await adapter.exists(current))) {
          await adapter.mkdir(current);
        }
      }
    }
  }

  async load(pdfPath: string): Promise<AnnotationDoc> {
    const cached = this.cache.get(pdfPath);
    if (cached) return cached;

    const sidecarPath = this.getSidecarPath(pdfPath);
    const adapter = this.app.vault.adapter;
    try {
      if (await adapter.exists(sidecarPath)) {
        const raw = await adapter.read(sidecarPath);
        const parsed: unknown = JSON.parse(raw);
        if (isAnnotationDoc(parsed)) {
          parsed.pdfPath = pdfPath;
          this.cache.set(pdfPath, parsed);
          return parsed;
        }
      }
    } catch (err) {
      console.error("[PDF MCQ Annotator] Failed to read sidecar:", sidecarPath, err);
    }
    const empty = createEmptyAnnotationDoc(pdfPath);
    this.cache.set(pdfPath, empty);
    return empty;
  }

  scheduleSave(pdfPath: string, doc: AnnotationDoc, onSaved?: () => void): void {
    this.cache.set(pdfPath, doc);
    const existingTimer = this.saveTimers.get(pdfPath);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    const timer = window.setTimeout(() => {
      this.saveTimers.delete(pdfPath);
      void this.saveNow(pdfPath, doc).then(() => {
        if (typeof onSaved === "function") onSaved();
      });
    }, 350);
    this.saveTimers.set(pdfPath, timer);
  }

  async saveNow(pdfPath: string, doc?: AnnotationDoc | null): Promise<void> {
    const existingTimer = this.saveTimers.get(pdfPath);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      this.saveTimers.delete(pdfPath);
    }
    const targetDoc = doc ?? this.cache.get(pdfPath);
    if (!targetDoc) return;
    targetDoc.pdfPath = pdfPath;
    targetDoc.updatedAt = new Date().toISOString();
    this.cache.set(pdfPath, targetDoc);

    await this.ensureFolderExists();
    const sidecarPath = this.getSidecarPath(pdfPath);
    await this.app.vault.adapter.write(sidecarPath, JSON.stringify(targetDoc, null, 2));
  }

  async flushAll(): Promise<void> {
    const pendingPaths = Array.from(this.saveTimers.keys());
    for (const p of pendingPaths) {
      await this.saveNow(p, this.cache.get(p));
    }
  }

  /**
   * Automatically migrates the sidecar JSON when a PDF is renamed or moved in Obsidian.
   */
  async handlePdfRename(oldPath: string, newPath: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    const oldSidecar = this.getSidecarPath(oldPath);
    const newSidecar = this.getSidecarPath(newPath);

    const cached = this.cache.get(oldPath);
    if (cached) {
      this.cache.delete(oldPath);
      cached.pdfPath = newPath;
      this.cache.set(newPath, cached);
    }

    try {
      if (await adapter.exists(oldSidecar)) {
        const raw = await adapter.read(oldSidecar);
        const parsed: unknown = JSON.parse(raw);
        if (isAnnotationDoc(parsed)) {
          parsed.pdfPath = newPath;
          parsed.updatedAt = new Date().toISOString();
          await this.ensureFolderExists();
          await adapter.write(newSidecar, JSON.stringify(parsed, null, 2));
          if (oldSidecar !== newSidecar && (await adapter.exists(oldSidecar))) {
            await adapter.remove(oldSidecar);
          }
        }
      }
    } catch (err) {
      console.error("[PDF MCQ Annotator] Failed to migrate sidecar on rename:", err);
    }
  }

  /**
   * Builds a Markdown summary of MCQ counts and all mistake text notes with PDF page deep links.
   */
  buildMistakeNotesMarkdown(
    pdfPath: string,
    doc: AnnotationDoc,
    shapes: ShapeDef[]
  ): string {
    const fileName = pdfPath.split("/").pop() || pdfPath;
    const shapeMap = new Map<string, ShapeDef>((shapes || []).map((s) => [s.id, s]));
    const pageNums = Object.keys(doc.pages || {})
      .map(Number)
      .sort((a, b) => a - b);

    const totals = new Map<string, number>();
    let totalTexts = 0;

    for (const p of pageNums) {
      const page = doc.pages[String(p)];
      if (!page) continue;
      for (const st of page.stamps || []) {
        totals.set(st.shapeId, (totals.get(st.shapeId) ?? 0) + 1);
      }
      totalTexts += (page.texts || []).filter((t) => (t.text || "").trim().length > 0).length;
    }

    const lines: string[] = [];
    lines.push(`# MCQ Review Notes — ${fileName}`);
    lines.push("");
    lines.push(`- **Source PDF:** [[${pdfPath}]]`);
    lines.push(`- **Updated:** ${new Date().toLocaleString()}`);

    const summaryParts: string[] = [];
    for (const [shapeId, count] of totals.entries()) {
      const shape = shapeMap.get(shapeId);
      summaryParts.push(`${shape ? shape.name : shapeId}: **${count}**`);
    }
    summaryParts.push(`Mistake Notes: **${totalTexts}**`);
    lines.push(`- **Summary:** ${summaryParts.join(" · ")}`);
    lines.push("");

    let hasNotes = false;
    for (const p of pageNums) {
      const page = doc.pages[String(p)];
      if (!page) continue;
      const nonEmptyTexts = (page.texts || []).filter((t) => (t.text || "").trim().length > 0);
      if (nonEmptyTexts.length === 0) continue;
      hasNotes = true;
      lines.push(`## Page ${p} — [[${pdfPath}#page=${p}|Jump to Page ${p}]]`);
      lines.push("");
      for (const note of nonEmptyTexts) {
        const cleanText = note.text.trim().replace(/\n/g, "\n  ");
        lines.push(`- ${cleanText}`);
      }
      lines.push("");
    }

    if (!hasNotes) {
      lines.push("_No text mistake notes recorded yet._");
      lines.push("");
    }

    return lines.join("\n");
  }
}
