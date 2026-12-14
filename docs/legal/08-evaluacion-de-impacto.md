# Evaluación de impacto en protección de datos personales (EIPD) — Sistema Vigilia en [[COMUNIDAD_NOMBRE]]

**Versión 1.0 (borrador para revisión legal)**
**Vigente desde:** [[FECHA_VIGENCIA]]

**Marco:** Ley 19.628 sobre Protección de la Vida Privada, hoy vigente, y Ley 21.719 que la modifica, que rige desde el 15 de octubre de 2027 (Ley 21.855). Este documento está redactado para cumplir ya con la Ley 21.719.

| Campo | Valor |
|---|---|
| Responsable del tratamiento | Comunidad de copropietarios [[COMUNIDAD_NOMBRE]], representada por su administrador, [[ADMINISTRADOR_NOMBRE]] |
| Encargado del tratamiento | [[OPERADOR_RAZON_SOCIAL]], RUT [[OPERADOR_RUT]] ("Vigilia"), contacto [[OPERADOR_CORREO]] |
| Delegado de protección de datos | [[DELEGADO_PROTECCION_DATOS]] (si no se designa, indicarlo expresamente) |
| Contacto para titulares | [[CORREO_PRIVACIDAD]] |
| Documentos relacionados | 01-politica-de-privacidad.md · 04-contrato-de-encargo-de-tratamiento.md · 05-autorizacion-tratamiento-biometrico.md · 06-avisos-y-carteles.md · 07-compromiso-de-confidencialidad-del-personal.md · 09-protocolo-de-brechas-y-derechos.md |

---

## 0. Por qué esta evaluación es obligatoria

El artículo 15 ter de la Ley 19.628, en el texto que fija la Ley 21.719, exige al responsable una evaluación de impacto **antes** de iniciar un tratamiento que pueda producir un alto riesgo para los derechos de los titulares. Señala, entre otros casos, el tratamiento a gran escala, la elaboración de perfiles, el **monitoreo sistemático de una zona de acceso público** y el tratamiento de **datos sensibles**. No hacerla es infracción gravísima.

En Vigilia concurren, al menos, tres de esos supuestos:

1. **Datos sensibles.** El registro del rostro de los residentes (código numérico biométrico y recorte) y la comparación facial en las puertas son tratamiento de datos biométricos, que la ley califica como sensibles (arts. 16 y 16 ter).
2. **Monitoreo sistemático de zonas de acceso.** Cámaras en el acceso vehicular y peatonal, lectura automática de patentes y conteo de personas que cruzan las puertas. Por esas zonas pasan residentes, visitas, repartidores, trabajadores y transeúntes.
3. **Uso de inteligencia artificial y decisiones automatizadas.** Hay apertura automática del portón por patente, análisis de imágenes con IA, un asistente de voz con IA y comparación facial automática (art. 8 bis).

Aunque un solo condominio difícilmente sea "gran escala", los supuestos 1 y 2 bastan para que la evaluación sea obligatoria. Este documento se hace además como evidencia del principio de responsabilidad (art. 3).

> **Nota para revisión legal:** El texto del art. 15 ter se tomó de un resumen del texto refundido publicado por la BCN, no de una lectura literal. Antes de firmar, conviene confirmar el literal y si la Agencia, una vez instalada, fija una lista de tratamientos que exigen EIPD o un formato obligatorio. A diciembre de 2026 no hay guías de la Agencia.

### 0.1 Metodología

- **Alcance.** Todos los tratamientos que hace Vigilia en el condominio, según el estado del sistema al [[FECHA_VIGENCIA]].
- **Fuentes.** El código y la documentación técnica del sistema (inventario de datos, plazos de conservación configurados, permisos por rol) y la investigación normativa de diciembre de 2026.
- **Escala de riesgo.**
  - Probabilidad (P): 1 = remota, 2 = posible, 3 = probable.
  - Impacto (I) sobre los derechos y libertades del titular: 1 = limitado, 2 = significativo, 3 = grave.
  - Nivel = P × I. **1–2 Bajo**, **3–4 Medio**, **6–9 Alto**.
- **Riesgo inherente** es el que existe sin medidas; **residual**, el que queda con las medidas que **hoy están implementadas**. Las medidas pendientes se listan aparte (§4.2) y no rebajan el riesgo residual hasta que se cumplan.

---

## 1. Descripción sistemática de los tratamientos

### 1.1 Mapa general

