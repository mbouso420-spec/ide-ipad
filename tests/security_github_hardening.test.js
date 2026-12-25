import "./setup.js";
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

import {
  LOCKOUT_THRESHOLD,
  checkAuthLockout,
  redactSensitiveTokens,
  resetAuthSecurityState,
  sanitizeErrorCause
} from "../js/security/credentialGuard.js";
import {
  DEFAULT_PBKDF2_ITERATIONS,
  LEGACY_MIN_PASSPHRASE_LENGTH,
  MIN_ENCRYPT_PBKDF2_ITERATIONS,
  MIN_PASSPHRASE_LENGTH,
  VAULT_FORMAT,
  VAULT_VERSION,
  decryptKeysPayload,
  encryptKeysPayload
} from "../js/security/keyVaultCrypto.js";
import {
  compareRemoteCommits,
  fetchGistBackupContent,
  publishProjectAsNewRepository,
  pushAtomicCommit,
  saveGithubToken,
  saveProjectToGist
} from "../js/github/githubService.js";
import {
  buildRemotePullPlan,
  classifyRemotePullChanges
} from "../js/github/githubMerge.js";
import { initSettingsModal } from "../js/ui/settingsModal.js";
import { initGithubController } from "../js/github/githubController.js";
import { initGithubLocalBackupPanel } from "../js/github/githubLocalBackupPanel.js";
import {
  createLocalProject,
  getPendingGithubChanges,
  getProject,
  getProjectEntries,
  hydrateGithubProject,
  updateFileContent,
  upsertEntry
} from "../js/storage/workspaceDb.js";
import { saveApiKey } from "../js/ai/providers.js";
import { keyboardRouter } from "../js/ui/keyboardRouter.js";

const GH_TOK = "ghp_HardeningTestToken1234567890abcdef";
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

function installFakeGithub(routes) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method || "GET"} ${u.pathname}`;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ key, url: String(url), body, headers: init.headers || {} });
    const handler = routes[key];
    if (!handler) {
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    }
    const result = handler(body, u, calls);
    const [status, json, extraHeaders] = result;
    return new Response(JSON.stringify(json), { status, headers: extraHeaders || {} });
  };
  return calls;
}

const waitUntil = async (pred, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs;
  while (!pred() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15));
  }
};

function collectSubtreeText(node) {
  if (!node) return "";
  let out = String(node.textContent || "");
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      out += " " + collectSubtreeText(child);
    }
  }
  return out;
}

function collectNodes(node, pred, out = []) {
  if (!node) return out;
  if (pred(node)) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectNodes(child, pred, out);
    }
  }
  return out;
}

describe("Fase 2 Hardening — credentialGuard.js", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAuthSecurityState();
  });

  test("sanitizeErrorCause preserva retryAfterSeconds y soporta referencias circulares en headers", () => {
    const err = new Error("Rate limit exceeded");
    err.status = 429;
    err.retryAfterSeconds = 45;
    const circularHeaders = { "x-custom": "ok", Authorization: "Bearer ghp_secretTokenValue1234567890" };
    circularHeaders.self = circularHeaders;
    err.headers = circularHeaders;

    const scrubbed = sanitizeErrorCause(err, ["ghp_secretTokenValue1234567890"]);
    assert.equal(scrubbed.status, 429);
    assert.equal(scrubbed.retryAfterSeconds, 45);
    assert.equal(scrubbed.headers.Authorization, undefined);
    assert.equal(scrubbed.headers["x-custom"], "ok");
  });

  test("redactSensitiveTokens redacta nuevos parámetros de query y PATs hex de 40 caracteres sin tocar commitSha", () => {
    const hexPat = "0123456789abcdef0123456789abcdef01234567";
    const commitSha = "fedcba9876543210fedcba9876543210fedcba98";
    const text =
      `GET https://api.example.com?auth_token=abc123&github_token=def456&pat=ghi789&password=pw123&passphrase=pp456&x-goog-api-key=goog789 ` +
      `{"githubPat":"${hexPat}","commitSha":"${commitSha}"}`;

    const clean = redactSensitiveTokens(text);
    for (const leaked of ["abc123", "def456", "ghi789", "pw123", "pp456", "goog789", hexPat]) {
      assert.ok(!clean.includes(leaked), `No debe filtrar ${leaked}`);
    }
    assert.ok(clean.includes(commitSha), "No debe redactar commitSha legítimo");
  });
});

