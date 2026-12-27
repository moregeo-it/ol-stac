/**
 * @module ol/source/GRIB2
 */
import {get as getProjection} from 'ol/proj.js';
import DataTileSource from 'ol/source/DataTile.js';
import TileGrid from 'ol/tilegrid/TileGrid.js';
import {fromProjectionDefinition} from '../shim/proj4.js';
import {decodeGrid, decodeWithDefaultDecoder} from './grib2/decoder.js';
import {getGeoreference} from './grib2/grid.js';
import {
  HEADER_KEYS,
  MAX_WINDOW,
  createRangeReader,
  getIndex,
  getSidecarIndexUrls,
  matchesFilter,
} from './grib2/index.js';
import {
  extractField,
  getFields,
  parseDataRepresentation,
  parseGridDefinition,
  parseIdentification,
  parseIndicator,
  parseProductDefinition,
} from './grib2/sections.js';

/**
 * @typedef {import('./grib2/index.js').FieldInfo} FieldInfo
 */

/**
 * Selects a field of a GRIB2 file: the zero-based position of the field in
 * the file (counting the fields of multi-field messages separately, as GDAL
 * numbers the bands of GRIB files), an object whose properties must all be
 * equal to the properties of the field (see {@link FieldInfo}), or a
 * function that returns `true` for the field to show.
 * @typedef {number|Object<string, *>|function(FieldInfo): boolean} FieldSelector
 */

/**
 * @typedef {Object} Options
 * @property {string} url The URL of the GRIB2 file. The server must support HTTP range requests.
 * @property {Object<string, string>} [headers] Additional HTTP headers to send with each request.
 * @property {FieldSelector} [message=0] The field to show.
 * Filters by the properties that a sidecar index file provides (e.g.
 * `{variable: 'TMP', level: '2 m above ground'}` for NOAA, `{param: '2t'}` for
 * ECMWF) use the index file. Filters by the GRIB2 codes (e.g.
 * `{discipline: 0, category: 0, parameter: 0, surfaceType: 103, surfaceValue: 2}`)
 * read the headers of the messages, several at once at the offsets from the
 * index file. Functions get the properties of the index file and, if no field
 * matches, also those of the headers. If no index file is found, all filters
 * read the headers of the messages one after another.
 * @property {string|Array<string>|false} [indexUrl] The URL(s) of sidecar index files
 * (NOAA `.idx` or ECMWF `.index`) to try. By default, `<url>.idx` and
 * `<url without extension>.index` are tried. `false` doesn't use index files.
 * @property {boolean} [guessedIndexUrl] Whether the index files may not exist, e.g. because
 * their URLs are guessed. Then the headers of the messages are read while the index files
 * are tried, until an index file is found (except for functions and filters by the properties of index files).
 * Defaults to `true` if `indexUrl` is not given.
 * @property {number} [maxScanMessages=100] The maximum number of messages whose
 * headers are read to find a field.
 * @property {number} [maxMessageBytes=20971520] The maximum size of the message to load in bytes.
 * Reading the message headers may request up to 256 KB at once, also with a lower limit.
 * @property {number} [maxGridPoints=8388608] The maximum number of grid points of the field to decode.
 * @property {import('./grib2/decoder.js').Decoder} [decoder] A custom decoder, used on the main thread.
 * By default, gribberish (WebAssembly, inlined) decodes the data in a web worker, if available.
 * @property {boolean} [worker=true] Whether the default decoder runs in a web worker.
 * @property {string} [wasmUrl] The URL of `gribberish_bg.wasm` for the default
 * decoder instead of the inlined module. Only needed for decoding on the main
 * thread (without web workers) if the bundler doesn't resolve its URL.
 * @property {import("ol/proj.js").ProjectionLike} [projection] The projection of the grid,
 * overrides the projection derived from the grid definition.
 * @property {import("ol/source/Source.js").AttributionLike} [attributions] Attributions.
 * @property {boolean} [interpolate=false] Use interpolated values when resampling.
 * Interpolation blends the values next to missing values and the edges of the grid with the mask.
 * @property {number} [transition=250] Duration of the opacity transition for rendering.
 * @property {boolean} [wrapX=false] Render tiles beyond the tile grid extent.
 */

const TILE_SIZE = 256;

