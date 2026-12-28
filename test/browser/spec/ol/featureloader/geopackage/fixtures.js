// sample.gpkg was created with SQLite 3.45 and uses 512-byte pages, so that few rows already
// give multi-level B-trees and RTrees. Table `points` (EPSG:4326, RTree index, index on
// `category`): fid 1-400 are points on a 20x20 grid with 1 degree spacing starting at (0, 0),
// fid = y * 20 + x + 1, name `point <fid> ü`, value (fid - 1) * 1.5, category (fid - 1) % 7,
// flag (fid - 1) % 2, data [(fid - 1) % 256, 1, 2]; fid 401 is a polygon with 300 vertices
// (spans several overflow pages) between (30, 30) and (32.99, 30.5).
// Table `no_index` (no spatial index): 5 points at (-10 - i, -10), label `label <fid>`.
import HttpReader from '../../../../../../src/ol/featureloader/geopackage/HttpReader.js';
import RangeClient from '../../../../../../src/ol/featureloader/range/RangeClient.js';

const originalFetch = window.fetch;

/**
 * @return {Promise<Uint8Array>} The bytes of sample.gpkg.
 */
export async function loadSample() {
  const response = await originalFetch(
    new URL('./sample.gpkg', import.meta.url),
  );
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Creates a fetch function that serves range requests from memory.
 * @param {Uint8Array} bytes The file.
 * @param {Array<string>} [ranges] Receives the requested ranges.
 * @return {function(string, RequestInit):Promise<Response>} The fetch function.
 */
export function createRangeFetch(bytes, ranges = []) {
  return async (url, init) => {
    if (init.signal && init.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const range = new Headers(init.headers).get('Range');
    ranges.push(range);
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(range);
    const body = bytes.slice(Number(start), Number(end) + 1);
    return new Response(body, {
      status: 206,
      headers: {
        'Content-Range': `bytes ${start}-${Number(start) + body.length - 1}/${bytes.length}`,
      },
    });
  };
}

/**
 * Serves all requests with the given fetch function until `restoreFetch` is called.
 * @param {function(string, RequestInit):Promise<Response>} fetchFn The fetch function.
 */
export function stubFetch(fetchFn) {
  window.fetch = /** @type {*} */ (fetchFn);
}

/**
 * Restores the original fetch function.
 */
export function restoreFetch() {
  window.fetch = originalFetch;
}

/**
 * Creates a page reader that reads through the (stubbed) global fetch.
 * @param {string} url The URL.
 * @param {import('../../../../../../src/ol/featureloader/geopackage/HttpReader.js').Options} [options] Options.
 * @return {HttpReader} The page reader.
 */
export function createPageReader(url, options) {
  return new HttpReader(new RangeClient(url, {maxCacheBytes: 0}), options);
}
