import type { MailContext, RenderedEmail } from '../mail.types';
import { VERIFICATION_LINK_TTL_HOURS } from './account-emails';
import { formatLinkTtl, formatMailDateTime } from './format';
import { renderEmail } from './layout';

/**
 * Avisos de seguridad, de cuenta y de datos personales. Se envían DESPUÉS de
 * que la operación quedó confirmada (ver `MailService`) y son informativos:
 * ninguno revela motivos internos ni datos de terceros. Funciones puras.
 */

const ADMINISTRATION_CONTACT = 'contacta a la administración de tu condominio';

interface TimedNoticeParams {
  name: string;
  /** Cuándo ocurrió la operación. */
  occurredAt: Date;
  /** Zona horaria con la que se muestra (por defecto `America/Santiago`). */
  timeZone?: string;
}

function whenDetail(params: TimedNoticeParams): {
  label: string;
  value: string;
} {
  return {
    label: 'Fecha y hora',
    value: formatMailDateTime(params.occurredAt, params.timeZone),
  };
}

function forgotPasswordUrl(ctx: MailContext): string {
  return `${ctx.frontendUrl}/auth/forgot-password`;
}

/** Correo 5: tu contraseña cambió (por enlace o con sesión). */
export function buildPasswordChangedEmail(
  params: TimedNoticeParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Tu contraseña cambió',
      preheader:
        'La contraseña de tu cuenta de Vigilia se cambió hace un momento.',
      heading: 'Tu contraseña cambió',
      greetingName: params.name,
      paragraphs: [
        'La contraseña de tu cuenta de Vigilia se cambió. Por seguridad, las sesiones abiertas con la contraseña anterior se cerraron.',
      ],
      details: [whenDetail(params)],
      closing: ['Si no fuiste tú, restablece tu contraseña ahora.'],
      action: {
        label: 'Restablecer mi contraseña',
        url: forgotPasswordUrl(ctx),
      },
      footerReason:
        'Recibes este aviso de seguridad porque se cambió la contraseña de tu cuenta de Vigilia.',
    },
    ctx,
  );
}

export interface EmailChangedPreviousParams extends TimedNoticeParams {
  /** Dirección nueva con usuario Y dominio enmascarados (`m•••@g•••.com`). */
  maskedNewEmail: string;
}

/**
 * Correo 6: aviso al correo ANTERIOR (solo si estaba confirmada o la cuenta ya
 * estaba activada).
 *
 * Qué sirve de verdad si la persona no fue: el inicio de sesión es por correo,
 * así que tras el cambio "olvidé mi contraseña" con esta dirección YA NO
 * encuentra la cuenta y no se promete un enlace. Lo que sí funciona es (1) la
 * administración, que escala a la plataforma (solo ella cambia el correo de una
 * cuenta ajena) y (2) cambiar la contraseña desde Mi perfil si la sesión sigue
 * abierta (cierra las demás sesiones).
 */
export function buildEmailChangedPreviousEmail(
  params: EmailChangedPreviousParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'El correo de tu cuenta cambió',
      preheader:
        'Los avisos de tu cuenta de Vigilia ahora llegan a otra dirección.',
      heading: 'El correo de tu cuenta cambió',
      greetingName: params.name,
      paragraphs: [
        'El correo de tu cuenta de Vigilia se cambió. Desde ahora los avisos de tu cuenta llegan a otra dirección y ya no a esta.',
      ],
      details: [
        whenDetail(params),
        { label: 'Nueva dirección', value: params.maskedNewEmail },
      ],
      closing: [
        `Si no fuiste tú, ${ADMINISTRATION_CONTACT} ahora para que recuperen tu cuenta. Si todavía tienes la sesión abierta en Vigilia, entra a Mi perfil y cambia tu contraseña de inmediato.`,
        'Con esta dirección ya no puedes pedir un enlace para restablecer la contraseña, porque la cuenta dejó de usarla.',
      ],
      action: { label: 'Ir a Mi perfil', url: `${ctx.frontendUrl}/my-profile` },
      footerReason:
        'Recibes este aviso de seguridad porque esta dirección estaba asociada a una cuenta de Vigilia.',
    },
    ctx,
  );
}

export interface EmailChangeRequestedParams extends TimedNoticeParams {
  /** Dirección nueva con usuario Y dominio enmascarados (`m•••@g•••.com`). */
  maskedNewEmail: string;
}

/**
 * Correo 6b: aviso a la dirección ACTUAL de que se PIDIÓ cambiar el correo de la
 * cuenta (el cambio todavía no ocurrió). Solo si esa dirección estaba confirmada
 * o la cuenta ya estaba activada.
 *
 * Qué sirve si la persona no fue: hasta que se confirme el enlace de la
 * dirección nueva el correo de la cuenta no cambia, así que el inicio de sesión
 * y "olvidé mi contraseña" siguen funcionando con ESTA dirección: el enlace de
 * restablecer contraseña SÍ sirve. Cambiar la contraseña cancela el cambio
 * pendiente. Tampoco se promete lo que no hay: no dice quién lo pidió ni
 * muestra la dirección nueva completa.
 */