describe("Fase 2 Hardening — keyVaultCrypto.js y SettingsModal lockout", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAuthSecurityState();
    keyboardRouter.modalStack = [];
    document.body.children = [];
  });

  test("exige contraseña >= 10 caracteres, entropía mínima (>=5 distintos) e iteraciones >= 150_000 al cifrar", async () => {
    assert.equal(MIN_PASSPHRASE_LENGTH, 10);
    assert.equal(DEFAULT_PBKDF2_ITERATIONS, 600_000);
    assert.equal(MIN_ENCRYPT_PBKDF2_ITERATIONS, 150_000);

    await assert.rejects(
      () => encryptKeysPayload('{"gemini":"AIza1234567890123456"}', "corta1234"),
      /al menos 10 caracteres/i
    );
    await assert.rejects(
      () => encryptKeysPayload('{"gemini":"AIza1234567890123456"}', "aaaaaaaaaa"),
      /demasiado repetitiva/i
    );

    const encJson = await encryptKeysPayload('{"gemini":"AIza1234567890123456"}', "ClaveFuerte!2026", {
      iterations: 10_000
    });
    const parsed = JSON.parse(encJson);
    assert.ok(parsed.iterations >= MIN_ENCRYPT_PBKDF2_ITERATIONS, "Debe elevar iteraciones al piso seguro");
    assert.equal(parsed.aad, "metadata-v1");

    const decMeta = await decryptKeysPayload(encJson, "ClaveFuerte!2026", { withMetadata: true });
    assert.equal(decMeta.plainJson, '{"gemini":"AIza1234567890123456"}');
    assert.equal(decMeta.legacyNoAad, false);
  });

  test("descifrado mantiene compatibilidad legado (6 chars, 10k iteraciones, sin AAD) y reporta legacyNoAad", async () => {
    const salt = new Uint8Array(16).fill(7);
    const iv = new Uint8Array(12).fill(3);
    const pass = "abc123";
    const baseKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(pass),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    const aesKey = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: 10_000, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"]
    );
    const cipherBuf = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, tagLength: 128 },
      aesKey,
      new TextEncoder().encode('{"groq":"gsk_legacyTest1234567890abcd"}')
    );
    const legacyVault = JSON.stringify({
      format: VAULT_FORMAT,
      version: VAULT_VERSION,
      kdf: "PBKDF2-SHA256",
      iterations: 10_000,
      cipher: "AES-GCM-256",
      salt: Buffer.from(salt).toString("base64"),
      iv: Buffer.from(iv).toString("base64"),
      ciphertext: Buffer.from(new Uint8Array(cipherBuf)).toString("base64")
    });

    const plain = await decryptKeysPayload(legacyVault, pass);
    assert.equal(plain, '{"groq":"gsk_legacyTest1234567890abcd"}');

    const withMeta = await decryptKeysPayload(legacyVault, pass, { withMetadata: true });
    assert.equal(withMeta.legacyNoAad, true);
    assert.equal(withMeta.iterations, 10_000);
  });

  test("SettingsModal aplica lockout progresivo en scope 'vault' tras 4 intentos fallidos de descifrado", async () => {
    const dialog = document.createElement("dialog");
    dialog.id = "settings-dialog";
    dialog.open = false;
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; };

    const passphraseInput = document.createElement("input");
    passphraseInput.id = "vault-passphrase-input";
    const btnExport = document.createElement("button");
    btnExport.id = "btn-export-keys-encrypted";
    const btnImport = document.createElement("button");
    btnImport.id = "btn-import-keys-encrypted";
    const fileInput = document.createElement("input");
    fileInput.id = "vault-import-file";
    const vaultStatus = document.createElement("p");
    vaultStatus.id = "vault-transfer-status";
    vaultStatus.hidden = true;

    dialog.append(passphraseInput, btnExport, btnImport, fileInput, vaultStatus);
    document.body.appendChild(dialog);

    saveApiKey("mistral", "mistral_lockout_test_secret_123456");
    const vaultJson = await encryptKeysPayload(
      JSON.stringify({ mistral: "mistral_lockout_test_secret_123456" }),
      "CorrectVaultPass!99",
      { iterations: 150_000 }
    );

    const modal = initSettingsModal({ editor: null });
    try {
      // Verificar que btnImportVault admite contraseñas legado de 6-9 chars (LEGACY_MIN_PASSPHRASE_LENGTH)
      assert.equal(LEGACY_MIN_PASSPHRASE_LENGTH, 6);
      let filePickerClicked = 0;
      fileInput.click = () => { filePickerClicked += 1; };
      passphraseInput.value = "12345";
      btnImport.click();
      assert.equal(filePickerClicked, 0, "Debe rechazar < 6 chars en btnImportVault");
      passphraseInput.value = "abc123";
      btnImport.click();
      assert.equal(filePickerClicked, 1, "Debe permitir contraseñas legado de 6 chars en btnImportVault");

      for (let i = 1; i <= LOCKOUT_THRESHOLD; i += 1) {
        passphraseInput.value = `WrongPassAttempt_${i}!`;
        fileInput.files = [{ name: "test.vault.json", text: async () => vaultJson }];
        vaultStatus.textContent = "";
        fileInput.dispatchEvent(new Event("change"));
        await waitUntil(() => Boolean(vaultStatus.textContent && !vaultStatus.textContent.includes("Descifrando")));
      }

      const lockState = checkAuthLockout("vault");
      assert.equal(lockState.locked, true, "Debe activar lockout en scope 'vault' tras 4 fallos");
      assert.match(vaultStatus.textContent, /Demasiados intentos fallidos/i);

      // Botón importar queda bloqueado antes de abrir el selector
      vaultStatus.textContent = "";
      passphraseInput.value = "CorrectVaultPass!99";
      btnImport.click();
      assert.match(vaultStatus.textContent, /Demasiados intentos fallidos/i);
    } finally {
      modal.destroy();
    }
  });
});

