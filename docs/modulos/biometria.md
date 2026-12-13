# Biometría: consentimiento y enrolamiento del rostro del residente (entrega 3.B, backend)

Módulo `backend/src/biometrics`. Contrato exacto (endpoints, cuerpos, códigos, canal al servidor de visión): [`contracts/biometrics.json`](../../contracts/biometrics.json), fijado por `biometrics.contract.spec.ts`. Aquí van el modelo, las reglas de purga y el despliegue.

## 1. Qué hace

El residente (mayor de 18 años) da un **consentimiento biométrico** explícito y registra su rostro desde una selfie, una **pose a la vez** (`front`, `left`, `right`, `down`, `up`). El backend manda la foto al servidor de visión (`lpr/`, `POST /face/analyze`), que valida la pose y la calidad y devuelve un **vector** (512 float32) y un **recorte alineado** de 112x112. El backend guarda **solo** esos dos: la foto original nunca se persiste.

Reglas que el backend impone además del análisis:

- **El consentimiento exige SIEMPRE `adultDeclared: true`** (también si la cuenta registra una edad >= 18: esa edad la escribe la propia persona o la administración). Se guarda la edad registrada al otorgar (`ageAtGrant`). Si la edad de la cuenta pasa a ser menor de 18 (perfil propio o edición por administración) se revoca el consentimiento y se purgan las poses en la misma transacción (motivo `underage`).
- **Todas las poses son de una sola persona.** `front` es obligatoria y va primero (409 `FRONT_REQUIRED` sin llamar al manager). El vector de toda otra pose debe parecerse al de `front` (similitud coseno >= `FACE_SAME_PERSON_MIN_SIMILARITY`, 0,20); si no, 422 `different_person` y no se guarda nada. Al reemplazar `front` habiendo otras poses se compara contra todas. **El umbral es una estimación sin calibrar**, deliberadamente baja (un mismo rostro de perfil baja mucho la similitud): descarta a alguien claramente distinto, no verifica identidad. Hay que medirlo con datos del piloto. Los vectores solo viven en la capa de repositorio y nunca se registran.
- **Consentimiento y poses son por persona y condominio.** Una cuenta que opera en dos condominios consiente, enrola y revoca en cada uno por separado; la administración solo alcanza el condominio del actor. La baja de la cuenta, la anonimización, la supresión, la edad < 18 y la inactividad purgan todos los condominios.
- **Concurrencia hacia el manager.** Un registro en curso por persona (429 `FACE_IN_PROGRESS`) y un tope de análisis simultáneos por proceso (`FACE_ANALYSIS_MAX_CONCURRENT`, 2; 429 `FACE_BUSY`, reintentable). Un 429 del manager (o un 503 con detalle «busy») también es `FACE_BUSY`. El backend no sigue redirecciones ni usa proxy de entorno hacia el manager. El tope es por proceso: con N instancias del backend el máximo real es N veces ese valor.
- **Límites del multipart.** Un archivo y un solo campo (`pose`, <= 32 bytes, nombre plano): más campos, valores grandes o nombres anidados responden 400 antes del handler (también con la función apagada). Lo mismo, sin campos de texto, en la foto de perfil.
- **Rechazos.** Los 422 no se auditan uno a uno: se cuentan por consentimiento (`rejectedCount`) y al llegar a 20 en 24 horas se deja UNA entrada `FACE_ENROLL_REJECTED_BURST` por ventana (sin datos de la imagen).

