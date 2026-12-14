# Política de privacidad del control de acceso del condominio (plataforma Vigilia)

**Versión 6.0 (borrador para revisión legal)**
**Vigente desde:** [[FECHA_VIGENCIA]]
**Marco:** Ley 19.628 sobre Protección de la Vida Privada, hoy vigente, y Ley 21.719 que la modifica, que rige desde el 15 de octubre de 2027 (Ley 21.855). Este documento está redactado para cumplir ya con la Ley 21.719.

> **Nota para revisión legal:** salvo indicación, los artículos citados corresponden al texto de la Ley 19.628 modificado por la Ley 21.719 (BCN, idNorma 1209272). La investigación se hizo con un resumen del texto consolidado; conviene cotejar cada cita con el literal antes de publicar. Mientras la Ley 21.719 no entre en vigencia, rige la Ley 19.628 original. Bajo ese régimen, el art. 4 exige autorización legal o consentimiento escrito, y no existe la base de interés legítimo con el alcance de la ley nueva. Hay que evaluar si el interés legítimo que se invoca más abajo cubre el periodo entre la publicación de esta política y el 15 de octubre de 2027. Una alternativa es fundar esos tratamientos, en el intertanto, en el reglamento de copropiedad y en los acuerdos de la asamblea.

---

## Resumen en 1 minuto

- **Quién decide sobre tus datos:** la comunidad de copropietarios del condominio [[COMUNIDAD_NOMBRE]], representada por su administración. Es el **responsable**.
- **Quién opera la plataforma:** [[OPERADOR_RAZON_SOCIAL]] opera Vigilia por encargo de la comunidad y sigue sus instrucciones. Es el **encargado**.
- **Qué datos se tratan:**
  - tu identificación y contacto;
  - tu unidad y tus vehículos;
  - las visitas;
  - las imágenes de las cámaras del acceso y de los espacios comunes;
  - las patentes que lee el sistema;
  - la conversación con la asistente de voz;
  - los registros de seguridad.
- **Tu rostro:** solo se registra si tú lo autorizas aparte. Es opcional y solo para mayores de 18 años. En las cámaras donde el condominio activa la comparación, el sistema procesa el rostro de todas las personas que cruzan. A quien no registró su rostro no se le guarda el código del rostro (sección 13).
- **Para qué:** administrar el condominio, controlar el acceso y cuidar la seguridad. No se venden datos, no se usan para publicidad y no se usan para entrenar sistemas de inteligencia artificial sin tu autorización.
- **Fuera de Chile:** algunos datos se tratan en Alemania (servidores), Estados Unidos (inteligencia artificial y correo) y donde esté el almacenamiento de imágenes. Se detalla en la sección 6.
- **Cuánto tiempo:** imágenes, {{retention.images}} días; visitas y registros de acceso, {{retention.visits}} días; auditoría, {{retention.audit}} días. La tabla completa está en la sección 7.
- **Tus derechos:** acceso, rectificación, supresión, oposición, portabilidad, bloqueo, no quedar sujeto a decisiones solo automatizadas y revocar tu consentimiento. Escribe a [[CORREO_PRIVACIDAD]]. Ejercerlos es gratis. La respuesta llega en {{rightsResponseDays}} días corridos, prorrogables una vez por otros 30. Si no te responden o no estás de acuerdo, puedes reclamar ante la Agencia de Protección de Datos Personales.

---

## 1. Quién es el responsable y cómo contactarlo (art. 14 ter b y c)

| | |
|---|---|
| **Responsable del tratamiento** | Comunidad de copropietarios del condominio [[COMUNIDAD_NOMBRE]], RUT [[COMUNIDAD_RUT]], domicilio [[COMUNIDAD_DOMICILIO]] |
| **Representante** | [[ADMINISTRADOR_NOMBRE]], administrador del condominio |
| **Contacto de privacidad** | [[CORREO_PRIVACIDAD]]. También puedes pedirlo presencialmente en la administración o en la conserjería. |
| **Delegado de protección de datos** | [[DELEGADO_PROTECCION_DATOS]], si se designa. Si no se designa, la administración atiende todas las consultas por el correo de contacto. |
| **Encargado del tratamiento (operador de la plataforma)** | [[OPERADOR_RAZON_SOCIAL]], RUT [[OPERADOR_RUT]], domicilio [[OPERADOR_DOMICILIO]], correo [[OPERADOR_CORREO]] |

**Qué significa cada rol:**

- **La comunidad es el responsable.** Decide para qué y cómo se usan los datos: qué cámaras se instalan, qué funciones se activan y qué plazos rigen dentro de lo que permite la ley.
- **[[OPERADOR_RAZON_SOCIAL]] es el encargado.** Provee la plataforma tecnológica Vigilia y trata los datos solo por cuenta de la comunidad, según sus instrucciones y según el contrato de encargo (art. 15 bis; ver `04-contrato-de-encargo-de-tratamiento.md`). No puede usar los datos para fines propios ni comunicarlos a terceros fuera de lo que se describe aquí.
- **El encargado como responsable.** [[OPERADOR_RAZON_SOCIAL]] solo actúa como responsable respecto de los datos que necesita para administrar su relación con la comunidad: los datos de contacto del administrador y la facturación. Esos datos se rigen por las condiciones del servicio (`03-condiciones-del-servicio-para-condominios.md`).

