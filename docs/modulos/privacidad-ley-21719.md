# Privacidad y Ley 21.719: diseño de Vigilia

> Estado: diseño de la fase P7 del hardening (2026-10-09). Base: la investigación del 2026-10-09 (fuentes al final), el inventario de datos del backend y la revisión de transparencia del frontend, del prompt y del hub.
> **No es asesoría legal.** Un abogado debe revisar los textos de aviso y la política antes del piloto.

## 1. Marco aplicable

- **Ley 21.719** (reforma la 19.628). Vigencia legal: **1-dic-2026**. El Boletín 18.623-07 propone postergarla y está en discusión. Se diseña para el 1-dic-2026.
- No existe norma específica para CCTV, LPR ni asistentes de IA. Rigen los principios del art. 3 (licitud, finalidad, **proporcionalidad**, calidad, responsabilidad, seguridad, transparencia, confidencialidad) y los arts. 12–16 ter.
- **Datos de Vigilia:** nombre, RUT, teléfono, email, patente, imagen de CCTV, voz y transcripción. Son **datos personales comunes**. La voz y el rostro solo serían biométricos (art. 16 ter) si se usaran para identificar de forma única.
- **Decisión de diseño (actualizada con la política 5.0):** la **voz nunca se usa para identificar a nadie**. El **rostro** solo se trata si la persona lo autoriza (registro opcional del residente, mayor de 18 años, módulo [biometria](biometria.md)): ese registro SÍ es un dato sensible (biométrico) y por eso exige consentimiento expreso y revocable. Con el nivel `shadow` de una cámara (§11), el rostro de **toda** persona que cruza se compara en memoria con los rostros registrados, en modo de prueba: el resultado solo lo ve la administración y no abre ni avisa nada; darle un efecto exige publicar una nueva versión de la política. Sin `shadow`, el registro de personas en la puerta (§10) sigue sin identificar a nadie ni generar plantilla biométrica. La frase "Vigilia no hace reconocimiento facial ni de voz" de las versiones 4.0 y anteriores ya no es cierta.

## 2. Bases de licitud

| Tratamiento | Base | Nota |
|---|---|---|
| Datos de residentes (RUT, teléfono, email, familia, vehículos) | Art. 13 c: ejecución de contrato (administración del condominio) | El consentimiento sería frágil, porque el residente no puede negarse sin perder el servicio. |
| CCTV en espacios comunes y anomalías | Art. 13 d: interés legítimo (seguridad), con ponderación documentada (§7) | Se recomienda un acuerdo de la asamblea de copropietarios. |
| LPR de residentes | Art. 13 c y d | Es lo que permite el ingreso vehicular. |
| LPR de visitantes | Art. 13 d | Aviso visible en el acceso (§6). |
| Voz y datos del visitante con la IA | Art. 13 d (operar el control de acceso), más aviso previo | Pedir consentimiento verbal no sirve: no es libre, porque quien se niega queda sin acceso. Grabar para otros fines sí requeriría consentimiento, y **no se hace**. |
| Notificaciones al residente (app, email o SMS) | Art. 13 c | Son parte del servicio. |
| Registro del rostro del residente (opcional, mayores de 18) | Consentimiento expreso, que la ley exige para datos sensibles como los biométricos; revocable en cualquier momento (artículo concreto por validar con asesoría legal) | Se pide en un paso aparte de la política, con dos casillas (mayoría de edad y autorización); el texto exacto y su versión los entrega el servidor y quedan guardados. Ver §11. |
| Comparación en sombra del rostro de quien cruza una puerta (solo si la administración la activa en la cámara) | Quien registró su rostro: consentimiento expreso. Quien no: tratamiento transitorio sin guardar el código; **base de licitud pendiente de opinión jurídica** (no se afirma en el texto visible) | Sin efectos sobre la persona: el resultado solo lo ve la administración y no abre ni avisa nada. Pendientes antes del piloto: aviso visible en el acceso, empezar con voluntarios y la opinión jurídica. Ver §11. |

## 3. Retención (P7: `RetentionService`)

La ley no fija plazos: son **criterio propio** justificado por la proporcionalidad. El de 30 días para imágenes sigue la referencia del CPLT (Oficio 2309/2017).
- Cada plazo es configurable por env.
- El servicio corre a diario en lotes, con modo de prueba (`RETENTION_DRY_RUN`).
- Es idempotente (`anonymizedAt`) y **nunca toca registros vigentes**: visitas en AWAITING_APPROVAL, PENDING, ACTIVE o READY_FOR_REENTRY; sesiones ACTIVE; acciones pendientes no terminales.

