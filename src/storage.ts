// ============================================================================
// JSON Sidecar Storage Backend (Handwriting-Natively-style)
// Hardened with strict validation, deduplicated loads, serialized writes,
// conflict detection, corrupt-file preservation, safe rename/folder migration,
// and non-destructive Markdown export markers.
// ============================================================================

import { App, normalizePath } from "obsidian";
import type {
  AnnotationDoc,
  ConflictInfo,
  ConflictResolution,
  DocumentStateEvent,
  FolderMigrationResult,
  FolderValidationResult,
  PageAnnotations,
  PluginSettings,
  RenameResult,
  SaveStatus,
  ShapeDef,
  ValidationResult,
} from "./types";

export const SUPPORTED_SCHEMA_VERSION = 1;
export const EXPORT_START_MARKER = "<!-- pdf-mcq-annotator:start -->";
export const EXPORT_END_MARKER = "<!-- pdf-mcq-annotator:end -->";

const INVALID_FOLDER_CHARS = /[<>:"|?*]/;
const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:/;
const DEBOUNCE_MS = 350;

interface DocumentRecord {
  pdfPath: string;
  doc: AnnotationDoc;
  revision: number;
  savedRevision: number;
  lastDiskRaw: string | null;
  status: SaveStatus;
  lastError?: string;
  corrupt: boolean;
  corruptRaw: string | null;
  conflict: ConflictInfo | null;
  timer: number | null;
  inFlightSave: boolean;
  needsResaveAfterInFlight: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function hasValidPoints(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (const pt of value) {
    if (!Array.isArray(pt) || pt.length < 2) return false;
    if (!isFiniteNumber(pt[0]) || !isFiniteNumber(pt[1])) return false;
  }
  return true;
}

function validateStampItem(item: unknown, pageKey: string, idx: number): string | null {
  if (!isPlainObject(item)) return `Page ${pageKey} stamp[${idx}] must be an object.`;
  if (typeof item.id !== "string" || !item.id) return `Page ${pageKey} stamp[${idx}] missing id.`;
  if (typeof item.shapeId !== "string" || !item.shapeId) {
    return `Page ${pageKey} stamp[${idx}] missing shapeId.`;
  }
  if (!isFiniteNumber(item.x) || !isFiniteNumber(item.y)) {
    return `Page ${pageKey} stamp[${idx}] has invalid coordinates.`;
  }
  if (item.size !== undefined && !isFiniteNumber(item.size)) {
    return `Page ${pageKey} stamp[${idx}] has invalid size.`;
  }
  if (item.color !== undefined && typeof item.color !== "string") {
    return `Page ${pageKey} stamp[${idx}] has invalid color.`;
  }
  return null;
}

function validateTextItem(item: unknown, pageKey: string, idx: number): string | null {
  if (!isPlainObject(item)) return `Page ${pageKey} text[${idx}] must be an object.`;
  if (typeof item.id !== "string" || !item.id) return `Page ${pageKey} text[${idx}] missing id.`;
  if (!isFiniteNumber(item.x) || !isFiniteNumber(item.y)) {
    return `Page ${pageKey} text[${idx}] has invalid coordinates.`;
  }
  if (item.width !== undefined && !isFiniteNumber(item.width)) {
    return `Page ${pageKey} text[${idx}] has invalid width.`;
  }
  if (item.text !== undefined && typeof item.text !== "string") {
    return `Page ${pageKey} text[${idx}] has invalid text value.`;
  }
  return null;
}

function validateStrokeItem(item: unknown, pageKey: string, idx: number): string | null {
  if (!isPlainObject(item)) return `Page ${pageKey} stroke[${idx}] must be an object.`;
  if (typeof item.id !== "string" || !item.id) return `Page ${pageKey} stroke[${idx}] missing id.`;
  if (item.tool !== "pen" && item.tool !== "highlighter") {
    return `Page ${pageKey} stroke[${idx}] has unsupported tool.`;
  }
  if (!hasValidPoints(item.points)) {
    return `Page ${pageKey} stroke[${idx}] has invalid points.`;
  }
  if (item.width !== undefined && !isFiniteNumber(item.width)) {
    return `Page ${pageKey} stroke[${idx}] has invalid width.`;
  }
  if (item.opacity !== undefined && !isFiniteNumber(item.opacity)) {
    return `Page ${pageKey} stroke[${idx}] has invalid opacity.`;
  }
  return null;
}

/**
 * Strictly validates an annotation sidecar payload while preserving v1.0.2 compatibility
 * and any extra fields present on existing objects.
 */
export function validateAnnotationDoc(value: unknown): ValidationResult {
  if (!isPlainObject(value)) {
    return { ok: false, reason: "Sidecar root must be a JSON object." };
  }
  if (value.version !== SUPPORTED_SCHEMA_VERSION) {
    return {
      ok: false,
      reason: `Unsupported annotation schema version: ${String(value.version)}.`,
    };
  }
  if (!isPlainObject(value.pages)) {
    return { ok: false, reason: "Sidecar 'pages' field must be an object." };
  }

  for (const [pageKey, pageVal] of Object.entries(value.pages)) {
    if (!isPlainObject(pageVal)) {
      return { ok: false, reason: `Page '${pageKey}' must be an object.` };
    }
    if (pageVal.stamps !== undefined) {
      if (!Array.isArray(pageVal.stamps)) {
        return { ok: false, reason: `Page '${pageKey}' stamps must be an array.` };
      }
      for (let i = 0; i < pageVal.stamps.length; i++) {
        const err = validateStampItem(pageVal.stamps[i], pageKey, i);
        if (err) return { ok: false, reason: err };
      }
    } else {
      pageVal.stamps = [];
    }

    if (pageVal.texts !== undefined) {
      if (!Array.isArray(pageVal.texts)) {
        return { ok: false, reason: `Page '${pageKey}' texts must be an array.` };
      }
      for (let i = 0; i < pageVal.texts.length; i++) {
        const err = validateTextItem(pageVal.texts[i], pageKey, i);
        if (err) return { ok: false, reason: err };
      }
    } else {
      pageVal.texts = [];
    }

    if (pageVal.strokes !== undefined) {
      if (!Array.isArray(pageVal.strokes)) {
        return { ok: false, reason: `Page '${pageKey}' strokes must be an array.` };
      }
      for (let i = 0; i < pageVal.strokes.length; i++) {
        const err = validateStrokeItem(pageVal.strokes[i], pageKey, i);
        if (err) return { ok: false, reason: err };
      }
    } else {
      pageVal.strokes = [];
    }
  }

  const normalizedDoc = value as unknown as AnnotationDoc;
  if (typeof normalizedDoc.pdfPath !== "string") {
    normalizedDoc.pdfPath = "";
  }
  if (typeof normalizedDoc.updatedAt !== "string") {
    normalizedDoc.updatedAt = new Date().toISOString();
  }
  return { ok: true, doc: normalizedDoc };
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
    version: SUPPORTED_SCHEMA_VERSION,
    pdfPath: normalizePath(pdfPath),
    updatedAt: new Date().toISOString(),
    pages: {},
  };
}

function makeTimestampSuffix(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

export function validateStorageFolder(
  raw: string,
  configDir?: string
): FolderValidationResult {
  const trimmed = (raw || "").trim().replace(/\\/g, "/");
  if (!trimmed) {
    return { ok: false, normalized: "", error: "Folder path cannot be empty." };
  }
  if (WINDOWS_DRIVE_PREFIX.test(trimmed)) {
    return { ok: false, normalized: "", error: "Folder path must be relative to the vault." };
  }
  if (INVALID_FOLDER_CHARS.test(trimmed)) {
    return { ok: false, normalized: "", error: "Folder path contains invalid characters." };
  }
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) < 32) {
      return { ok: false, normalized: "", error: "Folder path contains control characters." };
    }
  }
  const stripped = trimmed.replace(/^\/+|\/+$/g, "");
  if (!stripped) {
    return { ok: false, normalized: "", error: "Folder path cannot be the vault root." };
  }
  const segments = stripped.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      return { ok: false, normalized: "", error: "Folder path cannot contain '.' or '..' segments." };
    }
  }
  const normalized = normalizePath(stripped);
  const normalizedConfigDir = configDir ? normalizePath(configDir).toLowerCase() : "";
  if (
    normalizedConfigDir &&
    (normalized.toLowerCase() === normalizedConfigDir ||
      normalized.toLowerCase().startsWith(`${normalizedConfigDir}/`))
  ) {
    return {
      ok: false,
      normalized: "",
      error: `Sidecar folder cannot be inside ${configDir}.`,
    };
  }
  return { ok: true, normalized };
}