> **Nota para revisión legal:** confirmar que la comunidad de copropietarios, representada por el administrador (Ley 21.442), puede ser responsable del tratamiento. La alternativa es que lo sea el administrador como persona o la empresa administradora. Confirmar también qué entidad legal será [[OPERADOR_RAZON_SOCIAL]]. Hoy el proyecto lo desarrollan personas naturales en el marco de una tesis; si el operador es una persona natural, revisar el impacto en las condiciones del servicio y en la responsabilidad.

## 2. A quién se aplica esta política

Esta política se aplica a todas las personas cuyos datos trata el control de acceso del condominio:

- **Residentes** (copropietarios, arrendatarios y ocupantes) con cuenta en la aplicación, y los integrantes de su hogar.
- **Visitas, proveedores y repartidores** que ingresan al condominio, hablan con la asistente de voz o son registrados por un residente.
- **Personal del condominio** (administración, conserjería, guardias y comité) que usa la aplicación.
- **Cualquier persona** que pase frente a las cámaras del acceso o de los espacios comunes.

## 3. Qué datos tratamos (art. 14 ter d)

| Categoría | Datos | De quién |
|---|---|---|
| Identificación | Nombre, RUT, edad declarada, foto de perfil (si la subes) | Residentes, personal, visitas |
| Contacto | Correo electrónico y teléfono | Residentes, personal, visitas |
| Residencia | Unidad, grupo familiar, rol en el hogar (titular o integrante), vehículos (patente, marca, modelo y color) | Residentes |
| Visitas | Nombre, RUT, teléfono, patente, motivo, fechas y código QR de la visita | Visitas |
| Imagen | Video de las cámaras del acceso y de los espacios comunes; fotos de las alertas de seguridad; recortes y fotos completas de patentes; foto de quien cruza una puerta con registro de personas y, si se activa, el recorte de su rostro | Cualquier persona frente a las cámaras |
| Rostro (dato sensible) | Si lo autorizas: un código numérico del rostro y un recorte pequeño por cada toma, y la constancia de tu autorización. Donde se activa la comparación: el resultado de comparar el rostro de quien cruza (sección 13) | Residentes mayores de 18 que lo autorizan; personas que cruzan una cámara con comparación |
| Voz y conversación | Lo que dices a la asistente de voz del citófono o del kiosko, procesado en tiempo real. El audio no se guarda. | Visitas |
| Registros de acceso | Ingresos y salidas, patentes leídas, intentos de acceso y su motivo, aprobaciones, aperturas del portón y de la puerta, notificaciones, cada una con fecha y hora | Residentes y visitas |
| Solicitudes del hogar | RUT, nombre, correo, teléfono y edad de la persona que el titular del hogar pide sumar, y el resultado de la solicitud | Personas invitadas a un hogar |
| Datos técnicos y de seguridad | Dirección IP y navegador en el registro de auditoría; dispositivos registrados para recibir notificaciones; sesión iniciada | Usuarios de la aplicación |

**Datos sensibles.** Solo el rostro se trata como dato sensible (biométrico; arts. 16 y 16 ter). La voz no se usa para identificar a nadie. No tratamos datos de salud, origen étnico, opiniones políticas, religión ni vida sexual. No pedimos datos financieros a residentes ni visitas.

## 4. Para qué usamos los datos y con qué base legal (art. 14 ter d; arts. 12, 13 y 16)

