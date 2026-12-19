/**
 * @module ol/source/FlatGeobuf
 */
import Config from 'flatgeobuf/lib/mjs/config.js';
import {HttpReader} from 'flatgeobuf/lib/mjs/http-reader.js';
import {getFromFeatureFn} from 'flatgeobuf/lib/mjs/ol/feature.js';
import {streamSearch} from 'flatgeobuf/lib/mjs/packedrtree.js';
import Feature from 'ol/Feature.js';
import {
  containsExtent,
  equals,
  getArea,
  getIntersection,
  isEmpty,
} from 'ol/extent.js';
import {bbox as bboxStrategy} from 'ol/loadingstrategy.js';
import {
  fromEPSGCode,
  isRegistered as isProj4Registered,
} from 'ol/proj/proj4.js';
import {get as getCachedProjection, transformExtent} from 'ol/proj.js';
import VectorSource from 'ol/source/Vector.js';

/**
 * @typedef {import("ol/extent.js").Extent} Extent
 */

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
 * The default maximum number of features to load per extent.
 * @type {number}
 * @api
 */
export const defaultMaxFeatures = 10000;

/**
 * Loading is skipped for a view if the estimated number of features in it
 * exceeds `maxFeatures` by this factor. For very large files even a capped
 * query is expensive as large parts of the spatial index need to be traversed,
 * so it's better to not load anything until sufficiently zoomed in.
 * @type {number}
 */
const skipEstimateFactor = 5;

/**
 * The maximum duration of a single load in milliseconds. Limits the load for
 * views where the estimate allowed far more features than actually configured
 * (e.g. for heavily clustered data) or the server is slow. Loading resumes
 * once the map view changes.
 * @type {number}
 */
const maxLoadDuration = 15000;

/**
 * Loading only starts for views that don't change for this many milliseconds,
 * so that no requests are made for the intermediate views of zoom and pan
 * interactions.
 * @type {number}
 */
const loadDebounceDelay = 250;

/**
 * The maximum (approximate) amount of geometry data to load per view in bytes.
 * `maxFeatures` alone doesn't limit the amount of data loaded as individual
 * features can be very large (e.g. complex MultiPolygons). Loading resumes
 * once the map view changes.
 * @type {number}
 */
const maxLoadSize = 10 * 1024 * 1024;

/**
 * The maximum size of a feature batch request in bytes.
 * @type {number}
 */
const maxBatchSize = 2 * 1024 * 1024;

/**
 * Streams the features that intersect the given rect.
 *
 * Unlike `HttpReader.selectBbox`, which downloads all features intersecting
 * the rect as soon as the iteration starts, the features are only requested
 * (in size-limited batches) as they are consumed. This way stopping the
 * iteration early (e.g. due to `maxFeatures`) doesn't download the rest.
 *
 * @param {HttpReader} reader The reader to stream from.
 * @param {import("flatgeobuf/lib/mjs/packedrtree.js").Rect} rect The rect to query.
 * @param {boolean} nocache Whether to disable the HTTP cache.
 * @yields {{id: number, feature: import("flatgeobuf/lib/mjs/flat-geobuf/feature.js").Feature}} The features.
 */
async function* selectBbox(reader, rect, nocache) {
  const indexClient = reader.buildFeatureClient(nocache);
  const indexOffset = reader.lengthBeforeTree();
  const readNode = (start, length) =>
    indexClient.getRange(indexOffset + start, length, 0, 'index');
  const results = streamSearch(
    reader.header.featuresCount,
    reader.header.indexNodeSize,
    rect,
    readNode,
  );
  // Group the search results into batches of nearby features,
  // like HttpReader.selectBbox does, but limited in size.
  const threshold = Config.global.extraRequestThreshold();
  /**
   * @type {Array<Array<[number, number, number]>>}
   */
  const batches = [];
  /**
   * @type {Array<[number, number, number]>}
   */
  let batch = [];
  let batchStart = 0;
  for await (const [featureOffset, index, size] of results) {
    const featureSize = size || 4;
    if (batch.length > 0) {
      const [lastOffset, lastSize] = batch[batch.length - 1];
      if (
        featureOffset - (lastOffset + lastSize) > threshold ||
        featureOffset + featureSize - batchStart > maxBatchSize
      ) {
        batches.push(batch);
        batch = [];
      }
    }
    if (batch.length === 0) {
      batchStart = featureOffset;
    }
    batch.push([featureOffset, featureSize, index]);
  }
  if (batch.length > 0) {
    batches.push(batch);
  }
  for (const batch of batches) {
    yield* reader.readFeatureBatch(batch, nocache);
  }
}

/**
 * Subtracts the covers from the given extent and returns the remaining parts.
 * @param {Extent} extent The extent to subtract from.
 * @param {Array<Extent>} covers The extents to subtract.
 * @return {Array<Extent>} The parts of the extent that are not covered.
 */
function subtractExtents(extent, covers) {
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
      // Fully covered, or too fragmented to keep subtracting
      // (a bit of re-loading is cheaper than many tiny queries).
      break;
    }
  }
  return parts;
}

