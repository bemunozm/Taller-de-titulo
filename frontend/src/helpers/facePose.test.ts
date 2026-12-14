// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  AUTO_CAPTURE_EXIT_WIDEN,
  AUTO_CAPTURE_GRACE_MS,
  AUTO_CAPTURE_HOLD_MS,
  AUTO_CAPTURE_MAX_PER_POSE,
  AUTO_CAPTURE_REARM_MS,
  CAPTURE_ZONES,
  CLIENT_YAW_GAIN,
  POSE_RAW_CAP,
  POSE_SMOOTHING_ALPHA,
  POSE_THRESHOLDS,
  SERVER_ZONES,
  STILLNESS_MAX_DELTA,
  STILLNESS_WINDOW_FRAMES,
  classifyPose,
  createPoseSmoother,
  createStabilityTracker,
  createStillnessTracker,
  createZoneHysteresis,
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
  it('POSE_THRESHOLDS son los acordados', () => {
    expect(POSE_THRESHOLDS).toEqual({ sideMinYaw: 0.2, sideMaxYaw: 0.85, sideMaxPitch: 0.6, upMaxPitch: -0.25, downMinPitch: 0.45, verticalMaxPitch: 1.5, pitchReferenceRatio: 0.98 })
  })

  const contractPath = [resolve(process.cwd(), '..', 'contracts', 'biometrics.json'), resolve(process.cwd(), 'contracts', 'biometrics.json')].find((candidate) => existsSync(candidate))

  it('POSE_THRESHOLDS es idéntico a contracts/biometrics.json (constants.poseThresholds)', () => {
    if (!contractPath) throw new Error('No se encontró contracts/biometrics.json')
    const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as { constants: { poseThresholds?: PoseThresholds } }
    expect(contract.constants.poseThresholds).toEqual(POSE_THRESHOLDS)
  })
})

