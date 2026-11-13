# Estado de validación — refactor Docker multi-stage y QA

Este documento corresponde al paquete de código generado el 13 de noviembre de 2026. El paquete **no se certifica para producción** hasta que finalice la batería de Docker en una máquina compatible. Las comprobaciones no ejecutadas no se consideran aprobadas.

## Validaciones ejecutadas sobre el código de este paquete

- **173/173** pruebas nativas de Node aprobadas, repetidas dos veces (Node 22.16.0; transformación TypeScript y enlaces locales temporales de workspaces).
- **16/16** pruebas de respaldo aprobadas.
- `npm run test:dev:acceptance`: **19/19** aprobadas.
- `npm run test:dev:editor`: **15/15** aprobadas.
- `npm run test:dev:backup`: **16/16** aprobadas.
- `npm run check:docs`: aprobado (15 archivos Markdown y 94 variables públicas antes de agregar esta nota de entrega).
- Sintaxis de scripts JavaScript, shell y archivos YAML de Compose/CI: comprobada.
- Nginx: plantilla expandida, sintaxis aprobada y petición HTTP de prueba con `Host` y `X-Forwarded-Host` conservando un puerto explícito; se usó Nginx **1.26.3**, adaptando la directiva `resolve` de upstream, ya que no se dispone de la imagen fijada 1.30.6.
- Servidor Web estático: pruebas HTTP con una carpeta `dist` **sintética**, sin sustituir al build real de Vite.
- `.env` privados: preservados byte a byte respecto del ZIP de partida.

### Validaciones que no fue posible ejecutar

- `npm ci` real: falla con `ENOTCACHED` para `yaml@2.9.1` sin acceso a `registry.npmjs.org`.
- `npm run typecheck`: bloqueado por dependencias no instaladas (`vitest`, `@types/node`), por lo que no es un typecheck completo.
- Vitest completo, cobertura real y el test que necesita `esbuild`.
- Node 26, instalación real de dependencias de producción en Alpine/musl.
- Construcción de la imagen de desarrollo y los cuatro `target` de producción: no hay Docker CLI, daemon ni socket.
- PostgreSQL/S3/SMTP/Chromium reales, las métricas de cobertura del navegador, las puertas de build mutadas y los smoke sobre las imágenes finales.
- Arranque integrado, persistencia y medición de tamaño/capas de las imágenes finales.

## Validación final requerida en un host con Node 26 y Docker Engine local

Desde `App/`, con Docker Compose disponible y acceso a los registros públicos:

```bash
npm ci --no-fund --ignore-scripts
npm run typecheck
npm run test:dev
npm run coverage:dev
npm run qa:dev:docker:coverage
npm run qa:prod:docker:build
npm run qa:prod:docker:smoke:final -- --use-existing
npm run qa:prod:docker:prove-build-gates
```

El comando `npm run qa:dev:docker:full` agrupa el QA Docker de desarrollo, los cuatro builds de producción, el smoke y la comprobación negativa de build gates. La ejecución aislada de QA utiliza credenciales sintéticas y no utiliza los archivos `.env` de producción.

**Criterio de aprobación:** todos estos comandos deben terminar con código cero, los cinco informes de cobertura y las evidencias de Chromium deben estar presentes, y la salida de los smoke debe confirmar las cuatro imágenes finales. Si alguno falla, el paquete requiere corrección antes de publicarse.
