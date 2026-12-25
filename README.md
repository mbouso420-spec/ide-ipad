# Studio IDE — Editor de Código Web para iPadOS y Escritorio

<p align="center">
  <img src="./docs/screenshots/01-studio-ide-overview.png" alt="Studio IDE — Vista General de las 3 Islas (Explorador, Editor CodeMirror 6 y Asistente IA)" width="100%">
</p>

<p align="center">
  <a href="https://github.com/mbouso420-spec/ide-ipad/actions/workflows/ci.yml"><img src="https://github.com/mbouso420-spec/ide-ipad/actions/workflows/ci.yml/badge.svg" alt="Estado CI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/licencia-MIT-blue.svg" alt="Licencia MIT"></a>
  <a href="./CHANGELOG.md"><img src="https://img.shields.io/badge/versión-1.9.2-0ea5e9.svg" alt="Versión 1.9.2"></a>
  <a href="https://mbouso420-spec.github.io/ide-ipad/"><img src="https://img.shields.io/badge/demo-GitHub%20Pages-22c55e.svg" alt="Abrir Studio IDE"></a>
</p>

**Studio IDE** es un entorno de desarrollo web **100 % local-first y offline-first**, construido en ES Modules nativos sin bundler ni servidor intermedio, diseñado para programar con fluidez desde un **iPad** (PWA a pantalla completa en Safari y **Stage Manager**) y desde una **PC de escritorio**.

- **Aplicación web (Demo en vivo):** https://mbouso420-spec.github.io/ide-ipad/
- **Versión actual:** `1.9.2` · **Caché SW:** `studio-ide-shell-v61` · **Historial completo:** [`CHANGELOG.md`](./CHANGELOG.md)
- **Documentación:** [Manual de Usuario (`MANUAL_DE_USUARIO.md`)](./MANUAL_DE_USUARIO.md) · [Política de Seguridad (`SECURITY.md`)](./SECURITY.md) · [Términos, Privacidad y Cookies (`legal.html`, ES/EN)](./legal.html) · [Resumen para IA (`llms.txt`)](./llms.txt)

---

## Tabla de Contenidos

