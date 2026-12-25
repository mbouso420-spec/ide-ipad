import { isValidBase64String, sanitizeRemoteRepoPath } from "../storage/db/dbCore.js";
import { createAbortError } from "../net/networkErrors.js";
import { AuthLockoutError, CONTROL_CHARS_RE } from "../security/credentialGuard.js";
import { isBinaryFile, isImageFile, MAX_GITHUB_IMAGE_BYTES, MAX_IMPORT_FILE_BYTES } from "../storage/fileImport.js";
import { base64ToBytes, hasNullBytes, slugifyName, utf8ToBase64 } from "../utils/encoding.js";
import {
  assertNoSecretLeaks,
  createGithubClient,
  isGithubRateLimitMessage,
  isRemoteRepoEmpty,
  isValidGithubRefParam,
  isValidGithubRepoSegment,
  RemoteAheadError,
  resolveOptionalRawToken,
  saveCachedUserRepositories,
  toSafeGithubHtmlUrl
} from "./service/githubSecurityAndAuth.js";

export {
  clearGithubToken,
  fetchGithubUser,
  getCachedGithubUserLogin,
  getCachedUserRepositories,
  getGithubToken,
  isValidGithubRepoSegment,
  parseGithubTokenMetadata,
  parseRepoFullName,
  RemoteAheadError,
  saveGithubToken,
  scanEntriesForSecrets,
  SecretLeakError,
  toSafeGithubHtmlUrl,
  verifyGithubToken
} from "./service/githubSecurityAndAuth.js";

export {
  fetchGistBackupContent,
  fetchUserGistBackups,
  parseGistIdInput,
  resolveGistIdInput,
  saveProjectToGist
} from "./service/githubGistService.js";

const MAX_TEXT_FILE_BYTES = 350000;
const VALID_COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const MAX_COMMIT_DETAIL_FILES = 100;

export async function fetchUserRepositories(token) {
  const client = await createGithubClient(token);
  const allRepos = [];
  const perPage = 100;
  for (let page = 1; page <= 3; page += 1) {
    const batch = await client.request("GET /user/repos", {
      sort: "updated",
      per_page: perPage,
      page,
      affiliation: "owner,collaborator,organization_member"
    });
    if (!Array.isArray(batch) || batch.length === 0) {
      break;
    }
    allRepos.push(...batch);
    if (batch.length < perPage) {
      break;
    }
  }
  if (allRepos.length > 0) {
    saveCachedUserRepositories(allRepos);
  }
  return allRepos;
}

export async function fetchRepositoryBranches(token, owner, repo) {
  return fetchRepoBranches(token, owner, repo);
}

/**
 * Obtiene la lista de ramas de un repositorio de GitHub (GET /repos/{owner}/{repo}/branches).
 * Admite tanto llamada posicional (token, owner, repo) como objeto { token, owner, repo }.
 */
export async function fetchRepoBranches(paramsOrToken, maybeOwner, maybeRepo) {
  let token, owner, repo;
  if (paramsOrToken && typeof paramsOrToken === "object") {
    token = paramsOrToken.token;
    owner = paramsOrToken.owner;
    repo = paramsOrToken.repo;
  } else {
    token = paramsOrToken;
    owner = maybeOwner;
    repo = maybeRepo;
  }
  const client = await createGithubClient(token, { requireToken: false });
  return client.request("GET /repos/{owner}/{repo}/branches", {
    owner,
    repo,
    per_page: 100
  });
}

/**
 * Crea una nueva rama en GitHub a partir de un commit SHA de origen (POST /repos/{owner}/{repo}/git/refs).
 * @param {{ token: string, owner: string, repo: string, branchName: string, fromSha: string }} params
 * @returns {Promise<{ ref: string, commitSha: string }>}
 */
