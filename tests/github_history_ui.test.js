import "./setup.js";
import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { initGithubHistoryPanel, formatCommitLocalDate, getSafeGithubCommitUrl } = await import(
  "../js/github/githubHistoryPanel.js"
);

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
  return { sectionEl, statusEl, refreshBtn, btnLabel, listEl };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("githubHistoryPanel UI", () => {
  test("carga commits bajo demanda al expandir o pulsar actualizar y renderiza texto seguro y fecha local", async () => {
    const dom = createPanelDom();
    const project = {
      id: "gh:acme/demo@main",
      kind: "github",
      github: { owner: "acme", repo: "demo", branch: "main" }
    };

    const isoDate = "2026-03-15T14:35:00Z";
    let listCalls = 0;
    const panel = initGithubHistoryPanel({
      getActiveProject: () => project,
      getGithubToken: () => "ghp_testtoken1234567890",
      fetchRepoCommits: async ({ owner, repo, branch, perPage, signal }) => {
        listCalls += 1;
        assert.equal(owner, "acme");
        assert.equal(repo, "demo");
        assert.equal(branch, "main");
        assert.equal(perPage, 15);
        assert.ok(signal instanceof AbortSignal);
        return [
          {
            sha: "abcdef1234567890",
            shortSha: "abcdef1",
            message: '<img src=x onerror="alert(1)"> Fix XSS',
            fullMessage: '<img src=x onerror="alert(1)"> Fix XSS',
            author: "<b>Ada</b>",
            date: isoDate,
            htmlUrl: "https://github.com/acme/demo/commit/abcdef1234567890"
          }
        ];
      },
      fetchCommitDetail: async () => {
        throw new Error("no debería llamarse al listar");
      },
      sectionEl: dom.sectionEl,
      listEl: dom.listEl,
      statusEl: dom.statusEl,
      refreshBtn: dom.refreshBtn
    });

    assert.equal(listCalls, 0);

    // Expandir <details> dispara carga bajo demanda
    dom.sectionEl.open = true;
    dom.sectionEl.dispatchEvent({ type: "toggle" });
    await flushMicrotasks();

    assert.equal(listCalls, 1);
    assert.equal(dom.btnLabel.textContent, "Actualizar");
    assert.match(dom.statusEl.textContent, /1 commit reciente cargado/);

    const items = dom.listEl.querySelectorAll(".gh-history-item");
    assert.equal(items.length, 1);

    const shaEl = items[0].querySelector(".gh-history-sha");
    const msgEl = items[0].querySelector(".gh-history-msg");
    const metaEl = items[0].querySelector(".gh-history-meta");

    assert.equal(shaEl.textContent, "abcdef1");
    assert.ok(shaEl.classList.contains("code-font"));
    // XSS payload queda como texto plano, sin nodos <img> ni <b> inyectados
    assert.equal(msgEl.textContent, '<img src=x onerror="alert(1)"> Fix XSS');
    assert.equal(msgEl.children.length, 0);
    assert.equal(items[0].querySelector("img"), null);

    const expectedLocalDate = formatCommitLocalDate(isoDate);
    assert.ok(expectedLocalDate.length > 0);
    assert.equal(metaEl.textContent, `<b>Ada</b> · ${expectedLocalDate}`);
    assert.equal(metaEl.children.length, 0);

    // Pulsar botón Actualizar vuelve a consultar
    dom.refreshBtn.click();
    await flushMicrotasks();
    assert.equal(listCalls, 2);

    panel.destroy();
  });

  test("carga perezosa de archivos por commit, caché por SHA y validación estricta de enlace externo", async () => {
    const dom = createPanelDom();
    const project = {
      id: "gh:acme/demo@main",
      kind: "github",
      github: { owner: "acme", repo: "demo", branch: "main" }
    };

    const detailCalls = [];
    const commits = [
      {
        sha: "1111111aaaaaaaaa",
        shortSha: "1111111",
        message: "Commit seguro",
        fullMessage: "Commit seguro",
        author: "Dev",
        date: "2026-04-01T10:00:00Z",
        htmlUrl: "https://github.com/acme/demo/commit/1111111aaaaaaaaa"
      },
      {
        sha: "2222222bbbbbbbbb",
        shortSha: "2222222",
        message: "Commit con URL maliciosa",
        fullMessage: "Commit con URL maliciosa",
        author: "Attacker",
        date: "2026-04-01T11:00:00Z",
        htmlUrl: "javascript:alert(1)"
      }
    ];

    const panel = initGithubHistoryPanel({
      getActiveProject: () => project,
      getGithubToken: () => "ghp_testtoken1234567890",
      fetchRepoCommits: async () => commits,
      fetchCommitDetail: async ({ sha }) => {
        detailCalls.push(sha);
        if (sha === "1111111aaaaaaaaa") {
          return {
            sha,
            shortSha: "1111111",
            message: "Commit seguro",
            fullMessage: "Commit seguro",
            author: "Dev",
            date: "2026-04-01T10:00:00Z",
            htmlUrl: "https://github.com/acme/demo/commit/1111111aaaaaaaaa",
            stats: { additions: 12, deletions: 4, total: 16 },
            files: [
              { filename: "src/new.js", status: "added", additions: 10, deletions: 0 },
              { filename: "src/app.js", status: "modified", additions: 2, deletions: 1 },
              { filename: "src/old.js", status: "removed", additions: 0, deletions: 3 },
              { filename: "src/moved.js", status: "renamed", additions: 0, deletions: 0 }
            ]
          };
        }
        return {
          sha,
          shortSha: "2222222",
          message: "Commit con URL maliciosa",
          fullMessage: "Commit con URL maliciosa",
          author: "Attacker",
          date: "2026-04-01T11:00:00Z",
          htmlUrl: "javascript:alert(1)",
          stats: { additions: 1, deletions: 0, total: 1 },
          files: [{ filename: "evil.js", status: "added", additions: 1, deletions: 0 }]
        };
      },
      sectionEl: dom.sectionEl,
      listEl: dom.listEl,
      statusEl: dom.statusEl,
      refreshBtn: dom.refreshBtn
    });

    await panel.refresh();

    const items = dom.listEl.querySelectorAll(".gh-history-item");
    assert.equal(items.length, 2);
    assert.equal(detailCalls.length, 0);

    // 1) Abrir detalle del primer commit
    const btn1 = items[0].querySelector(".gh-history-toggle-btn");
    const detail1 = items[0].querySelector(".gh-history-detail");
    assert.equal(detail1.hidden, true);
    btn1.click();
    await flushMicrotasks();

    assert.equal(detailCalls.length, 1);
    assert.equal(detail1.hidden, false);
    assert.equal(btn1.getAttribute("aria-expanded"), "true");
    assert.equal(btn1.textContent, "Ocultar archivos");

    assert.equal(detail1.querySelector(".gh-history-stats .diff-stat-add").textContent, "+12");
    assert.equal(detail1.querySelector(".gh-history-stats .diff-stat-del").textContent, "-4");

    const fileRows = detail1.querySelectorAll(".gh-history-file-row");
    assert.equal(fileRows.length, 4);
    assert.equal(fileRows[0].querySelector(".gh-history-file-badge").textContent, "A");
    assert.equal(fileRows[0].querySelector(".gh-history-file-name").textContent, "src/new.js");
    assert.equal(fileRows[1].querySelector(".gh-history-file-badge").textContent, "M");
    assert.equal(fileRows[2].querySelector(".gh-history-file-badge").textContent, "D");
    assert.equal(fileRows[3].querySelector(".gh-history-file-badge").textContent, "R");

    const link1 = detail1.querySelector("a.gh-history-link");
    assert.ok(link1);
    assert.equal(link1.getAttribute("href"), "https://github.com/acme/demo/commit/1111111aaaaaaaaa");
    assert.equal(link1.getAttribute("target"), "_blank");
    assert.equal(link1.getAttribute("rel"), "noopener noreferrer");

    // Cerrar y volver a abrir el mismo commit -> usa caché por SHA, no vuelve a llamar fetchCommitDetail
    btn1.click();
    assert.equal(detail1.hidden, true);
    assert.equal(btn1.getAttribute("aria-expanded"), "false");

    btn1.click();
    await flushMicrotasks();
    assert.equal(detail1.hidden, false);
    assert.equal(detailCalls.length, 1);

    // 2) Segundo commit con javascript: URL NO renderiza enlace externo
    const btn2 = items[1].querySelector(".gh-history-toggle-btn");
    const detail2 = items[1].querySelector(".gh-history-detail");
    btn2.click();
    await flushMicrotasks();
    assert.equal(detailCalls.length, 2);
    assert.equal(detail2.querySelector("a"), null);

    assert.equal(getSafeGithubCommitUrl("javascript:alert(1)"), "");
    assert.equal(getSafeGithubCommitUrl("https://evil.example/commit/1"), "");
    assert.equal(
      getSafeGithubCommitUrl("https://github.com/acme/demo/commit/123"),
      "https://github.com/acme/demo/commit/123"
    );

    panel.destroy();
  });

  test("reset() aborta peticiones en vuelo y limpia estado/caché al cambiar de repositorio", async () => {
    const dom = createPanelDom();
    let activeProject = {
      id: "gh:acme/repo-a@main",
      kind: "github",
      github: { owner: "acme", repo: "repo-a", branch: "main" }
    };

    let capturedSignal = null;
    let resolvePending = null;
    let detailCalls = 0;

    const panel = initGithubHistoryPanel({
      getActiveProject: () => activeProject,
      getGithubToken: () => "ghp_testtoken1234567890",
      fetchRepoCommits: ({ signal }) => {
        capturedSignal = signal;
        return new Promise((resolve, reject) => {
          resolvePending = resolve;
          signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          });
        });
      },
      fetchCommitDetail: async ({ sha }) => {
        detailCalls += 1;
        return {
          sha,
          shortSha: sha.slice(0, 7),
          message: "msg",
          fullMessage: "msg",
          author: "Dev",
          date: "2026-04-01T10:00:00Z",
          htmlUrl: `https://github.com/acme/repo-a/commit/${sha}`,
          stats: { additions: 1, deletions: 0, total: 1 },
          files: []
        };
      },
      sectionEl: dom.sectionEl,
      listEl: dom.listEl,
      statusEl: dom.statusEl,
      refreshBtn: dom.refreshBtn
    });

    // Iniciar carga en vuelo
    dom.sectionEl.open = true;
    const inflight = panel.refresh();
    assert.ok(capturedSignal instanceof AbortSignal);
    assert.equal(capturedSignal.aborted, false);

    // Cambiar de repo y llamar reset() -> aborta request, limpia lista y colapsa panel
    activeProject = {
      id: "gh:acme/repo-b@dev",
      kind: "github",
      github: { owner: "acme", repo: "repo-b", branch: "dev" }
    };
    panel.reset();
    await inflight;

    assert.equal(capturedSignal.aborted, true);
    assert.equal(dom.sectionEl.open, false);
    assert.equal(dom.listEl.children.length, 0);
    assert.equal(dom.statusEl.textContent, "");
    assert.equal(dom.btnLabel.textContent, "Cargar historial");
    assert.equal(typeof resolvePending, "function");
    assert.equal(detailCalls, 0);

    panel.destroy();
  });
});
