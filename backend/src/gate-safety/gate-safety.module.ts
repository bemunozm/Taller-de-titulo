import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Camera } from '../cameras/entities/camera.entity';
import { User } from '../users/entities/user.entity';
import { GateSafetyController } from './gate-safety.controller';
import { GateSafetyService } from './gate-safety.service';

/**
 * Interlock portón vehicular / puerta peatonal. `GateSafetyService` guarda la
 * señal en memoria, así que debe haber UNA sola instancia del módulo (Nest ya
 * lo garantiza: los demás módulos lo importan, no lo redeclaran).
 */
@Module({
  // User: repositorio de AuthGuard/AuthorizationGuard (`GET /gate-safety/status`).
  imports: [TypeOrmModule.forFeature([Camera, User]), ConfigModule],
  controllers: [GateSafetyController],
  providers: [GateSafetyService],
  exports: [GateSafetyService],
})
export class GateSafetyModule {}
