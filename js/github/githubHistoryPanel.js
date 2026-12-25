import { icon } from "../ui/icons.js";
import { isAbortError } from "../net/networkErrors.js";
import { formatSafeErrorMessage } from "../security/credentialGuard.js";
import { setGithubStatus as setStatus } from "./githubLocalBackupPanel.js";
import { toSafeGithubHtmlUrl } from "./githubService.js";

const FILE_STATUS_BADGES = {
  added: { letter: "A", cls: "is-added", label: "Agregado" },
  modified: { letter: "M", cls: "is-modified", label: "Modificado" },
  removed: { letter: "D", cls: "is-deleted", label: "Eliminado" },
  deleted: { letter: "D", cls: "is-deleted", label: "Eliminado" },
  renamed: { letter: "R", cls: "is-renamed", label: "Renombrado" }
};

/**
 * Formatea una fecha ISO en la zona horaria local del dispositivo (sin zona horaria fija).
 * @param {string} iso
 * @returns {string}
 */
export function formatCommitLocalDate(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return date.toLocaleString("es", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });
  } catch {
    return date.toLocaleString();
  }
}

/**
 * Valida que una URL de commit apunte de forma segura a GitHub.
 * @param {*} url
 * @returns {string}
 */
export function getSafeGithubCommitUrl(url) {
  return toSafeGithubHtmlUrl(url);
}

function getRepoKey(project) {
  if (!project || project.kind !== "github" || !project.github) return "";
  const { owner, repo, branch } = project.github;
  if (!owner || !repo) return "";
  return `${owner}/${repo}@${branch || ""}`;
}

function getFileStatusMeta(status) {
  const key = String(status || "modified").toLowerCase();
  return Object.hasOwn(FILE_STATUS_BADGES, key) ? FILE_STATUS_BADGES[key] : FILE_STATUS_BADGES.modified;
}

function setRefreshButtonLabel(btn, text) {
  if (!btn) return;
  const spans = btn.querySelectorAll?.("span");
  const labelSpan = spans && spans.length > 0 ? spans[spans.length - 1] : null;
  if (labelSpan && labelSpan !== btn) {
    labelSpan.textContent = text;
  } else {
    btn.textContent = text;
  }
}

/**
 * Panel bajo demanda de historial de commits recientes y detalle de archivos por commit.
 */
