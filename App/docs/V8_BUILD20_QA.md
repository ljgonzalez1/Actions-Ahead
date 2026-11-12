# Action Plan v0.8.0-alpha.8 · build.20

## Correcciones del registro de build.19

- Los cinco casos HTTP de SMTP usan el mismo montaje, bandeja de captura y limpieza que los demás casos del servicio. La prueba de cifrado sigue siendo independiente.
- Las pruebas de Kanban usan una versión implícita cero para pasos sin registro, verifican que la API no avance el historial al rechazar una acción y compiten desde dos sesiones con la misma versión.
- El borrador y el DOCX aceptan 100.000 puntos de código Unicode para la solicitud y 10.000 para los cambios de estructura. Se prueban ambos bordes con emoji. La interfaz conserva localmente el texto que exceda esos límites y muestra el error antes de sincronizar o descargar.
- La prueba de Word comprueba el esquema JSON y la división desde 10.001 declaraciones de pasos. Las instrucciones aclaran cómo expresar la negación en `requires` y `blocked_if`.
- La cuota de recuperación cuenta solamente correos de recuperación. La prueba dispara solicitudes simultáneas, verifica el máximo configurado y comprueba la carrera con un cambio administrativo de contraseña.
- La imagen de QA compila Vite con `NODE_ENV=production`. Chromium entra por nginx y exige que el service worker activo controle la página de la aplicación compilada.
- La carga de adjuntos limpia los objetos de una escritura S3 con respuesta perdida. Si se pierde la confirmación de PostgreSQL después de ejecutar las escrituras de la transacción, la limpieza conserva los objetos hasta que el reconciliador pueda verificar las referencias.

## 17. Pruebas y cobertura

| Área | Pruebas añadidas o ampliadas |
| --- | --- |
| `shared/config` | Unidades, márgenes de ACK y sincronización, límite YAML y HTTP, prioridades, cuotas, calendarios, UID, colores, locales y tipos de adjunto. Las pruebas de variables de entorno se ejecutan en `api`, donde se leen. |
| `shared/core` | AND/OR/NOT anidados, ubicación del error de negación, normalización Unicode, límites de caracteres, DST en Santiago, plan vacío y enrutamiento determinista de 240 pasos. |
| `api` | SMTP, borradores y DOCX por HTTP, Kanban versionado, recuperación, precedencia de secretos simulados, respuestas perdidas de S3 y PostgreSQL, rollback en PostgreSQL real, carga privada por nginx y S3 real. |
| `web` | Transacción de IndexedDB con cuota agotada y cambio de cuenta durante lectura, lógica del service worker generado y Chromium con montaje de React, teclado, foco, error localizado, vista compacta, navegación offline y actualización del worker. |
| `shared/i18n` | Preferencias inválidas, fallback a un locale válido, interpolación, pluralización, números regionales y traducción de errores de acceso. |

`npm run coverage` genera los informes V8 de los cinco workspaces. `npm run qa:coverage:evidence` exige los JSON de cada uno y escribe `reports/coverage-evidence.json` con archivos no ejercitados, líneas y alternativas de ramas pendientes. Los informes HTML quedan en el directorio `coverage` de cada workspace. Los pisos existentes se conservan y `shared/config` entra con los mismos pisos iniciales.

Se ejecutaron **141 pruebas nativas y de backup** y pasaron los chequeos de enlaces y del ejemplo de entorno. También se comprobaron directamente la configuración, los mensajes regionales, el layout y la recuperación de IndexedDB con datos de prueba. La lógica del service worker se ejercitó con una Cache Storage simulada. El servidor estático entregó por HTTP en `127.0.0.1:38657` el worker generado, el manifiesto y una página de prueba. El ejecutor carecía de Docker y `npm ci --offline` se detuvo por falta de `yaml@2.9.1` en caché. Chromium tampoco pudo abrir una sesión en este ejecutor. Quedan pendientes el typecheck, Vitest, la medición completa de cobertura, Docker y la comprobación del navegador real para este build.

## 18. Aceptación local y despliegue

| Comprobación | Estado de build.20 |
| --- | --- |
| Instalación vacía PostgreSQL y S3, dos APIs, SMTP Mailpit, carga privada, proxy y gateway | Incluida en `qa:docker`. Pendiente de ejecutar en Docker para este build. |
| `/shr/{id}`, arranque offline, vista móvil y actualización del service worker | Incluida en Chromium con el build de producción. Pendiente de ejecutar en Docker para este build. |
| Fallo de una réplica | QA comprueba que la otra sigue sirviendo. El ensayo de failover multihost sigue pendiente. |
| Respaldo, reclonado y restauración | Pasaron las pruebas nativas de guardas. Falta el ensayo completo en instancias desechables con PostgreSQL y S3. |
| HTTPS externo y proxy de despliegue | Pendiente de comprobar en la instalación de destino. |
| PWA en iPhone, iPad, Android, macOS, Windows y Linux | Pendiente en dispositivos. Incluye cambio de icono, notificaciones con PWA cerrada y escala en móvil de recursos limitados. |
| Integridad del ZIP | SHA-256 publicado junto con la entrega. |
| CTID 15171 | Pendiente de verificación posterior al despliegue. |

### Ejecución con dependencias ya disponibles

Desde `Action-Plan/App`, con Node, npm y Docker Engine con Compose v2. Para trabajar desconectado se necesitan previamente el caché de npm, las imágenes de Docker y el caché de las capas que instalan dependencias. El `.env` de la aplicación puede estar ausente. QA usa credenciales de prueba, un proyecto desechable, una red interna y puertos 38652 a 38654 para la web y las dos APIs. Los servicios usan sus puertos internos y Compose no publica puertos al host.

```sh
npm ci --offline --no-fund --no-audit --ignore-scripts &&
npm run typecheck &&
npm test &&
npm run coverage &&
npm run qa:coverage:evidence &&
npm run qa:docker &&
npm run qa:prove-build-gates &&
npm run build &&
npm run qa:smoke:final
```

Verifica el SHA-256 del ZIP antes de extraerlo.

```sh
sha256sum Action-Plan-v0.8.0-alpha.8-qa-build.20.zip
```
