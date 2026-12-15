import { describe, expect, it } from 'vitest'
import { parseAttemptPassage, type AttemptPassage } from '@/types/passage'
import { getDirectionSourceLabel, getPassageDirectionLabel, sortedSightings } from './passage'

const RAW_PASSAGE = {
  id: 'pas-1',
  direction: 'exit',
  directionSource: 'line',
  firstSeenAt: '2026-10-21T12:00:00.000Z',
  lastSeenAt: '2026-10-21T12:00:08.000Z',
  sightingCount: 2,
  sightings: [
    {
      detectionId: 'det-2',
      cameraId: 'cam-b',
      at: '2026-10-21T12:00:08.000Z',
      direction: 'unknown',
      directionSource: 'none',
      hasCrop: true,
      hasFrame: false,
    },
    {
      detectionId: 'det-1',
      cameraId: 'cam-a',
      at: '2026-10-21T12:00:00.000Z',
      direction: 'exit',
      directionSource: 'line',
      hasCrop: false,
      hasFrame: true,
    },
  ],
}

describe('parseAttemptPassage', () => {
  it.each([undefined, null, 'x', 42, {}, { id: 'p' }])('devuelve null con %o (datos antiguos o malformados)', (raw) => {
    expect(parseAttemptPassage(raw)).toBeNull()
  })

  it('parsea una pasada completa', () => {
    const passage = parseAttemptPassage(RAW_PASSAGE)

    expect(passage?.direction).toBe('exit')
    expect(passage?.directionSource).toBe('line')
    expect(passage?.sightings).toHaveLength(2)
  })

  it('un valor desconocido de dirección o fuente cae en unknown / none en vez de romper', () => {
    const passage = parseAttemptPassage({ ...RAW_PASSAGE, direction: 'sideways', directionSource: 'telepathy' })

    expect(passage?.direction).toBe('unknown')
    expect(passage?.directionSource).toBe('none')
  })

  it('descarta solo el avistamiento roto, no la pasada', () => {
    const passage = parseAttemptPassage({ ...RAW_PASSAGE, sightings: [RAW_PASSAGE.sightings[0], { foo: 1 }, 7] })

    expect(passage?.sightings).toHaveLength(1)
    expect(passage?.sightings[0]?.detectionId).toBe('det-2')
  })

  it('sightings ausente queda como lista vacía', () => {
    const { sightings: _omit, ...withoutSightings } = RAW_PASSAGE
    void _omit

    expect(parseAttemptPassage(withoutSightings)?.sightings).toEqual([])
  })
})

describe('etiquetas', () => {
  it('traduce la fuente a lenguaje humano', () => {
    expect(getDirectionSourceLabel('line')).toBe('cruce de línea')
    expect(getDirectionSourceLabel('camera')).toBe('cámara de entrada/salida')
    expect(getDirectionSourceLabel('motion')).toBe('movimiento')
    expect(getDirectionSourceLabel('width')).toBe('tamaño de la patente')
    expect(getDirectionSourceLabel('none')).toBe('sin determinar')
  })

  it('traduce la dirección', () => {
    expect(getPassageDirectionLabel('entry')).toBe('Entrada')
    expect(getPassageDirectionLabel('exit')).toBe('Salida')
    expect(getPassageDirectionLabel('unknown')).toBe('Sin determinar')
  })
})

describe('avistamientos', () => {
  const passage = parseAttemptPassage(RAW_PASSAGE) as AttemptPassage

  it('los ordena por hora sin mutar la pasada', () => {
    expect(sortedSightings(passage).map((s) => s.detectionId)).toEqual(['det-1', 'det-2'])
    expect(passage.sightings.map((s) => s.detectionId)).toEqual(['det-2', 'det-1'])
  })

  it('un avistamiento de un backend sin flags (ni campos antiguos) no tiene imágenes', () => {
    const legacy = parseAttemptPassage({
      ...RAW_PASSAGE,
      sightings: [{ ...RAW_PASSAGE.sightings[0], hasCrop: undefined, hasFrame: undefined, full_frame_path: 'https://x/y.jpg' }],
    })
    const sighting = legacy?.sightings[0]

    expect(sighting).toMatchObject({ hasCrop: false, hasFrame: false })
    expect(sighting).not.toHaveProperty('full_frame_path')
  })

  it('conserva el motivo por el que una cámara de acceso no decidió la lectura; sin él queda vacío', () => {
    const passage = parseAttemptPassage({
      ...RAW_PASSAGE,
      sightings: [
        { ...RAW_PASSAGE.sightings[0], accessSkippedReason: 'Cámara de salida: el vehículo venía entrando' },
        RAW_PASSAGE.sightings[1],
      ],
    })

    expect(passage?.sightings[0].accessSkippedReason).toBe('Cámara de salida: el vehículo venía entrando')
    expect(passage?.sightings[1].accessSkippedReason).toBeFalsy()
  })
})
