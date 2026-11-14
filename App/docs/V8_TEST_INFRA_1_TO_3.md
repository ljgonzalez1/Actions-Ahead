# V8 – QA ampliada: infraestructura, parser YAML, decisiones y rutas

Fecha de elaboración: 2026-11-11. Esta entrega continúa íntegra sobre la build.10. No incorpora Docker Swarm ni simula el despliegue de producción.

## Qué se añadió

- `qa/compose.yml`: PostgreSQL 18, un servidor S3 compatible, receptor SMTP Mailpit, Chromium WebDriver, gateway Nginx y un runner de dos instancias Fastify. Servicios aislados en una red Docker `internal`, sin puertos publicados ni volúmenes persistentes, con contraseñas exclusivas del ensayo.
- `qa/run.mjs`: proyecto Compose aleatorio por corrida, prohibición de variables de bases/almacenamiento de producción, rechazo de Docker remoto, archivo de entorno vacío, comprobación de `nginx -t`, `nginx -T`, límite de 768 conexiones, límite HTTP de 128 MiB y límite de archivos abiertos; `down --volumes --remove-orphans` garantizado.
- `api/test/real-infrastructure.test.ts`: dos servidores Fastify independientes sobre PostgreSQL real, migraciones, S3 real, entrega SMTP a Mailpit, rechazo HTTP de sobrecarga y concurrencia de revisiones con base de datos compartida. Cada suite crea una base aleatoria y la destruye al terminar; no utiliza PGlite.
- `qa/browser-e2e.mjs`: smoke automático con Chromium real en escritorio y viewport móvil. **No** certifica aún todos los flujos UI (especialmente calendarios, descartes, drag-and-drop y PWA instalada).
- `qa/prove-build-gates.mjs`: en copias temporales y con `docker build --no-cache`, inyecta un test fallido y un error TypeScript, independientemente, en cada Dockerfile; verifica que falla por el marcador esperado, no por fallo accidental de infraestructura. Solo se ejecuta manualmente por su coste.
- `qa/smoke-final-images.mjs`: comprueba Healthchecks de las dos imágenes finales, sintaxis de la API y servicio HTTP real de la imagen web. **No** sustituye un arranque integral de la imagen API final con base/S3.
- `scripts/coverage-evidence.mjs`: exige JSON de cobertura real para los cinco workspaces, aplica pisos declarados, informa archivos y ramas no ejercitadas. Reportes JSON/HTML los genera Vitest V8. Los mínimos se actualizaron a partir de los informes reales anteriores; se especifican en `qa/coverage-thresholds.json`. Son límites de regresión, no un certificado de cobertura suficiente.
- Nuevos tests adversariales de YAML, de escala opt-in y de decisiones concurrentes/requisitos por ruta. Se preservaron todos los tests previos.
- Workflow CI con dos corridas `npm test`, pruebas reales secuenciales y paralelas, cobertura, construcción de ambas imágenes y smoke finales; mutación de Dockerfiles opt-in con `workflow_dispatch`.

## Ejecutar

Los cinco workspaces Vitest tienen un máximo de ocho workers por defecto, o dos con `npm run test:low-ram` y `npm run coverage:low-ram`. Las pruebas reales (`qa:real`) permanecen en un worker para proteger su infraestructura compartida. Ver [perfiles de workers y cobertura](TEST_WORKERS_AND_COVERAGE.md).


Desde `App/`, en un equipo con Node 26, npm, Docker Engine local y Docker Compose plugin:

```sh
npm ci --no-audit --no-fund --ignore-scripts
npm run typecheck
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
# Alternativa de memoria limitada:
# npm run test:low-ram
# npm run coverage:low-ram
# npm run qa:docker:low-ram
# Barrera adicional cara: cuatro construcciones negativas sin caché
npm run qa:prove-build-gates
# Grandes cargas: exclusivamente en entorno aislado y con memoria suficiente
QA_FULL_SCALE=1 npm test -w shared/core -- test/scale-qa.test.ts
QA_ULTRA_SCALE=1 npm test -w shared/core -- test/scale-qa.test.ts
```

`qa:docker` inicia dos corridas consecutivas de las integraciones reales y un smoke Chromium, además de comprobar el gateway. GitHub Actions inicia después **dos runners QA paralelos independientes**. Docker Compose no publica puertos de PostgreSQL, S3 ni SMTP.

### Restricciones y reproducibilidad

