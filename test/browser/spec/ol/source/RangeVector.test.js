import {get as getProjection} from 'ol/proj.js';
import FlatGeobufSource from '../../../../../src/ol/source/FlatGeobuf.js';
import {subtractExtents} from '../../../../../src/ol/source/RangeVector.js';
import {
  buildFlatGeobuf,
  createGrid,
  createRangeFetch,
} from './flatgeobuf/fixtures.js';

const URL = 'https://example.com/points.fgb';

describe('ol/source/RangeVector', function () {
  let originalFetch;

  beforeEach(function () {
    originalFetch = window.fetch;
  });

  afterEach(function () {
    window.fetch = originalFetch;
  });

  function serve(file) {
    window.fetch = /** @type {*} */ (createRangeFetch({[URL]: file}).fetch);
  }

  /**
   * @param {import("../../../../../src/ol/source/RangeVector.js").default} source The source.
   * @param {Array<number>} extent The extent in EPSG:4326.
   * @return {Promise<{features: Array<*>, limit: *}>} The result of the load.
   */
  function load(source, extent) {
    return new Promise((resolve) => {
      const limits = [];
      source.on('loadlimit', (event) => limits.push(event.limit));
      source.once('featuresloadend', (event) =>
        // The limit is reported after the features are added
        setTimeout(() => resolve({features: event.features, limit: limits[0]})),
      );
      source.loadFeatures(extent, 0.001, getProjection('EPSG:4326'));
    });
  }

  it('loads the features of a view', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const source = new FlatGeobufSource({
      url: URL,
      worker: false,
      loadDelay: 0,
    });
    const {features, limit} = await load(source, [2.5, 2.5, 4.5, 3.5]);
    expect(limit).to.equal(undefined);
    expect(features.map((f) => f.get('name')).sort()).to.eql(['p63', 'p64']);
    expect(source.getStats().requests).to.be.greaterThan(0);
    expect((await source.getInfo()).count).to.equal(400);
  });

  it('skips views with far too many features and provides an overview', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const source = new FlatGeobufSource({
      url: URL,
      worker: false,
      loadDelay: 0,
      maxFeatures: 20,
    });
    const {features, limit} = await load(source, [-1, -1, 20, 20]);
    expect(features).to.have.length(0);
    expect(limit.reason).to.equal('estimate');
    expect(source.getLimit()).to.equal(limit);
    const overview = await source.getOverviewFeatures('EPSG:4326');
    expect(overview.reduce((sum, f) => sum + f.get('count'), 0)).to.equal(400);
    expect(source.getOverviewRevision()).to.be.greaterThan(0);
  });

  it('provides the cells and samples of the current view', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const source = new FlatGeobufSource({
      url: URL,
      worker: false,
      loadDelay: 0,
      maxFeatures: 10,
      maxOverviewCells: 100,
    });
    const {limit} = await load(source, [-1, -1, 9.5, 20]);
    expect(limit.reason).to.equal('estimate');
    const cells = await source.getOverviewFeatures('EPSG:4326');
    const count = cells.reduce((sum, f) => sum + f.get('count'), 0);
    // Nodes of 4 points (x 0-3, 4-7, 8-11) in each row cover the left half of the grid
    expect(count).to.equal(240);
    expect(cells.every((f) => f.get('radius') > 0)).to.equal(true);
    const samples = await source.getSamples(5);
    expect(samples).to.have.length(5);
    expect(
      samples.every((f) => f.getGeometry().getCoordinates()[0] < 10),
    ).to.equal(true);
    expect(source.getFeatures()).to.have.length(0);
  });

  it('shows files without spatial index only completely', async function () {
    serve(buildFlatGeobuf(createGrid(5, 4), 0));
    const source = new FlatGeobufSource({
      url: URL,
      worker: false,
      loadDelay: 0,
      maxFeatures: 10,
    });
    const {features, limit} = await load(source, [-1, -1, 10, 10]);
    expect(features).to.have.length(0);
    expect(limit).to.eql({reason: 'nospatialindex', estimate: 20});
    const cells = await source.getOverview('EPSG:4326');
    expect(cells).to.eql([{extent: [0, 0, 4, 3], count: 20, exact: true}]);
  });

  it('subtracts loaded extents', function () {
    expect(subtractExtents([0, 0, 10, 10], [[0, 0, 5, 10]])).to.eql([
      [5, 0, 10, 10],
    ]);
    expect(subtractExtents([0, 0, 10, 10], [[-1, -1, 11, 11]])).to.eql([]);
  });
});