export async function createRepoBranch({ token, owner, repo, branchName, fromSha }) {
  const cleanBranch = String(branchName || "").replace(/^refs\/heads\//, "").trim();
  if (!cleanBranch) {
    throw new Error("El nombre de la rama no puede estar vacío.");
  }
  if (
    !isValidGithubRefParam(cleanBranch) ||
    cleanBranch.includes("#") ||
    cleanBranch.startsWith("-") ||
    cleanBranch.endsWith(".") ||
    cleanBranch.endsWith(".lock") ||
    cleanBranch.includes("@{")
  ) {
    throw new Error("El nombre de la rama contiene caracteres inválidos.");
  }
  if (!isValidGithubRepoSegment(owner) || !isValidGithubRepoSegment(repo)) {
    throw new Error("Falta especificar un propietario o repositorio de GitHub válido.");
  }
  if (!isValidGithubRefParam(fromSha) || String(fromSha).includes("/")) {
    throw new Error("El repositorio remoto aún no tiene un commit base válido para crear una rama.");
  }
  const client = await createGithubClient(token);
  const res = await client.request("POST /repos/{owner}/{repo}/git/refs", {
    owner,
    repo,
    ref: `refs/heads/${cleanBranch}`,
    sha: fromSha
  });
  return {
    name: cleanBranch,
    ref: res?.ref || `refs/heads/${cleanBranch}`,
    commitSha: res?.object?.sha || fromSha
  };
}

function emptyRepoIndex(branch) {
  return { commitSha: null, isEmptyRepo: true, branch, entries: [] };
}

function isIgnoredRemoteRepoPath(safePath) {
  return safePath.startsWith("node_modules/") || safePath.startsWith(".git/");
}

function getMaxRemoteFileBytes(safePath) {
  if (isImageFile(safePath)) return MAX_GITHUB_IMAGE_BYTES;
  return isBinaryFile(safePath) ? MAX_IMPORT_FILE_BYTES : MAX_TEXT_FILE_BYTES;
}

/**
 * Obtiene únicamente el índice liviano de carpetas y archivos del repositorio (sin descargar contenidos),
 * permitiendo mostrar cualquier repositorio en el Explorador en ~250ms bajo demanda.
 */
export async function fetchRepoTreeIndex({ token, owner, repo, branch }) {
  const client = await createGithubClient(token, { requireToken: false });

  let branchInfo = null;
  try {
    branchInfo = await client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
      owner,
      repo,
      branch
    });
  } catch (err) {
    if (isRemoteRepoEmpty(err, { allowNotFound: true })) {
      // Verificar si el repositorio existe pero aún no tiene commits (vacío)
      const repoInfo = await client.request("GET /repos/{owner}/{repo}", { owner, repo });
      if (!repoInfo) {
        throw err;
      }
      const defaultBranch = repoInfo.default_branch || branch || "main";
      if (isRemoteRepoEmpty(err)) {
        return emptyRepoIndex(defaultBranch);
      }

      // Ante 404 en /branches/{branch}, validar que realmente sea un repo vacío y no una rama inexistente.
      let repoHasCommits = typeof repoInfo.size === "number" && repoInfo.size > 0;
      if (!repoHasCommits && branch && defaultBranch && branch !== defaultBranch) {
        try {
          const defBranchInfo = await client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
            owner,
            repo,
            branch: defaultBranch
          });
          if (defBranchInfo?.commit?.sha) {
            repoHasCommits = true;
          }
        } catch (defErr) {
          if (isRemoteRepoEmpty(defErr)) {
            return emptyRepoIndex(defaultBranch);
          }
          if (defErr?.status && defErr.status !== 404) {
            throw defErr;
          }
        }
      }

      if (!repoHasCommits) {
        try {
          const branchList = await client.request("GET /repos/{owner}/{repo}/branches", {
            owner,
            repo,
            per_page: 1
          });
          if (Array.isArray(branchList)) {
            if (branchList.length > 0) {
              repoHasCommits = true;
            } else {
              return emptyRepoIndex(defaultBranch);
            }
          }
        } catch (listErr) {
          if (isRemoteRepoEmpty(listErr)) {
            return emptyRepoIndex(defaultBranch);
          }
          if (listErr?.status && listErr.status !== 404) {
            throw listErr;
          }
        }
      }

      if (!repoHasCommits && repoInfo.size === 0 && (!branch || branch === defaultBranch)) {
        return emptyRepoIndex(defaultBranch);
      }
      throw err;
    }
    throw err;
  }

  const commitSha = branchInfo?.commit?.sha;
  const treeSha = branchInfo?.commit?.commit?.tree?.sha || commitSha;
  if (!commitSha || !treeSha) {
    return emptyRepoIndex(branch);
  }

  let treeData;
  try {
    treeData = await client.request("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
      owner,
      repo,
      tree_sha: treeSha,
      recursive: "1"
    });
  } catch (err) {
    if (isRemoteRepoEmpty(err)) {
      return emptyRepoIndex(branch);
    }
    throw err;
  }

  const rawTree = Array.isArray(treeData?.tree) ? treeData.tree : [];
  const skipped = { tooLarge: 0, symlinks: 0, submodules: 0, total: 0 };
  const entries = [];
  for (const node of rawTree) {
    if (node?.mode === "160000" || node?.type === "commit") {
      skipped.submodules += 1;
      continue;
    }
    if (node?.mode === "120000") {
      skipped.symlinks += 1;
      continue;
    }
    const safePath = sanitizeRemoteRepoPath(node?.path);
    if (node?.type !== "blob" || !safePath || !node?.sha) continue;
    if (isIgnoredRemoteRepoPath(safePath)) continue;
    if (typeof node.size === "number" && node.size > getMaxRemoteFileBytes(safePath)) {
      skipped.tooLarge += 1;
      continue;
    }
    entries.push({
      path: safePath,
      blobSha: node.sha,
      size: node.size || 0,
      mode: node.mode === "100755" ? "100755" : "100644",
      isBinary: isBinaryFile(safePath)
    });
  }
  skipped.total = skipped.tooLarge + skipped.symlinks + skipped.submodules;

  const isTruncated = Boolean(treeData?.truncated);

  return {
    commitSha,
    isEmptyRepo: false,
    isTruncated,
    skipped,
    branch,
    entries
  };
}

