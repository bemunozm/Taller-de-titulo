import type { ThrottlerModuleOptions } from '@nestjs/throttler';

const MINUTE_MS = 60_000;

/** Límite de una política: `limit` requests por ventana de `ttl` ms. */
export interface RateLimitPolicy {
  readonly limit: number;
  readonly ttl: number;
}

/**
 * Fase 4 · P4.B (D9): políticas de rate limit por ruta, en un solo lugar.
 * Cada ruta elige la suya con `@RateLimit('<política>')`; el contador es por
 * ruta y por quién llama (`hub:`/`user:`/`ip:`, ver `VigiliaThrottlerGuard`).
 *
 *  - `concierge-session-start`: crea un token efímero de OpenAI (costo).
 *    También frena la ráfaga de inicios de llamada de un visitante (kiosco
 *    virtual, por IP); sus topes de 10 minutos por IP dependen del RESULTADO
 *    del intento y por eso no son una política de throttler: viven en
 *    `VirtualCallLimiter` (digital-concierge/virtual-access).
 *  - `concierge-execute-tool`: una llamada de citófono dispara varias tools.
 *  - `concierge-status`: polling del kiosko mientras espera al residente.
 *  - `concierge-respond`: respuesta del residente o conserje (abre el portón).
 *  - `concierge-device`: identidad del dispositivo (emparejamiento del kiosko).
 *  - `concierge-qr-redeem`: el kiosko canjea el QR de una visita (puede abrir
 *    el portón); por hub, acotado contra la fuerza bruta de códigos.
 *    Con una sesión de visitante (kiosco virtual) cuenta por IP, no por hub:
 *    todos los celulares comparten el mismo `hubId`.
 *  - `concierge-visitor-session`: un celular abre su sesión de visitante con
 *    el token impreso en el afiche (`POST /concierge/visitor/sessions`, pública,
 *    por IP).
 *  - `concierge-virtual-access-manage`: el administrador consulta, activa,
 *    rota o desactiva el acceso virtual (por usuario).
 *  - `concierge-session`: `/end`, `agent-config`, `context/:houseNumber`.
 *  - `agent-chat`: canal de texto del agente (costo por token).
 *  - `pending-action-resolve`: aprobar o rechazar una acción escalada del
 *    agente (la aprobación puede abrir el portón).
 *  - `auth-password`: verificar o cambiar la contraseña con sesión.
 *  - `auth-public`: flujos de cuenta sin sesión (por IP).
 *  - `auth-token-validate`: validar el token del link de recuperación (por
 *    IP). Los tokens son de alta entropía: el límite es más holgado para que
 *    recargar la página no bloquee.
 *  - `auth-profile-update`: la persona edita su propio perfil (`POST
 *    /auth/profile`, por usuario). Ya NO cambia el correo (eso es `POST
 *    /auth/email-change`): 20 por hora es holgado para editar el perfil a mano
 *    y frena un bucle.
 *  - `auth-onboarding`: aceptar la política y los términos (`POST
 *    /auth/onboarding/accept-privacy`, por usuario). Es idempotente y barato,
 *    pero escribe en la cuenta: 20 por 15 minutos cubre reintentos de red y
 *    varias pestañas y frena un bucle.
 *  - `auth-email-change-confirm`: confirmar el cambio de correo con el token del
 *    enlace (`POST /auth/email-change/confirm`, PÚBLICO, por IP). El token es de
 *    256 bits: el límite solo frena el sondeo y el reintento descontrolado; 10
 *    por 15 minutos deja margen a abrir el enlace desde varios equipos.
 *  - `auth-email-change-pending`: ver o cancelar el cambio de correo pendiente
 *    (`GET|DELETE /auth/email-change`, por usuario). Pedir el cambio usa
 *    `auth-password` (verifica la contraseña actual: el mismo límite de
 *    intentos que cambiar la contraseña) y, además, el tope de 3 cambios por
 *    hora y cuenta del servicio.
 *  - `users-update`: edición de una cuenta por la administración (`PATCH
 *    /users/:id`, por usuario). El correo PROPIO no se cambia por esa ruta (400:
 *    se usa `POST /auth/email-change`): 60 por hora cubre a un administrador
 *    editando a varias personas seguidas y frena el abuso.
 *  - `mediamtx-auth` (Fase 4 · P6.M): autorización interna que pide MediaMTX
 *    (por IP: todas sus llamadas salen de su host, así que es UN contador
 *    compartido por todo el despliegue). Una por cada stream que se abre
 *    (WHEP). El límite NO es el control real: lo son la restricción de origen
 *    (`MediamtxCallerGuard`), el secreto del callback (validado antes de tocar
 *    la BD) y el límite por usuario de `streams-whep`. Va holgado (3000/min)
 *    para que un usuario no pueda agotarlo y dejar sin video a los demás.
 *    El límite no se cambió (sigue en 3000/min). Con WORKERS_READ_FROM_MEDIAMTX
 *    los workers lpr suman 2 llamadas por
 *    conexión RTSP (el intento sin credenciales y el real): ~30 lectores
 *    reconectando cada 2 s serían ~1800/min, aún bajo el tope; un lazo de
 *    reconexión más agresivo sí lo agotaría (vigilar si cambia el backoff
 *    de lpr).
 *  - `streams-whep`: negociación WHEP desde la web (`POST /streams/whep`, por
 *    usuario; cada una dispara un callback de `mediamtx-auth`). 120 por minuto
 *    cubre un panel de ~15 cámaras que se pausan, reanudan y reintentan (3
 *    reintentos por cámara) y frena a un usuario que abusa.
 *  - `privacy-data-export` (Fase 4 · P7.R): el titular descarga TODOS sus
 *    datos (`GET /auth/me/data-export`, por usuario). Consulta varias tablas
 *    y entrega datos personales: bajo.
 *  - `privacy-erasure` (Fase 4 · P7.R): supresión por RUT, patente o usuario
 *    (`POST /privacy/erasure`, por usuario). Irreversible y barre varias
 *    tablas: acotado para frenar un abuso o un script descontrolado.
 *  - `access-manual-open`: apertura manual del portón o la puerta desde la web
 *    (`POST /access/manual-open`, por usuario). Acciona un relé físico: 6 por
 *    minuto.
 *  - `home-summary`: resúmenes de Inicio (`GET /home/admin`, `GET /home/resident`,
 *    por usuario). Cada uno arma varias consultas agregadas y la pantalla lo
 *    refresca cada 30 s (más los eventos del socket): 60 por minuto deja
 *    margen a varias pestañas y frena un script.
 *  - `detection-approve`: el conserje responde un paso pendiente de patente
 *    (`PATCH /detections/pending/:id/respond`, por usuario). Aprobar ordena la
 *    apertura del portón: 10 por minuto cubre una portería con varios pasos
 *    pendientes a la vez y frena un script o un doble clic descontrolado.
 *  - `pedestrian-passage-ingest`: ingesta de pasos peatonales del Guardián
 *    (`POST /pedestrian-passages`, por API key de servicio). Cada paso trae una
 *    foto (hasta ~450 KB): un worker con un bug no debe poder llenar la BD. 60
 *    por minuto por key (un condominio) es ~10 veces el pico real de una
 *    portería; `/anomalies` y `/detections/plates` no tienen tope propio.
 *  - `gate-safety-presence`: latido de presencia en la puerta peatonal que
 *    envía el Guardián (`POST /gate-safety/presence`, por API key de servicio).
 *    Cada cámara con zona `gate-safety` manda, como máximo, 2 latidos por
 *    segundo (latido mínimo 0,5 s) más 2 reportes por segundo por cambios de
 *    estado (el worker espaciará envíos >= 0,25 s): 4/s = 240 por minuto por
 *    cámara. 2400 por minuto cubre 10 cámaras a la tasa MÁXIMA (8 con holgura)
 *    sin 429, y aun así frena un bucle descontrolado.
 *  - `gate-safety-status`: estado crudo del interlock para la interfaz
 *    (`GET /gate-safety/status`, por usuario). Un panel que consulta cada 2 s
 *    son 30 por minuto por pestaña: 300 por minuto cubre ~10 pestañas abiertas
 *    de un mismo usuario y frena un bucle descontrolado.
 *  - `visits-lookup`: el escáner del conserje busca una visita por código QR o
 *    código corto (`POST /visits/lookup` y `GET /visits/qr/:qrCode`, por
 *    usuario). El código corto tiene ~8,5e11 combinaciones: 60 por minuto cubre
 *    el uso real de una portería y hace inviable adivinarlo.
 *  - `vehicles-read`: lectura de la vista de Vehículos (lista, contadores y
 *    pasos de un vehículo, por usuario). Cada consulta cruza varias tablas
 *    (pasadas, visitas, unidades): 120 por minuto es holgado para una persona
 *    navegando y frena un script que raspe el padrón.
 *  - `pedestrian-passage-face-read`: lectura del recorte del rostro de un paso
 *    peatonal (`GET /pedestrian-passages/:id/face`, por usuario). Es un dato
 *    biométrico: 120 por minuto cubre abrir detalles uno tras otro (la lista
 *    solo carga la foto del cuadro, no el rostro) y frena el raspado masivo.
 *  - `pedestrian-passage-snapshot-read`: lectura del cuadro completo de un paso
 *    peatonal (`GET /pedestrian-passages/:id/snapshot`, por usuario). Puede
 *    incluir el rostro, así que se acota y se audita. Más holgado que el recorte
 *    porque cada pantalla pide una miniatura por fila (Trazabilidad: 20 por
 *    página; revisión: 25 más el detalle): 300 por minuto cubre pasar páginas
 *    con rapidez y frena el raspado masivo.
 *  - `users-resend-activation`: reenvío del correo de activación de una cuenta
 *    pendiente (`POST /users/:id/resend-activation`, por usuario). Cada envío
 *    sale por correo y la ruta ya impone 60 s entre envíos a una misma cuenta:
 *    10 cada 15 min cubre a un administrador dando de alta a varias personas y
 *    frena un bucle.
 *  - `notifications-test` (rediseño de Notificaciones): aviso de prueba que el
 *    propio usuario se envía (`POST /notifications/test`, por usuario). Llena su
 *    bandeja y dispara el socket: 10 por minuto.
 *  - `notifications-push-register`: alta o refresco de un equipo de avisos con
 *    la app cerrada (`POST /notifications/push/devices`, por usuario). El
 *    navegador lo repite al abrir la app; 30 por minuto frena un bucle sin
 *    estorbar a un usuario con varios equipos.
 *  - `notifications-push-release`: baja de un equipo SIN sesión por prueba de
 *    posesión (`POST /notifications/push/devices/release`, por IP). Es el
 *    único endpoint de avisos sin autenticación: 20 por minuto cubre un equipo
 *    compartido que cierra varias sesiones y frena a quien pruebe endpoints.
 *  - `notifications-push-test`: aviso de prueba a un equipo propio (`POST
 *    /notifications/push/devices/:id/test`, por usuario). Sale hacia un
 *    servicio externo de push: 5 por minuto.
 *  - `household-invite`: el titular del hogar solicita sumar a un familiar
 *    (`POST /families/mine/invitations`, por usuario). Cada solicitud avisa a
 *    los administradores: 10 por hora cubre sumar a toda una familia y frena un
 *    bucle.
 *  - `household-resend-activation`: el titular reenvia la activacion a un
 *    familiar ya aprobado y pendiente (por usuario). Ademas la ruta impone
 *    60 s entre envios, 3 por 24 h y 5 en total por cuenta.
 *  - `biometrics-enroll`: el residente sube una foto de una pose de su rostro
 *    (`POST /biometrics/me/enrollments`, por usuario). Cada subida cuesta un
 *    analisis en el servidor de vision (CPU) y los rechazos por calidad son
 *    normales (desenfoque, pose equivocada): 30 por 10 minutos cubre registrar
 *    las 5 poses con ~5 reintentos cada una y frena un script que use el
 *    analisis como servicio.
 *  - `biometrics-state`: estado y escrituras livianas del residente (`GET
 *    /biometrics/me`, dar o revocar el consentimiento, borrar una pose; por
 *    usuario). 60 por minuto: la pantalla relee el estado tras cada accion y
 *    revocar nunca debe toparse con el limite en uso normal.
 *  - `biometrics-image-read`: el recorte de una pose propia (`GET
 *    /biometrics/me/enrollments/:id/image`, por usuario). Dato biometrico:
 *    120 por minuto cubre mostrar las poses y frena el raspado.
 *  - `biometrics-admin`: listado y revocacion a pedido de la administracion
 *    (`/biometrics/users*`, por usuario). 60 por minuto.
 *  - `biometrics-review`: revision de la identificacion facial en sombra (`GET
 *    /biometrics/review/passages`, `PUT /biometrics/review/passages/:passageId`
 *    y `GET /biometrics/review/metrics`, por usuario). 60 por minuto: el revisor
 *    pasa de un paso a otro y confirma o descarta a mano.
 *  - `biometrics-review-duplicates`: rostros duplicados entre cuentas (`GET
 *    /biometrics/review/duplicates`, por usuario). Compara todos los pares de
 *    personas del condominio (coste cuadratico, ~1 s de CPU con el tope): 6 por
 *    minuto.
 *  - `biometrics-review-people`: busqueda de personas para confirmar (`GET
 *    /biometrics/review/people`, por usuario). Se consulta mientras se escribe
 *    en un buscador y recorre personas y unidades: 60 por minuto cubre escribir
 *    con espera (debounce) y frena un barrido de nombres.
 *  - `biometrics-review-proposal`: revelar la propuesta de un paso (`GET
 *    /biometrics/review/passages/:passageId/proposal`, por usuario). Una lectura
 *    por paso revisado: 120 por minuto cubre revisar de corrido.
 *  - `biometrics-review-shot`: un recorte de auditoria de un paso (`GET
 *    /biometrics/review/passages/:passageId/shots/:position`, por usuario). La
 *    revision carga una miniatura por recorte (hasta 5 por paso, 25 pasos por
 *    pagina): 300 por minuto cubre una pagina entera y frena el raspado.
 *  - `biometrics-derived`: generar la galeria degradada (`POST
 *    /biometrics/derived/regenerate`, por usuario). Cada llamada recorre a las
 *    personas registradas y llama al manager: 6 por minuto.
 *  - `face-gallery-read`: galeria de rostros que el worker Guardian descarga para
 *    identificar en sombra (`GET /workers/face-gallery`, por API key de
 *    servicio). Es el UNICO camino por el que un vector sale del backend: 30 por
 *    minuto cubre el sondeo del worker (que manda `version` y recibe `unchanged`)
 *    y frena un uso como servicio de consulta.
 *  - `concierge-direct-call`: llamada directa visitante-residente (tomar,
 *    colgar y señalización WHIP/WHEP, por usuario o dispositivo; el celular
 *    del visitante cuenta por `visitorId` + sesión, no por IP, para que un
 *    CGNAT no mezcle llamadas). La lectura del otro lado se reintenta cada
 *    1,5 s mientras no publica (hasta 30 s): 60 por minuto cubre esos
 *    reintentos y frena un lazo abusivo. La cámara de la entrada durante la
 *    llamada (`direct-call/entrance-camera/whep`, solo el residente) usa la
 *    misma política con su propio contador (ruta + usuario): cambiar de
 *    cámara y los 3 reintentos del visor caben holgados.
 *  - `feedback-send`: "Enviar comentarios" (`POST /feedback`, por usuario). Cada
 *    comentario sale por correo al equipo de la plataforma: 5 por hora por
 *    usuario. El mecanismo cuenta por ruta Y por quién llama (un solo contador),
 *    así que NO hay un tope adicional por condominio.
 */