Quedan "enrolados" quienes tienen consentimiento vigente **con la versión actual del texto**, la pose `front` y al menos 3 poses activas. (El uso del vector para reconocer a la persona en el acceso existe **solo en sombra**, ver [§7](#7-modo-sombra-entrega-3c); no tiene ningún efecto.)

## 2. Modelo de datos

Migración `1791780000000-Biometrics`.

| Tabla | Para qué | Claves |
|---|---|---|
| `biometric_consents` | Un consentimiento por persona, condominio y versión del texto, con la **evidencia** de lo aceptado: `textSha256` (hash del texto exacto), `ageAtGrant`, `ip` (<= 64) y `userAgent` (<= 300); y el contador de fotos rechazadas (`rejectedCount`, `rejectedWindowStartedAt`, `lastRejectedAt`). **Las filas nunca se borran**: revocar fija `revokedAt`, `revokedById` (null si fue la propia persona) y `revokeReason` (`self`, `admin_on_request`, `account_disabled`, `erasure`, `text_changed`, `underage`, `inactive`). | UNIQUE parcial: un solo vigente (`revokedAt IS NULL`) por usuario y condominio |
| `face_enrollments` | Una pose: `embedding` (bytea, 2048 bytes), `model`, `photoKey` (clave R2 del recorte), `quality`, `source` (`selfie`; `camera` reservado, sin implementar), `deletedAt` (baja lógica), `purgedAt`. FK al consentimiento `ON DELETE RESTRICT`. | UNIQUE parcial: una pose activa (`deletedAt IS NULL`) por usuario, condominio y pose |

La entrega 3.C suma `face_identifications` (migración `1791790000000-FaceShadowIdentification`): una fila por paso peatonal en cámara `shadow`, con la persona identificada (`matchedUserId`, solo si hubo identificación y esa persona seguía registrada), los números crudos (`score`, `margin`, `votes`, `frames`, `reason`, `model`, `galleryVersion`, `threshold`, `minMargin`) y la revisión humana (`reviewOutcome`, `confirmedUserId`, `reviewedById`, `reviewedAt`). La revisión a ciegas (migración `1791840000000-FaceReviewBlind`) suma `proposalSeenAt` (cuándo se mostró la propuesta) y `proposalSeen` (valor fijado al revisar). Ver [§7](#7-modo-sombra-entrega-3c).

El recorte vive en R2 bajo `users/{userId}/face/{uuid}.jpg` (**no** bajo `org/`, que el bucket borra solo a los 120 días: la biometría dura lo que dure el consentimiento). `contracts/media-storage.json` lo documenta.

### Regla dura: ninguna pose activa sin consentimiento vigente

La impone el servicio **y la base** (dos triggers):

- `TRG_face_enrollments_guard` (antes de insertar o cambiar una pose activa): exige vector de 2048 bytes, recorte y un consentimiento **vigente de la misma persona y el mismo condominio**, que bloquea con `FOR SHARE`.
- `TRG_biometric_consents_guard` (diferido, al confirmar): rechaza un consentimiento revocado que aún tenga poses activas. Por eso toda revocación purga las poses **en la misma transacción**.

Concurrencia: dar de baja o subir una pose, y revocar, bloquean primero la fila del consentimiento vigente (`FOR UPDATE`). **Orden de bloqueo único: el consentimiento ANTES que la fila de la persona** (una subida toma un `KEY SHARE` sobre `user` al insertar); por eso la anonimización bloquea los consentimientos antes de `user`. Una subida en curso hace esperar a la revocación (y esta la barre); si la revocación gana, la subida ve el consentimiento revocado y responde 409 (y borra el recorte que ya había subido). Dos subidas simultáneas de la misma pose se serializan y dejan una activa.

## 3. Purgar

**Purgar** una pose = `embedding` y `photoKey` en NULL, objeto de R2 borrado y `deletedAt`/`purgedAt` fijados; **la fila queda como rastro**.

1. En la transacción (revocación, baja de cuenta, supresión, borrar una pose): se anula el `embedding` y se fija `deletedAt` en el acto. El vector deja de existir aunque R2 esté caído.
2. Al confirmar: se borra el objeto de R2 y, solo si se borró, `photoKey = NULL` y `purgedAt = now()` (condicionado a la clave leída).
3. **Objetos huérfanos.** `storage.put` ocurre antes del INSERT: si el proceso muere entre ambos, o el borrado compensatorio falla (queda en el log), queda un `users/{id}/face/{uuid}.jpg` sin fila. Al purgar a una persona (revocar, deshabilitar, anonimizar, suprimir, edad, inactividad) se **lista el prefijo `users/{id}/face/` y se borra todo lo que ninguna fila referencie** (`sweepOrphanFaceObjects`; si el listado falla, solo se registra). Borrar una pose suelta no barre el prefijo. Limitación: una subida de otro condominio de la misma persona que esté exactamente entre su `put` y su INSERT podría perder su objeto; es una ventana de milisegundos y el registro se reintenta.
4. Si R2 falla, la fila conserva `photoKey` (sin `purgedAt`) y el barrido de retención **`faceEnrollmentsPurge`** lo reintenta cada noche (`backend/src/privacy`): usa el mismo mecanismo de `mediaKeyColumn` que anomalías y pasos peatonales. Es limpieza **técnica**: corre aunque `RETENTION_ENABLED=false`, porque una revocación no puede quedar a medias por apagar la retención. Margen de 10 minutos para no competir con la propia operación.

Quién purga y con qué motivo de revocación:

| Evento | Motivo | Dónde |
|---|---|---|
| La persona revoca (`DELETE /biometrics/me/consent`) | `self` | `BiometricsService.revokeOwnConsent` |
| La administración revoca a pedido (`DELETE /biometrics/users/:userId/consent`) | `admin_on_request` (con el administrador como actor) | `BiometricsService.revokeForAdmin` |
| Se deshabilita la cuenta | `account_disabled` | `UsersService.disable`, misma transacción de la baja |
| Se anonimiza la cuenta | `erasure` | `UsersService.anonymizeDisabledUser` (idempotente, misma transacción) |
| Supresión por RUT (`POST /privacy/erasure`) | `erasure` | `ErasureTransaction.purgeBiometrics`, misma transacción; la respuesta suma `anonymized.biometricConsents` y `deleted.biometricPoses` |
| La edad de la cuenta pasa a < 18 | `underage` | `UsersService.save` / `update`, misma transacción que guarda la edad |
| Sin actividad por `RETENTION_BIOMETRICS_INACTIVE_DAYS` | `inactive` | Barrido `biometricsInactive` (por condominio) |
| Se acepta una versión nueva del texto | `text_changed` (reemplaza el consentimiento; las poses activas pasan al nuevo, no se purgan) | `BiometricsRepository.grantConsent` |

**Cambio de versión del texto.** Si cambia `BIOMETRIC_CONSENT_TEXT_VERSION` (`biometric-consent-version.ts`), quien aceptó otra versión pasa a `consent.current: false` y `enrolled: false` hasta que acepte de nuevo; mientras tanto no puede subir poses (409 `CONSENT_REQUIRED`). No se purga nada automáticamente.

**Identificación en sombra al purgar.** `revokeAndPurgeBiometrics` **BORRA** las filas de `face_identifications` donde la persona es `matchedUserId` o `confirmedUserId`, **en la misma transacción** y con el mismo alcance (un condominio, o todos); con motivo `erasure` además deja `reviewedById` en NULL donde la persona fue quien revisó (un revisor anonimizado). Revocar borra de verdad: no queda ningún resultado asociado a la persona (ni números). Las filas de otras personas siguen hasta su plazo (§6).

**Exportación de datos** (`GET /auth/me/data-export`, `formatVersion` 7): sección `biometrics` con, por cada consentimiento, `textVersion`, `grantedAt`, `revokedAt`, `revokeReason`, `ageAtGrant`, `adultDeclared`, `ip` y `userAgent` (la evidencia es dato de la propia persona; `ip`/`userAgent` salen `null` una vez vencido su plazo), las poses activas (pose, fecha, calidad) y `faceIdentifications`: los pasos en que el sistema la identificó o un administrador la confirmó (`crossedAt`, `cameraName`, `identifiedBySystem`, `confirmedByAdministrator`), sin datos de terceros ni puntajes. Sin vectores, imágenes ni claves. Sigue fuera de la exportación el hash del texto (no es un dato personal) y el contador de rechazos de fotos.

**Texto del consentimiento.** Vive en `biometric-consent-version.ts` junto a su versión y se expone en `GET /biometrics/me` (`consentText`): la pantalla muestra exactamente lo que se firma y se guarda su SHA-256. `biometric-consent-version.spec.ts` fija el hash de cada versión publicada: cambiar el texto sin subir la versión hace fallar el test. Versión vigente `1.1`; la `1.0` nadie la aceptó (la función nunca se encendió en ningún ambiente) y su hash sigue en la lista del spec. **Todo cambio del texto exige versión nueva.** Subir la versión deja a todos con `consent.current: false` hasta que acepten de nuevo (ver arriba).

## 4. Permisos, auditoría y límites

- **Administración** (`biometrics.manage`): `GET /biometrics/users` lista a las personas con consentimiento vigente, cada fila con `organization { id, name }`, `unit { id, identifier } | null` y `family { id, name } | null` (la casa y el hogar de la persona EN ese condominio; una sola consulta, sin N+1). El administrador de condominio ve solo el suyo; el super-administrador ve todos y cada fila dice cuál. `DELETE /biometrics/users/:userId/consent` toma el condominio de la sesión; el **super-administrador debe indicar `organizationId`** (query o body, UUID; sin él, 400) para no revocar en otro condominio de la misma persona.
- `biometrics.manage-own`: Residente, Administrador y Desarrollador (quien asigna el rol Residente debe tener todos sus permisos: `RoleAssignmentPolicy`). `biometrics.manage`: solo Administrador (y el Super Administrador, que recibe todos).
- `biometrics.review` (3.C): solo Administrador (y el Super Administrador). Revisión de la identificación en sombra. El Conserje y el Residente no lo tienen. Poner una cámara en `shadow` exige además `biometrics.manage` (`PATCH /cameras/:id/guardian-face`, 403 si falta; bajar de `shadow` no lo exige).
- Auditoría, módulo `BIOMETRICS`: `CONSENT_GRANT`, `CONSENT_REVOKE`, `FACE_ENROLL`, `FACE_DELETE`, `FACE_ENROLL_REJECTED_BURST`, `FACE_IDENTIFICATION_REVIEW` (un administrador revisó un paso: paso, resultado anterior y nuevo, persona confirmada; sin imágenes ni puntajes) y `READ` (lectura del recorte propio, del listado de personas y de la revisión), siempre con su actor. Nunca se guarda el vector, la clave del objeto ni una imagen (ni la IP/user-agent del consentimiento). **No** se auditan los rechazos de foto (422) ni las operaciones idempotentes sin cambios: el handler lo pide con `request.auditSkip` y **solo se respeta si declara `@Auditable({ allowSkip: true })`** (un handler sin esa opción se audita igual).
- Rate limit por usuario: subir poses 30 por 10 minutos (cada subida cuesta un análisis en CPU y los rechazos por calidad son normales); el resto, 60 por minuto; leer un recorte, 120 por minuto. Revisión (3.C): 60 por minuto (`biometrics-review`), duplicados 6 por minuto (`biometrics-review-duplicates`, coste cuadrático); galería del worker 30 por minuto por API key (`face-gallery-read`).

## 5. Despliegue

Variables (ninguna es obligatoria, ni en producción; todas pasan por `deploy/docker-compose.prod.yml` con default y están documentadas en `backend/.env.example` y `deploy/.env.example`):

| Variable | Default | Efecto |
|---|---|---|
| `FACE_ENROLLMENT_ENABLED` | `false` | Interruptor global. Apagado: `GET /biometrics/me` responde `enabled:false` y las escrituras 503 `FACE_UNAVAILABLE`; **revocar y purgar siempre funcionan**. |
| `WORKER_FACE_TIMEOUT_MS` | `30000` | Timeout de `POST /face/analyze` (1000 a 120000); debe superar el presupuesto de la petición del manager. |
| `FACE_ANALYSIS_MAX_CONCURRENT` | `2` | Análisis simultáneos hacia el manager por proceso (1 a 32); el resto 429 `FACE_BUSY`. |
| `RETENTION_BIOMETRICS_INACTIVE_DAYS` | `365` | Días sin actividad tras los que se revoca (`inactive`) y purga (1 a 1825). Ver §6. |
| `RETENTION_BIOMETRIC_EVIDENCE_DAYS` | `365` | Días que se conserva la IP y el user-agent de un consentimiento **ya revocado**, desde `revokedAt`; después se anulan (0 a 1825; 0 = se anulan al revocar). Ver §6. |
| `WORKER_MANAGER_URL`, `WORKER_MANAGER_SECRET` | ya existentes | Sin URL, el análisis responde 503. |

Orden recomendado:

1. Desplegar el backend con la migración (la corre el arranque). Con el interruptor apagado no cambia nada visible.
2. Desplegar el contenedor de visión con el endpoint `/face/analyze` y **montar los pesos de los modelos de rostro por volumen** en ese contenedor (no van en la imagen ni en el repositorio). Sin ellos el manager responde 503 y el backend lo traduce a `FACE_UNAVAILABLE`.
3. Verificar `POST /face/analyze` desde el backend (`WORKER_MANAGER_SECRET` igual en ambos lados).
4. Poner `FACE_ENROLLMENT_ENABLED=true` y reiniciar el backend. (Las pantallas y la política 5.0 viven en el frontend, ver §7; el contrato exige que backend, contrato y frontend tengan la misma versión de la política.)

**Tope de la foto.** El backend acepta hasta 2 MiB (`ENROLLMENT_MAX_UPLOAD_BYTES`); el manager, `LPR_FACE_ENROLL_MAX_IMAGE_BYTES` (default de `lpr/settings.py`, hoy 2.200.000), y un test de contrato cruzado falla si el del manager es menor. Además el manager rechaza (413, 400 al cliente) fotos con un lado > 4096 px o más de 8.000.000 de píxeles **antes** de decodificarlas (`lpr/face/enroll_request.py`, copiado en `contracts/biometrics.json`): **el cliente debe reducir la foto** (por ejemplo a ~1280 px de lado mayor, JPEG calidad ~0,85) antes de subirla.

Para apagarlo de urgencia basta `FACE_ENROLLMENT_ENABLED=false`: nadie puede dar consentimiento ni subir poses, y quien quiera revocar sigue pudiendo.

## 6. Para la política de privacidad

Lo que la política debe decir, y lo que todavía no está resuelto.

**Qué se guarda.** Por persona y condominio: el consentimiento (versión y hash del texto aceptado, edad registrada, IP y user-agent de quien consintió, fechas y motivo de revocación) y, por cada pose (hasta 5), un **vector** de 512 números (2048 bytes, en la base) y un **recorte** de 112x112 del rostro (objeto en R2, bajo `users/{id}/face/`). **La foto original nunca se guarda.** Se cuenta cuántas fotos se rechazaron (solo un número). Los vectores no se registran en logs ni en la auditoría.

**Por cuánto tiempo.**

| Dato | Plazo |
|---|---|
| Vectores y recortes | Mientras dure el consentimiento. Se purgan en el acto al revocar (propia o por la administración), al deshabilitar o anonimizar la cuenta, al suprimir datos por RUT y cuando la edad de la cuenta pasa a < 18. |
| Inactividad | `RETENTION_BIOMETRICS_INACTIVE_DAYS` (**365 días** por defecto) sin actividad: se revoca (`inactive`) y purga. No existe una columna fiable de «último acceso» (better-auth borra la sesión al vencer), así que la actividad es la más reciente entre el consentimiento, la última pose registrada y la última escritura de una sesión viva: sin sesión viva ni tomas nuevas, el rostro caduca a los 365 días de consentir. |
| Salir del hogar (`families.service` `removeMember`, cambio de familia) | **No** purga: la persona puede seguir viviendo en el condominio. Sí se purga al dejar de pertenecer al condominio o ser deshabilitada. |
| Consentimientos (filas, sin vector ni recorte) | Se conservan como rastro de qué se aceptó y cuándo (versión y hash del texto, edad al otorgar, fechas y motivo: no identifican por sí solos). |
| Evidencia del consentimiento (IP y user-agent) | De un consentimiento **vigente** se conserva mientras dure. Tras revocar (propia, de administración, inactividad, baja de la cuenta, menor de edad o cambio de texto) se conserva `RETENTION_BIOMETRIC_EVIDENCE_DAYS` (**365 días** por defecto) desde `revokedAt` y luego se anula en el barrido `biometricConsentEvidence` (con plazo 0, al revocar). Con anonimización de la cuenta o supresión por RUT (`erasure`) se anula en el acto. |
| Resultado de la identificación en sombra (`face_identifications`) | Se **borra** a `RETENTION_IMAGES_DAYS` (**30 días** por defecto), el mismo plazo de la foto del paso: sin foto no se puede revisar (categoría `faceIdentifications`, personal: la gobierna `RETENTION_ENABLED`). Antes: al revocar, deshabilitar, anonimizar o suprimir a la persona se **borran** en el acto las filas donde fue identificada o confirmada. **Con `RETENTION_ENABLED=false` el barrido no borra nada** (ni estas filas ni las fotos del paso): no debe encenderse `shadow` en un ambiente así, porque los resultados se acumularían sin límite. |
| Auditoría | `RETENTION_AUDIT_DAYS` (365). |

**Qué se guarda de cada comparación (3.C).** Por cada paso en una cámara en `shadow`: si el sistema identificó a una persona registrada, **esa** persona (y, si un administrador lo revisa, a quién confirmó que era), más números de parecido (`score`, `margin`), cuántos cuadros votaron, el motivo, el modelo, la versión de la galería, los umbrales usados, la hora y la cámara. **De quien no es reconocido no se guarda a qué residente se pareció: solo queda que no hubo identificación y un número de parecido, y se borra con la foto del paso.** No hay columna de «candidato» en ninguna tabla.

**Respaldos de la base.** Los respaldos de la base de datos **contienen los vectores** vigentes al momento del respaldo. El repositorio no define el plazo de conservación de los respaldos (la copia es de infraestructura, fuera del código). **Pendiente explícito:** fijar y documentar ese plazo; un vector purgado hoy puede seguir existiendo en un respaldo hasta que este expire, y la política debe decirlo con ese plazo.

**Qué incluye la exportación de datos** (`GET /auth/me/data-export`, `formatVersion` 7): los consentimientos (versión, fechas, motivo de revocación, edad al otorgar, declaración de mayoría de edad, IP y user-agent mientras existan), las poses activas (pose, fecha, calidad) y los pasos en que el sistema la identificó o un administrador la confirmó (fecha, cámara, resultado). No incluye vectores, imágenes, puntajes ni datos de terceros.

**Controles que faltan antes de que la identificación tenga algún efecto.** Hoy el rostro solo se registra y se compara **en sombra** (§7); nada lo usa para abrir, notificar ni autorizar, y su resultado solo lo ve la administración. Antes de mostrar el resultado a alguien o darle un efecto hace falta (ver también D11 en `docs/05-decisiones-tecnicas.md`):

1. **Verificación presencial o confirmación con la cámara del acceso** de que la persona que se enroló es quien dice ser (hoy cualquiera con una cuenta puede registrar un rostro ajeno si el rostro es de una sola persona: el control `different_person` solo garantiza coherencia entre las poses, no identidad).
2. **Detección de foto de foto / vivacidad** (un rostro mostrado en una pantalla o impreso).
3. **Duplicados entre cuentas**: el mismo rostro registrado en dos cuentas (suplantación o cuentas repetidas).
4. **Calibrar el umbral** de `different_person` con datos del piloto (hoy 0,20, sin calibrar; en la única medición real, seis recortes de una misma persona en la cámara de Acceso dieron entre 0,19 y 0,64).
5. **Nunca abrir solo por rostro**: el reconocimiento puede apoyar una decisión (confirmar a un residente con otra señal) pero no abrir una puerta o portón por sí solo.
6. El plazo de los respaldos (arriba) y la política de privacidad con el texto exacto del consentimiento.

## 7. Modo sombra (entrega 3.C)

**Qué es.** El nivel `shadow` de `guardianFaceMode` (`PATCH /cameras/:id/guardian-face`) hace que el worker Guardián compare a **toda persona** que cruza la línea de paso contra los rostros registrados y mande el resultado junto con el paso (`identity`, [`contracts/pedestrian-passage.json`](../../contracts/pedestrian-passage.json)). El backend lo guarda aparte y **no hace nada con él**: no abre, no notifica, no decide. Sirve para medir con revisión humana cuánto acierta el sistema. Contrato completo: sección `shadow` de [`contracts/biometrics.json`](../../contracts/biometrics.json).

**Flujo.**

1. Un administrador con `cameras.enable-ia` **y** `biometrics.manage` pone la cámara en `shadow` (403 si le falta `biometrics.manage`; bajar a `bestshot`/`off` solo pide `cameras.enable-ia` y **no borra** los resultados ya guardados: siguen su retención). `GET /anomalies/cameras/:id/zones` devuelve el nivel tal cual (`faceMode`).
2. El worker descarga la galería con `GET /workers/face-gallery?model=&version=` (llave de servicio): `{ version, model, people: [{ userId, vectors: [base64 de 2048 bytes] }] }`, o `{ version, model, unchanged: true }`. **Exige una llave con el permiso propio `face:gallery`** (`permissions.face = ['gallery']`; sin él, 403; la llave sigue sirviendo para todo lo demás). Solo el **super-administrador** puede emitir una llave así (`POST /auth/service-api-keys` con `faceGallery: true`; 403 para los demás) y queda en la auditoría de emisión. Entran solo personas **registradas** (consentimiento vigente de la versión **actual** del texto, cuenta activa, pose `front` y al menos 3 poses activas, contando solo las poses del `model` pedido) y solo sus poses de ese modelo; tope 2000 personas (con más se recorta y se registra un aviso sin datos personales). La `version` es un sha256 de condominio, modelo, versión del texto y los pares (id de pose, fecha de alta): cambia ante cualquier alta, baja, revocación o purga. La galería sale **vacía** (con su versión, para que el worker la baje al encenderse la primera cámara) si `FACE_ENROLLMENT_ENABLED` está apagado o si **ninguna** cámara del condominio está en `shadow`. **Es el único camino por el que un vector sale del backend** (`Cache-Control: no-store`, sin vectores en logs); cada entrega **completa** se audita solo con metadatos (`READ`, `ApiKey`, id de la llave, cantidad de personas y versión; nunca vectores ni ids de personas) y las respuestas `unchanged` no se auditan; un intento sin el permiso también queda registrado; `embedding-exposure.spec.ts` falla si otro controlador devuelve `embedding` o si otro archivo lo toca sin estar autorizado.
3. El worker compara en memoria y manda el paso con `identity` (`userId`, `score`, `margin`, `votes`, `frames`, `reason`, `model`, `galleryVersion`, `threshold`, `minMargin`). El backend la guarda **solo si la cámara está en `shadow` Y `FACE_ENROLLMENT_ENABLED` está encendido** (si no, la descarta en silencio y registra el paso igual; poner la cámara en `shadow` con el interruptor apagado responde 409). `identity` debe ser un objeto (un arreglo es 400). Incoherencias: `userId` solo con `reason: 'identified'` e igual a `candidateUserId` si este viene (si no, 400); con `identified` los números deben cuadrar (`score >= threshold`, `margin >= minMargin`, `1 <= votes <= frames`, `votes*2 > frames`; tolerancia 1e-4 por el redondeo a 4 decimales del worker) o 400; un `candidateUserId` con cualquier otro motivo **se descarta sin error** (tolera un worker desfasado) y nunca se guarda.
4. **Defensa ante revocación.** La persona identificada debe seguir «registrada» (misma regla que la galería) en ese momento, comprobado en una transacción que bloquea su consentimiento (mismo orden que la purga). Si ya no lo está **no se inserta ninguna fila**: el desfase de un minuto de la galería del worker no deja rastro de quien ya revocó.
5. Un fallo al guardar la identidad **no impide registrar el paso**; una identidad nunca existe sin su paso (FK `ON DELETE CASCADE`).
6. La administración revisa en `GET /biometrics/review/passages` y decide con `PUT /biometrics/review/passages/:passageId` (`confirmed` + `userId`, `unknown`, `unusable`; idempotente y corregible; auditado `FACE_IDENTIFICATION_REVIEW` con `{ passageId, previousOutcome, outcome, changed }`: **no** guarda a la persona confirmada). `confirmed` exige que `userId` esté **registrada** (misma regla de «registrada», con el modelo de la identificación): si no, 400 «Esa persona no tiene su rostro registrado; marca el paso como "no es nadie registrado"». `unknown` significa «no es nadie registrado» e incluye a residentes sin registro. Las fotos del paso se piden a las rutas del paso.

**Garantías.**

- Las lecturas normales del paso (`GET /pedestrian-passages`, `/:id`, `/stats`, `/:id/snapshot`, `/:id/face`), que también ve el Conserje, **no exponen nada** de la identificación (ni un booleano); lo fija un test del servicio y otro de arquitectura (el módulo de pasos no puede leer `face_identifications`).
- `biometrics.review` solo lo tiene el Administrador; el Conserje y el Residente reciben 403 (test HTTP). La revisión está acotada al condominio de la sesión; el super-administrador debe indicar `organizationId`.
- **Minimización.** `face_identifications` no tiene columna de candidato: de quien no se identifica no se guarda a qué residente se parecía; `score`, `margin`, `votes`, `frames`, `reason`, `model`, `galleryVersion`, `threshold` y `minMargin` se guardan siempre (son números y sirven para calibrar). Revocar, deshabilitar, anonimizar, suprimir y edad < 18 **borran** las filas donde la persona es `matchedUserId` o `confirmedUserId` en la misma transacción que la purga; anonimizar a un revisor deja `reviewedById` en NULL. Las filas se borran a `RETENTION_IMAGES_DAYS`.

**Buscar personas para confirmar** (`GET /biometrics/review/people?search=&limit=`). Devuelve `{ items: [{ userId, name, unit, family }] }` solo de personas **registradas** (consentimiento vigente de la versión actual del texto, cuenta activa, pose `front` y al menos `minPoses` poses **de algún modelo**). Diferencia con el `PUT`: este exige el modelo de **cada** identificación; la lista usa cualquiera, así que alguien listado puede dar 400 en un paso de otro modelo (la validación final es la del `PUT`). `search` se recorta y busca por nombre o identificador de unidad sin distinguir mayúsculas ni tildes (`%`, `_` y `\` son literales; sin la extensión `unaccent`: se normaliza con `translate`); con menos de 2 caracteres devuelve `items: []` (no se lista a todos), más de 80 es 400; `limit` 1..20 (10). Límite propio (60 por minuto). Se audita como lectura **sin el término buscado**: la auditoría guarda la ruta sin query string (`@Auditable({ omitQueryString: true })`).

**Casa en duplicados.** En `GET /biometrics/review/duplicates` cada cuenta (`a`, `b`) trae además `unit: { id, identifier } | null` y `family: { id, name } | null` (como `GET /biometrics/users`). El listado de pasos acepta además `cameraId` y devuelve `pendingCount` (pasos con identificación y sin revisar del condominio, independiente de filtros y página).

### Revisión a ciegas

Para medir al sistema sin sesgo de anclaje, el revisor decide **antes** de ver lo que propuso el sistema. Se hace en el servidor (el cliente no puede saltárselo pidiendo el listado).

- **Qué se oculta.** En `GET /biometrics/review/passages`, los pasos **pendientes** (sin revisión) cuya propuesta no se ha visto llevan `identification.matched`, `score`, `margin`, `votes`, `frames` y `reason` en `null` e `identification.proposalHidden: true`. `model`, `threshold`, `minMargin` y `createdAt` viajan siempre. Con `proposalHidden: true`, `matched: null` **no** quiere decir «nadie». Para que el filtro `reason` no revele la propuesta, solo se acepta con `reviewed=true` (con pendientes o sin `reviewed`: 400).
- **Cuándo se marca vista.** `GET /biometrics/review/passages/:passageId/proposal` devuelve la propuesta y fija `proposalSeenAt = now()` **solo la primera vez y solo si el paso sigue pendiente**. Es idempotente: una segunda lectura devuelve lo mismo y no cambia la fecha; en un paso ya revisado no marca nada. Desde entonces el listado la muestra (`proposalHidden: false`). La auditoría (lectura) guarda solo `{ passageId }`, no la identidad propuesta.
- **Cómo queda la revisión.** `PUT /biometrics/review/passages/:passageId` fija `proposalSeen` al guardar la **primera** revisión: `proposalSeen = (proposalSeenAt IS NOT NULL)`. Al **corregir** una decisión ya tomada, `proposalSeen` pasa a `true` (quien corrige ya vio todo). El cliente no lo envía (400 por propiedad desconocida). La respuesta del `PUT` trae el paso completo con la propuesta revelada y `review.proposalSeen`. Repetir la misma decisión del mismo revisor no cambia nada.
- **Filas anteriores.** Las revisadas **antes** de la migración quedan con `proposalSeen` NULL: se devuelven como `proposalSeen: true` y **no** cuentan como a ciegas en las métricas.
- **Cómo leer `blind` en métricas.** `GET /biometrics/review/metrics?blind=true` hace que `results` y `thresholdSweep` cuenten **solo** las revisiones a ciegas (`proposalSeen = false`); sin `blind` cuentan todas, como antes. `totals.blindReviewed` (siempre presente) son las revisiones a ciegas del rango; `totals.identifications`, `reviewed` y `pending` no cambian con `blind`. La respuesta repite `blind`. La precisión medida con `blind=true` es la que no está contaminada por haber visto la propuesta; compárala con la de todas para estimar el sesgo.

**Métricas** (`GET /biometrics/review/metrics?from&to&blind`). La verdad es la decisión del revisor; `M` = persona que el worker aceptó con su umbral, `C` = persona confirmada.

| Cifra | Definición exacta |
|---|---|
| `correctIdentifications` | `confirmed` y `M = C` |
| `incorrectIdentifications` | `confirmed` y `M` es **otra** persona (propuso a otro) |
| `falseIdentifications` (falsas) | `unknown` y `M` no es null (propuso a alguien y era un desconocido) |
| `missed` (omitidas) | `confirmed` y `M` es null: era una persona **registrada** (solo se puede confirmar a una) y el sistema no la identificó. Un residente sin registro se marca `unknown` y no cuenta aquí |
| `correctlyUnidentified` | `unknown` y `M` es null |
| `unusable` | el revisor marcó `unusable`; no entra en nada más |
| `excludedErased` | revisados no evaluables porque se borró la **cuenta** de una persona (la FK la dejó en NULL: `confirmed` sin `C`, o `reason = identified` sin `M`). Revocar el registro no lo produce: borra la fila entera |
| `evaluated` | suma de las cinco primeras |

**Barrido de umbral** (`thresholdSweep`, 0,15 a 0,60 de a 0,05). Solo cubre los pasos **identificados** (`M` no null) y evaluados: para cada `t`, el paso «sigue aceptado» si `score >= t` y (`margin` es null o `margin >= minMargin` de ese paso). Se informa `stillAccepted` (y de ellos `stillAcceptedCorrect` / `stillAcceptedIncorrect`) y `noLongerAccepted` (y cuántos de ellos eran aciertos, `noLongerAcceptedWereCorrect`). **Límite: solo se puede SUBIR el umbral.** Como de un paso no identificado no se guarda a qué residente se parecía, **no se puede afirmar si un umbral más bajo habría acertado**: de esos pasos solo se informa la distribución de `score` según la verdad (`unidentifiedScores.registered` = era una persona registrada, `unidentifiedScores.unknown` = era un desconocido; tramos de 0,05 entre 0,15 y 0,60, más `< 0,15` y `>= 0,60`, y `withoutScore`). El margen se deja como estaba y `votes`/`frames` vienen ya decididos por el worker. Cubre a lo sumo 20.000 revisados (`truncated: true` si hay más).

**Duplicados** (`GET /biometrics/review/duplicates?minSimilarity=`). Pares de cuentas **distintas** del condominio cuyas poses `front` del mismo modelo superan una similitud coseno (`cosineSimilarity`; default **0,55, sin calibrar**), solo con personas **registradas** (misma regla que la galería). `minSimilarity` va de 0,45 a 1 (por debajo, 400). **Coste cuadrático** (n(n-1)/2 comparaciones de 512 dimensiones): la carga se acota en SQL, cada vector se normaliza una vez a `Float32Array` y el cálculo cede el event loop cada pocas filas; se comparan a lo sumo 400 personas por modelo (~80.000 pares) y se devuelven a lo sumo 100 pares, los más parecidos primero; `peopleTruncated` / `pairsTruncated` avisan el recorte y el límite de 6 consultas por minuto lo acota. Los vectores no salen del servicio.

**Personas no registradas.** Se compara a **toda** persona que cruza por una cámara en `shadow`, no solo a quienes se registraron: no hay forma de saber antes de comparar si alguien está en la galería. Su código de rostro **se calcula en memoria en el worker y se descarta; nunca llega al backend** (el backend solo recibe el resultado: sin identificación, `score`, `margin`, etc.). Lo que queda de ellas es un paso con números de parecido sin ninguna persona asociada, que se borra con la foto del paso. **Pendientes operativos antes del piloto real:** (1) aviso visible en el acceso de que hay comparación facial en sombra; (2) empezar con voluntarios; (3) opinión jurídica sobre la base de licitud para comparar a personas no registradas (Ley 21.719, postergada a oct-2027 pero aplicable en el diseño).

**Despliegue.** Sin variables **obligatorias** nuevas. Opcionales (todas con default, ya en `deploy/docker-compose.prod.yml` y `deploy/.env.example`; solo las lee el worker): `LPR_FACE_GALLERY_REFETCH_SECONDS` (60, mín. 15), `LPR_FACE_GALLERY_MAX_AGE_SECONDS` (900), `LPR_FACE_MATCH_THRESHOLD` (0,35), `LPR_FACE_MATCH_MIN_MARGIN` (0,05) y `LPR_FACE_MATCH_BUDGET_SECONDS` (3). Umbral y margen son estimaciones **sin calibrar**. Hace falta además una llave de servicio **con `face:gallery`** para el worker Guardián (la emite el super-administrador). El servicio de enrolamiento (`/face/analyze`) y el de comparación (el worker Guardián) pueden cargar **cada uno su propia copia** del modelo de rostro (dos procesos, dos copias en memoria): cuenta para el dimensionamiento. Orden: migración (la corre el arranque) → worker nuevo (lee `faceMode` y la galería; un worker viejo ignora `shadow` y lo trata como `off`) → poner una cámara en `shadow`. Para apagarlo de urgencia: cámara a `bestshot`/`off` (el backend descarta la identidad en el acto) o `FACE_ENROLLMENT_ENABLED=false` (galería vacía y la ingesta deja de guardar la identidad). **No encender `shadow` con `RETENTION_ENABLED=false`**: el barrido no borraría los resultados ni las fotos del paso. **Texto de la autorización:** versión `1.1` (la `1.0` nadie la aceptó; su hash se conserva en la lista del spec). La `1.1` agrega: el equipo que opera la plataforma también puede ver los resultados (soporte), la comparación con otras cuentas para detectar duplicados, que el plazo de borrado es el de conservación de imágenes del condominio (30 días por defecto), la bitácora de auditoría de quién revisó (sin la identidad de la persona), el borrado de los resultados al revocar y que los datos se guardan en servidores fuera de Chile (Unión Europea). **Todo cambio de texto exige versión nueva.**

**Repetir una medición con `face_replay --gallery-vectors`.** `lpr/tools/face_replay.py` reevalúa clips con una galería real: `--gallery-vectors people.json` toma el JSON de `GET /workers/face-gallery` (la lista `people` o el objeto completo con `model`; el modelo debe coincidir con el embedder local). **Los vectores volcados son dato biométrico**: bajarlos solo con una llave `face:gallery`, guardar el archivo (y `--out`, `--gallery`, `--truth`) fuera del repositorio o en una carpeta sin versionar, y **borrarlos al terminar** (también las copias del terminal y de los respaldos). No subirlos a ningún sitio compartido.
## 8. Dónde viven las pantallas (frontend)

Todas usan la capa sin interfaz (`api/BiometricsAPI.ts`, `hooks/useBiometrics.ts`, `hooks/useFaceCaptureSession.ts`, `helpers/biometrics.ts`, `helpers/guardianFaceMode.ts`) y nunca muestran imágenes del rostro. Los resultados de la comparación en sombra (§7) los ve solo la administración, en una vista de revisión que se entrega aparte; ninguna de estas pantallas los muestra.

| Pantalla | Dónde | Quién |
|---|---|---|
| Paso "Reconocimiento en el acceso" del asistente | `components/onboarding/steps/FaceStep.tsx`, después de "Instalar y avisos"; solo cuenta en el total si la función se ofrece | Residente mayor de 18 con `manage-own` |
| Sección "Reconocimiento en el acceso" de Mi perfil | `components/biometrics/FaceProfileSection.tsx` (`/my-profile#reconocimiento`) | Quien tiene la función ofrecida o ya tiene autorización (para poder revocar con la función apagada) |
| Lista "Registro de rostro" | `components/biometrics/BiometricUsersList.tsx`, segunda vista de Usuarios (`/settings/users?view=face`, página en `?page=`, persona en `?person=`) | Solo con `biometrics.manage`; sin el permiso el control no aparece y el enlace cae en "Cuentas". Muestra persona, fecha de autorización, tomas ("n de 5") y estado; revocar a pedido con motivo opcional (máx. 300). No muestra la casa: la fila de `GET /biometrics/users` no la trae |
| "La política cambió" | `views/PolicyUpdateView.tsx` (`/policy-update`), compuerta `components/auth/PolicyAcceptanceGate.tsx` montada en `StackedLayout`; regla `needsPolicyAcceptance` en `helpers/homePath.ts` | Todas las personas con sesión que no aceptaron la política vigente (5.0), salvo el residente con el asistente pendiente (la acepta en su paso Privacidad) |
| Nivel del rostro por cámara | `components/camera-settings/sheets/GuardianSheet.tsx`, sección "Rostro de quien cruza": selector de tres niveles (apagado, mejor recorte, comparar en prueba) sobre `helpers/guardianFaceMode.ts`. Comparar exige `cameras.enable-ia` y `biometrics.manage`; con la función de rostro apagada el servidor responde 409. Una cámara ya en `shadow` que la persona no puede elegir se conserva al guardar otros campos | Con `cameras.enable-ia` |

Aceptar la política (`POST /auth/onboarding/accept-privacy`) no registra el rostro: la autorización es un paso aparte, con el texto exacto que entrega `GET /biometrics/me`. Si la sesión no trae `currentPrivacyPolicyVersion`, la compuerta no bloquea a nadie. La compuerta es de presentación: el servidor no exige todavía la versión aceptada.