/**
 * Descarga el contenido de un único archivo puntual desde GitHub bajo demanda (~120ms).
 * Devuelve string UTF-8 para archivos de texto, o `{ isBinary: true, base64, content: "" }` para binarios.
 */
export async function fetchSingleRepoBlob({ token, owner, repo, blobSha, path = "", isBinary = false }) {
  const client = await createGithubClient(token, { requireToken: false });
  const blob = await client.request("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", {
    owner,
    repo,
    file_sha: blobSha
  });
  const parsed = parseGithubBlobPayload(blob, { path, isBinary });
  if (parsed.isBinary) {
    return {
      isBinary: true,
      base64: parsed.base64,
      content: ""
    };
  }
  return parsed.content;
}

function isFatalBatchBlobError(err) {
  if (!err) return false;
  return Boolean(
    err.name === "AbortError" ||
      err instanceof AuthLockoutError ||
      err.code === "ERR_AUTH_LOCKOUT" ||
      err.status === 401 ||
      err.credentialRejected
  );
}

function isRetryableBatchBlobError(err) {
  if (!err || isFatalBatchBlobError(err)) return false;
  if (err.status === 400 || err.status === 404 || err.status === 422) return false;
  if (err.isNetworkFailure || err.name === "TimeoutError") return true;
  if (err.status === 408 || err.status === 429 || (err.status >= 500 && err.status < 600)) return true;
  if (err.retryAfterSeconds > 0) return true;
  const lower = String(err.message || "").toLowerCase();
  return err.status === 403 && isGithubRateLimitMessage(lower);
}

/**
 * Descarga en lote una lista de archivos pendientes para dejar el repositorio disponible sin internet.
 */