export function wrapGeneratedMarkdownSection(body: string): string {
  return `${EXPORT_START_MARKER}\n${body.trimEnd()}\n${EXPORT_END_MARKER}`;
}

export function hasExportMarkers(content: string): boolean {
  const startIdx = content.indexOf(EXPORT_START_MARKER);
  const endIdx = content.indexOf(EXPORT_END_MARKER);
  return startIdx !== -1 && endIdx !== -1 && endIdx > startIdx;
}

export function replaceMarkedExportSection(existingContent: string, generatedBody: string): string {
  const wrapped = wrapGeneratedMarkdownSection(generatedBody);
  const startIdx = existingContent.indexOf(EXPORT_START_MARKER);
  const endIdx = existingContent.indexOf(EXPORT_END_MARKER);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existingContent.slice(0, startIdx);
    const after = existingContent.slice(endIdx + EXPORT_END_MARKER.length);
    return `${before}${wrapped}${after}`;
  }
  const trimmed = existingContent.trimEnd();
  if (!trimmed) return `${wrapped}\n`;
  return `${trimmed}\n\n${wrapped}\n`;
}

export function formatBackupPath(sidecarPath: string, label: string): string {
  const stamp = makeTimestampSuffix();
  if (sidecarPath.toLowerCase().endsWith(".json")) {
    return normalizePath(`${sidecarPath.slice(0, -5)}.${label}-${stamp}.json`);
  }
  return normalizePath(`${sidecarPath}.${label}-${stamp}`);
}

export function getNormalizedPageOrEmpty(doc: AnnotationDoc, pageNum: string): PageAnnotations {
  return doc.pages[pageNum] ?? { stamps: [], texts: [], strokes: [] };
}

export class AnnotationStorage {
  private readonly app: App;
  private readonly getSettings: () => PluginSettings;
  private readonly records = new Map<string, DocumentRecord>();
  private readonly loadPromises = new Map<string, Promise<AnnotationDoc>>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly listeners = new Set<(event: DocumentStateEvent) => void>();

  constructor(app: App, getSettings: () => PluginSettings) {
    this.app = app;
    this.getSettings = getSettings;
  }

