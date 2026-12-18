import { buildLprFormSchema, type LprFormCopy } from '@/helpers/lprSettings'
import { LPR_DETECTOR_IMGSZ_VALUES, type LprAction } from '@/types/index'
import type { CameraRole } from '@/helpers/directionLine'

/** Los errores del formulario dichos con las palabras de la hoja "Patentes". */
export const PLATES_FORM_COPY: LprFormCopy = {
  labels: {
    sampleFps: 'Veces por segundo',
    minWidth: 'Ancho mínimo',
    maxWidth: 'Ancho máximo',
    minRatio: 'Forma mínima',
    maxRatio: 'Forma máxima',
    confirmReads: 'Lecturas iguales para confiar',
    plateRotationDeg: 'Enderezar la patente',
  },
  needMaxWidth: 'Indica también el ancho máximo, o marca "Sin tope".',
  needMinWidth: 'Indica también el ancho mínimo.',
  needMaxRatio: 'Indica también la forma máxima.',
  needMinRatio: 'Indica también la forma mínima.',
  maxWidthBelowMin: 'El ancho máximo no puede ser menor que el mínimo.',
  maxRatioBelowMin: 'La forma máxima no puede ser menor que la mínima.',
  accessMinReads: (min) => `Con "Abrir el portón" se necesitan al menos ${min} lecturas.`,
  lineCrossingNeedsLine: 'Dibuja la línea de sentido o desactiva "Registrar solo al cruzar la línea".',
}

export const COUNTS_TRAFFIC_LABEL = 'Cuenta los vehículos del acceso'
export const COUNTS_TRAFFIC_HELP = 'Úsalo solo en la cámara del portón; las exteriores ven la calle.'

export const LINE_CROSSING_LABEL = 'Registrar solo al cruzar la línea'

export function describeLineCrossing(action: LprAction, hasLine: boolean, active: boolean): string {
  if (!hasLine && !active) return 'Dibuja primero la línea de sentido para poder usar esta opción.'
  const registers = action === 'access' ? 'la patente se registra y abre el portón' : 'la patente se registra'
  return `Ignora autos estacionados o que pasan por la calle: ${registers} solo cuando el vehículo cruza la línea en el sentido elegido.`
}

export const platesFormSchema = buildLprFormSchema(PLATES_FORM_COPY)

export const ACTION_HELP: Record<LprAction, string> = {
  register: 'Guarda cada lectura en Trazabilidad. Nunca abre el portón ni avisa a portería.',
  access: 'Abre el portón a los vehículos autorizados y consulta a portería por los demás.',
}

export const ACCESS_WARNING =
  'Esta cámara abrirá el portón de verdad a los vehículos autorizados. Úsalo solo si apunta al acceso vehicular.'

export interface DirectionCopy {
  help: string
  /** Solo con "Abrir el portón" y un sentido fijo: el sentido pasa a ser condición para abrir. */
  warning?: string
}

/** Qué dice la hoja del sentido elegido, según lo que hace la cámara. */
export function describeDirection(action: LprAction, direction: CameraRole): DirectionCopy {
  if (direction === '') {
    return { help: 'Sin elegir. Si dibujas una línea de sentido, la línea decide; si no, el paso queda sin sentido conocido.' }
  }
  if (direction === 'both') {
    return { help: 'Ambos: deduce el sentido por el movimiento del vehículo. Si dibujas una línea de sentido, la línea decide.' }
  }
  const going = direction === 'entry' ? 'entrando' : 'saliendo'
  const other = direction === 'entry' ? 'saliendo' : 'entrando'
  if (action === 'register') {
    return { help: `Esta cámara ve a los vehículos que van ${going}. Si dibujas una línea de sentido, la línea decide.` }
  }
  return {
    help: `Como esta cámara abre el portón, solo abre a los vehículos que van ${going}. Si otra cámara ya vio a ese vehículo ${other}, la lectura solo se registra: no abre ni consulta al conserje.`,
    warning:
      direction === 'exit'
        ? 'Un vehículo que entra y vuelve a salir en cerca de un minuto solo queda registrado en su salida.'
        : 'Un vehículo que sale y vuelve a entrar en cerca de un minuto solo queda registrado en su entrada.',
  }
}

export const LINE_PRIORITY_NOTE =
  'La línea manda sobre el sentido elegido arriba: el cruce decide si el vehículo entra o sale. Si no alcanza a decidirlo, se usa ese sentido. Los vehículos que van al revés se registran igual, con su sentido real.'

export const MEANING_RADIO_HELP =
  'Solo se pregunta cuando el sentido es "Ambos" o está sin elegir. Con "Entran" o "Salen", la flecha ya lo dice.'

export const RESET_PLATES_COPY = {
  title: '¿Restablecer las patentes?',
  description:
    'Se borran la zona, la línea de sentido y los ajustes. La cámara queda en "Solo registrar" y deja de abrir el portón.',
}

export const SAVED_MESSAGE = 'Guardado. La cámara usará la configuración nueva en menos de un minuto.'

export function describeZoneCard(zoneCount: number): string {
  if (zoneCount === 0) return 'Sin zona: lee en toda la imagen.'
  return zoneCount === 1 ? '1 zona · solo lee patentes dentro de ella' : `${zoneCount} zonas · solo lee patentes dentro de ellas`
}

export function describeLineCard(hasLine: boolean, meaning: 'entering' | 'exiting'): string {
  if (!hasLine) return 'Sin línea: se usa el sentido de arriba y, si no hay, se deduce por el tamaño de la patente.'
  return `Quien la cruza hacia la flecha, ${meaning === 'entering' ? 'entra' : 'sale'}`
}


export const DETECTOR_SIZE_NAMES: Record<(typeof LPR_DETECTOR_IMGSZ_VALUES)[number], string> = {
  640: 'Pequeño',
  960: 'Mediano',
  1280: 'Grande',
  1920: 'Muy grande',
}