| Dato | Acción | Plazo por defecto | Env |
|---|---|---|---|
| Imágenes (objetos en Cloudflare R2, D14): recorte de patente (`plate_detections.plateCropKey`), frame completo (`fullFrameKey`), foto de anomalía (`anomaly_events.snapshotKey`) | Borrar el objeto en R2 y limpiar la clave (la fila sigue; si el borrado remoto falla se conserva la clave para reintentar) | **30 días** | `RETENTION_IMAGES_DAYS` |
| Visita terminal: nombre, RUT, teléfono, patente solicitada, motivo y QR del visitante | Anonimizar (`visitorName` = "[anonimizado]", el resto a null) | **90 días** desde el cierre | `RETENTION_VISITS_DAYS` |
| Sesión del conserje terminal: datos del visitante, nombres en `residentsNotified` (se conservan los ids), `transcript` y `functionCalls` | Anonimizar | **90 días** | `RETENTION_VISITS_DAYS` |
| Detecciones e intentos: patente (`plate`/`plate_raw`), vínculo al residente, texto de `reason` | Anonimizar (las métricas del dashboard siguen) | **90 días** | `RETENTION_ACCESS_LOG_DAYS` |
| Pasadas de vehículos (`vehicle_passages.plate`, D8) | Anonimizar junto con sus detecciones (`anonymizedAt`) | **90 días** | `RETENTION_ACCESS_LOG_DAYS` |
| Cruces de vehículo (`vehicle_crossings`, [métricas LPR](metricas-lpr.md)): fotos del vehículo y del cuadro (`snapshotKey`, `frameKey`) | Borrar el objeto en R2 y limpiar la clave (la fila sigue) | **30 días** | `RETENTION_IMAGES_DAYS` |
| Cruces de vehículo: patente que el worker ya había emitido (`plate`) | Enmascarar (`******`, `anonymizedAt`); la fila se conserva, las métricas siguen contándola | **90 días** | `RETENTION_ACCESS_LOG_DAYS` |
| Anomalías (fila con `aiReasoning`) | Borrar | **90 días** | `RETENTION_ANOMALIES_DAYS` |
| Pasos peatonales: foto del cuadro (`pedestrian_passages.snapshotKey`, objeto en R2, §10) | Borrar el objeto y limpiar la clave (la fila sigue) | **30 días** | `RETENTION_IMAGES_DAYS` |
| Pasos peatonales: la fila (dirección, hora, cámara; §10) | Borrar | **90 días** | `RETENTION_ANOMALIES_DAYS` |
| Solicitudes de invitación del hogar rechazadas, canceladas o vencidas: RUT, nombre, correo, teléfono, edad y motivo del rechazo del invitado | Poner en NULL (la fila se conserva) | **90 días** desde la decisión | `RETENTION_INVITATIONS_CLOSED_DAYS` |
| Solicitudes de invitación aprobadas (sus datos ya viven en la cuenta creada) | Poner en NULL los mismos campos (la fila se conserva) | **30 días** desde la decisión | `RETENTION_INVITATIONS_APPROVED_DAYS` |
| Biometría del rostro (vectores y recortes de poses) | Revocar y purgar el vector y el recorte | **365 días** sin actividad (consentimiento, última toma o sesión viva); antes, en el acto al revocar, deshabilitar o anonimizar, suprimir o si la edad pasa a < 18. Los respaldos de la base conservan los vectores hasta que expiren (plazo pendiente; ver [biometria.md](biometria.md) §6) | `RETENTION_BIOMETRICS_INACTIVE_DAYS` |
| Vectores de la persona aprendidos de la cámara (`camera_confirmed`, solo si `FACE_CAMERA_LEARNING_ENABLED`, apagado por defecto) | Dar de baja: vector anulado y recorte borrado, aunque la persona siga registrada | **180 días** desde que se aprendió | `FACE_CAMERA_LEARNED_TTL_DAYS` |
| Evidencia del consentimiento biométrico (`biometric_consents.ip` y `userAgent`) de un consentimiento YA REVOCADO | Poner en NULL (la fila, la versión y el hash del texto, la edad al otorgar, las fechas y el motivo se conservan). Un consentimiento vigente nunca se toca; con supresión por RUT o anonimización se anula en el acto; con plazo 0, al revocar | **365 días** desde la revocación (0 a 1825) | `RETENTION_BIOMETRIC_EVIDENCE_DAYS` |
| Notificaciones (copian los datos del visitante) | Borrar | **90 días** | `RETENTION_NOTIFICATIONS_DAYS` |
| Acciones pendientes terminales (`input`, `contextSnapshot`, `result`) | Borrar | **90 días** | `RETENTION_PENDING_ACTIONS_DAYS` |
| Auditoría (`audit_logs`) | Borrar | **365 días** | `RETENTION_AUDIT_DAYS` |
| Logs del sistema (`system_logs`) | Borrar | **30 días** (hoy está fijo en el código) | `RETENTION_SYSTEM_LOGS_DAYS` |
| Usuario deshabilitado | Anonimizar: nombre "Usuario eliminado", email no entregable y único, RUT, teléfono y foto a null; borrar la foto en R2 (`user.profilePictureKey`) | **30 días** desde la baja | `RETENTION_DISABLED_USERS_DAYS` |
| better-auth: `session` y `verification` vencidas; `rateLimit` antiguo | Borrar | al vencer / 1 día | — |
| Disco del LPR (frames) | Ya existe: el worker ya no escribe imágenes en disco para la evidencia (viajan al backend y van a R2); solo aplica a archivos locales de depuración | 7 días | `LPR_RETENTION_DAYS` |
| Red de seguridad del bucket (lifecycle de R2) | Borra los objetos bajo `org/` con más de 120 días. **No es la retención** (esa la aplica el backend a 30 días): solo limpia huérfanos si un borrado remoto falló | **120 días** | configuración del bucket |

