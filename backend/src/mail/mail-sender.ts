import { Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import type SMTPPool from 'nodemailer/lib/smtp-pool';
import { isPlainMailAddress, parseMailFrom } from '../config/env.validation';
import { scrubPiiInText } from '../common/privacy/pii-mask';
import { errorMessage } from '../common/utils/error-message.util';
import type { MailKind, MailSender, OutgoingMail } from './mail.types';
import { InvalidEmailActionError } from './templates/layout';

/**
 * ÚNICO lugar que arma el transporte SMTP y envía correos.
 *
 * Es código sin Nest a propósito: `auth/better-auth.ts` construye el objeto
 * `auth` al importarse, ANTES de que exista el contenedor de Nest, así que sus
 * hooks (activación, restablecer contraseña, confirmar cuenta, bienvenida) no
 * pueden inyectar `MailService`. Ambos lados comparten el mismo remitente por
 * defecto (`getDefaultMailSender`, un solo transporte por proceso): los hooks
 * de better-auth lo usan directo y `MailService` lo recibe por inyección
 * (`MAIL_SENDER`).
 */
const logger = new Logger('Mail');

/** Tiempos máximos del SMTP (ms): un servidor colgado no deja envíos pendientes por minutos. */
const SMTP_CONNECTION_TIMEOUT_MS = 10_000;
const SMTP_GREETING_TIMEOUT_MS = 10_000;
const SMTP_SOCKET_TIMEOUT_MS = 20_000;

/**
 * Conexiones SMTP simultáneas y mensajes por conexión. Con `pool: true` una
 * ráfaga (la retención anonimizando muchas cuentas, un reenvío masivo) se
 * encola sobre pocas conexiones en vez de abrir una por correo; el proveedor
 * suele limitar las conexiones concurrentes por cuenta.
 */
const SMTP_MAX_CONNECTIONS = 3;
const SMTP_MAX_MESSAGES_PER_CONNECTION = 100;

/**
 * Puertos del SMTP con TLS implícito (SMTPS): la conexión nace cifrada. 2465 es
 * la alternativa de proveedores cuando la red bloquea el 465.
 */
const SMTPS_PORTS: ReadonlySet<number> = new Set([465, 2465]);

/** Encabezados de todo correo automático: evitan respuestas automáticas en bucle. */
const AUTOMATED_MAIL_HEADERS = {
  'Auto-Submitted': 'auto-generated',
  'X-Auto-Response-Suppress': 'All',
} as const;

export class MailNotConfiguredError extends Error {
  constructor() {
    super('SMTP no configurado (falta SMTP_HOST)');
    this.name = 'MailNotConfiguredError';
  }
}

/**
 * Fallo de envío SIN el error original. El error de nodemailer trae la
 * respuesta del servidor y la lista de destinatarios rechazados (`response`,
 * `rejected`, `command`), es decir, direcciones de correo; better-auth lo
 * imprime con su propio logger al capturar el error de un hook. Lo que se
 * relanza es esto: el tipo de correo y un código de fallo, nada más, y sin
 * `cause`.
 */
export class MailSendError extends Error {
  constructor(
    readonly kind: MailKind,
    readonly failureCode: MailFailureCode,
  ) {
    super(`Correo "${kind}" no enviado (${failureCode})`);
    this.name = 'MailSendError';
  }
}

/** Códigos de fallo que se registran y se relanzan (lista cerrada: nada del servidor). */
export type MailFailureCode =
  | 'NOT_CONFIGURED'
  | 'INVALID_ACTION'
  | 'CONNECTION'
  | 'TIMEOUT'
  | 'TLS'
  | 'AUTH'
  | 'REJECTED'
  | 'PROTOCOL'
  | 'UNKNOWN';

/** Código de nodemailer -> código propio. Los que no están caen en `UNKNOWN`. */
const NODEMAILER_CODES: Readonly<Record<string, MailFailureCode>> = {
  ECONNECTION: 'CONNECTION',
  ESOCKET: 'CONNECTION',
  EDNS: 'CONNECTION',
  ECONNREFUSED: 'CONNECTION',
  ETIMEDOUT: 'TIMEOUT',
  ETLS: 'TLS',
  EREQUIRETLS: 'TLS',
  EAUTH: 'AUTH',
  ENOAUTH: 'AUTH',
  EENVELOPE: 'REJECTED',
  EMESSAGE: 'REJECTED',
  EPROTOCOL: 'PROTOCOL',
  EHLO: 'PROTOCOL',
};

function failureCodeOf(error: unknown): MailFailureCode {
  if (error instanceof MailNotConfiguredError) {
    return 'NOT_CONFIGURED';
  }
  if (error instanceof InvalidEmailActionError) {
    return 'INVALID_ACTION';
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    if (typeof code === 'string') {
      return NODEMAILER_CODES[code] ?? 'UNKNOWN';
    }
  }
  return 'UNKNOWN';
}

type Env = Readonly<Record<string, string | undefined>>;
type SendOnlyTransport = Pick<nodemailer.Transporter, 'sendMail'>;
type TransportFactory = (options: SMTPPool.Options) => SendOnlyTransport;

function parsePort(raw: string | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const port = parseInt(raw, 10);
  return Number.isInteger(port) ? port : undefined;
}

/**
 * `SMTP_REQUIRE_TLS` (por defecto `true`): exige cifrar la conexión. Solo el
 * valor `false` la desactiva (sumidero SMTP local de desarrollo y pruebas; un
 * proveedor que no ofrece STARTTLS). Cualquier otro valor, o ausente, exige TLS.
 */
export function requiresTls(env: Env): boolean {
  return (env.SMTP_REQUIRE_TLS ?? '').trim().toLowerCase() !== 'false';
}

/** Opciones de TLS: puerto 465 o 2465 -> TLS implícito; otro puerto -> STARTTLS obligatorio. */
function tlsOptions(
  port: number | undefined,
  requireTls: boolean,
): Pick<SMTPPool.Options, 'secure' | 'requireTLS'> {
  if (port !== undefined && SMTPS_PORTS.has(port)) {
    return { secure: true };
  }
  return { secure: false, requireTLS: requireTls };
}

/**
 * Remitente SMTP con la configuración del entorno (`SMTP_*`, `MAIL_FROM`).
 * El transporte (con pool de conexiones) se crea al primer envío. Sin
 * `SMTP_HOST` falla de inmediato (`MailNotConfiguredError`) en vez de intentar
 * conectar a localhost.
 *
 * TLS: por defecto OBLIGATORIO (`requireTLS`: si el servidor no ofrece
 * STARTTLS el envío falla; nada viaja ni se autentica en claro). El puerto 465
 * usa TLS implícito. `SMTP_REQUIRE_TLS=false` lo desactiva (ver docs/modulos/correos.md).
 */
export function createSmtpMailSender(
  env: Env,
  createTransport: TransportFactory = (options) =>
    nodemailer.createTransport(options),
): MailSender {
  let transport: SendOnlyTransport | null = null;

  function getTransport(): SendOnlyTransport {
    if (!env.SMTP_HOST) {
      throw new MailNotConfiguredError();
    }
    if (!transport) {
      const port = parsePort(env.SMTP_PORT);
      transport = createTransport({
        host: env.SMTP_HOST,
        port,
        ...tlsOptions(port, requiresTls(env)),
        pool: true,
        maxConnections: SMTP_MAX_CONNECTIONS,
        maxMessages: SMTP_MAX_MESSAGES_PER_CONNECTION,
        connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
        greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
        socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
        ...(env.SMTP_USER
          ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } }
          : {}),
      });
    }
    return transport;
  }

  return {
    async send(mail: OutgoingMail): Promise<void> {
      await getTransport().sendMail({
        from: parseMailFrom(env.MAIL_FROM),
        to: mail.to,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        headers: { ...AUTOMATED_MAIL_HEADERS },
        ...(mail.replyTo !== undefined && isPlainMailAddress(mail.replyTo)
          ? { replyTo: mail.replyTo }
          : {}),
        ...(mail.attachments ? { attachments: [...mail.attachments] } : {}),
      });
    },
  };
}

