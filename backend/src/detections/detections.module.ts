import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PlateDetection } from './entities/plate-detection.entity';
import { AccessAttempt } from './entities/access-attempt.entity';
import { VehiclePassage } from './entities/vehicle-passage.entity';
import { VehiclePassagesService } from './vehicle-passages.service';
import { VehicleCrossingsModule } from './vehicle-crossings.module';
import { OpenConfirmationRecorder } from './open-confirmation.recorder';
import { Camera } from '../cameras/entities/camera.entity';
import { DetectionsService } from './detections.service';
import { DetectionsController } from './detections.controller';
import { VehicleCrossingsController } from './vehicle-crossings.controller';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { VisitsModule } from '../visits/visits.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { HubModule } from '../hub/hub.module';
import { GateSafetyModule } from '../gate-safety/gate-safety.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [
    // `Camera` se agrega (tarea #19, docs/modulos/auth-multitenant.md §7) para
    // resolver el `organizationId` de la cámara asociada a cada detección
    // (resource-derived — el worker LPR no manda sesión de usuario). Solo se
    // usa read-only vía repository, no se importa CamerasModule completo para
    // evitar acoplar módulos.
    TypeOrmModule.forFeature([
      PlateDetection,
      AccessAttempt,
      VehiclePassage,
      Camera,
    ]),
    VehiclesModule,
    NotificationsModule,
    UsersModule,
    HubModule,
    VehicleCrossingsModule,
    // Interlock con la puerta peatonal para la apertura automática por patente.
    GateSafetyModule,
    // Búsquedas en el historial de accesos (ver AuditSearchRecorder).
    AuditModule,
    forwardRef(() => VisitsModule),
  ],
  providers: [
    DetectionsService,
    VehiclePassagesService,
    OpenConfirmationRecorder,
  ],
  controllers: [DetectionsController, VehicleCrossingsController],
  exports: [DetectionsService, VehicleCrossingsModule],
})
export class DetectionsModule {}
