/** Poses del rostro que se registran (orden = orden de presentación). */
export const FACE_POSES = ['front', 'left', 'right', 'down', 'up'] as const;
export type FacePose = (typeof FACE_POSES)[number];

/** Poses obligatorias para considerar a la persona enrolada. */
export const REQUIRED_POSES: readonly FacePose[] = ['front'];

/** Cantidad mínima de poses activas (incluidas las obligatorias) para `enrolled`. */
export const MIN_POSES = 3;

/**
 * Poses que guarda la columna `face_enrollments.pose`: las 5 del registro
 * propio más `camera` (recortes que vienen de la cámara del condominio y no
 * tienen pose pedida). `camera` NUNCA se pide ni se muestra al residente: solo
 * existe en filas con `source = 'camera_confirmed'`.
 */
export const ENROLLMENT_POSES = [...FACE_POSES, 'camera'] as const;
export type EnrollmentPose = (typeof ENROLLMENT_POSES)[number];

/**
 * Tope de enrolamientos activos `selfie` por persona y condominio (las 5 poses
 * del registro propio, más holgura). NO cuenta las fuentes de cámara.
 */
export const MAX_ENROLLMENTS = 8;

/**
 * Origen del vector:
 *  - `selfie`: foto subida por la persona (registro propio). Es la ÚNICA fuente
 *    que cuenta para estar "registrada" (`enrolled`, `MIN_POSES`, UNIQUE por pose).
 *  - `camera_confirmed`: recorte de la cámara de Acceso que un administrador
 *    CONFIRMÓ como esa persona en la revisión (aprendizaje desde confirmaciones).
 *  - `selfie_derived`: vector derivado degradando sus propias selfies (simula la
 *    baja resolución de la cámara). Apagado por `FACE_GALLERY_DERIVED_ENABLED`.
 *  - `camera`: reservado (sin uso).
 * Solo `selfie` es visible para el residente (estado, listado, borrado propio).
 */
export const ENROLLMENT_SOURCES = [
  'selfie',
  'camera',
  'camera_confirmed',
  'selfie_derived',
] as const;
export type EnrollmentSource = (typeof ENROLLMENT_SOURCES)[number];

/** Fuentes que entran a la galería del worker cuando el interruptor de derivados está apagado. */
export const GALLERY_BASE_SOURCES: readonly EnrollmentSource[] = [
  'selfie',
  'camera_confirmed',
];

/**
 * Tope de vectores `camera_confirmed` ACTIVOS por persona y condominio (los 10
 * más recientes; al llegar uno nuevo se da de baja el más viejo).
 */
export const MAX_CAMERA_CONFIRMED_PER_PERSON = 10;
/** Recortes de un paso confirmado que se aprenden (los de mejor calidad). */
export const MAX_CAMERA_LEARN_SHOTS_PER_CONFIRMATION = 3;
/**
 * Recortes de un paso que deben pasar la compuerta de identidad para aprender
 * algo (con menos, no se aprende nada del paso).
 */
export const MIN_CAMERA_LEARN_ACCEPTED_SHOTS = 2;
/** Tope de vectores `selfie_derived` ACTIVOS por persona y condominio. */
export const MAX_DERIVED_PER_PERSON = 20;
/** Recortes por llamada a `POST /face/embed-aligned` (contrato del manager). */
export const EMBED_ALIGNED_MAX_CROPS = 10;

/**
 * Tope de vectores de UNA persona en la galería del worker: sus selfies
 * (`MAX_ENROLLMENTS`) + los aprendidos de cámara + los derivados. Orden de
 * prioridad al recortar: selfie, camera_confirmed (más recientes), derivados.
 */
export const MAX_VECTORS_PER_PERSON =
  MAX_ENROLLMENTS + MAX_CAMERA_CONFIRMED_PER_PERSON + MAX_DERIVED_PER_PERSON;

/**
 * Tope de vectores de TODA la galería (~2 KB c/u: 20.000 = 40 MB, ~55 MB en
 * base64). Superado, se descartan los de menor prioridad (derivados, luego los
 * de cámara); las selfies nunca se descartan por este tope.
 */
export const FACE_GALLERY_MAX_VECTORS = 20_000;

/** Motivos de la revocación de un consentimiento (conjunto cerrado). */
export const REVOKE_REASONS = [
  'self',
  'admin_on_request',
  'account_disabled',
  'erasure',
  'text_changed',
  'underage',
  'inactive',
] as const;
export type RevokeReason = (typeof REVOKE_REASONS)[number];

