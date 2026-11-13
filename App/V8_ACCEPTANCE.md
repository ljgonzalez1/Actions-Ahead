# Matriz de aceptación de Action Plan v8

Los 196 IDs corresponden a la línea AP2 de la especificación recibida. El [registro de verificación](V8_VERIFICATION.md) separa las comprobaciones directas de los casos automatizados pendientes.

**Motor comprobado** indica un caso ejecutado directamente con las dependencias disponibles. **En código** y **Caso preparado** indican cambios o pruebas del candidato que aún requieren la corrida completa. **Parcial** describe un alcance que sigue abierto. El identificador de la entrega se obtiene con el SHA-256 del ZIP.

## Arquitectura, contrato y límites

Referencias de la revisión. [Contrato de API](API.md), [Compose](compose.yml), [gateway](gateway/nginx.conf), [despliegue](deploy/README.md)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_GATEWAY_768` | Reducir las conexiones del gateway a 768 | **En código**. Configuración en 768. Pendiente nginx -t, nginx -T y prueba de conexiones a upstream. |
| `AP2_UID_DB` | Usar el uid como identidad de la base de datos | **Parcial**. Los UID del documento se validan al aplicar. Nodos y líneas viven dentro del documento PostgreSQL. Queda verificar las relaciones y la preservación de identidad en todos los recorridos. |
| `AP2_LIMITE_NODOS` | Admitir hasta 1.048.576 nodos totales | **Parcial**. Rechazo de 1.048.577 expansiones comprobado antes de asignarlas. Admisión real de 1.048.576 pendiente en una máquina de escala. |
| `AP2_LIMITE_YAML` | Admitir archivos YAML de hasta 64 MiB | **Caso preparado**. El ensayo de 64 MiB y un byte más requiere ejecutar el importador con sus dependencias. |
| `AP2_LIMITE_NGINX` | Permitir cargas de hasta 128 MiB en Nginx | **Caso preparado**. El smoke test envía un cuerpo de 128 MiB y otro mayor al gateway final. |
| `AP2_INSTANCIA_NUEVA` | Diseñar la versión para una instancia nueva y vacía | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_SCHEMA_VERSION` | Implementar el formato de plan 8 en v8 | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_POSTGRES` | Dejar PostgreSQL como única base compatible | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DB_ESCRITURAS` | Proteger las escrituras entre réplicas de la API | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_URL_SERVICIOS` | Configurar URLs independientes para los servicios | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_API_CONTRATO` | Definir una API independiente del frontend | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_API_GUIA` | Redactar la guía de conexión a la API | **Documentado**. Solicitudes externas, permisos, reintentos y mantenimiento en el contrato de API. |
| `AP2_REPLICAS` | Desplegar réplicas en contenedores independientes | **Caso preparado**. Dos API de ensayo y una topología Compose en dos hosts. Pendiente corrida y caída de un host real. |
| `AP2_ENTRADA_REDUNDANTE` | Mantener el acceso si falla un balanceador | **Parcial**. Guía y sondas de entrada. Pendiente ensayo en hosts distintos con la IP flotante de destino. |
| `AP2_ENV_GUIA` | Explicar las opciones y valores de configuración de .env | **Documentado**. Variables y plazos en README, example.env y la guía de despliegue. |
| `AP2_ENV_EJEMPLO` | Entregar un example.env prellenado y comentado | **Documentado**. Se incluyen example.env y template.env con valores ficticios. |
| `AP2_TIMEOUT_AUMENTAR` | Ampliar los tiempos de espera de v8 | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_COMPARTIR_RUTA` | Servir los tableros compartidos bajo /shr/ | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |

## Almacenamiento y respaldo