/**
 * Source for a field (message) of a GRIB2 file, read through HTTP range
 * requests. Only the selected message is loaded, located through a sidecar
 * index file if available or by reading the headers of the messages.
 *
 * The tiles have two bands: the value and a mask, which is `0` for missing
 * values. Use `['band', 1]` in the style of a WebGLTile layer.
 *
 * Supported grids: latitude/longitude (3.0), rotated latitude/longitude (3.1),
 * Mercator (3.10), polar stereographic (3.20), Lambert conformal (3.30) and
 * Gaussian (3.40, approximated with equidistant latitudes).
 * Latitude/longitude grids that repeat the first column at 360° are not supported.
 * Projected and rotated grids require proj4 to be registered with OpenLayers.
 * The default decoder supports the packing types 5.0, 5.2, 5.3, 5.41 and 5.42.
 * @api
 */
class GRIB2 extends DataTileSource {
  /**
   * @param {Options} options The options.
   */
  constructor(options) {
    super({
      state: 'loading',
      tileGrid: /** @type {?} */ (null),
      projection: options.projection || null,
      attributions: options.attributions,
      interpolate: options.interpolate,
      transition: options.transition,
      wrapX: options.wrapX,
      bandCount: 2,
      hasAlpha: true,
    });

    this.nodataBandIndex = 2;

    /**
     * @type {string}
     * @private
     */
    this.url_ = options.url;

    /**
     * @type {Object<string, string>|null}
     * @private
     */
    this.headers_ = options.headers || null;

    /**
     * @type {FieldSelector}
     * @private
     */
    this.message_ = options.message ?? 0;

    /**
     * @type {Array<string>}
     * @private
     */
    this.indexUrls_ = [];
    if (typeof options.indexUrl === 'string') {
      this.indexUrls_ = [options.indexUrl];
    } else if (Array.isArray(options.indexUrl)) {
      this.indexUrls_ = options.indexUrl;
    } else if (options.indexUrl !== false) {
      this.indexUrls_ = getSidecarIndexUrls(options.url);
    }

    /**
     * @type {boolean}
     * @private
     */
    this.guessedIndexUrl_ =
      options.guessedIndexUrl ?? options.indexUrl === undefined;

    /**
     * @type {number}
     * @private
     */
    this.maxScanMessages_ = options.maxScanMessages ?? 100;

    /**
     * @type {number}
     * @private
     */
    this.maxMessageBytes_ = options.maxMessageBytes ?? 20 * 1024 * 1024;

    /**
     * @type {number}
     * @private
     */
    this.maxGridPoints_ = options.maxGridPoints ?? 8 * 1024 * 1024;

    /**
     * @type {Options}
     * @private
     */
    this.decoderOptions_ = options;

    /**
     * @type {AbortController}
     * @private
     */
    this.abortController_ = new AbortController();

    /**
     * @type {Error|null}
     * @private
     */
    this.error_ = null;

    /**
     * @type {FieldInfo|null}
     * @private
     */
    this.field_ = null;

    /**
     * @type {import('./grib2/decoder.js').DecodedGrid|null}
     * @private
     */
    this.grid_ = null;

    /**
     * @type {import('./grib2/grid.js').Georeference|null}
     * @private
     */
    this.georeference_ = null;

    this.setLoader(this.loadTile_.bind(this));

    this.configure_()
      .then(() => this.setState('ready'))
      .catch((error) => {
        this.error_ = error;
        this.setState('error');
      });
  }

  /**
   * @param {AbortSignal} [signal] Aborts the requests, defaults to the signal of the source.
   * @return {import('./grib2/index.js').RangeReader} Reads byte ranges of the file.
   * @private
   */
  createReader_(signal = this.abortController_.signal) {
    return createRangeReader(this.url_, {
      headers: this.headers_ || undefined,
      signal,
      // The headers are read in windows of up to MAX_WINDOW bytes, the message size is checked separately
      maxBytes: Math.max(this.maxMessageBytes_, MAX_WINDOW),
    });
  }

  /**
   * @return {import('./grib2/index.js').Grib2Index} The index of the file.
   * @private
   */
  getIndex_() {
    return getIndex(this.url_, {
      indexUrls: this.indexUrls_,
      maxScanMessages: this.maxScanMessages_,
      headers: this.headers_,
    });
  }

  /**
   * Returns the fields of the file that are known without reading the data:
   * from the sidecar index file or, without, from the headers of up to
   * `maxScanMessages` messages.
   * @return {Promise<Array<FieldInfo>>} The fields.
   * @api
   */
  async listFields() {
    const index = this.getIndex_();
    const signal = this.abortController_.signal;
    const fields = await index.getSidecarFields(this.headers_, signal);
    if (fields) {
      return fields;
    }
    try {
      return await index.scan(this.createReader_());
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      return index.scanned;
    }
  }