| N.° | Finalidad | Datos | Titulares | Base de licitud | Quién recibe los datos |
|---|---|---|---|---|---|
| 4.1 | Llevar el registro de residentes, hogares, unidades y vehículos | Identificación, contacto, residencia | Residentes | Obligación legal del administrador de llevar el registro de copropietarios, arrendatarios y ocupantes (art. 9 de la Ley 21.442) y reglamento de copropiedad (art. 13 b) | Administración; encargado y sus subencargados de servidores |
| 4.2 | Dar las funciones de la aplicación: avisos, invitar a tu hogar, registrar visitas, abrir el acceso desde el teléfono | Identificación, contacto, residencia, visitas, registros | Residentes (los datos de las visitas, ver la nota bajo la tabla) | Ejecución de las condiciones de uso que aceptas al crear tu cuenta (art. 13 c; `02-terminos-y-condiciones-de-uso.md`) | Administración, conserjería; encargado; Resend (correo); servicios de push |
| 4.3 | Abrir el portón a vehículos de residentes por su patente | Patente, imagen del vehículo, registros | Residentes | Ejecución de las condiciones de uso e interés legítimo en la seguridad (art. 13 c y d) | Administración, conserjería; encargado |
| 4.4 | Leer la patente de vehículos de visitas y de vehículos no registrados | Patente, imagen del vehículo, registros | Visitas y cualquier conductor | Interés legítimo en el control de acceso, con aviso visible en el acceso (art. 13 d) | Administración, conserjería; encargado |
| 4.5 | Atender a las visitas con la asistente de voz y registrar la visita | Voz, conversación, datos de la visita | Visitas | Interés legítimo en operar el control de acceso, con aviso antes de la conversación (art. 13 d) | Residente visitado, conserjería; encargado; OpenAI |
| 4.6 | Videovigilancia de los espacios comunes y detección de situaciones de riesgo (intrusión, merodeo) | Imagen, fotos de alertas | Cualquier persona frente a las cámaras | Interés legítimo en la seguridad del condominio (art. 13 d), con la ponderación de la evaluación de impacto (la evaluación de impacto (documento interno de la comunidad)) | Administración, conserjería; encargado; OpenAI (análisis de la imagen de la alerta) |
| 4.7 | Contar quién entra y quién sale por una puerta (registro de personas), solo si la administración lo activa en la cámara | Foto del paso, dirección y hora; recorte del rostro solo si se activa | Personas que cruzan esa puerta | Interés legítimo en la seguridad y el control de acceso, con aviso visible (art. 13 d) | Administración, conserjería; encargado |
| 4.8 | Registrar tu rostro para que el sistema pueda reconocerte en el acceso | Rostro (dato sensible) | Residentes mayores de 18 que lo autorizan | Tu consentimiento expreso, separado y revocable (arts. 12, 16 y 16 ter; `05-autorizacion-tratamiento-biometrico.md`) | Administración con permiso de revisión; soporte del encargado |
| 4.9 | Comparar el rostro de quien cruza una puerta con los rostros registrados, en modo de prueba, solo donde la administración lo activa | Rostro (dato sensible), foto del paso | Quien registró su rostro y quien no | Para quien registró su rostro: su consentimiento expreso. Para el resto: ver la sección 13. | Administración con permiso de revisión; soporte del encargado |
| 4.10 | Registro de auditoría y seguridad del sistema | IP, navegador, acciones | Usuarios de la aplicación | Interés legítimo en la seguridad y la trazabilidad (art. 13 d) y deber de seguridad (art. 14 quinquies) | Administración; encargado |
| 4.11 | Atender tus solicitudes de derechos y cumplir obligaciones legales | Los necesarios para la solicitud | Cualquier titular | Obligación legal (art. 13 b) | Administración; encargado; autoridades si una ley o un tribunal lo exige |

**Datos de las visitas que registra un residente.** El nombre, RUT, teléfono y patente de una visita no forman parte del contrato con el residente: se tratan por el interés legítimo de la comunidad en controlar quién entra al condominio (art. 13 d). La visita recibe la información de esta política por medio del correo con su código QR y de los avisos del acceso (`06-avisos-y-carteles.md`).

**Interés legítimo.** Cuando la base es el interés legítimo, la comunidad ponderó su interés en la seguridad de las personas y de los bienes del condominio frente a tus derechos. Las medidas que hacen proporcional ese tratamiento son:

- cámaras solo en accesos y espacios comunes, nunca hacia el interior de las viviendas;
- plazos cortos de conservación;
- acceso restringido por rol;
- carteles de aviso;
- ninguna decisión negativa sin una persona.

La ponderación consta en la evaluación de impacto (la evaluación de impacto (documento interno de la comunidad)) y, cuando corresponda, en el acuerdo de la asamblea o del comité que aprobó el sistema. Puedes oponerte a estos tratamientos por motivos de tu situación particular (sección 9).

**Lo que no hacemos:**

- No vendemos, arrendamos ni cedemos tus datos.
- No los usamos para publicidad ni para perfilar tus hábitos con fines comerciales.
- No los usamos para entrenar ni ajustar sistemas de inteligencia artificial sin tu autorización.
- No los usamos para fines distintos de los descritos.

**Investigación y mejora.** El encargado puede evaluar la precisión del sistema (por ejemplo, la lectura de patentes) para mejorar el servicio al condominio. Para hacerlo necesita:

- autorización escrita de la administración;
- una finalidad y un plazo definidos;
- guardar el material cifrado;
- borrarlo al terminar.

Cualquier imagen que se publique en un informe o trabajo académico se anonimiza: rostros y patentes difuminados.

> **Nota para revisión legal (base de 4.1):** confirmar que el art. 9 de la Ley 21.442 (registro de copropietarios, arrendatarios y ocupantes) cubre los datos que pide la aplicación (RUT, correo, teléfono, edad, vehículos). Lo que exceda el registro legal quedaría cubierto por la ejecución de las condiciones de uso (art. 13 c).

> **Nota para revisión legal (interés legítimo en el intertanto):** ver la nota de la cabecera. Bajo la Ley 19.628 vigente hasta el 15 de octubre de 2027 no existe la causal de interés legítimo con el alcance actual. Se recomienda respaldar la videovigilancia, la lectura de patentes y el registro de personas con un acuerdo de asamblea o del comité que conste por escrito.

