import type { ExampleLanguage } from '@plan/config';
import { SCENARIOS_EN } from './scenarios.en.ts';
import { SCENARIOS_PT } from './scenarios.pt.ts';

/**
 * Example requests (Part C of the prompt.docx of data/examples/<language>/). Every text is what a person
 * would write; the tasks.yaml next to it is what an assistant should answer. The Spanish ones are below;
 * scenarios.en.ts and scenarios.pt.ts have the same requests in English and Portuguese, for the
 * translated examples (keyed by the Spanish name of the example, as EXAMPLE_FOLDERS). A plain text is a
 * document of mode «create»; an object of mode «update» is an edit of the tasks.yaml of its folder (its
 * answer is the update.yaml next to it). Where a request is vague, the tasks.yaml says so with an
 * assumption or a missing-data comment.
 */
export type Scenario = string | { mode: 'update'; request: string; structure?: string };

export const SCENARIOS: Record<string, Scenario> = {
  'demo-juan-pablo': `Soy Juan Pablo, tengo 34 años y vivo en Santiago. Quiero ordenar todo lo que tengo entre noviembre de 2026 y mayo de 2027 (parto el miércoles 4 de noviembre). Trabajo de lunes a viernes; los feriados del período que me importan son el 8 y el 25 de diciembre, el 1 de enero y el 2 y 3 de abril. Para mí el año está cumplido si cierro la ronda de la startup (o decidimos esperar), me caso, doy la charla en Austin y corro la maratón.

Salud: chequeo con exámenes de sangre el martes 10 de noviembre a las 8:00 (ayuno de 12 horas; laboratorio +56 2 2987 6543). Los resultados llegan en 2 días hábiles. Si salen normales, listo; si sale la glicemia alta, consulta con endocrinología dentro de 15 días y después 6 controles nutricionales cada 2 semanas; si la muestra salió mala, repito el examen.

Dientes: evaluación con la dentista el 17 de noviembre a las 18:30. Después elijo implante (más caro, dura décadas; solo puedo elegirlo hasta el 31 de enero) o puente (más rápido). El implante necesita una cirugía antes del 28 de febrero (la fecha la da la clínica), 3 meses de oseointegración y luego la corona, no antes de 4 meses desde la cirugía.

Maratón de Santiago, el 11 de abril a las 7:00: inscripción entre el 1 de diciembre y el 28 de febrero; 12 fondos largos los domingos desde el 8 de noviembre; media maratón de prueba el 24 de enero (después del octavo fondo). Si la corro bajo 1:50 apunto a 3:50; si no, ajusto el plan. No puedo correr entre la cirugía del implante y el fin de la oseointegración.

Diplomado de ciencia de datos: matrícula hasta el 13 de noviembre; 5 módulos cada 2 semanas desde el 16 de noviembre a las 19:00; proyecto final después del cuarto módulo, idealmente el 29 de enero y sin falta el 5 de febrero. La nota llega entre 10 y 20 días hábiles después; si repruebo, rindo la recuperación (otro proyecto).

Startup: pitch deck para el 20 de noviembre, ensayo con mi mentora el 23 a las 17:00, reuniones con Andes Ventures (26 de noviembre, 10:00) y Pacífico Capital (2 de diciembre, 15:30). Después elegimos: Andes (su oferta vale 3 semanas desde la reunión), Pacífico (menos valoración, más mentoría) o ninguno (seguimos con recursos propios y rehacemos el pitch). Con un fondo: due diligence idealmente al 8 de enero y como máximo al 15, firma con los abogados dentro de 14 días (anotar la fecha de cierre) y la ronda cerrada antes del cierre del trimestre fiscal, el 15 de febrero. Recién ahí podemos contratar dos ingenieros (por ahora está bloqueado). Hay directorio mensual desde el 30 de noviembre (5 sesiones). El kickoff es el 9 de noviembre y el equipo sale de vacaciones del 4 al 15 de enero.

Visa para la charla en SXSW (Austin): formulario DS-160 y pago del arancel; agendar la entrevista al menos 30 días antes; la entrevista es el 13 de enero a las 8:15 (llegar 45 minutos antes). Si la aprueban, el pasaporte vuelve en 5 días hábiles; si queda en proceso administrativo, espero y vuelvo a consultar; si la rechazan, cancelo la charla.

Viajes: reservar una cabaña en Chiloé antes del 30 de noviembre para el fin de semana del 18 al 21 de diciembre. Austin: pasajes (con la visa en el pasaporte) idealmente antes del 10 de febrero, hotel, viaje el 12 de marzo a las 7:30, charla el 15 a las 14:00, vuelta el 19 a las 18:00 y rendición de gastos en 5 días hábiles.

Trámites: revisión técnica del auto antes del 30 de noviembre; SOAP (dura un año) y permiso de circulación entre el 1 de febrero y el 31 de marzo (necesita la revisión al día y el SOAP). Ya hice el cambio de domicilio (28 de octubre). El inicio de actividades en el SII está bloqueado hasta que llegue la clave tributaria por correo.

Propuesta y matrimonio: comprar el anillo antes del 10 de diciembre (joyería: joyeria@ejemplo.cl) y conversar con los suegros. La propuesta es en Chiloé el 19 de diciembre a las 20:00 (el anillo va en el equipaje de mano). Si dice que sí, anunciamos el compromiso; si necesita tiempo, le doy espacio y volvemos a conversar. Después decidimos civil íntimo o civil con fiesta (el centro de eventos solo se reserva hasta fin de enero) y quiénes serán los testigos. El matrimonio civil es el 24 de abril a las 12:00, y luego la luna de miel en Cusco del 26 de abril al 3 de mayo.

Familia: los 70 de mi papá el 9 de enero a las 13:00. Lista de invitados para el 27 de noviembre, cotizar banquetería y decidir si es en casa o en un restaurante (los salones se agotan: hasta el 15 de diciembre). También un video sorpresa con saludos.

Baño: revisar si hay humedad, pedir 3 cotizaciones (una cada 2 días hábiles, dentro de los próximos 10 días), elegir entre el maestro Pedro y RenovaYa, pagar el anticipo y hacer la obra entre 1 y 3 semanas después. Si la fiesta del papá es en casa, la obra espera a que pase.

Finanzas: ya revisé los ahorros y el anillo lo pago con ahorro (si no, sería con un crédito de consumo). Declaración de impuestos entre el 1 y el 30 de abril.

Fechas de contexto: Nochebuena con la familia, Año Nuevo en la playa y una revisión del plan a los seis meses.

Tiempo libre y otros: soy máster de una campaña de rol (6 sesiones cada 2 semanas desde el 7 de noviembre a las 16:00); torneo de FIFA con inscripción hasta el 20 de noviembre, fase de grupos el 28, 29 y 30 de noviembre y playoffs el 12 de diciembre si clasifico (si no, revancha con los del grupo). Voluntariado: 4 jornadas de construcción los sábados desde el 7 de noviembre. Mi perro Tango tiene las vacunas al día (duran un año), peluquería mensual desde el 21 de noviembre (3 veces) y hay que reservarle guardería para el viaje a Austin, idealmente 10 días antes y como máximo 3 días antes.

Para ordenarme quiero pestañas: Salud (chequeo, dientes y maratón), Estudios y trabajo (diplomado, startup, finanzas y voluntariado), Familia y pareja (propuesta y matrimonio, luna de miel, los 70 del papá, baño y finanzas) y Viajes y trámites (visa, viajes, trámites y luna de miel). Lo prioritario es el chequeo, el diplomado, la startup, las finanzas, la visa y la propuesta; la maratón, los viajes y el baño son secundarios, y el voluntariado es opcional.`,

  mudanza: `Nos mudamos con mi familia (mi pareja, nuestros dos hijos y yo) de Santiago a Valdivia. La mudanza es el sábado 27 de marzo de 2027 desde las 8:00 y el camión se demora todo el día. Empiezo a organizarme el lunes 4 de enero.

Casa: hay que buscar arriendo en Valdivia y visitar departamentos los fines de semana de enero. Cuando encontremos uno, postulamos; el corredor suele responder en una o dos semanas. Si no conseguimos arriendo antes del 15 de febrero, nos vamos un mes a un Airbnb mientras seguimos buscando.

Colegio: elegir colegio para los niños (idealmente antes del 10 de enero) y matricularlos; las matrículas cierran el 15 de enero y para matricular necesitamos los certificados de notas y de traslado. Después, comprar uniformes y útiles antes de marzo.

Trabajo: sigo en la misma empresa, pero en remoto. Tengo que avisar con un mes de anticipación a la mudanza y firmar un anexo de contrato.

Departamento actual: el contrato termina el 31 de marzo y hay que avisar al dueño con 60 días de anticipación que no renovamos. Lo entregamos después de la mudanza, antes del 31 de marzo, y la garantía la devuelven entre una semana y un mes después.

Mudanza: ya tenemos dos cotizaciones de empresas y falta una. Hay que reservar con tres semanas de anticipación, vender o regalar los muebles que no caben (a más tardar una semana antes) y embalar durante la última semana.

Al llegar: trasladar la luz, el agua e internet (se puede pedir desde dos semanas antes y debería estar listo el día de la mudanza) y hacer el cambio de domicilio dentro del primer mes.

Organízalo en tres pestañas: Hogar (nuevo hogar, departamento actual y mudanza), Familia (colegio y trabajo) y Trámites (departamento actual y trámites al llegar). Lo prioritario es el nuevo hogar, el colegio y la mudanza; los trámites al llegar son secundarios.`,

  'lanzamiento-app': `Somos un equipo pequeño y vamos a lanzar nuestra app de recetas en iOS y Android el martes 1 de junio de 2027 a las 10:00. Partimos el lunes 1 de febrero.

Desarrollo: quedan cuatro sprints de dos semanas, uno tras otro, desde el 1 de febrero a las 9:00. Al terminar el tercero hacemos una beta cerrada de dos semanas con 50 personas, que hay que reclutar antes de que termine ese sprint. Si la beta sale con muchos errores, agregamos un sprint extra de correcciones (dos semanas) antes de dar la versión por terminada.

Legal: redactar los términos y condiciones y la política de privacidad antes del 1 de abril. Nuestra abogada los revisa en unos días (como máximo una semana) y después se publican en la página de presentación.

Marketing: la página de presentación (landing) idealmente para el 15 de abril y un video de 30 segundos para el 15 de mayo. La campaña en redes corre durante la semana previa al lanzamiento.

Tiendas: enviar la app a revisión cuando estén listos la versión final y los textos legales, idealmente el 10 de mayo y sin falta antes del 20 de mayo. Apple se demora entre uno y siete días; Google, entre uno y tres. Si Apple la rechaza, corregimos y la volvemos a enviar. Lanzamos cuando esté aprobada en las dos tiendas.

Una semana después del lanzamiento revisamos las métricas.

Quiero dos pestañas: Producto (desarrollo, pruebas, tiendas y lanzamiento) y Negocio (legal, marketing, tiendas y lanzamiento). Desarrollo, pruebas, tiendas y lanzamiento son prioritarios; legal y marketing, normales.`,

  'postulacion-magister': `Quiero estudiar un magíster en el Reino Unido que empieza en septiembre de 2027, con beca. Empiezo a organizarme el lunes 11 de enero de 2027 y el vuelo sería el domingo 12 de septiembre a las 21:00.

Inglés: necesito 7.0 en el IELTS. Tengo que inscribirme antes de fin de enero; hay fechas de examen el 20 de febrero y el 20 de marzo (todavía no sé cuál me toca). Los resultados llegan 13 días después del examen. Si no me alcanza el puntaje, lo vuelvo a rendir.

Documentos: certificado de título y concentración de notas, que hay que traducir oficialmente (encargar la traducción antes del 1 de marzo; se demora 10 días hábiles). Para la beca también necesito un certificado de antecedentes, que dura 30 días, así que conviene pedirlo desde mediados de abril.

Cartas: dos cartas de recomendación, de mi exjefa y de mi profesor guía. Quiero pedirlas antes del 1 de febrero; suelen demorar entre una y tres semanas.

Universidades: voy a postular a tres. Las postulaciones cierran el 31 de marzo (A), el 15 de abril (B) y el 30 de abril (C), y para postular necesito las traducciones y las cartas. Cada una responde entre 2 y 8 semanas después. Con la primera respuesta ya puedo decidir qué oferta acepto; si no me aceptan en ninguna, preparo la postulación del próximo año. Una oferta condicional también sirve para la beca.

Beca: la postulación cierra el 15 de mayo y pide la carta de aceptación, los documentos y el inglés acreditado. Los resultados salen entre julio y agosto. Si me la dan, firmo el convenio; si no, pido un crédito de estudios.

Viaje: con el financiamiento asegurado pido la visa de estudiante (demora de 2 a 4 semanas), compro los pasajes y viajo. El plan está cumplido cuando tome ese vuelo.

Usa pestañas: Postulación (inglés, documentos, cartas y universidades), Dinero (financiamiento y viaje) y Viaje. Inglés, documentos, universidades y financiamiento son prioritarios; el viaje es secundario.`,

  'remodelacion-cocina': `Vamos a remodelar la cocina del departamento para dejarla abierta hacia el living, con muebles a medida. Empezamos el lunes 1 de febrero de 2027 y tiene que estar lista antes de mayo: el sábado 1 de mayo llega mi familia de visita y quiero hacerles una cena de bienvenida a las 20:00 (si la obra empezó y no ha terminado, no hay cena en casa).

Diseño: tomamos medidas y fotos, y le encargamos el plano a una arquitecta (arquitecta@estudio.ejemplo), que se demora entre una y tres semanas en mandar la propuesta. Ahí decidimos si hacemos isla o península; si es isla, hay que mover el desagüe, así que primero se cotiza ese traslado y después se aprueba el diseño.

Permiso: con el diseño aprobado se pide permiso a la administración del edificio (administracion@edificio.ejemplo). Si no responden en 10 días hábiles, se entiende aprobado.

Compras (con el diseño aprobado): los muebles a medida demoran seis semanas en fabricarse desde que se encargan. También hay que comprar el horno y la encimera (idealmente antes de fin de marzo) y la cerámica del piso, que tiene que estar antes de que empiece la obra (la tienda queda en Av. de las Industrias 1234, Santiago).

Obra: parte con la demolición del muro, en una fecha que acordamos con el maestro cuando tengamos el permiso. Al demoler vamos a saber si hay cañerías o cables dentro del muro. Las instalaciones de agua y electricidad se hacen entre 2 y 6 días después del inicio; luego el piso y, con todo comprado, los muebles y la cubierta, idealmente antes del 30 de abril.

Mientras dure la obra cocinamos en una cocina provisoria en el living, que hay que armar antes de que empiece.

Agrupa en pestañas: Obra (diseño, permiso y obra), Compras y Vida en casa. El permiso y la obra son prioritarios; la vida durante la obra es opcional.`,

  'organizar-conferencia': `Organizo la Jornada de Datos Abiertos 2027: una conferencia de un día, el viernes 15 de octubre de 2027 desde las 8:00 (unas 10 horas), para 250 personas. Empiezo el lunes 1 de marzo. Los días hábiles son de lunes a viernes y los feriados del período son el 21 de mayo, el 15 de agosto y el 18 y 19 de septiembre. Todo termina con la rendición a los patrocinadores y los videos publicados.

Sede: cotizar centros de eventos durante marzo y pedir el auditorio de la universidad, que es gratis pero confirma recién en junio (extension@universidad.ejemplo, +56 2 2345 6789). Con las cotizaciones y la respuesta de la universidad elegimos: si es la universidad, firmamos un convenio; si es el centro de eventos, guardan la fecha hasta el 15 de julio y hay que pagar la reserva a más tardar el 31 de julio.

Programa: la convocatoria a charlas está abierta todo abril. Hay que formar el comité de selección antes del 15 de abril, evaluar las propuestas durante mayo y avisar a los seleccionados sin falta antes del 15 de junio. No sabemos si vendrá la charla principal internacional: depende de que un patrocinador cubra los pasajes. La agenda se publica idealmente el 1 de agosto, con la sede confirmada.

Patrocinios (me gustaría verla en color ámbar): preparar una carpeta y enviarla a diez empresas antes de fin de abril (mejor si el sitio web ya está publicado). Responden entre 2 y 6 semanas después. Firmamos los convenios y recibimos los logos para las credenciales idealmente antes del 15 de septiembre.

Difusión: el sitio web (https://jornada.ejemplo.org) para fin de marzo. Las inscripciones se abren desde el 1 de julio, con la sede confirmada, y desde el lunes 5 de julio a las 10:00 hacemos seis publicaciones en redes, una cada dos semanas. Si se llena el cupo, abrimos una lista de espera; si no, hacemos una campaña extra con los patrocinadores. Las inscripciones cierran el 8 de octubre. Ojo con las vacaciones de invierno (del 12 al 23 de julio) y con un congreso parecido en otra ciudad el 22 de septiembre.

Logística: con la sede confirmada, contratar el catering (antes del 15 de septiembre) y el audio y la transmisión (sin falta antes del 30 de septiembre). Las credenciales se imprimen el 13 de octubre, con las inscripciones cerradas y los logos. El equipo llega a las 7:00 el día del evento para recibir al de audio.

Cierre: enviar la encuesta de satisfacción a los dos días hábiles, publicar los videos dentro de tres semanas y rendir cuentas a los patrocinadores antes del 30 de noviembre.

Separa en pestañas: Contenido (programa y difusión), Operación (sede, logística y cierre) y Finanzas (patrocinios y cierre). La sede y el programa son prioritarios; el cierre es opcional.`,

  // v0.8.3 examples of the format (one feature each)
  'bloqueo-sala': `Coordino la temporada de ensayos en la sala comunal desde el lunes 2 de noviembre de 2026. El lunes 9 de noviembre, de 9:00 a 18:00, hay una mantención eléctrica de la sala: mientras dure, ni el grupo de teatro ni el coro pueden ensayar. El grupo de teatro primero reparte el libreto y después hace el ensayo general en la sala. El coro también ensaya en la sala, pero los dos grupos nunca pueden usarla a la vez. El estreno de la temporada es cuando los dos grupos hayan ensayado. La sala es lo prioritario; el ensayo del coro es de baja prioridad.`,

  'meta-caminar': `Desde el lunes 2 de noviembre de 2026 quiero retomar la caminata: 30 minutos todos los días a las 7:00 hasta el 27 de diciembre, y me basta con cumplir cinco de los siete días de cada semana. El jueves 5 de noviembre camino a las 19:30 en vez de las 7:00. Ya caminé el 2 y el 3 de noviembre. También quiero sacar la licencia de conducir: terminar las clases de manejo y dar el examen práctico; si lo repruebo, lo vuelvo a dar, como máximo tres veces. La licencia se retira cinco días hábiles después de aprobar el examen (el 8 de diciembre es feriado). La caminata es lo más importante.`,

  'ahorro-matricula': `Quiero juntar el dinero para el curso y matricularme; empiezo el lunes 2 de noviembre de 2026. Necesito $600.000 de pie: tengo $450.000 en la cuenta, pero $50.000 están reservados para el arriendo, y pedí una beca de $200.000 que todavía no me confirman. Con la mitad del pie ya puedo reservar el cupo, y después pago la matrícula de $350.000 (cuenta cuando el pago esté confirmado). Además, para el club de lectura del curso tengo que leer 12 libros: llevo 4 en octubre y 2 en noviembre, y para entrar al club basta con haber leído la mitad.`,

  'viaje-rutas': `Queremos recorrer el sur en las vacaciones; empezamos a organizarnos el 2 de noviembre de 2026. Podemos combinar varias formas de viajar: bus, tren, auto arrendado o avión. Ya elegimos el bus y el tren, el avión lo descartamos, y todavía no decidimos si además arrendamos un auto. Para cada forma de viajar hay que comprar los pasajes (o arrendar el auto), y el transporte queda resuelto con cualquiera de ellas.`,

  'cajas-mudanza': `Tenemos que embalar la casa para la mudanza, desde el 2 de noviembre de 2026. Primero compramos cajas y cinta. Después embalamos la cocina (la loza y las ollas) y los dormitorios (la ropa de cama y, en la pieza de los niños, los juguetes). Organízalo por cajas: toda la casa, la cocina, los dormitorios y, dentro de los dormitorios, la pieza de los niños. La casa queda embalada cuando todo eso esté listo.`,

  'entrega-en-partes': `Organizo la feria del barrio desde el 2 de noviembre de 2026. Hay que pedir el permiso municipal; con el permiso, asignamos los puestos y después avisamos a los vecinos. También hay que conseguir los toldos, que necesitan el permiso. La feria parte cuando los vecinos estén avisados y tengamos los toldos. Entrégame el plan en dos partes pequeñas, aunque quepa en un solo archivo.`,

  'actualizar-sin-borrar': {
    mode: 'update',
    request: `Cambia «Archivar las boletas» por «Archivar las boletas por año». Agrega un paso «Escanear las boletas importantes» después de juntarlas. Elimina «Revisar los papeles viejos», que ya no hace falta. No toques nada más.`,
  },
};

/** The requests of every language, by example (its Spanish name) */
export const SCENARIOS_BY_LANGUAGE: Readonly<Record<ExampleLanguage, Record<string, Scenario>>> = { es: SCENARIOS, en: SCENARIOS_EN, pt: SCENARIOS_PT };
