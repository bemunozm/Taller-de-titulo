// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  AUTO_CAPTURE_HOLD_MS,
  AUTO_CAPTURE_MARGIN,
  AUTO_CAPTURE_MAX_PER_POSE,
  AUTO_CAPTURE_REARM_MS,
  POSE_RAW_CAP,
  POSE_THRESHOLDS,
  classifyPose,
  createStabilityTracker,
  extractPosePoints,
  faceScalePx,
  poseFromLandmarks,
  poseGuidance,
  screenDirection,
  sentImageScalePx,
  type FivePoints,
  type NormalizedPoint,
  type Point,
  type PoseThresholds,
} from './facePose'

// Mismos casos que `lpr/tests/test_face_signed_pose.py` y `test_face_geometry.py`: JS y Python deben coincidir.
const ARCFACE_TEMPLATE: FivePoints = [
  { x: 38.2946, y: 51.6963 },
  { x: 73.5318, y: 51.5014 },
  { x: 56.0252, y: 71.7366 },
  { x: 41.5493, y: 92.3655 },
  { x: 70.7299, y: 92.2041 },
]

/** Cabeza 3D simple proyectada en ortogonal (igual que `_head` del test de Python). */
function head(yawDeg = 0, pitchDeg = 0): FivePoints {
  const model = [
    [-17.6, 0, 0],
    [17.6, 0, 0],
    [0, 20, 18],
    [-14.6, 40.6, 8],
    [14.6, 40.6, 8],
  ] as const
  const ya = (yawDeg * Math.PI) / 180
  const pa = (pitchDeg * Math.PI) / 180
  const points = model.map(([px, py, pz]) => {
    const x = px * Math.cos(ya) + pz * Math.sin(ya)
    const z = -px * Math.sin(ya) + pz * Math.cos(ya)
    const y = py * Math.cos(pa) + z * Math.sin(pa)
    return { x: x * 4 + 300, y: y * 4 + 300 }
  })
  return points as unknown as FivePoints
}

function withPoint(points: FivePoints, index: number, patch: Partial<Point>): FivePoints {
  return points.map((point, i) => (i === index ? { ...point, ...patch } : point)) as unknown as FivePoints
}

