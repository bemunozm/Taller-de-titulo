import { BLIND_REVIEW } from '@/helpers/faceReviewMessages'
import { RETENTION_DAYS } from '@/helpers/privacyPolicy'

/**
 * Textos de la vista "Reconocimiento en el acceso" (español de Chile, de "tú"). Los de la capa sin interfaz
 * (motivos, estados, decisiones) viven en `faceReviewMessages.ts`.
 */

export const FACE_REVIEW_TITLE = 'Reconocimiento en el acceso'
export const FACE_REVIEW_TAG = 'En prueba'
export const FACE_REVIEW_DESCRIPTION = 'Revisa lo que identificó el sistema en el acceso, mide si acierta y detecta rostros duplicados.'

export const TRIAL_NOTICE = {
  lead: 'Modo de prueba:',
  body: `estos resultados no abren puertas ni avisan a nadie. Se borran a los ${RETENTION_DAYS.images} días.`,
} as const

export const TAB_LABELS = { review: 'Revisión', results: 'Resultados', duplicates: 'Duplicados' } as const

export const ORGANIZATION_PICKER = {
  label: 'Condominio',
  helper: 'Elige el condominio que quieres revisar.',
  emptyTitle: 'Elige un condominio',
  emptyBody: 'Las revisiones, los resultados y los rostros duplicados se miran de a un condominio.',
} as const

export const STATUS_FILTER_LABELS = { pending: 'Pendientes', reviewed: 'Revisados', all: 'Todos' } as const

export const RANGE_FILTER = {
  label: 'Fechas',
  options: { 1: 'Hoy', 7: 'Últimos 7 días', 30: 'Últimos 30 días' },
} as const

export const REASON_FILTER = {
  label: 'Motivo',
  all: 'Todos',
  disabled: 'El motivo se puede filtrar solo en pasos revisados, para no revelar lo que propuso el sistema.',
} as const

export const CAMERA_FILTER = { label: 'Cámara', all: 'Todas las cámaras' } as const

export const QUEUE = {
  listLabel: 'Pasos para revisar',
  loading: 'Cargando los pasos para revisar',
  loadError: 'No pudimos cargar los pasos para revisar.',
  noCamera: 'Cámara sin nombre',
  noCrop: 'Sin recorte',
  previous: 'Anterior',
  next: 'Siguiente',
  placeholder: 'Elige un paso de la lista para revisarlo.',
  reviewFirst: 'Revisar el primero pendiente',
  newest: 'Del más nuevo al más antiguo',
  emptyPendingTitle: 'No hay pasos por revisar',
  emptyPendingBody: (days: number) =>
    `No quedan pasos pendientes ${days === 1 ? 'de hoy' : `de los últimos ${days} días`}. Los pasos nuevos aparecen aquí cuando alguien cruza la puerta.`,
  emptyReviewedTitle: 'Todavía no hay pasos revisados',
  emptyReviewedBody: 'Cuando revises un paso, queda aquí para que puedas corregirlo.',
  emptyAllTitle: 'Aún no hay pasos',
  emptyAllBody: 'Aparecen cuando el sistema compara el rostro de alguien que cruza la puerta.',
  emptyFilteredTitle: 'No hay pasos con estos filtros',
  emptyFilteredBody: 'Prueba con otras fechas o quita algún filtro.',
  clearFilters: 'Quitar filtros',
  seeResults: 'Ver resultados',
  count: (status: 'pending' | 'reviewed' | 'all', total: number) => {
    if (status === 'pending') return `${total} ${total === 1 ? 'pendiente' : 'pendientes'}`
    if (status === 'reviewed') return `${total} ${total === 1 ? 'revisado' : 'revisados'}`
    return `${total} ${total === 1 ? 'paso' : 'pasos'}`
  },
  shown: (shown: number, total: number) => `Mostrando ${shown} de ${total}`,
} as const