export async function downloadBatchBlobs({
  token,
  owner,
  repo,
  items,
  onProgress,
  signal = null,
  throwOnFailure = false,
  retryDelayMs = null
}) {
  const client = await createGithubClient(token, { requireToken: false });
  const results = [];
  let completed = 0;
  const total = items.length;
  onProgress?.(0, total);

  const CONCURRENCY = Math.min(6, items.length);
  if (CONCURRENCY === 0) {
    return results;
  }

  const resultSlots = new Array(items.length);
  let nextIdx = 0;
  let fatalError = null;
  const poolAbort = new AbortController();
  let onExternalAbort = null;
  if (signal) {
    if (signal.aborted) {
      throw createAbortError("Descarga cancelada.");
    }
    onExternalAbort = () => {
      if (!poolAbort.signal.aborted) {
        poolAbort.abort(createAbortError("Descarga cancelada."));
      }
    };
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const effectiveSignal = poolAbort.signal;

  const waitRetrySliding = (ms) =>
    new Promise((resolve, reject) => {
      if (effectiveSignal.aborted) {
        reject(createAbortError("Descarga cancelada."));
        return;
      }
      let onAbort = null;
      const timer = setTimeout(() => {
        if (onAbort) {
          effectiveSignal.removeEventListener("abort", onAbort);
        }
        resolve();
      }, ms);
      if (typeof timer?.unref === "function") timer.unref();
      onAbort = () => {
        clearTimeout(timer);
        reject(createAbortError("Descarga cancelada."));
      };
      effectiveSignal.addEventListener("abort", onAbort, { once: true });
    });

  const downloadOneItem = async (item) => {
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (effectiveSignal.aborted) {
        throw createAbortError("Descarga cancelada.");
      }
      try {
        const blob = await client.request("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", {
          owner,
          repo,
          file_sha: item.blobSha,
          signal: effectiveSignal
        });
        const parsed = parseGithubBlobPayload(blob, { path: item.path, isBinary: item.isBinary });
        return {
          path: item.path,
          blobSha: item.blobSha,
          mode: item.mode || null,
          isBinary: parsed.isBinary,
          base64: parsed.base64,
          content: parsed.content
        };
      } catch (err) {
        lastErr = err;
        if (attempt < 2 && isRetryableBatchBlobError(err) && !effectiveSignal.aborted) {
          // No martillar la API si GitHub exige esperar más de 5 segundos (Retry-After alto)
          if (Number(err.retryAfterSeconds) > 5 && typeof retryDelayMs !== "number") {
            throw err;
          }
          const defaultDelay = attempt === 0 ? 250 : 600;
          const waitMs =
            typeof retryDelayMs === "number"
              ? retryDelayMs
              : err.retryAfterSeconds > 0
                ? Math.min(Number(err.retryAfterSeconds) * 1000, 5000)
                : defaultDelay;
          if (waitMs > 0) {
            await waitRetrySliding(waitMs);
          }
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  };

  try {
    const worker = async () => {
      while (!effectiveSignal.aborted) {
        const idx = nextIdx++;
        if (idx >= items.length) break;
        const item = items[idx];
        try {
          const downloaded = await downloadOneItem(item);
          resultSlots[idx] = downloaded;
          completed += 1;
          onProgress?.(completed, total);
        } catch (err) {
          completed += 1;
          onProgress?.(completed, total);
          if (!fatalError && (throwOnFailure || isFatalBatchBlobError(err))) {
            fatalError = err;
            if (!poolAbort.signal.aborted) {
              poolAbort.abort(err);
            }
            return;
          }
        }
      }
    };

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  } finally {
    if (signal && onExternalAbort) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }

  if (signal?.aborted) {
    throw createAbortError("Descarga cancelada.");
  }
  if (fatalError) {
    throw fatalError;
  }
  for (let i = 0; i < resultSlots.length; i += 1) {
    if (resultSlots[i]) {
      results.push(resultSlots[i]);
    }
  }
  return results;
}

/**
 * Descarga completa de un repositorio y rama hacia memoria para hidratar IndexedDB (modo offline completo).
 */
export async function downloadRepoFiles({ token, owner, repo, branch, onProgress, signal = null }) {
  const index = await fetchRepoTreeIndex({ token, owner, repo, branch });
  if (index.isEmptyRepo || index.entries.length === 0) {
    onProgress?.(0, 0);
    return {
      commitSha: index.commitSha,
      branch: index.branch || branch,
      isTruncated: Boolean(index.isTruncated),
      skipped: index.skipped || { tooLarge: 0, symlinks: 0, submodules: 0, total: 0 },
      files: []
    };
  }

  const files = await downloadBatchBlobs({
    token,
    owner,
    repo,
    items: index.entries,
    onProgress,
    signal,
    throwOnFailure: true
  });

  return {
    commitSha: index.commitSha,
    branch: index.branch || branch,
    isTruncated: Boolean(index.isTruncated),
    skipped: index.skipped || { tooLarge: 0, symlinks: 0, submodules: 0, total: 0 },
    files
  };
}

/**
 * Obtiene el commit SHA HEAD actual de una rama remota de GitHub.
 * @param {{ token?: string, owner: string, repo: string, branch: string }} params
 * @returns {Promise<string | null>}
 */
export async function fetchBranchHeadSha({ token = "", owner, repo, branch }) {
  const client = await createGithubClient(token, { requireToken: false });
  const branchInfo = await client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
    owner,
    repo,
    branch
  });
  return branchInfo?.commit?.sha || null;
}

/**
 * Lista los archivos que cambiaron en GitHub entre dos commits (compare API).
 * Filtra symlinks (120000), rutas reservadas y archivos que exceden el límite de tamaño
 * de forma consistente con `fetchRepoTreeIndex`.
 * @returns {Promise<Array<{ path: string, status: string, blobSha: string | null }>>}
 */
export async function compareRemoteCommits({ token, owner, repo, base, head }) {
  if (!isValidGithubRepoSegment(owner) || !isValidGithubRepoSegment(repo)) {
    throw new Error("Identificador de propietario o repositorio de GitHub inválido.");
  }
  const cleanBase = typeof base === "string" ? base.trim() : "";
  const cleanHead = typeof head === "string" ? head.trim() : "";
  if (
    !isValidGithubRefParam(cleanBase) ||
    !isValidGithubRefParam(cleanHead) ||
    cleanBase.includes("/") ||
    cleanHead.includes("/")
  ) {
    throw new Error("Referencias base o head de comparación de GitHub inválidas.");
  }
  const client = await createGithubClient(token);
  const data = await client.request("GET /repos/{owner}/{repo}/compare/{basehead}", {
    owner,
    repo,
    basehead: `${cleanBase}...${cleanHead}`
  });
  const files = Array.isArray(data?.files) ? data.files : [];
  const skipped = { tooLarge: 0, symlinks: 0, submodules: 0, total: 0 };
  const result = [];
  for (const f of files) {
    if (f?.mode === "160000") {
      skipped.submodules += 1;
      continue;
    }
    if (f?.mode === "120000") {
      skipped.symlinks += 1;
      continue;
    }
    const safePath = sanitizeRemoteRepoPath(f?.filename);
    if (!safePath || isIgnoredRemoteRepoPath(safePath)) continue;
    if (f?.status !== "removed" && typeof f?.size === "number" && f.size > getMaxRemoteFileBytes(safePath)) {
      skipped.tooLarge += 1;
      continue;
    }
    const safePrevRaw = f?.previous_filename ? sanitizeRemoteRepoPath(f.previous_filename) || null : null;
    const safePrev = safePrevRaw && !isIgnoredRemoteRepoPath(safePrevRaw) ? safePrevRaw : null;
    result.push({
      path: safePath,
      previousPath: safePrev,
      status: f.status,
      blobSha: f.status === "removed" ? null : f.sha || null
    });
  }
  skipped.total = skipped.tooLarge + skipped.symlinks + skipped.submodules;
  Object.defineProperty(result, "compareMeta", {
    value: {
      status: typeof data?.status === "string" ? data.status : null,
      truncated: files.length >= 300,
      skipped
    },
    enumerable: false
  });
  return result;
}

/**
 * Crea un único Commit + Push atómico en GitHub (soporta incluso repositorios recién creados sin commits previos).
 * Si se indica expectedBaseSha y la rama remota avanzó, lanza RemoteAheadError salvo que force sea true.
 */
export async function pushAtomicCommit({
  token,
  owner,
  repo,
  branch,
  message,
  changes,
  expectedBaseSha = null,
  force = false,
  allowSecrets = false
}) {
  if (!changes.length) {
    throw new Error("No hay archivos modificados para enviar en el commit.");
  }
  if (!allowSecrets) {
    assertNoSecretLeaks(changes, [token]);
  }

  const client = await createGithubClient(token);
  const cleanMsg = message.trim() || "Actualización desde Studio IDE";

  let latestCommitSha = null;
  let baseTreeSha = null;
  let remainingChanges = [...changes];
  let initializedFilePath = null;
  let initializedCommitSha = null;

  try {
    const branchData = await client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
      owner,
      repo,
      branch
    });
    latestCommitSha = branchData?.commit?.sha || null;
    baseTreeSha = branchData?.commit?.commit?.tree?.sha || null;
  } catch (err) {
    if (isRemoteRepoEmpty(err, { allowNotFound: true })) {
      if (expectedBaseSha && !force) {
        throw new Error(
          `La rama ${branch} ya no existe en GitHub o fue reiniciada. Tocá Actualizar remoto antes de subir.`
        );
      }
      // Repositorio vacío: inicializar rama con el primer archivo nuevo vía Contents API
      const firstAddedIdx = remainingChanges.findIndex((c) => c.status !== "deleted");
      if (firstAddedIdx === -1) {
        throw new Error("El repositorio remoto está vacío; creá al menos un archivo para inicializarlo.");
      }
      const firstFile = remainingChanges[firstAddedIdx];
      const isBin = firstFile.isBinary || firstFile.encoding === "base64" || Boolean(firstFile.base64);
      if (firstFile.isBinary && firstFile.base64 == null) {
        throw new Error(`No se puede subir el archivo binario "${firstFile.path}" porque su contenido Base64 no está cargado.`);
      }
      const contentPayload = isBin
        ? (firstFile.base64 ?? firstFile.content)
        : utf8ToBase64(firstFile.content);
      const initRes = await client.request("PUT /repos/{owner}/{repo}/contents/{path}", {
        owner,
        repo,
        path: firstFile.path,
        message: cleanMsg,
        content: contentPayload,
        branch
      });
      latestCommitSha = initRes?.commit?.sha || null;
      baseTreeSha = initRes?.commit?.tree?.sha || null;
      initializedFilePath = firstFile.path;
      initializedCommitSha = latestCommitSha;
      remainingChanges.splice(firstAddedIdx, 1);

      if (remainingChanges.length === 0 && latestCommitSha) {
        return { commitSha: latestCommitSha, previousRemoteSha: null };
      }

      if (!latestCommitSha || !baseTreeSha) {
        const branchDataAfter = await client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
          owner,
          repo,
          branch
        });
        latestCommitSha = branchDataAfter?.commit?.sha || latestCommitSha;
        baseTreeSha = branchDataAfter?.commit?.commit?.tree?.sha || null;
        if (latestCommitSha) {
          initializedCommitSha = latestCommitSha;
        }
      }
      if (remainingChanges.length === 0 && latestCommitSha) {
        return { commitSha: latestCommitSha, previousRemoteSha: null };
      }
    } else {
      throw err;
    }
  }

  if (!latestCommitSha || !baseTreeSha) {
    throw new Error("No se pudo leer el último commit de la rama remota.");
  }

  if (!force && expectedBaseSha && latestCommitSha !== expectedBaseSha) {
    throw new RemoteAheadError(latestCommitSha, expectedBaseSha);
  }

  const BLOB_UPLOAD_CONCURRENCY = 4;
  const treeItems = new Array(remainingChanges.length);
  let nextIdx = 0;
  const uploadPoolAbort = new AbortController();

  try {
    async function uploadWorker() {
      while (nextIdx < remainingChanges.length && !uploadPoolAbort.signal.aborted) {
        const idx = nextIdx++;
        const change = remainingChanges[idx];
        if (change.status === "deleted") {
          treeItems[idx] = {
            path: change.path,
            mode: "100644",
            type: "blob",
            sha: null
          };
          continue;
        }
        const mode = change.mode === "100755" ? "100755" : "100644";
        if (change.isBinary || change.encoding === "base64" || (change.base64 && typeof change.base64 === "string")) {
          if (change.isBinary && change.base64 == null) {
            const missingB64Err = new Error(
              `No se puede subir el archivo binario "${change.path}" porque su contenido Base64 no está cargado.`
            );
            if (!uploadPoolAbort.signal.aborted) {
              uploadPoolAbort.abort(missingB64Err);
            }
            throw missingB64Err;
          }
          const b64 = change.base64 != null
            ? change.base64
            : (typeof change.content === "string" ? change.content : "");
          let blobSha;
          try {
            blobSha = await createGitBlob({
              token,
              owner,
              repo,
              content: b64,
              encoding: "base64",
              signal: uploadPoolAbort.signal,
              client
            });
          } catch (uploadErr) {
            if (!uploadPoolAbort.signal.aborted) {
              uploadPoolAbort.abort(uploadErr);
            }
            throw uploadErr;
          }
          if (typeof blobSha !== "string" || !blobSha.trim()) {
            const invalidShaErr = new Error(`GitHub no devolvió un SHA de blob válido para "${change.path}".`);
            if (!uploadPoolAbort.signal.aborted) {
              uploadPoolAbort.abort(invalidShaErr);
            }
            throw invalidShaErr;
          }
          treeItems[idx] = {
            path: change.path,
            mode,
            type: "blob",
            sha: blobSha
          };
        } else {
          treeItems[idx] = {
            path: change.path,
            // Conserva el bit de ejecución (100755) de scripts existentes; el resto se publica como archivo normal.
            mode,
            type: "blob",
            content: typeof change.content === "string" ? change.content : ""
          };
        }
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(BLOB_UPLOAD_CONCURRENCY, remainingChanges.length) }, () => uploadWorker())
    );

    const createdTree = await client.request("POST /repos/{owner}/{repo}/git/trees", {
      owner,
      repo,
      base_tree: baseTreeSha,
      tree: treeItems
    });
    if (!createdTree?.sha) {
      throw new Error("GitHub no devolvió un SHA de árbol válido al crear el commit.");
    }

    const createdCommit = await client.request("POST /repos/{owner}/{repo}/git/commits", {
      owner,
      repo,
      message: cleanMsg,
      tree: createdTree.sha,
      parents: [latestCommitSha]
    });
    if (!createdCommit?.sha) {
      throw new Error("GitHub no devolvió un SHA de commit válido.");
    }

    try {
      await client.request("PATCH /repos/{owner}/{repo}/git/refs/{ref}", {
        owner,
        repo,
        ref: `heads/${branch}`,
        sha: createdCommit.sha
      });
    } catch (patchErr) {
      const patchStatus = Number(patchErr?.status) || 0;
      const patchMsg = String(patchErr?.message || "").toLowerCase();
      if (patchStatus === 422 && (patchMsg.includes("fast forward") || patchMsg.includes("fast-forward"))) {
        throw new RemoteAheadError(latestCommitSha, expectedBaseSha || latestCommitSha);
      }
      throw patchErr;
    }

    return {
      commitSha: createdCommit.sha,
      previousRemoteSha: latestCommitSha
    };
  } catch (phase2Err) {
    // Si falló la fase 2 después de inicializar un repo vacío en fase 1, propagar qué archivo ya se publicó
    // para evitar reintentar el push completo sobre un estado divergente.
    if (initializedCommitSha && initializedFilePath && phase2Err && typeof phase2Err === "object") {
      phase2Err.partialCommitSha = initializedCommitSha;
      phase2Err.initializedFilePath = initializedFilePath;
      const baseMsg = phase2Err.message || "Error al completar el commit atómico.";
      phase2Err.message = `El repositorio se inicializó con "${initializedFilePath}" (${initializedCommitSha.slice(0, 7)}), pero falló el resto de archivos: ${baseMsg}`;
    }
    throw phase2Err;
  }
}

