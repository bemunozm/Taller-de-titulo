import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  NOTIFICATION_TOPICS,
  NOTIFICATION_TOPIC_LABELS,
  findEventDefinition,
  isEventApplicable,
  isLockedEvent,
  listEventDefinitions,
  supportsPush,
  type EventAudience,
  type NotificationEventDefinition,
  type NotificationEventKey,
  type NotificationTopic,
  type NotificationUrgency,
} from '../catalog/notification-catalog';
import type {
  DoNotDisturbChangeDto,
  NotificationPreferenceChangeDto,
  UpdateNotificationPreferencesDto,
} from '../dto/update-notification-preferences.dto';
import { NotificationPreference } from '../entities/notification-preference.entity';
import { NotificationSettings } from '../entities/notification-settings.entity';
import {
  NOTIFICATIONS_TIME_ZONE,
  isWithinDoNotDisturb,
  parseClockTime,
} from './do-not-disturb';
import {
  DEFAULT_DO_NOT_DISTURB,
  effectiveInApp,
  effectivePush,
  inAppFactoryDefault,
  pushFactoryDefault,
  type DoNotDisturbSettings,
  type PreferenceOverride,
} from './effective-preferences';

/** Quién consulta o cambia sus preferencias. */
export interface PreferenceActor extends EventAudience {
  userId: string;
}

/** Un aviso tal como lo ve el usuario en sus preferencias. */
export interface PreferenceEventView {
  key: NotificationEventKey;
  topic: NotificationTopic;
  label: string;
  description: string;
  urgency: NotificationUrgency;
  /** Dentro de Vigilia. `locked`: no se puede apagar. */
  inApp: { value: boolean; default: boolean; locked: boolean };
  /** Con la app cerrada. `available: false`: este aviso no se envía así. */
  push: { value: boolean; default: boolean; available: boolean };
}

export interface NotificationPreferencesView {
  topics: Array<{ id: NotificationTopic; label: string }>;
  events: PreferenceEventView[];
  doNotDisturb: DoNotDisturbSettings & {
    timeZone: string;
    /** `true` si "No molestar" está silenciando ahora mismo. */
    activeNow: boolean;
  };
}

/** Instantánea acotada de lo que el usuario cambió (auditoría). */
export interface PreferencesSnapshot {
  overrides: Record<string, { inApp: boolean | null; push: boolean | null }>;
  doNotDisturb: DoNotDisturbSettings;
}

@Injectable()
export class NotificationPreferencesService {
  constructor(
    @InjectRepository(NotificationPreference)
    private readonly preferences: Repository<NotificationPreference>,
    @InjectRepository(NotificationSettings)
    private readonly settings: Repository<NotificationSettings>,
  ) {}

  /** Catálogo aplicable al usuario, con el valor efectivo de cada canal. */
  async getView(actor: PreferenceActor): Promise<NotificationPreferencesView> {
    const [overrides, dnd] = await Promise.all([
      this.loadOverridesOfUser(actor.userId),
      this.loadDoNotDisturb([actor.userId]),
    ]);
    const doNotDisturb = dnd.get(actor.userId) ?? DEFAULT_DO_NOT_DISTURB;

    const events = listEventDefinitions()
      .filter(
        (definition) =>
          !definition.hidden && isEventApplicable(definition, actor),
      )
      .map((definition) =>
        toEventView(definition, overrides.get(definition.key)),
      );

    const usedTopics = new Set(events.map((event) => event.topic));
    return {
      topics: NOTIFICATION_TOPICS.filter((topic) => usedTopics.has(topic)).map(
        (id) => ({ id, label: NOTIFICATION_TOPIC_LABELS[id] }),
      ),
      events,
      doNotDisturb: {
        ...doNotDisturb,
        timeZone: NOTIFICATIONS_TIME_ZONE,
        activeNow: isWithinDoNotDisturb(doNotDisturb, new Date()),
      },
    };
  }

