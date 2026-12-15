import {
  NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
  NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
} from '../../common/constants/default-permissions.constant';
import { DEFAULT_PERMISSIONS } from '../../common/constants/default-permissions.constant';
import { NotificationType } from '../entities/notification.entity';
import {
  NOTIFICATION_CATALOG,
  NOTIFICATION_EVENT_KEYS,
  RULE_PERMISSIONS,
  buildTargetPath,
  eventKeyForLegacyType,
  eventKeysOfTopic,
  findEventDefinition,
  isEventApplicable,
  isLockedEvent,
  isUrgentEvent,
  listEventDefinitions,
  priorityOfUrgency,
  type EventAudience,
  type InAppDefault,
  type NotificationEventKey,
  type PushDefault,
} from './notification-catalog';

const audience = (
  permissions: string[],
  isSuperAdmin = false,
): EventAudience => ({
  permissionNames: new Set(permissions),
  isSuperAdmin,
});

describe('catálogo de avisos (fuente única)', () => {
  it('cada clave tiene exactamente una definición con su misma clave', () => {
    expect(Object.keys(NOTIFICATION_CATALOG).sort()).toEqual(
      [...NOTIFICATION_EVENT_KEYS].sort(),
    );
    for (const key of NOTIFICATION_EVENT_KEYS) {
      expect(NOTIFICATION_CATALOG[key].key).toBe(key);
    }
  });

  /** Tablero aprobado (NotiMatriz): urgencia, dentro de Vigilia, con la app cerrada. */
  const MATRIX: Array<
    [NotificationEventKey, string, InAppDefault, PushDefault]
  > = [
    ['visit.created', 'info', 'on', 'none'],
    ['visit.arrived', 'important', 'on', 'on'],
    ['visit.left', 'info', 'on', 'none'],
    ['visit.cancelled', 'info', 'on', 'none'],
    ['visit.expiring', 'info', 'on', 'none'],
    ['intercom.call', 'needs-response', 'always', 'on'],
    ['intercom.missed', 'info', 'on', 'none'],
    ['vehicle.pending', 'needs-response', 'always', 'on'],
    ['vehicle.pending-expired', 'important', 'on', 'optional'],
    ['vehicle.unauthorized', 'important', 'on', 'on'],
    ['vehicle.resident-without-owner', 'important', 'on', 'optional'],
    ['plate.read-allowed', 'info', 'off', 'none'],
    ['gate.manual-open', 'important', 'on', 'optional'],
    ['guardian.alert', 'important', 'always', 'on'],
    ['camera.down', 'important', 'on', 'on'],
    ['gate-module.offline', 'important', 'on', 'on'],
    ['account.changed', 'info', 'on', 'optional'],
    ['household-invitation.requested', 'important', 'on', 'optional'],
    ['household-invitation.decided', 'info', 'on', 'optional'],
    ['system.errors', 'important', 'on', 'on'],
  ];

  it.each(MATRIX)(
    '%s respeta el tablero: urgencia %s, dentro de Vigilia %s, con la app cerrada %s',
    (key, urgency, inApp, push) => {
      const definition = NOTIFICATION_CATALOG[key];
      expect(definition.urgency).toBe(urgency);
      expect(definition.inApp).toBe(inApp);
      expect(definition.push).toBe(push);
    },
  );

  it('los destinatarios del tablero (por regla, sin nombres de rol)', () => {
    const rules = (key: NotificationEventKey) =>
      [...NOTIFICATION_CATALOG[key].recipients].sort();
    expect(rules('visit.arrived')).toEqual(
      ['gate-staff', 'host', 'host-family'].sort(),
    );
    expect(rules('visit.cancelled')).toEqual(['gate-staff', 'host']);
    expect(rules('intercom.call')).toEqual(['explicit']);
    expect(rules('vehicle.pending')).toEqual(['gate-staff']);
    // Cambio del tablero: no autorizado y alertas del Guardián llegan también a administración.
    expect(rules('vehicle.unauthorized')).toEqual([
      'administration',
      'gate-staff',
    ]);
    expect(rules('guardian.alert')).toEqual(['administration', 'gate-staff']);
    expect(rules('vehicle.resident-without-owner')).toEqual(['administration']);
    expect(rules('system.errors')).toEqual(['super-admin']);
    // Solicitudes de invitación: piden a quien puede aprobar (users.create); la respuesta, al titular.
    expect(rules('household-invitation.requested')).toEqual(['user-managers']);
    expect(rules('household-invitation.decided')).toEqual(['explicit']);
  });

  it('las solicitudes de invitación: quien puede aprobar (users.create) las recibe, el titular su respuesta, el resto nada', () => {
    const administrator = audience(['users.create']);
    // Recibir avisos de administración NO basta: sin users.create no puede actuar.
    const notifyOnly = audience([NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION]);
    const head = audience(['families.invite-own-member', 'families.read']);
    const gate = audience([NOTIFICATIONS_RECEIVE_GATE_PERMISSION]);

    const requested = NOTIFICATION_CATALOG['household-invitation.requested'];
    const decided = NOTIFICATION_CATALOG['household-invitation.decided'];
    expect(isEventApplicable(requested, administrator)).toBe(true);
    expect(isEventApplicable(requested, notifyOnly)).toBe(false);
    expect(isEventApplicable(requested, head)).toBe(false);
    expect(isEventApplicable(requested, gate)).toBe(false);
    expect(isEventApplicable(decided, head)).toBe(true);
    expect(isEventApplicable(decided, administrator)).toBe(false);
    // Rutas: la lista de solicitudes de administración y el hogar del titular en su panel.
    expect(buildTargetPath(requested.route, { invitationId: 'inv-1' })).toBe(
      '/settings/families?invitation=inv-1',
    );
    expect(buildTargetPath(requested.route, {})).toBe('/settings/families');
    expect(buildTargetPath(decided.route, {})).toBe('/resident?household=1');
  });

  it('solo se bloquean dentro de Vigilia los avisos que piden respuesta y las alertas del Guardián', () => {
    const locked = listEventDefinitions()
      .filter(isLockedEvent)
      .map((definition) => definition.key)
      .sort();
    expect(locked).toEqual([
      'guardian.alert',
      'intercom.call',
      'vehicle.pending',
    ]);
    expect(
      listEventDefinitions()
        .filter((definition) => definition.urgency === 'needs-response')
        .every(isLockedEvent),
    ).toBe(true);
  });

  it('lo urgente es lo que pide respuesta o no se puede apagar', () => {
    expect(isUrgentEvent(NOTIFICATION_CATALOG['intercom.call'])).toBe(true);
    expect(isUrgentEvent(NOTIFICATION_CATALOG['guardian.alert'])).toBe(true);
    expect(isUrgentEvent(NOTIFICATION_CATALOG['vehicle.unauthorized'])).toBe(
      false,
    );
  });

  it('plate.read-allowed viene APAGADO por defecto en ambos canales', () => {
    const definition = NOTIFICATION_CATALOG['plate.read-allowed'];
    expect(definition.inApp).toBe('off');
    expect(definition.push).toBe('none');
  });

  describe('texto con la app cerrada (genérico, sin datos personales)', () => {
    it('hay texto exactamente cuando el evento admite el canal', () => {
      for (const definition of listEventDefinitions()) {
        expect(definition.pushCopy !== null).toBe(definition.push !== 'none');
      }
    });

    it('no usa marcadores ni menciona patentes, nombres, RUT, teléfono o unidad', () => {
      const forbidden =
        /\{|\}|\$|patente|rut\b|tel[eé]fono|unidad|casa n|depto|nombre/i;
      for (const definition of listEventDefinitions()) {
        if (!definition.pushCopy) continue;
        expect(
          `${definition.pushCopy.title} ${definition.pushCopy.body}`,
        ).not.toMatch(forbidden);
      }
    });

    it('los avisos que piden respuesta caducan rápido (TTL corto)', () => {
      for (const definition of listEventDefinitions()) {
        if (definition.urgency === 'needs-response') {
          // La visita del conserje se puede aprobar mientras la solicitud
          // siga vigente: su aviso vive hasta 5 min (y nunca más que ella).
          const max = definition.key === 'intercom.call' ? 300 : 120;
          expect(definition.pushTtlSeconds).toBeLessThanOrEqual(max);
        }
      }
    });
  });

  it('cada regla basada en permisos exige su permiso en appliesTo (la regla y la visibilidad coinciden)', () => {
    for (const definition of listEventDefinitions()) {
      for (const rule of definition.recipients) {
        const permission = RULE_PERMISSIONS[rule];
        if (permission) {
          expect(definition.appliesTo).toContain(permission);
        }
      }
    }
  });

  it('todos los permisos de appliesTo existen en el seed', () => {
    const seeded = new Set(
      DEFAULT_PERMISSIONS.map((permission) => permission.name),
    );
    for (const definition of listEventDefinitions()) {
      for (const permission of definition.appliesTo) {
        expect(seeded.has(permission)).toBe(true);
      }
    }
  });

  it('prioridad persistida por urgencia', () => {
    expect(priorityOfUrgency('needs-response')).toBe('urgent');
    expect(priorityOfUrgency('important')).toBe('high');
    expect(priorityOfUrgency('info')).toBe('normal');
  });

  describe('qué le corresponde a cada usuario', () => {
    const apply = (key: NotificationEventKey, who: EventAudience) =>
      isEventApplicable(NOTIFICATION_CATALOG[key], who);

    it('un residente ve los avisos de visitas pero no los de portería ni los de administración', () => {
      const resident = audience([
        'visits.read',
        'vehicles.read',
        'families.read',
      ]);
      expect(apply('visit.arrived', resident)).toBe(true);
      expect(apply('intercom.call', resident)).toBe(true);
      expect(apply('account.changed', resident)).toBe(true);
      expect(apply('vehicle.pending', resident)).toBe(false);
      expect(apply('camera.down', resident)).toBe(false);
      expect(apply('system.errors', resident)).toBe(false);
    });

    it('portería ve los operativos y administración los suyos; cada uno por su permiso', () => {
      const gate = audience([
        'visits.read',
        NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
      ]);
      const admin = audience([
        'visits.read',
        NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
      ]);
      expect(apply('vehicle.pending', gate)).toBe(true);
      expect(apply('vehicle.pending', admin)).toBe(false);
      expect(apply('camera.down', admin)).toBe(true);
      expect(apply('camera.down', gate)).toBe(false);
      expect(apply('vehicle.unauthorized', gate)).toBe(true);
      expect(apply('vehicle.unauthorized', admin)).toBe(true);
    });

    it('el super administrador solo ve los avisos de la plataforma (no tiene condominio)', () => {
      const superAdmin = audience(
        DEFAULT_PERMISSIONS.map((permission) => permission.name),
        true,
      );
      const visible = NOTIFICATION_EVENT_KEYS.filter((key) =>
        apply(key, superAdmin),
      );
      expect(visible).toEqual(['system.errors']);
    });
  });

  describe('ruta de destino', () => {
    it('reemplaza los parámetros (codificados)', () => {
      expect(
        buildTargetPath(NOTIFICATION_CATALOG['vehicle.pending'].route, {
          attemptId: 'abc-123',
        }),
      ).toBe('/traceability/abc-123');
      expect(
        buildTargetPath(NOTIFICATION_CATALOG['visit.arrived'].route, {
          visitId: 'a b',
        }),
      ).toBe('/visits?visit=a%20b');
    });

    it('si falta un parámetro usa la ruta de respaldo; sin ruta, null', () => {
      expect(
        buildTargetPath(NOTIFICATION_CATALOG['vehicle.pending'].route, {}),
      ).toBe('/traceability');
      expect(
        buildTargetPath(NOTIFICATION_CATALOG['kiosk.codes-blocked'].route),
      ).toBeNull();
    });

    it('intercom.call lleva a /notifications?item=<id> (ruta que existe) y sin id cae a /notifications', () => {
      const route = NOTIFICATION_CATALOG['intercom.call'].route;
      expect(buildTargetPath(route, { notificationId: 'n-1' })).toBe(
        '/notifications?item=n-1',
      );
      expect(buildTargetPath(route, { sessionId: 's-1' })).toBe(
        '/notifications',
      );
      // La ruta vieja (/visits?arrival=) no la lee ninguna pantalla.
      expect(route?.template).not.toContain('arrival=');
    });

    it('account.changed ya no promete "cuenta creada" (una cuenta nueva no tiene sesión ni equipo)', () => {
      const { label, description } = NOTIFICATION_CATALOG['account.changed'];
      expect(`${label} ${description}`.toLowerCase()).not.toContain('creó');
      expect(`${label} ${description}`.toLowerCase()).not.toContain('creada');
      expect(description).toContain('rol');
      expect(description).toContain('familia');
      expect(description).toContain('unidad');
    });

    it('toda ruta es interna (empieza con "/") y sus parámetros son solo letras', () => {
      for (const definition of listEventDefinitions()) {
        const route = definition.route;
        if (!route) continue;
        expect(route.template.startsWith('/')).toBe(true);
        expect(route.fallback?.startsWith('/') ?? true).toBe(true);
        for (const match of route.template.matchAll(/:([^/?&=]+)/g)) {
          expect(match[1]).toMatch(/^[A-Za-z]+$/);
        }
      }
    });
  });

  describe('mapeo del enum legado', () => {
    it('todo valor del enum se mapea a un evento existente', () => {
      for (const type of Object.values(NotificationType)) {
        expect(findEventDefinition(eventKeyForLegacyType(type))).not.toBeNull();
      }
    });

    it('casos clave', () => {
      expect(eventKeyForLegacyType(NotificationType.VISITOR_ARRIVAL)).toBe(
        'intercom.call',
      );
      expect(eventKeyForLegacyType(NotificationType.VISIT_CHECK_IN)).toBe(
        'visit.arrived',
      );
      expect(eventKeyForLegacyType(NotificationType.VEHICLE_DETECTED)).toBe(
        'plate.read-allowed',
      );
      expect(eventKeyForLegacyType(NotificationType.SYSTEM_ALERT)).toBe(
        'system.errors',
      );
    });
  });

  it('eventKeysOfTopic lista las claves del tema', () => {
    expect(eventKeysOfTopic('visits')).toEqual(
      expect.arrayContaining(['visit.arrived', 'intercom.call']),
    );
    expect(eventKeysOfTopic('system')).toEqual([
      'system.errors',
      'system.test',
    ]);
  });

  it('findEventDefinition rechaza claves desconocidas y heredadas del prototipo', () => {
    expect(findEventDefinition('nope')).toBeNull();
    expect(findEventDefinition('constructor')).toBeNull();
    expect(findEventDefinition(null)).toBeNull();
  });
});
