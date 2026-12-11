import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import multer, { memoryStorage } from 'multer';
import request from 'supertest';
import { singleFileLimits } from './multipart-limits';

function appWith(limits: ReturnType<typeof singleFileLimits>) {
  const app = express();
  const upload = multer({ storage: memoryStorage(), limits });
  app.post('/', upload.single('file'), (req: Request, res: Response) => {
    res.json({ fields: Object.keys(req.body as object), size: req.file?.size });
  });
  app.use(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    (error: Error, _req: Request, res: Response, _next: NextFunction): void => {
      res.status(400).json({ error: error.name });
    },
  );
  return app;
}

const profile = singleFileLimits({
  fileSize: 5 * 1024 * 1024,
  fields: 0,
  fieldSize: 1,
  fieldNameSize: 16,
});
const bytes = Buffer.alloc(300, 1);

describe('singleFileLimits (foto de perfil: solo el campo file)', () => {
  it('un archivo solo: pasa', async () => {
    const res = await request(appWith(profile))
      .post('/')
      .attach('file', bytes, 'a.jpg');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ fields: [], size: 300 });
  });

  it.each([
    ['un campo de texto cualquiera', { otro: '1' }],
    ['un campo enorme (1 MB)', { x: 'y'.repeat(1024 * 1024) }],
    ['anidado', { 'a[b][c]': '1' }],
  ])('%s: rechazado', async (_name, fields) => {
    let req = request(appWith(profile)).post('/');
    for (const [key, value] of Object.entries(fields))
      req = req.field(key, value);
    const res = await req.attach('file', bytes, 'a.jpg');
    expect(res.status).toBe(400);
  });

  it('miles de campos: rechazado sin procesarlos', async () => {
    let req = request(appWith(profile)).post('/');
    for (let i = 0; i < 2000; i++) req = req.field(`f${i}`, 'x');
    const res = await req.attach('file', bytes, 'a.jpg');
    expect(res.status).toBe(400);
  });

  it('dos archivos: rechazado', async () => {
    const res = await request(appWith(profile))
      .post('/')
      .attach('file', bytes, 'a.jpg')
      .attach('file', bytes, 'b.jpg');
    expect(res.status).toBe(400);
  });

  it('pasarse del tamaño del archivo: rechazado', async () => {
    const small = singleFileLimits({
      fileSize: 100,
      fields: 0,
      fieldSize: 1,
      fieldNameSize: 16,
    });
    const res = await request(appWith(small))
      .post('/')
      .attach('file', bytes, 'a.jpg');
    expect(res.status).toBe(400);
  });
});

describe('quién usa los límites estrictos', () => {
  const src = (...parts: string[]) =>
    readFileSync(join(__dirname, '..', '..', ...parts), 'utf8');

  it('la subida de la foto de perfil los aplica (y la de biometría)', () => {
    expect(src('auth', 'auth.controller.ts')).toMatch(
      /FileInterceptor\('file', \{[\s\S]*?limits: singleFileLimits\(/,
    );
    expect(src('biometrics', 'face-upload.interceptor.ts')).toContain(
      'singleFileLimits(',
    );
  });
});
