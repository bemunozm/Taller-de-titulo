import type { DataSource, EntityManager } from 'typeorm';

/** Cuántos miembros se adelantan (nombre) en las filas de los listados. */
export const MEMBER_PREVIEW_SIZE = 4;

export interface MemberPreviewEntry {
  id: string;
  name: string;
}

export interface FamilyMemberPreview {
  /** Miembros vivos (cuentas no deshabilitadas) de la familia. */
  memberCount: number;
  /** Hasta `MEMBER_PREVIEW_SIZE` miembros, por nombre. Solo `{ id, name }`. */
  memberPreview: MemberPreviewEntry[];
}

const EMPTY_PREVIEW: FamilyMemberPreview = {
  memberCount: 0,
  memberPreview: [],
};

/**
 * Conteo y adelanto de miembros de varias familias en UNA consulta (ventana
 * por familia). Solo cuentan las cuentas no deshabilitadas (`deletedAt IS
 * NULL`): una deshabilitada o anonimizada ya no aparece como miembro, igual
 * que con la relación `Family.members`. Las familias sin miembros no figuran
 * en el resultado: usa `previewOf`.
 */
export async function loadMemberPreviews(
  db: DataSource | EntityManager,
  familyIds: readonly string[],
): Promise<Map<string, FamilyMemberPreview>> {
  const previews = new Map<string, FamilyMemberPreview>();
  if (familyIds.length === 0) {
    return previews;
  }
  const rows = await db.query<
    Array<{
      id: string;
      name: string;
      familyId: string;
      rn: string;
      total: string;
    }>
  >(
    `SELECT t."id", t."name", t."familyId", t."rn", t."total"
       FROM (
         SELECT u."id", u."name", u."familyId",
                ROW_NUMBER() OVER (PARTITION BY u."familyId" ORDER BY LOWER(u."name"), u."id") AS "rn",
                COUNT(*) OVER (PARTITION BY u."familyId") AS "total"
           FROM "user" u
          WHERE u."familyId" = ANY($1::uuid[])
            AND u."deletedAt" IS NULL
       ) t
      WHERE t."rn" <= $2
      ORDER BY t."familyId", t."rn"`,
    [familyIds, MEMBER_PREVIEW_SIZE],
  );
  for (const row of rows) {
    const entry = previews.get(row.familyId) ?? {
      memberCount: Number(row.total),
      memberPreview: [],
    };
    entry.memberPreview.push({ id: row.id, name: row.name });
    previews.set(row.familyId, entry);
  }
  return previews;
}

export function previewOf(
  previews: ReadonlyMap<string, FamilyMemberPreview>,
  familyId: string,
): FamilyMemberPreview {
  return previews.get(familyId) ?? EMPTY_PREVIEW;
}
