import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateUserDto } from './create-user.dto';
import {
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { USER_AGE_MAX, USER_AGE_MIN } from './create-user.dto';

/**
 * Body de `PATCH /users/:id` (todo opcional). `phone`, `age` y `familyId`
 * aceptan `null` para VACIAR el dato (`familyId` también `""`): se declaran
 * aparte de `PartialType(CreateUserDto)` para que el tipo admita `null`.
 */
export class UpdateUserDto extends PartialType(
  OmitType(CreateUserDto, [
    'password',
    'emailVerified',
    'phone',
    'age',
  ] as const),
) {
  @ApiProperty({
    description: 'Teléfono del usuario. `null` lo quita.',
    example: '+56912345678',
    maxLength: 15,
    type: 'string',
    nullable: true,
    required: false,
  })
  @IsOptional()
  @IsString({ message: 'El teléfono debe ser una cadena de texto' })
  @MaxLength(15, { message: 'El teléfono no puede exceder los 15 caracteres' })
  phone?: string | null;

  @ApiProperty({
    description: `Edad del usuario (${USER_AGE_MIN}-${USER_AGE_MAX}). \`null\` la quita.`,
    example: 22,
    minimum: USER_AGE_MIN,
    maximum: USER_AGE_MAX,
    type: 'integer',
    nullable: true,
    required: false,
  })
  @IsOptional()
  @IsInt({ message: 'La edad debe ser un número entero' })
  @Min(USER_AGE_MIN, { message: `La edad mínima es ${USER_AGE_MIN} años` })
  @Max(USER_AGE_MAX, { message: `La edad máxima es ${USER_AGE_MAX} años` })
  age?: number | null;

  @ApiProperty({
    description: 'IDs de los roles a asignar al usuario',
    example: ['role-uuid-123', 'role-uuid-456'],
    type: [String],
    required: false,
  })
  @IsArray({ message: 'Los roles deben ser un array de IDs' })
  @IsUUID('all', { each: true, message: 'Cada rol debe ser un ID válido' })
  @IsOptional()
  roleIds?: string[];

  @ApiProperty({
    description:
      'ID de la familia a la que pertenece el usuario (opcional; null o "" la quita). Debe ser del condominio del usuario.',
    example: 'family-uuid-123',
    type: 'string',
    nullable: true,
    required: false,
  })
  @ValidateIf((_dto: unknown, value: unknown) => value !== '')
  @IsUUID('all', { message: 'El ID de familia debe ser un ID válido' })
  @IsOptional()
  familyId?: string | null;
}