describe('poseFromLandmarks (misma fórmula que el servidor)', () => {
  it('la plantilla frontal es frontal', () => {
    const pose = poseFromLandmarks(ARCFACE_TEMPLATE)
    expect(Math.abs(pose.yaw)).toBeLessThan(0.02)
    expect(Math.abs(pose.pitch)).toBeLessThan(0.05)
  })

  it('cabeza girada hacia SU izquierda es yaw positivo', () => {
    expect(poseFromLandmarks(head(25)).yaw).toBeGreaterThan(0.2)
    expect(poseFromLandmarks(head(-25)).yaw).toBeLessThan(-0.2)
  })

  it('cabeza inclinada hacia abajo es pitch positivo', () => {
    expect(poseFromLandmarks(head(0, 20)).pitch).toBeGreaterThan(0.15)
    expect(poseFromLandmarks(head(0, -20)).pitch).toBeLessThan(-0.15)
  })

  it('desplazamientos sintéticos de la nariz', () => {
    expect(poseFromLandmarks(withPoint(ARCFACE_TEMPLATE, 2, { x: ARCFACE_TEMPLATE[2].x + 12 })).yaw).toBeCloseTo(12 / 35.2, 1)
    expect(poseFromLandmarks(withPoint(ARCFACE_TEMPLATE, 2, { y: ARCFACE_TEMPLATE[2].y + 6 })).pitch).toBeGreaterThan(0.3)
    expect(poseFromLandmarks(withPoint(ARCFACE_TEMPLATE, 2, { y: ARCFACE_TEMPLATE[2].y - 6 })).pitch).toBeLessThan(-0.3)
  })

  it('el espejo solo cambia el signo del yaw', () => {
    const lm = head(20, 10)
    const [a, b, c, d, e] = lm.map((point) => ({ x: 600 - point.x, y: point.y }))
    const mirrored = [b, a, c, e, d] as unknown as FivePoints
    const original = poseFromLandmarks(lm)
    const flipped = poseFromLandmarks(mirrored)
    expect(flipped.yaw).toBeCloseTo(-original.yaw, 9)
    expect(flipped.pitch).toBeCloseTo(original.pitch, 9)
  })

  it('girar la imagen en el plano no cambia la pose', () => {
    const lm = head(20, 10)
    const angle = (30 * Math.PI) / 180
    const rotated = lm.map(({ x, y }) => ({
      x: (x - 300) * Math.cos(angle) - (y - 300) * Math.sin(angle) + 300,
      y: (x - 300) * Math.sin(angle) + (y - 300) * Math.cos(angle) + 300,
    })) as unknown as FivePoints
    const a = poseFromLandmarks(lm)
    const b = poseFromLandmarks(rotated)
    expect(b.yaw).toBeCloseTo(a.yaw, 6)
    expect(b.pitch).toBeCloseTo(a.pitch, 6)
  })

  it('geometría degenerada: nunca lanza y siempre es finita', () => {
    const same = Array.from({ length: 5 }, () => ({ x: 100, y: 100 })) as unknown as FivePoints
    expect(poseFromLandmarks(same)).toEqual({ yaw: 0, pitch: 0 })
    const noseAboveEyes = withPoint(ARCFACE_TEMPLATE, 2, { y: 30 })
    expect(poseFromLandmarks(noseAboveEyes).pitch).toBeLessThanOrEqual(-50)
    const noseBelowMouth = withPoint(ARCFACE_TEMPLATE, 2, { y: 120 })
    expect(poseFromLandmarks(noseBelowMouth).pitch).toBeGreaterThanOrEqual(50)
    const bothBroken = withPoint(withPoint(ARCFACE_TEMPLATE, 2, { y: 40 }), 3, { y: 35 })
    expect(poseFromLandmarks(withPoint(bothBroken, 4, { y: 35 })).pitch).toBe(POSE_RAW_CAP)
    for (const lm of [noseAboveEyes, noseBelowMouth, same]) {
      const pose = poseFromLandmarks(lm)
      expect(Number.isFinite(pose.yaw) && Number.isFinite(pose.pitch)).toBe(true)
    }
  })

  it('ojos coincidentes o con NaN devuelven cero', () => {
    const nan = withPoint(ARCFACE_TEMPLATE, 1, { x: Number.NaN })
    expect(poseFromLandmarks(nan)).toEqual({ yaw: 0, pitch: 0 })
  })
})

describe('faceScalePx (igual que face_scale_px del servidor)', () => {
  it('es robusta al giro y a la inclinación', () => {
    const base = faceScalePx(ARCFACE_TEMPLATE)
    const yawed = ARCFACE_TEMPLATE.map((point, i) => (i < 2 ? { ...point, x: 56 + (point.x - 56) * 0.5 } : point)) as unknown as FivePoints
    expect(faceScalePx(yawed)).toBeCloseTo(base, 0)
    const pitched = ARCFACE_TEMPLATE.map((point, i) => (i >= 2 ? { ...point, y: 51.6 + (point.y - 51.6) * 0.6 } : point)) as unknown as FivePoints
    expect(Math.abs(faceScalePx(pitched) - base) / base).toBeLessThan(0.02)
  })

  it('nunca pasa del doble de la distancia entre ojos', () => {
    const squashed = ARCFACE_TEMPLATE.map((point) => ({ x: point.x, y: point.y * 10 })) as unknown as FivePoints
    const iod = Math.hypot(squashed[1].x - squashed[0].x, squashed[1].y - squashed[0].y)
    expect(faceScalePx(squashed)).toBeCloseTo(iod * 2, 6)
  })

  it('la escala en la imagen enviada reduce a lado 1280', () => {
    expect(sentImageScalePx(100, 1280, 720)).toBe(100)
    expect(sentImageScalePx(100, 2560, 1440)).toBeCloseTo(50, 6)
    expect(sentImageScalePx(100, 0, 0)).toBe(0)
  })
})

describe('umbrales del contrato', () => {
  const contractPath = [resolve(process.cwd(), '..', 'contracts', 'biometrics.json'), resolve(process.cwd(), 'contracts', 'biometrics.json')].find((candidate) => existsSync(candidate))

  it('POSE_THRESHOLDS es idéntico a contracts/biometrics.json (constants.poseThresholds)', () => {
    if (!contractPath) throw new Error('No se encontró contracts/biometrics.json')
    const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as { constants: { poseThresholds?: PoseThresholds } }
    expect(contract.constants.poseThresholds).toEqual(POSE_THRESHOLDS)
  })
})