function parseGithubBlobPayload(blob, { path = "", isBinary = false } = {}) {
  if (!blob || typeof blob !== "object" || (blob.content === undefined && blob.encoding === undefined)) {
    throw new Error("GitHub devolvió un blob inválido o vacío sin contenido ni codificación.");
  }
  const markedBinary = Boolean(isBinary) || (Boolean(path) && isBinaryFile(path));

  if (blob?.encoding !== "base64") {
    if (typeof blob.content !== "string") {
      throw new Error("GitHub devolvió un blob de texto sin campo content válido.");
    }
    const raw = blob.content;
    if (markedBinary) {
      return {
        isBinary: true,
        base64: utf8ToBase64(raw),
        content: ""
      };
    }
    return {
      isBinary: false,
      base64: null,
      content: raw
    };
  }

  const cleanBase64 = String(blob.content || "").replace(/\s+/g, "");
  if (markedBinary) {
    if (cleanBase64 && !isValidBase64String(cleanBase64)) {
      throw new Error("La cadena Base64 está corrupta o tiene un formato inválido.");
    }
    return {
      isBinary: true,
      base64: cleanBase64,
      content: ""
    };
  }
  // Modo estricto: propaga error explícito ante Base64 corrupto en lugar de degradar a "".
  const bytes = base64ToBytes(cleanBase64, { strict: true });
  if (hasNullBytes(bytes)) {
    return {
      isBinary: true,
      base64: cleanBase64,
      content: ""
    };
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return {
      isBinary: false,
      base64: null,
      content: text
    };
  } catch {
    return {
      isBinary: true,
      base64: cleanBase64,
      content: ""
    };
  }
}

