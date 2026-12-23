import WebGLTileLayer from 'ol/layer/WebGLTile.js';
import STAC from '../../../../../src/ol/layer/STAC.js';
import GRIB2 from '../../../../../src/ol/source/GRIB2.js';
import {clearIndexCache} from '../../../../../src/ol/source/grib2/index.js';
import SourceType from '../../../../../src/ol/source/type.js';
import {
  buildFile,
  buildMessage,
  createFetchMock,
} from '../source/grib2/fixtures.js';

const GRIB_URL = 'https://example.com/data/forecast.grib2';
const INDEX_URL = 'https://example.com/data/forecast.index';

const GRID = {
  template: 0,
  nx: 3,
  ny: 2,
  la1: 1,
  lo1: 0,
  la2: 0,
  lo2: 1,
  dx: 0.5,
  dy: 1,
};
const {bytes, offsets} = buildFile([
  buildMessage(GRID, [{values: [1, 2, 3, 4, 5, 6], parameter: 0}]),
  buildMessage(GRID, [{values: [10, 20, 30, 40, 50, 60], parameter: 1}]),
]);
const INDEX = [
  `{"param": "2t", "levtype": "sfc", "_offset": ${offsets[0]}, "_length": ${offsets[1]}}`,
  `{"param": "tp", "levtype": "sfc", "_offset": ${offsets[1]}, "_length": ${bytes.length - offsets[1]}}`,
].join('\n');

function createItem(assets) {
  return {
    type: 'Feature',
    stac_version: '1.1.0',
    id: 'forecast',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ],
    },
    bbox: [0, 0, 1, 1],
    properties: {datetime: '2026-12-16T06:00:00Z'},
    links: [],
    assets,
  };
}

const GRIB_ASSET = {
  href: GRIB_URL,
  type: 'application/grib; edition=2',
  roles: ['data'],
};

// The events are only dispatched once the group is added to a map
function layersReady(group) {
  return group.initialLayers_;
}

