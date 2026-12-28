# Contributing to PDF MCQ Annotator

Thank you for helping improve **PDF MCQ Annotator**!

## Development Setup

```bash
npm ci
npm run typecheck
npm run lint
npm run build
```

For active development with watch mode and inline sourcemaps:

```bash
npm run dev
```

## Guidelines

- Write source code in strict TypeScript under `src/`.
- Avoid `innerHTML` / `outerHTML` / `insertAdjacentHTML`; use safe DOM APIs and `DOMParser` for user-supplied SVGs.
- Prefer Obsidian API helpers (`activeDocument`, `normalizePath`, `getMostRecentLeaf`, `FileView`) and sentence case for UI text.
- Keep `main.js`, `manifest.json`, and `styles.css` in sync with releases. Never commit personal `data.json` files.
- Ensure `npm run typecheck`, `npm run lint`, and `npm run build` pass before opening a pull request.

## Releases

Releases are tagged with semantic versions matching `manifest.json` (no `v` prefix, e.g., `1.0.2`). Pushing a release tag triggers `.github/workflows/release.yml`, which builds `main.js`, attaches signed GitHub artifact attestations for `main.js`, `manifest.json`, and `styles.css`, and publishes the GitHub Release.
