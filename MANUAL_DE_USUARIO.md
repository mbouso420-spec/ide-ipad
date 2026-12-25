# Manual de Usuario — Studio IDE

> **Versión:** `1.9.2` · **App en vivo:** https://mbouso420-spec.github.io/ide-ipad/ · **Historial:** [`CHANGELOG.md`](./CHANGELOG.md)

Esta guía reúne todo lo que necesitás para abrir e instalar **Studio IDE** en tu iPad o PC, elegir tu idioma, dominar los atajos y gestos táctiles, crear proyectos desde plantillas, previsualizar sitios web, JSON/CSS, SQLite, Python y C/C++ (online y offline), usar el Asistente IA y sincronizar con GitHub.

---

## Índice

1. [Empezar e instalar la PWA (iPadOS y Escritorio)](#1-empezar-e-instalar-la-pwa-ipados-y-escritorio)
2. [Recorrido por la interfaz, idioma (i18n), temas y atajos](#2-recorrido-por-la-interfaz-idioma-i18n-temas-y-atajos)
3. [Gestión de proyectos, plantillas, caché WASM y almacenamiento](#3-gestión-de-proyectos-plantillas-caché-wasm-y-almacenamiento)
4. [Vista previa web, JSON/CSS, SQLite, C/C++ (Clang WASM offline) y Python 3](#4-vista-previa-web-jsoncss-sqlite-cc-clang-wasm-offline-y-python-3)
5. [Configurar el Asistente de IA, modelos y bóveda AES-GCM 256](#5-configurar-el-asistente-de-ia-modelos-y-bóveda-aes-gcm-256)
6. [Trabajar con el Asistente IA: menciones `@archivo` y Diff multi-archivo](#6-trabajar-con-el-asistente-ia-menciones-archivo-y-diff-multi-archivo)
7. [GitHub avanzado: Ramas, Pre-commit selectivo, Diff visual y Commit + Push](#7-github-avanzado-ramas-pre-commit-selectivo-diff-visual-y-commit--push)
8. [Acerca de, Términos, Privacidad y Cookies (`legal.html` offline)](#8-acerca-de-términos-privacidad-y-cookies-legalhtml-offline)
9. [Apéndice A: Auto-hospedaje / Fork en GitHub Pages](#apéndice-a-auto-hospedaje--fork-en-github-pages)

---

## 1. Empezar e instalar la PWA (iPadOS y Escritorio)

No necesitás crear cuenta ni configurar servidores: abrí la aplicación directamente en tu navegador desde la URL pública:

**https://mbouso420-spec.github.io/ide-ipad/**

### Instalar como app en tu iPad (Safari PWA)
1. Abrí **Safari** en el iPad y navegá a `https://mbouso420-spec.github.io/ide-ipad/`.
2. Tocá el botón **Compartir** (el cuadrado con la flecha hacia arriba).
3. Seleccioná **Agregar a inicio** (*Add to Home Screen*) y tocá **Agregar**.
4. Abrí el icono de **Studio IDE**: se iniciará **a pantalla completa sin marcos de navegador** y se adapta automáticamente a ventanas de **Stage Manager**.

### Instalar en PC de escritorio (Chrome / Edge)
1. Abrí `https://mbouso420-spec.github.io/ide-ipad/` en Chrome o Edge.
2. Hacé clic en el ícono de **Instalar Studio IDE** en el extremo derecho de la barra de direcciones (o *Menú → Guardar y compartir → Instalar Studio IDE*).

### Actualizar la app (en 1 toque, sin barra de navegador)
- **Banner automático:** cuando hay una versión nueva disponible, aparece un cartel flotante abajo en el centro (**"Nueva versión disponible · Actualizar"**). Al tocar **Actualizar**, el IDE guarda tus cambios pendientes y recarga a la nueva versión automáticamente.
- **Controles manuales e indicador de versión:** en **Configuración (`Cmd/Ctrl + ,`) → Almacenamiento** podés consultar la versión instalada y el caché del Service Worker (`Studio IDE v1.9.2 · Caché SW v61`), además de los botones **Aplicar actualización ahora**, **Buscar actualizaciones** y **Recargar app**.

> Si querés alojar tu propia copia o fork en GitHub Pages, consultá el [Apéndice A](#apéndice-a-auto-hospedaje--fork-en-github-pages) al final de este manual.

---

## 2. Recorrido por la interfaz, idioma (i18n), temas y atajos

<p align="center">
  <img src="./docs/screenshots/01-studio-ide-overview.png" alt="Recorrido de la Interfaz — 3 Islas Ergonómicas de Studio IDE" width="100%">
</p>

La interfaz **Bento Edge C.2** se organiza con un **riel vertical izquierdo** y **3 islas redondeadas**:
- **Barra superior minimalista:** marca **Studio IDE** a la izquierda y accesos **Asistente** y **Vista previa** a la derecha.
- **Riel lateral (`#ide-activity-rail`):** 4 accesos permanentes — **Archivos**, **Buscar**, **Repositorio Git** (con indicador de cambios pendientes) y **Ajustes** al pie. En pantallas angostas se convierte en barra inferior táctil y se oculta en Modo Zen.
- **Izquierda (`Explorador`):** proyectos locales y remotos, menú **`···`** (Importar, Exportar archivo/ZIP, Gist privado, Copia offline, Eliminar proyecto), **insignias de color en los 14 lenguajes** y pie compacto de autoguardado y almacenamiento.
- **Centro (`Editor`):** pestañas con insignias de color, barra de herramientas despejada (acciones frecuentes + menú **`···`**), minimapa, **barra táctil de símbolos rápidos**, **cajón inferior integrado de Consola y Problemas** (`Cmd/Ctrl + \``) y barra de estado.
- **Derecha (`Asistente`):** chat contextual con IA, menciones `@archivo`, contador de tokens en vivo y acceso a proveedores.

### Cambiar de idioma (6 idiomas — i18n)
Studio IDE funciona en **6 idiomas**: **Español (`es`)**, **English (`en`)**, **Português (`pt`)**, **Français (`fr`)**, **Deutsch (`de`)** e **Italiano (`it`)**.

1. Abrí **Configuración (`Cmd/Ctrl + ,`) → Apariencia**.
2. En el selector **Idioma** (`#setting-language`), elegí tu idioma preferido.
3. La interfaz, los menús, la barra de estado y los textos de ayuda se actualizan al instante y la preferencia queda guardada en tu dispositivo (los locales secundarios se cargan bajo demanda para mantener rápido el arranque en iPad).

### Cajón inferior de Consola y Problemas (`Cmd/Ctrl + \``)
- **Pestaña Consola:** muestra en tiempo real la salida de tus ejecuciones (HTML/JS/TS/TSX, Python 3, SQLite, Markdown y compiladores C/C++/Rust/Go/Java/C#), con redacción automática de secretos, **Ejecutar**, **Limpiar**, **Ir a archivo:L#** y **Corregir con IA**.
- **Pestaña Problemas:** aloja el **Panel táctil de Diagnósticos** en vivo para saltar a errores/advertencias con un toque o enviarlos al Asistente IA.
- **Acceso rápido:** botón **Consola** en la barra de estado, menú **`···`** del editor, Paleta de Comandos (`Cmd/Ctrl + K`) o atajo **`Cmd/Ctrl + \``**.

### Linting en vivo y 10 Temas Visuales WCAG 2.1 AA
Studio IDE analiza tu código con debounce de 500 ms en los **14 lenguajes soportados**:
- **Análisis profundo:** **JavaScript**, **TypeScript / TSX / JSX (offline)**, **JSON**, **HTML** y **CSS** (más detección de rutas de imágenes rotas en HTML/CSS).
- **Linter léxico y delimitadores offline:** **C, C++, Rust, Go, Java, C#, Python, SQL y Markdown**.

En **Configuración → Apariencia** podés elegir entre 8 temas oscuros (*Studio Dark*, *Dracula*, *Nord*, *Monokai*, *Tokyo Night*, *Catppuccin Mocha*, *Gruvbox Dark*, *OLED Negro Puro*) y 2 claros (*Studio Light*, *Solarized Light*), sincronizando barra de Safari, CodeMirror y minimapa.

<p align="center">
  <img src="./docs/screenshots/07-themes-and-appearance.png" alt="Configuración de Apariencia — Selector Visual de 10 Temas WCAG 2.1 AA y Opciones de iPad" width="100%">
</p>

### Atajos de teclado (PC o Magic Keyboard en iPad)

| Atajo | Acción |
| :--- | :--- |
| `Alt + W` / `Cmd + W` / `Ctrl + W` | Cierra la pestaña activa (con confirmación si tiene cambios pendientes) |
| `Clic central` (trackpad o mouse) | Cierra la pestaña bajo el cursor (`auxclick`) |
| `Cmd + P` / `Ctrl + P` | Apertura rápida de archivos (añadí `:línea` para saltar directo, ej. `app.js:140`) |
| `Cmd + K` / `Ctrl + K` | Paleta de Comandos global (escribí `>` para acciones del editor) |
| `Cmd + Shift + F` / `Ctrl + Shift + F` | Búsqueda y reemplazo global con filtros incluir/excluir anti-ReDoS y vista previa |
| `Shift + Alt + F` | Formatea e indenta automáticamente el archivo activo (100 % offline) |
| `Cmd/Ctrl + \` | Alterna la vista dividida (*Split View*) con sincronización proporcional de scroll |
| `Cmd + ,` / `Ctrl + ,` | Abre Configuración (Apariencia, Idioma, Modelos, Almacenamiento, Atajos y Acerca de) |
| `Ctrl + S` / `Cmd + S` | Fuerza guardado inmediato en `IndexedDB` |
| `Ctrl + B` / `Cmd + B` | Muestra u oculta el Explorador |
| `Ctrl + J` / `Cmd + J` | Muestra u oculta el Asistente IA |
| `Cmd/Ctrl + \`` | Alterna el cajón inferior de **Consola y Problemas** |
| `Cmd/Ctrl + Alt + Z` | Activa o desactiva el Modo Zen |
| `Ctrl + F` / `Cmd + F` | Buscar y reemplazar dentro del archivo activo |
| `Ctrl + Z` / `Cmd + Z` | Deshacer en el archivo actual |
| `Ctrl + Espacio` | Abre el menú de autocompletado inteligente |
| `Enter` (chat IA) | Envía el prompt (`Shift + Enter` inserta salto de línea) |
| `Ctrl + Enter` / `Cmd + Enter` | En modal Git: Commit y Push. En SQL/C++: compila/ejecuta |
| `Escape` | Cierra cualquier modal, panel de diagnósticos, menú contextual o paleta |

<p align="center">
  <img src="./docs/screenshots/06-quick-open.png" alt="Paleta de Apertura Rápida (Cmd + P) y Salto Directo a Línea" width="100%">
</p>

### Gestos y ergonomía táctil en el iPad
1. **Menú contextual (*Long-Press* ~500 ms o clic derecho):** Renombrar inline, **Mover a…**, Duplicar, Descargar y Eliminar.
2. **Auto-Wrap con barra de símbolos:** seleccioná texto y tocá `( )`, `{ }`, `[ ]`, `" "`, `' '` o ```` ``` ```` para envolverlo conservando la selección interna.
3. **Regla de errores en el scrollbar:** píldoras rojas o amarillas que permiten saltar a la línea exacta con un toque.
4. **Protección al cerrar pestañas:** confirmación accesible antes de descartar cambios locales sin sincronizar con GitHub.
5. **Rotación y Stage Manager:** los paneles se re-ajustan proporcionalmente al rotar el iPad o redimensionar la ventana.
6. **Imágenes y archivos binarios:** arrastrá o pegá imágenes (`Ctrl+V` / `Cmd+V`) sobre HTML/CSS/MD para guardarlas en `assets/` e insertar su ruta relativa; también contás con autocompletado de rutas y visor dedicado con zoom.

---

## 3. Gestión de proyectos, plantillas, caché WASM y almacenamiento

### 5 Plantillas de proyectos locales
Tocá **Nuevo proyecto local** en el Explorador, elegí un nombre y seleccioná una de las **5 plantillas**:
1. **Web Estática (`index.html`, `styles.css`, `app.js`):** HTML5, CSS3 y JavaScript con vista previa en vivo.
2. **TypeScript + Módulos ES (`index.html`, `src/main.ts`, `src/utils.ts`):** tipado y módulos locales 100 % offline.
3. **Python 3 (`main.py`, `datos.json`):** listo para Pyodide Web Worker.
4. **SQLite Playground (`schema.sql`):** tablas, datos y consultas en memoria.
5. **C / C++ Multi-archivo (`main.c`, `utils.h`, `utils.c`):** cabecera y fuentes listas para Wandbox o Clang WASM offline.

### Exportar `.zip` e importar archivos
- **Exportar ZIP (100 % offline):** menú **`···`** del Explorador → **Exportar ZIP** (PKZIP 2.0 nativo con CRC-32).
- **Importar archivos:** menú **`···`** → **Importar archivos** (límite seguro de **5 MB por archivo** y detección UTF-8).

### Monitor de almacenamiento y caché WASM dedicado (~100 MB)
- En el pie compacto del Explorador ves el estado de **Autoguardado** y tu cuota local en vivo (`navigator.storage.estimate()`).
- Los runtimes WebAssembly pesados (**Clang WASM ~100 MB**, **Pyodide** y **sql.js**) se almacenan en un **caché dedicado (`studio-ide-wasm-v1`)**, separado del caché de módulos ESM para que no se borren automáticamente al navegar ni al actualizar el App Shell.
- Para revisar cuánto espacio ocupa o liberar memoria en tu iPad: abrí **Configuración (`Cmd/Ctrl + ,`) → Almacenamiento**, revisá el bloque de **Caché WASM offline** (`#wasm-cache-status`) y tocá **Vaciar caché WASM** (`#btn-clear-wasm-cache`) cuando quieras borrarlo (se volverá a descargar solo si volvés a usar un runtime offline).

---

## 4. Vista previa web, JSON/CSS, SQLite, C/C++ (Clang WASM offline) y Python 3

### Resolución de punto de entrada y navegación multi-página
- Desde un `.js` o `.css`, **Vista previa** busca automáticamente el `.html` que lo importa (o `index.html`) para mostrar la app completa.
- Intercepta enlaces relativos (`<a href="...">`) y formularios con botones **Atrás / Adelante** y selector de páginas HTML deduplicado.
- En repositorios GitHub *lazy*, descarga bajo demanda el HTML destino, CSS (incluidos `@import`) y JS/imágenes vinculados (hasta **25 MB** por imagen remota).

<p align="center">
  <img src="./docs/screenshots/02-live-preview-responsive.png" alt="Vista Previa Web Multi-Página con Selector de Dispositivos y Consola JS" width="100%">
</p>

### Previews standalone para JSON y CSS
- **JSON (`.json`):** al tocar **Vista previa** sobre un archivo JSON se abre un visor dedicado con **árbol colapsable formateado**, validación sintáctica clara ante errores y botón para copiar.
- **CSS (`.css`):** podés previsualizar el contexto HTML vinculado o un **muestrario visual aislado bajo sandbox** con tus reglas CSS aplicadas sobre tipografía, botones, tarjetas y tablas para iterar estilos sin crear un HTML aparte.

### Live Preview Dock, Simulador Apple y Consola accionable

<p align="center">
  <img src="./docs/screenshots/11-live-preview-dock-and-ai-fix.png" alt="Live Preview Dock acoplado al editor con Auto-Recarga, salto a línea desde consola y botón Corregir con IA" width="100%">
</p>

- **Acoplar junto al editor (`>= 900px`):** fijá la vista previa como panel lateral redimensionable y activá **Auto** (debounce `650 ms` en HTML/CSS/JS/TS y Markdown).
- **Salto a línea y «Corregir con IA»:** cada error de consola multi-lenguaje ofrece botones **Ir a archivo:L#** y **Corregir con IA** con contexto acotado y redacción automática de secretos.
- **Simulador Realista de Dispositivos Apple:** 6 presets (**iPhone SE**, **iPhone X**, **iPhone 16 Pro**, **iPhone Pro Max**, **iPad Air** y **Escritorio 100%**) con rotación Portrait/Landscape, barra de Safari iOS y auto-fit proporcional.
- **Markdown enriquecido y Modo Offline Estricto:** anclas, TOC desplegable, task-lists y etiquetas de lenguaje bajo `sandbox=""`. Desde **Configuración → Editor** podés activar **Modo offline estricto en Vista Previa** para bloquear recursos externos `https:` en HTML y Markdown.

### SQLite interactiva en vivo (`.sql`)

<p align="center">
  <img src="./docs/screenshots/10-sql-runner-interactive.png" alt="Motor SQLite 3 WASM en Vivo con Consola de Consultas y Exportación CSV/JSON" width="100%">
</p>

- Ejecución en **Blob Web Worker dedicado** (`sql.js` WASM) con botón **Detener** y timeout automático de **15 segundos**.
- Tablas responsivas con paginación de **50 filas por página**, chips con tus últimas **10 consultas por proyecto** y exportación `.csv` / `.json`.

### Compilador C y C++20 (Wandbox + Clang WASM offline)

<p align="center">
  <img src="./docs/screenshots/03-c-runner-interactive.png" alt="Terminal Interactiva de C/C++ y Detección de Errores con Salto al Editor" width="100%">
</p>

- **Compilación online (Wandbox GCC 14 C17/C++20)** con **fallback automático o manual a `@yowasp/clang` WASM** 100 % offline (`-std=c++20 -fno-exceptions`, optimizado `-O1` para menor consumo de RAM en iPadOS) y **fallback automático WASI → Wandbox**.
- **Descarga única (~100 MB) con confirmación:** si el fallback automático requiere descargar Clang WASM por primera vez, el IDE te pide confirmación antes de iniciar la descarga y la guarda en el **caché WASM dedicado** para no repetirla.
- **Terminal interactiva paso a paso:** soporta `std::cin >>` (con consumo seguro de whitespace `std::ws`), `scanf`, `batch stdin` con chips de historial reciente por proyecto y compilación multi-archivo (`../include/...`).
- **Errores GCC/Clang claros:** límite anti-cascada (`-fmax-errors=5` / `-ferror-limit=5`), línea roja y tooltip en CodeMirror, salto directo al tocar el error y liberación automática del worker en `pagehide`.

### Protección `LoopGuard` y Python 3 multi-archivo
- **JS / HTML / Mini-REPL (`LoopGuard`):** detiene bucles infinitos (`2.5 s`), tormentas de microtasks (`2.500` saltos), iterables infinitos en `Array.from(...)` y regex catastróficas (ReDoS), con puente **`MessageChannel` efímero** autenticado por nonce.
- **Python 3 (`Pyodide` Worker):** monta automáticamente `.py`, `.txt`, `.csv` y `.json` del proyecto en FS virtual para `import` y `open(...)`, soporta `input()`, botón **Detener** inmediato y TTL de 120 s.

---

## 5. Configurar el Asistente de IA, modelos y bóveda AES-GCM 256

En el panel **Asistente**, tocá el ícono del **engranaje** (o abrí **Configuración (`Cmd/Ctrl + ,`) → Modelos**) para elegir tu proveedor:

1. **Google Gemini (Gratis — AI Studio):** clave en `https://aistudio.google.com/apikey`. Modelo recomendado por defecto: **`gemini-3-flash-preview`** (también disponibles `gemma-4-31b-it` y `gemma-4-26b-a4b-it`).
2. **Groq (Gratis — Ultrarrápido):** clave en `https://console.groq.com/keys`. Modelo sugerido: `openai/gpt-oss-120b`.
3. **OpenRouter (Modelos gratuitos `:free`):** clave en `https://openrouter.ai/keys`. Recomendado: `openrouter/free` (auto-router).
4. **Mistral / Codestral (API Key):** clave en `https://console.mistral.ai/api-keys` (requiere acceso API habilitado o créditos activos; el nivel Free sin créditos puede devolver HTTP 402 en llamadas externas). Modelos sugeridos: `codestral-latest`, `devstral-small-latest`, `mistral-small-latest` (256K).
5. **Proveedor OpenAI-compatible (opcional / BYO):** podés configurar tu propio endpoint base compatible con OpenAI (por ejemplo **Ollama**, **LM Studio** u otro servidor compatible) directamente desde el cliente.

Al pegar o escribir una API key, el formulario valida al instante formato y caracteres permitidos antes de realizar peticiones.

### Controles de temperatura y presupuesto de contexto
En **Configuración (`Cmd/Ctrl + ,`) → Modelos** contás con dos controles clave para ajustar las respuestas del asistente:
- **Temperatura (`#setting-ai-temperature`, `0.00` – `1.00`):** valores bajos (ej. `0.15`–`0.25`) producen código más determinista y preciso; valores altos permiten respuestas más creativas al explorar ideas o redactar documentación.
- **Presupuesto de contexto (`#setting-ai-context-budget`: `8.000`, `16.000`, `32.000` o `64.000` tokens):** controla cuánto código del archivo activo, archivos relacionados y mensajes previos se envía al modelo en cada consulta, ayudándote a equilibrar precisión y consumo de cuota.

### Rastreo real de cuotas, zona horaria y simulador visual

<p align="center">
  <img src="./docs/screenshots/08-ai-quotas-and-models.png" alt="Panel de Proveedores de IA, Cuotas en Vivo y Simulador Visual" width="100%">
</p>

- **Cuota real del servidor + Uso local:** muestra límites `x-ratelimit-*` en Groq/Mistral/OpenRouter, `retryDelay` en `429` (incluido Gemini) y **Uso en este dispositivo** con reinicio automático según tu zona horaria.
- **Enlaces a consolas oficiales** y **Simulador visual (`Simular cuota`)** 100 % en memoria sin alterar tus claves.

### Bóveda cifrada AES-GCM 256 (PC ↔ iPad)

<p align="center">
  <img src="./docs/screenshots/09-storage-vault-pwa.png" alt="Almacenamiento IndexedDB, Actualizaciones PWA en 1 Toque y Bóveda Cifrada AES-GCM 256" width="100%">
</p>

1. **Exportar bóveda:** en **Configuración → Almacenamiento**, ingresá una contraseña maestra de **mínimo 10 caracteres** (≥ 5 distintos) y tocá **Exportar bóveda cifrada** (`studio-ide-claves.vault.json`, `PBKDF2-HMAC-SHA256` 600.000 iteraciones + `AES-GCM 256` con AAD).
2. **Importar bóveda:** en tu otro dispositivo elegí **Importar bóveda** con la misma contraseña maestra (bloqueo progresivo anti-fuerza bruta `30s → 2m → 5m` y compatibilidad con bóvedas anteriores).
3. **Respaldo automático en `IndexedDB` v2:** si no activás el modo *solo en esta sesión*, tus claves se respaldan cifradas con `AES-GCM 256` y clave no exportable.

---

## 6. Trabajar con el Asistente IA: menciones `@archivo` y Diff multi-archivo

<p align="center">
  <img src="./docs/screenshots/04-ai-assistant.png" alt="Asistente de IA Integrado con Presupuesto de Contexto y Contador de Tokens" width="100%">
</p>

- **Hasta 5 conversaciones por proyecto:** creá (`+ Nuevo`), alterná, renombrá inline (`Enter` / `Escape`) o eliminá hilos independientes por proyecto.
- **Contexto inteligente y correlativo:** reconoce la carpeta actual y archivos relacionados (`import`, `#include`, HTML/CSS/imágenes), y responde breve a saludos o preguntas generales sin analizar innecesariamente tu código.
- **Menciones `@archivo` (hasta 8 archivos) y precarga GitHub:** autocompletado `@archivo` y chip **Cargar N relacionados** para repositorios *lazy*.
- **Comandos rápidos (`✦`):** `/fix`, `/explain`, `/test` y niveles de razonamiento (*Directo*, *Equilibrado*, *Exhaustivo*).
- **Acciones en bloques de código:** *En cursor*, *Reemplazar código*, *Aplicar archivo* (con Visor Diff), *Aplicar plan multi-archivo* y barra **Cambio IA aplicado · Deshacer** en 1 toque.

---

## 7. GitHub avanzado: Ramas, Pre-commit selectivo, Diff visual y Commit + Push

<p align="center">
  <img src="./docs/screenshots/05-github-branches-sync.png" alt="Gestión de Ramas y Sincronización Atómica en GitHub" width="100%">
</p>

### Conectar tu cuenta con Personal Access Token (PAT)
Studio IDE se conecta directo a GitHub REST API v3 usando `fetch` nativo:
1. **Token Classic:** `Settings → Developer settings → Personal access tokens → Tokens (classic)` con permisos **`repo`** y **`gist`**.
2. **Fine-grained token:** **Contents: Read and write** y **Gists: Read and write**.
3. En el IDE, tocá **Repositorio**, pegá el token y tocá **Conectar**.

### Carga perezosa, modo offline, ramas e historial
- Los árboles de repositorios se cargan al instante y cada archivo se descarga bajo demanda; usá **`···` → Guardar copia offline** (`[Offline]`) para trabajar sin conexión.
- En **Repositorio**, gestioná **ramas** y desplegá **Historial de commits recientes** para inspeccionar archivos (`A`/`M`/`D`/`R`), comparar **Diff**, **Restaurar** o abrir en GitHub.

### Pre-commit selectivo, Merge 3-way y Secret Scanner
1. Tocá **Commit (X)** para elegir qué archivos entran en el commit con checkboxes, inspeccionar **Diff** o **Descartar** cambios individuales.
2. Si la rama remota avanzó, el IDE ofrece **Merge 3-way** y advierte si quedan marcadores `<<<<<<<` / `=======` / `>>>>>>>`.
3. Antes de cada Push, Gist o publicación, el **Secret Scanner pre-push** bloquea automáticamente API keys, PATs o claves privadas PEM.
4. Escribí el mensaje y confirmá con **Commit y Push a GitHub** (`Ctrl/Cmd + Enter`).

### Respaldo en Gists privados y publicación de repos
- Menú **`···` → Respaldar en Gist** para crear/actualizar un **Gist Secreto** de cualquier proyecto local y restaurarlo en otro dispositivo desde la ventana **Repositorio**.
- Usá **Publicar como Repositorio** para convertir un proyecto local en repositorio privado o público en GitHub.

---

## 8. Acerca de, Términos, Privacidad y Cookies (`legal.html` offline)

Desde **Configuración (`Cmd/Ctrl + ,`) → Acerca de** encontrás:
- La información del proyecto, enlaces oficiales al repositorio, `README.md` y este manual.
- Un resumen desplegable de **Términos y condiciones de uso** y **Privacidad, cookies y almacenamiento local** traducido en los **6 idiomas**.
- El botón **Ver documento legal completo**, que abre **[`legal.html`](./legal.html)** — **precacheado en el Service Worker para funcionar también 100 % sin conexión**.

`legal.html` incluye:
- Las 9 secciones legales completas en español (licencia MIT, AUP, descargo de IA, GDPR, CCPA/CPRA, Directiva ePrivacy, COPPA y cláusulas obligatorias de **Ley N.º 25.326 / Disp. DNPDP N.º 10/2008 AAIP Argentina**).
- Un **resumen completo en inglés** (`legal.html#en`) para usuarios internacionales.
- Detalle transparente de **almacenamiento local estrictamente funcional** (sin cookies de rastreo ni Google Fonts remoto) y enlace a [`SECURITY.md`](./SECURITY.md) / GitHub Private Vulnerability Reporting para reportes de seguridad.

---

## Apéndice A: Auto-hospedaje / Fork en GitHub Pages

Si querés publicar tu propia instancia de Studio IDE desde un fork en GitHub:

1. Hacé un **fork** del repositorio `https://github.com/mbouso420-spec/ide-ipad` en tu cuenta de GitHub.
2. En tu fork, entrá a **Settings → Pages**.
3. En **Build and deployment → Source**, elegí **GitHub Actions** (el repositorio ya incluye `.github/workflows/pages.yml`, que publica solo los archivos estáticos necesarios) o bien **Deploy from a branch** → **`main`** → **`/ (root)`** → **Save**.
4. Tras 1 o 2 minutos, tu copia propia estará activa en `https://<tu-usuario>.github.io/<tu-repo>/`.
5. Si desplegás en otra ruta, podés instalarla igualmente como PWA en tu iPad o PC siguiendo la [Sección 1](#1-empezar-e-instalar-la-pwa-ipados-y-escritorio).
