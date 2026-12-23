/**
 * @module ol/source/JPEG2000
 */
import {getCenter} from 'ol/extent.js';
import {clamp} from 'ol/math.js';
import {
  get as getCachedProjection,
  toUserCoordinate,
  toUserExtent,
} from 'ol/proj.js';
import * as olProj4 from 'ol/proj/proj4.js';
import DataTileSource from 'ol/source/DataTile.js';
import TileGrid from 'ol/tilegrid/TileGrid.js';
import {getReducedTileSize} from '../jpeg2000/codestream.js';
import {
  getGMLJP2Code,
  parseGMLJP2,
  parseGeoJP2,
} from '../jpeg2000/georeference.js';
import {getDecoderPool} from '../jpeg2000/pool.js';
import CodestreamReader from '../jpeg2000/reader.js';

/**
 * @typedef {Object} SourceInfo
 * @property {string} url URL of the JPEG 2000 file (JP2 or raw codestream).
 * The server must support HTTP range requests.
 * @property {function(string, HeadersInit, AbortSignal): Promise<Response>} [loader] Custom loader function.
 * Called with the URL, the request headers (including the `Range` header), and an abort signal.
 * Expected to resolve with a `Response` for the requested range (status 206).
 * Requests made with `fetch` should bypass the HTTP cache (`cache: 'no-store'`), as Chromium
 * otherwise handles only one request per URL at a time.
 * @property {number|Array<number|undefined>} [min] The minimum source data value. Rendered values are
 * scaled from 0 to 1 based on the configured min and max. If not provided, the minimum for the bit depth
 * of the component is used. To disable this behavior, set the `normalize` option to `false` in the
 * constructor. If an array is provided, values correspond to the components in the file (not the
 * `bands` option).
 * @property {number|Array<number|undefined>} [max] The maximum source data value. Rendered values are
 * scaled from 0 to 1 based on the configured min and max. If not provided, the maximum for the bit depth
 * of the component is used. If an array is provided, values correspond to the components in the file
 * (not the `bands` option).
 * @property {number|Array<number|undefined>} [nodata] Values to discard. When provided, an additional
 * alpha band will be added to the data. If an array is provided, values correspond to the components
 * in the file (not the `bands` option).
 * @property {Array<number>} [bands] Component numbers to be read from (where the first component is `1`).
 * If not provided, all components will be read.
 */

/**
 * @typedef {Object} JPEG2000SourceOptions
 * @property {Object<string, string>} [headers] Additional headers to be passed with each request.
 * @property {RequestCredentials} [credentials] How credentials shall be handled, see
 * https://developer.mozilla.org/en-US/docs/Web/API/fetch for reference and possible values.
 */

/**
 * @typedef {Object} Options
 * @property {import("ol/source/Source.js").AttributionLike} [attributions] Attributions.
 * @property {Array<SourceInfo>} sources List of information about JPEG 2000 files.
 * Multiple files can be combined if they have the same size, tiling and georeferencing (e.g. the bands
 * of a Sentinel-2 product at the same resolution). The data tiles contain the bands of the files in
 * the given order, followed by an alpha band if needed.
 * @property {JPEG2000SourceOptions} [sourceOptions] Additional options for the requests.
 * @property {boolean} [normalize=true] By default, the source data is normalized to values between
 * 0 and 1 with scaling factors based on the `min` and `max` properties of each source.
 * If instead you want to work with the raw values in a style expression, set this to `false`.
 * @property {import("ol/proj.js").ProjectionLike} [projection] Source projection. If not provided,
 * the georeferencing of the first file (GeoJP2 or GMLJP2) is used.
 * @property {import("ol/extent.js").Extent} [extent] The extent of the image (outer edges of the pixels)
 * in the source projection. If not provided, the georeferencing of the first file is used (GeoJP2, then
 * GMLJP2). Files without georeferencing are shown in pixel coordinates.
 * GMLJP2 georeferencing in a CRS with northing (or latitude) first can be transposed unless the
 * projection is registered with its axis orientation.
 * @property {boolean} [loadMissingProjection=false] Whether to attempt to load missing projection definitions.
 * Uses the pre-configured projection lookup function, see `ol/proj/proj4`.
 * @property {number} [maxDecodePixels=4194304] The maximum number of pixels of a file tile to decode at once.
 * Finer resolution levels whose tiles exceed the limit are not shown, i.e. the coarser levels are upscaled.
 * Files that consist of a single large tile can usually only be shown at reduced resolution.
 * @property {number} [maxTileBytes=20971520] The maximum number of bytes to read for a file tile.
 * Tiles that exceed the limit fail to load.
 * @property {number} [transition=250] Duration of the opacity transition for rendering.
 * To disable the opacity transition, pass `transition: 0`.
 * @property {boolean} [wrapX=false] Render tiles beyond the tile grid extent.
 * @property {boolean} [interpolate=true] Use interpolated values when resampling. By default,
 * the linear interpolation is used to resample the data. If false, nearest neighbor is used.
 */

