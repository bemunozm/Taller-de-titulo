import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AnomalyEvent } from '../anomalies/entities/anomaly-event.entity';
import { AuditModule } from '../audit/audit.module';
import { CamerasModule } from '../cameras/cameras.module';
import { Camera } from '../cameras/entities/camera.entity';
import { DashboardModule } from '../dashboard/dashboard.module';
import { AccessAttempt } from '../detections/entities/access-attempt.entity';
import { ConciergeSession } from '../digital-concierge/entities/concierge-session.entity';
import { Family } from '../families/entities/family.entity';
import { FamiliesModule } from '../families/families.module';
import { GateSafetyModule } from '../gate-safety/gate-safety.module';
import { HubModule } from '../hub/hub.module';
import { UnitsModule } from '../units/units.module';
import { User } from '../users/entities/user.entity';
import { UsersModule } from '../users/users.module';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { Visit } from '../visits/entities/visit.entity';
import { HomeAdminService } from './home-admin.service';
import { HomeResidentService } from './home-resident.service';
import { HomeController } from './home.controller';

/**
 * Resúmenes de Inicio (`GET /home/admin`, `GET /home/resident`). Compone
 * servicios existentes (métricas, estado de cámaras, módulos de acceso,
 * auditoría, conteos de unidades/familias/cuentas) sin tocar `/dashboard/*`.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Visit,
      Vehicle,
      Camera,
      AccessAttempt,
      AnomalyEvent,
      ConciergeSession,
      Family,
      User,
    ]),
    DashboardModule,
    CamerasModule,
    HubModule,
    GateSafetyModule,
    AuditModule,
    UnitsModule,
    FamiliesModule,
    UsersModule,
  ],
  controllers: [HomeController],
  providers: [HomeAdminService, HomeResidentService],
})
export class HomeModule {}
