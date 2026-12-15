import type { Repository } from 'typeorm';
import { loadCameraNames } from './camera-names';
import type { Camera } from './entities/camera.entity';

const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('loadCameraNames', () => {
  let find: jest.Mock;
  let repo: Pick<Repository<Camera>, 'find'>;

  beforeEach(() => {
    find = jest.fn().mockResolvedValue([]);
    repo = { find };
  });

  it('sin referencias no consulta', async () => {
    await expect(loadCameraNames(repo, [])).resolves.toEqual(new Map());
    await expect(loadCameraNames(repo, ['', ''])).resolves.toEqual(new Map());
    expect(find).not.toHaveBeenCalled();
  });

  it('UUID: una sola consulta por id, solo id y name, sin repetidos', async () => {
    find.mockResolvedValue([{ id: CAM_A, name: 'Portón' }]);

    const names = await loadCameraNames(repo, [CAM_A, CAM_B, CAM_A]);

    expect(find).toHaveBeenCalledTimes(1);
    const options = (find.mock.calls as unknown[][])[0][0] as {
      select: unknown;
      where: { id: { value: string[] } };
    };
    expect(options.select).toEqual({ id: true, name: true });
    expect(options.where.id.value).toEqual([CAM_A, CAM_B]);
    expect(names.get(CAM_A)).toBe('Portón');
    expect(names.get(CAM_B)).toBeUndefined();
  });

  it('mountPath (con o sin _guardia): segunda consulta, indexada por la referencia original', async () => {
    find.mockResolvedValue([
      { id: CAM_A, name: 'Portón', mountPath: 'porton' },
    ]);

    const names = await loadCameraNames(repo, ['porton', 'porton_guardia']);

    expect(find).toHaveBeenCalledTimes(1);
    const options = (find.mock.calls as unknown[][])[0][0] as {
      where: { mountPath: { value: string[] } };
    };
    expect(options.where.mountPath.value).toEqual(['porton']);
    expect(names.get('porton')).toBe('Portón');
    expect(names.get('porton_guardia')).toBe('Portón');
  });

  it('mezcla de UUID y mountPath -> dos consultas', async () => {
    find
      .mockResolvedValueOnce([{ id: CAM_A, name: 'Portón' }])
      .mockResolvedValueOnce([
        { id: CAM_B, name: 'Patio', mountPath: 'patio' },
      ]);

    const names = await loadCameraNames(repo, [CAM_A, 'patio']);

    expect(find).toHaveBeenCalledTimes(2);
    expect([...names.entries()]).toEqual([
      [CAM_A, 'Portón'],
      ['patio', 'Patio'],
    ]);
  });
});