> **Nota para revisión legal (investigación y tesis):** el operador ha usado grabaciones reales del acceso para calibrar el lector de patentes y el reconocimiento facial, en el marco de una tesis. Validar si ese uso es compatible con la finalidad original (art. 3 b) con autorización escrita del responsable y anonimización. La otra posibilidad es que el operador pase a ser responsable de ese tratamiento, y entonces necesitaría su propia base legal.

## 5. Destinatarios y encargados (art. 14 ter d y h)

Dentro del condominio, cada persona ve solo lo que su rol permite y solo en su condominio:

- **Administración:** ve los datos de residentes, visitas, registros, imágenes y alertas; los resultados de la comparación de rostros, solo con un permiso especial.
- **Conserjería y guardias:** ven las visitas, los registros de acceso, las cámaras en vivo y las alertas. No ven los resultados de la comparación de rostros.
- **Residentes:** ven sus propios datos, los de su hogar y las visitas que crearon. Reciben avisos de sus visitas sin datos de otros residentes.

El encargado, [[OPERADOR_RAZON_SOCIAL]], trata los datos para prestar el servicio y dar soporte. Para eso usa estos subencargados, que tratan datos solo para prestar su servicio:

| Subencargado | País | Qué hace | Qué datos recibe |
|---|---|---|---|
| netcup GmbH | Alemania (Núremberg) | Servidores donde funcionan la aplicación, la base de datos y la recepción del video de las cámaras | Todos los datos del sistema, incluidos los códigos del rostro, con conexiones cifradas |
| Cloudflare, Inc. (servicio R2) | [[REGION_ALMACENAMIENTO_IMAGENES]] | Almacenamiento privado de imágenes: alertas, fotos de pasos, patentes, fotos de perfil y recortes del rostro de quien lo autoriza. Las imágenes no tienen enlaces públicos: solo se ven dentro de la aplicación, con sesión y según el rol. | Imágenes |
| OpenAI, L.L.C. | Estados Unidos | Procesa en tiempo real la voz y la transcripción de la conversación con la asistente, analiza la imagen de las alertas de seguridad y opera el agente de texto del sistema | Voz, transcripción, datos que entrega la visita, imágenes de las alertas |
| Resend (Plus Five Five, Inc.) | Estados Unidos | Envía los correos del sistema: avisos, activación de cuenta, recuperación de contraseña y el código QR de la visita | Correo, nombre y datos de la visita o de la cuenta |
| Tailscale Inc. | Estados Unidos | Red privada cifrada entre el equipo instalado en la conserjería y el servidor. El video viaja cifrado de punta a punta: Tailscale no puede verlo. | Solo metadatos de conexión: equipos, direcciones IP y horarios |
| Servicios de notificaciones del navegador (Google, Apple o Mozilla, según tu equipo) | Estados Unidos | Entregan las notificaciones a tu teléfono o computador si las activas | La notificación, cifrada, y datos técnicos del dispositivo |
| Google Fonts (Google LLC) y rsms.me | Estados Unidos y otros | Entregan las fuentes tipográficas al abrir la aplicación | Tu dirección IP y datos técnicos del navegador |

**OpenAI:**

- Conserva sus propios registros de monitoreo de abuso hasta {{aiAbuseLogDays}} días.
- Su servicio de voz en tiempo real no admite retención cero.
- No usa los datos enviados por su API para entrenar sus modelos, según sus condiciones de API.

**Lo que se procesa en tu propio equipo.** La guía para encuadrar el rostro al registrarlo se ejecuta en tu teléfono, sin enviar imágenes a terceros.

**Autoridades.** Fuera de estos casos, los datos solo se comunican a una autoridad cuando una ley o una resolución judicial lo exige. Por ejemplo, las imágenes de un delito se entregan a Carabineros, a la PDI o al Ministerio Público cuando lo requieren conforme a la ley.

> **Nota para revisión legal:** el acuerdo de tratamiento de datos (DPA) de OpenAI todavía no está aceptado ni firmado. Los de Cloudflare, Resend, netcup y Tailscale aún no se revisan. Hay que formalizarlos antes de publicar esta versión. La afirmación de que OpenAI no entrena con datos de la API proviene de sus condiciones públicas; verificarla al firmar el DPA. Confirmar también la razón social exacta de cada proveedor.

## 6. Transferencias internacionales (art. 14 ter h; arts. 27 y 28)

Algunos datos se tratan fuera de Chile:

| Destino | Proveedor | Datos | Garantía |
|---|---|---|---|
| Alemania (Unión Europea) | netcup | Base de datos completa, incluidos los códigos del rostro y los resultados de la comparación | Contrato de encargo con cláusulas de protección de datos; el proveedor está sujeto al Reglamento General de Protección de Datos de la UE |
| [[REGION_ALMACENAMIENTO_IMAGENES]] | Cloudflare R2 | Imágenes | Cláusulas contractuales del acuerdo de tratamiento de datos del proveedor |
| Estados Unidos | OpenAI | Voz, transcripción, datos de la visita, imágenes de alertas | Cláusulas contractuales del acuerdo de tratamiento de datos del proveedor |
| Estados Unidos | Resend | Correo y datos del aviso | Cláusulas contractuales del acuerdo de tratamiento de datos del proveedor |
| Estados Unidos | Tailscale | Metadatos de conexión | Cláusulas contractuales del acuerdo de tratamiento de datos del proveedor |
| Estados Unidos y otros | Servicios push y de fuentes | Datos técnicos y dirección IP | Condiciones del proveedor; datos mínimos |

