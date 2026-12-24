# Studio IDE — Editor de Código Web para iPadOS y Escritorio

<p align="center">
  <img src="./docs/screenshots/01-studio-ide-overview.png" alt="Studio IDE — Vista General de las 3 Islas (Explorador, Editor CodeMirror 6 y Asistente IA)" width="100%">
</p>

**Studio IDE** es un entorno de desarrollo web ligero, modular y 100% offline-first sin servidores intermedios, diseñado específicamente para programar con fluidez desde un **iPad** (instalado como PWA a pantalla completa en Safari y adaptable a ventanas de **Stage Manager**) así como desde una **PC de escritorio**.

- **Versión actual:** `1.9.1`
- **Aplicación web (GitHub Pages):** https://mbouso420-spec.github.io/ide-ipad/
- **Manual de Usuario paso a paso:** [Ver Manual de Usuario completo (`MANUAL_DE_USUARIO.md`)](./MANUAL_DE_USUARIO.md)
- **Suite de pruebas automáticas:** 973 pruebas automatizadas en 236 suites (`npm --prefix tests test`: 1/1 ESLint + 972 pruebas unitarias y de QA en `test:unit`) + suites E2E en Chromium (`npm --prefix tests run test:e2e`, 3/3) y WebKit/Safari (`npm --prefix tests run test:e2e:webkit`, 3/3) (v1.9.1 Optimización para búsquedas con IA generativa `llms.txt`/`robots.txt`/`max-snippet:-1`/JSON-LD enriquecido + documento legal público `legal.html` y sección de Términos, Privacidad y Cookies/Almacenamiento local en 6 idiomas; v1.9.0 Soporte completo de internacionalización `i18n` en **6 idiomas** —Español, Inglés, Portugués, Francés, Alemán e Italiano— con selector en Ajustes, metadatos SEO/Open Graph/JSON-LD + pestaña **Acerca de**, compilación offline **C++20 STL en Clang WASM** con `-std=c++20 -fno-exceptions` + fallback automático WASI→Wandbox, entrada interactiva secuencial `std::cin >>` con consumo seguro de whitespace y pulidos de geometría en `#preview-dialog` y Split View; v1.8.0 Rediseño visual **Bento Edge C.2** en los 10 temas WCAG 2.1 AA: riel vertical izquierdo delgado `#ide-activity-rail`, barra superior minimalista sin píldora breadcrumb, insignias de color con paridad estricta en los 14 lenguajes soportados vía `LANGUAGE_VISUAL_META`/`getLanguageVisualMeta`, cabeceras despejadas con menús `···` en Explorador y Editor, minimapa sutil, cajón inferior integrado y redimensionable de **Consola y Problemas** `bottomDrawer.js` con atajo `Cmd/Ctrl + \`` + espejo multi-lenguaje de ejecución y limpieza verificada de código muerto; v1.7.0 Simulador Realista de Dispositivos Apple en CSS puro —iPhone SE/X/16 Pro/Pro Max e iPad Air, Notch, Dynamic Island, Touch ID, rotación Portrait/Landscape, barra Safari iOS, auto-fit `ResizeObserver` y persistencia—; endurecimiento v1.6.1: SQLite en Blob Web Worker + botón Detener + timeout 15s, puente `MessageChannel` efímero por carga en HTML/SQL/Python, Modo offline estricto en Vista Previa, respaldo de credenciales `IndexedDB` v2 cifrado con `AES-GCM 256` y clave no exportable, protección `LoopGuard` contra tormentas de microtasks, ReDoS, iterables infinitos y bypass `Function.prototype.constructor`/`with(...)`, y arquitectura modular acíclica en `providers/`, `c/`, `sql/`, `github/service/`, `github/controller/` y `ui/preview/`; Live Preview Dock acoplable con auto-recarga debounced, salto directo a archivo/línea desde consola multi-lenguaje vía `consoleErrorParser.js` + mapa exacto `srcdoc -> archivo:línea` y botón «Corregir con IA» en 1 toque desde consola, diagnósticos y compiladores con redacción de secretos; tests unitarios, 10 temas WCAG 2.1 AA y motor `themeManager`, tooltips flotantes al pasar el cursor en iPad/PC (`tooltipController.js`), múltiples conversaciones IA por proyecto hasta 5 hilos con renombrado inline `customTitle` y conteo parcial al abortar streams, aviso inmediato ante API keys inválidas, grafo de contexto y correlatividad entre archivos para IA, precarga de relacionados y deshacer último cambio IA, rastreo de cuotas + horarios de restablecimiento en los 4 proveedores IA + uso local con reinicio automático en zona horaria del dispositivo + consolas oficiales y simulador sin contaminación de estado, carga integral de imágenes hasta 25 MB en repos GitHub con `resolve-asset` extendido a `srcset`/`<source>`/`<video poster>`/SVG `<image>` + `image-set()` y DX de imágenes en editor, Python 3 multi-archivo en Pyodide FS, Vista Previa Markdown con anclas/TOC/task-lists/lenguaje bajo `sandbox=""`, Búsqueda Global con filtros glob lineales anti-ReDoS y vista previa antes/después de reemplazo masivo, Split View con abrir desde pestaña y scroll proporcional sincronizado, historial SQL y `stdin` C/C++ por proyecto, límite anti-cascada C/C++ (`-fmax-errors=5`/`-ferror-limit=5`) + botón Limpiar diagnósticos + cierre `pagehide` de Clang WASM, acción «Mover a…» en Explorador, historial de commits de GitHub con Diff y Restaurar por archivo, persistencia reforzada `freeze`/espejo de pestañas, bundler de módulos ES offline, diagnósticos táctiles y linting JS/TS/TSX/JSON/HTML/CSS, lazy loading de runtimes, integridad PWA SW v60 con banner `SKIP_WAITING`, indicador de versión instalada y poda LRU con pines protegidos, bóveda PBKDF2 600.000 iteraciones OWASP 2023, endurecimiento Red Team integral en 10 dominios de sandbox/CSP/nonce/MessageChannel/runtimes/storage/sync/modularización, concurrencia multi-pestaña, *Soak & Endurance*, *AppSec Auth Hardening* y pruebas E2E en navegadores reales, 0 fallos en la suite completa).

---

## Características principales

### 1. Interfaz Bento Edge C.2 (riel izquierdo + 3 islas) optimizada para iPadOS y Escritorio
- **Riel lateral izquierdo (`#ide-activity-rail`) y barra superior minimalista:**
  - Navegación vertical delgada (`46px` escritorio / `52px` táctil con objetivos `>= 44px`, barra inferior automática en pantallas angostas y ocultamiento en Modo Zen) con los 4 accesos permanentes: **Archivos**, **Buscar**, **Repositorio Git** (con indicador discreto de commits pendientes) y **Ajustes** anclado al pie.
  - Barra superior limpia con la marca **Studio IDE** a la izquierda (sin píldora breadcrumb redundante en el centro) y botones **Asistente** y **Vista previa** a la derecha.
