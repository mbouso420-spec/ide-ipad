import "./setup.js";
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as acorn from "acorn";

import * as liveLinter from "../js/editor/liveLinter.js";
import { initDiagnosticsPanel } from "../js/ui/diagnosticsPanel.js";
import { createStatusBarController } from "../js/ui/statusBarController.js";
import { createErrorMarkersController } from "../js/editor/errorMarkersController.js";
import { createEditorManager } from "../js/editor/editorManager.js";
import { createMinimapController } from "../js/editor/minimap.js";
import {
  clearDocumentIdentifierCache,
  createAutocompleteBarController,
  extractDocumentIdentifiers
} from "../js/editor/autocompleteCatalog.js";
import { initDiffModal } from "../js/ui/diffModal.js";
import { initQuickOpenModal } from "../js/ui/quickOpenModal.js";
import { createBinaryPreview } from "../js/ui/binaryPreview.js";
import { initLayoutController } from "../js/ui/layout.js";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("Phase 2 — Touch Diagnostics, TS/TSX/CSS Live Linting y Rendimiento iPadOS", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  describe("1. liveLinter.js — TS, TSX, CSS y exportación limpia", () => {
    test("ACORN_CDN_URL deja de exportarse y isLiveLintablePath cubre todos los lenguajes soportados", () => {
      assert.equal("ACORN_CDN_URL" in liveLinter, false);
      assert.equal(liveLinter.isLiveLintablePath("src/app.ts"), true);
      assert.equal(liveLinter.isLiveLintablePath("src/App.tsx"), true);
      assert.equal(liveLinter.isLiveLintablePath("styles/main.css"), true);
      assert.equal(liveLinter.isLiveLintablePath("main.c"), true);
      assert.equal(liveLinter.isLiveLintablePath("script.py"), true);
      assert.equal(liveLinter.isLiveLintablePath("lib.rs"), true);
      assert.equal(liveLinter.isLiveLintablePath("main.go"), true);
      assert.equal(liveLinter.isLiveLintablePath("Main.java"), true);
      assert.equal(liveLinter.isLiveLintablePath("Program.cs"), true);
      assert.equal(liveLinter.isLiveLintablePath("archivo.desconocido"), false);
    });

    test("lintTypeScript y lintDocument validan .ts y .tsx offline con números de línea correctos", async () => {
      const validTs = `
interface User {
  id: number;
  name: string;
}
export function greet(u: User): string {
  return \`Hola \${u.name}\`;
}
`;
      assert.deepEqual(
        await liveLinter.lintDocument("src/user.ts", validTs, { parseJsFn: acorn.parse }),
        []
      );

      const brokenTs = [
        "interface Item { id: number; }",
        "const ok: number = 1;",
        "const bad: string = ;"
      ].join("\n");
      const tsErrs = await liveLinter.lintDocument("src/bad.ts", brokenTs, { parseJsFn: acorn.parse });
      assert.equal(tsErrs.length, 1);
      assert.equal(tsErrs[0].line, 3);
      assert.equal(tsErrs[0].severity, "error");
      assert.match(tsErrs[0].message, /^\[TS\]/);

      const validTsx = `
interface Props { title: string; }
export const Banner = ({ title }: Props) => (
  <section className="hero">
    <h1>{title}</h1>
  </section>
);
`;
      assert.deepEqual(
        await liveLinter.lintDocument("src/Banner.tsx", validTsx, { parseJsFn: acorn.parse }),
        []
      );

      const brokenTsx = [
        "export const Card = () => {",
        "  const a = <div className='x'>Hola</div>;",
        "  const b = ;",
        "  return a;",
        "};"
      ].join("\n");
      const tsxErrs = await liveLinter.lintDocument("src/Card.tsx", brokenTsx, { parseJsFn: acorn.parse });
      assert.equal(tsxErrs.length, 1);
      assert.equal(tsxErrs[0].line, 3);
      assert.match(tsxErrs[0].message, /^\[TSX\]/);

      // Fallback offline sin Acorn (parseJsFn: null)
      const offlineTsErrs = await liveLinter.lintDocument("src/unclosed.ts", "function f(x: number) {\n  return x;\n", {
        parseJsFn: null
      });
      assert.equal(offlineTsErrs.length, 1);
      assert.equal(offlineTsErrs[0].line, 1);
      assert.match(offlineTsErrs[0].message, /^\[TS\]/);
    });

    test("lintTypeScript propaga línea y columna reales en errores JSX desbalanceados y valida retornos genéricos", async () => {
      const genericReturnTs = [
        "interface TaskItem { id: number; title: string; }",
        "interface ApiResult<T> { ok: boolean; data: T; }",
        "export class Store {",
        "  add(title: string): ApiResult<TaskItem> {",
        "    const item: TaskItem = { id: 1, title };",
        "    return { ok: true, data: item };",
        "  }",
        "}"
      ].join("\n");
      assert.deepEqual(
        await liveLinter.lintDocument("src/store.ts", genericReturnTs, { parseJsFn: acorn.parse }),
        []
      );

      const mismatchedJsx = [
        "/* cabecera",
        "   multilínea */",
        "export function Board() {",
        "  return (",
        "    <main>",
        "      <header>Título</h2>",
        "    </main>",
        "  );",
        "}"
      ].join("\n");

      const errsWithAcorn = await liveLinter.lintDocument("src/Board.tsx", mismatchedJsx, {
        parseJsFn: acorn.parse
      });
      assert.equal(errsWithAcorn.length, 1);
      assert.equal(errsWithAcorn[0].line, 6);
      assert.equal(errsWithAcorn[0].column, 21);
      assert.equal(errsWithAcorn[0].severity, "error");
      assert.match(errsWithAcorn[0].message, /^\[TSX\] Etiqueta JSX <\/h2> no coincide con <header>/);

      // También debe reportar la línea/columna exacta en modo 100% offline (sin Acorn)
      const errsOffline = await liveLinter.lintDocument("src/Board.tsx", mismatchedJsx, {
        parseJsFn: null
      });
      assert.equal(errsOffline.length, 1);
      assert.equal(errsOffline[0].line, 6);
      assert.equal(errsOffline[0].column, 21);

      const mismatchedFragment = [
        "export const Frag = () => (",
        "  <>",
        "    <p>Hola</p>",
        "  </div>",
        ");"
      ].join("\n");
      const fragErrs = await liveLinter.lintDocument("src/Frag.tsx", mismatchedFragment, {
        parseJsFn: acorn.parse
      });
      assert.equal(fragErrs.length, 1);
      assert.equal(fragErrs[0].line, 4);
      assert.equal(fragErrs[0].column, 3);
      assert.match(fragErrs[0].message, /<\/div>.*<>/);

      const unclosedCurlyTsx = [
        "export const Item = ({ label }: { label: string }) => (",
        "  <li>",
        "    {label",
        "  </li>",
        ");"
      ].join("\n");
      const curlyErrs = await liveLinter.lintDocument("src/Item.tsx", unclosedCurlyTsx, {
        parseJsFn: acorn.parse
      });
      assert.equal(curlyErrs.length, 1);
      assert.equal(curlyErrs[0].line, 3);
      assert.equal(curlyErrs[0].column, 5);
      assert.match(curlyErrs[0].message, /Llave JSX sin cerrar/);
    });

    test("lintCss detecta comentarios/cadenas sin cerrar, llaves desbalanceadas, declaraciones malformadas y reglas vacías", async () => {
      const validCss = `
/* tema */
:root { --accent: #38bdf8; }
@media (max-width: 48rem) {
  .card {
    display: flex;
    content: "ok";
    width: calc(100% - 16px);
  }
}
`;
      assert.deepEqual(await liveLinter.lintDocument("styles.css", validCss), []);

      const unclosedComment = liveLinter.lintCss("body {\n  /* sin cierre\n  color: red;\n}");
      assert.equal(unclosedComment.length, 1);
      assert.equal(unclosedComment[0].line, 2);
      assert.equal(unclosedComment[0].severity, "error");

      const unclosedStr = liveLinter.lintCss('.a {\n  content: "sin cerrar;\n}');
      assert.ok(unclosedStr.some((d) => d.line === 2 && d.severity === "error"));

      const unbalanced = liveLinter.lintCss(".a { color: red; }\n}");
      assert.ok(unbalanced.some((d) => d.line === 2 && /'\}'.*inesperada/i.test(d.message)));

      const missingColon = liveLinter.lintCss(".box {\n  color red;\n}");
      assert.ok(missingColon.some((d) => d.line === 2 && /sin ':'/i.test(d.message)));

      const missingVal = liveLinter.lintCss(".box {\n  color: ;\n}");
      assert.ok(missingVal.some((d) => d.line === 2 && /Falta el valor/i.test(d.message)));

      const emptyRule = liveLinter.lintCss(".vacia {\n}");
      assert.ok(emptyRule.some((d) => d.severity === "warning" && /vacía/i.test(d.message)));
    });
  });

  describe("2. diagnosticsPanel.js, statusBarController.js y errorMarkersController.js", () => {
    test("initDiagnosticsPanel gestiona apertura/cierre, XSS-safety, Escape y salto a línea", () => {
      const panelEl = document.createElement("section");
      panelEl.id = "diagnostics-panel";
      panelEl.hidden = true;
      const statusBtnEl = document.createElement("button");
      statusBtnEl.id = "status-diagnostics-btn";
      document.body.append(panelEl, statusBtnEl);

      let jumped = null;
      const panel = initDiagnosticsPanel({
        panelEl,
        statusBtnEl,
        onJumpToLine: (line, col) => {
          jumped = { line, col };
        }
      });

      assert.equal(panel.isOpen(), false);
      panel.update(
        [
          { line: 4, column: 9, severity: "error", message: "[TS] Unexpected <img onerror=alert(1)>" },
          { line: 10, column: 1, severity: "warning", message: "[CSS warning] Regla CSS vacía" }
        ],
        "src/<evil>.ts"
      );

      statusBtnEl.dispatchEvent(new Event("click"));
      assert.equal(panel.isOpen(), true);
      assert.equal(panelEl.hidden, false);
      assert.equal(statusBtnEl.getAttribute("aria-expanded"), "true");

      const items = panelEl.querySelectorAll(".diagnostics-item");
      assert.equal(items.length, 2);
      assert.equal(items[0].innerHTML.includes("<img "), false);
      assert.ok(items[0].innerHTML.includes("&lt;img onerror=alert(1)&gt;"));
      items[0].dispatchEvent(new Event("click", { bubbles: true }));
      assert.deepEqual(jumped, { line: 4, col: 9 });

      const escEvt = new Event("keydown", { bubbles: true });
      escEvt.key = "Escape";
      panelEl.dispatchEvent(escEvt);
      assert.equal(panel.isOpen(), false);
      assert.equal(panelEl.hidden, true);
      assert.equal(statusBtnEl.getAttribute("aria-expanded"), "false");

      panel.destroy();
    });

    test("statusBarController.setDiagnosticsCount actualiza contador y oculta en 0/0", () => {
      const btn = document.createElement("button");
      btn.id = "status-diagnostics-btn";
      btn.hidden = true;
      const label = document.createElement("span");
      label.id = "status-diagnostics-label";
      btn.appendChild(label);
      document.body.appendChild(btn);

      const sb = createStatusBarController({
        editor: null,
        getActiveFile: () => null,
        getActiveSelection: () => ({ lineCount: 0, cursorLine: 1, cursorCol: 1 })
      });

      sb.setDiagnosticsCount(2, 1);
      assert.equal(btn.hidden, false);
      assert.equal(label.textContent, "✖ 2  ⚠ 1");
      assert.equal(btn.classList.contains("has-errors"), true);
      assert.equal(btn.classList.contains("has-warnings"), false);

      sb.setDiagnosticsCount(0, 3);
      assert.equal(btn.hidden, false);
      assert.equal(label.textContent, "✖ 0  ⚠ 3");
      assert.equal(btn.classList.contains("has-errors"), false);
      assert.equal(btn.classList.contains("has-warnings"), true);

      sb.setDiagnosticsCount(0, 0);
      assert.equal(btn.hidden, true);
      assert.equal(label.textContent, "0");

      sb.destroy();
    });

    test("errorMarkersController abre panel de diagnósticos al tocar pill de error", () => {
      const ruler = document.createElement("div");
      ruler.id = "editor-error-ruler";
      ruler.hidden = true;
      document.body.appendChild(ruler);

      let jumpedLine = null;
      let panelOpenedCount = 0;
      const ctrl = createErrorMarkersController({
        enableGlobalRuler: true,
        onJump: (line) => { jumpedLine = line; },
        onOpenDiagnosticsPanel: () => { panelOpenedCount += 1; }
      });

      ctrl.addMarker("app.ts", 12, "[TS] Syntax error", { column: 5, severity: "error" });
      ctrl.syncRuler("app.ts", 40);
      assert.equal(ruler.hidden, false);

      const pill = ruler.querySelector(".editor-error-marker-pill");
      assert.ok(pill);
      pill.dispatchEvent(new Event("click"));
      assert.equal(jumpedLine, 12);
      assert.equal(panelOpenedCount, 1);

      ctrl.destroy();
    });

    test("fallbackEditor ejecuta liveLinter debounced y notifica onDiagnosticsChange", async () => {
      const mount = document.createElement("div");
      document.body.appendChild(mount);

      const events = [];
      const editor = await createEditorManager({
        mountEl: mount,
        enableMinimap: false,
        enableAutocomplete: false,
        onDocChange: () => {},
        onSelectionChange: () => {},
        onDiagnosticsChange: (diags, filePath) => {
          events.push({ diags, filePath });
        }
      });

      editor.openFile({
        id: "styles.css",
        path: "styles.css",
        lang: "css",
        content: ".box {\n  color red;\n}"
      });

      await new Promise((r) => setTimeout(r, 260));
      const last = events[events.length - 1];
      assert.ok(last);
      assert.equal(last.filePath, "styles.css");
      assert.ok(last.diags.length >= 1);
      assert.equal(last.diags[0].line, 2);

      editor.destroy();
    });
  });

  describe("3. Optimizaciones iPadOS (Minimap, Autocomplete, DiffModal, QuickOpen, BinaryPreview, Layout y CSS)", () => {
    test("minimap limita DPR <= 2 y soporta debounce 180ms en render({ debounced: true })", async () => {
      const mount = document.createElement("div");
      mount.clientWidth = 60;
      mount.clientHeight = 200;
      document.body.appendChild(mount);

      let drawCalls = 0;
      let lastTransform = null;
      const origDpr = window.devicePixelRatio;
      const origCreate = document.createElement.bind(document);
      window.devicePixelRatio = 3;

      let canvasRef = null;
      document.createElement = (tag) => {
        const el = origCreate(tag);
        if (tag === "canvas") {
          canvasRef = el;
          el.getContext = () => ({
            clearRect: () => { drawCalls += 1; },
            fillRect: () => {},
            setTransform: (...args) => { lastTransform = args; }
          });
        } else if (tag === "div") {
          el.clientWidth = 60;
          el.clientHeight = 200;
        }
        return el;
      };

      try {
        const minimap = createMinimapController({
          mountEl: mount,
          getDocLines: () => ["const a = 1;"],
          getViewport: () => ({ top: 0, height: 100, totalHeight: 200 }),
          onScrollToRatio: () => {}
        });

        minimap.toggle(true);
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(canvasRef.width, 120, "DPR 3 debe acotarse a 2x (60*2=120)");
        assert.deepEqual(lastTransform, [2, 0, 0, 2, 0, 0]);

        const beforeBurst = drawCalls;
        minimap.render({ debounced: true });
        minimap.render({ debounced: true });
        minimap.render({ debounced: true });
        await new Promise((r) => setTimeout(r, 60));
        assert.equal(drawCalls, beforeBurst, "Debounced render no debe ejecutarse antes de 180ms");

        await new Promise((r) => setTimeout(r, 180));
        assert.equal(drawCalls, beforeBurst + 1, "Múltiples renders debounced deben coalescer en 1 solo dibujo");
        minimap.destroy();
      } finally {
        window.devicePixelRatio = origDpr;
        document.createElement = origCreate;
      }
    });

    test("autocompleteCatalog exporta clearDocumentIdentifierCache y usa delegación de eventos en trackEl", () => {
      const words = extractDocumentIdentifiers("const miVariableUnica = 123;");
      assert.ok(words.includes("miVariableUnica"));
      assert.doesNotThrow(() => clearDocumentIdentifierCache());

      const bar = document.createElement("div");
      bar.id = "editor-autocomplete-bar";
      bar.hidden = true;
      const track = document.createElement("div");
      track.id = "editor-autocomplete-track";
      bar.appendChild(track);
      document.body.appendChild(bar);

      let accepted = null;
      const ctrl = createAutocompleteBarController({
        mountEl: bar,
        sharedGlobalBar: true,
        onAccept: (item, range) => { accepted = { item, range }; }
      });

      ctrl.update(
        [
          { label: "printf", detail: "stdio.h", type: "function" },
          { label: "puts", detail: "stdio.h", type: "function" }
        ],
        { word: "pr", from: 0, to: 2 }
      );
      const secondPill = track.querySelectorAll(".editor-autocomplete-pill")[1];
      assert.ok(secondPill);
      secondPill.dispatchEvent(new Event("click", { bubbles: true }));
      assert.equal(accepted?.item?.label, "puts");

      ctrl.destroy();
    });

    test("diffModal preserva DOM de multiBar (toggle .is-active) al navegar entre archivos", () => {
      const dialog = document.createElement("dialog");
      dialog.id = "diff-dialog";
      dialog.open = false;
      dialog.showModal = () => { dialog.open = true; };
      dialog.close = () => { dialog.open = false; };
      const titleEl = document.createElement("h2");
      titleEl.id = "diff-dialog-title";
      const statsEl = document.createElement("div");
      statsEl.id = "diff-dialog-stats";
      const multiBar = document.createElement("div");
      multiBar.id = "diff-multi-bar";
      const bodyEl = document.createElement("div");
      bodyEl.id = "diff-lines-view";
      const closeBtn = document.createElement("button");
      closeBtn.id = "btn-close-diff";
      const cancelBtn = document.createElement("button");
      cancelBtn.id = "btn-diff-cancel";
      const confirmBtn = document.createElement("button");
      confirmBtn.id = "btn-diff-confirm";
      dialog.append(titleEl, statsEl, multiBar, bodyEl, closeBtn, cancelBtn, confirmBtn);
      document.body.appendChild(dialog);

      const modal = initDiffModal();
      modal.openMultiFileReadOnlyDiff({
        title: "Test",
        items: [
          { path: "a.js", oldCode: "1", newCode: "2" },
          { path: "b.js", oldCode: "x", newCode: "y" }
        ]
      });

      const pillsBefore = Array.from(multiBar.querySelectorAll(".diff-multi-file-pill"));
      assert.equal(pillsBefore[0].classList.contains("is-active"), true);
      assert.equal(pillsBefore[1].classList.contains("is-active"), false);

      document.getElementById("btn-diff-next").dispatchEvent(new Event("click"));
      const pillsAfter = Array.from(multiBar.querySelectorAll(".diff-multi-file-pill"));
      assert.equal(pillsAfter[0], pillsBefore[0], "No debe destruir ni recrear los nodos del multiBar");
      assert.equal(pillsAfter[0].classList.contains("is-active"), false);
      assert.equal(pillsAfter[1].classList.contains("is-active"), true);

      modal.destroy();
    });

    test("quickOpenModal aplica debounce ~80ms en input y hace flush al presionar Enter", async () => {
      const dialog = document.createElement("dialog");
      dialog.id = "quick-open-dialog";
      dialog.open = false;
      dialog.showModal = () => { dialog.open = true; };
      dialog.close = () => { dialog.open = false; };
      const input = document.createElement("input");
      input.id = "quick-open-input";
      const list = document.createElement("ul");
      list.id = "quick-open-list";
      dialog.append(input, list);
      document.body.appendChild(dialog);

      let selectedPath = null;
      const modal = initQuickOpenModal({
        getFiles: () => [
          { id: "a.js", path: "a.js", shortName: "a.js", icon: "fileCode", badge: "JS" },
          { id: "zeta.ts", path: "src/zeta.ts", shortName: "zeta.ts", icon: "fileCode", badge: "TS" }
        ],
        getActiveFile: () => null,
        onSelectFile: (p) => { selectedPath = p; },
        getCommands: () => []
      });

      modal.open("");
      assert.equal(list.children.length, 2);

      input.value = "zeta";
      input.dispatchEvent(new Event("input"));
      // Antes de 80ms no se re-renderizó aún
      assert.equal(list.children.length, 2);

      // Presionar Enter flushea inmediatamente y elige el resultado filtrado
      const enterEvt = new Event("keydown");
      enterEvt.key = "Enter";
      input.dispatchEvent(enterEvt);
      assert.equal(selectedPath, "src/zeta.ts");

      modal.destroy();
    });

    test("binaryPreview llama FileReader.abort() al ejecutar hide() o destroy()", () => {
      const origFR = globalThis.FileReader;
      let abortedCount = 0;
      globalThis.FileReader = class AbortableMockReader {
        readAsDataURL() {}
        abort() {
          abortedCount += 1;
        }
      };

      try {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const bp = createBinaryPreview({
          binaryPreviewEl: host,
          onDownloadFile: () => {},
          onUpdateFileContent: () => {}
        });
        bp.render({ id: "img.png", path: "img.png", shortName: "img.png", isBinary: true, base64: null });
        const card = host.querySelector(".editor-binary-card");
        card.dispatchEvent({
          type: "drop",
          preventDefault() {},
          dataTransfer: { files: [{ name: "a.png", size: 64, type: "image/png" }] }
        });

        bp.hide();
        assert.equal(abortedCount, 1);
        bp.destroy();
      } finally {
        globalThis.FileReader = origFR;
      }
    });

    test("layout.js difiere lectura de window.innerWidth de pointermove a requestAnimationFrame", () => {
      const resizerLeft = document.createElement("div");
      resizerLeft.id = "resizer-left";
      document.body.appendChild(resizerLeft);

      const queuedRafs = [];
      const origRaf = window.requestAnimationFrame;
      const origCancel = window.cancelAnimationFrame;
      const origMatchMedia = window.matchMedia;
      const origInnerWidthDesc = Object.getOwnPropertyDescriptor(window, "innerWidth");
      let innerWidthReads = 0;
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        get() {
          innerWidthReads += 1;
          return 1280;
        }
      });
      window.requestAnimationFrame = (cb) => {
        queuedRafs.push(cb);
        return queuedRafs.length;
      };
      window.cancelAnimationFrame = () => {};
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

      try {
        const layout = initLayoutController();
        resizerLeft.dispatchEvent({ type: "pointerdown", pointerId: 1, preventDefault() {} });
        const readsBeforeMove = innerWidthReads;
        const rafCountBefore = queuedRafs.length;
        resizerLeft.dispatchEvent({ type: "pointermove", pointerId: 1, clientX: 300 });
        assert.equal(innerWidthReads, readsBeforeMove, "pointermove crudo no debe leer window.innerWidth");
        assert.equal(queuedRafs.length, rafCountBefore + 1);
        // Al ejecutar el rAF encolado se lee window.innerWidth y se aplica el nuevo ancho
        queuedRafs[queuedRafs.length - 1]();
        assert.ok(innerWidthReads > readsBeforeMove, "rAF debe leer window.innerWidth");
        assert.equal(resizerLeft.getAttribute("aria-valuenow"), "292");
        layout.destroy();
      } finally {
        window.requestAnimationFrame = origRaf;
        window.cancelAnimationFrame = origCancel;
        window.matchMedia = origMatchMedia;
        if (origInnerWidthDesc) {
          Object.defineProperty(window, "innerWidth", origInnerWidthDesc);
        } else {
          delete window.innerWidth;
        }
      }
    });

    test("CSS iPadOS elimina backdrop-filter costosos, transition max-width y añade overscroll-behavior / diagnostics", () => {
      const baseCss = fs.readFileSync(path.join(ROOT_DIR, "css/base.css"), "utf8");
      const layoutCss = fs.readFileSync(path.join(ROOT_DIR, "css/layout.css"), "utf8");
      const editorCss = fs.readFileSync(path.join(ROOT_DIR, "css/editor.css"), "utf8");
      const workspaceCss = fs.readFileSync(path.join(ROOT_DIR, "css/workspace.css"), "utf8");

      assert.match(baseCss, /overscroll-behavior:\s*none/);
      assert.match(layoutCss, /\.status-diagnostics-btn/);
      assert.doesNotMatch(layoutCss, /\.btn-exit-zen[\s\S]*?backdrop-filter/);
      assert.match(editorCss, /\.diagnostics-panel\s*\{/);
      assert.doesNotMatch(workspaceCss, /\.tree-context-menu\s*\{[^}]*backdrop-filter/);
      assert.doesNotMatch(workspaceCss, /\.preview-iframe\s*\{[^}]*transition:\s*max-width/);
    });
  });
});