Referencias de la revisión. [Servicio S3](api/src/services/storage/s3.ts), [respaldo](api/src/services/backup/worker.ts), [ensayo](qa/check-backup.sh)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_S3_CONFIG` | Admitir AWS S3 y otros servidores compatibles | **Caso preparado**. El stack de ensayo usa S3 compatible. Falta verificar AWS, MinIO y el destino remoto elegido. |
| `AP2_S3_REFERENCIAS` | Registrar qué objetos S3 siguen en uso | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_S3_RECORTAR` | Depurar objetos S3 sin referencias desde el panel | **Caso preparado**. Simulación y comprobación final de referencias. Falta correr las carreras de carga y restauración en el stack. |
| `AP2_S3_RECUPERAR` | Mantener la app disponible ante fallos de S3 | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_BACKUP_SYNC` | Copiar cambios confirmados a PostgreSQL de respaldo | **Caso preparado**. Journal de commits, checkpoint y verificación del esquema con la tabla de caché de vistas previas. Falta la corrida entre clústeres. |
| `AP2_BACKUP_RESTAURAR` | Restaurar la base principal desde el respaldo | **Caso preparado**. Barrera, candidato, comprobación de S3, retorno y cambio de época. Se añadió el caso de un objeto ausente en el primario y presente en el punto recuperable. |
| `AP2_BACKUP_RECLONAR` | Vaciar y volver a clonar la base de respaldo | **Caso preparado**. Confirmación del destino y reclonado. Falta probar incompatibilidad, interrupción y reanudación. |
| `AP2_BACKUP_ALERTAS` | Mostrar incompatibilidades del respaldo al administrador | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_BACKUP_CORREO` | Avisar por correo si el respaldo queda atascado | **Caso preparado**. Código de intervalos de seis horas con SMTP verificado. Falta comprobar entrega y deduplicación entre procesos. |
| `AP2_BACKUP_TOGGLE` | Desactivar y reactivar el respaldo desde el panel | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_S3_CLAVES_USUARIO` | Guardar documentos y miniaturas por usuario en S3 | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |

## Agenda, estados y decisiones

Referencias de la revisión. [Motor](shared/core/src/engine/evaluate.ts), [agenda](shared/core/test/schedule-v8.test.ts)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_REC_MODELO` | Definir los eventos recurrentes | **Parcial**. Series finitas con zona y excepciones por ordinal. Expansión según rango y series de horizonte abierto quedan pendientes. |
| `AP2_REC_CUMPLIMIENTO` | Representar el cumplimiento de cada recurrencia | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_REC_NOTIFICAR` | Asociar avisos a las recurrencias | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_CANCELAR_NODO` | Cancelar un nodo por decisión del usuario | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_TIMERS_AUTO` | Cumplir los temporizadores automáticamente | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_FECHAS_HABILES` | Calcular fechas desde el cumplimiento de un requisito | **Motor comprobado**. Días laborables, feriados y zona con reloj controlado. |
| `AP2_TIMERS_FORZAR` | Permitir forzar o cancelar un temporizador | **Motor comprobado**. Adelanto, cancelación y pausa al reabrir. Persistencia y revisión concurrente requieren la prueba HTTP. |
| `AP2_BUCLE_RECURRENTE` | Permitir bucles recurrentes sobre el mismo nodo | **Motor comprobado**. Reintento explícito por el mismo UID. El historial SQL y su interfaz esperan la suite. |
| `AP2_BUCLE_SALIDA` | Permitir bucles sobre sí mismos con salida | **Motor comprobado**. Completar el paso es la salida manual del reintento. El grafo de requisitos conserva su aciclicidad. |
| `AP2_PRIORIDAD_EDITAR` | Editar las prioridades de líneas y nodos | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_PRIORIDAD_DESTACAR` | Destacar los eventos según su prioridad efectiva | **Motor comprobado**. 168, 48, 24 y 6 horas. Quedan comparaciones de resaltado entre vistas. |
| `AP2_MATH_CUENTAS` | Evaluar metas de n éxitos en m oportunidades | **Motor comprobado**. Caso cinco de siete con oportunidades distintas y umbral de cierre. |
| `AP2_MATH_CADUCIDAD` | Aplicar la caducidad de las metas recurrentes | **Motor comprobado**. La oportunidad que coincide con el cierre exacto se excluye del período. |
| `AP2_ANALIZAR_REQUISITOS` | Encontrar impedimentos en los requisitos del nodo | **Motor comprobado**. Ruta de diagnóstico hasta la causa upstream. Prueba visual de alternativas y foco pendiente. |
| `AP2_EXPLICAR_BLOQUEOS` | Explicar el bloqueo y guiar su resolución | **En código**. Causas, rutas y controladores accesibles desde el detalle. Pendiente recorrido de teclado y móvil. |
| `AP2_FORZAR_ESTADO` | Forzar cualquier estado con revisión de reglas | **Parcial**. Correcciones confirmadas en pasos verificables y temporizadores. Se preservan requisitos, checklist y exclusión. Falta ampliar la corrección de decisiones y las pruebas por tipo. |
| `AP2_PARCIAL_MODELO` | Definir requisitos que puedan cumplirse parcialmente | **Motor comprobado**. El motor usa decimales exactos y predicados AND y OR. Ensayo de edición y persistencia pendiente. |
| `AP2_DINERO_MODELO` | Registrar dinero requerido, disponible y pagado por requisito | **Motor comprobado**. Una reserva no abre un requisito de pago confirmado. Validación de la UI y concurrencia pendiente. |
| `AP2_HACIENDO_MODELO` | Incorporar el estado haciendo en el modelo y la persistencia | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DEC_DESCARTAR_MODELO` | Guardar alternativas descartadas sin cerrar la decisión | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DEC_DESCARTAR_UI` | Descartar alternativas una a una desde la decisión | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DEC_RUTAS_MODELO` | Configurar decisiones de una o varias rutas | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DEC_RUTAS_UI` | Elegir una o varias rutas sin repetir decisiones Sí y No | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_BLOQUEO_MODELO` | Definir eventos de bloqueo y grupos XOR | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_BLOQUEO_EVAL` | Evaluar y liberar bloqueos automáticamente | **Motor comprobado**. Extremos exactos, exclusión y cancelación comprobados en el evaluador. |
| `AP2_BLOQUEO_UI` | Configurar y explicar las compuertas automáticas | **En código**. Controladores y fecha de liberación en el detalle. Revisar indicaciones de cada vista y lector. |

## Uso offline y sincronización entre dispositivos

Referencias de la revisión. [Cola](web/src/app/offlineProgress.ts), [regresiones](web/test/recovery-regressions.test.ts), [navegador](qa/browser.mjs)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_OFFLINE_ABRIR` | Abrir la PWA con los últimos datos disponibles | **Caso preparado**. Arranque en Chromium de escritorio y móvil emulado. Falta ejecutar la prueba y reabrir instalaciones físicas. |
| `AP2_OFFLINE_COLA` | Guardar los cambios pendientes sin conexión | **En código**. FIFO de progreso y operaciones estructurales compatibles. La vista previa y sus comprobaciones se realizan antes de aplicar. |
| `AP2_OFFLINE_SINCRONIZAR` | Aplicar los cambios pendientes en su orden | **Caso preparado**. Bordes de seis horas comprobados directamente. El replay con servicio e IndexedDB requiere la suite. |
| `AP2_OFFLINE_CONFLICTO` | Resolver el primer conflicto antes de continuar | **En código**. Muestra base, cambio local y versión actual. Permite copiar y descartar entradas conservando las posteriores. Revisar las rutas de resolución con cada editor. |
| `AP2_CARGA_RENDER` | Renderizar el sitio bajo la capa de carga | **Caso preparado**. Lectura local en paralelo con la sesión. Falta ensayo visual con red lenta en navegadores e instalaciones reales. |
| `AP2_DISPOSITIVO_UUID` | Asignar un UUID estable a cada dispositivo registrado | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DISPOSITIVO_AUTH` | Vincular el UUID del dispositivo con la autenticación | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_VISTA_DISPOSITIVO` | Guardar la visualización de forma independiente por dispositivo | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_TABLERO_MOVIL_MEMORIA` | Recordar la pestaña del tablero al volver desde el celular | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_SYNC_CONTENIDO` | Reflejar las ediciones del plan en todos los dispositivos | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DISPOSITIVOS_QA` | Comprobar la navegación separada y las ediciones sincronizadas | **Caso preparado**. Las pruebas cubren partes de sesión y vista. Falta aceptación con dos instalaciones físicas. |
| `AP2_OFFLINE_CONEXION` | Detectar el acceso real al servidor al arrancar | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |

## Calendario y fechas en el editor

Referencias de la revisión. [Calendario](web/src/views/agenda/AgendaView.tsx), [ensayo](qa/browser.mjs)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_REC_CALENDARIO` | Mostrar las recurrencias en el calendario | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_CALENDARIO_NODO` | Abrir el nodo desde un evento del calendario | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_CALENDARIO_REAL` | Filtrar el calendario a confirmados por hacer | **En código**. Proyección de rutas confirmadas y pendientes sin fecha. Aceptación de combinaciones de filtros pendiente. |
| `AP2_CALENDARIO_CONVERGENCIA` | Resumir bifurcaciones que vuelven a unirse | **Motor comprobado**. Caso simple con tres alternativas y destino común. Pendientes comparaciones con decisiones múltiples y filtros. |
| `AP2_FECHAS_HABILES_EDITOR` | Configurar el requisito y el plazo en días hábiles | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |

