import type { AccessAttempt } from '@/api/DetectionsAPI'
import type { AnomalyEvent, AnomalyListItem } from '@/types/anomaly'
import type { PedestrianPassage } from '@/types/pedestrianPassage'
import { getDirectionSourceLabel } from './passage'
import { RETENTION_DAYS } from './privacyPolicy'

/**
 * Datos técnicos de cada detalle: filas con nombre y unidad SOLO de los campos
 * que el servidor entregó, y el registro completo en JSON (sin datos de
 * personas: ni residente ni correo).
 */

export interface TechnicalRow {
  label: string
  value: string
  /** Se muestra en letra monoespaciada (ids, patentes). */
  mono?: boolean
  /** Lleva botón "Copiar" con el nombre del dato. */
  copy?: boolean
}

export interface TechnicalDataModel {
  rows: TechnicalRow[]
  /** Registro completo, ya formateado. */
  json: string
  /** Nombre base del archivo al descargar (sin extensión). */
  filename: string
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const DAY_MS = 24 * 60 * 60 * 1000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** "97 %" para un valor entre 0 y 1; `null` si no es un número. */
export function formatPercent(value: number | null | undefined): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return `${Math.round(value * 100)} %`
}

/** "182 ms" o "1,2 s". */
export function formatMilliseconds(value: number): string {
  if (value < 1000) return `${Math.round(value)} ms`
  return `${(value / 1000).toFixed(1).replace('.', ',')} s`
}

/** "4 de enero": el día en que una foto guardada se borra por la política de retención. */
export function formatPhotoExpiry(createdAt: string): string | null {
  const created = new Date(createdAt)
  if (Number.isNaN(created.getTime())) return null
  const expiry = new Date(created.getTime() + RETENTION_DAYS.images * DAY_MS)
  return `${expiry.getDate()} de ${MONTHS[expiry.getMonth()]}`
}

/** ¿Ya pasó el plazo de conservación de las fotos? */
export function isPhotoRetentionOver(createdAt: string, now: Date = new Date()): boolean {
  const created = new Date(createdAt).getTime()
  return !Number.isNaN(created) && now.getTime() - created > RETENTION_DAYS.images * DAY_MS
}

function photoRow(hasPhoto: boolean, createdAt: string): TechnicalRow {
  if (!hasPhoto) return { label: 'Foto guardada', value: 'No' }
  const until = formatPhotoExpiry(createdAt)
  return { label: 'Foto guardada', value: until ? `Sí, hasta el ${until}` : 'Sí' }
}

function toJson(record: Record<string, unknown>): string {
  return JSON.stringify(record, null, 2)
}

const CONFIRMED_BY: Record<string, string> = { 'track-vote': 'Votación entre lecturas' }