export const RATE_LIMIT_POLICIES = {
  'concierge-session-start': { limit: 6, ttl: MINUTE_MS },
  'concierge-execute-tool': { limit: 60, ttl: MINUTE_MS },
  'concierge-status': { limit: 40, ttl: MINUTE_MS },
  'concierge-respond': { limit: 10, ttl: MINUTE_MS },
  'concierge-device': { limit: 10, ttl: MINUTE_MS },
  'concierge-qr-redeem': { limit: 10, ttl: MINUTE_MS },
  'concierge-visitor-session': { limit: 10, ttl: MINUTE_MS },
  'concierge-virtual-access-manage': { limit: 20, ttl: MINUTE_MS },
  'concierge-session': { limit: 30, ttl: MINUTE_MS },
  'concierge-direct-call': { limit: 60, ttl: MINUTE_MS },
  'agent-chat': { limit: 20, ttl: MINUTE_MS },
  'pending-action-resolve': { limit: 20, ttl: MINUTE_MS },
  'auth-password': { limit: 5, ttl: 15 * MINUTE_MS },
  'auth-public': { limit: 5, ttl: 15 * MINUTE_MS },
  'auth-token-validate': { limit: 20, ttl: 15 * MINUTE_MS },
  'auth-email-change-confirm': { limit: 10, ttl: 15 * MINUTE_MS },
  'auth-email-change-pending': { limit: 60, ttl: MINUTE_MS },
  'auth-onboarding': { limit: 20, ttl: 15 * MINUTE_MS },
  'auth-profile-update': { limit: 20, ttl: 60 * MINUTE_MS },
  'users-update': { limit: 60, ttl: 60 * MINUTE_MS },
  'mediamtx-auth': { limit: 3000, ttl: MINUTE_MS },
  'streams-whep': { limit: 120, ttl: MINUTE_MS },
  'privacy-data-export': { limit: 5, ttl: 60 * MINUTE_MS },
  'privacy-erasure': { limit: 20, ttl: 60 * MINUTE_MS },
  'access-manual-open': { limit: 6, ttl: MINUTE_MS },
  'home-summary': { limit: 60, ttl: MINUTE_MS },
  'detection-approve': { limit: 10, ttl: MINUTE_MS },
  'pedestrian-passage-ingest': { limit: 60, ttl: MINUTE_MS },
  'gate-safety-presence': { limit: 2400, ttl: MINUTE_MS },
  'gate-safety-status': { limit: 300, ttl: MINUTE_MS },
  'visits-lookup': { limit: 60, ttl: MINUTE_MS },
  'vehicles-read': { limit: 120, ttl: MINUTE_MS },
  'pedestrian-passage-face-read': { limit: 120, ttl: MINUTE_MS },
  'pedestrian-passage-snapshot-read': { limit: 300, ttl: MINUTE_MS },
  'users-resend-activation': { limit: 10, ttl: 15 * MINUTE_MS },
  'notifications-test': { limit: 10, ttl: MINUTE_MS },
  'notifications-push-register': { limit: 30, ttl: MINUTE_MS },
  'notifications-push-test': { limit: 5, ttl: MINUTE_MS },
  'notifications-push-release': { limit: 20, ttl: MINUTE_MS },
  'household-invite': { limit: 10, ttl: 60 * MINUTE_MS },
  'household-resend-activation': { limit: 10, ttl: 60 * MINUTE_MS },
  'biometrics-enroll': { limit: 30, ttl: 10 * MINUTE_MS },
  'biometrics-state': { limit: 60, ttl: MINUTE_MS },
  'biometrics-image-read': { limit: 120, ttl: MINUTE_MS },
  'biometrics-admin': { limit: 60, ttl: MINUTE_MS },
  'biometrics-review': { limit: 60, ttl: MINUTE_MS },
  'biometrics-review-duplicates': { limit: 6, ttl: MINUTE_MS },
  'biometrics-review-people': { limit: 60, ttl: MINUTE_MS },
  'biometrics-review-proposal': { limit: 120, ttl: MINUTE_MS },
  'biometrics-review-shot': { limit: 300, ttl: MINUTE_MS },
  'biometrics-derived': { limit: 6, ttl: MINUTE_MS },
  'face-gallery-read': { limit: 30, ttl: MINUTE_MS },
  'feedback-send': { limit: 5, ttl: 60 * MINUTE_MS },
} as const satisfies Record<string, RateLimitPolicy>;

export type RateLimitPolicyName = keyof typeof RATE_LIMIT_POLICIES;

/**
 * Nombre del único throttler registrado. Con un solo throttler, cada ruta
 * aplica UN límite (antes, `ThrottlerGuard` aplicaba todos los throttlers
 * nombrados a cada ruta y el más bajo ganaba).
 */
export const DEFAULT_THROTTLER_NAME = 'default';

/**
 * Opciones de `ThrottlerModule.forRoot`. El límite base solo aplica a una ruta
 * con `VigiliaThrottlerGuard` sin `@Throttle` (no debería haber: se usa
 * siempre vía `@RateLimit`). No hay guard global (`APP_GUARD`): correría antes
 * de la autenticación y frenaría la ingesta del LPR.
 */
export const THROTTLER_MODULE_OPTIONS: ThrottlerModuleOptions = [
  { name: DEFAULT_THROTTLER_NAME, ttl: MINUTE_MS, limit: 30 },
];
