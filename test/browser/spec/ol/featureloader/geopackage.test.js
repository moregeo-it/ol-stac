import {containsCoordinate} from 'ol/extent.js';
import {get as getProjection} from 'ol/proj.js';
import VectorSource from 'ol/source/Vector.js';
import {
  createGeoPackageLoader,
  geoPackageMediaTypes,
} from '../../../../../src/ol/featureloader/geopackage.js';
import {
  createRangeFetch,
  loadSample,
  restoreFetch,
  stubFetch,
} from './geopackage/fixtures.js';

describe('ol/featureloader/geopackage', function () {
  let bytes;

  beforeAll(async function () {
    bytes = await loadSample();
  });

  beforeEach(function () {
    stubFetch(createRangeFetch(bytes));
  });

  afterEach(function () {
    restoreFetch();
  });

  /**
   * @param {Object} [options] The options.
   * @return {{loader: import("../../../../../src/ol/featureloader/RangeLoader.js").default, source: VectorSource}} The loader and its source.
   */
  function create(options) {
    const loader = createGeoPackageLoader(
      Object.assign({url: 'sample.gpkg', worker: false, loadDelay: 0}, options),
    );
    const source = new VectorSource({
      loader: loader.loader,
      strategy: loader.strategy,
    });
    return {loader, source};
  }

  /**
   * @param {{loader: *, source: VectorSource}} target The loader and its source.
   * @param {Array<number>} extent The extent in EPSG:4326.
   * @return {Promise<{features: Array<*>, limit: *}>} The result of the load.
   */
  function load({loader, source}, extent) {
    return new Promise((resolve) => {
      const limits = [];
      loader.on('loadlimit', (event) => limits.push(event.limit));
      source.once('featuresloadend', (event) =>
        setTimeout(() => resolve({features: event.features, limit: limits[0]})),
      );
      source.loadFeatures(extent, 0.001, getProjection('EPSG:4326'));
    });
  }

  it('has the media type', function () {
    expect(geoPackageMediaTypes).to.eql(['application/geopackage+sqlite3']);
  });

  it('loads the features of a view', async function () {
    const target = create();
    const {features, limit} = await load(target, [2.5, 3.5, 5.5, 4.5]);
    expect(features.map((f) => f.getId()).sort((a, b) => a - b)).to.eql([
      84, 85, 86,
    ]);
    expect(limit).to.equal(undefined);
    const feature = target.source.getFeatureById(85);
    expect(feature.get('name')).to.equal('point 85 ü');
    expect(feature.getGeometry().getCoordinates()).to.eql([4, 4]);
    expect(await target.loader.getDataExtent('EPSG:4326')).to.eql([
      0, 0, 32.99, 30.5,
    ]);
    target.loader.dispose();
  });

  it('skips views with too many features and provides an overview', async function () {
    const target = create({maxFeatures: 20});
    const {features, limit} = await load(target, [-1, -1, 25, 25]);
    expect(features).to.have.length(0);
    expect(limit.reason).to.equal('estimate');
    const overview = await target.loader.getOverview('EPSG:4326');
    expect(overview.length).to.be.greaterThan(0);
    target.loader.dispose();
  });

  it('provides samples of the cells of a view', async function () {
    const target = create({maxFeatures: 20});
    const {limit} = await load(target, [-1, -1, 12.5, 25]);
    expect(limit.reason).to.equal('estimate');
    const cells = await target.loader.getOverview('EPSG:4326');
    const samples = await target.loader.getSamples(5);
    expect(samples).to.have.length(5);
    expect(new Set(samples.map((f) => f.getId())).size).to.equal(5);
    samples.forEach((sample) => {
      const coordinate = sample.getGeometry().getCoordinates();
      expect(
        cells.some((cell) => containsCoordinate(cell.extent, coordinate)),
      ).to.equal(true);
    });
    // Samples are read only once
    const requests = target.loader.getStats().requests;
    expect(await target.loader.getSamples(5)).to.eql(samples);
    expect(target.loader.getStats().requests).to.equal(requests);
    target.loader.dispose();
  });

  it('limits the number of features per view', async function () {
    const target = create({maxFeatures: 20});
    const {features, limit} = await load(target, [-0.5, -0.5, 4.5, 4.5]);
    expect(features).to.have.length(20);
    expect(limit.reason).to.equal('features');
    expect(limit.estimate).to.equal(25);
    target.loader.dispose();
  });

  it('loads tables without spatial index completely if small', async function () {
    const target = create({table: 'no_index'});
    const {features} = await load(target, [0, 0, 1, 1]);
    expect(features).to.have.length(5);
    target.loader.dispose();
  });

  it('shows nothing for tables without spatial index that exceed the limits', async function () {
    const target = create({table: 'no_index', maxFeatures: 3});
    const {features, limit} = await load(target, [0, 0, 1, 1]);
    expect(features).to.have.length(0);
    expect(limit.reason).to.equal('nospatialindex');
    target.loader.dispose();
  });

  it('reports files that are not GeoPackages', async function () {
    stubFetch(createRangeFetch(new Uint8Array(4096)));
    const target = create();
    const errors = [];
    target.loader.on('error', (event) => errors.push(event.error));
    await new Promise((resolve) => {
      target.source.once('featuresloaderror', resolve);
      target.source.loadFeatures(
        [0, 0, 1, 1],
        0.001,
        getProjection('EPSG:4326'),
      );
    });
    expect(errors[0].message).to.equal('Not an SQLite database');
    expect(target.loader.getError()).to.equal(errors[0]);
    target.loader.dispose();
  });
});