/** Motivos por los que el MANAGER rechaza una foto (contrato del manager). */
export const MANAGER_REJECTION_REASONS = [
  'no_face',
  'multiple_faces',
  'face_too_small',
  'blurry',
  'wrong_pose',
  'low_quality',
] as const;

/**
 * Motivos por los que el backend responde 422: los del manager más
 * `different_person` (el vector no corresponde a la misma persona que la
 * pose `front` ya registrada; lo decide el backend, nunca el manager).
 */
export const FACE_REJECTION_REASONS = [
  ...MANAGER_REJECTION_REASONS,
  'different_person',
] as const;
export type FaceRejectionReason = (typeof FACE_REJECTION_REASONS)[number];
export type ManagerRejectionReason = (typeof MANAGER_REJECTION_REASONS)[number];

/** Tamaño del vector: 512 float32 little-endian. */
export const EMBEDDING_DIMENSIONS = 512;
export const EMBEDDING_BYTES = EMBEDDING_DIMENSIONS * 4;

/**
 * Tope de la foto que sube la persona (JPEG). Debe ser <= al tope del manager
 * (`LPR_FACE_ENROLL_MAX_IMAGE_BYTES`, `lpr/settings.py`): lo fija un test de
 * contrato cruzado.
 */
export const ENROLLMENT_MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

/** Tope del recorte alineado que devuelve el manager (112x112 JPEG). */
export const ALIGNED_CROP_MAX_BYTES = 64 * 1024;

/** Largos de columna = largos de los DTO. */
export const CONSENT_TEXT_VERSION_MAX_LENGTH = 16;
export const REVOKE_NOTE_MAX_LENGTH = 300;
export const FACE_MODEL_MAX_LENGTH = 64;
export const CONSENT_IP_MAX_LENGTH = 64;
export const CONSENT_USER_AGENT_MAX_LENGTH = 300;

/** Edad mínima para enrolar el rostro. */
export const MIN_ENROLLMENT_AGE = 18;

/** Código de la respuesta 503 cuando el servicio de rostro no está disponible. */
export const FACE_UNAVAILABLE_CODE = 'FACE_UNAVAILABLE';
/** Código de la respuesta 409 cuando falta un consentimiento vigente y actual. */
export const CONSENT_REQUIRED_CODE = 'CONSENT_REQUIRED';
/** 409: se intenta registrar otra pose sin una pose `front` activa. */
export const FRONT_REQUIRED_CODE = 'FRONT_REQUIRED';
/**
 * 429 (reintentable): el servicio de rostro está saturado (tope global de
 * análisis simultáneos del proceso, o el manager respondió 429/«busy»).
 */
export const FACE_BUSY_CODE = 'FACE_BUSY';
/** 429: la misma persona ya tiene un análisis en curso. */
export const FACE_IN_PROGRESS_CODE = 'FACE_IN_PROGRESS';
/** Sugerencia de espera (segundos) que acompaña a las respuestas 429 de rostro. */
export const FACE_RETRY_AFTER_SECONDS = 5;

/** Análisis simultáneos por defecto en el proceso (`FACE_ANALYSIS_MAX_CONCURRENT`). */
export const DEFAULT_FACE_ANALYSIS_MAX_CONCURRENT = 2;

/**
 * Similitud coseno mínima entre el vector de una pose y el de `front` para
 * aceptar que es la MISMA persona (ambos vienen L2-normalizados, así que es el
 * producto punto). ESTIMACIÓN SIN CALIBRAR: es deliberadamente baja (poses de
 * perfil o con la cabeza inclinada bajan mucho la similitud de un mismo
 * rostro) y solo busca descartar a alguien claramente distinto; se debe
 * medir con datos del piloto antes de usarla como una verificación.
 *
 * Único dato real hasta ahora (2026-12-10, SCRFD + AdaFace reales sobre seis
 * recortes de baja resolución de UNA misma persona en la cámara de Acceso,
 * en poses distintas): similitudes entre 0,19 y 0,64. Con 0,30 la mitad de
 * esos pares se habría rechazado como «otra persona», así que queda en 0,20.
 */
export const FACE_SAME_PERSON_MIN_SIMILARITY = 0.2;

/**
 * Rechazos (422) de una persona dentro de una ventana a partir de los cuales
 * se deja UNA entrada de auditoría (`FACE_ENROLL_REJECTED_BURST`) por ventana.
 * Los rechazos sueltos no se auditan (son normales y frecuentes).
 */
export const REJECTION_BURST_THRESHOLD = 20;
export const REJECTION_BURST_WINDOW_HOURS = 24;