- **Pasadas multicámara (2026-10-21, D8).** Una pasada agrupa las lecturas de una misma patente vistas por varias cámaras, y copia la patente en `vehicle_passages.plate`. La retención y la supresión por patente la enmascaran en la misma operación que anonimiza sus detecciones (`anonymizeDetectionsWith`). Dos registros vigentes **no** se tocan antes de tiempo:
  - **Pasadas abiertas.** Una pasada que sigue dentro de su ventana (`LPR_PASSAGE_WINDOW_SECONDS`, 60 s) todavía puede recibir lecturas, así que no se enmascara.
  - **Evidencia de una pasada pendiente.** Una detección no se anonimiza mientras su intento, **o el intento de su pasada**, espera la decisión del conserje (`Pendiente`). Así las lecturas de las otras cámaras siguen disponibles como evidencia de esa decisión.
  - **Caso borde pendiente:** si una supresión inmediata alcanza a una pasada todavía abierta, sus detecciones se anonimizan pero la patente de la pasada no, y ninguna corrida posterior vuelve a ella. Falta un barrido propio de `vehicle_passages` (deuda de D8).
- **Audio crudo:** Vigilia **no lo guarda**: ni el backend ni el hub lo persisten (se verifica en P7). La transcripción solo se usa en vivo, porque `ConciergeSession.transcript` nunca se escribe.
- **Retención del encargado:** OpenAI retiene sus logs de monitoreo de abuso hasta **30 días**, y Realtime **no es elegible** para Zero Data Retention. Debe informarse en la política.

**Minimización desde la captura, que sigue funcionando aunque la retención falle:**
- Logs sin datos personales: teléfono enmascarado, patente parcial, sin nombres ni RUT.
- `LOG_LEVEL` en producción sin `debug`.
- Auditoría (`oldValue`/`newValue`) y `auditToolCall` / `pending_actions` con los campos personales redactados.

## 4. Derechos de los titulares (arts. 5–11)

- **Canal:** el correo de la administración del condominio, publicado en la política. Se responde en **30 días corridos**, prorrogables una vez por 30 días más. El titular puede reclamar ante la Agencia.
- **Herramientas mínimas (P7):**
  - **Residente:** `GET /auth/me/data-export` le entrega sus datos (perfil, familia, vehículos, visitas que creó, notificaciones), con lo que cubre acceso y portabilidad. Rectifica en su perfil.
  - **Administración** (supresión u oposición de visitantes y residentes): una ruta de borrado inmediato, acotada al condominio y auditada, que anonimiza por **RUT** o **patente** las visitas, sesiones, notificaciones y detecciones que coincidan. También permite anonimizar a un usuario deshabilitado sin esperar los 30 días.
  - **Video:** si se entrega una copia, difuminar a terceros (CPLT). Es un procedimiento manual y queda fuera del software del piloto.

## 5. Transparencia

### 5.1 Aviso de IA (voz, al inicio de cada llamada; lo dice Sofía)

> "¡Hola! Soy Sofía, la asistente virtual con inteligencia artificial del condominio. Esta conversación se transcribe solo para gestionar tu visita; el aviso de privacidad está en el acceso."

- No se presenta como "conserje" humana.
- Al pedir el RUT indica la finalidad una vez (ya no se pide teléfono ni motivo): "para registrar tu visita".
- **Nunca nombra a los residentes**: "notifiqué al residente de la casa X". Además, los dispositivos ya no reciben los nombres desde las tools.
- Si no puede resolver o el acceso se niega, informa que una persona (residente o conserjería) decide. Así se cumplen las garantías del art. 8 bis.

### 5.2 Kiosko web: pantalla previa al micrófono

Antes de `getUserMedia`, el kiosko muestra:

> "Vas a hablar con Sofía, una asistente de inteligencia artificial. Para gestionar tu visita, tu voz se procesa en tiempo real con un proveedor de IA (OpenAI, EE.UU.). Registramos tu nombre, RUT, teléfono, patente y motivo, que se conservan 90 días. [Ver aviso de privacidad] [Continuar] [Cancelar]"

### 5.3 Política de privacidad pública (art. 14 ter)

Es una ruta **pública**, enlazada desde el login y el kiosko (ya no hay landing: `/` lleva al Inicio con sesión y al login sin ella). Secciones:
1. Responsable (la administración del condominio) y contacto, configurables. Vigilia actúa como encargado.
2. Categorías de datos: identificación, contacto, imagen, patente, voz y transcripción, registros de acceso.
3. Finalidades y base de licitud de cada una (§2).
4. Encargados: OpenAI (voz, transcripción, visión de anomalías, agente de texto), proveedor de correo SMTP (notificaciones y el "SMS" con el QR, que hoy es un email), **Cloudflare R2** (almacenamiento privado de TODAS las imágenes: evidencia de CCTV, recortes y frames de patentes, bitácora peatonal y fotos de perfil) y hosting.
5. Transferencias internacionales a EE.UU. (OpenAI, bajo su DPA) y su sustento. Está pendiente la lista de países adecuados de la Agencia.
6. Plazos de conservación, la tabla del §3. **Deben coincidir con los valores configurados.**
7. Medidas de seguridad **reales**: control de acceso por rol y condominio, cifrado de las credenciales de cámaras, auditoría y TLS. Se quitan las afirmaciones falsas (2FA y "cifrado de datos sensibles").
8. Derechos (acceso, rectificación, supresión, oposición, bloqueo, portabilidad), cómo ejercerlos y el plazo de 30 días.
9. Reclamo ante la Agencia de Protección de Datos Personales.
10. Fuentes de los datos: el propio titular, el residente que registra una visita, las cámaras y el LPR.
11. Decisiones automatizadas: el LPR abre para vehículos autorizados; una negativa nunca es definitiva sin una persona.
12. Reconocimiento facial solo con tu autorización (desde la 5.0; hasta la 4.0 decía "Sin reconocimiento facial ni de voz"). Ver §11.
13. Fecha y versión.

