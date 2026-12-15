import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDefined,
  IsObject,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { LprDirectionLineDto } from './lpr-settings.dto';

/**
 * Body de `PATCH /cameras/:id/guardian-passage-line` (bitácora peatonal del
 * Guardián). `passageLine` es OBLIGATORIO en el body: un objeto línea o `null`
 * (quita la línea y la cámara deja de llevar bitácora). Un body `{}` se
 * rechaza (no se confunde "olvidé el campo" con "quítala").
 *
 * La línea reutiliza `LprDirectionLineDto` (la misma validación que
 * `lprSettings.directionLine`; contrato `contracts/direction-line.cases.json`):
 * coordenadas 0..1 ESTRICTAS, largo mínimo 0,05 y `exitSide` obligatorio.
 * Las propiedades desconocidas se rechazan (whitelist + forbidNonWhitelisted
 * del ValidationPipe global).
 */
export class UpdateGuardianPassageLineDto {
  @ApiProperty({
    type: () => LprDirectionLineDto,
    nullable: true,
    description:
      'Línea de paso sobre la puerta (coordenadas 0..1, largo >= 0.05; exitSide = lado que queda AFUERA del condominio) o null para quitarla',
    example: {
      from: { x: 0.3, y: 0.6 },
      to: { x: 0.7, y: 0.6 },
      exitSide: 'left',
    },
  })
  // `null` pasa sin más validadores; `undefined` (campo ausente) sí valida
  // y cae en `IsDefined`.
  @ValidateIf((_object: unknown, value: unknown) => value !== null)
  @IsDefined({ message: 'passageLine es obligatorio (una línea o null)' })
  @IsObject({ message: 'passageLine debe ser un objeto línea o null' })
  @ValidateNested()
  @Type(() => LprDirectionLineDto)
  passageLine: LprDirectionLineDto | null;
}