/**
 * Publica un proyecto local como un repositorio privado o público nuevo en GitHub.
 * @param {string} token
 * @param {{ repoName: string, isPrivate?: boolean, entries?: Array<any> }} options
 */
export async function publishProjectAsNewRepository(
  token,
  { repoName, isPrivate = true, entries = [], allowSecrets = false }
) {
  if (!token) throw new Error("Conectá tu token de GitHub.");
  const fileEntries = entries.filter((e) => !e.isFolder && !e.deleted && e.path);
  if (!allowSecrets && fileEntries.length > 0) {
    assertNoSecretLeaks(fileEntries, [token]);
  }
  const client = await createGithubClient(token);
  const cleanName = slugifyName(repoName, { allowDots: true, collapse: false, fallback: "" });
  if (!cleanName || !isValidGithubRepoSegment(cleanName)) throw new Error("Nombre de repositorio inválido.");

  const createdRepo = await client.request("POST /user/repos", {
    name: cleanName,
    description: "Proyecto creado y sincronizado desde Studio IDE para iPad",
    private: Boolean(isPrivate),
    auto_init: false
  });

  const owner = createdRepo.owner?.login;
  const repo = createdRepo.name;
  const branch = createdRepo.default_branch || "main";

  let commitSha = null;
  if (fileEntries.length > 0) {
    try {
      const pushRes = await pushAtomicCommit({
        token,
        owner,
        repo,
        branch,
        message: "Initial commit from Studio IDE",
        allowSecrets,
        changes: fileEntries.map((f) => ({
          path: f.path,
          content: typeof f.content === "string" ? f.content : "",
          isBinary: Boolean(f.isBinary),
          base64: f.base64 || null,
          mode: f.mode || null,
          status: "added"
        }))
      });
      commitSha = pushRes?.commitSha || null;
    } catch (pushErr) {
      if (pushErr && typeof pushErr === "object") {
        pushErr.createdRepo = {
          owner,
          repo,
          branch,
          fullName: createdRepo.full_name,
          url: createdRepo.html_url
        };
      }
      throw pushErr;
    }
  }

  return {
    owner,
    repo,
    branch,
    commitSha,
    fullName: createdRepo.full_name,
    url: createdRepo.html_url
  };
}