describe("Fase 2 Hardening — githubService.js (sin @octokit/core, binary guard, Compare, Gists)", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAuthSecurityState();
  });

  test("githubService.js no importa @octokit/core y preserva retryAfterSeconds en 429", async () => {
    const src = await fs.readFile(new URL("../js/github/githubService.js", import.meta.url), "utf8");
    assert.ok(!src.includes("@octokit/core"), "No debe importar @octokit/core desde CDN");

    installFakeGithub({
      "GET /repos/o/r/branches/main": () => [
        429,
        { message: "API rate limit exceeded" },
        { "retry-after": "37" }
      ]
    });

    await assert.rejects(
      () => pushAtomicCommit({
        token: GH_TOK,
        owner: "o",
        repo: "r",
        branch: "main",
        message: "test",
        changes: [{ path: "a.txt", status: "modified", content: "x" }]
      }),
      (err) => err.status === 429 && err.retryAfterSeconds === 37
    );
  });

  test("pushAtomicCommit rechaza binarios con base64 null/undefined y nunca sube 0 bytes", async () => {
    const calls = installFakeGithub({
      "GET /repos/o/r/branches/main": () => [200, { commit: { sha: "BASE", commit: { tree: { sha: "T0" } } } }],
      "POST /repos/o/r/git/blobs": () => [201, { sha: "B1" }],
      "POST /repos/o/r/git/trees": () => [201, { sha: "T1" }],
      "POST /repos/o/r/git/commits": () => [201, { sha: "C1" }],
      "PATCH /repos/o/r/git/refs/heads/main": () => [200, { object: { sha: "C1" } }]
    });

    await assert.rejects(
      () => pushAtomicCommit({
        token: GH_TOK,
        owner: "o",
        repo: "r",
        branch: "main",
        message: "bad bin",
        changes: [{ path: "img.png", status: "modified", isBinary: true, base64: null, content: "" }]
      }),
      /contenido Base64 no está cargado/i
    );
    assert.ok(!calls.some((c) => c.key === "POST /repos/o/r/git/blobs"));
  });

  test("compareRemoteCommits filtra symlinks (120000) y blobs sobredimensionados", async () => {
    installFakeGithub({
      "GET /repos/o/r/compare/A...B": () => [200, {
        status: "ahead",
        files: [
          { filename: "ok.js", status: "modified", sha: "s1", size: 120 },
          { filename: "symlink.txt", status: "added", sha: "s2", mode: "120000", size: 10 },
          { filename: "huge.txt", status: "added", sha: "s3", size: 400_000 },
          { filename: "removed-huge.txt", status: "removed", sha: null, size: 900_000 }
        ]
      }]
    });

    const diff = await compareRemoteCommits({ token: GH_TOK, owner: "o", repo: "r", base: "A", head: "B" });
    assert.deepEqual(diff.map((d) => d.path), ["ok.js", "removed-huge.txt"]);
  });

  test("saveProjectToGist marca con null archivos preview eliminados al hacer PATCH", async () => {
    const calls = installFakeGithub({
      "GET /gists/g99": () => [200, {
        id: "g99",
        files: {
          "studio_project.json": { content: "{}" },
          "src__old_secret.txt": { content: "viejo" },
          "src__keep.js": { content: "ok" }
        }
      }],
      "PATCH /gists/g99": () => [200, { id: "g99", html_url: "https://gist.github.com/g99" }]
    });

    await saveProjectToGist(GH_TOK, {
      projectName: "demo",
      existingGistId: "g99",
      entries: [{ path: "src/keep.js", content: "console.log(1);", isFolder: false }]
    });

    const patchCall = calls.find((c) => c.key === "PATCH /gists/g99");
    assert.ok(patchCall);
    assert.equal(patchCall.body.files["src__old_secret.txt"], null, "Debe limpiar archivo fantasma con null");
    assert.ok(patchCall.body.files["src__keep.js"]);
  });

  test("fetchGistBackupContent limita a <= 2000 archivos y preserva nombres dunder (__init__.py) en fallback", async () => {
    const tooMany = Array.from({ length: 2001 }, (_, i) => ({ path: `f${i}.txt`, content: "x" }));
    installFakeGithub({
      "GET /gists/g_big": () => [200, {
        id: "g_big",
        files: {
          "studio_project.json": { content: JSON.stringify({ projectName: "big", entries: tooMany }) }
        }
      }],
      "GET /gists/g_dunder": () => [200, {
        id: "g_dunder",
        description: "[Studio IDE Backup] PyPkg",
        files: {
          "__init__.py": { content: "# root init" },
          "pkg____init__.py": { content: "# pkg init" },
          "pkg__utils__mod.py": { content: "# mod" }
        }
      }]
    });

    await assert.rejects(
      () => fetchGistBackupContent(GH_TOK, "g_big"),
      /límite máximo permitido \(2000/i
    );

    const restored = await fetchGistBackupContent(GH_TOK, "g_dunder");
    assert.deepEqual(
      restored.entries.map((e) => e.path).sort(),
      ["__init__.py", "pkg/__init__.py", "pkg/utils/mod.py"]
    );
  });

  test("publishProjectAsNewRepository adjunta createdRepo cuando falla el push inicial", async () => {
    installFakeGithub({
      "POST /user/repos": () => [201, {
        name: "nuevo-repo",
        full_name: "u/nuevo-repo",
        owner: { login: "u" },
        default_branch: "main",
        html_url: "https://github.com/u/nuevo-repo"
      }],
      "GET /repos/u/nuevo-repo/branches/main": () => [404, { message: "Branch not found" }],
      "PUT /repos/u/nuevo-repo/contents/a.js": () => [500, { message: "Transient failure" }]
    });

    await assert.rejects(
      () => publishProjectAsNewRepository(GH_TOK, {
        repoName: "nuevo-repo",
        isPrivate: true,
        entries: [{ path: "a.js", content: "1", isFolder: false }]
      }),
      (err) => err.createdRepo && err.createdRepo.owner === "u" && err.createdRepo.repo === "nuevo-repo"
    );
  });
});

