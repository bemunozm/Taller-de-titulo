import type { NotificationItem } from '@/types/notifications'

const MINUTE = 60_000

let counter = 0

/** Un aviso informativo con valores por defecto; cada prueba cambia solo lo que le importa. */
export function makeNotification(overrides: Partial<NotificationItem> = {}): NotificationItem {
  counter += 1
  return {
    id: `notif-${counter}`,
    eventKey: 'visit.arrived',
    topic: 'visits',
    urgency: 'important',
    title: 'Llegó la visita',
    message: 'Llegó Ana (Uso 1/3). Visita peatonal.',
    createdAt: new Date(Date.now() - 5 * MINUTE).toISOString(),
    read: false,
    readAt: null,
    targetPath: '/visits?visit=v-1',
    data: {},
    needsResponse: false,
    status: null,
    expiresAt: null,
    resolution: null,
    resolvedAt: null,
    resolvedBy: null,
    resolvedByMe: false,
    ...overrides,
  }
}

/** Un vehículo esperando en el portón (pide respuesta, vence en `expiresInMs`). */
export function makeVehiclePending(overrides: Partial<NotificationItem> = {}, expiresInMs = 42_000): NotificationItem {
  return makeNotification({
    id: 'vehicle-1',
    eventKey: 'vehicle.pending',
    topic: 'vehicles-gate',
    urgency: 'needs-response',
    title: 'Vehículo esperando respuesta',
    message: 'Hay un vehículo con patente KJ**42 esperando en el portón. Revisa y decide si entra.',
    createdAt: new Date(Date.now() - 18_000).toISOString(),
    targetPath: '/traceability/attempt-1',
    data: { attemptId: 'attempt-1', detectionId: 'det-1', plate: 'KJ**42', cameraName: 'Portón HD', hasFrame: true },
    needsResponse: true,
    status: 'pending',
    expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
    ...overrides,
  })
}

/** Una llamada del citófono al residente. */
export function makeIntercomCall(
  overrides: Partial<NotificationItem> = {},
  data: Record<string, unknown> = {},
): NotificationItem {
  return makeNotification({
    id: 'notif-1',
    eventKey: 'intercom.call',
    topic: 'visits',
    urgency: 'needs-response',
    title: 'Visitante en portería',
    message: 'Repartidor está esperando en la entrada.',
    createdAt: new Date(Date.now() - 2 * MINUTE).toISOString(),
    targetPath: '/notifications?item=notif-1',
    data: {
      sessionId: 'session-1',
      visitId: '11111111-1111-4111-8111-111111111111',
      visitor: { name: 'Repartidor', plate: 'PL**90' },
      ...data,
    },
    needsResponse: true,
    status: 'pending',
    expiresAt: new Date(Date.now() + 28 * MINUTE).toISOString(),
    ...overrides,
  })
}