## 6. Cartel de cámaras y LPR (físico, en el acceso)

> **ZONA VIDEOVIGILADA.** Este condominio graba imágenes y lee patentes de vehículos por seguridad y control de acceso. En el citófono te atiende una asistente de inteligencia artificial. Responsable: [Administración del condominio, RUT]. Conservación: imágenes 30 días; registros de acceso 90 días. Más información y ejercicio de derechos: [correo] / [QR a la política].

El cartel va visible **antes** de entrar al área grabada.

## 7. Evaluación de impacto liviana (EIPD)

El art. 15 ter probablemente no la exige a un condominio, porque no es gran escala. Igual se hace como buena práctica y como material de tesis.

| Riesgo | Medida | Riesgo residual |
|---|---|---|
| Acceso indebido entre condominios | Aislamiento por condominio (P5), jerarquía de roles y auditoría | Bajo |
| Exposición de imágenes con personas | Retención de 30 días (el backend borra el objeto en R2), bucket privado sin URLs públicas ni presignadas (se sirven por el backend con sesión, permiso y alcance por condominio), claves opacas, foto fuera del socket (P6), sin reconocimiento facial | Medio: viajan a OpenAI para el análisis de anomalías y se almacenan en un tercero (Cloudflare R2)
| Transferencia de voz a EE.UU. | Aviso previo, minimización y DPA de OpenAI | Medio: Realtime sin ZDR y retención de 30 días del proveedor |
| Decisión automatizada que niega el acceso | El LPR o la IA nunca niegan de forma definitiva; escala a una persona; el citófono siempre está disponible | Bajo |
| Perfilado de visitantes | Se eliminan los "frecuentes" del contexto (P6) y se anonimiza a los 90 días | Bajo |
| Datos personales en logs | Redacción desde la captura y `LOG_LEVEL` | Bajo |
| Brecha de seguridad | Hardening P2–P6 y deber de reporte a la Agencia (art. 14 sexies) | Medio: sin un procedimiento formal de respuesta a incidentes en el piloto |
| Video que sale del condominio (relay de cámaras, ver 7.1) | Pull on-demand: solo sale lo que alguien mira. Sin grabación en la Pi, túnel cifrado, ACL por tags y usuario del NVR con solo vista en vivo | Medio: un dataset de entrenamiento implica copias de imágenes fuera del condominio |

### 7.1 Relay de cámaras y dataset de entrenamiento (2026-10-16)

Una Raspberry Pi 3B en la conserjería retransmite las cámaras del NVR por **Tailscale** hacia el PC de desarrollo y, más adelante, al servidor central (kit en `edge/camera-relay/`). Cómo se trata cada aspecto:

- **Qué sale y cuándo:** solo los streams que alguien está mirando (on-demand). La Pi **no almacena video**. Su journald guarda las IPs de los lectores y los nombres de los paths, con un tope de 64 MB.
- **Encargado nuevo, Tailscale:** coordina las conexiones y solo ve metadatos (nodos, IPs y horarios). Hay que sumarlo al inventario de encargados de la política (5.3, punto 4).
- **Cifrado por tramo:**
  - **NVR → Pi:** viaja en claro por la LAN del condominio, porque RTSP del Hikvision no tiene TLS.
  - **Pi → consumidores:** va cifrado de punta a punta con WireGuard, también cuando pasa por los relays DERP de Tailscale.
  - **Mitigación del tramo en claro:** el usuario del NVR solo tiene "vista en vivo" y el relay solo puede hablar con la IP del NVR.
- **Antes de grabar cualquier dataset para entrenar** hacen falta tres cosas:
  1. autorización escrita de la administración (el responsable);
  2. definir la finalidad (entrenar y evaluar modelos de LPR y de detección de personas para la tesis), el plazo de conservación y la eliminación al cerrar la tesis;
  3. guardarlo cifrado y fuera del repo, con acceso solo de los autores.

  Las imágenes que se publiquen en la tesis van anonimizadas: patentes y rostros difuminados.
- **Transferencia internacional:** el servidor central (Hetzner) está en Alemania. La UE tiene un nivel de protección equivalente (RGPD), pero falta confirmarlo con la lista de la Agencia.

### 7.2 Datos de evaluación del LPR (2026-10-20)

