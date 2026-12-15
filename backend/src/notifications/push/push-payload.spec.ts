import {
  NOTIFICATION_CATALOG,
  listEventDefinitions,
} from '../catalog/notification-catalog';
import {
  DEFAULT_PUSH_URL,
  buildPushDelivery,
  buildTestPushMessage,
  pushTopicFor,
} from './push-payload';

const NOW = new Date('2026-12-09T15:00:00.000Z');

describe('payload del aviso con la app cerrada', () => {
  describe('contenido genérico (sin datos personales)', () => {
    it('el texto sale del catálogo, nunca del emisor', () => {
      const delivery = buildPushDelivery({
        definition: NOTIFICATION_CATALOG['vehicle.pending'],
        notificationId: 'n-1',
        targetPath: '/traceability/attempt-1',
        expiresAt: new Date(NOW.getTime() + 120_000),
        collapseKey: 'attempt-1',
        now: NOW,
      });

      expect(delivery?.message).toMatchObject({
        v: 1,
        title: 'Hay un vehículo esperando en el portón',
        body: 'Abre Vigilia para decidir si entra.',
        url: '/traceability/attempt-1',
        notificationId: 'n-1',
        eventKey: 'vehicle.pending',
        urgency: 'needs-response',
        expiresAt: '2026-12-09T15:02:00.000Z',
        sentAt: '2026-12-09T15:00:00.000Z',
      });
    });

    it('el texto del emisor se ignora en los eventos que no lo admiten', () => {
      const delivery = buildPushDelivery({
        definition: NOTIFICATION_CATALOG['vehicle.pending'],
        notificationId: 'n-1',
        targetPath: null,
        expiresAt: new Date(NOW.getTime() + 120_000),
        collapseKey: 'attempt-1',
        pushCopy: { title: 'Patente BBCD12', body: 'Juan Pérez' },
        now: NOW,
      });

      expect(delivery?.message).toMatchObject({
        title: 'Hay un vehículo esperando en el portón',
        body: 'Abre Vigilia para decidir si entra.',
      });
    });

    it('intercom.call usa el texto del emisor (una línea, acotado) y si falta, el del catálogo', () => {
      const base = {
        definition: NOTIFICATION_CATALOG['intercom.call'],
        notificationId: 'n-1',
        targetPath: '/notifications?item=n-1',
        expiresAt: new Date(NOW.getTime() + 600_000),
        collapseKey: 'visit-1',
        now: NOW,
      };

      const sent = buildPushDelivery({
        ...base,
        pushCopy: {
          title: 'Visita esperando en la entrada',
          body: `Ana\nRojas quiere ingresar. ${'x'.repeat(400)}`,
        },
      });
      expect(sent?.message.title).toBe('Visita esperando en la entrada');
      expect(sent?.message.body.startsWith('Ana Rojas quiere ingresar.')).toBe(
        true,
      );
      expect(sent?.message.body.length).toBeLessThanOrEqual(200);

      const fallback = buildPushDelivery({ ...base, pushCopy: null });
      expect(fallback?.message).toMatchObject({
        title: 'Visita esperando en la entrada',
        body: 'Una visita quiere ingresar. Toca para aprobar o rechazar.',
      });

      const blank = buildPushDelivery({
        ...base,
        pushCopy: { title: '  ', body: 'algo' },
      });
      expect(blank?.message.body).toBe(
        'Una visita quiere ingresar. Toca para aprobar o rechazar.',
      );
    });

    it('ninguno de los campos que salen es una patente, nombre, RUT, teléfono o unidad', () => {
      for (const definition of listEventDefinitions()) {
        const delivery = buildPushDelivery({
          definition,
          notificationId: 'n-1',
          targetPath: '/visits',
          expiresAt: null,
          collapseKey: 'hecho-1',
          now: NOW,
        });
        if (!delivery) continue;
        const text = JSON.stringify(delivery.message);
        expect(text).not.toMatch(
          /patente|\bAB\*\*|\d{1,2}\.\d{3}\.\d{3}-[\dkK]|\+?56\s?9\d{8}/i,
        );
        // El mensaje no tiene más campos que los del contrato.
        expect(Object.keys(delivery.message).sort()).toEqual(
          [
            'body',
            'eventKey',
            'expiresAt',
            'notificationId',
            'sentAt',
            'tag',
            'title',
            'url',
            'urgency',
            'v',
          ].sort(),
        );
      }
    });

    it('cabe de sobra en los 4 KB que garantiza el protocolo', () => {
      for (const definition of listEventDefinitions()) {
        const delivery = buildPushDelivery({
          definition,
          notificationId: '2f6c7f5e-8f4d-4e6b-9b61-3f1f0a5b7a10',
          targetPath: '/traceability/2f6c7f5e-8f4d-4e6b-9b61-3f1f0a5b7a10',
          expiresAt: new Date(NOW.getTime() + 600_000),
          collapseKey: 'x',
          now: NOW,
        });
        if (delivery) {
          expect(JSON.stringify(delivery.message).length).toBeLessThan(1024);
        }
      }
    });

    it('sin ruta propia lleva a la app (no a una URL de afuera)', () => {
      const delivery = buildPushDelivery({
        definition: NOTIFICATION_CATALOG['camera.down'],
        notificationId: null,
        targetPath: null,
        expiresAt: null,
        collapseKey: 'cam-1',
        now: NOW,
      });
      expect(delivery?.message.url).toBe(DEFAULT_PUSH_URL);
      expect(delivery?.message.notificationId).toBeNull();
    });
  });

  describe('urgencia y vida del mensaje', () => {
    it('lo que pide respuesta: urgencia alta y TTL corto', () => {
      const delivery = buildPushDelivery({
        definition: NOTIFICATION_CATALOG['vehicle.pending'],
        notificationId: 'n',
        targetPath: '/visits',
        expiresAt: new Date(NOW.getTime() + 15 * 60_000),
        collapseKey: 'visit-1',
        now: NOW,
      });
      expect(delivery?.options.urgency).toBe('high');
      expect(delivery?.options.ttlSeconds).toBe(120);
    });

    it('visita esperando (intercom.call): urgencia alta y TTL de 5 min, acotado a lo que le queda a la solicitud', () => {
      const base = {
        definition: NOTIFICATION_CATALOG['intercom.call'],
        notificationId: 'n',
        targetPath: '/notifications?item=n',
        collapseKey: 'visit-1',
        now: NOW,
      };
      const long = buildPushDelivery({
        ...base,
        expiresAt: new Date(NOW.getTime() + 30 * 60_000),
      });
      expect(long?.options).toMatchObject({ urgency: 'high', ttlSeconds: 300 });
      const short = buildPushDelivery({
        ...base,
        expiresAt: new Date(NOW.getTime() + 90_000),
      });
      expect(short?.options.ttlSeconds).toBe(90);
    });

    it('el TTL nunca supera lo que falta para que venza la espera', () => {
      const delivery = buildPushDelivery({
        definition: NOTIFICATION_CATALOG['vehicle.pending'],
        notificationId: 'n',
        targetPath: null,
        expiresAt: new Date(NOW.getTime() + 45_000),
        collapseKey: 'a',
        now: NOW,
      });
      expect(delivery?.options.ttlSeconds).toBe(45);
    });

    it('si la espera ya venció o vence en segundos, no se envía', () => {
      const base = {
        definition: NOTIFICATION_CATALOG['vehicle.pending'],
        notificationId: 'n',
        targetPath: null,
        collapseKey: 'a',
        now: NOW,
      };
      expect(
        buildPushDelivery({ ...base, expiresAt: new Date(NOW.getTime() - 1) }),
      ).toBeNull();
      expect(
        buildPushDelivery({
          ...base,
          expiresAt: new Date(NOW.getTime() + 3_000),
        }),
      ).toBeNull();
    });

    it('el resto de los avisos: urgencia normal y TTL del catálogo', () => {
      const delivery = buildPushDelivery({
        definition: NOTIFICATION_CATALOG['camera.down'],
        notificationId: 'n',
        targetPath: null,
        expiresAt: null,
        collapseKey: 'cam',
        now: NOW,
      });
      expect(delivery?.options.urgency).toBe('normal');
      expect(delivery?.options.ttlSeconds).toBe(
        NOTIFICATION_CATALOG['camera.down'].pushTtlSeconds,
      );
    });

    it('un evento sin canal con la app cerrada no genera envío', () => {
      expect(
        buildPushDelivery({
          definition: NOTIFICATION_CATALOG['visit.left'],
          notificationId: 'n',
          targetPath: null,
          expiresAt: null,
          collapseKey: 'a',
          now: NOW,
        }),
      ).toBeNull();
    });
  });

  describe('topic para colapsar repetidos', () => {
    it('base64url de hasta 32 caracteres, estable por hecho y distinto entre hechos', () => {
      const a = pushTopicFor('vehicle.pending', 'attempt-1');
      expect(a).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
      expect(pushTopicFor('vehicle.pending', 'attempt-1')).toBe(a);
      expect(pushTopicFor('vehicle.pending', 'attempt-2')).not.toBe(a);
      expect(pushTopicFor('intercom.call', 'attempt-1')).not.toBe(a);
    });

    it('el tag no deja ver el identificador del hecho', () => {
      const delivery = buildPushDelivery({
        definition: NOTIFICATION_CATALOG['vehicle.pending'],
        notificationId: 'n',
        targetPath: null,
        expiresAt: new Date(NOW.getTime() + 60_000),
        collapseKey: 'PLACA-ABCD12',
        now: NOW,
      });
      expect(delivery?.message.tag).not.toContain('ABCD12');
      expect(delivery?.message.tag.startsWith('vehicle.pending:')).toBe(true);
    });
  });

  it('el aviso de prueba es fijo y sin datos', () => {
    const message = buildTestPushMessage(NOW);
    expect(message.title).toBe('Aviso de prueba');
    expect(message.notificationId).toBeNull();
    expect(message.url).toBe(DEFAULT_PUSH_URL);
  });
});
