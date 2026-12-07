import {
  LPR_RECOMMENDED_PLATE_VALUES,
  recommendedPlateFormValues,
  type LprFormValues,
} from '@/helpers/lprSettings'

/** Los siete campos que cambia la "calidad de lectura" (el enderezado no entra: no es un preset). */
export type QualityFields = Pick<
  LprFormValues,
  'detectorImgsz' | 'sampleFps' | 'minWidth' | 'maxWidth' | 'unlimitedMaxWidth' | 'minRatio' | 'maxRatio' | 'confirmReads'
>

export type QualityPreset = 'recommended' | 'basic' | 'custom'

export const QUALITY_PRESET_LABELS: Record<QualityPreset, string> = {
  recommended: 'Recomendada',
  basic: 'Básica',
  custom: 'A medida',
}

/** Qué significa cada calidad, en una frase. */
export const QUALITY_PRESET_HELP: Record<QualityPreset, string> = {
  recommended: `Pensada para un portón: lee autos en movimiento a pocos metros y confirma cada patente con ${LPR_RECOMMENDED_PLATE_VALUES.confirmReads} lecturas iguales.`,
  basic: 'Los valores por defecto. Gasta menos, pero probablemente no lea patentes de autos en movimiento.',
  custom: 'Ajustaste los valores a mano. Puedes verlos y cambiarlos en "Ajustes avanzados".',
}

const EMPTY_QUALITY: QualityFields = {
  detectorImgsz: '',
  sampleFps: '',
  minWidth: '',
  maxWidth: '',
  unlimitedMaxWidth: false,
  minRatio: '',
  maxRatio: '',
  confirmReads: '',
}

function parse(raw: string): number | null {
  const text = raw.trim().replace(',', '.')
  if (text === '') return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

function sameAs(raw: string, expected: string): boolean {
  const left = parse(raw)
  const right = parse(expected)
  return left !== null && right !== null && left === right
}

/** "Recomendada" y "Básica" se reconocen por sus valores; todo lo demás es "A medida". */
export function detectQualityPreset(fields: QualityFields): QualityPreset {
  const recommended = recommendedPlateFormValues()
  const isRecommended =
    fields.detectorImgsz === recommended.detectorImgsz &&
    sameAs(fields.sampleFps, recommended.sampleFps) &&
    sameAs(fields.minWidth, recommended.minWidth) &&
    sameAs(fields.maxWidth, recommended.maxWidth) &&
    fields.unlimitedMaxWidth === recommended.unlimitedMaxWidth &&
    sameAs(fields.minRatio, recommended.minRatio) &&
    sameAs(fields.maxRatio, recommended.maxRatio) &&
    sameAs(fields.confirmReads, recommended.confirmReads)
  if (isRecommended) return 'recommended'

  const isBasic =
    fields.detectorImgsz === '' &&
    fields.sampleFps.trim() === '' &&
    fields.minWidth.trim() === '' &&
    fields.maxWidth.trim() === '' &&
    !fields.unlimitedMaxWidth &&
    fields.minRatio.trim() === '' &&
    fields.maxRatio.trim() === '' &&
    fields.confirmReads.trim() === ''
  return isBasic ? 'basic' : 'custom'
}

/** Los campos de calidad de un preset. `custom` no cambia nada: solo es un nombre para "lo que hay". */
export function qualityFieldsFor(preset: Exclude<QualityPreset, 'custom'>): QualityFields {
  return preset === 'recommended' ? recommendedPlateFormValues() : { ...EMPTY_QUALITY }
}
