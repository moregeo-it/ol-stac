/**
 * @module ol/featureloader/RangeLoader
 */
import Feature from 'ol/Feature.js';
import Observable from 'ol/Observable.js';
import {listen, unlistenByKey} from 'ol/events.js';
import BaseEvent from 'ol/events/Event.js';
import {
  containsExtent,
  equals,
  getCenter,
  getIntersection,
  isEmpty,
} from 'ol/extent.js';
import Point from 'ol/geom/Point.js';
import {bbox as bboxStrategy} from 'ol/loadingstrategy.js';
import {equivalent, get as getProjection, transformExtent} from 'ol/proj.js';
import * as olProj4 from 'ol/proj/proj4.js';
import {fromProjectionCode, fromProjectionDefinition} from '../shim/proj4.js';
import {deserializeFeature} from './range/geometry.js';

/**
 * @typedef {import("ol/extent.js").Extent} Extent
 */
/**
 * @typedef {import("ol/proj/Projection.js").default} Projection
 */
/**
 * @typedef {import("./range/reader.js").ReaderInfo} ReaderInfo
 */
/**
 * @typedef {import("./range/reader.js").OverviewCell} OverviewCell
 */

/**
 * @typedef {'estimate'|'features'|'bytes'|'requests'|'time'|'nospatialindex'} LimitReason
 */

/**
 * @typedef {Object} Limit
 * @property {LimitReason} reason Why loading was limited:
 * `estimate` if the estimated number of features in the view exceeds the limit by far so that nothing is loaded,
 * `features`, `bytes`, `requests` or `time` if the corresponding limit was reached, so that the view is not loaded,
 * `nospatialindex` if the data has no spatial index and is too large to be loaded completely.
 * @property {number|undefined} estimate The (estimated) number of features in the view, if known.
 */

/**
 * @typedef {Object} Options
 * @property {string} url The URL of the file. The server must support HTTP range requests.
 * @property {import("../worker/client.js").WorkerClient} client Runs the reader of the format.
 * @property {Object<string, *>} [readerOptions] Format specific options for opening the reader.
 * @property {Object<string, string>} [headers] The HTTP headers to send with the requests.
 * @property {import("ol/proj.js").ProjectionLike} [projection] The projection of the data,
 * only used if the file doesn't provide a coordinate reference system that can be resolved.
 * Coordinate reference systems other than EPSG:4326 and EPSG:3857 require proj4 to be registered.
 * @property {number} [size] The size of the file in bytes (e.g. from `file:size` in STAC), used if the server
 * doesn't tell it (e.g. as it doesn't expose `Content-Range` to the browser). Small files are read completely
 * with the first view if their size is known.
 * @property {number} [maxFeatures=10000] The maximum number of features to load per view.
 * Views with an estimated number of features above twice this value are not read at all.
 * @property {number} [maxBytes=20971520] The maximum number of bytes to request per view.
 * @property {number} [maxRequests=500] The maximum number of requests per view.
 * @property {number} [maxDuration=20000] The maximum duration of loading a view in milliseconds.
 * Opening the file is not limited, a stalled server keeps the first view loading.
 * @property {number} [loadDelay=250] Loading starts once the view didn't change for this many milliseconds.
 * @property {number} [maxOverviewCells=4096] The maximum number of cells of the overview (see `getOverview`).
 */

/**
 * @typedef {Object} LoadCall
 * @property {Extent} extent The extent.
 * @property {number} resolution The resolution.
 * @property {Projection} projection The projection.
 * @property {function(Array<Feature>):void} success Success callback.
 * @property {function():void} failure Failure callback.
 * @property {number} frame The render frame of the call.
 * @property {Array<Feature>} [added] The features that the call added to the source so far.
 */

/**
 * @typedef {Object} Opened
 * @property {number} handle The handle of the reader.
 * @property {ReaderInfo} info Information about the data.
 * @property {Projection} dataProjection The projection of the data.
 */

/**
 * @typedef {Object} CallResult
 * @property {Array<Feature>} features The features.
 * @property {Limit|null} limit The limit that was hit.
 * @property {Extent|null} covered The extent that is loaded completely.
 * @property {Array<OverviewCell>|null} [cells] Where the features are, if there are too many to load.
 */

const SKIP_FACTOR = 2;
const MIN_BATCH_SIZE = 100;
const MAX_BATCH_SIZE = 2000;

/**
 * Events emitted by range loaders.
 */
export class RangeLoaderEvent extends BaseEvent {
  /**
   * @param {'loadlimit'|'error'} type The event type.
   * @param {Limit|null} limit The limit, for `loadlimit` events.
   * @param {Error|null} error The error, for `error` events.
   */
  constructor(type, limit = null, error = null) {
    super(type);
    /**
     * @type {Limit|null}
     */
    this.limit = limit;
    /**
     * @type {Error|null}
     */
    this.error = error;
  }
}

/**
 * @param {*} error The error.
 * @return {boolean} Whether the error is from an aborted operation.
 */
function isAbortError(error) {
  return error?.name === 'AbortError';
}

/**
 * Subtracts the covers from the given extent and returns the remaining parts.
 * @param {Extent} extent The extent to subtract from.
 * @param {Array<Extent>} covers The extents to subtract.
 * @return {Array<Extent>} The parts of the extent that are not covered.
 */
