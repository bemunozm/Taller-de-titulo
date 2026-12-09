import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';

/**
 * Nombres de usuarios por id (quién respondió un aviso, quiénes lo
 * recibieron). Solo `id` y `name`: nada más del usuario sale de aquí. Una
 * cuenta anonimizada ya tiene el nombre reemplazado.
 */
@Injectable()
export class UserNamesLookup {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  async namesOf(ids: readonly string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) {
      return new Map();
    }
    const rows = await this.users.find({
      where: { id: In(unique) },
      select: { id: true, name: true },
      loadEagerRelations: false,
      withDeleted: true,
    });
    return new Map(rows.map((row) => [row.id, row.name]));
  }
}