export const DETAIL = {
  title: 'Detalle del paso',
  sheetTitle: 'Revisar paso',
  close: 'Cerrar el detalle',
  photoTag: 'Foto del paso',
  photoAlt: (camera: string) => `Foto del paso en ${camera}`,
  photoLoading: 'Cargando la foto',
  photoError: 'No pudimos cargar la foto.',
  photoMissing: 'Este paso no tiene foto.',
  photoDeleted: `La foto ya no está disponible. Se borra a los ${RETENTION_DAYS.images} días.`,
  cropCaption: 'Recorte del rostro',
  cropAlt: 'Recorte del rostro de la persona que cruzó',
  cropLoading: 'Cargando el recorte',
  cropError: 'No pudimos cargar el recorte.',
  shotsTitle: 'Recortes del paso',
  shotsHelp: 'Cuadros del rostro con que el sistema comparó este paso, en el orden en que se tomaron.',
  shotsLoading: 'Cargando el recorte',
  shotsError: 'No cargó',
  shotsMissing: 'Ya no está disponible',
  shotAlt: (index: number) => `Recorte ${index} del rostro`,
  shotLabel: (index: number) => `Recorte ${index}`,
  shotQuality: (quality: string) => `Calidad ${quality}`,
  shotOffset: (offset: string) => `${offset} del cruce`,
  shotBestSimilarity: 'Más parecido',
  shotBestQuality: 'Mejor calidad',
  shotNeighbor: (name: string, similarity: string) => `${name} · ${similarity}`,
  shotNeighborGone: (similarity: string) => `Persona ya no registrada · ${similarity}`,
  shotNoNeighbor: 'Sin parecido',
  shotMargin: (margin: string) => `margen ${margin}`,
  shotsScoresLoading: 'Cargando a quién se parece cada recorte',
  shotsScoresError: 'No pudimos cargar a quién se parece cada recorte.',
  cropMissingTitle: 'Sin recorte del rostro',
  cropMissingBody: `Se borra a los ${RETENTION_DAYS.images} días, o no llegó a guardarse.`,
  enlarge: 'Ampliar',
  enlargePhoto: 'Ampliar la foto del paso',
  enlargeCrop: 'Ampliar el recorte del rostro',
  retry: 'Reintentar',
  noImagesTitle: 'No puedes revisar este paso',
  noImagesBody: 'Para revisar necesitas poder ver las fotos de los pasos. Pídeselo a la administración.',
  camera: 'Cámara',
  direction: 'Sentido',
  crossing: 'Cruce',
  question: '¿Quién es?',
  questionHelp: 'Decide mirando la foto y el recorte. Después verás lo que propuso el sistema.',
  questionHelpEdit: 'Corrige tu decisión mirando la foto y el recorte. Esta revisión ya no cuenta como hecha a ciegas.',
  searchLabel: 'Buscar persona registrada por nombre o casa',
  restrictedTitle: 'Sin el recorte no se puede confirmar a una persona',
  restrictedBody: 'Puedes mirar la foto del paso. Si no alcanza para decidir, marca este paso como No se distingue.',
  markUnusable: 'Marcar como No se distingue',
  save: 'Guardar',
  saving: 'Guardando…',
  saveError: 'No pudimos guardar tu revisión. Inténtalo de nuevo.',
  chosenPerson: 'Persona elegida',
  changePerson: 'Cambiar persona',
  noneRegisteredHelp: 'Nadie de las personas registradas',
  unusableHelp: 'La foto no permite saberlo',
  noneRegisteredLabel: 'No es nadie registrado',
  unusableLabel: 'No se distingue',
  noneRegisteredDescription: 'No tiene su rostro registrado',
  revealAction: BLIND_REVIEW.revealAction,
  revealConsequence: BLIND_REVIEW.revealConsequence,
  hideProposal: 'Ocultar la propuesta',
  showProposal: 'Mostrar la propuesta',
  revealing: 'Buscando la propuesta…',
  revealError: 'No pudimos mostrar la propuesta. Inténtalo de nuevo.',
  seenMark: 'Revisado viendo la propuesta',
  seenMarkHelp: 'La revisión quedará marcada como Revisado viendo la propuesta.',
  proposalOf: (name: string, similarity: string | null) => `Propuesta del sistema: ${name}${similarity ? ` · ${similarity}` : ''}`,
  proposalNobody: (reason: string, similarity: string | null) => `El sistema no identificó a nadie · ${reason}${similarity ? ` (${similarity})` : ''}`,
  hint: '1 Confirmar · 2 No registrado · 3 No se distingue · ↓ Siguiente',
  hintRestricted: '3 Ir a No se distingue · ↓ Siguiente',
  unsavedBlocked: 'Tienes una decisión sin guardar. Guárdala o cancélala antes de pasar al siguiente.',
  announceChosenRestricted: 'Elegiste No se distingue. Pulsa Marcar como No se distingue para confirmar.',
  hintResult: '↓ Siguiente',
  changeDecision: 'Cambiar decisión',
  changeNotice: 'Si cambias la decisión, esta revisión dejará de contar como a ciegas.',
  changeConfirm: 'Cambiar de todos modos',
  changeCancel: 'Volver',
  cancelEdit: 'Cancelar',
  nextPending: 'Siguiente pendiente',
  noMorePending: 'No quedan pasos pendientes.',
  noMorePendingHere: 'No quedan pendientes en esta página.',
  loadingDetail: 'Cargando el paso',
  technical: 'Detalles técnicos',
  technicalSummary: (votes: number | null, frames: number | null, margin: number | null, threshold: number | null, fmt: (value: number | null) => string) => {
    const parts: string[] = []
    if (votes !== null && frames !== null) parts.push(`${votes} de ${frames} recortes`)
    if (margin !== null) parts.push(`margen ${fmt(margin)}`)
    if (threshold !== null) parts.push(`umbral ${fmt(threshold)}`)
    return parts.join(' · ')
  },
  technicalLabels: { crops: 'Recortes con acuerdo', margin: 'Margen', threshold: 'Umbral', reason: 'Motivo' },
  decisionMine: 'Tu decisión',
  reviewedBy: (name: string | null, mine: boolean, when: string) => `Revisado por ${mine ? 'ti' : (name ?? 'otra persona')}${when ? `, ${when}` : ''}`,
  blindMark: 'A ciegas',
  noneRegisteredResult: 'No es nadie registrado',
  unusableResult: 'No se distingue',
  announceChosen: (label: string) => `Elegiste ${label}. Pulsa Guardar para confirmar.`,
  announceSaved: (title: string) => `Revisión guardada. ${title}.`,
  announceNext: (label: string) => `Paso siguiente: ${label}.`,
} as const