/**
 * Crea un blob Git en el repositorio remoto usando GitHub REST API.
 * @param {{ token: string, owner: string, repo: string, content: string, encoding?: "utf-8" | "base64", signal?: AbortSignal | null, client?: { request: Function } | null }} options
 */
export async function createGitBlob({ token, owner, repo, content, encoding = "utf-8", signal = null, client = null }) {
  const ghClient = client || (await createGithubClient(token));
  const payload = {
    owner,
    repo,
    content,
    encoding
  };
  if (signal) {
    payload.signal = signal;
  }
  const res = await ghClient.request("POST /repos/{owner}/{repo}/git/blobs", payload);
  return res?.sha || res?.data?.sha || "";
}

function clampCommitsPerPage(perPage) {
  if (perPage === undefined || perPage === null || perPage === "") return 15;
  const num = Number(perPage);
  if (!Number.isFinite(num)) return 15;
  return Math.max(1, Math.min(50, Math.trunc(num)));
}

function toNonNegativeInt(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.trunc(num)) : fallback;
}

function mapGithubCommitSummary(rawCommit, fallbackSha = "") {
  const sha =
    typeof rawCommit?.sha === "string" && rawCommit.sha.trim()
      ? rawCommit.sha.trim()
      : fallbackSha;
  const fullMessage = typeof rawCommit?.commit?.message === "string" ? rawCommit.commit.message : "";
  const message = fullMessage.split(/\r?\n/)[0].trim();
  const author = String(
    rawCommit?.commit?.author?.name ||
      rawCommit?.author?.login ||
      rawCommit?.commit?.committer?.name ||
      ""
  ).trim();
  const date =
    typeof rawCommit?.commit?.author?.date === "string"
      ? rawCommit.commit.author.date
      : typeof rawCommit?.commit?.committer?.date === "string"
        ? rawCommit.commit.committer.date
        : "";
  const htmlUrl = toSafeGithubHtmlUrl(rawCommit?.html_url);
  return {
    sha,
    shortSha: sha.slice(0, 7),
    message,
    fullMessage,
    author,
    date,
    htmlUrl
  };
}

/**
 * Obtiene los commits recientes de un repositorio de GitHub (GET /repos/{owner}/{repo}/commits).
 * @param {{ token?: string, owner: string, repo: string, branch?: string, perPage?: number, signal?: AbortSignal | null }} options
 */
export async function fetchRepoCommits({ token = "", owner, repo, branch = "", perPage = 15, signal = null } = {}) {
  if (!isValidGithubRepoSegment(owner) || !isValidGithubRepoSegment(repo)) {
    throw new Error("Identificador de propietario o repositorio de GitHub inválido.");
  }
  const safePerPage = clampCommitsPerPage(perPage);
  const effectiveToken = resolveOptionalRawToken(token);
  const cleanBranch = typeof branch === "string" ? branch.trim() : "";

  const client = await createGithubClient(effectiveToken, { requireToken: false });
  const params = {
    owner,
    repo,
    per_page: safePerPage
  };
  if (cleanBranch) {
    params.sha = cleanBranch;
  }
  if (signal) {
    params.signal = signal;
  }

  const data = await client.request("GET /repos/{owner}/{repo}/commits", params);
  if (!Array.isArray(data)) {
    return [];
  }
  return data
    .filter((item) => item && typeof item === "object")
    .map((item) => mapGithubCommitSummary(item));
}

