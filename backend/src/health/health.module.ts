import { Module } from '@nestjs/common';
import { GracefulShutdownService } from './graceful-shutdown.service';
import { HealthController } from './health.controller';

/** Salud del servicio y apagado ordenado del servidor HTTP. */
@Module({
  controllers: [HealthController],
  providers: [GracefulShutdownService],
})
export class HealthModule {}