export function initGithubHistoryPanel({
  getActiveProject,
  getGithubToken,
  fetchRepoCommits,
  fetchCommitDetail,
  onDiffCommitFile,
  onRestoreCommitFile,
  sectionEl,
  listEl,
  statusEl,
  refreshBtn,
  listenOpts
}) {
  let destroyed = false;
  let hasLoaded = false;
  let loadedRepoKey = "";
  let listSeq = 0;
  let listController = null;
  const detailCache = new Map();
  const detailControllers = new Map();
  const internalController = !listenOpts && typeof AbortController === "function" ? new AbortController() : null;
  const effectiveListenOpts = listenOpts || (internalController ? { signal: internalController.signal } : undefined);

  function abortDetailRequests() {
    for (const ctrl of detailControllers.values()) {
      ctrl?.abort();
    }
    detailControllers.clear();
  }

  function abortAllRequests() {
    listController?.abort();
    listController = null;
    abortDetailRequests();
  }

  function renderCommitDetailContent(detailBox, commit, detail) {
    detailBox.innerHTML = "";

    const stats = detail?.stats || {};
    const additions = Number.isFinite(Number(stats.additions)) ? Number(stats.additions) : 0;
    const deletions = Number.isFinite(Number(stats.deletions)) ? Number(stats.deletions) : 0;

    const headerRow = document.createElement("div");
    headerRow.className = "gh-history-detail-head";

    const statsWrap = document.createElement("span");
    statsWrap.className = "gh-history-stats code-font";

    const addSpan = document.createElement("span");
    addSpan.className = "diff-stat-add";
    addSpan.textContent = `+${additions}`;

    const delSpan = document.createElement("span");
    delSpan.className = "diff-stat-del";
    delSpan.textContent = `-${deletions}`;

    statsWrap.append(addSpan, delSpan);
    headerRow.appendChild(statsWrap);

    const safeUrl = getSafeGithubCommitUrl(detail?.htmlUrl || commit?.htmlUrl);
    if (safeUrl) {
      const link = document.createElement("a");
      link.className = "gh-history-link";
      link.href = safeUrl;
      link.setAttribute("href", safeUrl);
      link.target = "_blank";
      link.setAttribute("target", "_blank");
      link.rel = "noopener noreferrer";
      link.setAttribute("rel", "noopener noreferrer");
      link.textContent = "Ver en GitHub ↗";
      headerRow.appendChild(link);
    }

    detailBox.appendChild(headerRow);

    const files = Array.isArray(detail?.files) ? detail.files : [];
    if (files.length === 0) {
      const emptyNote = document.createElement("p");
      emptyNote.className = "gh-history-detail-empty";
      emptyNote.textContent = "Sin archivos modificados en este commit.";
      detailBox.appendChild(emptyNote);
      return;
    }

    const filesList = document.createElement("ul");
    filesList.className = "gh-history-files";

    for (const file of files) {
      const li = document.createElement("li");
      li.className = "gh-history-file-row";

      const meta = getFileStatusMeta(file?.status);
      const badge = document.createElement("span");
      badge.className = `gh-history-file-badge code-font ${meta.cls}`;
      badge.textContent = meta.letter;
      badge.title = meta.label;
      badge.setAttribute("aria-label", meta.label);

      const fileNameEl = document.createElement("span");
      fileNameEl.className = "gh-history-file-name code-font";
      fileNameEl.textContent = String(file?.filename || "");

      const fileStatsEl = document.createElement("span");
      fileStatsEl.className = "gh-history-file-stats code-font";
      const fAdd = Number.isFinite(Number(file?.additions)) ? Number(file.additions) : 0;
      const fDel = Number.isFinite(Number(file?.deletions)) ? Number(file.deletions) : 0;

      const fAddSpan = document.createElement("span");
      fAddSpan.className = "diff-stat-add";
      fAddSpan.textContent = `+${fAdd}`;

      const fDelSpan = document.createElement("span");
      fDelSpan.className = "diff-stat-del";
      fDelSpan.textContent = `-${fDel}`;

      fileStatsEl.append(fAddSpan, fDelSpan);
      li.append(badge, fileNameEl, fileStatsEl);

      const statusKey = String(file?.status || "modified").toLowerCase();
      const isRemoved = statusKey === "removed" || statusKey === "deleted";
      const fileNameStr = String(file?.filename || "");
      const canDiff = Boolean(fileNameStr) && typeof onDiffCommitFile === "function";
      const canRestore = Boolean(fileNameStr) && typeof onRestoreCommitFile === "function";

      if (canDiff || canRestore) {
        const actionsWrap = document.createElement("div");
        actionsWrap.className = "gh-history-file-actions";

        if (canDiff) {
          const diffBtn = document.createElement("button");
          diffBtn.type = "button";
          diffBtn.className = "btn btn-ghost btn-sm gh-history-file-btn gh-history-diff-btn";
          diffBtn.setAttribute("data-history-action", "diff");
          diffBtn.setAttribute("aria-label", `Comparar ${fileNameStr} con la versión local`);
          diffBtn.title = "Comparar contra archivo local";
          diffBtn.innerHTML = `${icon("gitCompare")}<span>Diff</span>`;
          diffBtn.addEventListener("click", async () => {
            if (destroyed || diffBtn.disabled) return;
            diffBtn.disabled = true;
            diffBtn.setAttribute("aria-busy", "true");
            try {
              await onDiffCommitFile({ commit, file });
            } catch (err) {
              if (!destroyed && statusEl) {
                setStatus(
                  statusEl,
                  formatSafeErrorMessage(err, [getGithubToken?.() || ""], "No se pudo comparar el archivo del commit."),
                  "error"
                );
              }
            } finally {
              if (!destroyed) {
                diffBtn.disabled = false;
                diffBtn.removeAttribute("aria-busy");
              }
            }
          });
          actionsWrap.appendChild(diffBtn);
        }

        if (canRestore) {
          const restoreBtn = document.createElement("button");
          restoreBtn.type = "button";
          restoreBtn.className = "btn btn-ghost btn-sm gh-history-file-btn gh-history-restore-btn";
          restoreBtn.setAttribute("data-history-action", "restore");
          restoreBtn.setAttribute("aria-label", isRemoved ? `Restaurar ${fileNameStr} desde el commit anterior` : `Restaurar ${fileNameStr} desde este commit`);
          restoreBtn.title = isRemoved ? "Restaurar el archivo eliminado (versión previa al borrado)" : "Restaurar esta versión en el workspace local";
          restoreBtn.innerHTML = `${icon("undo")}<span>Restaurar</span>`;
          restoreBtn.addEventListener("click", async () => {
            if (destroyed || restoreBtn.disabled) return;
            restoreBtn.disabled = true;
            restoreBtn.setAttribute("aria-busy", "true");
            try {
              await onRestoreCommitFile({ commit, file });
            } catch (err) {
              if (!destroyed && statusEl) {
                setStatus(
                  statusEl,
                  formatSafeErrorMessage(err, [getGithubToken?.() || ""], "No se pudo restaurar el archivo del commit."),
                  "error"
                );
              }
            } finally {
              if (!destroyed) {
                restoreBtn.disabled = false;
                restoreBtn.removeAttribute("aria-busy");
              }
            }
          });
          actionsWrap.appendChild(restoreBtn);
        }

        li.appendChild(actionsWrap);
      }

      filesList.appendChild(li);
    }

    detailBox.appendChild(filesList);
  }

  async function toggleCommitDetail(commit, toggleBtn, detailBox, expectedSeq) {
    if (destroyed || expectedSeq !== listSeq) return;
    const isExpanded = toggleBtn.getAttribute("aria-expanded") === "true";
    if (isExpanded) {
      toggleBtn.setAttribute("aria-expanded", "false");
      toggleBtn.textContent = "Ver archivos";
      detailBox.hidden = true;
      return;
    }

    toggleBtn.setAttribute("aria-expanded", "true");
    toggleBtn.textContent = "Ocultar archivos";
    detailBox.hidden = false;

    const sha = String(commit?.sha || "");
    if (!sha) return;

    if (detailCache.has(sha)) {
      renderCommitDetailContent(detailBox, commit, detailCache.get(sha));
      return;
    }

    const project = getActiveProject?.();
    if (!project || project.kind !== "github" || !project.github) {
      detailBox.innerHTML = "";
      const errP = document.createElement("p");
      errP.className = "gh-history-detail-error";
      errP.textContent = "No hay un repositorio de GitHub activo.";
      detailBox.appendChild(errP);
      return;
    }

    detailControllers.get(sha)?.abort();
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    if (ctrl) detailControllers.set(sha, ctrl);
    const signal = ctrl ? ctrl.signal : null;

    detailBox.innerHTML = "";
    const loadingP = document.createElement("p");
    loadingP.className = "gh-history-detail-loading";
    loadingP.textContent = "Cargando archivos del commit…";
    detailBox.appendChild(loadingP);

    const token = getGithubToken?.() || "";
    try {
      const detail = await fetchCommitDetail({
        token,
        owner: project.github.owner,
        repo: project.github.repo,
        sha,
        signal
      });
      if (destroyed || expectedSeq !== listSeq || signal?.aborted) return;
      detailCache.set(sha, detail);
      renderCommitDetailContent(detailBox, commit, detail);
    } catch (err) {
      if (destroyed || expectedSeq !== listSeq || isAbortError(err, signal)) return;
      detailBox.innerHTML = "";
      const errP = document.createElement("p");
      errP.className = "gh-history-detail-error";
      errP.textContent = formatSafeErrorMessage(err, [token], "No se pudo cargar el detalle del commit.");
      detailBox.appendChild(errP);
    } finally {
      if (detailControllers.get(sha) === ctrl) {
        detailControllers.delete(sha);
      }
    }
  }

  function renderCommitsList(commits, expectedSeq) {
    if (!listEl) return;
    listEl.innerHTML = "";

    if (!Array.isArray(commits) || commits.length === 0) {
      const emptyLi = document.createElement("li");
      emptyLi.className = "gh-history-item gh-history-empty";
      emptyLi.textContent = "No se encontraron commits recientes en esta rama.";
      listEl.appendChild(emptyLi);
      return;
    }

    for (const commit of commits) {
      const li = document.createElement("li");
      li.className = "gh-history-item";
      if (commit?.sha) {
        li.setAttribute("data-sha", String(commit.sha));
      }

      const row = document.createElement("div");
      row.className = "gh-history-row";

      const mainCol = document.createElement("div");
      mainCol.className = "gh-history-main";

      const topLine = document.createElement("div");
      topLine.className = "gh-history-top";

      const shaBadge = document.createElement("span");
      shaBadge.className = "gh-history-sha code-font";
      const shortSha = String(commit?.shortSha || (commit?.sha ? String(commit.sha).slice(0, 7) : ""));
      shaBadge.textContent = shortSha;

      const msgEl = document.createElement("span");
      msgEl.className = "gh-history-msg";
      msgEl.textContent = String(commit?.message || "(Sin mensaje)");

      topLine.append(shaBadge, msgEl);

      const metaEl = document.createElement("div");
      metaEl.className = "gh-history-meta";
      const author = String(commit?.author || "Autor desconocido");
      const localDate = formatCommitLocalDate(commit?.date);
      metaEl.textContent = localDate ? `${author} · ${localDate}` : author;

      mainCol.append(topLine, metaEl);

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "btn btn-ghost btn-sm gh-history-toggle-btn";
      toggleBtn.setAttribute("aria-expanded", "false");
      toggleBtn.textContent = "Ver archivos";

      row.append(mainCol, toggleBtn);

      const detailBox = document.createElement("div");
      detailBox.className = "gh-history-detail";
      detailBox.hidden = true;

      toggleBtn.addEventListener("click", () => {
        void toggleCommitDetail(commit, toggleBtn, detailBox, expectedSeq);
      });

      li.append(row, detailBox);
      listEl.appendChild(li);
    }
  }

  function reset() {
    listSeq += 1;
    abortAllRequests();
    detailCache.clear();
    hasLoaded = false;
    loadedRepoKey = "";
    if (sectionEl) {
      sectionEl.open = false;
    }
    if (listEl) {
      listEl.innerHTML = "";
    }
    if (statusEl) {
      setStatus(statusEl, "", "neutral");
    }
    if (refreshBtn) {
      refreshBtn.disabled = false;
      setRefreshButtonLabel(refreshBtn, "Cargar historial");
    }
  }

  async function refresh() {
    if (destroyed) return;
    const project = getActiveProject?.();
    const repoKey = getRepoKey(project);
    if (!repoKey) {
      reset();
      if (statusEl) {
        setStatus(statusEl, "Abrí un repositorio de GitHub para ver su historial.", "neutral");
      }
      return;
    }

    const seq = ++listSeq;
    abortAllRequests();
    if (loadedRepoKey && loadedRepoKey !== repoKey) {
      detailCache.clear();
    }

    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    listController = ctrl;
    const signal = ctrl ? ctrl.signal : null;
    const token = getGithubToken?.() || "";

    if (refreshBtn) refreshBtn.disabled = true;
    if (statusEl) {
      setStatus(statusEl, `Cargando commits recientes de ${project.github.branch || "la rama"}…`, "neutral");
    }

    try {
      const commits = await fetchRepoCommits({
        token,
        owner: project.github.owner,
        repo: project.github.repo,
        branch: project.github.branch || "",
        perPage: 15,
        signal
      });
      if (destroyed || seq !== listSeq || signal?.aborted) return;

      hasLoaded = true;
      loadedRepoKey = repoKey;
      renderCommitsList(commits, seq);
      if (statusEl) {
        const count = Array.isArray(commits) ? commits.length : 0;
        setStatus(
          statusEl,
          count === 1 ? "1 commit reciente cargado." : `${count} commits recientes cargados.`,
          "ok"
        );
      }
      if (refreshBtn) {
        setRefreshButtonLabel(refreshBtn, "Actualizar");
      }
    } catch (err) {
      if (destroyed || seq !== listSeq || isAbortError(err, signal)) return;
      if (statusEl) {
        setStatus(
          statusEl,
          formatSafeErrorMessage(err, [token], "No se pudo cargar el historial de commits."),
          "error"
        );
      }
    } finally {
      if (listController === ctrl) {
        listController = null;
      }
      if (!destroyed && seq === listSeq && refreshBtn) {
        refreshBtn.disabled = false;
      }
    }
  }

  refreshBtn?.addEventListener(
    "click",
    () => {
      void refresh();
    },
    effectiveListenOpts
  );

  sectionEl?.addEventListener(
    "toggle",
    () => {
      if (destroyed || !sectionEl.open) return;
      const currentKey = getRepoKey(getActiveProject?.());
      if (!hasLoaded || loadedRepoKey !== currentKey) {
        void refresh();
      }
    },
    effectiveListenOpts
  );

  return {
    reset,
    refresh,
    destroy() {
      destroyed = true;
      reset();
      internalController?.abort();
    }
  };
}
