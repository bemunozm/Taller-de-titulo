import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MediamtxService } from './mediamtx.service';
import { MediamtxController } from './mediamtx.controller';
import { MediamtxAuthController } from './auth/mediamtx-auth.controller';
import { MediamtxAuthService } from './auth/mediamtx-auth.service';
import { Camera } from '../cameras/entities/camera.entity';
import { User } from '../users/entities/user.entity';
import { DirectCallStateModule } from '../digital-concierge/direct-call/direct-call-state.module';

/**
 * Fase 4 · P6.M (D14): además del cliente de la Control API, el módulo
 * expone el endpoint interno de autorización de MediaMTX
 * (`MediamtxAuthController`, lee `Camera` por repositorio para no depender de
 * `CamerasModule`, que importa este módulo) y protege `GET /mediamtx/health`
 * con `AuthGuard` + `AuthorizationGuard` (necesitan el repositorio de `User`).
 */
@Module({
  // DirectCallStateModule: the auth hook accepts direct-call paths only while
  // the call is live (dependency-free registry, no cycle with the concierge).
  imports: [
    HttpModule,
    TypeOrmModule.forFeature([Camera, User]),
    DirectCallStateModule,
  ],
  providers: [MediamtxService, MediamtxAuthService],
  controllers: [MediamtxController, MediamtxAuthController],
  exports: [MediamtxService],
})
export class MediamtxModule {}