export function subtractExtents(extent, covers) {
  let parts = [extent];
  for (const cover of covers) {
    /**
     * @type {Array<Extent>}
     */
    const remaining = [];
    for (const part of parts) {
      const overlap = getIntersection(part, cover);
      if (isEmpty(overlap)) {
        remaining.push(part);
        continue;
      }
      if (part[0] < overlap[0]) {
        remaining.push([part[0], part[1], overlap[0], part[3]]);
      }
      if (overlap[2] < part[2]) {
        remaining.push([overlap[2], part[1], part[2], part[3]]);
      }
      if (part[1] < overlap[1]) {
        remaining.push([overlap[0], part[1], overlap[2], overlap[1]]);
      }
      if (overlap[3] < part[3]) {
        remaining.push([overlap[0], overlap[3], overlap[2], part[3]]);
      }
    }
    parts = remaining;
    if (parts.length === 0 || parts.length > 16) {
      // Re-loading a bit is cheaper than many tiny queries
      break;
    }
  }
  return parts;
}

/**
 * @param {Array<OverviewCell>} cells The cells.
 * @param {Projection} source The projection of the cells.
 * @param {Projection} target The target projection.
 * @return {Array<OverviewCell>} The cells in the target projection.
 */
function transformCells(cells, source, target) {
  if (equivalent(source, target)) {
    return cells;
  }
  return cells.map((cell) =>
    Object.assign({}, cell, {
      extent: transformExtent(cell.extent, source, target, 8),
    }),
  );
}

/**
 * Resolves the projection of the data.
 * @param {import("./range/reader.js").CrsInfo|null} crs The coordinate reference system.
 * @param {import("ol/proj.js").ProjectionLike} fallback The fallback projection.
 * @return {Promise<Projection>} The projection.
 */
async function resolveProjection(crs, fallback) {
  if (crs?.definition && isEngineeringCrs(crs.definition)) {
    // Local coordinates (e.g. GDAL's "Undefined SRS") can't be placed on a map, proj4 would accept them anyway
    crs = {};
  }
  const code = crs?.code;
  if (code) {
    const projection = getProjection(code);
    if (projection) {
      return projection;
    }
  }
  if (olProj4.isRegistered()) {
    if (crs?.definition) {
      try {
        const projection = fromProjectionDefinition(crs.definition);
        if (projection) {
          return projection;
        }
      } catch (_) {
        // Try the code
      }
    }
    if (code) {
      try {
        const projection = await fromProjectionCode(code);
        if (projection) {
          return projection;
        }
      } catch (_) {
        // Use the fallback
      }
    }
  }
  if (fallback) {
    return getProjection(fallback);
  }
  if (!crs) {
    return getProjection('EPSG:4326');
  }
  if (!code && !crs.definition) {
    throw new Error('The coordinate reference system of the data is undefined');
  }
  throw new Error(
    `Unsupported coordinate reference system ${code || 'without code'}, register proj4 to support it`,
  );
}

/**
 * @param {string|Object} definition The WKT or PROJJSON definition.
 * @return {boolean} Whether it is a local (engineering) coordinate reference system.
 */
