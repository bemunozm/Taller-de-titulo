import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Notification } from '../notifications/entities/notification.entity';
import { User } from '../users/entities/user.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { Visit } from '../visits/entities/visit.entity';
import { requiredString, rowsOf } from './sql-rows';

/** Versión del formato del archivo (cambia si cambia la forma). */
export const DATA_EXPORT_FORMAT_VERSION = 8;

/**
 * Archivo que entrega `GET /auth/me/data-export` (Fase 4 · P7.R, Ley 21.719
 * arts. 5 y 9: acceso y portabilidad). SOLO datos del titular: de los
 * visitantes (terceros) va el nombre, nunca su RUT, teléfono ni patente.
 * Las fechas van en ISO 8601 (UTC).
 */
export interface PersonalDataExport {
  formatVersion: number;
  generatedAt: string;
  user: ExportedProfile;
  family: ExportedFamily | null;
  vehicles: ExportedVehicle[];
  visitsHosted: ExportedVisit[];
  /** Solicitudes de invitación que el titular pidió para su hogar. */
  householdInvitations: ExportedHouseholdInvitation[];
  notifications: ExportedNotification[];
  /** Consentimiento biométrico y poses del rostro registradas (sin vectores ni imágenes). */
  biometrics: ExportedBiometrics;
  /** Cambio de correo propio que espera confirmación (formatVersion 7); null si no hay uno vigente. */
  pendingEmailChange: ExportedPendingEmailChange | null;
}

/**
 * Cambio de correo pendiente y vigente del titular. La dirección nueva va
 * COMPLETA (es dato de la propia persona, que la escribió); nunca el token ni
 * su hash.
 */
export interface ExportedPendingEmailChange {
  newEmail: string;
  requestedAt: string;
  expiresAt: string;
}

/**
 * Datos biométricos del titular (formatVersion 5). El rastro: cuándo dio y
 * revocó el consentimiento, con qué versión del texto, la evidencia que se
 * guardó (IP, user-agent, edad al otorgar y declaración de mayoría de edad:
 * son datos de la propia persona) y qué poses tiene registradas (pose, fecha
 * y calidad). NUNCA el vector del rostro, el recorte ni la clave del objeto.
 */
export interface ExportedBiometrics {
  /** Todos los consentimientos (vigente y revocados), del más nuevo al más antiguo. */
  consents: Array<{
    textVersion: string;
    grantedAt: string;
    revokedAt: string | null;
    /** self | admin_on_request | account_disabled | erasure | text_changed | underage | inactive */
    revokeReason: string | null;
    /** Edad registrada en la cuenta al otorgar (null si no constaba). */
    ageAtGrant: number | null;
    /** Declaró ser mayor de 18 años al otorgar. */
    adultDeclared: boolean;
    /** IP de la request del consentimiento; null una vez vencido su plazo (RETENTION_BIOMETRIC_EVIDENCE_DAYS) o suprimida. */
    ip: string | null;
    /** User-agent de la request del consentimiento; mismo plazo que la IP. */
    userAgent: string | null;
  }>;
  /**
   * Vectores ACTIVOS hoy (los purgados no se listan). `source`: `selfie` (foto
   * subida por la persona), `camera_confirmed` (recorte de la cámara que un
   * administrador confirmó como ella; `pose` = `camera`) o `selfie_derived`
   * (derivado de sus propias selfies).
   */
  enrollments: Array<{
    pose: string;
    source: string;
    createdAt: string;
    quality: number;
  }>;
  /**
   * Pasos peatonales en que el sistema identificó a la persona o un
   * administrador la confirmó (identificación en sombra). Solo sus propios
   * cruces: fecha, cámara y resultado; sin datos de terceros, puntajes ni
   * imágenes.
   */
  faceIdentifications: Array<{
    crossedAt: string;
    cameraName: string | null;
    identifiedBySystem: boolean;
    confirmedByAdministrator: boolean;
  }>;
}

