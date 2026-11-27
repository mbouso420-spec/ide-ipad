import "./setup.js";
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";

const gh = await import("../js/github/githubService.js");
const { resetAuthSecurityState } = await import("../js/security/credentialGuard.js");

const GH_TOK = "ghp_ValidHistoryToken1234567890abcd";
const GH_TOK_SECRET = "ghp_SuperSecretTokenLeakCheck123456";

function installFakeGithub(routes) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method || "GET"} ${u.pathname}`;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ key, url: String(url), search: u.search, searchParams: u.searchParams, body, headers: init.headers || {} });
    const handler = routes[key];
    if (!handler) {
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    }
    const [status, json] = handler(body, u);
    return new Response(JSON.stringify(json), { status });
  };
  return calls;
}

describe("GitHub History API (fetchRepoCommits / fetchCommitDetail)", () => {
  beforeEach(() => resetAuthSecurityState());

  test("fetchRepoCommits mapea commits, toma primera línea y filtra htmlUrl inseguros", async () => {
    const calls = installFakeGithub({
      "GET /repos/octo/demo/commits": () => [200, [
        {
          sha: "abcdef1234567890abcdef1234567890abcdef12",
          html_url: "https://github.com/octo/demo/commit/abcdef1234567890abcdef1234567890abcdef12",
          commit: {
            message: "feat: add history panel\n\nDetailed description line",
            author: { name: "Ada Lovelace", date: "2026-11-20T12:00:00Z" }
          },
          author: { login: "adal" }
        },
        {
          sha: "1234567890abcdef1234567890abcdef12345678",
          html_url: "javascript:alert(1)",
          commit: {
            message: "fix: sanitize links",
            author: { date: "2026-11-19T10:30:00Z" }
          },
          author: { login: "octocat" }
        },
        {
          sha: "fedcba9876543210fedcba9876543210fedcba98",
          html_url: "http://github.com/octo/demo/commit/fedcba9",
          commit: {
            message: "chore: http url rejected\r\nsecond line",
            author: { name: "Grace Hopper", date: "2026-11-18T08:00:00Z" }
          }
        }
      ]]
    });

    const commits = await gh.fetchRepoCommits({
      token: GH_TOK,
      owner: "octo",
      repo: "demo"
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].searchParams.get("per_page"), "15");
    assert.equal(calls[0].searchParams.get("sha"), null);
    assert.equal(calls[0].headers.Authorization, `Bearer ${GH_TOK}`);

    assert.equal(commits.length, 3);
    assert.deepEqual(commits[0], {
      sha: "abcdef1234567890abcdef1234567890abcdef12",
      shortSha: "abcdef1",
      message: "feat: add history panel",
      fullMessage: "feat: add history panel\n\nDetailed description line",
      author: "Ada Lovelace",
      date: "2026-11-20T12:00:00Z",
      htmlUrl: "https://github.com/octo/demo/commit/abcdef1234567890abcdef1234567890abcdef12"
    });
    assert.equal(commits[1].author, "octocat");
    assert.equal(commits[1].htmlUrl, "");
    assert.equal(commits[2].message, "chore: http url rejected");
    assert.equal(commits[2].htmlUrl, "");
  });

  test("fetchRepoCommits codifica query param branch y acota perPage en [1, 50]", async () => {
    const calls = installFakeGithub({
      "GET /repos/octo/demo/commits": () => [200, []]
    });

    await gh.fetchRepoCommits({ owner: "octo", repo: "demo", branch: "feature/history-ui", perPage: 200 });
    await gh.fetchRepoCommits({ owner: "octo", repo: "demo", branch: "", perPage: 0 });
    await gh.fetchRepoCommits({ owner: "octo", repo: "demo", perPage: -5 });
    await gh.fetchRepoCommits({ owner: "octo", repo: "demo", perPage: Number.NaN });

    assert.equal(calls.length, 4);
    assert.ok(calls[0].url.includes("per_page=50"));
    assert.ok(calls[0].url.includes("sha=feature%2Fhistory-ui"));
    assert.equal(calls[0].headers.Authorization, undefined);

    assert.equal(calls[1].searchParams.get("per_page"), "1");
    assert.equal(calls[1].searchParams.get("sha"), null);

    assert.equal(calls[2].searchParams.get("per_page"), "1");
    assert.equal(calls[3].searchParams.get("per_page"), "15");
  });

  test("fetchRepoCommits devuelve [] si la respuesta no es un array", async () => {
    installFakeGithub({
      "GET /repos/octo/demo/commits": () => [200, { unexpected: true }]
    });
    const res = await gh.fetchRepoCommits({ owner: "octo", repo: "demo" });
    assert.deepEqual(res, []);
  });

  test("fetchCommitDetail mapea stats y files acotados a máximo 100 entradas", async () => {
    const sha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    const manyFiles = Array.from({ length: 120 }, (_, i) => ({
      filename: `src/file-${i}.js`,
      status: i % 2 === 0 ? "modified" : "added",
      additions: i + 1,
      deletions: i
    }));

    const calls = installFakeGithub({
      [`GET /repos/octo/demo/commits/${sha}`]: () => [200, {
        sha,
        html_url: `https://github.com/octo/demo/commit/${sha}`,
        commit: {
          message: "refactor: split module\n\nBody text",
          author: { name: "Linus", date: "2026-11-21T15:00:00Z" }
        },
        stats: { additions: 42, deletions: 7, total: 49 },
        files: manyFiles
      }]
    });

    const detail = await gh.fetchCommitDetail({
      token: GH_TOK,
      owner: "octo",
      repo: "demo",
      sha
    });

    assert.equal(calls.length, 1);
    assert.equal(detail.sha, sha);
    assert.equal(detail.shortSha, "a1b2c3d");
    assert.equal(detail.message, "refactor: split module");
    assert.equal(detail.fullMessage, "refactor: split module\n\nBody text");
    assert.equal(detail.author, "Linus");
    assert.equal(detail.date, "2026-11-21T15:00:00Z");
    assert.equal(detail.htmlUrl, `https://github.com/octo/demo/commit/${sha}`);
    assert.deepEqual(detail.stats, { additions: 42, deletions: 7, total: 49 });
    assert.equal(detail.files.length, 100);
    assert.deepEqual(detail.files[0], {
      filename: "src/file-0.js",
      status: "modified",
      additions: 1,
      deletions: 0
    });
  });

  test("rechaza owner, repo o sha inválidos sin realizar peticiones de red", async () => {
    const calls = installFakeGithub({});

    await assert.rejects(
      gh.fetchRepoCommits({ owner: "../evil", repo: "demo" }),
      /inválido/i
    );
    await assert.rejects(
      gh.fetchRepoCommits({ owner: "octo", repo: "bad/repo" }),
      /inválido/i
    );
    await assert.rejects(
      gh.fetchCommitDetail({ owner: "../evil", repo: "demo", sha: "abcdef1" }),
      /inválido/i
    );
    await assert.rejects(
      gh.fetchCommitDetail({ owner: "octo", repo: "bad/repo", sha: "abcdef1" }),
      /inválido/i
    );
    await assert.rejects(
      gh.fetchCommitDetail({ owner: "octo", repo: "demo", sha: "abc12" }),
      /SHA/i
    );
    await assert.rejects(
      gh.fetchCommitDetail({ owner: "octo", repo: "demo", sha: "zzzzzzzz" }),
      /SHA/i
    );
    await assert.rejects(
      gh.fetchCommitDetail({ owner: "octo", repo: "demo", sha: "abcdef1/../../etc" }),
      /SHA/i
    );

    assert.equal(calls.length, 0, "No debe ejecutar fetch con parámetros inválidos");
  });

  test("errores HTTP 401 y 404 no filtran el token en el mensaje de error", async () => {
    installFakeGithub({
      "GET /repos/octo/demo/commits": () => [401, { message: `Bad credentials for ${GH_TOK_SECRET}` }],
      "GET /repos/octo/demo/commits/abcdef1": () => [404, { message: `Commit not found for token ${GH_TOK_SECRET}` }]
    });

    await assert.rejects(
      gh.fetchRepoCommits({ token: GH_TOK_SECRET, owner: "octo", repo: "demo" }),
      (err) => {
        assert.equal(err.status, 401);
        assert.ok(!err.message.includes(GH_TOK_SECRET), "El error 401 no debe contener el token");
        return true;
      }
    );

    resetAuthSecurityState();

    await assert.rejects(
      gh.fetchCommitDetail({ token: GH_TOK_SECRET, owner: "octo", repo: "demo", sha: "abcdef1" }),
      (err) => {
        assert.equal(err.status, 404);
        assert.ok(!err.message.includes(GH_TOK_SECRET), "El error 404 no debe contener el token");
        return true;
      }
    );
  });
});
