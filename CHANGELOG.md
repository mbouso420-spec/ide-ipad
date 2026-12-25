# Historial de cambios (`CHANGELOG.md`)

Todos los cambios relevantes de **Studio IDE** se documentan en este archivo.
El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el proyecto adhiere a [Versionado Semántico](https://semver.org/lang/es/).

## [Unreleased]

---

## [1.9.2] — 2026-12-24

### Añadido
- Caché dedicado `WASM_RUNTIME_CACHE` (`studio-ide-wasm-v1`) en `sw.js` para runtimes pesados (`@yowasp/clang`, `pyodide`, `sql.js`), evitando evicción LRU en `RUNTIME_CACHE`, con consulta de tamaño y botón de limpieza desde **Configuración → Almacenamiento**.
- Precacheo offline de `./legal.html` y `./llms.txt` en `sw.js` (`studio-ide-shell-v61`).
- Controles en **Configuración → Modelos** para temperatura (`#setting-ai-temperature`), presupuesto de contexto (`#setting-ai-context-budget`) y proveedor opcional **OpenAI-compatible** (BYO endpoint con validación anti-SSRF).
- Previews standalone para **JSON** (árbol colapsable + validación) y **CSS** (muestrario HTML aislado bajo sandbox) y soporte `.jsx` standalone con `strictOffline`.
- Linter léxico offline extendido a los **14 lenguajes** (incluyendo C, C++, Rust, Go, Java, C#, Python, SQL y Markdown), catálogos de autocompletado Markdown/JSON y resaltado CM6 lazy para Rust/Go/Java.
- Estándares de comunidad y madurez OSS: `CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `.editorconfig`, `.gitattributes`, plantillas de Issues/PR y `.github/dependabot.yml`.
- Workflow dedicado `.github/workflows/pages.yml` (publicación filtrada del sitio estático) y endurecimiento de `.github/workflows/ci.yml` (matriz `es-ES`/`en-US`, `npm audit`, caché Playwright).
- Resumen bilingüe (ES/EN) en `legal.html` y `llms.txt`.

### Cambiado
- **Contraste WCAG 2.1 AA (`>= 4.5:1`)** corregido en los 10 temas y objetivos táctiles elevados a **`>= 44px`** bajo `@media (pointer: coarse)` con validez WAI-ARIA 1.2.
- **Arranque en frío optimizado (`88 → 76` módulos estáticos):** `js/i18n/i18n.js` con carga diferida (*lazy loading*) de locales secundarios (`841` claves × 6 idiomas) y `fallbackEditor.js`/`liveLinter.js`/`tsTranspiler.js` diferidos.
- `js/ai/providers.js`: `gemini-3-flash-preview` como modelo por defecto, desbloqueo de `gemini-3.8-flash`/`3.5-flash-lite`, ventanas de contexto reales en Mistral/OpenRouter, respeto de modelos custom, `Retry-After` y `delta.reasoning_content`.
- `README.md` y `MANUAL_DE_USUARIO.md` reorganizados con onboarding directo, 11 capturas actualizadas y referencias sincronizadas.
- `tests/helpers/appMeta.js`, `staticServer.js`, `swHarness.js` y `tests/eslint.config.js` unificados como fuente única de verdad en QA.

### Corregido
- Corrupción en reemplazo regex con coincidencias vacías (`projectSearch.js`), rotación atómica sin degradación silenciosa a texto plano (`dbCore.js`), reintento offline tras `QuotaExceededError` y exportación ZIP segura (`githubLazySync.js`, `explorerActions.js`), debounce de backup de emergencia (`autosaveManager.js`, `emergencyBackup.js`) y protección de buffer en conflictos multi-pestaña (`broadcastSync.js`).
- Enmascarado de errores `__studio_*` y multi-archivo C/C++/Java en `cInputGuard.js`/`cCompilerClient.js`, `SystemExit` y rutas `..` válidas en `pythonRunner.js`, parser de tracebacks en español (`consoleErrorParser.js`) y preservación exacta de líneas en TS/JSX (`typeStripper.js`/`jsxExpander.js`).
- Redacción de secretos en `promptToSend`/`messagesForAi`, diff/confirmación + undo multi-nivel lazy en `aiApplyBridge.js`, Pull inteligente, confirmación de sobrescritura y manejo de `403` SSO/SAML sin envenenar tokens en GitHub.

---

## [1.9.1] — 2026-12-24

### Añadido
- Optimización para motores de búsqueda con IA generativa: `llms.txt`, `robots.txt` actualizado, `max-snippet:-1` y JSON-LD `@graph` enriquecido.
- Documento legal público [`legal.html`](./legal.html) con CSP propia estricta (`default-src 'none'`), licencia MIT, política de uso aceptable, descargo de IA, GDPR, CCPA/CPRA, Directiva ePrivacy, COPPA y cláusulas obligatorias de **Ley N.º 25.326 / Disp. DNPDP N.º 10/2008 (AAIP Argentina)**.
- Sección de Términos, Privacidad y Cookies/Almacenamiento local en los **6 idiomas** dentro de la pestaña **Acerca de**.
- `SW v60` (`studio-ide-shell-v60`).

### Cambiado
- Eliminación total de peticiones remotas a Google Fonts (`font-src 'self' data:`) para proteger la IP del usuario desde la carga inicial.

---

## [1.9.0] — 2026-12-23

### Añadido
- **Internacionalización (`i18n`) completa en 6 idiomas** (`es`, `en`, `pt`, `fr`, `de`, `it`) con selector `#setting-language` en Configuración, paridad de claves/placeholders y `SW v58` → `SW v59`.
- **Compilación offline C++20 STL en Clang WASM** (`-std=c++20 -fno-exceptions`) con fallback automático `WASI → Wandbox`.
- Pestaña **Acerca de** en Configuración, metadatos SEO / Open Graph / `WebSite` JSON-LD, `sitemap.xml`, favicon PNG e ícono de GitHub adaptativo en la barra superior.

### Corregido
- Entrada interactiva secuencial `std::cin >>` con consumo seguro de whitespace (`std::ws`) y salida detallada en runtime.
- Pulidos de geometría en `#preview-dialog` y Split View.
- Tests deterministas para entornos CI `en-US` (`themes_and_sw.test.js` y `tests/setup.js`).

---

## [1.8.0] — 2026-12-18

### Añadido
- **Rediseño visual Bento Edge C.2** en los 10 temas WCAG 2.1 AA: riel lateral izquierdo delgado `#ide-activity-rail`, barra superior minimalista sin breadcrumb redundante y menús de desborde `···` en Explorador y Editor.
- **Insignias de color por lenguaje** con paridad en los **14 lenguajes soportados** (`LANGUAGE_VISUAL_META` / `getLanguageVisualMeta`) y logos vectoriales.
- **Cajón inferior integrado y redimensionable de Consola y Problemas** (`bottomDrawer.js`, atajo `Cmd/Ctrl + \``) con espejo multi-lenguaje de ejecución, redacción de secretos y salto a archivo/línea.
- Actualización del catálogo de proveedores IA gratuitos y `SW v57`.

### Corregido
- Corrección de ancho acoplado (`panel-assistant`) y limpieza verificada de código muerto.

---

## [1.7.0] — 2026-12-16

### Añadido
- **Simulador Realista de Dispositivos Apple** en CSS puro (`deviceFrameController.js` + `device-frames.css`): 6 presets (**iPhone SE**, **iPhone X**, **iPhone 16 Pro**, **iPhone Pro Max**, **iPad Air** y **Escritorio 100%**), Notch, Dynamic Island, Touch ID, rotación Portrait/Landscape, barra de Safari iOS, auto-fit con `ResizeObserver` y persistencia.
- `SW v56`.

---

## [1.6.1] — 2026-12-16

### Añadido
- **SQLite en Blob Web Worker dedicado** con botón Detener (`#btn-stop-sql`) y timeout automático de 15 s.
- **Puente `MessageChannel` efímero por carga** en HTML/SQL/Python con nonce de un solo uso y cierre automático.
- **Modo offline estricto en Vista Previa** (`#settings-strict-offline-preview`), bloqueando recursos/imágenes externas (`https:`) en HTML y Markdown.
- **Respaldo de credenciales en `IndexedDB` v2** cifrado con `AES-GCM 256` y `CryptoKey` no exportable (`extractable: false`).
- **Modularización acíclica** de 6 subsistemas grandes: `providers/`, `c/`, `sql/`, `github/service/`, `github/controller/` y `ui/preview/`.
- Suite E2E cross-engine en CI y `SW v54` → `SW v55`.

### Seguridad
- Remediación integral Red Team en 10 dominios (sandbox, CSP, nonce, `MessageChannel`, runtimes, storage, sync y modularización).
- `LoopGuard` ampliado contra tormentas de microtasks (`async`/`Promise.then`), ReDoS, iterables infinitos en `Array.from` y bypasses de `Function.prototype.constructor` / `with(...)`.

---

## [1.6.0] — 2026-12-15

### Añadido
- **Live Preview Dock** acoplable junto al editor (`>= 900px`) con redimensionamiento, persistencia y auto-recarga debounced (`650 ms`).
- **Parser multi-lenguaje de errores de consola** (`consoleErrorParser.js`), mapeo exacto `srcdoc → archivo:línea`, botón **Ir a archivo:L#** y **Corregir con IA** en 1 toque con redacción automática de secretos.
- `SW v53`.

---

## [1.5.3] — 2026-12-12

### Añadido
- Botón **Aplicar actualización ahora** en 1 toque dentro de **Configuración → Almacenamiento** cuando hay una versión esperando en el Service Worker.
- Endurecimiento integral de auditoría de 14 agentes, undo offline y `SW v50` → `SW v52`.
- Reintentos automáticos con fallback Clang WASM en C/C++ y símbolos `<` `>` en la barra rápida.
- Sección para abrir y restaurar cualquier Gist privado o URL desde GitHub.

### Corregido
- Correcciones E2E en TS/JSX, `allow-forms`, diagnósticos GCC, Undo al formatear y Explorador (`SW v48`–`v49`).

---

## [1.5.2] — 2026-12-08

### Añadido
- Tooltips flotantes inteligentes (`tooltipController.js`) para mouse/trackpad en iPadOS y PC.
- Límite anti-cascada en compilación C/C++ (`-fmax-errors=5` / `-ferror-limit=5`) y botón **Limpiar diagnósticos**.
- Horarios de restablecimiento de cuota en los 4 proveedores IA.

### Corregido
- Guardado local en `IndexedDB`, timestamps monotónicos de edición, respaldo instantáneo de emergencia y flush en recarga PWA (`SW v46`–`v47`).
- Superposición de errores y limpieza de diagnósticos en Split View.

---

## [1.5.1] — 2026-12-04

### Añadido
- **Múltiples conversaciones IA por proyecto (hasta 5 hilos)** con renombrado inline (`customTitle`) y conteo parcial al cancelar streams.
- **Acción «Mover a…»** en el menú contextual del Explorador.
- **Búsqueda Global** con filtros glob lineales anti-ReDoS y vista previa antes/después del reemplazo masivo.
- **Split View** con *Abrir en panel derecho* desde pestaña y scroll proporcional sincronizado.
- **Python 3 multi-archivo en Pyodide FS** y **Vista Previa Markdown** con anclas, TOC, task-lists y etiqueta de lenguaje bajo `sandbox=""`.
- Historial SQL y `stdin` C/C++ por proyecto, más cierre `pagehide` de Clang WASM.
- **Bóveda `.vault.json` endurecida** a **600.000 iteraciones `PBKDF2-HMAC-SHA256`** (OWASP 2023) y contraseña maestra ≥ 10 caracteres.
- `SW v45`.

---

## [1.5.0] — 2026-12-03

### Añadido
- **10 temas visuales WCAG 2.1 AA** (`themeManager.js`) con cuadrícula visual de muestras, sincronización de `theme-color` y `BroadcastChannel`.
- **Rastreo real de cuotas IA**, uso local auto-reiniciable en la zona horaria del dispositivo, enlaces a consolas oficiales y **Simulador visual de cuotas**.
- **Grafo de contexto IA** (`projectContextGraph.js`), precarga de relacionados en GitHub y **Deshacer último cambio IA** en 1 toque.
- **Historial de commits recientes de GitHub** (`githubHistoryPanel.js`) con Diff y Restaurar por archivo.
- **Banner flotante de actualización PWA (`SKIP_WAITING`)**, indicador de versión instalada y botones manuales en Configuración.
- **Soporte integral de imágenes hasta 25 MB** en repos GitHub (`resolve-asset` extendido a `srcset`/`<source>`/`<video poster>`/SVG `<image>`/`image-set()`) y DX de imágenes en editor.
- **Panel táctil de Diagnósticos** y linting en vivo JS/TS/TSX/JSON/HTML/CSS.
- `SW v34` → `SW v44`.

---

## [1.4.0] — 2026-11-17

### Añadido
- Arquitectura modular consolidada tras auditoría integral de 12 agentes.
- Paleta de comandos unificada (`Cmd/Ctrl + K`), Modo Zen (`Cmd/Ctrl + Alt + Z`) y mejoras de ergonomía táctil en el Explorador.
- Soporte ampliado de imágenes en HTML, visor standalone, Markdown y drag-and-drop en editor.
- Resolución de imágenes dinámicas en catálogos JS/JSON y rutas Unicode en `srcdoc`.

---

## [1.2.0] — 2026-11-11

### Añadido
- **Bundler de ES Modules 100 % offline** (`moduleBundler.js`) compatible con CSP estricta en `<iframe srcdoc sandbox>`.
- Precacheo de los módulos CDN del importmap en `sw.js` (`SW v29`).
- Suite E2E cross-engine en **WebKit/Playwright** (`tests/webkit.e2e.mjs`) y modularización del núcleo.

---

## [1.1.0] — 2026-11-11

### Añadido
- **Bóveda cifrada portátil `AES-GCM 256`**.
- **Pull con Merge 3-way** en GitHub y resolución de conflictos.
- **Formateador offline** (`Shift + Alt + F`), transpilador **TS/JSX offline** y **Mini-REPL**.
- Suite E2E en Chromium real (`tests/browser.e2e.mjs`) y workflow de **CI en GitHub Actions**.

---

## [1.0.0] — 2026-11-11

### Añadido
- Lanzamiento inicial formal de **Studio IDE** como PWA local-first y offline-first para iPadOS y escritorio.
- Editor CodeMirror 6 con 14 lenguajes, autocompletado, Split View, minimapa y búsqueda global.
- Vistas previas aisladas (HTML/CSS/JS/TS, Python Pyodide, SQLite WASM, C/C++/Rust/Go/Java/C#), `LoopGuard` y terminal interactiva paso a paso.
- Asistente de IA gratuito directo desde el cliente (Gemini, Groq, OpenRouter, Mistral), menciones `@archivo` y Diff visual.
- Sincronización con GitHub REST API v3 (sin `@octokit/core`), Gists privados y exportación `.zip` nativa.
- Endurecimiento de seguridad con `credentialGuard.js` (lockout progresivo, lista negra por huella 96-bit y redacción de secretos).
- Licencia MIT (Copyright © 2026 Mateo Bouso).