export interface ExportedProfile {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  rut: string | null;
  phone: string | null;
  age: number | null;
  /**
   * Si el titular tiene foto de perfil. NO se exporta la clave del objeto ni
   * una URL (la foto vive en un bucket privado y se pide con sesión a
   * `GET /users/:id/profile-picture`).
   */
  hasProfilePicture: boolean;
  roles: string[];
  condominium: { id: string; name: string } | null;
  /** Cuándo terminó el onboarding del residente (`null` si no lo ha hecho). */
  onboardingCompletedAt: string | null;
  /** Versión de la política de privacidad que aceptó y cuándo. */
  privacyPolicyAcceptedVersion: string | null;
  privacyPolicyAcceptedAt: string | null;
  /** Versión de los términos de uso que aceptó y cuándo (formatVersion 8). */
  termsAcceptedVersion: string | null;
  termsAcceptedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExportedFamily {
  id: string;
  name: string;
  description: string | null;
  /** Si el titular es el titular del hogar de esta familia. */
  isHouseholdHead: boolean;
  unit: {
    identifier: string;
    block: string | null;
    number: string;
    floor: number | null;
    type: string | null;
  } | null;
}

export interface ExportedVehicle {
  id: string;
  plate: string;
  brand: string | null;
  model: string | null;
  color: string | null;
  year: number | null;
  vehicleType: string | null;
  accessLevel: string | null;
  active: boolean;
  createdAt: string;
}

export interface ExportedVisit {
  id: string;
  type: string;
  status: string;
  /** Nombre del visitante ("[anonimizado]" si ya se anonimizó). */
  visitorName: string;
  reason: string | null;
  validFrom: string;
  validUntil: string;
  entryTime: string | null;
  exitTime: string | null;
  maxUses: number | null;
  usedCount: number;
  createdAt: string;
  anonymized: boolean;
}

/**
 * Solicitud de invitación que pidió el titular. Del invitado (tercero) va solo
 * el nombre: nunca su RUT, correo ni teléfono.
 */
export interface ExportedHouseholdInvitation {
  id: string;
  /** Nombre del invitado (`null` si sus datos ya se depuraron). */
  guestName: string | null;
  status: string;
  createdAt: string;
  decidedAt: string | null;
  rejectionReason: string | null;
}

/**
 * Notificación recibida. Sin `message` ni `data`: copian datos del visitante
 * (nombre, patente, RUT y teléfono).
 */
export interface ExportedNotification {
  id: string;
  type: string;
  title: string;
  priority: string;
  read: boolean;
  readAt: string | null;
  createdAt: string;
  /** Borrada por el usuario (sigue guardada hasta la retención). */
  deletedAt: string | null;
}

/** `vigilia-mis-datos-<YYYY-MM-DD>.json` (fecha UTC de generación). */
export function dataExportFileName(generatedAt: string): string {
  return `vigilia-mis-datos-${generatedAt.slice(0, 10)}.json`;
}

function iso(value: Date | null | undefined): string | null {
  return value ? new Date(value).toISOString() : null;
}

function isoRequired(value: Date): string {
  return new Date(value).toISOString();
}

/**
 * Fase 4 · P7.R (docs/modulos/privacidad-ley-21719.md §4): arma la
 * exportación de los datos de un usuario. Cada campo se copia a mano (lista
 * blanca): un campo nuevo en una entidad no se filtra solo al archivo.
 */
@Injectable()
export class DataExportService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Vehicle) private readonly vehicles: Repository<Vehicle>,
    @InjectRepository(Visit) private readonly visits: Repository<Visit>,
    @InjectRepository(Notification)
    private readonly notifications: Repository<Notification>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async exportForUser(
    userId: string,
    now: Date = new Date(),
  ): Promise<PersonalDataExport> {
    const user = await this.users.findOne({
      where: { id: userId },
      relations: ['roles', 'family', 'family.unit'],
    });
    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }
    const [
      condominium,
      vehicles,
      visits,
      invitations,
      notifications,
      biometrics,
      pendingEmailChange,
    ] = await Promise.all([
      this.findCondominium(userId),
      this.findVehicles(userId),
      this.findVisitsHosted(userId),
      this.findHouseholdInvitations(userId),
      this.findNotifications(userId),
      this.findBiometrics(userId),
      this.findPendingEmailChange(userId),
    ]);
    return {
      formatVersion: DATA_EXPORT_FORMAT_VERSION,
      generatedAt: now.toISOString(),
      user: toProfile(user, condominium),
      family: toFamily(user),
      vehicles,
      visitsHosted: visits,
      householdInvitations: invitations,
      notifications,
      biometrics,
      pendingEmailChange,
    };
  }

  /** Cambio de correo pendiente y NO vencido; lista blanca de columnas (sin tokenHash). */
  private async findPendingEmailChange(
    userId: string,
  ): Promise<ExportedPendingEmailChange | null> {
    const [row] = rowsOf(
      await this.dataSource.query(
        `SELECT "newEmail", "createdAt", "expiresAt"
           FROM "pending_email_changes"
          WHERE "userId" = $1 AND "expiresAt" > now()`,
        [userId],
      ),
    );
    if (!row) {
      return null;
    }
    return {
      newEmail: requiredString(row.newEmail, 'newEmail'),
      requestedAt: isoRequired(row.createdAt as Date),
      expiresAt: isoRequired(row.expiresAt as Date),
    };
  }

  /** Consentimientos y poses activas: lista blanca de columnas (sin `embedding` ni `photoKey`). */
  private async findBiometrics(userId: string): Promise<ExportedBiometrics> {
    const [consents, enrollments, identifications] = await Promise.all<unknown>(
      [
        this.dataSource.query(
          `SELECT "textVersion", "grantedAt", "revokedAt", "revokeReason",
                "ageAtGrant", "adultDeclared", "ip", "userAgent"
           FROM "biometric_consents" WHERE "userId" = $1
          ORDER BY "grantedAt" DESC, "id" DESC`,
          [userId],
        ),
        this.dataSource.query(
          `SELECT "pose", "source"::text AS "source", "createdAt", "quality"
           FROM "face_enrollments" WHERE "userId" = $1 AND "deletedAt" IS NULL
          ORDER BY "createdAt", "id"`,
          [userId],
        ),
        this.dataSource.query(
          `SELECT p."crossedAt", cam."name" AS "cameraName",
                (f."matchedUserId" = $1) AS "identified",
                (f."confirmedUserId" = $1) AS "confirmed"
           FROM "face_identifications" f
           JOIN "pedestrian_passages" p ON p."id" = f."passageId"
           LEFT JOIN "camera" cam ON cam."id" = f."cameraId"
          WHERE f."matchedUserId" = $1 OR f."confirmedUserId" = $1
          ORDER BY p."crossedAt" DESC, f."id" DESC`,
          [userId],
        ),
      ],
    );
    return {
      consents: rowsOf(consents).map((row) => ({
        textVersion: requiredString(row.textVersion, 'textVersion'),
        grantedAt: isoRequired(row.grantedAt as Date),
        revokedAt: iso(row.revokedAt as Date | null),
        revokeReason:
          typeof row.revokeReason === 'string' ? row.revokeReason : null,
        ageAtGrant: typeof row.ageAtGrant === 'number' ? row.ageAtGrant : null,
        adultDeclared: row.adultDeclared === true,
        ip: typeof row.ip === 'string' ? row.ip : null,
        userAgent: typeof row.userAgent === 'string' ? row.userAgent : null,
      })),
      enrollments: rowsOf(enrollments).map((row) => ({
        pose: requiredString(row.pose, 'pose'),
        source: typeof row.source === 'string' ? row.source : 'selfie',
        createdAt: isoRequired(row.createdAt as Date),
        quality: Number(row.quality),
      })),
      faceIdentifications: rowsOf(identifications).map((row) => ({
        crossedAt: isoRequired(row.crossedAt as Date),
        cameraName: typeof row.cameraName === 'string' ? row.cameraName : null,
        identifiedBySystem: row.identified === true,
        confirmedByAdministrator: row.confirmed === true,
      })),
    };
  }

  private async findCondominium(
    userId: string,
  ): Promise<{ id: string; name: string } | null> {
    const [row] = rowsOf(
      await this.dataSource.query(
        `SELECT o."id", o."name" FROM "member" m JOIN "organization" o ON o."id" = m."organizationId"
         WHERE m."userId" = $1 ORDER BY m."createdAt" ASC LIMIT 1`,
        [userId],
      ),
    );
    if (!row) {
      return null;
    }
    return {
      id: requiredString(row.id, 'id'),
      name: requiredString(row.name, 'name'),
    };
  }

  private async findHouseholdInvitations(
    userId: string,
  ): Promise<ExportedHouseholdInvitation[]> {
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT "id", "name", "status", "createdAt", "decidedAt", "rejectionReason"
           FROM "household_invitations"
          WHERE "requestedById" = $1
          ORDER BY "createdAt" DESC, "id" DESC`,
        [userId],
      ),
    );
    return rows.map((row) => ({
      id: requiredString(row.id, 'id'),
      guestName: typeof row.name === 'string' ? row.name : null,
      status: requiredString(row.status, 'status'),
      createdAt: isoRequired(row.createdAt as Date),
      decidedAt: iso(row.decidedAt as Date | null),
      rejectionReason:
        typeof row.rejectionReason === 'string' ? row.rejectionReason : null,
    }));
  }

  private async findVehicles(userId: string): Promise<ExportedVehicle[]> {
    const vehicles = await this.vehicles.find({
      where: { ownerId: userId },
      order: { createdAt: 'DESC' },
      loadEagerRelations: false,
    });
    return vehicles.map((vehicle) => ({
      id: vehicle.id,
      plate: vehicle.plate,
      brand: vehicle.brand,
      model: vehicle.model,
      color: vehicle.color,
      year: vehicle.year,
      vehicleType: vehicle.vehicleType,
      accessLevel: vehicle.accessLevel,
      active: vehicle.active !== false,
      createdAt: isoRequired(vehicle.createdAt),
    }));
  }

  private async findVisitsHosted(userId: string): Promise<ExportedVisit[]> {
    const visits = await this.visits.find({
      where: { host: { id: userId } },
      order: { createdAt: 'DESC' },
      loadEagerRelations: false,
      // Borrado lógico: el titular puede haber "eliminado" la visita de su
      // historial, pero el dato sigue almacenado hasta la retención y su
      // derecho de acceso lo cubre.
      withDeleted: true,
    });
    return visits.map((visit) => ({
      id: visit.id,
      type: visit.type,
      status: visit.status,
      visitorName: visit.visitorName,
      reason: visit.reason,
      validFrom: isoRequired(visit.validFrom),
      validUntil: isoRequired(visit.validUntil),
      entryTime: iso(visit.entryTime),
      exitTime: iso(visit.exitTime),
      maxUses: visit.maxUses,
      usedCount: visit.usedCount,
      createdAt: isoRequired(visit.createdAt),
      anonymized: visit.anonymizedAt !== null,
    }));
  }

  private async findNotifications(
    userId: string,
  ): Promise<ExportedNotification[]> {
    const notifications = await this.notifications.find({
      where: { recipientId: userId },
      order: { createdAt: 'DESC' },
      withDeleted: true,
      loadEagerRelations: false,
    });
    return notifications.map((notification) => ({
      id: notification.id,
      type: notification.type,
      title: notification.title,
      priority: notification.priority,
      read: notification.read,
      readAt: iso(notification.readAt),
      createdAt: isoRequired(notification.createdAt),
      deletedAt: iso(notification.deletedAt),
    }));
  }
}

function toProfile(
  user: User,
  condominium: { id: string; name: string } | null,
): ExportedProfile {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    rut: user.rut,
    phone: user.phone,
    age: user.age ?? null,
    hasProfilePicture: Boolean(user.profilePictureKey || user.profilePicture),
    roles: (user.roles ?? []).map((role) => role.name).sort(),
    condominium,
    onboardingCompletedAt: iso(user.onboardingCompletedAt),
    privacyPolicyAcceptedVersion: user.privacyPolicyAcceptedVersion ?? null,
    privacyPolicyAcceptedAt: iso(user.privacyPolicyAcceptedAt),
    termsAcceptedVersion: user.termsAcceptedVersion ?? null,
    termsAcceptedAt: iso(user.termsAcceptedAt),
    createdAt: isoRequired(user.createdAt),
    updatedAt: isoRequired(user.updatedAt),
  };
}

function toFamily(user: User): ExportedFamily | null {
  const family = user.family;
  if (!family) {
    return null;
  }
  const unit = family.unit;
  return {
    id: family.id,
    name: family.name,
    description: family.description,
    isHouseholdHead: family.headUserId === user.id,
    unit: unit
      ? {
          identifier: unit.identifier,
          block: unit.block,
          number: unit.number,
          floor: unit.floor,
          type: unit.type,
        }
      : null,
  };
}
