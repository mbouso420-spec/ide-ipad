import "./setup.js";
import { describe, test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createLocalProject,
  deleteProject,
  entryExists,
  getEntryRecord,
  getProjectEntries,
  updateFileContent,
  upsertEntry
} from "../js/storage/workspaceDb.js";
import { createAutosaveManager } from "../js/workspace/autosaveManager.js";
import {
  readEmergencyBackup,
  restoreEmergencyBackup
} from "../js/storage/emergencyBackup.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

describe("v1.5.2: Blindaje de guardado local (carpetas, archivos nuevos, OOM-kill y PWA reload)", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  test("Crear carpeta + 2 archivos dentro + editar y sufrir cierre abrupto (sin pagehide) conserva el 100% del código", async () => {
    const project = await createLocalProject("practica-testing-c");
    const origDocAdd = document.addEventListener;
    document.addEventListener = () => {};

    let mgr = null;
    try {
      await upsertEntry(project.id, "parcial", { isFolder: true, allowOverwrite: false });
      await upsertEntry(project.id, "parcial/ej1.c", {
        isFolder: false,
        content: "#include <stdio.h>\nint main(){return 0;}\n",
        allowOverwrite: false
      });
      await upsertEntry(project.id, "parcial/ej2.c", {
        isFolder: false,
        content: "#include <stdio.h>\nint main(){return 0;}\n",
        allowOverwrite: false
      });

      mgr = createAutosaveManager({
        getActiveProjectId: () => project.id,
        updateFileContent
      });

      const finalEj1 = "#include <stdio.h>\nint main(void) {\n  printf(\"OK 1\\n\");\n  return 0;\n}\n";
      const finalEj2 = "#include <stdio.h>\nint sumar(int a, int b) { return a + b; }\n";

      // Simular edición rápida seguida de transición/flush de emergencia (debounce 500 ms en localStorage)
      mgr.scheduleAutosave(project.id, "parcial/ej1.c", finalEj1);
      mgr.scheduleAutosave(project.id, "parcial/ej2.c", finalEj2);
      mgr.backupAndFlush();

      // Verificar que el espejo síncrono en localStorage capturó ambos archivos tras el flush
      const pendingBackup = readEmergencyBackup(localStorage, project.id);
      assert.equal(pendingBackup.length, 2);

      // Matar el manager sin hacer flush (simula cierre abrupto del proceso WebContent)
      mgr.destroy();
      mgr = null;

      // Al reabrir la app, restoreEmergencyBackup vuelca ambos archivos a IndexedDB
      const restoredCount = await restoreEmergencyBackup({
        entryExists,
        getEntryRecord,
        getProjectEntries,
        updateFileContent
      });
      assert.equal(restoredCount, 2);

      const rec1 = await getEntryRecord(project.id, "parcial/ej1.c");
      const rec2 = await getEntryRecord(project.id, "parcial/ej2.c");
      assert.ok(rec1 && !rec1.deleted, "ej1.c debe seguir existiendo en IndexedDB");
      assert.ok(rec2 && !rec2.deleted, "ej2.c debe seguir existiendo en IndexedDB");
      assert.equal(rec1.content, finalEj1);
      assert.equal(rec2.content, finalEj2);
    } finally {
      mgr?.destroy();
      document.addEventListener = origDocAdd;
      await deleteProject(project.id);
    }
  });

  test("Una escritura lenta en vuelo (t1) nunca sobrescribe ni descarta un respaldo más nuevo (t2)", async () => {
    const project = await createLocalProject("race-timestamp-test");
    try {
      await upsertEntry(project.id, "src/test.c", {
        isFolder: false,
        content: "v0",
        allowOverwrite: false
      });

      const t1 = Date.now() + 100;
      const t2 = t1 + 50;

      // Primero llega la versión más nueva (t2)
      await updateFileContent(project.id, "src/test.c", "version_completa_v2", { editedAt: t2 });
      // Luego llega tarde una transacción vieja (t1 < t2)
      await updateFileContent(project.id, "src/test.c", "version_a_medias_v1", { editedAt: t1 });

      const rec = await getEntryRecord(project.id, "src/test.c");
      assert.equal(rec.content, "version_completa_v2", "Una escritura vieja no debe pisar código más reciente");
      assert.equal(rec.updatedAt, t2);
    } finally {
      await deleteProject(project.id);
    }
  });

  test("app.js usa backupAndFlush() en studio-pwa-before-reload y dbCore.js reintenta errores asíncronos de conexión IDB", async () => {
    const appSrc = await fs.readFile(path.join(ROOT_DIR, "js", "app.js"), "utf-8");
    assert.match(appSrc, /"studio-pwa-before-reload"[\s\S]{0,200}autosaveManager\.backupAndFlush\(\)/);

    const dbCoreSrc = await fs.readFile(path.join(ROOT_DIR, "js", "storage", "db", "dbCore.js"), "utf-8");
    assert.match(dbCoreSrc, /isRecoverableIdbConnectionError/);
    assert.match(dbCoreSrc, /return await setupFn\(tx\)/);
  });
});