- **Isla izquierda (Explorador):**
  - Gestión de múltiples proyectos locales (con **5 plantillas iniciales** desde el modal de nuevo proyecto) o vinculados a repositorios de GitHub, con cabecera despejada y menú de desborde **`···`** (`#btn-explorer-more`) para importar, exportar archivo/ZIP, Gist privado, copia offline y eliminar proyecto.
  - Árbol jerárquico de carpetas y archivos con **insignias de color por lenguaje** (paridad en los 14 lenguajes soportados vía `LANGUAGE_VISUAL_META`), creación, renombrado y borrado inline accesible (acciones de fila reveladas en `:hover`/`:focus-within` y en fila activa en táctil, sin popups que bloqueen Safari ni pérdida de posición de scroll).
  - **Menú contextual táctil (`Long-Press` ~500ms y clic derecho):** menú flotante para renombrar, **mover a…** (selector inline de carpetas existentes incluida `Raíz /` o subcarpeta nueva, con bloqueo de movimientos recursivos), duplicar inteligentemente (ej. `archivo.copia.js`, `archivo.copia 2.js`), descargar y eliminar.
  - **Trampa de foco accesible:** navegación fluida con `Tab` / `Shift+Tab` dentro de los formularios inline.
  - **Exportación e importación segura:** descarga del proyecto completo en formato `.zip` estándar (PKZIP 2.0 nativo 100% offline) y límite de seguridad de 5 MB en importaciones con detección de codificación.
  - **Monitor de almacenamiento persistente:** pie compacto de una línea con estado de autoguardado y cuota en vivo (`navigator.storage.estimate`).
