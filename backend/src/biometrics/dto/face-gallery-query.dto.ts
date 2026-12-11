import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { FACE_MODEL_MAX_LENGTH } from '../biometrics.constants';
import { GALLERY_VERSION_MAX_LENGTH } from '../face-identification.constants';

/** Query de `GET /workers/face-gallery`. Las claves desconocidas responden 400. */
export class FaceGalleryQueryDto {
  @ApiProperty({
    description:
      'Modelo de rostro del worker: solo se entregan poses registradas con ESE modelo, exactamente',
    maxLength: FACE_MODEL_MAX_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(FACE_MODEL_MAX_LENGTH)
  model: string;

  @ApiPropertyOptional({
    description:
      'Versión de la galería que el worker ya tiene: si coincide con la vigente se responde { unchanged: true } sin vectores',
    maxLength: GALLERY_VERSION_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(GALLERY_VERSION_MAX_LENGTH)
  version?: string;
}
