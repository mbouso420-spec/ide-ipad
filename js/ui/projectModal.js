import { PROJECT_TEMPLATES } from "../storage/workspaceDb.js";
import { keyboardRouter } from "./keyboardRouter.js";
import { t } from "../i18n/i18n.js";

/**
 * Controlador del modal selector de plantillas para crear proyectos locales nuevos.
 */
export function initProjectModal({ onCreateProject } = {}) {
  const dialog = typeof document !== "undefined" ? document.getElementById("project-template-dialog") : null;
  const form = typeof document !== "undefined" ? document.getElementById("project-template-form") : null;
  const nameInput = typeof document !== "undefined" ? document.getElementById("project-template-name") : null;
  const gridEl = typeof document !== "undefined" ? document.getElementById("project-template-grid") : null;
  const closeBtn = typeof document !== "undefined" ? document.getElementById("btn-close-project-template") : null;
  const cancelBtn = typeof document !== "undefined" ? document.getElementById("btn-cancel-project-template") : null;
  const submitBtn = typeof document !== "undefined" ? document.getElementById("btn-submit-project-template") : null;

  const listenerController = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = listenerController ? { signal: listenerController.signal } : undefined;

  let selectedTemplateId = PROJECT_TEMPLATES[0]?.id || "web";
  let isSubmitting = false;
  let focusTimer = null;

  const syncSelectedTemplateCards = () => {
    if (!gridEl) return;
    const cards = gridEl.querySelectorAll(".template-card");
    for (const card of cards) {
      const isSelected = card.dataset.templateId === selectedTemplateId;
      card.classList.toggle("is-selected", isSelected);
      card.setAttribute("aria-checked", isSelected ? "true" : "false");
      card.setAttribute("tabindex", isSelected ? "0" : "-1");
    }
  };

  gridEl?.addEventListener("click", (event) => {
    const target = event.target?.closest?.(".template-card");
    if (!target || !target.dataset?.templateId) return;
    selectedTemplateId = target.dataset.templateId;
    syncSelectedTemplateCards();
  }, listenOpts);

  gridEl?.addEventListener("keydown", (event) => {
    const key = event?.key;
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(key)) return;
    const cards = Array.from(gridEl.querySelectorAll(".template-card"));
    if (cards.length === 0) return;
    const currentIdx = Math.max(0, cards.indexOf(event.target?.closest?.(".template-card")));
    let nextIdx = currentIdx;
    if (key === "ArrowRight" || key === "ArrowDown") {
      nextIdx = (currentIdx + 1) % cards.length;
    } else if (key === "ArrowLeft" || key === "ArrowUp") {
      nextIdx = (currentIdx - 1 + cards.length) % cards.length;
    } else if (key === "Home") {
      nextIdx = 0;
    } else if (key === "End") {
      nextIdx = cards.length - 1;
    }
    event.preventDefault();
    const nextCard = cards[nextIdx];
    if (nextCard?.dataset?.templateId) {
      selectedTemplateId = nextCard.dataset.templateId;
      syncSelectedTemplateCards();
      nextCard.focus?.();
    }
  }, listenOpts);

  const renderTemplates = (force = false) => {
    if (!gridEl) return;
    if (!force && gridEl.children.length === PROJECT_TEMPLATES.length) {
      syncSelectedTemplateCards();
      return;
    }
    gridEl.innerHTML = "";
    const frag = typeof document.createDocumentFragment === "function" ? document.createDocumentFragment() : null;
    for (const tpl of PROJECT_TEMPLATES) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = `template-card${tpl.id === selectedTemplateId ? " is-selected" : ""}`;
      card.setAttribute("role", "radio");
      card.setAttribute("aria-checked", tpl.id === selectedTemplateId ? "true" : "false");
      card.setAttribute("tabindex", tpl.id === selectedTemplateId ? "0" : "-1");
      card.dataset.templateId = tpl.id;

      const nameKey = `project.tpl.${tpl.id}.name`;
      const descKey = `project.tpl.${tpl.id}.desc`;
      const translatedName = t(nameKey);
      const translatedDesc = t(descKey);

      const title = document.createElement("span");
      title.className = "template-card-title";
      title.textContent = translatedName !== nameKey ? translatedName : tpl.name;

      const desc = document.createElement("span");
      desc.className = "template-card-desc";
      desc.textContent = translatedDesc !== descKey ? translatedDesc : tpl.description;

      const filesWrap = document.createElement("span");
      filesWrap.className = "template-card-files code-font";
      filesWrap.textContent = Array.isArray(tpl.filesPreview) ? tpl.filesPreview.join(" · ") : "";

      card.append(title, desc, filesWrap);
      (frag || gridEl).appendChild(card);
    }
    if (frag) gridEl.appendChild(frag);
  };

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("studio:language-change", () => renderTemplates(true), listenOpts);
  }

  const close = () => {
    if (focusTimer !== null) {
      clearTimeout(focusTimer);
      focusTimer = null;
    }
    keyboardRouter.popModal("project-template-dialog");
    if (dialog?.open) dialog.close();
  };

  closeBtn?.addEventListener("click", close, listenOpts);
  cancelBtn?.addEventListener("click", close, listenOpts);
  dialog?.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  }, listenOpts);
  dialog?.addEventListener("close", () => {
    if (dialog.open) return;
    if (focusTimer !== null) {
      clearTimeout(focusTimer);
      focusTimer = null;
    }
    keyboardRouter.popModal("project-template-dialog");
  }, listenOpts);

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    const cleanName = String(nameInput?.value || "").trim();
    if (!cleanName) {
      nameInput?.focus();
      return;
    }
    isSubmitting = true;
    if (submitBtn) submitBtn.disabled = true;
    try {
      await onCreateProject?.(cleanName, selectedTemplateId);
      close();
    } finally {
      isSubmitting = false;
      if (submitBtn) submitBtn.disabled = false;
    }
  }, listenOpts);

  function open(defaultTemplateId = null) {
    if (!dialog) return;
    if (defaultTemplateId && PROJECT_TEMPLATES.some((t) => t.id === defaultTemplateId)) {
      selectedTemplateId = defaultTemplateId;
    } else if (!selectedTemplateId) {
      selectedTemplateId = PROJECT_TEMPLATES[0]?.id || "web";
    }
    if (nameInput) nameInput.value = "";
    renderTemplates();
    if (!dialog.open) {
      dialog.showModal();
    }
    keyboardRouter.pushModal({
      id: "project-template-dialog",
      blockGlobalShortcuts: true,
      onEscape: () => close()
    });
    if (focusTimer !== null) {
      clearTimeout(focusTimer);
    }
    focusTimer = setTimeout(() => {
      focusTimer = null;
      nameInput?.focus();
    }, 30);
  }

  return {
    open,
    destroy() {
      if (focusTimer !== null) {
        clearTimeout(focusTimer);
        focusTimer = null;
      }
      keyboardRouter.popModal("project-template-dialog");
      listenerController?.abort();
    }
  };
}