describe("Fase 2 Hardening — githubMerge.js (colisiones archivo/carpeta y blobSha faltante)", () => {
  test("classifyRemotePullChanges detecta colisiones file-over-folder y folder-over-file", () => {
    const res = classifyRemotePullChanges({
      localEntries: [
        { path: "foo/local.js", contentLoaded: true },
        { path: "bar", contentLoaded: true }
      ],
      localPendingChanges: [
        { path: "foo/local.js", status: "added", content: "x" },
        { path: "bar", status: "added", content: "y" }
      ],
      remoteDiffFiles: [
        { path: "foo", status: "added", blobSha: "sha-foo" },
        { path: "bar/remote.js", status: "added", blobSha: "sha-bar-child" }
      ]
    });

    assert.equal(res.safeUpdates.length, 0);
    assert.equal(res.conflicts.length, 2);
    const cFoo = res.conflicts.find((c) => c.path === "foo");
    const cBar = res.conflicts.find((c) => c.path === "bar/remote.js");
    assert.equal(cFoo?.collisionType, "file-over-folder");
    assert.deepEqual(cFoo?.collidingPaths, ["foo/local.js"]);
    assert.equal(cBar?.collisionType, "folder-over-file");
    assert.deepEqual(cBar?.collidingPaths, ["bar"]);
  });

  test("buildRemotePullPlan lanza ERR_MISSING_BLOB_SHA si falta blobSha en safeUpdate o take-remote", async () => {
    await assert.rejects(
      () => buildRemotePullPlan({
        project: { offlineCached: true },
        localEntries: [],
        classification: {
          safeUpdates: [{ path: "orphan.js", status: "modified", blobSha: null }],
          safeDeletions: [],
          conflicts: []
        },
        newCommitSha: "C2",
        fetchBlob: async () => "ok"
      }),
      (err) => err.code === "ERR_MISSING_BLOB_SHA" && err.missingBlobPaths.includes("orphan.js")
    );

    await assert.rejects(
      () => buildRemotePullPlan({
        project: { offlineCached: true },
        localEntries: [],
        classification: {
          safeUpdates: [],
          safeDeletions: [],
          conflicts: [{ path: "c.js", remoteStatus: "modified", localStatus: "modified", blobSha: null, resolution: "take-remote" }]
        },
        newCommitSha: "C2",
        fetchBlob: async () => "ok"
      }),
      (err) => err.code === "ERR_MISSING_BLOB_SHA" && err.missingBlobPaths.includes("c.js")
    );
  });
});

