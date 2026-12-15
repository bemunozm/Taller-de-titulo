import { parseHubTelemetry, parseLinkRecovery } from './hub-telemetry';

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
    wifiRecoveries: 2,
    radioResetFailed: 0,
    linkRebootStreak: 1,
    lastScanCount: -1,
    lastDisconnectReason: 201,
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
    ['wifiRecoveries', -1],
    ['wifiRecoveries', 4_294_967_296],
    ['wifiRecoveries', '3'],
    ['radioResetFailed', 1.5],
    ['linkRebootStreak', -1],
    ['lastScanCount', -2],
    ['lastScanCount', 10_001],
    ['lastDisconnectReason', -1],
    ['lastDisconnectReason', 65_536],
    ['lastDisconnectReason', null],
  ])('%s=%p se ignora, el resto se conserva', (key, value) => {
    const t = parseHubTelemetry({ ...FULL, [key]: value });

    expect((t as unknown as Record<string, unknown>)[key]).toBeUndefined();
    expect(t.firmwareVersion === undefined && key !== 'firmwareVersion').toBe(
      false,
    );
  });

  it('lastScanCount acepta -1 (escaneo fallido) y 0', () => {
    expect(parseHubTelemetry({ lastScanCount: -1 }).lastScanCount).toBe(-1);
    expect(parseHubTelemetry({ lastScanCount: 0 }).lastScanCount).toBe(0);
  });

  describe('parseLinkRecovery', () => {
    it('acepta el payload de link_recovered', () => {
      expect(
        parseLinkRecovery({
          state: 'link_recovered',
          downMs: 125_000,
          wifiRecoveries: 3,
          linkRebootStreak: 0,
          lastScanCount: 4,
          lastDisconnectReason: 201,
        }),
      ).toEqual({
        downMs: 125_000,
        wifiRecoveries: 3,
        linkRebootStreak: 0,
        lastScanCount: 4,
        lastDisconnectReason: 201,
      });
    });

    it('ignora valores fuera de rango o de otro tipo', () => {
      const r = parseLinkRecovery({
        downMs: -5,
        wifiRecoveries: '1',
        linkRebootStreak: 1.5,
        lastScanCount: 99_999,
        lastDisconnectReason: -3,
      });
      expect(Object.values(r).every((v) => v === undefined)).toBe(true);
    });

    it.each([null, undefined, 'x', 7])('entrada %p: todo undefined', (i) => {
      expect(
        Object.values(parseLinkRecovery(i)).every((v) => v === undefined),
      ).toBe(true);
    });
  });

  it('ignora campos desconocidos', () => {
    expect(parseHubTelemetry({ ...FULL, extra: 'x' }, 1)).not.toHaveProperty(
      'extra',
    );
  });
});
