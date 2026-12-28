import {get as getProjection} from 'ol/proj.js';
import {register} from 'ol/proj/proj4.js';
import VectorSource from 'ol/source/Vector.js';
import proj4 from 'proj4';
import {createFlatGeobufLoader} from '../../../../../src/ol/featureloader/flatgeobuf.js';
import {subtractExtents} from '../../../../../src/ol/featureloader/RangeLoader.js';
import {
  buildFlatGeobuf,
  createGrid,
  createRangeFetch,
} from './flatgeobuf/fixtures.js';

const URL = 'https://example.com/points.fgb';

describe('ol/featureloader/RangeLoader', function () {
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
   * @param {import("../../../../../src/ol/featureloader/flatgeobuf.js").Options} options The options.
   * @return {{loader: import("../../../../../src/ol/featureloader/RangeLoader.js").default, source: VectorSource}} The loader and its source.
   */
  function create(options) {
    const loader = createFlatGeobufLoader(
      Object.assign({url: URL, worker: false, loadDelay: 0}, options),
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
        // The limit is reported after the features are added
        setTimeout(() => resolve({features: event.features, limit: limits[0]})),
      );
      source.loadFeatures(extent, 0.001, getProjection('EPSG:4326'));
    });
  }

  it('loads the features of a view', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({maxFeatures: 100});
    const {features, limit} = await load(target, [2.5, 2.5, 4.5, 3.5]);
    expect(limit).to.equal(undefined);
    expect(features.map((f) => f.get('name')).sort()).to.eql(['p63', 'p64']);
    expect(target.loader.getStats().requests).to.be.greaterThan(0);
    expect((await target.loader.getInfo()).count).to.equal(400);
  });

  it('reads small files with spatial index completely with the first view', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({});
    const {features, limit} = await load(target, [2.5, 2.5, 4.5, 3.5]);
    expect(limit).to.equal(undefined);
    expect(features).to.have.length(400);
    const requests = target.loader.getStats().requests;
    expect(
      (await load(target, [10.5, 10.5, 12.5, 12.5])).features,
    ).to.have.length(0);
    expect(target.loader.getStats().requests).to.equal(requests);
    expect(target.source.getFeatures()).to.have.length(400);
  });

  it('reads small files completely if the size is only known from the metadata', async function () {
    const file = buildFlatGeobuf(createGrid(20, 20), 4);
    const view = [2.5, 2.5, 4.5, 3.5];
    window.fetch = /** @type {*} */ (
      createRangeFetch({[URL]: file}, {hideSize: true}).fetch
    );
    // Without size, the views are read one by one
    expect((await load(create({}), view)).features).to.have.length(2);
    expect(
      (await load(create({size: file.length}), view)).features,
    ).to.have.length(400);
    // A size that is too small doesn't cut off features
    expect(
      (await load(create({size: file.length / 2}), view)).features,
    ).to.have.length(400);
  });

  it('skips views with far too many features and provides an overview', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({
      maxFeatures: 20,
    });
    const {features, limit} = await load(target, [-1, -1, 20, 20]);
    expect(features).to.have.length(0);
    expect(limit.reason).to.equal('estimate');
    expect(target.loader.getLimit()).to.equal(limit);
    const overview = await target.loader.getOverviewFeatures('EPSG:4326');
    expect(overview.reduce((sum, f) => sum + f.get('count'), 0)).to.equal(400);
    expect(target.loader.getOverviewRevision()).to.be.greaterThan(0);
  });

  it('shows the overview instead of the features of a view that hits the feature limit', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({maxFeatures: 8});
    // 9 features, more than the limit, but not enough to skip the view
    const {features, limit} = await load(target, [0.5, 0.5, 3.5, 3.5]);
    expect(limit).to.eql({reason: 'features', estimate: 9});
    expect(features).to.have.length(0);
    expect(target.source.getFeatures()).to.have.length(0);
    const cells = await target.loader.getOverviewFeatures('EPSG:4326');
    expect(cells.reduce((sum, f) => sum + f.get('count'), 0)).to.be.at.least(9);
  });

  it('provides the cells and samples of the current view', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({
      maxFeatures: 10,
      maxOverviewCells: 100,
    });
    const {limit} = await load(target, [-1, -1, 9.5, 20]);
    expect(limit.reason).to.equal('estimate');
    const cells = await target.loader.getOverviewFeatures('EPSG:4326');
    const count = cells.reduce((sum, f) => sum + f.get('count'), 0);
    // Nodes of 4 points (x 0-3, 4-7, 8-11) in each row cover the left half of the grid
    expect(count).to.equal(240);
    expect(cells.every((f) => f.get('radius') > 0)).to.equal(true);
    const samples = await target.loader.getSamples(5);
    expect(samples).to.have.length(5);
    expect(
      samples.every((f) => f.getGeometry().getCoordinates()[0] < 10),
    ).to.equal(true);
    expect(target.source.getFeatures()).to.have.length(0);
  });

  it('shows files without spatial index only completely', async function () {
    serve(buildFlatGeobuf(createGrid(5, 4), 0));
    const target = create({
      maxFeatures: 10,
    });
    const {features, limit} = await load(target, [-1, -1, 10, 10]);
    expect(features).to.have.length(0);
    expect(limit).to.eql({reason: 'nospatialindex', estimate: 20});
    const cells = await target.loader.getOverview('EPSG:4326');
    expect(cells).to.eql([{extent: [0, 0, 4, 3], count: 20, exact: true}]);
  });

  it('loads evicted views again', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    // More than twice the maximum number of features are evicted
    const target = create({maxFeatures: 5});
    const views = [0.5, 4.5, 8.5].map((x) => [x, 0.5, x + 2, 2.5]);
    for (const view of views) {
      const {features} = await load(target, view);
      expect(features).to.have.length(4);
    }
    expect(target.source.getFeatures()).to.have.length(4);
    const {features} = await load(target, views[0]);
    expect(features).to.have.length(4);
  });

  it('shows the overview instead of the features of a view that hits the byte limit', async function () {
    const file = buildFlatGeobuf(createGrid(20, 20), 4);
    const view = [-0.5, -0.5, 9.5, 4.5];
    serve(file);
    const unlimited = create({maxFeatures: 100});
    await unlimited.loader.getInfo();
    const opened = unlimited.loader.getStats().bytes;
    expect((await load(unlimited, view)).features).to.have.length(50);
    const needed = unlimited.loader.getStats().bytes - opened;

    serve(file);
    const target = create({maxFeatures: 100, maxBytes: needed - 1});
    await target.loader.getInfo();
    const {features, limit} = await load(target, view);
    expect(limit.reason).to.equal('bytes');
    // Only some parts of the view would show data
    expect(features).to.have.length(0);
    expect(target.source.getFeatures()).to.have.length(0);
    const cells = await target.loader.getOverviewFeatures('EPSG:4326');
    expect(
      cells.reduce((sum, cell) => sum + cell.get('count'), 0),
    ).to.be.at.least(50);
  });

  it('does not read the features of a view that needs more bytes than allowed', async function () {
    const file = buildFlatGeobuf(createGrid(100, 100), 16);
    const view = [-0.5, -0.5, 39.5, 9.5];
    serve(file);
    const unlimited = create({maxFeatures: 1000});
    await unlimited.loader.getInfo();
    const opened = unlimited.loader.getStats().bytes;
    await load(unlimited, view);
    const needed = unlimited.loader.getStats().bytes - opened;

    serve(file);
    const target = create({maxFeatures: 1000, maxBytes: needed / 2});
    await target.loader.getInfo();
    const calls = vi.spyOn(target.loader.client_, 'call');
    const {limit} = await load(target, view);
    expect(limit.reason).to.equal('bytes');
    // The sizes of the features are known from the spatial index
    expect(calls.mock.calls.map(([method]) => method)).not.to.include('read');
  });

  it('shares the feature limit between the extents of a frame', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({maxFeatures: 5});
    const limits = [];
    const done = new Promise((resolve) =>
      target.loader.on('loadlimit', (event) => {
        limits.push(event.limit);
        resolve();
      }),
    );
    const projection = getProjection('EPSG:4326');
    // Like both sides of the antimeridian
    target.source.loadFeatures([0.5, 0.5, 2.5, 2.5], 0.001, projection);
    target.source.loadFeatures([8.5, 0.5, 10.5, 2.5], 0.001, projection);
    await done;
    // The second extent doesn't fit into the remaining limit, so the whole view shows the overview
    expect(target.source.getFeatures()).to.have.length(0);
    expect(limits.map((limit) => limit.reason)).to.eql(['features']);
    const cells = await target.loader.getOverviewFeatures(projection);
    const near = (x) =>
      cells.some(
        (cell) => Math.abs(cell.getGeometry().getCoordinates()[0] - x) < 3,
      );
    expect(near(1.5)).to.equal(true);
    expect(near(9.5)).to.equal(true);
  });

  it('counts the cells that intersect several extents of a frame once', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({maxFeatures: 5});
    const done = new Promise((resolve) =>
      target.loader.on('loadlimit', resolve),
    );
    const projection = getProjection('EPSG:4326');
    target.source.loadFeatures([-1, -1, 12, 20], 0.001, projection);
    target.source.loadFeatures([8, -1, 20, 20], 0.001, projection);
    await done;
    const cells = await target.loader.getOverviewFeatures(projection);
    const keys = cells.map((cell) => cell.get('extent').join());
    expect(new Set(keys).size).to.equal(keys.length);
    expect(cells.reduce((sum, cell) => sum + cell.get('count'), 0)).to.equal(
      400,
    );
  });

  it('removes the features of earlier views when a view hits a limit', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({maxFeatures: 5});
    expect((await load(target, [2.5, 2.5, 4.5, 3.5])).features).to.have.length(
      2,
    );
    const {limit} = await load(target, [-1, -1, 20, 20]);
    expect(limit.reason).to.equal('estimate');
    // The overview and the features are not shown together
    expect(target.source.getFeatures()).to.have.length(0);
    expect((await load(target, [2.5, 2.5, 4.5, 3.5])).features).to.have.length(
      2,
    );
  });

  it('hides the overview before the features of a view are added', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({maxFeatures: 5});
    await load(target, [-1, -1, 20, 20]);
    expect(target.loader.getLimit().reason).to.equal('estimate');
    const states = [];
    target.loader.on('change', () =>
      states.push([
        target.loader.getLimit(),
        target.source.getFeatures().length,
      ]),
    );
    // Zooming in releases the paused view
    const loaded = new Promise((resolve) =>
      target.source.once('featuresloadend', resolve),
    );
    target.source.loadFeatures(
      [2.5, 2.5, 4.5, 3.5],
      0.0005,
      getProjection('EPSG:4326'),
    );
    await loaded;
    expect(states[0]).to.eql([null, 0]);
    expect(target.source.getFeatures()).to.have.length(2);
  });

  it('reports the limit again when returning to a paused view', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({maxFeatures: 5});
    const dense = [-1, -1, 20, 20];
    expect((await load(target, dense)).limit.reason).to.equal('estimate');
    // A view of the same size without features
    expect((await load(target, [30, 30, 51, 51])).limit).to.equal(undefined);
    expect(target.loader.getLimit()).to.equal(null);
    const revision = target.loader.getOverviewRevision();
    target.source.loadFeatures(dense, 0.001, getProjection('EPSG:4326'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(target.loader.getLimit()?.reason).to.equal('estimate');
    expect(target.loader.getOverviewRevision()).to.be.greaterThan(revision);
  });

  it('loads the features again after the source is refreshed', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({maxFeatures: 100});
    const view = [2.5, 2.5, 4.5, 3.5];
    expect((await load(target, view)).features).to.have.length(2);
    target.source.refresh();
    expect(target.source.getFeatures()).to.have.length(0);
    expect((await load(target, view)).features).to.have.length(2);
    expect(target.source.getFeatures()).to.have.length(2);
  });

  it('loads files without spatial index again after the source is refreshed', async function () {
    serve(buildFlatGeobuf(createGrid(5, 4), 0));
    const target = create({});
    expect((await load(target, [-1, -1, 10, 10])).features).to.have.length(20);
    target.source.refresh();
    expect((await load(target, [-1, -1, 10, 10])).features).to.have.length(20);
  });

  it('can only be used by one source', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({});
    await load(target, [2.5, 2.5, 4.5, 3.5]);
    const other = new VectorSource({
      loader: target.loader.loader,
      strategy: target.loader.strategy,
    });
    expect(() =>
      other.loadFeatures([0, 0, 1, 1], 0.001, getProjection('EPSG:4326')),
    ).to.throw(/only be used by one vector source/);
  });

  it('stops loading when disposed', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const target = create({});
    target.source.loadFeatures(
      [2.5, 2.5, 4.5, 3.5],
      0.001,
      getProjection('EPSG:4326'),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    target.loader.dispose();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(target.source.getFeatures()).to.have.length(0);
  });

  it('starts the limits of the first view after opening', async function () {
    const {fetch} = createRangeFetch({
      [URL]: buildFlatGeobuf(createGrid(20, 20), 4),
    });
    let requests = 0;
    window.fetch = /** @type {*} */ (
      async (input, init) => {
        if (++requests === 1) {
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        return fetch(input, init);
      }
    );
    const target = create({maxFeatures: 100, maxDuration: 100});
    const {features, limit} = await load(target, [2.5, 2.5, 4.5, 3.5]);
    expect(limit).to.equal(undefined);
    expect(features).to.have.length(2);
  });

  it('does not load failed views again until the view changes', async function () {
    const {fetch} = createRangeFetch({
      [URL]: buildFlatGeobuf(createGrid(20, 20), 4),
    });
    let fail = false;
    let requests = 0;
    window.fetch = /** @type {*} */ (
      async (input, init) => {
        requests++;
        return fail ? new Response('', {status: 500}) : fetch(input, init);
      }
    );
    const target = create({});
    await target.loader.getInfo();
    const errors = [];
    target.loader.on('error', (event) => errors.push(event.error));
    const projection = getProjection('EPSG:4326');
    const view = [2.5, 2.5, 4.5, 3.5];
    fail = true;
    const failed = new Promise((resolve) =>
      target.source.once('featuresloaderror', resolve),
    );
    target.source.loadFeatures(view, 0.001, projection);
    await failed;
    await new Promise((resolve) => setTimeout(resolve, 0));
    const afterFailure = requests;
    // E.g. the render after the load
    target.source.loadFeatures(view, 0.001, projection);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests).to.equal(afterFailure);
    expect(errors).to.have.length(1);
    fail = false;
    await load(target, [10.5, 10.5, 12.5, 11.5]);
    const {features} = await load(target, view);
    expect(features).to.have.length(2);
  });

  it('does not restart a slow view load that is requested again after a view change', async function () {
    const {fetch} = createRangeFetch({
      [URL]: buildFlatGeobuf(createGrid(20, 20), 4),
    });
    window.fetch = /** @type {*} */ (
      async (input, init) => {
        // Like fetch, the request is cancelled once aborted
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 200);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
        return fetch(input, init);
      }
    );
    const target = create({maxFeatures: 200, loadDelay: 20});
    await target.loader.getInfo();
    const projection = getProjection('EPSG:4326');
    let view = [0, 0, 10, 10];
    let starts = 0;
    target.source.on('featuresloadstart', () => starts++);
    // Like a map, which renders the current view again after each change
    target.source.on('change', () =>
      target.source.loadFeatures(view, 0.001, projection),
    );
    target.source.loadFeatures(view, 0.001, projection);
    await new Promise((resolve) => setTimeout(resolve, 40));
    view = [0, 5, 10, 15];
    target.source.loadFeatures(view, 0.001, projection);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(starts).to.be.lessThan(5);
    const names = target.source.getFeatures().map((f) => f.get('name'));
    expect(names).to.include('p245');
  });

  it('does not place local coordinates on the map', async function () {
    // proj4 accepts local coordinate reference systems
    register(proj4);
    const wkt =
      'LOCAL_CS["Undefined SRS",LOCAL_DATUM["unknown",32767],UNIT["unknown",0],AXIS["Easting",EAST],AXIS["Northing",NORTH]]';
    serve(buildFlatGeobuf(createGrid(20, 20), 4, true, wkt));
    const target = create({});
    const errors = [];
    target.loader.on('error', (event) => errors.push(event.error));
    const failed = new Promise((resolve) =>
      target.source.once('featuresloaderror', resolve),
    );
    target.source.loadFeatures(
      [2.5, 2.5, 4.5, 3.5],
      0.001,
      getProjection('EPSG:4326'),
    );
    await failed;
    expect(errors).to.have.length(1);
    expect(errors[0].message).to.match(/undefined/);

    // Unless the projection is known from elsewhere
    const known = create({projection: 'EPSG:4326', maxFeatures: 100});
    const {features} = await load(known, [2.5, 2.5, 4.5, 3.5]);
    expect(features).to.have.length(2);
  });

  it('reports a failed open once and does not retry it', async function () {
    let requests = 0;
    window.fetch = /** @type {*} */ (
      async () => {
        requests++;
        return new Response('', {status: 401});
      }
    );
    const target = create({});
    const errors = [];
    target.loader.on('error', (event) => errors.push(event.error));
    const failed = () =>
      new Promise((resolve) =>
        target.source.once('featuresloaderror', resolve),
      );
    const projection = getProjection('EPSG:4326');
    let done = failed();
    target.source.loadFeatures([0, 0, 1, 1], 0.001, projection);
    await done;
    const afterOpen = requests;
    // The same extent is not loaded again
    target.source.loadFeatures([0, 0, 1, 1], 0.001, projection);
    done = failed();
    target.source.loadFeatures([5, 5, 6, 6], 0.001, projection);
    await done;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(errors).to.have.length(1);
    expect(errors[0].message).to.match(/401/);
    expect(target.loader.getError()).to.equal(errors[0]);
    expect(requests).to.equal(afterOpen);
  });

  it('subtracts loaded extents', function () {
    expect(subtractExtents([0, 0, 10, 10], [[0, 0, 5, 10]])).to.eql([
      [5, 0, 10, 10],
    ]);
    expect(subtractExtents([0, 0, 10, 10], [[-1, -1, 11, 11]])).to.eql([]);
  });
});
