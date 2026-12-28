// ============================================================================
// JSON Sidecar Storage Backend (Handwriting-Natively-style)
// ============================================================================

const { normalizePath } = require("obsidian");

function fnv1aHash(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function createEmptyAnnotationDoc(pdfPath) {
  return {
    version: 1,
    pdfPath,
    updatedAt: new Date().toISOString(),
    pages: {},
  };
}

class AnnotationStorage {
  constructor(app, getSettings) {
    this.app = app;
    this.getSettings = getSettings;
    this.cache = new Map();
    this.saveTimers = new Map();
  }

  getStorageFolder() {
    const raw = (this.getSettings().storageFolder || ".pdf-mcq-annotations").trim();
    const cleaned = raw.replace(/^\/+|\/+$/g, "") || ".pdf-mcq-annotations";
    return normalizePath(cleaned);
  }

  getSidecarPath(pdfPath) {
    const normalizedPdf = normalizePath(pdfPath);
    const folder = this.getStorageFolder();
    const baseName = normalizedPdf
      .replace(/\.pdf$/i, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .slice(-64);
    const hash = fnv1aHash(normalizedPdf);
    return normalizePath(`${folder}/${baseName}__${hash}.json`);
  }

  async ensureFolderExists() {
    const folder = this.getStorageFolder();
    const adapter = this.app.vault.adapter;
    const exists = await adapter.exists(folder);
    if (!exists) {
      // Create nested directories if needed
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

  async load(pdfPath) {
    if (this.cache.has(pdfPath)) {
      return this.cache.get(pdfPath);
    }
    const sidecarPath = this.getSidecarPath(pdfPath);
    const adapter = this.app.vault.adapter;
    try {
      if (await adapter.exists(sidecarPath)) {
        const raw = await adapter.read(sidecarPath);
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && parsed.pages) {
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

  scheduleSave(pdfPath, doc, onSaved) {
    this.cache.set(pdfPath, doc);
    if (this.saveTimers.has(pdfPath)) {
      window.clearTimeout(this.saveTimers.get(pdfPath));
    }
    const timer = window.setTimeout(async () => {
      this.saveTimers.delete(pdfPath);
      await this.saveNow(pdfPath, doc);
      if (typeof onSaved === "function") onSaved();
    }, 350);
    this.saveTimers.set(pdfPath, timer);
  }

  async saveNow(pdfPath, doc) {
    if (this.saveTimers.has(pdfPath)) {
      window.clearTimeout(this.saveTimers.get(pdfPath));
      this.saveTimers.delete(pdfPath);
    }
    const targetDoc = doc || this.cache.get(pdfPath);
    if (!targetDoc) return;
    targetDoc.pdfPath = pdfPath;
    targetDoc.updatedAt = new Date().toISOString();
    this.cache.set(pdfPath, targetDoc);

    await this.ensureFolderExists();
    const sidecarPath = this.getSidecarPath(pdfPath);
    await this.app.vault.adapter.write(sidecarPath, JSON.stringify(targetDoc, null, 2));
  }

  async flushAll() {
    const pendingPaths = Array.from(this.saveTimers.keys());
    for (const p of pendingPaths) {
      await this.saveNow(p, this.cache.get(p));
    }
  }

  /**
   * Automatically migrates the sidecar JSON when a PDF is renamed or moved in Obsidian.
   */
  async handlePdfRename(oldPath, newPath) {
    const adapter = this.app.vault.adapter;
    const oldSidecar = this.getSidecarPath(oldPath);
    const newSidecar = this.getSidecarPath(newPath);

    if (this.cache.has(oldPath)) {
      const doc = this.cache.get(oldPath);
      this.cache.delete(oldPath);
      doc.pdfPath = newPath;
      this.cache.set(newPath, doc);
    }

    try {
      if (await adapter.exists(oldSidecar)) {
        const raw = await adapter.read(oldSidecar);
        const parsed = JSON.parse(raw);
        parsed.pdfPath = newPath;
        parsed.updatedAt = new Date().toISOString();
        await this.ensureFolderExists();
        await adapter.write(newSidecar, JSON.stringify(parsed, null, 2));
        if (oldSidecar !== newSidecar && (await adapter.exists(oldSidecar))) {
          await adapter.remove(oldSidecar);
        }
      }
    } catch (err) {
      console.error("[PDF MCQ Annotator] Failed to migrate sidecar on rename:", err);
    }
  }

  /**
   * Builds a Markdown summary of MCQ counts and all mistake text notes with PDF page deep links.
   */
  buildMistakeNotesMarkdown(pdfPath, doc, shapes) {
    const fileName = pdfPath.split("/").pop() || pdfPath;
    const shapeMap = new Map((shapes || []).map((s) => [s.id, s]));
    const pageNums = Object.keys(doc.pages || {})
      .map(Number)
      .sort((a, b) => a - b);

    const totals = new Map();
    let totalTexts = 0;

    for (const p of pageNums) {
      const page = doc.pages[String(p)];
      if (!page) continue;
      for (const st of page.stamps || []) {
        totals.set(st.shapeId, (totals.get(st.shapeId) || 0) + 1);
      }
      totalTexts += (page.texts || []).filter((t) => (t.text || "").trim().length > 0).length;
    }

    const lines = [];
    lines.push(`# MCQ Review Notes — ${fileName}`);
    lines.push("");
    lines.push(`- **Source PDF:** [[${pdfPath}]]`);
    lines.push(`- **Updated:** ${new Date().toLocaleString()}`);

    const summaryParts = [];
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

module.exports = {
  fnv1aHash,
  createEmptyAnnotationDoc,
  AnnotationStorage,
};
