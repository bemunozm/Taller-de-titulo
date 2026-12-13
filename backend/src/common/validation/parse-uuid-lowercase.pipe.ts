import {
  ArgumentMetadata,
  Injectable,
  ParseUUIDPipe,
  PipeTransform,
} from '@nestjs/common';

/**
 * `ParseUUIDPipe` que además devuelve el UUID en minúsculas.
 *
 * Por qué: el pipe de Nest acepta un UUID con mayúsculas y lo devuelve tal
 * cual, y Postgres lo resuelve igual (el tipo `uuid` ignora la capitalización).
 * Pero el identificador de la sesión (`actor.userId`) sale de la base en
 * minúsculas: una guarda del tipo `id === actor.userId` contra el parámetro
 * crudo de la URL ("soy yo", "no puedes cambiar tus propios roles") se
 * esquivaba escribiendo el propio UUID en mayúsculas. Normalizar en UN lugar,
 * antes de que el valor llegue al controller, cierra la clase entera.
 *
 * Misma validación y mismo 400 que `ParseUUIDPipe` (es el que envuelve).
 */
@Injectable()
export class ParseUuidLowercasePipe
  implements PipeTransform<string, Promise<string>>
{
  private readonly inner = new ParseUUIDPipe();

  async transform(value: string, metadata: ArgumentMetadata): Promise<string> {
    const parsed = await this.inner.transform(value, metadata);
    return parsed.toLowerCase();
  }
}
