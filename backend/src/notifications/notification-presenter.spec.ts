import {
  NotificationType,
  NotificationPriority,
  type Notification,
} from './entities/notification.entity';
import { statusOf, toNotificationItem } from './notification-presenter';

const NOW = new Date('2026-12-09T15:00:00Z');
const minutes = (value: number) => new Date(NOW.getTime() + value * 60_000);

function row(overrides: Partial<Notification> = {}): Notification {
  return {
    id: 'n-1',
    recipientId: 'u-1',
    organizationId: 'org-1',
    type: NotificationType.UNKNOWN_VEHICLE,
    eventKey: 'vehicle.pending',
    title: 'Vehículo esperando respuesta',
    message: 'Hay un vehículo esperando.',
    priority: NotificationPriority.URGENT,
    read: false,
    readAt: null,
    data: { attemptId: 'a-1' },
    createdAt: minutes(-1),
    deletedAt: null,
    expiresAt: minutes(2),
    needsResponse: true,
    resolvedAt: null,
    resolvedById: null,
    resolution: null,
    responseRefType: 'detection-attempt',
    responseRefId: 'a-1',
    targetPath: '/traceability/a-1',
    dedupeKey: null,
    groupId: 'g-1',
    ...overrides,
  } as Notification;
}

const context = (viewerId = 'u-1', names: Array<[string, string]> = []) => ({
  viewerId,
  names: new Map(names),
  now: NOW,
});

describe('estado de un aviso que pide respuesta (una sola fuente de verdad: las columnas)', () => {
  it('pendiente: vigente y sin resolver', () => {
    expect(statusOf(row(), NOW)).toBe('pending');
  });

  it('vencido: pasó su vencimiento sin que nadie respondiera (se deriva al leer, sin esperar al barrido)', () => {
    expect(statusOf(row({ expiresAt: minutes(-1) }), NOW)).toBe('expired');
    expect(statusOf(row({ expiresAt: NOW }), NOW)).toBe('expired');
  });

  it('resuelto: alguien respondió (aunque el vencimiento ya haya pasado)', () => {
    expect(
      statusOf(
        row({
          resolvedAt: minutes(-3),
          resolution: 'approved',
          expiresAt: minutes(-1),
        }),
        NOW,
      ),
    ).toBe('resolved');
  });

  it('el barrido deja resolution=expired: sigue siendo "vencido", no "resuelto"', () => {
    expect(
      statusOf(row({ resolvedAt: minutes(-1), resolution: 'expired' }), NOW),
    ).toBe('expired');
  });

  it('los avisos que no piden respuesta no tienen estado', () => {
    expect(
      statusOf(row({ needsResponse: false, expiresAt: null }), NOW),
    ).toBeNull();
  });
});

describe('toNotificationItem', () => {
  it('trae clave, tema, urgencia, ruta de destino y el estado', () => {
    const item = toNotificationItem(row(), context());

    expect(item).toMatchObject({
      id: 'n-1',
      eventKey: 'vehicle.pending',
      topic: 'vehicles-gate',
      urgency: 'needs-response',
      type: 'UNKNOWN_VEHICLE',
      targetPath: '/traceability/a-1',
      needsResponse: true,
      status: 'pending',
      resolution: null,
      resolvedBy: null,
      resolvedByMe: false,
      read: false,
    });
  });

  it('un aviso resuelto muestra quién respondió (nombre) y si fue el propio usuario', () => {
    const resolved = row({
      resolvedAt: minutes(-1),
      resolvedById: 'u-2',
      resolution: 'rejected',
    });

    const asOther = toNotificationItem(
      resolved,
      context('u-1', [['u-2', 'Carla Conserje']]),
    );
    expect(asOther).toMatchObject({
      status: 'resolved',
      resolution: 'rejected',
      resolvedBy: { id: 'u-2', name: 'Carla Conserje' },
      resolvedByMe: false,
      requiresAction: false,
      actionTaken: true,
    });
    const asResolver = toNotificationItem(
      resolved,
      context('u-2', [['u-2', 'Carla Conserje']]),
    );
    expect(asResolver.resolvedByMe).toBe(true);
  });

  it('un vencido sin resolución guardada se informa como "expired"', () => {
    const item = toNotificationItem(row({ expiresAt: minutes(-5) }), context());
    expect(item).toMatchObject({
      status: 'expired',
      resolution: 'expired',
      requiresAction: false,
    });
  });

  it('alias del contrato anterior: data.requiresAction y data.expiresAt salen DERIVADOS de las columnas', () => {
    const pending = toNotificationItem(row(), context());
    expect(pending.data).toMatchObject({
      attemptId: 'a-1',
      requiresAction: true,
      expiresAt: minutes(2).toISOString(),
    });

    const resolved = toNotificationItem(
      row({
        resolvedAt: minutes(-1),
        resolution: 'approved',
        resolvedById: 'u-2',
      }),
      context(),
    );
    expect(resolved.data).toMatchObject({ requiresAction: false });
  });

  it('un aviso que no pide respuesta no agrega alias a data', () => {
    const item = toNotificationItem(
      row({
        needsResponse: false,
        expiresAt: null,
        eventKey: 'visit.left',
        type: NotificationType.VISIT_CHECK_OUT,
        data: { visitId: 'v-1' },
      }),
      context(),
    );
    expect(item.data).toEqual({ visitId: 'v-1' });
    expect(item.topic).toBe('visits');
    expect(item.urgency).toBe('info');
  });

  it('una fila sin clave de evento (datos muy viejos) no rompe la presentación', () => {
    const item = toNotificationItem(
      row({ eventKey: null, needsResponse: false }),
      context(),
    );
    expect(item.eventKey).toBe('system.test');
    expect(item.topic).toBe('system');
  });
});