export const OUTCOME_COPY = {
  agreeTitle: 'Coincide con el sistema',
  disagreeTitle: 'El sistema había propuesto a otra persona',
  nobodyTitle: 'El sistema no identificó a nadie',
  nobodyAgreeTitle: 'El sistema tampoco identificó a nadie',
  incomparableTitle: 'No se puede comparar con la propuesta',
  unusableTitle: 'No cuenta en los resultados',
  alsoSaid: (name: string, similarity: string | null) => `El sistema también dijo ${name}${similarity ? ` · ${similarity}` : ''}`,
  youConfirmed: (name: string | null) => (name ? `Tú confirmaste a ${name}.` : 'Tú confirmaste a una persona.'),
  youSaidNobody: 'Tú dijiste que no es nadie registrado.',
  systemProposed: (name: string, similarity: string | null) => `El sistema propuso a ${name}${similarity ? ` · ${similarity}` : ''}.`,
  reasonLine: (reason: string, similarity: string | null) => `${reason}${similarity ? ` (${similarity})` : ''}`,
  notSaved: 'No se guarda a quién se parecía.',
  hit: 'Cuenta como un acierto del sistema en Resultados.',
  miss: 'Cuenta como un error del sistema en Resultados.',
  unusableBody: 'Marcaste este paso como No se distingue, así que no se compara con lo que propuso el sistema.',
  proposedGone: 'La persona que propuso el sistema ya no está registrada.',
  seenNote: 'Como viste la propuesta antes de decidir, esta revisión no entra en las cifras a ciegas.',
} as const

export const SEARCH = {
  placeholder: 'Buscar por nombre o casa',
  listLabel: 'Personas registradas',
  onlyRegistered: 'Solo aparecen personas con el rostro registrado.',
  searching: 'Buscando…',
  retry: 'Reintentar',
  found: (count: number) => (count === 0 ? 'Nadie coincide con esa búsqueda' : `${count} ${count === 1 ? 'persona encontrada' : 'personas encontradas'}`),
} as const

export const LOAD_PROBLEMS = {
  rateLimited: 'Hiciste muchas consultas seguidas. Espera un minuto y vuelve a intentar.',
  refreshFailed: 'No pudimos actualizar. Mostrando lo último cargado.',
  retry: 'Reintentar',
} as const

