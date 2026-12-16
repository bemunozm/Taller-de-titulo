import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { MailModule } from '../mail/mail.module';
import { UsersModule } from '../users/users.module';
import { WorkersModule } from '../workers/workers.module';
import { BiometricsController } from './biometrics.controller';
import { FaceAnalysisLimiter } from './face-analysis-limiter';
import { BiometricsRepository } from './biometrics.repository';
import { BiometricsService } from './biometrics.service';
import { BiometricConsent } from './entities/biometric-consent.entity';
import { FaceEnrollment } from './entities/face-enrollment.entity';
import { FaceIdentification } from './entities/face-identification.entity';
import { FaceCameraLearningRepository } from './face-camera-learning.repository';
import { FaceCameraLearningService } from './face-camera-learning.service';
import { FaceDerivedRepository } from './face-derived.repository';
import { FaceDerivedService } from './face-derived.service';
import { FaceGalleryController } from './face-gallery.controller';
import { FaceGalleryService } from './face-gallery.service';
import { FaceIdentificationModule } from './face-identification.module';
import { FaceReviewController } from './face-review.controller';
import { FaceReviewRepository } from './face-review.repository';
import { FaceReviewService } from './face-review.service';

/**
 * Consentimiento biométrico y enrolamiento del rostro del residente, y su uso
 * en SOMBRA (galería del worker y revisión por la administración):
 * docs/modulos/biometria.md, contracts/biometrics.json. El almacenamiento
 * (`StorageService`, `MediaService`) es global.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      BiometricConsent,
      FaceEnrollment,
      FaceIdentification,
    ]),
    // User: repositorio de AuthGuard/AuthorizationGuard.
    UsersModule,
    AuditModule,
    // Avisos de autorización y eliminación del registro de rostro.
    MailModule,
    // Análisis de rostro (`WorkerNotifierService.analyzeFace`).
    WorkersModule,
    // Guardado de la identidad que manda el worker con cada paso.
    FaceIdentificationModule,
  ],
  controllers: [
    BiometricsController,
    FaceReviewController,
    // `GET /workers/face-gallery`: el ÚNICO camino por el que un vector sale.
    FaceGalleryController,
  ],
  providers: [
    BiometricsRepository,
    BiometricsService,
    FaceAnalysisLimiter,
    FaceCameraLearningRepository,
    FaceCameraLearningService,
    FaceDerivedRepository,
    FaceDerivedService,
    FaceGalleryService,
    FaceReviewRepository,
    FaceReviewService,
  ],
})
export class BiometricsModule {}