  /**
   * @return {Promise<FieldInfo>} The selected field.
   * @private
   */
  async findField_() {
    const selector = this.message_;
    /** @type {function(FieldInfo): boolean} */
    let predicate;
    let needsHeaders = false;
    // Filters by the properties of an index file can't match the message headers
    let onlyHeaders = true;
    if (typeof selector === 'function') {
      predicate = /** @type {function(FieldInfo): boolean} */ (selector);
      // Functions may depend on the properties of the index file
      onlyHeaders = false;
    } else if (typeof selector === 'number') {
      predicate = (field) => field.index === selector;
    } else {
      predicate = (field) => matchesFilter(field, selector);
      const keys = Object.keys(selector);
      needsHeaders = keys.some((key) => HEADER_KEYS.includes(key));
      onlyHeaders = keys.every((key) => HEADER_KEYS.includes(key));
    }
    const index = this.getIndex_();
    const signal = this.abortController_.signal;
    if (this.indexUrls_.length > 0) {
      const sidecar = index.getSidecarFields(this.headers_, signal);
      let fields;
      if (this.guessedIndexUrl_ && onlyHeaders) {
        const scanController = new AbortController();
        const scanning = this.scanFor_(
          index,
          predicate,
          AbortSignal.any([signal, scanController.signal]),
        );
        scanning.catch(() => {});
        const first = await Promise.race([
          sidecar.then(() => null),
          scanning.then(
            (field) => field,
            () => null,
          ),
        ]);
        if (first) {
          return first;
        }
        fields = await sidecar;
        if (!fields) {
          return scanning;
        }
        scanController.abort();
      } else {
        fields = await sidecar;
      }
      const field = fields?.find(predicate);
      if (field) {
        return field;
      }
      // Functions may need the properties of both the index file and the headers
      if (fields && (needsHeaders || typeof selector === 'function')) {
        const found = await index.searchHeaders(
          this.createReader_(),
          fields,
          predicate,
          signal,
        );
        if (!found) {
          throw new Error('GRIB2: no matching field found');
        }
        return found;
      }
      if (fields) {
        throw new Error('GRIB2: no matching field in the index file');
      }
    }
    return this.scanFor_(index, predicate, signal);
  }

  /**
   * Reads the message headers until a field matches.
   * @param {import('./grib2/index.js').Grib2Index} index The index.
   * @param {function(FieldInfo): boolean} predicate Selects the field.
   * @param {AbortSignal} signal Aborts the requests.
   * @return {Promise<FieldInfo>} The field.
   * @private
   */
  async scanFor_(index, predicate, signal) {
    const fields = await index.scan(this.createReader_(signal), predicate);
    const field = fields.find(predicate);
    if (!field) {
      throw new Error('GRIB2: no matching field found');
    }
    return field;
  }