export const RESULTS = {
  title: 'Cómo le fue al sistema',
  subtitle: (days: number) => `Últimos ${days} días, comparados con lo revisado por la administración.`,
  periodLabel: 'Periodo',
  period: { 7: '7 días', 30: '30 días' },
  loading: 'Cargando los resultados',
  loadError: 'No pudimos cargar los resultados.',
  blindLabel: 'Solo revisiones a ciegas',
  blindHelp: 'Cuenta únicamente los pasos que la administración revisó antes de ver la propuesta del sistema, para que lo visto no influya en la medición.',
  blindCount: (blind: number, reviewed: number) => `${blind} de ${reviewed} revisiones se hicieron a ciegas.`,
  compared: {
    label: 'Pasos comparados',
    help: 'Cruces del periodo en que el sistema intentó comparar un rostro. Incluye los que no se pudieron comparar, por no tener recortes útiles o rostros registrados.',
  },
  reviewed: {
    label: 'Revisados (todas las revisiones)',
    labelBlind: 'Revisados a ciegas',
    pending: (count: number) => `${count} ${count === 1 ? 'sigue pendiente' : 'siguen pendientes'} en el periodo.`,
    unusable: (count: number) => `Incluye ${count} marcados como No se distingue.`,
  },
  hits: { label: 'Aciertos del sistema', help: 'Propuso a la persona correcta, o a nadie cuando no correspondía.' },
  errors: { label: 'Errores del sistema', help: 'Propuso a otra persona o a alguien no registrado, o no reconoció a quien sí lo estaba.' },
  smallSample: 'Muestra pequeña: con menos de 30 pasos evaluados estas cifras son orientativas. Es una convención prudente, no un criterio estadístico.',
  emptyTitle: 'Aún no hay suficientes revisiones',
  emptyBody: (evaluated: number, compared: number) =>
    `Hay ${evaluated} ${evaluated === 1 ? 'paso evaluado' : 'pasos evaluados'} de ${compared} comparados. Con tan pocos, un solo error mueve mucho las cifras. Revisa más pasos para ver qué pasaría al subir el umbral.`,
  noDataBody: 'Cuando revises pasos, aquí verás cuántas veces acertó el sistema.',
  noBlindBody: 'Aún no hay revisiones a ciegas en este periodo. Puedes apagar el filtro para ver todas las revisiones.',
  goReview: 'Ir a revisar pasos',
  sweepTitle: 'Qué pasaría si subes el umbral',
  populations: (blindOnly: boolean) =>
    blindOnly
      ? 'Pasos comparados y pendientes cuentan todo el periodo; el resto cuenta solo las revisiones a ciegas.'
      : 'Pasos comparados y pendientes cuentan todo el periodo; el resto cuenta todas las revisiones, también las hechas viendo la propuesta.',
  sweepSubtitle: (accepted: number) => `Sobre los ${accepted} pasos revisados en que el sistema propuso a alguien.`,
  latestConfig: (threshold: string, when: string | null) => `Umbral de la última comparación: ${threshold}${when ? `, el ${when}` : ''}`,
  latestConfigBetween: (threshold: string, lower: string, upper: string) => `Umbral de la última comparación: ${threshold} (entre las filas ${lower} y ${upper})`,
  latestConfigOutside: (threshold: string, edge: string) => `Umbral de la última comparación: ${threshold} (fuera de la tabla, que va desde ${edge})`,
  latestConfigNone: 'Aún no hay comparaciones para saber qué umbral usa el sistema.',
  latestConfigHelp: 'Es el valor que usó la última comparación; si se cambia en el servidor de visión, se verá con el siguiente paso comparado.',
  sweepScroll: 'Desliza para ver más.',
  sweepNote: 'Solo se puede evaluar subir el umbral: de quien el sistema no identifica no se guarda a quién se parecía.',
  sweepCurrent: 'Actual',
  sweepColumns: {
    threshold: 'Umbral',
    accepted: 'Seguirían aceptadas',
    correct: 'Eran correctas',
    incorrect: 'Eran incorrectas',
    dropped: 'Dejarían de aceptarse',
    droppedCorrect: 'De esas, eran correctas',
    precision: 'Acierto entre las que siguen',
  },
  noSweep: 'Aún no hay pasos suficientes para evaluar un umbral más alto.',
  erased: (count: number) =>
    `${count} ${count === 1 ? 'revisión no se pudo' : 'revisiones no se pudieron'} comparar porque la cuenta de la persona se borró.`,
  noValue: 'sin dato',
} as const

export const DUPLICATES = {
  title: 'Rostros parecidos entre cuentas',
  body: 'Cuentas distintas cuyos rostros registrados se parecen mucho. Puede ser la misma persona con dos cuentas, o alguien que registró el rostro de otra persona.',
  minLabel: 'Parecido mínimo',
  defaultTag: 'por defecto',
  search: 'Buscar',
  searching: 'Buscando…',
  idleTitle: 'Aún no se ha buscado',
  idleBody: 'Elige el parecido mínimo y pulsa Buscar. La búsqueda compara todos los rostros registrados, por eso no se hace sola.',
  loading: 'Buscando rostros parecidos',
  loadError: 'No pudimos buscar rostros parecidos.',
  emptyTitle: 'No hay rostros parecidos entre cuentas distintas.',
  emptyBody: 'Prueba con un parecido mínimo más bajo para ver pares menos evidentes.',
  pairs: (count: number) => `${count} ${count === 1 ? 'par' : 'pares'}`,
  order: 'Del más parecido al menos parecido',
  account: 'Cuenta',
  other: 'Otra cuenta',
  similarity: 'Parecido',
  sameHousehold: 'Mismo hogar',
  viewIn: 'Ver en Registro de rostro',
  viewPerson: (name: string) => `Ver a ${name} en Registro de rostro`,
  footnote: 'El parecido aún no está calibrado con datos reales: úsalo como guía y no como prueba. Se comparan hasta 400 personas y se muestran los 100 pares más parecidos.',
  noHousehold: 'Sin hogar asignado',
} as const