| Componente | Qué hace | Dónde está |
|---|---|---|
| Cámaras y grabador (NVR) del condominio | Captan video del acceso y de espacios comunes | En el condominio (red local) |
| Equipo puente ("relay", Raspberry Pi) | Retransmite el video de las cámaras hacia el servidor central, solo cuando alguien o algún proceso lo está leyendo; no graba | En la conserjería del condominio. Conexión cifrada por la red privada de Tailscale |
| Servidor central | Aplicación, base de datos, procesos de visión (lectura de patentes, detección de personas, comparación facial) | Proveedor netcup, Alemania |
| Almacenamiento de imágenes | Fotos de patentes, de alertas, de pasos por puertas, recortes de rostro y fotos de perfil, en un depósito privado | Cloudflare R2, región [[REGION_ALMACENAMIENTO_IMAGENES]] |
| Proveedor de IA | Voz y transcripción del asistente, análisis de imágenes de alertas, agente de texto | OpenAI, Estados Unidos |
| Correo | Envío de correos del sistema | Resend, Estados Unidos |
| Aplicación web (PWA) | Usada por la administración, la conserjería y los residentes; kiosko para visitas | Navegador de cada persona; notificaciones push a través del servicio push del navegador |

> **Nota para revisión legal:** La región de Cloudflare R2 no está confirmada ([[REGION_ALMACENAMIENTO_IMAGENES]]). Si es Estados Unidos, se suma a las transferencias a ese país del §3 (riesgo R3).

### 1.2 Tratamiento T1 — Videovigilancia y detección de situaciones de riesgo con IA ("Guardián")

- **Finalidad.** Seguridad de los espacios comunes: detectar intrusión y merodeo en zonas configuradas y avisar a la conserjería o la administración.
- **Titulares.** Toda persona que aparece en las cámaras: residentes, visitas, trabajadores, proveedores y transeúntes, incluidos niños, niñas y adolescentes.
- **Datos.** Imagen de video en vivo. Ante un evento: una foto del cuadro, el texto que describe lo que la IA "ve" y, si alguien lo revisa, su nota.
- **Flujo.**
  1. El proceso de visión del servidor lee el video a través del equipo puente y detecta personas.
  2. Si hay un evento, guarda la foto en el depósito privado y registra el evento.
  3. Si está activado y dentro del presupuesto por condominio, envía la foto a OpenAI para describirla.
  4. La conserjería y la administración la revisan en la aplicación.
- **Grabación continua.** El sistema no graba video continuo: guarda solo las fotos de los eventos. Si el NVR del condominio graba por su cuenta, esa grabación queda fuera de Vigilia y es de exclusiva responsabilidad de la comunidad.
- **Plazos.**
  - Foto: 30 días.
  - Fila del evento: 90 días.
  - El texto de la IA y la nota del revisor se conservan hoy los 90 días de la fila (pendiente: borrarlos con la foto).
- **Acceso.** Administración y conserjería del condominio, según su rol.
- **Base de licitud.** Interés legítimo en la seguridad (art. 13 d), con la ponderación del §2.1.

### 1.3 Tratamiento T2 — Lectura automática de patentes (LPR) y apertura del portón

- **Finalidad.** Control del acceso vehicular: abrir automáticamente a los vehículos registrados y autorizados, y registrar entradas y salidas.
- **Titulares.** Conductores y ocupantes de vehículos (residentes y visitas). La patente identifica indirectamente al propietario.
- **Datos.** Patente leída, recorte de la patente, foto completa del vehículo, cámara, hora, sentido y resultado (autorizado, pendiente o rechazado), con su motivo.
- **Flujo.**
  1. El proceso de visión lee la patente en el video y la envía al servidor.
  2. El servidor la compara con los vehículos registrados del condominio.
  3. Si está autorizado, ordena la apertura al módulo del portón.
  4. Si no, crea una solicitud que decide una persona: el residente o la conserjería.
- **Plazos.**
  - Imágenes: 30 días.
  - Registros de acceso y patentes: 90 días. Después se anonimizan y solo quedan estadísticas.
  - Copias locales de depuración en el equipo de visión: 7 días.
- **Decisión automatizada.** Hay apertura automática (art. 8 bis). Un vehículo no reconocido nunca se rechaza de forma definitiva sin una persona.
- **Base de licitud.**
  - Residentes: ejecución de la relación con la comunidad e interés legítimo (art. 13 c y d).
  - Visitas: interés legítimo (art. 13 d).

### 1.4 Tratamiento T3 — Registro de personas que cruzan las puertas (bitácora peatonal)

- **Finalidad.** Seguridad y control de acceso: contar entradas y salidas por una puerta y tener una foto de cada paso para revisar incidentes.
- **Titulares.** Toda persona que cruza una puerta con línea de paso configurada.
- **Datos.**
  - Sentido (entra o sale), hora, cámara y una foto del cuadro.
  - Solo si la administración activa el "mejor recorte" en esa cámara: un recorte del rostro de quien cruza.
  - No se guardan nombre, RUT, patente ni descriptor biométrico. El número de seguimiento solo vale dentro de esa pasada.
- **Flujo.** El proceso de visión detecta el cruce y envía el paso. La foto y el recorte van al depósito privado. No se envían a OpenAI.
- **Plazos.** Foto y recorte: 30 días. Fila del paso: 90 días.
- **Acceso.** Administración y conserjería. Cada lectura del recorte queda en la auditoría.
- **Base de licitud.** Interés legítimo en la seguridad (art. 13 d).