## Word para asistentes e importación

Referencias de la revisión. [Generador](api/src/docs/assistant.ts), [importación](api/test/upload.test.ts), [Word](api/test/docs.test.ts)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_UID_OCUPADOS` | Sustituir la lista de uids libres del documento | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_UID_GENERAR` | Explicar cómo generar cada uid nuevo | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DOC_SCHEMA` | Documentar el schema exacto de esta versión | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DOC_IDIOMAS` | Separar el idioma del prompt y del contenido | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DOC_EJEMPLOS` | Añadir varios ejemplos válidos al documento | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DOC_DEDUCIR_PASOS` | Indicar al LLM que deduzca los pasos necesarios | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DOCX_SEPARAR` | Aislar instrucciones y datos en el DOCX | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DOCX_VALIDAR_CAMBIOS` | Validar el alcance antes de aplicar el YAML | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DOC_WORD_DETALLE` | Detallar las instrucciones Word para el LLM | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DOCX_INYECCION_QA` | Probar inyecciones de instrucciones en el DOCX | **Caso preparado**. Se añadieron casos de texto hostil y límites de Part C. Falta ejecutar la suite de API. |
| `AP2_DOC_WORD_VALIDAR` | Validar el Word y sus ejemplos contra el schema real | **Parcial**. Se conservan los ejemplos técnicos de los tres locales soportados. Falta la suite de DOCX transmitido por HTTP. |
| `AP2_ACTUALIZAR_SIN_BORRAR` | Distinguir una modificación de una eliminación explícita | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_YAML_TXT` | Aceptar archivos yaml.txt y recortar solamente txt | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_SUBIDA_SALIR` | Confirmar el cierre de creación o actualización sin enviar | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_CAMBIOS_EXTENDER` | Expandir la previsualización para ver todos los cambios | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DOC_GUARDAR_YAML` | Explicar cómo guardar el texto del LLM en tasks.yaml | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_IMPORTACION_QA` | Comprobar extensiones, cierre y vista completa de cambios | **Caso preparado**. Extensiones, partes y confirmación cubiertas por casos de contrato y navegador. Falta ejecutarlos con el stack. |
| `AP2_DOC_BORRADORES` | Guardar borradores del documento para un asistente | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DOC_SUGERENCIAS` | Mostrar sugerencias al redactar un plan o cambio | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_YAML_PARTES_FORMATO` | Definir el encabezado y pie de cada parte YAML | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_YAML_PARTES_IMPORTAR` | Unir y validar automáticamente las partes YAML | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_YAML_ERROR_MODAL` | Mantener abierto el modal al localizar un error YAML | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |

## Interfaz, herramientas y rendimiento

Referencias de la revisión. [Grafo](web/src/views/diagram/Diagram.tsx), [edición](web/src/views/editor/StepEditor.tsx), [navegador](qa/browser.mjs)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_MENU_NODO` | Abrir las acciones del nodo con click derecho | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_INSERTAR_NODO` | Insertar un nodo entre dos nodos existentes | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_MENU_LINEA` | Ofrecer acciones sobre el espacio de una línea | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_MENU_FONDO` | Ofrecer acciones en el fondo del diagrama | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_MENU_ACCESIBLE` | Hacer accesibles las herramientas contextuales | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_HERRAMIENTAS` | Añadir herramientas prácticas de edición | **Parcial**. Copiar referencia, navegación de dependencias y deshacer transiciones compatibles. Falta deshacer y rehacer cambios estructurales con revisión entre dispositivos. |
| `AP2_ORDEN_CRITERIO` | Ordenar las líneas según un criterio | **Motor comprobado**. El diagrama aplica orden del plan, prioridad, nombre o posición manual. Falta verificar controles y persistencia en navegador. |
| `AP2_ORDEN_FLECHAS` | Mover líneas con flechas de izquierda y derecha | **Motor comprobado**. Movimiento por la línea visible contigua con conservación de las posiciones ocultas. Falta recorrer los menús. |
| `AP2_APARIENCIA_ICONOS` | Mostrar computador, sol y luna para apariencia | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_IDIOMAS_TRES` | Conservar solo portugués, español e inglés | **En código**. El selector ofrece es-CL, en-GB y pt-BR con las banderas de España, Inglaterra y Brasil. en-GB es la reserva. Se retiraron los demás catálogos de cliente y servidor. |
| `AP2_SLIDER_VISTA` | Mostrar rangos y límites de fechas y horas con sliders | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_SLIDER_EDITAR` | Editar rangos y límites arrastrando los sliders | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_SLIDER_SINCRONIZAR` | Sincronizar sliders y campos de fecha y hora en ambos sentidos | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_DINERO_CONTROLES` | Editar dinero y avance parcial con sliders y campos numéricos | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_HACIENDO_UI` | Mostrar y permitir cambiar al estado haciendo en las vistas | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_KANBAN_VISTA` | Añadir un tablero Kanban todo, doing y done sin límite de elementos | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_KANBAN_ARRASTRE` | Cambiar estado arrastrando tarjetas del Kanban | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_NUEVOS_CONTROLES_QA` | Comprobar sliders, requisitos parciales, dinero y Kanban | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_SUBOBJ_MODELO` | Modelar subobjetivos y grupos dentro de grupos | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_EDITOR_BASE` | Compartir capacidades y validación entre los dos editores | **Parcial**. Alta y edición pueden usar el mismo formulario completo y sus validaciones. Falta conservar todo el borrador al volver del formulario al asistente compacto. |
| `AP2_EDITOR_SIMPLE` | Ofrecer edición simple y guiada por defecto | **En código**. Modo guiado predeterminado y formulario completo accesible desde alta. Falta demostrar equivalencia en guardados y errores recuperados. |
| `AP2_EDITOR_AVANZADO` | Ofrecer edición avanzada clara y más directa | **En código**. Acceso a secciones del mismo borrador. Pruebas de equivalencia de todos los campos pendientes. |
| `AP2_EDITOR_AJUSTE` | Elegir configuraciones avanzadas con un checkbox | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_NAVEGAR_AL_CREAR` | Llevar al usuario al nodo recién creado | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_SUBOBJ_EDITOR` | Crear y editar subcajas desde ambos modos | **En código**. El alta y la edición disponen de los campos de grupos en el formulario compartido. Falta verificar el traslado de subcajas con conexiones externas. |
| `AP2_SUBOBJ_VISTA` | Mostrar y navegar las cajas y sus subobjetivos | **Parcial**. Detalle y diagrama permiten navegar, plegar y revelar ancestros. Falta la representación completa de subcajas anidadas en las vistas. |
| `AP2_SUBOBJ_QA` | Comprobar grupos y subobjetivos anidados | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_EDITOR_QA` | Comprobar que el modo simple y el avanzado logran lo mismo | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_ESCALA_MEDIR_NODOS` | Medir el costo de cargar muchos nodos | **Parcial**. Pruebas locales de 5.001 pasos independientes y 5.501 referencias de fecha en cadena. Pendiente medición de parser, vista utilizable y render frente a v7. |
| `AP2_ESCALA_DATOS` | Procesar un YAML con más de 5000 nodos de forma escalable | **Parcial**. Normalización, compilación y descarte antes de expansión excesiva. Falta medir edición puntual y memoria del máximo combinado. |
| `AP2_ESCALA_CARGA_LOTES` | Evaluar la carga progresiva de los nodos | **Parcial**. Carga diferida de vistas y descarte del dibujo fuera del área visible. Falta carga progresiva de datos con prioridad por pestaña. |
| `AP2_ESCALA_RENDER` | Mantener fluida la visualización de más de 5000 nodos | **Parcial**. Descarte del grafo fuera del viewport. Falta medir virtualización, cuadros y latencia de todas las vistas en móvil. |
| `AP2_TIPOGRAFIA_ZOOM` | Mejorar la nitidez del texto al alejar el zoom | **En código**. Ajustes de tipografía del SVG. Pendiente comparación 1× y 2× en ambos temas. |
| `AP2_ESCALA_QA` | Medir rendimiento con más de 5000 nodos y eventos visibles | **Parcial**. Fixture y límites de datos preparados. Falta comparación de render v7, pruebas físicas y el grafo denso de aceptación. |
| `AP2_RENDER_FASES` | Dibujar el diagrama grande en etapas | **En código**. Estructura, conexiones, títulos, texto y miniaturas se incorporan por etapa. Falta medir latencia y foco en navegadores y dispositivos. |
| `AP2_GRAFO_VECINOS` | Navegar entre requisitos y sucesores directos | **Motor comprobado**. Se prueban conexiones en el índice y la exclusión de la línea privada. Falta navegación y zoom en el navegador. |
| `AP2_BUSCADOR_INDICE` | Indexar nodos y los nombres de sus adjuntos | **Motor comprobado**. Se prueban campos, filtros y adjuntos ajenos al plan. |
| `AP2_BUSCADOR_UI` | Buscar y abrir nodos desde un buscador | **En código**. Resultados por coincidencia y pestaña, con revalidación del adjunto al abrir. Falta probar cambios concurrentes y teclado en el navegador. |
| `AP2_PORTADA` | Ampliar la portada y mantener visible el acceso | **Caso preparado**. La compuerta genera tres capturas del plan de demostración en Chromium. Pendiente validar imágenes y accesos fijos desde el build. |
| `AP2_TABS_INICIO` | Mostrar el menú de pestañas al iniciar sesión | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_UI_IDIOMAS` | Ajustar los textos a su espacio desde cada idioma | **Caso preparado**. Mensajes del nuevo flujo en los idiomas conservados. Falta la revisión visual de espacio, ajuste y escalado. |
| `AP2_UI_PANTALLAS` | Adaptar la interfaz a pantallas y áreas seguras | **Plataforma pendiente**. La suite emula un móvil. Faltan teclado, orientación, áreas seguras y pruebas físicas. |
| `AP2_MENU_PULSACION` | Crear nodos con una pulsación prolongada | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_ERRORES_RECUPERABLES` | Manejar errores y ofrecer una salida clara | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |

## Atajos de teclado

Referencias de la revisión. [Atajos](web/src/views/shell/Hotkeys.tsx), [navegador](qa/browser.mjs)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_ATAJOS_DEFINIR` | Definir atajos de teclado para las acciones habituales | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_ATAJOS_IMPLEMENTAR` | Implementar los atajos en las vistas correspondientes | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_ATAJOS_CTRL` | Mostrar los atajos al mantener Ctrl sin otra actividad | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_ATAJOS_DECISIONES_QA` | Comprobar atajos y decisiones con descartes y varias rutas | **Caso preparado**. Fila superior, numpad, Ctrl sostenido, Meta-S y modo móvil incluidos en el ensayo. Falta la matriz de atajos capturados por el sistema. |

## PWA, iconos y notificaciones

Referencias de la revisión. [Matriz de plataforma](web/PWA.md), [avisos](api/test/notifications.test.ts), [worker](web/vite/pwa-plugin.ts)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_PUSH_INVESTIGAR` | Investigar avisos con la PWA cerrada | **Documentado**. Capacidades y recorridos por plataforma en la guía PWA. Los resultados físicos siguen abiertos. |
| `AP2_PUSH_SUSCRIPCION` | Gestionar el permiso y la suscripción de avisos | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_PUSH_ENVIAR` | Enviar los avisos sin mantener abierta la vista | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_PUSH_COMPROBAR` | Comprobar avisos en los dispositivos previstos | **Plataforma pendiente**. Recepción física con la app cerrada y los permisos revocados. |
| `AP2_PWA_MANIFEST` | Preparar la app para instalarse como PWA | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_PWA_PROMPT` | Abrir el diálogo nativo al pulsar Instalar | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_PWA_GUIA_NAVEGADORES` | Guiar la instalación manual según navegador | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_PWA_GUIA_APPLE` | Ilustrar la instalación manual en iPhone iPad y Mac | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_PWA_ICONOS_RECURSOS` | Preparar los iconos claro y oscuro de la PWA | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_PWA_ICONO_IPHONE` | Adaptar el icono de Inicio al tema del iPhone | **Plataforma pendiente**. SVG candidato y respaldo fijo. Falta alternar claro y oscuro en la misma instalación real. |
| `AP2_PWA_ICONOS_OTROS` | Adaptar el icono instalado en otros sistemas | **Plataforma pendiente**. Máscara y contraste previstos. Falta ensayar tintado, launcher y tema con instalaciones reales. |
| `AP2_PWA_QA` | Comprobar instalación e iconos de PWA | **Plataforma pendiente**. Diálogo nativo, instalación manual y aspecto del icono en el lanzador. |

## Administración, perfil, correo y mantenimiento

Referencias de la revisión. [Correo](api/test/mail.test.ts), [avatar](api/test/avatar.test.ts), [cuentas](api/test/accounts.test.ts)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_AVATAR_SUBIR` | Permitir subir una foto de avatar | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_AVATAR_ALTA` | Ofrecer avatar al solicitar una cuenta | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_AVATAR_AJUSTES` | Cambiar el avatar desde configuraciones | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_CODIGO_MUERTO` | Eliminar el código muerto comprobado | **Parcial**. Se retiraron ramas de otros motores de base de datos. La limpieza general espera la verificación completa. |
| `AP2_NOMBRES_CLAROS` | Usar nombres autodescriptivos en el código | **Parcial**. Se aplicó a los módulos nuevos y modificados. No se certificó una revisión completa de nombres. |
| `AP2_FUNCIONES_VERBOS` | Nombrar las funciones con un verbo | **Parcial**. Nombres de operaciones nuevos alineados con su dominio. Falta una revisión transversal. |
| `AP2_CORREO_PANEL` | Configurar el servidor SMTP desde administración | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_CORREO_VERIFICAR` | Guardar y probar la configuración de correo | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_CORREO_CUENTAS` | Enviar avisos de solicitud y aprobación de cuenta | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_CORREO_MENSAJES` | Enviar mensajes personalizados desde administración | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_AVATAR_REEMPLAZAR` | Sustituir el archivo de avatar al guardar otro | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_ADMIN_PERFIL` | Editar el perfil propio desde administración | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_ADMIN_SIN_TUTORIAL` | Omitir todos los tutoriales para el administrador | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |
| `AP2_RECUPERAR_CONTRASENA` | Permitir recuperar la contraseña por correo | **En código**. Validar el requisito y sus bordes mediante el punto de entrada normal con los servicios y perfiles indicados. |

## Suite de pruebas y aprobación

Referencias de la revisión. [Comandos](qa/README.md), [workflow](.github/workflows/v8.yml), [resultados](V8_VERIFICATION.md)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_BLOQUEO_QA` | Probar eventos bloqueantes y exclusión XOR | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_QA_COBERTURA` | Ampliar las pruebas y medir su cobertura | **Parcial**. 72 archivos Vitest y 385 casos ejecutados con el runner disponible. Se midió código compartido cargado. Pendiente la cobertura Vitest de los cinco workspaces. |
| `AP2_TEST_ENTORNO` | Preparar un entorno reproducible de pruebas v8 | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_TEST_UNIDAD` | Automatizar las pruebas unitarias de las reglas | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_TEST_INTEGRACION` | Probar API, persistencia e intercambio de archivos | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_TEST_E2E` | Probar recorridos de v8 desde navegador y PWA | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_TEST_CI` | Establecer la aprobación de pruebas antes de desplegar | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_QA_AGENDA_GRAFO` | Probar las mejoras de agenda y edición del grafo | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_QA_SERVICIOS` | Probar la interacción entre API y servicios | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_QA_INTERFAZ` | Probar la interfaz y sus flujos combinados | **Caso preparado**. Correr la prueba pertinente y adjuntar resultado, fixture y plataforma de la revisión candidata. Las áreas sin escenario automatizado siguen en aceptación manual. |
| `AP2_VERIFICAR` | Comprobar todas las mejoras de esta iteración | **Ejecución bloqueada**. La aprobación depende de la suite, el candidato desplegado en ensayo y la aceptación en dispositivos. |