/**
 * @typedef {Object} Level
 * @property {number} reduce The number of discarded resolution levels.
 * @property {Array<number>} tileSize The size of the data tiles.
 * @property {Array<number>} blockSize The nominal size of the file tiles at this level.
 */

/**
 * @typedef {Object} DecodedTile
 * @property {Uint8Array|Int8Array|Uint16Array|Int16Array} data The pixel interleaved samples.
 * @property {number} width The width.
 * @property {number} height The height.
 * @property {number} components The number of components.
 */

const MAX_DATA_TILE_SIZE = 512;
const DECODED_CACHE_SIZE = 64 * 1024 * 1024;

/**
 * @param {Array<AbortSignal|undefined>} signals The signals.
 * @return {AbortSignal|undefined} A signal that aborts once any of the signals aborts.
 */
function anySignal(signals) {
  const defined = signals.filter(Boolean);
  if (defined.length < 2 || typeof AbortSignal.any !== 'function') {
    return defined[0];
  }
  return AbortSignal.any(defined);
}

/**
 * @param {string|null} value The Content-Range header.
 * @return {number|null} The file size.
 */
function parseContentRange(value) {
  const match = value ? /\/(\d+)\s*$/.exec(value) : null;
  return match ? Number(match[1]) : null;
}

/**
 * @param {SourceInfo} sourceInfo The source.
 * @param {JPEG2000SourceOptions} [sourceOptions] The request options.
 * @return {import('../jpeg2000/reader.js').ReadRange} The range reader.
 */