> **Nota para revisión legal:** El recorte del rostro de T3 no se usa para identificar a nadie mientras la cámara no esté en modo de comparación (T4.b). Aun así es una imagen centrada en el rostro. Conviene validar si basta el interés legítimo o si el aviso en sitio debe mencionarlo expresamente (ver 06-avisos-y-carteles.md).

### 1.5 Tratamiento T4 — Registro del rostro del residente y comparación facial "en sombra"

**T4.a Registro del rostro (enrolamiento)**

- **Finalidad.** Que el sistema pueda reconocer al residente en el acceso. Hoy, solo para medir cuánto acierta.
- **Titulares.** Residentes mayores de 18 años que lo autorizan de forma expresa y separada (05-autorizacion-tratamiento-biometrico.md).
- **Datos.**
  - Por cada toma (máximo 5 poses): un código numérico del rostro (vector de 512 números, guardado en la base de datos) y un recorte de 112×112 píxeles (en el depósito privado). La foto original no se guarda.
  - Constancia de la autorización: versión y huella digital del texto aceptado, fecha, edad registrada, declaración de mayoría de edad, dirección IP y navegador.
- **Plazos.**
  - Códigos y recortes: mientras dure la autorización. Se borran en el acto al revocar, al dar de baja la cuenta o al suprimir datos. Caducan a los 365 días sin actividad.
  - IP y navegador de una autorización revocada: 365 días desde la revocación, o de inmediato si se pide la supresión.
  - Respaldos de la base de datos: [[PLAZO_RESPALDOS]], **hoy no definido**.
- **Base de licitud.** Consentimiento expreso (arts. 12, 16 y 16 ter).

**T4.b Comparación en sombra en el acceso peatonal**

- **Finalidad.** Medir con revisión humana la precisión del reconocimiento. No produce ningún efecto: no abre, no avisa y no decide.
- **Titulares.**
  - **Todas las personas que cruzan** la puerta de una cámara en modo de comparación (hoy, "Acceso HD"), estén o no registradas.
  - No es posible saber antes de comparar quién está registrado.
- **Flujo.**
  1. El proceso de visión del servidor descarga la galería de rostros registrados. La guarda solo en memoria y la refresca cada 60 segundos, de modo que respeta las revocaciones.
  2. Por cada paso calcula el código del rostro sobre hasta 5 recortes, lo compara y vota.
  3. Para quien **no** está registrado, el código se calcula en memoria y **se descarta**. Solo queda junto al paso "sin identificación", el motivo y un número de parecido, sin vínculo con ninguna persona.
  4. Para quien está registrado y es reconocido, queda a quién propuso el sistema, los números de parecido, la cámara y la hora.
  5. Un administrador con el permiso específico de revisión confirma a mano quién era. Revisa "a ciegas": decide antes de ver la propuesta del sistema.
- **Plazos.** 30 días, con la foto del paso. Al revocar se borran de inmediato los resultados asociados a la persona.
- **Acceso.**
  - Solo el rol Administrador con el permiso de revisión, más el soporte de la plataforma.
  - La conserjería y los residentes no lo ven.
  - Cada lectura y confirmación queda en la auditoría.
- **Base de licitud.**
  - Registrados: consentimiento expreso.
  - **No registrados: no hay una base de licitud identificada** (ver §2.4 y riesgo R6).

### 1.6 Tratamiento T5 — Asistente de voz con IA (citófono y kiosko)

- **Finalidad.** Atender a las visitas, registrar la visita y avisar al residente.
- **Titulares.** Visitas, y los residentes a quienes se avisa.
- **Datos.**
  - Voz y transcripción procesadas en tiempo real por OpenAI. El audio **no se guarda**.
  - Datos que entrega la visita: nombre, RUT, teléfono, patente y motivo.
  - Registro de la sesión.
- **Flujo.**
  1. Antes de abrir el micrófono, el kiosko muestra un aviso con enlace a la política.
  2. El asistente se presenta como IA.
  3. El asistente no aprueba ni niega visitas: avisa al residente, que decide.
- **Plazos.**
  - Datos de la visita y de la sesión: se anonimizan a los 90 días de terminada.
  - OpenAI conserva sus registros de monitoreo de abuso hasta 30 días. Su servicio de voz en tiempo real no admite "retención cero".
- **Base de licitud.** Interés legítimo en operar el control de acceso, con aviso previo (art. 13 d).

### 1.7 Tratamiento T6 — Cuentas, unidades, vehículos, visitas e invitaciones

- **Finalidad.** Administrar residentes, hogares, unidades y vehículos; registrar visitas con código QR; gestionar invitaciones de nuevos miembros del hogar con aprobación de la administración; enviar notificaciones.
- **Titulares.** Residentes (16 años o más), personal del condominio y visitas.
- **Datos.**
  - Nombre, RUT, correo, teléfono, edad, foto de perfil.
  - Unidad, grupo familiar, vehículos.
  - Visitas (nombre, RUT, teléfono, patente, motivo, QR) e invitaciones.
  - Dispositivos de notificación push, aceptación de la política (versión, fecha, IP y navegador).
