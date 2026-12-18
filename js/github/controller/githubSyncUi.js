import { icon } from "../../ui/icons.js";
import { maskCredentialPreview } from "../../security/credentialGuard.js";
import { setGithubStatus as setStatus } from "../githubLocalBackupPanel.js";

export const CHANGE_STATUS_MAP = {
  added: { label: "Nuevo", cls: "is-added" },
  modified: { label: "Editado", cls: "is-modified" },
  deleted: { label: "Borrado", cls: "is-deleted" }
};

function getChangeStatusMeta(status) {
  return Object.hasOwn(CHANGE_STATUS_MAP, status) ? CHANGE_STATUS_MAP[status] : CHANGE_STATUS_MAP.modified;
}

export function applyConnectedSessionUi(login, repos, { userStatusEl, authMsgEl, repoSelect, manualRepoInput }) {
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

export function resetPullButtonUi(pullBtn) {
  if (!pullBtn) return;
  pullBtn.className = "btn btn-ghost btn-sm";
  pullBtn.innerHTML = `${icon("refreshCw")}<span>Actualizar remoto</span>`;
}

export function resetOpenButtonsUi(openLiveBtn, cloneBtn) {
  if (openLiveBtn) {
    openLiveBtn.className = "btn";
    openLiveBtn.innerHTML = `${icon("folderOpen")}<span>Abrir sin descargar</span>`;
  }
  if (cloneBtn) {
    cloneBtn.className = "btn";
    cloneBtn.innerHTML = `${icon("cloudDownload")}<span>Guardar copia offline</span>`;
  }
}

export function syncTokenPlaceholder(tokenInput, storedToken) {
  if (!tokenInput) return;
  tokenInput.value = "";
  tokenInput.placeholder = storedToken
    ? `Token guardado (${maskCredentialPreview(storedToken)}) — pegá otro para reemplazar`
    : "github_pat_…";
}

export function showBranchStatus(branchStatusEl, text) {
  if (!branchStatusEl) return;
  branchStatusEl.hidden = false;
  branchStatusEl.textContent = text;
}

export function renderSingleBranchOption(selectEl, branchName) {
  if (!selectEl) return;
  const label = branchName || "main";
  selectEl.textContent = "";
  const opt = document.createElement("option");
  opt.value = label;
  opt.textContent = label;
  opt.selected = true;
  selectEl.appendChild(opt);
}

export function renderRepoBranchOptions(branchSelect, branches, preferredBranch) {
  if (!branchSelect) return;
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
}

export function renderSyncBranchOptions(syncBranchSelect, branches, activeBranch) {
  if (!syncBranchSelect) return;
  if (!Array.isArray(branches) || branches.length === 0) {
    renderSingleBranchOption(syncBranchSelect, activeBranch);
    return;
  }
  syncBranchSelect.textContent = "";
  let hasActiveBranch = false;
  for (const b of branches) {
    const opt = document.createElement("option");
    opt.value = b.name;
    opt.textContent = b.name;
    if (b.name === activeBranch) {
      opt.selected = true;
      hasActiveBranch = true;
    }
    syncBranchSelect.appendChild(opt);
  }
  if (!hasActiveBranch && activeBranch) {
    const activeOpt = document.createElement("option");
    activeOpt.value = activeBranch;
    activeOpt.textContent = activeBranch;
    activeOpt.selected = true;
    syncBranchSelect.appendChild(activeOpt);
  }
}

export function formatFetchedForDiff(fetched) {
  if (fetched && typeof fetched === "object" && fetched.isBinary) {
    return `[Archivo binario (${(fetched.base64 || "").length} caracteres Base64)]`;
  }
  return String(fetched ?? "");
}

export function formatConflictBannerMessage(expectedSha, remoteSha) {
  const baseShort = (expectedSha || "inicial").slice(0, 7);
  const remoteShort = (remoteSha || "").slice(0, 7);
  return `Push bloqueado: GitHub avanzó a ${remoteShort} desde tu última versión (${baseShort}). Podés traer e integrar cambios sin perder los tuyos, inspeccionar el Diff o forzar el envío.`;
}

function createDiffPreviewButton(file, onOpenDiffPreview) {
  const viewBtn = document.createElement("button");
  viewBtn.type = "button";
  viewBtn.className = "btn btn-ghost btn-sm";
  viewBtn.innerHTML = `${icon("gitCompare")}<span>Diff</span>`;
  viewBtn.addEventListener("click", () => onOpenDiffPreview(file));
  return viewBtn;
}

export function renderConflictDiffFiles(conflictList, diffFiles, onOpenDiffPreview) {
  if (!conflictList) return;
  conflictList.innerHTML = "";
  conflictList.hidden = false;
  if (diffFiles.length === 0) {
    const li = document.createElement("li");
    li.className = "gh-change-item";
    li.textContent = "No se detectaron diferencias en archivos de texto.";
    conflictList.appendChild(li);
    return;
  }
  for (const file of diffFiles) {
    const li = document.createElement("li");
    li.className = "gh-change-item";
    const nameSpan = document.createElement("span");
    nameSpan.className = "code-font gh-change-path";
    nameSpan.textContent = file.path;

    const actionWrap = document.createElement("div");
    actionWrap.className = "gh-change-actions";

    const viewBtn = createDiffPreviewButton(file, onOpenDiffPreview);
    const tag = document.createElement("span");
    tag.className = `gh-change-tag ${file.status === "added" ? "is-added" : file.status === "removed" ? "is-deleted" : "is-modified"}`;
    tag.textContent = file.status;

    actionWrap.append(viewBtn, tag);
    li.append(nameSpan, actionWrap);
    conflictList.appendChild(li);
  }
}

export function renderConflictClassificationList({
  conflictList,
  conflictApplyBtn,
  classification,
  onOpenDiffPreview
}) {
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

      const diffBtn = createDiffPreviewButton(conflict, onOpenDiffPreview);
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

export function buildPreCommitDiffItems(changes) {
  return changes.map((item) => {
    const meta = getChangeStatusMeta(item.status);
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
}

export function updatePushActionButtons({ pushBtn, conflictForceBtn, changes, selectedCommitPaths, isSyncBusy }) {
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
}

export function renderPendingChangesList({
  changesListEl,
  changes,
  selectedCommitPaths,
  onSelectionChange,
  onOpenChangesDiff,
  onDiscardChange
}) {
  if (!changesListEl) return;
  changesListEl.innerHTML = "";
  if (changes.length === 0) {
    const emptyLi = document.createElement("li");
    emptyLi.className = "gh-change-item";
    emptyLi.textContent = "Todo al día con el último commit descargado.";
    changesListEl.appendChild(emptyLi);
    return;
  }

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
      onSelectionChange();
    });
    selectAllLabel.append(selectAllCb, selectAllText);

    const reviewAllBtn = document.createElement("button");
    reviewAllBtn.type = "button";
    reviewAllBtn.className = "btn btn-ghost btn-sm";
    reviewAllBtn.innerHTML = `${icon("gitCompare")}<span>Revisar todo</span>`;
    reviewAllBtn.addEventListener("click", () => onOpenChangesDiff(0));

    summaryLi.append(selectAllLabel, reviewAllBtn);
    changesListEl.appendChild(summaryLi);
  }

  changes.forEach((ch, idx) => {
    const li = document.createElement("li");
    li.className = "gh-change-item";
    const st = getChangeStatusMeta(ch.status);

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
      onSelectionChange();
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
    diffBtn.addEventListener("click", () => onOpenChangesDiff(idx));

    const discardBtn = document.createElement("button");
    discardBtn.type = "button";
    discardBtn.className = "btn btn-ghost btn-sm gh-discard-btn";
    discardBtn.title = `Descartar cambios locales de ${ch.path}`;
    discardBtn.innerHTML = `${icon("undo")}<span>Descartar</span>`;
    discardBtn.addEventListener("click", () => void onDiscardChange(ch, discardBtn));

    const tagSpan = document.createElement("span");
    tagSpan.className = `gh-change-tag ${st.cls}`;
    tagSpan.textContent = st.label;

    rightWrap.append(diffBtn, discardBtn, tagSpan);
    li.append(leftWrap, rightWrap);
    changesListEl.appendChild(li);
  });
}

export function updateTopbarRepoBadge({ topbarRepoLabel, openDialogBtn, isGithubProject, count }) {
  if (!topbarRepoLabel) return;
  if (!isGithubProject) {
    topbarRepoLabel.textContent = "Repositorio";
    openDialogBtn?.classList?.remove("has-pending-commits");
    openDialogBtn?.removeAttribute?.("data-pending-count");
    return;
  }
  const safeCount = Math.max(0, Number(count) || 0);
  topbarRepoLabel.textContent = safeCount > 0 ? `Commit (${safeCount})` : "Repositorio";
  if (safeCount > 0) {
    openDialogBtn?.classList?.add("has-pending-commits");
    openDialogBtn?.setAttribute?.("data-pending-count", safeCount > 99 ? "99+" : String(safeCount));
  } else {
    openDialogBtn?.classList?.remove("has-pending-commits");
    openDialogBtn?.removeAttribute?.("data-pending-count");
  }
}
