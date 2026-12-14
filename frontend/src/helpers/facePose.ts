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

/**
 * Umbrales de la clasificación del servidor (sin huecos); coinciden con `constants.poseThresholds` del contrato.
 * - `|yaw| >= sideMinYaw`: lateral (`left`/`right`) si `|yaw| <= sideMaxYaw` y `|pitch| <= sideMaxPitch`; si no, `other`.
 * - `|yaw| < sideMinYaw`: `down` si `downMinPitch <= pitch <= verticalMaxPitch`; `up` si `-verticalMaxPitch <= pitch <= upMaxPitch`;
 *   `front` si `upMaxPitch < pitch < downMinPitch`; si no, `other`.
 */
export interface PoseThresholds {
  sideMinYaw: number
  sideMaxYaw: number
  sideMaxPitch: number
  upMaxPitch: number
  downMinPitch: number
  verticalMaxPitch: number
  pitchReferenceRatio: number
}

export const POSE_THRESHOLDS: PoseThresholds = {
  sideMinYaw: 0.2,
  sideMaxYaw: 0.85,
  sideMaxPitch: 0.6,
  upMaxPitch: -0.25,
  downMinPitch: 0.45,
  verticalMaxPitch: 1.5,
  pitchReferenceRatio: 0.98,
}

/** Tope de los valores crudos (igual que el servidor): evita infinitos con geometría rota. */
export const POSE_RAW_CAP = 99

/** Escala mínima de la cara (px, en la imagen enviada) con que el servidor acepta la toma. */
export const SERVER_MIN_FACE_SCALE_PX = 60
/** Escala mínima para disparar solo: margen sobre lo que exige el servidor. */
export const AUTO_CAPTURE_MIN_SCALE_PX = 72
/** Tiempo (acumulado) dentro de la zona antes de disparar. */
export const AUTO_CAPTURE_HOLD_MS = 500
/** Una salida de la zona de hasta este tiempo solo pausa la cuenta; más larga la reinicia. */
export const AUTO_CAPTURE_GRACE_MS = 250
/** Tiempo fuera de la zona ampliada para que vuelva a poder disparar tras un disparo. */
export const AUTO_CAPTURE_REARM_MS = 400
/** Cuánto se amplía cada lado de la zona (en ambos ejes) para SALIR de ella (histéresis). */
export const AUTO_CAPTURE_EXIT_WIDEN = 0.06
/** Peso del valor nuevo en la media móvil exponencial de yaw y pitch. */
export const POSE_SMOOTHING_ALPHA = 0.35
/** Cuadros válidos seguidos (con el más reciente) sobre los que se mide la quietud de la cabeza. */
export const STILLNESS_WINDOW_FRAMES = 4
/** Variación máxima (máx - mín, en yaw y en pitch CRUDOS) dentro de esa ventana para considerar la cabeza quieta. */
export const STILLNESS_MAX_DELTA = 0.05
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

/** Pose que clasifica el servidor para un yaw/pitch (misma regla, sin huecos); `other` = fuera de todo rango. */
export function classifyPose(yaw: number, pitch: number, thresholds: PoseThresholds = POSE_THRESHOLDS): BiometricPose | 'other' {
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return 'other'
  if (Math.abs(yaw) >= POSE_RAW_CAP || Math.abs(pitch) >= POSE_RAW_CAP) return 'other'
  const absYaw = Math.abs(yaw)
  if (absYaw >= thresholds.sideMinYaw) {
    if (absYaw <= thresholds.sideMaxYaw && Math.abs(pitch) <= thresholds.sideMaxPitch) return yaw > 0 ? 'left' : 'right'
    return 'other'
  }
  if (pitch >= thresholds.downMinPitch && pitch <= thresholds.verticalMaxPitch) return 'down'
  if (pitch <= thresholds.upMaxPitch && pitch >= -thresholds.verticalMaxPitch) return 'up'
  if (pitch > thresholds.upMaxPitch && pitch < thresholds.downMinPitch) return 'front'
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
  /** Avance hacia el CENTRO de la zona de la pose pedida (0..1); 1 al estar en la zona o pasado. */
  progress: number
  /** Hacia dónde mover la cabeza (de la persona); `null` si no hay nada que mover. */
  direction: GuideDirection | null
}

