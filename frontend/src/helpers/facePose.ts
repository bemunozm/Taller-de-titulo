import { scaleToFit } from '@/helpers/faceFrame'
import type { BiometricPose } from '@/types/biometrics'

/**
 * Pose de la cabeza para guiar la captura del rostro. Lógica pura (sin React ni red).
 *
 * La fórmula de yaw/pitch es la MISMA que usa el servidor (`lpr/face/quality.py: signed_pose`) con los mismos
 * cinco puntos, medidos en el cuadro SIN espejar (el que se envía). Así lo que el teléfono ve y lo que el servidor
 * clasifica coinciden, y los umbrales vienen del contrato (`contracts/biometrics.json`, `constants.poseThresholds`).
 *
 * Convención (cuadro sin espejar, como lo ve la cámara):
 * - `yaw > 0`: la nariz se movió hacia la DERECHA de la imagen = la persona giró hacia SU izquierda (`left`).
 * - `pitch > 0`: mira hacia ABAJO (`down`).
 */

export interface Point {
  x: number
  y: number
}

/** Ojo izquierdo de la IMAGEN, ojo derecho de la imagen, punta de la nariz, comisura izquierda de la imagen, comisura derecha. */
export type FivePoints = readonly [Point, Point, Point, Point, Point]

export interface HeadPose {
  yaw: number
  pitch: number
}

/** Franjas de cada pose; coinciden con `constants.poseThresholds` del contrato. */
export interface PoseThresholds {
  frontMaxYaw: number
  frontMaxPitch: number
  sideMinYaw: number
  sideMaxYaw: number
  sideMaxPitch: number
  verticalMinPitch: number
  verticalMaxPitch: number
  verticalMaxYaw: number
  pitchReferenceRatio: number
}

export const POSE_THRESHOLDS: PoseThresholds = {
  frontMaxYaw: 0.12,
  frontMaxPitch: 0.15,
  sideMinYaw: 0.2,
  sideMaxYaw: 0.6,
  sideMaxPitch: 0.3,
  verticalMinPitch: 0.22,
  verticalMaxPitch: 0.8,
  verticalMaxYaw: 0.15,
  pitchReferenceRatio: 0.98,
}

/** Tope de los valores crudos (igual que el servidor): evita infinitos con geometría rota. */
export const POSE_RAW_CAP = 99

/** Escala mínima de la cara (px, en la imagen enviada) con que el servidor acepta la toma. */
export const SERVER_MIN_FACE_SCALE_PX = 60
/** Escala mínima para disparar solo: margen sobre lo que exige el servidor. */
export const AUTO_CAPTURE_MIN_SCALE_PX = 72
/** Qué tanto se recorta cada borde de la franja (fracción de su ancho) para la zona de captura automática. */
export const AUTO_CAPTURE_MARGIN = 0.25
/** Zona de captura de la pose de frente (más estricta que la franja del servidor). */
export const AUTO_CAPTURE_FRONT_MAX_YAW = 0.08
export const AUTO_CAPTURE_FRONT_MAX_PITCH = 0.1
/** Tiempo continuo en la zona antes de disparar. */
export const AUTO_CAPTURE_HOLD_MS = 600
/** Tiempo fuera de la zona para que vuelva a poder disparar. */
export const AUTO_CAPTURE_REARM_MS = 400
/** Tomas automáticas máximas por pose mientras la pantalla de captura sigue montada (apagar y encender la cámara no lo reinicia); después, solo manual. */
export const AUTO_CAPTURE_MAX_PER_POSE = 3

// Mismas constantes que `lpr/face/quality.py` para la escala de la cara.
const EYE_MOUTH_PER_IOD = 1.156
const SCALE_MAX_IOD_FACTOR = 2

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function dot(a: Point, b: Point): number {
  return a.x * b.x + a.y * b.y
}

function sub(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y }
}

