import { THEME_CATALOG, THEME_STORAGE_KEY, applyTheme } from "../ui/themeManager.js";

/**
 * Construye el catálogo de comandos de la paleta rápida (Cmd/Ctrl + K / '>').
 *
 * @param {{
 *   layout: {
 *     isZenMode: () => boolean,
 *     toggleZenMode: () => void,
 *     isLeftPanelOpen: () => boolean,
 *     toggleLeftPanel: () => void,
 *     isRightPanelOpen: () => boolean,
 *     toggleRightPanel: () => void
 *   },
 *   formatActiveDocument: () => Promise<void> | void,
 *   getGlobalSearchModal: () => { open?: () => void } | null,
 *   getSettingsModal: () => { open?: () => void, syncControls?: () => void } | null,
 *   getBottomDrawer?: () => { toggle?: (tab?: string) => boolean } | null,
 *   removeStoredValue: (key: string) => void,
 *   saveStoredValue: (key: string, value: string) => void,
 *   themeStorageKey?: string
 * }} deps
 */
export function createCommandPaletteCommands({
  layout,
  formatActiveDocument,
  getGlobalSearchModal,
  getSettingsModal,
  getBottomDrawer = null,
  removeStoredValue,
  saveStoredValue,
  themeStorageKey = THEME_STORAGE_KEY
}) {
  return [
    {
      id: "format-code",
      title: "Formatear documento",
      category: "Editor",
      icon: "alignLeft",
      shortcut: "Shift+Alt+F",
      run: () => formatActiveDocument()
    },
    {
      id: "toggle-zen",
      title: layout.isZenMode() ? "Salir del Modo Zen" : "Modo Zen / Enfoque total",
      category: "Vista",
      icon: layout.isZenMode() ? "minimize" : "maximize",
      shortcut: "Cmd+Alt+Z",
      run: () => layout.toggleZenMode()
    },
    {
      id: "toggle-explorer",
      title: layout.isLeftPanelOpen() ? "Ocultar panel del Explorador" : "Mostrar panel del Explorador",
      category: "Vista",
      icon: "panelLeft",
      shortcut: "Cmd+B",
      run: () => layout.toggleLeftPanel()
    },
    {
      id: "toggle-assistant",
      title: layout.isRightPanelOpen() ? "Ocultar panel del Asistente IA" : "Mostrar panel del Asistente IA",
      category: "Vista",
      icon: "panelRight",
      shortcut: "Cmd+J",
      run: () => layout.toggleRightPanel()
    },
    {
      id: "toggle-bottom-drawer",
      title: "Alternar consola inferior",
      category: "Vista",
      icon: "terminal",
      shortcut: "Cmd+`",
      run: () => {
        const drawer = typeof getBottomDrawer === "function" ? getBottomDrawer() : null;
        if (drawer?.toggle) {
          drawer.toggle();
        } else {
          document.getElementById("btn-toggle-console")?.click();
        }
      }
    },
    {
      id: "live-preview",
      title: "Ejecutar vista previa web en vivo",
      category: "Ejecución",
      icon: "play",
      shortcut: "",
      run: () => document.getElementById("btn-live-preview")?.click()
    },
    {
      id: "split-editor",
      title: "Dividir editor en dos paneles (Split View)",
      category: "Editor",
      icon: "columns",
      shortcut: "Cmd+\\",
      run: () => document.getElementById("btn-editor-split")?.click()
    },
    {
      id: "toggle-word-wrap",
      title: "Alternar ajuste de línea (Word Wrap)",
      category: "Editor",
      icon: "wrapText",
      shortcut: "",
      run: () => document.getElementById("btn-editor-wrap")?.click()
    },
    {
      id: "toggle-minimap",
      title: "Alternar minimapa",
      category: "Editor",
      icon: "layout",
      shortcut: "",
      run: () => document.getElementById("btn-editor-minimap")?.click()
    },
    {
      id: "toggle-symbols",
      title: "Alternar teclado táctil y barra de símbolos",
      category: "Editor",
      icon: "keyboard",
      shortcut: "",
      run: () => document.getElementById("btn-toggle-symbols")?.click()
    },
    {
      id: "global-search",
      title: "Buscar en todo el proyecto",
      category: "Buscar",
      icon: "fileSearch",
      shortcut: "Cmd+Shift+F",
      run: () => getGlobalSearchModal()?.open?.()
    },
    {
      id: "settings",
      title: "Configuración y atajos de teclado",
      category: "Ajustes",
      icon: "settings",
      shortcut: "Cmd+,",
      run: () => getSettingsModal()?.open?.()
    },
    {
      id: "github-sync",
      title: "Sincronización con GitHub (Repositorio / Commit)",
      category: "Git",
      icon: "gitBranch",
      shortcut: "",
      run: () => document.getElementById("btn-open-github")?.click()
    },
    {
      id: "export-zip",
      title: "Descargar proyecto completo como archivo ZIP",
      category: "Proyecto",
      icon: "layers",
      shortcut: "",
      run: () => document.getElementById("btn-export-zip")?.click()
    },
    {
      id: "new-file",
      title: "Nuevo archivo en proyecto",
      category: "Proyecto",
      icon: "plus",
      shortcut: "",
      run: () => {
        if (layout?.isZenMode?.()) layout.toggleZenMode?.();
        if (layout?.isLeftPanelOpen && !layout.isLeftPanelOpen()) layout.toggleLeftPanel?.();
        document.getElementById("btn-new-file")?.click();
      }
    },
    {
      id: "new-folder",
      title: "Nueva carpeta en proyecto",
      category: "Proyecto",
      icon: "folderPlus",
      shortcut: "",
      run: () => {
        if (layout?.isZenMode?.()) layout.toggleZenMode?.();
        if (layout?.isLeftPanelOpen && !layout.isLeftPanelOpen()) layout.toggleLeftPanel?.();
        document.getElementById("btn-new-folder")?.click();
      }
    },
    ...THEME_CATALOG.map((theme) => ({
      id: `theme-${theme.id}`,
      title: `Tema: ${theme.label}`,
      category: "Tema",
      icon: "sparkles",
      shortcut: "",
      run: () => {
        applyTheme(theme.id, {
          persist: true,
          broadcast: true,
          storageKey: themeStorageKey,
          saveStoredValue,
          removeStoredValue
        });
        getSettingsModal()?.syncControls?.();
      }
    })),
    {
      id: "clear-chat",
      title: "Asistente IA: Limpiar conversación",
      category: "Asistente",
      icon: "trash",
      shortcut: "",
      run: () => document.getElementById("btn-ai-clear-chat")?.click()
    }
  ];
}
