import GRIB2 from '../../../../../src/ol/source/GRIB2.js';
import {clearIndexCache} from '../../../../../src/ol/source/grib2/index.js';
import {buildFile, buildMessage, createFetchMock} from './grib2/fixtures.js';

const URL = 'https://example.com/data/file.grib2';

// 3x2 grid from 20°E to 22°E, 10°N to 9°N, scanned south to north
const GRID = {
  template: 0,
  nx: 3,
  ny: 2,
  la1: 9,
  lo1: 20,
  la2: 10,
  lo2: 22,
  dx: 1,
  dy: 1,
  scanMode: 0x40,
};

const messages = [
  buildMessage(GRID, [{values: [1, 2, 3, 4, 5, 6], parameter: 0}]),
  buildMessage(GRID, [
    {values: [10, 20, 30, 40, 50, 60], parameter: 1},
    {values: [7, null, 9, 10, 11, 12], parameter: 2},
  ]),
];
const {bytes, offsets} = buildFile(messages);

const IDX = [
  `1:${offsets[0]}:d=2026121606:TMP:2 m above ground:anl:`,
  `2.1:${offsets[1]}:d=2026121606:UGRD:10 m above ground:anl:`,
  `2.2:${offsets[1]}:d=2026121606:VGRD:10 m above ground:anl:`,
].join('\n');

function waitForState(source) {
  return new Promise((resolve) => {
    if (source.getState() !== 'loading') {
      resolve(source.getState());
      return;
    }
    source.on('change', () => {
      if (source.getState() !== 'loading') {
        resolve(source.getState());
      }
    });
  });
}

function getTilePixel(source, x, y) {
  const tileGrid = source.getTileGrid();
  const z = tileGrid.getResolutions().length - 1;
  const coord = tileGrid.getTileCoordForCoordAndZ([x, y], z);
  const tile = source.loader_(coord[0], coord[1], coord[2], {});
  const extent = tileGrid.getTileCoordExtent(coord);
  const resolution = tileGrid.getResolution(z);
  const col = Math.floor((x - extent[0]) / resolution);
  const row = Math.floor((extent[3] - y) / resolution);
  const i = (row * 256 + col) * 2;
  return [tile[i], tile[i + 1]];
}