- **Plazos.**
  - Cuentas activas: mientras dure la cuenta. Una cuenta dada de baja se anonimiza a los 30 días.
  - Visitas: se anonimizan a los 90 días de terminadas.
  - Invitaciones: los datos se borran a los 90 días si fueron rechazadas, canceladas o vencieron, y a los 30 si fueron aprobadas.
  - Notificaciones: 90 días.
- **Base de licitud.**
  - Datos de residentes: ejecución de la relación con la comunidad y el registro de copropietarios y ocupantes que exige la Ley 21.442 (art. 13 b y c).
  - Datos de visitas: interés legítimo (art. 13 d).

> **Nota para revisión legal:** Se propone invocar la obligación legal del registro de copropietarios, arrendatarios y ocupantes (art. 9 de la Ley 21.442, según la investigación; no se leyó el literal) junto con la ejecución del contrato. Validar cuál base es la más sólida para los residentes que **no** son copropietarios (arrendatarios, familiares).

### 1.8 Tratamiento T7 — Auditoría y registros técnicos

- **Finalidad.** Seguridad y trazabilidad del sistema: quién hizo qué y cuándo.
- **Titulares.** Todas las personas que usan la aplicación.
- **Datos.**
  - Auditoría: quién actuó, la acción, la dirección IP y el navegador. Los demás datos personales de los cambios van ocultos.
  - Registros técnicos: teléfonos enmascarados y patentes parciales, sin nombres ni RUT.
- **Plazos.** Auditoría: 365 días. Registros técnicos: 30 días.
- **Base de licitud.** Interés legítimo en la seguridad (art. 13 d) y cumplimiento del deber de seguridad (art. 14 quinquies).

---

## 2. Necesidad y proporcionalidad

### 2.1 Ponderación del interés legítimo (test de tres pasos)

Se aplica a cada tratamiento basado en el art. 13 d.

1. **Interés legítimo.** ¿Existe un interés real, lícito y concreto?
2. **Necesidad.** ¿El tratamiento es necesario para ese interés, o hay una alternativa menos intrusiva igual de eficaz?
3. **Equilibrio.** ¿Prevalecen los derechos del titular, considerando sus expectativas razonables, la naturaleza de los datos y las garantías?

| Tratamiento | 1. Interés | 2. Necesidad y alternativas | 3. Equilibrio y garantías | Resultado |
|---|---|---|---|---|
| T1 Videovigilancia y Guardián | Seguridad de personas y bienes en espacios comunes | Las cámaras ya existen en el condominio; Vigilia no graba continuo, solo fotos de eventos. Alternativa: solo guardias, menos eficaz en horario nocturno | Espacios comunes, no interiores de viviendas; expectativa razonable de vigilancia en accesos con cartel; foto 30 días; IA con presupuesto; acceso por rol | **Favorable**, con cartel y acuerdo de la comunidad. El envío de fotos a OpenAI exige el contrato de tratamiento firmado (DPA) y cláusulas de transferencia |
| T2 LPR de visitas | Control de acceso vehicular | Alternativa: anotación manual de patentes por el conserje, que trata el mismo dato con menos exactitud y más exposición | Dato de baja sensibilidad; 90 días y anonimización; nunca niega sin una persona | **Favorable**, con cartel |
| T3 Bitácora peatonal | Seguridad: saber quién entró y salió ante un incidente | Alternativa: solo conteo sin foto, que no permite revisar incidentes | Sin identificación; foto 30 días; solo personal | **Favorable**, con cartel que mencione el conteo de personas. El recorte del rostro ("mejor recorte") es **más intrusivo**: activarlo solo con justificación por cámara |
| T5 Asistente de voz | Atender visitas a toda hora | Alternativa: citófono humano; la IA es opcional para el condominio | Aviso previo, se presenta como IA, audio no se guarda, 90 días | **Favorable**, condicionado al DPA de OpenAI y a la garantía de transferencia |
| T6 Visitas | Control de acceso | Necesario para registrar quién ingresa | 90 días y anonimización | **Favorable** |
| T7 Auditoría | Seguridad y prueba de cumplimiento | Necesario (art. 14 quinquies) | IP y navegador 365 días; resto oculto | **Favorable**. Revisar si 365 días es proporcional o basta con menos |

### 2.2 Minimización ya incorporada en el diseño

- **Sin grabación continua en Vigilia.** El equipo puente no almacena video y solo transmite lo que se está leyendo.
- **Sin audio guardado.** La transcripción tampoco se persiste.
- **Registros técnicos sin datos personales.** Los teléfonos van enmascarados y las patentes, parciales.
- **Imágenes sin enlaces públicos.** Solo se sirven con sesión, permiso y alcance por condominio.
- **Asistente sin nombres de residentes.** No nombra a los residentes ni muestra "visitantes frecuentes".
- **Comparación facial mínima.**
  - De los no registrados no se guarda el código ni a quién se parecían.
  - Solo entran en la galería las personas registradas con autorización vigente.
  - Los resultados no salen por las pantallas que ve la conserjería.