- **Isla central (Editor CodeMirror 6 con fallback resiliente):**
  - Soporte de pestañas múltiples con **insignias de color por lenguaje**, barra de herramientas despejada (acciones directas `Deshacer`, `Rehacer`, `Buscar`, `Formatear`, `Vista dividida` + menú **`···`** `#btn-editor-more` con ajuste de línea, minimapa, barra de símbolos, zoom y consola), liberación inmediata de memoria (`dropFileState`) al cerrarlas y poda automática de estados inactivos cuando la pestaña pasa a segundo plano (`document.hidden`).
  - **Cajón inferior integrado de Consola y Problemas (`js/ui/bottomDrawer.js`, `Cmd/Ctrl + \``):** panel redimensionable encima de la barra de estado (con persistencia de altura y acceso desde `#btn-toggle-console` o Paleta de Comandos) que unifica la pestaña **Consola** (espejo en vivo de HTML/JS/TS/TSX, Python, SQL, Markdown y compiladores C/C++/Rust/Go/Java/C# con redacción de secretos, salto `Ir a archivo:L#` y «Corregir con IA») y la pestaña **Problemas** (alojando `#diagnostics-panel`).
  - **Atajos de cierre rápido:** `Alt + W`, `Cmd + W`, `Ctrl + W` o clic central del mouse/trackpad (`auxclick`).
  - **Protección contra pérdida de datos:** diálogo modal de confirmación accesible (`#confirm-dialog`) si se intenta cerrar una pestaña con cambios pendientes frente al repositorio.
  - **Barra táctil de símbolos con Auto-Wrap:** al seleccionar texto y tocar delimitadores (`( )`, `{ }`, `[ ]`, `" "`, `' '`, ```` ``` ````), el contenido seleccionado se envuelve automáticamente conservando la selección interna.
  - **Paleta de apertura rápida (`Cmd + P` / `Ctrl + P`) y comandos (`Cmd + K` / `>`):** filtrado instantáneo de archivos con debounce, salto directo a línea mediante la sintaxis `:número` (ej. `app.js:140` o `:45`) y ejecución de acciones del IDE.
  - **Linting en vivo y Panel táctil de Diagnósticos (`diagnosticsPanel.js`):** análisis automático en vivo para **JavaScript, TypeScript/TSX/JSX (offline), JSON, HTML y CSS** (tanto en CodeMirror 6 como en el editor de respaldo), incluyendo **detección 100% offline de rutas de imágenes rotas, escapes `../` o discrepancias de mayúsculas/minúsculas** en HTML/CSS, con indicador interactivo en la barra de estado (`#status-diagnostics-btn`), regla visual en el scrollbar (`#editor-error-ruler`) y panel táctil deslizable (`#diagnostics-panel`) para saltar a cada error o advertencia con un toque o enviarlo al Asistente IA con el botón **IA**.
  - **Soporte y gestión integral de imágenes y DX en editor:** visualización de imágenes (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.ico`) con cuadrícula de transparencia, dimensiones naturales (`ancho × alto px`) y tamaño; carga y reemplazo vía botón, Drag & Drop o portapapeles (`Ctrl+V` / `Cmd+V`); **autocompletado de rutas relativas de imágenes del proyecto** dentro de `<img src>`, `<source srcset>`, CSS `url(...)` y Markdown `![]()`; y **arrastrar/pegar imágenes directo sobre el editor** para importarlas de forma segura en `assets/` e insertar la referencia relativa en el cursor. Incrustación completa offline en Live Preview HTML (`<img>`, `<picture>`, `srcset`, favicons, posters, SVG `<image>`, `style.backgroundImage` dinámico vía JS, `import img from "./..."`, SVGs de Illustrator/Inkscape con `<![CDATA[...]]>` y fondos CSS hasta 5 MB sin agotar el presupuesto de hojas de estilo) y documentos Markdown (`![alt](...)`).
  - **10 Temas Visuales WCAG 2.1 AA (`themeManager.js`):** 8 temas oscuros (`Studio Dark`, `Dracula`, `Nord`, `Monokai`, `Tokyo Night`, `Catppuccin Mocha`, `Gruvbox Dark`, `OLED Negro Puro`) y 2 temas claros (`Studio Light`, `Solarized Light`), con tarjetas de muestra de colores (`#settings-theme-grid`) en Configuración → Apariencia y en la Paleta de Comandos (`Cmd + K`), sincronización de `<meta name="theme-color">`, `BroadcastChannel` multi-pestaña, reconfiguración dinámica de CodeMirror 6 (`{ dark: !isLight }`) y minimapa sensible al tema.
  - Resaltado de sintaxis, indentación y autocompletado para los **14 lenguajes soportados (HTML, CSS, JavaScript, TypeScript/JSX, JSON, Markdown, Python, SQL, C, C++, Rust, Go, Java y C#)**, **vista dividida (*Split View*)** con botón *"Abrir en panel derecho"* en cada pestaña y toggle *"Sincronizar scroll"* proporcional en el panel secundario, minimapa lateral optimizado (con pausa de `ResizeObserver` en pestaña oculta), **búsqueda y reemplazo global** con filtros incluir/excluir por ruta o extensión (glob lineal anti-ReDoS) y vista previa de resumen antes/después previa a *Reemplazar todo*, y control de tamaño tipográfico.
- **Adaptación a Stage Manager y teclado virtual:**
  - Control dinámico de `visualViewport`, aislamiento de scroll (`overscroll-behavior: none` / `contain` + `contain: layout style`) y optimizaciones de composición/GPU en iPadOS.
  - Re-clamp dinámico e instantáneo de dimensiones de paneles ante cambios de orientación de pantalla (`orientationchange`, `screen.orientation`) o redimensionamiento de ventanas en Stage Manager.

<p align="center">
  <img src="./docs/screenshots/07-themes-and-appearance.png" alt="Configuración de Apariencia — 10 Temas Visuales WCAG 2.1 AA, Minimapa y Modo Teclado Físico iPad" width="100%">
</p>

### 2. Asistente de IA integrado (APIs gratuitas y seguras)

<p align="center">
  <img src="./docs/screenshots/04-ai-assistant.png" alt="Asistente de IA Integrado con Presupuesto de Contexto y Contador de Tokens en Vivo" width="100%">
</p>

- Conexión directa desde el navegador con niveles gratuitos de **Groq** (`openai/gpt-oss-120b`), **Google Gemini** (`AI Studio`), **OpenRouter** (`openrouter/free`) y **Mistral** (`La Plateforme`), con **aviso inmediato ante API keys inválidas** (caracteres de control, saltos de línea, no Latin-1 o espacios internos al pegar/escribir, sin exponer la clave), sincronización automática de modelos, **rastreo en vivo de cuota, uso real en el dispositivo y restablecimiento en tu zona horaria** (cabeceras `x-ratelimit-*` de Groq/Mistral/OpenRouter, `retryDelay` de Gemini en `429`, contador local auto-reiniciable con tokens reales de `usageMetadata`/`x_groq.usage` y conteo parcial estimado al cancelar un stream a la mitad, cuenta regresiva en vivo de 1 s adaptada dinámicamente a la zona horaria del dispositivo —medianoche PT en Gemini, `00:00 UTC` en OpenRouter, 1° del mes en Mistral y ventana 24 h en Groq—, enlaces directos seguros `https://` a las consolas oficiales de cuota y **Modo Simulación visual** `Simular cuota` en memoria sin alterar credenciales ni `localStorage`).
- **Múltiples conversaciones IA por proyecto (hasta 5 hilos):** barra táctil compacta (`#chat-threads-bar`) encima del flujo de mensajes para crear (`+ Nuevo`), alternar, **renombrar inline** (`Enter`/`Escape`, persistido con `customTitle`) o eliminar hasta 5 hilos aislados por proyecto en `localStorage` con título automático y migración transparente del historial previo.
- **Contexto inteligente de proyecto, carpeta actual y correlatividad (`projectContextGraph.js`):** el prompt del sistema incluye un mapa compacto del proyecto (priorizando la carpeta del archivo activo y etiquetando binarios `[binario]`), detecta relaciones de ida y vuelta entre archivos (imports JS/TS/Python/Rust, `#include` C/C++ con emparejamiento cabecera/fuente, enlaces HTML/CSS) y adjunta automáticamente archivos de texto relacionados; además aplica **reglas de contexto pasivo** para responder saludos o preguntas conceptuales independientes (ej. `printf`) de forma breve y natural sin reenviar ni analizar tu código activo.
- **Menciones `@archivo`, precarga de relacionados GitHub y planes multi-archivo:** autocompletado `@archivo` para adjuntar hasta 8 archivos adicionales del workspace, chip rápido **"Cargar N relacionados"** cuando el archivo activo enlaza archivos remotos aún no descargados (`lazy`), aplicación multi-archivo con **Visor de Diferencias (Diff)** selectivo + rollback atómico y barra **"Cambio IA aplicado · Deshacer"** para revertir en 1 toque el último cambio aplicado por la IA (incluyendo archivos creados en lote).
- **Presupuesto y truncamiento inteligente de contexto:** preserva cabecera y pie del código advirtiendo líneas omitidas para evitar agotar la ventana de contexto de modelos gratuitos, con suspensión automática de cálculos de tokens cuando el panel de chat está oculto o en Modo Zen.
- **Contador de tokens en tiempo real:** estimador visual (~4 caracteres por token) en el compositor del chat sin clonar todo el proyecto.
- **Regeneración rápida de respuestas:** botón dedicado para reintentar la última consulta con un solo toque.
- **Saneamiento automático del historial y rutas:** limpia notas de interrupción y bloquea caracteres de control C0/C1 o BiDi en rutas detectadas dentro de bloques de código.
- **Enlaces Markdown seguros:** renderizado sanitizado con `target="_blank"` y `rel="noopener noreferrer"`, bloqueando esquemas no seguros (`javascript:`, `data:`).
- **Acciones directas en bloques de código:** *En cursor*, *Reemplazar código* (reemplaza limpiamente el archivo completo si no hay selección o el fragmento seleccionado si lo hay, evitando sobrescrituras accidentales en el cursor), *Copiar* y *Aplicar archivo* con apertura previa del **Visor de Diferencias (Diff)** visual en verde y rojo.

<p align="center">
  <img src="./docs/screenshots/08-ai-quotas-and-models.png" alt="Panel de Proveedores IA, Rastreo de Cuotas en Vivo y Simulador Visual" width="100%">
</p>

### 3. Vista previa contextual en vivo, Consola, Multi-Página, SQLite y C/C++

<p align="center">
  <img src="./docs/screenshots/02-live-preview-responsive.png" alt="Vista Previa Web Multi-Página con Selector Responsivo de Dispositivos (Móvil, Tablet y Escritorio)" width="100%">
</p>

- **Resolución inteligente de punto de entrada:** al presionar *Vista previa* estando parado en un `.js` o `.css`, el motor busca en el workspace el `.html` que lo referencia directamente o el `index.html` principal, ensayando la aplicación web completa en lugar de correr scripts aislados.
- **Navegación multi-página e Historial web:** Total Interceptor en el iframe que captura enlaces locales relativos (`<a href="contacto.html">`), envíos de `<form>` y llamadas de navegación programática (`location.assign`), ofreciendo botones de **Atrás / Adelante** y un selector desplegable de páginas HTML en la barra superior.
- **Precarga y descarga bajo demanda inteligente (GitHub Lazy):** en repositorios remotos donde los archivos no están descargados previamente (`contentLoaded: false`), el motor de vista previa descarga automáticamente el HTML destino y todos los assets CSS y JS vinculados antes de compilar el iframe, evitando pantallas en blanco y estilos rotos.
- **Inlining recursivo de `@import url(...)` en CSS y Bundler ES Modules 100% Offline (`moduleBundler.js`):** empaqueta hojas de estilo modulares con `@import`, transpila archivos `.ts`/`.tsx`/`.jsx` y compila grafos locales de `import`/`export` (incluyendo barril `index.ts`, ciclos, `.json`, `.css` e `import type`) dentro de un registro virtual compatible con la CSP estricta (sin depender de `blob:` URLs ni red en `<iframe srcdoc sandbox>`).
- **Selector de páginas HTML optimizado y sin duplicados:** exclusión de carpetas de dependencias y artefactos de empaquetado (`node_modules`, `.git`, `dist`, `build`, `.next`, `.cache`, `out`, etc.), deduplicación por ruta normalizada y desambiguación automática de nombres con rutas relativas para evitar opciones triplicadas.
- **Bases de datos SQLite en vivo (.sql) en Web Worker dedicado:** ejecución directa de sentencias DDL/DML mediante WebAssembly en memoria (`sql.js`) aislada en un **Blob Web Worker** dedicado con botón **Detener** (`#btn-stop-sql`), corte automático por **timeout de 15 s**, liberación en `visibilitychange`/`pagehide` y fallback automático al hilo principal si `Worker` no está disponible; incluye tablas interactivas con paginación fluida de 50 filas por página (`PAGE_SIZE = 50`), contador de filas afectadas, editor de consultas rápidas con **chips de historial SQL reciente por proyecto** (últimas 10 consultas en 1 toque) y exportación segura a `.csv` o `.json` vía canal autenticado `postMessage` con tope de seguridad por filas.

<p align="center">
  <img src="./docs/screenshots/10-sql-runner-interactive.png" alt="Motor SQLite 3 WASM en Vivo con Consola de Consultas y Exportación CSV/JSON" width="100%">
</p>

<p align="center">
  <img src="./docs/screenshots/03-c-runner-interactive.png" alt="Runner C/C++ Nativo con Terminal Interactiva Paso a Paso y Detección de Errores GCC" width="100%">
</p>

- **Aislamiento y Runner nativo de C y C++ (.c, .cpp, .h) con fallback Clang WASM offline:** ejecución en un shell nativo del modal con **Terminal Interactiva Paso a Paso** (con línea de comando `>`, historial con flechas Arriba/Abajo, entrada por lotes `batch stdin` con **chips de entradas recientes por proyecto**), compilación multi-archivo online en Wandbox (GCC 14 C17/C++20) y **fallback automático/manual 100% offline con `@yowasp/clang` WASM + runtime WASI preview1** en Web Worker (`-O1` por defecto para menor uso de RAM en iPadOS).
- **Detección y señalización de errores GCC (Línea roja y Tooltip):** parseo automático de las líneas de error del compilador (`file:line:col: error: ...`), marcación visual con fondo rojo en CodeMirror 6 (`addErrorMarker`) y tooltip flotante con el mensaje del compilador, más salto interactivo al hacer clic sobre el error en la terminal.
- **Optimización para repositorios gigantes e iPadOS:** empaquetado perezoso con filtrado de directorios pesados (`node_modules`, `.git`, `dist`, `build`, etc.), límite ampliado a **25 MB** por imagen remota de GitHub (`MAX_GITHUB_IMAGE_BYTES`, formatos `.heic`/`.jfif`/`.avif`/etc. y resolución bajo demanda vía `postMessage` autenticado `resolve-asset` extendida a `srcset`/`<source>`, `<video poster>`, SVG `<image>` e `image-set()` inline), presupuesto adaptativo de assets en runtime (`64 MB` táctil / `128 MB` escritorio) y terminación automática de Web Workers de Pyodide (TTL inactivo 120 s) y Clang al pasar la pestaña a segundo plano (`document.hidden`), salir de la página (`pagehide`) o cerrar la vista previa.
- **Simulador Realista de Dispositivos Apple (`deviceFrameController.js` + `device-frames.css`):** emulación física en CSS puro 100% offline con 6 presets (**iPhone SE** Touch ID `375×667`, **iPhone X** Notch `375×812`, **iPhone 16 Pro** Dynamic Island `402×874`, **iPhone Pro Max** Dynamic Island `440×956`, **iPad Air** `820×1180` y **Escritorio 100%**), sincronización bidireccional con botones rápidos (`iPhone` / `iPad` / `100%`), rotación **Portrait / Landscape**, toggle de **barra de Safari iOS** (con altura real descontada del viewport y URL activa), barra de estado iOS, autoajuste proporcional (*auto-fit* `0.2–1.0` vía `ResizeObserver` tanto en modal como en Dock) e indicador en vivo de dimensiones y escala.
- **Protección contra bucles infinitos (Loop Guard):**
  - **JavaScript / HTML / REPL (`loopGuard.js`):** instrumentación de bucles vía AST (Acorn) que interrumpe bucles infinitos a los 2,5 s indicando el número de línea exacto para proteger la memoria del iPad, ampliada en v1.6.1 con corte de **tormentas de microtasks** (`async`/`Promise.then` con límite de `2500` saltos), bloqueo preventivo de **ReDoS** (`isLikelyCatastrophicRegex` sobre `RegExp.prototype.test`/`exec` en cadenas `>= 24` chars), guardia sobre iterables infinitos en `Array.from` y captura de intrínsecos nativos (`Function.prototype`) resistente a sobrescrituras y `with(...)`.
  - **Python 3 multi-archivo en Pyodide FS:** ejecución aislada en un **Web Worker** en segundo plano (Pyodide WebAssembly) con montaje automático de archivos `.py`/`.txt`/`.csv`/`.json` del proyecto (excluyendo rutas sensibles) para usar `import` y `open(...)` sin configuración, y botón de **Detener** inmediato que aborta bucles infinitos sin congelar la interfaz.
- **Vista Previa Markdown enriquecida y Modo Offline Estricto:** anclas en encabezados + índice desplegable clicable (TOC), checkboxes de listas de tareas y cabecera de lenguaje en bloques de código, manteniendo estricto aislamiento (`sandbox=""` y CSP `default-src 'none'`). Además, desde **Configuración → Editor** (`#settings-strict-offline-preview`, `ide.preview.strictOfflineMode`) podés activar el **Modo offline estricto en Vista Previa**, que endurece la CSP en HTML (`connect-src 'none'`, `img-src data: blob:`) y Markdown (`img-src data:`) bloqueando recursos/imágenes externas (`https:`) con aviso claro en español y refresco instantáneo de vistas previas activas.
- **Live Preview Dock con auto-recarga (`livePreviewModal.js`):** en pantallas anchas e iPad horizontal (`>= 900px`) podés acoplar la vista previa junto al editor moviendo el visor único sin duplicar `#preview-iframe` ni relajar el `sandbox`, redimensionar el panel con puntero o teclado, guardar tu preferencia en `localStorage` (con desacoplado automático en `< 900px`) y activar **Auto** para recargar HTML/CSS/JS/TS y Markdown con debounce de `650 ms` (excluido automáticamente en Python, SQL, C/C++ y pestañas ocultas).
- **Salto a línea desde consola multi-lenguaje y «Corregir con IA» en 1 toque (`consoleErrorParser.js`):** parsea ubicaciones de error en JS/TS/JSX/HTML (V8, Safari/WebKit, Firefox, `about:srcdoc`, TSX), Python/Pyodide (`/project/...`, `<exec>`), SQL (`(línea N)`) y compiladores C/C++/Rust/Go/Java/C#, mostrando botones táctiles `Ir a archivo:L#` y **Corregir con IA** tanto en la consola del visor como en el Panel de Diagnósticos y la terminal de compiladores (con contexto acotado `±25` líneas, tope de 4000 caracteres y redacción automática de secretos).

<p align="center">
  <img src="./docs/screenshots/11-live-preview-dock-and-ai-fix.png" alt="Live Preview Dock acoplado al editor con Auto-Recarga, salto directo a archivo y línea desde consola y botón Corregir con IA" width="100%">
</p>
- **Consola integrada:** captura de `console.log`, `warn`, `error`, trazas de Python con `input()` inline y Mini-REPL JS/TS autenticado.

### 4. Persistencia offline y Sincronización avanzada con GitHub

<p align="center">
  <img src="./docs/screenshots/05-github-branches-sync.png" alt="Sincronización con GitHub, Gestión de Ramas y Commits Atómicos" width="100%">
</p>

- Autoguardado continuo en **`IndexedDB`** con respaldo síncrono de emergencia (`localStorage`) ante suspensiones repentinas de Safari.
- **Cliente nativo `fetch` para GitHub REST API v3 (sin dependencia CDN de `@octokit/core`):**
  - **Apertura instantánea sin clonar todo:** visualización del árbol de directorios con descarga perezosa (*lazy*) de archivos bajo demanda.
  - **Gestión de Ramas (Branches) e Historial de Commits (`githubHistoryPanel.js`):** selector de rama activa, creación/bifurcación de nuevas ramas y panel desplegable **"Historial de commits recientes"** bajo demanda con fecha/hora en la zona horaria del dispositivo, despliegue perezoso de archivos tocados (`A`/`M`/`D`/`R`, `+add/-del`), acciones directas **Diff** (compara commit vs copia local) y **Restaurar** (con confirmación previa) por archivo y enlace seguro `Ver en GitHub ↗`.
  - **Pre-commit selectivo, Diff y Merge 3-way resiliente:** selección granular de archivos a incluir en el commit, descarte individual de cambios locales, detección de divergencias remotas (`RemoteAheadError`) y colisiones archivo-vs-carpeta antes de escribir en IndexedDB.
  - **Commits atómicos con Secret Scanner pre-push y detección de conflictos:** creación de árbol Git completo (altas, modificaciones y bajas en una sola transacción) preservando modos ejecutables (`100755`), protección contra blobs binarios vacíos, advertencia si quedan marcadores `<<<<<<<`/`=======`/`>>>>>>>` sin resolver y bloqueo automático previo a red (`SecretLeakError`) si algún archivo saliente contiene API keys, PATs o claves privadas PEM en Push, Gist o publicación de repositorios.
  - **Modo Offline:** descarga completa del repositorio (`[Offline]`) para trabajar en aviones o zonas sin conectividad.

---

## Seguridad y Arquitectura Offline

<p align="center">
  <img src="./docs/screenshots/09-storage-vault-pwa.png" alt="Almacenamiento Local IndexedDB, Actualizaciones PWA en 1 Toque y Bóveda Cifrada AES-GCM 256" width="100%">
</p>

1. **Content Security Policy (CSP) Estricta y Sandbox Dinámico de Previews:**
   - `index.html` declara una directiva CSP restrictiva que autoriza únicamente las APIs oficiales de GitHub y proveedores de IA (`api.github.com`, `gist.githubusercontent.com`, `generativelanguage.googleapis.com`, `api.groq.com`, `openrouter.ai`, `api.mistral.ai`), el compilador de C/C++ (`https://wandbox.org`), CDNs certificados para ESM y librerías WebAssembly (`esm.sh`, `cdn.jsdelivr.net`) y fuentes locales/del sistema (`font-src 'self' data:`, sin peticiones remotas a Google Fonts).
   - `#preview-iframe` inicia con `sandbox="allow-scripts"` y ajusta permisos dinámicamente por modo (`""` en Markdown, `"allow-scripts"` en Imagen/SQL/Python y `"allow-scripts allow-popups"` en HTML/JS/TS, eliminando `allow-popups-to-escape-sandbox`, `allow-modals` y `allow-downloads`), inyecta `<meta http-equiv="Content-Security-Policy">` estricto por modo (con variante **Modo offline estricto** `connect-src 'none'` / `img-src data: blob:` activable desde **Configuración → Editor**), excluye rutas sensibles (`.env*`, `*.vault.json`, `*secret*`, `*credential*`, `*.pem`, `*.key`) del bridge de assets y autentica un **puente `MessageChannel` efímero por carga** (`init-channel` con **nonce criptográfico de un solo uso** que se invalida tras conectar, buffer temprano de logs, `channelPort` privado y cierre automático `closeActiveChannelPort()` al recargar o desmontar el visor).
2. **Service Worker (`studio-ide-shell-v60` y `studio-ide-runtime-v2`) y actualización PWA en 1 toque:**
   - Estrategia **Network-First** con timeout acotado para el App Shell propio con reintentos exponenciales en precacheo, manejo estándar de `request.mode === "navigate"` vía `request.url` (evitando `TypeError` en Safari/WebKit y actualizando `./` y `./index.html`), guarda `only-if-cached`, soporte `{ ignoreSearch: true }` y protección contra respuestas HTTP 5xx sobre caché válido.
   - **Actualización controlada para PWA en pantalla de inicio (iPadOS):** al detectarse una nueva versión en `waiting`, muestra un banner flotante **"Nueva versión disponible · Actualizar"** que guarda cambios pendientes (`studio-pwa-before-reload`), envía `SKIP_WAITING` y recarga limpio en 1 toque; además ofrece botones manuales **Aplicar actualización ahora** (en 1 toque desde el modal cuando hay actualización lista), **Buscar actualizaciones**, **Recargar app** e **indicador de versión instalada** (`Studio IDE v1.9.1 · Caché SW v60`) en **Configuración → Almacenamiento**.
   - Pre-cacheo completo 1:1 de los 110 módulos y submódulos JS, 8 hojas CSS y 3 iconos PWA vigentes (124 entradas en `APP_SHELL_URLS`), más Acorn y las 15 dependencias CDN del importmap CodeMirror/Lezer (calentados en segundo plano en `activate`, sin `@octokit/core` ni precalentamiento de Pyodide/Clang WASM durante `install`).
   - **Optimización para cuota y memoria en Safari/iPadOS:** poda LRU acotada por entradas (`180`) y bytes (`45 MB`) en `RUNTIME_CACHE` con **protección de pines** (CodeMirror 6 + Acorn nunca se evictan frente a WASM), throttling de poda (`15 s` / cada 5 escrituras), estimación realista para archivos `.zip`/`.whl`/`.bin` (`2 MB`) y `.wasm`/`.tar`/`.data` (`4 MB`), omisión de re-escaneo `.text()` sobre entradas `esm.sh` ya cacheadas y caché bajo demanda de binarios WASM pesados con timeout extendido de 60 s.
3. **Blindaje de Credenciales y Anti-Fuerza Bruta (`js/security/credentialGuard.js` y `js/security/keyVaultCrypto.js`):**
   - **Lockout progresivo y persistente (*Exponential Backoff & Lockout*):** ante intentos fallidos consecutivos (umbral de 4 fallos en `LOCKOUT_THRESHOLD`), bloquea nuevas peticiones/intentos por *scope* aislado (`github`, `ai:<providerId>` y `vault`) con ventanas progresivas de `30s -> 2m -> 5m` (`LOCKOUT_DURATIONS_MS`) persistidas entre recargas (`localStorage` / `sessionStorage`).
   - **Validación pre-vuelo de formato y entropía:** inspecciona localmente longitud, ausencia de espacios internos, prefijos esperados y entropía antes de ejecutar `fetch()` o importar packs de claves (`importKeysBundle`), bloqueando caracteres de control e inyecciones CRLF (`\r`/`\n`) en cabeceras HTTP.
   - **Lista negra de sesión por huella criptográfica:** registra huellas irreversibles de 96 bits (`fp_<24 hex>` sin fuga de longitud, `computeTokenFingerprint`) para credenciales rechazadas (`401`/`403`) y evita su reenvío repetido en la sesión sin almacenar el secreto rechazado.
   - **Higiene, Secret Scanner pre-push y redacción automática de secretos:** sanea mensajes de error, trazas, query strings sensibles y PATs clásicos/modernos mediante `redactSensitiveTokens`, enmascara vistas previas en el DOM con `maskCredentialPreview` y bloquea antes de abrir red (`scanEntriesForSecrets` / `SecretLeakError`) cualquier subida accidental de tokens, API keys o claves PEM a GitHub/Gists.
   - **Bóveda cifrada portátil AES-GCM 256 endurecida (`keyVaultCrypto.js`):** exportación e importación protegida con contraseña maestra de **mínimo 10 caracteres** (≥5 caracteres distintos) y **600.000 iteraciones `PBKDF2-HMAC-SHA256`** (OWASP 2023) + `AES-GCM-256` con AAD vía Web Crypto API (manteniendo retrocompatibilidad de lectura para bóvedas previas de 310k y legado), accesible desde Configuración → Almacenamiento y directamente desde el panel del asistente IA.
4. **Privacidad de credenciales y respaldo cifrado en IndexedDB v2 (`dbCore.js`):**
   Las API Keys y tokens personales (PAT) de GitHub nunca se envían a servidores intermedios ni a CDNs externos (`githubService.js` usa `fetch` nativo); residen en `localStorage` o `sessionStorage` según la preferencia del usuario, y su respaldo persistente de emergencia en `IndexedDB` v2 (`STORE_SECURE_BACKUPS`) se cifra con **AES-GCM 256 mediante una `CryptoKey` no exportable** (`extractable: false`) alojada en `STORE_CRYPTO_KEYS`, migrando de forma transparente registros legado en texto plano y purgando ambos almacenes al pasar a modo sesión.
5. **Empaquetador ZIP Nativo:**
   Implementación pura en JavaScript sin librerías externas para exportar proyectos a `.zip` cumpliendo estrictamente con la CSP y operando 100% fuera de línea.

---

## Estructura del Proyecto

```text
.
├── index.html                        # Shell principal, CSP, importmap (15 módulos CodeMirror/Lezer), diálogos accesibles
├── manifest.json                     # Manifiesto Web App (PWA standalone para iPadOS y escritorio)
├── sw.js                             # Service Worker v60 (App Shell Network-First + banner actualización SKIP_WAITING + Runtime Cache v2 LRU)
├── legal.html                        # Términos de uso, política de privacidad y aviso de cookies/almacenamiento local
├── llms.txt                          # Resumen estructurado de Studio IDE para motores de búsqueda con IA generativa
├── .github/workflows/ci.yml          # CI en GitHub Actions (lint, Node QA, Chromium E2E y WebKit E2E)
├── .nojekyll                         # Desactiva el procesamiento de Jekyll en GitHub Pages
├── README.md                         # Documentación técnica y arquitectura de la solución
├── MANUAL_DE_USUARIO.md              # Manual exhaustivo para el usuario final (iPad y PC)
├── assets/
│   ├── icon.svg                      # Isotipo vectorial (full-bleed en zona segura para maskable)
│   ├── apple-touch-icon.png          # Icono 180x180 para inicio de iPadOS
│   └── icon-512.png                  # Icono 512x512 para instalación PWA
├── css/
│   ├── tokens.css                    # Tokens de diseño (OKLCH WCAG 2.1 AA en los 10 temas oscuros/claros, tipografía, espaciado)
│   ├── base.css                      # Reset accesible, overscroll-behavior, focus visible y reglas base
│   ├── layout.css                    # 3 islas, drawers para Stage Manager y gestión de visualViewport
│   ├── editor.css                    # Pestañas, CodeMirror 6, diagnósticos táctiles, minimapa y scrollbars
│   ├── chat.css                      # Panel de IA, medidor de tokens, menciones @archivo y Markdown seguro
│   ├── workspace.css                 # Árbol de archivos, menú contextual, ramas, Diff, visor y terminal C/C++
│   ├── device-frames.css             # Marcos realistas de iPhone/iPad en CSS puro (Notch, Dynamic Island, Touch ID y Safari bar)
│   └── app.css                       # Importador central, utilidades globales y cascada táctil iOS/iPadOS
├── js/
│   ├── app.js                        # Raíz de composición central del IDE
│   ├── ai/
│   │   ├── chatController.js         # Orquestador del chat IA y guardas de visibilidad/rendimiento
│   │   ├── chatMessageView.js        # Motor DOM incremental SSE, bloques de código y planes multi-archivo
│   │   ├── chatPromptContext.js      # Menciones @archivo, estimación de tokens, prompts y comandos /fix /explain /test
│   │   ├── chatSettingsPanel.js      # Formulario de proveedores/modelos/claves, caché en memoria y acceso a bóveda
│   │   ├── markdownRenderer.js       # Renderizado Markdown seguro y detección endurecida de rutas/bloques
│   │   ├── mentionPopover.js         # Autocompletado `@archivo` (hasta 8 adjuntos) en el chat IA
│   │   ├── projectContextGraph.js    # Grafo de proyecto, carpeta actual y correlatividad entre archivos para la IA
│   │   ├── providers/
│   │   │   ├── credentialsStore.js   # Almacenamiento aislado, preferencias de razonamiento y respaldo cifrado de credenciales
│   │   │   └── quotaTracker.js       # Rastreo en vivo de cuotas, uso local y cálculo de restablecimiento en zona horaria
│   │   └── providers.js              # Fachada de proveedores IA, validación de claves, modelos en vivo y streaming SSE
│   ├── editor/
│   │   ├── autocompleteCatalog.js    # Vocabulario por lenguaje, caché de identificadores y barra táctil
│   │   ├── codeFormatter.js          # Formateador offline determinista (Shift+Alt+F)
│   │   ├── editorManager.js          # Motor CodeMirror 6, auto-wrap, poda en segundo plano y diagnósticos
│   │   ├── errorMarkersController.js # Marcadores de error en gutter/regla lateral y enlace al panel táctil
│   │   ├── fallbackEditor.js         # Editor de respaldo offline con paridad de linting en vivo y minimapa
│   │   ├── languageConfig.js         # Configuración de lenguajes, extensiones, perfiles de sintaxis e insignias visuales (14 lenguajes)
│   │   ├── liveLinter.js             # Linting en vivo para JS (Acorn lazy), TS/TSX (offline), JSON, HTML y CSS
│   │   ├── minimap.js                # Minimapa lateral canvas con debounce, ResizeObserver y dpr <= 2
│   │   ├── smartReplace.js           # Reemplazo inteligente de fragmentos IA por similitud estructural
│   │   └── splitEditorController.js  # Vista dividida paralela con redimensionamiento sincronizado
│   ├── github/
│   │   ├── controller/
│   │   │   └── githubSyncUi.js       # Renderizado DOM de estado de sincronización, ramas, pre-commit selectivo y conflictos
│   │   ├── service/
│   │   │   ├── githubGistService.js  # Creación, listado y restauración de respaldos en Gists privados
│   │   │   └── githubSecurityAndAuth.js # Secret Scanner, validación de rutas/repos, timeout y cliente HTTP GitHub
│   │   ├── githubController.js       # Fachada de repositorios, ramas, pre-commit selectivo y resolución de conflictos
│   │   ├── githubHistoryPanel.js     # Panel desplegable de historial de commits recientes y detalle de archivos tocados
│   │   ├── githubLocalBackupPanel.js # Respaldo en Gists privados y publicación segura de repositorios nuevos
│   │   ├── githubMerge.js            # Merge 3-way seguro, detección de colisiones archivo/carpeta y plan de pull
│   │   └── githubService.js          # Fachada GitHub REST v3 (sin @octokit/core), árboles y commits atómicos
│   ├── net/
│   │   └── networkErrors.js          # Manejo amigable y categorización de fallas de red
│   ├── preview/
│   │   ├── bundler/
│   │   │   ├── liveBindingsRewriter.js # Reescritura de live bindings ESM
│   │   │   ├── moduleAstScanner.js   # Escáner AST de imports/exports locales
│   │   │   ├── modulePathResolver.js # Resolución de rutas relativas, extensiones y barrels
│   │   │   └── virtualRuntime.js     # Registro virtual ESM compatible con CSP estricta
│   │   ├── c/
│   │   │   ├── cCompilerClient.js    # Cliente multi-archivo Wandbox (con caché y reintentos) y Clang WASM Worker
│   │   │   └── cInputGuard.js        # Guardia interactiva stdin/deltas, historial por proyecto y parser de errores GCC
│   │   ├── html/
│   │   │   ├── assetResolver.js      # Resolución de assets binarios/texto con presupuesto RAM y filtro de secretos
│   │   │   ├── consoleBridge.js      # Puente consola/REPL autenticado con MessageChannel/nonce, rate-limit y loop guard
│   │   │   ├── entrypointResolver.js # Detección de entrypoint HTML y navegación multi-página
│   │   │   └── standalonePreviews.js # Plantillas aisladas JS/TS/TSX e imágenes con CSP estricta
│   │   ├── sql/
│   │   │   └── sqlQueryUtils.js      # Paginación SQL, división segura de sentencias, exportación CSV/JSON e historial
│   │   ├── ts/
│   │   │   ├── jsxExpander.js        # Expansión JSX/TSX 100% offline
│   │   │   ├── tsTokenizer.js        # Tokenizador léxico TypeScript/JSX
│   │   │   └── typeStripper.js       # Eliminación determinista de anotaciones de tipo TS
│   │   ├── clangWorker.js            # Web Worker módulo ES bajo demanda con @yowasp/clang WASM (`-O1`)
│   │   ├── consoleErrorParser.js     # Parser multi-lenguaje de errores de consola, resolución de archivo y prompt IA redactado
│   │   ├── cRunner.js                # Fachada e interfaz terminal interactiva C/C++ (Wandbox + Clang WASM offline)
│   │   ├── htmlBundler.js            # Fachada de empaquetado HTML/CSS/JS/TS con sanitización meta/base y CSP
│   │   ├── jsTokenUtils.js           # Utilidades compartidas de escaneo léxico JS y emparejamiento de delimitadores
│   │   ├── loopGuard.js              # Protección contra bucles infinitos en JS/HTML/REPL vía AST
│   │   ├── markdownPreview.js        # Renderizado sanitizado de vistas previas Markdown
│   │   ├── moduleBundler.js          # Fachada offline de módulos ES para iframe sandbox
│   │   ├── previewUtils.js           # Utilidades de rutas, sanitización SVG y escape seguro
│   │   ├── pythonRunner.js           # Ejecutor aislado Python 3 (Pyodide Worker con TTL 120s y rAF batching)
│   │   ├── sqlRunner.js              # Motor SQLite interactivo con sql.js (WASM), paginación y exportación por nonce
│   │   ├── tsTranspiler.js           # Fachada del transpilador 100% offline para TypeScript y JSX/TSX
│   │   └── wasiRunner.js             # Runtime WASI preview1 puro en navegador/Worker (stdin/stdout/proc_exit)
│   ├── search/
│   │   └── projectSearch.js          # Búsqueda y reemplazo global en proyecto con protección anti-ReDoS
│   ├── security/
│   │   ├── credentialGuard.js        # Lockout persistente, validación pre-vuelo, huellas 96-bit y redacción
│   │   └── keyVaultCrypto.js         # Bóveda portátil AES-GCM 256 + PBKDF2-SHA256 (600k iteraciones OWASP 2023, ≥10 chars)
│   ├── storage/
│   │   ├── db/
│   │   │   ├── dbCore.js             # Inicialización y transacciones base de IndexedDB
│   │   │   ├── projectTemplates.js   # 5 plantillas de proyecto listas para iniciar
│   │   │   ├── workspaceEntries.js   # CRUD de archivos/carpetas y sanitización de rutas
│   │   │   ├── workspaceGithubSync.js # Estado de sincronización, cálculo de diffs y marcas de commit
│   │   │   └── workspaceProjects.js  # Gestión de proyectos locales y repositorios vinculados
│   │   ├── emergencyBackup.js        # Respaldo síncrono ante suspensiones repentinas de Safari
│   │   ├── fileImport.js             # Decodificación segura de archivos con límite de 5 MB
│   │   ├── storageQuota.js           # Monitor de cuota y uso (`navigator.storage.estimate`)
│   │   ├── workspaceDb.js            # Fachada unificada IndexedDB, diferencias locales y descarte de cambios
│   │   └── zipExporter.js            # Exportador ZIP nativo (PKZIP 2.0 y CRC-32)
│   ├── ui/
│   │   ├── binaryPreview.js          # Visor protegido de imágenes y archivos binarios (abort seguro de FileReader)
│   │   ├── bottomDrawer.js           # Cajón inferior integrado y redimensionable de Consola y Problemas (Cmd/Ctrl + `)
│   │   ├── confirmDialog.js          # Diálogo modal de confirmación accesible con protección anti-Enter accidental
│   │   ├── diagnosticsPanel.js       # Panel táctil de diagnósticos en vivo con salto a línea y botón «Corregir con IA»
│   │   ├── diffModal.js              # Visor de diferencias LCS por archivo y multi-archivo con caché de sesión
│   │   ├── explorerController.js     # Árbol del explorador, long-press, duplicación y listeners pasivos
│   │   ├── globalSearchModal.js      # Modal de búsqueda y reemplazo global en proyecto
│   │   ├── icons.js                  # Iconografía SVG optimizada
│   │   ├── keyboardRouter.js         # Enrutador global de atajos de teclado (Cmd/Ctrl)
│   │   ├── layout.js                 # Re-clamp de paneles, rotación, rAF resize y Stage Manager
│   │   ├── preview/
│   │   │   ├── deviceFrameController.js # Presets iPhone/iPad, métricas de viewport, auto-fit y persistencia
│   │   │   └── previewConsolePanel.js # Consola del visor, salto a archivo/línea, Corregir con IA, redacción de secretos e historial REPL
│   │   ├── livePreviewModal.js       # Fachada Vista previa Modal/Dock acoplable con MessageChannel, auto-recarga y sandbox dinámico
│   │   ├── projectModal.js           # Modal selector de 5 plantillas al crear proyectos locales nuevos
│   │   ├── quickOpenModal.js         # Paleta unificada: archivos (Cmd+P) y comandos (Cmd+K / >)
│   │   ├── settingsModal.js          # Gestión de 10 temas con tarjetas, cuotas/simulador IA, bóveda AES-GCM y atajos
│   │   ├── statusBarController.js    # Barra de estado: ruta, lenguaje, contador de diagnósticos, cursor y red
│   │   ├── symbolBar.js              # Barra táctil de símbolos dinámicos con Auto-Wrap
│   │   ├── themeManager.js           # Motor centralizado de los 10 temas WCAG, meta theme-color, broadcast y toggle claro/oscuro
│   │   └── tooltipController.js      # Tooltips flotantes al pasar el cursor (mouse/trackpad iPadOS y PC) sobre todos los botones
│   ├── utils/
│   │   ├── dom.js                    # Utilidades seguras de manipulación DOM y descarga de blobs
│   │   ├── encoding.js               # Conversión Base64/UTF-8 segura para archivos y binarios
│   │   └── storage.js                # Acceso tolerante a fallos sobre localStorage/sessionStorage
│   └── workspace/
│       ├── aiApplyBridge.js          # Aplicación de bloques y planes multi-archivo IA con Diff y rollback
│       ├── autosaveManager.js        # Autoguardado debounced en IndexedDB con respaldo ante QuotaExceededError
│       ├── broadcastSync.js          # Sincronización multi-pestaña vía BroadcastChannel
│       ├── commandPaletteRegistry.js # Registro centralizado de acciones para la Paleta de Comandos
│       ├── explorerActions.js        # CRUD del explorador, descargas, exportación ZIP, copia offline y Gist
│       ├── githubBlobCache.js        # Hidratación y caché local de blobs binarios/texto de GitHub
│       ├── githubLazySync.js         # Descarga perezosa (lazy) de archivos remotos bajo demanda
│       ├── projectLifecycle.js       # Cambio, creación y eliminación de proyectos, pestañas y formateador
│       ├── pwaBootstrap.js           # Tema inicial, restauración de credenciales y registro del Service Worker
│       └── tabManager.js             # Gestión del estado y ciclo de vida de pestañas abiertas
└── tests/                            # Suite automatizada con 973 pruebas en 236 suites + E2E Chromium y WebKit
```

---

## Verificación de Calidad y Pruebas

Para ejecutar la suite completa de pruebas unitarias y de integración sobre Node.js:

```bash
node --test tests/lint.test.js
npm --prefix tests test
npm --prefix tests run test:e2e
npm --prefix tests run test:e2e:webkit
```

Resultado actual:
- **1/1 verificación de análisis estático (ESLint)** limpia sobre `js/**/*.js`, `sw.js`, `scripts/*.js` y `tests/*.{js,mjs}` (`no-undef` + `no-unused-vars`, 0 errores, 0 warnings).
- **973 pruebas automatizadas en Node** distribuidas en **236 suites** (`npm --prefix tests test` = **1/1 ESLint** + **972 tests unitarios/QA** en `npm --prefix tests run test:unit`: Internacionalización `i18n` v1.9.0 en 6 idiomas con paridad 100% de claves/placeholders, compilación offline C++20 STL en Clang WASM `-std=c++20 -fno-exceptions` + fallback automático WASI→Wandbox, guarda interactiva secuencial `std::cin >>` con `std::ws` y salida runtime detallada; Rediseño Bento Edge C.2 v1.8.0 con riel izquierdo `#ide-activity-rail`, topbar sin breadcrumb, insignias de color en los 14 lenguajes vía `LANGUAGE_VISUAL_META`/`getLanguageVisualMeta`, cajón inferior `bottomDrawer.js` con consola multi-lenguaje/redacción de secretos/problemas/redimensionamiento, menús `···` de Explorador/Editor, fix de ancho Dock `panel-assistant` y prevención de regresiones de código muerto; Simulador Realista de Dispositivos Apple v1.7.0 con 6 presets, cálculo de viewport/biseles, auto-fit `ResizeObserver`, persistencia y desactivación segura por lenguaje en `deviceFrameController.js`; endurecimiento v1.6.1 con SQLite en Blob Web Worker + botón Detener + timeout 15s, puente `MessageChannel` efímero por carga en HTML/SQL/Python, Modo offline estricto en Vista Previa, respaldo de credenciales `IndexedDB` v2 cifrado con `AES-GCM 256` y clave no exportable, protección `LoopGuard` contra tormentas de microtasks, ReDoS, iterables infinitos y bypass `Function.prototype.constructor`/`with(...)`, y paridad de exportaciones + grafo acíclico en las 6 fachadas modularizadas `providers/`, `c/`, `sql/`, `github/service/`, `github/controller/` y `ui/preview/`; Live Preview Dock acoplable con auto-recarga debounced, parser de errores multi-lenguaje `consoleErrorParser.js` + mapeo exacto `srcdoc -> archivo:línea` + salto desde consola y flujo «Corregir con IA» en 1 toque con redacción de secretos, unitarias, regresiones de auditoría y endurecimiento Red Team integral en los 10 dominios, tooltips flotantes para mouse/trackpad iPadOS y PC, límite anti-cascada C/C++ y botón Limpiar diagnósticos, persistencia reforzada `freeze` + espejo de pestañas, horarios de restablecimiento en los 4 proveedores IA, múltiples conversaciones IA por proyecto con renombrado inline `customTitle` y conteo parcial en streams cancelados + validación inmediata de API keys, grafo de contexto y correlatividad IA, precarga de relacionados y deshacer cambio IA, motor de 10 temas WCAG + paridad DOM/CSS, rastreo de cuotas + uso local auto-reiniciable + consolas oficiales y simulador visual sin efectos secundarios, carga integral de imágenes hasta 25 MB en repos GitHub con `resolve-asset` extendido (`srcset`/`<source>`/`<video poster>`/SVG `<image>`/`image-set()`) y DX de imágenes en editor, Python 3 multi-archivo en Pyodide FS, Vista Previa Markdown con anclas/TOC/task-lists/lenguaje bajo `sandbox=""`, Búsqueda Global con filtros glob lineales anti-ReDoS y vista previa antes/después de reemplazo masivo, Split View con abrir desde pestaña y scroll proporcional sincronizado, historial SQL y `stdin` C/C++ por proyecto, cierre `pagehide` de Clang WASM, «Mover a…» en Explorador, historial de commits de GitHub con Diff y Restaurar por archivo, bundler ES Modules multi-archivo offline, `@archivo` + diff multi-archivo, panel táctil de diagnósticos y linting JS/TS/TSX/JSON/HTML/CSS, WASI + fallback C/C++ WASM, pre-commit selectivo y descarte, 5 plantillas de proyecto, seguridad/rendimiento de previews con nonce y CSP, cliente GitHub sin Octokit, integridad PWA SW v60 con banner de actualización `SKIP_WAITING`, indicador de versión instalada + fix `navigate` y poda LRU con pines protegidos, concurrencia multi-pestaña, *Soak & Endurance*, *AppSec Auth Hardening*, bóveda WebCrypto PBKDF2 600k OWASP 2023, merge 3-way, formateador y TS/JSX), **0 fallos, 0 pruebas canceladas**.
- **Suite E2E en navegador real Chromium (`tests/browser.e2e.mjs`):** 3 pruebas E2E integrales en Chromium headless cubriendo Simulador Realista de Dispositivos (iPhone X Notch, Pro Max Dynamic Island, rotación Landscape, Safari bar y ocultado en C/C++), arranque en frío lazy, SW v60 (124 entradas `APP_SHELL_URLS`), IndexedDB v2 cifrado (`crypto_keys`/`secure_backups`, migración legado y purga total), Modo offline estricto en HTML/Markdown, puente `MessageChannel` efímero en HTML/SQL/Python + corte por `document.open()`, SQLite Blob Worker UI (`#btn-stop-sql`), `LoopGuard` en vivo (microtasks, ReDoS, `Array.from`, `Function.prototype.constructor` + `with`), formateador + Undo, TSX/ES Modules multi-archivo en `iframe srcdoc` bajo CSP, Mini-REPL, AES-GCM WebCrypto (≥10 caracteres) y rotación iPadOS.
- **Suite E2E Cross-Engine en WebKit (`tests/webkit.e2e.mjs`):** 3 pruebas E2E integrales en motor WebKit (Playwright, Safari/iPadOS) cubriendo Simulador Realista de Dispositivos (iPhone X Notch, Pro Max Dynamic Island, rotación Landscape, Safari bar y ocultado en SQL), render táctil iPadOS portrait/landscape sin desbordes, arranque en frío lazy, SW v60 (124 entradas `APP_SHELL_URLS`), IndexedDB v2 cifrado, Modo offline estricto, `MessageChannel` efímero en HTML/SQL/Python, SQLite Blob Worker UI (`#btn-stop-sql`), `LoopGuard` en vivo, formateador, ES Modules multi-archivo en CSP y WebCrypto.

---

## Ejecución Local en Desarrollo

Para probar localmente la aplicación antes de subir cambios a producción:

```bash
# Servidor HTTP estático nativo de Python 3
python -m http.server 8080

# O bien mediante Node.js
npx serve .
```

Abrí `http://localhost:8080` en tu navegador. Para más información, consultá el [**Manual de Usuario (`MANUAL_DE_USUARIO.md`)**](./MANUAL_DE_USUARIO.md).

## Licencia

Este proyecto está bajo la Licencia MIT. Consultá el archivo [`LICENSE`](./LICENSE) para más detalles.  
Copyright (c) 2026 Mateo Bouso.