El runner exige el socket Docker local `/var/run/docker.sock`; rechaza contextos y hosts remotos. Las bases de datos, cuentas, claves, buckets y objetos de pruebas son desechables. La eliminación de contenedores y volúmenes ocurre al terminar, aunque una prueba falle. Antes de ejecutar, asegurar que el daemon local no contenga recursos de producción que interfieran con límites de espacio/CPU.

Las versiones de imágenes están fijadas por etiquetas exactas, pero **no por digest inmutable**. El lockfile de npm conserva versiones resueltas. El test SMTP no conecta con Internet: solo usa `qa-smtp` en la red aislada. Las fechas de varios fixtures son fijas; aún falta reemplazar todos los usos de reloj real por uno inyectable. Por tanto, la reproducibilidad temporal completa queda abierta.

## Registro histórico de verificación (build anterior)

- `npm run test:acceptance:runtime`: **26/26**.
- Suites nativas heredadas: SMTP **6/6**; avatares **7/7**; métricas **8/8**; grupos **19/19**; editores **28/28**; respaldo **5/5**.
- Total: **99 pruebas nativas ejecutadas correctamente**.
- `npm run check:docs`: aprobada.
- `node --check` sobre scripts nuevos: aprobada.
- Revisión de sintaxis de TS/TSX: no equivale a `tsc --noEmit`.

**Pendiente de ejecutar en esta revisión:** `npm ci` completo, `npm run typecheck`, Vitest completo, cobertura real, Docker Compose, construcciones/mutaciones de Docker, pruebas físicas de S3/SMTP/PostgreSQL, WebDriver, ni imports reales de 64 MiB / 1.048.576 nodos. No se certifica su resultado hasta correrlos.

## Brechas de contrato detectadas; no se falsearon pruebas para ocultarlas

1. `loadPlanText()` acepta `format` ausente como legado con nota informativa, mientras `loadPlanUpload()` exige `format: 8`. Si la exigencia se aplica a **cualquier** parser, falta endurecer `loadPlanText()` o actualizar la política de compatibilidad.
2. El parser reemplaza con advertencia algunos UID explícitos incorrectos o duplicados; para rechazar **sin reparar** es necesario cambiar el contrato. Los tests nuevos documentan la semántica actual.
3. Los límites exactos de 16.384, 1.048.576, 64 MiB y 128 MiB tienen pruebas aritméticas y de rechazo temprano. Las importaciones masivas reales son opt-in, con suficiente RAM; aún no se certificaron.
4. Un `RUN` dentro de `docker build` no dispone por defecto del daemon Docker ni de los servicios del Compose QA. Por seguridad, la integración real y el navegador se ejecutan como barrera CI **antes** de construir las imágenes. Los Dockerfiles siguen ejecutando TypeScript, todas las suites unitarias/Vitest y cobertura, y la CI bloquea la producción si falla el ensayo externo. La petición literal de ejecutar servicios reales y E2E **dentro del Docker build** continúa pendiente.
5. No existe aún una suite integral sobre todas las combinaciones de partes YAML, la aceptación de un multipart HTTP real de 128 MiB o todos los escenarios visuales de decisiones en calendario/tablero. Consultar la matriz de 124 casos.
6. La cobertura de archivos no ejecutados depende de que V8 instrumente el conjunto `src/**/*.{ts,tsx}` y necesita comprobarse con informes reales; no hay cifras inventadas.

Todos estos elementos se consignan en la matriz; ningún `ADDED_NOT_RUN`, `AUTOMATED_NOT_RUN`, `PARTIAL`, `CONDITIONAL_UNVERIFIED` o `GAP` significa completitud verificada.

## Build.12: regression fixes for the QA harness

- QA Compose images are now built **before** the Nginx readiness deadline begins. A cold `npm ci`/Vite build no longer consumes the gateway startup timeout. A failed build prevents container startup, and cleanup still runs.
- The isolated Chromium smoke trusts exactly `http://qa-runner:3000` as a test-only secure context. Plain HTTP on arbitrary Docker hostnames does not normally permit Service Worker registration. The E2E test now asserts a real registration rather than simply checking that the browser exposes the API. This flag must never be used in production browser configuration.
- WebDriver session deletion accepts an empty HTTP 204 response.
- `scripts/test-qa-runner-native.mjs` tests the Docker driver with an executable Docker *stub*: success ordering, build failure propagation, guaranteed cleanup, and the browser security guard. These tests verify driver logic, not a real Docker engine.
- **Unverified here:** npm dependency installation, the full TypeScript/Vitest/coverage suite, both Docker builds, live PostgreSQL/S3/SMTP, Selenium and extreme input sizes. None is described as passing.
