import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

/**
 * Contrato: SOLO estos archivos pueden llamar a los avisos de rostro
 * (`faceConsentGranted` / `faceConsentRevoked`). Supresión (`erasure`),
 * anonimización, cuenta deshabilitada, edad < 18 y cualquier otro motivo de
 * `revokeAndPurgeBiometrics` NO avisan: si alguien añade una llamada en otro
 * lugar, este test falla y obliga a revisar si el aviso corresponde.
 */
const ALLOWED_CALLERS = [
  'biometrics/biometrics.service.ts',
  'privacy/retention.service.ts',
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      return sourceFiles(full);
    }
    return full.endsWith('.ts') && !full.endsWith('.spec.ts') ? [full] : [];
  });
}

describe('avisos de rostro por correo: quién los llama', () => {
  const root = join(__dirname, '..');
  const callers = sourceFiles(root)
    .filter((file) => !relative(root, file).startsWith(`mail${sep}`))
    .filter((file) =>
      /\.\s*faceConsent(Granted|Revoked)\s*\(/.test(readFileSync(file, 'utf8')),
    )
    .map((file) => relative(root, file).split(sep).join('/'))
    .sort();

  it('solo el servicio de biometría y el barrido de retención', () => {
    expect(callers).toEqual([...ALLOWED_CALLERS].sort());
  });

  it('`revokeAndPurgeBiometrics` no recibe ni usa el correo', () => {
    const source = readFileSync(
      join(root, 'biometrics', 'biometric-purge.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/mail/i);
  });
});