describe('ol/layer/STAC with GRIB2 assets', function () {
  let originalFetch;
  let mock;

  beforeEach(function () {
    clearIndexCache();
    originalFetch = window.fetch;
    mock = createFetchMock(
      {[GRIB_URL]: bytes, [INDEX_URL]: INDEX},
      {passThrough: originalFetch.bind(window)},
    );
    window.fetch = /** @type {*} */ (mock.fetch);
  });

  afterEach(function () {
    window.fetch = originalFetch;
  });

  it('never shows GRIB2 assets by default', async function () {
    const group = new STAC({data: createItem({data: GRIB_ASSET})});
    await layersReady(group);
    expect(group.hasOnlyBounds()).to.be.true;
    expect(mock.requests).to.have.length(0);
  });

  it('shows a requested GRIB2 asset', async function () {
    const calls = [];
    const group = new STAC({
      data: createItem({
        data: GRIB_ASSET,
        // Detected by its URL, the role is not standardized
        index: {href: INDEX_URL},
      }),
      dataSources: ['data'],
      bands: [2],
      getRequestHeaders: {Authorization: 'Bearer x'},
      getSourceOptions(type, options) {
        calls.push({type, options});
        return options;
      },
    });
    group.on('error', (e) => {
      throw e.error;
    });
    await layersReady(group);
    expect(calls.map((c) => String(c.type))).to.eql(['GRIB2']);
    expect(calls[0].type).to.equal(SourceType.GRIB2);
    expect(calls[0].options).to.include({url: GRIB_URL, message: 1});
    expect(calls[0].options.indexUrl).to.eql([INDEX_URL]);
    expect(calls[0].options.guessedIndexUrl).to.be.false;
    expect(calls[0].options.headers).to.eql({Authorization: 'Bearer x'});

    const layer = group
      .getLayersArray()
      .find((l) => l instanceof WebGLTileLayer);
    expect(layer).to.be.ok;
    const source = /** @type {GRIB2} */ (layer.getSource());
    expect(source).to.be.instanceOf(GRIB2);
    expect(source.getField()).to.include({param: 'tp', index: 1});
    // Stretched over the value range of the data without STAC metadata
    expect(JSON.stringify(layer.getStyle?.() ?? layer.style_)).to.contain('60');
    expect(mock.requests.every((r) => r.headers?.Authorization === 'Bearer x'))
      .to.be.true;
  });

  it('selects the message through getSourceOptions', async function () {
    const group = new STAC({
      data: createItem({data: GRIB_ASSET}),
      dataSources: ['data'],
      getSourceOptions(type, options) {
        return Object.assign({}, options, {
          indexUrl: [INDEX_URL],
          message: {param: '2t'},
        });
      },
    });
    await layersReady(group);
    const layer = group
      .getLayersArray()
      .find((l) => l instanceof WebGLTileLayer);
    const source = /** @type {GRIB2} */ (layer.getSource());
    expect(source.getField()).to.include({param: '2t', index: 0});
    expect(source.getRange()).to.eql([1, 6]);
  });

  it('guesses the index files without an index asset', async function () {
    const calls = [];
    const group = new STAC({
      data: createItem({data: GRIB_ASSET}),
      dataSources: ['data'],
      bands: [2],
      getSourceOptions(type, options) {
        calls.push(options);
        return options;
      },
    });
    await layersReady(group);
    // NOAA before ECMWF, the message headers are read meanwhile
    expect(calls[0].indexUrl).to.eql([`${GRIB_URL}.idx`, INDEX_URL]);
    expect(calls[0].guessedIndexUrl).to.be.true;
    expect(mock.requests[0].url).to.equal(`${GRIB_URL}.idx`);
    const layer = group
      .getLayersArray()
      .find((l) => l instanceof WebGLTileLayer);
    const source = /** @type {GRIB2} */ (layer.getSource());
    expect(source.getField()).to.include({index: 1});
  });

  it('only uses index files that get the same headers', async function () {
    const OTHER_INDEX_URL = 'https://other.example.org/forecast.index';
    mock = createFetchMock({
      [GRIB_URL]: bytes,
      [INDEX_URL]: INDEX,
      [OTHER_INDEX_URL]: INDEX,
    });
    window.fetch = /** @type {*} */ (mock.fetch);
    const calls = [];
    const group = new STAC({
      data: createItem({data: GRIB_ASSET, index: {href: INDEX_URL}}),
      dataSources: ['data'],
      getRequestUrl: (ref, url) => (url === INDEX_URL ? OTHER_INDEX_URL : null),
      getRequestHeaders: (ref, url) =>
        url.startsWith('https://example.com/')
          ? {Authorization: 'Bearer x'}
          : null,
      getSourceOptions(type, options) {
        calls.push(options);
        return options;
      },
    });
    await layersReady(group);
    expect(calls[0].indexUrl).to.eql([]);
    expect(mock.requests.map((r) => r.url)).not.to.contain(OTHER_INDEX_URL);
    expect(mock.requests.every((r) => r.headers?.Authorization === 'Bearer x'))
      .to.be.true;
  });

  it('detects GRIB2 by the media type only', async function () {
    const group = new STAC({
      data: createItem({data: {href: GRIB_URL, roles: ['data']}}),
      dataSources: ['data'],
    });
    await layersReady(group);
    expect(group.hasOnlyBounds()).to.be.true;
    expect(mock.requests).to.have.length(0);
  });

  it('reports errors of requested GRIB2 assets', async function () {
    const errors = [];
    const group = new STAC({
      data: createItem({data: GRIB_ASSET}),
      dataSources: ['data'],
      maxDisplayPixels: 4,
    });
    group.on('error', (e) => errors.push(e.error));
    await layersReady(group);
    group.flush_(true);
    expect(errors).to.have.length(1);
    expect(errors[0].message).to.match(/limit is 4 points/);
  });
});
