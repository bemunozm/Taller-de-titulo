import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Variables de entorno de los avisos con la app cerrada (Web Push con VAPID). */
export const VAPID_ENV = {
  publicKey: 'VAPID_PUBLIC_KEY',
  privateKey: 'VAPID_PRIVATE_KEY',
  subject: 'VAPID_SUBJECT',
} as const;

/** Credenciales VAPID completas. */
export interface VapidCredentials {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/**
 * Lee las variables VAPID. Fuente única de "¿están activos los avisos con la
 * app cerrada?": si falta cualquiera de las tres, el canal queda DESACTIVADO
 * (los endpoints lo informan con `enabled: false` y nada se rompe).
 * `validateEnv` ya rechazó al arrancar un conjunto a medias o con formato
 * inválido; esto solo decide entre "completo" y "ausente".
 *
 * La clave privada NUNCA se registra ni se devuelve por la API.
 */
@Injectable()
export class PushConfigService implements OnModuleInit {
  private readonly logger = new Logger(PushConfigService.name);
  private readonly credentials: VapidCredentials | null;

  constructor(config: ConfigService) {
    this.credentials = readVapidCredentials((name) => config.get<string>(name));
  }

  onModuleInit(): void {
    if (this.credentials) {
      this.logger.log('Avisos con la app cerrada (Web Push): ACTIVADOS');
      return;
    }
    this.logger.warn(
      `Avisos con la app cerrada (Web Push): DESACTIVADOS. Define ${VAPID_ENV.publicKey}, ${VAPID_ENV.privateKey} y ${VAPID_ENV.subject} para activarlos (genera las claves con "npm run vapid:generate"). Los avisos siguen llegando dentro de Vigilia.`,
    );
  }

  get enabled(): boolean {
    return this.credentials !== null;
  }

  /** Clave pública (la usa el navegador para suscribirse); `null` si está desactivado. */
  get publicKey(): string | null {
    return this.credentials?.publicKey ?? null;
  }

  /** Solo para el cliente de envío. */
  get vapid(): VapidCredentials | null {
    return this.credentials;
  }
}

/** Credenciales de una fuente de variables; `null` si falta alguna. */
export function readVapidCredentials(
  read: (name: string) => string | undefined,
): VapidCredentials | null {
  const publicKey = read(VAPID_ENV.publicKey)?.trim();
  const privateKey = read(VAPID_ENV.privateKey)?.trim();
  const subject = read(VAPID_ENV.subject)?.trim();
  if (!publicKey || !privateKey || !subject) {
    return null;
  }
  return { publicKey, privateKey, subject };
}
