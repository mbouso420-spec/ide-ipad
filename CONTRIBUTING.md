# Guía de Contribución (`CONTRIBUTING.md`)

¡Gracias por tu interés en contribuir a **Studio IDE**! Este proyecto es 100 % local-first, offline-first y sin bundler ni servidor intermedio, pensado para funcionar con fluidez tanto en **iPadOS** (PWA en Safari / Stage Manager) como en escritorio.

> Antes de participar, revisá el [Código de Conducta](./CODE_OF_CONDUCT.md) y las reglas técnicas del proyecto en [`AGENTS.md`](./AGENTS.md). Para vulnerabilidades de seguridad, usá [`SECURITY.md`](./SECURITY.md).

## 1. Preparar el entorno local

La **raíz del repositorio debe mantenerse 100 % estática** (sin `package.json` ni `node_modules`). Todas las dependencias de desarrollo y QA viven únicamente dentro de `tests/`.

```bash
# Clonar el repositorio
git clone https://github.com/mbouso420-spec/ide-ipad.git
cd ide-ipad

# Levantar servidor HTTP estático (elegí una opción)
python -m http.server 8080
# o con Node.js:
npx serve .
```

Abrí `http://localhost:8080` en tu navegador.

Para instalar las dependencias de QA:

```bash
# Linux / macOS
npm --prefix tests ci

# Windows PowerShell (usar npm.cmd por la política de npm.ps1)
npm.cmd --prefix tests ci
```

## 2. Arquitectura y convenciones clave

- **Modularidad por dominio:** respetá la separación de carpetas (`js/ai/`, `js/editor/`, `js/github/`, `js/i18n/`, `js/net/`, `js/preview/`, `js/search/`, `js/security/`, `js/storage/`, `js/ui/`, `js/utils/`, `js/workspace/`) y evitá dependencias circulares.
- **Carga diferida (*lazy loading*):** compiladores, intérpretes WASM y librerías pesadas deben cargarse bajo demanda (preferentemente en Web Worker) y liberar memoria en `visibilitychange`, `pagehide` y `destroy()`.
- **Paridad transversal de 14 lenguajes:** cualquier mejora de edición, UX, caché, reintentos o barra rápida debe contemplar de forma uniforme **HTML, CSS, JavaScript, TypeScript/JSX, JSON, Markdown, Python, SQL, C, C++, Rust, Go, Java y C#**.
- **Internacionalización (i18n en 6 idiomas):** español (`es.js`) es el idioma base/fallback. Todo texto visible nuevo debe añadirse con la misma clave y los mismos placeholders `{param}` en los 6 archivos de `js/i18n/locales/` (`es`, `en`, `pt`, `fr`, `de`, `it`).
- **UX iPadOS y accesibilidad:**
  - Objetivos táctiles `>= 44px` bajo `@media (pointer: coarse)`.
  - Contraste WCAG 2.1 AA (`>= 4.5:1`) en los **10 temas**.
  - **Nunca** usar `window.alert()` ni `window.prompt()` nativos (bloquean la PWA en Safari); usar los modales accesibles del IDE.
  - Cero Google Fonts remotos (`font-src 'self' data:`).
- **Seguridad y privacidad:** no relajar la CSP, mantener `#preview-iframe` sin `allow-same-origin` con `MessageChannel` autenticado por nonce, y preservar retrocompatibilidad con `IndexedDB` y bóvedas `.vault.json`.
- **Service Worker (`sw.js`):**
  - Mantener `APP_SHELL_URLS` sincronizado 1:1 con todos los archivos de `js/`, `css/` y `assets/` (más los documentos shell precacheados como `./legal.html` y `./llms.txt`).
  - Nunca llamar `self.skipWaiting()` automáticamente en `install`; las actualizaciones deben seguir controladas por el mensaje `SKIP_WAITING` desde el banner de 1 toque.
  - Los binarios WASM pesados usan el caché dedicado `WASM_RUNTIME_CACHE`.

## 3. Ejecutar pruebas y análisis estático

En **Linux / macOS**:

```bash
node --test tests/lint.test.js
npm --prefix tests test
npm --prefix tests run test:e2e
npm --prefix tests run test:e2e:webkit
```

En **Windows PowerShell** (usar `npm.cmd` en lugar de `npm`):

```powershell
node --test tests/lint.test.js
npm.cmd --prefix tests test
npm.cmd --prefix tests run test:e2e
npm.cmd --prefix tests run test:e2e:webkit
```

Si modificaste textos o locales de idioma, corré también:

```bash
node --test tests/i18n.test.js
```

## 4. Convención de versiones y Pull Requests

- **SemVer:** `minor` (`1.X.0`) para nuevas funcionalidades o cambios estructurales; `patch` (`1.X.Y`) para correcciones, rendimiento y pulidos.
- Al subir `APP_VERSION` o `SHELL_CACHE`, actualizá las fuentes únicas (`js/ui/settingsModal.js`, `sw.js`, `tests/package.json` + lockfile, `README.md`, `MANUAL_DE_USUARIO.md` y `CHANGELOG.md`). Los tests leen estos metadatos dinámicamente desde `tests/helpers/appMeta.js`.
- Seguí la [plantilla de Pull Request](./.github/PULL_REQUEST_TEMPLATE.md) y mantené cada PR enfocado en un objetivo concreto.
- Usá **LF** como fin de línea (ver `.editorconfig` y `.gitattributes`).

---

*Quick Contributing Note (EN): Keep the repo root 100% static (all dev/QA deps live inside `tests/`). Preserve offline-first lazy loading, 14-language parity, 6-locale i18n parity, WCAG AA contrast across all 10 themes, `>=44px` touch targets, strict iframe sandbox/CSP, and 1:1 `APP_SHELL_URLS` sync in `sw.js`. Run `node --test tests/lint.test.js` and `npm --prefix tests test` (`npm.cmd` on Windows PowerShell) before opening a PR.*
