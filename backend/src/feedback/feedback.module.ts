import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MailModule } from '../mail/mail.module';
import { UsersModule } from '../users/users.module';
import { FeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';

/**
 * "Enviar comentarios": un comentario de cualquier usuario con sesión sale por
 * correo al equipo de la plataforma (`FEEDBACK_EMAIL_TO`). Sin tablas: no se
 * guarda nada. `UsersModule` aporta el repositorio de `User` que usa `AuthGuard`
 * y la lectura del nombre del condominio.
 */
@Module({
  imports: [ConfigModule, MailModule, UsersModule],
  controllers: [FeedbackController],
  providers: [FeedbackService],
})
export class FeedbackModule {}
