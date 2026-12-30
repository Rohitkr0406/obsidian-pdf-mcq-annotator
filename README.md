# PDF MCQ Annotator

A fast, keyboard-driven PDF annotation plugin for Obsidian designed for solving multiple-choice questions (MCQs) and logging mistake notes directly inside Obsidian's native PDF viewer — with **JSON sidecar storage**, **customizable SVG/Unicode/Emoji stamps**, **Excalidraw-style textboxes**, and **freehand handwriting**.

## Features

- **Cursor-following single-key MCQ stamps** — Hover over any option or question number and press a key (`Q`, `W`, `E`, or your own custom keybindings) to place crisp tick, cross, circle, or custom stamps instantly.
- **Customizable & unlimited shapes** — Edit or replace icons on built-in Tick, Cross, and Circle marks (with 1-click presets, SVG path `d` attributes, raw SVG markup, or Unicode/Emoji symbols), or add unlimited custom stamps with live previews and duplicate-key warnings.
- **Excalidraw-style textboxes** — Drop styled mistake notes right at your cursor (`T`). Customize font family (Hand-drawn, Sans, Code, Serif), font size (S/M/L/XL + slider), text color, background fill, border style/color, alignment, bold/italic, and opacity. Formatting changes are automatically remembered for future textboxes.
- **Smooth freehand ink & highlighter** — Draw directly on PDF pages with quadratic Bezier smoothing, adjustable pen color and width, translucent highlighter (with dark/light mode blending), and stroke/stamp/note eraser.
- **Compact collapsible floating toolbar** — Icon-only toolbar with keybinding badges, live MCQ counter (`✓` / `✗` / `✎`), undo/redo (`Ctrl+Z` / `Ctrl+Y`), save indicator dot, drag positioning, and a collapsible mode-colored floating pill.
- **Non-destructive JSON sidecar storage** — Original PDF files are never modified. Lightweight JSON sidecars sync cleanly across devices and automatically migrate when a PDF is renamed or moved inside Obsidian.
- **Markdown review export** — Export a structured review sheet (`<PDF Name> - MCQ Review Notes.md`) with summary counts and all mistake notes linked back via `[[file.pdf#page=N]]` deep links. Re-exporting updates only the managed section (`<!-- pdf-mcq-annotator:start -->` / `<!-- pdf-mcq-annotator:end -->`) or asks before modifying an existing unmarked note.
- **Desktop & mobile friendly** — Built with Obsidian's native plugin APIs (`isDesktopOnly: false`).

## Default Hotkeys

All annotation hotkeys are active only when **Annotation Mode** is turned **ON** (click the power icon on the floating toolbar, the ribbon icon, or run **Toggle PDF annotation mode** from the Command Palette) and focus is not inside a text field.

| Action | Default Key |
| --- | --- |
| Tick (Correct) stamp at cursor | `Q` |
| Cross (Wrong) stamp at cursor | `W` |
| Circle (Review) stamp at cursor | `E` |
| Insert textbox at cursor | `T` |
| Select / move tool | `V` |
| Freehand pen tool | `P` |
| Highlighter tool | `H` |
| Eraser tool | `X` |
| Undo / Redo | `Ctrl+Z` / `Ctrl+Y` (or `Cmd` on macOS) |
| Delete selected stamp or textbox | `Delete` / `Backspace` |
| Clear selection / return to Select tool | `Escape` |

You can customize every tool and shape hotkey in **Settings → PDF MCQ Annotator**.

## Custom Shapes & Icon Replacement

Open **Settings → PDF MCQ Annotator**:

1. **Replace built-in icons** — Click **Edit icon** next to Tick, Cross, or Circle to pick a 1-click preset or paste:
   - An **SVG path** (`d="..."` with custom `viewBox`)
   - **Raw SVG code** (`<svg>...</svg>`, sanitized before rendering; use `currentColor` to inherit your chosen color)
   - Any **Unicode or Emoji symbol** (`✔`, `✘`, `★`, `?`, `!`, `→`, `🔥`, `A`, `B`, `C`, `D`)