### 2.3 Registro del rostro (T4.a)

Es proporcional **solo** como función opcional y con consentimiento separado, revocable y verificable. El residente que no lo autoriza mantiene todo el servicio. Hoy su utilidad es experimental: medir la precisión. Mientras el reconocimiento no tenga un efecto, el beneficio para el titular es bajo, y eso debe decirse con claridad en la autorización (ya lo dice: "por ahora el resultado solo lo ve la administración, para medir cómo funciona").

### 2.4 Comparación en sombra de personas no registradas (T4.b)

Para comparar a quien cruza con la galería es inevitable calcular el código biométrico de **todas** las personas, incluidas las que nunca consintieron: visitas, trabajadores, menores y residentes que no se registraron.

- Ese cálculo es tratamiento de un dato biométrico con el fin de identificar a una persona en forma única, aunque dure milisegundos y el resultado se descarte. Es, por tanto, tratamiento de dato sensible.
- Las bases de los arts. 16 y siguientes para datos sensibles sin consentimiento son excepcionales: interés vital, datos hechos públicos por el titular, ejercicio de derechos en juicio, mandato legal y otras.
- **Ninguna se ajusta con claridad a un ensayo de precisión en un condominio.**
- El interés legítimo del art. 13 d no basta para datos sensibles.

**Conclusión de proporcionalidad:** mientras no exista una base de licitud validada por opinión jurídica, la comparación en sombra **no supera** el examen respecto de las personas no registradas.

> **Nota para revisión legal:** Se pide opinión expresa sobre tres puntos. (a) Si el cálculo transitorio del código facial de una persona no registrada, que se descarta sin guardarse, es "tratamiento de dato sensible" bajo la Ley 21.719 y bajo la 19.628 hoy vigente; esta última protege los datos sobre "características físicas" de las personas. (b) Si existe alguna base de licitud aplicable. (c) Si una alternativa técnica cambia la conclusión: por ejemplo, comparar solo cuando la persona se identifica antes por otro medio (un código QR o la aplicación) o hacer pruebas solo con voluntarios en un entorno controlado.

---

## 3. Matriz de riesgos para los derechos de los titulares

P = probabilidad, I = impacto, N = nivel (P×I). "Inh." = inherente; "Res." = residual con las medidas **implementadas** del §4.1.

| # | Riesgo | Tratamientos | P×I Inh. | N Inh. | Medidas implementadas (§4.1) | P×I Res. | N Res. |
|---|---|---|---|---|---|---|---|
| R1 | Acceso indebido a datos de un condominio por usuarios de otro condominio, o por roles sin permiso | Todos | 2×3 | **Alto** (6) | M1, M2, M3 | 1×3 | **Medio** (3) |
| R2 | Filtración de imágenes de personas, vehículos o rostros (depósito, enlaces, capturas de pantalla) | T1–T4 | 2×3 | **Alto** (6) | M2, M4, M5, M6 | 1×3 | **Medio** (3) |
| R3 | Transferencia internacional a Estados Unidos (OpenAI, Resend, Tailscale; Cloudflare según región) sin país adecuado ni garantías formalizadas | T1, T5, T6 | 3×2 | **Alto** (6) | M7 (parcial) | 3×2 | **Alto** (6) hasta cumplir P1, P2 |
| R4 | Decisión automatizada con efectos: apertura del portón a un vehículo no autorizado (patente clonada o mal leída) o negativa sin revisión humana (art. 8 bis) | T2 | 2×2 | **Medio** (4) | M8, M9 | 1×2 | **Bajo** (2) |
| R5 | Falsos positivos o negativos del reconocimiento facial y sesgos demográficos (edad, sexo, tono de piel, iluminación, ángulo) | T4 | 3×2 | **Alto** (6) | M10, M11 | 2×1 | **Bajo** (2) mientras no tenga efecto; **Alto** si se le da efecto |
| R6 | Tratamiento biométrico de personas no registradas en la comparación en sombra, sin base de licitud identificada | T4.b | 3×3 | **Alto** (9) | M12 (minimización) | 3×3 | **Alto** (9): la minimización no suple la falta de base |
| R7 | Captación de niños, niñas y adolescentes por las cámaras y en la comparación en sombra | T1, T3, T4.b | 3×2 | **Alto** (6) | M13 | 3×2 | **Alto** (6) en T4.b; **Medio** (4) en T1 y T3 |
| R8 | Uso de las cámaras o de los datos por el personal (administración, conserjería, soporte) para fines ajenos: seguimiento de una persona, curiosidad, conflictos entre vecinos | Todos | 2×3 | **Alto** (6) | M3, M14 | 2×2 | **Medio** (4) hasta firmar P8 |
| R9 | Tramo sin cifrar entre el grabador (NVR) y el equipo puente en la red local del condominio | T1–T4 | 2×2 | **Medio** (4) | M15 | 1×2 | **Bajo** (2) |
| R10 | Respaldos de la base de datos sin plazo definido: conservan códigos faciales y datos ya borrados | T4, T6 | 3×2 | **Alto** (6) | — | 3×2 | **Alto** (6) hasta P4 |
| R11 | Punto único de falla del equipo puente: la caída corta cámaras, LPR y registro; puede llevar a desactivar controles o a aperturas manuales sin registro | T1–T4 | 2×2 | **Medio** (4) | M16 | 2×1 | **Bajo** (2) |
| R12 | Brecha de seguridad (intrusión, robo de credenciales o de llaves de servicio, error de configuración) sin un procedimiento formal de respuesta | Todos | 2×3 | **Alto** (6) | M1–M6, M17 | 1×3 | **Medio** (3) con el protocolo 09 adoptado |
| R13 | Suplantación en el registro del rostro: alguien registra un rostro ajeno, o usa una foto de una foto | T4.a | 2×2 | **Medio** (4) | M10 (sin efecto) | 1×2 | **Bajo** (2) mientras no tenga efecto |
| R14 | Datos que el titular no puede encontrar ni suprimir: la foto de la bitácora peatonal no se puede buscar por persona; el texto de la IA y la nota de alertas no se limpian con la foto | T1, T3 | 2×2 | **Medio** (4) | M18 | 2×1 | **Bajo** (2) por el plazo corto |
| R15 | Falta de transparencia en sitio: personas que no saben que hay lectura de patentes, conteo de personas, IA o comparación facial | T1–T5 | 3×2 | **Alto** (6) | M19 | 3×2 | **Alto** (6) hasta instalar el cartel (P5) |

