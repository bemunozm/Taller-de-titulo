import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDefined,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { PUSH_ENDPOINT_MAX_LENGTH } from '../entities/push-device.entity';

/** `keys` de `PushSubscription.toJSON()`. SENSIBLES: no se devuelven ni se registran. */
export class PushSubscriptionKeysDto {
  @ApiProperty({ description: 'Clave pública del navegador (base64url)' })
  @IsString()
  @MaxLength(128)
  p256dh: string;

  @ApiProperty({ description: 'Secreto de autenticación (base64url)' })
  @IsString()
  @MaxLength(64)
  auth: string;
}

/** Cuerpo de `POST /notifications/push/devices`: lo que devuelve `PushSubscription.toJSON()`. */
export class RegisterPushDeviceDto {
  @ApiProperty({
    description:
      'Endpoint de la suscripción: https y de un servicio de push de navegador conocido (FCM, Mozilla, Apple, Windows)',
  })
  @IsString()
  @MaxLength(PUSH_ENDPOINT_MAX_LENGTH)
  endpoint: string;

  @ApiPropertyOptional({ nullable: true, description: 'Se ignora' })
  @IsOptional()
  @IsNumber()
  expirationTime?: number | null;

  @ApiProperty({ type: PushSubscriptionKeysDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => PushSubscriptionKeysDto)
  keys: PushSubscriptionKeysDto;
}

/** Cuerpo de `POST /notifications/push/devices/current`: el endpoint de ESTE navegador. */
export class CurrentPushDeviceDto {
  @ApiProperty({
    description:
      'Endpoint de la suscripción de este navegador (va en el cuerpo, nunca en la URL)',
  })
  @IsString()
  @MaxLength(PUSH_ENDPOINT_MAX_LENGTH)
  endpoint: string;
}
