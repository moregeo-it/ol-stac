/**
 * @module ol/featureloader/range/reader
 */
import {serializeFeature} from './geometry.js';

/**
 * @typedef {import("ol/extent.js").Extent} Extent
 */

/**
 * The coordinate reference system of the data: an authority code
 * (e.g. `EPSG:4326`) and/or a definition (WKT or PROJJSON).
 * @typedef {Object} CrsInfo
 * @property {string} [code] The code, e.g. `EPSG:4326`.
 * @property {string|Object} [definition] The definition, e.g. WKT or PROJJSON.
 */

/**
 * @typedef {Object} Column
 * @property {string} name The name.
 * @property {string} type The data type as given by the format.
 */

/**
 * @typedef {Object} ReaderInfo
 * @property {CrsInfo|null} crs The coordinate reference system of the data.
 * @property {Extent|null} extent The extent of the data in its coordinate reference system.
 * @property {number|null} count The number of features, if known.
 * @property {boolean} indexed Whether the data has a spatial index.
 * @property {number|null} [featureBytes] The number of bytes of all features (without header and index), if known.
 * @property {Array<Column>} schema The properties of the features.
 */

/**
 * The features of a search: the first number of a hit is the feature id,
 * the others are specific to the reader (e.g. the position in the file).
 * If known, the third number is the size of the feature in bytes, so that views that need more
 * bytes than allowed are not read at all.
 * @typedef {Object} SearchResult
 * @property {Array<Array<number>>} hits The features found.
 * @property {number} estimate The (estimated) number of features in the extent.
 * @property {boolean} skipped Whether the search stopped as the estimate exceeded `maxEstimate`.
 * @property {Array<OverviewCell>} [cells] Where the features are, if the search was skipped.
 */

/**
 * @typedef {Object} OverviewCell
 * @property {Extent} extent The extent in the coordinate reference system of the data.
 * @property {number} count The number of features.
 * @property {boolean} exact Whether the number is exact or estimated.
 * @property {number} [sample] A key to read a feature of the cell as sample:
 * the feature id, or a key of the reader if it implements `readSamples`.
 */

/**
 * @typedef {Object} ReadStats
 * @property {number} bytes The number of bytes requested.
 * @property {number} requests The number of requests.
 */

/**
 * @typedef {Object} ScanOptions
 * @property {AbortSignal} [signal] Aborts the scan.
 * @property {number} maxFeatures The maximum number of features.
 * @property {number} maxBytes The maximum number of bytes to request.
 * @property {number} maxRequests The maximum number of requests.
 */

/**
 * A reader for a vector file that is read through HTTP range requests.
 * Readers run in web workers and create OpenLayers features in the
 * coordinate reference system of the data.
 * @typedef {Object} VectorReader
 * @property {ReaderInfo} info Information about the data.
 * @property {ReadStats} stats The requests made so far.
 * @property {function(Extent, {signal?: AbortSignal, maxEstimate: number, maxCells?: number}):Promise<SearchResult>} search
 * Searches the spatial index.
 * @property {function(Array<number>, {signal?: AbortSignal}):Promise<Array<import("ol/Feature.js").default>>} readIds
 * Reads features by their ids.
 * @property {function(Array<number>, {signal?: AbortSignal}):Promise<Array<Array<*>>>} [readSamples]
 * Reads a feature for each sample key of the cells, as pairs of key and feature.
 * @property {function(Array<Array<number>>, {signal?: AbortSignal, maxBytes?: number}):Promise<Array<import("ol/Feature.js").default>>} read
 * Reads the features of hits. Readers that support `maxBytes` read only the features of the
 * first hits that fit (at least one), so that fewer features than hits are returned.
 * @property {function(ScanOptions):Promise<Array<import("ol/Feature.js").default>|null>} scan
 * Reads all features, `null` if a limit is reached.
 * @property {function({signal?: AbortSignal, maxCells: number}):Promise<Array<OverviewCell>>} overview
 * Summarizes where the data is.
 * @property {function():void} [close] Releases the resources.
 */

/**
 * The options for opening a reader, plus the format specific `readerOptions` of the loader.
 * @typedef {Object} OpenOptions
 * @property {Object<string, string>} [headers] The HTTP headers to send.
 * @property {number} [size] The size of the file in bytes, if the server may not tell it.
 * @property {AbortSignal} [signal] Aborts opening.
 */

/**
 * Creates the functions that a web worker exposes for a reader.
 * @param {function(string, OpenOptions):Promise<VectorReader>} open Opens a reader.
 * @return {import("../../worker/client.js").Handlers} The functions.
 */
export function createReaderHandlers(open) {
  /**
   * @type {Map<number, VectorReader>}
   */
  const readers = new Map();
  let nextHandle = 1;

  /**
   * @param {number} handle The handle.
   * @return {VectorReader} The reader.
   */
  const get = (handle) => {
    const reader = readers.get(handle);
    if (!reader) {
      throw new Error('The reader is closed');
    }
    return reader;
  };

  /**
   * @param {VectorReader} reader The reader.
   * @return {ReadStats} A copy of the stats.
   */
  const stats = (reader) => ({
    bytes: reader.stats.bytes,
    requests: reader.stats.requests,
  });

  return {
    async open({url, headers, size, options}, signal) {
      const reader = await open(
        url,
        Object.assign({}, options, {headers, size, signal}),
      );
      const handle = nextHandle++;
      readers.set(handle, reader);
      return {handle, info: reader.info, stats: stats(reader)};
    },
    async search({handle, extent, maxEstimate, maxCells}, signal) {
      const reader = get(handle);
      const result = await reader.search(extent, {
        signal,
        maxEstimate,
        maxCells,
      });
      return Object.assign({}, result, {stats: stats(reader)});
    },
    async read({handle, hits, maxBytes}, signal) {
      const reader = get(handle);
      const features = await reader.read(hits, {signal, maxBytes});
      return {
        features: features.map(serializeFeature),
        truncated: features.length < hits.length,
        stats: stats(reader),
      };
    },
    async readSamples({handle, keys}, signal) {
      const reader = get(handle);
      const samples = reader.readSamples
        ? await reader.readSamples(keys, {signal})
        : (await reader.readIds(keys, {signal})).map((feature) => [
            feature.getId(),
            feature,
          ]);
      return {
        samples: samples.map(([key, feature]) => [
          key,
          serializeFeature(feature),
        ]),
        stats: stats(reader),
      };
    },
    async scan({handle, maxFeatures, maxBytes, maxRequests}, signal) {
      const reader = get(handle);
      const features = await reader.scan({
        signal,
        maxFeatures,
        maxBytes,
        maxRequests,
      });
      return {
        features: features ? features.map(serializeFeature) : null,
        stats: stats(reader),
      };
    },
    async overview({handle, maxCells}, signal) {
      const reader = get(handle);
      const cells = await reader.overview({signal, maxCells});
      return {cells, stats: stats(reader)};
    },
    close({handle}) {
      readers.get(handle)?.close?.();
      readers.delete(handle);
      return null;
    },
  };
}
