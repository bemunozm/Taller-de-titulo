import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { UsersModule } from '../users/users.module';
import { WorkersModule } from '../workers/workers.module';
import { BiometricsController } from './biometrics.controller';
import { FaceAnalysisLimiter } from './face-analysis-limiter';
import { BiometricsRepository } from './biometrics.repository';
import { BiometricsService } from './biometrics.service';
import { BiometricConsent } from './entities/biometric-consent.entity';
import { FaceEnrollment } from './entities/face-enrollment.entity';

/**
 * Consentimiento biométrico y enrolamiento del rostro del residente
 * (docs/modulos/biometria.md, contracts/biometrics.json). El almacenamiento
 * (`StorageService`, `MediaService`) es global.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([BiometricConsent, FaceEnrollment]),
    // User: repositorio de AuthGuard/AuthorizationGuard.
    UsersModule,
    AuditModule,
    // Análisis de rostro (`WorkerNotifierService.analyzeFace`).
    WorkersModule,
  ],
  controllers: [BiometricsController],
  providers: [BiometricsRepository, BiometricsService, FaceAnalysisLimiter],
})
export class BiometricsModule {}