const NO_FACE: PoseGuidance = { status: 'no_face', progress: 0, direction: null }

/** Rango cerrado sobre un eje (con signo: yaw > 0 = izquierda de la persona, pitch > 0 = abajo). */
export interface Range {
  min: number
  max: number
}

/** Zona de una pose: rango de yaw y de pitch (ambos con signo). */
export interface PoseZone {
  yaw: Range
  pitch: Range
}

export type ZoneTable = Readonly<Record<BiometricPose, PoseZone>>

/**
 * Cuánto exagera el teléfono (MediaPipe) el yaw respecto del servidor: yaw del teléfono ≈ `CLIENT_YAW_GAIN` × yaw del
 * servidor. Medida en producción con 2 muestras (izquierda: 0.517 vs 0.318; derecha: -0.694 vs -0.424); se recalibra
 * con más datos. Las zonas laterales de `CAPTURE_ZONES` están pensadas en el yaw del teléfono: dividido por esta
 * ganancia, deben caer dentro de la franja del servidor.
 */
export const CLIENT_YAW_GAIN = 1.6

/**
 * Zonas de CAPTURA: dónde dispara la foto automática, en el yaw/pitch que mide el TELÉFONO. Quedan dentro de las franjas
 * del servidor con margen (el yaw lateral, tras dividirlo por `CLIENT_YAW_GAIN`), para absorber el desfase entre los
 * puntos de MediaPipe y los del servidor. Es la tabla que se ajusta con las mediciones.
 */
export const CAPTURE_ZONES: ZoneTable = {
  front: { yaw: { min: -0.1, max: 0.1 }, pitch: { min: -0.1, max: 0.3 } },
  left: { yaw: { min: 0.45, max: 0.85 }, pitch: { min: -0.4, max: 0.4 } },
  right: { yaw: { min: -0.85, max: -0.45 }, pitch: { min: -0.4, max: 0.4 } },
  down: { yaw: { min: -0.12, max: 0.12 }, pitch: { min: 0.6, max: 1.2 } },
  up: { yaw: { min: -0.12, max: 0.12 }, pitch: { min: -1.2, max: -0.4 } },
}

/** Las franjas que acepta el servidor, como zonas (para explicar un rechazo con sus mismos números). */
export function serverZones(thresholds: PoseThresholds = POSE_THRESHOLDS): ZoneTable {
  const side = { min: thresholds.sideMinYaw, max: thresholds.sideMaxYaw }
  const sidePitch = { min: -thresholds.sideMaxPitch, max: thresholds.sideMaxPitch }
  const centerYaw = { min: -thresholds.sideMinYaw, max: thresholds.sideMinYaw }
  return {
    front: { yaw: centerYaw, pitch: { min: thresholds.upMaxPitch, max: thresholds.downMinPitch } },
    left: { yaw: side, pitch: sidePitch },
    right: { yaw: { min: -side.max, max: -side.min }, pitch: sidePitch },
    down: { yaw: centerYaw, pitch: { min: thresholds.downMinPitch, max: thresholds.verticalMaxPitch } },
    up: { yaw: centerYaw, pitch: { min: -thresholds.verticalMaxPitch, max: thresholds.upMaxPitch } },
  }
}

export const SERVER_ZONES: ZoneTable = serverZones()

const OPPOSITE: Record<GuideDirection, GuideDirection> = { left: 'right', right: 'left', up: 'down', down: 'up' }
const EDGE_EPSILON = 1e-9

function roundProgress(value: number): number {
  return Math.round(clamp(value, 0, 1) * 1000) / 1000
}

