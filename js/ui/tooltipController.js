/**
 * Controlador global de tooltips ligeros al pasar el cursor (mouse / trackpad en iPadOS y PC).
 *
 * En Safari iPadOS (especialmente instalado como PWA), el atributo nativo `title` no suele
 * renderizar tooltips al mover el puntero. Este controlador delega un único listener en `document`,
 * responde solo a punteros `mouse` / `pen` (nunca se queda pegado en toques con el dedo),
 * lee `data-tooltip`, `title` o `aria-label` de cualquier botón y se posiciona sin salirse
 * del viewport (incluyendo pantallas divididas y diálogos `showModal()` top-layer).
 */

const INTERACTIVE_SELECTOR =
  'button, [role="button"], a[data-tooltip], a[title], [data-tooltip]';
const STASHED_TITLE_ATTR = "data-studio-native-title";
const SHOW_DELAY_MS = 240;
const WARM_SHOW_DELAY_MS = 60;
const WARM_WINDOW_MS = 650;
const VIEWPORT_MARGIN_PX = 8;
const OFFSET_PX = 8;
const MAX_TOOLTIP_CHARS = 240;

function truncateTooltipText(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  if (clean.length <= MAX_TOOLTIP_CHARS) return clean;
  return `${clean.slice(0, MAX_TOOLTIP_CHARS - 1).trimEnd()}…`;
}

/**
 * Extrae el texto descriptivo de un elemento candidato a tooltip.
 * @param {HTMLElement | null} el
 * @returns {string}
 */
export function resolveTooltipText(el) {
  if (!el || typeof el.getAttribute !== "function") return "";
  const explicit = el.getAttribute("data-tooltip");
  if (explicit && explicit.trim()) return truncateTooltipText(explicit);

  const stashed = el.getAttribute(STASHED_TITLE_ATTR);
  if (stashed && stashed.trim()) return truncateTooltipText(stashed);

  const nativeTitle = el.getAttribute("title");
  if (nativeTitle && nativeTitle.trim()) return truncateTooltipText(nativeTitle);

  const ariaLabel = el.getAttribute("aria-label");
  if (ariaLabel && ariaLabel.trim()) return truncateTooltipText(ariaLabel);

  return "";
}

/**
 * Calcula coordenadas (left, top) seguras dentro del viewport evitando recortes en los bordes.
 * @param {{ left: number, top: number, right: number, bottom: number, width: number, height: number }} targetRect
 * @param {{ width: number, height: number }} tipSize
 * @param {{ width: number, height: number }} viewport
 * @returns {{ left: number, top: number, placement: "bottom" | "top" }}
 */
export function computeTooltipPosition(targetRect, tipSize, viewport) {
  const vw = Math.max(160, Number(viewport?.width) || 1024);
  const vh = Math.max(160, Number(viewport?.height) || 768);
  const tw = Math.max(24, Number(tipSize?.width) || 120);
  const th = Math.max(18, Number(tipSize?.height) || 28);

  const centerX = targetRect.left + targetRect.width / 2;
  let left = Math.round(centerX - tw / 2);
  const maxLeft = Math.max(VIEWPORT_MARGIN_PX, vw - tw - VIEWPORT_MARGIN_PX);
  left = Math.min(maxLeft, Math.max(VIEWPORT_MARGIN_PX, left));

  const belowTop = Math.round(targetRect.bottom + OFFSET_PX);
  const aboveTop = Math.round(targetRect.top - th - OFFSET_PX);

  if (belowTop + th <= vh - VIEWPORT_MARGIN_PX) {
    return { left, top: belowTop, placement: "bottom" };
  }
  if (aboveTop >= VIEWPORT_MARGIN_PX) {
    return { left, top: aboveTop, placement: "top" };
  }
  const clampedTop = Math.max(
    VIEWPORT_MARGIN_PX,
    Math.min(vh - th - VIEWPORT_MARGIN_PX, belowTop)
  );
  return { left, top: clampedTop, placement: "bottom" };
}

/**
 * Inicializa el sistema global de tooltips en `document`.
 * @param {{ rootDoc?: Document | null, showDelayMs?: number }} [options]
 */
