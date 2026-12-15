import { createSmtpMailSender } from './mail-sender';
import type { OutgoingMail } from './mail.types';

const MAIL: OutgoingMail = {
  to: 'equipo@vigilia.example',
  subject: 'Asunto',
  html: '<p>Hola</p>',
  text: 'Hola',
};

/**
 * `Reply-To` del remitente SMTP: un solo transporte, y la dirección solo pasa si
 * es una dirección simple (nada que se pueda colar en un encabezado).
 */
describe('createSmtpMailSender — replyTo', () => {
  const sendMail = jest.fn().mockResolvedValue(undefined);
  const createTransport = jest.fn(() => ({ sendMail }));
  const sender = () =>
    createSmtpMailSender({ SMTP_HOST: 'smtp.test' }, createTransport);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('con una dirección válida la pone como replyTo y el remitente sigue siendo MAIL_FROM', async () => {
    await createSmtpMailSender(
      { SMTP_HOST: 'smtp.test', MAIL_FROM: 'Vigilia <no-reply@vigilia.cl>' },
      createTransport,
    ).send({ ...MAIL, replyTo: 'maria.perez@example.com' });

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Vigilia <no-reply@vigilia.cl>',
        to: 'equipo@vigilia.example',
        replyTo: 'maria.perez@example.com',
      }),
    );
  });

  it('sin replyTo no manda el encabezado', async () => {
    await sender().send(MAIL);

    const [options] = sendMail.mock.calls[0] as [Record<string, unknown>];
    expect(options).not.toHaveProperty('replyTo');
  });

  it.each([
    ['con salto de línea (inyección de encabezados)', 'a@b.cl\r\nBcc: x@y.cl'],
    ['con nombre y paréntesis angulares', 'Maria <maria@example.com>'],
    ['con espacios', 'maria perez@example.com'],
    ['con coma (dos destinatarios)', 'a@example.com,b@example.com'],
    ['sin dominio', 'maria@'],
    ['vacía', ''],
    ['de más de 254 caracteres', `${'a'.repeat(250)}@example.com`],
  ])(
    'replyTo %s: no se pone el encabezado y el correo sale igual',
    async (_name, replyTo) => {
      await sender().send({ ...MAIL, replyTo });

      expect(sendMail).toHaveBeenCalledTimes(1);
      const [options] = sendMail.mock.calls[0] as [Record<string, unknown>];
      expect(options).not.toHaveProperty('replyTo');
    },
  );

  it('reutiliza el mismo transporte (un solo transporte por proceso)', async () => {
    const one = sender();
    await one.send({ ...MAIL, replyTo: 'a@example.com' });
    await one.send(MAIL);

    expect(createTransport).toHaveBeenCalledTimes(1);
  });
});
