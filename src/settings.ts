// ============================================================================
// Plugin Settings Tab, Edit Icon Modal (for any existing shape), & Add Shape Modal
// ============================================================================

import { App, Modal, Notice, PluginSettingTab, Setting } from "obsidian";
import {
  DEFAULT_SHAPES,
  SHAPE_TEMPLATES,
  deepClone,
  generateId,
  normalizeKeyCombo,
} from "./constants";
import { renderShapeInto } from "./renderer";
import { validateStorageFolder } from "./storage";
import type PDFMcqAnnotatorPlugin from "./main";
import type {
  HotkeyField,
  IconReplacementPreset,
  ShapeDef,
  ShapeIconPatch,
  ShapeType,
} from "./types";

const ICON_REPLACEMENT_PRESETS: IconReplacementPreset[] = [
  {
    label: "✓ Modern Ring Tick",
    type: "svg-path",
    path: "M21.5 11.1 A9.5 9.5 0 1 1 16.5 3.6 M9 11.5 L12 14.5 L21.5 5",
    viewBox: "0 0 24 24",
    strokeWidth: 1.8,
  },
  {
    label: "✓ Minimal Thin Tick",
    type: "svg-path",
    path: "M5 13 Q8.5 16.5 10 18.5 Q14 11.5 19.5 6",
    viewBox: "0 0 24 24",
    strokeWidth: 1.8,
  },
  {
    label: "✓✓ Double Tick",
    type: "svg-path",
    path: "M2.5 13 L7 17.5 L15.5 6.5 M9.5 14 L13 17.5 L21.5 6.5",
    viewBox: "0 0 24 24",
    strokeWidth: 1.75,
  },
  {
    label: "⊗ Modern Ring Cross",
    type: "svg-path",
    path: "M12 2.5 A9.5 9.5 0 1 0 12 21.5 A9.5 9.5 0 1 0 12 2.5 Z M9.2 9.2 L14.8 14.8 M14.8 9.2 L9.2 14.8",
    viewBox: "0 0 24 24",
    strokeWidth: 1.75,
  },
  {
    label: "✕ Minimal Thin Cross",
    type: "svg-path",
    path: "M6.5 6.5 L17.5 17.5 M17.5 6.5 L6.5 17.5",
    viewBox: "0 0 24 24",
    strokeWidth: 1.75,
  },
  {
    label: "◎ Modern Target Ring",
    type: "svg-path",
    path: "M12 3 A9 9 0 1 0 12 21 A9 9 0 1 0 12 3 Z M12 8.5 A3.5 3.5 0 1 0 12 15.5 A3.5 3.5 0 1 0 12 8.5 Z",
    viewBox: "0 0 24 24",
    strokeWidth: 1.65,
  },
  {
    label: "○ Minimal Thin Ring",
    type: "svg-path",
    path: "M12 3.5 A8.5 8.5 0 1 0 12 20.5 A8.5 8.5 0 1 0 12 3.5 Z",
    viewBox: "0 0 24 24",
    strokeWidth: 1.6,
  },
  { label: "★ Star", type: "symbol", symbol: "★" },
  { label: "? Doubt", type: "symbol", symbol: "?" },
];

function isShapeType(val: string): val is ShapeType {
  return val === "svg-path" || val === "svg-code" || val === "symbol";
}

/**
 * Modal to replace / edit the icon of ANY existing shape (including built-in Tick, Cross, Circle).
 */
export class EditShapeIconModal extends Modal {
  private readonly originalShape: ShapeDef;
  private readonly onSave: (patch: ShapeIconPatch) => void;
  private readonly draft: ShapeDef;

  constructor(app: App, shape: ShapeDef, onSave: (patch: ShapeIconPatch) => void) {
    super(app);
    this.originalShape = shape;
    this.onSave = onSave;
    this.draft = deepClone(shape);
    if (!this.draft.viewBox) this.draft.viewBox = "0 0 24 24";
    if (!this.draft.symbol) this.draft.symbol = "✔";
    if (!this.draft.path) this.draft.path = "M4 13.5 L9.5 19 L20 6";
    if (!this.draft.svgCode) {
      this.draft.svgCode =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 13.5 L9.5 19 L20 6"/></svg>';
    }
  }

  onOpen(): void {
    this.renderForm();
  }

