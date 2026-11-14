# QA: corrección HTTP 403 y ampliación de pruebas del frontend

## Incidencia reproducida en el registro

La ejecución original de `npm run test:dev` terminó con 1.190 casos: 1.172 aprobados, 18 omitidos y 0 fallidos. En el QA real de Docker hubo otro fallo: `api/test/real-infrastructure.test.ts` esperaba HTTP 200 al actualizar `PUT /api/me/locale` y recibió 403. El registro también muestra pruebas negativas deliberadas con fallos inyectados; no se deben confundir con regresiones reales.

**Causa:** el test intentaba simular un navegador en `http://localhost:8080` usando `fetch('http://qa-gateway:8080', {headers:{Host:'localhost:8080', Origin:'http://localhost:8080'}})`. El transporte Fetch de Node.js utiliza el host de la URL y no conserva ese encabezado `Host`, por lo que el servidor identifica correctamente una petición de cookie con origen distinto y la rechaza por CSRF. La configuración de Nginx y la protección CSRF no se modifican.

**Solución:** la prueba usa ahora `node:http.request`, con `Host` y `Origin` explícitos, y conserva las comprobaciones de escritura autorizada, rechazo de un origen externo y cierre de sesión.

## Casos incorporados

| Archivo nuevo en `web/test/` | Casos | Superficie real |
|---|---:|---|
| `api-client-routes-extended.test.ts` | 41 | Verbos, rutas, codificación, carga JSON, cabeceras, offline, errores HTTP, mutaciones confirmadas |
| `diagram-chip-status-matrix.test.ts` | 35 | Etiquetas, estados, prioridades, plazos, decisiones, dependencia, accesibilidad, iconos |
| `diagram-visibility-shapes-boundaries.test.ts` | 27 | Culling, geometrías SVG, vista, zoom, límites, halos y pulsos |
| `pwa-install-recovery-extended.test.ts` | 19 | Clasificación del dispositivo, instalación, actualización, worker, caché, recargas |
| `store-plan-derived-extended.test.ts` | 16 | Comparaciones superficiales, suscripciones, versiones, datos derivados, pestañas, memoización |
| `forms-accessibility-server-render.test.ts` | 14 | Controles React reales, labels, hints, errores, selección, estado de switches, navegación accesible |
| **Total** | **152** | |

Todas las suites nuevas están bajo `web/test/**/*.test.ts`, por lo que los comandos existentes `npm test -w web` y `npm run coverage -w web` las descubren automáticamente. Las pruebas no fuerzan cambios de los umbrales ni excluyen código del cálculo de cobertura.

## Comprobaciones realizadas en el entorno de edición

- Verificados los 17 contratos nativos de `test-quality-gate-native.mjs` y `test-multistage-native.mjs`: 17/17 aprobados.
- Validada la sintaxis de los seis nuevos tests y la prueba HTTP con el analizador de Node.js.
- Ejecutada directamente la lógica real de culling, halos y generación de geometrías SVG para contrastar los valores límite usados en las pruebas.
- Verificada experimentalmente la sustitución del encabezado `Host` de Node.js Fetch mediante un servidor HTTP local.

**No verificado aquí:** ejecución de Vitest, `tsc -p web`, medición de cobertura actualizada, tests con Docker/Chromium/S3/PostgreSQL y compilación de producción. Las dependencias npm no estaban disponibles y el entorno no dispone de Docker. Los porcentajes originales no deben presentarse como cobertura de esta versión.

## Comprobación recomendada en el equipo con Docker

Desde `Action-Plan/App`:

```bash
npm ci --no-fund --ignore-scripts
npm run typecheck
npm run test:dev
npm run coverage:dev
npm run qa:dev:coverage:evidence
npm run qa:dev:docker:full
npm run qa:prod:docker:build
npm run qa:prod:docker:smoke:final
```

Si el entorno dispone de 2 workers (poca RAM), establecer `AP_TEST_MAX_WORKERS=2` antes del QA. La cobertura frontend anterior era 20,31% de líneas, 19,24% de sentencias, 12,17% de funciones y 16,76% de ramas. Se debe medir de nuevo, no extrapolar un porcentaje sin ejecución.
