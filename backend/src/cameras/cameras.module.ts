import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CamerasService } from './cameras.service';
import { WorkerNotifierService } from 'src/workers/worker-notifier.service';
import { CamerasController } from './cameras.controller';
import { Camera } from './entities/camera.entity';
import { Role } from 'src/roles/entities/role.entity';
import { CameraViewGuard } from './guards/camera-view.guard';
import { MediamtxModule } from 'src/mediamtx/mediamtx.module';
import { AuthModule } from 'src/auth/auth.module';
import { UsersModule } from 'src/users/users.module';
import { MediamtxSyncService } from './mediamtx-sync.service';
import { LprAccessConfigWarner } from './lpr-access-config.warner';
import { CameraStatusService } from './camera-status.service';
import { PlateReaderMonitor } from './plate-reader-monitor.service';
import { VisionFleetMonitor } from './vision-fleet-monitor.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { VehicleCrossingsModule } from '../detections/vehicle-crossings.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Camera, Role]),
    MediamtxModule,
    AuthModule,
    UsersModule,
    // Aviso `camera.down` (lector de patentes detenido).
    NotificationsModule,
    // Recálculo de cruces al encender `countsTraffic`.
    VehicleCrossingsModule,
  ],
  controllers: [CamerasController],
  // Fase 4 · P6.M: MediamtxSyncService re-registra las cámaras al arrancar y
  // cuando MediaMTX se reinicia (sus paths viven en memoria).
  providers: [
    CamerasService,
    CameraStatusService,
    CameraViewGuard,
    WorkerNotifierService,
    MediamtxSyncService,
    LprAccessConfigWarner,
    PlateReaderMonitor,
    VisionFleetMonitor,
  ],
  exports: [
    CameraViewGuard,
    CamerasService,
    WorkerNotifierService,
    CameraStatusService,
  ],
})
export class CamerasModule {}
