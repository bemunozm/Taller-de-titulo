import { ArrayMaxSize, IsString, IsOptional, IsNumber, IsArray, IsBoolean, IsIn, IsInt, IsObject, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

import { MAX_EPOCH_MS } from './create-vehicle-crossing.dto';
import {
  PASSAGE_DIRECTION_SOURCES,
  PASSAGE_DIRECTIONS,
  type PassageDirection,
  type PassageDirectionSource,
} from '../vehicle-passage-direction';

export const PLATE_DIRECTIONS = PASSAGE_DIRECTIONS;
export type PlateDirection = PassageDirection;

/**
 * Tope de `meta.track.vehicle_ids`. El worker lo recorta al mismo largo
 * (`MAX_VEHICLE_RAW_IDS_META` en `lpr/processor/plate_tracker.py`): la
 * validación rechaza campos desconocidos, así que el contrato va en ambos lados.
 */
export const META_TRACK_VEHICLE_IDS_MAX = 64;

/** Resumen del seguimiento + voto que confirmó la lectura (worker LPR). */
export class MetaTrackDto {
  @IsInt()
  @Min(0)
  @Max(2147483647)
  @ApiProperty({ description: 'Id del track dentro del worker', example: 3 })
  id: number;

  @IsInt()
  @Min(0)
  @Max(10000)
  @ApiProperty({ description: 'Lecturas válidas acumuladas por el track', example: 5 })
  reads: number;

  @IsInt()
  @Min(0)
  @Max(10000)
  @ApiProperty({ description: 'Votos del texto ganador', example: 4 })
  votes: number;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  @ApiProperty({ description: 'Fracción de votos del texto ganador (0-1)', example: 0.8 })
  winner_share: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  @ApiPropertyOptional({ description: 'Id del track del vehículo (ByteTrack) en el worker', example: 7 })
  vehicle_id?: number;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    description: 'El texto ganador se asentó por voto del vehículo (sin esperar el plazo)',
    example: false,
  })
  settled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  @ApiPropertyOptional({ description: 'Id canónico del vehículo en el worker', example: 7 })
  vehicle_uid?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(META_TRACK_VEHICLE_IDS_MAX)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(2147483647, { each: true })
  @ApiPropertyOptional({
    description: 'Ids crudos de ByteTrack que el worker fusionó en este vehículo',
    example: [7, 12],
  })
  vehicle_ids?: number[];
}

/**
 * Instantes del vehículo en el camino de apertura (`meta.timing`, worker LPR;
 * epoch en ms). Contrato: `contracts/plate-track-meta.json` -> `timing`. El
 * DTO rechaza claves desconocidas igual que `meta.track`: una clave que el
 * worker emita y no esté acá devolvería 400 y se perdería la patente.
 */
export class MetaTimingDto {
  @IsInt()
  @Min(0)
  @Max(MAX_EPOCH_MS)
  @ApiProperty({ description: 'Primer cuadro del vehículo dentro de la zona (ms epoch)', example: 1766000000000 })
  firstSeenAt: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_EPOCH_MS)
  @ApiPropertyOptional({ description: 'Despertar del modo reposo que cubrió al vehículo (ms epoch)' })
  wokeAt?: number;

  @IsInt()
  @Min(0)
  @Max(MAX_EPOCH_MS)
  @ApiProperty({ description: 'Primera lectura válida de patente del vehículo (ms epoch)', example: 1766000001200 })
  firstPlateReadAt: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_EPOCH_MS)
  @ApiPropertyOptional({ description: 'Cruce de la línea de la cámara, si ya ocurrió al emitir (ms epoch)' })
  crossedAt?: number;
}