  private renderForm(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: `Replace icon — ${this.originalShape.name}` });

    contentEl.createDiv({
      text: "Quick icon presets (click to apply):",
      cls: "pmcq-inspector-label pmcq-modal-label",
    });
    const chipRow = contentEl.createDiv({ cls: "pmcq-template-chips" });
    for (const p of ICON_REPLACEMENT_PRESETS) {
      const chip = chipRow.createEl("button", {
        text: p.label,
        cls: "pmcq-template-chip",
      });
      chip.onclick = () => {
        this.draft.type = p.type;
        if (p.path) this.draft.path = p.path;
        if (p.viewBox) this.draft.viewBox = p.viewBox;
        if (p.symbol) this.draft.symbol = p.symbol;
        if (p.strokeWidth !== undefined) this.draft.strokeWidth = p.strokeWidth;
        this.draft.fill = p.fill ?? "none";
        this.renderForm();
      };
    }

    const previewRow = contentEl.createDiv({ cls: "pmcq-shape-card-top pmcq-preview-row" });
    const previewBox = previewRow.createDiv({ cls: "pmcq-shape-preview" });
    const updatePreview = (): void => {
      renderShapeInto(previewBox, this.draft, { pixelSize: Math.min(34, this.draft.size || 28) });
    };
    updatePreview();
    previewRow.createSpan({
      text: "Live preview (applies immediately to toolbar & stamps)",
      cls: "pmcq-inspector-label",
    });

    new Setting(contentEl)
      .setName("Icon type")
      .setDesc("Switch between SVG path, raw SVG code, or any Unicode / emoji symbol.")
      .addDropdown((dd) =>
        dd
          .addOption("svg-path", "SVG path (d attribute)")
          .addOption("svg-code", "Raw SVG code (<svg>...</svg>)")
          .addOption("symbol", "Unicode / emoji symbol (✔, ✘, ★, ?)")
          .setValue(this.draft.type || "svg-path")
          .onChange((val) => {
            if (isShapeType(val)) {
              this.draft.type = val;
              this.renderForm();
            }
          })
      );

    if (this.draft.type === "symbol") {
      new Setting(contentEl)
        .setName("Symbol / emoji")
        .setDesc("Type or paste any Unicode character or emoji.")
        .addText((text) =>
          text.setValue(this.draft.symbol ?? "✔").onChange((val) => {
            this.draft.symbol = val || "✔";
            updatePreview();
          })
        );
    } else if (this.draft.type === "svg-path") {
      new Setting(contentEl)
        .setName("SVG path (d=...)")
        .setDesc("Paste any SVG path d attribute string.")
        .addTextArea((ta) => {
          ta.setValue(this.draft.path ?? "").onChange((val) => {
            this.draft.path = val.trim();
            updatePreview();
          });
          ta.inputEl.rows = 3;
          ta.inputEl.classList.add("pmcq-full-width-input");
        });

      new Setting(contentEl).setName("SVG viewBox").addText((text) =>
        text.setValue(this.draft.viewBox ?? "0 0 24 24").onChange((val) => {
          this.draft.viewBox = val.trim() || "0 0 24 24";
          updatePreview();
        })
      );
    } else {
      new Setting(contentEl)
        .setName("Raw SVG code")
        .setDesc("Paste any <svg>...</svg> markup. Use currentColor to inherit your chosen color.")
        .addTextArea((ta) => {
          ta.setValue(this.draft.svgCode ?? "").onChange((val) => {
            this.draft.svgCode = val.trim();
            updatePreview();
          });
          ta.inputEl.rows = 4;
          ta.inputEl.classList.add("pmcq-full-width-input");
        });
    }

    new Setting(contentEl)
      .addButton((btn) =>
        btn
          .setButtonText("Save icon")
          .setCta()
          .onClick(() => {
            this.onSave({
              type: this.draft.type,
              path: this.draft.path,
              svgCode: this.draft.svgCode,
              symbol: this.draft.symbol,
              viewBox: this.draft.viewBox,
              strokeWidth: this.draft.strokeWidth,
              fill: this.draft.fill ?? "none",
            });
            this.close();
          })
      )
      .addButton((btn) => btn.setButtonText("Cancel").onClick(() => this.close()));
  }
}

