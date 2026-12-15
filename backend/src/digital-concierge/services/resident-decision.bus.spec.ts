import { Logger } from '@nestjs/common';
import { ResidentDecisionBus } from './resident-decision.bus';

describe('ResidentDecisionBus', () => {
  let errorLog: jest.SpyInstance;
  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('entrega la decisión a todos los suscriptores', () => {
    const bus = new ResidentDecisionBus();
    const a = jest.fn();
    const b = jest.fn();
    bus.subscribe(a);
    bus.subscribe(b);
    bus.publish({ sessionId: 's', outcome: 'admitted' });
    expect(a).toHaveBeenCalledWith({ sessionId: 's', outcome: 'admitted' });
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('un listener que falla se loguea y no afecta a los demás ni a quien publica', () => {
    const bus = new ResidentDecisionBus();
    const ok = jest.fn();
    bus.subscribe(() => {
      throw new Error('boom');
    });
    bus.subscribe(ok);
    expect(() =>
      bus.publish({ sessionId: 's', outcome: 'denied' }),
    ).not.toThrow();
    expect(ok).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalled();
  });

  it('desuscribir saca al listener; publicar sin suscriptores no falla', () => {
    const bus = new ResidentDecisionBus();
    const l = jest.fn();
    const off = bus.subscribe(l);
    off();
    bus.publish({ sessionId: 's', outcome: 'admitted' });
    expect(l).not.toHaveBeenCalled();
  });

  it('un listener que se desuscribe durante la publicación no rompe la iteración', () => {
    const bus = new ResidentDecisionBus();
    const second = jest.fn();
    const off = bus.subscribe(() => off());
    bus.subscribe(second);
    bus.publish({ sessionId: 's', outcome: 'admitted' });
    expect(second).toHaveBeenCalledTimes(1);
  });
});
