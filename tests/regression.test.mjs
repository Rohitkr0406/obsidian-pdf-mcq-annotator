import assert from "node:assert/strict";
import Module from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

// ============================================================================
// Lightweight DOM + Obsidian mock harness (zero external dependencies)
// ============================================================================

class FakeClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }
  _syncFromAttr(val) {
    this.set = new Set((val || "").split(/\s+/).filter(Boolean));
  }
  _syncToAttr() {
    this.el._className = Array.from(this.set).join(" ");
  }
  add(...names) {
    for (const n of names) if (n) this.set.add(n);
    this._syncToAttr();
  }
  remove(...names) {
    for (const n of names) this.set.delete(n);
    this._syncToAttr();
  }
  toggle(name, force) {
    const add = force !== undefined ? Boolean(force) : !this.set.has(name);
    if (add) this.set.add(name);
    else this.set.delete(name);
    this._syncToAttr();
    return add;
  }
  contains(name) {
    return this.set.has(name);
  }
}

function makeStyleProxy() {
  const map = new Map();
  const base = {
    removeProperty: (name) => map.delete(name),
    getPropertyValue: (name) => map.get(name) ?? "",
  };
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return map.get(prop) ?? "";
    },
    set(_target, prop, value) {
      map.set(prop, String(value));
      return true;
    },
  });
}

class FakeElement {
  constructor(tagName, ns = null, ownerDocument = null) {
    this.tagName = ns ? tagName : tagName.toUpperCase();
    this.nodeType = 1;
    this.namespaceURI = ns;
    this.ownerDocument = ownerDocument;
    this.attributes = [];
    this._attrMap = new Map();
    this.childNodes = [];
    this.parentElement = null;
    this.dataset = {};
    this._className = "";
    this.classList = new FakeClassList(this);
    this.style = makeStyleProxy();
    this._listeners = new Map();
    this._textContent = "";
    this._innerText = "";
    this.contentEditable = "false";
    this.isContentEditable = false;
    this.title = "";
    this.value = "";
    this.offsetWidth = 320;
    this.offsetHeight = 36;
    this.clientWidth = 960;
    this.clientHeight = 700;
  }
  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }
  get className() {
    return this._className;
  }
  set className(val) {
    this._className = String(val || "");
    this.classList._syncFromAttr(this._className);
  }
  get textContent() {
    if (this.childNodes.length === 0) return this._textContent;
    return this.childNodes.map((c) => c.textContent || "").join("");
  }
  set textContent(val) {
    this._textContent = String(val || "");
    this._innerText = this._textContent;
    this.childNodes = [];
  }
  get innerText() {
    return this._innerText || this.textContent;
  }
  set innerText(val) {
    this._innerText = String(val || "");
    this._textContent = this._innerText;
  }
  setAttribute(name, val) {
    const str = String(val);
    this._attrMap.set(name, str);
    const existing = this.attributes.find((a) => a.name === name);
    if (existing) existing.value = str;
    else this.attributes.push({ name, value: str });
    if (name === "class") this.className = str;
    if (name === "data-page-number") this.dataset.pageNumber = str;
  }
  getAttribute(name) {
    return this._attrMap.has(name) ? this._attrMap.get(name) : null;
  }
  appendChild(child) {
    if (!child) return child;
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }
  remove() {
    if (this.parentElement) this.parentElement.removeChild(this);
  }
  replaceChildren(...nodes) {
    for (const c of this.childNodes) c.parentElement = null;
    this.childNodes = [];
    for (const n of nodes) this.appendChild(n);
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const arr = this._listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx !== -1) arr.splice(idx, 1);
  }
  dispatchEvent(ev) {
    ev.target = ev.target ?? this;
    const arr = Array.from(this._listeners.get(ev.type) ?? []);
    for (const fn of arr) fn(ev);
  }
  focus() {}
  blur() {
    this.dispatchEvent({ type: "blur", relatedTarget: null });
  }
  contains(el) {
    let cur = el;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 800, bottom: 1000, width: 800, height: 1000 };
  }
  _matches(sel) {
    if (sel.includes(",")) return sel.split(",").some((s) => this._matches(s.trim()));
    if (sel === ".page[data-page-number]") {
      return this.classList.contains("page") && this.getAttribute("data-page-number") !== null;
    }
    if (sel === '[contenteditable="true"]') {
      return this.contentEditable === "true" || this.isContentEditable;
    }
    if (sel.startsWith(".")) return this.classList.contains(sel.slice(1));
    const m = sel.match(/^\[([a-zA-Z0-9-]+)="([^"]*)"\]$/);
    if (m) {
      const attr = m[1];
      if (attr.startsWith("data-")) {
        const camel = attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (this.dataset[camel] === m[2]) return true;
      }
      return this.getAttribute(attr) === m[2];
    }
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }
  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur._matches && cur._matches(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (node) => {
      for (const c of node.childNodes || []) {
        if (c.nodeType === 1) {
          if (c._matches(sel)) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

class FakeTextNode {
  constructor(text, ownerDocument = null) {
    this.nodeType = 3;
    this.textContent = text;
    this.ownerDocument = ownerDocument;
    this.parentElement = null;
  }
}

class FakeDOMParser {
  parseFromString(str) {
    const parseAttrs = (raw) => {
      const attrs = [];
      const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let m;
      while ((m = re.exec(raw)) !== null) {
        attrs.push({ name: m[1], value: m[3] !== undefined ? m[3] : m[4] });
      }
      return attrs;
    };
    const rootDoc = new FakeElement("doc");
    const stack = [rootDoc];
    const tokenRe = /<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g;
    let m;
    while ((m = tokenRe.exec(str)) !== null) {
      const isClose = m[1] === "/";
      const tag = m[2];
      const attrStr = m[3];
      const selfClose = m[4] === "/";
      if (isClose) {
        if (stack.length > 1) stack.pop();
      } else {
        const el = new FakeElement(tag, "http://www.w3.org/2000/svg");
        for (const a of parseAttrs(attrStr)) el.setAttribute(a.name, a.value);
        stack[stack.length - 1].appendChild(el);
        if (!selfClose) stack.push(el);
      }
    }
    const firstEl = rootDoc.childNodes.find((n) => n.nodeType === 1) || null;
    return {
      documentElement: firstEl,
      querySelector(sel) {
        return firstEl ? firstEl.querySelector(sel) : null;
      },
    };
  }
}

function createFakeWindowAndDoc(label = "main") {
  const listeners = new Map();
  const docListeners = new Map();
  const doc = {
    label,
    visibilityState: "visible",
    defaultView: null,
    createElement: (tag) => new FakeElement(tag, null, doc),
    createElementNS: (ns, tag) => new FakeElement(tag, ns, doc),
    createTextNode: (t) => new FakeTextNode(t, doc),
    createRange: () => ({ selectNodeContents() {}, collapse() {} }),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx !== -1) arr.splice(idx, 1);
    },
  };
  const win = {
    label,
    DOMParser: FakeDOMParser,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    requestAnimationFrame: (fn) => fn(),
    getComputedStyle: () => ({ position: "static" }),
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    _listenerCount: (type) => (listeners.get(type) ?? []).length,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx !== -1) arr.splice(idx, 1);
    },
    dispatchEvent(ev) {
      const arr = Array.from(listeners.get(ev.type) ?? []);
      for (const fn of arr) fn(ev);
    },
  };
  doc.defaultView = win;
  return { doc, win };
}