---

## 4. Medidas

### 4.1 Medidas implementadas (verificadas en el código o la operación)

| Id | Medida | Responsable | Estado |
|---|---|---|---|
| M1 | Aislamiento por condominio. Cada consulta está acotada al condominio de la sesión, con pruebas automatizadas | Encargado | Implementada |
| M2 | Control de acceso por rol y permiso. La revisión facial es exclusiva del rol Administrador con el permiso de revisión; la conserjería y los residentes no la ven | Encargado y responsable (asignación de roles) | Implementada |
| M3 | Registro de auditoría: quién, qué, cuándo, IP y navegador, por 365 días. Incluye las lecturas de recortes de rostro, de fotos de pasos y de resultados faciales | Encargado | Implementada |
| M4 | Depósito de imágenes privado, sin enlaces públicos. Las imágenes se sirven solo por la aplicación, con sesión, permiso y alcance | Encargado | Implementada |
| M5 | Conservación limitada y borrado automático diario: imágenes 30 días, registros 90, auditoría 365, rostro con caducidad por inactividad | Encargado | Implementada. **Condición:** la retención no debe apagarse; si se apaga, la comparación en sombra no puede estar encendida |
| M6 | Conexiones cifradas (HTTPS/TLS), credenciales de cámaras cifradas, límites de intentos, llaves de servicio con permisos acotados (la galería facial exige un permiso propio que solo emite el super-administrador) | Encargado | Implementada |
| M7 | Aviso al titular de las transferencias a Estados Unidos (política y aviso del kiosko) | Responsable y encargado | Implementada en parte: falta la garantía contractual (P1, P2) |
| M8 | El LPR solo abre a vehículos registrados y autorizados; uno no reconocido pasa a decisión de una persona | Encargado | Implementada |
| M9 | El asistente de voz no aprueba ni niega; avisa al residente. El portón y la puerta tienen apertura manual registrada | Encargado | Implementada |
| M10 | La comparación facial no tiene efectos: no abre, no avisa, no la ve la conserjería. Revisión humana a ciegas | Encargado y responsable | Implementada |
| M11 | Umbrales y votación entre varios cuadros, con "sin identificar" por defecto; medición de aciertos y errores para calibrar | Encargado | Implementada. **Sin calibrar** con datos del piloto |
| M12 | Minimización en la comparación: el código de los no registrados se descarta en memoria; sin columna de "candidato"; resultados 30 días | Encargado | Implementada |
| M13 | El registro del rostro es solo para mayores de 18 años, con declaración y edad registrada; si la edad registrada baja de 18, se revoca | Encargado | Implementada |
| M14 | Registros técnicos sin datos personales; el asistente nunca nombra a residentes | Encargado | Implementada |
| M15 | El usuario del grabador del equipo puente solo tiene "vista en vivo"; en la red del condominio el equipo solo puede hablar con la IP del grabador; los módulos de apertura se conectan a una red inalámbrica propia del equipo, aislada por cortafuegos; el tramo hacia el servidor va cifrado (WireGuard) | Encargado | Implementada |
| M16 | Reconexión automática de las cámaras; apertura manual auditada | Encargado | Implementada |
| M17 | Interruptores de emergencia: apagar el registro facial y la comparación (`FACE_ENROLLMENT_ENABLED`, modo de la cámara), revocar llaves de servicio | Encargado | Implementada |
| M18 | Plazos cortos (foto 30 días) para lo que no se puede buscar por titular | Encargado | Implementada |
| M19 | Aviso de IA en el kiosko antes del micrófono y presentación como IA del asistente; política pública con código QR | Encargado | Implementada. **Falta el cartel físico** (P5) |

