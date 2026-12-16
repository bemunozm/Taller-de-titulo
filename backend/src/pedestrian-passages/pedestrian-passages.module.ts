import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FaceIdentificationModule } from '../biometrics/face-identification.module';
import { Camera } from '../cameras/entities/camera.entity';
import { User } from '../users/entities/user.entity';
import { PedestrianPassage } from './entities/pedestrian-passage.entity';
import { PedestrianPassageFaceShot } from './entities/pedestrian-passage-face-shot.entity';
import { PedestrianPassagesController } from './pedestrian-passages.controller';
import { PedestrianPassagesService } from './pedestrian-passages.service';

/**
 * Bitácora peatonal del Guardián. A propósito NO importa `AnomaliesModule`
 * ni `NotificationsModule`: un paso no pasa por la IA ni por WebSocket.
 */
@Module({
  imports: [
    // User: repositorio de AuthGuard/AuthorizationGuard (lecturas con sesión
    // humana, igual que `AnomaliesModule`).
    TypeOrmModule.forFeature([
      PedestrianPassage,
      PedestrianPassageFaceShot,
      Camera,
      User,
    ]),
    // Guarda la identidad en sombra que el worker manda con el paso (tabla
    // aparte; las lecturas de pasos nunca la tocan).
    FaceIdentificationModule,
  ],
  controllers: [PedestrianPassagesController],
  providers: [PedestrianPassagesService],
})
export class PedestrianPassagesModule {}