describe("Fase 2 Hardening — githubController.js y githubLocalBackupPanel.js", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAuthSecurityState();
    document.body.children = [];
  });

  function mountGithubDialogDom() {
    const dialog = document.createElement("dialog");
    dialog.id = "github-dialog";
    dialog.open = false;
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; };

    const ids = [
      ["button", "btn-open-github"],
      ["span", "topbar-repo-label"],
      ["button", "btn-close-github"],
      ["input", "gh-token-input"],
      ["button", "btn-gh-connect"],
      ["button", "btn-gh-clear-token"],
      ["span", "gh-user-status"],
      ["p", "gh-auth-msg"],
      ["select", "gh-repo-select"],
      ["input", "gh-manual-repo"],
      ["select", "gh-branch-select"],
      ["button", "btn-gh-open-live"],
      ["button", "btn-gh-clone"],
      ["p", "gh-clone-status"],
      ["section", "gh-sync-section"],
      ["p", "gh-sync-repo-title"],
      ["select", "gh-sync-branch-select"],
      ["button", "btn-gh-new-branch"],
      ["div", "gh-new-branch-box"],
      ["input", "gh-new-branch-input"],
      ["button", "btn-gh-create-branch"],
      ["button", "btn-gh-cancel-branch"],
      ["p", "gh-branch-status"],
      ["button", "btn-gh-pull"],
      ["ul", "gh-changes-list"],
      ["input", "gh-commit-msg"],
      ["button", "btn-gh-push"],
      ["p", "gh-push-status"],
      ["div", "gh-conflict-box"],
      ["p", "gh-conflict-msg"],
      ["ul", "gh-conflict-list"],
      ["button", "btn-gh-conflict-merge"],
      ["button", "btn-gh-conflict-apply"],
      ["button", "btn-gh-conflict-view"],
      ["button", "btn-gh-conflict-force"],
      ["div", "explorer-token-warning"],
      ["span", "explorer-token-warning-text"],
      ["button", "btn-token-reconnect"],
      ["section", "gh-local-backup-section"],
      ["span", "gh-local-project-name"],
      ["button", "btn-gh-backup-gist"],
      ["span", "btn-gh-backup-gist-text"],
      ["button", "btn-gh-publish-repo"],
      ["div", "gh-publish-repo-box"],
      ["input", "gh-publish-name-input"],
      ["select", "gh-publish-visibility-select"],
      ["button", "btn-gh-confirm-publish"],
      ["button", "btn-gh-cancel-publish"],
      ["p", "gh-local-backup-status"],
      ["select", "gh-gist-select"],
      ["button", "btn-gh-restore-gist"],
      ["p", "gh-gist-restore-status"]
    ];
    const map = {};
    for (const [tag, id] of ids) {
      const el = document.createElement(tag);
      el.id = id;
      dialog.appendChild(el);
      map[id] = el;
    }
    document.body.appendChild(dialog);
    return { dialog, map };
  }

  test("conflictApplyBtn re-renderiza conflictList cuando emerge un conflicto nuevo antes de aplicar", async () => {
    saveGithubToken(GH_TOK);
    const project = await hydrateGithubProject({
      owner: "octo",
      repo: "re-render-test",
      branch: "main",
      commitSha: "SHA_BASE",
      files: [
        { path: "a.js", content: "base-a", blobSha: "ba" },
        { path: "b.js", content: "base-b", blobSha: "bb" }
      ]
    });
    await updateFileContent(project.id, "a.js", "local-a");

    let remoteHead = "SHA_REM_1";
    installFakeGithub({
      "GET /repos/octo/re-render-test/branches": () => [200, [{ name: "main" }]],
      "GET /repos/octo/re-render-test/branches/main": () => [200, { commit: { sha: remoteHead, commit: { tree: { sha: "T1" } } } }],
      "GET /repos/octo/re-render-test/compare/SHA_BASE...SHA_REM_1": () => [200, {
        status: "ahead",
        files: [{ filename: "b.js", status: "modified", sha: "bb2" }]
      }],
      "GET /repos/octo/re-render-test/compare/SHA_BASE...SHA_REM_2": () => [200, {
        status: "ahead",
        files: [
          { filename: "b.js", status: "modified", sha: "bb2" },
          { filename: "a.js", status: "modified", sha: "ba2" }
        ]
      }]
    });

    const { map } = mountGithubDialogDom();
    const ctrl = initGithubController({
      getActiveProject: () => project,
      onProjectClonedOrSynced: async () => {}
    });

    try {
      map["gh-commit-msg"].value = "push a.js";
      map["btn-gh-push"].click();
      await waitUntil(() => map["gh-conflict-box"].hidden === false);

      // Paso 1: Traer e integrar (solo b.js en remoto, 0 conflictos)
      map["btn-gh-conflict-merge"].click();
      await waitUntil(() => map["btn-gh-conflict-apply"].hidden === false);
      assert.ok(collectSubtreeText(map["gh-conflict-list"]).includes("Cero archivos en conflicto"));

      // Antes de aplicar, el remoto avanza a SHA_REM_2 modificando a.js (conflicto nuevo!)
      remoteHead = "SHA_REM_2";
      map["btn-gh-conflict-apply"].click();
      await waitUntil(() => /Apareció un nuevo conflicto|La rama remota avanzó/i.test(map["gh-push-status"].textContent));

      assert.ok(
        collectSubtreeText(map["gh-conflict-list"]).includes("a.js"),
        "conflictList debe re-renderizarse mostrando el nuevo conflicto a.js"
      );
      assert.equal((await getProject(project.id))?.github?.commitSha, "SHA_BASE", "No debe avanzar commitSha sin revisión");
    } finally {
      ctrl.destroy();
    }
  });

  test("force-push parcial reconcilia cambios remotos en archivos no seleccionados y preserva offlineCached", async () => {
    saveGithubToken(GH_TOK);
    let project = await hydrateGithubProject({
      owner: "octo",
      repo: "partial-force",
      branch: "main",
      commitSha: "SHA_BASE",
      files: [
        { path: "a.js", content: "a-base", blobSha: "sa0" },
        { path: "b.js", content: "b-base", blobSha: "sb0" },
        { path: "c.js", content: "c-base", blobSha: "sc0" }
      ]
    });
    assert.equal(project.offlineCached, true);

    await updateFileContent(project.id, "a.js", "a-local");
    await updateFileContent(project.id, "b.js", "b-local");

    installFakeGithub({
      "GET /repos/octo/partial-force/branches": () => [200, [{ name: "main" }]],
      "GET /repos/octo/partial-force/branches/main": () => [200, { commit: { sha: "SHA_REM", commit: { tree: { sha: "T_REM" } } } }],
      "POST /repos/octo/partial-force/git/trees": () => [201, { sha: "T_NEW" }],
      "POST /repos/octo/partial-force/git/commits": () => [201, { sha: "SHA_NEW" }],
      "PATCH /repos/octo/partial-force/git/refs/heads/main": () => [200, { object: { sha: "SHA_NEW" } }],
      "GET /repos/octo/partial-force/compare/SHA_BASE...SHA_REM": () => [200, {
        status: "ahead",
        files: [{ filename: "c.js", status: "modified", sha: "sc1" }]
      }],
      "GET /repos/octo/partial-force/git/blobs/sc1": () => [200, { encoding: "base64", content: b64("c-from-remote") }]
    });

    const { map } = mountGithubDialogDom();
    let confirmCalls = 0;
    const ctrl = initGithubController({
      getActiveProject: () => project,
      onRequestConfirm: async () => {
        confirmCalls += 1;
        return true;
      },
      onProjectClonedOrSynced: async (pid) => {
        project = await getProject(pid);
      }
    });

    try {
      // Abrir diálogo para poblar checkboxes de commit parcial
      map["btn-open-github"].click();
      await waitUntil(() => map["gh-changes-list"].children.length >= 3);

      // Desmarcar b.js para hacer force-push parcial solo de a.js
      const itemRows = map["gh-changes-list"].children.filter(
        (li) => !String(li.className || "").includes("gh-change-summary")
      );
      const checks = itemRows.flatMap((li) =>
        collectNodes(li, (n) => n.tagName === "INPUT" && n.type === "checkbox")
      );
      assert.equal(checks.length, 2);
      checks[1].checked = false;
      checks[1].dispatchEvent(new Event("change"));

      map["gh-commit-msg"].value = "force a only";
      map["btn-gh-conflict-force"].disabled = false;
      map["btn-gh-conflict-force"].click();

      await waitUntil(() => /Commit publicado con éxito/i.test(map["gh-push-status"].textContent));
      assert.ok(confirmCalls >= 1, "Debe pedir confirmación antes de publicar sobre HEAD remoto");

      const afterProj = await getProject(project.id);
      assert.equal(afterProj.offlineCached, true, "Debe conservar offlineCached=true");
      assert.equal(afterProj.github.commitSha, "SHA_NEW");

      const entriesAfter = await getProjectEntries(project.id);
      const cEntry = entriesAfter.find((e) => e.path === "c.js");
      assert.equal(cEntry?.content, "c-from-remote", "El archivo c.js remoto debe reconciliarse localmente");

      const pending = await getPendingGithubChanges(project.id);
      assert.deepEqual(pending.map((p) => p.path), ["b.js"], "Solo b.js debe quedar pendiente");
    } finally {
      ctrl.destroy();
    }
  });

  test("syncBranchSelect conserva la rama activa si no aparece en las primeras 100 ramas", async () => {
    saveGithubToken(GH_TOK);
    const project = await hydrateGithubProject({
      owner: "octo",
      repo: "many-branches",
      branch: "feature/branch-105",
      commitSha: "SHA1",
      files: [{ path: "a.js", content: "1", blobSha: "s1" }]
    });

    const first100 = Array.from({ length: 100 }, (_, i) => ({ name: `b-${i}` }));
    installFakeGithub({
      "GET /repos/octo/many-branches/branches": () => [200, first100],
      "GET /user": () => [200, { login: "octo" }],
      "GET /user/repos": () => [200, []]
    });

    const { map } = mountGithubDialogDom();
    const ctrl = initGithubController({
      getActiveProject: () => project,
      onProjectClonedOrSynced: async () => {}
    });

    try {
      map["btn-open-github"].click();
      await waitUntil(() => map["gh-sync-branch-select"].children.length >= 101);
      const opts = Array.from(map["gh-sync-branch-select"].children);
      assert.ok(opts.some((o) => o.value === "feature/branch-105" && o.selected === true));
    } finally {
      ctrl.destroy();
    }
  });

  test("githubLocalBackupPanel vincula el proyecto local si POST /user/repos crea el repo pero falla el push inicial", async () => {
    saveGithubToken(GH_TOK);
    const localProj = await createLocalProject("local-publish-fail");
    await upsertEntry(localProj.id, "index.js", { isFolder: false, content: "console.log(1);" });

    installFakeGithub({
      "POST /user/repos": () => [201, {
        name: "local-publish-fail",
        full_name: "octo/local-publish-fail",
        owner: { login: "octo" },
        default_branch: "main",
        html_url: "https://github.com/octo/local-publish-fail"
      }],
      "GET /repos/octo/local-publish-fail/branches/main": () => [404, { message: "Branch not found" }],
      "PUT /repos/octo/local-publish-fail/contents/index.js": () => [500, { message: "Server hiccup" }]
    });

    const { dialog, map } = mountGithubDialogDom();
    let activeProj = localProj;
    let syncedProjectId = null;

    const panel = initGithubLocalBackupPanel({
      dialog,
      tokenInput: map["gh-token-input"],
      getActiveProject: () => activeProj,
      onProjectClonedOrSynced: async (pid) => {
        syncedProjectId = pid;
        activeProj = await getProject(pid);
      },
      onRefreshSyncPanel: async () => {}
    });

    try {
      map["gh-publish-name-input"].value = "local-publish-fail";
      map["gh-publish-visibility-select"].value = "private";
      map["btn-gh-confirm-publish"].click();

      await waitUntil(() => Boolean(syncedProjectId) && /creó y vinculó/i.test(map["gh-local-backup-status"].textContent));
      assert.equal(activeProj?.kind, "github");
      assert.equal(activeProj?.github?.repo, "local-publish-fail");
      const pending = await getPendingGithubChanges(activeProj.id);
      assert.ok(pending.some((p) => p.path === "index.js"), "index.js debe permanecer pendiente para reintentar Commit y Push");
    } finally {
      panel.destroy();
    }
  });
});
