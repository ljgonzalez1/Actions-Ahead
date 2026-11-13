# Traceability matrix · Action Plan (REQ_*)

Generated from the 196 steps of the specification and the area reports in `docs/design/reports/`.
Status: **Done** (implemented and covered by automated tests), **Partial** (implemented in part, or
parts that need a real browser, device or service are not verified), **Not done**, **Deployment**
(phase after the delivery: never marked as done, owner rule 12), **Owner** (steps of the owner).

| ID | Step | Area | Status | Notes from the reports |
| --- | --- | --- | --- | --- |
| `REQ_GATEWAY_768` | Reducir las conexiones del gateway a 768 | infra | Done | infra: Done, verified |
| `REQ_UID_DB` | Usar el uid como identidad de la base de datos | core+server | Done | core: Done; server: Done |
| `REQ_LIMIT_NODES` | Admitir hasta 1.048.576 nodos totales | core | Done | core: Done |
| `REQ_LIMIT_YAML` | Admitir archivos YAML de hasta 64 MiB | core+server | Done | core: Done (core); server: Done |
| `REQ_LIMIT_NGINX` | Permitir cargas de hasta 128 MiB en Nginx | infra | Done | infra: Done, verified; server: Done |
| `REQ_INSTANCE_NEW` | Diseñar la versión para una instancia nueva y vacía | core+server | Done | server: Done |
| `REQ_SCHEMA_VERSION` | Implementar el formato de plan en this version | core | Done | core: Done |
| `REQ_POSTGRES` | Dejar PostgreSQL como única base compatible | infra | Done | infra: Done |
| `REQ_DB_WRITES` | Proteger las escrituras entre réplicas de la API | core+server | Done | server: Done |
| `REQ_URL_SERVICES` | Configurar URLs independientes para los servicios | infra | Partial | infra: Done (multi-origin browser flow not verified in a real browser) |
| `REQ_API_CONTRACT` | Definir una API independiente del frontend | core+server | Done | server: Done |
| `REQ_API_GUIDE` | Redactar la guía de conexión a la API | core+server | Done | server: Done (curl lines not executed) |
| `REQ_REPLICAS` | Desplegar réplicas en contenedores independientes | infra | Partial | infra: Done; single host verified, multi-host **not verified** |
| `REQ_INPUT_REDUNDANT` | Mantener el acceso si falla un balanceador | infra | Partial | infra: Partial (design and docs; failover **not verified**) |
| `REQ_ENV_GUIDE` | Explicar las opciones y valores de configuración de .env | infra | Done | infra: Done |
| `REQ_ENV_EXAMPLE` | Entregar un example.env prellenado y comentado | infra | Done | infra: Done |
| `REQ_TIMEOUT_INCREASE` | Ampliar los tiempos de espera de this version | infra | Done | infra: Done, verified |
| `REQ_SHARE_PATH` | Servir los tableros compartidos bajo /shr/ | infra | Done | infra: Done, verified |
| `REQ_S3_CONFIG` | Admitir AWS S3 y otros servidores compatibles | services | Partial | services: Done (not verified against real providers) |
| `REQ_S3_REFERENCES` | Registrar qué objetos S3 siguen en uso | services | Done | services: Done |
| `REQ_S3_TRIM` | Depurar objetos S3 sin referencias desde el panel | services | Done | backup: Done (provider only); services: Done |
| `REQ_S3_RECOVER` | Mantener la app disponible ante fallos de S3 | services | Done | services: Done |
| `REQ_BACKUP_SYNC` | Copiar cambios confirmados a PostgreSQL de respaldo | backup | Done | backup: Done |
| `REQ_BACKUP_RESTORE` | Restaurar la base principal desde el respaldo | backup | Done | backup: Done |
| `REQ_BACKUP_RECLONE` | Vaciar y volver a clonar la base de respaldo | backup | Changed in this version | backup: the copy is rebuilt only by turning the backup off and on again (`REQ_BACKUP_TOGGLE`); there is no separate «clone again» action |
| `REQ_BACKUP_ALERTS` | Mostrar incompatibilidades del respaldo al administrador | backup | Done | backup: Done |
| `REQ_BACKUP_MAIL` | Avisar por correo si el respaldo queda atascado | backup | Partial | backup: Done (real e-mail not verified) |
| `REQ_BACKUP_TOGGLE` | Desactivar y reactivar el respaldo desde el panel | backup | Done | backup: Done |
| `REQ_S3_KEYS_USER` | Guardar documentos y miniaturas por usuario en S3 | services | Done | services: Done |
| `REQ_RECURRENCE_MODEL` | Definir los eventos recurrentes | core | Done | core: Done |
| `REQ_RECURRENCE_COMPLETION` | Representar el cumplimiento de cada recurrencia | core | Done | core: Done (core); server: Done |
| `REQ_RECURRENCE_NOTIFY` | Asociar avisos a las recurrencias | core+server | Partial | server: Done (real push services not verified) |
| `REQ_CANCEL_NODE` | Cancelar un nodo por decisión del usuario | core | Done | core: Done; editor: Done (UI) |
| `REQ_TIMERS_AUTO` | Cumplir los temporizadores automáticamente | core+server | Done | core: Done (core); server: Done |
| `REQ_DATES_BUSINESS_DAYS` | Calcular fechas desde el cumplimiento de un requisito | core | Done | core: Done |
| `REQ_TIMERS_FORCE` | Permitir forzar o cancelar un temporizador | core+server | Done | core: Done (core); editor: Done (UI, on the server's routes); server: Done |
| `REQ_LOOP_RECURRING` | Permitir bucles recurrentes sobre el mismo nodo | core | Done | core: Done |
| `REQ_LOOP_EXIT` | Permitir bucles sobre sí mismos con salida | core | Done | core: Done |
| `REQ_PRIORITY_EDIT` | Editar las prioridades de líneas y nodos | core+editor | Done | core: Done; editor: Done (UI) |
| `REQ_PRIORITY_HIGHLIGHT` | Destacar los eventos según su prioridad efectiva | core | Done | core: Done; views: Done |
| `REQ_MATH_ACCOUNTS` | Evaluar metas de n éxitos en m oportunidades | core | Done | core: Done |
| `REQ_MATH_EXPIRY` | Aplicar la caducidad de las metas recurrentes | core | Done | core: Done (core); server: Done |
| `REQ_ANALYZE_REQUIREMENTS` | Encontrar impedimentos en los requisitos del nodo | core | Done | core: Done |
| `REQ_EXPLAIN_BLOCKERS` | Explicar el bloqueo y guiar su resolución | core+editor | Done | core: Done; editor: Done (UI) |
| `REQ_FORCE_STATE` | Forzar cualquier estado con revisión de reglas | core+server | Done | core: Done (core); editor: Done (UI, on the server's routes); server: Done |
| `REQ_PARTIAL_MODEL` | Definir requisitos que puedan cumplirse parcialmente | core | Done | core: Done |
| `REQ_MONEY_MODEL` | Registrar dinero requerido, disponible y pagado por requisito | core | Done | core: Done (core) |
| `REQ_DOING_MODEL` | Incorporar el estado haciendo en el modelo y la persistencia | core | Done | core: Done (core) |
| `REQ_DECISION_DISCARD_MODEL` | Guardar alternativas descartadas sin cerrar la decisión | core | Done | core: Done |
| `REQ_DECISION_DISCARD_UI` | Descartar alternativas una a una desde la decisión | core+editor | Done | editor: Done |
| `REQ_DECISION_ROUTES_MODEL` | Configurar decisiones de una o varias rutas | core | Done | core: Done |
| `REQ_DECISION_ROUTES_UI` | Elegir una o varias rutas sin repetir decisiones Sí y No | core+editor | Done | editor: Done |
| `REQ_BLOCKING_MODEL` | Definir eventos de bloqueo y grupos XOR | core | Done | core: Done |
| `REQ_BLOCKING_EVAL` | Evaluar y liberar bloqueos automáticamente | core+server | Done | core: Done (core); server: Done |
| `REQ_BLOCKING_UI` | Configurar y explicar las compuertas automáticas | core+editor | Done | editor: Done; views: Done |
| `REQ_OFFLINE_OPEN` | Abrir la PWA con los últimos datos disponibles | offline | Partial | infra: **failed** (expected on this branch: the app says «The plan needs a connection to open»; p; offline: Done (browser not verified) |
| `REQ_OFFLINE_QUEUE` | Guardar los cambios pendientes sin conexión | offline | Done | offline: Done |
| `REQ_OFFLINE_SYNC` | Aplicar los cambios pendientes en su orden | offline | Done | offline: Done |
| `REQ_OFFLINE_CONFLICT` | Resolver el primer conflicto antes de continuar | offline | Done | offline: Done |
| `REQ_LOAD_RENDER` | Renderizar el sitio bajo la capa de carga | offline | Done | offline: Done (timings not measured) |
| `REQ_DEVICE_UUID` | Asignar un UUID estable a cada dispositivo registrado | offline | Done | offline: Done |
| `REQ_DEVICE_AUTH` | Vincular el UUID del dispositivo con la autenticación | offline | Done | offline: Done |
| `REQ_VIEW_DEVICE` | Guardar la visualización de forma independiente por dispositivo | offline | Partial | offline: Partial |
| `REQ_BOARD_MOBILE_MEMORY` | Recordar la pestaña del tablero al volver desde el celular | offline | Partial | offline: Partial; views: Done |
| `REQ_SYNC_CONTENT` | Reflejar las ediciones del plan en todos los dispositivos | core+server | Done | offline: Done; server: Done |
| `REQ_DEVICES_QA` | Comprobar la navegación separada y las ediciones sincronizadas | offline | Partial | offline: Partial |
| `REQ_OFFLINE_CONNECTION` | Detectar el acceso real al servidor al arrancar | offline | Done | offline: Done |
| `REQ_RECURRENCE_CALENDAR` | Mostrar las recurrencias en el calendario | core+views | Done | core: Done; views: Done |
| `REQ_CALENDAR_NODE` | Abrir el nodo desde un evento del calendario | core+views | Done | views: Done (see limitation) |
| `REQ_CALENDAR_REAL` | Filtrar el calendario a confirmados por hacer | core+views | Done | core: Done; views: Done |
| `REQ_CALENDAR_CONVERGENCE` | Resumir bifurcaciones que vuelven a unirse | core+views | Done | core: Done; views: Done |
| `REQ_DATES_BUSINESS_DAYS_EDITOR` | Configurar el requisito y el plazo en días hábiles | core+editor | Done | editor: Done |
| `REQ_UID_TAKEN` | Sustituir la lista de uids libres del documento | docx | Done | docx: Done |
| `REQ_UID_GENERATE` | Explicar cómo generar cada uid nuevo | docx | Done | docx: Done |
| `REQ_DOC_SCHEMA` | Documentar el schema exacto de esta versión | docx | Done | core: Done; docx: Done |
| `REQ_DOC_LANGUAGES` | Separar el idioma del prompt y del contenido | docx | Done | docx: Done |
| `REQ_DOC_EXAMPLES` | Añadir varios ejemplos válidos al documento | docx | Done | docx: Done |
| `REQ_DOC_INFER_STEPS` | Indicar al LLM que deduzca los pasos necesarios | docx | Done | docx: Done |
| `REQ_DOCX_SPLIT` | Aislar instrucciones y datos en el DOCX | docx | Done | docx: Done |
| `REQ_DOCX_VALIDATE_CHANGES` | Validar el alcance antes de aplicar el YAML | core+server | Partial | flows: Done; server: Partial |
| `REQ_DOC_WORD_DETAIL` | Detallar las instrucciones Word para el LLM | docx | Done | docx: Done |
| `REQ_DOCX_INJECTION_QA` | Probar inyecciones de instrucciones en el DOCX | docx | Done | docx: Done (document side + current API) |
| `REQ_DOC_WORD_VALIDATE` | Validar el Word y sus ejemplos contra el schema real | docx | Done | docx: Done |
| `REQ_UPDATE_NO_DELETE` | Distinguir una modificación de una eliminación explícita | core | Done | core: Done (core); flows: Done; server: Done |
| `REQ_YAML_TXT` | Aceptar archivos yaml.txt y recortar solamente txt | core | Done | core: Done; flows: Done; server: Done |
| `REQ_UPLOAD_LEAVE` | Confirmar el cierre de creación o actualización sin enviar | flows | Done | flows: Done |
| `REQ_CHANGES_EXTEND` | Expandir la previsualización para ver todos los cambios | flows | Done | flows: Done |
| `REQ_DOC_SAVE_YAML` | Explicar cómo guardar el texto del LLM en tasks.yaml | flows | Done | docx: Done; flows: Done (UI) |
| `REQ_IMPORT_QA` | Comprobar extensiones, cierre y vista completa de cambios | core+server | Done | flows: Done; server: Done (two edges reduced) |
| `REQ_DOC_DRAFTS` | Guardar borradores del documento para un asistente | flows | Done | flows: Done; server: Done |
| `REQ_DOC_SUGGESTIONS` | Mostrar sugerencias al redactar un plan o cambio | flows | Done | docx: Done (data + picker); flows: Done |
| `REQ_YAML_PARTS_FORMAT` | Definir el encabezado y pie de cada parte YAML | core | Done | core: Done |
| `REQ_YAML_PARTS_IMPORT` | Unir y validar automáticamente las partes YAML | core+server | Done | core: Done; server: Done |
| `REQ_YAML_ERROR_MODAL` | Mantener abierto el modal al localizar un error YAML | flows | Done | flows: Done |
| `REQ_MENU_NODE` | Abrir las acciones del nodo con click derecho | diagram | Done | diagram: Done |
| `REQ_INSERT_NODE` | Insertar un nodo entre dos nodos existentes | diagram | Done | diagram: Done |
| `REQ_MENU_LINE` | Ofrecer acciones sobre el espacio de una línea | diagram | Done | diagram: Done |
| `REQ_MENU_BACKGROUND` | Ofrecer acciones en el fondo del diagrama | diagram | Done | diagram: Done |
| `REQ_MENU_ACCESSIBLE` | Hacer accesibles las herramientas contextuales | diagram | Done | diagram: Done |
| `REQ_TOOLS` | Añadir herramientas prácticas de edición | diagram | Done | diagram: Done |
| `REQ_ORDER_CRITERIA` | Ordenar las líneas según un criterio | diagram | Done | diagram: Done |
| `REQ_ORDER_ARROWS` | Mover líneas con flechas de izquierda y derecha | diagram | Done | diagram: Done |
| `REQ_APPEARANCE_ICONS` | Mostrar computador, sol y luna para apariencia | flows | Done | flows: Done |
| `REQ_LANGUAGES_THREE` | Conservar solo portugués, español e inglés | flows | Done | flows: Done (checked); i18n: Done for the content |
| `REQ_SLIDER_VIEW` | Mostrar rangos y límites de fechas y horas con sliders | core+editor | Partial | editor: Done (models + UI) · not verified on devices |
| `REQ_SLIDER_EDIT` | Editar rangos y límites arrastrando los sliders | core+editor | Partial | editor: Done (models + UI) · not verified on devices |
| `REQ_SLIDER_SYNC` | Sincronizar sliders y campos de fecha y hora en ambos sentidos | core+editor | Partial | editor: Done (models + UI) · not verified on devices |
| `REQ_MONEY_CONTROLS` | Editar dinero y avance parcial con sliders y campos numéricos | core+editor | Done | editor: Done |
| `REQ_DOING_UI` | Mostrar y permitir cambiar al estado haciendo en las vistas | core+views | Done | editor: Done (UI); views: Done |
| `REQ_KANBAN_VIEW` | Añadir un tablero Kanban todo, doing y done sin límite de elementos | core+views | Done | views: Done |
| `REQ_KANBAN_DRAG` | Cambiar estado arrastrando tarjetas del Kanban | core+views | Done | views: Done |
| `REQ_NEW_CONTROLS_QA` | Comprobar sliders, requisitos parciales, dinero y Kanban | core+editor | Partial | editor: Partial |
| `REQ_SUBGOAL_MODEL` | Modelar subobjetivos y grupos dentro de grupos | core | Done | core: Done |
| `REQ_EDITOR_BASE` | Compartir capacidades y validación entre los dos editores | core+editor | Done | core: Done (core); editor: Done |
| `REQ_EDITOR_SIMPLE` | Ofrecer edición simple y guiada por defecto | core+editor | Done | editor: Done |
| `REQ_EDITOR_ADVANCED` | Ofrecer edición avanzada clara y más directa | core+editor | Done | editor: Done |
| `REQ_EDITOR_TUNING` | Elegir configuraciones avanzadas con un checkbox | core+editor | Done | editor: Done |
| `REQ_NAVIGATE_ON_CREATE` | Llevar al usuario al nodo recién creado | diagram | Done | diagram: Done; editor: Done |
| `REQ_SUBGOAL_EDITOR` | Crear y editar subcajas desde ambos modos | core+editor | Done | editor: Done (editor) |
| `REQ_SUBGOAL_VIEW` | Mostrar y navegar las cajas y sus subobjetivos | core+views | Partial | views: Done (visual not verified in a browser) |
| `REQ_SUBGOAL_QA` | Comprobar grupos y subobjetivos anidados | core+editor | Done | editor: Done (editor) |
| `REQ_EDITOR_QA` | Comprobar que el modo simple y el avanzado logran lo mismo | core+editor | Partial | editor: Partial |
| `REQ_SCALE_MEASURE_NODES` | Medir el costo de cargar muchos nodos | diagram | Done | diagram: Done (Node) |
| `REQ_SCALE_DATA` | Procesar un YAML con más de 5000 nodos de forma escalable | core | Done | core: Done |
| `REQ_SCALE_LOAD_BATCHES` | Evaluar la carga progresiva de los nodos | diagram | Partial | diagram: Partial |
| `REQ_SCALE_RENDER` | Mantener fluida la visualización de más de 5000 nodos | diagram | Done | diagram: Done |
| `REQ_TYPOGRAPHY_ZOOM` | Mejorar la nitidez del texto al alejar el zoom | diagram | Partial | diagram: Done, not verified visually |
| `REQ_SCALE_QA` | Medir rendimiento con más de 5000 nodos y eventos visibles | diagram | Partial | diagram: Partial |
| `REQ_RENDER_PHASES` | Dibujar el diagrama grande en etapas | diagram | Done | diagram: Done |
| `REQ_GRAPH_NEIGHBORS` | Navegar entre requisitos y sucesores directos | diagram | Done | diagram: Done |
| `REQ_SEARCH_INDEX` | Indexar nodos y los nombres de sus adjuntos | core+server | Done | server: Done (scale not measured) |
| `REQ_SEARCH_UI` | Buscar y abrir nodos desde un buscador | core+views | Partial | views: Done (server index not verified) |
| `REQ_LANDING` | Ampliar la portada y mantener visible el acceso | flows | Partial | flows: Partial |
| `REQ_TABS_START` | Mostrar el menú de pestañas al iniciar sesión | core+views | Done | views: Done |
| `REQ_UI_LANGUAGES` | Ajustar los textos a su espacio desde cada idioma | flows | Partial | flows: Partial; i18n: Partial |
| `REQ_UI_SCREENS` | Adaptar la interfaz a pantallas y áreas seguras | flows | Partial | flows: Partial |
| `REQ_MENU_LONG_PRESS` | Crear nodos con una pulsación prolongada | diagram | Done | diagram: Done |
| `REQ_ERRORS_RECOVERABLE` | Manejar errores y ofrecer una salida clara | all | Partial | integration: localized error codes with the field to fix and recoverable states in every area (drafts kept, retry with receipt, placeholders for storage); no global audit of every boundary |
| `REQ_SHORTCUTS_DEFINE` | Definir atajos de teclado para las acciones habituales | diagram | Done | diagram: Done |
| `REQ_SHORTCUTS_IMPLEMENT` | Implementar los atajos en las vistas correspondientes | diagram | Done | diagram: Done |
| `REQ_SHORTCUTS_CTRL` | Mostrar los atajos al mantener Ctrl sin otra actividad | diagram | Done | diagram: Done |
| `REQ_SHORTCUTS_DECISIONS_QA` | Comprobar atajos y decisiones con descartes y varias rutas | core+editor | Partial | editor: Partial |
| `REQ_PUSH_INVESTIGATE` | Investigar avisos con la PWA cerrada | flows | Done | flows: Done (documentation) |
| `REQ_PUSH_SUBSCRIPTION` | Gestionar el permiso y la suscripción de avisos | flows | Done | flows: Done; server: Done |
| `REQ_PUSH_SEND` | Enviar los avisos sin mantener abierta la vista | core+server | Partial | server: Done (real push services not verified) |
| `REQ_PUSH_CHECK` | Comprobar avisos en los dispositivos previstos | flows | Not done | flows: Not done (by design) |
| `REQ_PWA_MANIFEST` | Preparar la app para instalarse como PWA | offline | Done | offline: Done |
| `REQ_PWA_PROMPT` | Abrir el diálogo nativo al pulsar Instalar | flows | Done | flows: Done |
| `REQ_PWA_GUIDE_BROWSERS` | Guiar la instalación manual según navegador | flows | Partial | flows: Done (not verified on devices) |
| `REQ_PWA_GUIDE_APPLE` | Ilustrar la instalación manual en iPhone iPad y Mac | flows | Partial | flows: Done (not verified on devices) |
| `REQ_PWA_ICONS_RESOURCES` | Preparar los iconos claro y oscuro de la PWA | flows | Done | flows: Done |
| `REQ_PWA_ICON_IPHONE` | Adaptar el icono de Inicio al tema del iPhone | flows | Partial | flows: Partial |
| `REQ_PWA_ICONS_OTHERS` | Adaptar el icono instalado en otros sistemas | flows | Partial | flows: Partial |
| `REQ_PWA_QA` | Comprobar instalación e iconos de PWA | flows | Partial | flows: Partial |
| `REQ_AVATAR_UPLOAD` | Permitir subir una foto de avatar | services | Done | services: Done |
| `REQ_AVATAR_SIGNUP` | Ofrecer avatar al solicitar una cuenta | services | Partial | services: Done (app part not verified on a phone) |
| `REQ_AVATAR_SETTINGS` | Cambiar el avatar desde configuraciones | services | Partial | services: Done (UI not verified in a browser) |
| `REQ_CODE_DEAD` | Eliminar el código muerto comprobado | all | Partial | integration: removed MySQL/MariaDB, flow animations, old AI/YAML dialogs, filesystem YAML mirror, the duplicated calendar form, the old StepEditor and unused imports (typecheck noUnused*); no dependency-graph analyser run over the whole project |
| `REQ_NAMES_CLEAR` | Usar nombres autodescriptivos en el código | all | Partial | integration: applied to the code written or touched in this version; earlier code not renamed systematically |
| `REQ_FUNCTIONS_VERBS` | Nombrar las funciones con un verbo | all | Partial | integration: applied to the code written or touched in this version; earlier code not renamed systematically |
| `REQ_MAIL_PANEL` | Configurar el servidor SMTP desde administración | services | Partial | services: Done (real SMTP2Go not verified) |
| `REQ_MAIL_VERIFY` | Guardar y probar la configuración de correo | services | Done | services: Done |
| `REQ_MAIL_ACCOUNTS` | Enviar avisos de solicitud y aprobación de cuenta | services | Done | services: Done |
| `REQ_MAIL_MESSAGES` | Enviar mensajes personalizados desde administración | services | Done | services: Done |
| `REQ_AVATAR_REPLACE` | Sustituir el archivo de avatar al guardar otro | services | Done | services: Done |
| `REQ_ADMIN_PROFILE` | Editar el perfil propio desde administración | services | Done | services: Done |
| `REQ_ADMIN_NO_TUTORIAL` | Omitir todos los tutoriales para el administrador | services | Done | flows: Done (services area); services: Done |
| `REQ_RECOVER_PASSWORD` | Permitir recuperar la contraseña por correo | services | Partial | services: Done (real inbox not verified) |
| `REQ_BLOCKING_QA` | Probar eventos bloqueantes y exclusión XOR | core | Done | integration: table tests of blocking events and XOR in shared/core/test/blocking-priority.test.ts; atomic XOR occupancy against PostgreSQL in the server suite (PGlite, interleaved) |
| `REQ_QA_COVERAGE` | Ampliar las pruebas y medir su cobertura | infra | Done | infra: Done (config) |
| `REQ_TEST_ENVIRONMENT` | Preparar un entorno reproducible de pruebas this version | infra | Done | infra: Done |
| `REQ_TEST_UNIT` | Automatizar las pruebas unitarias de las reglas | core | Done | integration: 379 core tests (format/states/decisions…/*.test.ts: format, states, decisions, measures, series/groups, diagnosis, calendar/scale, requirements; parts, limits, recurrence, goals, money, quantity, private sections) |
| `REQ_TEST_INTEGRATION` | Probar API, persistencia e intercambio de archivos | core+server | Partial | server: Partial |
| `REQ_TEST_E2E` | Probar recorridos de this version desde navegador y PWA | infra | Done | infra: Done (harness); results below |
| `REQ_TEST_CI` | Establecer la aprobación de pruebas antes de desplegar | infra | Done | infra: Done, verified |
| `REQ_QA_AGENDA_GRAPH` | Probar las mejoras de agenda y edición del grafo | core | Partial | integration: rules covered by core (diagnose, calendar-scale) and app suites (calendar, board, editor); system tests in a real browser limited to the E2E smoke specs |
| `REQ_QA_SERVICES` | Probar la interacción entre API y servicios | infra | Partial | server: Partial |
| `REQ_QA_INTERFACE` | Probar la interfaz y sus flujos combinados | flows | Partial | integration: logic and component tests (jsdom) + Playwright smoke specs in Chromium and Firefox; no device matrix, no visual review in the five languages |
| `REQ_VERIFY` | Comprobar todas las mejoras de esta iteración | all | Partial | integration: images built with their test stage, real PostgreSQL/S3 suite and smoke tests run on this machine; no staging instance (LXC) and no real devices |
| `REQ_ITER_WRITE` | Redactar el prompt de Plan de acción this version | owner | Owner | Request prepared and sent by the owner (this delivery is its result) |
| `REQ_ITER_CHECK` | Chequear la solicitud de cambios | owner | Owner | Request prepared and sent by the owner (this delivery is its result) |
| `REQ_ITER_SEND` | Enviar la solicitud y el proyecto | owner | Owner | Request prepared and sent by the owner (this delivery is its result) |
| `REQ_ITER_CREATE` | Crear el LXC nuevo de this version con CTID 15171 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_IP` | Configurar la red del LXC 15171 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_RESOURCES` | Asignar almacenamiento, RAM y CPU al LXC 15171 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_COPY` | Copiar el proyecto de this version al LXC 15171 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_UNZIP` | Descomprimir el proyecto en el nuevo LXC | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_BUILD` | Compilar la nueva versión de la app | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_POSTGRES` | Preparar una base PostgreSQL nueva para this version | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_S3` | Preparar un almacenamiento S3 nuevo para this version | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_START` | Levantar Plan de acción this version | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_PROXY` | Configurar el reverse proxy de this version | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_AUTOSTART` | Activar el arranque de this version y desactivar el anterior | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_DNS` | Eliminar el subdominio de compartidos en Cloudflare | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_ITER_SSL` | Retirar el certificado de shr.plan.ljg.cl | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `REQ_END` | Completar Plan de acción this version | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |

## Totals

- Deployment: 14
- Done: 134
- Not done: 1
- Owner: 3
- Partial: 44