  /**
   * Aplica los cambios y devuelve la vista nueva. Valida TODO antes de
   * escribir (un pedido con un error no cambia nada): solo avisos que le
   * corresponden al usuario, lo bloqueado no se apaga y el canal con la app
   * cerrada solo existe en los avisos que lo admiten.
   */
  async update(
    actor: PreferenceActor,
    dto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferencesView> {
    const changes = this.validateChanges(actor, dto.preferences ?? []);
    const dndPatch = dto.doNotDisturb
      ? await this.validateDoNotDisturb(actor.userId, dto.doNotDisturb)
      : null;

    if (changes.length > 0) {
      await this.applyChanges(actor.userId, changes);
    }
    if (dndPatch) {
      await this.settings.upsert(
        {
          userId: actor.userId,
          dndEnabled: dndPatch.enabled,
          dndFrom: dndPatch.from,
          dndTo: dndPatch.to,
          dndAllowUrgent: dndPatch.allowUrgent,
        },
        ['userId'],
      );
    }
    return this.getView(actor);
  }

  /** Lo que el usuario cambió de UN aviso, por usuario (para decidir cada envío). */
  async loadOverrides(
    userIds: readonly string[],
    eventKey: string,
  ): Promise<Map<string, PreferenceOverride>> {
    if (userIds.length === 0) {
      return new Map();
    }
    const rows = await this.preferences.find({
      where: { userId: In([...userIds]), eventKey },
    });
    return new Map(
      rows.map((row) => [row.userId, { inApp: row.inApp, push: row.push }]),
    );
  }

  /** "No molestar" por usuario (los que no tienen fila usan los valores de fábrica). */
  async loadDoNotDisturb(
    userIds: readonly string[],
  ): Promise<Map<string, DoNotDisturbSettings>> {
    if (userIds.length === 0) {
      return new Map();
    }
    const rows = await this.settings.find({
      where: { userId: In([...userIds]) },
    });
    return new Map(
      rows.map((row) => [
        row.userId,
        {
          enabled: row.dndEnabled,
          from: row.dndFrom,
          to: row.dndTo,
          allowUrgent: row.dndAllowUrgent,
        },
      ]),
    );
  }

  /** Instantánea para la auditoría (`oldValue`/`newValue`): sin datos personales. */
  async snapshot(userId: string): Promise<PreferencesSnapshot> {
    const [overrides, dnd] = await Promise.all([
      this.loadOverridesOfUser(userId),
      this.loadDoNotDisturb([userId]),
    ]);
    return {
      overrides: Object.fromEntries(
        [...overrides.entries()].map(([key, value]) => [key, value]),
      ),
      doNotDisturb: dnd.get(userId) ?? DEFAULT_DO_NOT_DISTURB,
    };
  }

  private async loadOverridesOfUser(
    userId: string,
  ): Promise<Map<string, PreferenceOverride>> {
    const rows = await this.preferences.find({ where: { userId } });
    return new Map(
      rows.map((row) => [row.eventKey, { inApp: row.inApp, push: row.push }]),
    );
  }

  private validateChanges(
    actor: PreferenceActor,
    changes: readonly NotificationPreferenceChangeDto[],
  ): ValidatedChange[] {
    const seen = new Set<string>();
    return changes.map((change) => {
      const definition = findEventDefinition(change.eventKey);
      if (
        !definition ||
        definition.hidden ||
        !isEventApplicable(definition, actor)
      ) {
        throw new BadRequestException(
          `El aviso "${change.eventKey}" no existe o no corresponde a tu cuenta`,
        );
      }
      if (seen.has(definition.key)) {
        throw new BadRequestException(
          `El aviso "${definition.key}" viene repetido en el pedido`,
        );
      }
      seen.add(definition.key);

      if (change.inApp === false && isLockedEvent(definition)) {
        throw new BadRequestException(
          `El aviso "${definition.label}" no se puede apagar dentro de Vigilia: pide una respuesta o es una alerta de seguridad`,
        );
      }
      if (
        change.push !== undefined &&
        change.push !== null &&
        !supportsPush(definition)
      ) {
        throw new BadRequestException(
          `El aviso "${definition.label}" no se envía con la app cerrada`,
        );
      }
      return { definition, change };
    });
  }

  private async applyChanges(
    userId: string,
    changes: readonly ValidatedChange[],
  ): Promise<void> {
    const existing = await this.loadOverridesOfUser(userId);
    const rows = changes.map(({ definition, change }) => {
      const previous = existing.get(definition.key);
      const inApp = resolveChannel(
        change.inApp,
        previous?.inApp ?? null,
        inAppFactoryDefault(definition),
      );
      const push = resolveChannel(
        change.push,
        previous?.push ?? null,
        pushFactoryDefault(definition),
      );
      return { userId, eventKey: definition.key, inApp, push };
    });
    await this.preferences.upsert(rows, ['userId', 'eventKey']);
  }

  private async validateDoNotDisturb(
    userId: string,
    patch: DoNotDisturbChangeDto,
  ): Promise<DoNotDisturbSettings> {
    const current =
      (await this.loadDoNotDisturb([userId])).get(userId) ??
      DEFAULT_DO_NOT_DISTURB;
    const next: DoNotDisturbSettings = {
      enabled: patch.enabled ?? current.enabled,
      from: patch.from ?? current.from,
      to: patch.to ?? current.to,
      allowUrgent: patch.allowUrgent ?? current.allowUrgent,
    };
    if (parseClockTime(next.from) === parseClockTime(next.to)) {
      throw new BadRequestException(
        '"No molestar" necesita un horario con inicio y término distintos',
      );
    }
    return next;
  }
}

interface ValidatedChange {
  definition: NotificationEventDefinition;
  change: NotificationPreferenceChangeDto;
}

/**
 * Valor a guardar de un canal: `undefined` conserva lo que había, `null` lo
 * devuelve al valor de fábrica y un valor igual al de fábrica se guarda como
 * `null` (así un cambio futuro del catálogo le llega a quien no lo tocó).
 */
function resolveChannel(
  requested: boolean | null | undefined,
  previous: boolean | null,
  factory: boolean,
): boolean | null {
  if (requested === undefined) {
    return previous;
  }
  if (requested === null || requested === factory) {
    return null;
  }
  return requested;
}

function toEventView(
  definition: NotificationEventDefinition,
  override: PreferenceOverride | undefined,
): PreferenceEventView {
  return {
    key: definition.key,
    topic: definition.topic,
    label: definition.label,
    description: definition.description,
    urgency: definition.urgency,
    inApp: {
      value: effectiveInApp(definition, override),
      default: inAppFactoryDefault(definition),
      locked: isLockedEvent(definition),
    },
    push: {
      value: effectivePush(definition, override),
      default: pushFactoryDefault(definition),
      available: supportsPush(definition),
    },
  };
}