### 4.2 Medidas pendientes

| Id | Medida | Responsable | Plazo propuesto | Riesgos que cubre |
|---|---|---|---|---|
| P1 | Firmar o aceptar el acuerdo de tratamiento de datos (DPA) de OpenAI e incorporar garantías de transferencia (cláusulas contractuales) | Encargado | Antes de seguir usando la IA con datos reales | R3 |
| P2 | Revisar y documentar los DPA y las garantías de transferencia de Cloudflare, Resend, Tailscale y netcup; confirmar la región del depósito de imágenes ([[REGION_ALMACENAMIENTO_IMAGENES]]) | Encargado | 30 días | R3 |
| P3 | Firmar el contrato de encargo entre la comunidad y el operador (04-contrato-de-encargo-de-tratamiento.md) | Responsable y encargado | Antes del piloto | R1, R3, R8, R12 |
| P4 | Fijar y documentar el plazo de los respaldos de la base de datos ([[PLAZO_RESPALDOS]]), cifrarlos y declararlo en la política | Encargado | 30 días | R10 |
| P5 | Instalar el cartel de videovigilancia en cada acceso, **antes** de la zona grabada, que mencione lectura de patentes, conteo de personas, IA y, si sigue activa, la comparación facial (06-avisos-y-carteles.md) | Responsable | Antes del piloto | R15, R7 |
| P6 | Acuerdo de asamblea de copropietarios (o del comité, según el reglamento de copropiedad) que apruebe cámaras, LPR, asistente de IA y, por separado, el reconocimiento facial | Responsable | Antes del piloto | R6, R8, R15 |
| P7 | Adoptar el protocolo de brechas y de derechos (09-protocolo-de-brechas-y-derechos.md), con contactos designados | Responsable y encargado | Antes del piloto | R12, R14 |
| P8 | Compromiso de confidencialidad firmado por el personal con acceso: administración, conserjería y soporte (07-compromiso-de-confidencialidad-del-personal.md) | Responsable y encargado | Antes del piloto | R8 |
| P9 | **Suspender la comparación en sombra** (cámara en modo "apagado" o "mejor recorte") hasta tener opinión jurídica favorable y, si se retoma, limitarla a pruebas con voluntarios en un entorno controlado | Responsable y encargado | **Inmediato** | R6, R7 |
| P10 | Calibrar umbrales con voluntarios y medir sesgos por grupo antes de cualquier efecto; nueva EIPD antes de darle efecto al reconocimiento | Encargado | Antes de cualquier efecto | R5, R13 |
| P11 | Limpiar el texto de la IA y la nota del revisor de las alertas junto con la foto (30 días) e incluirlos en la supresión | Encargado | 60 días | R14 |
| P12 | Decidir por condominio si se activa el análisis de imágenes con IA (posibilidad de desactivarlo) | Responsable | Antes del piloto | R3 |
| P13 | Autorización escrita de la administración para el equipo puente y para cualquier conjunto de datos de evaluación; borrar los clips de calibración al cerrar cada medición | Responsable y encargado | Antes del piloto | R2, R8 |
| P14 | Revisión anual de esta EIPD y de cada cambio relevante (tratamiento o proveedor nuevo, efecto del reconocimiento) | Responsable | Anual | Todos |

---

## 5. Riesgo residual y conclusión por tratamiento

| Tratamiento | Conclusión |
|---|---|
| T1 Videovigilancia y Guardián | **Aceptable** con las medidas implementadas, **condicionado** a P1 (DPA de OpenAI) para el análisis con IA, P5 (cartel) y P6 (acuerdo de la comunidad). Mientras P1 no se cumpla, se recomienda desactivar el envío de fotos a la IA |
| T2 LPR y apertura del portón | **Aceptable** con las medidas implementadas, condicionado a P5 (cartel) |
| T3 Bitácora peatonal | **Aceptable**, condicionado a P5 (cartel que mencione el conteo de personas). El "mejor recorte" del rostro solo con justificación por cámara |
| T4.a Registro del rostro | **Aceptable** como función opcional, con la autorización 05 y las medidas implementadas, **condicionado** a P4 (plazo de respaldos) y P6. Sin efecto en accesos |
| T4.b Comparación en sombra | **No aceptable en su forma actual** respecto de las personas no registradas (R6 y R7 en nivel alto). **Debe suspenderse (P9)** hasta tener opinión jurídica favorable. Si se retoma, solo con voluntarios informados, aviso específico en el acceso y acuerdo de la comunidad |
| T4 con efecto en accesos (futuro) | **No evaluado.** Requiere una **nueva EIPD**, verificación de identidad en el registro, detección de suplantación, calibración y medición de sesgos (P10), y nunca abrir solo por rostro |
| T5 Asistente de voz | **Aceptable**, condicionado a P1 (DPA de OpenAI y garantías de transferencia). Riesgo residual medio por la transferencia y la retención de 30 días del proveedor |
| T6 Cuentas, visitas e invitaciones | **Aceptable** con las medidas implementadas |
| T7 Auditoría | **Aceptable**. Revisar en la próxima versión si 365 días es necesario |