La Agencia de Protección de Datos Personales aún no publica la lista de países con un nivel adecuado de protección ni las cláusulas tipo. Cuando lo haga, se revisarán estas garantías y se actualizará esta sección.

> **Nota para revisión legal:** a diciembre de 2026 no hay lista de países adecuados ni cláusulas tipo de la Agencia (arts. 27 y 28). Revisar:
> - si las cláusulas de cada proveedor bastan como garantía, o si conviene apoyar las transferencias a EE.UU. en otra causal del art. 28;
> - si la transferencia a Alemania puede presumirse adecuada antes de la decisión de la Agencia;
> - la región del bucket de Cloudflare, que no está confirmada. Si se fija en la jurisdicción UE, se simplifica.

## 7. Cuánto tiempo conservamos los datos (art. 14 ter i; art. 3 c)

Los datos se guardan solo el tiempo necesario. Al vencer cada plazo, el sistema los borra o los anonimiza de forma automática, todos los días. Los registros en curso no se tocan hasta que terminan; por ejemplo, una visita activa o una decisión pendiente.

| Dato | Plazo | Desde | Al vencer |
|---|---|---|---|
| Imágenes: recortes y fotos de patentes, fotos de alertas, fotos de pasos (incluido el recorte del rostro, si está activo) | {{retention.images}} días | La captura | Se borra la imagen; el registro queda sin foto |
| Fotogramas en el equipo local del lector de patentes | {{retention.lprLocalFrames}} días | La captura | Se borran |
| Datos de la visita (nombre, RUT, teléfono, patente, motivo y QR) | {{retention.visits}} días | El término de la visita | Se anonimizan |
| Conversaciones con la asistente (datos de la visita y registro de la llamada) | {{retention.conciergeSessions}} días | El término de la llamada | Se anonimizan |
| Audio de las llamadas | No se guarda | — | Se procesa en tiempo real |
| Registros de acceso (patentes leídas, intentos y su motivo, pasadas de vehículos) | {{retention.accessLogs}} días | El registro | Se anonimizan; quedan solo estadísticas |
| Alertas de seguridad y su análisis | {{retention.anomalies}} días | El evento | Se borran |
| Registro de personas en la puerta (hora, dirección y cámara) | {{retention.pedestrianLog}} días | El paso | Se borra |
| Resultado de la comparación de rostros | {{retention.faceComparison}} días | El paso | Se borra junto con la foto del paso; si revocas tu autorización, de inmediato |
| Notificaciones | {{retention.notifications}} días | El envío | Se borran |
| Solicitudes de aprobación de la asistente | {{retention.pendingActions}} días | Su creación | Se borran, salvo las pendientes |
| Solicitudes para sumar a una persona al hogar (rechazadas, canceladas o vencidas) | {{retention.invitationsClosed}} días | La decisión | Se borran los datos de la persona invitada |
| Solicitudes para sumar a una persona al hogar (aprobadas) | {{retention.invitationsApproved}} días | La decisión | Se borran los datos de la solicitud; quedan en la cuenta creada |
| Registro de auditoría (quién actuó, IP y navegador) | {{retention.audit}} días | El registro | Se borra |
| Registros técnicos del servidor (con teléfonos y patentes enmascarados) | {{retention.systemLogs}} días | El registro | Se borran |
| Cuenta dada de baja | {{retention.disabledUsers}} días | La baja | Se anonimiza la cuenta y se borran sus vehículos y su foto |
| Registro de tu rostro | Mientras dure tu autorización, con un máximo de {{retention.faceInactive}} días sin actividad | La última actividad | Se borran códigos y recortes |
| Dirección IP y navegador de una autorización de rostro revocada | {{retention.faceConsentEvidence}} días | La revocación | Se borran; si pides la supresión, de inmediato |
| Sesiones y enlaces de activación o recuperación | Hasta su vencimiento | — | Se borran |
| Datos de tu cuenta de residente (perfil, hogar, vehículos) | Mientras la cuenta esté activa | — | Ver "cuenta dada de baja" |

**Otras reglas de conservación:**

- **Red de seguridad del almacenamiento.** Si un borrado falla, el almacenamiento de imágenes elimina por sí solo toda imagen de las cámaras (patentes, alertas y pasos) con más de {{r2LifecycleDays}} días. Esta regla no alcanza las fotos de perfil ni los recortes del registro del rostro, que siguen sus propios plazos.
- **Copias de respaldo.** Las copias de respaldo de la base de datos se conservan [[PLAZO_RESPALDOS]]. Pueden contener datos ya borrados del sistema hasta que la copia caduque, y no se usan para ningún otro fin.
- **Conservación excepcional.** Un dato puede conservarse más tiempo solo si una ley lo exige, o si se necesita como evidencia de un incidente o reclamo en curso o para entregarlo a una autoridad. En ese caso queda bloqueado para otros usos.

