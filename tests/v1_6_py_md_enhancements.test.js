import "./setup.js";
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  buildPythonPreviewHtml,
  buildStandalonePythonPreview,
  collectPythonProjectFiles,
  MAX_PYTHON_FS_FILES,
  MAX_PYTHON_FS_FILE_BYTES,
  MAX_PYTHON_FS_TOTAL_BYTES
} from "../js/preview/pythonRunner.js";
import {
  buildMarkdownPreview,
  renderMarkdownDocumentHtml
} from "../js/preview/markdownPreview.js";
import { initLivePreviewModal } from "../js/ui/livePreviewModal.js";

function extractPyPayload(html) {
  const m = html.match(/<script id="__py_payload" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(m, "Debe existir el script __py_payload");
  assert.equal((m[1].match(/<\/script/gi) || []).length, 0, "El payload JSON no debe contener </script sin escapar");
  return JSON.parse(m[1]);
}

function extractPyRunnerSrc(html) {
  const m = html.match(/<script id="__py_runner_src" type="text\/plain">([\s\S]*?)<\/script>/);
  assert.ok(m, "Debe existir el script __py_runner_src");
  return m[1];
}

describe("v1.6 Mejoras: Python 3 multi-archivo en Pyodide FS y Markdown enriquecido", () => {
  describe("1. Python 3 multi-archivo en Pyodide FS", () => {
    test("recolecta extensiones seguras, excluye rutas sensibles, binarios e ignorados", () => {
      const files = [
        { path: "app/main.py", shortName: "main.py", content: "import helper\nprint(open('datos.csv').read())" },
        { path: "app/helper.py", content: "def saludo(): return 'hola'" },
        { path: "app/datos.csv", content: "a,b\n1,2" },
        { path: "app/config.ini", content: "[db]\nhost=localhost" },
        { path: "app/settings.cfg", content: "debug=true" },
        { path: "app/meta.yaml", content: "name: demo" },
        { path: "app/extra.yml", content: "ok: true" },
        { path: "app/notas.txt", content: "hola" },
        { path: "app/tabla.tsv", content: "x\ty\n1\t2" },
        { path: "app/readme.md", content: "# Doc" },
        { path: "shared/utils.py", content: "VAL = 42" },
        { path: "shared/schema.json", content: '{"v":1}' },
        // Sensibles (deben excluirse)
        { path: ".env", content: "API_KEY=super-secret" },
        { path: "app/.env.local", content: "TOKEN=abc" },
        { path: "studio-ide-claves.vault.json", content: '{"cipher":"x"}' },
        { path: "app/my_secret_keys.json", content: '{"k":"v"}' },
        { path: "auth/credentials.txt", content: "user:pass" },
        { path: "certs/server.pem", content: "-----BEGIN CERT-----" },
        { path: "certs/private.key", content: "-----BEGIN KEY-----" },
        // Binarios / no cargados / directorios ignorados / extensiones no permitidas
        { path: "app/logo.png", isBinary: true, content: "PNG", base64: "iVBORw0=" },
        { path: "app/binario.txt", isBinary: true, content: "binary" },
        { path: "app/lazy.py", isLoaded: false, content: "" },
        { path: "node_modules/pkg/index.py", content: "x = 1" },
        { path: "venv/lib/mod.py", content: "y = 2" },
        { path: "app/script.sh", content: "echo hi" }
      ];

      const html = buildPythonPreviewHtml(files[0], files, "app", { bridgeNonce: "py-nonce-1" });
      assert.strictEqual(buildPythonPreviewHtml, buildStandalonePythonPreview);
      const payload = extractPyPayload(html);

      assert.equal(payload.baseFolder, "app");
      const mountedPaths = payload.modules.map((m) => m.projectPath || m.path).sort();
      assert.deepEqual(mountedPaths, [
        "app/config.ini",
        "app/datos.csv",
        "app/extra.yml",
        "app/helper.py",
        "app/meta.yaml",
        "app/notas.txt",
        "app/readme.md",
        "app/settings.cfg",
        "app/tabla.tsv",
        "shared/schema.json",
        "shared/utils.py"
      ]);

      // Ningún secreto debe filtrarse al HTML generado
      assert.ok(!html.includes("API_KEY=super-secret"));
      assert.ok(!html.includes("TOKEN=abc"));
      assert.ok(!html.includes("studio-ide-claves.vault.json"));
      assert.ok(!html.includes("my_secret_keys.json"));
      assert.ok(!html.includes("credentials.txt"));
      assert.ok(!html.includes("server.pem"));
      assert.ok(!html.includes("private.key"));
      assert.ok(!html.includes("node_modules/pkg/index.py"));
      assert.ok(!html.includes("script.sh"));

      // Prefijos de módulos recargables
      assert.ok(payload.modPrefixes.includes("helper"));
      assert.ok(payload.modPrefixes.includes("shared"));
    });

    test("respeta límites de cantidad (40), tamaño por archivo (256 KB) y total (2 MB)", () => {
      assert.equal(MAX_PYTHON_FS_FILES, 40);
      assert.equal(MAX_PYTHON_FS_FILE_BYTES, 256 * 1024);
      assert.equal(MAX_PYTHON_FS_TOTAL_BYTES, 2 * 1024 * 1024);

      // 1. Límite de 40 archivos (priorizando carpeta local y .py)
      const manyFiles = [
        { path: "src/main.py", content: "print(1)" },
        ...Array.from({ length: 50 }, (_, i) => ({
          path: i < 20 ? `src/mod_${i}.py` : `other/data_${i}.txt`,
          content: `v = ${i}`
        }))
      ];
      const resCount = collectPythonProjectFiles(manyFiles, "src/main.py", "src");
      assert.equal(resCount.modules.length, 40);
      // Todos los 20 módulos .py de la misma carpeta deben haberse incluido primero
      for (let i = 0; i < 20; i += 1) {
        assert.ok(resCount.modules.some((m) => m.path === `mod_${i}.py`), `falta mod_${i}.py`);
      }

      // 2. Límite por archivo (256 KB)
      const oversized = "x".repeat(MAX_PYTHON_FS_FILE_BYTES + 10);
      const okSized = "y".repeat(1024);
      const resFileCap = collectPythonProjectFiles(
        [
          { path: "huge.txt", content: oversized },
          { path: "small.txt", content: okSized }
        ],
        "main.py",
        ""
      );
      assert.deepEqual(resFileCap.modules.map((m) => m.path), ["small.txt"]);

      // 3. Límite total acumulado (2 MB)
      const chunk200k = "a".repeat(200 * 1024);
      const twelveChunks = Array.from({ length: 12 }, (_, i) => ({
        path: `part_${i}.txt`,
        content: chunk200k
      }));
      const resTotalCap = collectPythonProjectFiles(twelveChunks, "main.py", "");
      assert.ok(resTotalCap.totalBytes <= MAX_PYTHON_FS_TOTAL_BYTES);
      assert.equal(resTotalCap.modules.length, 10);
    });

    test("monta archivos en Pyodide FS con mkdirTree + writeFile, configura sys.path y os.chdir en Worker y fallback", async () => {
      const html = buildPythonPreviewHtml(
        { path: "pkg/main.py", shortName: "main.py", content: "import util\nprint(open('datos.csv').read())" },
        [
          { path: "pkg/util.py", content: "X = 7" },
          { path: "pkg/datos.csv", content: "col\n1" },
          { path: "shared/lib.py", content: "Y = 9" }
        ],
        "pkg",
        { bridgeNonce: "py-fs-nonce" }
      );
      const payload = extractPyPayload(html);
      const runnerSrc = extractPyRunnerSrc(html);

      // Verificar bootstrap Python (os.chdir + sys.path)
      assert.ok(payload.bootstrap.includes("os.chdir(_studio_cwd)"));
      assert.ok(payload.bootstrap.includes("sys.path.insert(0, _p)"));
      assert.ok(runnerSrc.includes("FS.mkdirTree"));
      assert.ok(runnerSrc.includes("py.FS.writeFile"));

      // Ejecutar el runner en modo fallback de hilo principal con Pyodide simulado
      const createdDirs = [];
      const writtenFiles = new Map();
      const setGlobals = new Map();
      const posted = [];
      const fakePyodide = {
        FS: {
          mkdirTree(dir) { createdDirs.push(dir); },
          writeFile(p, content) { writtenFiles.set(p, content); }
        },
        globals: {
          set(k, v) { setGlobals.set(k, v); }
        },
        setStdout() {},
        setStderr() {},
        async runPythonAsync() {
          return JSON.stringify({ status: "ok" });
        }
      };

      const prevLoadPyodide = globalThis.loadPyodide;
      globalThis.loadPyodide = async () => fakePyodide;
      try {
        const fakeSelf = {
          __studioMainThread: true,
          postMessage(msg) { posted.push(msg); },
          onmessage: null
        };
        new Function("self", "__loadScript", runnerSrc)(fakeSelf, async () => {});
        await fakeSelf.onmessage({
          data: {
            type: "run",
            entryName: payload.entryName,
            entryPath: payload.entryPath,
            baseFolder: payload.baseFolder,
            code: payload.code,
            modules: payload.modules,
            modPrefixes: payload.modPrefixes,
            bootstrap: payload.bootstrap,
            inputs: [],
            seed: 123
          }
        });
      } finally {
        if (prevLoadPyodide === undefined) delete globalThis.loadPyodide;
        else globalThis.loadPyodide = prevLoadPyodide;
      }

      assert.ok(createdDirs.includes("/workspace"));
      assert.ok(createdDirs.includes("/workspace/pkg"));
      assert.ok(createdDirs.includes("/workspace/shared"));
      assert.equal(writtenFiles.get("/workspace/pkg/main.py"), payload.code);
      assert.equal(writtenFiles.get("/workspace/pkg/util.py"), "X = 7");
      assert.equal(writtenFiles.get("/workspace/pkg/datos.csv"), "col\n1");
      assert.equal(writtenFiles.get("/workspace/shared/lib.py"), "Y = 9");
      assert.equal(setGlobals.get("__studio_base_folder"), "pkg");
      assert.ok(posted.some((m) => m.type === "result" && m.outcome?.status === "ok"));
    });
  });

  describe("2. Vista Previa Markdown enriquecida (TOC, IDs únicos, task lists, cabecera de lenguaje, CSP/sandbox intactos)", () => {
    test("genera IDs seguros y únicos en encabezados y renderiza TOC desplegable con >= 2 encabezados", () => {
      const md = [
        "# Introducción técnica",
        "Texto inicial.",
        "## Instalación",
        "Pasos...",
        "### Instalación",
        "Duplicado 2",
        "## Instalación",
        "Duplicado 3",
        "#### **Configuración** `avanzada` [docs](https://example.com)"
      ].join("\n");

      const html = renderMarkdownDocumentHtml(md);

      // TOC desplegable presente arriba del documento
      assert.match(html, /^<nav class="md-toc"[^>]*><details><summary>Contenido \(5 secciones\)<\/summary>/);
      assert.ok(html.includes('<a href="#introduccion-tecnica">Introducción técnica</a>'));
      assert.ok(html.includes('<a href="#instalacion">Instalación</a>'));
      assert.ok(html.includes('<a href="#instalacion-2">Instalación</a>'));
      assert.ok(html.includes('<a href="#instalacion-3">Instalación</a>'));
      assert.ok(html.includes('<a href="#configuracion-avanzada-docs">Configuración avanzada docs</a>'));

      // IDs únicos en cada encabezado
      assert.ok(html.includes('<h1 id="introduccion-tecnica">Introducción técnica</h1>'));
      assert.ok(html.includes('<h2 id="instalacion">Instalación</h2>'));
      assert.ok(html.includes('<h3 id="instalacion-2">Instalación</h3>'));
      assert.ok(html.includes('<h2 id="instalacion-3">Instalación</h2>'));
      assert.ok(html.includes('<h4 id="configuracion-avanzada-docs">'));
    });

    test("no renderiza TOC cuando hay menos de 2 encabezados", () => {
      const html = renderMarkdownDocumentHtml("# Solo un título\n\nPárrafo simple.");
      assert.ok(!html.includes('class="md-toc"'));
    });

    test("renderiza checkboxes de listas de tareas (- [x] y - [ ]) escapando HTML", () => {
      const md = [
        "- [x] Tarea completada con **negrita**",
        "- [X] Tarea mayúscula",
        "- [ ] Tarea pendiente <script>alert(1)</script>",
        "- Elemento normal"
      ].join("\n");

      const html = renderMarkdownDocumentHtml(md);
      assert.ok(html.includes('<ul class="md-task-list">'));
      assert.ok(html.includes('<input type="checkbox" class="md-task-checkbox" checked><span>Tarea completada con <strong>negrita</strong></span>'));
      assert.ok(html.includes('<input type="checkbox" class="md-task-checkbox" checked><span>Tarea mayúscula</span>'));
      assert.ok(html.includes('<input type="checkbox" class="md-task-checkbox"><span>Tarea pendiente &lt;script&gt;alert(1)&lt;/script&gt;</span>'));
      assert.ok(html.includes("<li>Elemento normal</li>"));
      assert.ok(!html.includes("<script>"));
    });

    test("envuelve bloques de código con cabecera de lenguaje y mantiene CSP estricta sin scripts", () => {
      const md = [
        "# Guía",
        "## Ejemplo",
        "```python",
        "print('<b>hola</b>')",
        "```",
        "```",
        "texto plano",
        "```"
      ].join("\n");

      const fullHtml = buildMarkdownPreview({ path: "README.md", shortName: "README.md", content: md });

      // CSP estricta intacta y cero scripts
      assert.ok(
        fullHtml.includes(
          '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: https:; base-uri \'none\'; form-action \'none\';">'
        )
      );
      assert.doesNotMatch(fullHtml, /<script\b/i);

      // Cabecera de lenguaje en bloques de código
      assert.ok(fullHtml.includes('<div class="md-code-block"><div class="md-code-header"><span class="md-code-lang">python</span></div><pre><code class="language-python">print(&#39;&lt;b&gt;hola&lt;/b&gt;&#39;)</code></pre></div>'));
      assert.ok(fullHtml.includes('<div class="md-code-block"><div class="md-code-header"><span class="md-code-lang">texto</span></div><pre><code>texto plano</code></pre></div>'));
    });

    test("livePreviewModal mantiene sandbox='' en Markdown y precarga archivos Python seguros excluyendo .env", async () => {
      document.body.children = [];
      const dialog = document.createElement("dialog");
      dialog.id = "preview-dialog";
      dialog.open = false;
      dialog.showModal = function () { this.open = true; };
      dialog.close = function () { this.open = false; };
      const iframe = document.createElement("iframe");
      iframe.id = "preview-iframe";
      iframe.contentWindow = { postMessage() {} };
      dialog.appendChild(iframe);
      document.body.appendChild(dialog);

      let activeFileId = "README.md";
      const loadedLazyPaths = [];
      const workspaceFiles = [
        { path: "README.md", shortName: "README.md", content: "# Uno\n## Dos\n- [x] Listo" },
        { path: "app/main.py", shortName: "main.py", content: "import util" },
        { path: "app/util.py", shortName: "util.py", isLoaded: false, blobSha: "s1", content: "" },
        { path: "shared/data.csv", shortName: "data.csv", isLoaded: false, blobSha: "s2", content: "" },
        { path: ".env", shortName: ".env", isLoaded: false, blobSha: "s3", content: "" }
      ];

      const modal = initLivePreviewModal({
        bindOpenButton: false,
        generateBridgeNonce: () => "nonce-v16",
        ensureFilesLoaded: async (list) => {
          for (const f of list) {
            loadedLazyPaths.push(f.path);
            f.isLoaded = true;
            f.content = f.path.endsWith(".py") ? "OK = True" : "a,b\n1,2";
          }
        },
        getWorkspaceSnapshot: () => ({
          projectId: "proj-v16",
          activeFileId,
          files: workspaceFiles
        })
      });

      try {
        // Markdown: sandbox="" estrictamente vacío + TOC + checkbox
        await modal.openPreview();
        assert.equal(iframe.attributes.get("sandbox"), "");
        assert.ok(iframe.srcdoc.includes('class="md-toc"'));
        assert.ok(iframe.srcdoc.includes('class="md-task-checkbox" checked'));
        assert.doesNotMatch(iframe.srcdoc, /<script\b/i);
        dialog.close();

        // Python: precarga app/util.py y shared/data.csv pero NUNCA .env, sandbox="allow-scripts"
        activeFileId = "app/main.py";
        await modal.openPreview();
        assert.equal(iframe.getAttribute("sandbox"), "allow-scripts");
        assert.deepEqual(loadedLazyPaths.sort(), ["app/util.py", "shared/data.csv"]);
        assert.ok(!loadedLazyPaths.includes(".env"));
        const payload = extractPyPayload(iframe.srcdoc);
        assert.deepEqual(payload.modules.map((m) => m.projectPath || m.path).sort(), ["README.md", "app/util.py", "shared/data.csv"]);
        dialog.close();
      } finally {
        modal.destroy();
      }
    });
  });
});