export class AddCustomShapeModal extends Modal {
  private readonly plugin: PDFMcqAnnotatorPlugin;
  private readonly onAdd: (shape: ShapeDef) => void;
  private readonly draft: ShapeDef;

  constructor(app: App, plugin: PDFMcqAnnotatorPlugin, onAdd: (shape: ShapeDef) => void) {
    super(app);
    this.plugin = plugin;
    this.onAdd = onAdd;
    this.draft = {
      id: generateId("shape"),
      name: "Custom Stamp",
      type: "symbol",
      symbol: "★",
      path: "M12 2 L15 9 L22 9.5 L16.5 14 L18.5 21 L12 17 L5.5 21 L7.5 14 L2 9.5 L9 9 Z",
      svgCode:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="12 2 15 9 22 9.5 16.5 14 18.5 21 12 17 5.5 21 7.5 14 2 9.5 9 9"/></svg>',
      viewBox: "0 0 24 24",
      fill: "none",
      key: "s",
      color: "#f59e0b",
      size: 28,
      strokeWidth: 2.8,
      opacity: 1,
      builtin: false,
    };
  }

  onOpen(): void {
    this.renderForm();
  }

  private renderForm(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: "Add custom shape / stamp" });

    contentEl.createDiv({
      text: "Quick starter templates (click to pre-fill):",
      cls: "pmcq-inspector-label pmcq-modal-label",
    });
    const chipRow = contentEl.createDiv({ cls: "pmcq-template-chips" });
    for (const tpl of SHAPE_TEMPLATES) {
      const chip = chipRow.createEl("button", {
        text: tpl.label,
        cls: "pmcq-template-chip",
      });
      chip.onclick = () => {
        Object.assign(this.draft, {
          name: tpl.name,
          type: tpl.type,
          symbol: tpl.symbol ?? this.draft.symbol,
          path: tpl.path ?? this.draft.path,
          viewBox: tpl.viewBox ?? "0 0 24 24",
          color: tpl.color,
          size: tpl.size,
          strokeWidth: tpl.strokeWidth ?? 2.8,
          key: tpl.key,
        });
        this.renderForm();
      };
    }

    const previewRow = contentEl.createDiv({ cls: "pmcq-shape-card-top pmcq-preview-row" });
    const previewBox = previewRow.createDiv({ cls: "pmcq-shape-preview" });
    const updatePreview = (): void => {
      renderShapeInto(previewBox, this.draft, { pixelSize: Math.min(34, this.draft.size) });
    };
    updatePreview();
    previewRow.createSpan({
      text: "Live preview (updates as you edit below)",
      cls: "pmcq-inspector-label",
    });

    new Setting(contentEl).setName("Shape name").addText((text) =>
      text.setValue(this.draft.name).onChange((val) => {
        this.draft.name = val.trim() || "Custom Stamp";
      })
    );

    new Setting(contentEl)
      .setName("Shape type")
      .setDesc("Choose a Unicode/emoji symbol, an SVG path (d=...), or full SVG markup.")
      .addDropdown((dd) =>
        dd
          .addOption("symbol", "Unicode / emoji symbol (★, ?, !, →, 🔥)")
          .addOption("svg-path", "SVG path (d attribute)")
          .addOption("svg-code", "Raw SVG code (<svg>...</svg>)")
          .setValue(this.draft.type)
          .onChange((val) => {
            if (isShapeType(val)) {
              this.draft.type = val;
              this.renderForm();
            }
          })
      );

    if (this.draft.type === "symbol") {
      new Setting(contentEl)
        .setName("Symbol / emoji")
        .setDesc("Any single character, Unicode symbol, or emoji.")
        .addText((text) =>
          text.setValue(this.draft.symbol ?? "★").onChange((val) => {
            this.draft.symbol = val || "★";
            updatePreview();
          })
        );
    } else if (this.draft.type === "svg-path") {
      new Setting(contentEl)
        .setName("SVG path (d=...)")
        .setDesc("Vector path inside a 24×24 viewBox (or customize viewBox below).")
        .addTextArea((ta) => {
          ta.setValue(this.draft.path ?? "").onChange((val) => {
            this.draft.path = val.trim();
            updatePreview();
          });
          ta.inputEl.rows = 3;
          ta.inputEl.classList.add("pmcq-full-width-input");
        });

      new Setting(contentEl).setName("SVG viewBox").addText((text) =>
        text.setValue(this.draft.viewBox ?? "0 0 24 24").onChange((val) => {
          this.draft.viewBox = val.trim() || "0 0 24 24";
          updatePreview();
        })
      );
    } else {
      new Setting(contentEl)
        .setName("SVG code")
        .setDesc("Paste an <svg>...</svg> snippet. Use currentColor to inherit the chosen color.")
        .addTextArea((ta) => {
          ta.setValue(this.draft.svgCode ?? "").onChange((val) => {
            this.draft.svgCode = val.trim();
            updatePreview();
          });
          ta.inputEl.rows = 4;
          ta.inputEl.classList.add("pmcq-full-width-input");
        });
    }

    new Setting(contentEl)
      .setName("Keybinding")
      .setDesc("Single key (e.g., s, 4, a) or combo (e.g., Shift+S) active in annotation mode.")
      .addText((text) =>
        text.setValue(this.draft.key).onChange((val) => {
          this.draft.key = normalizeKeyCombo(val);
        })
      );

    new Setting(contentEl).setName("Color").addColorPicker((cp) =>
      cp.setValue(this.draft.color).onChange((val) => {
        this.draft.color = val;
        updatePreview();
      })
    );

    new Setting(contentEl)
      .setName(`Size (${this.draft.size}px)`)
      .addSlider((sl) =>
        sl
          .setLimits(14, 72, 2)
          .setValue(this.draft.size)
          .onChange((val) => {
            this.draft.size = val;
            updatePreview();
          })
      );

    if (this.draft.type !== "symbol") {
      new Setting(contentEl)
        .setName("Stroke width")
        .addSlider((sl) =>
          sl
            .setLimits(1, 8, 0.2)
            .setValue(this.draft.strokeWidth ?? 2.8)
            .onChange((val) => {
              this.draft.strokeWidth = val;
              updatePreview();
            })
        );
    }

    new Setting(contentEl)
      .addButton((btn) =>
        btn
          .setButtonText("Add shape")
          .setCta()
          .onClick(() => {
            if (!this.draft.name) {
              new Notice("Please enter a shape name.");
              return;
            }
            this.onAdd(deepClone(this.draft));
            this.close();
          })
      )
      .addButton((btn) => btn.setButtonText("Cancel").onClick(() => this.close()));
  }
}