> **Nota para revisión legal:** el plazo de las copias de respaldo no está definido; se recomienda fijarlo (por ejemplo, 30 días) antes de publicar. La ley no fija plazos para las imágenes. Los 30 días siguen la recomendación del Oficio CPLT 2309/2017, dirigido a municipalidades, que se usa como referencia.

## 8. Cómo protegemos los datos (art. 14 ter e; art. 14 quinquies)

- Control de acceso por rol y por condominio: cada persona ve y hace solo lo que su rol permite, y solo en su condominio.
- Conexiones cifradas (HTTPS/TLS). El video entre la conserjería y el servidor viaja por un túnel cifrado.
- Imágenes en un almacenamiento privado, sin enlaces públicos, entregadas solo a usuarios con sesión y permiso.
- Cifrado de las credenciales de las cámaras guardadas en el sistema.
- Registro de auditoría de las acciones relevantes, con quién actuó, su dirección IP y su navegador. Los demás datos personales de los cambios se ocultan.
- Límite de intentos en el inicio de sesión y en los servicios públicos.
- Registros técnicos sin nombres ni RUT, con teléfonos y patentes enmascarados.
- Borrado y anonimización automáticos según los plazos de la sección 7.
- Compromiso de confidencialidad del personal que accede a los datos (`07-compromiso-de-confidencialidad-del-personal.md`).

Ningún sistema es infalible. Si ocurre una vulneración de seguridad que afecte tus datos:

- el encargado avisa a la administración;
- la administración la informa a la Agencia de Protección de Datos Personales sin dilaciones indebidas (art. 14 sexies);
- si la vulneración afecta datos sensibles (como el rostro), datos de menores de 14 años o datos económicos, también te avisa a ti, en un lenguaje claro, con lo que pasó y lo que puedes hacer.

El procedimiento está en el protocolo interno de brechas y derechos.

## 9. Tus derechos y cómo ejercerlos (art. 14 ter f y k; arts. 4 a 11 y 8 bis)

| Derecho | En qué consiste |
|---|---|
| Acceso | Saber si se tratan tus datos, cuáles, para qué, con quién se comparten, de dónde se obtuvieron y por cuánto tiempo se guardan |
| Rectificación | Corregir datos inexactos, desactualizados o incompletos |
| Supresión | Pedir que se borren tus datos cuando ya no son necesarios, revocaste tu consentimiento, te opusiste con éxito o se trataron sin base legal |
| Oposición | Oponerte a un tratamiento basado en el interés legítimo, por motivos de tu situación particular |
| Portabilidad | Recibir tus datos en un formato estructurado, de uso común y lectura automática |
| Bloqueo | Pedir que se suspenda temporalmente el tratamiento mientras se resuelve una solicitud de rectificación, supresión u oposición. Se responde en 2 días hábiles. |
| Decisiones automatizadas | No quedar sujeto a una decisión basada solo en un tratamiento automatizado que te afecte de forma significativa. Puedes pedir que una persona la revise, dar tu punto de vista y pedir una explicación (sección 12). |
| Revocar tu consentimiento | Retirar en cualquier momento la autorización que diste (por ejemplo, la del rostro), sin dar razones y por un medio tan simple como el que usaste para darla. La revocación no afecta lo tratado antes de ella. |

**Cómo ejercerlos:**

1. Escribe a [[CORREO_PRIVACIDAD]] o preséntate en la administración. Indica tu nombre, el derecho que quieres ejercer y un dato que permita encontrar tus registros, como tu RUT o una patente.
2. Se te puede pedir que acredites tu identidad, para no entregar tus datos a otra persona.
3. La respuesta llega en un plazo de {{rightsResponseDays}} días corridos, prorrogable una vez por otros 30. Si se prorroga, se te avisa con el motivo.
4. Ejercer tus derechos es gratuito.

**Si tienes cuenta de residente,** puedes hacer varias cosas tú mismo desde Mi perfil:

- **Descargar tus datos** en Privacidad y mis datos → Descargar mis datos (acceso y portabilidad). El archivo incluye:
  - tu perfil: nombre, RUT, correo y teléfono;
  - tu grupo familiar y tu unidad;
  - tus vehículos;
  - las visitas que creaste;
  - las solicitudes para sumar personas a tu hogar;
  - tus notificaciones;
  - tus autorizaciones de rostro y tus tomas activas, sin imágenes ni códigos;
  - los pasos en que el sistema te propuso o un administrador te confirmó.
- **Pedir lo que el archivo no incluye.** Los registros de acceso y de patentes, las conversaciones con la asistente, las imágenes y la auditoría se piden por correo.
- **Corregir tus datos de contacto** en Información personal.
- **Revocar la autorización de tu rostro** en Reconocimiento en el acceso.

**Imágenes de las cámaras.** Si pides una copia de imágenes en que apareces, se entrega con las demás personas difuminadas.