class MetaPlateDto {
  @IsOptional()
  @IsArray()
  @ApiPropertyOptional({ description: 'Bounding box [x1,y1,x2,y2]', example: [10, 20, 100, 60] })
  bbox?: number[];

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({
    description:
      'Recorte de la patente: JPEG en base64 SIN prefijo data: (empieza con /9j/, máx. 3.000.000 caracteres; si no, 400). El backend lo sube a R2 y no lo guarda en la BD.',
    example: '/9j/4AAQSk...',
  })
  snapshot_jpeg_b64?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({
    description:
      'Cuadro completo anotado: JPEG en base64 SIN prefijo data: (máx. 3.000.000 caracteres; si no, 400). El backend lo sube a R2 y no lo guarda en la BD.',
    example: '/9j/4AAQSk...',
  })
  full_frame_jpeg_b64?: string;

  @IsOptional()
  @IsArray()
  @ApiPropertyOptional({ description: 'Confianzas por caracter', example: [0.9, 0.8, 0.95] })
  char_confidences?: any;

  @IsOptional()
  @IsNumber()
  @ApiPropertyOptional({ description: 'Confianza mínima por caracter', example: 0.45 })
  char_conf_min?: number | null;

  @IsOptional()
  @IsNumber()
  @ApiPropertyOptional({ description: 'Media de confianza por caracter', example: 0.85 })
  char_conf_mean?: number | null;

  // timestamp removido - se genera automáticamente en backend con @CreateDateColumn

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({ description: 'Como se realizo la confirmación por frames o segundos en imagen', example: 'frames' })
  confirmed_by?: string;

  @IsOptional()
  @IsIn(PLATE_DIRECTIONS)
  @ApiPropertyOptional({ description: 'Sentido inferido por el worker', enum: PLATE_DIRECTIONS })
  direction?: PlateDirection;

  @IsOptional()
  @IsIn(PASSAGE_DIRECTION_SOURCES)
  @ApiPropertyOptional({
    description: 'De dónde salió la dirección (prioridad: line > motion > camera > width > none)',
    enum: PASSAGE_DIRECTION_SOURCES,
  })
  direction_source?: PassageDirectionSource;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => MetaTrackDto)
  @ApiPropertyOptional({ description: 'Seguimiento + voto que confirmó la lectura', type: MetaTrackDto })
  track?: MetaTrackDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => MetaTimingDto)
  @ApiPropertyOptional({ description: 'Instantes del vehículo (aparición, 1.ª lectura, cruce) para las métricas de tiempo de respuesta', type: MetaTimingDto })
  timing?: MetaTimingDto;
}


export class CreatePlateDetectionDto {
  @IsString()
  @ApiProperty({ description: 'ID de la cámara que generó la detección', example: 'cam-prueba-1' })
  cameraId: string;

  @IsString()
  @MaxLength(16)
  @ApiProperty({ description: 'Patente detectada (normalizada)', example: 'ABC123' })
  plate: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  @ApiPropertyOptional({ description: 'Texto de la patente tal como salió del OCR', example: 'A8C123' })
  plate_raw?: string;

  @IsOptional()
  @IsNumber()
  @ApiPropertyOptional({ description: 'Confianza del detector (0.0-1.0)', example: 0.92 })
  det_confidence?: number;

  @IsOptional()
  @IsNumber()
  @ApiPropertyOptional({ description: 'Confianza del OCR (0.0-1.0)', example: 0.95 })
  ocr_confidence?: number;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({
    deprecated: true,
    description:
      'DEPRECADO e ignorado: se acepta solo para que un worker anterior no reciba 400 durante el despliegue (un 400 pierde la lectura). No se valida el contenido, no se guarda y no se devuelve. Los cuadros viajan en meta.full_frame_jpeg_b64.',
  })
  full_frame_path?: string;

  @IsOptional()
  @IsNumber()
  @ApiPropertyOptional({ 
    description: 'Timestamp de detección desde el LPR en milisegundos desde epoch (para cálculo preciso de tiempo de respuesta)', 
    example: 1733850000000 
  })
  detectionTimestamp?: number;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => MetaPlateDto)
  @ApiPropertyOptional({ description: 'Campo libre para meta/información adicional', type: MetaPlateDto })
  meta?: MetaPlateDto;
}