  onStateChange(listener: (event: DocumentStateEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: DocumentStateEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private normalizePdfPath(pdfPath: string): string {
    return normalizePath(pdfPath);
  }

  private enqueue<T>(pdfPath: string, task: () => Promise<T>): Promise<T> {
    const key = this.normalizePdfPath(pdfPath);
    const prev = this.queues.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(task);
    const tail = run.then(
      () => undefined,
      () => undefined
    );
    this.queues.set(key, tail);
    void tail.finally(() => {
      if (this.queues.get(key) === tail) {
        this.queues.delete(key);
      }
    });
    return run;
  }

  private enqueuePair<T>(pathA: string, pathB: string, task: () => Promise<T>): Promise<T> {
    const keyA = this.normalizePdfPath(pathA);
    const keyB = this.normalizePdfPath(pathB);
    if (keyA === keyB) return this.enqueue(keyA, task);
    const [first, second] = keyA < keyB ? [keyA, keyB] : [keyB, keyA];
    return this.enqueue(first, () => this.enqueue(second, task));
  }

  private clearTimer(record: DocumentRecord): void {
    if (record.timer !== null) {
      window.clearTimeout(record.timer);
      record.timer = null;
    }
  }

  getStorageFolder(): string {
    const validation = validateStorageFolder(
      this.getSettings().storageFolder,
      this.app.vault.configDir
    );
    return validation.ok ? validation.normalized : ".pdf-mcq-annotations";
  }

  getSidecarPath(pdfPath: string, folderOverride?: string): string {
    const normalizedPdf = this.normalizePdfPath(pdfPath);
    const folder = folderOverride ? normalizePath(folderOverride) : this.getStorageFolder();
    const baseName = normalizedPdf
      .replace(/\.pdf$/i, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .slice(-64);
    const hash = fnv1aHash(normalizedPdf);
    return normalizePath(`${folder}/${baseName}__${hash}.json`);
  }

  getStatus(pdfPath: string): SaveStatus {
    return this.records.get(this.normalizePdfPath(pdfPath))?.status ?? "saved";
  }

  getLastError(pdfPath: string): string | undefined {
    return this.records.get(this.normalizePdfPath(pdfPath))?.lastError;
  }

  getConflict(pdfPath: string): ConflictInfo | null {
    return this.records.get(this.normalizePdfPath(pdfPath))?.conflict ?? null;
  }

  isCorrupt(pdfPath: string): boolean {
    return this.records.get(this.normalizePdfPath(pdfPath))?.corrupt ?? false;
  }

  isDirty(pdfPath: string): boolean {
    const rec = this.records.get(this.normalizePdfPath(pdfPath));
    return rec ? rec.revision > rec.savedRevision : false;
  }

  async ensureFolderExists(folderOverride?: string): Promise<void> {
    const folder = folderOverride ? normalizePath(folderOverride) : this.getStorageFolder();
    const adapter = this.app.vault.adapter;
    if (await adapter.exists(folder)) return;

    const parts = folder.split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = normalizePath(current ? `${current}/${part}` : part);
      if (!(await adapter.exists(current))) {
        await adapter.mkdir(current);
      }
    }
  }

  /**
   * Deduplicated load: concurrent callers share the same in-flight promise and
   * receive the exact same AnnotationDoc instance. Never discards corrupt files.
   */
  async load(pdfPath: string): Promise<AnnotationDoc> {
    const key = this.normalizePdfPath(pdfPath);
    const existing = this.records.get(key);
    if (existing) {
      if (!this.isDirty(key) && !existing.inFlightSave && !existing.conflict) {
        await this.checkForExternalChange(key);
      }
      return existing.doc;
    }

    const inFlight = this.loadPromises.get(key);
    if (inFlight) return inFlight;

    const promise = this.enqueue(key, async (): Promise<AnnotationDoc> => {
      const again = this.records.get(key);
      if (again) return again.doc;

      const sidecarPath = this.getSidecarPath(key);
      const adapter = this.app.vault.adapter;

      try {
        if (await adapter.exists(sidecarPath)) {
          const raw = await adapter.read(sidecarPath);
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch (parseErr) {
            const reason =
              parseErr instanceof Error ? `Invalid JSON: ${parseErr.message}` : "Invalid JSON.";
            return this.registerCorruptRecord(key, raw, reason);
          }
          const validation = validateAnnotationDoc(parsed);
          if (!validation.ok || !validation.doc) {
            return this.registerCorruptRecord(
              key,
              raw,
              validation.reason ?? "Invalid annotation schema."
            );
          }
          validation.doc.pdfPath = key;
          const record: DocumentRecord = {
            pdfPath: key,
            doc: validation.doc,
            revision: 0,
            savedRevision: 0,
            lastDiskRaw: raw,
            status: "saved",
            corrupt: false,
            corruptRaw: null,
            conflict: null,
            timer: null,
            inFlightSave: false,
            needsResaveAfterInFlight: false,
          };
          this.records.set(key, record);
          this.emit({ pdfPath: key, status: "saved" });
          return record.doc;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[PDF MCQ Annotator] Failed to read sidecar:", sidecarPath, err);
        return this.registerCorruptRecord(
          key,
          null,
          `Failed to read sidecar file: ${message}`
        );
      }

      const empty = createEmptyAnnotationDoc(key);
      const record: DocumentRecord = {
        pdfPath: key,
        doc: empty,
        revision: 0,
        savedRevision: 0,
        lastDiskRaw: null,
        status: "saved",
        corrupt: false,
        corruptRaw: null,
        conflict: null,
        timer: null,
        inFlightSave: false,
        needsResaveAfterInFlight: false,
      };
      this.records.set(key, record);
      this.emit({ pdfPath: key, status: "saved" });
      return empty;
    });

    this.loadPromises.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.loadPromises.get(key) === promise) {
        this.loadPromises.delete(key);
      }
    }
  }

  private registerCorruptRecord(key: string, raw: string | null, reason: string): AnnotationDoc {
    const empty = createEmptyAnnotationDoc(key);
    const record: DocumentRecord = {
      pdfPath: key,
      doc: empty,
      revision: 0,
      savedRevision: 0,
      lastDiskRaw: raw,
      status: "corrupt",
      lastError: reason,
      corrupt: true,
      corruptRaw: raw,
      conflict: null,
      timer: null,
      inFlightSave: false,
      needsResaveAfterInFlight: false,
    };
    this.records.set(key, record);
    this.emit({ pdfPath: key, status: "corrupt", error: reason });
    return empty;
  }

  /**
   * Checks disk for external changes (e.g., cross-device sync).
   * - Clean record: reloads silently and emits `reloaded: true`.
   * - Dirty record: marks `conflict` and preserves both versions.
   */
  async checkForExternalChange(pdfPath: string): Promise<"unchanged" | "reloaded" | "conflict"> {
    const key = this.normalizePdfPath(pdfPath);
    return this.enqueue(key, async () => {
      const record = this.records.get(key);
      if (!record || record.inFlightSave) return "unchanged";

      const sidecarPath = this.getSidecarPath(key);
      const adapter = this.app.vault.adapter;
      let exists: boolean;
      try {
        exists = await adapter.exists(sidecarPath);
      } catch {
        return "unchanged";
      }

      const diskRaw = exists ? await adapter.read(sidecarPath) : null;
      if (diskRaw === record.lastDiskRaw) {
        return "unchanged";
      }

      const dirty = record.revision > record.savedRevision;
      if (dirty) {
        const conflict = this.buildConflictInfo(sidecarPath, diskRaw ?? "");
        record.conflict = conflict;
        record.status = "conflict";
        record.lastError = "Annotation file changed externally while you have unsaved edits.";
        this.emit({
          pdfPath: key,
          status: "conflict",
          error: record.lastError,
          conflict,
        });
        return "conflict";
      }

      // Clean record: safe to refresh from disk
      if (diskRaw === null) {
        record.doc = createEmptyAnnotationDoc(key);
        record.lastDiskRaw = null;
        record.corrupt = false;
        record.corruptRaw = null;
        record.conflict = null;
        record.status = "saved";
        record.lastError = undefined;
        this.emit({ pdfPath: key, status: "saved", reloaded: true });
        return "reloaded";
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(diskRaw);
      } catch (err) {
        const reason = err instanceof Error ? `Invalid JSON: ${err.message}` : "Invalid JSON.";
        record.corrupt = true;
        record.corruptRaw = diskRaw;
        record.lastDiskRaw = diskRaw;
        record.status = "corrupt";
        record.lastError = reason;
        this.emit({ pdfPath: key, status: "corrupt", error: reason });
        return "conflict";
      }

      const validation = validateAnnotationDoc(parsed);
      if (!validation.ok || !validation.doc) {
        record.corrupt = true;
        record.corruptRaw = diskRaw;
        record.lastDiskRaw = diskRaw;
        record.status = "corrupt";
        record.lastError = validation.reason ?? "Invalid annotation schema.";
        this.emit({ pdfPath: key, status: "corrupt", error: record.lastError });
        return "conflict";
      }

      validation.doc.pdfPath = key;
      record.doc = validation.doc;
      record.lastDiskRaw = diskRaw;
      record.corrupt = false;
      record.corruptRaw = null;
      record.conflict = null;
      record.status = "saved";
      record.lastError = undefined;
      this.emit({ pdfPath: key, status: "saved", reloaded: true });
      return "reloaded";
    });
  }

  private buildConflictInfo(sidecarPath: string, diskRaw: string): ConflictInfo {
    if (!diskRaw) {
      return {
        sidecarPath,
        diskRaw: "",
        diskDoc: null,
        diskValid: false,
        diskReason: "External sidecar file was removed.",
        detectedAt: new Date().toISOString(),
      };
    }
    try {
      const parsed: unknown = JSON.parse(diskRaw);
      const validation = validateAnnotationDoc(parsed);
      return {
        sidecarPath,
        diskRaw,
        diskDoc: validation.ok && validation.doc ? validation.doc : null,
        diskValid: validation.ok,
        diskReason: validation.reason,
        detectedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        sidecarPath,
        diskRaw,
        diskDoc: null,
        diskValid: false,
        diskReason: err instanceof Error ? `Invalid JSON: ${err.message}` : "Invalid JSON.",
        detectedAt: new Date().toISOString(),
      };
    }
  }

  markDirty(pdfPath: string, doc?: AnnotationDoc): void {
    const key = this.normalizePdfPath(pdfPath);
    let record = this.records.get(key);
    if (!record) {
      const targetDoc = doc ?? createEmptyAnnotationDoc(key);
      record = {
        pdfPath: key,
        doc: targetDoc,
        revision: 0,
        savedRevision: 0,
        lastDiskRaw: null,
        status: "saved",
        corrupt: false,
        corruptRaw: null,
        conflict: null,
        timer: null,
        inFlightSave: false,
        needsResaveAfterInFlight: false,
      };
      this.records.set(key, record);
    } else if (doc && doc !== record.doc) {
      record.doc = doc;
    }

    if (record.corrupt) {
      this.emit({
        pdfPath: key,
        status: "corrupt",
        error: record.lastError ?? "Corrupt sidecar is read-only to prevent data loss.",
      });
      return;
    }

    record.revision += 1;
    if (record.conflict) {
      record.status = "conflict";
      this.emit({
        pdfPath: key,
        status: "conflict",
        error: record.lastError,
        conflict: record.conflict,
      });
      return;
    }

    record.status = "dirty";
    record.lastError = undefined;
    this.emit({ pdfPath: key, status: "dirty" });
  }

  scheduleSave(
    pdfPath: string,
    doc: AnnotationDoc,
    onResult?: (status: SaveStatus, error?: string) => void
  ): void {
    const key = this.normalizePdfPath(pdfPath);
    this.markDirty(key, doc);
    const record = this.records.get(key);
    if (!record) return;

    if (record.corrupt || record.conflict) {
      onResult?.(record.status, record.lastError);
      return;
    }

    this.clearTimer(record);
    record.timer = window.setTimeout(() => {
      record.timer = null;
      void this.saveNow(key, record.doc).then(() => {
        onResult?.(record.status, record.lastError);
      });
    }, DEBOUNCE_MS);
  }

  /**
   * Serialized save. Never writes clean documents, corrupt documents, or unresolved conflicts.
   */
  async saveNow(pdfPath: string, doc?: AnnotationDoc | null): Promise<boolean> {
    const key = this.normalizePdfPath(pdfPath);
    const recEarly = this.records.get(key);
    if (recEarly) {
      this.clearTimer(recEarly);
      if (doc && doc !== recEarly.doc) {
        recEarly.doc = doc;
        if (recEarly.revision <= recEarly.savedRevision) {
          recEarly.revision += 1;
        }
      }
      // Fast no-op for clean documents (e.g., read-only open/close)
      if (recEarly.revision <= recEarly.savedRevision && !recEarly.corrupt && !recEarly.conflict) {
        return true;
      }
      if (recEarly.corrupt || recEarly.conflict) {
        return false;
      }
    } else if (!doc) {
      return true;
    }

    return this.enqueue(key, async (): Promise<boolean> => {
      const record = this.records.get(key);
      if (!record) return true;
      this.clearTimer(record);

      if (record.corrupt || record.conflict) {
        return false;
      }
      if (record.revision <= record.savedRevision) {
        return true;
      }

      const targetRevision = record.revision;
      record.inFlightSave = true;
      record.status = "saving";
      this.emit({ pdfPath: key, status: "saving" });

      const sidecarPath = this.getSidecarPath(key);
      const adapter = this.app.vault.adapter;

      try {
        // Check for external modifications before overwriting
        const exists = await adapter.exists(sidecarPath);
        const currentDiskRaw = exists ? await adapter.read(sidecarPath) : null;
        if (currentDiskRaw !== record.lastDiskRaw) {
          const conflict = this.buildConflictInfo(sidecarPath, currentDiskRaw ?? "");
          record.conflict = conflict;
          record.status = "conflict";
          record.lastError = "Annotation file changed on disk since it was loaded.";
          this.emit({
            pdfPath: key,
            status: "conflict",
            error: record.lastError,
            conflict,
          });
          return false;
        }

        record.doc.pdfPath = key;
        record.doc.updatedAt = new Date().toISOString();
        const serialized = JSON.stringify(record.doc, null, 2);

        await this.ensureFolderExists();
        await adapter.write(sidecarPath, serialized);

        record.lastDiskRaw = serialized;
        record.savedRevision = Math.max(record.savedRevision, targetRevision);
        if (record.revision > record.savedRevision) {
          record.status = "dirty";
        } else {
          record.status = "saved";
          record.lastError = undefined;
        }
        this.emit({ pdfPath: key, status: record.status });
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        record.status = "error";
        record.lastError = `Failed to save annotations: ${message}`;
        console.error("[PDF MCQ Annotator] Save failed:", sidecarPath, err);
        this.emit({ pdfPath: key, status: "error", error: record.lastError });
        return false;
      } finally {
        record.inFlightSave = false;
      }
    });
  }

  async retrySave(pdfPath: string): Promise<boolean> {
    const key = this.normalizePdfPath(pdfPath);
    const record = this.records.get(key);
    if (!record || record.corrupt || record.conflict) return false;
    if (record.revision <= record.savedRevision) {
      record.revision += 1;
    }
    return this.saveNow(key, record.doc);
  }

  async flushAll(): Promise<void> {
    const keys = Array.from(this.records.keys());
    for (const key of keys) {
      const record = this.records.get(key);
      if (!record) continue;
      if (record.timer !== null || record.revision > record.savedRevision) {
        await this.saveNow(key, record.doc);
      }
    }
    // Wait for any already-queued writes (including clean-up / renames) to finish
    const activeQueues = Array.from(this.queues.values());
    if (activeQueues.length > 0) {
      await Promise.allSettled(activeQueues);
    }
  }

  /**
   * Resolves a sync conflict without silently discarding either copy.
   */
  async resolveConflict(
    pdfPath: string,
    resolution: ConflictResolution
  ): Promise<{ ok: boolean; backupPath?: string; error?: string }> {
    const key = this.normalizePdfPath(pdfPath);
    return this.enqueue(key, async () => {
      const record = this.records.get(key);
      if (!record || !record.conflict) {
        return { ok: true };
      }
      const conflict = record.conflict;
      const adapter = this.app.vault.adapter;
      const sidecarPath = this.getSidecarPath(key);

      try {
        await this.ensureFolderExists();

        if (resolution === "use-disk") {
          if (!conflict.diskDoc) {
            return {
              ok: false,
              error: conflict.diskReason ?? "External version is not a valid annotation file.",
            };
          }
          // Back up local edits before discarding them
          const backupPath = formatBackupPath(sidecarPath, "local-backup");
          await adapter.write(backupPath, JSON.stringify(record.doc, null, 2));

          conflict.diskDoc.pdfPath = key;
          record.doc = conflict.diskDoc;
          record.lastDiskRaw = conflict.diskRaw;
          record.savedRevision = record.revision;
          record.conflict = null;
          record.corrupt = false;
          record.corruptRaw = null;
          record.status = "saved";
          record.lastError = undefined;
          this.emit({ pdfPath: key, status: "saved", reloaded: true });
          return { ok: true, backupPath };
        }

        if (resolution === "keep-both") {
          const backupPath = formatBackupPath(sidecarPath, "local-conflict");
          await adapter.write(backupPath, JSON.stringify(record.doc, null, 2));

          if (conflict.diskDoc) {
            conflict.diskDoc.pdfPath = key;
            record.doc = conflict.diskDoc;
            record.lastDiskRaw = conflict.diskRaw;
            record.savedRevision = record.revision;
            record.conflict = null;
            record.corrupt = false;
            record.corruptRaw = null;
            record.status = "saved";
            record.lastError = undefined;
            this.emit({ pdfPath: key, status: "saved", reloaded: true });
            return { ok: true, backupPath };
          }
          // Disk file was deleted/invalid; write local cleanly as primary after backing up disk if present
          if (conflict.diskRaw) {
            const diskBackup = formatBackupPath(sidecarPath, "external-backup");
            await adapter.write(diskBackup, conflict.diskRaw);
          }
          record.doc.pdfPath = key;
          record.doc.updatedAt = new Date().toISOString();
          const serialized = JSON.stringify(record.doc, null, 2);
          await adapter.write(sidecarPath, serialized);
          record.lastDiskRaw = serialized;
          record.savedRevision = record.revision;
          record.conflict = null;
          record.status = "saved";
          record.lastError = undefined;
          this.emit({ pdfPath: key, status: "saved" });
          return { ok: true, backupPath };
        }

        // keep-local: back up external file first if it existed
        let backupPath: string | undefined;
        if (conflict.diskRaw) {
          backupPath = formatBackupPath(sidecarPath, "external-backup");
          await adapter.write(backupPath, conflict.diskRaw);
        }
        record.doc.pdfPath = key;
        record.doc.updatedAt = new Date().toISOString();
        const serialized = JSON.stringify(record.doc, null, 2);
        await adapter.write(sidecarPath, serialized);
        record.lastDiskRaw = serialized;
        record.savedRevision = record.revision;
        record.conflict = null;
        record.corrupt = false;
        record.corruptRaw = null;
        record.status = "saved";
        record.lastError = undefined;
        this.emit({ pdfPath: key, status: "saved" });
        return { ok: true, backupPath };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        record.lastError = `Conflict resolution failed: ${message}`;
        return { ok: false, error: record.lastError };
      }
    });
  }

  /**
   * Preserves original corrupt bytes in a timestamped backup before resetting to empty.
   */
  async backupAndResetCorrupt(
    pdfPath: string
  ): Promise<{ ok: boolean; backupPath?: string; error?: string }> {
    const key = this.normalizePdfPath(pdfPath);
    return this.enqueue(key, async () => {
      const record = this.records.get(key);
      if (!record || !record.corrupt) return { ok: true };

      const sidecarPath = this.getSidecarPath(key);
      const adapter = this.app.vault.adapter;
      try {
        let backupPath: string | undefined;
        const diskExists = await adapter.exists(sidecarPath);
        if (diskExists) {
          const raw = record.corruptRaw ?? (await adapter.read(sidecarPath));
          backupPath = formatBackupPath(sidecarPath, "corrupt");
          await this.ensureFolderExists();
          await adapter.write(backupPath, raw);
          await adapter.remove(sidecarPath);
        }
        record.doc = createEmptyAnnotationDoc(key);
        record.lastDiskRaw = null;
        record.corrupt = false;
        record.corruptRaw = null;
        record.conflict = null;
        record.savedRevision = record.revision;
        record.status = "saved";
        record.lastError = undefined;
        this.emit({ pdfPath: key, status: "saved", reloaded: true });
        return { ok: true, backupPath };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message };
      }
    });
  }