export function initTooltipController({
  rootDoc = typeof document !== "undefined" ? document : null,
  showDelayMs = SHOW_DELAY_MS
} = {}) {
  if (!rootDoc || !rootDoc.body || typeof rootDoc.createElement !== "function") {
    return {
      hide() {},
      destroy() {}
    };
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = controller ? { signal: controller.signal } : undefined;
  const passiveOpts = controller
    ? { passive: true, capture: true, signal: controller.signal }
    : { passive: true, capture: true };

  const tooltipEl = rootDoc.createElement("div");
  tooltipEl.id = "ide-hover-tooltip";
  tooltipEl.className = "ide-hover-tooltip";
  tooltipEl.setAttribute("role", "tooltip");
  tooltipEl.setAttribute("aria-hidden", "true");
  tooltipEl.hidden = true;
  rootDoc.body.appendChild(tooltipEl);

  let activeTarget = null;
  let showTimer = null;
  let lastHiddenAt = 0;
  let destroyed = false;

  const setTimer = typeof window !== "undefined" && typeof window.setTimeout === "function"
    ? window.setTimeout.bind(window)
    : setTimeout;
  const clearTimer = typeof window !== "undefined" && typeof window.clearTimeout === "function"
    ? window.clearTimeout.bind(window)
    : clearTimeout;

  function restoreNativeTitle(el) {
    if (!el || typeof el.getAttribute !== "function") return;
    const stashed = el.getAttribute(STASHED_TITLE_ATTR);
    if (stashed !== null) {
      el.setAttribute("title", stashed);
      el.removeAttribute(STASHED_TITLE_ATTR);
    }
  }

  function stashNativeTitle(el) {
    if (!el || typeof el.getAttribute !== "function") return;
    const existing = el.getAttribute("title");
    if (existing !== null && el.getAttribute(STASHED_TITLE_ATTR) === null) {
      el.setAttribute(STASHED_TITLE_ATTR, existing);
      el.removeAttribute("title");
    }
  }

  function clearShowTimer() {
    if (showTimer !== null) {
      clearTimer(showTimer);
      showTimer = null;
    }
  }

  function hide() {
    clearShowTimer();
    if (activeTarget) {
      restoreNativeTitle(activeTarget);
      activeTarget = null;
    }
    if (!tooltipEl.hidden) {
      tooltipEl.hidden = true;
      tooltipEl.setAttribute("aria-hidden", "true");
      tooltipEl.removeAttribute("data-placement");
      lastHiddenAt = Date.now();
    }
  }

  function mountIntoActiveLayer(target) {
    const openDialog = typeof target?.closest === "function" ? target.closest("dialog[open]") : null;
    const host = openDialog || rootDoc.body;
    if (host && tooltipEl.parentElement !== host) {
      host.appendChild(tooltipEl);
    }
  }

  function showForTarget(target) {
    if (destroyed || !target || (target.isConnected === false)) {
      hide();
      return;
    }
    const text = resolveTooltipText(target);
    if (!text) {
      hide();
      return;
    }
    mountIntoActiveLayer(target);
    tooltipEl.textContent = text;
    tooltipEl.hidden = false;
    tooltipEl.setAttribute("aria-hidden", "false");

    const targetRect = typeof target.getBoundingClientRect === "function"
      ? target.getBoundingClientRect()
      : { left: 0, top: 0, right: 40, bottom: 32, width: 40, height: 32 };
    const tipRect = typeof tooltipEl.getBoundingClientRect === "function"
      ? tooltipEl.getBoundingClientRect()
      : { width: Math.min(260, text.length * 7 + 16), height: 28 };
    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const vh = typeof window !== "undefined" ? window.innerHeight : 768;

    const pos = computeTooltipPosition(targetRect, tipRect, { width: vw, height: vh });
    tooltipEl.style.left = `${pos.left}px`;
    tooltipEl.style.top = `${pos.top}px`;
    tooltipEl.setAttribute("data-placement", pos.placement);
  }

  function isInteractiveCandidate(el) {
    if (!el || typeof el.getAttribute !== "function") return false;
    const tag = String(el.tagName || "").toUpperCase();
    if (tag === "BUTTON") return true;
    if (el.getAttribute("role") === "button") return true;
    if (el.getAttribute("data-tooltip")) return true;
    if (tag === "A" && el.getAttribute("title")) return true;
    return false;
  }

  function findTooltipTarget(node) {
    if (!node) return null;
    let candidate = null;
    if (typeof node.closest === "function") {
      try {
        candidate = node.closest(INTERACTIVE_SELECTOR);
      } catch {
        candidate = null;
      }
    }
    if (!candidate) {
      let cur = node;
      let depth = 0;
      while (cur && depth < 8) {
        if (isInteractiveCandidate(cur)) {
          candidate = cur;
          break;
        }
        cur = cur.parentElement;
        depth += 1;
      }
    }
    if (!candidate || candidate.disabled || candidate.getAttribute?.("aria-disabled") === "true") {
      return null;
    }
    // Evitar mostrar tooltips duplicados sobre elementos cuyo texto visible ya es idéntico al label
    const text = resolveTooltipText(candidate);
    if (!text) return null;
    const visibleText = String(candidate.textContent || "").replace(/\s+/g, " ").trim();
    if (visibleText && visibleText.toLowerCase() === text.toLowerCase()) {
      return null;
    }
    return candidate;
  }

  const listenerHost = typeof rootDoc.addEventListener === "function" ? rootDoc : rootDoc.body;
  if (!listenerHost || typeof listenerHost.addEventListener !== "function") {
    return {
      hide,
      destroy() {
        destroyed = true;
        hide();
        controller?.abort();
        tooltipEl.remove?.();
      }
    };
  }

  listenerHost.addEventListener("pointerover", (event) => {
    if (destroyed) return;
    if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") {
      return;
    }
    const target = findTooltipTarget(event.target);
    if (!target) {
      if (activeTarget) hide();
      return;
    }
    if (target === activeTarget) return;

    hide();
    activeTarget = target;
    stashNativeTitle(target);

    const delay = Date.now() - lastHiddenAt < WARM_WINDOW_MS
      ? Math.min(showDelayMs, WARM_SHOW_DELAY_MS)
      : showDelayMs;
    if (delay <= 0) {
      showForTarget(target);
    } else {
      showTimer = setTimer(() => {
        showTimer = null;
        if (activeTarget === target) {
          showForTarget(target);
        }
      }, delay);
    }
  }, listenOpts);

  listenerHost.addEventListener("pointerout", (event) => {
    if (!activeTarget) return;
    const related = event.relatedTarget;
    if (related && typeof activeTarget.contains === "function" && activeTarget.contains(related)) {
      return;
    }
    hide();
  }, listenOpts);

  listenerHost.addEventListener("pointerdown", hide, listenOpts);
  listenerHost.addEventListener("keydown", hide, listenOpts);
  listenerHost.addEventListener("scroll", hide, passiveOpts);
  listenerHost.addEventListener("visibilitychange", hide, listenOpts);

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("blur", hide, listenOpts);
    window.addEventListener("resize", hide, listenOpts);
  }

  return {
    hide,
    destroy() {
      destroyed = true;
      hide();
      controller?.abort();
      tooltipEl.remove?.();
    }
  };
}
