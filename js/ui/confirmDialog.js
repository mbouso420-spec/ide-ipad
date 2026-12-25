import { keyboardRouter } from "./keyboardRouter.js";
import { t } from "../i18n/i18n.js";

let activeConfirmDismiss = null;

/**
 * Muestra un diálogo de confirmación accesible (#confirm-dialog) sin popups nativos bloqueantes,
 * con respaldo a `window.confirm` si el diálogo no existe en el DOM.
 */
export function showConfirmDialog({
  title,
  message,
  confirmText = t("common.confirm"),
  confirmVariant = "btn-primary",
  onConfirm,
  onCancel: onCancelCb
}) {
  const dialog = typeof document !== "undefined" ? document.getElementById("confirm-dialog") : null;
  const titleEl = typeof document !== "undefined" ? document.getElementById("confirm-dialog-title") : null;
  const msgEl = typeof document !== "undefined" ? document.getElementById("confirm-dialog-message") : null;
  const cancelBtn = typeof document !== "undefined" ? document.getElementById("btn-confirm-cancel") : null;
  const actionBtn = typeof document !== "undefined" ? document.getElementById("btn-confirm-action") : null;
  const closeBtn = typeof document !== "undefined" ? document.getElementById("btn-close-confirm") : null;

  if (!dialog) {
    if (typeof window !== "undefined" && typeof window.confirm === "function" && window.confirm(message)) {
      onConfirm?.();
    } else {
      onCancelCb?.();
    }
    return;
  }

  activeConfirmDismiss?.();
  if (dialog.open) {
    dialog.close();
  }

  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  if (actionBtn) {
    actionBtn.textContent = confirmText;
    actionBtn.className = `btn ${confirmVariant}`;
  }

  let cleaned = false;
  const listenerController = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = listenerController ? { signal: listenerController.signal } : undefined;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (activeConfirmDismiss === onCancel) {
      activeConfirmDismiss = null;
    }
    keyboardRouter.popModal("confirm-dialog");
    if (listenerController) {
      listenerController.abort();
    } else {
      cancelBtn?.removeEventListener("click", onCancel);
      closeBtn?.removeEventListener("click", onCancel);
      actionBtn?.removeEventListener("click", onProceed);
      dialog.removeEventListener("close", onDialogClose);
    }
  };

  let settled = false;

  const onCancel = () => {
    cleanup();
    if (dialog.open) dialog.close();
    if (!settled) {
      settled = true;
      onCancelCb?.();
    }
  };
  activeConfirmDismiss = onCancel;

  const onProceed = () => {
    cleanup();
    settled = true;
    if (dialog.open) dialog.close();
    onConfirm?.();
  };

  const onDialogClose = () => {
    if (dialog.open) return;
    cleanup();
    if (!settled) {
      settled = true;
      onCancelCb?.();
    }
  };

  cancelBtn?.addEventListener("click", onCancel, listenOpts);
  closeBtn?.addEventListener("click", onCancel, listenOpts);
  actionBtn?.addEventListener("click", onProceed, listenOpts);
  dialog.addEventListener("close", onDialogClose, listenOpts);

  dialog.showModal();
  cancelBtn?.focus?.();
  keyboardRouter.pushModal({
    id: "confirm-dialog",
    blockGlobalShortcuts: true,
    onEscape: () => onCancel(),
    onEnter: (event) => {
      const activeEl = typeof document !== "undefined" ? document.activeElement : null;
      if (
        (cancelBtn && (activeEl === cancelBtn || event?.target === cancelBtn)) ||
        (closeBtn && (activeEl === closeBtn || event?.target === closeBtn))
      ) {
        return false;
      }
      onProceed();
      return true;
    }
  });
}

/**
 * Variante basada en Promesa del diálogo de confirmación accesible (#confirm-dialog).
 */
export function confirmDialogAsync({ title, message, confirmText = t("common.confirm"), danger = false }) {
  return new Promise((resolve) => {
    showConfirmDialog({
      title,
      message,
      confirmText,
      confirmVariant: danger ? "btn-danger" : "btn-primary",
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false)
    });
  });
}