  /**
   * Serialized, race-free PDF rename/move migration.
   * - Cancels pending old-path timers first and acquires both queues in sorted order.
   * - Preserves latest unsaved in-memory edits instead of overwriting with stale disk data.
   * - Never deletes oldSidecar until destination write succeeds and verifies.
   * - Handles destination conflicts without silently overwriting either copy.
   */
  async handlePdfRename(oldPath: string, newPath: string): Promise<RenameResult> {
    const oldKey = this.normalizePdfPath(oldPath);
    const newKey = this.normalizePdfPath(newPath);
    if (oldKey === newKey) {
      return { ok: true, migrated: false, conflict: false };
    }

    return this.enqueuePair(oldKey, newKey, async (): Promise<RenameResult> => {
      const adapter = this.app.vault.adapter;
      const oldSidecar = this.getSidecarPath(oldKey);
      const newSidecar = this.getSidecarPath(newKey);
      const oldRecord = this.records.get(oldKey);

      if (oldRecord) {
        this.clearTimer(oldRecord);
      }

      try {
        const oldDiskExists = await adapter.exists(oldSidecar);
        const newDiskExists =
          oldSidecar !== newSidecar ? await adapter.exists(newSidecar) : false;

        // Determine authoritative payload to write to newSidecar
        let payloadToWrite: string | null = null;
        let isRawCorruptCopy = false;

        if (oldRecord) {
          if (oldRecord.corrupt) {
            if (oldDiskExists) {
              payloadToWrite = oldRecord.corruptRaw ?? (await adapter.read(oldSidecar));
              isRawCorruptCopy = true;
            }
          } else if (oldRecord.revision > oldRecord.savedRevision) {
            oldRecord.doc.pdfPath = newKey;
            oldRecord.doc.updatedAt = new Date().toISOString();
            payloadToWrite = JSON.stringify(oldRecord.doc, null, 2);
          } else if (oldDiskExists) {
            const oldDiskRaw = await adapter.read(oldSidecar);
            if (oldDiskRaw !== oldRecord.lastDiskRaw) {
              // Preserve externally synced edits verbatim during rename
              payloadToWrite = oldDiskRaw;
              try {
                const parsed: unknown = JSON.parse(oldDiskRaw);
                const v = validateAnnotationDoc(parsed);
                if (v.ok && v.doc) {
                  v.doc.pdfPath = newKey;
                  v.doc.updatedAt = new Date().toISOString();
                  oldRecord.doc = v.doc;
                  payloadToWrite = JSON.stringify(v.doc, null, 2);
                } else {
                  isRawCorruptCopy = true;
                  oldRecord.corrupt = true;
                }
              } catch {
                isRawCorruptCopy = true;
                oldRecord.corrupt = true;
              }
            } else {
              oldRecord.doc.pdfPath = newKey;
              oldRecord.doc.updatedAt = new Date().toISOString();
              payloadToWrite = JSON.stringify(oldRecord.doc, null, 2);
            }
          }
        } else if (oldDiskExists) {
          const raw = await adapter.read(oldSidecar);
          try {
            const parsed: unknown = JSON.parse(raw);
            const validation = validateAnnotationDoc(parsed);
            if (validation.ok && validation.doc) {
              validation.doc.pdfPath = newKey;
              validation.doc.updatedAt = new Date().toISOString();
              payloadToWrite = JSON.stringify(validation.doc, null, 2);
            } else {
              payloadToWrite = raw;
              isRawCorruptCopy = true;
            }
          } catch {
            payloadToWrite = raw;
            isRawCorruptCopy = true;
          }
        }

        // Destination conflict: never blindly overwrite an existing distinct sidecar
        if (newDiskExists && payloadToWrite !== null) {
          const existingDestRaw = await adapter.read(newSidecar);
          if (existingDestRaw !== payloadToWrite) {
            await this.ensureFolderExists();
            const backupPath = formatBackupPath(newSidecar, "migrated-conflict");
            await adapter.write(backupPath, payloadToWrite);

            if (oldRecord) {
              const conflict = this.buildConflictInfo(newSidecar, existingDestRaw);
              this.records.delete(oldKey);
              oldRecord.pdfPath = newKey;
              oldRecord.doc.pdfPath = newKey;
              oldRecord.conflict = conflict;
              oldRecord.status = "conflict";
              oldRecord.lastError = `Destination already had annotations; incoming copy backed up to ${backupPath}.`;
              this.records.set(newKey, oldRecord);
              this.emit({
                pdfPath: newKey,
                status: "conflict",
                error: oldRecord.lastError,
                conflict,
              });
            }

            return {
              ok: false,
              migrated: false,
              conflict: true,
              backupPath,
              error: `Destination sidecar already exists; preserved both copies (backup: ${backupPath}).`,
            };
          }
        }

        if (payloadToWrite !== null && oldSidecar !== newSidecar) {
          await this.ensureFolderExists();
          await adapter.write(newSidecar, payloadToWrite);
          const verified = await adapter.exists(newSidecar);
          if (!verified) {
            throw new Error(`Destination sidecar verification failed: ${newSidecar}`);
          }
          if (oldDiskExists) {
            await adapter.remove(oldSidecar);
          }
        }

        if (oldRecord) {
          this.records.delete(oldKey);
          oldRecord.pdfPath = newKey;
          oldRecord.doc.pdfPath = newKey;
          if (payloadToWrite !== null && !isRawCorruptCopy) {
            oldRecord.lastDiskRaw = payloadToWrite;
            oldRecord.savedRevision = oldRecord.revision;
            oldRecord.status = "saved";
            oldRecord.lastError = undefined;
          } else if (isRawCorruptCopy) {
            oldRecord.lastDiskRaw = payloadToWrite;
            oldRecord.corruptRaw = payloadToWrite;
          }
          this.records.set(newKey, oldRecord);
          this.emit({ pdfPath: newKey, status: oldRecord.status, reloaded: true });
        }

        return { ok: true, migrated: payloadToWrite !== null, conflict: false };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[PDF MCQ Annotator] Failed to migrate sidecar on rename:", err);
        if (oldRecord) {
          oldRecord.status = "error";
          oldRecord.lastError = `Rename migration failed: ${message}`;
          this.emit({ pdfPath: oldKey, status: "error", error: oldRecord.lastError });
        }
        return { ok: false, migrated: false, conflict: false, error: message };
      }
    });
  }

