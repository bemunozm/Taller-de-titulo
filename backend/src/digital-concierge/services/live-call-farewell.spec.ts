import {
  classifyVisitorTurn,
  MAX_FAREWELL_INPUT_LENGTH,
  normalizeFarewellText,
  type FarewellClass,
} from './live-call-farewell';

/** Corpus en español de Chile, con errores típicos de transcripción. */
const CORPUS: ReadonlyArray<readonly [string, FarewellClass]> = [
  // Despedidas fuertes.
  ['chao', 'farewell'],
  ['Chao.', 'farewell'],
  ['chau', 'farewell'],
  ['chaíto', 'farewell'],
  ['ya chao gracias', 'farewell'],
  ['Ya, chao, gracias.', 'farewell'],
  ['ya po nos vemos', 'farewell'],
  ['muchas gracias que esté bien', 'farewell'],
  ['Muchas gracias, que esté bien.', 'farewell'],
  ['adió', 'farewell'],
  ['adiós', 'farewell'],
  ['bai bai', 'farewell'],
  ['bye', 'farewell'],
  ['listo gracias, chao', 'farewell'],
  ['hasta luego', 'farewell'],
  ['hasta lueguito', 'farewell'],
  ['hasta mañana', 'farewell'],
  ['ya me voy', 'farewell'],
  ['que te vaya bien', 'farewell'],
  ['que tenga buen día', 'farewell'],
  ['que tengas un buen día, gracias', 'farewell'],
  ['eso es todo', 'farewell'],
  ['no, nada más, gracias', 'farewell'],
  ['nada más', 'farewell'],
  ['no, eso es todo, gracias', 'farewell'],
  ['dígale que soy el gásfiter, nada más', 'none'],
  ['dile que vengo a dejar las llaves nada más', 'none'],
  ['eso es todo lo que traigo para la casa quince', 'none'],
  ['nada más que eso', 'none'],
  ['listo, gracias', 'farewell'],
  ['ya, gracias', 'farewell'],
  ['gracias chao', 'farewell'],
  ['GRACIAS SOFÍA, CHAO', 'farewell'],
  // Cortesías cortas (weak).
  ['gracias', 'weak'],
  ['muchas gracias', 'weak'],
  ['ok', 'weak'],
  ['okey', 'weak'],
  ['ya', 'weak'],
  ['listo', 'weak'],
  ['perfecto', 'weak'],
  ['dale', 'weak'],
  ['ya po', 'weak'],
  ['bueno', 'weak'],
  ['ok, perfecto, muchas gracias', 'weak'],
  // Continue (gana siempre).
  ['gracias, pero la puerta no se abrió', 'continue'],
  ['chao no espera', 'continue'],
  ['¿y por dónde entro?', 'continue'],
  ['y por donde entro', 'continue'],
  ['gracias, ¿cuánto se demora?', 'continue'],
  ['no me voy todavía', 'continue'],
  ['nos vemos en la casa 15?', 'continue'],
  ['una pregunta', 'continue'],
  ['otra cosa', 'continue'],
  ['espérame un momento', 'continue'],
  ['un momento', 'continue'],
  ['oye', 'continue'],
  ['aún no', 'continue'],
  ['no todavía', 'continue'],
  ['y si no me abren', 'continue'],
  ['no abre', 'continue'],
  ['no abrió', 'continue'],
  ['sigue cerrada', 'continue'],
  ['el portón no funciona', 'continue'],
  ['no pasa nada', 'continue'],
  ['no escucho', 'continue'],
  ['qué hago ahora', 'continue'],
  ['cómo llego a la casa', 'continue'],
  ['quién me abre', 'continue'],
  ['cuál es el portón', 'continue'],
  ['por qué no se abre', 'continue'],
  ['chao pero no se abrió nada', 'continue'],
  // Sin efecto (none).
  ['', 'none'],
  ['   ', 'none'],
  ['...', 'none'],
  ['gracias por avisarle a la señora, voy a estacionar el auto afuera', 'none'],
  ['muchas gracias de verdad usted es muy amable', 'none'],
  ['me voy a estacionar afuera', 'none'],
  ['sí', 'none'],
  ['sí, necesito algo más', 'none'],
  ['ya entendí lo del portón grande', 'none'],
];

describe('classifyVisitorTurn (cierre de la llamada)', () => {
  it('el corpus tiene al menos 40 casos', () => {
    expect(CORPUS.length).toBeGreaterThanOrEqual(40);
  });

  it.each(CORPUS)('"%s" -> %s', (text, expected) => {
    expect(classifyVisitorTurn(text)).toBe(expected);
  });

  it('continue gana sobre despedida y cortesía en la misma frase', () => {
    expect(classifyVisitorTurn('chao, gracias, una pregunta')).toBe('continue');
    expect(classifyVisitorTurn('ok gracias pero espera')).toBe('continue');
  });

  it('un weak con más de 4 palabras ya no es weak', () => {
    expect(classifyVisitorTurn('ok ya listo perfecto bueno')).toBe('none');
    expect(classifyVisitorTurn('bueno bueno bueno bueno bueno')).toBe('none');
  });

  it('normaliza tildes, mayúsculas, signos y espacios', () => {
    expect(normalizeFarewellText('  ¡Adiós,   SEÑORA!  ¿Qué?  ')).toEqual([
      'adios',
      'senora',
      'que',
    ]);
  });

  it('trunca a 200 caracteres ANTES de procesar (lo que viene después no cuenta)', () => {
    const filler = 'a '.repeat(MAX_FAREWELL_INPUT_LENGTH);
    expect(classifyVisitorTurn(`${filler} chao`)).toBe('none');
    expect(classifyVisitorTurn(`${filler} ¿dónde?`)).toBe('none');
  });

  it('entradas enormes y patológicas se procesan en tiempo acotado (sin ReDoS)', () => {
    const inputs = [
      'a'.repeat(1_000_000),
      'chao '.repeat(200_000),
      `${'¿'.repeat(100_000)}${'?'.repeat(100_000)}`,
      '́'.repeat(500_000),
      'que '.repeat(250_000),
    ];
    const start = Date.now();
    for (const input of inputs) {
      classifyVisitorTurn(input);
    }
    expect(Date.now() - start).toBeLessThan(200);
  });
});