- [Empezar en 30 segundos](#empezar-en-30-segundos)
- [Características principales](#características-principales)
  - [1. Interfaz Bento Edge C.2 y Editor CodeMirror 6](#1-interfaz-bento-edge-c2-y-editor-codemirror-6)
  - [2. Internacionalización (i18n en 6 idiomas)](#2-internacionalización-i18n-en-6-idiomas)
  - [3. Asistente de IA integrado (opcional y sin servidor propio)](#3-asistente-de-ia-integrado-opcional-y-sin-servidor-propio)
  - [4. Vista previa en vivo, Previews JSON/CSS, SQLite, Python y C/C++](#4-vista-previa-en-vivo-previews-jsoncss-sqlite-python-y-cc)
  - [5. Persistencia offline y Sincronización con GitHub](#5-persistencia-offline-y-sincronización-con-github)
- [Seguridad, Privacidad y Arquitectura Offline](#seguridad-privacidad-y-arquitectura-offline)
- [Estructura del Proyecto](#estructura-del-proyecto)
- [Verificación de Calidad y Pruebas](#verificación-de-calidad-y-pruebas)
- [Ejecución Local en Desarrollo](#ejecución-local-en-desarrollo)
- [Contribuir, Seguridad y Marco Legal](#contribuir-seguridad-y-marco-legal)
- [Licencia](#licencia)

---

## Empezar en 30 segundos

1. **Abrí la app:** entrá a [mbouso420-spec.github.io/ide-ipad](https://mbouso420-spec.github.io/ide-ipad/) (sin registro ni backend propio).
2. **Instalala como app (opcional, recomendado en iPad):** en Safari tocá **Compartir → Agregar a inicio**; en Chrome/Edge tocá el ícono de **Instalar app** en la barra de direcciones.
3. **Creá tu proyecto:** abrí el botón de nuevo proyecto en el Explorador y elegí una de las **5 plantillas iniciales** (*Web Estática*, *TypeScript + Módulos ES*, *Python 3*, *SQLite Playground* o *C / C++ Multi-archivo*).
4. **Probá tu código:** tocá **Vista previa** para ejecutar HTML/CSS/JS/TS/TSX, JSON, CSS, Markdown, Python 3, SQLite o C/C++/Rust/Go/Java/C# en entornos aislados.
5. **Personalizá a tu gusto:** desde **Configuración (`Cmd/Ctrl + ,`)** elegí idioma (6 idiomas), tema visual (10 temas WCAG 2.1 AA), proveedor IA opcional o revisá **Acerca de** y **`legal.html`**.

---

## Características principales

### 1. Interfaz Bento Edge C.2 y Editor CodeMirror 6

- **Riel lateral delgado (`#ide-activity-rail`) y 3 islas redimensionables:** accesos rápidos a **Archivos**, **Buscar**, **Repositorio Git** y **Ajustes** (`46px` escritorio / `52px` táctil `>= 44px`, barra inferior automática en pantallas angostas y ocultamiento en Modo Zen).
- **Explorador limpio con menú `···`:** múltiples proyectos locales (**5 plantillas**), repositorios GitHub, árbol jerárquico con **insignias de color en los 14 lenguajes** (`LANGUAGE_VISUAL_META`), menú contextual por *Long-Press* (~500 ms) con **Mover a…**, duplicar, descargar y eliminar, exportación `.zip` nativa (PKZIP 2.0) e importación segura hasta 5 MB.
- **Editor CodeMirror 6 con fallback offline resiliente:**
  - Pestañas múltiples con insignias de color, barra despejada con menú `···`, cierre rápido (`Alt/Cmd/Ctrl + W` o clic central) y confirmación ante cambios pendientes.
  - **Cajón inferior de Consola y Problemas (`bottomDrawer.js`, `Cmd/Ctrl + \``):** panel redimensionable unificado con salida en vivo de todos los lenguajes, redacción de secretos, salto `Ir a archivo:L#`, botón **Corregir con IA** y diagnósticos en vivo.
  - **Barra táctil de símbolos con Auto-Wrap:** envuelve selecciones automáticamente con `( )`, `{ }`, `[ ]`, `" "`, `' '` o ```` ``` ````.
  - **Apertura rápida (`Cmd/Ctrl + P`) y Paleta de Comandos (`Cmd/Ctrl + K` / `>`):** salto directo `:línea` y ejecución de acciones del IDE.
  - **Linting en vivo y Diagnósticos táctiles (`diagnosticsPanel.js`):** análisis en vivo con detección de rutas de imágenes rotas en HTML/CSS, regla de errores en scrollbar (`#editor-error-ruler`) y paridad transversal en los **14 lenguajes soportados** (HTML, CSS, JS, TS/JSX, JSON, Markdown, Python, SQL, C, C++, Rust, Go, Java y C#).
  - **Soporte integral de imágenes y DX:** vista previa de imágenes con dimensiones y peso, arrastrar/pegar directo sobre el editor hacia `assets/` y autocompletado de rutas relativas en HTML, CSS y Markdown.
  - **Split View y búsqueda global:** vista dividida con *Abrir en panel derecho* y scroll proporcional sincronizado, minimapa sensible al tema y búsqueda/reemplazo global con filtros glob anti-ReDoS y vista previa antes/después.
- **10 Temas Visuales WCAG 2.1 AA (`themeManager.js`):** 8 oscuros (*Studio Dark*, *Dracula*, *Nord*, *Monokai*, *Tokyo Night*, *Catppuccin Mocha*, *Gruvbox Dark*, *OLED Negro Puro*) y 2 claros (*Studio Light*, *Solarized Light*), sincronizados con `<meta name="theme-color">`, `BroadcastChannel` y CodeMirror 6.
- **Adaptación a Stage Manager y teclado virtual:** control dinámico de `visualViewport`, re-clamp automático al rotar o redimensionar y tooltips flotantes (`tooltipController.js`) para mouse/trackpad en iPadOS y PC.

<p align="center">
  <img src="./docs/screenshots/07-themes-and-appearance.png" alt="Configuración de Apariencia — 10 Temas Visuales WCAG 2.1 AA, Minimapa y Modo Teclado Físico iPad" width="100%">
</p>

### 2. Internacionalización (i18n en 6 idiomas)

Studio IDE está localizado en **6 idiomas** desde `js/i18n/` con selector inmediato en **Configuración (`Cmd/Ctrl + ,`) → Apariencia** (`#setting-language`):

- **Idiomas disponibles:** Español (`es`, base y fallback síncrono), English (`en`), Português (`pt`), Français (`fr`), Deutsch (`de`) e Italiano (`it`).
- **Carga diferida (*lazy loading*):** `es.js` se carga de forma estática para arranque instantáneo y los demás diccionarios se importan bajo demanda vía `import()` dinámico sin inflar el arranque en frío del iPad.
- **Paridad verificada:** los 6 archivos en `js/i18n/locales/` mantienen paridad 100 % de claves y placeholders `{param}`, validada automáticamente por `tests/i18n.test.js` tanto en locale `es-ES` como `en-US`.
- **Legal y metadatos bilingües:** la pestaña **Acerca de** resume Términos, Privacidad y Cookies en los 6 idiomas, y [`legal.html`](./legal.html) / [`llms.txt`](./llms.txt) incluyen resumen en inglés (`#en`).

### 3. Asistente de IA integrado (opcional y sin servidor propio)

<p align="center">
  <img src="./docs/screenshots/04-ai-assistant.png" alt="Asistente de IA Integrado con Presupuesto de Contexto y Contador de Tokens en Vivo" width="100%">
</p>

- **Proveedores directos desde el navegador:**
  - **Google Gemini (AI Studio):** `gemini-3-flash-preview` (recomendado por defecto), `gemma-4-31b-it`, `gemma-4-26b-a4b-it`.
  - **Groq:** `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`.
  - **OpenRouter:** `openrouter/free` (auto-router `:free`) y modelos gratuitos activos.
  - **Mistral / Codestral:** `codestral-latest`, `devstral-small-latest`, `mistral-small-latest`.
  - **OpenAI-compatible (opcional / BYO):** soporte para conectar tu propio endpoint compatible (ej. Ollama, LM Studio o servidor compatible).
- **Controles avanzados en Configuración → Modelos:** ajuste de **temperatura** (`#setting-ai-temperature`), **presupuesto de contexto** (`#setting-ai-context-budget`: 8k–64k tokens), rastreo en vivo de **cuotas y horarios de restablecimiento** en tu zona horaria, contador local de uso, enlaces directos a consolas oficiales y **Simulador visual de cuotas** en memoria.
- **Validación inmediata y múltiples hilos:** detecta API keys malformadas antes de enviar, gestiona hasta **5 conversaciones independientes por proyecto** con renombrado inline (`customTitle`) y conteo parcial al cancelar streams.
- **Contexto inteligente (`projectContextGraph.js`):** mapa de carpeta actual y relaciones entre archivos (`import`, `#include`, HTML/CSS), menciones `@archivo` (hasta 8), chip **Cargar N relacionados** para repos GitHub lazy, comandos rápidos (`/fix`, `/explain`, `/test`), planes multi-archivo con **Visor Diff** y barra **Cambio IA aplicado · Deshacer** en 1 toque.
- **Seguridad en respuestas:** redacción automática de secretos en prompts y errores, y enlaces Markdown sanitizados (`target="_blank" rel="noopener noreferrer"`).

<p align="center">
  <img src="./docs/screenshots/08-ai-quotas-and-models.png" alt="Panel de Proveedores IA, Rastreo de Cuotas en Vivo y Simulador Visual" width="100%">
</p>

### 4. Vista previa en vivo, Previews JSON/CSS, SQLite, Python y C/C++

<p align="center">
  <img src="./docs/screenshots/02-live-preview-responsive.png" alt="Vista Previa Web Multi-Página con Selector Responsivo de Dispositivos (Móvil, Tablet y Escritorio)" width="100%">
</p>

- **Web multi-página y Bundler ESM 100 % offline (`moduleBundler.js`):** resuelve automáticamente el `.html` que enlaza tu `.js`/`.css`, intercepta enlaces relativos y formularios con botones **Atrás / Adelante**, descarga assets lazy de GitHub, inyecta `@import` CSS y transpila TypeScript/JSX/ESM sin depender de `blob:` URLs ni red.
- **Previews standalone para JSON y CSS:** además de HTML, JS, TS/TSX, Markdown e imágenes, podés abrir **JSON** (árbol colapsable formateado con validación y copia rápida) y **CSS** (muestrario HTML aislado bajo sandbox con tus estilos en vivo).
- **Live Preview Dock y Simulador Apple:** acoplamiento lateral junto al editor (`>= 900px`) con auto-recarga debounced (`650 ms`), más 6 marcos realistas en CSS puro (**iPhone SE**, **iPhone X**, **iPhone 16 Pro**, **iPhone Pro Max**, **iPad Air** y **Escritorio 100%**) con rotación, barra Safari iOS y auto-fit vía `ResizeObserver`.
- **SQLite en Blob Web Worker (`sql.js` WASM):** ejecución DDL/DML aislada con botón **Detener**, timeout de 15 s, paginación de 50 filas, chips de las últimas 10 consultas por proyecto y exportación `.csv`/`.json` autenticada.
- **Python 3 multi-archivo (`Pyodide` Web Worker):** monta automáticamente `.py`/`.txt`/`.csv`/`.json` del proyecto en FS virtual, admite `input()` sin bloqueos, botón **Detener** y TTL inactivo de 120 s.
- **C / C++20 offline con `@yowasp/clang` WASM (`WASM_RUNTIME_CACHE` dedicado) + Wandbox:**
  - Compilación online en Wandbox (GCC 14 C17/C++20) y **compilación 100 % offline en Clang WASM** (`-std=c++20 -fno-exceptions`, `-O1` para menor RAM en iPadOS) con **fallback automático WASI → Wandbox** (y confirmación previa antes de descargar ~100 MB).
  - Los binarios WASM pesados se almacenan en un **caché dedicado (`studio-ide-wasm-v1`)** separado del `RUNTIME_CACHE` de módulos ESM, evitando evicciones inmediatas. Desde **Configuración → Almacenamiento** podés ver su tamaño y vaciarlo en 1 toque.
  - Terminal interactiva paso a paso (`std::cin >>` con consumo seguro de whitespace `std::ws`, `scanf`, `batch stdin` con chips de historial reciente), límite anti-cascada (`-fmax-errors=5` / `-ferror-limit=5`), marcadores rojos de error con salto al editor y cierre automático en `pagehide`.
- **Markdown enriquecido y Modo offline estricto:** TOC clicable, task-lists y etiquetas de lenguaje bajo `sandbox=""` y CSP `default-src 'none'`; el **Modo offline estricto** bloquea recursos externos `https:` en HTML y Markdown.
- **Imágenes grandes en GitHub:** soporte hasta **25 MB** por imagen remota con `resolve-asset` bajo demanda (`srcset`, `<source>`, `<video poster>`, SVG `<image>`, `image-set()`).
- **Protección `LoopGuard` y «Corregir con IA»:** corta bucles infinitos (AST, `2.5 s`), tormentas de microtasks (`2.500` saltos), ReDoS e iterables infinitos; `consoleErrorParser.js` genera botones **Ir a archivo:L#** y **Corregir con IA** con redacción automática de secretos.

<p align="center">
  <img src="./docs/screenshots/10-sql-runner-interactive.png" alt="Motor SQLite 3 WASM en Vivo con Consola de Consultas y Exportación CSV/JSON" width="100%">
</p>

<p align="center">
  <img src="./docs/screenshots/03-c-runner-interactive.png" alt="Runner C/C++ Nativo con Terminal Interactiva Paso a Paso y Detección de Errores GCC" width="100%">
</p>

<p align="center">
  <img src="./docs/screenshots/11-live-preview-dock-and-ai-fix.png" alt="Live Preview Dock acoplado al editor con Auto-Recarga, salto directo a archivo y línea desde consola y botón Corregir con IA" width="100%">
</p>

### 5. Persistencia offline y Sincronización con GitHub

<p align="center">
  <img src="./docs/screenshots/05-github-branches-sync.png" alt="Sincronización con GitHub, Gestión de Ramas y Commits Atómicos" width="100%">
</p>

- **Autoguardado en `IndexedDB`** con respaldo síncrono de emergencia ante suspensiones de Safari.
- **Cliente nativo `fetch` para GitHub REST API v3 (sin `@octokit/core`):**
  - Apertura rápida con descarga perezosa (*lazy*) de archivos bajo demanda y **Modo Offline** (`[Offline]`).
  - **Ramas e historial de commits (`githubHistoryPanel.js`):** selector/creación de ramas y vista desplegable con **Diff** y **Restaurar** por archivo.
  - **Pre-commit selectivo, Merge 3-way y commits atómicos:** descarte individual, detección de divergencias/conflictos y preservación de modos ejecutables (`100755`).
  - **Secret Scanner pre-push (`SecretLeakError`):** bloquea automáticamente API keys, PATs o claves privadas PEM antes de subir a repositorios o Gists privados.

---

## Seguridad, Privacidad y Arquitectura Offline

<p align="center">
  <img src="./docs/screenshots/09-storage-vault-pwa.png" alt="Almacenamiento Local IndexedDB, Actualizaciones PWA en 1 Toque y Bóveda Cifrada AES-GCM 256" width="100%">
</p>

1. **CSP y Sandbox aislado:** `index.html` restringe orígenes a GitHub, proveedores IA, Wandbox, `esm.sh` y `cdn.jsdelivr.net`, sin peticiones remotas a Google Fonts (`font-src 'self' data:`). `#preview-iframe` corre sin `allow-same-origin`, con CSP estricta por modo, filtro de rutas sensibles (`.env*`, `*.vault.json`, `*.pem`, `*.key`) y puente **`MessageChannel` efímero** autenticado con nonce de un solo uso.
2. **Service Worker (`studio-ide-shell-v61`):**
   - App Shell con **126 entradas en `APP_SHELL_URLS`** (110 JS + 8 CSS + 3 assets + `./`, `./index.html`, `./manifest.json`, `./legal.html` y `./llms.txt`), disponibles incluso offline.
   - **Cachés separados:** `studio-ide-runtime-v2` (LRU acotado con pines de CodeMirror/Acorn para módulos ESM) y **`studio-ide-wasm-v1` (`WASM_RUNTIME_CACHE`)** dedicado a binarios WASM pesados (~100 MB) con botón de consulta y limpieza en Configuración.
   - Actualización PWA controlada por el usuario mediante banner flotante y mensaje `SKIP_WAITING` (nunca `self.skipWaiting()` automático en `install`).
3. **Blindaje de credenciales (`credentialGuard.js` y `keyVaultCrypto.js`):**
   - Lockout progresivo persistente (`30s → 2m → 5m`), validación pre-vuelo CRLF/entropía, lista negra de sesión por huella criptográfica de 96 bits y redacción automática de secretos.
   - Bóveda portátil `.vault.json` cifrada con **`AES-GCM 256` + `PBKDF2-HMAC-SHA256` (600.000 iteraciones OWASP 2023)** y contraseña maestra ≥ 10 caracteres (retrocompatible con bóvedas previas).
   - Respaldo local de emergencia en `IndexedDB` v2 cifrado con `AES-GCM 256` y `CryptoKey` no exportable.
4. **Cero telemetría y marco legal transparente:** sin cookies de seguimiento ni servidores propios. Consultá [`legal.html`](./legal.html) (con resumen en inglés y cláusulas de GDPR, CCPA/CPRA, ePrivacy, COPPA y Ley N.º 25.326 AAIP) o la pestaña **Acerca de** dentro del IDE.

---

## Estructura del Proyecto

```text
.
├── index.html                        # Shell principal, CSP, importmap (15 módulos CodeMirror/Lezer), diálogos accesibles
├── legal.html                        # Términos, privacidad, IA, cookies (ES + resumen EN, CSP default-src 'none', offline)
├── llms.txt                          # Resumen bilingüe ES/EN estructurado para búsqueda con IA generativa
├── robots.txt                        # Directivas para buscadores y rastreadores IA
├── sitemap.xml                       # Mapa del sitio publicado en GitHub Pages
├── google740bfd571dbc0706.html       # Verificación de propiedad en Google Search Console
├── manifest.json                     # Manifiesto Web App (PWA standalone para iPadOS y escritorio)
├── sw.js                             # Service Worker v61 (App Shell Network-First + WASM_RUNTIME_CACHE + SKIP_WAITING)
├── AGENTS.md                         # Reglas de arquitectura, i18n, versionado, PWA y QA
├── README.md                         # Documentación técnica del proyecto
├── MANUAL_DE_USUARIO.md              # Manual paso a paso para usuario final (iPad y PC)
├── CHANGELOG.md                      # Historial detallado de versiones (Keep a Changelog)
├── SECURITY.md                       # Política de seguridad y reporte privado de vulnerabilidades
├── CONTRIBUTING.md                   # Guía de contribución y convenciones
├── CODE_OF_CONDUCT.md                # Código de conducta (Contributor Covenant v2.1)
├── LICENSE                           # Licencia MIT (Copyright 2026 Mateo Bouso)
├── .editorconfig                     # Convenciones de formato y finales de línea LF
├── .gitattributes                    # Normalización LF y archivos binarios en Git
├── .nojekyll                         # Desactiva Jekyll en GitHub Pages
├── .github/
│   ├── workflows/
│   │   ├── ci.yml                    # CI en GitHub Actions (lint, unit es-ES/en-US, Chromium y WebKit E2E)
│   │   └── pages.yml                 # Despliegue limpio de sitio estático en GitHub Pages
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.md             # Plantilla para reporte de errores
│   │   └── feature_request.md        # Plantilla para propuesta de mejoras
│   ├── PULL_REQUEST_TEMPLATE.md      # Checklist obligatorio de Pull Requests
│   └── dependabot.yml                # Actualizaciones semanales de /tests y github-actions
├── assets/
│   ├── icon.svg                      # Isotipo vectorial (full-bleed en zona segura maskable)
│   ├── apple-touch-icon.png          # Icono 180x180 para pantalla de inicio iPadOS
│   └── icon-512.png                  # Icono 512x512 para instalación PWA
├── css/
│   ├── tokens.css                    # Tokens OKLCH WCAG 2.1 AA (10 temas), tipografía, espaciado y z-index
│   ├── base.css                      # Reset accesible, overscroll-behavior y focus visible
│   ├── layout.css                    # Riel lateral, 3 islas, drawers Stage Manager y visualViewport
│   ├── editor.css                    # Pestañas, CodeMirror 6, diagnósticos táctiles y minimapa
│   ├── chat.css                      # Panel IA, tokens, menciones @archivo y Markdown seguro
│   ├── workspace.css                 # Explorador, ramas, Diff, visor y terminal C/C++
│   ├── device-frames.css             # Marcos realistas de iPhone/iPad en CSS puro
│   └── app.css                       # Importador central y utilidades globales
├── docs/screenshots/                 # Capturas de pantalla de la interfaz y flujos
├── scripts/
│   └── take_real_screenshots.js      # Generador automatizado de capturas en Chromium real
├── js/
│   ├── app.js                        # Raíz de composición central del IDE
│   ├── ai/                           # Asistente IA, grafo de contexto, cuotas y proveedores (10 archivos)
│   │   ├── providers/                # credentialsStore.js, quotaTracker.js
│   │   └── ...                       # chatController, chatMessageView, chatPromptContext, chatSettingsPanel, markdownRenderer, mentionPopover, projectContextGraph, providers
│   ├── editor/                       # CodeMirror 6, fallback, formateador, linter, split view y minimapa (10 archivos)
│   ├── github/                       # Sincronización GitHub REST v3, ramas, merge 3-way, historial y Gists (8 archivos)
│   │   ├── controller/               # githubSyncUi.js
│   │   └── service/                  # githubGistService.js, githubSecurityAndAuth.js
│   ├── i18n/                         # Motor i18n con carga diferida y 6 locales pareados (7 archivos)
│   │   ├── i18n.js                   # Fallback síncrono es.js + import() dinámico para locales secundarios
│   │   └── locales/                  # es.js, en.js, pt.js, fr.js, de.js, it.js
│   ├── net/                          # Categorización de errores de red (networkErrors.js)
│   ├── preview/                      # Bundler ESM, LoopGuard, TS/JSX, Markdown, Python, SQLite, C/C++ WASM (27 archivos)
│   │   ├── bundler/                  # liveBindingsRewriter, moduleAstScanner, modulePathResolver, virtualRuntime
│   │   ├── c/                        # cCompilerClient, cInputGuard
│   │   ├── html/                     # assetResolver, consoleBridge, entrypointResolver, standalonePreviews
│   │   ├── sql/                      # sqlQueryUtils
│   │   └── ts/                       # jsxExpander, tsTokenizer, typeStripper
│   ├── search/                       # Búsqueda y reemplazo global anti-ReDoS (projectSearch.js)
│   ├── security/                     # credentialGuard.js y keyVaultCrypto.js (AES-GCM 256 / PBKDF2 600k)
│   ├── storage/                      # IndexedDB v2, plantillas, respaldo de emergencia, ZIP nativo (10 archivos)
│   │   └── db/                       # dbCore, projectTemplates, workspaceEntries, workspaceGithubSync, workspaceProjects
│   ├── ui/                           # Controladores UI, temas, simulador, drawer y modales (20 archivos)
│   │   └── preview/                  # deviceFrameController.js, previewConsolePanel.js
│   ├── utils/                        # dom.js, encoding.js, storage.js
│   └── workspace/                    # Autoguardado, BroadcastChannel, lazy sync, ciclo de vida y pestañas (10 archivos)
└── tests/                            # Suite aislada de Node QA, ESLint, helpers y E2E Chromium/WebKit
    └── helpers/                      # Utilidades compartidas (appMeta.js, staticServer.js, swHarness.js)
```

---

## Verificación de Calidad y Pruebas

Todas las dependencias de desarrollo y QA viven aisladas en `tests/package.json`; la raíz del repositorio es **100 % estática**.

**Linux / macOS:**

```bash
node --test tests/lint.test.js
npm --prefix tests test
npm --prefix tests run test:e2e
npm --prefix tests run test:e2e:webkit
```

**Windows PowerShell** (usar `npm.cmd` por la política de ejecución de `npm.ps1`):

```powershell
node --test tests/lint.test.js
npm.cmd --prefix tests test
npm.cmd --prefix tests run test:e2e
npm.cmd --prefix tests run test:e2e:webkit
```

Cobertura de la suite (verificada con `npm.cmd --prefix tests test`: **987/987 pruebas en 239 suites**, 0 fallos, tanto en `es-ES` como `en-US`, más **3/3 Chromium E2E** y **3/3 WebKit E2E**):
- **Análisis estático (ESLint):** limpia sobre `js/**/*.js`, `sw.js`, `scripts/*.js` y `tests/*.{js,mjs}` (0 errores, 0 warnings).
- **Unitarias e integración:** paridad i18n en 6 idiomas, 10 temas WCAG 2.1 AA, bundler ESM offline, transpilador TS/JSX, `LoopGuard`, C++20 Clang WASM y `std::cin`, SQLite Blob Worker, Python Pyodide FS, previews JSON/CSS/Markdown, búsqueda global anti-ReDoS y bóveda `AES-GCM 256` (`PBKDF2 600k`).
- **Seguridad y resiliencia:** auditorías Red Team, Secret Scanner pre-push, concurrencia multi-pestaña, *Soak & Endurance*, *AppSec Auth Hardening* e integridad de Service Worker (`SHELL_CACHE`, `APP_SHELL_URLS`, `WASM_RUNTIME_CACHE`).
- **E2E cross-engine:** `tests/browser.e2e.mjs` (Chromium) y `tests/webkit.e2e.mjs` (WebKit / Safari iPadOS).

El detalle cronológico por versión está en [`CHANGELOG.md`](./CHANGELOG.md).

---

## Ejecución Local en Desarrollo

```bash
# Servidor HTTP estático nativo de Python 3
python -m http.server 8080

# O bien mediante Node.js
npx serve .
```

Abrí `http://localhost:8080` en tu navegador.

---

## Contribuir, Seguridad y Marco Legal

- **Manual de Usuario:** [`MANUAL_DE_USUARIO.md`](./MANUAL_DE_USUARIO.md)
- **Cómo contribuir:** [`CONTRIBUTING.md`](./CONTRIBUTING.md) y [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md)
- **Reportar vulnerabilidades (privado):** [`SECURITY.md`](./SECURITY.md) — no abras Issues públicos para fallos de seguridad.
- **Términos, Privacidad y Cookies:** [`legal.html`](./legal.html) (disponible offline y accesible desde **Configuración → Acerca de**).

## Licencia

Este proyecto está bajo la **Licencia MIT**. Consultá [`LICENSE`](./LICENSE) para más detalles.  
Copyright (c) 2026 Mateo Bouso (`mbouso420-spec`).
