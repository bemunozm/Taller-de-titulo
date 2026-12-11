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

Quedan "enrolados" quienes tienen consentimiento vigente **con la versión actual del texto**, la pose `front` y al menos 3 poses activas. (El uso del vector para reconocer a la persona en el acceso es otra entrega; este módulo solo lo registra.)

## 2. Modelo de datos

Migración `1791780000000-Biometrics`.

| Tabla | Para qué | Claves |
|---|---|---|
| `biometric_consents` | Un consentimiento por persona, condominio y versión del texto, con la **evidencia** de lo aceptado: `textSha256` (hash del texto exacto), `ageAtGrant`, `ip` (<= 64) y `userAgent` (<= 300); y el contador de fotos rechazadas (`rejectedCount`, `rejectedWindowStartedAt`, `lastRejectedAt`). **Las filas nunca se borran**: revocar fija `revokedAt`, `revokedById` (null si fue la propia persona) y `revokeReason` (`self`, `admin_on_request`, `account_disabled`, `erasure`, `text_changed`, `underage`, `inactive`). | UNIQUE parcial: un solo vigente (`revokedAt IS NULL`) por usuario y condominio |
| `face_enrollments` | Una pose: `embedding` (bytea, 2048 bytes), `model`, `photoKey` (clave R2 del recorte), `quality`, `source` (`selfie`; `camera` reservado, sin implementar), `deletedAt` (baja lógica), `purgedAt`. FK al consentimiento `ON DELETE RESTRICT`. | UNIQUE parcial: una pose activa (`deletedAt IS NULL`) por usuario, condominio y pose |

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

**Exportación de datos** (`GET /auth/me/data-export`, `formatVersion` 5): sección `biometrics` con, por cada consentimiento, `textVersion`, `grantedAt`, `revokedAt`, `revokeReason`, `ageAtGrant`, `adultDeclared`, `ip` y `userAgent` (la evidencia es dato de la propia persona; `ip`/`userAgent` salen `null` una vez vencido su plazo), y las poses activas (pose, fecha, calidad). Sin vectores, imágenes ni claves. Sigue fuera de la exportación el hash del texto (no es un dato personal) y el contador de rechazos de fotos.

**Texto del consentimiento.** Vive en `biometric-consent-version.ts` junto a su versión y se expone en `GET /biometrics/me` (`consentText`): la pantalla muestra exactamente lo que se firma y se guarda su SHA-256. `biometric-consent-version.spec.ts` fija el hash de cada versión publicada: cambiar el texto sin subir la versión hace fallar el test. **Excepción única:** la versión `1.0` se corrigió (dónde se revoca, qué mide la caducidad, que hoy el rostro solo se registra) sin subir la versión porque nadie la había aceptado (la función nunca se encendió en ningún ambiente). **Desde el primer despliegue con `FACE_ENROLLMENT_ENABLED=true`, todo cambio del texto exige versión nueva.** Subir la versión deja a todos con `consent.current: false` hasta que acepten de nuevo (ver arriba).

## 4. Permisos, auditoría y límites

- **Administración** (`biometrics.manage`): `GET /biometrics/users` lista a las personas con consentimiento vigente, cada fila con `organization { id, name }`, `unit { id, identifier } | null` y `family { id, name } | null` (la casa y el hogar de la persona EN ese condominio; una sola consulta, sin N+1). El administrador de condominio ve solo el suyo; el super-administrador ve todos y cada fila dice cuál. `DELETE /biometrics/users/:userId/consent` toma el condominio de la sesión; el **super-administrador debe indicar `organizationId`** (query o body, UUID; sin él, 400) para no revocar en otro condominio de la misma persona.
- `biometrics.manage-own`: Residente, Administrador y Desarrollador (quien asigna el rol Residente debe tener todos sus permisos: `RoleAssignmentPolicy`). `biometrics.manage`: solo Administrador (y el Super Administrador, que recibe todos).
- Auditoría, módulo `BIOMETRICS`: `CONSENT_GRANT`, `CONSENT_REVOKE`, `FACE_ENROLL`, `FACE_DELETE`, `FACE_ENROLL_REJECTED_BURST` y `READ` (lectura del recorte propio y del listado de personas), siempre con su actor. Nunca se guarda el vector, la clave del objeto ni una imagen (ni la IP/user-agent del consentimiento). **No** se auditan los rechazos de foto (422) ni las operaciones idempotentes sin cambios: el handler lo pide con `request.auditSkip` y **solo se respeta si declara `@Auditable({ allowSkip: true })`** (un handler sin esa opción se audita igual).
- Rate limit por usuario: subir poses 30 por 10 minutos (cada subida cuesta un análisis en CPU y los rechazos por calidad son normales); el resto, 60 por minuto; leer un recorte, 120 por minuto.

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
4. Poner `FACE_ENROLLMENT_ENABLED=true` y reiniciar el backend. (Las pantallas y la política de privacidad con el texto del consentimiento van en otro PR; el contrato exige que backend, contrato y frontend tengan la misma versión de la política.)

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
| Auditoría | `RETENTION_AUDIT_DAYS` (365). |

**Respaldos de la base.** Los respaldos de la base de datos **contienen los vectores** vigentes al momento del respaldo. El repositorio no define el plazo de conservación de los respaldos (la copia es de infraestructura, fuera del código). **Pendiente explícito:** fijar y documentar ese plazo; un vector purgado hoy puede seguir existiendo en un respaldo hasta que este expire, y la política debe decirlo con ese plazo.

**Qué incluye la exportación de datos** (`GET /auth/me/data-export`, `formatVersion` 5): los consentimientos (versión, fechas, motivo de revocación, edad al otorgar, declaración de mayoría de edad, IP y user-agent mientras existan) y las poses activas (pose, fecha, calidad). No incluye vectores ni imágenes (no son legibles por la persona).

**Controles que faltan antes de que la identificación tenga algún efecto.** Hoy el módulo solo registra el rostro; nada lo usa para abrir ni autorizar. Antes de usarlo para identificar a alguien hace falta:

1. **Verificación presencial o confirmación con la cámara del acceso** de que la persona que se enroló es quien dice ser (hoy cualquiera con una cuenta puede registrar un rostro ajeno si el rostro es de una sola persona: el control `different_person` solo garantiza coherencia entre las poses, no identidad).
2. **Detección de foto de foto / vivacidad** (un rostro mostrado en una pantalla o impreso).
3. **Duplicados entre cuentas**: el mismo rostro registrado en dos cuentas (suplantación o cuentas repetidas).
4. **Calibrar el umbral** de `different_person` con datos del piloto (hoy 0,20, sin calibrar; en la única medición real, seis recortes de una misma persona en la cámara de Acceso dieron entre 0,19 y 0,64).
5. **Nunca abrir solo por rostro**: el reconocimiento puede apoyar una decisión (confirmar a un residente con otra señal) pero no abrir una puerta o portón por sí solo.
6. El plazo de los respaldos (arriba) y la política de privacidad con el texto exacto del consentimiento.