**Límites.** Un derecho puede limitarse solo en los casos que la ley permite. Por ejemplo, si borrar un dato impide cumplir una obligación legal, o si los datos se necesitan para una investigación penal en curso. Si se rechaza tu solicitud, se te explican los motivos.

## 10. Reclamo ante la Agencia (art. 14 ter g)

Si no recibes respuesta dentro del plazo o no estás de acuerdo con ella, puedes reclamar ante la **Agencia de Protección de Datos Personales**. El plazo es de 30 días hábiles desde la respuesta o desde que venció el plazo para darla. Mientras la Ley 21.719 no entre en vigencia, puedes recurrir a los tribunales de justicia según la Ley 19.628.

> **Nota para revisión legal:** la Agencia no está instalada a diciembre de 2026. Confirmar la vía vigente bajo la Ley 19.628 (acción de habeas data ante el juez de letras en lo civil, art. 16 original) y el plazo de reclamo ante la Agencia (art. 41).

## 11. De dónde obtenemos los datos (art. 14 ter j)

- **De ti:** al crear tu cuenta, registrar tus vehículos o tu rostro, o hablar con la asistente.
- **De la administración:** al dar de alta a residentes y unidades, desde el registro de copropietarios.
- **Del titular de tu hogar:** si te pidió sumar a su hogar; esa solicitud la aprueba la administración.
- **Del residente que registró tu visita:** tu nombre, RUT, teléfono o patente. Si recibes un correo con el código QR de tu visita, es por eso.
- **De las cámaras y del lector de patentes** del acceso y de los espacios comunes.

## 12. Decisiones automatizadas (art. 14 ter l; art. 8 bis)

| Sistema | Qué decide | Cómo funciona |
|---|---|---|
| Lector de patentes | Abre el portón de forma automática solo a vehículos registrados y autorizados | Compara la patente leída con las patentes autorizadas del condominio. Si no reconoce un vehículo, no lo rechaza de forma definitiva: avisa a un residente o a la conserjería, que decide. |
| Asistente de voz | No aprueba ni niega visitas | Toma los datos, avisa al residente y es el residente quien decide. Si no puede resolver, te deriva a una persona. |
| Detección de alertas | No decide nada sobre ninguna persona | Marca una situación de posible riesgo para que la revise una persona |
| Comparación de rostros | No produce efectos sobre ti | No abre puertas ni portones, no avisa a nadie y no decide nada. Su resultado solo lo ven la administración con permiso de revisión y el soporte del encargado. Si algún día llegara a abrir accesos o a tener otro efecto, se publicará una versión nueva de esta política y se pedirá una nueva autorización. |

Una negativa nunca es definitiva sin una persona: el residente o la conserjería tienen la última palabra, y el citófono siempre está disponible. Puedes pedir que una persona revise cualquier decisión, dar tu punto de vista y pedir una explicación.

## 13. Reconocimiento facial: solo con tu autorización (arts. 16 y 16 ter)

### Registrar tu rostro

- **Es opcional y solo para mayores de 18 años.** Se autoriza en un paso aparte, distinto de aceptar esta política, con el texto de `05-autorizacion-tratamiento-biometrico.md`. Si no lo autorizas, todo lo demás funciona igual.
- **Qué se guarda.** Por cada toma, un código numérico del rostro, que no permite reconstruir la foto, y un recorte pequeño del rostro. La foto original no se guarda. También se guarda tu autorización: la fecha, la versión del texto, tu edad registrada, la dirección IP y el navegador.
- **Dónde.** Los códigos están en la base de datos, en Alemania. Los recortes están en el almacenamiento de imágenes ([[REGION_ALMACENAMIENTO_IMAGENES]]).
- **Por cuánto tiempo.** Mientras dure tu autorización, y como máximo {{retention.faceInactive}} días sin actividad registrada. Si revocas, se borran de inmediato tus códigos, tus recortes y los resultados de comparación asociados a ti. Lo mismo pasa si tu cuenta se da de baja o se anonimiza.
- **Constancia.** Al revocar, se conserva la constancia de la autorización marcada como revocada, sin códigos ni recortes. La IP y el navegador se conservan hasta {{retention.faceConsentEvidence}} días después de revocar.

### Comparar rostros en el acceso (modo de prueba)

Cuando la administración la activa en una cámara de acceso peatonal, el sistema compara el rostro de cada persona que cruza con los rostros registrados. Hoy funciona en modo de prueba:

- el resultado solo lo ven la administración con permiso de revisión y el soporte del encargado;
- un administrador confirma a mano quién era;
- no abre puertas, no avisa a nadie y ni los conserjes ni los residentes ven el resultado;
- cada lectura y cada confirmación quedan en la auditoría.

**Si cruzas por esa cámara y no registraste tu rostro.** El sistema procesa también tu rostro, porque no hay forma de saber antes de comparar si alguien está registrado. El código de tu rostro se calcula en memoria, se compara y se descarta, sin guardarse. Lo único que queda junto al registro del paso es:

- que no hubo identificación;
- el motivo;
- un número de parecido.

Eso queda sin tu nombre ni vínculo con ninguna persona, y se borra con la foto del paso a los {{retention.images}} días. Esas puertas tienen un cartel que lo avisa (`06-avisos-y-carteles.md`).

