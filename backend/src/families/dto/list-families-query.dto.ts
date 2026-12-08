import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PagedQueryDto } from '../../common/validation/paged-query.dto';

export const FAMILY_LIST_STATUSES = [
  'all',
  'with-unit',
  'without-unit',
  'inactive',
  'deleted',
] as const;
export type FamilyListStatus = (typeof FAMILY_LIST_STATUSES)[number];

/** `GET /families?search=&status=&page=&limit=`. */
export class ListFamiliesQueryDto extends PagedQueryDto {
  @ApiPropertyOptional({
    enum: FAMILY_LIST_STATUSES,
    default: 'all',
    description:
      'all = no eliminadas; with-unit / without-unit = por unidad asignada; inactive = desactivadas; deleted = eliminadas (restaurables)',
  })
  @IsOptional()
  @IsIn(FAMILY_LIST_STATUSES, {
    message: `El estado debe ser uno de: ${FAMILY_LIST_STATUSES.join(', ')}`,
  })
  status?: FamilyListStatus;
}

/** `GET /families/available-users?search=&limit=`: candidatos a miembro. */
export class AvailableUsersQueryDto {
  @ApiPropertyOptional({
    description:
      'Busca por nombre; con permiso para ver el detalle de usuarios (users.update) también por correo o RUT.',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && /^\d+$/.test(value)
      ? Number.parseInt(value, 10)
      : value,
  )
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}