describe('classifyPose', () => {
  it('cada franja', () => {
    expect(classifyPose(0, 0)).toBe('front')
    expect(classifyPose(0.12, 0.15)).toBe('front')
    expect(classifyPose(0.2, 0)).toBe('left')
    expect(classifyPose(0.6, 0.3)).toBe('left')
    expect(classifyPose(-0.4, 0.1)).toBe('right')
    expect(classifyPose(0, 0.22)).toBe('down')
    expect(classifyPose(0.15, 0.8)).toBe('down')
    expect(classifyPose(-0.15, -0.5)).toBe('up')
  })

  it('los huecos entre franjas son `other`', () => {
    expect(classifyPose(0.16, 0)).toBe('other')
    expect(classifyPose(0.61, 0)).toBe('other')
    expect(classifyPose(0.4, 0.31)).toBe('other')
    expect(classifyPose(0, 0.18)).toBe('other')
    expect(classifyPose(0, 0.81)).toBe('other')
    expect(classifyPose(0.2, 0.5)).toBe('other')
    expect(classifyPose(0.13, 0.1)).toBe('other')
  })

  it('el yaw positivo es izquierda y el pitch positivo es abajo', () => {
    expect(classifyPose(0.4, 0)).toBe('left')
    expect(classifyPose(-0.4, 0)).toBe('right')
    expect(classifyPose(0, 0.5)).toBe('down')
    expect(classifyPose(0, -0.5)).toBe('up')
  })

  it('una cabeza sintética de 25 grados cae en la franja lateral', () => {
    const pose = poseFromLandmarks(head(25))
    expect(classifyPose(pose.yaw, pose.pitch)).toBe('left')
  })
})

describe('extractPosePoints', () => {
  function mesh(overrides: Record<number, NormalizedPoint>): NormalizedPoint[] {
    const points: NormalizedPoint[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }))
    for (const [index, point] of Object.entries(overrides)) points[Number(index)] = point
    return points
  }
  const base = {
    468: { x: 0.4, y: 0.4 },
    473: { x: 0.6, y: 0.4 },
    4: { x: 0.5, y: 0.5 },
    61: { x: 0.43, y: 0.62 },
    291: { x: 0.57, y: 0.62 },
  }

  it('convierte a píxeles del video sin espejar', () => {
    const points = extractPosePoints(mesh(base), 1000, 500)
    expect(points).not.toBeNull()
    expect(points?.[0]).toEqual({ x: 400, y: 200 })
    expect(points?.[1]).toEqual({ x: 600, y: 200 })
    expect(points?.[2]).toEqual({ x: 500, y: 250 })
    expect(points?.[3].x).toBeCloseTo(430)
    expect(points?.[4].x).toBeCloseTo(570)
  })

  it('ordena ojos y comisuras por x aunque los índices vengan invertidos', () => {
    const swapped = { ...base, 468: base[473], 473: base[468], 61: base[291], 291: base[61] }
    const points = extractPosePoints(mesh(swapped), 1000, 500)
    expect(points?.[0].x).toBe(400)
    expect(points?.[1].x).toBe(600)
    expect(points?.[3].x).toBeCloseTo(430)
    expect(points?.[4].x).toBeCloseTo(570)
  })

  it('la nariz hacia la derecha de la imagen da yaw positivo (izquierda de la persona)', () => {
    const points = extractPosePoints(mesh({ ...base, 4: { x: 0.56, y: 0.5 } }), 1000, 500)
    const pose = poseFromLandmarks(points as FivePoints)
    expect(pose.yaw).toBeCloseTo(0.3, 5)
    expect(classifyPose(pose.yaw, pose.pitch)).toBe('left')
  })

  it('sin los 478 puntos o con tamaño inválido no hay puntos', () => {
    expect(extractPosePoints(mesh(base).slice(0, 400), 1000, 500)).toBeNull()
    expect(extractPosePoints(mesh(base), 0, 500)).toBeNull()
    expect(extractPosePoints(mesh({ ...base, 4: { x: Number.NaN, y: 0.5 } }), 1000, 500)).toBeNull()
  })
})

