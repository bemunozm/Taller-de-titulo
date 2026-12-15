import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  PayloadTooLargeException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Observable } from 'rxjs';
import { singleFileLimits } from '../common/upload/multipart-limits';
import { ENROLLMENT_MAX_UPLOAD_BYTES } from './biometrics.constants';

/**
 * Recibe el campo `file` de `POST /biometrics/me/enrollments` en memoria (la
 * foto nunca toca el disco) con tope de 2 MB. multer responde 413 al superar
 * el tope; el contrato del endpoint dice 400 para todo archivo inválido, así
 * que se traduce.
 */
export class FaceUploadInterceptor extends FileInterceptor('file', {
  storage: memoryStorage(),
  // Un archivo y TRES campos de texto cortos (`pose`, y `clientYaw` /
  // `clientPitch` para calibrar la guía): nada más se lee.
  limits: singleFileLimits({
    fileSize: ENROLLMENT_MAX_UPLOAD_BYTES,
    fields: 3,
    fieldSize: 32,
    fieldNameSize: 16,
  }),
}) {
  override async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    try {
      return await super.intercept(context, next);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) {
        throw new BadRequestException('La imagen no puede exceder los 2 MB');
      }
      throw error;
    }
  }
}