/**
 * @typedef {Object} FlatGeobufOptions
 * @property {string} url The URL of the FlatGeobuf file.
 * @property {number} [maxFeatures=10000] The maximum number of features to load
 * per extent. When the limit is reached, loading stops and resumes with new data
 * once the map view has changed (e.g. when zooming in). Set to `Infinity` to
 * always load all features for the extent.
 * @property {import("ol/proj.js").ProjectionLike} [projection] The projection of
 * the data. Only used as a fallback if the FlatGeobuf header doesn't provide a
 * usable coordinate reference system.
 * @property {Extent} [dataExtent] The (approximate) extent of the data in
 * EPSG:4326, e.g. the STAC bounding box. Together with the feature count from
 * the FlatGeobuf header this is used to estimate the number of features in a
 * view, so that loading can be skipped entirely for views that would exceed
 * `maxFeatures` by far. Otherwise showing large files at their full extent
 * takes very long, as large parts of the spatial index need to be traversed
 * even if only a few features are actually loaded.
 * @property {HeadersInit} [headers] The headers to send with all HTTP requests.
 * @property {boolean} [nocache=false] Disables the HTTP cache for the requests.
 * @property {import("ol/source/Source.js").AttributionLike} [attributions] Attributions.
 * @property {function(Error):void} [onError] Called with an error whenever loading features fails.
 */

/**
 * Resolves the projection of the data from the FlatGeobuf header,
 * with an optional fallback projection, defaulting to EPSG:4326.
 *
 * @param {import("flatgeobuf/lib/mjs/header-meta.js").HeaderMeta} header The FlatGeobuf header.
 * @param {import("ol/proj.js").ProjectionLike} fallback A fallback projection.
 * @return {Promise<string>} The code of the data projection.
 */
async function resolveDataProjection(header, fallback = undefined) {
  const crs = header.crs;
  if (crs && crs.code > 0) {
    const code = `${crs.org || 'EPSG'}:${crs.code}`;
    if (getCachedProjection(code)) {
      return code;
    }
    if (isProj4Registered() && (!crs.org || crs.org === 'EPSG')) {
      try {
        await fromEPSGCode(crs.code);
        return code;
      } catch (_) {
        // pass
      }
    }
  }
  if (fallback) {
    return typeof fallback === 'string' ? fallback : fallback.getCode();
  }
  return 'EPSG:4326';
}

/**
 * Creates a vector source that loads features from a FlatGeobuf file.
 *
 * Features are loaded per map view (extent) through HTTP range requests,
 * so that only the data that is actually visible is requested.
 * To avoid loading huge amounts of data when large areas are visible,
 * loading stops once `maxFeatures` features have been received for an extent.
 * Loading resumes when the map view changes, e.g. when zooming in.
 * Features are never removed from the source, duplicates are detected
 * through the feature IDs.
 *
 * @param {FlatGeobufOptions} options The options for the source.
 * @return {VectorSource} The vector source.
 * @api
 */
