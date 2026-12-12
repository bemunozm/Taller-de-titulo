import { Injectable } from '@nestjs/common';
import { MailService } from '../mail/mail.service';
import { MediaService } from '../storage/media.service';
import { UsersService } from '../users/users.service';

/** Resultado de anonimizar una cuenta deshabilitada. */
export interface DisabledUserAnonymization {
  /** La cuenta ya estaba anonimizada antes de esta llamada. */
  alreadyAnonymized: boolean;
  /** Fotos borradas en Cloudflare R2. */
  picturesDeleted: number;
  /**
   * La foto quedó referenciada: R2 falló al borrarla. La retención la
   * reintenta en su próxima corrida; el resto de la cuenta quedó anonimizada
   * igual.
   */
  picturePending: boolean;
}

/**
 * Fase 4 · P7.R (docs/modulos/privacidad-ley-21719.md §3/§4): anonimiza una
 * cuenta deshabilitada. Primero borra la foto de perfil en Cloudflare R2
 * (por clave, `MediaService`) y después delega en
 * `UsersService.anonymizeDisabledUser` la escritura en la BD; si el borrado
 * remoto falla, la clave se conserva para reintentar (borrarla dejaría el
 * objeto huérfano). Las URLs legacy de Cloudinary (`profilePicture`, `image`)
 * solo se limpian: ya no hay cliente de Cloudinary; sus archivos quedan para
 * limpieza manual. Lo usan la retención (a los RETENTION_DISABLED_USERS_DAYS
 * de la baja) y la supresión inmediata por la administración. R2 responde
 * rápido, así que la supresión también borra en el acto (ya no se difiere).
 */
/** Rondas para reprocesar una cuenta cuya foto cambió durante la anonimización. */
const ANONYMIZE_ROUNDS = 3;

@Injectable()
export class DisabledUserAnonymizer {
  constructor(
    private readonly usersService: UsersService,
    private readonly media: MediaService,
    private readonly mailService: MailService,
  ) {}

  /**
   * 404 si no existe; 409 si la cuenta no está deshabilitada.
   *
   * El aviso "tus datos fueron eliminados" sale solo si ESTA llamada hizo la
   * transición a anonimizada. Por defecto va en segundo plano (no demora la
   * respuesta de una supresión interactiva); `awaitNotice` lo espera, para el
   * barrido de retención: así los avisos salen uno tras otro y no N a la vez.
   */
  async anonymize(
    userId: string,
    options: { awaitNotice?: boolean } = {},
  ): Promise<DisabledUserAnonymization> {
    let alreadyAnonymized: boolean | undefined;
    let picturesDeleted = 0;
    let picturePending = false;
    let transitioned = false;
    // Dirección de la cuenta ANTES de anonimizarla (después ya no existe): solo
    // en memoria, para el aviso de datos eliminados. No se guarda en ninguna parte.
    const noticeRecipient =
      await this.usersService.findErasureNoticeRecipient(userId);
    // Si el traspaso (o una subida) cambió la clave entre la lectura y la
    // anonimización, esa fila NO se anonimiza (sería dejar huérfano el objeto
    // nuevo) y se vuelve a leer: ahora se borra el objeto con su clave actual.
    for (let round = 0; round < ANONYMIZE_ROUNDS; round++) {
      const target = await this.usersService.findAnonymizationTarget(userId);
      alreadyAnonymized ??= target.anonymizedAt !== null;
      let pending = false;
      // Sin cuenta deshabilitada no se borra nada: `anonymizeDisabledUser`
      // responde 409 sin tocar la BD.
      if (target.disabled && target.profilePictureKey) {
        if (await this.media.deleteImage(target.profilePictureKey)) {
          picturesDeleted += 1;
        } else {
          pending = true;
        }
      }
      const outcome = await this.usersService.anonymizeDisabledUser(userId, {
        keepPictures: pending,
        expectedKey: target.profilePictureKey,
      });
      if (outcome !== 'key-changed') {
        picturePending = pending;
        transitioned = outcome === 'anonymized';
        break;
      }
      // Última ronda sin éxito: la retención diaria la reintenta (la cuenta
      // sigue sin anonimizar, con su foto).
      picturePending = true;
    }
    // Anonimización ya confirmada: último correo a la dirección anterior. Solo
    // si esta llamada hizo la transición (no si la cuenta ya estaba anonimizada
    // o la hizo otra llamada al mismo tiempo).
    if (transitioned && noticeRecipient) {
      const notice = this.notifyErased(noticeRecipient, picturePending);
      if (options.awaitNotice) {
        await notice;
      } else {
        void notice;
      }
    }
    return {
      alreadyAnonymized: alreadyAnonymized ?? false,
      picturesDeleted,
      picturePending,
    };
  }

  /** Nunca lanza: un correo que falla no revierte ni interrumpe la anonimización. */
  private async notifyErased(
    recipient: { email: string; name: string },
    photosPending: boolean,
  ): Promise<void> {
    try {
      await this.mailService.accountDataErased(recipient, { photosPending });
    } catch {
      // `MailService` ya registra el tipo de correo y el código de fallo.
    }
  }
}
