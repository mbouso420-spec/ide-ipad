import "./setup.js";
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";

const {
  collectMoveTargetFolders,
  buildMovedEntryPath,
  initExplorerController
} = await import("../js/ui/explorerController.js");
const gh = await import("../js/github/githubService.js");
const { initGithubHistoryPanel } = await import("../js/github/githubHistoryPanel.js");
const { resetAuthSecurityState } = await import("../js/security/credentialGuard.js");
const { utf8ToBase64 } = await import("../js/utils/encoding.js");

const GH_TOK = "ghp_ValidExplorerGitUxToken1234567890";
const GH_TOK_SECRET = "ghp_SuperSecretHistoryLeakCheck123456";

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function installFakeGithub(routes) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method || "GET"} ${u.pathname}`;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({
      key,
      url: String(url),
      searchParams: u.searchParams,
      body,
      headers: init.headers || {}
    });
    const handler = routes[key];
    if (!handler) {
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    }
    const [status, json] = handler(body, u);
    return new Response(JSON.stringify(json), { status });
  };
  return calls;
}

describe("Explorador: Mover a carpeta… (collectMoveTargetFolders / buildMovedEntryPath / UI)", () => {
  const sampleEntries = [
    { path: "README.md", isFolder: false },
    { path: "src", isFolder: true },
    { path: "src/app.js", isFolder: false },
    { path: "src/ui/panel.js", isFolder: false },
    { path: "src/ui/sub/deep.js", isFolder: false },
    { path: "docs", isFolder: true },
    { path: "lib/utils/math.js", isFolder: false }
  ];

  test("collectMoveTargetFolders incluye Raíz / y carpetas explícitas e implícitas ordenadas", () => {
    const targets = collectMoveTargetFolders(sampleEntries, "src/app.js", false);
    const values = targets.map((t) => t.value);
    assert.deepEqual(values, ["", "docs", "lib", "lib/utils", "src", "src/ui", "src/ui/sub"]);
    assert.equal(targets[0].label, "Raíz /");
    assert.equal(targets[0].isCurrent, false);
    assert.equal(targets.find((t) => t.value === "src").isCurrent, true);
  });

  test("collectMoveTargetFolders excluye la propia carpeta y todas sus subcarpetas al mover una carpeta", () => {
    const targets = collectMoveTargetFolders(sampleEntries, "src/ui", true);
    const values = targets.map((t) => t.value);
    assert.deepEqual(values, ["", "docs", "lib", "lib/utils", "src"]);
    assert.ok(!values.includes("src/ui"), "No debe incluir la propia carpeta");
    assert.ok(!values.includes("src/ui/sub"), "No debe incluir subcarpetas de la carpeta origen");
    assert.equal(targets.find((t) => t.value === "src").isCurrent, true);
  });

  test("buildMovedEntryPath calcula rutas finales válidas y rechaza destinos inválidos o recursivos", () => {
    assert.equal(buildMovedEntryPath("src/app.js", "", false), "app.js");
    assert.equal(buildMovedEntryPath("src/app.js", "/", false), "app.js");
    assert.equal(buildMovedEntryPath("README.md", "docs", false), "docs/README.md");
    assert.equal(buildMovedEntryPath("src/app.js", "lib/nueva/sub", false), "lib/nueva/sub/app.js");
    assert.equal(buildMovedEntryPath("src/ui", "lib", true), "lib/ui");
    assert.equal(buildMovedEntryPath("src/ui", "", true), "ui");

    assert.throws(
      () => buildMovedEntryPath("src/ui", "src/ui", true),
      /dentro de sí misma/i
    );
    assert.throws(
      () => buildMovedEntryPath("src/ui", "src/ui/sub", true),
      /dentro de sí misma/i
    );
    assert.throws(
      () => buildMovedEntryPath("src/app.js", "../escape", false),
      /inválid|permitid|\.\./i
    );
  });

  test("menú contextual del explorador expone 'Mover a…' y ejecuta onRenameEntry con el destino elegido", async () => {
    const origCreateFrag = document.createDocumentFragment;
    const origDocAddListener = document.addEventListener;
    if (typeof document.createDocumentFragment !== "function") {
      document.createDocumentFragment = () => document.createElement("div");
    }
    if (typeof document.addEventListener !== "function") {
      document.addEventListener = () => {};
    }
    document.body.innerHTML = "";
    const inlineSlot = document.createElement("div");
    inlineSlot.id = "explorer-inline-slot";
    inlineSlot.hidden = true;
    const tree = document.createElement("ul");
    tree.id = "file-tree";
    const status = document.createElement("span");
    status.id = "explorer-autosave-status";
    document.body.append(inlineSlot, tree, status);

    const renamedCalls = [];
    const explorer = initExplorerController({
      onSelectFile: () => {},
      onCreateEntry: async () => {},
      onRenameEntry: async (oldPath, newPath, isFolder) => {
        renamedCalls.push({ oldPath, newPath, isFolder });
      },
      onDeleteEntry: async () => {},
      onSwitchProject: () => {},
      onCreateProject: async () => {},
      onDeleteCurrentProject: async () => {},
      onImportFiles: async () => {},
      onDownloadActiveFile: () => {}
    });

    try {
      explorer.renderTree(sampleEntries, "src/app.js");

      const fileRow = [...tree.querySelectorAll(".tree-row")].find((r) => r.dataset.path === "src/app.js");
      assert.ok(fileRow, "Debe renderizar la fila de src/app.js");

      // Abrir menú contextual con clic derecho sobre la fila (con burbujeo al árbol)
      fileRow.dispatchEvent({
        type: "contextmenu",
        bubbles: true,
        clientX: 40,
        clientY: 60,
        preventDefault() {},
        stopPropagation() {}
      });

      const menu = document.getElementById("tree-context-menu");
      assert.ok(menu && !menu.hidden, "El menú contextual debe abrirse");
      const menuItems = [...menu.querySelectorAll(".tree-context-item")];
      const moveBtn = menuItems.find((b) => `${b.textContent}${b.innerHTML}`.includes("Mover a…"));
      assert.ok(moveBtn, "Debe existir la opción 'Mover a…' en el menú contextual");

      moveBtn.click();
      assert.equal(inlineSlot.hidden, false, "Debe abrir el selector inline de destino");

      const form = inlineSlot.querySelector("form.explorer-move-form");
      const select = form.querySelector("select.inline-edit-select");
      const customInput = form.querySelector("input.inline-edit-input");
      assert.ok(form && select && customInput);

      // Probar escribiendo una subcarpeta nueva en el campo libre
      customInput.value = "docs/guides";
      form.dispatchEvent({ type: "submit", preventDefault() {} });
      await flushMicrotasks();

      assert.equal(renamedCalls.length, 1);
      assert.deepEqual(renamedCalls[0], {
        oldPath: "src/app.js",
        newPath: "docs/guides/app.js",
        isFolder: false
      });
      assert.equal(inlineSlot.hidden, true, "El selector inline debe cerrarse tras mover");
    } finally {
      explorer.destroy();
      document.createDocumentFragment = origCreateFrag;
      document.addEventListener = origDocAddListener;
    }
  });
});

describe("GitHub Service: fetchFileContentAtRef", () => {
  beforeEach(() => resetAuthSecurityState());

  test("descarga y decodifica UTF-8 desde /contents/{path}?ref={ref}", async () => {
    const expectedText = "// Hola España 🚀\nexport const x = 42;\n";
    const sha = "abcdef1234567890abcdef1234567890abcdef12";
    const calls = installFakeGithub({
      "GET /repos/octo/demo/contents/src/main.js": () => [
        200,
        {
          type: "file",
          path: "src/main.js",
          sha: "9999999999999999999999999999999999999999",
          size: expectedText.length,
          encoding: "base64",
          content: utf8ToBase64(expectedText)
        }
      ]
    });

    const result = await gh.fetchFileContentAtRef({
      token: GH_TOK,
      owner: "octo",
      repo: "demo",
      path: "src/main.js",
      ref: sha
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].searchParams.get("ref"), sha);
    assert.equal(calls[0].headers.Authorization, `Bearer ${GH_TOK}`);
    assert.equal(result.path, "src/main.js");
    assert.equal(result.ref, sha);
    assert.equal(result.isBinary, false);
    assert.equal(result.content, expectedText);
    assert.equal(result.base64, null);
  });

  test("usa Blob API de respaldo cuando /contents omite content (archivos > 1MB)", async () => {
    const blobSha = "1111222233334444555566667777888899990000";
    const bigText = "const large = true;\n";
    const calls = installFakeGithub({
      "GET /repos/octo/demo/contents/assets/data.json": () => [
        200,
        {
          type: "file",
          path: "assets/data.json",
          sha: blobSha,
          size: 200000,
          encoding: "none",
          content: ""
        }
      ],
      [`GET /repos/octo/demo/git/blobs/${blobSha}`]: () => [
        200,
        {
          sha: blobSha,
          encoding: "base64",
          content: utf8ToBase64(bigText)
        }
      ]
    });

    const result = await gh.fetchFileContentAtRef({
      token: GH_TOK,
      owner: "octo",
      repo: "demo",
      path: "assets/data.json",
      ref: "abcdef1"
    });

    assert.equal(calls.length, 2);
    assert.equal(result.isBinary, false);
    assert.equal(result.content, bigText);
  });

  test("detecta archivos binarios sin corromper Base64", async () => {
    const pngBase64 = "iVBORw0KGgo=";
    installFakeGithub({
      "GET /repos/octo/demo/contents/img/logo.png": () => [
        200,
        {
          type: "file",
          path: "img/logo.png",
          sha: "abcdef1234567890",
          size: 8,
          encoding: "base64",
          content: pngBase64
        }
      ]
    });

    const result = await gh.fetchFileContentAtRef({
      owner: "octo",
      repo: "demo",
      path: "img/logo.png",
      ref: "abcdef1"
    });

    assert.equal(result.isBinary, true);
    assert.equal(result.content, "");
    assert.equal(result.base64, pngBase64);
  });

  test("rechaza owner, repo, path o ref inválidos sin hacer fetch y redacta token en errores", async () => {
    const calls = installFakeGithub({
      "GET /repos/octo/demo/contents/src/missing.js": () => [
        404,
        { message: `Not found with ${GH_TOK_SECRET}` }
      ]
    });

    await assert.rejects(
      gh.fetchFileContentAtRef({ owner: "../evil", repo: "demo", path: "a.js", ref: "abcdef1" }),
      /inválido/i
    );
    await assert.rejects(
      gh.fetchFileContentAtRef({ owner: "octo", repo: "demo", path: "../secret.txt", ref: "abcdef1" }),
      /Ruta/i
    );
    await assert.rejects(
      gh.fetchFileContentAtRef({ owner: "octo", repo: "demo", path: "a.js?x=1", ref: "abcdef1" }),
      /Ruta/i
    );
    await assert.rejects(
      gh.fetchFileContentAtRef({ owner: "octo", repo: "demo", path: "a.js", ref: "main..evil" }),
      /Referencia/i
    );
    await assert.rejects(
      gh.fetchFileContentAtRef({ owner: "octo", repo: "demo", path: "a.js", ref: "" }),
      /Referencia/i
    );
    assert.equal(calls.length, 0, "No debe hacer peticiones con parámetros inválidos");

    await assert.rejects(
      gh.fetchFileContentAtRef({
        token: GH_TOK_SECRET,
        owner: "octo",
        repo: "demo",
        path: "src/missing.js",
        ref: "abcdef1"
      }),
      (err) => {
        assert.equal(err.status, 404);
        assert.ok(!err.message.includes(GH_TOK_SECRET), "El error no debe filtrar el token");
        return true;
      }
    );
  });
});

describe("githubHistoryPanel UI: acciones Diff y Restaurar por archivo", () => {
  function createPanelDom() {
    const sectionEl = document.createElement("details");
    sectionEl.id = "gh-history-section";
    sectionEl.open = false;

    const statusEl = document.createElement("p");
    statusEl.id = "gh-history-status";

    const refreshBtn = document.createElement("button");
    refreshBtn.id = "btn-gh-history-refresh";
    const btnIcon = document.createElement("span");
    const btnLabel = document.createElement("span");
    btnLabel.textContent = "Cargar historial";
    refreshBtn.append(btnIcon, btnLabel);

    const listEl = document.createElement("ul");
    listEl.id = "gh-history-list";

    sectionEl.append(statusEl, refreshBtn, listEl);
    return { sectionEl, statusEl, refreshBtn, listEl };
  }

  test("renderiza Diff y Restaurar solo en archivos no eliminados e invoca callbacks con commit y file", async () => {
    const dom = createPanelDom();
    const project = {
      id: "gh:acme/demo@main",
      kind: "github",
      github: { owner: "acme", repo: "demo", branch: "main" }
    };

    const diffCalls = [];
    const restoreCalls = [];

    const panel = initGithubHistoryPanel({
      getActiveProject: () => project,
      getGithubToken: () => GH_TOK,
      fetchRepoCommits: async () => [
        {
          sha: "abcdef1234567890abcdef1234567890abcdef12",
          shortSha: "abcdef1",
          message: "feat: historial interactivo",
          fullMessage: "feat: historial interactivo",
          author: "Ada",
          date: "2026-05-01T12:00:00Z",
          htmlUrl: "https://github.com/acme/demo/commit/abcdef1234567890abcdef1234567890abcdef12"
        }
      ],
      fetchCommitDetail: async ({ sha }) => ({
        sha,
        shortSha: "abcdef1",
        message: "feat: historial interactivo",
        fullMessage: "feat: historial interactivo",
        author: "Ada",
        date: "2026-05-01T12:00:00Z",
        htmlUrl: `https://github.com/acme/demo/commit/${sha}`,
        stats: { additions: 5, deletions: 2, total: 7 },
        files: [
          { filename: "src/app.js", status: "modified", additions: 5, deletions: 0 },
          { filename: "src/old.js", status: "removed", additions: 0, deletions: 2 }
        ]
      }),
      onDiffCommitFile: async ({ commit, file }) => {
        diffCalls.push({ sha: commit.sha, filename: file.filename });
      },
      onRestoreCommitFile: async ({ commit, file }) => {
        restoreCalls.push({ sha: commit.sha, filename: file.filename });
      },
      sectionEl: dom.sectionEl,
      listEl: dom.listEl,
      statusEl: dom.statusEl,
      refreshBtn: dom.refreshBtn
    });

    await panel.refresh();

    const toggleBtn = dom.listEl.querySelector(".gh-history-toggle-btn");
    toggleBtn.click();
    await flushMicrotasks();

    const rows = dom.listEl.querySelectorAll(".gh-history-file-row");
    assert.equal(rows.length, 2);

    // Archivo modified -> tiene Diff y Restaurar
    const modDiffBtn = rows[0].querySelector('[data-history-action="diff"]');
    const modRestoreBtn = rows[0].querySelector('[data-history-action="restore"]');
    assert.ok(modDiffBtn, "Debe renderizar botón Diff para archivo modificado");
    assert.ok(modRestoreBtn, "Debe renderizar botón Restaurar para archivo modificado");

    // Archivo removed -> también permite Diff y Restaurar desde la versión previa al borrado
    const remDiffBtn = rows[1].querySelector('[data-history-action="diff"]');
    const remRestoreBtn = rows[1].querySelector('[data-history-action="restore"]');
    assert.ok(remDiffBtn, "Debe renderizar botón Diff para archivo eliminado");
    assert.ok(remRestoreBtn, "Debe renderizar botón Restaurar para archivo eliminado");
    assert.match(remRestoreBtn.getAttribute("aria-label") || "", /commit anterior/i);

    modDiffBtn.click();
    await flushMicrotasks();
    assert.deepEqual(diffCalls, [
      { sha: "abcdef1234567890abcdef1234567890abcdef12", filename: "src/app.js" }
    ]);

    modRestoreBtn.click();
    await flushMicrotasks();
    assert.deepEqual(restoreCalls, [
      { sha: "abcdef1234567890abcdef1234567890abcdef12", filename: "src/app.js" }
    ]);

    panel.destroy();
  });

  test("redacta el token en statusEl si falla onRestoreCommitFile", async () => {
    const dom = createPanelDom();
    const project = {
      id: "gh:acme/demo@main",
      kind: "github",
      github: { owner: "acme", repo: "demo", branch: "main" }
    };

    const panel = initGithubHistoryPanel({
      getActiveProject: () => project,
      getGithubToken: () => GH_TOK_SECRET,
      fetchRepoCommits: async () => [
        {
          sha: "1234567890abcdef1234567890abcdef12345678",
          shortSha: "1234567",
          message: "fix: error check",
          fullMessage: "fix: error check",
          author: "Grace",
          date: "2026-05-02T12:00:00Z",
          htmlUrl: ""
        }
      ],
      fetchCommitDetail: async ({ sha }) => ({
        sha,
        shortSha: "1234567",
        message: "fix: error check",
        fullMessage: "fix: error check",
        author: "Grace",
        date: "2026-05-02T12:00:00Z",
        htmlUrl: "",
        stats: { additions: 1, deletions: 0, total: 1 },
        files: [{ filename: "index.js", status: "added", additions: 1, deletions: 0 }]
      }),
      onRestoreCommitFile: async () => {
        throw new Error(`Fallo de red con token ${GH_TOK_SECRET}`);
      },
      sectionEl: dom.sectionEl,
      listEl: dom.listEl,
      statusEl: dom.statusEl,
      refreshBtn: dom.refreshBtn
    });

    await panel.refresh();
    dom.listEl.querySelector(".gh-history-toggle-btn").click();
    await flushMicrotasks();

    dom.listEl.querySelector('[data-history-action="restore"]').click();
    await flushMicrotasks();

    assert.ok(!dom.statusEl.textContent.includes(GH_TOK_SECRET), "No debe exponer el token en statusEl");
    assert.ok(dom.statusEl.classList.contains("is-error"));

    panel.destroy();
  });
});