function mid(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

/** Yaw y pitch con signo a partir de 5 puntos (misma fórmula que `signed_pose` del servidor). */
export function poseFromLandmarks(points: FivePoints, thresholds: PoseThresholds = POSE_THRESHOLDS): HeadPose {
  const [eyeL, eyeR, nose, mouthL, mouthR] = points
  const axis = sub(eyeR, eyeL)
  const iod = Math.hypot(axis.x, axis.y)
  if (!(iod >= 1e-6)) return { yaw: 0, pitch: 0 }
  const u = { x: axis.x / iod, y: axis.y / iod }
  const v = { x: -u.y, y: u.x }
  const eyeMid = mid(eyeL, eyeR)
  const mouthMid = mid(mouthL, mouthR)
  const yaw = clamp(dot(sub(nose, eyeMid), u) / iod, -POSE_RAW_CAP, POSE_RAW_CAP)
  const eyeToNose = dot(sub(nose, eyeMid), v)
  const noseToMouth = dot(sub(mouthMid, nose), v)
  let pitch: number
  if (eyeToNose <= 0 && noseToMouth <= 0) pitch = POSE_RAW_CAP
  else if (eyeToNose <= 0) pitch = -POSE_RAW_CAP
  else if (noseToMouth <= 0) pitch = POSE_RAW_CAP
  else pitch = clamp(Math.log(eyeToNose / noseToMouth / thresholds.pitchReferenceRatio), -POSE_RAW_CAP, POSE_RAW_CAP)
  return { yaw, pitch }
}

/** Tamaño de la cara en píxeles (robusto al giro): igual que `face_scale_px` del servidor. */
export function faceScalePx(points: FivePoints): number {
  const [eyeL, eyeR, , mouthL, mouthR] = points
  const iod = Math.hypot(eyeR.x - eyeL.x, eyeR.y - eyeL.y)
  const mouthMid = mid(mouthL, mouthR)
  const eyeMid = mid(eyeL, eyeR)
  const eyeToMouth = Math.hypot(mouthMid.x - eyeMid.x, mouthMid.y - eyeMid.y)
  return Math.min(Math.max(iod, eyeToMouth / EYE_MOUTH_PER_IOD), iod * SCALE_MAX_IOD_FACTOR)
}

/**
 * Escala de la cara (px) tal como quedará en el JPEG que se envía: la imagen se reduce a un lado mayor de
 * 1280 px (`faceFrame.ts`) y el servidor mide ahí. `scalePx` está medido en el cuadro de video completo.
 */
export function sentImageScalePx(scalePx: number, videoWidth: number, videoHeight: number): number {
  if (videoWidth <= 0 || videoHeight <= 0) return 0
  const sent = scaleToFit(videoWidth, videoHeight)
  return scalePx * (sent.width / videoWidth)
}

/** Pose que clasifica el servidor para un yaw/pitch (en el mismo orden); `other` = hueco entre franjas. */
export function classifyPose(yaw: number, pitch: number, thresholds: PoseThresholds = POSE_THRESHOLDS): BiometricPose | 'other' {
  const absYaw = Math.abs(yaw)
  const absPitch = Math.abs(pitch)
  if (absYaw <= thresholds.frontMaxYaw && absPitch <= thresholds.frontMaxPitch) return 'front'
  if (absYaw >= thresholds.sideMinYaw && absYaw <= thresholds.sideMaxYaw && absPitch <= thresholds.sideMaxPitch) return yaw > 0 ? 'left' : 'right'
  if (absPitch >= thresholds.verticalMinPitch && absPitch <= thresholds.verticalMaxPitch && absYaw <= thresholds.verticalMaxYaw) return pitch > 0 ? 'down' : 'up'
  return 'other'
}

// ---------------------------------------------------------------------------------------------
// Puntos de MediaPipe
// ---------------------------------------------------------------------------------------------

export interface NormalizedPoint {
  x: number
  y: number
}

/**
 * Índices de la malla de MediaPipe Face Landmarker (478 puntos): 4 = punta de la nariz, 61 y 291 = comisuras de la
 * boca, 468 y 473 = centros de los iris. Se verificaron dibujándolos sobre una cara real (ver nota de la entrega).
 * El nombre izquierdo/derecho de MediaPipe es ambiguo: aquí se decide SIEMPRE por la coordenada x de la imagen.
 */
export const MESH_INDEX = { nose: 4, mouthA: 61, mouthB: 291, irisA: 468, irisB: 473 } as const

export const MESH_MIN_POINTS = 474

/**
 * De los puntos normalizados (0..1) de MediaPipe a los 5 puntos en píxeles del video SIN espejar, con los ojos y
 * las comisuras ordenados por x de la imagen (el primero es el de más a la izquierda). `null` si faltan puntos.
 */
export function extractPosePoints(landmarks: readonly NormalizedPoint[], width: number, height: number): FivePoints | null {
  if (landmarks.length < MESH_MIN_POINTS || !(width > 0) || !(height > 0)) return null
  const at = (index: number): Point | null => {
    const point = landmarks[index]
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
    return { x: point.x * width, y: point.y * height }
  }
  const irisA = at(MESH_INDEX.irisA)
  const irisB = at(MESH_INDEX.irisB)
  const nose = at(MESH_INDEX.nose)
  const mouthA = at(MESH_INDEX.mouthA)
  const mouthB = at(MESH_INDEX.mouthB)
  if (!irisA || !irisB || !nose || !mouthA || !mouthB) return null
  const [eyeL, eyeR] = irisA.x <= irisB.x ? [irisA, irisB] : [irisB, irisA]
  const [mouthL, mouthR] = mouthA.x <= mouthB.x ? [mouthA, mouthB] : [mouthB, mouthA]
  return [eyeL, eyeR, nose, mouthL, mouthR]
}

// ---------------------------------------------------------------------------------------------
// Guía hacia la pose pedida
// ---------------------------------------------------------------------------------------------

/** Dirección en que la PERSONA debe mover la cabeza (su izquierda/derecha, arriba/abajo). */
export type GuideDirection = 'left' | 'right' | 'up' | 'down'

export type GuidanceStatus = 'in_target' | 'turn_more' | 'turn_less' | 'straighten' | 'no_face'

export interface PoseGuidance {
  status: GuidanceStatus
  /** Avance hacia el CENTRO de la franja de la pose pedida (0..1); 1 al estar en la zona o pasado. */
  progress: number
  /** Hacia dónde mover la cabeza (de la persona); `null` si no hay nada que mover. */
  direction: GuideDirection | null
}

const NO_FACE: PoseGuidance = { status: 'no_face', progress: 0, direction: null }

interface Zone {
  /** Eje principal de la pose. */
  axis: 'yaw' | 'pitch'
  /** Signo del eje hacia la pose pedida (+1/-1). */
  sign: 1 | -1
  /** Límites de la zona de captura sobre el eje principal (valor con signo orientado a la pose, ya recortado). */
  min: number
  max: number
  /** Centro de la franja (orientado a la pose). */
  center: number
  /** Tope absoluto del otro eje dentro de la zona. */
  otherLimit: number
  direction: GuideDirection
}

const DIRECTION_OF: Record<Exclude<BiometricPose, 'front'>, { axis: 'yaw' | 'pitch'; sign: 1 | -1; direction: GuideDirection }> = {
  left: { axis: 'yaw', sign: 1, direction: 'left' },
  right: { axis: 'yaw', sign: -1, direction: 'right' },
  down: { axis: 'pitch', sign: 1, direction: 'down' },
  up: { axis: 'pitch', sign: -1, direction: 'up' },
}

const OPPOSITE: Record<GuideDirection, GuideDirection> = { left: 'right', right: 'left', up: 'down', down: 'up' }

function zoneFor(target: Exclude<BiometricPose, 'front'>, thresholds: PoseThresholds, margin: number): Zone {
  const { axis, sign, direction } = DIRECTION_OF[target]
  const band = axis === 'yaw' ? { low: thresholds.sideMinYaw, high: thresholds.sideMaxYaw, other: thresholds.sideMaxPitch } : { low: thresholds.verticalMinPitch, high: thresholds.verticalMaxPitch, other: thresholds.verticalMaxYaw }
  const trim = (band.high - band.low) * margin
  return { axis, sign, min: band.low + trim, max: band.high - trim, center: (band.low + band.high) / 2, otherLimit: band.other * (1 - margin), direction }
}

function roundProgress(value: number): number {
  return Math.round(clamp(value, 0, 1) * 1000) / 1000
}

/**
 * Cómo va la persona respecto de la pose pedida. `in_target` = dentro de la ZONA DE CAPTURA (la franja del servidor
 * recortada por `AUTO_CAPTURE_MARGIN` en cada borde; para `front`, |yaw| ≤ 0.08 y |pitch| ≤ 0.10), que es lo único
 * que dispara la toma automática: los bordes de la franja se evitan a propósito.
 *
 * - `turn_more`: falta girar hacia la pose pedida (`direction` = hacia dónde).
 * - `turn_less`: se pasó del extremo de la franja (`direction` = de vuelta).
 * - `straighten`: el otro eje se salió (inclinado al pedir un lado; torcido al pedir frente); `direction` corrige ese eje.
 */
export function poseGuidance(
  target: BiometricPose,
  yaw: number | null,
  pitch: number | null,
  thresholds: PoseThresholds = POSE_THRESHOLDS,
  margin: number = AUTO_CAPTURE_MARGIN,
): PoseGuidance {
  if (yaw === null || pitch === null || !Number.isFinite(yaw) || !Number.isFinite(pitch)) return NO_FACE

  if (target === 'front') {
    // Sin margen (margin 0) vale la franja completa del servidor.
    const yawFraction = Math.abs(yaw) / (margin > 0 ? AUTO_CAPTURE_FRONT_MAX_YAW : thresholds.frontMaxYaw)
    const pitchFraction = Math.abs(pitch) / (margin > 0 ? AUTO_CAPTURE_FRONT_MAX_PITCH : thresholds.frontMaxPitch)
    const worst = Math.max(yawFraction, pitchFraction)
    if (worst <= 1) return { status: 'in_target', progress: 1, direction: null }
    const direction: GuideDirection = yawFraction >= pitchFraction ? (yaw > 0 ? 'right' : 'left') : pitch > 0 ? 'up' : 'down'
    return { status: 'straighten', progress: roundProgress(1 - (worst - 1) / 2), direction }
  }

  const zone = zoneFor(target, thresholds, margin)
  const main = (zone.axis === 'yaw' ? yaw : pitch) * zone.sign
  const other = zone.axis === 'yaw' ? pitch : yaw
  const progress = roundProgress(main / zone.center)
  const otherAxisDirection = (): GuideDirection => (zone.axis === 'yaw' ? (other > 0 ? 'up' : 'down') : other > 0 ? 'right' : 'left')

  if (main < zone.min) return { status: 'turn_more', progress, direction: zone.direction }
  if (main > zone.max) return { status: 'turn_less', progress: 1, direction: OPPOSITE[zone.direction] }
  if (Math.abs(other) > zone.otherLimit) return { status: 'straighten', progress, direction: otherAxisDirection() }
  return { status: 'in_target', progress: 1, direction: null }
}

/**
 * La dirección (de la persona) llevada a la pantalla. La vista previa se pinta como espejo: la izquierda de la
 * persona queda a la IZQUIERDA de la pantalla (como en un espejo), y sin espejo quedaría a la derecha.
 */
export function screenDirection(direction: GuideDirection, mirrored: boolean): GuideDirection {
  if (mirrored) return direction
  return direction === 'left' || direction === 'right' ? OPPOSITE[direction] : direction
}

// ---------------------------------------------------------------------------------------------
// Captura automática
// ---------------------------------------------------------------------------------------------

export interface StabilityInput {
  /** Reloj en ms (monótono). */
  now: number
  pose: BiometricPose
  /** `true` si la cara está en la zona, hay una sola cara y la escala alcanza. */
  eligible: boolean
}

export interface StabilityTracker {
  /** Registra una medición; `true` si ya se cumplió el tiempo continuo en la zona y se puede disparar (no consume). */
  update: (input: StabilityInput) => boolean
  /** Marca que se disparó: no vuelve a estar listo hasta que la cara salga de la zona ≥ `AUTO_CAPTURE_REARM_MS` y vuelva. */
  consume: (pose: BiometricPose) => void
  /** Nueva sesión de cámara: se olvida el armado y el tiempo en zona. Los topes por pose se conservan (duran lo que dura el tracker). */
  reset: () => void
  /** Tomas automáticas ya hechas con esa pose en esta sesión. */
  count: (pose: BiometricPose) => number
}

interface StabilityOptions {
  holdMs?: number
  rearmMs?: number
  maxPerPose?: number
}

/**
 * Decide cuándo disparar la toma sola: la zona se cumple de forma continua `holdMs`, una vez por "entrada" en la
 * zona (tras disparar, o tras un rechazo del servidor, hace falta salir `rearmMs` y volver) y con un tope por pose
 * que dura lo que dura el tracker (no se reinicia al apagar y encender la cámara). Cambiar de pose empieza de cero la entrada.
 */
export function createStabilityTracker({ holdMs = AUTO_CAPTURE_HOLD_MS, rearmMs = AUTO_CAPTURE_REARM_MS, maxPerPose = AUTO_CAPTURE_MAX_PER_POSE }: StabilityOptions = {}): StabilityTracker {
  let lastPose: BiometricPose | null = null
  let armed = true
  let holdSince: number | null = null
  let outSince: number | null = null
  const counts: Partial<Record<BiometricPose, number>> = {}

  return {
    update({ now, pose, eligible }) {
      if (pose !== lastPose) {
        lastPose = pose
        armed = true
        holdSince = null
        outSince = null
      }
      if (eligible) {
        outSince = null
        if (!armed) return false
        if (holdSince === null) holdSince = now
        return now - holdSince >= holdMs && (counts[pose] ?? 0) < maxPerPose
      }
      holdSince = null
      if (!armed) {
        if (outSince === null) outSince = now
        if (now - outSince >= rearmMs) {
          armed = true
          outSince = null
        }
      }
      return false
    },
    consume(pose) {
      counts[pose] = (counts[pose] ?? 0) + 1
      armed = false
      holdSince = null
      outSince = null
    },
    reset() {
      lastPose = null
      armed = true
      holdSince = null
      outSince = null
    },
    count: (pose) => counts[pose] ?? 0,
  }
}
