import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ESLint } from "eslint";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const eslintConfigPath = path.join(root, "tests", "eslint.config.js");

// Guarda de regresión del BUG-23: una llamada a una función inexistente (ReferenceError)
// rompía el arranque completo de la app y ningún test unitario lo detectaba.
test("análisis estático: ningún identificador indefinido, variable sin usar ni error de sintaxis en js/, sw.js, scripts/ y tests/", async () => {
  const requiredRootAndModularFiles = [
    "index.html",
    "legal.html",
    "llms.txt",
    "manifest.json",
    "sw.js",
    "scripts/take_real_screenshots.js",
    "tests/eslint.config.js",
    "tests/helpers/appMeta.js",
    "tests/helpers/staticServer.js",
    "tests/helpers/swHarness.js",
    "js/app.js",
    "js/i18n/i18n.js",
    "js/utils/encoding.js",
    "js/utils/dom.js",
    "js/utils/storage.js",
    "js/preview/jsTokenUtils.js",
    "js/editor/languageConfig.js",
    "js/editor/errorMarkersController.js",
    "js/editor/fallbackEditor.js",
    "js/workspace/autosaveManager.js",
    "js/workspace/tabManager.js",
    "js/workspace/githubLazySync.js",
    "js/workspace/broadcastSync.js",
    "js/ui/confirmDialog.js",
    "js/ui/statusBarController.js",
    "js/ui/bottomDrawer.js",
    "js/ui/livePreviewModal.js"
  ];
  for (const relPath of requiredRootAndModularFiles) {
    assert.ok(fs.existsSync(path.join(root, relPath)), `Falta archivo clave requerido: ${relPath}`);
  }

  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: eslintConfigPath
  });

  const results = await eslint.lintFiles([
    "js/**/*.js",
    "sw.js",
    "scripts/*.js",
    "tests/*.js",
    "tests/*.mjs",
    "tests/helpers/*.js"
  ]);
  const lintedPaths = new Set(results.map((r) => path.relative(root, r.filePath).split(path.sep).join("/")));
  for (const modPath of requiredRootAndModularFiles.filter((p) => p.endsWith(".js"))) {
    assert.ok(lintedPaths.has(modPath), `El linter debe analizar el archivo modular ${modPath}`);
  }
  const problems = results.flatMap((r) =>
    r.messages.map((m) => `${path.relative(root, r.filePath)}:${m.line}:${m.column} ${m.ruleId || "parse"} ${m.message}`)
  );
  assert.ok(results.length >= 170, `se esperaban ≥170 archivos analizados, hubo ${results.length}`);
  assert.deepEqual(problems, []);
});