export function createFlatGeobufSource(options) {
  const maxFeatures =
    options.maxFeatures > 0 ? options.maxFeatures : defaultMaxFeatures;

  /**
   * @type {Promise<{reader: HttpReader, dataProjection: string, dataExtent: Extent|null}>}
   */
  let open = null;
  // The most recent view states at the time a feature limit was hit.
  // Loading for these views is paused until the view changes.
  // Multiple entries are needed as maps may load multiple extents per view,
  // e.g. for additional world copies at low zoom levels.
  /**
   * @type {Array<{extent: Extent, resolution: number}>}
   */
  const paused = [];
  // Whether all features have been loaded (only for files without spatial index).
  let complete = false;
  // Identifies the most recent loader call for the debounce.
  let lastCallId = 0;
  // The areas (in the data projection) for which all features have been
  // loaded already. Newly requested extents only query the parts that are
  // not covered yet, so that zooming out or panning back doesn't load
  // the same features again.
  /**
   * @type {Array<Extent>}
   */
  const covered = [];

  const source = new VectorSource({
    attributions: options.attributions,
    strategy: bboxStrategy,
  });

  const pause = (extent, resolution) => {
    paused.push({extent: extent.slice(), resolution});
    if (paused.length > 8) {
      paused.shift();
    }
    source.removeLoadedExtent(extent);
  };

  const addCovered = (dataExtent) => {
    for (let i = covered.length - 1; i >= 0; i--) {
      if (containsExtent(dataExtent, covered[i])) {
        covered.splice(i, 1);
      }
    }
    covered.push(dataExtent);
    if (covered.length > 16) {
      covered.shift();
    }
  };

  const loader = async (extent, resolution, projection, success, failure) => {
    try {
      // The source registers the extent as loaded right after calling the
      // loader, so wait a tick to ensure that removeLoadedExtent calls below
      // run after the registration and the extent can load again later.
      await Promise.resolve();
      const callId = ++lastCallId;
      if (complete) {
        success([]);
        return;
      }
      if (
        paused.some(
          (p) => p.resolution === resolution && equals(p.extent, extent),
        )
      ) {
        // The view hasn't changed since the feature limit was hit,
        // keep the extent unloaded so that a view change resumes loading.
        source.removeLoadedExtent(extent);
        success([]);
        return;
      }

      // Only load once the view has settled, i.e. no newer load request
      // arrived within the delay, so that the intermediate views of zoom and
      // pan interactions don't cause any requests.
      await new Promise((resolve) => setTimeout(resolve, loadDebounceDelay));
      if (callId !== lastCallId) {
        source.removeLoadedExtent(extent);
        success([]);
        return;
      }

      if (!open) {
        open = HttpReader.open(
          options.url,
          options.nocache === true,
          options.headers,
        ).then(async (reader) => {
          const dataProjection = await resolveDataProjection(
            reader.header,
            options.projection,
          );
          let dataExtent = null;
          if (options.dataExtent) {
            try {
              dataExtent = transformExtent(
                options.dataExtent,
                'EPSG:4326',
                dataProjection,
              );
            } catch (_) {
              // pass
            }
          }
          return {reader, dataProjection, dataExtent};
        });
      }
      const {reader, dataProjection, dataExtent} = await open;
      const toFeature = getFromFeatureFn(
        Feature,
        dataProjection,
        projection.getCode(),
      );

      /**
       * @type {Array<Feature>}
       */
      const features = [];
      if (reader.header.indexNodeSize > 0) {
        // The extent may be (partially) outside of the world so that
        // transforming it to the data projection gives invalid results,
        // e.g. for additional world copies at low zoom levels.
        let viewExtent = extent;
        const worldExtent = projection.getExtent();
        if (worldExtent) {
          viewExtent = getIntersection(extent, worldExtent);
          if (isEmpty(viewExtent)) {
            success([]);
            return;
          }
        }
        let [minX, minY, maxX, maxY] = transformExtent(
          viewExtent,
          projection,
          dataProjection,
        );
        // If the transformation gave invalid results,
        // query everything and let maxFeatures limit the load.
        if (isNaN(minX) || isNaN(maxX) || minX > maxX) {
          minX = -Infinity;
          maxX = Infinity;
        }
        if (isNaN(minY) || isNaN(maxY) || minY > maxY) {
          minY = -Infinity;
          maxY = Infinity;
        }
        // Only query the parts of the extent that haven't been loaded yet,
        // so that e.g. zooming out doesn't load the same features again.
        const queryExtent = [minX, minY, maxX, maxY];
        const parts = subtractExtents(queryExtent, covered);
        if (parts.length === 0) {
          success([]);
          return;
        }
        // Estimate the number of features to load (assuming a uniform
        // distribution) and skip loading if it exceeds maxFeatures by far,
        // until the map view has changed (i.e. zoomed in far enough).
        const count = reader.header.featuresCount;
        if (dataExtent && count > maxFeatures * skipEstimateFactor) {
          const dataArea = getArea(dataExtent);
          let estimate = 0;
          for (const part of parts) {
            const overlap = getIntersection(part, dataExtent);
            if (!isEmpty(overlap) && dataArea > 0) {
              estimate += (count * getArea(overlap)) / dataArea;
            }
          }
          if (estimate > maxFeatures * skipEstimateFactor) {
            pause(extent, resolution);
            success([]);
            return;
          }
        }
        const startTime = Date.now();
        let size = 0;
        let limited = false;
        for (const part of parts) {
          const rect = {
            minX: part[0],
            minY: part[1],
            maxX: part[2],
            maxY: part[3],
          };
          for await (const item of selectBbox(
            reader,
            rect,
            options.nocache === true,
          )) {
            const feature = /** @type {Feature} */ (
              toFeature(item.id, item.feature, reader.header)
            );
            features.push(feature);
            // Approximate the amount of loaded data through the coordinates
            const geometry = feature.getGeometry();
            if (geometry && 'getFlatCoordinates' in geometry) {
              size +=
                /** @type {import("ol/geom/SimpleGeometry.js").default} */ (
                  geometry
                ).getFlatCoordinates().length * 8;
            }
            if (
              features.length >= maxFeatures ||
              size >= maxLoadSize ||
              Date.now() - startTime > maxLoadDuration
            ) {
              limited = true;
              break;
            }
          }
          if (limited) {
            pause(extent, resolution);
            break;
          }
          addCovered(part);
        }
        if (!limited) {
          // Compact the individual parts into the full queried extent
          addCovered(queryExtent);
        }
      } else {
        // Without a spatial index the whole file must be loaded (once).
        complete = true;
        const {deserialize} = await import('flatgeobuf/lib/mjs/generic.js');
        const response = await fetch(options.url, {headers: options.headers});
        if (!response.ok) {
          throw new Error(
            `Unexpected response from ${options.url}: ${response.status}`,
          );
        }
        for await (const feature of deserialize(response.body, toFeature)) {
          features.push(/** @type {Feature} */ (feature));
          if (features.length >= maxFeatures) {
            break;
          }
        }
      }

      source.addFeatures(features);
      success(features);
    } catch (error) {
      source.removeLoadedExtent(extent);
      failure();
      if (options.onError) {
        options.onError(error);
      }
    }
  };
  source.setLoader(loader);
  return source;
}