export function buildEmailChangeRequestedEmail(
  params: EmailChangeRequestedParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Se pidió cambiar el correo de tu cuenta',
      preheader:
        'Tu correo no cambia hasta que se confirme la dirección nueva.',
      heading: 'Se pidió cambiar el correo de tu cuenta',
      greetingName: params.name,
      paragraphs: [
        `Se pidió cambiar el correo de tu cuenta de Vigilia a otra dirección. Tu correo no cambia hasta que se abra el enlace que enviamos a la dirección nueva, que vence en ${formatLinkTtl(VERIFICATION_LINK_TTL_HOURS)}.`,
      ],
      details: [
        whenDetail(params),
        { label: 'Dirección nueva', value: params.maskedNewEmail },
      ],
      closing: [
        'Si fuiste tú, abre el enlace que enviamos a la dirección nueva para terminar el cambio.',
        'Si no fuiste tú, cambia tu contraseña ahora: eso cancela el cambio pendiente y cierra las sesiones abiertas. También puedes cancelarlo desde Mi perfil.',
      ],
      action: {
        label: 'Restablecer mi contraseña',
        url: forgotPasswordUrl(ctx),
      },
      footerReason:
        'Recibes este aviso de seguridad porque se pidió cambiar el correo de tu cuenta de Vigilia.',
    },
    ctx,
  );
}

/** Correo 7a: tu cuenta fue deshabilitada (sin motivo). */
export function buildAccountDisabledEmail(
  params: { name: string },
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Tu cuenta fue deshabilitada',
      preheader: 'Ya no puedes iniciar sesión en Vigilia con esta cuenta.',
      heading: 'Tu cuenta fue deshabilitada',
      greetingName: params.name,
      paragraphs: [
        'Tu cuenta de Vigilia fue deshabilitada y ya no puedes iniciar sesión.',
        `Si necesitas más información, ${ADMINISTRATION_CONTACT}.`,
      ],
      footerReason:
        'Recibes este aviso porque cambió el estado de tu cuenta de Vigilia.',
    },
    ctx,
  );
}

/** Correo 7b: tu cuenta fue habilitada de nuevo. */
export function buildAccountEnabledEmail(
  params: { name: string },
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Tu cuenta fue habilitada de nuevo',
      preheader: 'Ya puedes volver a iniciar sesión en Vigilia.',
      heading: 'Tu cuenta fue habilitada de nuevo',
      greetingName: params.name,
      paragraphs: [
        'Tu cuenta de Vigilia volvió a estar habilitada. Ya puedes iniciar sesión.',
        `Si no esperabas este cambio, ${ADMINISTRATION_CONTACT}.`,
      ],
      action: { label: 'Iniciar sesión', url: `${ctx.frontendUrl}/auth/login` },
      footerReason:
        'Recibes este aviso porque cambió el estado de tu cuenta de Vigilia.',
    },
    ctx,
  );
}

export interface AccountDataErasedParams {
  name: string;
  /** La foto de perfil sigue en el almacenamiento y se borrará en las próximas horas. */
  photosPending: boolean;
}

/**
 * Correo 8: tus datos fueron eliminados (último correo a esa dirección).
 *
 * Solo afirma lo que es cierto: la anonimización borra nombre, correo,
 * teléfono, RUT, credenciales, vehículos y registro de rostro de la cuenta, y
 * la foto de perfil salvo que su borrado remoto falle (`photosPending`, que la
 * retención reintenta). Los registros históricos (visitas, auditoría) se
 * conservan por un plazo limitado con los datos personales ocultos o
 * parcialmente ocultos: la auditoría guarda el correo, RUT y teléfono
 * enmascarados, así que NO se dice que "se eliminó todo".
 */
export function buildAccountDataErasedEmail(
  params: AccountDataErasedParams,
  ctx: MailContext,
): RenderedEmail {
  const photo = params.photosPending
    ? 'Tu foto de perfil se elimina en las próximas horas.'
    : 'Tu foto de perfil también se eliminó.';
  return renderEmail(
    {
      subject: 'Tus datos fueron eliminados de Vigilia',
      preheader:
        'Eliminamos los datos de tu cuenta. Este es el último correo que recibirás.',
      heading: 'Tus datos fueron eliminados',
      greetingName: params.name,
      paragraphs: [
        'Eliminamos de tu cuenta de Vigilia tu nombre, tu correo, tu teléfono, tu RUT, tu acceso, tus vehículos registrados y tu registro de rostro, si lo tenías.',
        photo,
        'Algunos registros históricos del condominio, como las visitas y la auditoría, se conservan por un plazo limitado, con tus datos personales ocultos o parcialmente ocultos.',
        'Este es el último correo que recibirás de Vigilia en esta dirección.',
      ],
      footerReason:
        'Recibes este aviso porque se eliminaron los datos de la cuenta asociada a esta dirección.',
      ifNotYou: `Si crees que esto es un error, ${ADMINISTRATION_CONTACT}.`,
    },
    ctx,
  );
}

