import { icon } from "../ui/icons.js";
import {
  clearGithubToken,
  compareRemoteCommits,
  createRepoBranch,
  downloadBatchBlobs,
  downloadRepoFiles,
  fetchBranchHeadSha,
  fetchCommitDetail,
  fetchFileContentAtRef,
  fetchGithubUser,
  fetchRepoCommits,
  fetchRepoTreeIndex,
  fetchRepositoryBranches,
  fetchSingleRepoBlob,
  fetchUserRepositories,
  getCachedGithubUserLogin,
  getCachedUserRepositories,
  getGithubToken,
  parseRepoFullName,
  pushAtomicCommit,
  RemoteAheadError,
  saveGithubToken,
  verifyGithubToken
} from "./githubService.js";
import {
  applyRemotePullPlan,
  countPendingGithubChanges,
  discardEntryChange,
  getPendingGithubChanges,
  getProject,
  getProjectEntries,
  hydrateGithubProject,
  hydrateLazyGithubProject,
  makeGithubProjectId,
  makeLegacyGithubProjectId,
  markProjectSynced,
  migrateGithubProjectBranch,
  normalizePath,
  upsertEntry
} from "../storage/workspaceDb.js";
import {
  classifyRemotePullChanges,
  buildRemotePullPlan,
  scanEntriesForConflictMarkers
} from "./githubMerge.js";
import { initGithubHistoryPanel } from "./githubHistoryPanel.js";
import { initGithubLocalBackupPanel, setGithubStatus as setStatus } from "./githubLocalBackupPanel.js";
import { syncCredentialsBackup } from "../ai/providers.js";
import {
  CREDENTIALS_UPDATED_EVENT,
  checkAuthLockout,
  formatRemainingCooldown,
  formatSafeErrorMessage,
  maskCredentialPreview,
  redactSensitiveTokens
} from "../security/credentialGuard.js";

/**
 * Controlador del flujo de conexión con GitHub (PAT local + REST API nativa),
 * apertura instantánea bajo demanda sin descargar todo, copia offline opcional para iPad,
 * previsualización de Diff por archivo y Commit + Push atómico.
 */
