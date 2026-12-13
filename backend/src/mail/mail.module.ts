import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getDefaultMailSender } from './mail-sender';
import { MAIL_SENDER, MailService } from './mail.service';

/**
 * Módulo de correo: provee `MailService`, el único servicio que envía correos
 * desde Nest. El remitente SMTP es el del proceso (`getDefaultMailSender`),
 * el mismo que usan los hooks de better-auth, así que hay un solo transporte.
 *
 * Quien necesite enviar un correo importa `MailModule` (no es global).
 */
@Module({
  imports: [ConfigModule],
  providers: [
    { provide: MAIL_SENDER, useFactory: getDefaultMailSender },
    MailService,
  ],
  exports: [MailService],
})
export class MailModule {}