2. **Add new shapes** — Click **Add custom shape** to create unlimited stamps from starter templates or from scratch, configuring name, keybinding, color, size, stroke width, and opacity.
3. **Reset built-ins** — Click **Reset built-in shapes** to restore the default Tick, Cross, and Circle without removing your custom shapes.

## JSON Sidecar Storage

- Annotations are saved automatically (debounced) as JSON files inside `.pdf-mcq-annotations/` in your vault (configurable under **Settings → PDF MCQ Annotator → JSON sidecar folder**).
- Sidecar filenames combine a sanitized PDF path suffix with a deterministic FNV-1a hash (`<path>__<hash>.json`) to avoid collisions while staying human-readable.
- Original `.pdf` files are never altered.
- Renaming or moving a PDF inside Obsidian automatically migrates its sidecar JSON file (reconciling unsaved edits and backing up conflicting destinations).
- Click the **Export** icon on the toolbar (or run **Export PDF MCQ mistake notes to Markdown**) to generate `<PDF Name> - MCQ Review Notes.md`.
- **Custom SVG security:** User-supplied `svg-code` stamps are parsed via `DOMParser` and reconstructed using a strict element/attribute allowlist that permits safe geometry, gradients, and local-only `#id` references while rejecting scripts, `style`, `href`/`src`, external `url(...)` values, and HTML/navigation elements.
- **Data integrity:** Sidecars are validated on load (`version: 1`). Corrupt or externally modified files are never silently overwritten; conflicts prompt for resolution with automatic backups.
- **Folder migration:** Changing the JSON sidecar folder requires clicking **Apply & migrate**, which validates the path, checks for collisions, copies and verifies files, and rolls back on failure.
- **Save indicator dot:** Green = saved, amber = unsaved/saving, red = save error (click to retry), purple = sync conflict (click to resolve), red ring = corrupt/unreadable file (click to inspect/recover).

## Installation

### From Obsidian Community Plugins

Official listing: https://community.obsidian.md/plugins/pdf-mcq-annotator

1. Open **Settings → Community plugins** in Obsidian.
2. Disable **Restricted mode** if prompted.
3. Click **Browse**, search for **PDF MCQ Annotator**, and click **Install**, then **Enable** (or use **Add to Obsidian** on the official listing page).
4. Once synced into the in-app directory, updates arrive automatically.

### Manual Installation

1. Download `main.js`, `styles.css`, and `manifest.json` from the latest GitHub Release (or build them locally with `npm install && npm run build`).
2. Copy those three files into:
   ```text
   <Your Obsidian Vault>/.obsidian/plugins/pdf-mcq-annotator/
   ```
3. Open **Settings → Community plugins**, reload the plugin list, and enable **PDF MCQ Annotator**.
4. Open any `.pdf` file — the floating annotation toolbar appears automatically.

## Development

```bash
npm install
npm run dev       # Watch mode with inline sourcemaps
npm run typecheck # Strict TypeScript type checking
npm run lint      # ESLint with eslint-plugin-obsidianmd
npm run build     # Production bundle -> main.js
```

### Project Structure

```text
├── src/
│   ├── types.ts          # Shared TypeScript interfaces
│   ├── constants.ts      # Defaults, palettes, keybinding helpers
│   ├── renderer.ts       # Safe SVG/symbol rendering & smooth stroke math
│   ├── storage.ts        # JSON sidecar backend & Markdown exporter
│   ├── textInspector.ts  # Excalidraw-style floating textbox inspector
│   ├── pdfSession.ts     # Overlay mounting, toolbar, ink & stamp interactions
│   ├── settings.ts       # Plugin settings tab & shape/icon modals
│   └── main.ts           # Plugin lifecycle, commands & workspace sync
├── .github/workflows/
│   └── release.yml       # Attested release build workflow
├── esbuild.config.mjs    # Reproducible CommonJS build config
├── tsconfig.json         # Strict TypeScript compiler config
├── manifest.json         # Obsidian plugin manifest
├── versions.json         # Obsidian compatibility map
├── styles.css            # Plugin stylesheet
├── CONTRIBUTING.md       # Contribution guidelines
└── LICENSE               # MIT License
```

## License

MIT License — Copyright (c) 2026 Rohit Kumar. See [LICENSE](LICENSE).