/**
 * Obtiene el detalle de un commit específico de GitHub (GET /repos/{owner}/{repo}/commits/{sha}).
 * @param {{ token?: string, owner: string, repo: string, sha: string, signal?: AbortSignal | null }} options
 */
export async function fetchCommitDetail({ token = "", owner, repo, sha, signal = null } = {}) {
  if (!isValidGithubRepoSegment(owner) || !isValidGithubRepoSegment(repo)) {
    throw new Error("Identificador de propietario o repositorio de GitHub inválido.");
  }
  if (typeof sha !== "string" || !VALID_COMMIT_SHA_RE.test(sha)) {
    throw new Error("SHA de commit de GitHub inválido.");
  }

  const effectiveToken = resolveOptionalRawToken(token);
  const client = await createGithubClient(effectiveToken, { requireToken: false });
  const params = { owner, repo, sha };
  if (signal) {
    params.signal = signal;
  }

  const data = await client.request("GET /repos/{owner}/{repo}/commits/{sha}", params);
  const summary = mapGithubCommitSummary(data, sha);
  const rawStats = data?.stats && typeof data.stats === "object" ? data.stats : {};
  const additions = toNonNegativeInt(rawStats.additions);
  const deletions = toNonNegativeInt(rawStats.deletions);
  const total = toNonNegativeInt(rawStats.total, additions + deletions);

  const rawFiles = Array.isArray(data?.files) ? data.files.slice(0, MAX_COMMIT_DETAIL_FILES) : [];
  const files = rawFiles
    .filter((file) => file && typeof file === "object")
    .map((file) => ({
      filename: typeof file.filename === "string" ? file.filename : "",
      status: typeof file.status === "string" ? file.status : "modified",
      additions: toNonNegativeInt(file.additions),
      deletions: toNonNegativeInt(file.deletions)
    }));

  return {
    ...summary,
    stats: { additions, deletions, total },
    files
  };
}

/**
 * Descarga el contenido de un archivo de GitHub en un commit o referencia específica
 * (`GET /repos/{owner}/{repo}/contents/{path}?ref={ref}`), con respaldo a la Blob API para archivos >1 MB.
 *
 * @param {{ token?: string, owner: string, repo: string, path: string, ref: string, signal?: AbortSignal | null }} options
 * @returns {Promise<{ path: string, ref: string, sha: string, size: number, isBinary: boolean, content: string, base64: string | null }>}
 */
export async function fetchFileContentAtRef({ token = "", owner, repo, path, ref, signal = null } = {}) {
  if (!isValidGithubRepoSegment(owner) || !isValidGithubRepoSegment(repo)) {
    throw new Error("Identificador de propietario o repositorio de GitHub inválido.");
  }

  const rawPath = typeof path === "string" ? path.trim() : "";
  if (
    !rawPath ||
    CONTROL_CHARS_RE.test(rawPath) ||
    /[?\\]/.test(rawPath) ||
    rawPath.split("/").some((seg) => !seg || seg === "." || seg === "..")
  ) {
    throw new Error("Ruta de archivo de GitHub inválida.");
  }
  const safePath = sanitizeRemoteRepoPath(rawPath);
  if (!safePath) {
    throw new Error("Ruta de archivo de GitHub inválida.");
  }

  if (!isValidGithubRefParam(ref)) {
    throw new Error("Referencia o SHA de GitHub inválido.");
  }
  const cleanRef = ref.trim();

  const effectiveToken = resolveOptionalRawToken(token);
  const client = await createGithubClient(effectiveToken, { requireToken: false });

  const params = {
    owner,
    repo,
    path: safePath,
    ref: cleanRef
  };
  if (signal) {
    params.signal = signal;
  }

  const data = await client.request("GET /repos/{owner}/{repo}/contents/{path}", params);
  if (!data || Array.isArray(data) || (data.type && data.type !== "file")) {
    throw new Error("La ruta indicada no corresponde a un archivo en ese commit.");
  }

  const fileSize = typeof data.size === "number" ? data.size : 0;
  if (fileSize > getMaxRemoteFileBytes(safePath)) {
    throw new Error("El archivo supera el límite máximo permitido para abrir en el editor.");
  }

  let payload = data;
  const needsBlobFallback =
    (!data.content || data.encoding === "none") &&
    typeof data.sha === "string" &&
    VALID_COMMIT_SHA_RE.test(data.sha) &&
    (typeof data.size !== "number" || data.size > 0);

  if (needsBlobFallback) {
    const blobParams = {
      owner,
      repo,
      file_sha: data.sha
    };
    if (signal) {
      blobParams.signal = signal;
    }
    payload = await client.request("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", blobParams);
  }

  const parsed = parseGithubBlobPayload(payload, {
    path: safePath,
    isBinary: isBinaryFile(safePath)
  });

  return {
    path: safePath,
    ref: cleanRef,
    sha: typeof data.sha === "string" ? data.sha : "",
    size: fileSize,
    isBinary: Boolean(parsed.isBinary),
    content: parsed.isBinary ? "" : parsed.content,
    base64: parsed.isBinary ? parsed.base64 || "" : null
  };
}
