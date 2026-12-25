## Resumen
Describí brevemente el cambio y el problema que resuelve (enlazá el issue si corresponde: `Closes #...`).

## Tipo de cambio
- [ ] Corrección de bug (`patch`)
- [ ] Nueva funcionalidad (`minor`)
- [ ] Refactor / rendimiento / mantenimiento
- [ ] Documentación / SEO / legal / CI

## Checklist obligatorio (ver [`AGENTS.md`](https://github.com/mbouso420-spec/ide-ipad/blob/main/AGENTS.md))
- [ ] La raíz del proyecto sigue siendo 100 % estática (sin `package.json` ni `node_modules` fuera de `tests/`).
- [ ] Sin `window.alert()` / `window.prompt()` nativos (se usan modales accesibles del IDE).
- [ ] **UX iPadOS y WCAG:** objetivos táctiles `>= 44px` en `@media (pointer: coarse)` y contraste WCAG 2.1 AA en los 10 temas.
- [ ] **i18n:** si se agregaron/modificaron textos de UI, están actualizados en los **6 idiomas** (`es`, `en`, `pt`, `fr`, `de`, `it`).
- [ ] **Paridad de lenguajes:** si aplica a editor/preview/linting/ejecución, se consideró de forma uniforme para los **14 lenguajes** soportados.
- [ ] **Service Worker (`sw.js`):** si se agregaron/renombraron archivos en `js/`, `css/` o `assets/`, `APP_SHELL_URLS` está sincronizado 1:1 y no se agregó `self.skipWaiting()` automático en `install`.
- [ ] **Seguridad:** no se debilitaron CSP, `iframe sandbox` sin `allow-same-origin`, `MessageChannel` con nonce ni se expusieron credenciales/secretos.
- [ ] **Documentación:** `README.md`, `MANUAL_DE_USUARIO.md` y/o `CHANGELOG.md` actualizados si corresponde.

## Verificación local
Pegá el resultado de las pruebas ejecutadas:

- `node --test tests/lint.test.js`:
- `npm --prefix tests test` (o `npm.cmd --prefix tests test` en Windows PowerShell):
- E2E (`test:e2e` / `test:e2e:webkit`) si aplica:

## Capturas (solo cambios visuales)
Adjuntá capturas antes/después si modificaste la interfaz o los temas.