function isEngineeringCrs(definition) {
  if (typeof definition === 'string') {
    return /^\s*(LOCAL_CS|ENGCRS|ENGINEERINGCRS)\s*[[(]/i.test(definition);
  }
  return definition?.type === 'EngineeringCRS';
}

/**
 * @classdesc
 * Loads features into a vector source from files that are read through HTTP range requests
 * and their spatial index (e.g. FlatGeobuf), so that a file is never downloaded completely.
 * The files are read in a web worker by a format specific reader.
 * Pass `loader` and `strategy` to the constructor of the vector source.
 * A range loader can only be used by one source:
 *
 * ```js
 * const source = new VectorSource({loader: rangeLoader.loader, strategy: rangeLoader.strategy});
 * ```
 *
 * To keep the browser responsive for very large files, the features, bytes, requests and time
 * per view are limited. Views that hit a limit are not loaded, as only some parts of them would
 * show data, a `loadlimit` event is dispatched (see `getLimit`) and `getOverviewFeatures` tells
 * where the features of the view are. Views with far too many features (estimated from the
 * spatial index) are not read at all. A view is loaded again once the view changes. Files without
 * spatial index are only shown if they can be loaded completely within the limits. Files with
 * spatial index that fit into the limits of a view are read completely with the first view.
 * The limits are checked between reads, so the last read of a view can exceed them slightly.
 *
 * A `change` event is dispatched whenever loading a view finished or starts to read features (see `getLimit`).
 * The overview and the features are never shown together: features of other views are removed
 * when a view hits a limit.
 *
 * @fires RangeLoaderEvent
 * @api
 */
class RangeLoader extends Observable {
  /**
   * @param {Options} options The options.
   */
  constructor(options) {
    super();

    /**
     * @type {import("ol/source/Vector.js").default<Feature>|null}
     * @private
     */
    this.source_ = null;

    /**
     * @type {import("ol/events.js").EventsKey|null}
     * @private
     */
    this.clearKey_ = null;

    /**
     * @type {boolean}
     * @private
     */
    this.evicting_ = false;

    /**
     * @type {string}
     * @private
     */
    this.fileUrl_ = options.url;

    /**
     * @type {Object<string, string>|undefined}
     * @private
     */
    this.headers_ = options.headers;

    /**
     * @type {number|undefined}
     * @private
     */
    this.size_ = options.size;

    /**
     * @type {Object<string, *>}
     * @private
     */
    this.readerOptions_ = options.readerOptions || {};

    /**
     * @type {import("../worker/client.js").WorkerClient}
     * @private
     */
    this.client_ = options.client;

    /**
     * @type {import("ol/proj.js").ProjectionLike}
     * @private
     */
    this.fallbackProjection_ = options.projection;

    /**
     * @type {number}
     * @private
     */
    this.maxFeatures_ = options.maxFeatures > 0 ? options.maxFeatures : 10000;

    /**
     * @type {number}
     * @private
     */
    this.maxBytes_ = options.maxBytes ?? 20 * 1024 * 1024;

    /**
     * @type {number}
     * @private
     */
    this.maxRequests_ = options.maxRequests ?? 500;

    /**
     * @type {number}
     * @private
     */
    this.maxDuration_ = options.maxDuration ?? 20000;

    /**
     * @type {number}
     * @private
     */
    this.loadDelay_ = options.loadDelay ?? 250;

    /**
     * @type {number}
     * @private
     */
    this.maxOverviewCells_ = options.maxOverviewCells ?? 4096;

    /**
     * @type {Promise<Opened>|null}
     * @private
     */
    this.open_ = null;

    /**
     * @type {Promise<Array<OverviewCell>>|null}
     * @private
     */
    this.overview_ = null;

    /**
     * @type {{bytes: number, requests: number}}
     * @private
     */
    this.stats_ = {bytes: 0, requests: 0};

    /**
     * @type {Array<LoadCall>}
     * @private
     */
    this.calls_ = [];

    /**
     * @type {number}
     * @private
     */
    this.frame_ = 0;

    /**
     * @type {boolean}
     * @private
     */
    this.frameOpen_ = false;

    /**
     * @type {any}
     * @private
     */
    this.timer_ = null;

    /**
     * @type {AbortController|null}
     * @private
     */
    this.controller_ = null;

    /**
     * The calls that are loading and a promise that resolves once they are done.
     * @type {{calls: Array<LoadCall>, done: Promise<void>}|null}
     * @private
     */
    this.running_ = null;

    /**
     * The extents (in the data projection) that are loaded completely.
     * @type {Array<Extent>}
     * @private
     */
    this.covered_ = [];

    /**
     * The extents of the views that were loaded completely. Clearing the source
     * doesn't reset them, so they are removed from the source when the features are evicted.
     * @type {Array<Extent>}
     * @private
     */
    this.loaded_ = [];

    /**
     * The views that hit a limit or failed, they are not loaded again until the view changes.
     * @type {Array<{extent: Extent, resolution: number, limit: Limit|null, cells: Array<OverviewCell>|null}>}
     * @private
     */
    this.paused_ = [];

    /**
     * The cells of the current view, if it has too many features to load.
     * @type {Array<OverviewCell>|null}
     * @private
     */
    this.viewCells_ = null;

    /**
     * @type {number}
     * @private
     */
    this.overviewRevision_ = 0;

    /**
     * The samples read so far, by id.
     * @type {Map<number|string, Feature>}
     * @private
     */
    this.samples_ = new Map();

    /**
     * @type {boolean}
     * @private
     */
    this.complete_ = false;

    /**
     * Whether reading a small file with spatial index completely was tried, see `loadCall_`.
     * @type {boolean}
     * @private
     */
    this.triedComplete_ = false;

    /**
     * @type {Limit|null}
     * @private
     */
    this.noIndexLimit_ = null;

    /**
     * @type {Limit|null}
     * @private
     */
    this.limit_ = null;

    /**
     * @type {Error|null}
     * @private
     */
    this.error_ = null;

    /**
     * @type {Projection|null}
     * @private
     */
    this.viewProjection_ = null;

    const self = this;
    /**
     * The loader for the vector source.
     * @type {import("ol/featureloader.js").FeatureLoader<Feature>}
     * @api
     */
    this.loader = function (extent, resolution, projection, success, failure) {
      self.attach_(/** @type {*} */ (this));
      self.queueLoad_(extent, resolution, projection, success, failure);
    };

    /**
     * The loading strategy for the vector source.
     * Views that hit a limit stay registered as loaded until the resolution changes.
     * @type {import("ol/source/Vector.js").LoadingStrategy}
     * @api
     */
    this.strategy = (extent, resolution) => {
      this.releasePaused_((p) => p.resolution === resolution);
      return bboxStrategy(extent, resolution);
    };
  }

  /**
   * @param {import("ol/source/Vector.js").default<Feature>} source The source that calls the loader.
   * @private
   */
  attach_(source) {
    if (this.source_ && this.source_ !== source) {
      throw new Error('A range loader can only be used by one vector source');
    }
    if (!this.source_) {
      this.source_ = source;
      // `refresh()` clears the source, so the features must be read again
      this.clearKey_ = listen(source, 'clear', () => {
        if (!this.evicting_) {
          this.covered_ = [];
          this.loaded_ = [];
          this.paused_ = [];
          this.complete_ = false;
          this.triedComplete_ = false;
        }
      });
    }
  }

  /**
   * Opens the file. Called automatically on the first load.
   * @return {Promise<Opened>} Resolves once the file is opened.
   * @api
   */
  open() {
    if (!this.open_) {
      this.open_ = (async () => {
        const result = await this.client_.call('open', {
          url: this.fileUrl_,
          headers: this.headers_,
          size: this.size_,
          options: this.readerOptions_,
        });
        this.updateStats_(result.stats);
        const dataProjection = await resolveProjection(
          result.info.crs,
          this.fallbackProjection_,
        );
        return {handle: result.handle, info: result.info, dataProjection};
      })();
      this.open_.catch((error) => {
        this.error_ = error;
        if (!this.disposed) {
          this.reportError_(error);
        }
      });
    }
    return this.open_;
  }

  /**
   * @return {Promise<ReaderInfo>} Information about the data, e.g. the properties of the features (`schema`).
   * @api
   */
  async getInfo() {
    return (await this.open()).info;
  }

  /**
   * @param {import("ol/proj.js").ProjectionLike} projection The projection.
   * @return {Promise<Extent|null>} The extent of the data in the given projection, if known.
   * @api
   */
  async getDataExtent(projection) {
    const {info, dataProjection} = await this.open();
    return info.extent
      ? transformExtent(
          info.extent,
          dataProjection,
          getProjection(projection),
          8,
        )
      : null;
  }

  /**
   * Summarizes where the data is, for views with too many features to load:
   * cells with the number of features in them, from the upper levels of the
   * spatial index. Without spatial index, the extent of the data with the
   * number of features is returned, if known.
   * @param {import("ol/proj.js").ProjectionLike} projection The projection.
   * @return {Promise<Array<OverviewCell>>} The cells, with the extents in the given projection.
   * @api
   */
  async getOverview(projection) {
    const {handle, info, dataProjection} = await this.open();
    if (!this.overview_) {
      this.overview_ = (async () => {
        if (!info.indexed) {
          return info.extent && info.count
            ? [{extent: info.extent, count: info.count, exact: true}]
            : [];
        }
        const result = await this.client_.call('overview', {
          handle,
          maxCells: this.maxOverviewCells_,
        });
        this.updateStats_(result.stats);
        return result.cells;
      })();
      this.overview_.catch(() => (this.overview_ = null));
    }
    return transformCells(
      await this.overview_,
      dataProjection,
      getProjection(projection),
    );
  }

  /**
   * Creates point features for the cells of the current view, if it has too many
   * features to load, otherwise for the cells of the whole data (see `getOverview`).
   * The points are at the centers of the cells with the properties `count`, `exact`,
   * `extent` and `radius` (half of the larger side of the cell).
   * @param {import("ol/proj.js").ProjectionLike} projection The projection.
   * @return {Promise<Array<Feature>>} The features.
   * @api
   */
  async getOverviewFeatures(projection) {
    const target = getProjection(projection);
    const cells =
      this.viewCells_ &&
      this.viewProjection_ &&
      equivalent(this.viewProjection_, target)
        ? this.viewCells_
        : await this.getOverview(target);
    return cells
      .filter((cell) => cell.count > 0 && cell.extent.every(Number.isFinite))
      .map((cell) => {
        const [minX, minY, maxX, maxY] = cell.extent;
        return new Feature({
          geometry: new Point(getCenter(cell.extent)),
          count: cell.count,
          exact: cell.exact,
          extent: cell.extent,
          radius: Math.max(maxX - minX, maxY - minY) / 2,
        });
      });
  }

  /**
   * @return {number} Changes whenever the cells of the current view change (see `getOverviewFeatures`).
   * @api
   */
  getOverviewRevision() {
    return this.overviewRevision_;
  }

  /**
   * Reads samples for the current view, if it has too many features to load:
   * one feature for each of up to `maxSamples` cells, spread over the cells.
   * This is much more expensive than the cells, as each sample needs its own requests: 2 for FlatGeobuf
   * (about 1 KB), so 50 samples need 100 requests.
   * GeoPackage provides no samples: a feature of a cell is only found by reading one node per level
   * of the spatial index below the cell, which needed 1.5 to 7 requests and 13 to 42 KB per sample.
   * This roughly doubled the requests and the time of a view, while almost all samples were smaller
   * than a few pixels and could only be drawn as dots, which shows hardly more than the cells.
   * @param {number} maxSamples The maximum number of samples.
   * @param {AbortSignal} [signal] Aborts reading.
   * @return {Promise<Array<Feature>>} The features in the projection of the view.
   * @api
   */
  async getSamples(maxSamples, signal) {
    const cells = (this.viewCells_ || []).filter(
      (cell) => cell.sample !== undefined,
    );
    if (cells.length === 0 || maxSamples <= 0 || !this.viewProjection_) {
      return [];
    }
    const {handle, dataProjection} = await this.open();
    const step = Math.max(1, cells.length / maxSamples);
    const ids = [];
    for (let i = 0; i < cells.length && ids.length < maxSamples; i += step) {
      ids.push(cells[Math.floor(i)].sample);
    }
    const missing = ids.filter((id) => !this.samples_.has(id));
    if (missing.length > 0) {
      const result = await this.client_.call(
        'readIds',
        {handle, ids: missing},
        {signal},
      );
      this.updateStats_(result.stats);
      const features = this.toFeatures_(
        result.features,
        dataProjection,
        this.viewProjection_,
      );
      for (const feature of features) {
        this.samples_.set(feature.getId(), feature);
      }
      // Keeps the most recent samples
      for (const id of this.samples_.keys()) {
        if (this.samples_.size <= maxSamples * 4) {
          break;
        }
        this.samples_.delete(id);
      }
    }
    return ids.map((id) => this.samples_.get(id)).filter(Boolean);
  }

  /**
   * @return {Projection|null} The projection of the views that are loaded, once known.
   * @api
   */
  getViewProjection() {
    return this.viewProjection_;
  }

  /**
   * @return {Limit|null} The limit that the most recent load of a view hit, if any.
   * @api
   */
  getLimit() {
    return this.limit_;
  }

  /**
   * @return {Error|null} The error, if the file couldn't be opened.
   * @api
   */
  getError() {
    return this.error_;
  }

  /**
   * @return {{requests: number, bytes: number}} The number of requests and bytes requested so far.
   * @api
   */
  getStats() {
    return Object.assign({}, this.stats_);
  }

  /**
   * @param {{bytes: number, requests: number}} stats The stats of the reader.
   * @private
   */
  updateStats_(stats) {
    if (stats) {
      this.stats_ = {bytes: stats.bytes, requests: stats.requests};
    }
  }

  /**
   * @param {Extent} extent The extent.
   * @param {number} resolution The resolution.
   * @param {Projection} projection The projection.
   * @param {function(Array<Feature>):void} success Success callback.
   * @param {function():void} failure Failure callback.
   * @private
   */
  queueLoad_(extent, resolution, projection, success, failure) {
    this.viewProjection_ = projection;
    // All extents of a render frame (e.g. both sides of the antimeridian) are loaded together
    if (!this.frameOpen_) {
      this.frame_++;
      this.frameOpen_ = true;
      queueMicrotask(() => (this.frameOpen_ = false));
    }
    this.calls_.push({
      extent: extent.slice(),
      resolution,
      projection,
      success,
      failure,
      frame: this.frame_,
    });
    clearTimeout(this.timer_);
    this.timer_ = setTimeout(() => this.processCalls_(), this.loadDelay_);
  }

  /**
   * @private
   */
  processCalls_() {
    this.timer_ = null;
    const calls = this.calls_;
    this.calls_ = [];
    const current = calls.filter((call) => call.frame === this.frame_);
    calls
      .filter((call) => call.frame !== this.frame_)
      .forEach((call) => this.skip_(call));
    const running = this.running_;
    if (
      running &&
      current.length > 0 &&
      current.every((call) =>
        running.calls.some(
          (other) =>
            other.resolution === call.resolution &&
            equals(other.extent, call.extent),
        ),
      )
    ) {
      // The view is requested again while loading (skipping the earlier view unmarks the
      // overlapping extents), restarting the load would never finish on slow servers.
      const resolve = () => current.forEach((call) => call.success([]));
      running.done.then(resolve, resolve);
      return;
    }
    if (this.controller_) {
      this.controller_.abort();
    }
    const controller = new AbortController();
    this.controller_ = controller;
    const done = this.loadCalls_(current, controller.signal).finally(() => {
      if (this.controller_ === controller) {
        this.controller_ = null;
      }
      if (this.running_ && this.running_.calls === current) {
        this.running_ = null;
      }
    });
    this.running_ = {calls: current, done};
  }

  /**
   * Resolves a call without loading, so that the extent is loaded again later.
   * @param {LoadCall} call The call.
   * @private
   */
  skip_(call) {
    this.source_.removeLoadedExtent(call.extent);
    call.success([]);
    // The unloaded extent may contain the current view, which needs a new load request
    this.source_.changed();
  }

  /**
   * @param {Extent} extent The extent.
   * @param {number} resolution The resolution.
   * @param {Limit|null} limit The limit, `null` for failed views.
   * @param {Array<OverviewCell>|null} [cells] Where the features are.
   * @private
   */
  pause_(extent, resolution, limit, cells = null) {
    this.paused_.push({extent: extent.slice(), resolution, limit, cells});
    if (this.paused_.length > 8) {
      this.source_.removeLoadedExtent(this.paused_.shift().extent);
    }
  }

  /**
   * Marks the views that hit a limit as not loaded, so that they are loaded again
   * (and report their limit again) when the view returns to them.
   * @param {function({extent: Extent, resolution: number}):boolean} keep Whether to keep a view paused.
   * @private
   */
  releasePaused_(keep) {
    if (this.paused_.length === 0) {
      return;
    }
    this.paused_ = this.paused_.filter((p) => {
      if (keep(p)) {
        return true;
      }
      this.source_.removeLoadedExtent(p.extent);
      return false;
    });
  }

  /**
   * @param {Extent} extent The extent in the data projection.
   * @private
   */
  addCovered_(extent) {
    this.covered_ = this.covered_.filter((c) => !containsExtent(extent, c));
    this.covered_.push(extent);
    if (this.covered_.length > 16) {
      this.covered_.shift();
    }
  }

  /**
   * @param {Error} error The error.
   * @private
   */
  reportError_(error) {
    this.dispatchEvent(new RangeLoaderEvent('error', null, error));
  }

  /**
   * @param {Array<LoadCall>} calls The calls of the current frame.
   * @param {AbortSignal} signal Aborted when the view changes.
   * @private
   */
  async loadCalls_(calls, signal) {
    let opened;
    try {
      opened = await this.open();
    } catch (_) {
      if (this.disposed) {
        return;
      }
      // Opening is not retried, so the extents stay marked as loaded
      calls.forEach((call) => call.failure());
      return;
    }
    // Opening is not limited, so the limits start afterwards
    const start = Date.now();
    const initial = this.getStats();
    // The extents of a frame (e.g. both sides of the antimeridian) share the limits
    let loadedFeatures = 0;
    const remaining = () => ({
      features: this.maxFeatures_ - loadedFeatures,
      bytes: this.maxBytes_ - (this.stats_.bytes - initial.bytes),
      requests: this.maxRequests_ - (this.stats_.requests - initial.requests),
    });
    /**
     * @return {LimitReason|null} The limit that is exceeded.
     */
    const exceeded = () => {
      const left = remaining();
      if (left.bytes < 0) {
        return 'bytes';
      }
      if (left.requests < 0) {
        return 'requests';
      }
      if (Date.now() - start > this.maxDuration_) {
        return 'time';
      }
      return null;
    };
    /** @type {Limit|null} */
    let limit = null;
    const covered = [];
    /** @type {Array<OverviewCell>} */
    const viewCells = [];
    /** @type {Array<LoadCall>} */
    const loadedCalls = [];
    // Also aborts the requests once the time limit is reached
    const timeout = new AbortController();
    const abort = () => timeout.abort(signal.reason);
    signal.addEventListener('abort', abort);
    const timer = setTimeout(
      () => timeout.abort(new DOMException('Time limit', 'AbortError')),
      this.maxDuration_,
    );
    for (const call of calls) {
      if (this.disposed) {
        break;
      }
      if (signal.aborted) {
        this.skip_(call);
        continue;
      }
      try {
        const result = await this.loadCall_(
          call,
          opened,
          timeout.signal,
          exceeded,
          remaining,
        );
        if (result.limit) {
          limit = result.limit;
        }
        if (result.covered) {
          covered.push(result.covered);
          this.loaded_.push(call.extent);
          loadedCalls.push(call);
        }
        if (result.cells) {
          viewCells.push(...result.cells);
        }
        loadedFeatures += result.features.length;
        call.success(result.features);
      } catch (error) {
        if (this.disposed) {
          break;
        }
        if (signal.aborted) {
          this.skip_(call);
          continue;
        }
        if (isAbortError(error)) {
          // Like for the other limits, only some parts of the view would show data
          this.removeAdded_(call);
          limit = {reason: 'time', estimate: undefined};
          this.pause_(call.extent, call.resolution, limit);
          call.success([]);
          continue;
        }
        // Loaded again once the view changes, not in a loop while it doesn't
        this.pause_(call.extent, call.resolution, null);
        call.failure();
        this.reportError_(error);
      }
    }
    if (limit && loadedCalls.length > 0 && !signal.aborted && !this.disposed) {
      // The overview replaces the features of all extents of the view (e.g. on both sides of the antimeridian)
      for (let i = 0; i < loadedCalls.length; i++) {
        const call = loadedCalls[i];
        this.loaded_ = this.loaded_.filter((extent) => extent !== call.extent);
        try {
          const result = await this.limitView_(
            call,
            limit,
            [covered[i]],
            opened,
            timeout.signal,
          );
          viewCells.push(...result.cells);
        } catch (_) {
          // The overview of this extent is missing, its features are removed anyway
        }
      }
      loadedCalls.length = 0;
      covered.length = 0;
    }
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    if (signal.aborted || this.disposed) {
      return;
    }
    this.releasePaused_((p) =>
      calls.some(
        (call) =>
          call.resolution === p.resolution && equals(call.extent, p.extent),
      ),
    );
    if (this.source_.getFeaturesCollection() === null && !this.complete_) {
      if (limit) {
        // The overview replaces the features in the view, also the ones of earlier views
        this.evict_(loadedCalls, covered);
      } else if (this.source_.getFeatures().length > this.maxFeatures_ * 2) {
        this.evict_(calls, covered);
      }
    }
    this.limit_ = limit;
    // Cells that intersect several extents of the view (e.g. across the antimeridian) are counted once
    const unique = new Map(
      viewCells.map((cell) => [`${cell.sample}|${cell.extent.join()}`, cell]),
    );
    this.viewCells_ = unique.size > 0 ? Array.from(unique.values()) : null;
    this.overviewRevision_++;
    if (limit) {
      this.dispatchEvent(new RangeLoaderEvent('loadlimit', limit));
    }
    // Renders a frame without loading, so that the map can fire `rendercomplete`
    this.source_.changed();
    this.changed();
  }

  /**
   * Removes the features outside of the given calls, e.g. to bound the memory use.
   * @param {Array<LoadCall>} calls The calls whose features are kept.
   * @param {Array<Extent>} covered The completely loaded extents of the current view.
   * @private
   */
  evict_(calls, covered) {
    const keep = new Set();
    const source = this.source_;
    for (const call of calls) {
      source.forEachFeatureInExtent(call.extent, (feature) => {
        keep.add(feature);
      });
    }
    this.evicting_ = true;
    source.clear(true);
    this.evicting_ = false;
    this.covered_ = covered;
    source.addFeatures(Array.from(keep));
    const current = new Set(calls.map((call) => call.extent));
    this.loaded_ = this.loaded_.filter((extent) => {
      if (current.has(extent)) {
        return true;
      }
      source.removeLoadedExtent(extent);
      return false;
    });
  }

  /**
   * @param {LoadCall} call The call.
   * @param {Opened} opened The opened file.
   * @param {AbortSignal} signal Aborted when the view changes.
   * @param {function():(LimitReason|null)} exceeded Checks the limits per view.
   * @param {function():{features: number, bytes: number, requests: number}} remaining The remaining limits per view.
   * @return {Promise<CallResult>} The result.
   * @private
   */
  async loadCall_(call, opened, signal, exceeded, remaining) {
    const {extent, resolution, projection} = call;
    const {handle, info, dataProjection} = opened;
    const paused = this.paused_.find(
      (p) => p.resolution === resolution && equals(p.extent, extent),
    );
    if (paused) {
      // The view didn't change since a limit was hit
      return {
        features: [],
        limit: paused.limit,
        covered: null,
        cells: paused.cells,
      };
    }
    if (!info.indexed) {
      return await this.loadAll_(call, opened, signal);
    }
    if (this.complete_) {
      return {features: [], limit: null, covered: null};
    }
    // Files that fit into the limits of a view are read once, so that panning and zooming need no requests
    if (
      !this.triedComplete_ &&
      info.count !== null &&
      info.count <= this.maxFeatures_ &&
      typeof info.featureBytes === 'number' &&
      info.featureBytes <= this.maxBytes_
    ) {
      this.triedComplete_ = true;
      const result = await this.loadAll_(call, opened, signal);
      if (this.complete_) {
        return result;
      }
    }

    let viewExtent = extent;
    const worldExtent = projection.getExtent();
    if (worldExtent) {
      viewExtent = getIntersection(extent, worldExtent);
      if (isEmpty(viewExtent)) {
        return {features: [], limit: null, covered: null};
      }
    }
    let query = transformExtent(viewExtent, projection, dataProjection, 8);
    if (
      !query.every(Number.isFinite) ||
      query[0] > query[2] ||
      query[1] > query[3]
    ) {
      query = [-Infinity, -Infinity, Infinity, Infinity];
    }
    const parts = subtractExtents(query, this.covered_);
    if (parts.length === 0) {
      return {features: [], limit: null, covered: query};
    }

    const maxEstimate = this.maxFeatures_ * SKIP_FACTOR;
    /** @type {Array<Array<number>>} */
    const hits = [];
    let estimate = 0;
    for (const part of parts) {
      const result = await this.client_.call(
        'search',
        {
          handle,
          extent: part,
          maxEstimate: maxEstimate - estimate,
          maxCells: this.maxOverviewCells_,
        },
        {signal},
      );
      this.updateStats_(result.stats);
      estimate += result.estimate;
      if (result.skipped) {
        /** @type {Limit} */
        const limit = {reason: 'estimate', estimate: Math.round(estimate)};
        const cells = transformCells(
          result.cells || [],
          dataProjection,
          projection,
        );
        this.pause_(extent, resolution, limit, cells);
        return {features: [], limit, covered: null, cells};
      }
      hits.push(...result.hits);
    }

    /** @type {Limit|null} */
    let limit = null;
    const seen = new Set();
    const missing = hits.filter((hit) => {
      if (seen.has(hit[0]) || this.source_.getFeatureById(hit[0])) {
        return false;
      }
      seen.add(hit[0]);
      return true;
    });
    const maxFeatures = Math.max(0, remaining().features);
    if (missing.length > maxFeatures) {
      return await this.limitView_(
        call,
        {reason: 'features', estimate: seen.size},
        parts,
        opened,
        signal,
      );
    }
    // Sizes that are unknown (e.g. of the last feature in the file) are not counted
    const needed = missing.reduce((sum, hit) => sum + (hit[2] || 0), 0);
    if (needed > remaining().bytes) {
      return await this.limitView_(
        call,
        {reason: 'bytes', estimate: seen.size},
        parts,
        opened,
        signal,
      );
    }
    missing.sort((a, b) => a[0] - b[0]);
    this.hideOverview_();
    const features = [];
    call.added = features;
    // Large batches need fewer requests, as nearby features are read with one
    // request, so the batch size is adapted to the remaining limits per view.
    let size = MIN_BATCH_SIZE;
    for (let next = 0; next < missing.length;) {
      const reason = exceeded();
      if (reason) {
        limit = {reason, estimate: seen.size};
        break;
      }
      const before = this.getStats();
      const batch = missing.slice(next, next + size);
      next += batch.length;
      const result = await this.client_.call(
        'read',
        {handle, hits: batch, maxBytes: remaining().bytes},
        {signal},
      );
      this.updateStats_(result.stats);
      const chunk = this.toFeatures_(
        result.features,
        dataProjection,
        projection,
      );
      this.source_.addFeatures(chunk);
      features.push(...chunk);
      if (result.truncated) {
        limit = {reason: 'bytes', estimate: seen.size};
        break;
      }
      const after = this.getStats();
      const left = remaining();
      size = Math.floor(
        Math.min(
          MAX_BATCH_SIZE,
          (left.bytes * batch.length) / Math.max(1, after.bytes - before.bytes),
          (left.requests * batch.length) /
            Math.max(1, after.requests - before.requests),
        ),
      );
      size = Math.max(MIN_BATCH_SIZE, size);
    }
    if (limit) {
      return await this.limitView_(call, limit, parts, opened, signal);
    }
    this.addCovered_(query);
    return {features, limit: null, covered: query};
  }

  /**
   * Shows where the features of a view are instead of the features that fit into the limits,
   * as only some parts of the view would show data otherwise.
   * @param {LoadCall} call The call.
   * @param {Limit} limit The limit that was hit.
   * @param {Array<Extent>} parts The parts of the view that are not loaded yet, in the data projection.
   * @param {Opened} opened The opened file.
   * @param {AbortSignal} signal Aborted when the view changes or takes too long.
   * @return {Promise<CallResult>} The result.
   * @private
   */
  async limitView_(call, limit, parts, opened, signal) {
    this.removeAdded_(call);
    /** @type {Array<OverviewCell>} */
    const cells = [];
    for (const part of parts) {
      const result = await this.client_.call(
        'search',
        {
          handle: opened.handle,
          extent: part,
          maxEstimate: 0,
          maxCells: this.maxOverviewCells_,
        },
        {signal},
      );
      this.updateStats_(result.stats);
      cells.push(...(result.cells || []));
    }
    const viewCells = transformCells(
      cells,
      opened.dataProjection,
      call.projection,
    );
    this.pause_(call.extent, call.resolution, limit, viewCells);
    return {features: [], limit, covered: null, cells: viewCells};
  }

  /**
   * Hides the overview of an earlier view once the features of the current view are read,
   * so that the overview and the features are not shown together.
   * @private
   */
  hideOverview_() {
    if (this.limit_ || this.viewCells_) {
      this.limit_ = null;
      this.viewCells_ = null;
      this.overviewRevision_++;
      this.changed();
    }
  }

  /**
   * Removes the features that a call added before it hit a limit.
   * @param {LoadCall} call The call.
   * @private
   */
  removeAdded_(call) {
    for (const feature of call.added || []) {
      this.source_.removeFeature(feature);
    }
    call.added = [];
  }

  /**
   * Loads all features of a file, if within the limits: files without spatial index
   * and small files with spatial index.
   * @param {LoadCall} call The call.
   * @param {Opened} opened The opened file.
   * @param {AbortSignal} signal Aborted when the view changes.
   * @return {Promise<CallResult>} The result.
   * @private
   */
  async loadAll_(call, opened, signal) {
    if (this.complete_ || this.noIndexLimit_) {
      return {features: [], limit: this.noIndexLimit_, covered: null};
    }
    const result = await this.client_.call(
      'scan',
      {
        handle: opened.handle,
        maxFeatures: this.maxFeatures_,
        maxBytes: this.maxBytes_,
        maxRequests: this.maxRequests_,
      },
      {signal},
    );
    this.updateStats_(result.stats);
    if (!result.features && opened.info.indexed) {
      // Read per view instead
      return {features: [], limit: null, covered: null};
    }
    if (!result.features) {
      // Partial data in arbitrary order would be misleading, so show nothing
      this.noIndexLimit_ = {
        reason: 'nospatialindex',
        estimate: opened.info.count ?? undefined,
      };
      return {features: [], limit: this.noIndexLimit_, covered: null};
    }
    const features = this.toFeatures_(
      result.features,
      opened.dataProjection,
      call.projection,
    );
    this.complete_ = true;
    this.source_.addFeatures(features);
    return {features, limit: null, covered: null};
  }

  /**
   * @param {Array<import("./range/geometry.js").FeatureData>} data The features.
   * @param {Projection} dataProjection The data projection.
   * @param {Projection} featureProjection The feature projection.
   * @return {Array<Feature>} The features.
   * @private
   */
  toFeatures_(data, dataProjection, featureProjection) {
    const transform = !equivalent(dataProjection, featureProjection);
    const features = [];
    for (const item of data) {
      let feature;
      try {
        feature = deserializeFeature(item);
      } catch (_) {
        // Unsupported geometry types are shown without geometry
        feature = deserializeFeature(Object.assign({}, item, {geometry: null}));
      }
      if (transform) {
        feature.getGeometry()?.transform(dataProjection, featureProjection);
      }
      features.push(feature);
    }
    return features;
  }

  /**
   * @override
   */
  disposeInternal() {
    clearTimeout(this.timer_);
    if (this.controller_) {
      this.controller_.abort();
    }
    this.calls_ = [];
    if (this.clearKey_) {
      unlistenByKey(this.clearKey_);
    }
    if (this.open_) {
      this.open_
        .then(({handle}) => this.client_.call('close', {handle}))
        .catch(() => {});
    }
    this.source_ = null;
    super.disposeInternal();
  }
}

export default RangeLoader;