describe('ol/source/GRIB2', function () {
  let originalFetch;
  let mock;

  beforeEach(function () {
    clearIndexCache();
    originalFetch = window.fetch;
  });

  afterEach(function () {
    window.fetch = originalFetch;
  });

  function serve(files, delays) {
    mock = createFetchMock(files, {
      passThrough: originalFetch.bind(window),
      delays,
    });
    window.fetch = /** @type {*} */ (mock.fetch);
  }

  it('selects a field through the NOAA index and decodes it', async function () {
    serve({[URL]: bytes, [`${URL}.idx`]: IDX});
    const source = new GRIB2({
      url: URL,
      message: {variable: 'VGRD'},
      headers: {Authorization: 'Bearer x'},
    });
    expect(await waitForState(source), String(source.getError())).to.equal(
      'ready',
    );
    expect(source.getField()).to.include({
      index: 2,
      variable: 'VGRD',
      parameter: 2,
      discipline: 0,
    });
    expect(source.getRange()).to.eql([7, 12]);
    expect(source.getProjection().getCode()).to.equal('EPSG:4326');
    expect(source.getTileGrid().getExtent()).to.eql([19.5, 8.5, 22.5, 10.5]);
    // North-up: the second row of the scan is the northern one
    expect(getTilePixel(source, 20, 10)).to.eql([10, 1]);
    expect(getTilePixel(source, 22, 9)).to.eql([9, 1]);
    expect(getTilePixel(source, 21, 9)).to.eql([0, 0]);

    // The length of the last message in a NOAA index is unknown, so it is
    // read up to the end of the file
    const dataRequests = mock.requests.filter((r) => r.url === URL);
    expect(dataRequests.map((r) => r.range)).to.eql([`bytes=${offsets[1]}-`]);
    expect(mock.requests.every((r) => r.headers.Authorization)).to.be.true;
    source.dispose();

    // Switching to another field of the same message reuses the index and the bytes
    const count = mock.requests.length;
    const other = new GRIB2({
      url: URL,
      message: {variable: 'UGRD'},
      headers: {Authorization: 'Bearer x'},
    });
    expect(await waitForState(other)).to.equal('ready');
    expect(other.getField()).to.include({index: 1, parameter: 1});
    expect(mock.requests.length).to.equal(count);
    other.dispose();
  });

  it('reads the message headers without an index', async function () {
    serve({[URL]: bytes});
    const source = new GRIB2({
      url: URL,
      message: {parameter: 1},
      worker: false,
    });
    expect(await waitForState(source), String(source.getError())).to.equal(
      'ready',
    );
    expect(source.getField()).to.include({index: 1, parameter: 1, field: 0});
    expect(source.getRange()).to.eql([10, 60]);
    expect(getTilePixel(source, 20, 10)).to.eql([40, 1]);
    // Without index files, one request reads the headers of the small file
    expect(
      mock.requests.filter((r) => r.url === URL).map((r) => r.range),
    ).to.eql(['bytes=0-4095']);
    source.dispose();
  });

  it('reads the message headers at the offsets of the index file', async function () {
    serve({[URL]: bytes, [`${URL}.idx`]: IDX});
    const source = new GRIB2({
      url: URL,
      indexUrl: `${URL}.idx`,
      message: {discipline: 0, parameter: 2},
      worker: false,
    });
    expect(await waitForState(source), String(source.getError())).to.equal(
      'ready',
    );
    expect(source.getField()).to.include({
      index: 2,
      field: 1,
      parameter: 2,
      variable: 'VGRD',
      length: messages[1].length,
    });
    expect(source.getRange()).to.eql([7, 12]);
    // Both messages at once, the selected one is read from the cache
    const dataRequests = mock.requests.filter((r) => r.url === URL);
    expect(dataRequests.map((r) => r.range)).to.eql([
      `bytes=${offsets[0]}-${offsets[1] - 1}`,
      `bytes=${offsets[1]}-${offsets[1] + 4095}`,
    ]);
    expect(dataRequests.every((r) => r.cache === 'no-store')).to.be.true;
    source.dispose();
  });

  it('reads the message headers while guessed index files are tried', async function () {
    serve({[URL]: bytes}, {[`${URL}.idx`]: 200});
    const source = new GRIB2({url: URL, message: 1, worker: false});
    expect(await waitForState(source), String(source.getError())).to.equal(
      'ready',
    );
    expect(source.getField()).to.include({index: 1, parameter: 1});
    // Found before the missing .idx file is answered, so .index isn't tried yet
    const urls = mock.requests.map((r) => r.url);
    expect(urls).to.contain(`${URL}.idx`);
    expect(urls).not.to.contain('https://example.com/data/file.index');
    source.dispose();
  });

  it('uses a guessed index file that is found before the headers', async function () {
    serve({[URL]: bytes, [`${URL}.idx`]: IDX}, {[URL]: 100});
    const source = new GRIB2({url: URL, message: 2, worker: false});
    expect(await waitForState(source), String(source.getError())).to.equal(
      'ready',
    );
    expect(source.getField()).to.include({index: 2, variable: 'VGRD'});
    source.dispose();
  });

  it('only reads the headers after the index file for filters by its properties', async function () {
    serve({[URL]: bytes, [`${URL}.idx`]: IDX}, {[`${URL}.idx`]: 50});
    const source = new GRIB2({url: URL, message: {variable: 'UGRD'}});
    expect(await waitForState(source), String(source.getError())).to.equal(
      'ready',
    );
    expect(source.getField()).to.include({index: 1, variable: 'UGRD'});
    expect(mock.requests[0].url).to.equal(`${URL}.idx`);
    expect(
      mock.requests.filter((r) => r.url === URL).map((r) => r.range),
    ).to.eql([`bytes=${offsets[1]}-`]);
    source.dispose();
  });

  it('selects fields by position and lists the fields', async function () {
    serve({[URL]: bytes});
    const source = new GRIB2({url: URL, message: 0, indexUrl: false});
    expect(await waitForState(source), String(source.getError())).to.equal(
      'ready',
    );
    expect(source.getRange()).to.eql([1, 6]);
    const fields = await source.listFields();
    expect(fields.map((f) => f.parameter)).to.eql([0, 1, 2]);
    source.dispose();
  });

  it('reports fields that are not found', async function () {
    serve({[URL]: bytes, [`${URL}.idx`]: IDX});
    const source = new GRIB2({url: URL, message: {variable: 'RH'}});
    expect(await waitForState(source)).to.equal('error');
    expect(source.getError().message).to.match(/no matching field/);
  });

  it('enforces the grid point limit before decoding', async function () {
    serve({[URL]: bytes});
    const source = new GRIB2({url: URL, maxGridPoints: 5});
    expect(await waitForState(source)).to.equal('error');
    expect(source.getError().message).to.match(/limit is 5 points/);
  });

  it('enforces the message size limit', async function () {
    serve({[URL]: bytes, [`${URL}.idx`]: IDX});
    const source = new GRIB2({url: URL, maxMessageBytes: 50});
    expect(await waitForState(source)).to.equal('error');
    expect(source.getError().message).to.match(/limit is 50 bytes/);
  });

  it('enforces the message size limit for cached messages', async function () {
    serve({[URL]: bytes, [`${URL}.idx`]: IDX});
    const first = new GRIB2({url: URL, message: {variable: 'VGRD'}});
    expect(await waitForState(first), String(first.getError())).to.equal(
      'ready',
    );
    first.dispose();
    // The last message of the index file is read from the cache
    const limit = messages[1].length - 1;
    const second = new GRIB2({
      url: URL,
      message: {variable: 'VGRD'},
      maxMessageBytes: limit,
    });
    expect(await waitForState(second)).to.equal('error');
    expect(second.getError().message).to.match(
      new RegExp(`limit is ${limit} bytes`),
    );
  });

  it('reads the headers with a message size limit below the window size', async function () {
    serve({[URL]: bytes});
    expect(bytes.length).to.be.below(1024);
    const source = new GRIB2({
      url: URL,
      message: {parameter: 1},
      indexUrl: false,
      maxMessageBytes: 1024,
      worker: false,
    });
    expect(await waitForState(source), String(source.getError())).to.equal(
      'ready',
    );
    expect(source.getField()).to.include({index: 1, parameter: 1});
    source.dispose();
  });

  it('passes the properties of the index file and the headers to functions', async function () {
    serve({[URL]: bytes, [`${URL}.idx`]: IDX});
    const source = new GRIB2({
      url: URL,
      indexUrl: `${URL}.idx`,
      message: (field) => field.variable === 'VGRD' && field.parameter === 2,
      worker: false,
    });
    expect(await waitForState(source), String(source.getError())).to.equal(
      'ready',
    );
    expect(source.getField()).to.include({
      index: 2,
      variable: 'VGRD',
      parameter: 2,
    });
    source.dispose();
  });

  it('keeps loading a shared index file if another source is disposed', async function () {
    serve({[URL]: bytes, [`${URL}.idx`]: IDX}, {[`${URL}.idx`]: 50});
    const base = mock.fetch;
    window.fetch = /** @type {*} */ (
      (url, init = {}) =>
        new Promise((resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(init.signal.reason),
          );
          base(url, init).then(resolve, reject);
        })
    );
    const options = {
      url: URL,
      indexUrl: `${URL}.idx`,
      message: {variable: 'VGRD'},
      worker: false,
    };
    const first = new GRIB2(options);
    const second = new GRIB2(options);
    first.dispose();
    expect(await waitForState(second), String(second.getError())).to.equal(
      'ready',
    );
    expect(second.getField()).to.include({index: 2, variable: 'VGRD'});
    second.dispose();
  });

  it("doesn't share cached bytes between sources with other headers", async function () {
    serve({[URL]: bytes});
    const first = new GRIB2({
      url: URL,
      indexUrl: false,
      headers: {Authorization: 'Bearer a'},
      worker: false,
    });
    expect(await waitForState(first), String(first.getError())).to.equal(
      'ready',
    );
    first.dispose();
    const before = mock.requests.length;
    const second = new GRIB2({
      url: URL,
      indexUrl: false,
      headers: {Authorization: 'Bearer b'},
      worker: false,
    });
    expect(await waitForState(second), String(second.getError())).to.equal(
      'ready',
    );
    const own = mock.requests.slice(before);
    expect(own.length).to.be.greaterThan(0);
    expect(own.every((r) => r.headers?.Authorization === 'Bearer b')).to.be
      .true;
    second.dispose();
  });

  it('waits for guessed index files for functions', async function () {
    serve({[URL]: bytes, [`${URL}.idx`]: IDX}, {[`${URL}.idx`]: 50});
    const source = new GRIB2({
      url: URL,
      message: (f) => f.variable === 'VGRD' || f.parameter === 1,
      worker: false,
    });
    expect(await waitForState(source), String(source.getError())).to.equal(
      'ready',
    );
    expect(source.getField()).to.include({index: 2, variable: 'VGRD'});
    source.dispose();
  });

  it('uses the index options of each source', async function () {
    serve({[URL]: bytes, [`${URL}.idx`]: IDX});
    const first = new GRIB2({url: URL, indexUrl: false, worker: false});
    expect(await waitForState(first), String(first.getError())).to.equal(
      'ready',
    );
    first.dispose();
    const second = new GRIB2({
      url: URL,
      indexUrl: `${URL}.idx`,
      message: {variable: 'VGRD'},
      worker: false,
    });
    expect(await waitForState(second), String(second.getError())).to.equal(
      'ready',
    );
    expect(second.getField()).to.include({index: 2, variable: 'VGRD'});
    second.dispose();
  });
});
