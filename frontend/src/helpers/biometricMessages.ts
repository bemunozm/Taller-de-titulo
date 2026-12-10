import type { BiometricPose, EnrollmentErrorCode, FaceRejectionReason } from '@/types/biometrics'

/**
 * Textos de la captura del rostro, en un solo archivo para ajustar la redacción sin tocar la lógica. Solo
 * instrucciones de captura: nada aquí dice qué hace el sistema con el rostro ni nada sobre privacidad.
 */

/** Instrucción breve de cada pose, tal como se la ve en la cámara (la imagen en pantalla es un espejo). */
export const POSE_INSTRUCTIONS: Readonly<Record<BiometricPose, string>> = {
  front: 'Mira de frente a la cámara',
  left: 'Gira la cabeza un poco hacia tu izquierda',
  right: 'Gira la cabeza un poco hacia tu derecha',
  down: 'Baja un poco la cabeza',
  up: 'Sube un poco la cabeza',
}

/** Nombre corto de la pose, para listas y para decir cuál se detectó. */
export const POSE_LABELS: Readonly<Record<BiometricPose, string>> = {
  front: 'de frente',
  left: 'hacia la izquierda',
  right: 'hacia la derecha',
  down: 'hacia abajo',
  up: 'hacia arriba',
}

/** Por qué el análisis rechazó la toma, y qué hacer. */
export const REJECTION_MESSAGES: Readonly<Record<FaceRejectionReason, string>> = {
  no_face: 'No vimos tu rostro. Ponlo dentro del recuadro y con buena luz.',
  multiple_faces: 'Salen varias personas. Asegúrate de estar solo o sola frente a la cámara.',
  face_too_small: 'Estás muy lejos. Acércate un poco a la cámara.',
  blurry: 'La imagen salió movida o borrosa. Quédate quieto o quieta un momento e inténtalo de nuevo.',
  wrong_pose: 'La posición no es la que pedimos. Sigue la indicación e inténtalo de nuevo.',
  low_quality: 'La imagen no tiene suficiente calidad. Busca más luz y que no haya contraluz.',
  different_person: 'Esta toma no parece ser de la misma persona que la de frente. Asegúrate de que seas tú en todas las tomas e inténtalo de nuevo.',
  unknown: 'No pudimos usar esta toma. Inténtalo de nuevo.',
}

/** Mensaje de un rechazo; para `wrong_pose` nombra la pose detectada cuando el servidor la informa. */
export function describeRejection(reason: FaceRejectionReason, detectedPose?: BiometricPose | null, expectedPose?: BiometricPose | null): string {
  if (reason === 'wrong_pose' && detectedPose) {
    if (expectedPose && detectedPose === expectedPose) return REJECTION_MESSAGES.wrong_pose
    const expected = expectedPose ? ` Pedimos: ${POSE_INSTRUCTIONS[expectedPose].toLowerCase()}.` : ''
    return `Parece que miras ${POSE_LABELS[detectedPose]}.${expected} Inténtalo de nuevo.`
  }
  return REJECTION_MESSAGES[reason] ?? REJECTION_MESSAGES.unknown
}

/** Fallos del intento mismo (no de la foto). */
export const ENROLLMENT_ERROR_MESSAGES: Readonly<Record<EnrollmentErrorCode, string>> = {
  consent_required: 'Primero hay que aceptar la autorización. Vuelve al paso anterior y acéptala.',
  limit: 'Ya llegaste al máximo de tomas. Borra una para poder registrar otra.',
  conflict: 'Se estaba registrando otra toma de la misma posición. Espera un momento e inténtalo de nuevo.',
  front_required: 'Primero registra la toma de frente: es la que usamos como referencia para las demás.',
  busy: 'El servicio está ocupado en este momento. Espera unos segundos e inténtalo de nuevo.',
  in_progress: 'Ya estamos revisando una foto tuya. Espera a que termine antes de enviar otra.',
  unavailable: 'El servicio no está disponible por ahora. Inténtalo de nuevo en unos minutos.',
  underage: 'Tu cuenta no puede usar esta función.',
  rate_limited: 'Hiciste muchos intentos seguidos. Espera unos minutos e inténtalo de nuevo.',
  invalid: 'No pudimos enviar la imagen. Inténtalo de nuevo.',
  network: 'No hay conexión. Revisa tu internet e inténtalo de nuevo.',
}

export function describeEnrollmentError(code: EnrollmentErrorCode): string {
  return ENROLLMENT_ERROR_MESSAGES[code] ?? ENROLLMENT_ERROR_MESSAGES.invalid
}

/** Estado de la cámara (`useFaceCaptureSession`), solo los que necesitan un mensaje. */
export type CameraProblem = 'denied' | 'unavailable' | 'busy' | 'error'

export const CAMERA_MESSAGES: Readonly<Record<CameraProblem, string>> = {
  denied: 'Bloqueaste el permiso de la cámara. Actívalo en la configuración de tu navegador y vuelve a intentarlo.',
  unavailable: 'No encontramos una cámara en este equipo, o el navegador no la deja usar aquí.',
  busy: 'La cámara la está usando otra aplicación. Ciérrala e inténtalo de nuevo.',
  error: 'No pudimos encender la cámara. Inténtalo de nuevo.',
}

export function describeCameraProblem(problem: CameraProblem): string {
  return CAMERA_MESSAGES[problem] ?? CAMERA_MESSAGES.error
}