describe('poseGuidance', () => {
  const margin = AUTO_CAPTURE_MARGIN

  it('sin cara', () => {
    expect(poseGuidance('left', null, null)).toEqual({ status: 'no_face', progress: 0, direction: null })
    expect(poseGuidance('front', 0, Number.NaN).status).toBe('no_face')
  })

  it('el margen inicial es el 25 % de la franja', () => {
    expect(margin).toBe(0.25)
  })

  it('frente: zona estricta (|yaw| <= 0.08, |pitch| <= 0.10)', () => {
    expect(poseGuidance('front', 0.05, -0.08)).toEqual({ status: 'in_target', progress: 1, direction: null })
    expect(poseGuidance('front', 0.08, 0.1).status).toBe('in_target')
    const yawed = poseGuidance('front', 0.11, 0)
    expect(yawed.status).toBe('straighten')
    expect(yawed.direction).toBe('right')
    expect(poseGuidance('front', -0.11, 0).direction).toBe('left')
    expect(poseGuidance('front', 0, 0.14).direction).toBe('up')
    expect(poseGuidance('front', 0, -0.14).direction).toBe('down')
  })

  it('izquierda: falta girar, en zona y pasado', () => {
    // Franja 0.20..0.60; zona 0.30..0.50; centro 0.40.
    const far = poseGuidance('left', 0, 0)
    expect(far).toEqual({ status: 'turn_more', progress: 0, direction: 'left' })
    const half = poseGuidance('left', 0.2, 0)
    expect(half.status).toBe('turn_more')
    expect(half.progress).toBeCloseTo(0.5, 3)
    expect(poseGuidance('left', 0.3, 0).status).toBe('in_target')
    expect(poseGuidance('left', 0.5, 0).status).toBe('in_target')
    const past = poseGuidance('left', 0.55, 0)
    expect(past).toEqual({ status: 'turn_less', progress: 1, direction: 'right' })
  })

  it('derecha usa el yaw negativo; girar al lado contrario no avanza', () => {
    expect(poseGuidance('right', -0.4, 0).status).toBe('in_target')
    expect(poseGuidance('right', -0.15, 0)).toMatchObject({ status: 'turn_more', direction: 'right' })
    expect(poseGuidance('right', 0.3, 0)).toEqual({ status: 'turn_more', progress: 0, direction: 'right' })
    expect(poseGuidance('right', -0.55, 0)).toMatchObject({ status: 'turn_less', direction: 'left' })
  })

  it('abajo y arriba usan el pitch', () => {
    // Franja 0.22..0.80; zona 0.365..0.655; centro 0.51.
    expect(poseGuidance('down', 0, 0.5).status).toBe('in_target')
    expect(poseGuidance('down', 0, 0.1)).toMatchObject({ status: 'turn_more', direction: 'down' })
    expect(poseGuidance('down', 0, 0.7)).toMatchObject({ status: 'turn_less', direction: 'up' })
    expect(poseGuidance('up', 0, -0.5).status).toBe('in_target')
    expect(poseGuidance('up', 0, -0.1)).toMatchObject({ status: 'turn_more', direction: 'up' })
    expect(poseGuidance('up', 0, -0.7)).toMatchObject({ status: 'turn_less', direction: 'down' })
  })

  it('el otro eje fuera: endereza (lado con la cabeza inclinada, vertical con la cabeza girada)', () => {
    const tilted = poseGuidance('left', 0.4, 0.25)
    expect(tilted.status).toBe('straighten')
    expect(tilted.direction).toBe('up')
    expect(poseGuidance('left', 0.4, -0.25).direction).toBe('down')
    expect(poseGuidance('left', 0.4, 0.2).status).toBe('in_target')
    expect(poseGuidance('down', 0.13, 0.5)).toMatchObject({ status: 'straighten', direction: 'right' })
    expect(poseGuidance('down', -0.13, 0.5)).toMatchObject({ status: 'straighten', direction: 'left' })
  })

  it('el progreso crece hacia el centro de la franja', () => {
    const values = [0, 0.1, 0.2, 0.29].map((yaw) => poseGuidance('left', yaw, 0).progress)
    expect([...values].sort((a, b) => a - b)).toEqual(values)
    expect(values[3]).toBeGreaterThan(0.7)
  })

  it('todo lo que está en zona también lo clasifica el servidor como la pose pedida', () => {
    const cases: [Parameters<typeof poseGuidance>[0], number, number][] = [
      ['front', 0.08, 0.1],
      ['left', 0.3, 0.22],
      ['left', 0.5, -0.22],
      ['right', -0.3, 0],
      ['right', -0.5, 0.2],
      ['down', 0.11, 0.37],
      ['down', -0.11, 0.65],
      ['up', 0, -0.37],
      ['up', 0.1, -0.65],
    ]
    for (const [target, yaw, pitch] of cases) {
      expect(poseGuidance(target, yaw, pitch).status).toBe('in_target')
      expect(classifyPose(yaw, pitch)).toBe(target)
    }
  })

  it('un video espejado: la izquierda de la persona queda a la izquierda de la pantalla', () => {
    expect(screenDirection('left', true)).toBe('left')
    expect(screenDirection('right', true)).toBe('right')
    expect(screenDirection('left', false)).toBe('right')
    expect(screenDirection('up', false)).toBe('up')
    // Con el cuadro sin espejar, girar a la izquierda de la persona mueve la nariz a la derecha de la imagen (yaw > 0).
    const guidance = poseGuidance('left', 0.1, 0)
    expect(guidance.direction).toBe('left')
    expect(screenDirection(guidance.direction ?? 'up', true)).toBe('left')
  })
})