function within(value: number, range: Range, widen: number): boolean {
  return value >= range.min - widen - EDGE_EPSILON && value <= range.max + widen + EDGE_EPSILON
}

const centerOf = (range: Range): number => (range.min + range.max) / 2
const halfOf = (range: Range): number => (range.max - range.min) / 2

const SIDE_AXIS: Record<'left' | 'right' | 'down' | 'up', { axis: 'yaw' | 'pitch'; sign: 1 | -1; direction: GuideDirection }> = {
  left: { axis: 'yaw', sign: 1, direction: 'left' },
  right: { axis: 'yaw', sign: -1, direction: 'right' },
  down: { axis: 'pitch', sign: 1, direction: 'down' },
  up: { axis: 'pitch', sign: -1, direction: 'up' },
}

/**
 * Cómo va la persona respecto de la pose pedida, medido contra una tabla de zonas (por defecto `CAPTURE_ZONES`).
 * `widen` agranda cada lado de la zona en ambos ejes (la histéresis de salida usa `AUTO_CAPTURE_EXIT_WIDEN`).
 *
 * - `in_target`: dentro de la zona; es lo único que dispara la toma automática.
 * - `turn_more`: falta girar hacia la pose pedida (`direction` = hacia dónde). `progress` = avance hacia el CENTRO de la zona.
 * - `turn_less`: se pasó del extremo de la zona (`direction` = de vuelta).
 * - `straighten`: el otro eje se salió (inclinado al pedir un lado; torcido al pedir frente); `direction` corrige ese eje.
 */
export function poseGuidance(target: BiometricPose, yaw: number | null, pitch: number | null, zones: ZoneTable = CAPTURE_ZONES, widen = 0): PoseGuidance {
  if (yaw === null || pitch === null || !Number.isFinite(yaw) || !Number.isFinite(pitch)) return NO_FACE
  const zone = zones[target]
  const inside = within(yaw, zone.yaw, widen) && within(pitch, zone.pitch, widen)
  if (inside) return { status: 'in_target', progress: 1, direction: null }

  if (target === 'front') {
    const yawDeviation = (yaw - centerOf(zone.yaw)) / halfOf(zone.yaw)
    const pitchDeviation = (pitch - centerOf(zone.pitch)) / halfOf(zone.pitch)
    const worst = Math.max(Math.abs(yawDeviation), Math.abs(pitchDeviation))
    const direction: GuideDirection = Math.abs(yawDeviation) >= Math.abs(pitchDeviation) ? (yawDeviation > 0 ? 'right' : 'left') : pitchDeviation > 0 ? 'up' : 'down'
    return { status: 'straighten', progress: roundProgress(1 - (worst - 1) / 2), direction }
  }

  const { axis, sign, direction } = SIDE_AXIS[target]
  const mainRange = axis === 'yaw' ? zone.yaw : zone.pitch
  const oriented: Range = sign === 1 ? mainRange : { min: -mainRange.max, max: -mainRange.min }
  const main = (axis === 'yaw' ? yaw : pitch) * sign
  const progress = roundProgress(main / centerOf(oriented))
  if (main < oriented.min - widen - EDGE_EPSILON) return { status: 'turn_more', progress, direction }
  if (main > oriented.max + widen + EDGE_EPSILON) return { status: 'turn_less', progress: 1, direction: OPPOSITE[direction] }
  const otherRange = axis === 'yaw' ? zone.pitch : zone.yaw
  const other = axis === 'yaw' ? pitch : yaw
  const otherDirection: GuideDirection = axis === 'yaw' ? (other - centerOf(otherRange) > 0 ? 'up' : 'down') : other - centerOf(otherRange) > 0 ? 'right' : 'left'
  return { status: 'straighten', progress, direction: otherDirection }
}

export interface ZoneHysteresis {
  /** Evalúa la pose pedida; con la cara dentro de la zona, para salir hace falta pasar la zona ampliada. */
  evaluate: (target: BiometricPose, yaw: number | null, pitch: number | null) => PoseGuidance
  /** Olvida si estaba dentro (cara perdida o cámara nueva). */
  reset: () => void
}

