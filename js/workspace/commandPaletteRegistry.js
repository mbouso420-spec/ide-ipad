import { THEME_CATALOG, THEME_STORAGE_KEY, applyTheme } from "../ui/themeManager.js";
import { t } from "../i18n/i18n.js";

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
      title: t("cmd.formatCode"),
      category: t("cmd.cat.editor"),
      icon: "alignLeft",
      shortcut: "Shift+Alt+F",
      run: () => formatActiveDocument()
    },
    {
      id: "toggle-zen",
      title: layout.isZenMode() ? t("cmd.zenExit") : t("cmd.zenEnter"),
      category: t("cmd.cat.view"),
      icon: layout.isZenMode() ? "minimize" : "maximize",
      shortcut: "Cmd+Alt+Z",
      run: () => layout.toggleZenMode()
    },
    {
      id: "toggle-explorer",
      title: layout.isLeftPanelOpen() ? t("cmd.explorerHide") : t("cmd.explorerShow"),
      category: t("cmd.cat.view"),
      icon: "panelLeft",
      shortcut: "Cmd+B",
      run: () => layout.toggleLeftPanel()
    },
    {
      id: "toggle-assistant",
      title: layout.isRightPanelOpen() ? t("cmd.assistantHide") : t("cmd.assistantShow"),
      category: t("cmd.cat.view"),
      icon: "panelRight",
      shortcut: "Cmd+J",
      run: () => layout.toggleRightPanel()
    },
    {
      id: "toggle-bottom-drawer",
      title: t("cmd.toggleBottomDrawer"),
      category: t("cmd.cat.view"),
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
      title: t("cmd.livePreview"),
      category: t("cmd.cat.run"),
      icon: "play",
      shortcut: "",
      run: () => document.getElementById("btn-live-preview")?.click()
    },
    {
      id: "split-editor",
      title: t("cmd.splitEditor"),
      category: t("cmd.cat.editor"),
      icon: "columns",
      shortcut: "Cmd+\\",
      run: () => document.getElementById("btn-editor-split")?.click()
    },
    {
      id: "toggle-word-wrap",
      title: t("cmd.toggleWordWrap"),
      category: t("cmd.cat.editor"),
      icon: "wrapText",
      shortcut: "",
      run: () => document.getElementById("btn-editor-wrap")?.click()
    },
    {
      id: "toggle-minimap",
      title: t("cmd.toggleMinimap"),
      category: t("cmd.cat.editor"),
      icon: "layout",
      shortcut: "",
      run: () => document.getElementById("btn-editor-minimap")?.click()
    },
    {
      id: "toggle-symbols",
      title: t("cmd.toggleSymbols"),
      category: t("cmd.cat.editor"),
      icon: "keyboard",
      shortcut: "",
      run: () => document.getElementById("btn-toggle-symbols")?.click()
    },
    {
      id: "global-search",
      title: t("cmd.globalSearch"),
      category: t("cmd.cat.search"),
      icon: "fileSearch",
      shortcut: "Cmd+Shift+F",
      run: () => getGlobalSearchModal()?.open?.()
    },
    {
      id: "settings",
      title: t("cmd.settings"),
      category: t("cmd.cat.settings"),
      icon: "settings",
      shortcut: "Cmd+,",
      run: () => getSettingsModal()?.open?.()
    },
    {
      id: "github-sync",
      title: t("cmd.githubSync"),
      category: t("cmd.cat.git"),
      icon: "gitBranch",
      shortcut: "",
      run: () => document.getElementById("btn-open-github")?.click()
    },
    {
      id: "export-zip",
      title: t("cmd.exportZip"),
      category: t("cmd.cat.project"),
      icon: "layers",
      shortcut: "",
      run: () => document.getElementById("btn-export-zip")?.click()
    },
    {
      id: "new-file",
      title: t("cmd.newFile"),
      category: t("cmd.cat.project"),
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
      title: t("cmd.newFolder"),
      category: t("cmd.cat.project"),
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
      title: t("cmd.themePrefix", { label: theme.label }),
      category: t("cmd.cat.theme"),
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
      title: t("cmd.clearChat"),
      category: t("cmd.cat.assistant"),
      icon: "trash",
      shortcut: "",
      run: () => document.getElementById("btn-ai-clear-chat")?.click()
    }
  ];
}
