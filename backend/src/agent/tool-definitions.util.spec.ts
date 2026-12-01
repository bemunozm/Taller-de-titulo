import { z } from 'zod';
import {
  buildResponsesToolDefinitions,
  isStrictCompatibleSchema,
} from './tool-definitions.util';
import type { VigiliaTool } from './types/vigilia-tool.type';

function fakeTool(
  name: string,
  inputSchema: z.ZodType,
): VigiliaTool<unknown, unknown> {
  return {
    name,
    description: `desc ${name}`,
    inputSchema,
    outputSchema: z.unknown(),
    access: 'read',
    requiresApproval: false,
    requiredScopes: [],
    allowedChannels: ['web-kiosk'],
    execute: () => Promise.resolve(null),
  };
}

describe('buildResponsesToolDefinitions (delegación Responses de la Live API)', () => {
  const defs = buildResponsesToolDefinitions([
    fakeTool('buscar_residente', z.object({ casa: z.string() })),
    fakeTool(
      'guardar_datos_visitante',
      z.object({ nombre: z.string().optional(), rut: z.string().optional() }),
    ),
    fakeTool('finalizar_llamada', z.object({})),
    fakeTool(
      'notificar_residente',
      z.object({ residentes_ids: z.array(z.string()) }),
    ),
  ]);
  const byName = (name: string) => defs.find((d) => d.name === name);

  it('usa el formato plano de Responses, sin envoltorio function ni $schema', () => {
    const def = byName('buscar_residente');
    expect(def).toMatchObject({
      type: 'function',
      name: 'buscar_residente',
      description: 'desc buscar_residente',
    });
    expect(def).not.toHaveProperty('function');
    expect(def?.parameters).not.toHaveProperty('$schema');
    expect(def?.parameters).toMatchObject({
      type: 'object',
      required: ['casa'],
    });
  });

  it('strict:true solo cuando todas las propiedades son obligatorias', () => {
    expect(byName('buscar_residente')?.strict).toBe(true);
    expect(byName('finalizar_llamada')?.strict).toBe(true);
    expect(byName('notificar_residente')?.strict).toBe(true);
    expect(byName('guardar_datos_visitante')?.strict).toBe(false);
  });
});

describe('isStrictCompatibleSchema', () => {
  it('rechaza additionalProperties distinto de false y objetos anidados con opcionales', () => {
    expect(
      isStrictCompatibleSchema({
        type: 'object',
        properties: { a: { type: 'string' } },
        required: ['a'],
      }),
    ).toBe(false);
    expect(
      isStrictCompatibleSchema({
        type: 'object',
        properties: {
          o: {
            type: 'object',
            properties: { x: { type: 'string' } },
            required: [],
            additionalProperties: false,
          },
        },
        required: ['o'],
        additionalProperties: false,
      }),
    ).toBe(false);
  });
});
