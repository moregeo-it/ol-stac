/**
 * @module ol/source/FlatGeobuf
 */
import {HttpReader} from 'flatgeobuf/lib/mjs/http-reader.js';
import {getFromFeatureFn} from 'flatgeobuf/lib/mjs/ol/feature.js';
import Feature from 'ol/Feature.js';
import {equals, getIntersection, isEmpty} from 'ol/extent.js';
import {bbox as bboxStrategy} from 'ol/loadingstrategy.js';
import {
  fromEPSGCode,
  isRegistered as isProj4Registered,
} from 'ol/proj/proj4.js';
import {get as getCachedProjection, transformExtent} from 'ol/proj.js';
import VectorSource from 'ol/source/Vector.js';

/**
 * The media type for FlatGeobuf.
 * @type {string}
 * @api
 */
export const flatGeobufMediaType = 'application/vnd.flatgeobuf';

/**
 * The default maximum number of features to load per extent.
 * @type {number}
 * @api
 */
export const defaultMaxFeatures = 10000;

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
   * @type {Promise<{reader: HttpReader, dataProjection: string}>}
   */
  let open = null;
  // The view state at the time the feature limit was hit.
  // Loading is paused until the view changes.
  let pausedAt = null;
  // Whether all features have been loaded (only for files without spatial index).
  let complete = false;

  const source = new VectorSource({
    attributions: options.attributions,
    strategy: bboxStrategy,
  });

  const loader = async (extent, resolution, projection, success, failure) => {
    try {
      // The source registers the extent as loaded right after calling the
      // loader, so wait a tick to ensure that removeLoadedExtent calls below
      // run after the registration and the extent can load again later.
      await Promise.resolve();
      if (complete) {
        success([]);
        return;
      }
      if (
        pausedAt &&
        pausedAt.resolution === resolution &&
        equals(pausedAt.extent, extent)
      ) {
        // The view hasn't changed since the feature limit was hit,
        // keep the extent unloaded so that a view change resumes loading.
        source.removeLoadedExtent(extent);
        success([]);
        return;
      }
      pausedAt = null;

      if (!open) {
        open = HttpReader.open(
          options.url,
          options.nocache === true,
          options.headers,
        ).then(async (reader) => ({
          reader,
          dataProjection: await resolveDataProjection(
            reader.header,
            options.projection,
          ),
        }));
      }
      const {reader, dataProjection} = await open;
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
        const rect = {minX, minY, maxX, maxY};
        for await (const item of reader.selectBbox(rect)) {
          features.push(
            /** @type {Feature} */ (
              toFeature(item.id, item.feature, reader.header)
            ),
          );
          if (features.length >= maxFeatures) {
            pausedAt = {extent: extent.slice(), resolution};
            break;
          }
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
      if (pausedAt) {
        source.removeLoadedExtent(extent);
      }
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