export function initGithubController({
  getActiveProject,
  onFlushPendingSaves,
  onProjectClonedOrSynced,
  onReposListChanged,
  onOpenDiff,
  onOpenMultiDiff,
  onDiscardLocalChange,
  onRestoreHistoryFile,
  onRequestConfirm
}) {
  const openDialogBtn = document.getElementById("btn-open-github");
  const topbarRepoLabel = document.getElementById("topbar-repo-label");
  const dialog = document.getElementById("github-dialog");
  const closeDialogBtn = document.getElementById("btn-close-github");
  const selectedCommitPaths = new Set();
  let knownCommitPaths = new Set();
  let renderedSyncProjectId = null;

  const tokenInput = document.getElementById("gh-token-input");
  const connectBtn = document.getElementById("btn-gh-connect");
  const clearTokenBtn = document.getElementById("btn-gh-clear-token");
  const userStatusEl = document.getElementById("gh-user-status");
  const authMsgEl = document.getElementById("gh-auth-msg");

  const repoSelect = document.getElementById("gh-repo-select");
  const manualRepoInput = document.getElementById("gh-manual-repo");
  const branchSelect = document.getElementById("gh-branch-select");
  const openLiveBtn = document.getElementById("btn-gh-open-live");
  const cloneBtn = document.getElementById("btn-gh-clone");
  const cloneStatusEl = document.getElementById("gh-clone-status");

  const syncSection = document.getElementById("gh-sync-section");
  const syncRepoTitle = document.getElementById("gh-sync-repo-title");
  const syncBranchSelect = document.getElementById("gh-sync-branch-select");
  const btnNewBranch = document.getElementById("btn-gh-new-branch");
  const newBranchBox = document.getElementById("gh-new-branch-box");
  const newBranchInput = document.getElementById("gh-new-branch-input");
  const btnCreateBranch = document.getElementById("btn-gh-create-branch");
  const btnCancelBranch = document.getElementById("btn-gh-cancel-branch");
  const branchStatusEl = document.getElementById("gh-branch-status");
  const pullBtn = document.getElementById("btn-gh-pull");
  const changesListEl = document.getElementById("gh-changes-list");
  const commitMsgInput = document.getElementById("gh-commit-msg");
  const pushBtn = document.getElementById("btn-gh-push");
  const pushStatusEl = document.getElementById("gh-push-status");

  const conflictBox = document.getElementById("gh-conflict-box");
  const conflictMsg = document.getElementById("gh-conflict-msg");
  const conflictList = document.getElementById("gh-conflict-list");
  const conflictMergeBtn = document.getElementById("btn-gh-conflict-merge");
  const conflictApplyBtn = document.getElementById("btn-gh-conflict-apply");
  const conflictViewBtn = document.getElementById("btn-gh-conflict-view");
  const conflictForceBtn = document.getElementById("btn-gh-conflict-force");

  const historySectionEl = document.getElementById("gh-history-section");
  const historyListEl = document.getElementById("gh-history-list");
  const historyStatusEl = document.getElementById("gh-history-status");
  const historyRefreshBtn = document.getElementById("btn-gh-history-refresh");

  const tokenWarning = document.getElementById("explorer-token-warning");
  const tokenWarningText = document.getElementById("explorer-token-warning-text");
  const tokenReconnectBtn = document.getElementById("btn-token-reconnect");

  const INVALID_TOKEN_MSG =
    "Token inválido o vencido. Revisá que lo hayas copiado completo o generá uno nuevo en GitHub.";

  function showTokenWarning(message) {
    if (tokenWarningText) tokenWarningText.textContent = message;
    if (tokenWarning) tokenWarning.hidden = false;
  }

  function hideTokenWarning() {
    if (tokenWarning) tokenWarning.hidden = true;
  }

  const listenerController = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = listenerController ? { signal: listenerController.signal } : undefined;
  let destroyed = false;
  let reconnectFocusTimer = 0;

  tokenReconnectBtn?.addEventListener("click", () => {
    openDialogBtn?.click();
    window.clearTimeout(reconnectFocusTimer);
    reconnectFocusTimer = window.setTimeout(() => {
      reconnectFocusTimer = 0;
      if (destroyed) return;
      tokenInput?.focus();
      tokenInput?.select();
    }, 50);
  }, listenOpts);

  window?.addEventListener?.(CREDENTIALS_UPDATED_EVENT, () => {
    const updatedToken = getGithubToken();
    syncTokenPlaceholder(updatedToken);
    if (updatedToken) hideTokenWarning();
  }, listenOpts);

  let reposCache = [];
  let connectedUserLogin = getCachedGithubUserLogin();
  let isSessionConnected = false;
  let pendingPullConfirm = false;
  let pullConfirmTimer = 0;
  /** @type {"live" | "clone" | null} */
  let pendingOpenConfirmKind = null;
  let openConfirmTimer = 0;
  let activeConflict = null;
  let activeMergeClassification = null;
  let isPushing = false;
  let isOpeningRepo = false;
  let isPulling = false;
  let isSwitchingBranch = false;
  let branchesRequestSeq = 0;
  let syncPanelRequestSeq = 0;
  let badgeRequestSeq = 0;

  function applyConnectedSessionUi(login, repos) {
    const cleanLogin = String(login || "").trim();
    if (userStatusEl && cleanLogin) {
      userStatusEl.textContent = `@${cleanLogin}`;
    }
    const list = Array.isArray(repos) ? repos : [];
    const repoCount = list.length;
    if (cleanLogin) {
      setStatus(
        authMsgEl,
        `Conectado como @${cleanLogin} (${repoCount} ${repoCount === 1 ? "repositorio disponible" : "repositorios disponibles"}).`,
        "ok"
      );
    }
    if (repoSelect && list.length > 0) {
      const prevSelected = repoSelect.value;
      repoSelect.innerHTML = "";
      for (const r of list) {
        const opt = document.createElement("option");
        opt.value = r.full_name;
        opt.textContent = `${r.full_name}${r.private ? " (privado)" : ""}`;
        repoSelect.appendChild(opt);
      }
      if (prevSelected && list.some((r) => r.full_name === prevSelected)) {
        repoSelect.value = prevSelected;
      }
    }
    if (list.length > 0 && manualRepoInput && !manualRepoInput.value.trim()) {
      manualRepoInput.value = list[0].full_name;
    }
  }

  function resetPullConfirm() {
    pendingPullConfirm = false;
    window.clearTimeout(pullConfirmTimer);
    if (pullBtn) {
      pullBtn.className = "btn btn-ghost btn-sm";
      pullBtn.innerHTML = `${icon("refreshCw")}<span>Actualizar remoto</span>`;
    }
  }

  function resetOpenConfirm() {
    pendingOpenConfirmKind = null;
    window.clearTimeout(openConfirmTimer);
    if (openLiveBtn) {
      openLiveBtn.className = "btn";
      openLiveBtn.innerHTML = `${icon("folderOpen")}<span>Abrir sin descargar</span>`;
    }
    if (cloneBtn) {
      cloneBtn.className = "btn";
      cloneBtn.innerHTML = `${icon("cloudDownload")}<span>Guardar copia offline</span>`;
    }
  }

  function hideConflictBox() {
    activeConflict = null;
    activeMergeClassification = null;
    if (conflictBox) conflictBox.hidden = true;
    if (conflictApplyBtn) conflictApplyBtn.hidden = true;
    if (conflictList) {
      conflictList.hidden = true;
      conflictList.innerHTML = "";
    }
  }

  const localBackupPanel = initGithubLocalBackupPanel({
    dialog,
    tokenInput,
    getActiveProject,
    onFlushPendingSaves,
    onProjectClonedOrSynced,
    onRefreshSyncPanel: () => refreshSyncPanel()
  });

  async function handleDiffCommitFile({ commit, file }) {
    const project = getActiveProject();
    if (!project || project.kind !== "github" || !project.github) return;
    const sha = String(commit?.sha || "").trim();
    const shortSha = String(commit?.shortSha || sha.slice(0, 7));
    const filePath = String(file?.filename || "").trim();
    if (!sha || !filePath) return;

    const token = getGithubToken();
    await onFlushPendingSaves?.();
    if (destroyed || getActiveProject()?.id !== project.id) return;

    setStatus(historyStatusEl, `Cargando "${filePath}" (${shortSha})…`, "neutral");
    const remoteFile = await fetchFileContentAtRef({
      token,
      owner: project.github.owner,
      repo: project.github.repo,
      path: filePath,
      ref: sha
    });
    if (destroyed || getActiveProject()?.id !== project.id) return;

    const localEntries = await getProjectEntries(project.id);
    if (destroyed || getActiveProject()?.id !== project.id) return;
    const targetNorm = normalizePath(remoteFile.path);
    const localEntry =
      localEntries.find((e) => !e.isFolder && !e.deleted && normalizePath(e.path) === targetNorm) || null;

    let localContent = localEntry ? localEntry.content ?? "" : "";
    let localIsBinary = Boolean(localEntry?.isBinary);

    if (localEntry && !localIsBinary && localEntry.contentLoaded === false && localEntry.blobSha) {
      try {
        const blobRes = await fetchSingleRepoBlob({
          token,
          owner: project.github.owner,
          repo: project.github.repo,
          blobSha: localEntry.blobSha,
          path: localEntry.path,
          isBinary: Boolean(localEntry.isBinary)
        });
        if (typeof blobRes === "string") {
          localContent = blobRes;
        } else if (blobRes && typeof blobRes === "object" && blobRes.isBinary) {
          localIsBinary = true;
          localContent = "";
        }
      } catch {
        // Si falla la descarga lazy del blob local, comparar con el contenido disponible en memoria
      }
    }

    if (destroyed || getActiveProject()?.id !== project.id) return;

    if (remoteFile.isBinary || localIsBinary) {
      setStatus(
        historyStatusEl,
        `"${remoteFile.path}" es un archivo binario; el visor de diferencias solo muestra contenido de texto.`,
        "neutral"
      );
      onOpenDiff?.({
        title: `${remoteFile.path} (${shortSha} → local)`,
        oldCode: remoteFile.isBinary
          ? `[Archivo binario en commit ${shortSha} — no se puede mostrar diff de texto]`
          : remoteFile.content || "",
        newCode: localEntry
          ? localIsBinary
            ? "[Archivo binario local — no se puede mostrar diff de texto]"
            : localContent
          : "[El archivo no existe actualmente en el workspace local]"
      });
      return;
    }

    setStatus(historyStatusEl, `Comparando "${remoteFile.path}" (${shortSha}) contra tu copia local.`, "ok");
    onOpenDiff?.({
      title: `${remoteFile.path} (${shortSha} → local)`,
      oldCode: remoteFile.content ?? "",
      newCode: localContent
    });
  }

  async function handleRestoreCommitFile({ commit, file }) {
    const project = getActiveProject();
    if (!project || project.kind !== "github" || !project.github) return;
    const sha = String(commit?.sha || "").trim();
    const shortSha = String(commit?.shortSha || sha.slice(0, 7));
    const filePath = String(file?.filename || "").trim();
    if (!sha || !filePath) return;

    const msg = `¿Restaurar "${filePath}" a la versión del commit ${shortSha}? Esto reemplazará tu copia local y quedará como cambio pendiente para revisar antes de hacer commit.`;
    const confirmed =
      typeof onRequestConfirm === "function"
        ? await onRequestConfirm({
            title: "Restaurar archivo desde historial",
            message: msg,
            confirmText: "Restaurar",
            danger: false
          })
        : typeof window !== "undefined" && typeof window.confirm === "function"
          ? window.confirm(msg)
          : false;
    if (!confirmed) return;

    const token = getGithubToken();
    await onFlushPendingSaves?.();
    if (destroyed || getActiveProject()?.id !== project.id) return;

    setStatus(historyStatusEl, `Restaurando "${filePath}" desde ${shortSha}…`, "neutral");
    const remoteFile = await fetchFileContentAtRef({
      token,
      owner: project.github.owner,
      repo: project.github.repo,
      path: filePath,
      ref: sha
    });
    if (destroyed || getActiveProject()?.id !== project.id) return;

    await upsertEntry(project.id, remoteFile.path, {
      isFolder: false,
      content: remoteFile.isBinary ? "" : remoteFile.content,
      isBinary: Boolean(remoteFile.isBinary),
      base64: remoteFile.isBinary ? remoteFile.base64 || null : null,
      allowOverwrite: true
    });
    if (destroyed || getActiveProject()?.id !== project.id) return;

    await onRestoreHistoryFile?.(project.id, remoteFile.path);
    await refreshSyncPanel();
    if (destroyed || getActiveProject()?.id !== project.id) return;
    setStatus(
      historyStatusEl,
      `"${remoteFile.path}" restaurado desde ${shortSha}. Revisá los cambios pendientes antes de hacer commit.`,
      "ok"
    );
  }

  const historyPanel = initGithubHistoryPanel({
    getActiveProject,
    getGithubToken,
    fetchRepoCommits,
    fetchCommitDetail,
    onDiffCommitFile: handleDiffCommitFile,
    onRestoreCommitFile: handleRestoreCommitFile,
    sectionEl: historySectionEl,
    listEl: historyListEl,
    statusEl: historyStatusEl,
    refreshBtn: historyRefreshBtn,
    listenOpts
  });
  let renderedHistoryRepoKey = "";

  function hidePublishRepoBox() {
    localBackupPanel.hidePublishRepoBox();
  }

  let lockoutUiTimer = 0;
  let isOpeningDialog = false;
  let authConnectSeq = 0;

  function isSyncBusy() {
    return isPulling || isPushing || isSwitchingBranch;
  }

  function showBranchStatus(text) {
    if (branchStatusEl) {
      branchStatusEl.hidden = false;
      branchStatusEl.textContent = text;
    }
  }

  async function syncRemoteBranchSnapshot({ token, owner, repo, branch, offlineCached }) {
    if (offlineCached) {
      const { commitSha, branch: resolvedBranch, files, isTruncated } = await downloadRepoFiles({
        token,
        owner,
        repo,
        branch
      });
      const updated = await hydrateGithubProject({
        owner,
        repo,
        branch: resolvedBranch || branch,
        commitSha,
        files
      });
      return { updated, wasTruncated: Boolean(isTruncated) };
    }
    const index = await fetchRepoTreeIndex({ token, owner, repo, branch });
    const updated = await hydrateLazyGithubProject({
      owner,
      repo,
      branch: index.branch || branch,
      commitSha: index.commitSha,
      entries: index.entries
    });
    return { updated, wasTruncated: Boolean(index.isTruncated) };
  }

  function cleanupDialogTransientState() {
    if (tokenInput) tokenInput.value = "";
    window.clearTimeout(lockoutUiTimer);
    lockoutUiTimer = 0;
    if (newBranchBox) newBranchBox.hidden = true;
    if (newBranchInput) newBranchInput.value = "";
    if (branchStatusEl) branchStatusEl.hidden = true;
    resetPullConfirm();
    resetOpenConfirm();
    hideConflictBox();
    hidePublishRepoBox();
    historyPanel.reset();
  }

  function syncTokenPlaceholder(storedToken) {
    if (!tokenInput) return;
    tokenInput.value = "";
    tokenInput.placeholder = storedToken
      ? `Token guardado (${maskCredentialPreview(storedToken)}) — pegá otro para reemplazar`
      : "github_pat_…";
  }

  function syncLockoutUi() {
    window.clearTimeout(lockoutUiTimer);
    lockoutUiTimer = 0;
    if (destroyed) return false;
    const lock = checkAuthLockout("github");
    if (lock.locked) {
      if (connectBtn) connectBtn.disabled = true;
      setStatus(
        authMsgEl,
        `Bloqueo temporal de seguridad por múltiples intentos fallidos. Reintentá en ${formatRemainingCooldown(lock.remainingMs)}.`,
        "error"
      );
      if (typeof document === "undefined" || !document.hidden) {
        lockoutUiTimer = window.setTimeout(syncLockoutUi, Math.min(lock.remainingMs + 50, 1000));
      }
      return true;
    }
    if (connectBtn) connectBtn.disabled = false;
    return false;
  }

  document?.addEventListener?.(
    "visibilitychange",
    () => {
      if (destroyed) return;
      if (document.hidden) {
        if (tokenInput) tokenInput.value = "";
        window.clearTimeout(lockoutUiTimer);
        lockoutUiTimer = 0;
      } else if (dialog?.open) {
        syncLockoutUi();
      }
    },
    listenOpts
  );

  window?.addEventListener?.(
    "pagehide",
    () => {
      if (tokenInput) tokenInput.value = "";
    },
    listenOpts
  );

  openDialogBtn?.addEventListener("click", async () => {
    if (!dialog || isOpeningDialog) return;
    isOpeningDialog = true;
    try {
      resetPullConfirm();
      resetOpenConfirm();
      hideConflictBox();
      hidePublishRepoBox();
      await onFlushPendingSaves?.();
      const storedToken = getGithubToken();
      syncTokenPlaceholder(storedToken);
      await refreshSyncPanel();
      if (!dialog.open) {
        dialog.showModal();
      }
      if (syncLockoutUi()) return;
      if (storedToken) {
        if (!isSessionConnected || reposCache.length === 0) {
          await connectAndLoadRepos(storedToken);
        } else {
          applyConnectedSessionUi(connectedUserLogin, reposCache);
        }
      }
    } finally {
      isOpeningDialog = false;
    }
  }, listenOpts);

  dialog?.addEventListener("close", () => {
    if (dialog.open) return;
    cleanupDialogTransientState();
  }, listenOpts);

  closeDialogBtn?.addEventListener("click", () => {
    cleanupDialogTransientState();
    dialog?.close();
  }, listenOpts);

  dialog?.addEventListener("click", (event) => {
    if (event.target === dialog) {
      cleanupDialogTransientState();
      dialog.close();
    }
  }, listenOpts);

  tokenInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      connectBtn?.click();
    }
  }, listenOpts);

  connectBtn?.addEventListener("click", async () => {
    if (syncLockoutUi()) return;

    const typedToken = (tokenInput?.value || "").trim();
    const token = typedToken || getGithubToken();
    if (!token) {
      setStatus(authMsgEl, "Pegá un Personal Access Token (PAT) de GitHub.", "error");
      return;
    }

    // Se verifica ANTES de guardar: un token inválido no debe quedar guardado.
    const connectSeq = ++authConnectSeq;
    connectBtn.disabled = true;
    setStatus(authMsgEl, "Verificando el token con GitHub…", "neutral");
    try {
      const check = await verifyGithubToken(token);
      if (connectSeq !== authConnectSeq) {
        return;
      }

      if (check.status === "locked") {
        if (tokenInput) tokenInput.value = "";
        syncLockoutUi();
        return;
      }

      if (check.status === "invalid") {
        setStatus(authMsgEl, redactSensitiveTokens(check.message, [token]), "error");
        syncLockoutUi();
        return;
      }

      saveGithubToken(token);
      syncTokenPlaceholder(token);
      hideTokenWarning();
      syncCredentialsBackup();

      if (check.status !== "valid") {
        // Sin internet o GitHub sin responder: se guarda para usarlo cuando vuelva la conexión.
        setStatus(authMsgEl, `${redactSensitiveTokens(check.message, [token])} El token quedó guardado.`, "error");
        return;
      }
      await connectAndLoadRepos(token, connectSeq);
    } finally {
      connectBtn.disabled = checkAuthLockout("github").locked;
    }
  }, listenOpts);

  clearTokenBtn?.addEventListener("click", () => {
    authConnectSeq += 1;
    clearGithubToken();
    hideTokenWarning();
    cleanupDialogTransientState();
    syncCredentialsBackup();
    reposCache = [];
    connectedUserLogin = "";
    isSessionConnected = false;
    onReposListChanged?.([]);
    syncTokenPlaceholder("");
    if (userStatusEl) userStatusEl.textContent = "Sin sesión";
    if (repoSelect) repoSelect.innerHTML = '<option value="">Conectá tu token para listar repositorios</option>';
    setStatus(authMsgEl, "Token eliminado de este navegador.", "neutral");
    void localBackupPanel.refresh(getActiveProject());
  }, listenOpts);

  repoSelect?.addEventListener("change", async () => {
    resetOpenConfirm();
    const fullName = repoSelect.value;
    if (manualRepoInput && fullName) {
      manualRepoInput.value = fullName;
    }
    if (fullName) {
      await loadBranchesForRepo(fullName);
    }
  }, listenOpts);

  manualRepoInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      manualRepoInput.dispatchEvent(new Event("change"));
    }
  }, listenOpts);

  manualRepoInput?.addEventListener("change", async () => {
    resetOpenConfirm();
    const fullName = manualRepoInput.value.trim();
    if (parseRepoFullName(fullName)) {
      await loadBranchesForRepo(fullName);
    }
  }, listenOpts);

  branchSelect?.addEventListener("change", () => {
    resetOpenConfirm();
  }, listenOpts);

  async function guardOverwritePendingChanges(owner, repo, branch, kind, triggerBtn) {
    const newId = makeGithubProjectId(owner, repo, branch);
    let targetId = newId;
    const existingNew = await getProject(newId);
    if (!existingNew) {
      const legacyId = makeLegacyGithubProjectId(owner, repo, branch);
      if (legacyId !== newId) {
        const legacyProj = await getProject(legacyId);
        if (
          legacyProj &&
          legacyProj.kind === "github" &&
          String(legacyProj.github?.owner || "").toLowerCase() === String(owner || "").toLowerCase() &&
          String(legacyProj.github?.repo || "").toLowerCase() === String(repo || "").toLowerCase() &&
          String(legacyProj.github?.branch || "") === String(branch || "")
        ) {
          targetId = legacyId;
        }
      }
    }
    const pendingChanges = await getPendingGithubChanges(targetId);
    if (pendingChanges.length > 0 && pendingOpenConfirmKind !== kind) {
      resetOpenConfirm();
      pendingOpenConfirmKind = kind;
      if (triggerBtn) {
        triggerBtn.className = "tree-confirm-delete";
        triggerBtn.textContent = "Confirmar descarte";
      }
      setStatus(
        cloneStatusEl,
        `Tenés ${pendingChanges.length} archivo(s) locales sin commitear en ${owner}/${repo} (${branch}). Tocá Confirmar descarte si querés sobrescribirlos.`,
        "error"
      );
      openConfirmTimer = window.setTimeout(() => {
        resetOpenConfirm();
      }, 4500);
      return false;
    }
    resetOpenConfirm();
    return true;
  }

  async function handleOpenOrClone(kind, triggerBtn, fallbackErrorMsg, runAction) {
    if (isOpeningRepo) return;
    const targetFullName = (manualRepoInput?.value || repoSelect?.value || "").trim();
    const parsedRepo = parseRepoFullName(targetFullName);
    const branch = (branchSelect?.value || "main").trim();

    if (!parsedRepo) {
      setStatus(cloneStatusEl, "Elegí un repositorio válido (usuario/repositorio).", "error");
      return;
    }

    // Bloquear ambos botones ANTES del primer await para impedir envíos duplicados al doble toque.
    isOpeningRepo = true;
    if (openLiveBtn) openLiveBtn.disabled = true;
    if (cloneBtn) cloneBtn.disabled = true;
    const token = getGithubToken();

    try {
      await onFlushPendingSaves?.();
      const { owner, repo } = parsedRepo;
      const canProceed = await guardOverwritePendingChanges(owner, repo, branch, kind, triggerBtn);
      if (!canProceed) return;

      await runAction({ token, owner, repo, branch });
    } catch (error) {
      setStatus(cloneStatusEl, formatSafeErrorMessage(error, [token], fallbackErrorMsg), "error");
    } finally {
      isOpeningRepo = false;
      if (openLiveBtn) openLiveBtn.disabled = false;
      if (cloneBtn) cloneBtn.disabled = false;
    }
  }

  openLiveBtn?.addEventListener("click", () => {
    void handleOpenOrClone("live", openLiveBtn, "No se pudo abrir el repositorio.", async ({ token, owner, repo, branch }) => {
      setStatus(cloneStatusEl, `Cargando árbol de ${owner}/${repo} (${branch})…`, "neutral");
      const index = await fetchRepoTreeIndex({ token, owner, repo, branch });
      const project = await hydrateLazyGithubProject({
        owner,
        repo,
        branch: index.branch || branch,
        commitSha: index.commitSha,
        entries: index.entries
      });

      if (index.isTruncated) {
        setStatus(
          cloneStatusEl,
          `Atención: Árbol truncado por GitHub (>100.000 entradas). Se indexaron ${index.entries.length} archivos, pero el listado puede estar incompleto.`,
          "error"
        );
      } else {
        setStatus(
          cloneStatusEl,
          `Árbol cargado al instante (${index.entries.length} archivos en el Explorador, sin descargar todo).`,
          "ok"
        );
      }
      await onProjectClonedOrSynced(project.id);
      await refreshSyncPanel();
      if (!index.isTruncated) {
        dialog?.close();
      }
    });
  }, listenOpts);

  cloneBtn?.addEventListener("click", () => {
    void handleOpenOrClone("clone", cloneBtn, "No se pudo descargar el repositorio.", async ({ token, owner, repo, branch }) => {
      setStatus(cloneStatusEl, `Conectando con ${owner}/${repo} (${branch})…`, "neutral");
      const { commitSha, branch: resolvedBranch, files, isTruncated } = await downloadRepoFiles({
        token,
        owner,
        repo,
        branch,
        onProgress(done, total) {
          setStatus(cloneStatusEl, `Descargando a IndexedDB: ${done} de ${total} archivos…`, "neutral");
        }
      });

      const project = await hydrateGithubProject({
        owner,
        repo,
        branch: resolvedBranch || branch,
        commitSha,
        files
      });

      if (isTruncated) {
        setStatus(
          cloneStatusEl,
          `Atención: Repositorio clonado parcialmente (árbol truncado por GitHub en ${files.length} archivos).`,
          "error"
        );
      } else {
        setStatus(cloneStatusEl, `Repositorio listo (${files.length} archivos guardados para editar en el iPad).`, "ok");
      }
      await onProjectClonedOrSynced(project.id);
      await refreshSyncPanel();
    });
  }, listenOpts);

  pullBtn?.addEventListener("click", async () => {
    if (isSyncBusy()) return;
    const project = getActiveProject();
    if (!project || project.kind !== "github" || !project.github) return;

    isPulling = true;
    pullBtn.disabled = true;
    const token = getGithubToken();

    try {
      await onFlushPendingSaves?.();
      const pendingChanges = await getPendingGithubChanges(project.id);

      if (pendingChanges.length > 0 && !pendingPullConfirm) {
        pendingPullConfirm = true;
        pullBtn.className = "tree-confirm-delete";
        pullBtn.textContent = "Confirmar descarte";
        setStatus(
          pushStatusEl,
          `Tenés ${pendingChanges.length} archivo(s) locales sin subir. Tocá Confirmar descarte si querés sobrescribirlos con la versión remota.`,
          "error"
        );
        pullConfirmTimer = window.setTimeout(() => {
          resetPullConfirm();
        }, 4500);
        return;
      }

      resetPullConfirm();

      const { owner, repo, branch } = project.github;
      setStatus(pushStatusEl, `Actualizando ${owner}/${repo} (${branch}) desde GitHub…`, "neutral");

      const { updated, wasTruncated } = await syncRemoteBranchSnapshot({
        token,
        owner,
        repo,
        branch,
        offlineCached: project.offlineCached
      });
      hideConflictBox();
      historyPanel.reset();
      await onProjectClonedOrSynced(updated.id);
      await refreshSyncPanel();
      if (wasTruncated) {
        setStatus(pushStatusEl, "Atención: Árbol remoto truncado por GitHub (>100.000 entradas). El listado puede estar incompleto.", "error");
      } else {
        setStatus(pushStatusEl, "Árbol y archivos sincronizados con la última versión remota.", "ok");
      }
    } catch (error) {
      setStatus(pushStatusEl, formatSafeErrorMessage(error, [token], "Error al actualizar."), "error");
    } finally {
      isPulling = false;
      pullBtn.disabled = false;
    }
  }, listenOpts);

  async function executePush(force = false) {
    if (isSyncBusy()) return;
    const project = getActiveProject();
    if (!project || project.kind !== "github" || !project.github) return;

    isPushing = true;
    if (pushBtn) pushBtn.disabled = true;
    if (conflictForceBtn) conflictForceBtn.disabled = true;
    let token = "";
    let changes = [];

    try {
      await onFlushPendingSaves?.();

      token = getGithubToken();
      if (!token) {
        setStatus(pushStatusEl, "Necesitás conectar tu Personal Access Token arriba para hacer push.", "error");
        return;
      }

      const message = (commitMsgInput?.value || "").trim();
      if (!message) {
        commitMsgInput?.focus();
        setStatus(pushStatusEl, "Escribí un mensaje descriptivo para el commit.", "error");
        return;
      }

      const allChanges = await getPendingGithubChanges(project.id);
      if (allChanges.length === 0) {
        setStatus(pushStatusEl, "No hay cambios pendientes frente al repositorio.", "neutral");
        return;
      }

      const enforceCheckSelection = renderedSyncProjectId === project.id && knownCommitPaths.size > 0;
      changes = enforceCheckSelection
        ? allChanges.filter((c) => selectedCommitPaths.has(c.path))
        : allChanges;
      if (changes.length === 0) {
        setStatus(pushStatusEl, "Seleccioná al menos un archivo para incluir en el commit.", "error");
        return;
      }

      const conflictFindings = scanEntriesForConflictMarkers(changes);
      if (conflictFindings.length > 0) {
        const preview = conflictFindings
          .slice(0, 3)
          .map((f) => `${f.path}:${f.line}`)
          .join(", ");
        const extra = conflictFindings.length > 3 ? ` y ${conflictFindings.length - 3} más` : "";
        const proceed =
          typeof onRequestConfirm === "function"
            ? await onRequestConfirm({
                title: "Marcadores de conflicto detectados",
                message: `Se detectaron marcadores de conflicto Git sin resolver (<<<<<<< / ======= / >>>>>>>) en ${preview}${extra}. ¿Querés subir estos archivos de todas formas?`,
                confirmText: "Subir igual",
                danger: true
              })
            : false;
        if (!proceed) {
          setStatus(
            pushStatusEl,
            `Push detenido: resolvé los marcadores de conflicto en ${preview}${extra} antes de subir.`,
            "error"
          );
          return;
        }
      }

      setStatus(pushStatusEl, `Enviando commit con ${changes.length} archivo(s) a ${project.github.branch}…`, "neutral");

      const prevCommitSha = project.github.commitSha || null;
      const { commitSha, previousRemoteSha } = await pushAtomicCommit({
        token,
        owner: project.github.owner,
        repo: project.github.repo,
        branch: project.github.branch,
        message,
        changes,
        expectedBaseSha: prevCommitSha,
        force
      });

      hideConflictBox();
      // Solo se consolida lo que viajó en este commit: lo editado mientras tanto sigue pendiente.
      await markProjectSynced(project.id, commitSha, changes);
      if (force) {
        // Reconciliar archivos modificados remotamente (incluso en force-push parcial) sin perder modo offlineCached.
        try {
          const pushedPaths = new Set(changes.map((c) => c.path));
          let reconciled = false;
          if (prevCommitSha && previousRemoteSha && previousRemoteSha !== prevCommitSha) {
            const remoteDiff = await compareRemoteCommits({
              token,
              owner: project.github.owner,
              repo: project.github.repo,
              base: prevCommitSha,
              head: previousRemoteSha
            });
            if (!remoteDiff?.compareMeta?.truncated && remoteDiff?.compareMeta?.status !== "diverged") {
              const untouchedRemoteDiff = remoteDiff.filter((f) => !pushedPaths.has(f.path));
              if (untouchedRemoteDiff.length > 0) {
                const [localEntriesNow, remainingPending] = await Promise.all([
                  getProjectEntries(project.id),
                  getPendingGithubChanges(project.id)
                ]);
                const cls = classifyRemotePullChanges({
                  localEntries: localEntriesNow,
                  localPendingChanges: remainingPending,
                  remoteDiffFiles: untouchedRemoteDiff
                });
                const plan = await buildRemotePullPlan({
                  project,
                  localEntries: localEntriesNow,
                  classification: cls,
                  newCommitSha: commitSha,
                  fetchBlob: (blobSha, filePath) =>
                    fetchSingleRepoBlob({
                      token,
                      owner: project.github.owner,
                      repo: project.github.repo,
                      blobSha,
                      path: filePath
                    })
                });
                await applyRemotePullPlan(project.id, plan);
              }
              reconciled = true;
            }
          }
          if (!reconciled) {
            const remoteSnapshot = await fetchRepoTreeIndex({
              token,
              owner: project.github.owner,
              repo: project.github.repo,
              branch: project.github.branch
            });
            if (remoteSnapshot && !remoteSnapshot.isEmptyRepo) {
              const remainingAfterPush = await getPendingGithubChanges(project.id);
              if (allChanges.length === changes.length && remainingAfterPush.length === 0) {
                if (project.offlineCached) {
                  const localEntriesBefore = await getProjectEntries(project.id);
                  const cachedByPath = new Map(
                    localEntriesBefore
                      .filter((e) => !e.isFolder && !e.deleted && e.contentLoaded !== false && e.blobSha)
                      .map((e) => [e.path, e])
                  );
                  const toDownload = remoteSnapshot.entries.filter((item) => {
                    const prev = cachedByPath.get(item.path);
                    return !prev || prev.blobSha !== item.blobSha;
                  });
                  const downloaded = toDownload.length > 0
                    ? await downloadBatchBlobs({
                        token,
                        owner: project.github.owner,
                        repo: project.github.repo,
                        items: toDownload,
                        throwOnFailure: true
                      })
                    : [];
                  const downloadedByPath = new Map(downloaded.map((d) => [d.path, d]));
                  const fullFiles = remoteSnapshot.entries.map((item) => {
                    const dl = downloadedByPath.get(item.path);
                    if (dl) return dl;
                    const prev = cachedByPath.get(item.path);
                    return {
                      path: item.path,
                      blobSha: item.blobSha,
                      mode: item.mode || prev?.mode || null,
                      isBinary: Boolean(prev?.isBinary ?? item.isBinary),
                      base64: prev?.isBinary ? (prev.base64 ?? null) : null,
                      content: prev?.isBinary ? "" : String(prev?.content ?? "")
                    };
                  });
                  await hydrateGithubProject({
                    owner: project.github.owner,
                    repo: project.github.repo,
                    branch: project.github.branch,
                    commitSha: remoteSnapshot.commitSha || commitSha,
                    files: fullFiles
                  });
                } else {
                  await hydrateLazyGithubProject({
                    owner: project.github.owner,
                    repo: project.github.repo,
                    branch: project.github.branch,
                    commitSha: remoteSnapshot.commitSha || commitSha,
                    entries: remoteSnapshot.entries
                  });
                }
                reconciled = true;
              } else {
                // Force-push parcial con compare divergente/truncado: reconciliar archivos no tocados vía árbol remoto
                const localEntriesNow = await getProjectEntries(project.id);
                const pendingSet = new Set(remainingAfterPush.map((c) => c.path));
                const remoteByPath = new Map(remoteSnapshot.entries.map((e) => [e.path, e]));
                const syntheticDiff = [];
                for (const [rPath, rEntry] of remoteByPath.entries()) {
                  if (pushedPaths.has(rPath) || pendingSet.has(rPath)) continue;
                  const loc = localEntriesNow.find((e) => !e.isFolder && e.path === rPath);
                  if (!loc || loc.blobSha !== rEntry.blobSha) {
                    syntheticDiff.push({
                      path: rPath,
                      status: loc ? "modified" : "added",
                      blobSha: rEntry.blobSha
                    });
                  }
                }
                for (const loc of localEntriesNow) {
                  if (loc.isFolder || !loc.trackedInGithub || pushedPaths.has(loc.path) || pendingSet.has(loc.path)) {
                    continue;
                  }
                  if (!remoteByPath.has(loc.path)) {
                    syntheticDiff.push({ path: loc.path, status: "removed", blobSha: null });
                  }
                }
                if (syntheticDiff.length > 0) {
                  const cls = classifyRemotePullChanges({
                    localEntries: localEntriesNow,
                    localPendingChanges: remainingAfterPush,
                    remoteDiffFiles: syntheticDiff
                  });
                  const plan = await buildRemotePullPlan({
                    project,
                    localEntries: localEntriesNow,
                    classification: cls,
                    newCommitSha: remoteSnapshot.commitSha || commitSha,
                    fetchBlob: (blobSha, filePath) =>
                      fetchSingleRepoBlob({
                        token,
                        owner: project.github.owner,
                        repo: project.github.repo,
                        blobSha,
                        path: filePath
                      })
                  });
                  await applyRemotePullPlan(project.id, plan);
                }
                reconciled = true;
              }
            }
          }
        } catch {
          /* si falla re-hidratación best-effort, mantener estado consolidado del commit */
        }
      }
      if (commitMsgInput) commitMsgInput.value = "";
      historyPanel.reset();
      await onProjectClonedOrSynced(project.id);
      await refreshSyncPanel();
      setStatus(pushStatusEl, `Commit publicado con éxito (${commitSha.slice(0, 7)}).`, "ok");
    } catch (error) {
      if (error?.partialCommitSha && error?.initializedFilePath) {
        // Si un repo vacío alcanzó a crear el commit inicial antes de fallar fase 2, sincronizar ese archivo.
        try {
          const initializedChange = changes.find((c) => c.path === error.initializedFilePath);
          if (initializedChange) {
            await markProjectSynced(project.id, error.partialCommitSha, [initializedChange]);
            await onProjectClonedOrSynced(project.id);
            await refreshSyncPanel();
          }
        } catch {
          /* ignorar fallo secundario al sincronizar estado parcial */
        }
      }
      if (error instanceof RemoteAheadError) {
        showConflictBox(error, project);
      } else if (error?.status === 401 || error?.credentialRejected) {
        setStatus(pushStatusEl, INVALID_TOKEN_MSG, "error");
        showTokenWarning("Tu token de GitHub venció o fue revocado: no se pudo hacer push.");
      } else {
        setStatus(pushStatusEl, formatSafeErrorMessage(error, [token], "Error al publicar commit."), "error");
      }
    } finally {
      isPushing = false;
      if (pushBtn) pushBtn.disabled = false;
      if (conflictForceBtn) conflictForceBtn.disabled = false;
    }
  }

  function showConflictBox(error, project) {
    // Nunca almacenar el token en memoria dentro de activeConflict: leerlo dinámicamente vía getGithubToken().
    activeConflict = {
      remoteSha: error.remoteSha,
      expectedSha: error.expectedSha,
      project
    };
    activeMergeClassification = null;
    if (conflictApplyBtn) conflictApplyBtn.hidden = true;
    if (conflictBox) conflictBox.hidden = false;
    if (conflictMsg) {
      const baseShort = (error.expectedSha || "inicial").slice(0, 7);
      const remoteShort = (error.remoteSha || "").slice(0, 7);
      conflictMsg.textContent = `Push bloqueado: GitHub avanzó a ${remoteShort} desde tu última versión (${baseShort}). Podés traer e integrar cambios sin perder los tuyos, inspeccionar el Diff o forzar el envío.`;
    }
    setStatus(pushStatusEl, "Hay commits nuevos en GitHub que no tenés localmente.", "error");
  }

  function formatFetchedForDiff(fetched) {
    if (fetched && typeof fetched === "object" && fetched.isBinary) {
      return `[Archivo binario (${(fetched.base64 || "").length} caracteres Base64)]`;
    }
    return String(fetched ?? "");
  }

  async function openRemoteVsLocalDiff(file) {
    const conflictSnapshot = activeConflict;
    if (!conflictSnapshot?.project?.github) return;
    const { id: projectId, github: ghMeta } = conflictSnapshot.project;
    const token = getGithubToken();
    try {
      const allEntries = await getProjectEntries(projectId);
      if (destroyed || activeConflict !== conflictSnapshot) return;
      const targetNorm = normalizePath(file.path);
      const localFile = allEntries.find((f) => !f.isFolder && normalizePath(f.path) === targetNorm);
      let remoteContent = "";
      if (file.blobSha) {
        try {
          const fetched = await fetchSingleRepoBlob({
            token,
            owner: ghMeta.owner,
            repo: ghMeta.repo,
            blobSha: file.blobSha,
            path: file.path
          });
          remoteContent = formatFetchedForDiff(fetched);
        } catch {
          remoteContent = "(No se pudo descargar el archivo remoto)";
        }
      }
      if (destroyed || activeConflict !== conflictSnapshot) return;
      let localContent = "(Archivo no existe localmente)";
      if (localFile) {
        if (localFile.isBinary) {
          localContent = `[Archivo binario local (${(localFile.base64 || "").length} caracteres Base64)]`;
        } else if (localFile.contentLoaded !== false && typeof localFile.content === "string") {
          localContent = localFile.content;
        } else if (localFile.blobSha) {
          try {
            const fetchedLocal = await fetchSingleRepoBlob({
              token,
              owner: ghMeta.owner,
              repo: ghMeta.repo,
              blobSha: localFile.blobSha,
              path: localFile.path
            });
            localContent = formatFetchedForDiff(fetchedLocal);
          } catch {
            localContent = "(No se pudo descargar el archivo local)";
          }
        }
      }
      if (destroyed || activeConflict !== conflictSnapshot) return;
      onOpenDiff?.({
        title: `Remoto (${file.path}) vs Local`,
        oldCode: remoteContent,
        newCode: localContent
      });
    } catch (err) {
      setStatus(pushStatusEl, formatSafeErrorMessage(err, [token], "No se pudo abrir la comparación."), "error");
    }
  }

  function createDiffPreviewButton(file) {
    const viewBtn = document.createElement("button");
    viewBtn.type = "button";
    viewBtn.className = "btn btn-ghost btn-sm";
    viewBtn.innerHTML = `${icon("gitCompare")}<span>Diff</span>`;
    viewBtn.addEventListener("click", () => void openRemoteVsLocalDiff(file));
    return viewBtn;
  }

  commitMsgInput?.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (isSyncBusy() || pushBtn?.disabled) return;
      void executePush(false);
    }
  }, listenOpts);

  pushBtn?.addEventListener("click", () => {
    if (!isSyncBusy() && !pushBtn.disabled) void executePush(false);
  }, listenOpts);

  conflictForceBtn?.addEventListener("click", () => {
    if (!isSyncBusy() && !conflictForceBtn.disabled) void executePush(true);
  }, listenOpts);

  conflictViewBtn?.addEventListener("click", async () => {
    if (!activeConflict || !conflictList) return;
    if (!activeConflict.expectedSha) {
      setStatus(pushStatusEl, "Sin commit base local para comparar automáticamente.", "error");
      return;
    }
    const token = getGithubToken();
    if (!token) {
      setStatus(pushStatusEl, "Conectá tu Personal Access Token arriba para comparar cambios.", "error");
      return;
    }
    const conflictSnapshot = activeConflict;
    if (conflictApplyBtn) conflictApplyBtn.hidden = true;
    conflictViewBtn.disabled = true;
    try {
      const diffFiles = await compareRemoteCommits({
        token,
        owner: conflictSnapshot.project.github.owner,
        repo: conflictSnapshot.project.github.repo,
        base: conflictSnapshot.expectedSha,
        head: conflictSnapshot.remoteSha
      });
      if (destroyed || activeConflict !== conflictSnapshot) return;
      conflictList.innerHTML = "";
      conflictList.hidden = false;
      if (diffFiles.length === 0) {
        const li = document.createElement("li");
        li.className = "gh-change-item";
        li.textContent = "No se detectaron diferencias en archivos de texto.";
        conflictList.appendChild(li);
      } else {
        for (const file of diffFiles) {
          const li = document.createElement("li");
          li.className = "gh-change-item";
          const nameSpan = document.createElement("span");
          nameSpan.className = "code-font gh-change-path";
          nameSpan.textContent = file.path;

          const actionWrap = document.createElement("div");
          actionWrap.className = "gh-change-actions";

          const viewBtn = createDiffPreviewButton(file);
          const tag = document.createElement("span");
          tag.className = `gh-change-tag ${file.status === "added" ? "is-added" : file.status === "removed" ? "is-deleted" : "is-modified"}`;
          tag.textContent = file.status;

          actionWrap.append(viewBtn, tag);
          li.append(nameSpan, actionWrap);
          conflictList.appendChild(li);
        }
      }
    } catch (err) {
      setStatus(pushStatusEl, formatSafeErrorMessage(err, [token], "No se pudo comparar con GitHub."), "error");
    } finally {
      conflictViewBtn.disabled = false;
    }
  }, listenOpts);

  function renderConflictClassification(classification) {
    if (!conflictList || !classification) return;
    conflictList.innerHTML = "";
    conflictList.hidden = false;

    const { safeUpdates, safeDeletions, conflicts } = classification;
    if (safeUpdates.length > 0 || safeDeletions.length > 0) {
      const infoLi = document.createElement("li");
      infoLi.className = "gh-change-item";
      infoLi.textContent = `Sin conflicto (se integran automático): +${safeUpdates.length} actualizado(s), -${safeDeletions.length} eliminado(s).`;
      conflictList.appendChild(infoLi);
    }

    if (conflicts.length === 0) {
      const okLi = document.createElement("li");
      okLi.className = "gh-change-item";
      okLi.textContent = "Cero archivos en conflicto: tus cambios locales se conservarán intactos.";
      conflictList.appendChild(okLi);
    } else {
      for (const conflict of conflicts) {
        const li = document.createElement("li");
        li.className = "gh-change-item";

        const nameSpan = document.createElement("span");
        nameSpan.className = "code-font gh-change-path";
        nameSpan.textContent = `${conflict.path} (${conflict.localStatus} vs ${conflict.remoteStatus})`;

        const actionWrap = document.createElement("div");
        actionWrap.className = "gh-change-actions";

        const diffBtn = createDiffPreviewButton(conflict);
        const isTakeRemote = conflict.resolution === "take-remote";

        const btnLocal = document.createElement("button");
        btnLocal.type = "button";
        btnLocal.className = isTakeRemote ? "gh-conflict-choice" : "gh-conflict-choice is-active";
        btnLocal.textContent = "Conservar local";
        btnLocal.setAttribute("aria-pressed", String(!isTakeRemote));

        const btnRemote = document.createElement("button");
        btnRemote.type = "button";
        btnRemote.className = isTakeRemote ? "gh-conflict-choice is-active" : "gh-conflict-choice";
        btnRemote.textContent = "Usar remoto";
        btnRemote.setAttribute("aria-pressed", String(isTakeRemote));

        btnLocal.addEventListener("click", () => {
          conflict.resolution = "keep-local";
          btnLocal.classList.add("is-active");
          btnLocal.setAttribute("aria-pressed", "true");
          btnRemote.classList.remove("is-active");
          btnRemote.setAttribute("aria-pressed", "false");
        });
        btnRemote.addEventListener("click", () => {
          conflict.resolution = "take-remote";
          btnRemote.classList.add("is-active");
          btnRemote.setAttribute("aria-pressed", "true");
          btnLocal.classList.remove("is-active");
          btnLocal.setAttribute("aria-pressed", "false");
        });

        actionWrap.append(diffBtn, btnLocal, btnRemote);
        li.append(nameSpan, actionWrap);
        conflictList.appendChild(li);
      }
    }

    if (conflictApplyBtn) conflictApplyBtn.hidden = false;
  }

  conflictMergeBtn?.addEventListener("click", async () => {
    if (!activeConflict || !conflictList) return;
    if (!activeConflict.expectedSha) {
      setStatus(pushStatusEl, "No hay commit base previo; usá Actualizar remoto o Forzar igual.", "error");
      return;
    }
    const token = getGithubToken();
    if (!token) {
      setStatus(pushStatusEl, "Conectá tu Personal Access Token arriba para analizar la integración.", "error");
      return;
    }
    const conflictSnapshot = activeConflict;
    conflictMergeBtn.disabled = true;
    setStatus(pushStatusEl, "Analizando diferencias remotas frente a tus cambios locales…", "neutral");
    try {
      await onFlushPendingSaves?.();
      if (destroyed || activeConflict !== conflictSnapshot) return;
      const [diffFiles, localEntries, localPendingChanges] = await Promise.all([
        compareRemoteCommits({
          token,
          owner: conflictSnapshot.project.github.owner,
          repo: conflictSnapshot.project.github.repo,
          base: conflictSnapshot.expectedSha,
          head: conflictSnapshot.remoteSha
        }),
        getProjectEntries(conflictSnapshot.project.id),
        getPendingGithubChanges(conflictSnapshot.project.id)
      ]);
      if (destroyed || activeConflict !== conflictSnapshot) return;
      if (diffFiles?.compareMeta?.truncated || diffFiles?.compareMeta?.status === "diverged") {
        setStatus(
          pushStatusEl,
          diffFiles.compareMeta.status === "diverged"
            ? "La historia remota divergió (rebase o force-push remoto). Usá Actualizar remoto o Forzar envío."
            : "La comparación supera los 300 archivos de la API de GitHub. Usá Actualizar remoto para una sincronización íntegra.",
          "error"
        );
        return;
      }

      const classification = classifyRemotePullChanges({
        localEntries,
        localPendingChanges,
        remoteDiffFiles: diffFiles
      });
      activeMergeClassification = classification;
      renderConflictClassification(classification);

      const { conflicts } = classification;
      setStatus(
        pushStatusEl,
        conflicts.length > 0
          ? `Revisá ${conflicts.length} conflicto(s) abajo y tocá "Aplicar integración".`
          : 'Sin conflictos superpuestos. Tocá "Aplicar integración" para actualizar tu base.',
        conflicts.length > 0 ? "neutral" : "ok"
      );
    } catch (err) {
      setStatus(pushStatusEl, formatSafeErrorMessage(err, [token], "No se pudo preparar la integración."), "error");
    } finally {
      conflictMergeBtn.disabled = false;
    }
  }, listenOpts);

  conflictApplyBtn?.addEventListener("click", async () => {
    if (!activeConflict || !activeMergeClassification || isSyncBusy()) return;
    const targetProject = activeConflict.project;
    const currentBefore = getActiveProject();
    if (!currentBefore || currentBefore.id !== targetProject.id) {
      hideConflictBox();
      setStatus(pushStatusEl, "El proyecto activo cambió: volvé a verificar los cambios antes de integrar.", "error");
      return;
    }
    const targetToken = getGithubToken();
    if (!targetToken) {
      setStatus(pushStatusEl, "Conectá tu Personal Access Token arriba para aplicar la integración.", "error");
      return;
    }
    isPulling = true;
    conflictApplyBtn.disabled = true;
    setStatus(pushStatusEl, "Aplicando integración segura en el workspace…", "neutral");
    try {
      await onFlushPendingSaves?.();
      let remoteSha = activeConflict.remoteSha;
      let headAdvanced = false;
      try {
        const liveHeadSha = await fetchBranchHeadSha({
          token: targetToken,
          owner: targetProject.github.owner,
          repo: targetProject.github.repo,
          branch: targetProject.github.branch
        });
        if (liveHeadSha && liveHeadSha !== remoteSha) {
          remoteSha = liveHeadSha;
          activeConflict.remoteSha = liveHeadSha;
          headAdvanced = true;
        }
      } catch {
        // Si la verificación de HEAD no está disponible (p. ej. mock solo-compare), usar el remoteSha conocido
      }

      const priorChoices = new Map(
        (activeMergeClassification.conflicts || []).map((c) => [c.path, c.resolution || "keep-local"])
      );
      const [diffFiles, localEntries, freshPendingChanges] = await Promise.all([
        compareRemoteCommits({
          token: targetToken,
          owner: targetProject.github.owner,
          repo: targetProject.github.repo,
          base: activeConflict.expectedSha,
          head: remoteSha
        }),
        getProjectEntries(targetProject.id),
        getPendingGithubChanges(targetProject.id)
      ]);
      if (diffFiles?.compareMeta?.truncated || diffFiles?.compareMeta?.status === "diverged") {
        setStatus(
          pushStatusEl,
          "La historia remota divergió o supera los 300 archivos: usá Actualizar remoto antes de integrar.",
          "error"
        );
        return;
      }
      const freshClassification = classifyRemotePullChanges({
        localEntries,
        localPendingChanges: freshPendingChanges,
        remoteDiffFiles: diffFiles
      });
      const newlyEmerged = [];
      for (const c of freshClassification.conflicts) {
        if (priorChoices.has(c.path)) {
          c.resolution = priorChoices.get(c.path);
        } else {
          newlyEmerged.push(c.path);
        }
      }
      if (newlyEmerged.length > 0 || (headAdvanced && freshClassification.conflicts.length > 0)) {
        activeMergeClassification = freshClassification;
        renderConflictClassification(freshClassification);
        setStatus(
          pushStatusEl,
          newlyEmerged.length > 0
            ? `Apareció un nuevo conflicto en "${newlyEmerged[0]}": revisá la clasificación actualizada abajo antes de aplicar.`
            : `La rama remota avanzó a ${remoteSha.slice(0, 7)}: revisá los conflictos actualizados abajo antes de aplicar.`,
          "error"
        );
        return;
      }

      const currentAfterFetch = getActiveProject();
      if (destroyed || !currentAfterFetch || currentAfterFetch.id !== targetProject.id) {
        hideConflictBox();
        return;
      }

      const plan = await buildRemotePullPlan({
        project: targetProject,
        localEntries,
        classification: freshClassification,
        newCommitSha: remoteSha,
        fetchBlob: (blobSha, filePath) =>
          fetchSingleRepoBlob({
            token: targetToken,
            owner: targetProject.github.owner,
            repo: targetProject.github.repo,
            blobSha,
            path: filePath
          })
      });

      const currentBeforeApply = getActiveProject();
      if (destroyed || !currentBeforeApply || currentBeforeApply.id !== targetProject.id) {
        hideConflictBox();
        return;
      }

      const result = await applyRemotePullPlan(targetProject.id, plan);
      hideConflictBox();
      isPulling = false;
      await onProjectClonedOrSynced?.(result?.project?.id || targetProject.id);
      await refreshSyncPanel();
      setStatus(
        pushStatusEl,
        `Integración aplicada (${result.updatesCount} actualizado(s), ${result.deletionsCount} eliminado(s), ${result.keptLocalCount} conflicto(s) conservando local). Ya podés hacer Commit y Push.`,
        "ok"
      );
    } catch (err) {
      setStatus(pushStatusEl, formatSafeErrorMessage(err, [targetToken], "Error al aplicar la integración."), "error");
    } finally {
      isPulling = false;
      conflictApplyBtn.disabled = false;
    }
  }, listenOpts);

  btnNewBranch?.addEventListener("click", () => {
    if (newBranchBox) {
      newBranchBox.hidden = false;
      newBranchInput?.focus();
    }
  }, listenOpts);

  btnCancelBranch?.addEventListener("click", () => {
    if (newBranchBox) {
      newBranchBox.hidden = true;
      if (newBranchInput) newBranchInput.value = "";
    }
    if (branchStatusEl) branchStatusEl.hidden = true;
  }, listenOpts);

  newBranchInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      btnCreateBranch?.click();
    } else if (event.key === "Escape") {
      event.preventDefault();
      btnCancelBranch?.click();
    }
  }, listenOpts);

  btnCreateBranch?.addEventListener("click", async () => {
    if (isSyncBusy()) return;
    const project = getActiveProject();
    if (!project || !project.github) return;
    const branchName = String(newBranchInput?.value || "").trim().replace(/^refs\/heads\//, "");
    if (!branchName) {
      showBranchStatus("Escribí un nombre para la nueva rama.");
      return;
    }
    if (!project.github.commitSha) {
      showBranchStatus("El repositorio aún no tiene commits base; hacé un primer Commit antes de crear ramas.");
      return;
    }
    const token = getGithubToken();
    if (!token) {
      showBranchStatus("Conectá tu token de GitHub antes de crear ramas.");
      return;
    }

    isSwitchingBranch = true;
    if (btnCreateBranch) btnCreateBranch.disabled = true;
    showBranchStatus(`Creando rama "${branchName}" en GitHub…`);

    try {
      await onFlushPendingSaves?.();
      const createdBranch = await createRepoBranch({
        token,
        owner: project.github.owner,
        repo: project.github.repo,
        branchName,
        fromSha: project.github.commitSha
      });
      const cleanBranchName = createdBranch?.name || branchName;
      const migrated = await migrateGithubProjectBranch(
        project.id,
        cleanBranchName,
        createdBranch?.commitSha || project.github.commitSha || null
      );
      if (newBranchBox) {
        newBranchBox.hidden = true;
        if (newBranchInput) newBranchInput.value = "";
      }
      hideConflictBox();
      historyPanel.reset();
      isSwitchingBranch = false;
      await onProjectClonedOrSynced?.(migrated.id);
      showBranchStatus(`Rama "${cleanBranchName}" creada y activa.`);
      await refreshSyncPanel();
    } catch (err) {
      showBranchStatus(formatSafeErrorMessage(err, [token], "Error al crear la rama"));
    } finally {
      isSwitchingBranch = false;
      if (btnCreateBranch) btnCreateBranch.disabled = false;
    }
  }, listenOpts);

  syncBranchSelect?.addEventListener("change", async () => {
    const project = getActiveProject();
    if (!project || !project.github) return;
    if (isSyncBusy()) {
      syncBranchSelect.value = project.github.branch;
      return;
    }
    const prevBranch = project.github.branch;
    const chosen = syncBranchSelect.value;
    if (!chosen || chosen === prevBranch) return;

    // Bloquear selector ANTES del primer await para evitar cambios concurrentes de rama.
    isSwitchingBranch = true;
    syncBranchSelect.disabled = true;
    const token = getGithubToken();

    try {
      await onFlushPendingSaves?.();
      const pendingChanges = await getPendingGithubChanges(project.id);
      if (pendingChanges.length > 0) {
        syncBranchSelect.value = prevBranch;
        setStatus(
          pushStatusEl,
          `Tenés ${pendingChanges.length} cambio(s) locales pendientes en "${prevBranch}". Hacé commit/push o creá una nueva rama (+) para no mezclar bases.`,
          "error"
        );
        return;
      }

      const { owner, repo } = project.github;
      setStatus(pushStatusEl, `Cambiando y sincronizando rama "${chosen}" desde GitHub…`, "neutral");
      const { updated, wasTruncated } = await syncRemoteBranchSnapshot({
        token,
        owner,
        repo,
        branch: chosen,
        offlineCached: project.offlineCached
      });
      hideConflictBox();
      historyPanel.reset();
      isSwitchingBranch = false;
      await onProjectClonedOrSynced?.(updated.id);
      await refreshSyncPanel();
      if (wasTruncated) {
        setStatus(
          pushStatusEl,
          `Rama "${chosen}" cargada, pero el árbol remoto fue truncado por GitHub (>100.000 entradas).`,
          "error"
        );
      } else {
        setStatus(pushStatusEl, `Rama activa cambiada a "${chosen}".`, "ok");
      }
    } catch (error) {
      syncBranchSelect.value = prevBranch;
      setStatus(pushStatusEl, formatSafeErrorMessage(error, [token], "No se pudo cambiar de rama."), "error");
    } finally {
      isSwitchingBranch = false;
      syncBranchSelect.disabled = false;
    }
  }, listenOpts);

  async function connectAndLoadRepos(token, expectedSeq = authConnectSeq) {
    if (connectBtn) connectBtn.disabled = true;
    setStatus(authMsgEl, "Verificando cuenta y repositorios en GitHub…", "neutral");
    try {
      const user = await fetchGithubUser(token);
      if (expectedSeq !== authConnectSeq || getGithubToken() !== token) return;
      const repos = await fetchUserRepositories(token);
      if (expectedSeq !== authConnectSeq || getGithubToken() !== token) return;
      reposCache = Array.isArray(repos) ? repos : [];
      connectedUserLogin = user?.login || connectedUserLogin || "";
      isSessionConnected = true;
      onReposListChanged?.(reposCache);
      applyConnectedSessionUi(connectedUserLogin, reposCache);
      localBackupPanel.refreshGistList();

      if (reposCache.length > 0) {
        if (manualRepoInput) manualRepoInput.value = reposCache[0].full_name;
        await loadBranchesForRepo(reposCache[0].full_name, reposCache[0].default_branch);
      }
    } catch (error) {
      if (error?.status === 401 || error?.credentialRejected) {
        isSessionConnected = false;
        setStatus(authMsgEl, INVALID_TOKEN_MSG, "error");
        showTokenWarning("Tu token de GitHub venció o fue revocado. Conectá uno nuevo para ver tus repos y hacer push.");
      } else {
        setStatus(authMsgEl, formatSafeErrorMessage(error, [token], "Token inválido o sin permisos."), "error");
      }
    } finally {
      if (connectBtn) connectBtn.disabled = checkAuthLockout("github").locked;
    }
  }

  async function loadBranchesForRepo(fullName, preferredBranch) {
    const parsed = parseRepoFullName(fullName);
    if (!parsed || !branchSelect) return;

    const seq = ++branchesRequestSeq;
    branchSelect.disabled = true;
    branchSelect.innerHTML = '<option value="">Cargando ramas…</option>';
    const token = getGithubToken();
    try {
      const branches = await fetchRepositoryBranches(token, parsed.owner, parsed.repo);
      if (seq !== branchesRequestSeq) return;
      branchSelect.innerHTML = "";
      for (const b of branches) {
        const opt = document.createElement("option");
        opt.value = b.name;
        opt.textContent = b.name;
        branchSelect.appendChild(opt);
      }
      if (preferredBranch && branches.some((b) => b.name === preferredBranch)) {
        branchSelect.value = preferredBranch;
      }
    } catch (err) {
      if (seq !== branchesRequestSeq) return;
      const errStatus = Number(err?.status) || 0;
      const isAuthOrRateOrServerErr =
        errStatus === 401 ||
        errStatus === 403 ||
        errStatus === 429 ||
        errStatus >= 500 ||
        Boolean(err?.credentialRejected);
      if (isAuthOrRateOrServerErr) {
        branchSelect.innerHTML = '<option value="">Error al cargar ramas</option>';
        setStatus(
          cloneStatusEl,
          formatSafeErrorMessage(err, [token], "No se pudieron cargar las ramas del repositorio."),
          "error"
        );
      } else {
        branchSelect.innerHTML = '<option value="main">main</option><option value="master">master</option>';
      }
    } finally {
      if (seq === branchesRequestSeq) {
        branchSelect.disabled = false;
      }
    }
  }

  async function refreshSyncPanel() {
    const seq = ++syncPanelRequestSeq;
    const project = getActiveProject();
    if (!project || project.kind !== "github" || !project.github) {
      if (syncSection) syncSection.hidden = true;
      renderedHistoryRepoKey = "";
      historyPanel.reset();
      localBackupPanel.setSectionVisible(true, project);
      await refreshTopbarBadge();
      return;
    }

    const nextHistoryRepoKey = `${project.github.owner}/${project.github.repo}@${project.github.branch || ""}`;
    if (nextHistoryRepoKey !== renderedHistoryRepoKey) {
      renderedHistoryRepoKey = nextHistoryRepoKey;
      historyPanel.reset();
    }

    localBackupPanel.setSectionVisible(false);
    if (syncSection) syncSection.hidden = false;
    if (syncRepoTitle) {
      syncRepoTitle.textContent = `${project.github.owner}/${project.github.repo} (${project.github.branch})`;
    }

    if (syncBranchSelect) {
      const renderFallbackBranchOption = () => {
        syncBranchSelect.textContent = "";
        const opt = document.createElement("option");
        opt.value = project.github.branch || "main";
        opt.textContent = project.github.branch || "main";
        opt.selected = true;
        syncBranchSelect.appendChild(opt);
      };

      // Limpiar inmediatamente las ramas de un repo anterior mientras llegan las nuevas
      renderFallbackBranchOption();
      const token = getGithubToken();
      if (token && project.github.owner && project.github.repo) {
        fetchRepositoryBranches(token, project.github.owner, project.github.repo)
          .then((branches) => {
            if (seq !== syncPanelRequestSeq) return;
            if (!Array.isArray(branches) || branches.length === 0) {
              renderFallbackBranchOption();
              return;
            }
            syncBranchSelect.textContent = "";
            let hasActiveBranch = false;
            for (const b of branches) {
              const opt = document.createElement("option");
              opt.value = b.name;
              opt.textContent = b.name;
              if (b.name === project.github.branch) {
                opt.selected = true;
                hasActiveBranch = true;
              }
              syncBranchSelect.appendChild(opt);
            }
            if (!hasActiveBranch && project.github.branch) {
              const activeOpt = document.createElement("option");
              activeOpt.value = project.github.branch;
              activeOpt.textContent = project.github.branch;
              activeOpt.selected = true;
              syncBranchSelect.appendChild(activeOpt);
            }
          })
          .catch(() => {
            if (seq !== syncPanelRequestSeq) return;
            renderFallbackBranchOption();
          });
      }
    }

    const changes = await getPendingGithubChanges(project.id);
    if (seq !== syncPanelRequestSeq) return;

    if (renderedSyncProjectId !== project.id) {
      selectedCommitPaths.clear();
      knownCommitPaths = new Set();
      renderedSyncProjectId = project.id;
    }

    const currentPathSet = new Set(changes.map((c) => c.path));
    for (const existing of [...selectedCommitPaths]) {
      if (!currentPathSet.has(existing)) selectedCommitPaths.delete(existing);
    }
    for (const c of changes) {
      if (!knownCommitPaths.has(c.path)) {
        selectedCommitPaths.add(c.path);
      }
    }
    knownCommitPaths = currentPathSet;

    const updatePushButtonState = () => {
      const selectedCount = changes.filter((c) => selectedCommitPaths.has(c.path)).length;
      if (pushBtn) {
        pushBtn.disabled = selectedCount === 0;
        const labelSpan = pushBtn.querySelector("span:last-child");
        if (labelSpan) {
          labelSpan.textContent =
            changes.length > 0 && selectedCount < changes.length
              ? `Commit y Push (${selectedCount}/${changes.length})`
              : "Commit y Push a GitHub";
        }
      }
      if (conflictForceBtn) {
        conflictForceBtn.disabled = selectedCount === 0 || isSyncBusy();
      }
    };

    const statusMap = {
      added: { label: "Nuevo", cls: "is-added" },
      modified: { label: "Editado", cls: "is-modified" },
      deleted: { label: "Borrado", cls: "is-deleted" }
    };

    const openChangesDiff = (initialIndex = 0) => {
      const diffItems = changes.map((item) => {
        const meta = Object.hasOwn(statusMap, item.status) ? statusMap[item.status] : statusMap.modified;
        const binSizeHint =
          item.isBinary && typeof item.base64 === "string"
            ? ` (${item.base64.length} caracteres Base64)`
            : "";
        return {
          path: item.path,
          badge: meta.label,
          oldCode: item.isBinary
            ? (item.status === "added" ? "" : "[Archivo binario anterior]")
            : (item.baseContent || ""),
          newCode: item.status === "deleted"
            ? ""
            : (item.isBinary ? `[Archivo binario actual${binSizeHint}]` : (item.content || ""))
        };
      });
      if (typeof onOpenMultiDiff === "function" && diffItems.length > 0) {
        onOpenMultiDiff({
          title: "Revisión pre-commit",
          items: diffItems,
          initialIndex
        });
      } else {
        const target = diffItems[initialIndex] || diffItems[0];
        if (target) {
          onOpenDiff?.({
            title: `Cambios en ${target.path}`,
            oldCode: target.oldCode,
            newCode: target.newCode
          });
        }
      }
    };

    if (changesListEl) {
      changesListEl.innerHTML = "";
      if (changes.length === 0) {
        const emptyLi = document.createElement("li");
        emptyLi.className = "gh-change-item";
        emptyLi.textContent = "Todo al día con el último commit descargado.";
        changesListEl.appendChild(emptyLi);
      } else {
        if (changes.length > 1) {
          const summaryLi = document.createElement("li");
          summaryLi.className = "gh-change-item gh-change-summary";
          const selectAllLabel = document.createElement("label");
          selectAllLabel.className = "gh-change-select-label";
          const selectAllCb = document.createElement("input");
          selectAllCb.type = "checkbox";
          selectAllCb.className = "gh-change-check";
          selectAllCb.checked = selectedCommitPaths.size === changes.length;
          selectAllCb.indeterminate = selectedCommitPaths.size > 0 && selectedCommitPaths.size < changes.length;
          const selectAllText = document.createElement("span");
          selectAllText.textContent = `Seleccionar todo (${selectedCommitPaths.size}/${changes.length})`;
          selectAllCb.addEventListener("change", () => {
            if (selectAllCb.checked) {
              changes.forEach((c) => selectedCommitPaths.add(c.path));
            } else {
              selectedCommitPaths.clear();
            }
            selectAllCb.indeterminate = false;
            selectAllText.textContent = `Seleccionar todo (${selectedCommitPaths.size}/${changes.length})`;
            changesListEl.querySelectorAll(".gh-change-item:not(.gh-change-summary) .gh-change-check").forEach((cb) => {
              cb.checked = selectAllCb.checked;
            });
            updatePushButtonState();
          });
          selectAllLabel.append(selectAllCb, selectAllText);

          const reviewAllBtn = document.createElement("button");
          reviewAllBtn.type = "button";
          reviewAllBtn.className = "btn btn-ghost btn-sm";
          reviewAllBtn.innerHTML = `${icon("gitCompare")}<span>Revisar todo</span>`;
          reviewAllBtn.addEventListener("click", () => openChangesDiff(0));

          summaryLi.append(selectAllLabel, reviewAllBtn);
          changesListEl.appendChild(summaryLi);
        }

        changes.forEach((ch, idx) => {
          const li = document.createElement("li");
          li.className = "gh-change-item";
          const st = Object.hasOwn(statusMap, ch.status) ? statusMap[ch.status] : statusMap.modified;

          const leftWrap = document.createElement("label");
          leftWrap.className = "gh-change-select-label";
          const checkbox = document.createElement("input");
          checkbox.type = "checkbox";
          checkbox.className = "gh-change-check";
          checkbox.checked = selectedCommitPaths.has(ch.path);
          checkbox.setAttribute("aria-label", `Incluir ${ch.path} en el commit`);
          checkbox.addEventListener("change", () => {
            if (checkbox.checked) {
              selectedCommitPaths.add(ch.path);
            } else {
              selectedCommitPaths.delete(ch.path);
            }
            updatePushButtonState();
            const masterCb = changesListEl.querySelector(".gh-change-summary .gh-change-check");
            const masterTxt = changesListEl.querySelector(".gh-change-summary .gh-change-select-label span");
            if (masterCb) {
              masterCb.checked = selectedCommitPaths.size === changes.length;
              masterCb.indeterminate = selectedCommitPaths.size > 0 && selectedCommitPaths.size < changes.length;
            }
            if (masterTxt) {
              masterTxt.textContent = `Seleccionar todo (${selectedCommitPaths.size}/${changes.length})`;
            }
          });

          const pathSpan = document.createElement("span");
          pathSpan.className = "code-font gh-change-path";
          pathSpan.textContent = ch.path;
          leftWrap.append(checkbox, pathSpan);

          const rightWrap = document.createElement("div");
          rightWrap.className = "gh-change-actions";

          const diffBtn = document.createElement("button");
          diffBtn.type = "button";
          diffBtn.className = "btn btn-ghost btn-sm";
          diffBtn.innerHTML = `${icon("gitCompare")}<span>Diff</span>`;
          diffBtn.addEventListener("click", () => openChangesDiff(idx));

          const discardBtn = document.createElement("button");
          discardBtn.type = "button";
          discardBtn.className = "btn btn-ghost btn-sm gh-discard-btn";
          discardBtn.title = `Descartar cambios locales de ${ch.path}`;
          discardBtn.innerHTML = `${icon("undo")}<span>Descartar</span>`;
          discardBtn.addEventListener("click", async () => {
            const msg = ch.status === "added"
              ? `¿Eliminar el archivo nuevo "${ch.path}"? Esta acción no se puede deshacer.`
              : `¿Descartar los cambios locales en "${ch.path}" y volver al estado del último commit?`;
            const confirmed = typeof onRequestConfirm === "function"
              ? await onRequestConfirm({
                  title: "Descartar cambios locales",
                  message: msg,
                  confirmText: "Descartar",
                  danger: true
                })
              : (typeof window !== "undefined" && typeof window.confirm === "function" ? window.confirm(msg) : false);
            if (!confirmed) return;
            discardBtn.disabled = true;
            try {
              await onFlushPendingSaves?.();
              const res = await discardEntryChange(project.id, ch.path);
              if (res?.discarded) {
                selectedCommitPaths.delete(ch.path);
                await onDiscardLocalChange?.(project.id, ch.path, ch.status);
                await refreshSyncPanel();
                setStatus(pushStatusEl, `Cambios descartados en ${ch.path}.`, "ok");
              }
            } catch (err) {
              setStatus(pushStatusEl, formatSafeErrorMessage(err, [getGithubToken()], "No se pudieron descartar los cambios."), "error");
            } finally {
              discardBtn.disabled = false;
            }
          });

          const tagSpan = document.createElement("span");
          tagSpan.className = `gh-change-tag ${st.cls}`;
          tagSpan.textContent = st.label;

          rightWrap.append(diffBtn, discardBtn, tagSpan);
          li.append(leftWrap, rightWrap);
          changesListEl.appendChild(li);
        });
      }
    }

    updatePushButtonState();

    await refreshTopbarBadge(changes.length);
  }

  async function refreshTopbarBadge(precomputedCount) {
    if (!topbarRepoLabel) return;
    const seq = ++badgeRequestSeq;
    const project = getActiveProject();
    if (!project || project.kind !== "github") {
      topbarRepoLabel.textContent = "Repositorio";
      openDialogBtn?.classList.remove("has-pending-commits");
      return;
    }
    const count =
      typeof precomputedCount === "number"
        ? precomputedCount
        : await countPendingGithubChanges(project.id);
    if (seq !== badgeRequestSeq) return;

    topbarRepoLabel.textContent = count > 0 ? `Commit (${count})` : "Repositorio";
    if (count > 0) {
      openDialogBtn?.classList.add("has-pending-commits");
    } else {
      openDialogBtn?.classList.remove("has-pending-commits");
    }
  }

  async function syncExplorerReposInBackground() {
    const token = getGithubToken();
    if (!token) {
      onReposListChanged?.([]);
      return;
    }

    const cached = getCachedUserRepositories();
    if (cached.length > 0) {
      reposCache = cached;
      onReposListChanged?.(cached);
    }
    const cachedUser = getCachedGithubUserLogin();
    if (cachedUser) {
      connectedUserLogin = cachedUser;
      isSessionConnected = true;
      applyConnectedSessionUi(cachedUser, reposCache);
    }

    try {
      const liveUser = await fetchGithubUser(token);
      if (destroyed || getGithubToken() !== token) return;
      const liveRepos = await fetchUserRepositories(token);
      if (destroyed || getGithubToken() !== token) return;
      if (liveUser?.login) {
        connectedUserLogin = liveUser.login;
        isSessionConnected = true;
      }
      if (Array.isArray(liveRepos)) {
        reposCache = liveRepos;
        onReposListChanged?.(liveRepos);
      }
      applyConnectedSessionUi(connectedUserLogin, reposCache);
      hideTokenWarning();
    } catch (error) {
      if (destroyed || getGithubToken() !== token) return;
      if (error?.status === 401 || error?.credentialRejected) {
        isSessionConnected = false;
        // El token guardado dejó de funcionar: avisar ahora y no recién al intentar el push.
        showTokenWarning("Tu token de GitHub venció o fue revocado. Conectá uno nuevo para ver tus repos y hacer push.");
      }
      // Sin conexión: silencioso, se mantienen los repositorios cacheados localmente
    }
  }

  return {
    refreshTopbarBadge,
    syncExplorerReposInBackground,
    destroy() {
      destroyed = true;
      authConnectSeq += 1;
      branchesRequestSeq += 1;
      syncPanelRequestSeq += 1;
      badgeRequestSeq += 1;
      window.clearTimeout(pullConfirmTimer);
      window.clearTimeout(openConfirmTimer);
      window.clearTimeout(lockoutUiTimer);
      window.clearTimeout(reconnectFocusTimer);
      lockoutUiTimer = 0;
      reconnectFocusTimer = 0;
      localBackupPanel?.destroy?.();
      historyPanel?.destroy?.();
      listenerController?.abort();
    }
  };
}
