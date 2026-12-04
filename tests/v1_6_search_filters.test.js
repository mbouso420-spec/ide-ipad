import { describe, test } from "node:test";
import assert from "node:assert/strict";
import "./setup.js";

import {
  compilePathFilter,
  matchesPathFilters,
  searchInFiles,
  searchInProjectFiles,
  buildReplaceAllPreview,
  replaceInProjectFiles
} from "../js/search/projectSearch.js";
import { initGlobalSearchModal } from "../js/ui/globalSearchModal.js";

describe("v1.6 Búsqueda Global: filtros de ruta y vista previa de reemplazo", () => {
  describe("1. compilePathFilter y matchesPathFilters", () => {
    test("filtra por extensiones, comodines * y ?, y múltiples patrones separados por comas", () => {
      const jsCss = compilePathFilter("*.js, *.css");
      assert.equal(jsCss.active, true);
      assert.equal(jsCss.test("src/app.js"), true);
      assert.equal(jsCss("styles/main.css"), true);
      assert.equal(jsCss.test("README.md"), false);
      assert.equal(jsCss.test("src/app.jsx"), false);

      const singleChar = compilePathFilter("app?.js");
      assert.equal(singleChar.test("src/app1.js"), true);
      assert.equal(singleChar.test("src/appA.js"), true);
      assert.equal(singleChar.test("src/app12.js"), false);

      const dotExt = compilePathFilter(".ts, .tsx");
      assert.equal(dotExt.test("src/index.ts"), true);
      assert.equal(dotExt.test("src/App.tsx"), true);
      assert.equal(dotExt.test("src/index.js"), false);
    });

    test("filtra por prefijos de carpeta, globs de ruta y separadores Windows", () => {
      const srcFilter = compilePathFilter("src/");
      assert.equal(srcFilter.test("src/app.js"), true);
      assert.equal(srcFilter.test("src\\ui\\modal.js"), true);
      assert.equal(srcFilter.test("packages/src/index.js"), true);
      assert.equal(srcFilter.test("src2/app.js"), false);
      assert.equal(srcFilter.test("dist/app.js"), false);

      const globPath = compilePathFilter("src/**/*.js");
      assert.equal(globPath.test("src/app.js"), true);
      assert.equal(globPath.test("src/ui/nested/modal.js"), true);
      assert.equal(globPath.test("src/ui/style.css"), false);
      assert.equal(globPath.test("other/src/app.js"), false);

      const deepTests = compilePathFilter("**/tests/**");
      assert.equal(deepTests.test("tests/unit.js"), true);
      assert.equal(deepTests.test("pkg/tests/unit.js"), true);
      assert.equal(deepTests.test("mytests/unit.js"), false);
    });

    test("matchesPathFilters aplica inclusión y da prioridad a exclusión", () => {
      assert.equal(matchesPathFilters("src/app.js", "*.js, *.css", "dist/, tests/, *.min.js"), true);
      assert.equal(matchesPathFilters("src/app.min.js", "*.js, *.css", "dist/, tests/, *.min.js"), false);
      assert.equal(matchesPathFilters("dist/bundle.js", "*.js, *.css", "dist/, tests/, *.min.js"), false);
      assert.equal(matchesPathFilters("tests/app.test.js", "*.js, *.css", "dist/, tests/, *.min.js"), false);
      assert.equal(matchesPathFilters("src/styles.css", "*.js, *.css", "dist/, tests/, *.min.js"), true);
      assert.equal(matchesPathFilters("docs/guide.md", "*.js, *.css", "dist/, tests/, *.min.js"), false);
      assert.equal(matchesPathFilters("docs/guide.md", "", ""), true);

      // Reutilización de filtros precompilados
      const inc = compilePathFilter("src/");
      const exc = compilePathFilter("*.min.js");
      assert.equal(matchesPathFilters("src/main.js", inc, exc), true);
      assert.equal(matchesPathFilters("src/main.min.js", inc, exc), false);
    });

    test("maneja entradas maliciosas o patológicas en tiempo lineal sin ReDoS ni excepciones", () => {
      const start = Date.now();
      const maliciousPatterns = [
        "(a+)+$",
        "([a-zA-Z]+)*",
        `${"*".repeat(50000)}a`,
        `${"a*".repeat(500)}b`,
        `${"foo/,".repeat(500)}bar/`,
        "\\d+\\w+[^\\s]+(?=test)",
        null,
        undefined,
        12345
      ];
      const longPath = `src/${"a".repeat(300)}/file.js`;

      for (const pat of maliciousPatterns) {
        const filter = compilePathFilter(pat);
        assert.equal(typeof filter.test, "function");
        const result = filter.test(longPath);
        assert.equal(typeof result, "boolean");
      }

      // Los caracteres regex en patrones de ruta se tratan como literales
      const literalRegexChars = compilePathFilter("file(1)+[test].js");
      assert.equal(literalRegexChars.test("src/file(1)+[test].js"), true);
      assert.equal(literalRegexChars.test("src/file1test.js"), false);

      const elapsed = Date.now() - start;
      assert.ok(elapsed < 200, `compilePathFilter tardó demasiado (${elapsed}ms)`);
    });
  });

  describe("2. searchInProjectFiles y replaceInProjectFiles con incluir/excluir", () => {
    const sampleFiles = [
      { id: "1", path: "src/app.js", content: "const token = 'abc';\nconsole.log(token);" },
      { id: "2", path: "src/app.min.js", content: "const token='abc';console.log(token);" },
      { id: "3", path: "src/styles.css", content: "/* token */\n.token { color: red; }" },
      { id: "4", path: "dist/bundle.js", content: "var token = 'abc';" },
      { id: "5", path: "tests/app.test.js", content: "assert(token === 'abc');" },
      { id: "6", path: "README.md", content: "Documentación sobre token." }
    ];

    test("searchInProjectFiles (alias de searchInFiles) filtra por includePattern y excludePattern", () => {
      assert.equal(searchInProjectFiles, searchInFiles);

      const onlyJsCss = searchInProjectFiles(sampleFiles, "token", {
        includePattern: "*.js, *.css",
        excludePattern: "dist/, tests/, *.min.js"
      });
      assert.equal(onlyJsCss.error, null);
      assert.deepEqual(
        onlyJsCss.results.map((r) => r.path),
        ["src/app.js", "src/styles.css"]
      );
      assert.equal(onlyJsCss.filesMatched, 2);
      assert.equal(onlyJsCss.totalMatches, 4);

      const onlySrc = searchInProjectFiles(sampleFiles, "token", {
        includePattern: "src/",
        excludePattern: "*.css, *.min.js"
      });
      assert.deepEqual(onlySrc.results.map((r) => r.path), ["src/app.js"]);
    });

    test("searchInProjectFiles mantiene protección anti-ReDoS intacta", () => {
      const blocked = searchInProjectFiles(sampleFiles, "(a+)+$", {
        isRegex: true,
        includePattern: "*.js"
      });
      assert.ok(blocked.error && blocked.error.includes("cuantificadores anidados"));
      assert.equal(blocked.totalMatches, 0);
    });

    test("replaceInProjectFiles respeta filtros, no muta entradas y soporta literal y regex", () => {
      const rep = replaceInProjectFiles(sampleFiles, "token", "$&AUTH", {
        includePattern: "src/",
        excludePattern: "*.min.js, *.css"
      });
      assert.equal(rep.error, null);
      assert.equal(rep.filesAffected, 1);
      assert.equal(rep.totalReplacements, 2);
      assert.equal(rep.changes[0].path, "src/app.js");
      // En modo literal "$&" NO debe expandirse
      assert.equal(rep.changes[0].newContent, "const $&AUTH = 'abc';\nconsole.log($&AUTH);");
      // Inmutabilidad: el archivo original no fue mutado
      assert.equal(sampleFiles[0].content, "const token = 'abc';\nconsole.log(token);");

      // En modo regex los grupos de captura ($1) sí se expanden
      const regexRep = replaceInProjectFiles(sampleFiles, "(tok)(en)", "$2_$1", {
        isRegex: true,
        includePattern: "src/app.js"
      });
      assert.equal(regexRep.error, null);
      assert.equal(regexRep.changes[0].newContent, "const en_tok = 'abc';\nconsole.log(en_tok);");

      // Anti-ReDoS también en replaceInProjectFiles
      const unsafeRep = replaceInProjectFiles(sampleFiles, "(a+)+$", "x", { isRegex: true });
      assert.ok(unsafeRep.error);
      assert.equal(unsafeRep.changes.length, 0);
    });
  });

  describe("3. buildReplaceAllPreview", () => {
    test("calcula resumen exacto de archivos/reemplazos y acota muestras antes/después", () => {
      const files = Array.from({ length: 12 }, (_, idx) => ({
        path: `src/file${idx + 1}.js`,
        content: [
          `const foo = ${idx + 1}; const foo2 = foo;`,
          `function run${idx + 1}() { return foo; }`,
          `export const x${idx + 1} = foo;`,
          `// extra foo line`,
          `// another foo line`
        ].join("\n")
      }));

      const searchRes = searchInProjectFiles(files, "foo", { matchWholeWord: true });
      const preview = buildReplaceAllPreview(searchRes, "foo", "bar", {
        matchWholeWord: true,
        maxPreviewFiles: 3,
        maxSamplesPerFile: 2,
        maxTotalSamples: 5
      });

      assert.equal(preview.error, null);
      assert.equal(preview.filesAffected, 12);
      // Cada archivo tiene 6 matches de palabra completa "foo" (foo2 no coincide)
      assert.equal(preview.totalReplacements, 72);
      assert.equal(preview.samples.length, 3);
      assert.equal(preview.omittedFiles, 9);
      assert.equal(preview.truncated, true);

      // Archivo 1: máximo 2 líneas de muestra (deduplicadas por número de línea)
      assert.equal(preview.samples[0].path, "src/file1.js");
      assert.equal(preview.samples[0].lines.length, 2);
      assert.equal(preview.samples[0].lines[0].line, 1);
      assert.equal(preview.samples[0].lines[0].before, "const foo = 1; const foo2 = foo;");
      assert.equal(preview.samples[0].lines[0].after, "const bar = 1; const foo2 = bar;");
      assert.equal(preview.samples[0].lines[0].replacements, 2);
      assert.equal(preview.samples[0].omittedLines, 3);

      // Límite global maxTotalSamples = 5 => archivo 1 (2) + archivo 2 (2) + archivo 3 (1)
      assert.equal(preview.samples[1].lines.length, 2);
      assert.equal(preview.samples[2].lines.length, 1);
    });

    test("acepta results array directo, protege contra ReDoS y escapa $ en reemplazo literal", () => {
      const files = [{ path: "src/a.js", content: "const price = USD;" }];
      const searchRes = searchInProjectFiles(files, "USD");
      const preview = buildReplaceAllPreview(searchRes.results, "USD", "$$100$&");
      assert.equal(preview.error, null);
      assert.equal(preview.filesAffected, 1);
      assert.equal(preview.totalReplacements, 1);
      assert.equal(preview.samples[0].lines[0].after, "const price = $$100$&;");

      const unsafe = buildReplaceAllPreview(searchRes.results, "(a+)+$", "x", { isRegex: true });
      assert.ok(unsafe.error);
      assert.equal(unsafe.filesAffected, 0);
    });
  });

  describe("4. globalSearchModal: filtros dinámicos y confirmación de Reemplazar todo", () => {
    function setupMockSearchDom() {
      document.body.innerHTML = "";
      const dialog = document.createElement("dialog");
      dialog.id = "global-search-dialog";
      dialog.open = false;
      dialog.showModal = () => { dialog.open = true; };
      dialog.close = () => { dialog.open = false; };
      const header = document.createElement("div");
      header.className = "search-dialog-header";
      const input = document.createElement("input");
      input.id = "global-search-input";
      const stats = document.createElement("div");
      stats.id = "global-search-stats";
      const results = document.createElement("div");
      results.id = "global-search-results";

      header.appendChild(input);
      header.appendChild(stats);
      dialog.appendChild(header);
      dialog.appendChild(results);

      const openBtn = document.createElement("button");
      openBtn.id = "btn-global-search";
      const closeBtn = document.createElement("button");
      closeBtn.id = "btn-close-global-search";
      const btnCase = document.createElement("button");
      btnCase.id = "btn-search-case";
      const btnWord = document.createElement("button");
      btnWord.id = "btn-search-word";
      const btnRegex = document.createElement("button");
      btnRegex.id = "btn-search-regex";

      document.body.appendChild(dialog);
      document.body.appendChild(openBtn);
      document.body.appendChild(closeBtn);
      document.body.appendChild(btnCase);
      document.body.appendChild(btnWord);
      document.body.appendChild(btnRegex);

      return { dialog, input, stats, results, openBtn };
    }

    test("monta filtros incluir/excluir, filtra resultados y exige confirmación con vista previa antes de reemplazar", async () => {
      const { input, results, openBtn } = setupMockSearchDom();
      const files = [
        { id: "1", path: "src/app.js", content: "const msg = '<b>hola</b>';" },
        { id: "2", path: "dist/app.js", content: "const msg = '<b>hola</b>';" },
        { id: "3", path: "src/notes.md", content: "hola mundo" }
      ];
      const appliedPayloads = [];

      const modal = initGlobalSearchModal({
        getFiles: () => files,
        onSelectMatch: () => {},
        onReplaceAll: (res) => {
          appliedPayloads.push(res);
          for (const ch of res.changes) {
            const target = files.find((f) => f.path === ch.path);
            if (target) target.content = ch.newContent;
          }
        }
      });

      const includeInput = document.getElementById("global-search-include");
      const excludeInput = document.getElementById("global-search-exclude");
      const replaceInput = document.getElementById("global-search-replace-input");
      const replaceBtn = document.getElementById("btn-global-replace-all");
      const previewEl = document.getElementById("global-search-replace-preview");

      assert.ok(includeInput, "Debe montar input de incluir archivos");
      assert.ok(excludeInput, "Debe montar input de excluir archivos");
      assert.ok(replaceInput, "Debe montar input de reemplazo");
      assert.ok(replaceBtn, "Debe montar botón Reemplazar todo");
      assert.ok(previewEl, "Debe montar panel de vista previa");

      openBtn.click();
      input.value = "hola";
      includeInput.value = "*.js";
      excludeInput.value = "dist/";
      input.dispatchEvent(new Event("input"));
      await new Promise((r) => setTimeout(r, 180));

      // Solo debe coincidir src/app.js (dist/app.js excluido, src/notes.md no es *.js)
      const rows = results.querySelectorAll(".search-match-row");
      assert.equal(rows.length, 1);
      assert.equal(rows[0].dataset.path, "src/app.js");
      assert.equal(replaceBtn.disabled, false);

      // Pulsar "Reemplazar todo" muestra la vista previa SIN aplicar todavía
      replaceInput.value = "<img src=x onerror=alert(1)>";
      replaceBtn.click();

      assert.equal(appliedPayloads.length, 0, "No debe aplicar el reemplazo antes de confirmar");
      assert.equal(previewEl.hidden, false, "Debe mostrar el panel de vista previa");
      const summaryEl = previewEl.querySelector("strong");
      const samplesEl = previewEl.querySelector(".search-replace-preview-samples");
      assert.ok(summaryEl && summaryEl.textContent.includes("1 reemplazo"));
      assert.ok(summaryEl.textContent.includes("1 archivo"));
      // Verificar escape HTML estricto (anti-XSS)
      assert.ok(samplesEl && !samplesEl.innerHTML.includes("<img src=x"), "La vista previa debe escapar HTML");
      assert.ok(samplesEl.innerHTML.includes("&lt;img src=x onerror=alert(1)&gt;"));

      // Cancelar cierra la vista previa sin aplicar cambios
      const cancelBtn = document.getElementById("btn-cancel-replace-all");
      assert.ok(cancelBtn);
      cancelBtn.click();
      assert.equal(previewEl.hidden, true);
      assert.equal(appliedPayloads.length, 0);

      // Volver a abrir vista previa y confirmar
      replaceBtn.click();
      assert.equal(previewEl.hidden, false);
      const confirmBtn = document.getElementById("btn-confirm-replace-all");
      assert.ok(confirmBtn);
      confirmBtn.click();
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(appliedPayloads.length, 1);
      assert.equal(appliedPayloads[0].filesAffected, 1);
      assert.equal(appliedPayloads[0].totalReplacements, 1);
      assert.equal(files[0].content, "const msg = '<b><img src=x onerror=alert(1)></b>';");
      assert.equal(files[1].content, "const msg = '<b>hola</b>';", "dist/app.js no debe modificarse");

      modal.destroy();
    });
  });
});
