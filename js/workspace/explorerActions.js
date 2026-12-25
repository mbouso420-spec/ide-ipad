import { generateDuplicatePath } from "../ui/explorerController.js";
import { getGithubToken, saveProjectToGist } from "../github/githubService.js";
import {
  deleteProjectEntry,
  getProjectEntries,
  inferFileMeta,
  listProjects,
  markProjectOfflineCached,
  renameProjectEntry,
  saveProjectGistId,
  upsertEntry
} from "../storage/workspaceDb.js";
import { formatSafeErrorMessage } from "../security/credentialGuard.js";
import { base64ToUint8Array, isImageFile } from "../storage/fileImport.js";
import { downloadBlob } from "../utils/dom.js";

/**
 * Plantilla inicial para archivos nuevos según su lenguaje inferido.
 *
 * @param {string} path
 * @returns {string}
 */
function defaultStarterTemplate(path) {
  const meta = inferFileMeta(path);
  switch (meta.lang) {
    case "cpp":
      return `#include <iostream>\n\nint main() {\n    return 0;\n}\n`;
    case "c":
      return `#include <stdio.h>\n\nint main(void) {\n    return 0;\n}\n`;
    case "html":
      return `<!DOCTYPE html>\n<html lang="es">\n<head>\n  <meta charset="UTF-8" />\n  <title>Documento</title>\n</head>\n<body>\n\n</body>\n</html>\n`;
    case "python":
      return `def principal():\n    print("Hola desde Python en Studio IDE")\n\nif __name__ == "__main__":\n    principal()\n`;
    case "markdown":
      return `# Documento\n\n`;
    case "sql":
      return `SELECT 1;\n`;
    default:
      return "";
  }
}

/**
 * Acciones del explorador de archivos: CRUD de entradas, descargas, exportación ZIP,
 * copia offline del repositorio y respaldo en Gist privado.
 */
