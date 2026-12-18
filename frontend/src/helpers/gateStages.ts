import type { GateStageKey } from '@/types/metrics'

/** Nombres y explicaciones de los tramos de "Respuesta del portón", en palabras de la persona que lo usa. */
export const GATE_STAGE_LABELS: Record<GateStageKey, string> = {
  appear_to_first_read: 'Aparición → primera lectura',
  first_read_to_emit: 'Lectura → cruce',
  emit_to_decision: 'Decisión',
  decision_to_order: 'Interlock y orden',
  order_to_confirm: 'Confirmación del portón',
}

export const GATE_STAGE_HELP: Record<GateStageKey, string> = {
  appear_to_first_read: 'Desde que el vehículo entra a la zona hasta que la cámara lee la patente por primera vez.',
  first_read_to_emit: 'Desde esa primera lectura hasta que la patente queda confirmada y se envía.',
  emit_to_decision: 'El sistema revisa si el vehículo está autorizado y decide.',
  decision_to_order: 'Los avisos y la puerta peatonal (interlock), hasta enviar la orden de abrir.',
  order_to_confirm: 'Desde la orden hasta que el módulo del portón confirma que abrió.',
}

/** Mezcla de la serie con la superficie: un tramo por tono, del más fuerte (primero) al más suave. */
export const GATE_STAGE_SHADE: Record<GateStageKey, number> = {
  appear_to_first_read: 100,
  first_read_to_emit: 78,
  emit_to_decision: 58,
  decision_to_order: 40,
  order_to_confirm: 24,
}