> **Nota para revisión legal:** Según el registro operativo del proyecto, la comparación en sombra se encendió en producción el 11 de diciembre de 2026 en la cámara "Acceso HD", para pruebas con usuarios de prueba. Esta evaluación concluye que debe suspenderse hasta su opinión. Se pide confirmar si además corresponde una medida respecto de lo ya tratado. Por diseño no se guardó el código de los no registrados, y los resultados se borran a los 30 días.

---

## 6. Consulta previa a la Agencia

Si, aplicadas las medidas, un tratamiento mantiene un **riesgo residual alto**, el responsable puede (y, como buena práctica, debería) consultar a la Agencia de Protección de Datos Personales antes de iniciarlo, en la forma que la ley y su reglamentación determinen. En todo caso, no debe iniciarlo mientras el riesgo siga en alto. Con esta evaluación, quedan en alto los riesgos R3, R6, R7 (en T4.b), R10 y R15.

- **R3, R10 y R15** bajan con medidas concretas y de corto plazo (P1, P2, P4 y P5). Una vez cumplidas, no requerirían consulta.
- **R6 y R7 en la comparación en sombra** no bajan con medidas técnicas. Por eso se opta por **suspender** el tratamiento (P9) en lugar de consultar.

> **Nota para revisión legal:** Confirmar si la Ley 21.719 establece una consulta previa obligatoria a la Agencia o solo la facultad de consultar. La investigación no la identificó con certeza. Hasta el 15 de octubre de 2027 la Agencia no está operativa, y a diciembre de 2026 no hay evidencia de que esté instalada.

---

## 7. Plan de acción

| Orden | Acción | Ref. | Quién | Cuándo |
|---|---|---|---|---|
| 1 | Suspender la comparación en sombra en "Acceso HD" | P9 | Administrador del sistema (operador) con acuerdo de la administración | Inmediato |
| 2 | Aceptar el DPA de OpenAI o desactivar el análisis de imágenes con IA | P1, P12 | Operador | Inmediato |
| 3 | Confirmar la región de Cloudflare R2 y revisar los DPA de Cloudflare, Resend, Tailscale y netcup | P2 | Operador | 30 días |
| 4 | Definir, cifrar y documentar el plazo de los respaldos | P4 | Operador | 30 días |
| 5 | Firmar el contrato de encargo | P3 | Comunidad y operador | Antes del piloto |
| 6 | Instalar los carteles | P5 | Administración | Antes del piloto |
| 7 | Acuerdo de asamblea o comité | P6 | Administración | Antes del piloto |
| 8 | Adoptar el protocolo 09 y designar contactos | P7 | Comunidad y operador | Antes del piloto |
| 9 | Firmar los compromisos de confidencialidad | P8 | Administración y operador | Antes del piloto |
| 10 | Autorización escrita para el equipo puente y los conjuntos de evaluación; borrar los clips de calibración | P13 | Administración y operador | Antes del piloto |
| 11 | Limpiar el texto de la IA y la nota de alertas a los 30 días | P11 | Operador | 60 días |
| 12 | Calibración con voluntarios y medición de sesgos, antes de cualquier efecto del reconocimiento | P10 | Operador | Antes de cualquier efecto |
| 13 | Revisión de esta EIPD | P14 | Comunidad y operador | Anual, o ante un cambio relevante |

---

## 8. Aprobación y revisión periódica

Esta evaluación se revisa **al menos una vez al año** y, además, antes de:

- agregar un tratamiento o un proveedor (subencargado);
- dar cualquier efecto al reconocimiento facial;
- cambiar los plazos de conservación;
- extender el sistema a otro tipo de zona (por ejemplo, interiores de edificios);
- después de una brecha de seguridad.

| Rol | Nombre | Firma | Fecha |
|---|---|---|---|
| Responsable: administrador de [[COMUNIDAD_NOMBRE]] | [[ADMINISTRADOR_NOMBRE]] | | |
| Encargado: [[OPERADOR_RAZON_SOCIAL]] | | | |
| Delegado de protección de datos (si existe) | [[DELEGADO_PROTECCION_DATOS]] | | |
| Revisión legal | | | |

**Historial de versiones**

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | [[FECHA_VIGENCIA]] | Primera versión formal. Reemplaza la tabla de riesgos "liviana" del documento técnico de privacidad |