let defaultSender: MailSender | null = null;

/** Remitente del proceso (`process.env`); el transporte es uno solo para todos los llamadores. */
export function getDefaultMailSender(): MailSender {
  defaultSender ??= createSmtpMailSender(process.env);
  return defaultSender;
}

/** Descarta el remitente por defecto (solo para pruebas que cambian `process.env`). */
export function resetDefaultMailSenderForTests(): void {
  defaultSender = null;
}

/**
 * Motivo del fallo apto para el log: sin direcciones de correo, RUT, teléfonos
 * ni patentes (los errores SMTP suelen repetir el destinatario).
 */
function safeFailureReason(error: unknown): string {
  return scrubPiiInText(errorMessage(error));
}

/** Pila del error para el log propio, pasada por el mismo filtro de datos personales. */
function safeStack(error: unknown): string | undefined {
  return error instanceof Error && error.stack
    ? scrubPiiInText(error.stack)
    : undefined;
}

/**
 * Envía y registra solo el TIPO de correo y el resultado (nunca el
 * destinatario ni el contenido). Si falla, relanza un `MailSendError`
 * genérico (tipo de correo + código de fallo, sin `cause`): el error original
 * de nodemailer lleva direcciones y lo imprimiría el logger de better-auth. Lo
 * usan los correos de los que depende un flujo (activación, restablecer
 * contraseña). La causa queda en el log propio, filtrada de datos personales.
 */
export async function sendMailOrThrow(
  sender: MailSender,
  kind: MailKind,
  mail: OutgoingMail,
): Promise<void> {
  try {
    await sender.send(mail);
    logger.log(`Correo "${kind}" enviado`);
  } catch (error) {
    const failureCode = failureCodeOf(error);
    logger.error(
      `Correo "${kind}" no enviado [${failureCode}]: ${safeFailureReason(error)}`,
      safeStack(error),
    );
    throw new MailSendError(kind, failureCode);
  }
}

/** Igual que `sendMailOrThrow`, pero nunca lanza: `true` si salió. Para los avisos. */
export async function sendMailQuietly(
  sender: MailSender,
  kind: MailKind,
  mail: OutgoingMail,
): Promise<boolean> {
  try {
    await sendMailOrThrow(sender, kind, mail);
    return true;
  } catch {
    // Ya registrado en `sendMailOrThrow`.
    return false;
  }
}

/**
 * Registra un fallo ocurrido ANTES del envío (armar el correo: enlace inválido,
 * dato faltante) con el mismo formato que un fallo de envío, y devuelve el
 * error genérico para relanzar. Sin datos personales.
 */
export function mailBuildFailure(
  kind: MailKind,
  error: unknown,
): MailSendError {
  const failureCode = failureCodeOf(error);
  logger.error(
    `Correo "${kind}" no enviado [${failureCode}]: ${safeFailureReason(error)}`,
    safeStack(error),
  );
  return new MailSendError(kind, failureCode);
}