### Otros tratamientos relacionados con el rostro

- **Control de duplicados.** Para detectar registros repetidos, la administración puede ver si dos cuentas registraron rostros muy parecidos. Solo ve los nombres de las dos cuentas, su unidad y su hogar, y un número de parecido, nunca imágenes ni códigos.
- **Registro de personas y recorte del rostro.** Si la administración activa el registro de personas en una puerta, se guarda la foto, la dirección y la hora de cada paso. Puede guardarse además un recorte del rostro para que la foto sea útil al revisar el paso. Sin la comparación activada, eso no identifica a nadie ni crea una plantilla biométrica.
- **Voz.** La voz no se usa para identificar a nadie.

> **Nota para revisión legal (punto crítico):** la comparación en modo de prueba procesa el rostro de personas que **no** dieron su consentimiento: visitas, proveedores y residentes no registrados. Calcular un código biométrico para compararlo es tratamiento de un dato sensible (art. 16 ter), aunque sea transitorio y no se guarde. El art. 16 exige consentimiento expreso salvo causales específicas, y no está claro que alguna cubra este caso. Además, el monitoreo sistemático de una zona de acceso con datos sensibles exige evaluación de impacto previa (art. 15 ter). Hoy la función está **encendida en producción** en una cámara, para pruebas. Opciones a evaluar:
> - (a) suspender la comparación para no registrados hasta tener una opinión jurídica, lo que exige un cambio técnico porque hoy no es posible saber quién está registrado sin comparar;
> - (b) limitarla a una sola puerta, con cartel visible, por un periodo corto y con voluntarios informados;
> - (c) fundarla en otra causal del art. 16, si el abogado la encuentra.
>
> Mientras tanto, el texto de esta sección describe la realidad sin afirmar una base legal.

## 14. Niños, niñas y adolescentes (art. 16 quáter)

- **Cuentas.** Solo se crean cuentas para personas de 16 años o más. Los datos de una persona de 16 o 17 años los entrega ella misma o el titular de su hogar, con la aprobación de la administración, y se tratan atendiendo a su interés superior.
- **Rostro.** El registro del rostro es solo para mayores de 18 años. Si la edad registrada de una persona baja de 18, su autorización se revoca y su rostro se borra.
- **Cámaras.** Las cámaras captan a todas las personas que pasan, incluidos niños. Sus imágenes se tratan con las mismas reglas y plazos que las demás. La comparación de rostros no guarda el código de nadie que no lo haya registrado.
- **Menores de 14 años.** No registramos a sabiendas datos de menores de 14 años salvo su imagen en las cámaras. Si una visita menor de edad es registrada por un residente, el residente debe contar con la autorización de quien la tiene a su cuidado.

> **Nota para revisión legal:** revisar si la captación de menores en cámaras de espacios comunes requiere alguna medida adicional bajo el art. 16 quáter. Revisar también si basta la declaración del residente para registrar a una visita menor de edad.

## 15. Cookies y almacenamiento en tu equipo

La aplicación no usa cookies de publicidad ni de seguimiento, ni herramientas de analítica de terceros. Solo usa lo necesario para funcionar:

- **Una cookie de sesión** que mantiene tu sesión iniciada de forma segura. Es indispensable y se borra al cerrar sesión o al vencer.
- **Almacenamiento local del navegador** para recordar preferencias (por ejemplo, el tema claro u oscuro) y el estado de la aplicación.
- **Un service worker** que permite instalar la aplicación y recibir notificaciones, solo si tú las activas. Puedes desactivarlas en tu equipo cuando quieras.

> **Nota para revisión legal:** Chile no tiene una regla específica de cookies. Como son solo técnicas, se informan sin pedir consentimiento, en virtud del principio de transparencia (art. 3).

## 16. Cambios a esta política

- **Publicación.** Cada versión se publica en esta página con su número y su fecha de vigencia.
- **Cambios relevantes.** Si un cambio es relevante (un tratamiento nuevo, un proveedor nuevo o una finalidad distinta), se te avisa en la aplicación y por los canales del condominio, y se te pide que leas y aceptes la versión nueva al entrar.
- **Si no la aceptas,** puedes descargar tus datos y pedir la baja de tu cuenta.
- **Consentimiento.** Ningún cambio amplía el uso de tus datos sensibles sin pedirte un consentimiento nuevo.

### Historial

| Versión | Fecha | Cambio principal |
|---|---|---|
| 6.0 | [[FECHA_VIGENCIA]] | Revisión completa según la Ley 21.719: identificación del responsable y del encargado; tabla de tratamientos con base legal; subencargados con país y garantía; derechos completos; menores; cookies; brechas |
| 5.0 | 10 de diciembre de 2026 | Registro opcional del rostro y comparación en modo de prueba |
| 4.0 | 9 de diciembre de 2026 | Recorte del rostro en el registro de personas |
| 3.0 | 5 de diciembre de 2026 | Registro de personas en la puerta; Cloudflare reemplaza a Cloudinary |