export function createExplorerActions({
  getActiveProject,
  getFilesOnly,
  getOpenTabIds,
  setOpenTabIds,
  getActiveFileId,
  setActiveFileId,
  setProjects,
  autosaveManager,
  githubLazySync,
  tabManager,
  editor,
  getSplitController,
  getExplorer,
  getGithub,
  reloadProjectEntries,
  openOrFocusFile,
  renderWorkspaceView
}) {
  async function downloadSingleFile(filePath) {
    const target = getFilesOnly().find((f) => f.id === filePath);
    if (!target) return;
    const explorer = getExplorer();
    try {
      await githubLazySync.ensureFileContentLoaded(target);
    } catch (error) {
      explorer.setAutosaveStatus(
        error instanceof Error ? error.message : "No se pudo descargar el archivo desde GitHub"
      );
      return;
    }
    const filename = target.path.split("/").pop() || "archivo.txt";
    let blob;
    if (target.isBinary && (target.base64 || target.content)) {
      const rawBytes = base64ToUint8Array(target.base64 || target.content);
      blob = new Blob([rawBytes], { type: "application/octet-stream" });
    } else {
      blob = new Blob([target.content ?? ""], { type: "text/plain;charset=utf-8" });
    }
    downloadBlob(blob, filename, { revokeDelayMs: 30_000 });
  }

  async function downloadCurrentActiveFile() {
    const activeId = getActiveFileId();
    const current = activeId ? getFilesOnly().find((f) => f.id === activeId) : null;
    if (!current) return;
    await downloadSingleFile(current.id);
  }

  async function onCreateEntry(path, isFolder) {
    const sourceProjectId = getActiveProject()?.id;
    if (!sourceProjectId) return;
    const explorer = getExplorer();
    const github = getGithub();
    try {
      await autosaveManager.flushPendingSaves();
      if (getActiveProject()?.id !== sourceProjectId) return;
      const isImg = !isFolder && isImageFile(path) && !path.toLowerCase().endsWith(".svg");
      await upsertEntry(sourceProjectId, path, {
        isFolder,
        content: isFolder ? "" : (isImg ? "" : defaultStarterTemplate(path)),
        isBinary: isImg,
        base64: null,
        allowOverwrite: false
      });
      if (getActiveProject()?.id !== sourceProjectId) return;
      await reloadProjectEntries();
      if (getActiveProject()?.id !== sourceProjectId) return;
      if (!isFolder) {
        await openOrFocusFile(path);
        explorer.setAutosaveStatus("Archivo guardado en IndexedDB");
      } else {
        renderWorkspaceView();
        explorer.setAutosaveStatus("Carpeta guardada en IndexedDB");
      }
      await github.refreshTopbarBadge();
    } catch (error) {
      if (getActiveProject()?.id === sourceProjectId) {
        explorer.setAutosaveStatus(
          error instanceof Error ? error.message : "No se pudo crear el elemento"
        );
      }
      throw error;
    }
  }

  async function onRenameEntry(oldPath, newPath, isFolder) {
    const sourceProjectId = getActiveProject()?.id;
    if (!sourceProjectId) return;
    const explorer = getExplorer();
    const github = getGithub();
    const splitController = getSplitController();
    try {
      await autosaveManager.flushPendingSaves();
      if (getActiveProject()?.id !== sourceProjectId) return;
      const affectedUnloaded = getFilesOnly().filter(
        (f) =>
          f.contentLoaded === false &&
          (f.id === oldPath || (isFolder && f.id.startsWith(`${oldPath}/`)))
      );
      if (affectedUnloaded.length > 0) {
        await githubLazySync.ensureFilesLoaded(affectedUnloaded);
      }
      if (getActiveProject()?.id !== sourceProjectId) {
        return;
      }

      await renameProjectEntry(sourceProjectId, oldPath, newPath, isFolder);
      if (getActiveProject()?.id !== sourceProjectId) {
        return;
      }

      setOpenTabIds(
        getOpenTabIds().map((id) => {
          if (id === oldPath) return newPath;
          if (isFolder && id.startsWith(`${oldPath}/`)) {
            return `${newPath}${id.slice(oldPath.length)}`;
          }
          return id;
        })
      );
      const currentActiveId = getActiveFileId();
      if (currentActiveId === oldPath) {
        setActiveFileId(newPath);
      } else if (isFolder && currentActiveId && currentActiveId.startsWith(`${oldPath}/`)) {
        setActiveFileId(`${newPath}${currentActiveId.slice(oldPath.length)}`);
      }
      splitController?.handleEntryRenamed(oldPath, newPath, isFolder);
      editor.renameFileStates(oldPath, newPath, isFolder);

      await tabManager.persistTabsState();
      if (getActiveProject()?.id !== sourceProjectId) return;
      await reloadProjectEntries();
      if (getActiveProject()?.id !== sourceProjectId) return;
      renderWorkspaceView();
      await github.refreshTopbarBadge();
    } catch (error) {
      if (getActiveProject()?.id === sourceProjectId) {
        explorer.setAutosaveStatus(
          error instanceof Error ? error.message : "No se pudo renombrar el elemento"
        );
      }
      throw error;
    }
  }

  async function onDeleteEntry(path, isFolder) {
    const sourceProjectId = getActiveProject()?.id;
    if (!sourceProjectId) return;
    const explorer = getExplorer();
    const github = getGithub();
    const splitController = getSplitController();
    try {
      await autosaveManager.flushPendingSaves();
      if (getActiveProject()?.id !== sourceProjectId) return;
      await deleteProjectEntry(sourceProjectId, path, isFolder);
      if (getActiveProject()?.id !== sourceProjectId) return;

      const currentTabs = getOpenTabIds();
      const removedTabs = currentTabs.filter(
        (id) => id === path || (isFolder && id.startsWith(`${path}/`))
      );
      for (const rem of removedTabs) {
        editor.dropFileState(rem);
        splitController?.dropFileState(rem);
      }

      const nextTabs = currentTabs.filter(
        (id) => id !== path && !(isFolder && id.startsWith(`${path}/`))
      );
      setOpenTabIds(nextTabs);
      if (!nextTabs.includes(getActiveFileId())) {
        setActiveFileId(nextTabs[0] || null);
      }

      await tabManager.persistTabsState();
      if (getActiveProject()?.id !== sourceProjectId) return;
      await reloadProjectEntries();
      if (getActiveProject()?.id !== sourceProjectId) return;
      const nextActiveId = getActiveFileId();
      const nextActive = nextActiveId ? getFilesOnly().find((f) => f.id === nextActiveId) : null;
      if (nextActive && nextActive.contentLoaded === false) {
        await openOrFocusFile(nextActive.id);
      } else {
        renderWorkspaceView();
      }
      await github.refreshTopbarBadge();
    } catch (error) {
      if (getActiveProject()?.id === sourceProjectId) {
        explorer.setAutosaveStatus(
          error instanceof Error ? error.message : "No se pudo eliminar el elemento"
        );
      }
    }
  }

  async function onImportFiles(importedList) {
    const sourceProjectId = getActiveProject()?.id;
    const explorer = getExplorer();
    const github = getGithub();
    const splitController = getSplitController();
    await autosaveManager.flushPendingSaves();
    if (getActiveProject()?.id !== sourceProjectId) return;
    let lastPath = null;
    let importedCount = 0;
    let importError = null;
    try {
      for (const item of importedList) {
        if (getActiveProject()?.id !== sourceProjectId) return;
        await upsertEntry(sourceProjectId, item.path, {
          isFolder: false,
          content: item.content,
          isBinary: Boolean(item.isBinary),
          base64: item.base64 || null
        });
        editor.dropFileState(item.path);
        splitController?.dropFileState(item.path);
        lastPath = item.path;
        importedCount += 1;
      }
    } catch (error) {
      importError = error;
    }
    if (getActiveProject()?.id !== sourceProjectId) return;
    await reloadProjectEntries();
    if (getActiveProject()?.id !== sourceProjectId) return;
    if (lastPath) {
      await openOrFocusFile(lastPath);
    } else {
      renderWorkspaceView();
    }
    if (getActiveProject()?.id !== sourceProjectId) return;
    if (importError) {
      const errMsg = importError instanceof Error ? importError.message : "No se pudo importar el archivo";
      explorer.setAutosaveStatus(
        importedCount > 0
          ? `Importación parcial (${importedCount}/${importedList.length}): ${errMsg}`
          : errMsg
      );
    } else if (importedCount > 0) {
      explorer.setAutosaveStatus(
        importedCount === 1 ? "Archivo importado" : `${importedCount} archivos importados`
      );
    }
    await github.refreshTopbarBadge();
  }

  async function onDuplicateEntry(sourcePath) {
    const sourceProjectId = getActiveProject()?.id;
    const explorer = getExplorer();
    const github = getGithub();
    await autosaveManager.flushPendingSaves();
    if (getActiveProject()?.id !== sourceProjectId) return;
    const filesOnly = getFilesOnly();
    const source = filesOnly.find((f) => f.id === sourcePath);
    if (!source) return;

    try {
      await githubLazySync.ensureFileContentLoaded(source);
    } catch (error) {
      if (getActiveProject()?.id === sourceProjectId) {
        explorer.setAutosaveStatus(
          error instanceof Error ? error.message : "No se pudo leer el archivo a duplicar"
        );
      }
      return;
    }
    if (getActiveProject()?.id !== sourceProjectId) return;

    const existingPaths = new Set(getFilesOnly().map((f) => f.path));
    const newPath = generateDuplicatePath(source.path, existingPaths);

    await upsertEntry(sourceProjectId, newPath, {
      isFolder: false,
      content: source.content,
      isBinary: Boolean(source.isBinary),
      base64: source.base64 || null,
      allowOverwrite: false
    });
    if (getActiveProject()?.id !== sourceProjectId) return;
    await reloadProjectEntries();
    if (getActiveProject()?.id !== sourceProjectId) return;
    await openOrFocusFile(newPath);
    if (getActiveProject()?.id !== sourceProjectId) return;
    explorer.setAutosaveStatus(`Archivo duplicado como "${newPath.split("/").pop()}"`);
    await github.refreshTopbarBadge();
  }

  function isFilePendingOfflinePayload(f) {
    if (!f || !f.blobSha) return false;
    if (f.contentLoaded === false) return true;
    if (f.isBinary && !f.base64) return true;
    return false;
  }

  async function onExportProjectZip() {
    const sourceProjectId = getActiveProject()?.id;
    const explorer = getExplorer();
    await autosaveManager.flushPendingSaves();
    if (getActiveProject()?.id !== sourceProjectId) return;
    const filesOnly = getFilesOnly();
    if (!filesOnly || filesOnly.length === 0) {
      explorer.setAutosaveStatus("No hay archivos para exportar");
      return;
    }
    explorer.setAutosaveStatus("Preparando archivo ZIP…");

    const unloaded = filesOnly.filter((f) => isFilePendingOfflinePayload(f));
    let downloadError = null;
    if (unloaded.length > 0) {
      try {
        await githubLazySync.ensureFilesLoaded(unloaded, (done, total) => {
          if (getActiveProject()?.id === sourceProjectId) {
            explorer.setAutosaveStatus(`Descargando archivos para el ZIP (${done}/${total})…`);
          }
        });
      } catch (err) {
        downloadError = err;
      }
    }
    if (getActiveProject()?.id !== sourceProjectId) return;

    try {
      const skippedPaths = [];
      const zipFiles = [];
      for (const f of getFilesOnly()) {
        const isMissingText = f.contentLoaded === false && f.blobSha;
        const isMissingBinary = f.isBinary && !f.base64 && !f.content && f.blobSha;
        if (isMissingText || isMissingBinary) {
          skippedPaths.push(f.path);
          continue;
        }
        if (f.isBinary && (f.base64 || f.content)) {
          zipFiles.push({
            path: f.path,
            content: base64ToUint8Array(f.base64 || f.content, { strict: true })
          });
        } else {
          zipFiles.push({
            path: f.path,
            content: f.content || ""
          });
        }
      }
      if (zipFiles.length === 0) {
        const reason = downloadError instanceof Error ? `: ${downloadError.message}` : "";
        explorer.setAutosaveStatus(`No se pudo descargar ningún archivo para exportar el ZIP${reason}`);
        return;
      }
      if (skippedPaths.length > 0 && typeof console !== "undefined" && typeof console.warn === "function") {
        console.warn(
          `[ZIP] ${skippedPaths.length} archivo(s) omitido(s) por no estar descargados:`,
          skippedPaths
        );
      }
      const { buildZipBlob, downloadZip } = await import("../storage/zipExporter.js");
      if (getActiveProject()?.id !== sourceProjectId) return;
      const zipBlob = buildZipBlob(zipFiles);
      const projectName = (getActiveProject()?.name || "proyecto").replace(/[/\\?%*:|"<>]/g, "-");
      downloadZip(zipBlob, `${projectName}.zip`);
      if (skippedPaths.length > 0) {
        const sample = skippedPaths.slice(0, 3).join(", ");
        const suffix = skippedPaths.length > 3 ? ` (+${skippedPaths.length - 3})` : "";
        explorer.setAutosaveStatus(
          `ZIP exportado con ${skippedPaths.length} archivo(s) omitido(s) sin descargar: ${sample}${suffix}`
        );
      } else {
        explorer.setAutosaveStatus(`Proyecto exportado como "${projectName}.zip"`);
      }
    } catch (err) {
      explorer.setAutosaveStatus(
        err instanceof Error ? `Error al exportar ZIP: ${err.message}` : "No se pudo crear el archivo ZIP"
      );
    }
  }

  async function markOfflineReady(sourceProjectId, statusMessage) {
    const explorer = getExplorer();
    await markProjectOfflineCached(sourceProjectId, true);
    if (getActiveProject()?.id !== sourceProjectId) return;
    getActiveProject().offlineCached = true;
    const nextProjects = await listProjects();
    if (getActiveProject()?.id !== sourceProjectId) return;
    setProjects(nextProjects);
    explorer.renderProjects(nextProjects, sourceProjectId);
    githubLazySync.syncOfflineButtonState();
    explorer.setAutosaveStatus(statusMessage);
  }

  async function onSaveRepoOffline() {
    const activeProject = getActiveProject();
    const sourceProjectId = activeProject?.id;
    if (!activeProject || activeProject.kind !== "github" || !activeProject.github) return;
    const explorer = getExplorer();
    await autosaveManager.flushPendingSaves();
    if (getActiveProject()?.id !== sourceProjectId) return;

    const pending = getFilesOnly().filter((f) => isFilePendingOfflinePayload(f));
    const hasMemoryOnly = Boolean(githubLazySync.hasMemoryOnlyFiles?.());
    if (pending.length === 0 && !hasMemoryOnly) {
      await markOfflineReady(sourceProjectId, "Copia offline completa en el dispositivo");
      return;
    }

    explorer.setOfflineRepoState({
      visible: true,
      isOfflineReady: false,
      pendingCount: pending.length + (hasMemoryOnly ? 1 : 0),
      busy: true
    });
    explorer.setAutosaveStatus(
      pending.length > 0
        ? `Guardando copia offline (0/${pending.length})…`
        : "Reintentando guardado en IndexedDB…"
    );

    try {
      let memPersistFailed = false;
      if (hasMemoryOnly && typeof githubLazySync.persistMemoryOnlyFiles === "function") {
        const memResult = await githubLazySync.persistMemoryOnlyFiles();
        if (getActiveProject()?.id !== sourceProjectId) {
          return;
        }
        memPersistFailed = memResult?.persistedAll === false;
      }

      let loadResult = null;
      if (pending.length > 0) {
        loadResult = await githubLazySync.ensureFilesLoaded(pending, (done, total) => {
          if (getActiveProject()?.id === sourceProjectId) {
            explorer.setAutosaveStatus(`Guardando copia offline (${done}/${total})…`);
          }
        });
        if (getActiveProject()?.id !== sourceProjectId) {
          return;
        }
      }
      const stillPending = getFilesOnly().some((f) => isFilePendingOfflinePayload(f));
      const persistFailed =
        memPersistFailed ||
        loadResult?.persistedAll === false ||
        Boolean(githubLazySync.hasMemoryOnlyFiles?.());
      if (persistFailed || stillPending) {
        githubLazySync.syncOfflineButtonState();
        explorer.setAutosaveStatus(
          persistFailed
            ? "Copia offline incompleta: falló el guardado en IndexedDB (almacenamiento lleno). Liberá espacio y reintentá."
            : "Copia offline incompleta: algunos archivos no se pudieron descargar."
        );
        return;
      }
      await markOfflineReady(sourceProjectId, "Copia offline guardada en el dispositivo");
    } catch (error) {
      if (getActiveProject()?.id === sourceProjectId) {
        githubLazySync.syncOfflineButtonState();
        explorer.setAutosaveStatus(
          error instanceof Error ? error.message : "No se pudo completar la copia offline"
        );
      }
    }
  }

  async function onCloudBackupProject() {
    const github = getGithub();
    const explorer = getExplorer();
    const token = getGithubToken();
    if (!token) {
      if (typeof github.openModal === "function") {
        github.openModal();
      } else {
        document.getElementById("btn-open-github")?.click();
      }
      return;
    }
    const sourceProject = getActiveProject();
    if (!sourceProject) return;
    const sourceProjectId = sourceProject.id;
    try {
      explorer.setAutosaveStatus("Respaldando en Gist privado…");
      await autosaveManager.flushPendingSaves();
      const projectEntries = await getProjectEntries(sourceProjectId);
      const res = await saveProjectToGist(token, {
        projectName: sourceProject.name,
        entries: projectEntries,
        existingGistId: sourceProject.gistId || null
      });
      sourceProject.gistId = res.id;
      await saveProjectGistId(sourceProjectId, res.id);
      if (getActiveProject()?.id === sourceProjectId) {
        explorer.setAutosaveStatus(`¡Respaldado en Gist! (${res.id.slice(0, 6)})`);
      }
    } catch (err) {
      if (getActiveProject()?.id === sourceProjectId) {
        const msg = formatSafeErrorMessage(err, [token], "al respaldar en Gist");
        if (
          msg.includes("Resource not accessible") ||
          msg.includes("permiso para Gists") ||
          msg.includes("token no tiene permiso")
        ) {
          explorer.setAutosaveStatus("Error: el token necesita permiso 'Gists: Read and write'");
        } else {
          explorer.setAutosaveStatus(`Error: ${msg}`);
        }
      }
    }
  }

  return {
    downloadSingleFile,
    downloadCurrentActiveFile,
    onCreateEntry,
    onRenameEntry,
    onDeleteEntry,
    onImportFiles,
    onDuplicateEntry,
    onExportProjectZip,
    onSaveRepoOffline,
    onCloudBackupProject
  };
}