function createRangeReader(sourceInfo, sourceOptions = {}) {
  const url = sourceInfo.url;
  const loader =
    sourceInfo.loader ||
    ((url, headers, signal) =>
      fetch(url, {
        headers,
        signal,
        credentials: sourceOptions.credentials,
        // Chromium's HTTP cache handles one request per URL at a time
        cache: 'no-store',
      }));
  return async (start, end, signal) => {
    const headers = Object.assign({}, sourceOptions.headers, {
      Range: `bytes=${start}-${end - 1}`,
    });
    const response = await loader(url, headers, signal);
    if (response.status === 416) {
      return {bytes: new Uint8Array(0), size: null};
    }
    if (!response.ok) {
      throw new Error(`Unexpected response from ${url}: ${response.status}`);
    }
    if (response.status !== 206) {
      await response.body?.cancel();
      throw new Error(`The server doesn't support range requests for ${url}`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return {
      bytes:
        bytes.length > end - start ? bytes.subarray(0, end - start) : bytes,
      size: parseContentRange(response.headers.get('Content-Range')),
    };
  };
}

/**
 * Chooses the size of the data tiles for a resolution level, so that they
 * don't span multiple file tiles and aren't excessively large.
 * @param {number} nominal The nominal size of the file tiles at the level.
 * @param {boolean} single Whether the file has a single tile in this direction.
 * @return {number} The size of the data tiles.
 */
function getDataTileSize(nominal, single) {
  if (nominal <= MAX_DATA_TILE_SIZE) {
    return nominal;
  }
  if (single) {
    return MAX_DATA_TILE_SIZE;
  }
  for (let split = 2; nominal / split >= 64; ++split) {
    if (nominal % split === 0 && nominal / split <= MAX_DATA_TILE_SIZE) {
      return nominal / split;
    }
  }
  return nominal;
}

/**
 * @param {number|Array<number|undefined>|undefined} value The value or values per component.
 * @param {number} index The component index.
 * @return {number|undefined} The value for the component.
 */
function getComponentValue(value, index) {
  return Array.isArray(value) ? value[index] : value;
}

/**
 * @classdesc
 * A source for JPEG 2000 files (JP2 or raw codestreams), read through HTTP range requests.
 * Tiled files are read tile by tile, at reduced resolutions only the needed
 * data is read if the file allows it (resolution-first progression and PLT markers).
 * The tiles are decoded with OpenJPEG (WebAssembly) in web workers.
 * The resolution levels are taken from the main header: tiles with fewer decomposition levels
 * fail to load at the coarser levels.
 * **Experimental**, the API may change.
 *
 * @api
 */
class JPEG2000Source extends DataTileSource {
  /**
   * @param {Options} options Data tile options.
   */
  constructor(options) {
    super({
      attributions: options.attributions,
      state: 'loading',
      tileGrid: undefined,
      projection: options.projection || null,
      transition: options.transition,
      interpolate: options.interpolate !== false,
      wrapX: options.wrapX,
      hasAlpha: false,
    });

    /**
     * @type {Array<SourceInfo>}
     * @private
     */
    this.sourceInfo_ = options.sources;

    /**
     * @type {boolean}
     * @private
     */
    this.normalize_ = options.normalize !== false;

    /**
     * @type {import("ol/extent.js").Extent|null}
     * @private
     */
    this.extent_ = options.extent || null;

    /**
     * @type {boolean}
     * @private
     */
    this.loadMissingProjection_ = options.loadMissingProjection || false;

    /**
     * @type {number}
     * @private
     */
    this.maxDecodePixels_ = options.maxDecodePixels ?? 4 * 1024 * 1024;

    /**
     * @type {number}
     * @private
     */
    this.maxTileBytes_ = options.maxTileBytes ?? 20 * 1024 * 1024;

    /**
     * @type {Error|null}
     * @private
     */
    this.error_ = null;

    /**
     * @type {AbortController}
     * @private
     */
    this.controller_ = new AbortController();

    /**
     * @type {Array<CodestreamReader>}
     * @private
     */
    this.readers_ = this.sourceInfo_.map(
      (sourceInfo) =>
        new CodestreamReader({
          read: createRangeReader(sourceInfo, options.sourceOptions),
        }),
    );

    /**
     * @type {Array<Level>}
     * @private
     */
    this.levels_ = [];

    /**
     * @type {import('../jpeg2000/codestream.js').Size|null}
     * @private
     */
    this.siz_ = null;

    /**
     * The selected component indices per source.
     * @type {Array<Array<number>>}
     * @private
     */
    this.samples_ = [];

    /**
     * Gain, bias and nodata value per source and sample.
     * @type {Array<Array<{gain: number, bias: number, nodata: (number|undefined)}>>}
     * @private
     */
    this.sampleInfo_ = [];

    /**
     * @type {number}
     * @private
     */
    this.displayPixels_ = Infinity;

    /**
     * @type {Map<string, DecodedTile>}
     * @private
     */
    this.decodedCache_ = new Map();

    /**
     * @type {number}
     * @private
     */
    this.decodedBytes_ = 0;

    /**
     * @type {Map<string, {controller: AbortController, consumers: number, promise: Promise<DecodedTile>}>}
     * @private
     */
    this.pending_ = new Map();

    this.setKey(this.sourceInfo_.map((source) => source.url).join(','));

    // Callers that only use the state don't handle the rejection of the view
    this.getView().catch(() => {});
    this.configure_().catch((error) => {
      this.error_ = error;
      this.viewRejector?.(error);
      this.setState('error');
    });
  }

  /**
   * Returns the number of pixels whose data is read to display the full extent:
   * the pixels of the coarsest resolution level, or of the full resolution if the
   * files don't allow to read the lower resolution levels separately (e.g. without
   * PLT markers). Available once the source is ready. Only the first tile is checked, so files
   * whose other tiles are encoded differently may read more data than reported.
   * @return {number} The number of pixels.
   * @api
   */
  getDisplayPixels() {
    return this.displayPixels_;
  }

  /**
   * @return {Error|null} A source loading error. When the source state is `error`, use this function
   * to get more information about the error.
   * @api
   */
  getError() {
    return this.error_;
  }

  /**
   * @param {string} code The projection code.
   * @return {Promise<import("ol/proj/Projection.js").default|null>} The projection.
   * @private
   */
  async loadProjection_(code) {
    let projection = getCachedProjection(code);
    if (!projection && this.loadMissingProjection_) {
      const proj4 = /** @type {*} */ (olProj4);
      const load = proj4.fromProjectionCode || proj4.fromEPSGCode;
      try {
        projection = load ? await load(code) : null;
      } catch {
        projection = null;
      }
    }
    return projection || null;
  }

  /**
   * @param {import('../jpeg2000/georeference.js').GeoreferenceBoxes} boxes The georeferencing boxes.
   * @return {Promise<import('../jpeg2000/georeference.js').Georeference|null>} The georeferencing.
   * @private
   */
  async getGeoreference_(boxes) {
    if (boxes.geotiff) {
      const georeference = parseGeoJP2(boxes.geotiff);
      if (georeference) {
        return georeference;
      }
    }
    if (boxes.gml) {
      const code = getGMLJP2Code(boxes.gml);
      if (code) {
        await this.loadProjection_(code);
      }
      // URNs follow the axis order of the CRS, which OpenLayers only knows for some
      return parseGMLJP2(boxes.gml, (code) => {
        const projection = getCachedProjection(code);
        return (
          !!projection &&
          (projection.getUnits() === 'degrees' ||
            projection.getAxisOrientation().startsWith('n'))
        );
      });
    }
    return null;
  }

  /**
   * @private
   */
  async configure_() {
    const signal = this.controller_.signal;
    const needsGeoreference = !this.extent_ || !this.getProjection();
    const infos = await Promise.all(
      this.readers_.map((reader, index) =>
        reader.open({georeference: index === 0 && needsGeoreference, signal}),
      ),
    );
    const siz = infos[0].header.siz;
    for (const info of infos.slice(1)) {
      const other = info.header.siz;
      if (
        other.width !== siz.width ||
        other.height !== siz.height ||
        other.tileWidth !== siz.tileWidth ||
        other.tileHeight !== siz.tileHeight
      ) {
        throw new Error('All files must have the same size and tiling');
      }
    }
    if (siz.x0 !== 0 || siz.y0 !== 0 || siz.tileX0 !== 0 || siz.tileY0 !== 0) {
      throw new Error('Image and tile offsets are not supported');
    }
    this.siz_ = siz;

    let levels = Infinity;
    for (const info of infos) {
      levels = Math.min(levels, info.header.cod.levels);
      for (const key in info.header.cocs) {
        levels = Math.min(levels, info.header.cocs[key].levels);
      }
    }

    let bandCount = 0;
    let hasNodata = false;
    this.samples_ = this.sourceInfo_.map((source, sourceIndex) => {
      const components = infos[sourceIndex].header.siz.components;
      const samples = source.bands
        ? source.bands.map((band) => band - 1)
        : components.map((_, index) => index);
      this.sampleInfo_[sourceIndex] = samples.map((index) => {
        const component = components[index];
        if (!component) {
          throw new Error(`Band ${index + 1} doesn't exist in ${source.url}`);
        }
        if (component.dx !== 1 || component.dy !== 1) {
          throw new Error('Subsampled components are not supported');
        }
        if (component.precision > 16) {
          throw new Error('Bit depths above 16 bits are not supported');
        }
        const p = component.precision;
        const min =
          getComponentValue(source.min, index) ??
          (component.signed ? -(2 ** (p - 1)) : 0);
        const max =
          getComponentValue(source.max, index) ??
          (component.signed ? 2 ** (p - 1) - 1 : 2 ** p - 1);
        const nodata = getComponentValue(source.nodata, index);
        if (nodata !== undefined && nodata !== null) {
          hasNodata = true;
        }
        const gain = 255 / (max - min);
        return {gain, bias: -min * gain, nodata: nodata ?? undefined};
      });
      bandCount += samples.length;
      return samples;
    });

    let extent = this.extent_;
    let projection = this.getProjection();
    if (needsGeoreference) {
      let georeference = null;
      try {
        georeference = await this.getGeoreference_(infos[0].georeference);
      } catch (error) {
        // Only the projection is needed if the extent is given
        if (!extent) {
          throw error;
        }
      }
      if (!extent) {
        if (georeference) {
          const [x, y] = georeference.origin;
          const [rx, ry] = georeference.resolution;
          if (!(rx > 0 && ry < 0)) {
            throw new Error('Only north-up images are supported');
          }
          extent = [x, y + ry * siz.height, x + rx * siz.width, y];
        } else {
          extent = [0, 0, siz.width, siz.height];
        }
      }
      if (!projection && georeference?.code) {
        projection = await this.loadProjection_(georeference.code);
      }
    }
    if (projection && projection !== this.getProjection()) {
      this.projection = projection;
    }

    const resolutionX = (extent[2] - extent[0]) / siz.width;
    const resolutionY = (extent[3] - extent[1]) / siz.height;
    const aspectRatio = resolutionX / resolutionY;
    const singleX = siz.tilesX === 1;
    const singleY = siz.tilesY === 1;
    let maxReduce = levels;
    while (
      maxReduce > 0 &&
      ((!singleX && siz.tileWidth % 2 ** maxReduce !== 0) ||
        (!singleY && siz.tileHeight % 2 ** maxReduce !== 0))
    ) {
      maxReduce--;
    }

    const usable = [];
    for (let reduce = maxReduce; reduce >= 0; --reduce) {
      const f = 2 ** reduce;
      const blockSize = [
        singleX ? Math.ceil(siz.width / f) : siz.tileWidth / f,
        singleY ? Math.ceil(siz.height / f) : siz.tileHeight / f,
      ];
      if (blockSize[0] * blockSize[1] > this.maxDecodePixels_) {
        break;
      }
      if (singleX && singleY) {
        const bytes = await Promise.all(
          this.readers_.map((reader) =>
            reader.getRequiredBytes(0, reduce, signal),
          ),
        );
        if (bytes.some((b) => b > this.maxTileBytes_)) {
          break;
        }
      }
      usable.push({
        reduce,
        blockSize,
        tileSize: [
          getDataTileSize(blockSize[0], singleX),
          getDataTileSize(blockSize[1], singleY),
        ],
      });
    }
    if (usable.length === 0) {
      throw new Error(
        `The file tiles are too large to be decoded within the limits (maxDecodePixels: ${this.maxDecodePixels_}, maxTileBytes: ${this.maxTileBytes_})`,
      );
    }
    this.levels_ = usable;

    // Without reduced resolutions (e.g. without PLT markers), the whole tiles are read at any level
    const coarsest = usable[0].reduce;
    const firstTiles = await Promise.all(
      this.readers_.map((reader) => reader.getTileParts(0, signal)),
    );
    const reducible = this.readers_.every((reader, index) => {
      const parts = firstTiles[index];
      const sum = (lengths) => lengths.reduce((a, b) => a + b, 0);
      return (
        sum(reader.getRequiredLengths(0, parts, coarsest)) <
        sum(parts.map((part) => part.length))
      );
    });
    this.displayPixels_ =
      reducible || coarsest === 0
        ? Math.ceil(siz.width / 2 ** coarsest) *
          Math.ceil(siz.height / 2 ** coarsest)
        : siz.width * siz.height;

    const padded = usable.some((level) => {
      const f = 2 ** level.reduce;
      return (
        Math.ceil(siz.width / f) % level.tileSize[0] !== 0 ||
        Math.ceil(siz.height / f) % level.tileSize[1] !== 0
      );
    });
    this.hasAlpha = hasNodata || padded;
    this.bandCount = bandCount + (this.hasAlpha ? 1 : 0);
    this.nodataBandIndex = this.hasAlpha ? this.bandCount : undefined;

    const resolutions = usable.map((level) => resolutionX * 2 ** level.reduce);
    this.tileGrid = new TileGrid({
      extent,
      origin: [extent[0], extent[3]],
      resolutions,
      tileSizes: usable.map((level) => [
        level.tileSize[0],
        level.tileSize[1] / aspectRatio,
      ]),
    });
    this.setTileSizes(usable.map((level) => level.tileSize));
    this.setLoader(this.loadTile_.bind(this));
    this.setState('ready');

    let viewResolutions = resolutions;
    if (resolutions.length === 1) {
      viewResolutions = [
        resolutions[0] * 2,
        resolutions[0],
        resolutions[0] / 2,
      ];
    }
    const viewProjection = /** @type {import("ol/proj.js").ProjectionLike} */ (
      this.getProjection()
    );
    this.viewResolver?.({
      showFullExtent: true,
      projection: viewProjection,
      resolutions: viewResolutions,
      center: toUserCoordinate(getCenter(extent), viewProjection),
      extent: toUserExtent(extent, viewProjection),
      zoom: 0,
    });
  }

  /**
   * @param {number} sourceIndex The source index.
   * @param {number} tile The file tile index.
   * @param {number} reduce The number of discarded resolution levels.
   * @param {AbortSignal} signal The abort signal.
   * @return {Promise<DecodedTile>} The decoded tile.
   * @private
   */
  async decodeTile_(sourceIndex, tile, reduce, signal) {
    const codestream = await this.readers_[sourceIndex].readTile(tile, reduce, {
      signal,
      maxBytes: this.maxTileBytes_,
    });
    const result = await getDecoderPool().decode(codestream, reduce, signal);
    const [width, height] = getReducedTileSize(this.siz_, tile, reduce);
    const wide = result.bitsPerSample > 8;
    let data;
    if (wide) {
      data = result.signed
        ? new Int16Array(result.data)
        : new Uint16Array(result.data);
    } else {
      data = result.signed
        ? new Int8Array(result.data)
        : new Uint8Array(result.data);
    }
    if (data.length !== width * height * result.components) {
      throw new Error(`Unexpected size of the decoded tile ${tile}`);
    }
    return {data, width, height, components: result.components};
  }

  /**
   * @param {string} key The cache key.
   * @param {DecodedTile} decoded The decoded tile.
   * @private
   */
  cacheDecoded_(key, decoded) {
    const size = decoded.data.byteLength;
    if (size > DECODED_CACHE_SIZE) {
      return;
    }
    this.decodedCache_.set(key, decoded);
    this.decodedBytes_ += size;
    for (const [oldKey, value] of this.decodedCache_) {
      if (this.decodedBytes_ <= DECODED_CACHE_SIZE) {
        break;
      }
      this.decodedCache_.delete(oldKey);
      this.decodedBytes_ -= value.data.byteLength;
    }
  }

  /**
   * Returns a decoded file tile. Data tiles that share a file tile share its
   * request and decode, which is aborted once all of them are aborted.
   * @param {number} sourceIndex The source index.
   * @param {number} tile The file tile index.
   * @param {number} reduce The number of discarded resolution levels.
   * @param {AbortSignal} [signal] The abort signal.
   * @return {Promise<DecodedTile>} The decoded tile.
   * @private
   */
  getDecodedTile_(sourceIndex, tile, reduce, signal) {
    const key = `${sourceIndex}/${reduce}/${tile}`;
    const cached = this.decodedCache_.get(key);
    if (cached) {
      this.decodedCache_.delete(key);
      this.decodedCache_.set(key, cached);
      return Promise.resolve(cached);
    }
    let entry = this.pending_.get(key);
    if (!entry) {
      const controller = new AbortController();
      const promise = this.decodeTile_(
        sourceIndex,
        tile,
        reduce,
        anySignal([controller.signal, this.controller_.signal]),
      ).then(
        (decoded) => {
          if (this.pending_.get(key) === entry) {
            this.pending_.delete(key);
            this.cacheDecoded_(key, decoded);
          }
          return decoded;
        },
        (error) => {
          if (this.pending_.get(key) === entry) {
            this.pending_.delete(key);
          }
          throw error;
        },
      );
      promise.catch(() => {});
      entry = {controller, consumers: 0, promise};
      this.pending_.set(key, entry);
    }
    const shared = entry;
    shared.consumers++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        shared.consumers--;
        if (shared.consumers === 0) {
          shared.controller.abort();
          if (this.pending_.get(key) === shared) {
            this.pending_.delete(key);
          }
        }
        reject(signal.reason);
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, {once: true});
      }
      shared.promise.then(
        (decoded) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(decoded);
        },
        (error) => {
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  /**
   * @param {number} z The z tile index.
   * @param {number} x The x tile index.
   * @param {number} y The y tile index.
   * @param {import('ol/source/DataTile.js').LoaderOptions} options The loader options.
   * @return {Promise<import("ol/DataTile.js").Data>} The tile data.
   * @private
   */
  async loadTile_(z, x, y, options) {
    const level = this.levels_[z];
    const [tileWidth, tileHeight] = level.tileSize;
    const [blockWidth, blockHeight] = level.blockSize;
    const px = x * tileWidth;
    const py = y * tileHeight;
    const column = Math.floor(px / blockWidth);
    const row = Math.floor(py / blockHeight);
    const tile = row * this.siz_.tilesX + column;
    const decoded = await Promise.all(
      this.readers_.map((_, sourceIndex) =>
        this.getDecodedTile_(sourceIndex, tile, level.reduce, options.signal),
      ),
    );
    return this.composeTile_(
      level.tileSize,
      decoded,
      px - column * blockWidth,
      py - row * blockHeight,
    );
  }

  /**
   * @param {Array<number>} tileSize The data tile size.
   * @param {Array<DecodedTile>} decoded The decoded file tile per source.
   * @param {number} offsetX The offset of the data tile in the file tile.
   * @param {number} offsetY The offset of the data tile in the file tile.
   * @return {Uint8Array|Float32Array} The tile data.
   * @private
   */
  composeTile_(tileSize, decoded, offsetX, offsetY) {
    const [width, height] = tileSize;
    const bandCount = this.bandCount;
    const hasAlpha = this.hasAlpha;
    const normalize = this.normalize_;
    const data = normalize
      ? new Uint8Array(width * height * bandCount)
      : new Float32Array(width * height * bandCount);
    const sourceWidth = decoded[0].width;
    const columns = Math.min(width, sourceWidth - offsetX);
    const rows = Math.min(height, decoded[0].height - offsetY);
    const samples = this.samples_;
    const sampleInfo = this.sampleInfo_;
    for (let row = 0; row < rows; ++row) {
      for (let column = 0; column < columns; ++column) {
        const sourcePixel = (offsetY + row) * sourceWidth + offsetX + column;
        let dataIndex = (row * width + column) * bandCount;
        let transparent = hasAlpha;
        for (let s = 0; s < decoded.length; ++s) {
          const tile = decoded[s];
          const base = sourcePixel * tile.components;
          const indices = samples[s];
          const infos = sampleInfo[s];
          for (let i = 0; i < indices.length; ++i) {
            const value = tile.data[base + indices[i]];
            const info = infos[i];
            if (!hasAlpha || value !== info.nodata) {
              transparent = false;
              data[dataIndex] = normalize
                ? clamp(value * info.gain + info.bias, 0, 255)
                : value;
            }
            dataIndex++;
          }
        }
        if (hasAlpha && !transparent) {
          data[dataIndex] = 255;
        }
      }
    }
    return data;
  }

  /**
   * @override
   */
  disposeInternal() {
    this.controller_.abort();
    this.readers_.forEach((reader) => reader.dispose());
    this.decodedCache_.clear();
    this.decodedBytes_ = 0;
    this.pending_.clear();
    super.disposeInternal();
  }
}

/**
 * Get a promise for view properties based on the source. Use the result of this function
 * as the `view` option in a map constructor.
 *
 * @function
 * @return {Promise<import("ol/View.js").ViewOptions>} A promise for view-related properties.
 * @api
 */
JPEG2000Source.prototype.getView;

export default JPEG2000Source;