export class PdfMcqSettingTab extends PluginSettingTab {
  private readonly plugin: PDFMcqAnnotatorPlugin;

  constructor(app: App, plugin: PDFMcqAnnotatorPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    // --- Section 1: Storage & behavior ---
    new Setting(containerEl).setName("Storage & behavior").setHeading();

    let draftFolder = this.plugin.pluginSettings.storageFolder;
    new Setting(containerEl)
      .setName("JSON sidecar folder")
      .setDesc(
        "Vault folder where per-PDF JSON annotation files are stored. Click apply & migrate to safely move existing sidecars."
      )
      .addText((text) =>
        text
          .setPlaceholder(".pdf-mcq-annotations")
          .setValue(draftFolder)
          .onChange((val) => {
            draftFolder = val;
          })
      )
      .addButton((btn) =>
        btn
          .setButtonText("Apply & migrate")
          .setCta()
          .onClick(async () => {
            const check = validateStorageFolder(draftFolder, this.app.vault.configDir);
            if (!check.ok) {
              new Notice(`Invalid sidecar folder: ${check.error ?? "unknown error"}`);
              return;
            }
            if (check.normalized === this.plugin.storage.getStorageFolder()) {
              new Notice("Sidecar folder is unchanged.");
              return;
            }
            btn.setDisabled(true);
            try {
              const result = await this.plugin.storage.migrateStorageFolder(check.normalized);
              if (!result.ok) {
                new Notice(result.error ?? "Folder migration failed. No changes were applied.");
                return;
              }
              this.plugin.pluginSettings.storageFolder = result.toFolder;
              await this.plugin.saveSettings();
              this.plugin.refreshAllSessions();
              this.display();
              new Notice(
                result.moved > 0
                  ? `Migrated ${result.moved} annotation file(s) to "${result.toFolder}".`
                  : `Sidecar folder updated to "${result.toFolder}".`
              );
            } finally {
              btn.setDisabled(false);
            }
          })
      );

    new Setting(containerEl)
      .setName("Start PDFs with annotation mode on")
      .setDesc("If disabled (recommended), toggle on via the toolbar power icon or command hotkey.")
      .addToggle((t) =>
        t.setValue(this.plugin.pluginSettings.annotationModeDefault).onChange(async (val) => {
          this.plugin.pluginSettings.annotationModeDefault = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Show live MCQ counter on toolbar")
      .setDesc("Displays compact ✓ tick, ✗ cross, and ✎ note counts on the toolbar.")
      .addToggle((t) =>
        t.setValue(this.plugin.pluginSettings.showStatsBadge).onChange(async (val) => {
          this.plugin.pluginSettings.showStatsBadge = val;
          await this.plugin.saveSettings();
          this.plugin.refreshAllSessions();
        })
      );

    // --- Section 2: Textbox & tool hotkeys ---
    new Setting(containerEl)
      .setName("Textbox & tool hotkeys (active in annotation mode)")
      .setHeading();

    const keyBindings: Array<{ field: HotkeyField; name: string; desc: string }> = [
      {
        field: "textboxKey",
        name: "Insert textbox at cursor",
        desc: "Hover over a PDF and press this key to drop an Excalidraw-style note.",
      },
      { field: "selectKey", name: "Select / move tool", desc: "Switch to pointer/select tool." },
      { field: "penKey", name: "Freehand pen tool", desc: "Switch to handwriting pen." },
      {
        field: "highlighterKey",
        name: "Highlighter tool",
        desc: "Switch to translucent highlighter.",
      },
      {
        field: "eraserKey",
        name: "Eraser tool",
        desc: "Switch to stroke/stamp/note eraser.",
      },
    ];

    for (const kb of keyBindings) {
      new Setting(containerEl)
        .setName(kb.name)
        .setDesc(kb.desc)
        .addText((text) =>
          text.setValue(this.plugin.pluginSettings[kb.field] || "").onChange(async (val) => {
            this.plugin.pluginSettings[kb.field] = normalizeKeyCombo(val);
            await this.plugin.saveSettings();
            this.plugin.refreshAllSessions();
          })
        );
    }

    // --- Section 3: Shapes & cursor-stamp keybindings ---
    new Setting(containerEl).setName("Shapes & cursor-stamp keybindings").setHeading();

    new Setting(containerEl)
      .setName("Manage shapes")
      .setDesc(
        "Customize or replace the icon of built-in tick, cross, and circle marks, or add unlimited new SVG / Unicode / emoji shapes."
      )
      .addButton((btn) =>
        btn
          .setButtonText("+ Add custom shape")
          .setCta()
          .onClick(() => {
            new AddCustomShapeModal(this.app, this.plugin, (newShape) => {
              void (async () => {
                this.plugin.pluginSettings.shapes.push(newShape);
                await this.plugin.saveSettings();
                this.plugin.refreshAllSessions();
                this.display();
                new Notice(`Added shape "${newShape.name}" (key: ${newShape.key || "none"})`);
              })();
            }).open();
          })
      )
      .addButton((btn) =>
        btn.setButtonText("Reset built-in shapes").onClick(async () => {
          const customOnly = this.plugin.pluginSettings.shapes.filter((s) => !s.builtin);
          this.plugin.pluginSettings.shapes = [...deepClone(DEFAULT_SHAPES), ...customOnly];
          await this.plugin.saveSettings();
          this.plugin.refreshAllSessions();
          this.display();
          new Notice("Built-in tick, cross, and circle shapes reset to defaults.");
        })
      );

    const keyCounts = new Map<string, number>();
    for (const sh of this.plugin.pluginSettings.shapes) {
      const k = normalizeKeyCombo(sh.key);
      if (k) keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
    }

    for (let idx = 0; idx < this.plugin.pluginSettings.shapes.length; idx++) {
      const shape = this.plugin.pluginSettings.shapes[idx];
      const card = containerEl.createDiv({ cls: "pmcq-shape-card" });

      const top = card.createDiv({ cls: "pmcq-shape-card-top" });
      const preview = top.createDiv({ cls: "pmcq-shape-preview" });
      const rerenderPreview = (): void => {
        renderShapeInto(preview, shape, { pixelSize: Math.min(34, shape.size || 28) });
      };
      rerenderPreview();

      const meta = top.createDiv({ cls: "pmcq-shape-meta" });
      const titleRow = meta.createDiv({ cls: "pmcq-shape-title" });
      titleRow.createSpan({ text: shape.name });
      titleRow.createSpan({
        text: shape.key ? `[${shape.key.toUpperCase()}]` : "[no key]",
        cls: "pmcq-key-badge",
      });
      const normKey = normalizeKeyCombo(shape.key);
      if (normKey && (keyCounts.get(normKey) ?? 0) > 1) {
        titleRow.createSpan({ text: "Duplicate key!", cls: "pmcq-dup-key-warn" });
      }

      const actions = top.createDiv({ cls: "pmcq-shape-actions" });

      const editIconBtn = actions.createEl("button", {
        text: "Edit icon",
        cls: "pmcq-seg-btn pmcq-card-action-btn",
      });
      editIconBtn.onclick = () => {
        new EditShapeIconModal(this.app, shape, (patch) => {
          void (async () => {
            Object.assign(shape, patch);
            await this.plugin.saveSettings();
            this.plugin.refreshAllSessions();
            this.display();
            new Notice(`Updated icon for "${shape.name}"`);
          })();
        }).open();
      };

      if (!shape.builtin) {
        const delBtn = actions.createEl("button", {
          text: "Delete",
          cls: "pmcq-seg-btn pmcq-danger-btn pmcq-card-action-btn",
        });
        delBtn.onclick = () => {
          void (async () => {
            this.plugin.pluginSettings.shapes.splice(idx, 1);
            await this.plugin.saveSettings();
            this.plugin.refreshAllSessions();
            this.display();
          })();
        };
      }

      const grid = card.createDiv({ cls: "pmcq-shape-grid" });

      this.addInlineField(grid, "Name", "text", shape.name, async (v) => {
        shape.name = v.trim() || shape.name;
        await this.plugin.saveSettings();
        this.plugin.refreshAllSessions();
      });

      this.addInlineField(grid, "Keybinding", "text", shape.key || "", async (v) => {
        shape.key = normalizeKeyCombo(v);
        await this.plugin.saveSettings();
        this.plugin.refreshAllSessions();
      });

      this.addInlineField(grid, "Color", "color", shape.color || "#22c55e", async (v) => {
        shape.color = v;
        rerenderPreview();
        await this.plugin.saveSettings();
        this.plugin.refreshAllSessions();
      });

      this.addInlineField(grid, "Size (px)", "number", String(shape.size || 28), async (v) => {
        const n = Math.max(12, Math.min(96, Number(v) || 28));
        shape.size = n;
        rerenderPreview();
        await this.plugin.saveSettings();
        this.plugin.refreshAllSessions();
      });

      if (shape.type === "symbol") {
        this.addInlineField(grid, "Symbol / emoji", "text", shape.symbol ?? "★", async (v) => {
          shape.symbol = v || "★";
          rerenderPreview();
          await this.plugin.saveSettings();
          this.plugin.refreshAllSessions();
        });
      } else {
        this.addInlineField(
          grid,
          "Stroke width",
          "number",
          String(shape.strokeWidth ?? 3),
          async (v) => {
            shape.strokeWidth = Math.max(0.5, Math.min(10, Number(v) || 3));
            rerenderPreview();
            await this.plugin.saveSettings();
            this.plugin.refreshAllSessions();
          }
        );
      }

      this.addInlineField(
        grid,
        "Opacity (0.1–1)",
        "number",
        String(shape.opacity ?? 1),
        async (v) => {
          shape.opacity = Math.max(0.1, Math.min(1, Number(v) || 1));
          rerenderPreview();
          await this.plugin.saveSettings();
          this.plugin.refreshAllSessions();
        }
      );
    }
  }

  private addInlineField(
    parent: HTMLDivElement,
    label: string,
    type: string,
    value: string,
    onChange: (val: string) => Promise<void>
  ): void {
    const wrap = parent.createDiv({ cls: "pmcq-field" });
    wrap.createEl("label", { text: label });
    const input = wrap.createEl("input", { type });
    input.value = value;
    if (type === "number") input.step = label.includes("Opacity") ? "0.1" : "1";
    input.addEventListener("change", () => {
      void onChange(input.value);
    });
    if (type === "color") {
      input.addEventListener("input", () => {
        void onChange(input.value);
      });
    }
  }
}
