import { Module } from '@nestjs/common';
import { FaceIdentificationRecorder } from './face-identification.recorder';
import { FaceIdentificationRepository } from './face-identification.repository';

/**
 * Guarda la identificación facial en sombra de un paso peatonal. Módulo
 * mínimo (solo la base de datos) para que `PedestrianPassagesModule` pueda
 * importarlo sin arrastrar el resto de la biometría.
 */
@Module({
  providers: [FaceIdentificationRepository, FaceIdentificationRecorder],
  exports: [FaceIdentificationRecorder, FaceIdentificationRepository],
})
export class FaceIdentificationModule {}
