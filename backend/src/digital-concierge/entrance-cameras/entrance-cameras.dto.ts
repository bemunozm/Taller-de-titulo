import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';
import { HubType } from '../../hub/entities/hub.entity';
import { MAX_ENTRANCE_CAMERAS } from './entrance-cameras.service';

/** Body of `PUT /concierge/entrance-cameras/:kioskId`. */
export class UpdateEntranceCamerasDto {
  @ApiProperty({
    description: `Ids de las cámaras de la entrada, en el orden en que el residente las verá (la primera se abre sola). Hasta ${MAX_ENTRANCE_CAMERAS}; vacío = sin video en la llamada.`,
    type: [String],
    format: 'uuid',
    maxItems: MAX_ENTRANCE_CAMERAS,
  })
  @IsArray()
  @ArrayMaxSize(MAX_ENTRANCE_CAMERAS)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  cameraIds: string[];
}

/** Swagger of `EntranceCamera`. */
export class EntranceCameraDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  name: string;
}

/** Swagger of `EntranceCameraKiosk`. */
export class EntranceCameraKioskDto {
  @ApiProperty({ format: 'uuid', description: 'Id del kiosco (Hub.id)' })
  id: string;

  @ApiProperty({ enum: [HubType.WEB_KIOSK, HubType.VIRTUAL_KIOSK] })
  type: HubType;

  @ApiProperty()
  location: string;

  @ApiProperty()
  active: boolean;

  @ApiProperty({ type: [String], format: 'uuid' })
  cameraIds: string[];
}

/** Swagger of `EntranceCamerasOverview`. */
export class EntranceCamerasOverviewDto {
  @ApiProperty({ type: [EntranceCameraKioskDto] })
  kiosks: EntranceCameraKioskDto[];

  @ApiProperty({
    type: [EntranceCameraDto],
    description: 'Cámaras activas del condominio para elegir',
  })
  cameras: EntranceCameraDto[];
}
