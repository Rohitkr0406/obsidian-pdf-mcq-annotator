// ============================================================================
// Excalidraw-Style Floating Textbox Inspector Panel
// ============================================================================

import {
  EXCALIDRAW_BG_COLORS,
  EXCALIDRAW_TEXT_COLORS,
} from "./constants";
import type {
  BorderStyleId,
  FontFamilyId,
  TextAlignId,
  TextInspectorCallbacks,
  TextItem,
  TextStyle,
} from "./types";

export class TextInspectorPanel {
  private readonly parentEl: HTMLElement;
  private readonly callbacks: TextInspectorCallbacks;
  public el: HTMLDivElement | null = null;
  private currentTextObj: TextItem | null = null;

  constructor(parentEl: HTMLElement, callbacks: TextInspectorCallbacks) {
    this.parentEl = parentEl;
    this.callbacks = callbacks;
  }

  show(textObj: TextItem): void {
    this.currentTextObj = textObj;
    const doc = this.parentEl.ownerDocument ?? activeDocument;
    if (!this.el) {
      this.el = doc.createElement("div");
      this.el.className = "pmcq-text-inspector";
      this.el.addEventListener("pointerdown", (e) => e.stopPropagation());
      this.el.addEventListener("click", (e) => e.stopPropagation());
      this.parentEl.appendChild(this.el);
    }
    this.el.classList.remove("pmcq-hidden");
    this.render();
  }

  hide(): void {
    this.currentTextObj = null;
    if (this.el) {
      this.el.classList.add("pmcq-hidden");
    }
  }

  destroy(): void {
    if (this.el && this.el.parentElement) {
      this.el.parentElement.removeChild(this.el);
    }
    this.el = null;
    this.currentTextObj = null;
  }

  private emitChange(patch: Partial<TextStyle>): void {
    if (!this.currentTextObj) return;
    Object.assign(this.currentTextObj, patch);
    this.callbacks.onChange(patch);
    this.render();
  }