  /**
   * Explicitly validates and migrates all sidecars from the current folder to newFolder.
   * Uses two-phase copy + verify + rollback on failure, and refuses silent overwrites on collision.
   */
  async migrateStorageFolder(
    rawNewFolder: string
  ): Promise<FolderMigrationResult> {
    const fromFolder = this.getStorageFolder();
    const validation = validateStorageFolder(rawNewFolder, this.app.vault.configDir);
    if (!validation.ok) {
      return {
        ok: false,
        fromFolder,
        toFolder: rawNewFolder,
        moved: 0,
        conflicts: [],
        rolledBack: false,
        error: validation.error,
      };
    }

    const toFolder = validation.normalized;
    if (toFolder === fromFolder) {
      return {
        ok: true,
        fromFolder,
        toFolder,
        moved: 0,
        conflicts: [],
        rolledBack: false,
      };
    }

    await this.flushAll();

    // Refuse migration if any in-memory doc is dirty/error/conflict
    for (const rec of this.records.values()) {
      if (rec.conflict) {
        return {
          ok: false,
          fromFolder,
          toFolder,
          moved: 0,
          conflicts: [],
          rolledBack: false,
          error: `Resolve sync conflict for "${rec.pdfPath}" before migrating folders.`,
        };
      }
      if (rec.revision > rec.savedRevision) {
        return {
          ok: false,
          fromFolder,
          toFolder,
          moved: 0,
          conflicts: [],
          rolledBack: false,
          error: `Save failed for "${rec.pdfPath}"; fix it before migrating folders.`,
        };
      }
    }

    const adapter = this.app.vault.adapter;
    const oldExists = await adapter.exists(fromFolder);
    if (!oldExists) {
      return {
        ok: true,
        fromFolder,
        toFolder,
        moved: 0,
        conflicts: [],
        rolledBack: false,
      };
    }

    const listed = await adapter.list(fromFolder);
    const jsonFiles = listed.files.filter((f) => f.toLowerCase().endsWith(".json"));
    if (jsonFiles.length === 0) {
      return {
        ok: true,
        fromFolder,
        toFolder,
        moved: 0,
        conflicts: [],
        rolledBack: false,
      };
    }

    // Phase 1: preflight collisions before mutating anything
    const plan: Array<{ src: string; dest: string; content: string; alreadyIdentical: boolean }> = [];
    const conflicts: string[] = [];

    for (const src of jsonFiles) {
      const fileName = src.split("/").pop();
      if (!fileName) continue;
      const dest = normalizePath(`${toFolder}/${fileName}`);
      const content = await adapter.read(src);
      const destExists = await adapter.exists(dest);
      if (destExists) {
        const destContent = await adapter.read(dest);
        if (destContent !== content) {
          conflicts.push(dest);
          continue;
        }
        plan.push({ src, dest, content, alreadyIdentical: true });
      } else {
        plan.push({ src, dest, content, alreadyIdentical: false });
      }
    }

    if (conflicts.length > 0) {
      return {
        ok: false,
        fromFolder,
        toFolder,
        moved: 0,
        conflicts,
        rolledBack: false,
        error: `Destination folder already contains ${conflicts.length} conflicting file(s). Migration aborted safely.`,
      };
    }

    // Phase 2: copy & verify; roll back newly created destination files on any failure
    const createdDests: string[] = [];
    try {
      await this.ensureFolderExists(toFolder);
      for (const item of plan) {
        if (item.alreadyIdentical) continue;
        await adapter.write(item.dest, item.content);
        createdDests.push(item.dest);
        const written = await adapter.read(item.dest);
        if (written !== item.content) {
          throw new Error(`Verification mismatch for ${item.dest}`);
        }
      }
    } catch (err) {
      for (const created of createdDests) {
        try {
          if (await adapter.exists(created)) {
            await adapter.remove(created);
          }
        } catch {
          // Best-effort rollback cleanup
        }
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        fromFolder,
        toFolder,
        moved: 0,
        conflicts: [],
        rolledBack: true,
        error: `Migration failed and was rolled back: ${message}`,
      };
    }

    // Phase 3: remove old copies only after every destination verified
    for (const item of plan) {
      if (await adapter.exists(item.src)) {
        await adapter.remove(item.src);
      }
    }

    return {
      ok: true,
      fromFolder,
      toFolder,
      moved: plan.length,
      conflicts: [],
      rolledBack: false,
    };
  }

