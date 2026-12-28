import FlatGeobufReader from '../../../../../../src/ol/featureloader/flatgeobuf/reader.js';
import {buildFlatGeobuf, createGrid, createRangeFetch} from './fixtures.js';

const URL = 'https://example.com/points.fgb';

describe('ol/featureloader/flatgeobuf/reader', function () {
  let originalFetch;
  let mock;

  beforeEach(function () {
    originalFetch = window.fetch;
  });

  afterEach(function () {
    window.fetch = originalFetch;
  });

  function serve(file) {
    mock = createRangeFetch({[URL]: file});
    window.fetch = /** @type {*} */ (mock.fetch);
  }

  it('reads the header and the upper index levels with one request', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const reader = await FlatGeobufReader.open(URL);
    expect(reader.info).to.deep.include({
      count: 400,
      indexed: true,
      extent: [0, 0, 19, 19],
    });
    expect(reader.info.crs.code).to.equal('EPSG:4326');
    expect(reader.info.schema).to.eql([{name: 'name', type: 'String'}]);
    expect(mock.requests).to.have.length(1);
  });

  it('searches the spatial index and reads the features', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const reader = await FlatGeobufReader.open(URL);
    const result = await reader.search([2.5, 2.5, 4.5, 3.5], {
      maxEstimate: 1000,
    });
    expect(result.skipped).to.equal(false);
    const ids = result.hits.map((hit) => hit[0]).sort((a, b) => a - b);
    expect(ids).to.eql([63, 64]);
    const {features, truncated} = await reader.read(result.hits, {});
    expect(truncated).to.equal(false);
    expect(features.map((f) => f.get('name')).sort()).to.eql(['p63', 'p64']);
    expect(features.map((f) => f.getId()).sort()).to.eql([63, 64]);
  });

  it('stops searching when the estimate exceeds the limit', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const reader = await FlatGeobufReader.open(URL);
    const result = await reader.search([-1, -1, 20, 20], {maxEstimate: 50});
    expect(result.skipped).to.equal(true);
    expect(result.hits).to.have.length(0);
    expect(result.estimate).to.be.greaterThan(50);
  });

  it('returns the cells where the search stopped, refined up to maxCells', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const reader = await FlatGeobufReader.open(URL);
    const coarse = await reader.search([-1, -1, 20, 20], {maxEstimate: 50});
    const fine = await reader.search([-1, -1, 20, 20], {
      maxEstimate: 50,
      maxCells: 100,
    });
    expect(coarse.cells.length).to.be.lessThan(fine.cells.length);
    expect(fine.cells).to.have.length(100);
    expect(fine.cells.reduce((sum, cell) => sum + cell.count, 0)).to.equal(400);
    const ids = fine.cells.map((cell) => cell.sample);
    expect(ids.slice(0, 3)).to.eql([0, 4, 8]);
    const features = await reader.readIds(ids.slice(0, 3), {});
    expect(features.map((f) => f.get('name'))).to.eql(['p0', 'p4', 'p8']);
  });

  it('splits cells that are wider than half of the extent, within maxCells', async function () {
    // Four index nodes, the first one with features far apart
    const points = /** @type {Array<[number, number]>} */ ([
      [0, 0],
      [0, 1],
      [100, 0],
      [100, 1],
      ...[10, 20, 30].flatMap((x) => [
        [x, 0],
        [x, 1],
        [x + 1, 0],
        [x + 1, 1],
      ]),
    ]);
    serve(buildFlatGeobuf(points, 4));
    const reader = await FlatGeobufReader.open(URL);
    const extent = [-1, -1, 102, 2];
    const {cells} = await reader.search(extent, {
      maxEstimate: 0,
      maxCells: 100,
    });
    expect(cells).to.have.length(7);
    expect(cells.reduce((sum, cell) => sum + cell.count, 0)).to.equal(16);
    const widths = cells.map((cell) => cell.extent[2] - cell.extent[0]);
    expect(Math.max(...widths)).to.be.lessThan(51.5);

    const limited = await reader.search(extent, {maxEstimate: 0, maxCells: 4});
    expect(limited.cells).to.have.length(4);
  });

  it('summarizes the data with exact counts', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const reader = await FlatGeobufReader.open(URL);
    const cells = await reader.overview({maxCells: 30});
    expect(cells).to.have.length(25);
    expect(cells.reduce((sum, cell) => sum + cell.count, 0)).to.equal(400);
    expect(cells.every((cell) => cell.exact)).to.equal(true);
  });

  it('rejects servers without range requests', async function () {
    const file = buildFlatGeobuf(createGrid(5, 4), 4);
    window.fetch = /** @type {*} */ (
      async () => new Response(file, {status: 200})
    );
    let error;
    try {
      await FlatGeobufReader.open(URL);
    } catch (e) {
      error = e;
    }
    expect(error.message).to.contain("doesn't support HTTP range requests");
  });

  it('reads files without spatial index completely, within the limits', async function () {
    serve(buildFlatGeobuf(createGrid(5, 4), 0));
    const reader = await FlatGeobufReader.open(URL);
    expect(reader.info.indexed).to.equal(false);
    const limits = {maxBytes: Infinity, maxRequests: Infinity};
    const features = await reader.scan({maxFeatures: 100, ...limits});
    expect(features.map((f) => f.get('name'))).to.eql(
      Array.from({length: 20}, (_, i) => `p${i}`),
    );
    expect(await reader.scan({maxFeatures: 10, ...limits})).to.equal(null);
  });

  it('uses the given size if the server does not tell it', async function () {
    const file = buildFlatGeobuf(createGrid(20, 20), 4);
    serve(file);
    const known = (await FlatGeobufReader.open(URL)).info.featureBytes;
    expect(known).to.be.greaterThan(0);
    window.fetch = /** @type {*} */ (
      createRangeFetch({[URL]: file}, {hideSize: true}).fetch
    );
    expect((await FlatGeobufReader.open(URL)).info.featureBytes).to.equal(null);
    const reader = await FlatGeobufReader.open(URL, {size: file.length});
    expect(reader.info.featureBytes).to.equal(known);
  });

  it('does not scan files whose features need more bytes than allowed', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 0));
    const reader = await FlatGeobufReader.open(URL);
    expect(reader.info.featureBytes).to.be.greaterThan(1000);
    const requests = mock.requests.length;
    const options = {maxFeatures: 1000, maxBytes: 1000, maxRequests: 100};
    expect(await reader.scan(options)).to.equal(null);
    expect(mock.requests.length).to.equal(requests);
  });

  it('reads files without feature count up to the end of the file', async function () {
    serve(buildFlatGeobuf(createGrid(5, 4), 0, false));
    const reader = await FlatGeobufReader.open(URL);
    expect(reader.info.count).to.equal(null);
    const limits = {maxBytes: Infinity, maxRequests: Infinity};
    const features = await reader.scan({maxFeatures: 100, ...limits});
    expect(features).to.have.length(20);
  });

  it('fails scans of files without feature count if a request fails', async function () {
    // Larger than the bytes read per request (at most 4 MB)
    serve(buildFlatGeobuf(createGrid(260, 260), 0, false));
    const reader = await FlatGeobufReader.open(URL);
    const fetch = window.fetch;
    let requests = 0;
    window.fetch = /** @type {*} */ (
      async (input, init) =>
        ++requests > 1 ? new Response('', {status: 500}) : fetch(input, init)
    );
    const limits = {maxBytes: Infinity, maxRequests: Infinity};
    let error;
    try {
      await reader.scan({maxFeatures: 100000, ...limits});
    } catch (e) {
      error = e;
    }
    expect(requests).to.be.greaterThan(1);
    expect(error?.message).to.match(/500/);
  });

  it('finishes the started requests before a failed read is rejected', async function () {
    serve(buildFlatGeobuf(createGrid(200, 200), 4));
    const reader = await FlatGeobufReader.open(URL);
    const {hits} = await reader.search([-1, -1, 200, 200], {
      maxEstimate: 100000,
    });
    // Hits far apart, so that each is read with its own request
    const scattered = [];
    for (const hit of hits.slice().sort((a, b) => a[1] - b[1])) {
      const last = scattered[scattered.length - 1];
      if (!last || hit[1] - last[1] > 300 * 1024) {
        scattered.push(hit);
      }
    }
    expect(scattered.length).to.be.greaterThan(7);
    const fetch = window.fetch;
    let requests = 0;
    window.fetch = /** @type {*} */ (
      async (input, init) => {
        if (++requests === 1) {
          return new Response('', {status: 500});
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        return fetch(input, init);
      }
    );
    let error;
    try {
      await reader.read(scattered, {});
    } catch (e) {
      error = e;
    }
    expect(error?.message).to.match(/500/);
    const atRejection = requests;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(requests).to.equal(atRejection);
    expect(requests).to.be.lessThan(scattered.length);
  });

  it('limits each scan by its own bytes and requests', async function () {
    // Larger than the bytes read per request (at most 4 MB)
    serve(buildFlatGeobuf(createGrid(260, 260), 0));
    const reader = await FlatGeobufReader.open(URL);
    const before = {...reader.stats};
    const unlimited = {
      maxFeatures: 100000,
      maxBytes: Infinity,
      maxRequests: Infinity,
    };
    expect(await reader.scan(unlimited)).to.have.length(67600);
    const requests = reader.stats.requests - before.requests;
    const bytes = reader.stats.bytes - before.bytes;
    expect(requests).to.be.greaterThan(1);
    // A second scan, e.g. after `refresh()`, has the budget of the first one
    const again = await reader.scan({
      maxFeatures: 100000,
      maxBytes: bytes,
      maxRequests: requests,
    });
    expect(again).to.have.length(67600);
  });

  it('reads only the features that fit into maxBytes, but at least one', async function () {
    serve(buildFlatGeobuf(createGrid(20, 20), 4));
    const reader = await FlatGeobufReader.open(URL);
    const {hits} = await reader.search([-1, -1, 20, 20], {
      maxEstimate: 1000,
    });
    const one = await reader.read(hits, {maxBytes: 1});
    expect(one.features).to.have.length(1);
    expect(one.truncated).to.equal(true);
    const all = await reader.read(hits, {});
    expect(all.features).to.have.length(400);
    expect(all.truncated).to.equal(false);
    const some = await reader.read(hits, {maxBytes: 2000});
    expect(some.features.length).to.be.greaterThan(1);
    expect(some.features.length).to.be.lessThan(400);
  });
});
