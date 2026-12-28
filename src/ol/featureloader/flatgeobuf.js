/**
 * @module ol/featureloader/flatgeobuf
 */
import {WorkerClient} from '../worker/client.js';
import RangeLoader from './RangeLoader.js';

/**
 * The media types for FlatGeobuf.
 * @type {Array<string>}
 * @api
 */
export const flatGeobufMediaTypes = [
  'application/vnd.fgb',
  // unofficial, used before application/vnd.fgb was registered
  'application/vnd.flatgeobuf',
  'application/flatgeobuf',
];

/**
 * @typedef {Object} Options
 * @property {string} url The URL of the FlatGeobuf file. The server must support HTTP range requests.
 * @property {Object<string, string>} [headers] The HTTP headers to send with the requests.
 * @property {import("ol/proj.js").ProjectionLike} [projection] The projection of the data,
 * only used if the file doesn't provide a coordinate reference system that can be resolved.
 * @property {number} [size] The size of the file in bytes (e.g. from `file:size` in STAC), used if the server
 * doesn't tell it (e.g. as it doesn't expose `Content-Range` to the browser). Small files are read completely
 * with the first view if their size is known.
 * @property {number} [maxFeatures=10000] The maximum number of features to load per view.
 * Views with an estimated number of features above twice this value are not loaded at all.
 * @property {number} [maxBytes=20971520] The maximum number of bytes to request per view.
 * @property {number} [maxRequests=500] The maximum number of requests per view.
 * @property {number} [maxDuration=20000] The maximum duration of loading a view in milliseconds.
 * Opening the file is not limited, a stalled server keeps the first view loading.
 * @property {number} [loadDelay=250] Loading starts once the view didn't change for this many milliseconds.
 * @property {number} [maxOverviewCells=4096] The maximum number of cells of the overview (see `getOverview`).
 * @property {boolean} [worker=true] Whether the file is read in a web worker.
 */

/**
 * @return {Promise<import("../worker/client.js").Handlers>} The functions of the reader.
 */
async function loadHandlers() {
  return (await import('./flatgeobuf/handlers.js')).default;
}

/**
 * @type {Object<string, WorkerClient>}
 */
const clients = {};

/**
 * @param {boolean} worker Whether to use a web worker.
 * @return {WorkerClient} The client.
 */
function getClient(worker) {
  const key = worker ? 'worker' : 'main';
  if (!clients[key]) {
    clients[key] = new WorkerClient({
      create: worker
        ? async () => (await import('./flatgeobuf/worker.js')).create()
        : undefined,
      handlers: loadHandlers,
    });
  }
  return clients[key];
}

/**
 * Creates a loader for FlatGeobuf files, read through HTTP range requests and the
 * spatial index of the file in a web worker. See `RangeLoader` for the loading behavior.
 *
 * ```js
 * const flatGeobuf = createFlatGeobufLoader({url});
 * const source = new VectorSource({loader: flatGeobuf.loader, strategy: flatGeobuf.strategy});
 * ```
 * @param {Options} options The options.
 * @return {RangeLoader} The loader.
 * @api
 */
export function createFlatGeobufLoader(options) {
  return new RangeLoader(
    Object.assign({}, options, {client: getClient(options.worker !== false)}),
  );
}
