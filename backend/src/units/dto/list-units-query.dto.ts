import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { PagedQueryDto } from '../../common/validation/paged-query.dto';

export const UNIT_LIST_STATUSES = [
  'all',
  'occupied',
  'available',
  'inactive',
  'deleted',
] as const;
export type UnitListStatus = (typeof UNIT_LIST_STATUSES)[number];

/** `GET /units?search=&status=&page=&limit=`. */
export class ListUnitsQueryDto extends PagedQueryDto {
  @ApiPropertyOptional({
    enum: UNIT_LIST_STATUSES,
    default: 'all',
    description:
      'all = no eliminadas; occupied = activa con familia activa; available = activa sin familia; inactive = desactivada; deleted = eliminadas (restaurables)',
  })
  @IsOptional()
  @IsIn(UNIT_LIST_STATUSES, {
    message: `El estado debe ser uno de: ${UNIT_LIST_STATUSES.join(', ')}`,
  })
  status?: UnitListStatus;
}