describe('classifyPose (regla nueva del servidor, sin huecos)', () => {
  it('cada franja', () => {
    expect(classifyPose(0, 0)).toBe('front')
    expect(classifyPose(0.19, 0.44)).toBe('front')
    expect(classifyPose(-0.19, -0.24)).toBe('front')
    expect(classifyPose(0.2, 0)).toBe('left')
    expect(classifyPose(0.85, 0.6)).toBe('left')
    expect(classifyPose(-0.4, 0.1)).toBe('right')
    expect(classifyPose(-0.85, -0.6)).toBe('right')
    expect(classifyPose(0, 0.45)).toBe('down')
    expect(classifyPose(0.19, 1.5)).toBe('down')
    expect(classifyPose(-0.15, -0.25)).toBe('up')
    expect(classifyPose(0, -1.5)).toBe('up')
  })

  it('bordes: justo fuera es `other`', () => {
    expect(classifyPose(0.851, 0)).toBe('other')
    expect(classifyPose(-0.851, 0)).toBe('other')
    expect(classifyPose(0.5, 0.601)).toBe('other')
    expect(classifyPose(0.5, -0.601)).toBe('other')
    expect(classifyPose(0, 1.501)).toBe('other')
    expect(classifyPose(0, -1.501)).toBe('other')
    expect(classifyPose(0.19, 1.6)).toBe('other')
  })

  it('con yaw lateral, mirar arriba o abajo NO es `down`/`up` sino `other` si pasa el tope', () => {
    expect(classifyPose(0.3, 0.7)).toBe('other')
    expect(classifyPose(0.3, -0.7)).toBe('other')
  })

  it('valores en el tope (±99) o no finitos son `other`', () => {
    expect(classifyPose(POSE_RAW_CAP, 0)).toBe('other')
    expect(classifyPose(0, POSE_RAW_CAP)).toBe('other')
    expect(classifyPose(0, -POSE_RAW_CAP)).toBe('other')
    expect(classifyPose(Number.NaN, 0)).toBe('other')
    expect(classifyPose(0, Number.POSITIVE_INFINITY)).toBe('other')
  })

  it('el yaw positivo es izquierda y el pitch positivo es abajo', () => {
    expect(classifyPose(0.4, 0)).toBe('left')
    expect(classifyPose(-0.4, 0)).toBe('right')
    expect(classifyPose(0, 0.5)).toBe('down')
    expect(classifyPose(0, -0.5)).toBe('up')
  })

  it('no hay huecos: solo es `other` lo que está fuera de todos los rangos', () => {
    for (let yaw = -1.2; yaw < 1.2; yaw += 0.01) {
      for (let pitch = -2; pitch < 2; pitch += 0.01) {
        const a = Math.abs(yaw)
        const p = Math.abs(pitch)
        const outside = (a >= 0.2 && (a > 0.85 || p > 0.6)) || (a < 0.2 && p > 1.5)
        expect(classifyPose(yaw, pitch) === 'other').toBe(outside)
      }
    }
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

describe('poseGuidance (zonas de captura)', () => {
  it('sin cara', () => {
    expect(poseGuidance('left', null, null)).toEqual({ status: 'no_face', progress: 0, direction: null })
    expect(poseGuidance('front', 0, Number.NaN).status).toBe('no_face')
  })

  it('las zonas de captura son las acordadas', () => {
    expect(CAPTURE_ZONES).toEqual({
      front: { yaw: { min: -0.1, max: 0.1 }, pitch: { min: -0.1, max: 0.3 } },
      left: { yaw: { min: 0.45, max: 0.85 }, pitch: { min: -0.4, max: 0.4 } },
      right: { yaw: { min: -0.85, max: -0.45 }, pitch: { min: -0.4, max: 0.4 } },
      down: { yaw: { min: -0.12, max: 0.12 }, pitch: { min: 0.6, max: 1.2 } },
      up: { yaw: { min: -0.12, max: 0.12 }, pitch: { min: -1.2, max: -0.4 } },
    })
  })

  it('frente: |yaw| <= 0.10 y -0.10 <= pitch <= 0.30', () => {
    expect(poseGuidance('front', 0.05, -0.08)).toEqual({ status: 'in_target', progress: 1, direction: null })
    expect(poseGuidance('front', 0.1, 0.3).status).toBe('in_target')
    expect(poseGuidance('front', -0.1, -0.1).status).toBe('in_target')
    const yawed = poseGuidance('front', 0.11, 0)
    expect(yawed.status).toBe('straighten')
    expect(yawed.direction).toBe('right')
    expect(poseGuidance('front', -0.11, 0).direction).toBe('left')
    expect(poseGuidance('front', 0, 0.35)).toMatchObject({ status: 'straighten', direction: 'up' })
    expect(poseGuidance('front', 0, -0.15)).toMatchObject({ status: 'straighten', direction: 'down' })
  })

  it('izquierda: falta girar, en zona y pasado (zona 0.45..0.85, centro 0.65)', () => {
    expect(poseGuidance('left', 0, 0)).toEqual({ status: 'turn_more', progress: 0, direction: 'left' })
    const half = poseGuidance('left', 0.325, 0)
    expect(half.status).toBe('turn_more')
    expect(half.progress).toBeCloseTo(0.5, 3)
    expect(poseGuidance('left', 0.45, 0).status).toBe('in_target')
    expect(poseGuidance('left', 0.85, 0).status).toBe('in_target')
    expect(poseGuidance('left', 0.9, 0)).toEqual({ status: 'turn_less', progress: 1, direction: 'right' })
  })

  it('derecha usa el yaw negativo; girar al lado contrario no avanza', () => {
    expect(poseGuidance('right', -0.65, 0).status).toBe('in_target')
    expect(poseGuidance('right', -0.2, 0)).toMatchObject({ status: 'turn_more', direction: 'right' })
    expect(poseGuidance('right', 0.4, 0)).toEqual({ status: 'turn_more', progress: 0, direction: 'right' })
    expect(poseGuidance('right', -0.9, 0)).toMatchObject({ status: 'turn_less', direction: 'left' })
  })

  it('abajo y arriba usan el pitch (zonas 0.60..1.20 y -1.20..-0.40)', () => {
    expect(poseGuidance('down', 0, 0.9).status).toBe('in_target')
    expect(poseGuidance('down', 0, 0.3)).toMatchObject({ status: 'turn_more', direction: 'down' })
    expect(poseGuidance('down', 0, 0.3).progress).toBeCloseTo(0.333, 3)
    expect(poseGuidance('down', 0, 1.3)).toMatchObject({ status: 'turn_less', direction: 'up' })
    expect(poseGuidance('up', 0, -0.8).status).toBe('in_target')
    expect(poseGuidance('up', 0, -0.2)).toMatchObject({ status: 'turn_more', direction: 'up' })
    expect(poseGuidance('up', 0, -1.3)).toMatchObject({ status: 'turn_less', direction: 'down' })
  })

  it('el otro eje fuera: endereza (lado con la cabeza inclinada, vertical con la cabeza girada)', () => {
    expect(poseGuidance('left', 0.65, 0.45)).toMatchObject({ status: 'straighten', direction: 'up' })
    expect(poseGuidance('left', 0.65, -0.45)).toMatchObject({ status: 'straighten', direction: 'down' })
    expect(poseGuidance('left', 0.65, 0.4).status).toBe('in_target')
    expect(poseGuidance('down', 0.13, 0.9)).toMatchObject({ status: 'straighten', direction: 'right' })
    expect(poseGuidance('down', -0.13, 0.9)).toMatchObject({ status: 'straighten', direction: 'left' })
    expect(poseGuidance('down', 0.12, 0.6).status).toBe('in_target')
  })

  it('el progreso crece hacia el CENTRO de la zona', () => {
    const values = [0, 0.15, 0.3, 0.44].map((yaw) => poseGuidance('left', yaw, 0).progress)
    expect([...values].sort((a, b) => a - b)).toEqual(values)
    expect(values[3]).toBeGreaterThan(0.55)
    expect(poseGuidance('left', 0.65, 0).progress).toBe(1)
  })

  it('con `widen` la zona crece por cada lado en ambos ejes', () => {
    expect(poseGuidance('left', 0.4, 0, CAPTURE_ZONES, 0).status).toBe('turn_more')
    expect(poseGuidance('left', 0.4, 0, CAPTURE_ZONES, AUTO_CAPTURE_EXIT_WIDEN).status).toBe('in_target')
    expect(poseGuidance('left', 0.38, 0, CAPTURE_ZONES, AUTO_CAPTURE_EXIT_WIDEN).status).toBe('turn_more')
    expect(poseGuidance('left', 0.65, 0.45, CAPTURE_ZONES, AUTO_CAPTURE_EXIT_WIDEN).status).toBe('in_target')
    expect(poseGuidance('front', 0.15, 0.35, CAPTURE_ZONES, AUTO_CAPTURE_EXIT_WIDEN).status).toBe('in_target')
    expect(poseGuidance('front', 0.17, 0, CAPTURE_ZONES, AUTO_CAPTURE_EXIT_WIDEN).status).toBe('straighten')
    expect(poseGuidance('front', 0, 0.37, CAPTURE_ZONES, AUTO_CAPTURE_EXIT_WIDEN).status).toBe('straighten')
  })

  it('la ganancia de yaw del teléfono medida en producción es 1.6', () => {
    expect(CLIENT_YAW_GAIN).toBe(1.6)
  })

  it('la zona de captura, con el yaw del teléfono dividido por CLIENT_YAW_GAIN, queda dentro de lo que acepta el servidor', () => {
    for (const target of ['front', 'left', 'right', 'down', 'up'] as const) {
      const zone = CAPTURE_ZONES[target]
      const points = [
        [zone.yaw.min, zone.pitch.min],
        [zone.yaw.min, zone.pitch.max],
        [zone.yaw.max, zone.pitch.min],
        [zone.yaw.max, zone.pitch.max],
        [(zone.yaw.min + zone.yaw.max) / 2, (zone.pitch.min + zone.pitch.max) / 2],
      ] as const
      for (const [phoneYaw, pitch] of points) {
        expect(poseGuidance(target, phoneYaw, pitch).status).toBe('in_target')
        const serverYaw = phoneYaw / CLIENT_YAW_GAIN
        expect(classifyPose(serverYaw, pitch)).toBe(target)
        expect(poseGuidance(target, serverYaw, pitch, SERVER_ZONES).status).toBe('in_target')
      }
    }
  })

  it('los dos casos aceptados en producción caen en la zona lateral del teléfono', () => {
    expect(poseGuidance('left', 0.517, 0).status).toBe('in_target')
    expect(poseGuidance('right', -0.694, 0).status).toBe('in_target')
  })

  it('SERVER_ZONES describe la misma regla que classifyPose', () => {
    const targets = ['front', 'left', 'right', 'down', 'up'] as const
    for (let yaw = -1.1; yaw < 1.1; yaw += 0.05) {
      for (let pitch = -1.8; pitch < 1.8; pitch += 0.05) {
        const server = classifyPose(yaw + 0.005, pitch + 0.005)
        for (const target of targets) {
          expect(poseGuidance(target, yaw + 0.005, pitch + 0.005, SERVER_ZONES).status === 'in_target').toBe(server === target)
        }
      }
    }
  })

  it('un video espejado: la izquierda de la persona queda a la izquierda de la pantalla', () => {
    expect(screenDirection('left', true)).toBe('left')
    expect(screenDirection('right', true)).toBe('right')
    expect(screenDirection('left', false)).toBe('right')
    expect(screenDirection('up', false)).toBe('up')
    const guidance = poseGuidance('left', 0.1, 0)
    expect(guidance.direction).toBe('left')
    expect(screenDirection(guidance.direction ?? 'up', true)).toBe('left')
  })
})

describe('createPoseSmoother (media móvil exponencial)', () => {
  it('el primer cuadro pasa tal cual y los siguientes pesan alpha 0.35', () => {
    expect(POSE_SMOOTHING_ALPHA).toBe(0.35)
    const smoother = createPoseSmoother()
    expect(smoother.current()).toBeNull()
    expect(smoother.push({ yaw: 0, pitch: 0 })).toEqual({ yaw: 0, pitch: 0 })
    const second = smoother.push({ yaw: 1, pitch: -1 })
    expect(second.yaw).toBeCloseTo(0.35, 9)
    expect(second.pitch).toBeCloseTo(-0.35, 9)
    const third = smoother.push({ yaw: 1, pitch: -1 })
    expect(third.yaw).toBeCloseTo(0.35 + 0.35 * 0.65, 9)
    expect(smoother.current()).toEqual(third)
  })

  it('converge al valor sostenido y atenúa el temblor', () => {
    const smoother = createPoseSmoother()
    let last = smoother.push({ yaw: 0.3, pitch: 0 })
    for (let i = 0; i < 40; i += 1) last = smoother.push({ yaw: 0.3 + (i % 2 === 0 ? 0.04 : -0.04), pitch: 0 })
    expect(Math.abs(last.yaw - 0.3)).toBeLessThan(0.03)
  })

  it('reinicia al perder la cara: el siguiente cuadro empieza de cero', () => {
    const smoother = createPoseSmoother()
    smoother.push({ yaw: 0.5, pitch: 0.5 })
    smoother.reset()
    expect(smoother.current()).toBeNull()
    expect(smoother.push({ yaw: -0.2, pitch: 0.1 })).toEqual({ yaw: -0.2, pitch: 0.1 })
  })

  it('un cuadro con geometría rota (±99) no se promedia: reinicia y sale tal cual', () => {
    const smoother = createPoseSmoother()
    smoother.push({ yaw: 0.1, pitch: 0.1 })
    expect(smoother.push({ yaw: 0.1, pitch: POSE_RAW_CAP })).toEqual({ yaw: 0.1, pitch: POSE_RAW_CAP })
    expect(smoother.current()).toBeNull()
  })
})

describe('createStillnessTracker (quietud de la cabeza en el instante del disparo)', () => {
  it('las constantes acordadas: 4 cuadros y 0.05 por eje', () => {
    expect(STILLNESS_WINDOW_FRAMES).toBe(4)
    expect(STILLNESS_MAX_DELTA).toBe(0.05)
  })

  it('no está quieta hasta tener una ventana completa de 4 cuadros', () => {
    const still = createStillnessTracker()
    expect(still.isStill()).toBe(false)
    expect(still.delta()).toBeNull()
    for (let i = 0; i < STILLNESS_WINDOW_FRAMES - 1; i += 1) {
      still.push({ yaw: 0.2, pitch: 0 })
      expect(still.isStill()).toBe(false)
    }
    still.push({ yaw: 0.2, pitch: 0 })
    expect(still.isStill()).toBe(true)
  })

  it('mide la variación (máx - mín) de yaw y de pitch por separado; 0.05 justos todavía es quieto', () => {
    const still = createStillnessTracker()
    for (const yaw of [0.3, 0.33, 0.35, 0.31]) still.push({ yaw, pitch: 0.1 })
    expect(still.delta()?.yaw).toBeCloseTo(0.05, 9)
    expect(still.delta()?.pitch).toBeCloseTo(0, 9)
    expect(still.isStill()).toBe(true)

    const yawMoving = createStillnessTracker()
    for (const yaw of [0.3, 0.33, 0.36, 0.31]) yawMoving.push({ yaw, pitch: 0.1 })
    expect(yawMoving.isStill()).toBe(false)

    const pitchMoving = createStillnessTracker()
    for (const pitch of [0.1, 0.13, 0.16, 0.12]) pitchMoving.push({ yaw: 0.3, pitch })
    expect(pitchMoving.isStill()).toBe(false)
  })

  it('solo cuentan los últimos 4 cuadros: un movimiento viejo sale de la ventana', () => {
    const still = createStillnessTracker()
    still.push({ yaw: 0.9, pitch: 0 })
    for (let i = 0; i < STILLNESS_WINDOW_FRAMES - 1; i += 1) {
      still.push({ yaw: 0.3, pitch: 0 })
      expect(still.isStill()).toBe(false)
    }
    still.push({ yaw: 0.3, pitch: 0 })
    expect(still.isStill()).toBe(true)
  })

  it('last() entrega el último cuadro CRUDO y reset() lo borra', () => {
    const still = createStillnessTracker()
    expect(still.last()).toBeNull()
    still.push({ yaw: 0.1, pitch: 0.2 })
    still.push({ yaw: 0.517, pitch: -0.3 })
    expect(still.last()).toEqual({ yaw: 0.517, pitch: -0.3 })
    still.reset()
    expect(still.last()).toBeNull()
    expect(still.isStill()).toBe(false)
  })

  it('un cuadro con geometría rota (±99) rompe la quietud', () => {
    const still = createStillnessTracker()
    for (let i = 0; i < 3; i += 1) still.push({ yaw: 0.1, pitch: 0 })
    still.push({ yaw: 0.1, pitch: POSE_RAW_CAP })
    expect(still.isStill()).toBe(false)
  })

  describe('junto con el tracker de estabilidad (como en la guía)', () => {
    const target = 'front' as const
    /** Un cuadro cada 100 ms; devuelve si el disparo está listo (zona 500 ms Y quietud). */
    function run(frames: ReadonlyArray<{ yaw: number; eligible?: boolean }>) {
      const tracker = createStabilityTracker()
      const still = createStillnessTracker()
      const ready: boolean[] = []
      frames.forEach(({ yaw, eligible = true }, index) => {
        if (eligible) still.push({ yaw, pitch: 0 })
        else still.reset()
        ready.push(tracker.update({ now: index * 100, pose: target, eligible }) && still.isStill())
      })
      return { ready, tracker }
    }

    it('en la zona pero moviéndose no dispara, aunque pasen más de 500 ms', () => {
      const wobble = Array.from({ length: 12 }, (_, i) => ({ yaw: [0, 0.04, 0.08, 0.04][i % 4] as number }))
      const { ready, tracker } = run(wobble)
      expect(ready.some(Boolean)).toBe(false)
      expect(tracker.heldMs()).toBe(1100)
    })

    it('al detenerse dispara sin reiniciar los 500 ms (solo espera los 4 cuadros quietos)', () => {
      const frames = [...Array.from({ length: 8 }, (_, i) => ({ yaw: i % 2 === 0 ? 0 : 0.08 })), ...Array.from({ length: 4 }, () => ({ yaw: 0.02 }))]
      const { ready } = run(frames)
      // Cuadros 8..11 son los quietos: dispara en el cuarto (índice 11), no 500 ms después de detenerse.
      expect(ready.slice(0, 11).some(Boolean)).toBe(false)
      expect(ready[11]).toBe(true)
    })

    it('si ya estaba quieta, dispara a los 500 ms exactos', () => {
      const { ready } = run(Array.from({ length: 6 }, () => ({ yaw: 0.02 })))
      expect(ready.indexOf(true)).toBe(5)
    })

    it('salir de la zona <= 250 ms sigue aplicando la gracia: la cuenta se pausa, no se reinicia', () => {
      const frames = [
        ...Array.from({ length: 4 }, () => ({ yaw: 0.02 })),
        { yaw: 0.02, eligible: false },
        { yaw: 0.02, eligible: false },
        ...Array.from({ length: 5 }, () => ({ yaw: 0.02 })),
      ]
      const { ready, tracker } = run(frames)
      // 300 ms antes de salir + 100 ms al volver (el cuadro de regreso no suma hasta el siguiente): dispara cuando suma 500 y hay 4 cuadros quietos.
      expect(tracker.heldMs()).toBeGreaterThanOrEqual(AUTO_CAPTURE_HOLD_MS)
      expect(ready[ready.length - 1]).toBe(true)
      expect(ready.slice(0, 8).some(Boolean)).toBe(false)
    })

    it('salir de la zona más de 250 ms reinicia la cuenta aunque esté quieta', () => {
      const frames = [
        ...Array.from({ length: 5 }, () => ({ yaw: 0.02 })),
        ...Array.from({ length: 4 }, () => ({ yaw: 0.02, eligible: false })),
        ...Array.from({ length: 5 }, () => ({ yaw: 0.02 })),
      ]
      const { ready } = run(frames)
      expect(ready.slice(5).some(Boolean)).toBe(false)
    })
  })
})

describe('createZoneHysteresis (entrar con la zona, salir con la ampliada)', () => {
  it('entra en 0.45 y sigue dentro hasta pasar 0.45 - 0.06', () => {
    const zone = createZoneHysteresis()
    expect(zone.evaluate('left', 0.43, 0).status).toBe('turn_more')
    expect(zone.evaluate('left', 0.46, 0).status).toBe('in_target')
    expect(zone.evaluate('left', 0.4, 0).status).toBe('in_target')
    // Fuera de la ampliada: se explica con la zona normal.
    expect(zone.evaluate('left', 0.38, 0)).toMatchObject({ status: 'turn_more', direction: 'left' })
    // Ya fuera: para volver hay que entrar de nuevo con la zona normal.
    expect(zone.evaluate('left', 0.42, 0).status).toBe('turn_more')
    expect(zone.evaluate('left', 0.45, 0).status).toBe('in_target')
  })

  it('con ruido de ±0.04 alrededor del borde no parpadea (sin histéresis sí)', () => {
    const noisy = (index: number) => 0.45 + (index % 2 === 0 ? 0.04 : -0.04)
    const zone = createZoneHysteresis()
    expect(zone.evaluate('left', 0.46, 0).status).toBe('in_target')
    const statuses = Array.from({ length: 20 }, (_, i) => zone.evaluate('left', noisy(i), 0).status)
    expect(new Set(statuses)).toEqual(new Set(['in_target']))
    const plain = Array.from({ length: 20 }, (_, i) => poseGuidance('left', noisy(i), 0).status)
    expect(new Set(plain).size).toBeGreaterThan(1)
  })

  it('también ampliada en el otro eje y en frente', () => {
    const zone = createZoneHysteresis()
    expect(zone.evaluate('left', 0.65, 0.39).status).toBe('in_target')
    expect(zone.evaluate('left', 0.65, 0.45).status).toBe('in_target')
    expect(zone.evaluate('left', 0.65, 0.47).status).toBe('straighten')
    const front = createZoneHysteresis()
    expect(front.evaluate('front', 0.15, 0).status).toBe('straighten')
    expect(front.evaluate('front', 0.09, 0).status).toBe('in_target')
    expect(front.evaluate('front', 0.15, 0).status).toBe('in_target')
    expect(front.evaluate('front', 0.17, 0).status).toBe('straighten')
  })

  it('cambiar de pose o perder la cara empieza fuera', () => {
    const zone = createZoneHysteresis()
    zone.evaluate('left', 0.6, 0)
    expect(zone.evaluate('right', -0.25, 0).status).toBe('turn_more')
    zone.evaluate('right', -0.6, 0)
    expect(zone.evaluate('right', null, null).status).toBe('no_face')
    expect(zone.evaluate('right', -0.25, 0).status).toBe('turn_more')
    zone.evaluate('right', -0.6, 0)
    zone.reset()
    expect(zone.evaluate('right', -0.25, 0).status).toBe('turn_more')
  })
})

describe('createStabilityTracker', () => {
  const pose = 'front' as const

  it('los tiempos acordados: 500 ms de zona, 250 ms de tolerancia, 400 ms para re-armar', () => {
    expect(AUTO_CAPTURE_HOLD_MS).toBe(500)
    expect(AUTO_CAPTURE_GRACE_MS).toBe(250)
    expect(AUTO_CAPTURE_REARM_MS).toBe(400)
  })

  it('dispara tras 500 ms en la zona y solo una vez por entrada', () => {
    const tracker = createStabilityTracker()
    expect(tracker.update({ now: 0, pose, eligible: true })).toBe(false)
    expect(tracker.update({ now: AUTO_CAPTURE_HOLD_MS - 1, pose, eligible: true })).toBe(false)
    expect(tracker.update({ now: AUTO_CAPTURE_HOLD_MS, pose, eligible: true })).toBe(true)
    tracker.consume(pose)
    expect(tracker.update({ now: 2000, pose, eligible: true })).toBe(false)
    expect(tracker.update({ now: 5000, pose, eligible: true })).toBe(false)
    expect(tracker.count(pose)).toBe(1)
  })

  it('una salida breve (hasta 250 ms) pausa la cuenta, no la reinicia', () => {
    const tracker = createStabilityTracker()
    tracker.update({ now: 0, pose, eligible: true })
    tracker.update({ now: 300, pose, eligible: true })
    expect(tracker.heldMs()).toBe(300)
    tracker.update({ now: 350, pose, eligible: false })
    // Vuelve a los 250 ms justos: la cuenta sigue en 300 y se reanuda desde aquí.
    expect(tracker.update({ now: 600, pose, eligible: true })).toBe(false)
    expect(tracker.heldMs()).toBe(300)
    expect(tracker.update({ now: 799, pose, eligible: true })).toBe(false)
    expect(tracker.update({ now: 800, pose, eligible: true })).toBe(true)
  })

  it('varias salidas breves seguidas siguen sin reiniciar', () => {
    const tracker = createStabilityTracker()
    let now = 0
    tracker.update({ now, pose, eligible: true })
    for (let i = 0; i < 4; i += 1) {
      now += 100
      tracker.update({ now, pose, eligible: true })
      now += 100
      tracker.update({ now, pose, eligible: false })
      now += 100
      tracker.update({ now, pose, eligible: true })
    }
    expect(tracker.heldMs()).toBe(400)
    now += 100
    expect(tracker.update({ now, pose, eligible: true })).toBe(true)
  })

  it('una salida de más de 250 ms reinicia la cuenta', () => {
    const tracker = createStabilityTracker()
    tracker.update({ now: 0, pose, eligible: true })
    tracker.update({ now: 400, pose, eligible: true })
    tracker.update({ now: 450, pose, eligible: false })
    expect(tracker.update({ now: 701, pose, eligible: true })).toBe(false)
    expect(tracker.heldMs()).toBe(0)
    expect(tracker.update({ now: 701 + AUTO_CAPTURE_HOLD_MS - 1, pose, eligible: true })).toBe(false)
    expect(tracker.update({ now: 701 + AUTO_CAPTURE_HOLD_MS, pose, eligible: true })).toBe(true)
  })

  it('una salida larga con varios cuadros fuera también reinicia aunque no haya vuelto todavía', () => {
    const tracker = createStabilityTracker()
    tracker.update({ now: 0, pose, eligible: true })
    tracker.update({ now: 400, pose, eligible: true })
    tracker.update({ now: 450, pose, eligible: false })
    tracker.update({ now: 700, pose, eligible: false })
    expect(tracker.heldMs()).toBe(400)
    tracker.update({ now: 701, pose, eligible: false })
    expect(tracker.heldMs()).toBe(0)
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
    // Sale 400 ms o más: vuelve a poder disparar tras otros 500 ms.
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
    expect(tracker.heldMs()).toBe(0)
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
