// ============================================================================
// Non-Destructive Conflict, Corruption, and Export Confirmation Modals
// ============================================================================

import { App, Modal, Setting } from "obsidian";
import type { ConflictInfo, ConflictResolution } from "./types";

export class ConflictResolutionModal extends Modal {
  private readonly pdfPath: string;
  private readonly conflict: ConflictInfo;
  private readonly onResolve: (choice: ConflictResolution) => void;

  constructor(
    app: App,
    pdfPath: string,
    conflict: ConflictInfo,
    onResolve: (choice: ConflictResolution) => void
  ) {
    super(app);
    this.pdfPath = pdfPath;
    this.conflict = conflict;
    this.onResolve = onResolve;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: "Annotation sync conflict" });
    contentEl.createEl("p", {
      text: `The annotation sidecar for "${this.pdfPath}" changed externally while you had unsaved edits.`,
    });
    contentEl.createEl("p", {
      text: this.conflict.diskValid
        ? "Choose how to resolve this conflict. A backup copy of the other version is always saved."
        : `The external version could not be validated (${this.conflict.diskReason ?? "unknown error"}). Keeping local will back up the external bytes.`,
      cls: "pmcq-inspector-label",
    });

    const setting = new Setting(contentEl)
      .addButton((btn) =>
        btn
          .setButtonText("Keep local (back up external)")
          .setCta()
          .onClick(() => {
            this.close();
            this.onResolve("keep-local");
          })
      )
      .addButton((btn) =>
        btn.setButtonText("Keep both (save local copy)").onClick(() => {
          this.close();
          this.onResolve("keep-both");
        })
      );

    if (this.conflict.diskValid) {
      setting.addButton((btn) =>
        btn.setButtonText("Use disk version (back up local)").onClick(() => {
          this.close();
          this.onResolve("use-disk");
        })
      );
    }

    new Setting(contentEl).addButton((btn) =>
      btn.setButtonText("Decide later").onClick(() => this.close())
    );
  }
}

export class CorruptSidecarModal extends Modal {
  private readonly pdfPath: string;
  private readonly reason: string;
  private readonly onBackupAndReset: () => void;

  constructor(
    app: App,
    pdfPath: string,
    reason: string,
    onBackupAndReset: () => void
  ) {
    super(app);
    this.pdfPath = pdfPath;
    this.reason = reason;
    this.onBackupAndReset = onBackupAndReset;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: "Annotation file could not be loaded" });
    contentEl.createEl("p", {
      text: `The sidecar for "${this.pdfPath}" is protected in read-only mode so existing bytes are never overwritten.`,
    });
    contentEl.createEl("p", {
      text: `Reason: ${this.reason}`,
      cls: "pmcq-dup-key-warn",
    });

    new Setting(contentEl)
      .addButton((btn) =>
        btn
          .setButtonText("Back up corrupt file & start fresh")
          .setWarning()
          .onClick(() => {
            this.close();
            this.onBackupAndReset();
          })
      )
      .addButton((btn) => btn.setButtonText("Keep read-only").onClick(() => this.close()));
  }
}

export type ExportConflictChoice = "append" | "new-copy" | "replace" | "cancel";

export class ExportConflictModal extends Modal {
  private readonly targetPath: string;
  private readonly onChoose: (choice: ExportConflictChoice) => void;
  private decided = false;

  constructor(
    app: App,
    targetPath: string,
    onChoose: (choice: ExportConflictChoice) => void
  ) {
    super(app);
    this.targetPath = targetPath;
    this.onChoose = onChoose;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: "Existing review note found" });
    contentEl.createEl("p", {
      text: `"${this.targetPath}" already exists without managed export markers. Choose how to export without losing handwritten notes.`,
    });

    new Setting(contentEl)
      .addButton((btn) =>
        btn
          .setButtonText("Append managed section")
          .setCta()
          .onClick(() => {
            this.decided = true;
            this.close();
            this.onChoose("append");
          })
      )
      .addButton((btn) =>
        btn.setButtonText("Create new copy").onClick(() => {
          this.decided = true;
          this.close();
          this.onChoose("new-copy");
        })
      );

    new Setting(contentEl)
      .addButton((btn) =>
        btn
          .setButtonText("Replace entire file")
          .setWarning()
          .onClick(() => {
            this.decided = true;
            this.close();
            this.onChoose("replace");
          })
      )
      .addButton((btn) =>
        btn.setButtonText("Cancel").onClick(() => {
          this.decided = true;
          this.close();
          this.onChoose("cancel");
        })
      );
  }

  onClose(): void {
    if (!this.decided) {
      this.onChoose("cancel");
    }
  }
}