describe('createStabilityTracker', () => {
  const pose = 'front' as const

  it('dispara tras 600 ms continuos en la zona y solo una vez por entrada', () => {
    const tracker = createStabilityTracker()
    expect(tracker.update({ now: 0, pose, eligible: true })).toBe(false)
    expect(tracker.update({ now: AUTO_CAPTURE_HOLD_MS - 1, pose, eligible: true })).toBe(false)
    expect(tracker.update({ now: AUTO_CAPTURE_HOLD_MS, pose, eligible: true })).toBe(true)
    tracker.consume(pose)
    expect(tracker.update({ now: 2000, pose, eligible: true })).toBe(false)
    expect(tracker.update({ now: 5000, pose, eligible: true })).toBe(false)
    expect(tracker.count(pose)).toBe(1)
  })

  it('salir de la zona reinicia el tiempo', () => {
    const tracker = createStabilityTracker()
    tracker.update({ now: 0, pose, eligible: true })
    tracker.update({ now: 400, pose, eligible: true })
    tracker.update({ now: 450, pose, eligible: false })
    expect(tracker.update({ now: 500, pose, eligible: true })).toBe(false)
    expect(tracker.update({ now: 500 + AUTO_CAPTURE_HOLD_MS - 1, pose, eligible: true })).toBe(false)
    expect(tracker.update({ now: 500 + AUTO_CAPTURE_HOLD_MS, pose, eligible: true })).toBe(true)
  })

  it('se re-arma tras salir al menos 400 ms y volver', () => {
    const tracker = createStabilityTracker()
    tracker.update({ now: 0, pose, eligible: true })
    expect(tracker.update({ now: 700, pose, eligible: true })).toBe(true)
    tracker.consume(pose)
    // Sale menos de 400 ms: sigue sin armar.
    tracker.update({ now: 1000, pose, eligible: false })
    tracker.update({ now: 1000 + AUTO_CAPTURE_REARM_MS - 1, pose, eligible: false })
    tracker.update({ now: 1500, pose, eligible: true })
    expect(tracker.update({ now: 3000, pose, eligible: true })).toBe(false)
    // Sale 400 ms o más: vuelve a poder disparar tras otros 600 ms.
    tracker.update({ now: 3100, pose, eligible: false })
    tracker.update({ now: 3100 + AUTO_CAPTURE_REARM_MS, pose, eligible: false })
    expect(tracker.update({ now: 4000, pose, eligible: true })).toBe(false)
    expect(tracker.update({ now: 4000 + AUTO_CAPTURE_HOLD_MS, pose, eligible: true })).toBe(true)
  })

  it('tras un rechazo del servidor no vuelve a disparar sin salir de la zona', () => {
    const tracker = createStabilityTracker()
    tracker.update({ now: 0, pose, eligible: true })
    expect(tracker.update({ now: 600, pose, eligible: true })).toBe(true)
    tracker.consume(pose) // la toma se envió y el servidor la rechazó
    for (let now = 700; now < 10_000; now += 100) expect(tracker.update({ now, pose, eligible: true })).toBe(false)
  })

  it('tope de 3 tomas automáticas por pose; la otra pose tiene su propio tope', () => {
    const tracker = createStabilityTracker()
    let now = 0
    const shoot = (target: typeof pose | 'left'): boolean => {
      tracker.update({ now, pose: target, eligible: false })
      now += AUTO_CAPTURE_REARM_MS + 10
      tracker.update({ now, pose: target, eligible: false })
      tracker.update({ now, pose: target, eligible: true })
      now += AUTO_CAPTURE_HOLD_MS
      const ready = tracker.update({ now, pose: target, eligible: true })
      if (ready) tracker.consume(target)
      return ready
    }
    for (let i = 0; i < AUTO_CAPTURE_MAX_PER_POSE; i += 1) expect(shoot(pose)).toBe(true)
    expect(shoot(pose)).toBe(false)
    expect(tracker.count(pose)).toBe(AUTO_CAPTURE_MAX_PER_POSE)
    expect(shoot('left')).toBe(true)
  })

  it('cambiar de pose empieza una entrada nueva', () => {
    const tracker = createStabilityTracker()
    tracker.update({ now: 0, pose: 'front', eligible: true })
    expect(tracker.update({ now: 600, pose: 'front', eligible: true })).toBe(true)
    tracker.consume('front')
    expect(tracker.update({ now: 700, pose: 'left', eligible: true })).toBe(false)
    expect(tracker.update({ now: 1300, pose: 'left', eligible: true })).toBe(true)
  })

  it('reset olvida el armado y el tiempo en zona, pero conserva los topes por pose', () => {
    const tracker = createStabilityTracker({ maxPerPose: 1 })
    tracker.update({ now: 0, pose, eligible: true })
    expect(tracker.update({ now: 600, pose, eligible: true })).toBe(true)
    tracker.consume(pose)
    tracker.reset()
    expect(tracker.count(pose)).toBe(1)
    // Armado de nuevo, pero el tope de la pose sigue lleno: no dispara.
    tracker.update({ now: 1000, pose, eligible: true })
    expect(tracker.update({ now: 1600, pose, eligible: true })).toBe(false)
    // Otra pose tiene su propio tope.
    tracker.update({ now: 2000, pose: 'left', eligible: true })
    expect(tracker.update({ now: 2600, pose: 'left', eligible: true })).toBe(true)
  })

  it('reset sí vuelve a armar la entrada (tras disparar, sin salir de la zona)', () => {
    const tracker = createStabilityTracker()
    tracker.update({ now: 0, pose, eligible: true })
    expect(tracker.update({ now: 600, pose, eligible: true })).toBe(true)
    tracker.consume(pose)
    expect(tracker.update({ now: 700, pose, eligible: true })).toBe(false)
    tracker.reset()
    tracker.update({ now: 1000, pose, eligible: true })
    expect(tracker.update({ now: 1600, pose, eligible: true })).toBe(true)
  })
})