export function getVehicleTechnicalData(attempt: AccessAttempt): TechnicalDataModel {
  const { detection, passage } = attempt
  const meta = isRecord(detection.meta) ? detection.meta : {}
  const track = isRecord(meta.track) ? meta.track : null
  const rows: TechnicalRow[] = [{ label: 'Registro', value: attempt.id, mono: true, copy: true }]

  if (detection.plate_raw) rows.push({ label: 'Lectura sin corregir', value: detection.plate_raw, mono: true, copy: true })
  const detectionConfidence = formatPercent(detection.det_confidence)
  if (detectionConfidence) rows.push({ label: 'Seguridad de la detección', value: detectionConfidence })
  const readingConfidence = formatPercent(detection.ocr_confidence)
  if (readingConfidence) rows.push({ label: 'Seguridad de la lectura', value: readingConfidence })
  if (track && typeof track.reads === 'number' && typeof track.votes === 'number') {
    rows.push({ label: 'Lecturas del mismo paso', value: `${track.reads}, coincidieron ${track.votes}` })
  }
  const processed = Math.abs(new Date(attempt.createdAt).getTime() - new Date(detection.createdAt).getTime())
  if (Number.isFinite(processed)) rows.push({ label: 'Tiempo de proceso', value: formatMilliseconds(processed) })
  if (passage && passage.directionSource !== 'none') {
    const source = getDirectionSourceLabel(passage.directionSource)
    rows.push({ label: 'Cómo se supo la dirección', value: source.charAt(0).toUpperCase() + source.slice(1) })
  }
  const confirmedBy = typeof meta.confirmed_by === 'string' ? meta.confirmed_by : null
  if (confirmedBy) rows.push({ label: 'Confirmado por', value: CONFIRMED_BY[confirmedBy] ?? confirmedBy })
  if (attempt.method) rows.push({ label: 'Método', value: attempt.method })

  const record: Record<string, unknown> = {
    id: attempt.id,
    decision: attempt.decision,
    method: attempt.method ?? null,
    reason: attempt.reason ?? null,
    createdAt: attempt.createdAt,
    expiresAt: attempt.expiresAt ?? null,
    detection: {
      id: detection.id,
      cameraId: detection.cameraId,
      plate: detection.plate,
      plate_raw: detection.plate_raw ?? null,
      det_confidence: detection.det_confidence ?? null,
      ocr_confidence: detection.ocr_confidence ?? null,
      hasCrop: detection.hasCrop ?? false,
      hasFrame: detection.hasFrame ?? false,
      createdAt: detection.createdAt,
      meta: detection.meta ?? null,
    },
    passage: passage
      ? {
          id: passage.id,
          direction: passage.direction,
          directionSource: passage.directionSource,
          sightingCount: passage.sightingCount,
        }
      : null,
  }
  return { rows, json: toJson(record), filename: `vehiculo-${attempt.id.slice(0, 8)}` }
}

const AI_STATUS_TEXT: Record<string, string> = {
  done: 'Terminada',
  pending: 'En curso',
  failed: 'Falló',
  skipped: 'No se usó',
}

export function getAlertTechnicalData(alert: AnomalyEvent | AnomalyListItem): TechnicalDataModel {
  const rows: TechnicalRow[] = [{ label: 'Registro', value: alert.id, mono: true, copy: true }]
  if (typeof alert.trackId === 'number') rows.push({ label: 'Seguimiento', value: `track ${alert.trackId}`, mono: true })
  if (typeof alert.durationSeconds === 'number') rows.push({ label: 'Duración', value: `${Math.round(alert.durationSeconds)} segundos` })
  if (alert.aiStatus) rows.push({ label: 'Revisión de la IA', value: AI_STATUS_TEXT[alert.aiStatus] ?? alert.aiStatus })
  if (typeof alert.aiFalsePositive === 'boolean') {
    rows.push({ label: 'La IA la cree falsa', value: alert.aiFalsePositive ? 'Sí' : 'No' })
  }
  if (alert.anomalyType) rows.push({ label: 'Tipo (código)', value: alert.anomalyType, mono: true })
  rows.push(photoRow(alert.hasSnapshot, alert.timestamp))

  const record: Record<string, unknown> = {
    id: alert.id,
    type: alert.anomalyType,
    status: alert.status,
    severity: alert.suspicionLevel ?? null,
    aiStatus: alert.aiStatus ?? null,
    confidence: alert.confidence,
    aiFalsePositive: alert.aiFalsePositive ?? null,
    durationSeconds: alert.durationSeconds ?? null,
    trackId: alert.trackId ?? null,
    cameraId: alert.cameraId,
    timestamp: alert.timestamp,
    resolvedAt: alert.resolvedAt ?? null,
    hasSnapshot: alert.hasSnapshot,
  }
  return { rows, json: toJson(record), filename: `alerta-${alert.id.slice(0, 8)}` }
}

export function getPersonTechnicalData(passage: PedestrianPassage): TechnicalDataModel {
  const rows: TechnicalRow[] = [
    { label: 'Registro', value: passage.id, mono: true, copy: true },
    { label: 'Momento exacto', value: passage.crossedAt, mono: true },
    photoRow(passage.hasSnapshot, passage.crossedAt),
  ]
  const record: Record<string, unknown> = {
    id: passage.id,
    cameraId: passage.cameraId,
    direction: passage.direction,
    crossedAt: passage.crossedAt,
    hasSnapshot: passage.hasSnapshot,
  }
  return { rows, json: toJson(record), filename: `persona-${passage.id.slice(0, 8)}` }
}
