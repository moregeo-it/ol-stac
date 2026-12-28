/**
 * @module ol/featureloader/geopackage
 */
import {WorkerClient} from '../worker/client.js';
import RangeLoader from './RangeLoader.js';

/**
 * The media types for GeoPackage.
 * @type {Array<string>}
 * @api
 */
export const geoPackageMediaTypes = ['application/geopackage+sqlite3'];

/**
 * The information about the data from `getInfo()` of the loader contains the name of the
 * shown `table` and all feature `tables` of the GeoPackage.
 * @typedef {import("./geopackage/reader.js").GeoPackageInfo} GeoPackageInfo
 */

/**
 * @typedef {Object} Options
 * @property {string} url The URL of the GeoPackage file. The server must support HTTP range requests.
 * @property {string} [table] The name of the feature table to show, defaults to the first
 * feature table in `gpkg_contents` whose spatial index isn't empty.
 * @property {Object<string, string>} [headers] The HTTP headers to send with the requests.
 * @property {import("ol/proj.js").ProjectionLike} [projection] The projection of the data,
 * only used if the spatial reference system of the table can't be resolved.
 * @property {number} [maxFeatures=10000] The maximum number of features to load per view.
 * Views with an estimated number of features above twice this value are not loaded at all.
 * @property {number} [maxBytes=20971520] The maximum number of bytes to request per view.
 * @property {number} [maxRequests=500] The maximum number of requests per view.
 * @property {number} [maxDuration=20000] The maximum duration of loading a view in milliseconds.
 * @property {number} [loadDelay=250] Loading starts once the view didn't change for this many milliseconds.
 * @property {number} [maxOverviewCells=4096] The maximum number of cells of the overview (see `getOverview`).
 * @property {boolean} [worker=true] Whether the file is read in a web worker.
 */

/**
 * @return {Promise<import("../worker/client.js").Handlers>} The functions of the reader.
 */
async function loadHandlers() {
  return (await import('./geopackage/handlers.js')).default;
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
        ? async () => (await import('./geopackage/worker.js')).create()
        : undefined,
      handlers: loadHandlers,
    });
  }
  return clients[key];
}

/**
 * Creates a loader for the features of a GeoPackage table, read through HTTP range requests
 * and the RTree spatial index of the table in a web worker. See `RangeLoader` for the loading
 * behavior. The numbers of features in the overview are estimated from the spatial index.
 *
 * Only the main database file is read: for databases in WAL mode, changes that are not
 * checkpointed yet are not visible. Integers (including feature ids) are read as numbers,
 * so values beyond `Number.MAX_SAFE_INTEGER` lose precision. Tables with a spatial index
 * need an `INTEGER PRIMARY KEY` (not `PRIMARY KEY DESC`), as SQLite reads rows by rowid.
 *
 * ```js
 * const geoPackage = createGeoPackageLoader({url});
 * const source = new VectorSource({loader: geoPackage.loader, strategy: geoPackage.strategy});
 * ```
 * @param {Options} options The options.
 * @return {RangeLoader} The loader.
 * @api
 */
export function createGeoPackageLoader(options) {
  const {table, ...rest} = options;
  return new RangeLoader(
    Object.assign(rest, {
      client: getClient(options.worker !== false),
      readerOptions: {table},
    }),
  );
}
