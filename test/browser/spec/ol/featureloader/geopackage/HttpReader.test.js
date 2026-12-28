import {
  createPageReader,
  createRangeFetch,
  restoreFetch,
  stubFetch,
} from './fixtures.js';

describe('ol/featureloader/geopackage/HttpReader', function () {
  const bytes = new Uint8Array(512 * 200).map((_, i) => Math.floor(i / 512));

  afterEach(function () {
    restoreFetch();
  });

  function createReader(ranges, options = {}) {
    stubFetch(createRangeFetch(bytes, ranges));
    const reader = createPageReader('file.bin', options);
    reader.setPageSize(512);
    return reader;
  }

  it('merges requests for nearby pages', async function () {
    const ranges = [];
    const reader = createReader(ranges, {maxGapBytes: 1024});
    const pages = await reader.getPages([5, 3, 4, 7, 100]);
    expect(pages.map((page) => page[0])).to.deep.equal([4, 2, 3, 6, 99]);
    expect(ranges).to.deep.equal([
      `bytes=${2 * 512}-${7 * 512 - 1}`,
      `bytes=${99 * 512}-${100 * 512 - 1}`,
    ]);
    expect(reader.stats.requests).to.equal(2);
  });

  it('limits the bytes read in gaps and merges the smallest gaps first', async function () {
    const ranges = [];
    // Gaps of 1, 2 and 9 pages, 4 requested pages: overhead 1 allows 4 pages in gaps
    const reader = createReader(ranges, {maxOverhead: 1});
    await reader.getPages([10, 12, 15, 25]);
    expect(ranges).to.deep.equal([
      `bytes=${9 * 512}-${15 * 512 - 1}`,
      `bytes=${24 * 512}-${25 * 512 - 1}`,
    ]);

    const none = [];
    await createReader(none, {maxOverhead: 0}).getPages([10, 12]);
    expect(none.length).to.equal(2);
  });

  it('merges only as many gaps of the same size as the budget allows', async function () {
    const ranges = [];
    // Gaps of 8 pages, 4 requested pages: overhead 2 allows one of them
    const reader = createReader(ranges, {
      maxOverhead: 2,
      maxGapBytes: 16 * 512,
    });
    await reader.getPages([10, 19, 28, 37]);
    expect(ranges).to.deep.equal([
      `bytes=${9 * 512}-${19 * 512 - 1}`,
      `bytes=${27 * 512}-${28 * 512 - 1}`,
      `bytes=${36 * 512}-${37 * 512 - 1}`,
    ]);
  });

  it('serves pages from gaps without new requests', async function () {
    const ranges = [];
    const reader = createReader(ranges);
    await reader.getPages([10, 14]);
    expect((await reader.getPage(12))[0]).to.equal(11);
    expect(ranges.length).to.equal(1);
  });

  it('keeps the pages from gaps up to the cache size', async function () {
    const ranges = [];
    // A gap of 5 pages, 2 requested pages: overhead 3 allows the gap
    const reader = createReader(ranges, {
      maxCacheBytes: 8 * 512,
      maxOverhead: 3,
    });
    await reader.getPages([10, 16]);
    for (let page = 11; page <= 15; page++) {
      expect((await reader.getPage(page))[0]).to.equal(page - 1);
    }
    expect(ranges.length).to.equal(1);
  });

  it('caches pages and evicts the least recently used ones', async function () {
    const ranges = [];
    const reader = createReader(ranges, {
      maxCacheBytes: 2 * 512,
      maxGapBytes: 0,
    });
    await reader.getPage(1);
    await reader.getPage(50);
    await reader.getPage(1);
    await reader.getPage(100);
    expect(ranges.length).to.equal(3);
    await reader.getPage(1);
    expect(ranges.length).to.equal(3);
    await reader.getPage(50);
    expect(ranges.length).to.equal(4);
  });

  it('rejects aborted requests', async function () {
    const reader = createReader([]);
    const controller = new AbortController();
    const promise = reader.getPage(10, controller.signal);
    controller.abort();
    let error;
    try {
      await promise;
    } catch (e) {
      error = e;
    }
    expect(error.name).to.equal('AbortError');
    // Other callers can still read the page
    const page = await reader.getPage(10);
    expect(page[0]).to.equal(9);
  });

  it('rejects the callers of a shared request on their own signal', async function () {
    let release;
    const released = new Promise((resolve) => (release = resolve));
    const fetchRange = createRangeFetch(bytes);
    stubFetch(async (url, init) => {
      await released;
      return fetchRange(url, init);
    });
    const reader = createPageReader('file.bin');
    reader.setPageSize(512);
    const first = reader.getPage(10);
    const controller = new AbortController();
    const second = reader.getPage(10, controller.signal);
    controller.abort();
    let error;
    try {
      await second;
    } catch (e) {
      error = e;
    }
    expect(error?.name).to.equal('AbortError');
    release();
    expect((await first)[0]).to.equal(9);
  });

  it('rejects requests that wait for a free slot on their own signal', async function () {
    let release;
    const released = new Promise((resolve) => (release = resolve));
    const fetchRange = createRangeFetch(bytes);
    let requests = 0;
    stubFetch(async (url, init) => {
      requests++;
      await released;
      return fetchRange(url, init);
    });
    const reader = createPageReader('file.bin', {maxConcurrency: 1});
    reader.setPageSize(512);
    const first = reader.getPage(10);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const controller = new AbortController();
    const second = reader.getPage(150, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const result = await Promise.race([
      second.then(
        () => 'resolved',
        (e) => e.name,
      ),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 200)),
    ]);
    expect(result).to.equal('AbortError');
    release();
    expect((await first)[0]).to.equal(9);
    // The aborted request doesn't take the slot
    expect((await reader.getPage(100))[0]).to.equal(99);
    expect(requests).to.equal(2);
  });

  it('fails if the server ignores range requests', async function () {
    let cancelled = false;
    stubFetch(
      async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
          {status: 200, headers: {'Content-Length': String(8 * 1024 ** 3)}},
        ),
    );
    const reader = createPageReader('file.bin');
    reader.setPageSize(512);
    let error;
    try {
      await reader.getPage(1);
    } catch (e) {
      error = e;
    }
    expect(error.message).to.contain('range requests');
    expect(cancelled).to.equal(true);
  });

  it('fails for small files too if the server ignores range requests', async function () {
    stubFetch(
      async () =>
        new Response(bytes.slice(0, 512 * 10), {
          status: 200,
          headers: {'Content-Length': String(512 * 10)},
        }),
    );
    const reader = createPageReader('file.bin');
    reader.setPageSize(512);
    let error;
    try {
      await reader.getPage(2);
    } catch (e) {
      error = e;
    }
    expect(error.message).to.contain('range requests');
  });
});