  /**
   * @private
   */
  async configure_() {
    const read = this.createReader_();
    const field = await this.findField_();
    const index = this.getIndex_();
    const checkLength = (length) => {
      if (length > this.maxMessageBytes_) {
        throw new Error(
          `GRIB2: the message has ${length} bytes, the limit is ${this.maxMessageBytes_} bytes`,
        );
      }
    };
    let message;
    if (field.length === undefined) {
      // The last message of an index file: read up to the end of the file
      const tail = await index.read(read, field.offset);
      const length = parseIndicator(tail).length;
      // The tail may come from the cache, read with another limit
      checkLength(length);
      message = tail.subarray(0, length);
    } else {
      checkLength(field.length);
      message = await index.read(read, field.offset, field.length);
    }
    const bytes = extractField(message, field.field);
    const sections = getFields(bytes)[0];
    const section = (number) =>
      bytes.subarray(
        sections[number].offset,
        sections[number].offset + sections[number].length,
      );
    const grid = parseGridDefinition(section(3));
    const product = parseProductDefinition(section(4));
    const packing = parseDataRepresentation(section(5));
    const {centre, referenceTime} = parseIdentification(section(1));
    this.field_ = Object.assign({}, field, {
      discipline: bytes[6],
      category: product.category,
      parameter: product.parameter,
      productTemplate: product.template,
      gridTemplate: grid.template,
      packingTemplate: packing.template,
      surfaceType: product.surfaceType,
      surfaceValue: product.surfaceValue,
      surface2Type: product.surface2Type,
      surface2Value: product.surface2Value,
      forecastTime: product.forecastTime,
      forecastTimeUnit: product.forecastTimeUnit,
      referenceTime,
      centre,
      points: grid.points,
    });
    if (grid.points > this.maxGridPoints_) {
      throw new Error(
        `GRIB2: the grid has ${grid.points} points, the limit is ${this.maxGridPoints_} points`,
      );
    }
    const options = this.decoderOptions_;
    if (packing.template === 40 && !options.decoder) {
      throw new Error(
        'GRIB2: JPEG 2000 packing (5.40) is not supported by the default decoder',
      );
    }
    const georeference = getGeoreference(grid);
    const layout = {
      nx: grid.nx,
      ny: grid.ny,
      scanMode: grid.scanMode,
      shift: georeference.shift,
    };
    if (options.decoder) {
      this.grid_ = decodeGrid(options.decoder, bytes, layout);
    } else {
      this.grid_ = await decodeWithDefaultDecoder(bytes, layout, {
        worker: options.worker,
        wasmUrl: options.wasmUrl,
        signal: this.abortController_.signal,
      });
    }
    this.georeference_ = georeference;

    if (!this.projection) {
      this.projection =
        georeference.projection === 'EPSG:4326'
          ? getProjection('EPSG:4326')
          : fromProjectionDefinition(georeference.projection);
    }
    const extent = georeference.extent;
    const resolution = Math.min(
      (extent[2] - extent[0]) / georeference.width,
      (extent[3] - extent[1]) / georeference.height,
    );
    const resolutions = [resolution];
    const largest = Math.max(georeference.width, georeference.height);
    while (largest * (resolution / resolutions[0]) > TILE_SIZE) {
      resolutions.unshift(resolutions[0] * 2);
    }
    this.tileGrid = new TileGrid({
      extent,
      origin: [extent[0], extent[3]],
      resolutions,
      tileSize: TILE_SIZE,
    });
  }

  /**
   * @param {number} z The z tile index.
   * @param {number} x The x tile index.
   * @param {number} y The y tile index.
   * @return {Float32Array} The tile data.
   * @private
   */
  loadTile_(z, x, y) {
    const tile = new Float32Array(TILE_SIZE * TILE_SIZE * 2);
    if (!this.grid_) {
      return tile;
    }
    const {data} = this.grid_;
    const {extent, width, height} = this.georeference_;
    const dx = (extent[2] - extent[0]) / width;
    const dy = (extent[3] - extent[1]) / height;
    const tileExtent = this.tileGrid.getTileCoordExtent([z, x, y]);
    const resolution = this.tileGrid.getResolution(z);
    const columns = new Int32Array(TILE_SIZE);
    for (let c = 0; c < TILE_SIZE; c++) {
      const col = Math.floor(
        (tileExtent[0] + (c + 0.5) * resolution - extent[0]) / dx,
      );
      columns[c] = col >= 0 && col < width ? col : -1;
    }
    for (let r = 0; r < TILE_SIZE; r++) {
      const row = Math.floor(
        (extent[3] - (tileExtent[3] - (r + 0.5) * resolution)) / dy,
      );
      if (row < 0 || row >= height) {
        continue;
      }
      for (let c = 0; c < TILE_SIZE; c++) {
        const col = columns[c];
        if (col < 0) {
          continue;
        }
        const value = data[row * width + col];
        if (value === value) {
          const i = (r * TILE_SIZE + c) * 2;
          tile[i] = value;
          tile[i + 1] = 1;
        }
      }
    }
    return tile;
  }

  /**
   * Returns the shown field, once the source is ready.
   * @return {FieldInfo|null} The field.
   * @api
   */
  getField() {
    return this.field_;
  }

  /**
   * Returns the range of the values of the shown field, once the source is ready.
   * @return {Array<number>|null} The minimum and maximum value, or `null` if all values are missing.
   * @api
   */
  getRange() {
    if (!this.grid_ || !(this.grid_.min <= this.grid_.max)) {
      return null;
    }
    return [this.grid_.min, this.grid_.max];
  }

  /**
   * Returns the error, if the source is in the `error` state.
   * @return {Error|null} The error.
   * @api
   */
  getError() {
    return this.error_;
  }

  /**
   * @override
   */
  disposeInternal() {
    this.abortController_.abort();
    this.grid_ = null;
    super.disposeInternal();
  }
}

export default GRIB2;
