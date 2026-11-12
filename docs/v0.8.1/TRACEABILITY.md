# Traceability matrix · Action Plan v0.8.1 (AP2_*)

Generated from the 196 steps of the specification and the area reports in `docs/v0.8.1/reports/`.
Status: **Done** (implemented and covered by automated tests), **Partial** (implemented in part, or
parts that need a real browser, device or service are not verified), **Not done**, **Deployment**
(phase after the delivery: never marked as done, owner rule 12), **Owner** (steps of the owner).

| ID | Step | Area | Status | Notes from the reports |
| --- | --- | --- | --- | --- |
| `AP2_GATEWAY_768` | Reducir las conexiones del gateway a 768 | infra | Done | infra: Done, verified |
| `AP2_UID_DB` | Usar el uid como identidad de la base de datos | core+server | Done | core: Done; server: Done |
| `AP2_LIMITE_NODOS` | Admitir hasta 1.048.576 nodos totales | core | Done | core: Done |
| `AP2_LIMITE_YAML` | Admitir archivos YAML de hasta 64 MiB | core+server | Done | core: Done (core); server: Done |
| `AP2_LIMITE_NGINX` | Permitir cargas de hasta 128 MiB en Nginx | infra | Done | infra: Done, verified; server: Done |
| `AP2_INSTANCIA_NUEVA` | Diseñar la versión para una instancia nueva y vacía | core+server | Done | server: Done |
| `AP2_SCHEMA_VERSION` | Implementar el formato de plan 8 en v0.8.1 | core | Done | core: Done |
| `AP2_POSTGRES` | Dejar PostgreSQL como única base compatible | infra | Done | infra: Done |
| `AP2_DB_ESCRITURAS` | Proteger las escrituras entre réplicas de la API | core+server | Done | server: Done |
| `AP2_URL_SERVICIOS` | Configurar URLs independientes para los servicios | infra | Partial | infra: Done (multi-origin browser flow not verified in a real browser) |
| `AP2_API_CONTRATO` | Definir una API independiente del frontend | core+server | Done | server: Done |
| `AP2_API_GUIA` | Redactar la guía de conexión a la API | core+server | Done | server: Done (curl lines not executed) |
| `AP2_REPLICAS` | Desplegar réplicas en contenedores independientes | infra | Partial | infra: Done; single host verified, multi-host **not verified** |
| `AP2_ENTRADA_REDUNDANTE` | Mantener el acceso si falla un balanceador | infra | Partial | infra: Partial (design and docs; failover **not verified**) |
| `AP2_ENV_GUIA` | Explicar las opciones y valores de configuración de .env | infra | Done | infra: Done |
| `AP2_ENV_EJEMPLO` | Entregar un example.env prellenado y comentado | infra | Done | infra: Done |
| `AP2_TIMEOUT_AUMENTAR` | Ampliar los tiempos de espera de v0.8.1 | infra | Done | infra: Done, verified |
| `AP2_COMPARTIR_RUTA` | Servir los tableros compartidos bajo /shr/ | infra | Done | infra: Done, verified |
| `AP2_S3_CONFIG` | Admitir AWS S3 y otros servidores compatibles | services | Partial | services: Done (not verified against real providers) |
| `AP2_S3_REFERENCIAS` | Registrar qué objetos S3 siguen en uso | services | Done | services: Done |
| `AP2_S3_RECORTAR` | Depurar objetos S3 sin referencias desde el panel | services | Done | backup: Done (provider only); services: Done |
| `AP2_S3_RECUPERAR` | Mantener la app disponible ante fallos de S3 | services | Done | services: Done |
| `AP2_BACKUP_SYNC` | Copiar cambios confirmados a PostgreSQL de respaldo | backup | Done | backup: Done |
| `AP2_BACKUP_RESTAURAR` | Restaurar la base principal desde el respaldo | backup | Done | backup: Done |
| `AP2_BACKUP_RECLONAR` | Vaciar y volver a clonar la base de respaldo | backup | Changed in v0.8.1 | backup: the copy is rebuilt only by turning the backup off and on again (`AP2_BACKUP_TOGGLE`); there is no separate «clone again» action |
| `AP2_BACKUP_ALERTAS` | Mostrar incompatibilidades del respaldo al administrador | backup | Done | backup: Done |
| `AP2_BACKUP_CORREO` | Avisar por correo si el respaldo queda atascado | backup | Partial | backup: Done (real e-mail not verified) |
| `AP2_BACKUP_TOGGLE` | Desactivar y reactivar el respaldo desde el panel | backup | Done | backup: Done |
| `AP2_S3_CLAVES_USUARIO` | Guardar documentos y miniaturas por usuario en S3 | services | Done | services: Done |
| `AP2_REC_MODELO` | Definir los eventos recurrentes | core | Done | core: Done |
| `AP2_REC_CUMPLIMIENTO` | Representar el cumplimiento de cada recurrencia | core | Done | core: Done (core); server: Done |
| `AP2_REC_NOTIFICAR` | Asociar avisos a las recurrencias | core+server | Partial | server: Done (real push services not verified) |
| `AP2_CANCELAR_NODO` | Cancelar un nodo por decisión del usuario | core | Done | core: Done; editor: Done (UI) |
| `AP2_TIMERS_AUTO` | Cumplir los temporizadores automáticamente | core+server | Done | core: Done (core); server: Done |
| `AP2_FECHAS_HABILES` | Calcular fechas desde el cumplimiento de un requisito | core | Done | core: Done |
| `AP2_TIMERS_FORZAR` | Permitir forzar o cancelar un temporizador | core+server | Done | core: Done (core); editor: Done (UI, on the server's routes); server: Done |
| `AP2_BUCLE_RECURRENTE` | Permitir bucles recurrentes sobre el mismo nodo | core | Done | core: Done |
| `AP2_BUCLE_SALIDA` | Permitir bucles sobre sí mismos con salida | core | Done | core: Done |
| `AP2_PRIORIDAD_EDITAR` | Editar las prioridades de líneas y nodos | core+editor | Done | core: Done; editor: Done (UI) |
| `AP2_PRIORIDAD_DESTACAR` | Destacar los eventos según su prioridad efectiva | core | Done | core: Done; views: Done |
| `AP2_MATH_CUENTAS` | Evaluar metas de n éxitos en m oportunidades | core | Done | core: Done |
| `AP2_MATH_CADUCIDAD` | Aplicar la caducidad de las metas recurrentes | core | Done | core: Done (core); server: Done |
| `AP2_ANALIZAR_REQUISITOS` | Encontrar impedimentos en los requisitos del nodo | core | Done | core: Done |
| `AP2_EXPLICAR_BLOQUEOS` | Explicar el bloqueo y guiar su resolución | core+editor | Done | core: Done; editor: Done (UI) |
| `AP2_FORZAR_ESTADO` | Forzar cualquier estado con revisión de reglas | core+server | Done | core: Done (core); editor: Done (UI, on the server's routes); server: Done |
| `AP2_PARCIAL_MODELO` | Definir requisitos que puedan cumplirse parcialmente | core | Done | core: Done |
| `AP2_DINERO_MODELO` | Registrar dinero requerido, disponible y pagado por requisito | core | Done | core: Done (core) |
| `AP2_HACIENDO_MODELO` | Incorporar el estado haciendo en el modelo y la persistencia | core | Done | core: Done (core) |
| `AP2_DEC_DESCARTAR_MODELO` | Guardar alternativas descartadas sin cerrar la decisión | core | Done | core: Done |
| `AP2_DEC_DESCARTAR_UI` | Descartar alternativas una a una desde la decisión | core+editor | Done | editor: Done |
| `AP2_DEC_RUTAS_MODELO` | Configurar decisiones de una o varias rutas | core | Done | core: Done |
| `AP2_DEC_RUTAS_UI` | Elegir una o varias rutas sin repetir decisiones Sí y No | core+editor | Done | editor: Done |
| `AP2_BLOQUEO_MODELO` | Definir eventos de bloqueo y grupos XOR | core | Done | core: Done |
| `AP2_BLOQUEO_EVAL` | Evaluar y liberar bloqueos automáticamente | core+server | Done | core: Done (core); server: Done |
| `AP2_BLOQUEO_UI` | Configurar y explicar las compuertas automáticas | core+editor | Done | editor: Done; views: Done |
| `AP2_OFFLINE_ABRIR` | Abrir la PWA con los últimos datos disponibles | offline | Partial | infra: **failed** (expected on this branch: the app says «The plan needs a connection to open»; p; offline: Done (browser not verified) |
| `AP2_OFFLINE_COLA` | Guardar los cambios pendientes sin conexión | offline | Done | offline: Done |
| `AP2_OFFLINE_SINCRONIZAR` | Aplicar los cambios pendientes en su orden | offline | Done | offline: Done |
| `AP2_OFFLINE_CONFLICTO` | Resolver el primer conflicto antes de continuar | offline | Done | offline: Done |
| `AP2_CARGA_RENDER` | Renderizar el sitio bajo la capa de carga | offline | Done | offline: Done (timings not measured) |
| `AP2_DISPOSITIVO_UUID` | Asignar un UUID estable a cada dispositivo registrado | offline | Done | offline: Done |
| `AP2_DISPOSITIVO_AUTH` | Vincular el UUID del dispositivo con la autenticación | offline | Done | offline: Done |
| `AP2_VISTA_DISPOSITIVO` | Guardar la visualización de forma independiente por dispositivo | offline | Partial | offline: Partial |
| `AP2_TABLERO_MOVIL_MEMORIA` | Recordar la pestaña del tablero al volver desde el celular | offline | Partial | offline: Partial; views: Done |
| `AP2_SYNC_CONTENIDO` | Reflejar las ediciones del plan en todos los dispositivos | core+server | Done | offline: Done; server: Done |
| `AP2_DISPOSITIVOS_QA` | Comprobar la navegación separada y las ediciones sincronizadas | offline | Partial | offline: Partial |
| `AP2_OFFLINE_CONEXION` | Detectar el acceso real al servidor al arrancar | offline | Done | offline: Done |
| `AP2_REC_CALENDARIO` | Mostrar las recurrencias en el calendario | core+views | Done | core: Done; views: Done |
| `AP2_CALENDARIO_NODO` | Abrir el nodo desde un evento del calendario | core+views | Done | views: Done (see limitation) |
| `AP2_CALENDARIO_REAL` | Filtrar el calendario a confirmados por hacer | core+views | Done | core: Done; views: Done |
| `AP2_CALENDARIO_CONVERGENCIA` | Resumir bifurcaciones que vuelven a unirse | core+views | Done | core: Done; views: Done |
| `AP2_FECHAS_HABILES_EDITOR` | Configurar el requisito y el plazo en días hábiles | core+editor | Done | editor: Done |
| `AP2_UID_OCUPADOS` | Sustituir la lista de uids libres del documento | docx | Done | docx: Done |
| `AP2_UID_GENERAR` | Explicar cómo generar cada uid nuevo | docx | Done | docx: Done |
| `AP2_DOC_SCHEMA` | Documentar el schema exacto de esta versión | docx | Done | core: Done; docx: Done |
| `AP2_DOC_IDIOMAS` | Separar el idioma del prompt y del contenido | docx | Done | docx: Done |
| `AP2_DOC_EJEMPLOS` | Añadir varios ejemplos válidos al documento | docx | Done | docx: Done |
| `AP2_DOC_DEDUCIR_PASOS` | Indicar al LLM que deduzca los pasos necesarios | docx | Done | docx: Done |
| `AP2_DOCX_SEPARAR` | Aislar instrucciones y datos en el DOCX | docx | Done | docx: Done |
| `AP2_DOCX_VALIDAR_CAMBIOS` | Validar el alcance antes de aplicar el YAML | core+server | Partial | flows: Done; server: Partial |
| `AP2_DOC_WORD_DETALLE` | Detallar las instrucciones Word para el LLM | docx | Done | docx: Done |
| `AP2_DOCX_INYECCION_QA` | Probar inyecciones de instrucciones en el DOCX | docx | Done | docx: Done (document side + current API) |
| `AP2_DOC_WORD_VALIDAR` | Validar el Word y sus ejemplos contra el schema real | docx | Done | docx: Done |
| `AP2_ACTUALIZAR_SIN_BORRAR` | Distinguir una modificación de una eliminación explícita | core | Done | core: Done (core); flows: Done; server: Done |
| `AP2_YAML_TXT` | Aceptar archivos yaml.txt y recortar solamente txt | core | Done | core: Done; flows: Done; server: Done |
| `AP2_SUBIDA_SALIR` | Confirmar el cierre de creación o actualización sin enviar | flows | Done | flows: Done |
| `AP2_CAMBIOS_EXTENDER` | Expandir la previsualización para ver todos los cambios | flows | Done | flows: Done |
| `AP2_DOC_GUARDAR_YAML` | Explicar cómo guardar el texto del LLM en tasks.yaml | flows | Done | docx: Done; flows: Done (UI) |
| `AP2_IMPORTACION_QA` | Comprobar extensiones, cierre y vista completa de cambios | core+server | Done | flows: Done; server: Done (two edges reduced) |
| `AP2_DOC_BORRADORES` | Guardar borradores del documento para un asistente | flows | Done | flows: Done; server: Done |
| `AP2_DOC_SUGERENCIAS` | Mostrar sugerencias al redactar un plan o cambio | flows | Done | docx: Done (data + picker); flows: Done |
| `AP2_YAML_PARTES_FORMATO` | Definir el encabezado y pie de cada parte YAML | core | Done | core: Done |
| `AP2_YAML_PARTES_IMPORTAR` | Unir y validar automáticamente las partes YAML | core+server | Done | core: Done; server: Done |
| `AP2_YAML_ERROR_MODAL` | Mantener abierto el modal al localizar un error YAML | flows | Done | flows: Done |
| `AP2_MENU_NODO` | Abrir las acciones del nodo con click derecho | diagram | Done | diagram: Done |
| `AP2_INSERTAR_NODO` | Insertar un nodo entre dos nodos existentes | diagram | Done | diagram: Done |
| `AP2_MENU_LINEA` | Ofrecer acciones sobre el espacio de una línea | diagram | Done | diagram: Done |
| `AP2_MENU_FONDO` | Ofrecer acciones en el fondo del diagrama | diagram | Done | diagram: Done |
| `AP2_MENU_ACCESIBLE` | Hacer accesibles las herramientas contextuales | diagram | Done | diagram: Done |
| `AP2_HERRAMIENTAS` | Añadir herramientas prácticas de edición | diagram | Done | diagram: Done |
| `AP2_ORDEN_CRITERIO` | Ordenar las líneas según un criterio | diagram | Done | diagram: Done |
| `AP2_ORDEN_FLECHAS` | Mover líneas con flechas de izquierda y derecha | diagram | Done | diagram: Done |
| `AP2_APARIENCIA_ICONOS` | Mostrar computador, sol y luna para apariencia | flows | Done | flows: Done |
| `AP2_IDIOMAS_TRES` | Conservar solo portugués, español e inglés | flows | Done | flows: Done (checked); i18n: Done for the content |
| `AP2_SLIDER_VISTA` | Mostrar rangos y límites de fechas y horas con sliders | core+editor | Partial | editor: Done (models + UI) · not verified on devices |
| `AP2_SLIDER_EDITAR` | Editar rangos y límites arrastrando los sliders | core+editor | Partial | editor: Done (models + UI) · not verified on devices |
| `AP2_SLIDER_SINCRONIZAR` | Sincronizar sliders y campos de fecha y hora en ambos sentidos | core+editor | Partial | editor: Done (models + UI) · not verified on devices |
| `AP2_DINERO_CONTROLES` | Editar dinero y avance parcial con sliders y campos numéricos | core+editor | Done | editor: Done |
| `AP2_HACIENDO_UI` | Mostrar y permitir cambiar al estado haciendo en las vistas | core+views | Done | editor: Done (UI); views: Done |
| `AP2_KANBAN_VISTA` | Añadir un tablero Kanban todo, doing y done sin límite de elementos | core+views | Done | views: Done |
| `AP2_KANBAN_ARRASTRE` | Cambiar estado arrastrando tarjetas del Kanban | core+views | Done | views: Done |
| `AP2_NUEVOS_CONTROLES_QA` | Comprobar sliders, requisitos parciales, dinero y Kanban | core+editor | Partial | editor: Partial |
| `AP2_SUBOBJ_MODELO` | Modelar subobjetivos y grupos dentro de grupos | core | Done | core: Done |
| `AP2_EDITOR_BASE` | Compartir capacidades y validación entre los dos editores | core+editor | Done | core: Done (core); editor: Done |
| `AP2_EDITOR_SIMPLE` | Ofrecer edición simple y guiada por defecto | core+editor | Done | editor: Done |
| `AP2_EDITOR_AVANZADO` | Ofrecer edición avanzada clara y más directa | core+editor | Done | editor: Done |
| `AP2_EDITOR_AJUSTE` | Elegir configuraciones avanzadas con un checkbox | core+editor | Done | editor: Done |
| `AP2_NAVEGAR_AL_CREAR` | Llevar al usuario al nodo recién creado | diagram | Done | diagram: Done; editor: Done |
| `AP2_SUBOBJ_EDITOR` | Crear y editar subcajas desde ambos modos | core+editor | Done | editor: Done (editor) |
| `AP2_SUBOBJ_VISTA` | Mostrar y navegar las cajas y sus subobjetivos | core+views | Partial | views: Done (visual not verified in a browser) |
| `AP2_SUBOBJ_QA` | Comprobar grupos y subobjetivos anidados | core+editor | Done | editor: Done (editor) |
| `AP2_EDITOR_QA` | Comprobar que el modo simple y el avanzado logran lo mismo | core+editor | Partial | editor: Partial |
| `AP2_ESCALA_MEDIR_NODOS` | Medir el costo de cargar muchos nodos | diagram | Done | diagram: Done (Node) |
| `AP2_ESCALA_DATOS` | Procesar un YAML con más de 5000 nodos de forma escalable | core | Done | core: Done |
| `AP2_ESCALA_CARGA_LOTES` | Evaluar la carga progresiva de los nodos | diagram | Partial | diagram: Partial |
| `AP2_ESCALA_RENDER` | Mantener fluida la visualización de más de 5000 nodos | diagram | Done | diagram: Done |
| `AP2_TIPOGRAFIA_ZOOM` | Mejorar la nitidez del texto al alejar el zoom | diagram | Partial | diagram: Done, not verified visually |
| `AP2_ESCALA_QA` | Medir rendimiento con más de 5000 nodos y eventos visibles | diagram | Partial | diagram: Partial |
| `AP2_RENDER_FASES` | Dibujar el diagrama grande en etapas | diagram | Done | diagram: Done |
| `AP2_GRAFO_VECINOS` | Navegar entre requisitos y sucesores directos | diagram | Done | diagram: Done |
| `AP2_BUSCADOR_INDICE` | Indexar nodos y los nombres de sus adjuntos | core+server | Done | server: Done (scale not measured) |
| `AP2_BUSCADOR_UI` | Buscar y abrir nodos desde un buscador | core+views | Partial | views: Done (server index not verified) |
| `AP2_PORTADA` | Ampliar la portada y mantener visible el acceso | flows | Partial | flows: Partial |
| `AP2_TABS_INICIO` | Mostrar el menú de pestañas al iniciar sesión | core+views | Done | views: Done |
| `AP2_UI_IDIOMAS` | Ajustar los textos a su espacio desde cada idioma | flows | Partial | flows: Partial; i18n: Partial |
| `AP2_UI_PANTALLAS` | Adaptar la interfaz a pantallas y áreas seguras | flows | Partial | flows: Partial |
| `AP2_MENU_PULSACION` | Crear nodos con una pulsación prolongada | diagram | Done | diagram: Done |
| `AP2_ERRORES_RECUPERABLES` | Manejar errores y ofrecer una salida clara | all | Partial | integration: localized error codes with the field to fix and recoverable states in every area (drafts kept, retry with receipt, placeholders for storage); no global audit of every boundary |
| `AP2_ATAJOS_DEFINIR` | Definir atajos de teclado para las acciones habituales | diagram | Done | diagram: Done |
| `AP2_ATAJOS_IMPLEMENTAR` | Implementar los atajos en las vistas correspondientes | diagram | Done | diagram: Done |
| `AP2_ATAJOS_CTRL` | Mostrar los atajos al mantener Ctrl sin otra actividad | diagram | Done | diagram: Done |
| `AP2_ATAJOS_DECISIONES_QA` | Comprobar atajos y decisiones con descartes y varias rutas | core+editor | Partial | editor: Partial |
| `AP2_PUSH_INVESTIGAR` | Investigar avisos con la PWA cerrada | flows | Done | flows: Done (documentation) |
| `AP2_PUSH_SUSCRIPCION` | Gestionar el permiso y la suscripción de avisos | flows | Done | flows: Done; server: Done |
| `AP2_PUSH_ENVIAR` | Enviar los avisos sin mantener abierta la vista | core+server | Partial | server: Done (real push services not verified) |
| `AP2_PUSH_COMPROBAR` | Comprobar avisos en los dispositivos previstos | flows | Not done | flows: Not done (by design) |
| `AP2_PWA_MANIFEST` | Preparar la app para instalarse como PWA | offline | Done | offline: Done |
| `AP2_PWA_PROMPT` | Abrir el diálogo nativo al pulsar Instalar | flows | Done | flows: Done |
| `AP2_PWA_GUIA_NAVEGADORES` | Guiar la instalación manual según navegador | flows | Partial | flows: Done (not verified on devices) |
| `AP2_PWA_GUIA_APPLE` | Ilustrar la instalación manual en iPhone iPad y Mac | flows | Partial | flows: Done (not verified on devices) |
| `AP2_PWA_ICONOS_RECURSOS` | Preparar los iconos claro y oscuro de la PWA | flows | Done | flows: Done |
| `AP2_PWA_ICONO_IPHONE` | Adaptar el icono de Inicio al tema del iPhone | flows | Partial | flows: Partial |
| `AP2_PWA_ICONOS_OTROS` | Adaptar el icono instalado en otros sistemas | flows | Partial | flows: Partial |
| `AP2_PWA_QA` | Comprobar instalación e iconos de PWA | flows | Partial | flows: Partial |
| `AP2_AVATAR_SUBIR` | Permitir subir una foto de avatar | services | Done | services: Done |
| `AP2_AVATAR_ALTA` | Ofrecer avatar al solicitar una cuenta | services | Partial | services: Done (app part not verified on a phone) |
| `AP2_AVATAR_AJUSTES` | Cambiar el avatar desde configuraciones | services | Partial | services: Done (UI not verified in a browser) |
| `AP2_CODIGO_MUERTO` | Eliminar el código muerto comprobado | all | Partial | integration: removed MySQL/MariaDB, flow animations, old AI/YAML dialogs, filesystem YAML mirror, the duplicated calendar form, the old StepEditor and unused imports (typecheck noUnused*); no dependency-graph analyser run over the whole project |
| `AP2_NOMBRES_CLAROS` | Usar nombres autodescriptivos en el código | all | Partial | integration: applied to the code written or touched in v0.8.1; earlier code not renamed systematically |
| `AP2_FUNCIONES_VERBOS` | Nombrar las funciones con un verbo | all | Partial | integration: applied to the code written or touched in v0.8.1; earlier code not renamed systematically |
| `AP2_CORREO_PANEL` | Configurar el servidor SMTP desde administración | services | Partial | services: Done (real SMTP2Go not verified) |
| `AP2_CORREO_VERIFICAR` | Guardar y probar la configuración de correo | services | Done | services: Done |
| `AP2_CORREO_CUENTAS` | Enviar avisos de solicitud y aprobación de cuenta | services | Done | services: Done |
| `AP2_CORREO_MENSAJES` | Enviar mensajes personalizados desde administración | services | Done | services: Done |
| `AP2_AVATAR_REEMPLAZAR` | Sustituir el archivo de avatar al guardar otro | services | Done | services: Done |
| `AP2_ADMIN_PERFIL` | Editar el perfil propio desde administración | services | Done | services: Done |
| `AP2_ADMIN_SIN_TUTORIAL` | Omitir todos los tutoriales para el administrador | services | Done | flows: Done (services area); services: Done |
| `AP2_RECUPERAR_CONTRASENA` | Permitir recuperar la contraseña por correo | services | Partial | services: Done (real inbox not verified) |
| `AP2_BLOQUEO_QA` | Probar eventos bloqueantes y exclusión XOR | core | Done | integration: table tests of blocking events and XOR in shared/core/test/blocking-priority.test.ts; atomic XOR occupancy against PostgreSQL in the server suite (PGlite, interleaved) |
| `AP2_QA_COBERTURA` | Ampliar las pruebas y medir su cobertura | infra | Done | infra: Done (config) |
| `AP2_TEST_ENTORNO` | Preparar un entorno reproducible de pruebas v0.8.1 | infra | Done | infra: Done |
| `AP2_TEST_UNIDAD` | Automatizar las pruebas unitarias de las reglas | core | Done | integration: 379 core tests (format/states/decisions…/*.test.ts: format, states, decisions, measures, series/groups, diagnosis, calendar/scale, requirements; parts, limits, recurrence, goals, money, quantity, private sections) |
| `AP2_TEST_INTEGRACION` | Probar API, persistencia e intercambio de archivos | core+server | Partial | server: Partial |
| `AP2_TEST_E2E` | Probar recorridos de v0.8.1 desde navegador y PWA | infra | Done | infra: Done (harness); results below |
| `AP2_TEST_CI` | Establecer la aprobación de pruebas antes de desplegar | infra | Done | infra: Done, verified |
| `AP2_QA_AGENDA_GRAFO` | Probar las mejoras de agenda y edición del grafo | core | Partial | integration: rules covered by core (diagnose, calendar-scale) and app suites (calendar, board, editor); system tests in a real browser limited to the E2E smoke specs |
| `AP2_QA_SERVICIOS` | Probar la interacción entre API y servicios | infra | Partial | server: Partial |
| `AP2_QA_INTERFAZ` | Probar la interfaz y sus flujos combinados | flows | Partial | integration: logic and component tests (jsdom) + Playwright smoke specs in Chromium and Firefox; no device matrix, no visual review in the five languages |
| `AP2_VERIFICAR` | Comprobar todas las mejoras de esta iteración | all | Partial | integration: images built with their test stage, real PostgreSQL/S3 suite and smoke tests run on this machine; no staging instance (LXC) and no real devices |
| `AP2_ITER_REDACTAR` | Redactar el prompt de Plan de acción v0.8.1 | owner | Owner | Request prepared and sent by the owner (this delivery is its result) |
| `AP2_ITER_CHEQUEAR` | Chequear la solicitud de cambios | owner | Owner | Request prepared and sent by the owner (this delivery is its result) |
| `AP2_ITER_ENVIAR` | Enviar la solicitud y el proyecto | owner | Owner | Request prepared and sent by the owner (this delivery is its result) |
| `AP2_ITER_CREAR` | Crear el LXC nuevo de v0.8.1 con CTID 15171 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_IP` | Configurar la red del LXC 15171 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_RECURSOS` | Asignar almacenamiento, RAM y CPU al LXC 15171 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_COPIAR` | Copiar el proyecto de v0.8.1 al LXC 15171 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_DESCOMPRIMIR` | Descomprimir el proyecto en el nuevo LXC | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_COMPILAR` | Compilar la nueva versión de la app | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_POSTGRES` | Preparar una base PostgreSQL nueva para v0.8.1 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_S3` | Preparar un almacenamiento S3 nuevo para v0.8.1 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_LEVANTAR` | Levantar Plan de acción v0.8.1 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_PROXY` | Configurar el reverse proxy de v0.8.1 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_AUTOARRANQUE` | Activar el arranque de v0.8.1 y desactivar el anterior | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_DNS` | Eliminar el subdominio de compartidos en Cloudflare | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_ITER_SSL` | Retirar el certificado de shr.plan.ljg.cl | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |
| `AP2_FIN` | Completar Plan de acción v0.8.1 | deploy | Deployment | Not done here: cloning the LXC, the IP, the proxy, DNS and certificates are the deployment phase |

## Totals

- Deployment: 14
- Done: 134
- Not done: 1
- Owner: 3
- Partial: 44
