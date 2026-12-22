import {create} from '../../../../../../src/ol/source/grib2/worker.js';

describe('ol/source/grib2/worker', function () {
  it('creates all workers from one object URL', function () {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL');
    const workers = [create(), create()];
    workers.forEach((worker) => worker.terminate());
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    createObjectURL.mockRestore();
  });
});
