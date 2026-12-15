import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MAX_SEARCH_LENGTH } from '../utils/like-pattern.util';

/** Tamaño de página por defecto y tope de los listados de administración. */
export const DEFAULT_PAGE_LIMIT = 25;
export const MAX_PAGE_LIMIT = 100;
/**
 * Tope de `page`: con `limit` 100 el OFFSET máximo es 10 000 000, que cabe en
 * un entero de Postgres. Sin tope, `page=9999999999999` llegaba al OFFSET y
 * respondía 500 en vez de 400.
 */
export const MAX_PAGE = 100_000;

function toInteger({ value }: { value: unknown }): unknown {
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return Number.parseInt(value, 10);
  }
  return value;
}

/**
 * Query común de los listados de administración (Unidades, Familias,
 * Usuarios): búsqueda de texto y paginación por página. El filtro de estado
 * lo define cada módulo.
 */
export class PagedQueryDto {
  @ApiPropertyOptional({
    description:
      'Texto a buscar (se escapan los comodines; máx. 100 caracteres)',
    maxLength: MAX_SEARCH_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH_LENGTH)
  search?: string;

  @ApiPropertyOptional({
    description: 'Página (desde 1)',
    minimum: 1,
    maximum: MAX_PAGE,
    default: 1,
  })
  @IsOptional()
  @Transform(toInteger)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  page?: number;

  @ApiPropertyOptional({
    description: 'Elementos por página',
    minimum: 1,
    maximum: MAX_PAGE_LIMIT,
    default: DEFAULT_PAGE_LIMIT,
  })
  @IsOptional()
  @Transform(toInteger)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_LIMIT)
  limit?: number;
}

/** `{ page, limit, offset }` con los valores por defecto aplicados. */
export function resolvePaging(query: PagedQueryDto): {
  page: number;
  limit: number;
  offset: number;
} {
  const page = query.page ?? 1;
  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  return { page, limit, offset: (page - 1) * limit };
}
