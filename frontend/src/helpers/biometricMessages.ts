import { POSE_THRESHOLDS, poseGuidance, type GuideDirection, type GuidanceStatus } from '@/helpers/facePose'
import type { BiometricPose, EnrollmentErrorCode, FaceRejectionReason } from '@/types/biometrics'

/**
 * Textos de la captura del rostro, en un solo archivo para ajustar la redacción sin tocar la lógica. Solo
 * instrucciones de captura: nada aquí dice qué hace el sistema con el rostro ni nada sobre privacidad.
 * Redacción sin género, frases cortas y siempre con la acción siguiente.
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

/** Nombre de una sola palabra, para los botones de cada pose. */
export const POSE_SHORT_LABELS: Readonly<Record<BiometricPose, string>> = {
  front: 'Frente',
  left: 'Izquierda',
  right: 'Derecha',
  down: 'Abajo',
  up: 'Arriba',
}

/** Por qué el análisis rechazó la toma, y qué hacer. */
export const REJECTION_MESSAGES: Readonly<Record<FaceRejectionReason, string>> = {
  no_face: 'No vimos tu rostro. Ponlo dentro del óvalo y busca buena luz.',
  multiple_faces: 'Salen varias personas en la foto. Tiene que aparecer solo tu rostro.',
  face_too_small: 'Estás muy lejos. Acércate un poco a la cámara.',
  blurry: 'La foto salió movida o borrosa. Mantén la cabeza firme un momento y toma otra.',
  wrong_pose: 'La posición no es la que pedimos. Sigue la indicación y toma otra.',
  low_quality: 'La foto no tiene suficiente calidad. Busca más luz y evita el contraluz.',
  different_person: 'Esta toma no coincide con tu toma de frente. Tiene que ser la misma persona en todas.',
  unknown: 'No pudimos usar esta toma. Toma otra.',
}

/** Texto de la guía en vivo mientras se apunta a una pose. */
export const GUIDE_LOADING_TEXT = 'Preparando la guía…'

/** Línea fija bajo la instrucción cuando la guía está lista: avisa que la foto se toma sola y que el botón sigue ahí. */
export const AUTO_CAPTURE_NOTE = 'La foto se toma sola cuando estés en posición. También puedes usar «Tomar foto».'

export const GUIDE_TURN_MORE: Readonly<Record<GuideDirection, string>> = {
  left: 'Gira un poco más hacia tu izquierda',
  right: 'Gira un poco más hacia tu derecha',
  down: 'Baja un poco más la cabeza',
  up: 'Sube un poco más la cabeza',
}

export function describeGuidance(guidance: { status: GuidanceStatus; direction: GuideDirection | null }): string {
  switch (guidance.status) {
    case 'in_target':
      return 'Mantén así…'
    case 'turn_less':
      return 'Te pasaste, vuelve un poco'
    case 'straighten':
      return 'Endereza la cabeza'
    case 'no_face':
      return 'No vemos tu cara'
    case 'turn_more':
      return guidance.direction ? GUIDE_TURN_MORE[guidance.direction] : 'Sigue la indicación'
  }
}

/**
 * Mensaje de un rechazo; para `wrong_pose` nombra la pose detectada cuando el servidor la informa y, si además trae
 * yaw/pitch, dice hacia dónde corregir (con las franjas del servidor, sin el margen de la captura automática).
 */
export function describeRejection(
  reason: FaceRejectionReason,
  detectedPose?: BiometricPose | null,
  expectedPose?: BiometricPose | null,
  yaw?: number | null,
  pitch?: number | null,
): string {
  if (reason === 'wrong_pose' && expectedPose && typeof yaw === 'number' && typeof pitch === 'number') {
    const guidance = poseGuidance(expectedPose, yaw, pitch, POSE_THRESHOLDS, 0)
    if (guidance.status === 'turn_more' && guidance.direction) return `${GUIDE_TURN_MORE[guidance.direction]} y toma otra.`
    if (guidance.status === 'turn_less') return 'Giraste demasiado. Vuelve un poco y toma otra.'
    if (guidance.status === 'straighten') return 'Endereza la cabeza y toma otra.'
  }
  if (reason === 'wrong_pose' && detectedPose) {
    if (expectedPose && detectedPose === expectedPose) return REJECTION_MESSAGES.wrong_pose
    const asked = expectedPose ? ` ${POSE_INSTRUCTIONS[expectedPose]} y toma otra.` : ' Sigue la indicación y toma otra.'
    return `Parece que miras ${POSE_LABELS[detectedPose]}.${asked}`
  }
  return REJECTION_MESSAGES[reason] ?? REJECTION_MESSAGES.unknown
}

/** Fallos del intento mismo (no de la foto). */
export const ENROLLMENT_ERROR_MESSAGES: Readonly<Record<EnrollmentErrorCode, string>> = {
  consent_required: 'Primero hay que aceptar la autorización.',
  limit: 'Ya llegaste al máximo de tomas. Borra una para poder registrar otra.',
  conflict: 'Se estaba registrando otra toma de la misma posición. Espera un momento y toma otra.',
  front_required: 'Primero toma la de frente: las demás se comparan con ella.',
  busy: 'El servicio está ocupado en este momento. Espera unos segundos y toma otra.',
  in_progress: 'Ya estamos revisando una foto tuya. Espera a que termine.',
  unavailable: 'El servicio no está disponible por ahora. Inténtalo en unos minutos.',
  underage: 'Tu cuenta no puede usar esta función.',
  rate_limited: 'Hiciste muchos intentos seguidos. Espera unos minutos y vuelve a intentarlo.',
  invalid: 'No pudimos enviar la foto. Toma otra.',
  network: 'No hay conexión. Revisa tu internet y toma otra.',
}

export function describeEnrollmentError(code: EnrollmentErrorCode): string {
  return ENROLLMENT_ERROR_MESSAGES[code] ?? ENROLLMENT_ERROR_MESSAGES.invalid
}

/** Estado de la cámara (`useFaceCaptureSession`), solo los que necesitan un mensaje. */
export type CameraProblem = 'denied' | 'unavailable' | 'busy' | 'error'

export const CAMERA_MESSAGES: Readonly<Record<CameraProblem, string>> = {
  denied: 'El permiso de la cámara está bloqueado. Actívalo en la configuración del navegador y vuelve a intentarlo.',
  unavailable: 'No encontramos una cámara en este equipo, o el navegador no la deja usar aquí.',
  busy: 'Otra aplicación está usando la cámara. Ciérrala y vuelve a intentarlo.',
  error: 'No pudimos encender la cámara. Inténtalo de nuevo.',
}

export function describeCameraProblem(problem: CameraProblem): string {
  return CAMERA_MESSAGES[problem] ?? CAMERA_MESSAGES.error
}