  /**
   * Builds a Markdown summary of MCQ counts and all mistake text notes with PDF page deep links.
   */
  buildMistakeNotesMarkdown(
    pdfPath: string,
    doc: AnnotationDoc,
    shapes: ShapeDef[]
  ): string {
    const normalizedPdf = this.normalizePdfPath(pdfPath);
    const fileName = normalizedPdf.split("/").pop() || normalizedPdf;
    const shapeMap = new Map<string, ShapeDef>((shapes || []).map((s) => [s.id, s]));
    const pageNums = Object.keys(doc.pages || {})
      .map(Number)
      .filter((n) => Number.isFinite(n))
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
    lines.push(`- **Source PDF:** [[${normalizedPdf}]]`);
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
      lines.push(`## Page ${p} — [[${normalizedPdf}#page=${p}|Jump to Page ${p}]]`);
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

  /**
   * Finds a collision-safe sibling Markdown export path (e.g., "... (2).md").
   */
  getNextAvailableExportPath(baseExportPath: string): string {
    const normalized = normalizePath(baseExportPath);
    if (!this.app.vault.getAbstractFileByPath(normalized)) {
      return normalized;
    }
    const stem = normalized.replace(/\.md$/i, "");
    for (let i = 2; i <= 999; i++) {
      const candidate = normalizePath(`${stem} (${i}).md`);
      if (!this.app.vault.getAbstractFileByPath(candidate)) {
        return candidate;
      }
    }
    return normalizePath(`${stem} (${makeTimestampSuffix()}).md`);
  }
}
