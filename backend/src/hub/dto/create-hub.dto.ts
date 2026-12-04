import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsUUID,
  IsEnum,
  IsIn,
  MaxLength,
  Matches,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { HubType } from '../entities/hub.entity';
import { HUB_ACCESS_TYPES, type HubAccessType } from '../hub-access-type';

/**
 * Formato de los secrets generados (`randomBytes(32).toString('hex')`, 64 hex).
 * Máximo 72: bcrypt solo usa los primeros 72 bytes del secret, así que un
 * secret más largo tendría un sufijo ignorado (falsa sensación de seguridad).
 */
export const HUB_SECRET_PATTERN = /^[0-9a-fA-F]{64,72}$/;

/** Mínimo de caracteres distintos: rechaza secrets triviales (`aaaa...`, `0101...`). */
const HUB_SECRET_MIN_DISTINCT_CHARS = 8;

@ValidatorConstraint({ name: 'strongHubSecret', async: false })
class StrongHubSecretConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return (
      typeof value === 'string' &&
      HUB_SECRET_PATTERN.test(value) &&
      new Set(value.toLowerCase()).size >= HUB_SECRET_MIN_DISTINCT_CHARS
    );
  }

  /** Nunca cita el valor: es un secreto. */
  defaultMessage(): string {
    return 'hubSecret debe tener entre 64 y 72 caracteres hexadecimales (el formato de los secrets generados) y no puede ser trivial';
  }
}

// Fase 1, Bloque A1.1 (docs/modulos/agente-cerebro.md §7/§11 — H1): antes no
// existía ningún CRUD para provisionar hubs (la columna `Hub.organizationId`
// existía pero nunca se poblaba, y todos los hubs compartían un único
// `HUB_SECRET` global). Este DTO es el body de `POST /hubs`
// (HubsController.provision → HubsService.provision), que genera el secret
// EN EL SERVIDOR (nunca lo recibe del cliente) y lo devuelve UNA SOLA VEZ en
// la respuesta — mismo patrón que `CreateServiceApiKeyDto`/`createApiKey` de
// better-auth (auth.service.ts).
export class CreateHubDto {
  @ApiProperty({
    description:
      'Identificador único y estable del hub físico (lo configura el instalador en el .env de la Raspberry Pi vía HUB_ID)',
    example: 'hub-001',
  })
  @IsString()
  @MaxLength(64)
  @Matches(/^[a-zA-Z0-9-_]+$/, {
    message:
      'hubId solo puede contener letras, números, guiones y guiones bajos',
  })
  hubId: string;

  @ApiProperty({
    description: 'Ubicación física del hub (edificio/panel)',
    example: 'Edificio A - Panel de Calle',
  })
  @IsString()
  @MaxLength(256)
  location: string;

  @ApiPropertyOptional({
    description: 'Descripción u observaciones adicionales del hub',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  description?: string;

  @ApiProperty({
    description:
      'UUID del condominio (organización) al que sirve este hub. "Un hub sirve a UN condominio" (decisión de la tarea) — se resuelve el tenant de la sesión del conserje digital a partir de este campo (ver HubAuthGuard/ConciergeAuthGuard).',
  })
  @IsUUID()
  organizationId: string;

  @ApiPropertyOptional({
    description:
      'Tipo de dispositivo: "physical-hub" (Raspberry Pi con teclado/relés GPIO) o "web-kiosk" (totem web de /digital-concierge, sin control de relés). Default "physical-hub" si se omite (retrocompat).',
    enum: HubType,
    default: HubType.PHYSICAL_HUB,
  })
  @IsOptional()
  @IsEnum(HubType, { message: 'type debe ser "physical-hub" o "web-kiosk"' })
  type?: HubType;

  @ApiPropertyOptional({
    description:
      'Acceso que acciona este hub: "vehicular" (portón ESP32), "pedestrian" (puerta ESP32) o "all" (modo legacy explícito: un hub que maneja ambos accesos, p. ej. la Raspberry Pi). Se guarda en config.accessType. Sin valor, el hub NO recibe órdenes de apertura (fail-closed).',
    enum: HUB_ACCESS_TYPES,
  })
  @IsOptional()
  @IsIn(HUB_ACCESS_TYPES, {
    message: 'accessType debe ser "vehicular", "pedestrian" o "all"',
  })
  accessType?: HubAccessType;

  @ApiPropertyOptional({
    description:
      'Secret YA CONOCIDO del hub (migración a una BD nueva: un módulo ESP32 sellado no puede cambiar su secret). 64 a 72 caracteres hex. Se guarda hasheado y la respuesta NO lo devuelve; nunca se registra en logs ni en auditoría. Sin valor, el backend genera uno y lo muestra una sola vez.',
    writeOnly: true,
  })
  @IsOptional()
  @Validate(StrongHubSecretConstraint)
  hubSecret?: string;
}