const mainEnv = createFakeWindowAndDoc("main");
globalThis.activeDocument = mainEnv.doc;
globalThis.window = mainEnv.win;
globalThis.DOMParser = FakeDOMParser;
globalThis.Element = FakeElement;
globalThis.HTMLElement = FakeElement;
globalThis.SVGSVGElement = FakeElement;
globalThis.MutationObserver = class {
  observe() {}
  disconnect() {}
};
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};

const notices = [];
const modalHooks = [];

class FakeTFile {
  constructor(p) {
    this.path = p;
  }
}
class FakeFileView {}
class FakePlugin {
  constructor(app) {
    this.app = app;
  }
  addSettingTab() {}
  addRibbonIcon() {}
  addCommand() {}
  registerEvent() {}
}
class FakePluginSettingTab {}
class FakeSetting {}
class FakeModal {
  constructor(app) {
    this.app = app;
  }
  open() {
    modalHooks.push(this);
  }
  close() {}
}
class FakeNotice {
  constructor(msg) {
    this.msg = msg;
    notices.push(msg);
  }
}

const normalizePath = (p) =>
  String(p || "")
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");

// Intercept "obsidian" require for bundled TypeScript modules
const origLoad = Module._load;
Module._load = function (request) {
  if (request === "obsidian") {
    return {
      Plugin: FakePlugin,
      PluginSettingTab: FakePluginSettingTab,
      Setting: FakeSetting,
      Modal: FakeModal,
      Notice: FakeNotice,
      FileView: FakeFileView,
      TFile: FakeTFile,
      normalizePath,
    };
  }
  return origLoad.apply(this, arguments);
};

