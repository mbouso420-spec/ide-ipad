# Manual de Usuario — Studio IDE

> **Versión:** `1.9.1`

Esta guía reúne todo lo que necesitás para instalar **Studio IDE** en tu iPad o PC, dominar todos los atajos de teclado y gestos táctiles, diagnosticar errores al escribir, crear proyectos desde plantillas, gestionar ramas y commits selectivos en GitHub, previsualizar sitios web multi-página y compilar C/C++ incluso sin conexión, además de programar asistido por inteligencia artificial gratuita.

---

## Índice

1. [Instalación en iPad (PWA a pantalla completa) y PC](#1-instalación-en-ipad-pwa-a-pantalla-completa-y-pc)
2. [Recorrido por la interfaz, diagnósticos en vivo, atajos y gestos táctiles](#2-recorrido-por-la-interfaz-diagnósticos-en-vivo-atajos-y-gestos-táctiles)
3. [Gestión de proyectos, plantillas, exportación `.zip` y almacenamiento](#3-gestión-de-proyectos-plantillas-exportación-zip-y-almacenamiento)
4. [Vista previa web, Multi-Página, SQLite, C/C++ (Wandbox + Clang WASM offline) y Python 3](#4-vista-previa-web-multi-página-sqlite-cc-wandbox--clang-wasm-offline-y-python-3)
5. [Configurar el Asistente de IA gratuito y pasar claves (Bóveda AES-GCM 256)](#5-configurar-el-asistente-de-ia-gratuito-y-pasar-claves-bóveda-aes-gcm-256)
6. [Trabajar con el Asistente IA: menciones `@archivo` y Diff multi-archivo](#6-trabajar-con-el-asistente-ia-menciones-archivo-y-diff-multi-archivo)
7. [GitHub avanzado: Ramas, Pre-commit selectivo, Diff visual y Commit + Push](#7-github-avanzado-ramas-pre-commit-selectivo-diff-visual-y-commit--push)

---

## 1. Instalación en iPad (PWA a pantalla completa) y PC

### Paso A: Activar GitHub Pages (una sola vez)
1. Entrá a tu repositorio en GitHub: `https://github.com/mbouso420-spec/ide-ipad`.
2. Dirigite a **Settings** -> menú lateral izquierdo **Pages**.
3. En **Build and deployment** -> **Source**, seleccioná **Deploy from a branch**.
4. En **Branch**, elegí **`main`** y carpeta **`/ (root)`**, luego tocá **Save**.
5. Tras 1 o 2 minutos, tu app estará disponible en:
   `https://mbouso420-spec.github.io/ide-ipad/`

### Paso B: Instalar como app en tu iPad (PWA)
1. Abrí **Safari** en el iPad y navegá a tu URL de GitHub Pages.
2. Tocá el botón **Compartir** (el cuadrado con la flecha hacia arriba).
3. Seleccioná **Agregar a inicio** (*Add to Home Screen*) y tocá **Agregar**.
4. Abrí el nuevo icono azul de **Studio IDE**: se iniciará **a pantalla completa sin marcos de navegador** y con adaptación fluida a ventanas de **Stage Manager**.

### Paso C: Actualizar la app en el iPad (sin barra de navegador)
- **Aviso automático en 1 toque:** cuando haya una versión nueva publicada, aparecerá un cartel flotante abajo en el centro (**"Nueva versión disponible · Actualizar"**). Al tocar **Actualizar**, el IDE guarda tus cambios pendientes y recarga a la nueva versión automáticamente.
- **Controles manuales e indicador de versión sin teclado físico:** en **Configuración (`Cmd/Ctrl + ,`) → Almacenamiento** podés ver la versión instalada y la caché activa del Service Worker (`Studio IDE v1.9.1 · Caché SW v60`), junto a los botones **Aplicar actualización ahora** (aparece en cuanto hay una versión lista para instalar en 1 toque), **Buscar actualizaciones** (revisa si hay una nueva versión disponible) y **Recargar app** (guarda y recarga en 1 toque sin necesitar `Cmd + R`).

---

## 2. Recorrido por la interfaz, diagnósticos en vivo, atajos y gestos táctiles

<p align="center">
  <img src="./docs/screenshots/01-studio-ide-overview.png" alt="Recorrido de la Interfaz — 3 Islas Ergonómicas de Studio IDE" width="100%">
</p>

La aplicación organiza el espacio de trabajo en una **interfaz Bento Edge C.2** limpia y ergonómica compuesta por un **riel vertical izquierdo** y **3 islas redondeadas**:
* **Barra superior minimalista:** marca **Studio IDE** a la izquierda (sin píldora de ruta redundante en el centro) y acciones directas **Asistente** y **Vista previa** a la derecha.
* **Riel lateral delgado (`#ide-activity-rail`):** 4 accesos rápidos permanentes — **Archivos**, **Buscar**, **Repositorio Git** (con indicador sutil de cambios pendientes) y **Ajustes** anclado al pie. En pantallas angostas se repliega limpiamente como barra inferior táctil y se oculta en Modo Zen.
* **Izquierda (`Explorador`):** cabecera limpia (`Explorador` + Nuevo archivo, Nueva carpeta, Apertura rápida y cerrar), fila compacta de proyecto con menú de desborde **`···`** (Importar, Exportar archivo/ZIP, Gist privado, Copia offline, Eliminar proyecto), **insignias de color por lenguaje** en los 14 lenguajes soportados, acciones de fila reveladas al pasar el cursor (o en fila activa/pulsación larga en táctil) y pie compacto con estado de autoguardado y uso de almacenamiento.
* **Centro (`Editor`):** barra de pestañas despejada con **insignias de color por lenguaje**, acciones directas frecuentes (`Deshacer`, `Rehacer`, `Buscar`, `Formatear`, `Vista dividida`) y menú **`···`** para opciones secundarias (`Ajuste de línea`, `Minimapa`, `Barra de símbolos`, zoom tipográfico y consola inferior), editor de código con minimapa sutil, **barra táctil de símbolos rápidos**, **cajón inferior integrado de Consola y Problemas** (`Cmd/Ctrl + \``) y barra de estado.
* **Derecha (`Asistente`):** chat contextual con IA, menciones `@archivo`, contador de tokens en vivo y configuración de proveedores gratuitos.

### Cajón inferior integrado de Consola y Problemas (`Cmd/Ctrl + \``)
Encima de la barra de estado disponés de un **cajón inferior redimensionable** (arrastrando el separador horizontal o con flechas de teclado) que centraliza en un solo lugar la salida de ejecución y los diagnósticos del proyecto:
- **Pestaña Consola:** refleja en tiempo real la salida de tus ejecuciones (HTML/JS/TS/TSX, Python 3, SQLite, Markdown y compiladores C, C++, Rust, Go, Java y C#), con redacción automática de secretos, botón **Ejecutar**, botón **Limpiar** y botones táctiles **Ir a archivo:L#** y **Corregir con IA** ante cualquier error.
- **Pestaña Problemas:** integra directamente el **Panel táctil de Diagnósticos** en vivo para saltar a errores/advertencias con un toque o enviarlos al Asistente IA.
- **Acceso rápido en 1 toque:** abrí o cerrá el cajón desde el botón **Consola** en la barra de estado, desde el menú **`···`** del editor, desde la Paleta de Comandos (`Cmd/Ctrl + K`) o con el atajo **`Cmd/Ctrl + \``**.

### Linting en vivo, Temas Visuales (10 presets WCAG) y Panel táctil de Diagnósticos
Mientras editás archivos **JavaScript (`.js`/`.mjs`)**, **TypeScript / TSX / JSX (`.ts`/`.tsx`/`.jsx` 100% offline)**, **JSON (`.json`)**, **HTML (`.html`)** o **CSS (`.css`)**, Studio IDE analiza la sintaxis automáticamente (con debounce de 500 ms para cuidar batería y fluidez en el iPad):
- **Indicador en la barra de estado:** cuando hay errores o advertencias aparece el botón de diagnósticos (`✖ E  ⚠ W`) junto al lenguaje del archivo activo. En archivos HTML y CSS, el analizador también advierte 100% offline sobre **rutas de imágenes locales inexistentes, escapes `../` o diferencias de mayúsculas/minúsculas**.
- **Panel táctil de diagnósticos:** tocá el contador en la barra de estado, cualquier marcador en el gutter del editor o una píldora de la regla lateral para desplegar el **Panel de Diagnósticos** encima de la barra de estado.
- **Salto directo al problema y «Corregir con IA» en 1 toque:** tocá cualquier diagnóstico de la lista para ir directo a la línea y columna exactas (con objetivos táctiles cómodos de `44px` en iPadOS), o tocá el botón **IA** a la derecha de cada error para enviarlo al Asistente IA con el fragmento relevante ya redactado. Presioná `Escape` o tocá el botón de cierre para ocultarlo.
- **10 Temas Visuales WCAG 2.1 AA (8 oscuros y 2 claros):** desde **Configuración (`Cmd/Ctrl + ,`) → Apariencia** podés elegir con un toque en la **cuadrícula visual de tarjetas de color** (o desde la Paleta de Comandos `Cmd/Ctrl + K`) entre `Studio Dark`, `Dracula`, `Nord`, `Monokai`, `Tokyo Night`, `Catppuccin Mocha`, `Gruvbox Dark`, `OLED Negro Puro`, `Studio Light` y `Solarized Light`, sincronizando automáticamente el color de la barra de Safari/iPadOS, el editor CodeMirror y el minimapa.

<p align="center">
  <img src="./docs/screenshots/07-themes-and-appearance.png" alt="Configuración de Apariencia — Selector Visual de 10 Temas WCAG 2.1 AA y Opciones de iPad" width="100%">
</p>

### Atajos de teclado (PC o Magic Keyboard en iPad)

| Atajo | Acción |
| :--- | :--- |
| `Alt + W` / `Cmd + W` / `Ctrl + W` | Cierra la pestaña activa (con confirmación si tiene cambios pendientes) |
| `Clic central` (trackpad o mouse) | Cierra la pestaña sobre la que se hace clic (`auxclick`) |
| `Cmd + P` / `Ctrl + P` | Abre la paleta de apertura rápida de archivos |
| `Cmd + K` / `Ctrl + K` | Abre la Paleta de Comandos global (escribí `>` para listar y ejecutar acciones del editor) |
| `Cmd + P` seguido de `:número` | Salto directo al número de línea (ej. `app.js:140` o `:45` en el archivo activo) |
| `Cmd + Shift + F` / `Ctrl + Shift + F` | Búsqueda y reemplazo global con filtros incluir/excluir por ruta o extensión (glob lineal anti-ReDoS) y vista previa de resumen antes/después previa a *Reemplazar todo* |
| `Shift + Alt + F` | Formatea e indenta automáticamente el archivo activo (100% offline) |
| `Cmd/Ctrl + \` | Alterna la vista dividida (*Split View*); cada pestaña incluye el botón **Abrir en panel derecho** y el panel secundario ofrece el toggle **Sincronizar scroll** proporcional |
| `Cmd + ,` / `Ctrl + ,` | Abre el diálogo de Configuración, Bóveda cifrada y Atajos de Teclado |
| `Ctrl + S` / `Cmd + S` | Fuerza el guardado inmediato en `IndexedDB` |
| `Ctrl + B` / `Cmd + B` | Muestra u oculta el panel lateral del Explorador |
| `Ctrl + J` / `Cmd + J` | Muestra u oculta el panel lateral del Asistente IA |
| `Cmd/Ctrl + \`` | Alterna el cajón inferior integrado de **Consola y Problemas** |
| `Cmd/Ctrl + Alt + Z` | Activa o desactiva el Modo Zen (enfoque total a pantalla completa sin distracciones) |
| `Ctrl + F` / `Cmd + F` | Abre el buscador y reemplazador dentro del editor |
| `Ctrl + Z` / `Cmd + Z` | Deshacer en el archivo actual |
| `Ctrl + Espacio` | Abre manualmente el menú de autocompletado inteligente |
| `Enter` (en el chat IA) | Envía el prompt (`Shift + Enter` inserta salto de línea) |
| `Enter` (en modales Git) | Confirma y envía el formulario activo (conectar token, clonar, rama) |
| `Ctrl + Enter` / `Cmd + Enter` | En modal Git: realiza el commit y push inmediato. En SQL/C++: compila/ejecuta |
| `Escape` | Cierra cualquier diálogo modal, panel de diagnósticos, menú contextual o paleta |

<p align="center">
  <img src="./docs/screenshots/06-quick-open.png" alt="Paleta de Apertura Rápida (Cmd + P) y Salto Directo a Línea" width="100%">
</p>

### Gestos y ergonomía táctil en el iPad

1. **Menú contextual por pulsación prolongada (*Long-Press*):**
   - Mantené presionado cualquier archivo o carpeta durante ~500 ms (o hacé clic derecho en PC) para abrir el menú flotante con las opciones:
     - **Renombrar:** edición inline sin cuadros de diálogo intrusivos.
     - **Mover a…:** abre un selector inline con las carpetas disponibles (incluida `Raíz /`) y un campo para escribir una subcarpeta nueva, moviendo el archivo o carpeta y actualizando pestañas abiertas sin permitir movimientos recursivos.
     - **Duplicar:** crea una copia exacta respetando extensiones (ej. `modelo.js` -> `modelo.copia.js`).
     - **Descargar:** baja el archivo seleccionado directamente a tu dispositivo.
     - **Eliminar:** pide confirmación visual para evitar borrados accidentales.
2. **Auto-Wrap de selecciones con la barra de símbolos:**
   - Seleccioná con el dedo o cursor una palabra o bloque de texto en el editor y tocá cualquiera de los delimitadores en la barra inferior: `( )`, `{ }`, `[ ]`, `" "`, `' '` o ```` ``` ````.
   - En lugar de sobrescribir el texto, el editor **lo envolverá automáticamente conservando la selección interna**.
3. **Regla de errores en el scrollbar (Error Overview Ruler):**
   - Al lado derecho del editor (sobre la barra de desplazamiento) contás con una regla visual interactiva.
   - Si GCC o el analizador en vivo detectan un error o advertencia, se ubica una píldora roja o amarilla a la altura porcentual exacta del código.
   - Tocando o haciendo clic sobre la píldora, el editor salta de inmediato a esa línea y despliega el panel de diagnósticos.
4. **Protección al cerrar pestañas:**
   - Si intentás cerrar una pestaña que tiene cambios locales aún no sincronizados con GitHub, el IDE abre un diálogo de confirmación accesible antes de purgar el estado de memoria del archivo.
5. **Adaptación fluida a la rotación de pantalla:**
   - Si rotás el iPad de horizontal a vertical o reacomodás el tamaño de ventana en Stage Manager, los paneles laterales se re-ajustan proporcionalmente al instante para que nunca desborden la pantalla ni queden cortados.
6. **Soporte y gestión de imágenes, DX en editor y archivos binarios:**
   - Si abrís una imagen (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.ico`), el panel central monta una previsualización visual con sus dimensiones en píxeles, peso formateado, botón de descarga directa y botón para **Cargar / Reemplazar imagen**.
   - **Arrastrar, soltar o pegar directo en el editor:** podés arrastrar archivos de imagen (o pegar capturas con `Ctrl+V` / `Cmd+V`) sobre un archivo `.html`, `.css` o `.md` abierto en el editor; Studio IDE los valida (límite 5 MB y saneamiento SVG), los guarda automáticamente en `assets/` e inserta en el cursor `<img src="..." alt="...">`, `url("...")` o `![...](...)` con la ruta relativa exacta. También funciona sobre la tarjeta de vista previa binaria o el árbol del explorador.
   - **Autocompletado de rutas de imágenes:** al escribir dentro de `<img src="...">`, `<source srcset="...">`, `url(...)` en CSS o `![](...)` en Markdown, el editor sugiere automáticamente las rutas relativas de las imágenes de tu proyecto.
   - Si creás un archivo de imagen nuevo con **+ Archivo** (ej. `logo.png`), el editor te presentará un asistente visual con acceso directo para seleccionar una imagen de tu disco o arrastrarla.
   - Si abrís cualquier otro archivo binario (`.pdf`, `.zip`, `.wasm`), el IDE presenta una ficha técnica con su peso y opción de descarga, protegiendo a CodeMirror y a la memoria del navegador de corrupciones por texto plano.

---

## 3. Gestión de proyectos, plantillas, exportación `.zip` y almacenamiento

### Crear nuevos proyectos locales con Plantillas (5 presets)
- Tocá el botón **Nuevo proyecto local** (icono de capas junto al selector de proyectos en el Explorador) para abrir el selector de plantillas.
- Elegí un nombre y cualquiera de las **5 plantillas integradas** listas para programar y ejecutar al instante:
  1. **Web Vanilla (HTML + CSS + JS):** página moderna con hoja de estilos y script enlazados.
  2. **TypeScript / TSX (Offline):** proyecto modular con tipado estático y JSX transpilado 100% offline.
  3. **Python 3:** script listo para ejecutar en el Web Worker de Pyodide.
  4. **C / C++:** proyecto estructurado listo para compilar con Wandbox o Clang WASM offline.
  5. **SQLite (`.sql`):** esquema con tablas, inserciones y consultas interactivas listas para explorar.

### Exportación completa a `.zip` (100% Offline)
- Abrí el menú **`···`** junto al selector de proyectos en el Explorador y tocá **Exportar ZIP**.
- El sistema compilará todos los archivos en un archivo `<nombre-del-proyecto>.zip` válido (formato PKZIP 2.0 nativo con CRC-32) y lo descargará en tu iPad o PC al instante, sin necesidad de conexión a internet ni servidores externos.

### Importación segura de archivos
- Abrí el menú **`···`** en el Explorador y tocá **Importar archivos** para sumar archivos sueltos desde la app *Archivos* de iPadOS o tu explorador de PC.
- Por estabilidad y rendimiento en el iPad, las importaciones cuentan con un límite de seguridad de **5 MB por archivo** y detección automática de codificación UTF-8.

### Monitor de almacenamiento local
- En el pie compacto del Explorador verás el estado de **Autoguardado** junto al uso en vivo de tu almacenamiento (`~1.2 MB / 1.5 GB`).
- Esta cifra se actualiza automáticamente consultando `navigator.storage.estimate()` para que sepas en todo momento cuánto espacio tenés disponible en tu dispositivo.

---

## 4. Vista previa web, Multi-Página, SQLite, C/C++ (Wandbox + Clang WASM offline) y Python 3

Al presionar el botón **Vista previa** en la barra superior:

### Resolución Inteligente del Punto de Entrada (desde `.js` o `.css`)
- Si estás editando un archivo `.js` o una hoja de estilos `.css`, no necesitás cambiar manualmente a la pestaña HTML para probarlo.
- Al tocar **Vista previa**, el motor busca automáticamente qué archivo `.html` en tu proyecto lo importa explícitamente (`<script src="...">` o `<link href="...">`) o toma el `index.html` del proyecto para compilar y mostrar la aplicación completa en contexto.
- En la barra superior del visor verás qué documento HTML se está renderizando (por ejemplo `index.html`) y contás con un botón para alternar a ejecución aislada si querés probar el script JS en solitario.

### Navegación Multi-Página e Historial Web

<p align="center">
  <img src="./docs/screenshots/02-live-preview-responsive.png" alt="Vista Previa Web Multi-Página con Selector de Dispositivos y Consola JS" width="100%">
</p>

- Si tu proyecto tiene múltiples páginas (`index.html`, `catalogo.html`, `contacto.html`), podés hacer clic libremente en cualquier enlace relativo (`<a href="catalogo.html">`, `<a href="./nosotros.html">` o `<a href="../blog/post.html">`) o enviar formularios (`<form action="...">`).
- El visor intercepta la navegación sin recargas molestas y resuelve de forma inteligente el archivo destino en tu workspace.
- **Botones de historial (Atrás / Adelante):** navegá entre las páginas visitadas exactamente igual que en un navegador real.
- **Selector desplegable de páginas HTML:** en la cabecera del visor podés cambiar directamente entre cualquier archivo `.html` existente en el proyecto en un toque. El selector limpia automáticamente carpetas de compilación (`dist`, `build`, `node_modules`, etc.) para no duplicar opciones ni mostrar archivos innecesarios.
- **Soporte transparente para repositorios remotos de GitHub:** si estás trabajando en un repositorio grande con carga bajo demanda (*lazy*), el IDE descarga automáticamente el código de la página que elijas y todas sus hojas de estilo CSS (incluyendo reglas modulares `@import`) y scripts JS vinculados antes de mostrarla, garantizando que el diseño y la interactividad se vean de inmediato sin pantallas en blanco.

### Live Preview Dock (Vista Previa Acoplada con Auto-Recarga) y Consola Accionable

<p align="center">
  <img src="./docs/screenshots/11-live-preview-dock-and-ai-fix.png" alt="Live Preview Dock acoplado al editor con Auto-Recarga, salto a línea desde consola y botón Corregir con IA" width="100%">
</p>

- **Acoplar junto al editor (`Acoplar` / `Desacoplar`):** en PC o iPad en horizontal (`>= 900px`) podés tocar **Acoplar** en la barra superior de la vista previa para fijarla como panel lateral redimensionable junto al editor (tu preferencia y ancho se guardan automáticamente; si achicás la ventana por debajo de `900px`, vuelve sola a modo modal).
- **Auto-recarga inteligente (`Auto`):** estando acoplada, activá **Auto** para que archivos web (HTML/CSS/JS/TS) y Markdown se recarguen automáticamente tras `650 ms` de pausa al editar (se desactiva automáticamente en Python, SQL, C/C++ y cuando la pestaña pasa a segundo plano).
- **Salto directo a línea y «Corregir con IA» desde consola multi-lenguaje:** cuando aparece un error en la consola de JS/TS/JSX/HTML, Python/Pyodide, SQL o compiladores C/C++/Rust/Go/Java/C#, cada entrada incluye botones táctiles **Ir a archivo:L#** (abre el archivo y salta directo a la línea exacta) y **Corregir con IA** (abre el Asistente IA con el error y `±25` líneas de contexto sin exponer claves ni tokens).

### Simulador Realista de Dispositivos (iPhone / iPad)
En la barra superior de la vista previa (en modos web/HTML y Markdown) contás con un simulador realista de hardware Apple en CSS puro:
- **Botones rápidos (`iPhone` / `iPad` / `100%`) y selector de modelos:** alterná entre **iPhone SE (375×667 · Touch ID)**, **iPhone X (375×812 · Notch)**, **iPhone 16 Pro (402×874 · Dynamic Island)**, **iPhone Pro Max (440×956 · Dynamic Island)**, **iPad Air (820×1180)** y **Escritorio (100%)** (recordando tu último modelo de iPhone elegido).
- **Rotación vertical / horizontal (`↻`):** girá cualquier dispositivo entre *Portrait* y *Landscape*, ajustando biseles, botones físicos, recorte lateral y barra de estado iOS al instante.
- **Barra de Safari iOS (`Safari`):** simulá la barra superior o inferior de Safari mostrando el nombre del archivo activo y descontando su altura real del viewport interno.
- **Autoajuste inteligente (*Auto-fit*):** el marco escala proporcionalmente (`20%–100%`) para caber íntegro tanto en el modal como en el Live Preview Dock acoplado sin recortes ni desbordes, mostrando las dimensiones y escala en tiempo real (ej. `375×812 · 72%`). En modos sin visor web (C/C++, SQL, Python), los controles de dispositivo se ocultan limpiamente sin perder tu modelo guardado.

### Soporte Integral de Imágenes en Vista Previa y HTML
- **Incrustación automática en HTML:** Cuando visualizás un archivo HTML, el bundler incrusta automáticamente como Data URLs (Base64/SVG) todas las imágenes locales referenciadas en:
  - Etiquetas `<img>` (`src` y `srcset` responsivo con descriptores `1x`, `2x`).
  - Etiquetas `<picture>` y `<source srcset="...">`.
  - Iconos de favoritos `<link rel="icon">` y `apple-touch-icon`.
  - Posters de video `<video poster="...">`.
  - Botones de formulario `<input type="image" src="...">`.
  - Gráficos vectoriales SVG `<image href="...">` (incluidos SVGs de Illustrator/Inkscape con `<![CDATA[...]]>`).
  - Estilos inline y hojas CSS con imágenes de fondo (`style="background: url('...');"`, `image-set()` / `-webkit-image-set()`, `el.style.backgroundImage = ...` dinámico desde JS e imágenes hasta 5 MB sin afectar las hojas de estilo) e importaciones ES Modules (`import logo from "./logo.png"`).
- **Repositorios grandes con muchas fotos (ej. fotolibros en GitHub):** soporta imágenes remotas de GitHub de **hasta 25 MB por archivo** (incluidos formatos habituales de iPad como `.heic`, `.jfif`, `.avif`, `.webp`, `.png`, `.jpg`) con presupuestos ampliados de memoria (`64 MB` en iPad / `128 MB` en PC) y descarga automática bajo demanda (`resolve-asset`) también para `srcset` (`<img>`/`<source>`), `<video poster>` y SVG `<image>`.
- **Vista previa contextual o directa de imágenes:** Si abrís la Vista Previa teniendo un archivo de imagen seleccionado, el visor te permite alternar entre ver la imagen aplicada en el HTML del proyecto o abrir el visor dedicado de imágenes (con controles de zoom *Ajustar*, *100%* y *200%* sobre cuadrícula de transparencia y dimensiones exactas en px).
- **Vista Previa Markdown enriquecida, imágenes y Modo Offline Estricto:** Los documentos `.md` previsualizan imágenes locales (`![Alt](./foto.png "Título")`) o externas (`https://...`), generan anclas en encabezados con índice desplegable clicable (TOC), muestran checkboxes de listas de tareas (`- [x]` / `- [ ]`) y cabecera de lenguaje en bloques de código, manteniendo estricto aislamiento (`sandbox=""` y CSP `default-src 'none'`). Desde **Configuración (`Cmd/Ctrl + ,`) → Editor** podés activar **Modo offline estricto en Vista Previa** para bloquear peticiones e imágenes externas (`https:`) tanto en HTML como en Markdown (mostrando el aviso `[Imagen externa bloqueada — Modo offline estricto]`) y refrescar al instante la vista previa activa.

### Base de Datos SQLite Interactiva en Vivo (`.sql`)

<p align="center">
  <img src="./docs/screenshots/10-sql-runner-interactive.png" alt="Motor SQLite 3 WASM en Vivo con Consola de Consultas y Exportación CSV/JSON" width="100%">
</p>
- Al abrir una pestaña con un archivo `.sql` y tocar **Vista previa**, se inicia una base de datos SQLite completa en memoria vía WebAssembly (`sql.js`) dentro de un **Web Worker dedicado** (con respaldo automático al hilo principal si el entorno no admite Workers y liberación automática de memoria al ocultar la pestaña o cerrar el visor).
- Ejecuta tus sentencias DDL y DML (`CREATE TABLE`, `INSERT`, `UPDATE`, `DELETE`) mostrando el conteo de filas afectadas y los tiempos de ejecución, junto a un botón **Detener** inmediato y un **tiempo límite automático de 15 segundos** por consulta para evitar que consultas recursivas pesadas congelen el iPad.
- Si tu script contiene consultas `SELECT`, las presenta en **tablas HTML formateadas y responsivas** con scroll horizontal cómodo al tacto.
- **Paginación cliente fluida (50 filas por página):** para bases de datos con cientos o miles de registros, la tabla se divide en páginas de 50 filas con botones de navegación accesibles (**Anterior** / **Siguiente**) e indicador de registros totales, evitando congelamientos del navegador en tablets.
- **Consola interactiva de consultas e historial por proyecto:** podés escribir sentencias SQL adicionales en la caja inferior y ejecutarlas con el botón **Ejecutar Consulta** o el atajo `Ctrl + Enter`. Las últimas 10 consultas del proyecto se guardan automáticamente como chips **Consultas recientes** para reutilizarlas en 1 toque.
- **Exportación completa y por página de datos:** descargá el resultado de tus consultas en un toque como archivo `.csv` (compatible con Excel / Numbers) o `.json` mediante el canal autenticado del visor.

### Compilador y Ejecutor Nativo de C y C++ (`.c`, `.cpp`, `.h`) con Fallback Clang WASM Offline

<p align="center">
  <img src="./docs/screenshots/03-c-runner-interactive.png" alt="Terminal Interactiva de C/C++ y Detección de Errores con Salto al Editor" width="100%">
</p>

- **Aislamiento nativo sin iframes:** al abrir un archivo `.c`, `.cpp` o `.h` y tocar **Vista previa**, la interfaz monta un runner nativo de ejecución dentro del diálogo, evitando bloqueos o interferencias con iframes HTML.
- **Compilación online (Wandbox GCC 14 C17/C++20) + Fallback Offline Clang WASM:**
  - Con conexión a internet, compila y ejecuta en segundos vía Wandbox (GCC 14).
  - **Modo sin conexión / Fallback automático (`@yowasp/clang` WASM + WASI preview1):** si el iPad está sin internet, Wandbox falla o elegís explícitamente el compilador offline, Studio IDE descarga bajo demanda (una sola vez y cacheado en el dispositivo) el compilador Clang WebAssembly en un Web Worker dedicado y ejecuta el binario WASI resultante directamente en tu navegador (`-O1` optimizado para memoria en iPadOS).
- **Detección y señalización de errores GCC/Clang (Línea roja y Tooltip):**
  - Si el compilador detecta un fallo de sintaxis o error de compilación (ej. falta de punto y coma, tipado o headers no encontrados), el sistema parsea el número de línea.
  - El editor CodeMirror 6 pinta el fondo de la línea en **rojo** y muestra un **tooltip explicativo flotante** con el detalle exacto del error.
  - Además, podés hacer clic sobre el error en la terminal del modal para saltar inmediatamente a esa línea en el editor.
- **Soporte multi-archivo automático:** si tu proyecto incluye archivos de cabecera (`.h`, `.hpp`) o archivos fuente complementarios (`.c`, `.cpp`) en la misma carpeta o proyecto, se empaquetan y compilan juntos automáticamente sin configuraciones engorrosas.
- **Consola Interactiva Paso a Paso (Línea de comando `>`):** al abrir un programa que solicita datos (`scanf`, `cin`), la terminal te presenta una línea de entrada interactiva en la parte inferior. Podés tipear tu respuesta (por ejemplo la opción `1`) y presionar `Enter` (o tocar **Enviar**). La terminal avanza mostrando tu respuesta y el siguiente mensaje del programa, interactuando paso a paso de forma natural sin tener que amontonar todas las entradas de antemano.
- **Botón Reiniciar, entrada por lotes (`batch stdin`) e historial reciente:** reiniciá la sesión con un toque o desplegá la sección de entrada por lotes para pruebas automatizadas, con chips **Entradas recientes** por proyecto (hasta 10 entradas persistidas). Al cerrar o recargar la página (`pagehide`), el worker de Clang WASM se detiene automáticamente para liberar memoria en iPadOS.
- **Compilación en un toque (`Ctrl + Enter`):** botón **Compilar y Ejecutar** con atajo de teclado rápido.
- **Optimización en repositorios gigantes:** filtrado automático de directorios pesados y descarte de archivos masivos (>512 KB) para garantizar una experiencia fluida sin cuelgues.

### Protección contra bucles infinitos (Loop Guard) y puente aislado
- **JavaScript / HTML / Mini-REPL:** si un script, promesa encadenada o expresión del REPL contiene un `while(true)`, una **tormenta de microtasks** (`async`/`Promise.then` > 2500 saltos), un **iterable infinito** en `Array.from(...)` o una **expresión regular catastrófica (ReDoS)** sobre entradas extensas, el sistema de protección (`LoopGuard`) corta la ejecución al instante avisando en consola (incluyendo la línea exacta en bucles) sin que Safari se congele, resistiendo incluso sobrescrituras de `Function.prototype.constructor` o bloques `with(...)`. La comunicación entre el visor y el IDE corre además sobre un **puente `MessageChannel` efímero por carga** autenticado con un `nonce` de un solo uso.
- **Python 3 multi-archivo (Pyodide WebAssembly):** la ejecución de Python corre en un **Web Worker aislado en segundo plano** (liberando memoria automáticamente tras 120 segundos de inactividad o al minimizar la pestaña) y monta automáticamente en el sistema de archivos virtual de Pyodide los archivos `.py`, `.txt`, `.csv` y `.json` del proyecto (excluyendo rutas sensibles) para usar `import` y `open(...)` sin configuración. Si un script entra en un bucle prolongado, a los 5 segundos aparece un aviso preventivo y contás con un botón **Detener** que cancela el hilo al instante.
- La consola de Python admite entrada interactiva sin bloqueos mediante la función `input()`.

---

## 5. Configurar el Asistente de IA gratuito y pasar claves (Bóveda AES-GCM 256)

En el panel **Asistente**, tocá el icono del **engranaje** para configurar tu proveedor favorito:

1. **Groq (Gratis — Ultrarrápido):** recomendadísimo para programar en el iPad (`https://console.groq.com/keys`). Modelo sugerido: `openai/gpt-oss-120b`.
2. **Google Gemini (Gratis — AI Studio):** clave en `https://aistudio.google.com/apikey`. Cuenta con selección de modelos gratuitos (`gemini-2.5-flash`, etc.).
3. **OpenRouter (Modelos gratuitos `:free`):** clave en `https://openrouter.ai/keys`.
4. **Mistral (Gratis — La Plateforme):** clave en `https://console.mistral.ai/api-keys`.

Al pegar o escribir una API key, el formulario valida al instante que no contenga espacios internos, saltos de línea ni caracteres de control o no Latin-1, avisándote de inmediato antes de intentar conectar (sin mostrar ni filtrar tu clave).

### Rastreo real de cuotas, uso en este dispositivo, reinicio en tu hora local y consolas oficiales

<p align="center">
  <img src="./docs/screenshots/08-ai-quotas-and-models.png" alt="Panel de Proveedores de IA, Cuotas en Vivo y Simulador Visual" width="100%">
</p>
En **Configuración (`Cmd/Ctrl + ,`) → Modelos** contás con un panel claro y sin números confusos para los 4 proveedores:
- **Cuota real del servidor + Uso en este dispositivo:**
  - En **Groq**, **Mistral** y **OpenRouter**, al chatear o pulsar **Verificar**, Studio IDE muestra el saldo exacto que devuelve el servidor (`x-ratelimit-*` o `/api/v1/key`) y, ante un `429` en cualquier proveedor (incluido Gemini), muestra el tiempo exacto de espera.
  - En todos los proveedores conectados también verás **Uso en este dispositivo** (cantidad de consultas y tokens reales reportados por cada respuesta, más conteo parcial estimado si cancelás un stream a la mitad) que **se reinicia automáticamente a `0`** al vencer el período oficial.
- **Cuenta regresiva en vivo según la zona horaria de tu dispositivo:** calcula el próximo reinicio oficial en UTC (medianoche hora del Pacífico para Gemini, `00:00 UTC` para OpenRouter, 1° de cada mes para Mistral y ventana de 24 h en Groq) y lo muestra automáticamente en la hora local del país donde estés (si viajás de país, el horario se ajusta solo).
- **Enlaces directos a las consolas oficiales:** cada proveedor conectado incluye un enlace seguro (**Ver en Google AI Studio ↗**, **Consola Groq ↗**, **Panel OpenRouter ↗**, **Consola Mistral ↗**) por si querés consultar tu consumo global en la web oficial.
- **Tamaño de archivos abiertos separado de tu cuota:** al pie de cada tarjeta aparece una línea discreta (`Archivos abiertos: ~X / Y tokens por mensaje`) que indica cuánto espacio ocupa tu código abierto respecto a la ventana de contexto por mensaje.
- **Modo Simulación visual (`Simular cuota`):** tocá **Simular cuota** para previsualizar todos los estados visuales (`Mixto`, `Listo`, `Activo`, `Advertencia`, `Limitado`, `Restablecido` y **Avanzar reset**) sin necesitar una API key ni modificar tus credenciales guardadas (se ejecuta 100% en memoria y se desactiva automáticamente al cerrar Configuración).

### Bóveda cifrada AES-GCM 256 endurecida y migración de claves (PC ↔ iPad)

<p align="center">
  <img src="./docs/screenshots/09-storage-vault-pwa.png" alt="Almacenamiento IndexedDB, Actualizaciones PWA en 1 Toque y Bóveda Cifrada AES-GCM 256" width="100%">
</p>
Para resguardar y trasladar tus API keys de IA y tu token de GitHub entre dispositivos de forma segura:

1. **Exportar bóveda cifrada (Recomendado):**
   - Abrí **Configuración** (`Cmd/Ctrl + ,`) -> pestaña **Almacenamiento** (o tocá directamente el botón **Bóveda cifrada AES-GCM** dentro del engranaje del panel del Asistente IA).
   - Ingresá una **contraseña maestra segura de al menos 10 caracteres** (con al menos 5 caracteres distintos) y tocá **Exportar bóveda cifrada** para descargar `studio-ide-claves.vault.json` (derivación de clave `PBKDF2-HMAC-SHA256` con **600.000 iteraciones** según OWASP 2023 + cifrado autenticado `AES-GCM 256` con AAD).
2. **Importar bóveda cifrada:**
   - En tu otro dispositivo (PC o iPad), abrí **Configuración** -> **Almacenamiento**, ingresá la misma contraseña maestra y tocá **Importar bóveda** seleccionando el archivo `.vault.json`.
   - El IDE limpia automáticamente el campo de contraseña tras completar la operación y cuenta con **bloqueo progresivo anti-fuerza bruta** (`30s -> 2m -> 5m`) ante intentos fallidos repetidos. Las bóvedas exportadas con versiones anteriores siguen pudiendo importarse con un aviso informativo para que puedas re-exportarlas con el formato endurecido.
3. **Respaldo cifrado automático en el dispositivo (IndexedDB v2):**
   - Si no elegís el modo *solo en esta sesión*, el respaldo de emergencia de tus claves en el almacenamiento interno (`IndexedDB` v2) se cifra automáticamente con `AES-GCM 256` usando una clave no exportable administrada por la Web Crypto API del navegador.
4. **Importar pack JSON validado:**
   - Desde el engranaje del chat también podés usar **Importar pack**: el sistema valida el formato y entropía de cada credencial antes de guardarla, rechazando automáticamente valores malformados o inválidos sin interrumpir las claves válidas.

---

## 6. Trabajar con el Asistente IA: menciones `@archivo` y Diff multi-archivo

<p align="center">
  <img src="./docs/screenshots/04-ai-assistant.png" alt="Asistente de IA Integrado con Presupuesto de Contexto y Contador de Tokens" width="100%">
</p>

* **Múltiples conversaciones por proyecto (hasta 5 hilos):** encima de los mensajes contás con una barra táctil compacta para crear nuevos hilos (**+ Nuevo**), alternar entre hasta 5 conversaciones independientes por proyecto, **renombrar hilos inline** (`Enter` confirma, `Escape` cancela, persistido con `customTitle`) o limpiar/eliminar el hilo activo sin mezclar contextos entre proyectos.
* **Contexto inteligente del proyecto, carpeta y correlatividad:** el asistente conoce en todo momento el proyecto, la carpeta del archivo que estás viendo, las líneas seleccionadas y qué archivos se relacionan entre sí (imports JS/TS/Python/Rust, `#include` C/C++, enlaces HTML/CSS e imágenes). Además, usa ese contexto solo cuando le preguntás sobre tu código o proyecto: si solo saludás (`"hola"`) o hacés una pregunta general (ej. `"¿cómo funciona printf?"`), responde únicamente eso sin reenviar ni analizar tu archivo activo.
* **Menciones `@archivo` (hasta 8 archivos) y precarga de relacionados GitHub:**
  - Escribí `@` en el campo de consulta para abrir el menú de autocompletado de archivos del proyecto (o tocá chips de pestañas abiertas encima del chat).
  - Si estás en un repositorio de GitHub y el archivo abierto referencia otros archivos todavía no descargados (`lazy`), aparece un chip **"Cargar N relacionados"** encima del chat para descargarlos en 1 toque y dárselos como contexto a la IA.
* **Comandos rápidos y profundidad de razonamiento:** tocá el botón `✦` del compositor para usar `/fix`, `/explain` o `/test` y alternar entre razonamiento *Directo*, *Equilibrado* o *Exhaustivo*.
* **Presupuesto de contexto y contador de tokens en vivo:** si un archivo es extenso, el IDE conserva inteligentemente cabecera y pie avisando líneas omitidas y muestra la estimación de tokens debajo del compositor antes de enviar.
* **Regenerar respuesta:** si la respuesta no te conforma o querés otra alternativa, tocá el botón **Regenerar** para reintentar la consulta en un solo toque.
* **Enlaces seguros:** todos los enlaces a documentación que recomiende la IA se abren en pestañas nuevas seguras (`target="_blank" rel="noopener noreferrer"`).
* **Inyección de código, Planes Multi-Archivo con Diff y Deshacer en 1 toque:**
  - **En cursor:** inserta el código exactamente en la posición del cursor.
  - **Reemplazar código:** sustituye el fragmento seleccionado si hay uno activo; si no hay selección previa, reemplaza el documento completo de forma segura.
  - **Aplicar archivo:** abre el **Visor de Diferencias (Diff)** para que revises en verde y rojo los cambios antes de aceptarlos.
  - **Aplicar plan multi-archivo:** cuando la IA propone cambios coordinados en varios archivos, aparece una barra de revisión multi-archivo donde podés recorrer cada archivo, tildar cuáles querés aplicar y confirmarlos en bloque con rollback automático si ocurre un error de escritura.
  - **Deshacer último cambio IA:** tras aplicar un bloque o un plan multi-archivo, aparece una barra compacta **"Cambio IA aplicado · Deshacer"** sobre el compositor para revertir en 1 toque los archivos modificados (y eliminar los archivos nuevos creados por esa aplicación).

---

## 7. GitHub avanzado: Ramas, Pre-commit selectivo, Diff visual y Commit + Push

<p align="center">
  <img src="./docs/screenshots/05-github-branches-sync.png" alt="Gestión de Ramas y Sincronización Atómica en GitHub" width="100%">
</p>

### Conectar tu cuenta con Personal Access Token (PAT)
Studio IDE se comunica directamente con la API REST v3 de GitHub usando `fetch` nativo (sin librerías CDN de terceros). Podés usar cualquiera de los dos tipos de token:
1. **Opción A (Recomendada — Token Classic sin restricciones):**
   - En GitHub: **Settings** -> **Developer settings** -> **Personal access tokens** -> **Tokens (classic)** -> **Generate new token (classic)**.
   - Marcá las casillas **`repo`** (para repositorios) y **`gist`** (para respaldos en la nube).
2. **Opción B (Fine-grained token):**
   - En **Personal access tokens** -> **Fine-grained tokens**.
   - En **Repository permissions**: **Contents: Read and write**.
   - En **Account permissions**: **Gists: Read and write**.
3. En el IDE, tocá **Repositorio**, pegá el token y tocá **Conectar**.

### Carga bajo demanda y modo offline
- Tus repositorios aparecerán en el selector del Explorador. Al seleccionar uno, el árbol de carpetas se genera en milisegundos y los archivos se descargan individualmente recién al abrirlos.
- Si vas a viajar o quedarte sin conexión, abrí el menú **`···`** del Explorador y tocá **Guardar copia offline** para descargar todo el proyecto al iPad (`[Offline]`).

### Gestión de Ramas (Branches) e Historial de Commits Recientes
- En el modal **Repositorio** (sección de sincronización):
  - **Selector de rama:** podés alternar en qué rama de trabajo querés sincronizar tus cambios.
  - **Nueva rama:** tocá **Nueva rama**, escribí el nombre (ej. `feature/formulario-contacto`) y tocá **Crear**. La rama se bifurcará en GitHub a partir del commit actual y quedará lista como tu rama activa.
  - **Historial de commits recientes (con Diff y Restaurar por archivo):** desplegá la sección **Historial de commits recientes** para cargar los últimos commits de la rama activa con su SHA corto, mensaje, autor y fecha en tu hora local. Tocando **Ver archivos** en cualquier commit podés inspeccionar los archivos agregados, modificados o eliminados (`A`/`M`/`D`/`R` y líneas `+`/`-`), tocar **Diff** para comparar esa versión contra tu copia local, **Restaurar** (con confirmación previa) para devolver el archivo al estado de ese commit o abrirlo directo en GitHub con **Ver en GitHub ↗**.

### Pre-commit selectivo, Diff visual, Descarte individual y Commit + Push atómico
1. Cada modificación, archivo nuevo o eliminado se calcula en tiempo real frente al árbol remoto.
2. Tocá el botón **Commit (X)** arriba a la derecha.
3. **Selección granular (Pre-commit selectivo):** tildá o destildá los checkboxes de cada archivo para elegir exactamente qué cambios entran en este commit (los archivos sin tildar se mantienen pendientes localmente para un próximo commit).
4. **Inspección y descarte individual:**
   - Tocá **Diff** al lado de cualquier archivo para revisar línea por línea las modificaciones en verde y rojo.
   - Tocá **Descartar** junto a un archivo si querés revertirlo limpiamente a su estado remoto (con confirmación previa para evitar pérdidas accidentales).
5. **Resolución de conflictos (Merge 3-way) y alerta anti-marcadores:** si la rama remota avanzó desde tu último pull, el IDE te avisa antes de sobrescribir nada y ofrece **Traer e integrar** para combinar cambios sin conflictos, elegir por archivo entre versión local o remota y detectar colisiones archivo-vs-carpeta de forma segura. Antes de hacer push, también te advierte si quedaron bloques `<<<<<<<` / `=======` / `>>>>>>>` sin resolver.
6. **Secret Scanner pre-push automático:** antes de enviar archivos a GitHub (en Commit + Push, respaldo en Gist o Publicar Repositorio), Studio IDE escanea el contenido saliente y bloquea la subida si detecta API keys, tokens de GitHub, claves privadas PEM o credenciales activas de tu sesión, protegiéndote contra filtraciones accidentales.
7. Escribí un mensaje descriptivo y presioná **Commit y Push a GitHub** (`Ctrl/Cmd + Enter`) para generar un commit atómico preservando permisos de ejecución de scripts.

### Respaldo en la Nube para Proyectos Locales (Gists Privados y Publicación)
Si estás trabajando en un proyecto local (guardado en el almacenamiento del iPad) y no querés correr ningún riesgo de perderlo ante limpiezas de caché de Safari:
* **Respaldo en un toque desde el Explorador:** Abrí el menú **`···`** del Explorador y tocá **Respaldar en Gist**. El sistema creará o actualizará automáticamente un **Gist Secreto** en tu cuenta de GitHub con todos los archivos de tu proyecto (limpiando también archivos de vista previa eliminados o renombrados).
* **Publicar como nuevo Repositorio Privado o Público:** Al abrir la ventana **Repositorio** estando parado en un proyecto local, contás con el botón **Publicar como Repositorio**. Le asignás un nombre, elegís visibilidad y el IDE creará el repositorio en tu cuenta de GitHub, subirá todos los archivos en un commit inicial y lo dejará listo para sincronizar con Git (si falla la subida inicial tras crear el repositorio, el proyecto queda vinculado automáticamente para reintentar el push sin duplicar el repo).
* **Restaurar proyectos en cualquier dispositivo:** Si abrís el IDE desde tu PC o desde otro iPad, en la ventana **Repositorio** podés desplegar la lista de tus **Gists respaldados** y tocar **Restaurar** para tener tu proyecto abierto y listo para seguir programando al instante.
