import {
  GENERIC_HOUSEHOLD_MEMBER,
  MAX_NAME_LENGTH,
  maskEmailForNotice,
  neutralizeLinks,
  personNameForMail,
  personNameOr,
  placeNameForMail,
} from './format';

describe('neutralizeLinks', () => {
  it.each([
    ['Parque S.A.', 'Parque S.A.'],
    ['Dr. Pérez', 'Dr. Pérez'],
    ['María José Pérez', 'María José Pérez'],
    ["O'Higgins y Cía. Ltda.", "O'Higgins y Cía. Ltda."],
    ['J. P. Morgan', 'J. P. Morgan'],
  ])('un nombre legítimo queda intacto: %s', (input, expected) => {
    expect(neutralizeLinks(input)).toBe(expected);
  });

  it.each([
    ['visita evil.com ahora', 'visita evil[.]com ahora'],
    ['http://x.cl', 'http[:]//x[.]cl'],
    ['https://banco.example.cl/login', 'https[:]//banco[.]example[.]cl/login'],
    ['a@b.cl', 'a[at]b[.]cl'],
    ['www.sitio.cl', 'www[.]sitio[.]cl'],
    ['WWW.SITIO.CL', 'WWW[.]SITIO[.]CL'],
  ])(
    'lo que un cliente convertiría en enlace se neutraliza: %s',
    (input, expected) => {
      expect(neutralizeLinks(input)).toBe(expected);
    },
  );
});

describe('personNameForMail', () => {
  it('deja intactos los nombres normales de cualquier alfabeto', () => {
    expect(personNameForMail('María José Pérez')).toBe('María José Pérez');
    expect(personNameForMail("Jean-Luc O'Brien")).toBe("Jean-Luc O'Brien");
    expect(personNameForMail('山田 太郎')).toBe('山田 太郎');
    expect(personNameForMail('Ольга Иванова')).toBe('Ольга Иванова');
    expect(personNameForMail('Parque S.A.')).toBe('Parque S.A.');
    expect(personNameForMail('Dr. Pérez')).toBe('Dr. Pérez');
  });

  it('quita caracteres de control y de formato (bidi, ancho cero) sin dejar rastro', () => {
    expect(personNameForMail('Ana‮ Pérez')).toBe('Ana Pérez');
    expect(personNameForMail('Ana​Pérez')).toBe('AnaPérez');
    expect(personNameForMail('Ana\nPérez\r\n')).toBe('Ana Pérez');
    expect(personNameForMail('texto con U+202E‮ invertido')).toBe(
      'texto con U E invertido',
    );
  });

  it("quita lo que no es letra, espacio o ' - . y colapsa espacios", () => {
    expect(personNameForMail('Ana <b>Pérez</b>')).toBe('Ana b Pérez b');
    expect(personNameForMail('  Ana    María  ')).toBe('Ana María');
    expect(personNameForMail('Ana_Pérez!!')).toBe('Ana Pérez');
  });

  it('limita a 60 caracteres', () => {
    const long = 'A'.repeat(200);
    expect(personNameForMail(long)).toHaveLength(MAX_NAME_LENGTH);
  });

  it('es null si queda vacío o trae 5 o más dígitos seguidos', () => {
    expect(personNameForMail('')).toBeNull();
    expect(personNameForMail('   ')).toBeNull();
    expect(personNameForMail('<<<>>>')).toBeNull();
    expect(personNameForMail('‮​')).toBeNull();
    expect(personNameForMail('12345')).toBeNull();
    expect(personNameForMail('Ana 56912345678')).toBeNull();
    expect(personNameForMail('Ana 1234')).toBe('Ana');
  });

  it('personNameOr usa el genérico cuando no sirve', () => {
    expect(personNameOr('12345678-5', GENERIC_HOUSEHOLD_MEMBER)).toBe(
      'Una persona de tu hogar',
    );
    expect(personNameOr('Rosa', GENERIC_HOUSEHOLD_MEMBER)).toBe('Rosa');
  });

  it('neutraliza dominios dentro de un nombre', () => {
    expect(personNameForMail('visita evil.com ahora')).toBe(
      'visita evil[.]com ahora',
    );
    expect(personNameForMail('http://x.cl')).toBe('http x[.]cl');
    expect(personNameForMail('a@b.cl')).toBe('a b[.]cl');
  });
});

describe('placeNameForMail', () => {
  it('admite dígitos y signos habituales de un condominio, y sigue saneando', () => {
    expect(placeNameForMail('Condominio Los Aromos 2')).toBe(
      'Condominio Los Aromos 2',
    );
    expect(placeNameForMail('Parque S.A. (Etapa 1)')).toBe(
      'Parque S.A. (Etapa 1)',
    );
    expect(placeNameForMail('Los Aromos\r\nBcc: x@y.cl')).toBe(
      'Los Aromos Bcc x y[.]cl',
    );
    expect(placeNameForMail('‮')).toBeNull();
    expect(placeNameForMail('Cond 123456789')).toBeNull();
  });
});

describe('maskEmailForNotice', () => {
  it('enmascara el usuario y el dominio y deja solo la extensión', () => {
    expect(maskEmailForNotice('mario@gmail.com')).toBe('m•••@g•••.com');
    expect(maskEmailForNotice('ana.rojas@mail.empresa.cl')).toBe(
      'a•••@m•••.cl',
    );
    expect(maskEmailForNotice('x@localhost')).toBe('x•••@l•••');
  });

  it('una dirección sin forma de correo no se muestra', () => {
    expect(maskEmailForNotice('sin-arroba')).toBe('•••');
    expect(maskEmailForNotice('@dominio.cl')).toBe('•••');
    expect(maskEmailForNotice('')).toBe('•••');
  });
});
