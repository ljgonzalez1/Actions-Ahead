# QA: apagado ordenado y cobertura del frontend (13 de noviembre de 2026)

## Diagnóstico de los registros suministrados

- `npm run test:dev`: **1342 casos, 1324 aprobados, 18 omitidos, 0 fallidos**, 14/14 familias aprobadas.
- QA real en Docker: **1361/1368 aprobados; 7 omitidos**, 7/7 fases aprobadas.
- La prueba negativa `qa:prod:docker:prove-build-gates` **debe** producir compilaciones fallidas con errores inyectados: no son errores de la versión normal del código.
- `docker compose build --no-cache`: las cuatro imágenes terminaron de compilar.
- En `docker compose up`, el apagado termina con `137` en seis réplicas `web`, `130` en `backup`, y `0` en `api`, `db`, `s3` y `gateway`. `137 = 128 + SIGKILL`, indicativo de cierre forzado; `130 = 128 + SIGINT`. El registro no demuestra falta de memoria; apunta a cierre por señal y timeout de Compose.

## Ajustes en esta entrega

- `web/serve/server.mjs`: escucha `SIGTERM` y `SIGINT` en PID1, deja de aceptar conexiones, drena las solicitudes activas, cierra las conexiones HTTP keep-alive, limpia el temporizador y sale con `0` en un cierre normal. Pasados 45 s, fuerza cierre local y **sale con 1** (no disimula un cierre anormal como exitoso). `WEB_SHUTDOWN_GRACE_MS` permite configurar entre 1000 y 60000 ms; valores inválidos se sustituyen por 45000 ms.
- `api/src/cli/commands.ts`: apaga HTTP, servicios periódicos, push, estadísticas IP, sincronización de respaldo, worker y conexión de base de datos. Errores de cierre se registran y producen exit 1; no se silencian. Tiempo máximo interno: 40 s.
- `backup/worker.sh`: conserva una trampa para `SIGTERM`/`SIGINT` durante todo el ciclo de trabajo; devuelve exit 0 bajo cierre normal. El `trap` temporal de limpieza de SQL mantiene la trampa de señal.
- `compose.yml`: `stop_grace_period: 70s` para API/web (incluido heredado por migrate), `60s` para backup. La señal de parada configurada es `SIGTERM`.
- `scripts/test-shutdown-native.mjs`: pruebas reales de arranque web y cierre `SIGTERM`, `SIGINT`, conexión keep-alive, más validación del contrato Compose/backup.

## Cobertura del frontend

Los registros anteriores indican las siguientes métricas, **antes de estas nuevas pruebas**:

| Métrica | Porcentaje |
| --- | ---: |
| Líneas | 23.43 % |
| Sentencias | 22.47 % |
| Funciones | 15.31 % |
| Ramas | 20.38 % |

Se añadieron matrices de casos límite (no exclusiones de código):

- `web/test/editor-validation-matrix-extended.test.ts`: validación no normalizable, dependencias, decisiones, fechas, repeticiones, exclusividad, serialización y operaciones atómicas.
- `web/test/editor-date-model-matrix.test.ts`: todas las unidades temporales, conversiones ida/vuelta, expresiones relativas y duraciones no normalizables.
- `web/test/assistant-suggestions-boundaries.test.ts`: selección determinista de mensajes por idioma y modalidad, límites de aleatoriedad, etiquetas de auditoría desconocidas.
- `qa/web-coverage-target.mjs`: verificación **opcional**, por archivo instrumentado y por métrica, del objetivo de 75 % (no permite que un promedio global oculte archivos mal cubiertos). Se puede ejecutar mediante `npm run coverage:dev:web:target`.

**El mínimo del 75 % por archivo y cada métrica no está demostrado ni alcanzado en la cobertura medida anteriormente.** Esta entrega no altera artificialmente las cifras ni rebaja los mínimos existentes. Para llegar a 75 % real se necesitan tests sustanciales de los componentes React (`views/`) y funcionalidades complejas del frontend. El nuevo auditor muestra los archivos deficitarios. Una meta de 100 % puede orientar el trabajo, pero no equivale a una garantía de ausencia de bugs.

## Comprobaciones disponibles en este entorno

- 30/30 tests nativos independientes aprobados: contratos de Docker, apagado web real y auditor de cobertura.
- `sh -n backup/worker.sh` correcto; scripts Node `--check` correctos.
- Archivo Compose parseado como YAML: 8 servicios.
- TypeScript modificado/añadido: sintaxis analizada con TypeScript local, sin errores de parseo.
- **No ejecutados:** `npm ci`, typecheck completo, Vitest con cobertura actualizada y QA Docker, porque el entorno no dispone de Docker ni permite instalar las dependencias npm necesarias. No se certifica salida 0 en producción hasta repetir la prueba Docker real.

## Pruebas recomendadas en el equipo de despliegue

```sh
npm ci --no-fund --ignore-scripts
npm run typecheck
npm run test:dev
npm run coverage:dev
npm run coverage:dev:web:target  # Debe fallar mientras haya archivos o métricas <75 %
npm run qa:dev:docker:full

docker compose up -d --build
docker compose stop -t 75
docker compose ps -a
# Verificar ExitCode=0 para los servicios que aceptan un cierre normal.
```

El código 137 puede deberse igualmente a una terminación por OOM; en caso de recurrencia, inspeccionar `docker inspect <contenedor>` (`State.OOMKilled`, `State.ExitCode`) y `docker events` antes de asumir que el timeout sigue siendo la causa.
