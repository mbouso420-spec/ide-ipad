# Política de Seguridad (`SECURITY.md`)

Agradecemos que informes vulnerabilidades de seguridad de forma responsable para proteger a los usuarios de **Studio IDE**.

## Versiones con soporte

| Versión | Soporte de seguridad |
| :--- | :--- |
| `1.9.x` | Sí (rama `main` activa) |
| `< 1.9.0` | No — se recomienda actualizar a la última versión |

Al ser una PWA alojada en GitHub Pages, la última versión publicada es la que reciben automáticamente todos los usuarios a través del banner de actualización controlada (`SKIP_WAITING`).

## Cómo reportar una vulnerabilidad

> **No abras un Issue público en GitHub** para reportar vulnerabilidades explotables, bypasses de sandbox, fallos de CSP o posibles fugas de credenciales.

Usá preferentemente **GitHub Private Vulnerability Reporting**:

1. Abrí un reporte privado en [github.com/mbouso420-spec/ide-ipad/security/advisories/new](https://github.com/mbouso420-spec/ide-ipad/security/advisories/new).
2. Incluí en el reporte:
   - Tipo de vulnerabilidad y archivos/módulos afectados.
   - Pasos mínimos para reproducir o prueba de concepto (PoC).
   - Impacto potencial (ej. escape de `iframe sandbox`, XSS, exposición de credenciales en `localStorage`/`IndexedDB`).
   - Navegador, sistema operativo y versión de Studio IDE / caché SW.
3. Si el reporte privado no estuviera disponible para tu cuenta, abrí un Issue breve sin detalles técnicos ni PoC pidiendo un canal privado de contacto.

## Plazos de respuesta estimados

Como proyecto open source independiente mantenido por una sola persona, los tiempos son de mejor esfuerzo:

- **Confirmación inicial:** ~72 horas.
- **Evaluación / triage:** ~7 días.
- **Parche y divulgación coordinada:** según severidad (prioridad alta para escapes de sandbox o filtración de credenciales).

## Alcance y arquitectura de seguridad

**Dentro del alcance:**
- Bypasses del `iframe sandbox` (sin `allow-same-origin`), del puente `MessageChannel` con nonce o de la CSP en `index.html`, `legal.html` y vistas previas.
- XSS o inyección HTML/SVG en `markdownRenderer.js`, `markdownPreview.js`, `diffModal.js`, `previewConsolePanel.js`, `htmlBundler.js` o vistas standalone.
- Fallos en `keyVaultCrypto.js` (`AES-GCM 256` / `PBKDF2-SHA256 600k` + AAD), `credentialGuard.js` o respaldo cifrado en `IndexedDB` v2.
- Bypasses del Secret Scanner pre-push en `githubSecurityAndAuth.js` o del filtro de rutas sensibles en `assetResolver.js`.
- Path traversal en importación/exportación `.zip`, `fileImport.js` o `modulePathResolver.js`.
- Denegación de servicio (ReDoS / escape de `LoopGuard`) en búsqueda global o previews.

**Fuera del alcance:**
- Vulnerabilidades, límites de cuota o políticas de datos en servicios externos opcionales (GitHub API, Google Gemini, Groq, OpenRouter, Mistral, Wandbox o CDNs `esm.sh` / `cdn.jsdelivr.net`).
- Exposición de credenciales causada por extensiones del navegador instaladas por el usuario o compromiso físico del dispositivo.
- Reportes automáticos sin impacto reproducible o sobre el comportamiento intencional de ejecutar JavaScript del propio usuario dentro del `iframe sandbox`.

## Divulgación responsable

Te pedimos darnos tiempo razonable para corregir el problema antes de publicarlo. Al publicar la corrección, acreditaremos tu reporte si así lo deseás.

---

*Security Policy (EN): Please do **not** open public GitHub Issues for exploitable vulnerabilities. Report them privately via [GitHub Private Vulnerability Reporting](https://github.com/mbouso420-spec/ide-ipad/security/advisories/new). Only `1.9.x` (current `main`) is actively supported. Out-of-scope: third-party optional services (GitHub, Gemini, Groq, OpenRouter, Mistral, Wandbox, CDNs), user-installed browser extensions, and physical device compromise.*
