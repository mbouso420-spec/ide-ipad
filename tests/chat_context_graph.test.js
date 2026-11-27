import { describe, test } from "node:test";
import assert from "node:assert/strict";
import "./setup.js";

import {
  MAX_PROJECT_TREE_ENTRIES,
  analyzeProjectRelationships,
  buildProjectStructureSummary,
  extractFileReferenceSpecifiers,
  resolveSpecifierToProjectPath,
  buildProjectPathIndex
} from "../js/ai/projectContextGraph.js";
import { createChatPromptContext } from "../js/ai/chatPromptContext.js";
import { getAiThinkingSpeed, setAiThinkingSpeed } from "../js/ai/providers.js";

function makePromptCtx(snapshotRef) {
  return createChatPromptContext({
    extraTabsBar: null,
    promptInput: null,
    composerForm: null,
    tokenCounterEl: null,
    getContextSnapshot: () => snapshotRef.current,
    getTokenContextSnapshot: () => snapshotRef.current,
    onResolveFileContent: async () => false,
    getActiveProviderId: () => "gemini",
    getActiveModelId: () => "gemini-2.5-flash",
    hasActiveApiKey: () => true,
    isDestroyed: () => false,
    isPanelVisible: () => false
  });
}

describe("Grafo de contexto del proyecto y correlatividad entre archivos", () => {
  test("detecta relaciones HTML <-> CSS / JS / imágenes binarias (ida y vuelta)", () => {
    const htmlFile = {
      id: "pages/galeria.html",
      path: "pages/galeria.html",
      lang: "html",
      isBinary: false,
      contentLoaded: true,
      content: [
        '<!doctype html>',
        '<link rel="stylesheet" href="../css/styles.css">',
        '<script type="module" src="./galeria.js"></script>',
        '<img src="../img/foto-01.jpg?v=2#top">'
      ].join("\n")
    };
    const cssFile = {
      id: "css/styles.css",
      path: "css/styles.css",
      lang: "css",
      isBinary: false,
      contentLoaded: true,
      content: 'body { background: url("../img/foto-01.jpg"); }'
    };
    const jsFile = {
      id: "pages/galeria.js",
      path: "pages/galeria.js",
      lang: "js",
      isBinary: false,
      contentLoaded: true,
      content: 'export function init() { return 1; }'
    };
    const imgEntry = {
      id: "img/foto-01.jpg",
      path: "img/foto-01.jpg",
      lang: "binary",
      isBinary: true
    };

    const forwardSnap = {
      activeFile: htmlFile,
      projectFiles: [htmlFile, cssFile, jsFile],
      allProjectEntries: [htmlFile, cssFile, jsFile, imgEntry]
    };
    const forward = analyzeProjectRelationships(forwardSnap);
    assert.deepEqual(forward.outgoing, ["css/styles.css", "pages/galeria.js", "img/foto-01.jpg"]);
    assert.deepEqual(
      forward.relatedTextFiles.map((r) => r.file.path),
      ["css/styles.css", "pages/galeria.js"]
    );

    const reverseSnap = {
      activeFile: cssFile,
      projectFiles: [htmlFile, cssFile, jsFile],
      allProjectEntries: [htmlFile, cssFile, jsFile, imgEntry]
    };
    const reverse = analyzeProjectRelationships(reverseSnap);
    assert.deepEqual(reverse.outgoing, ["img/foto-01.jpg"]);
    assert.deepEqual(reverse.incoming, ["pages/galeria.html"]);
    assert.deepEqual(reverse.relatedTextFiles.map((r) => r.file.path), ["pages/galeria.html"]);
  });

  test("resuelve imports ES/TS relativos (./utils, ../shared/config, carpeta /index.js) en ida y vuelta", () => {
    const mainJs = {
      id: "src/app/main.js",
      path: "src/app/main.js",
      lang: "js",
      contentLoaded: true,
      content: [
        'import { formatDate } from "./utils";',
        'import cfg from "../shared/config";',
        'import { renderUi } from "./ui";'
      ].join("\n")
    };
    const utilsTs = {
      id: "src/app/utils.ts",
      path: "src/app/utils.ts",
      lang: "ts",
      contentLoaded: true,
      content: "export const formatDate = () => 'ok';"
    };
    const configJs = {
      id: "src/shared/config.js",
      path: "src/shared/config.js",
      lang: "js",
      contentLoaded: true,
      content: "export default { env: 'prod' };"
    };
    const uiIndex = {
      id: "src/app/ui/index.js",
      path: "src/app/ui/index.js",
      lang: "js",
      contentLoaded: true,
      content: 'import cfg from "../../shared/config";\nexport const renderUi = () => cfg;'
    };

    const allFiles = [mainJs, utilsTs, configJs, uiIndex];
    const forward = analyzeProjectRelationships({ activeFile: mainJs, projectFiles: allFiles });
    assert.deepEqual(forward.outgoing, ["src/app/utils.ts", "src/shared/config.js", "src/app/ui/index.js"]);

    const reverse = analyzeProjectRelationships({ activeFile: configJs, projectFiles: allFiles });
    assert.deepEqual(reverse.incoming.sort(), ["src/app/main.js", "src/app/ui/index.js"]);
  });

  test("detecta #include C/C++ y empareja automáticamente cabeceras .h/.hpp con .c/.cpp (incluyendo src <-> include)", () => {
    const motorCpp = {
      id: "src/motor.cpp",
      path: "src/motor.cpp",
      lang: "cpp",
      contentLoaded: true,
      content: '#include <iostream>\n#include "config.hpp"\nint step() { return 1; }'
    };
    const motorHpp = {
      id: "include/motor.hpp",
      path: "include/motor.hpp",
      lang: "cpp",
      contentLoaded: true,
      content: "#pragma once\nint step();"
    };
    const configHpp = {
      id: "include/config.hpp",
      path: "include/config.hpp",
      lang: "cpp",
      contentLoaded: true,
      content: "#define MAX_VAL 10"
    };

    const res = analyzeProjectRelationships({
      activeFile: motorCpp,
      projectFiles: [motorCpp, motorHpp, configHpp]
    });
    assert.deepEqual(res.outgoing, ["include/config.hpp"]);
    assert.deepEqual(res.paired, ["include/motor.hpp"]);
    assert.deepEqual(
      res.relatedTextFiles.map((r) => r.file.path),
      ["include/config.hpp", "include/motor.hpp"]
    );
  });

  test("resuelve imports de Python y módulos mod en Rust", () => {
    const pyMain = {
      id: "app/routes.py",
      path: "app/routes.py",
      lang: "python",
      contentLoaded: true,
      content: "from .helpers import calc\nimport pkg.service as svc\n"
    };
    const pyHelpers = {
      id: "app/helpers.py",
      path: "app/helpers.py",
      lang: "python",
      contentLoaded: true,
      content: "def calc(): return 42"
    };
    const pyService = {
      id: "pkg/service.py",
      path: "pkg/service.py",
      lang: "python",
      contentLoaded: true,
      content: "NAME = 'svc'"
    };
    const pyAnalysis = analyzeProjectRelationships({
      activeFile: pyMain,
      projectFiles: [pyMain, pyHelpers, pyService]
    });
    assert.deepEqual(pyAnalysis.outgoing, ["app/helpers.py", "pkg/service.py"]);

    const rsLib = {
      id: "src/lib.rs",
      path: "src/lib.rs",
      lang: "rust",
      contentLoaded: true,
      content: "pub mod parser;\nmod ast;"
    };
    const rsParser = {
      id: "src/parser.rs",
      path: "src/parser.rs",
      lang: "rust",
      contentLoaded: true,
      content: "pub fn parse() {}"
    };
    const rsAstMod = {
      id: "src/ast/mod.rs",
      path: "src/ast/mod.rs",
      lang: "rust",
      contentLoaded: true,
      content: "pub struct Node;"
    };
    const rsAnalysis = analyzeProjectRelationships({
      activeFile: rsLib,
      projectFiles: [rsLib, rsParser, rsAstMod]
    });
    assert.deepEqual(rsAnalysis.outgoing, ["src/parser.rs", "src/ast/mod.rs"]);
  });

  test("filtra URLs externas y directorios ignorados como node_modules o .git", () => {
    const specs = extractFileReferenceSpecifiers(
      [
        '<script src="https://cdn.example.com/lib.js"></script>',
        '<img src="data:image/png;base64,AAAA">',
        '<a href="mailto:hola@ejemplo.com">mail</a>',
        '<a href="#seccion">ancla</a>',
        'import x from "./node_modules/pkg/index.js";',
        'import y from "./src/local.js";'
      ].join("\n"),
      "html"
    );
    const index = buildProjectPathIndex([
      "index.html",
      "src/local.js",
      "node_modules/pkg/index.js",
      ".git/config"
    ]);
    assert.equal(index.exactSet.has("node_modules/pkg/index.js"), false);
    assert.equal(index.exactSet.has(".git/config"), false);

    const resolved = specs
      .map((s) => resolveSpecifierToProjectPath(s, "index.html", index))
      .filter(Boolean);
    assert.deepEqual(resolved, ["src/local.js"]);
  });

  test("en repositorios grandes (>100 archivos con fotos binarias), prioriza carpeta actual, limita a 80 y resume carpetas omitidas", () => {
    const allProjectEntries = [];
    for (let i = 1; i <= 35; i += 1) {
      const n = String(i).padStart(2, "0");
      allProjectEntries.push({ id: `fotos/foto-${n}.jpg`, path: `fotos/foto-${n}.jpg`, isBinary: true });
    }
    for (let i = 1; i <= 50; i += 1) {
      const n = String(i).padStart(2, "0");
      allProjectEntries.push({ id: `archivo/notas-${n}.md`, path: `archivo/notas-${n}.md`, isBinary: false });
    }
    const capitulo13 = {
      id: "capitulos/cap-13.html",
      path: "capitulos/cap-13.html",
      lang: "html",
      isBinary: false,
      contentLoaded: true,
      content: '<link rel="stylesheet" href="../estilos/libro.css"><img src="../fotos/foto-13.jpg">'
    };
    const capitulo12 = {
      id: "capitulos/cap-12.html",
      path: "capitulos/cap-12.html",
      lang: "html",
      isBinary: false,
      contentLoaded: true,
      content: "<p>12</p>"
    };
    const estiloLibro = {
      id: "estilos/libro.css",
      path: "estilos/libro.css",
      lang: "css",
      isBinary: false,
      contentLoaded: true,
      content: "body { color: #111; }"
    };
    for (let i = 1; i <= 20; i += 1) {
      const n = String(i).padStart(2, "0");
      if (n !== "12" && n !== "13") {
        allProjectEntries.push({ id: `capitulos/cap-${n}.html`, path: `capitulos/cap-${n}.html`, isBinary: false });
      }
    }
    allProjectEntries.push(capitulo12, capitulo13, estiloLibro);

    const snapshot = {
      projectName: "fotolibro-familiar",
      projectKind: "github",
      githubRepo: { owner: "usuario", repo: "fotolibro", branch: "main" },
      activeFile: capitulo13,
      projectFiles: [capitulo12, capitulo13, estiloLibro],
      allProjectEntries
    };

    const analysis = analyzeProjectRelationships(snapshot);
    const summary = buildProjectStructureSummary(snapshot, analysis);

    assert.match(summary, /Proyecto: fotolibro-familiar \(GitHub: usuario\/fotolibro, rama main\)/);
    assert.match(summary, /Carpeta actual: capitulos/);
    assert.match(summary, /capitulos\/cap-13\.html \(activo\)/);
    assert.match(summary, /capitulos\/cap-12\.html/);
    assert.match(summary, /estilos\/libro\.css/);
    assert.match(summary, /fotos\/foto-13\.jpg \[binario\]/);
    assert.match(summary, /Correlatividad del archivo activo:/);
    assert.match(summary, /Referencia a: estilos\/libro\.css, fotos\/foto-13\.jpg/);
    assert.match(summary, /\.\.\. \(\+\d+ archivos más en:/);

    const listedLines = summary.split("\n").filter((l) => l.startsWith("- ") && !l.startsWith("- Referencia"));
    assert.equal(listedLines.length, MAX_PROJECT_TREE_ENTRIES);
  });

  test("buildSystemPrompt incluye reglas de contexto pasivo, correlatividad, deduplica adjuntos y sanitiza delimitadores", async () => {
    const prevSpeed = getAiThinkingSpeed();
    setAiThinkingSpeed("alta");
    try {
      const htmlDoc = {
        id: "web/index.html",
        path: "web/index.html",
        name: "web/index.html",
        lang: "html",
        isBinary: false,
        contentLoaded: true,
        content: [
          '<link rel="stylesheet" href="tema.css">',
          '<script type="module" src="app.js"></script>',
          '<script type="module" src="lazy.js"></script>',
          "```html\n<p>demo</p>\n```"
        ].join("\n")
      };
      const temaCss = {
        id: "web/tema.css",
        path: "web/tema.css",
        name: "web/tema.css",
        lang: "css",
        isBinary: false,
        contentLoaded: true,
        content: "body { margin: 0; }"
      };
      const appJs = {
        id: "web/app.js",
        path: "web/app.js",
        name: "web/app.js",
        lang: "js",
        isBinary: false,
        contentLoaded: true,
        content: "export const ok = true;"
      };
      const lazyJs = {
        id: "web/lazy.js",
        path: "web/lazy.js",
        name: "web/lazy.js",
        lang: "js",
        isBinary: false,
        contentLoaded: false,
        content: ""
      };

      const snapshotRef = {
        current: {
          projectName: "mi\nproyecto`malicioso",
          githubRepo: { owner: "org", repo: "web-app", branch: "main" },
          activeFile: htmlDoc,
          otherOpenFiles: [temaCss],
          projectFiles: [htmlDoc, temaCss, appJs, lazyJs],
          allProjectEntries: [htmlDoc, temaCss, appJs, lazyJs]
        }
      };

      const ctx = makePromptCtx(snapshotRef);
      await ctx.resolveExplicitMentionsInPrompt("revisá @web/tema.css", snapshotRef.current);

      const prompt = ctx.buildSystemPrompt(snapshotRef.current);

      // Reglas explícitas para saludos y preguntas generales (ej. printf)
      assert.match(prompt, /CONTEXTO PASIVO DE REFERENCIA/);
      assert.match(prompt, /printf/);
      assert.match(prompt, /NO menciones, resumas, analices ni reenvíes el archivo activo ni el proyecto/);

      // Metadatos sanitizados y estructura
      assert.ok(prompt.includes("Proyecto: mi proyecto malicioso (GitHub: org/web-app, rama main)"));
      assert.match(prompt, /Carpeta actual: web/);
      assert.match(prompt, /Correlatividad del archivo activo:/);
      assert.match(prompt, /Referencia a: web\/tema\.css, web\/app\.js, web\/lazy\.js/);

      // Archivo activo usa cerca segura de 4 backticks porque tiene ``` dentro
      assert.ok(prompt.includes("````html\n<link"));

      // web/tema.css fue mencionado manualmente -> aparece en PESTAÑA/MENCIONADO pero NO duplicado como ARCHIVO RELACIONADO
      assert.match(prompt, /--- ARCHIVO MENCIONADO \(@archivo\): web\/tema\.css/);
      assert.equal(prompt.includes("--- ARCHIVO RELACIONADO (referenciado por el archivo activo): web/tema.css"), false);

      // web/app.js sí se inyecta automáticamente como relacionado; web/lazy.js (contentLoaded: false) solo en la lista de correlatividad
      assert.match(prompt, /--- ARCHIVO RELACIONADO \(referenciado por el archivo activo\): web\/app\.js/);
      assert.equal(prompt.includes("--- ARCHIVO RELACIONADO (referenciado por el archivo activo): web/lazy.js"), false);

      // Modo pensamiento profundo sigue acotado para no romper saludos
      assert.match(prompt, /Para saludos o preguntas simples no relacionadas al proyecto, mantené una respuesta breve y natural/);

      ctx.destroy();
    } finally {
      setAiThinkingSpeed(prevSpeed);
    }
  });
});