/**
 * Histéresis de la zona: se ENTRA con la zona normal y se SALE solo al pasar la zona ampliada en `widen` por cada
 * lado. Así el temblor alrededor del borde no hace parpadear la guía ni cortar la cuenta del disparo. Cambiar de
 * pose empieza de cero (se está "fuera").
 */
export function createZoneHysteresis({ zones = CAPTURE_ZONES, widen = AUTO_CAPTURE_EXIT_WIDEN }: { zones?: ZoneTable; widen?: number } = {}): ZoneHysteresis {
  let inside = false
  let lastTarget: BiometricPose | null = null
  return {
    evaluate(target, yaw, pitch) {
      if (target !== lastTarget) {
        lastTarget = target
        inside = false
      }
      let result = poseGuidance(target, yaw, pitch, zones, inside ? widen : 0)
      // Fuera incluso de la zona ampliada: el mensaje se explica con la zona normal.
      if (inside && result.status !== 'in_target' && result.status !== 'no_face') result = poseGuidance(target, yaw, pitch, zones, 0)
      inside = result.status === 'in_target'
      return result
    },
    reset() {
      inside = false
      lastTarget = null
    },
  }
}

export interface PoseSmoother {
  /** Suma un cuadro válido y devuelve el valor suavizado. */
  push: (pose: HeadPose) => HeadPose
  /** Último valor suavizado; `null` si no hay (recién reiniciado). */
  current: () => HeadPose | null
  /** Se perdió la cara: el siguiente cuadro empieza de cero. */
  reset: () => void
}

/**
 * Media móvil exponencial de yaw y pitch (`alpha` = peso del valor nuevo). Un cuadro con geometría rota (valor en el tope
 * ±99) no se promedia: reinicia el filtro y se devuelve tal cual, para que se clasifique como fuera de rango.
 */
export function createPoseSmoother(alpha = POSE_SMOOTHING_ALPHA): PoseSmoother {
  let state: HeadPose | null = null
  return {
    push(pose) {
      if (Math.abs(pose.yaw) >= POSE_RAW_CAP || Math.abs(pose.pitch) >= POSE_RAW_CAP) {
        state = null
        return pose
      }
      state = state ? { yaw: state.yaw + alpha * (pose.yaw - state.yaw), pitch: state.pitch + alpha * (pose.pitch - state.pitch) } : { ...pose }
      return state
    },
    current: () => state,
    reset() {
      state = null
    },
  }
}

export interface StillnessTracker {
  /** Suma un cuadro válido (yaw/pitch CRUDOS, sin suavizar). */
  push: (pose: HeadPose) => void
  /** `true` si ya hay una ventana completa de cuadros y la variación de cada eje no pasa del límite. */
  isStill: () => boolean
  /** Variación (máx - mín) de yaw y pitch en la ventana actual; `null` si aún no hay cuadros. */
  delta: () => HeadPose | null
  /** Último cuadro crudo válido; `null` si no hay (recién reiniciado). */
  last: () => HeadPose | null
  /** Se perdió la cara: la ventana empieza de cero. */
  reset: () => void
}

/**
 * Mide si la cabeza está quieta en el instante actual: la variación del yaw y del pitch CRUDOS en los últimos
 * `windowFrames` cuadros válidos no pasa de `maxDelta` en ningún eje. El suavizado no sirve aquí: arrastra la cabeza
 * que ya se movió (un rechazo real: el teléfono suavizado decía -0.456 y la cabeza ya había vuelto).
 */
