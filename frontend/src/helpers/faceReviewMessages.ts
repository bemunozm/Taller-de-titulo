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
  hidden: 'Propuesta oculta',
} as const

export const REVIEW_STATUS_LABELS = {
  pending: 'Pendiente',
  confirmed: 'Confirmada',
  unknown: 'No es nadie registrado',
  unusable: 'No se distingue',
} as const

/** Nombre de cada decisión del revisor, para botones y filtros. */
export const OUTCOME_LABELS: Readonly<Record<FaceReviewOutcome, string>> = {
  confirmed: 'Es esta persona',
  unknown: 'No es nadie registrado',
  unusable: 'No se distingue',
}

export const OUTCOME_HELP: Readonly<Record<FaceReviewOutcome, string>> = {
  confirmed: 'Indica quién es. Sirve para comprobar si la propuesta del sistema fue correcta.',
  unknown: 'La persona del cruce no es nadie de las registradas.',
  unusable: 'La foto no permite saberlo (borrosa, tapada, de espaldas).',
}

/** Revisión a ciegas: la propuesta del sistema se muestra solo después de decidir (o al pedirla). */
export const BLIND_REVIEW = {
  /** Lugar de la propuesta mientras está oculta. */
  hidden: 'El sistema ya comparó este rostro; su propuesta se muestra después de que decidas.',
  /** Enlace o botón para verla antes de decidir. */
  revealAction: 'Ver lo que propuso el sistema',
  /** Consecuencia de verla antes, para decirla junto al enlace. */
  revealConsequence: 'Si la ves antes de decidir, esta revisión no contará como hecha a ciegas.',
  revealing: 'Buscando la propuesta…',
  revealError: 'No pudimos mostrar la propuesta. Inténtalo de nuevo.',
  /** Al corregir una decisión ya tomada. */
  correctionNotice: 'Si cambias la decisión, esta revisión dejará de contar como a ciegas.',
  /** Cómo se hizo una revisión ya guardada. */
  blindBadge: 'A ciegas',
  seenBadge: 'Revisado viendo la propuesta',
  /** Filtro de motivo deshabilitado mientras se miran pendientes (o todos). */
  reasonFilterDisabled: 'El motivo se puede filtrar solo en pasos revisados, para no revelar lo que propuso el sistema.',
  /** Comparación con la propuesta cuando aún está oculta. */
  agreementHidden: 'La propuesta del sistema está oculta',
} as const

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

/** Cómo el sistema juntó los recortes de un paso en una sola decisión. */
export const AGGREGATION_LABELS = {
  topk: 'Combinación de los mejores recortes',
  vote: 'Votación entre los recortes',
  mean: 'Promedio de los recortes',
} as const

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

/** Con pocas revisiones los porcentajes se mueven mucho con un solo caso: se dice y se muestra el conteo. */
export const SMALL_SAMPLE_NOTICE = 'Muestra pequeña: con menos de 30 pasos evaluados estas cifras son orientativas. Es una convención prudente, no un criterio estadístico.'

export const BLIND_METRICS = {
  label: 'Solo revisiones a ciegas',
  help: 'Cuenta únicamente los pasos que la administración revisó antes de ver la propuesta del sistema, para que lo visto no influya en la medición.',
  blindCount: (blindReviewed: number, reviewed: number) => `${blindReviewed} de ${reviewed} revisiones se hicieron a ciegas`,
  noBlindData: 'Aún no hay revisiones a ciegas en este rango.',
} as const

export const PEOPLE_SEARCH = {
  label: 'Buscar persona',
  placeholder: 'Nombre o casa',
  minChars: 'Escribe al menos 2 letras para buscar.',
  searching: 'Buscando…',
  noResults: 'No encontramos a nadie con ese nombre o casa. Solo aparecen personas con su rostro registrado.',
  onlyRegistered: 'Solo aparecen personas con su rostro registrado.',
  error: 'No pudimos buscar personas. Inténtalo de nuevo.',
} as const

export const METRICS_TRUNCATED_NOTICE = 'Hay más pasos revisados de los que se alcanzaron a contar: estos resultados son parciales.'
export const METRICS_NO_DATA = 'Aún no hay revisiones suficientes para calcular esto.'

export const DUPLICATES_NOTICES = {
  peopleTruncated: 'Se compararon solo algunas de las personas registradas; puede haber más pares.',
  pairsTruncated: 'Hay más pares de los que se muestran.',
} as const