Para calibrar el LPR de `porton-hd` se grabaron clips reales del portón y se armó una verdad terreno con las patentes ([vision.md](vision.md#evaluación-lpr-sobre-cámara-real-porton-hd)). Son datos personales (patentes e imágenes de personas), así que se tratan así:

- **Fuera del repo, que es público.** Los clips, el CSV de verdad terreno y las salidas del harness viven en `lpr/eval-data/`, que está en `.gitignore`. También se ignoran todo video bajo `lpr/` (`*.mkv`, `*.mp4`, `*.avi`, `*.mov`) y las salidas `replay-*.json`. Solo se versiona la herramienta (`lpr/tools/replay_eval.py`), nunca los datos.
- **Documentos y reportes sin patentes reales.** Las pasadas se publican anonimizadas como P1…P8 y los clips no se identifican por nombre, porque el nombre lleva fecha y hora. El reporte del harness enmascara las patentes salvo con `--show-plates`, que es solo para uso local.
- **Logs del worker enmascarados.** `lpr/utils/pii.py` (`mask_plate`) aplica la misma regla que `maskPlate` del backend: quedan los 2 primeros y los 2 últimos caracteres (`AB**12`). Se usa en todos los logs de lecturas, emisiones y dedupe, y en el DTO que se loguea en dry-run, que además va sin la imagen base64. El POST al backend sí lleva la patente real, porque es el dato del tratamiento.
- **Tests con patentes sintéticas.** Ningún test del worker, del backend ni del frontend usa patentes vistas en las cámaras.
- **Borrado al terminar.** Cuando termine la calibración, los clips y la verdad terreno de esta prueba se borran del equipo de desarrollo, incluidas las copias temporales. Si hiciera falta un dataset de evaluación permanente para la tesis, rigen los tres requisitos de 7.1: autorización escrita, finalidad y plazo definidos, y almacenamiento cifrado.

## 8. Incierto o pendiente

- Prórroga de la vigencia, normativa de la Agencia (videovigilancia, LPR, formato de reporte de brechas) y lista de países adecuados.
- Firmar o aceptar el DPA de OpenAI y revisar el del proveedor SMTP y el de **Cloudflare** (R2). Definir la **jurisdicción/región del bucket** de R2 (ubicación de los datos) y, si queda fuera de Chile, incluirlo en las transferencias internacionales de la política (sección 5 del §6). Las imágenes que ya estaban en Cloudinary quedan para **limpieza manual** (D14).
- Revisión legal de los textos. Audio pregrabado del aviso en el hub, para no depender del modelo (follow-up).
- Anexo del dataset de entrenamiento (finalidad, plazo, custodia y anonimización para la tesis) y autorización escrita de la administración para el relay (7.1).
- Borrar los clips y la verdad terreno de la evaluación del LPR del 2026-10-20 al cerrar la calibración (7.2).
- Bitácora peatonal (§10): la foto del cuadro no se puede buscar por titular (no hay RUT ni patente), así que la supresión y la exportación (§4) no la alcanzan; solo la cubre la retención corta. Revisar con el cartel (§6) que mencione la cuenta de entradas y salidas de personas.

## 9. Anexo: Guardián visual (2026-10-22)

El Guardián detecta personas (intrusión y merodeo); sus fotos y textos son datos personales. Qué cambió y qué falta:

- **Sin JPG en disco ni en la BD.** El worker no escribe imágenes: el frame viaja en el POST, el backend lo sube a **Cloudflare R2** (bucket privado) y la BD guarda solo la clave (`anomaly_events.snapshotKey`); la foto se sirve por `GET /anomalies/:id/snapshot` con sesión y alcance por condominio. Sujeta a la retención de imágenes de 30 días (§3, `RETENTION_IMAGES_DAYS`): el backend borra el objeto. La fila se borra a los 90 días (`RETENTION_ANOMALIES_DAYS`).
- **Texto libre con posible dato personal.** `resolutionNote` (nota del revisor, hasta 500 caracteres) y `aiReasoning` (descripción de lo que la IA "ve") pueden nombrar o describir personas. Hoy se conservan los 90 días de la fila. La auditoría del cambio de estado guarda solo `{status, previousStatus}`, sin la nota.
- **Pendiente:** limpiar `resolutionNote` y `aiReasoning` junto con la imagen (a los 30 días) y cubrirlos en la supresión y la exportación de datos de un titular (§4); hoy el barrido de imágenes no los toca.
- **Frames a OpenAI.** El análisis envía la foto de la anomalía a OpenAI (Vision). Está acotado por un **presupuesto por condominio** (`AI_VISION_RATE_PER_MINUTE`, `AI_VISION_DAILY_CAP`) y sin foto o sin `OPENAI_API_KEY` no se envía nada. Sigue pendiente el DPA de OpenAI (§8) y decidir si cada condominio puede desactivar la IA.
- **Reconocimiento facial con efecto descartado** (dato biométrico, Ley 21.719): el Guardián no abre ni avisa nada por reconocer una cara. La comparación en sombra (§11) es solo medición, sin efectos.
- **Datos de evaluación.** Los clips para medir el Guardián siguen las mismas reglas que §7.2: fuera del repo, autorización de la administración y borrado al cerrar la calibración.

## 10. Anexo: bitácora peatonal del Guardián (2026-12-04)

Una cámara con Guardián puede tener una **línea de paso** sobre una puerta; cuando el recorrido de una persona la cruza, el sistema registra un **paso** y lo muestra en la pestaña de Trazabilidad. Decisión técnica: [D13](../05-decisiones-tecnicas.md#d13--bitácora-peatonal-línea-de-paso-y-tabla-propia). Contrato: `contracts/pedestrian-passage.json`.

- **Qué se guarda** (tabla `pedestrian_passages`): la **dirección** (`entry` o `exit`), la **hora** del cruce, la cámara, el número de seguimiento del detector (`trackId`, un entero que solo vale dentro de esa pasada), la confianza del detector y la **foto del cuadro** en el que se cruzó (un objeto en R2, referenciado por `snapshotKey`). Nada más: ni nombre, ni RUT, ni patente, ni descriptor de la persona.
- **Recorte del rostro (opcional, apagado por defecto).** Si el administrador activa el nivel `bestshot` en una cámara de acceso peatonal (`PATCH /cameras/:id/guardian-face`, permiso `cameras.enable-ia`), el paso guarda además un recorte del rostro de quien cruza (`faceKey` y `faceQuality`; un objeto en R2) para que la foto sirva al revisar un paso. **No se usa para identificar a nadie ni se convierte en plantilla biométrica** en esta versión. Se lee con `GET /pedestrian-passages/:id/face` (mismo permiso y alcance que la foto del paso; cada lectura queda en la auditoría y con límite por usuario), y se borra con el mismo plazo que la foto (`RETENTION_IMAGES_DAYS`, 30 días). Declarado en la política pública desde la versión 4.0 (2026-12-09, sección `biometria`).
- **No identifica personas (salvo el nivel `shadow`, §11).** Con `off` y `bestshot` no hay reconocimiento facial ni biométrico; no se vincula el paso con residentes, visitas ni vehículos, y el `trackId` no se puede cruzar entre pasos ni entre cámaras. Cuenta **recorridos**, no personas: la misma persona que entra y sale produce dos pasos sin relación.
- **No va a la IA, pero sí se almacena en un tercero.** A diferencia de las anomalías (§9), la foto del paso **no se envía a OpenAI**; **sí se guarda en Cloudflare R2** (encargado de almacenamiento, bucket privado; ver §8 y D14), que antes no era el caso: el endpoint de ingesta no invoca el análisis de visión, no consume el presupuesto de IA (`AI_VISION_*`), no emite por WebSocket y no genera notificaciones. Solo se lee con sesión humana del propio condominio.
- **Quién la ve.** Solo quien tiene `detections.read` **y** `condominium.view-all` (Administrador y Conserje) y solo del propio condominio; un residente no ve nada. El listado **no** trae la foto: trae `hasSnapshot` y la imagen se pide a `GET /pedestrian-passages/:id/snapshot` con el mismo permiso.
- **Retención.** La foto (el objeto en R2) se borra a los **30 días** (`RETENTION_IMAGES_DAYS`) y la fila a los **90 días** (`RETENTION_ANOMALIES_DAYS`), con el mismo `RetentionService` y las mismas variables que las anomalías (§3). Una foto sigue siendo una imagen de una persona: por eso se aplica el plazo de imágenes y no el de la fila. Si se elimina la cámara, sus pasos se borran con ella y también sus objetos en R2 (se borran antes de la fila: no quedan huérfanos).
- **Base de licitud y aviso.** La misma de la videovigilancia del acceso (art. 13 d, §2): el cartel de cámaras (§6) debe poder leerse como que las cámaras también **cuentan entradas y salidas** de personas.
- **Marcas de tiempo.** Se guardan con zona horaria (`timestamptz`).

## 11. Versión 5.0 de la política: reconocimiento facial solo con autorización (2026-12-10)

La versión **5.0** (vigente desde el **2026-12-10**) reemplaza a la 4.0 y es la que acompaña a las pantallas del registro del rostro (módulo [biometria](biometria.md)). Un tratamiento nuevo es un cambio de versión mayor, y **quien ya aceptó una versión anterior la acepta de nuevo** con la pantalla "La política cambió" (`/policy-update`). Esa aceptación **bloquea solo a los residentes** (cuenta cuyo destino natural es `/resident`): hasta aceptar solo ven la propia pantalla y Mi perfil ("Privacidad y mis datos" y "Reconocimiento en el acceso"), con la salida "No acepto: ver o borrar mis datos", para ejercer sus derechos sin aceptar. Al **personal** (administrador, conserje, seguridad) no se le bloquea ni redirige: ve una franja de aviso con "Revisar" y en la pantalla puede elegir "Ahora no".

Qué cambió respecto de la 4.0:

- **Sección 12** pasa de "Sin reconocimiento facial ni de voz" a **"Reconocimiento facial solo con tu autorización"**. Declara: que es opcional y solo para mayores de 18 años; que se autoriza en un paso aparte y se revoca desde Mi perfil (el código numérico se borra en el momento; el recorte también y, si el almacenamiento falla, en el siguiente barrido diario; también se borran los resultados de comparación asociados a la persona); qué se guarda (por toma, un código numérico y un recorte pequeño; la foto original no se guarda; la autorización con su fecha, versión del texto y datos técnicos de la conexión); por cuánto tiempo (mientras dure la autorización y como máximo 365 días sin actividad registrada en el sistema, `RETENTION_BIOMETRICS_INACTIVE_DAYS`); que tras revocar el servidor conserva la fila de la autorización como revocada (fecha, versión del texto, edad registrada y motivo), y que la dirección IP y el navegador desde los que se dio se conservan hasta 365 días después de la revocación (`RETENTION_BIOMETRIC_EVIDENCE_DAYS`) y luego se borran, o de inmediato si la persona pide la supresión de sus datos; que las copias de respaldo de la base pueden conservar los códigos hasta que la copia caduque (**plazo pendiente**: ver §6 de biometria.md); que, donde el condominio lo activa en una cámara de acceso peatonal (`shadow`), **el sistema compara el rostro de quien cruza con los rostros registrados, en modo de prueba**: el resultado solo lo ve la administración (y el soporte de la plataforma) para medir si acierta, un administrador confirma a mano quién era, no abre puertas ni portones, no avisa a nadie y ni conserjes ni residentes lo ven (si llegara a tener un efecto, se publica una versión nueva); un apartado propio, **"Si cruzas por una cámara con comparación y no registraste tu rostro"** (el rostro se procesa de forma transitoria, el código se calcula en memoria y se descarta, y solo queda junto al paso que no hubo identificación, el motivo y un número de parecido, sin nombre ni vínculo con ninguna persona, hasta que se borra la foto del paso: 30 días); qué se guarda cuando sí hay identificación y por cuánto tiempo (el de la foto del paso), y que al revocar, caducar, dar de baja o anonimizar la cuenta se borran los resultados asociados a la persona; el **control de duplicados** (la administración ve solo los nombres de dos cuentas con rostros muy parecidos y un número); que la base de datos (códigos y resultados) está en servidores en Alemania, fuera de Chile, y que las imágenes y recortes van a Cloudflare (**región de R2 por confirmar**: `TODO(policy)` en `PrivacyPolicyContent.tsx`), sin afirmar que todo está en la Unión Europea; que las tomas no se usan para entrenar ni ajustar sistemas sin autorización; que la administración y el operador de la plataforma (soporte) ven quién autorizó y cuántas tomas tiene, nunca imágenes, y que cada lectura y confirmación de resultados queda en la auditoría; y que la voz no se usa para identificar a nadie. Las frases "no identifica a nadie" del registro de personas en la puerta y del recorte quedan acotadas a "por sí solos / con esa opción sola". El texto visible no cita un artículo concreto: dice "tu consentimiento expreso, que la ley exige para datos sensibles como los biométricos".
- **Datos que tratamos** suma la categoría "Rostro" (el registro, solo si se autoriza, y el resultado de la comparación donde se activa) y deja de afirmar que "no se tratan datos sensibles". **Finalidades** suma el registro del rostro con base en el consentimiento y la comparación en sombra (para quien registró su rostro, su consentimiento; para el resto, solo tratamiento transitorio: **la base de licitud no se afirma en el texto visible hasta tener la opinión jurídica**). **Decisiones automatizadas**: la comparación no produce efectos sobre la persona. **Proveedores**: Cloudflare también guarda los recortes del rostro. **Fuentes** y **Decisiones automatizadas** suman una línea cada una. **Tabla de plazos** suma "Registro de tu rostro" (365 días sin actividad registrada en el sistema) y "Constancia de tu autorización de rostro" (365 días desde que se revoca, para la dirección IP y el navegador; si se piden borrar los datos, se borran de inmediato) y "Resultado de la comparación de rostros" (30 días, `RETENTION_DAYS.faceComparison`, con la foto del paso: el servidor lo borra con `RETENTION_IMAGES_DAYS`; si se cambia ese plazo, cambiar también la cifra del frontend).
- **Descarga de datos** (`DATA_EXPORT_CONTENTS`, `formatVersion` 7; suma los pasos en que el sistema propuso a la persona o un administrador la confirmó: fecha, cámara y resultado): por cada autorización, la versión del texto, las fechas en que se dio y se revocó, el motivo, la edad registrada, la declaración de mayoría de edad y la dirección IP y el navegador mientras se conservan (salen vacíos una vez vencido su plazo); más las tomas activas (posición, calidad y fecha) y, si la persona pidió cambiar su correo y el enlace sigue vigente, la dirección nueva completa con la fecha de la solicitud y su vencimiento (nunca el enlace ni su código). Sin imágenes ni códigos.
- **Textos del asistente**: el paso Privacidad dice "Reconocimiento de tu rostro: el registro de tu rostro es opcional y se autoriza aparte. Donde el condominio activa la comparación en el acceso, solo la administración ve el resultado y no abre nada. No usamos tu voz para identificarte." y el permiso de cámara, "La usamos para tu foto de perfil y, si lo autorizas, para registrar tu rostro".
- **Trazabilidad**: las notas de la ficha de persona y del recorte (bitácora peatonal, §10) dicen "Aquí no se muestra quién es la persona", cierto con los tres niveles (la comparación en sombra nunca se muestra ahí, que también ve el conserje).
- **Pantallas**: el selector de tres niveles del Guardián (apagado, mejor recorte, comparar en prueba), con aviso en línea al elegir comparar y los motivos cuando no se puede (permiso `biometrics.manage` o función apagada); ver [biometria §8](biometria.md).

**Comparación en sombra y personas no registradas.** Con `shadow` el sistema procesa el rostro de todas las personas que cruzan, no solo de quienes se registraron (no hay forma de saberlo antes de comparar). De quien no está registrado el código se calcula en memoria en el worker y se descarta: nunca llega al backend ni se guarda; solo queda una fila ligada al paso con "no hubo identificación", el motivo y un número de parecido, que se borra con la foto del paso. **Pendientes operativos antes del piloto real:** (1) un aviso visible en el acceso de que hay comparación facial en sombra; (2) empezar con voluntarios; (3) opinión jurídica sobre la base de licitud para comparar a personas no registradas (Ley 21.719, postergada a oct-2027 pero aplicable en el diseño). Detalle técnico: [biometria §7](biometria.md).

Versión en tres lugares que deben coincidir: `frontend/src/helpers/privacyPolicy.ts`, `backend/src/privacy/privacy-policy-version.ts` y `contracts/resident-onboarding.json`. Pendiente: fijar el plazo de los respaldos, y **validar con asesoría legal** el texto de la sección 12 y el artículo que sirve de base legal del consentimiento sobre datos sensibles (no se cita en el texto visible hasta confirmarlo).

**Nota operativa: la retención no puede apagarse.** La política promete dos borrados que hace el barrido de retención: la caducidad del registro del rostro tras 365 días sin actividad (`biometricsInactive`) y el borrado de la dirección IP y el navegador de una autorización revocada tras 365 días (`biometricConsentEvidence`). Ambos son de datos personales y **no corren si `RETENTION_ENABLED=false`** (solo corre la limpieza técnica, entre ella el reintento del borrado de recortes pendientes). Apagarlo, o usar `RETENTION_DRY_RUN=true`, deja de cumplir lo que la política dice; si se cambia alguno de los dos plazos (`RETENTION_BIOMETRICS_INACTIVE_DAYS`, `RETENTION_BIOMETRIC_EVIDENCE_DAYS`), hay que cambiar también `RETENTION_DAYS` en `frontend/src/helpers/privacyPolicy.ts` y publicar una versión nueva de la política.

## 12. Anexo: cruces de vehículos y métricas LPR (2026-12-18)

Tabla `vehicle_crossings` (detalle técnico y definiciones en [metricas-lpr.md](metricas-lpr.md)).

- **Finalidad.** Medir dos indicadores de la tesis y del funcionamiento del sistema: el porcentaje de vehículos cuya patente se lee y el tiempo de respuesta de la apertura del portón. No se usa para controlar el acceso, identificar personas ni seguir a un vehículo en particular.
- **Qué se guarda y volumen.** UN registro por **cada** vehículo que entra o sale por la cámara de conteo (Portón HD), **con o sin patente leída**: hora, sentido, cámara, cómo se leyó la patente (`readBy`), la patente solo si el sistema ya la había leído, y **dos fotos** (recorte del vehículo y cuadro con su caja; pueden mostrar la patente, a los ocupantes o a peatones). El volumen es el del tráfico total del acceso, mayor que el de las detecciones (que solo existen con patente). Las cámaras exteriores también emiten cruces, pero se guardan como diagnóstico (`counted = false`).
- **Retención.** Fotos: **30 días** (`RETENTION_IMAGES_DAYS`; se borra el objeto en R2 y se vacía la clave). Patente: se enmascara a los **90 días** (`RETENTION_ACCESS_LOG_DAYS`). La fila anonimizada se conserva (las métricas la cuentan: hora, sentido, cámara, `readBy`).
- **Cola de respaldo de imágenes (`media_outbox`).** Retención y supresión borran con `MediaService.deleteImages`, que **primero** elimina las filas de la cola con esa clave y luego el objeto; si el job de subida ya estaba subiendo, el drenador detecta que su fila no existe y borra el objeto recién subido. Una clave ya vaciada no se vuelve a subir.
- **Límites del derecho de supresión.** La supresión por patente (`POST /privacy/erasure`) encuentra los cruces con esa patente o enlazados a una pasada con esa patente. **No alcanza** a los cruces `readBy = 'none'` **sin pasada** (no tienen patente asociada que buscar): esos solo los barre la retención (fotos a los 30 días). La supresión por RUT no los toca.
- **Derecho de acceso.** La exportación de datos del titular (`data-export`) **no incluye** estos cruces (mismo vacío que ya tienen las detecciones por patente).
- **Acceso interno.** Solo `detections.read` con `condominium.view-all`; la exportación y las lecturas de imagen quedan auditadas (`DATA_EXPORT` / `READ`).
- **Pendiente de revisar:** la EIPD de §7 (nuevo tratamiento: fotos de **todos** los vehículos del acceso, no solo los con patente) y el texto del cartel de §6 (mencionar el conteo de vehículos con fotografía).

## Fuentes (consultadas el 2026-10-09)

- [BCN, Ley 21.719](https://www.bcn.cl/leychile/consulta/obtxml?opt=7&idNorma=1209272)
- [OpenAI, Your data (retención y ZDR)](https://developers.openai.com/api/docs/guides/your-data)
- [OpenAI, Data Processing Addendum](https://openai.com/policies/data-processing-addendum/)
- [CPLT, Oficio 2309/2017, recomendaciones sobre dispositivos de vigilancia](https://www.consejotransparencia.cl/wp-content/uploads/2020/01/RECOMENDACIONES-Dispositivos-de-Vigilancia.pdf)
- [IAPP, puntos pendientes de la reforma en Chile](https://iapp.org/news/a/protecci-n-de-datos-personales-puntos-pendientes-antes-de-la-entrada-en-vigor-de-la-reforma-en-chile)
- [Carey, proyecto de postergación](https://www.carey.cl/gobierno-ingresa-proyecto-de-ley-que-posterga-en-un-ano-entrada-en-vigor-de-la-ley-sobre-proteccion-de-datos-personales)