export function createStillnessTracker({
  windowFrames = STILLNESS_WINDOW_FRAMES,
  maxDelta = STILLNESS_MAX_DELTA,
}: { windowFrames?: number; maxDelta?: number } = {}): StillnessTracker {
  let frames: HeadPose[] = []
  const delta = (): HeadPose | null => {
    if (frames.length === 0) return null
    const yaws = frames.map((frame) => frame.yaw)
    const pitches = frames.map((frame) => frame.pitch)
    return { yaw: Math.max(...yaws) - Math.min(...yaws), pitch: Math.max(...pitches) - Math.min(...pitches) }
  }
  return {
    push(pose) {
      frames.push({ yaw: pose.yaw, pitch: pose.pitch })
      if (frames.length > windowFrames) frames = frames.slice(frames.length - windowFrames)
    },
    isStill() {
      const spread = delta()
      return frames.length >= windowFrames && spread !== null && spread.yaw <= maxDelta + EDGE_EPSILON && spread.pitch <= maxDelta + EDGE_EPSILON
    },
    delta,
    last: () => (frames.length > 0 ? { ...frames[frames.length - 1] } : null),
    reset() {
      frames = []
    },
  }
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
  /** `true` si la cara está en la zona (con histéresis), hay una sola cara y la escala alcanza. */
  eligible: boolean
}

export interface StabilityTracker {
  /** Registra una medición; `true` si ya se cumplió el tiempo acumulado en la zona y se puede disparar (no consume). */
  update: (input: StabilityInput) => boolean
  /** Marca que se disparó: no vuelve a estar listo hasta que la cara salga de la zona ≥ `AUTO_CAPTURE_REARM_MS` y vuelva. */
  consume: (pose: BiometricPose) => void
  /** Nueva sesión de cámara: se olvida el armado y el tiempo en zona. Los topes por pose se conservan (duran lo que dura el tracker). */
  reset: () => void
  /** Tomas automáticas ya hechas con esa pose en esta sesión. */
  count: (pose: BiometricPose) => number
  /** Tiempo acumulado dentro de la zona en la entrada actual (ms). */
  heldMs: () => number
}

interface StabilityOptions {
  holdMs?: number
  graceMs?: number
  rearmMs?: number
  maxPerPose?: number
}

/**
 * Decide cuándo disparar la toma sola: se acumulan `holdMs` dentro de la zona; una salida de hasta `graceMs` solo
 * pausa la cuenta (una más larga la reinicia). Una vez por "entrada" (tras disparar, o tras un rechazo del servidor,
 * hace falta salir `rearmMs` y volver) y con un tope por pose que dura lo que dura el tracker (no se reinicia al
 * apagar y encender la cámara). Cambiar de pose empieza de cero la entrada.
 */
export function createStabilityTracker({
  holdMs = AUTO_CAPTURE_HOLD_MS,
  graceMs = AUTO_CAPTURE_GRACE_MS,
  rearmMs = AUTO_CAPTURE_REARM_MS,
  maxPerPose = AUTO_CAPTURE_MAX_PER_POSE,
}: StabilityOptions = {}): StabilityTracker {
  let lastPose: BiometricPose | null = null
  let armed = true
  let held = 0
  let previousIn: number | null = null
  let outSince: number | null = null
  const counts: Partial<Record<BiometricPose, number>> = {}

  const clear = () => {
    held = 0
    previousIn = null
    outSince = null
  }

  return {
    update({ now, pose, eligible }) {
      if (pose !== lastPose) {
        lastPose = pose
        armed = true
        clear()
      }
      if (eligible) {
        if (outSince !== null && now - outSince > graceMs) held = 0
        outSince = null
        if (!armed) return false
        if (previousIn !== null) held += now - previousIn
        previousIn = now
        return held >= holdMs && (counts[pose] ?? 0) < maxPerPose
      }
      previousIn = null
      outSince ??= now
      if (now - outSince > graceMs) held = 0
      if (!armed && now - outSince >= rearmMs) {
        armed = true
        outSince = null
      }
      return false
    },
    consume(pose) {
      counts[pose] = (counts[pose] ?? 0) + 1
      armed = false
      clear()
    },
    reset() {
      lastPose = null
      armed = true
      clear()
    },
    count: (pose) => counts[pose] ?? 0,
    heldMs: () => held,
  }
}
