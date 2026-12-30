import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";

export default defineConfig([
  globalIgnores(["node_modules", "main.js", "esbuild.config.mjs", "tests"]),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
      parserOptions: {
        projectService: {
          allowDefaultProject: ["eslint.config.mjs"],
        },
      },
    },
    rules: {
      "obsidianmd/ui/sentence-case": [
        "warn",
        {
          brands: [
            "Obsidian",
            "Excalidraw",
            "Handwriting Natively",
            "Lucide",
            "GitHub",
            "Markdown",
            "Unicode",
          ],
          acronyms: ["PDF", "MCQ", "SVG", "JSON", "URL", "OK", "MD", "UI", "XL", "FNV"],
        },
      ],
    },
  },
]);