// Bundle src modules in-memory with esbuild (zero extra files written)
function loadTsModules() {
  const entry = `
    export * as constants from "./constants.ts";
    export * as renderer from "./renderer.ts";
    export * as storage from "./storage.ts";
    export * as pdfSession from "./pdfSession.ts";
    export { default as PluginClass } from "./main.ts";
  `;
  const result = esbuild.buildSync({
    stdin: {
      contents: entry,
      resolveDir: path.join(repoRoot, "src"),
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["obsidian"],
    write: false,
  });
  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", result.outputFiles[0].text);
  const localRequire = (id) => Module._load(id, mod, false);
  fn(localRequire, mod, mod.exports);
  return mod.exports;
}

function createFakeApp(configDir = ".obsidian") {
  const files = new Map();
  const dirs = new Set();
  const stats = { writes: 0, reads: 0, removes: 0 };
  let writeHook = null;
  let readHook = null;
  const events = new Map();

  const emit = (name, ...args) => {
    for (const cb of events.get(name) ?? []) cb(...args);
  };

  return {
    _files: files,
    _dirs: dirs,
    _stats: stats,
    _setWriteHook: (fn) => {
      writeHook = fn;
    },
    _setReadHook: (fn) => {
      readHook = fn;
    },
    _emit: emit,
    workspace: {
      _mostRecentLeaf: null,
      _leaves: [],
      getMostRecentLeaf() {
        return this._mostRecentLeaf;
      },
      getLeavesOfType() {
        return this._leaves;
      },
      on(name, cb) {
        if (!events.has(name)) events.set(name, []);
        events.get(name).push(cb);
        return { name, cb };
      },
      onLayoutReady(cb) {
        cb();
      },
    },
    vault: {
      configDir,
      adapter: {
        exists: async (p) => files.has(p) || dirs.has(p),
        mkdir: async (p) => dirs.add(p),
        read: async (p) => {
          stats.reads++;
          if (readHook) await readHook(p);
          if (!files.has(p)) throw new Error(`ENOENT: ${p}`);
          return files.get(p);
        },
        write: async (p, content) => {
          stats.writes++;
          if (writeHook) await writeHook(p, content);
          files.set(p, content);
        },
        remove: async (p) => {
          stats.removes++;
          files.delete(p);
        },
        list: async (folder) => {
          const prefix = folder ? `${folder}/` : "";
          const outFiles = [];
          const outFolders = [];
          for (const f of files.keys()) {
            if (f.startsWith(prefix) && !f.slice(prefix.length).includes("/")) {
              outFiles.push(f);
            }
          }
          for (const d of dirs.values()) {
            if (d.startsWith(prefix) && !d.slice(prefix.length).includes("/")) {
              outFolders.push(d);
            }
          }
          return { files: outFiles, folders: outFolders };
        },
      },
      getAbstractFileByPath: (p) => (files.has(p) ? new FakeTFile(p) : null),
      read: async (f) => {
        stats.reads++;
        return files.get(f.path);
      },
      modify: async (f, content) => {
        stats.writes++;
        files.set(f.path, content);
      },
      create: async (p, content) => {
        stats.writes++;
        files.set(p, content);
        return new FakeTFile(p);
      },
      on(name, cb) {
        if (!events.has(name)) events.set(name, []);
        events.get(name).push(cb);
        return { name, cb };
      },
    },
  };
}

function makePdfLeaf(filePath, docEnv = mainEnv) {
  const containerEl = new FakeElement("div", null, docEnv.doc);
  const pageEl = new FakeElement("div", null, docEnv.doc);
  pageEl.className = "page";
  pageEl.setAttribute("data-page-number", "1");
  containerEl.appendChild(pageEl);
  const view = Object.assign(new FakeFileView(), {
    containerEl,
    file: new FakeTFile(filePath),
  });
  return { leaf: { view }, containerEl, pageEl };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ============================================================================
// Regression Test Suite
// ============================================================================

async function main() {
  const { constants, renderer, storage, pdfSession, PluginClass } = loadTsModules();
  const { DEFAULT_SETTINGS, deepClone } = constants;
  const { renderShapeInto } = renderer;
  const {
    AnnotationStorage,
    EXPORT_START_MARKER,
    EXPORT_END_MARKER,
    hasExportMarkers,
    replaceMarkedExportSection,
    validateAnnotationDoc,
    validateStorageFolder,
  } = storage;
  const { PdfAnnotationSession } = pdfSession;

  let passed = 0;
  async function test(name, fn) {
    notices.length = 0;
    modalHooks.length = 0;
    await fn();
    passed++;
    console.log(`PASS ${passed}: ${name}`);
  }

  // 1. P0: Rename/move races & unsaved edits preservation
  await test("PDF rename reconciles pending debounced save and never recreates old sidecar", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const oldPdf = "math/algebra.pdf";
    const newPdf = "archive/algebra-renamed.pdf";
    const oldSidecar = store.getSidecarPath(oldPdf);
    const newSidecar = store.getSidecarPath(newPdf);

    const doc = await store.load(oldPdf);
    doc.pages["1"] = { stamps: [{ id: "s1", shapeId: "tick", x: 0.1, y: 0.2, size: 24, color: "#22c55e", strokeWidth: 0, opacity: 1, rotation: 0, shapeSnapshot: { type: "svg-path", path: "M0 0", svgCode: "", symbol: "", viewBox: "0 0 24 24", fill: "currentColor" } }], texts: [], strokes: [] };
    store.scheduleSave(oldPdf, doc);

    // Rename immediately while debounced timer is still pending!
    const res = await store.handlePdfRename(oldPdf, newPdf);
    assert.equal(res.ok, true);
    assert.equal(res.migrated, true);
    assert.equal(app._files.has(newSidecar), true, "new sidecar must exist with unsaved edits");
    assert.equal(app._files.has(oldSidecar), false, "old sidecar must not exist");

    // Wait longer than debounce window to confirm old timer never fires
    await sleep(420);
    assert.equal(app._files.has(oldSidecar), false, "old sidecar must not be recreated by stale timer");
    const migrated = JSON.parse(app._files.get(newSidecar));
    assert.equal(migrated.pdfPath, newPdf);
    assert.equal(migrated.pages["1"].stamps.length, 1);
  });

  await test("PDF rename handles destination conflict without deleting either copy", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const oldPdf = "a.pdf";
    const newPdf = "b.pdf";
    const oldSidecar = store.getSidecarPath(oldPdf);
    const newSidecar = store.getSidecarPath(newPdf);

    const existingDest = JSON.stringify({ version: 1, pdfPath: newPdf, updatedAt: "2026-01-01", pages: { "1": { stamps: [], texts: [{ id: "t-dest", x: 0.1, y: 0.1, width: 0.2, text: "KEEP DEST" }], strokes: [] } } });
    app._dirs.add(".pdf-mcq-annotations");
    app._files.set(newSidecar, existingDest);

    const doc = await store.load(oldPdf);
    doc.pages["1"] = { stamps: [], texts: [{ id: "t-src", x: 0.2, y: 0.2, width: 0.2, text: "KEEP SRC", fontFamily: "hand", fontSize: 16, color: "#ef4444", backgroundColor: "#fef3c7", bgTransparent: false, bgOpacity: 0.9, borderColor: "#f59e0b", borderStyle: "solid", borderWidth: 1.5, borderRadius: 6, textAlign: "left", bold: false, italic: false, opacity: 1, padding: 8 }], strokes: [] };
    store.markDirty(oldPdf, doc);
    await store.saveNow(oldPdf, doc);

    const res = await store.handlePdfRename(oldPdf, newPdf);
    assert.equal(res.ok, false);
    assert.equal(res.conflict, true);
    assert.ok(res.backupPath && app._files.has(res.backupPath), "incoming copy must be backed up");
    assert.equal(app._files.get(newSidecar), existingDest, "destination must not be overwritten");
    assert.equal(app._files.has(oldSidecar), true, "old sidecar must not be deleted on conflict");
  });

  await test("PDF rename failure preserves source sidecar and rolls back cache cleanly", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const oldPdf = "src.pdf";
    const newPdf = "dest.pdf";
    const oldSidecar = store.getSidecarPath(oldPdf);

    const doc = await store.load(oldPdf);
    doc.pages["1"] = { stamps: [], texts: [], strokes: [{ id: "sk1", tool: "pen", color: "#000", width: 2, opacity: 1, points: [[0.1, 0.1], [0.2, 0.2]] }] };
    store.markDirty(oldPdf, doc);
    await store.saveNow(oldPdf, doc);

    app._setWriteHook(async (p) => {
      if (p === store.getSidecarPath(newPdf)) throw new Error("Disk full");
    });

    const res = await store.handlePdfRename(oldPdf, newPdf);
    assert.equal(res.ok, false);
    assert.equal(app._files.has(oldSidecar), true, "source sidecar must stay intact");
    assert.equal(store.getStatus(oldPdf), "error");
  });

  await test("Folder rename migrates multiple PDFs cleanly without racing", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const paths = ["old/1.pdf", "old/2.pdf", "old/sub/3.pdf"];
    for (const p of paths) {
      const d = await store.load(p);
      d.pages["1"] = { stamps: [], texts: [], strokes: [{ id: `sk_${p}`, tool: "pen", color: "#00f", width: 2, opacity: 1, points: [[0, 0], [0.5, 0.5]] }] };
      store.markDirty(p, d);
      await store.saveNow(p, d);
    }
    await Promise.all(paths.map((p) => store.handlePdfRename(p, p.replace(/^old\//, "new/"))));
    for (const p of paths) {
      assert.equal(app._files.has(store.getSidecarPath(p)), false);
      assert.equal(app._files.has(store.getSidecarPath(p.replace(/^old\//, "new/"))), true);
    }
  });

  // 2. P0: Deduplicated loads, clean open/close, sync conflict handling
  await test("Concurrent load() calls deduplicate and return the same shared document instance", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const p = "shared.pdf";
    const [d1, d2, d3] = await Promise.all([store.load(p), store.load(p), store.load(p)]);
    assert.strictEqual(d1, d2);
    assert.strictEqual(d2, d3);
  });

  await test("Read-only open and close never writes sidecar file", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const { leaf } = makePdfLeaf("readonly.pdf");
    const plugin = { app, pluginSettings: settings, storage: store, saveSettings: async () => {} };
    const session = new PdfAnnotationSession(plugin, leaf, leaf.view.file);
    await session.init();
    session.destroy();
    await store.flushAll();
    assert.equal(app._stats.writes, 0, "clean open/close must never write to disk");
  });

  await test("External sync while clean reloads; while dirty triggers conflict and preserves both copies", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const p = "sync.pdf";
    const sidecar = store.getSidecarPath(p);

    const doc = await store.load(p);
    doc.pages["1"] = { stamps: [], texts: [{ id: "t1", x: 0.1, y: 0.1, width: 0.2, text: "v1", fontFamily: "hand", fontSize: 16, color: "#000", backgroundColor: "#fff", bgTransparent: false, bgOpacity: 1, borderColor: "#000", borderStyle: "solid", borderWidth: 1, borderRadius: 4, textAlign: "left", bold: false, italic: false, opacity: 1, padding: 8 }], strokes: [] };
    store.markDirty(p, doc);
    await store.saveNow(p, doc);

    // External update while clean -> silently reloaded
    const externalClean = JSON.stringify({ version: 1, pdfPath: p, updatedAt: "2026-12-30T00:00:00Z", pages: { "1": { stamps: [], texts: [{ id: "t-ext", x: 0.2, y: 0.2, width: 0.2, text: "from-phone" }], strokes: [] } } });
    app._files.set(sidecar, externalClean);
    const cleanCheck = await store.checkForExternalChange(p);
    assert.equal(cleanCheck, "reloaded");
    const refreshed = await store.load(p);
    assert.equal(refreshed.pages["1"].texts[0].text, "from-phone");

    // Local dirty edit + external change -> conflict!
    refreshed.pages["1"].texts[0].text = "local-edit";
    store.markDirty(p, refreshed);
    const externalDirty = JSON.stringify({ version: 1, pdfPath: p, updatedAt: "2026-12-30T00:05:00Z", pages: { "1": { stamps: [], texts: [{ id: "t-ext-2", x: 0.3, y: 0.3, width: 0.2, text: "from-tablet" }], strokes: [] } } });
    app._files.set(sidecar, externalDirty);

    const saved = await store.saveNow(p, refreshed);
    assert.equal(saved, false, "save must refuse to silently overwrite external edit");
    assert.equal(store.getStatus(p), "conflict");
    assert.equal(app._files.get(sidecar), externalDirty, "external version untouched until resolved");

    // Resolve with keep-both -> local backup created, disk version loaded
    const res = await store.resolveConflict(p, "keep-both");
    assert.equal(res.ok, true);
    assert.ok(res.backupPath && app._files.has(res.backupPath));
    assert.ok(app._files.get(res.backupPath).includes("local-edit"));
    assert.equal(store.getStatus(p), "saved");
  });

  // 3. P0: Corrupt sidecars & failed writes
  await test("Corrupt sidecars and unsupported versions are rejected and never overwritten", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const p = "corrupt.pdf";
    const sidecar = store.getSidecarPath(p);
    const origRaw = "{broken json!!!";
    app._dirs.add(".pdf-mcq-annotations");
    app._files.set(sidecar, origRaw);

    const loadedDoc = await store.load(p);
    assert.equal(store.isCorrupt(p), true);
    assert.equal(store.getStatus(p), "corrupt");

    // Attempted save must refuse to overwrite original corrupt bytes
    const ok = await store.saveNow(p, loadedDoc);
    assert.equal(ok, false);
    assert.equal(app._files.get(sidecar), origRaw, "original corrupt bytes must remain untouched");

    // Unsupported version validation
    assert.equal(validateAnnotationDoc({ version: 2, pages: {} }).ok, false);
    assert.equal(validateAnnotationDoc({ version: 1, pages: { "1": { stamps: "nope" } } }).ok, false);
    assert.equal(validateAnnotationDoc({ version: 1, pages: { "1": { strokes: [{ id: "s", tool: "pen", points: [["bad", 0]] }] } } }).ok, false);
    // v1.0.2 backward compatibility (preserves extra unknown fields)
    const v1 = validateAnnotationDoc({ version: 1, pdfPath: "x.pdf", updatedAt: "2026-01-01", customMeta: "keep", pages: { "1": { stamps: [{ id: "a", shapeId: "tick", x: 0.1, y: 0.2, extra: 42 }] } } });
    assert.equal(v1.ok, true);
    assert.equal(v1.doc.customMeta, "keep");
    assert.equal(v1.doc.pages["1"].stamps[0].extra, 42);

    // Explicit backup & reset preserves corrupt file bytes
    const recovered = await store.backupAndResetCorrupt(p);
    assert.equal(recovered.ok, true);
    assert.ok(recovered.backupPath && app._files.get(recovered.backupPath) === origRaw);
    assert.equal(store.isCorrupt(p), false);
  });

  await test("Failed write sets error status, keeps dirty flag, and retrySave recovers cleanly", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const p = "retry.pdf";
    const doc = await store.load(p);
    doc.pages["1"] = { stamps: [], texts: [], strokes: [{ id: "k", tool: "pen", color: "#000", width: 2, opacity: 1, points: [[0.1, 0.1]] }] };
    store.markDirty(p, doc);

    let fail = true;
    app._setWriteHook(async () => {
      if (fail) throw new Error("Simulated IO error");
    });
    assert.equal(await store.saveNow(p, doc), false);
    assert.equal(store.getStatus(p), "error");
    assert.equal(store.isDirty(p), true);

    fail = false;
    assert.equal(await store.retrySave(p), true);
    assert.equal(store.getStatus(p), "saved");
    assert.equal(store.isDirty(p), false);
  });

  // 4. P0: Folder migration & non-destructive Markdown export
  await test("Folder validation rejects unsafe paths and respects custom configDir", async () => {
    assert.equal(validateStorageFolder("", ".obsidian").ok, false);
    assert.equal(validateStorageFolder("../outside", ".obsidian").ok, false);
    assert.equal(validateStorageFolder("C:/temp/ann", ".obsidian").ok, false);
    assert.equal(validateStorageFolder(".obsidian/ann", ".obsidian").ok, false);
    assert.equal(validateStorageFolder(".obsidian-alt/ann", ".obsidian-alt").ok, false);
    assert.equal(validateStorageFolder("notes/pdf-ann", ".obsidian-alt").ok, true);
  });

  await test("migrateStorageFolder detects collisions, rolls back on failure, and migrates cleanly", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    app._dirs.add(".pdf-mcq-annotations");
    app._dirs.add("new-ann");
    app._files.set(".pdf-mcq-annotations/a__12345678.json", JSON.stringify({ version: 1, pdfPath: "a.pdf", pages: {} }));
    app._files.set("new-ann/a__12345678.json", JSON.stringify({ version: 1, pdfPath: "a.pdf", pages: { "1": {} } }));

    // Collision aborts safely
    const col = await store.migrateStorageFolder("new-ann");
    assert.equal(col.ok, false);
    assert.equal(col.conflicts.length, 1);
    assert.equal(app._files.has(".pdf-mcq-annotations/a__12345678.json"), true);

    // Mid-migration failure rolls back newly written files
    app._files.set(".pdf-mcq-annotations/b__87654321.json", '{"version":1,"pages":{}}');
    let count = 0;
    app._setWriteHook(async () => {
      if (++count === 2) throw new Error("Write error mid-migration");
    });
    const rb = await store.migrateStorageFolder("clean-ann");
    assert.equal(rb.ok, false);
    assert.equal(rb.rolledBack, true);
    assert.equal(app._files.has("clean-ann/a__12345678.json"), false, "rollback must delete partial copy");
    assert.equal(app._files.has(".pdf-mcq-annotations/a__12345678.json"), true);

    // Clean migration succeeds
    app._setWriteHook(null);
    const ok = await store.migrateStorageFolder("clean-ann");
    assert.equal(ok.ok, true);
    assert.equal(ok.moved, 2);
    assert.equal(app._files.has("clean-ann/a__12345678.json"), true);
    assert.equal(app._files.has("clean-ann/b__87654321.json"), true);
    assert.equal(app._files.has(".pdf-mcq-annotations/a__12345678.json"), false);
  });

  await test("Markdown export preserves handwritten notes and handles duplicate PDF basenames", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const existing = `My intro notes\n\n${EXPORT_START_MARKER}\nold generated\n${EXPORT_END_MARKER}\n\nMy footer notes`;
    assert.equal(hasExportMarkers(existing), true);
    const updated = replaceMarkedExportSection(existing, "# New summary\n- item");
    assert.ok(updated.startsWith("My intro notes\n\n"));
    assert.ok(updated.includes("# New summary\n- item"));
    assert.ok(!updated.includes("old generated"));
    assert.ok(updated.endsWith("My footer notes"));

    // Duplicate basenames in distinct folders produce distinct paths & full-path links
    const d1 = await store.load("folderA/quiz.pdf");
    d1.pages["2"] = { stamps: [], texts: [{ id: "t1", x: 0.1, y: 0.1, width: 0.2, text: "Note A", fontFamily: "hand", fontSize: 16, color: "#000", backgroundColor: "#fff", bgTransparent: false, bgOpacity: 1, borderColor: "#000", borderStyle: "solid", borderWidth: 1, borderRadius: 4, textAlign: "left", bold: false, italic: false, opacity: 1, padding: 8 }], strokes: [] };
    const mdA = store.buildMistakeNotesMarkdown("folderA/quiz.pdf", d1, settings.shapes);
    assert.ok(mdA.includes("[[folderA/quiz.pdf#page=2|Jump to Page 2]]"));

    // Unmarked existing file uses explicit conflict choice ("new-copy")
    const { leaf } = makePdfLeaf("folderA/quiz.pdf");
    const plugin = { app, pluginSettings: settings, storage: store, saveSettings: async () => {} };
    const session = new PdfAnnotationSession(plugin, leaf, leaf.view.file);
    await session.init();
    const baseExport = "folderA/quiz - MCQ Review Notes.md";
    app._files.set(baseExport, "Handwritten untouched notes");
    await session.exportMistakeNotes("new-copy");
    assert.equal(app._files.get(baseExport), "Handwritten untouched notes");
    assert.ok(app._files.has("folderA/quiz - MCQ Review Notes (2).md"));
    session.destroy();
  });

  // 5. P1: Strict SVG allowlist & ownerDocument compatibility
  await test("Strict SVG allowlist blocks unsafe elements/attrs/CSS/external refs and scopes valid gradients", async () => {
    const popout = createFakeWindowAndDoc("popout");
    const host = popout.doc.createElement("div");

    // Malicious SVG payload
    renderShapeInto(host, {
      type: "svg-code",
      svgCode:
        '<svg viewBox="0 0 24 24" style="background:url(https://evil.example/x)"><script>alert(1)</script><foreignObject><div>bad</div></foreignObject><a href="https://evil.example"><path d="M0 0"/></a><image href="https://evil.example/a.png"/><use href="#x"/><path d="M1 1 L9 9" fill="url(https://evil.example/g)" stroke="url(#missing)" onclick="alert(2)"/></svg>',
      color: "#22c55e",
    });
    const badSvg = host.querySelector("svg");
    assert.ok(badSvg);
    assert.equal(badSvg.ownerDocument, popout.doc, "must render using container.ownerDocument");
    assert.equal(badSvg.getAttribute("style"), null);
    assert.equal(badSvg.querySelector("script"), null);
    assert.equal(badSvg.querySelector("foreignObject"), null);
    assert.equal(badSvg.querySelector("a"), null);
    assert.equal(badSvg.querySelector("image"), null);
    assert.equal(badSvg.querySelector("use"), null);
    const safePath = badSvg.querySelector("path");
    assert.ok(safePath);
    assert.equal(safePath.getAttribute("fill"), null, "remote url() must be rejected");
    assert.equal(safePath.getAttribute("stroke"), null, "dangling #id ref must be rejected");
    assert.equal(safePath.getAttribute("onclick"), null);

    // DOCTYPE/ENTITY rejected cleanly (falls back to safe path)
    renderShapeInto(host, {
      type: "svg-code",
      svgCode: '<!DOCTYPE svg [<!ENTITY xxe "bad">]><svg viewBox="0 0 24 24"><path d="M0 0"/></svg>',
      path: "M2 2 L10 10",
    });
    assert.equal(host.querySelector("path").getAttribute("d"), "M2 2 L10 10");

    // Valid gradient SVG keeps gradient and scopes IDs per render
    const gradSvg =
      '<svg viewBox="0 0 24 24"><defs><linearGradient id="g1" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#22c55e"/><stop offset="100%" stop-color="#3b82f6"/></linearGradient></defs><circle cx="12" cy="12" r="10" fill="url(#g1)"/></svg>';
    const h1 = popout.doc.createElement("div");
    const h2 = popout.doc.createElement("div");
    renderShapeInto(h1, { type: "svg-code", svgCode: gradSvg });
    renderShapeInto(h2, { type: "svg-code", svgCode: gradSvg });
    const id1 = h1.querySelector("linearGradient").getAttribute("id");
    const id2 = h2.querySelector("linearGradient").getAttribute("id");
    assert.ok(id1 && id2 && id1 !== id2, "gradient IDs must be scoped uniquely");
    assert.equal(h1.querySelector("circle").getAttribute("fill"), `url(#${id1})`);
  });

  // 6. P1: Keyboard routing (single target, repeat/IME/editable ignored) & pointerId safety
  await test("Centralized keydown routes to exactly one split pane and ignores repeat/IME/editors", async () => {
    const app = createFakeApp();
    const plugin = new PluginClass(app);
    plugin.loadData = async () => ({});
    plugin.saveData = async () => {};
    await plugin.onload();

    const p1 = makePdfLeaf("one.pdf");
    const p2 = makePdfLeaf("two.pdf");
    app.workspace._leaves = [p1.leaf, p2.leaf];
    app.workspace._mostRecentLeaf = p1.leaf;
    plugin.syncPdfLeaves();
    await sleep(20);

    const s1 = plugin.getActiveSession();
    s1.setAnnotationMode(true);
    const s2 = [...plugin["sessions"].values()].find((s) => s.pdfPath === "two.pdf");
    s2.setAnnotationMode(true);

    // Stamp hotkey hits ONLY active session s1
    plugin.routeKeyDown({
      key: "q", repeat: false, isComposing: false, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
      target: p1.pageEl, preventDefault() {}, stopPropagation() {},
    }, mainEnv.win);
    assert.equal(s1.doc.pages["1"].stamps.length, 1);
    assert.equal((s2.doc.pages["1"]?.stamps ?? []).length, 0);

    // Autorepeat ignored
    plugin.routeKeyDown({
      key: "q", repeat: true, isComposing: false, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
      target: p1.pageEl, preventDefault() {}, stopPropagation() {},
    }, mainEnv.win);
    assert.equal(s1.doc.pages["1"].stamps.length, 1);

    // IME composition ignored
    plugin.routeKeyDown({
      key: "q", repeat: false, isComposing: true, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
      target: p1.pageEl, preventDefault() {}, stopPropagation() {},
    }, mainEnv.win);
    assert.equal(s1.doc.pages["1"].stamps.length, 1);

    // Normal input field ignored
    const inputEl = mainEnv.doc.createElement("input");
    plugin.routeKeyDown({
      key: "q", repeat: false, isComposing: false, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
      target: inputEl, preventDefault() {}, stopPropagation() {},
    }, mainEnv.win);
    assert.equal(s1.doc.pages["1"].stamps.length, 1);

    plugin.onunload();
  });

  await test("Pointer tracking ignores second finger and handles pointercancel cleanly", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const { leaf, pageEl } = makePdfLeaf("touch.pdf");
    const plugin = { app, pluginSettings: settings, storage: store, saveSettings: async () => {} };
    const session = new PdfAnnotationSession(plugin, leaf, leaf.view.file);
    await session.init();
    session.setAnnotationMode(true);
    session.setActiveTool("pen");

    const overlay = pageEl.querySelector(".pmcq-page-overlay");
    overlay.dispatchEvent({
      type: "pointerdown", button: 0, pointerId: 1, pointerType: "touch", isPrimary: true,
      clientX: 100, clientY: 100, target: overlay, preventDefault() {}, stopPropagation() {},
    });
    // Secondary finger tries to start/move/up -> must be ignored!
    overlay.dispatchEvent({
      type: "pointerdown", button: 0, pointerId: 2, pointerType: "touch", isPrimary: false,
      clientX: 500, clientY: 500, target: overlay, preventDefault() {}, stopPropagation() {},
    });
    overlay.dispatchEvent({
      type: "pointermove", pointerId: 2, clientX: 520, clientY: 520, target: overlay,
    });
    overlay.dispatchEvent({
      type: "pointerup", pointerId: 2, clientX: 520, clientY: 520, target: overlay,
    });
    assert.equal(session.doc.pages["1"].strokes.length, 1, "second finger must not start a new stroke");
    assert.equal(session.doc.pages["1"].strokes[0].points.length, 1, "second finger must not pollute points");

    // Primary finger moves and cancels cleanly
    overlay.dispatchEvent({
      type: "pointermove", pointerId: 1, clientX: 180, clientY: 180, target: overlay,
    });
    overlay.dispatchEvent({
      type: "pointercancel", pointerId: 1, clientX: 180, clientY: 180, target: overlay,
    });
    assert.equal(session.doc.pages["1"].strokes[0].points.length, 2);
    assert.equal(session["drawingState"], null, "pointercancel must clear active gesture");
    session.destroy();
  });

  // 7. P1: Grouped undo, live-editing textbox preservation, and edge clamping
  await test("Editing textbox survives renderPage() zoom/resize and commits grouped undo on blur", async () => {
    const app = createFakeApp();
    const settings = deepClone(DEFAULT_SETTINGS);
    const store = new AnnotationStorage(app, () => settings);
    const { leaf, pageEl } = makePdfLeaf("edit.pdf");
    const plugin = { app, pluginSettings: settings, storage: store, saveSettings: async () => {} };
    const session = new PdfAnnotationSession(plugin, leaf, leaf.view.file);
    await session.init();
    session.setAnnotationMode(true);

    const tx = session.addTextbox("1", 0.2, 0.2, true);
    const beforeNode = pageEl.querySelector(`[data-pmcq-text-id="${tx.id}"]`);
    const content = beforeNode.querySelector(".pmcq-textbox-content");
    content.innerText = "First draft";
    content.dispatchEvent({ type: "input" });

    // Trigger page re-render (simulating zoom/resize while typing)
    session.renderPage("1");
    const afterNode = pageEl.querySelector(`[data-pmcq-text-id="${tx.id}"]`);
    assert.strictEqual(afterNode, beforeNode, "live-editing textbox DOM node must be preserved");

    // Blur commits ONE undo entry for the text edit
    content.innerText = "Final note";
    content.dispatchEvent({ type: "input" });
    content.dispatchEvent({ type: "blur", relatedTarget: null });
    assert.equal(session.doc.pages["1"].texts[0].text, "Final note");

    session.undo();
    assert.equal(session.doc.pages["1"].texts[0].text, "", "undo should revert entire edit transaction");
    session.destroy();
  });

  // 8. P1: Legacy icon migration preserves customized built-in shapes
  await test("Legacy icon migration upgrades unchanged legacy default tick and preserves custom icons", async () => {
    const app = createFakeApp();
    const plugin = new PluginClass(app);
    const saved = {
      shapes: [
        { id: "tick", name: "Tick", type: "svg-path", key: "q", color: "#22c55e", size: 26, path: "M4 13.5 L9.5 19 L20 6", fill: "none", builtin: true },
        { id: "cross", name: "My Custom Cross", type: "symbol", symbol: "❌", key: "w", color: "#ef4444", size: 24, builtin: true },
        { id: "circle", name: "My Custom Circle", type: "svg-path", key: "e", color: "#3b82f6", size: 28, path: "M12 2 L22 22 L2 22 Z", fill: "none", builtin: true },
      ],
    };
    let saves = 0;
    plugin.loadData = async () => saved;
    plugin.saveData = async (d) => {
      saves++;
      Object.assign(saved, d);
    };

    await plugin.loadSettings();
    const tick = plugin.pluginSettings.shapes.find((s) => s.id === "tick");
    const cross = plugin.pluginSettings.shapes.find((s) => s.id === "cross");
    const circle = plugin.pluginSettings.shapes.find((s) => s.id === "circle");
    assert.equal(tick.fill, "currentColor", "unchanged legacy tick should migrate");
    assert.equal(cross.type, "symbol", "customized symbol cross must be preserved");
    assert.equal(cross.symbol, "❌");
    assert.equal(circle.path, "M12 2 L22 22 L2 22 Z", "customized path circle must be preserved");
    assert.equal(plugin.pluginSettings._calligraphicIconsV113, true);
    assert.equal(saves, 1);

    // Reloading again does NOT re-run migration or save again
    await plugin.loadSettings();
    assert.equal(saves, 1);
  });

  console.log(`\nALL ${passed} REGRESSION TESTS PASSED.`);
}

main().catch((err) => {
  console.error("REGRESSION TEST FAILED:", err);
  process.exit(1);
});