interface VectorCase {
  name: string
  points: [number, number][]
  yaw: number
  pitch: number
  scalePx: number
  class: string
}

describe('vectores numéricos compartidos con el worker (contracts/face-pose-vectors.json)', () => {
  const vectorsPath = [resolve(process.cwd(), '..', 'contracts', 'face-pose-vectors.json'), resolve(process.cwd(), 'contracts', 'face-pose-vectors.json')].find((candidate) => existsSync(candidate))
  if (!vectorsPath) throw new Error('No se encontró contracts/face-pose-vectors.json')
  const vectors = JSON.parse(readFileSync(vectorsPath, 'utf8')) as { tolerance: number; cases: VectorCase[] }

  it('hay casos de todas las clases', () => {
    expect(vectors.tolerance).toBe(1e-9)
    expect(vectors.cases.length).toBeGreaterThanOrEqual(40)
    expect(new Set(vectors.cases.map((entry) => entry.class))).toEqual(new Set(['front', 'left', 'right', 'down', 'up', 'other']))
  })

  it.each(vectors.cases.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
    const points = entry.points.map(([x, y]) => ({ x, y })) as unknown as FivePoints
    const measured = poseFromLandmarks(points)
    expect(Math.abs(measured.yaw - entry.yaw)).toBeLessThanOrEqual(vectors.tolerance)
    expect(Math.abs(measured.pitch - entry.pitch)).toBeLessThanOrEqual(vectors.tolerance)
    expect(Math.abs(faceScalePx(points) - entry.scalePx)).toBeLessThanOrEqual(vectors.tolerance)
    expect(classifyPose(measured.yaw, measured.pitch)).toBe(entry.class)
  })
})
