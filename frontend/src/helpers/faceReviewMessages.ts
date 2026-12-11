import type { FaceReviewOutcome, FaceReviewReason } from '@/types/faceReview'

/**
 * Textos PROVISORIOS de la revisión de la identificación facial, en un solo archivo para que la sesión de diseño
 * ajuste la redacción sin tocar la lógica. Son descriptivos: no afirman nada sobre privacidad ni prometen efectos.
 */

/** Nombre corto del motivo, para etiquetas y filtros. */
export const REASON_LABELS: Readonly<Record<FaceReviewReason, string>> = {
  identified: 'Propuso a una persona',
  empty_gallery: 'Sin rostros registrados',
  no_frames: 'Sin rostro utilizable',
  no_majority: 'Sin acuerdo entre cuadros',
  low_score: 'Parecido insuficiente',
  low_margin: 'Parecido a varias personas',
  unknown: 'Motivo no reconocido',
}

/** Explicación breve del motivo, en una frase. */
export const REASON_EXPLANATIONS: Readonly<Record<FaceReviewReason, string>> = {
  identified: 'El sistema propuso a una persona registrada.',
  empty_gallery: 'No había rostros registrados con los que comparar.',
  no_frames: 'En los cuadros del cruce no se vio un rostro que se pudiera comparar.',
  no_majority: 'Los cuadros del cruce apuntaron a personas distintas, sin una mayoría clara.',
  low_score: 'El rostro no se pareció lo suficiente a ninguno de los registrados.',
  low_margin: 'El rostro se pareció a más de una persona registrada casi por igual.',
  unknown: 'Este motivo no lo reconoce esta pantalla.',
}

export const CLASSIFICATION_LABELS = {
  identified: 'Propuesta del sistema',
  unidentified: 'Sin propuesta',
  not_comparable: 'No se pudo comparar',
} as const

export const REVIEW_STATUS_LABELS = {
  pending: 'Pendiente de revisión',
  confirmed: 'Confirmado',
  unknown: 'Era otra persona o alguien no registrado',
  unusable: 'Imagen inutilizable',
} as const

/** Nombre de cada decisión del revisor, para botones y filtros. */
export const OUTCOME_LABELS: Readonly<Record<FaceReviewOutcome, string>> = {
  confirmed: 'Es esta persona',
  unknown: 'No es ninguna persona registrada',
  unusable: 'No se puede juzgar',
}

export const OUTCOME_HELP: Readonly<Record<FaceReviewOutcome, string>> = {
  confirmed: 'Indica quién es. Sirve para comprobar si la propuesta del sistema fue correcta.',
  unknown: 'La persona del cruce no es nadie de las registradas.',
  unusable: 'La imagen no permite saberlo (borrosa, tapada, de espaldas).',
}

export const AGREEMENT_LABELS = {
  agrees: 'Tu revisión coincide con la propuesta del sistema',
  disagrees: 'Tu revisión es distinta a la propuesta del sistema',
  undetermined: 'No se puede comparar con la propuesta del sistema',
} as const

export const FORM_ERRORS = {
  outcomeRequired: 'Elige una opción para guardar la revisión.',
  personRequired: 'Elige a qué persona corresponde.',
  invalidOutcome: 'La opción elegida no es válida.',
} as const

export const NO_VALUE = '—'

/** Texto de un tramo de parecido ("menos de 0,15", "0,15 a 0,20", "0,60 o más"). */
export const BUCKET_TEXT = {
  below: (to: string) => `menos de ${to}`,
  between: (from: string, to: string) => `${from} a ${to}`,
  atLeast: (from: string) => `${from} o más`,
} as const

export const METRIC_LABELS = {
  precision: 'Aciertos entre las propuestas del sistema',
  recall: 'Personas registradas que el sistema reconoció',
  falseAcceptance: 'Desconocidos a los que el sistema propuso una persona',
  reviewedShare: 'Pasos ya revisados',
} as const

export const METRIC_DETAILS = {
  precision: (numerator: number, denominator: number) => `${numerator} de ${denominator} propuestas coincidieron con tu revisión`,
  recall: (numerator: number, denominator: number) => `${numerator} de ${denominator} personas registradas fueron reconocidas`,
  falseAcceptance: (numerator: number, denominator: number) => `${numerator} de ${denominator} desconocidos recibieron una propuesta`,
  reviewedShare: (numerator: number, denominator: number) => `${numerator} de ${denominator} pasos revisados`,
} as const

export const METRICS_TRUNCATED_NOTICE = 'Hay más pasos revisados de los que se alcanzaron a contar: estos resultados son parciales.'
export const METRICS_NO_DATA = 'Aún no hay revisiones suficientes para calcular esto.'

export const DUPLICATES_NOTICES = {
  peopleTruncated: 'Se compararon solo algunas de las personas registradas; puede haber más pares.',
  pairsTruncated: 'Hay más pares de los que se muestran.',
} as const