  render(): void {
    if (!this.el || !this.currentTextObj) return;
    const doc = this.parentEl.ownerDocument ?? activeDocument;
    const t = this.currentTextObj;
    this.el.replaceChildren();

    // Header
    const header = doc.createElement("div");
    header.className = "pmcq-inspector-header";
    const title = doc.createElement("span");
    title.textContent = "Text style (Excalidraw)";
    const closeBtn = doc.createElement("button");
    closeBtn.className = "pmcq-btn";
    closeBtn.textContent = "✕";
    closeBtn.title = "Close inspector";
    closeBtn.onclick = () => {
      this.hide();
      this.callbacks.onClose?.();
    };
    header.appendChild(title);
    header.appendChild(closeBtn);
    this.el.appendChild(header);

    // 1. Stroke / Text Color
    this.el.appendChild(
      this.buildColorSection("Text color", EXCALIDRAW_TEXT_COLORS, t.color, (color) => {
        this.emitChange({ color });
      })
    );

    // 2. Background Fill
    this.el.appendChild(
      this.buildColorSection(
        "Background",
        EXCALIDRAW_BG_COLORS,
        t.bgTransparent ? "transparent" : t.backgroundColor,
        (color) => {
          if (color === "transparent") {
            this.emitChange({ bgTransparent: true });
          } else {
            this.emitChange({ bgTransparent: false, backgroundColor: color });
          }
        }
      )
    );

    // 3. Font Family
    const fontSec = this.createSection("Font family");
    const fontGroup = doc.createElement("div");
    fontGroup.className = "pmcq-seg-group";
    const fonts: Array<{ id: FontFamilyId; label: string }> = [
      { id: "hand", label: "Hand" },
      { id: "sans", label: "Sans" },
      { id: "mono", label: "Code" },
      { id: "serif", label: "Serif" },
    ];
    for (const f of fonts) {
      const btn = doc.createElement("button");
      btn.className = `pmcq-seg-btn ${t.fontFamily === f.id ? "pmcq-seg-active" : ""}`;
      btn.textContent = f.label;
      btn.onclick = () => this.emitChange({ fontFamily: f.id });
      fontGroup.appendChild(btn);
    }
    fontSec.appendChild(fontGroup);
    this.el.appendChild(fontSec);

    // 4. Font Size
    const sizeSec = this.createSection(`Font size (${t.fontSize}px)`);
    const sizeGroup = doc.createElement("div");
    sizeGroup.className = "pmcq-seg-group";
    const sizes: Array<{ label: string; val: number }> = [
      { label: "S", val: 13 },
      { label: "M", val: 16 },
      { label: "L", val: 20 },
      { label: "XL", val: 26 },
    ];
    for (const s of sizes) {
      const btn = doc.createElement("button");
      btn.className = `pmcq-seg-btn ${Number(t.fontSize) === s.val ? "pmcq-seg-active" : ""}`;
      btn.textContent = s.label;
      btn.onclick = () => this.emitChange({ fontSize: s.val });
      sizeGroup.appendChild(btn);
    }
    sizeSec.appendChild(sizeGroup);
    const sizeSlider = doc.createElement("input");
    sizeSlider.type = "range";
    sizeSlider.min = "9";
    sizeSlider.max = "48";
    sizeSlider.value = String(t.fontSize || 16);
    sizeSlider.oninput = () => this.emitChange({ fontSize: Number(sizeSlider.value) });
    sizeSec.appendChild(sizeSlider);
    this.el.appendChild(sizeSec);

    // 5. Text Alignment + Bold / Italic
    const alignSec = this.createSection("Align & style");
    const alignGroup = doc.createElement("div");
    alignGroup.className = "pmcq-seg-group";
    const aligns: Array<{ id: TextAlignId; label: string }> = [
      { id: "left", label: "Left" },
      { id: "center", label: "Mid" },
      { id: "right", label: "Right" },
    ];
    for (const a of aligns) {
      const btn = doc.createElement("button");
      btn.className = `pmcq-seg-btn ${t.textAlign === a.id ? "pmcq-seg-active" : ""}`;
      btn.textContent = a.label;
      btn.onclick = () => this.emitChange({ textAlign: a.id });
      alignGroup.appendChild(btn);
    }
    const boldBtn = doc.createElement("button");
    boldBtn.className = `pmcq-seg-btn ${t.bold ? "pmcq-seg-active" : ""}`;
    const boldEl = doc.createElement("b");
    boldEl.textContent = "B";
    boldBtn.appendChild(boldEl);
    boldBtn.onclick = () => this.emitChange({ bold: !t.bold });
    alignGroup.appendChild(boldBtn);

    const italicBtn = doc.createElement("button");
    italicBtn.className = `pmcq-seg-btn ${t.italic ? "pmcq-seg-active" : ""}`;
    const italicEl = doc.createElement("i");
    italicEl.textContent = "I";
    italicBtn.appendChild(italicEl);
    italicBtn.onclick = () => this.emitChange({ italic: !t.italic });
    alignGroup.appendChild(italicBtn);

    alignSec.appendChild(alignGroup);
    this.el.appendChild(alignSec);

    // 6. Border Style + Border Color
    const borderSec = this.createSection("Border");
    const borderGroup = doc.createElement("div");
    borderGroup.className = "pmcq-seg-group";
    const styles: Array<{ id: BorderStyleId; label: string }> = [
      { id: "none", label: "None" },
      { id: "solid", label: "Solid" },
      { id: "dashed", label: "Dash" },
      { id: "dotted", label: "Dot" },
    ];
    for (const st of styles) {
      const btn = doc.createElement("button");
      btn.className = `pmcq-seg-btn ${t.borderStyle === st.id ? "pmcq-seg-active" : ""}`;
      btn.textContent = st.label;
      btn.onclick = () => this.emitChange({ borderStyle: st.id });
      borderGroup.appendChild(btn);
    }
    borderSec.appendChild(borderGroup);

    if (t.borderStyle !== "none") {
      const borderColorRow = doc.createElement("div");
      borderColorRow.className = "pmcq-inspector-row";
      const bcLabel = doc.createElement("span");
      bcLabel.className = "pmcq-inspector-label";
      bcLabel.textContent = "Border color";
      const bcInput = doc.createElement("input");
      bcInput.type = "color";
      bcInput.className = "pmcq-color-input";
      bcInput.value = t.borderColor || "#f59e0b";
      bcInput.oninput = () => this.emitChange({ borderColor: bcInput.value });
      borderColorRow.appendChild(bcLabel);
      borderColorRow.appendChild(bcInput);
      borderSec.appendChild(borderColorRow);
    }
    this.el.appendChild(borderSec);

    // 7. Opacity Slider
    const opSec = this.createSection(`Opacity (${Math.round((t.opacity ?? 1) * 100)}%)`);
    const opSlider = doc.createElement("input");
    opSlider.type = "range";
    opSlider.min = "20";
    opSlider.max = "100";
    opSlider.value = String(Math.round((t.opacity ?? 1) * 100));
    opSlider.oninput = () => this.emitChange({ opacity: Number(opSlider.value) / 100 });
    opSec.appendChild(opSlider);
    this.el.appendChild(opSec);

    // 8. Footer Actions: Set default + Delete
    const actions = doc.createElement("div");
    actions.className = "pmcq-inspector-actions";

    const saveDefBtn = doc.createElement("button");
    saveDefBtn.className = "pmcq-seg-btn";
    saveDefBtn.textContent = "Set default";
    saveDefBtn.title = "Use this style for all future textboxes";
    saveDefBtn.onclick = () => {
      this.callbacks.onSaveDefault(t);
    };

    const delBtn = doc.createElement("button");
    delBtn.className = "pmcq-seg-btn pmcq-danger-btn";
    delBtn.textContent = "Delete";
    delBtn.onclick = () => {
      this.callbacks.onDelete();
    };

    actions.appendChild(saveDefBtn);
    actions.appendChild(delBtn);
    this.el.appendChild(actions);
  }

  private createSection(labelText: string): HTMLDivElement {
    const doc = this.parentEl.ownerDocument ?? activeDocument;
    const sec = doc.createElement("div");
    sec.className = "pmcq-inspector-section";
    const label = doc.createElement("div");
    label.className = "pmcq-inspector-label";
    label.textContent = labelText;
    sec.appendChild(label);
    return sec;
  }

  private buildColorSection(
    labelText: string,
    swatches: string[],
    currentValue: string,
    onSelect: (color: string) => void
  ): HTMLDivElement {
    const doc = this.parentEl.ownerDocument ?? activeDocument;
    const sec = this.createSection(labelText);
    const row = doc.createElement("div");
    row.className = "pmcq-swatch-row";
    for (const color of swatches) {
      const btn = doc.createElement("button");
      btn.className = `pmcq-swatch ${
        color === "transparent" ? "pmcq-swatch-transparent" : ""
      } ${currentValue === color ? "pmcq-swatch-active" : ""}`;
      if (color !== "transparent") {
        btn.style.backgroundColor = color;
      }
      btn.title = color;
      btn.onclick = () => onSelect(color);
      row.appendChild(btn);
    }
    const picker = doc.createElement("input");
    picker.type = "color";
    picker.className = "pmcq-color-input";
    picker.value = currentValue && currentValue.startsWith("#") ? currentValue : "#fef3c7";
    picker.title = "Custom color";
    picker.oninput = () => onSelect(picker.value);
    row.appendChild(picker);

    sec.appendChild(row);
    return sec;
  }
}
