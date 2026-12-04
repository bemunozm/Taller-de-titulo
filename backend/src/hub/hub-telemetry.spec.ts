import { parseHubTelemetry } from './hub-telemetry';

describe('parseHubTelemetry', () => {
  const FULL = {
    firmwareVersion: '1.2.0',
    freeHeap: 150_000,
    minFreeHeap: 90_000,
    maxAllocHeap: 80_000,
    rssi: -61,
    resetReason: 'POWERON',
    timeSynced: true,
    cryptoSelfTest: true,
    uptime: 3_600_000,
    versionFloor: '1.1.0',
    otaSlotBytes: 0x1e0000,
    cfgStorage: 'ok' as const,
    cfgSource: 'cfg' as const,
    cfgCopies: 2,
    minStackFree: 2048,
  };

  it('acepta el heartbeat completo del firmware', () => {
    expect(parseHubTelemetry(FULL, 5)).toEqual({ ...FULL, receivedAt: 5 });
  });

  it.each([null, undefined, 'x', 42, []])(
    'entrada %p: todo undefined',
    (input) => {
      const t = parseHubTelemetry(input, 1);
      expect(
        Object.values({ ...t, receivedAt: undefined }).every(
          (v) => v === undefined,
        ),
      ).toBe(true);
    },
  );

  it.each([
    ['freeHeap', -1],
    ['freeHeap', 1.5],
    ['freeHeap', 99_999_999],
    ['freeHeap', '100'],
    ['rssi', 5],
    ['rssi', -200],
    ['uptime', -1],
    ['uptime', Number.POSITIVE_INFINITY],
    ['timeSynced', 'true'],
    ['cryptoSelfTest', 1],
    ['firmwareVersion', 'x'.repeat(64)],
    ['firmwareVersion', '1.0\nFALSO'],
    ['resetReason', 'a\nb'],
    ['resetReason', 7],
    ['versionFloor', '1.1'],
    ['versionFloor', ''],
    ['cfgStorage', 'raro'],
    ['cfgSource', 'otro'],
    ['cfgCopies', 3],
    ['cfgCopies', -1],
    ['cfgCopies', 1.5],
    ['cfgStorage', 1],
    ['versionFloor', 'v1.1.0'],
    ['otaSlotBytes', -1],
    ['otaSlotBytes', 1.5],
    ['otaSlotBytes', 999_999_999],
    ['minStackFree', '100'],
    ['minStackFree', 99_999_999],
  ])('%s=%p se ignora, el resto se conserva', (key, value) => {
    const t = parseHubTelemetry({ ...FULL, [key]: value });

    expect((t as unknown as Record<string, unknown>)[key]).toBeUndefined();
    expect(t.firmwareVersion === undefined && key !== 'firmwareVersion').toBe(
      false,
    );
  });

  it('ignora campos desconocidos', () => {
    expect(parseHubTelemetry({ ...FULL, extra: 'x' }, 1)).not.toHaveProperty(
      'extra',
    );
  });
});