## Preparación y despliegue

Referencias de la revisión. [Puesta en marcha y retorno](deploy/README.md), [resultado](V8_VERIFICATION.md)

| ID | Requisito | Resultado y siguiente comprobación |
| --- | --- | --- |
| `AP2_ITER_REDACTAR` | Redactar el prompt de Plan de acción v8 | **Recibido**. La instrucción de v8 contiene el alcance por ID y los escenarios de aceptación. |
| `AP2_ITER_CHEQUEAR` | Chequear la solicitud de cambios | **Parcial**. Se cruzaron los 196 IDs con el candidato. Queda reunir la evidencia de las suites y el entorno de destino. |
| `AP2_ITER_ENVIAR` | Enviar la solicitud y el proyecto | **Paquete**. El ZIP reúne el código, la configuración ficticia y los comandos reproducibles. |
| `AP2_ITER_CREAR` | Crear el LXC nuevo de v8 con CTID 15171 | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_ITER_IP` | Configurar la red del LXC 15171 | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_ITER_RECURSOS` | Asignar almacenamiento, RAM y CPU al LXC 15171 | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_ITER_COPIAR` | Copiar el proyecto de v8 al LXC 15171 | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_ITER_DESCOMPRIMIR` | Descomprimir el proyecto en el nuevo LXC | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_ITER_COMPILAR` | Compilar la nueva versión de la app | **Ejecución bloqueada**. Construir la revisión con las etapas de pruebas y guardar los digests antes de transferir imágenes. |
| `AP2_ITER_POSTGRES` | Preparar una base PostgreSQL nueva para v8 | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_ITER_S3` | Preparar un almacenamiento S3 nuevo para v8 | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_ITER_LEVANTAR` | Levantar Plan de acción v8 | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_ITER_PROXY` | Configurar el reverse proxy de v8 | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_ITER_AUTOARRANQUE` | Activar el arranque de v8 y desactivar el anterior | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_ITER_DNS` | Eliminar el subdominio de compartidos en Cloudflare | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_ITER_SSL` | Retirar el certificado de shr.plan.ljg.cl | **Operación pendiente**. Ejecutar y registrar sobre el CTID y los servicios de destino después de aprobar la revisión. |
| `AP2_FIN` | Completar Plan de acción v8 | **Pendiente**. Falta aprobar y poner en servicio la versión en CTID 15171. El retiro de la ruta anterior viene después de validar la nueva. |