/** Correo 9: descargaste una copia de tus datos. */
export function buildDataExportedEmail(
  params: TimedNoticeParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Descargaste una copia de tus datos',
      preheader: 'Se descargó una copia de los datos personales de tu cuenta.',
      heading: 'Descargaste una copia de tus datos',
      greetingName: params.name,
      paragraphs: [
        'Se descargó una copia de los datos personales de tu cuenta de Vigilia. Si fuiste tú, no necesitas hacer nada.',
      ],
      details: [whenDetail(params)],
      closing: ['Si no fuiste tú, cambia tu contraseña ahora.'],
      action: {
        label: 'Restablecer mi contraseña',
        url: forgotPasswordUrl(ctx),
      },
      footerReason:
        'Recibes este aviso de seguridad porque se descargaron los datos de tu cuenta de Vigilia.',
    },
    ctx,
  );
}

/**
 * Correo 10: la solicitud para unirte a un hogar no fue aprobada. Va a una
 * dirección que escribió OTRA persona y que quizá no sea de quien se cree:
 * texto fijo, sin nombres (ni del invitado ni de quien invitó), sin datos del
 * hogar, sin motivo y sin decir si la dirección tiene una cuenta.
 */
export function buildHouseholdRequestNotApprovedEmail(
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Tu solicitud para unirte a un hogar no fue aprobada',
      preheader:
        'La administración no aprobó la solicitud para sumarte a un hogar.',
      heading: 'Tu solicitud no fue aprobada',
      paragraphs: [
        'Hola,',
        'Una solicitud para sumarte a un hogar en Vigilia con esta dirección no fue aprobada por la administración del condominio. No necesitas hacer nada.',
        'Si crees que es un error, habla con quien te invitó.',
      ],
      footerReason:
        'Recibes este correo porque alguien indicó esta dirección al pedir sumarte a un hogar en Vigilia.',
    },
    ctx,
  );
}

/** Correo 11a: autorizaste el registro de tu rostro. */
export function buildFaceConsentGrantedEmail(
  params: TimedNoticeParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Autorizaste el registro de tu rostro',
      preheader: 'Puedes revocar esta autorización cuando quieras.',
      heading: 'Autorizaste el registro de tu rostro',
      greetingName: params.name,
      paragraphs: [
        'Autorizaste a Vigilia a registrar tu rostro. Se compara con el de las personas que cruzan el acceso peatonal de tu condominio; el resultado solo lo ve la administración y no abre puertas ni decide nada por sí solo.',
        'Puedes revocar esta autorización cuando quieras en Mi perfil, sección Reconocimiento en el acceso. Al revocarla, tu registro se elimina.',
      ],
      details: [whenDetail(params)],
      action: { label: 'Ir a Mi perfil', url: `${ctx.frontendUrl}/my-profile` },
      footerReason:
        'Recibes este aviso porque se registró tu autorización para el reconocimiento facial en Vigilia.',
      ifNotYou: `Si no fuiste tú, revoca la autorización en Mi perfil y ${ADMINISTRATION_CONTACT}.`,
    },
    ctx,
  );
}

/** Quién o qué eliminó el registro de rostro. */
export type FaceConsentRevokedBy = 'self' | 'administration' | 'expired';

const FACE_REVOKED_REASON: Record<FaceConsentRevokedBy, string> = {
  self: 'Eliminaste tu registro de rostro de Vigilia.',
  administration:
    'La administración de tu condominio eliminó tu registro de rostro.',
  expired:
    'Eliminamos tu registro de rostro de Vigilia porque pasó el plazo máximo sin actividad registrada.',
};

export interface FaceConsentRevokedParams extends TimedNoticeParams {
  by: FaceConsentRevokedBy;
}

/** Correo 11b: tu registro de rostro fue eliminado. */
export function buildFaceConsentRevokedEmail(
  params: FaceConsentRevokedParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Tu registro de rostro fue eliminado',
      preheader: 'Puedes volver a registrarte cuando quieras.',
      heading: 'Tu registro de rostro fue eliminado',
      greetingName: params.name,
      paragraphs: [
        FACE_REVOKED_REASON[params.by],
        'Puedes volver a registrarte cuando quieras en Mi perfil, sección Reconocimiento en el acceso.',
      ],
      details: [whenDetail(params)],
      action: { label: 'Ir a Mi perfil', url: `${ctx.frontendUrl}/my-profile` },
      footerReason:
        'Recibes este aviso porque cambió el estado de tu registro de rostro en Vigilia.',
      ifNotYou:
        params.by === 'self'
          ? `Si no fuiste tú, ${ADMINISTRATION_CONTACT}.`
          : undefined,
    },
    ctx,
  );
}
