/**
 * @module ol/layer/STAC
 */
import {PMTilesRasterSource, PMTilesVectorSource} from 'ol-pmtiles';
import {isEmpty} from 'ol/extent.js';
import GeoJSON from 'ol/format/GeoJSON.js';
import MVT from 'ol/format/MVT.js';
import WMTSCapabilities from 'ol/format/WMTSCapabilities.js';
import LayerGroup from 'ol/layer/Group.js';
import ImageLayer from 'ol/layer/Image.js';
import TileLayer from 'ol/layer/Tile.js';
import VectorLayer from 'ol/layer/Vector.js';
import VectorTileLayer from 'ol/layer/VectorTile.js';
import WebGLTileLayer from 'ol/layer/WebGLTile.js';
import GeoTIFF from 'ol/source/GeoTIFF.js';
import StaticImage from 'ol/source/ImageStatic.js';
import TileJSON from 'ol/source/TileJSON.js';
import WMS from 'ol/source/TileWMS.js';
import VectorSource from 'ol/source/Vector.js';
import VectorTileSource from 'ol/source/VectorTile.js';
import WMTS, {optionsFromCapabilities} from 'ol/source/WMTS.js';
import XYZ from 'ol/source/XYZ.js';
import * as pmtiles from 'pmtiles';
import create, {Asset, Link} from 'stac-js';
import {fixGeoJson, toGeoJSON, unionBoundingBox} from 'stac-js/src/geo.js';
import {toAbsolute} from 'stac-js/src/http.js';
import {
  geojsonMediaType,
  geotiffMediaTypes,
  wozMediaTypes,
  zarrMediaTypes,
} from 'stac-js/src/mediatypes.js';
import {URI, isObject} from 'stac-js/src/utils.js';
import ErrorEvent from '../events/ErrorEvent.js';
import {
  createImageLoadFunction,
  createTileLoadFunction,
  createVectorTileLoadFunction,
} from '../http.js';
import {
  applyStyle,
  findSource,
  getDrawnSources,
  getSourceUrl,
  isSameUrl,
  loadStyle,
  mapboxStyleMediaType,
} from '../mapboxStyle.js';
import {getProjection} from '../proj.js';
import SourceType from '../source/type.js';
import {
  LABEL_EXTENSION,
  MAX_DEFAULT_DISPLAY_PIXELS,
  defaultBoundsStyle,
  defaultCollectionStyle,
  exceedsDisplayLimit,
  getBoundsStyle,
  getDisplayPixels,
  getGeoFiles,
  getGeoTiffSourceInfoFromAsset,
  getGeoTiffStyleFromAsset,
  getGeoZarrSourceOptionsFromAsset,
  getGeoZarrStyleFromAsset,
  getSpecificWebMapUrl,
  getWebMapLinks,
  isClassifiedGeoTiff,
  isScalar,
  olVersionAtLeast,
  toContinuousBBox,
  toOlExtent,
} from '../util.js';
import LayerType from './type.js';
/**
 * @typedef {import("ol/extent.js").Extent} Extent
 */
/**
 * @typedef {import("ol/layer/Layer.js").default} Layer
 */
/**
 * @typedef {import('stac-js').APICollection} APICollection
 */
/**
 * @typedef {import("stac-js").Link} Link
 */
/**
 * @typedef {import('stac-js').STAC} STAC
 */
/**
 * @typedef {import('stac-js').STACObject} STACObject
 */
/**
 * @typedef {import("ol/Map.js").default} Map
 */
/**
 * @typedef {import('ol/style/Style.js').default} Style
 */
/**
 * @typedef {import('../source/type.js').SourceOptions} SourceOptions
 */
/**
 * @typedef {import('./type.js').LayerOptions} LayerOptions
 */
/**
 * @typedef {import('../http.js').GetHeadersFn} GetHeadersFn
 */
/**
 * @typedef {import('../http.js').OnErrorFn} OnErrorFn
 */
/**
 * @typedef {function((import("ol/Image.js").default|import("ol/Tile.js").default), string): void} LoadFunction
 */

/**
 * @typedef {Object} Limits
 * @property {number} [pixels=16777216] The maximum number of pixels the coarsest resolution level
 * of a GeoTIFF or Zarr asset may have to be displayed client-side, as displaying the full extent of an asset
 * loads every tile of that level. Files without (sufficient) overviews can easily exceed this limit.
 * Larger assets are not chosen for the default visualization, and selecting one explicitly through `dataSources`
 * reports an error through the `error` event (or renders through the tile server if `buildTileUrlTemplate`
 * and `useTileLayerAsFallback` are set). Set to `Infinity` to display assets of any size.
 * @property {number} [bytes=20971520] The maximum number of bytes of a document that is downloaded completely
 * for data that this layer chooses itself: GeoJSON assets and the TileJSON manifests and WMTS capabilities of web map
 * links of the default visualization, and style assets that are applied automatically (see `applyStyles`).
 * The size is checked through `file:size` (for GeoJSON), the `Content-Length` of the response and while downloading,
 * the download is aborted once it exceeds the limit. Larger documents are skipped, explicitly requested data sources
 * are not limited.
 */

/**
 * @typedef {Object} Options
 * @property {string} [url] The STAC URL. Any of `url` and `data` must be provided.
 * Can also be used as url for data, if it is absolute and doesn't contain a self link.
 * Don't use this is you pass in a stac-js object as `data`, set the url manually through
 * `setAbsoluteUrl` on the stac-js object before passing it in.
 * @property {STAC|Asset|Object} [data] The STAC metadata. Any of `url` and `data` must be provided.
 * `data` take precedence over `url`.
 * @property {APICollection|Object|Array<STAC|Object>|null} [children=null] For STAC Catalogs and Collections, any child entites
 * to show. Can be STAC ItemCollections (as ItemCollection or GeoJSON FeatureCollection) or a list of STAC entities.
 * @property {Options} [childrenOptions={}] The the given children, apply the given options.
 * By default, the children inherit the following options from this layer: `crossOrigin`, `collectionStyle` (as `boundsStyle`),
 * `displayGeoTiffByDefault`, `displayOverview`, `displayPreview`, `displayFootprint`, `useTileLayerAsFallback`,
 * `buildTileUrlTemplate`, `limits`, `applyStyles`, `styleWebfonts`, `getSourceOptions`, `getLayerOptions`,
 * `getRequestHeaders`, `getRequestUrl` and `httpRequestFn`.
 * @property {Array<string|Asset|Link|Object>|null} [dataSources=null] The assets and web map links to be rendered.
 * This can be an array of Asset objects, Link objects, or strings corresponding to asset keys.
 * Plain objects are converted to Links (if they have a `rel`) or Assets.
 * The data sources are rendered in the given order, i.e. the last one is rendered on top.
 * null shows the default visualization, an empty array shows no data source.
 * @property {Array<string|Asset>|null} [assets=null] Deprecated, use `dataSources` instead.
 * @property {Array<number|string>} [bands] The bands to show. One-based index of the band, or the name of the band.
 * @property {function(SourceType, SourceOptions, (Asset|Link)):(SourceOptions|Promise<SourceOptions>)} [getSourceOptions]
 * Optional function that can be used to configure the underlying sources. The function can do any additional work
 * and return the completed options or a promise for the same. The function will be called with the current source options
 * and the STAC Asset or Link.
 * This can be useful for advanced per-source customization such as signed URLs.
 * To add credentials via query parameters, use the `getRequestUrl` option instead;
 * to send credentials via HTTP headers, use the `getRequestHeaders` option instead.
 * @property {function(LayerType, LayerOptions, (Asset|Link)):(LayerOptions|Promise<LayerOptions>)} [getLayerOptions]
 * Optional function that can be used to configure the individual layers that are created for the assets and links.
 * The function can do any additional (asynchronous) work and return the completed options or a promise for the same.
 * The function will be called with the layer type, the current layer options and the STAC Asset or Link.
 * This can be useful to customize the layers, e.g. to apply a style to a GeoTIFF or GeoZarr layer that is
 * loaded from the STAC metadata.
 * @property {boolean} [displayFootprint=true] Allows to hide the footprints (bounding box/geometry) of the STAC object
 * by default.
 * @property {boolean} [displayGeoTiffByDefault=false] Allow to choose non-cloud-optimized GeoTiffs as default image to show,
 * which might not work well for larger files or larger amounts of files.
 * @property {boolean} [displayPreview=false] Allow to display preview images that a browser can display (e.g. PNG, JPEG),
 * i.e. assets with any of the roles `thumbnail`, `overview`, or a link with relation type `preview`.
 * The previews are usually not covering the full extents and as such may be placed incorrectly on the map.
 * For performance reasons, it is recommended to enable this option if you pass in STAC API Items instead of `displayOverview`.
 * @property {boolean} [displayOverview=true] Allow to display COGs, Zarr, GeoJSON and, if `displayGeoTiffByDefault`
 * is enabled, GeoTiffs, usually an asset with role `overview` or `visual`.
 * Zarr assets other than Web-Optimized Zarr are only displayed if the STAC metadata declares what to render
 * (see the datacube extension) and the store is within `limits.pixels`.
 * GeoJSON assets are only displayed if they are within `limits.bytes`.
 * @property {Limits} [limits] The limits for loading and displaying data, see `Limits`.
 * Only the given limits change, the others (also `undefined` or `null` ones) keep their defaults,
 * or for children the limits of the parent.
 * @property {number} [maxDisplayPixels] Deprecated, use `limits.pixels` instead.
 * @property {string|boolean|Array<Link|string>} [displayWebMapLink=false] Allow to display a layer
 * based on the information provided through the web map links extension.
 * If an array of links or link ids (property `id` in a Link Object) is provided, all corresponding layers will be shown.
 * If set to true or to a specific type of web map link (`pmtiles`, `tilejson`, `wms`, `wmts`, `xyz`),
 * it lets this library choose a web map link for the default visualization (see `STACLayer`).
 * To disable the functionality set this to `false`.
 * @property {boolean} [applyStyles=true] Applies Mapbox/MapLibre GL style assets (`application/vnd.mapbox.style+json`)
 * to the PMTiles and TileJSON web map links and GeoJSON assets that are shown, if a style source references
 * their URL (`url` of `vector` sources, also relative and with `pmtiles://`, or `data` of `geojson` sources).
 * Style assets with the role `default` are tried first. A style that `getLayerOptions` sets is kept.
 * Style assets in `dataSources` replace the style of the data that they reference (the last one wins),
 * also if this option is disabled or `getLayerOptions` sets a style, and show the data if needed.
 * Each style source gets its own layer, and of several sources that reference the same data only the first one is used.
 * The applied and the automatic style asset are available through `layer.get('stacStyle')` and `layer.get('stacDefaultStyle')`.
 * @property {string|false} [styleWebfonts=false] The URL template for the web fonts of style assets, see the `webfonts` option of
 * [ol-mapbox-style](https://github.com/openlayers/ol-mapbox-style#font-handling),
 * e.g. `https://cdn.jsdelivr.net/npm/@fontsource/{font-family}/{fontweight}{-fontstyle}.css`.
 * By default, no web fonts are loaded and only the fonts that the browser provides are used.
 * If set, styles that specify their own font location (`ol:webfonts` metadata) load their fonts from there,
 * which adds stylesheets from servers of their choice to the page.
 * @property {import("ol/layer/WebGLTile.js").Style|null} [style=null] The style for GeoTIFF and GeoZarr layers (WebGLTileLayer style).
 * @property {Array<import("ol/color.js").Color|string>|null} [defaultColormap=null] The colors of the colormap
 * that is used for continuous single-band data when neither the STAC metadata nor the `style` option define
 * a coloring. The colors are evenly distributed over the value range of the data (e.g. from the STAC
 * `statistics`). If not set, the data is stretched to grayscale.
 * @property {Style} [boundsStyle] The style for the overall bounds / footprint.
 * @property {Style} [collectionStyle] The style for individual children in a list of STAC Items or Collections.
 * @property {null|string} [crossOrigin] For thumbnails: The `crossOrigin` attribute for loaded images / tiles.
 * See https://developer.mozilla.org/en-US/docs/Web/HTML/CORS_enabled_image for more detail.
 * @property {function((Asset|Link)):Promise<string|null>|string|null} [buildTileUrlTemplate=null] A function that generates a URL template for a tile server (XYZ),
 * which will be used instead of the client-side GeoTIFF rendering (except if `useTileLayerAsFallback` is `true`).
 * The function provided can return a promise (i.e. be async) or a string.
 * The function can return `null` to not pass the given asset or link to the tile server,
 * e.g. to filter by media type or protocol. In this case client-side rendering is used instead.
 * @property {boolean} [useTileLayerAsFallback=false] Uses the given URL template only when the client-side GeoTIFF rendering fails.
 * @property {number} [opacity=1] Opacity (0, 1).
 * @property {boolean} [visible=true] Visibility.
 * @property {Extent} [extent] The bounding extent for layer rendering.  The layer will not be
 * rendered outside of this extent.
 * @property {number} [zIndex] The z-index for layer rendering.  At rendering time, the layers
 * will be ordered, first by Z-index and then by position. When `undefined`, a `zIndex` of 0 is assumed
 * for layers that are added to the map's `layers` collection, or `Infinity` when the layer's `setMap()`
 * method was used.
 * @property {number} [minResolution] The minimum resolution (inclusive) at which this layer will be
 * visible.
 * @property {number} [maxResolution] The maximum resolution (exclusive) below which this layer will
 * be visible.
 * @property {number} [minZoom] The minimum view zoom level (exclusive) above which this layer will be
 * visible.
 * @property {number} [maxZoom] The maximum view zoom level (inclusive) at which this layer will
 * be visible.
 * @property {Object<string, *>} [properties] Arbitrary observable properties. Can be accessed with `#get()` and `#set()`. `stac` and `bounds` are reserved and may be overridden.
 * @property {boolean} [disableMigration=false] Disable the migration of the STAC object to the latest version.
 * Only enable this if you are sure that the STAC object is already in the latest version.
 * @property {function(string,string):(*)} [httpRequestFn=null] Sets a custom function to request STAC documents with:
 * the STAC entity if it is loaded from `url` and the source Items of the label extension.
 * Data and web map services (e.g. GeoJSON and style assets, TileJSON manifests, WMTS capabilities) are requested
 * with the Fetch API, `getRequestHeaders` and `getRequestUrl` instead.
 * The first parameter is the URL to request and the output is a promise that resolves with the response body.
 * The second parameter is the return type, either `json` (default) or `text`.
 * The STAC Asset or Link the request is made for is passed as third parameter, if available.
 * @property {Object<string, string>|function((Asset|Link|STACObject|null), string):(Object<string, string>|null)} [getRequestHeaders=null]
 * The HTTP headers (e.g. for authentication) to send with the requests made by this layer,
 * either as a plain object or as a function that returns the headers (or `null` for none) and
 * is called with the STAC Asset or Link that is shown (if available) and the URL that is requested.
 * Use a function to restrict the headers to specific hosts, as tile server URLs and asset URLs
 * may point to hosts that should not receive the credentials.
 * The headers are attached to requests made by the default `httpRequestFn`, to the requests for GeoJSON
 * and style assets, TileJSON manifests and WMTS capabilities, to GeoTIFF, GeoZarr and PMTiles requests,
 * and via image/tile load functions (through the Fetch API and object URLs) to preview images and
 * XYZ, TileJSON, WMS and WMTS tiles.
 * @property {function((Asset|Link|STACObject|null), string, boolean):(string|null)} [getRequestUrl=null]
 * Rewrites a URL before a request is made or a source is created, e.g. to append query
 * parameters for authentication (signed URLs, API keys). The function is called with the
 * STAC Asset or Link that is shown (if available) and the URL. It returns the new URL or
 * `null` to keep the URL unchanged.
 * The rewrite is applied to the initial source URL before `getSourceOptions` is called.
 * Tile URL templates (XYZ web map links, TileJSON manifests, WMTS links and capabilities,
 * `buildTileUrlTemplate`) are not rewritten, instead each tile URL is rewritten once the
 * placeholders are filled.
 * The third argument `isTemplate` is deprecated and always `false`.
 */

/**
 * Copies the given limits that are set (not `undefined` or `null`).
 * @template {Limits} T
 * @param {T} target The limits to change.
 * @param {Limits} [limits] The limits to copy.
 * @return {T} The target.
 */
function assignLimits(target, limits) {
  for (const [key, value] of Object.entries(limits || {})) {
    if (value !== undefined && value !== null) {
      target[key] = value;
    }
  }
  return target;
}

/**
 * Checks whether the given TileJSON manifest describes vector tiles,
 * which TileJSON 3.0.0 requires to list their `vector_layers`.
 * @param {*} tileJSON The TileJSON manifest.
 * @return {boolean} `true` for vector tiles, `false` otherwise.
 */
function isVectorTileJSON(tileJSON) {
  return (
    isObject(tileJSON) &&
    Array.isArray(tileJSON.tiles) &&
    Array.isArray(tileJSON.vector_layers)
  );
}

/**
 * @classdesc
 * Renders STAC entities such as STAC Items, Collections, Catalogs or lists of them as returned by APIs.
 * Catalogs have no spatial extent, so only their web map links and children can be shown.
 *
 * Without `dataSources`, a default visualization is chosen. The first of the following that can be shown is used:
 * 1. PMTiles web map links (if `displayWebMapLink` allows them)
 * 2. COG and Web-Optimized Zarr assets (if `displayOverview` is enabled), ranked together (see `getDefaultGeoFile`)
 * 3. Other web map links: TileJSON, XYZ, WMTS, WMS
 * 4. Other data (if `displayOverview` is enabled): GeoJSON within `limits.bytes`, Zarr that declares what to render
 *    and, if `displayGeoTiffByDefault` is enabled, GeoTiffs, ranked together
 * 5. A preview image (if `displayPreview` is enabled)
 *
 * If the chosen data is a raster (GeoTIFF, Zarr), the best vector data (GeoJSON) is shown on top of it, and the other
 * way round. Web map links are shown alone. Vector labels of the label extension are shown instead of all of this.
 * The layers created by this LayerGroup all have a 'stac' value that can be retrieved using `layer.get('stac')`.
 * Layers that are drawn with a style asset also have a 'stacStyle' value with the style asset,
 * and a 'stacDefaultStyle' value with the style asset that is applied if no style is requested
 * (see the `applyStyles` option).
 *
 * @extends LayerGroup
 * @fires sourceready
 * @fires layersready
 * @fires ErorEvent#event:error
 * @api
 */
class STACLayer extends LayerGroup {
  /**
   * @param {Options} options Layer options.
   * @api
   */
  constructor(options) {
    const superOptions = {};
    [
      'opacity',
      'visible',
      'zIndex',
      'minResolution',
      'maxResolution',
      'minZoom',
      'maxZoom',
      'properties',
    ].forEach((key) => (superOptions[key] = options[key]));

    super(superOptions);

    /**
     * @type {function(SourceType, SourceOptions, (Asset|Link)):(SourceOptions|Promise<SourceOptions>)}
     * @private
     */
    this.getSourceOptions_ = options.getSourceOptions;

    /**
     * @type {function(LayerType, LayerOptions, (Asset|Link)):(LayerOptions|Promise<LayerOptions>)}
     * @private
     */
    this.getLayerOptions_ = options.getLayerOptions;

    /**
     * @type {Object<string, string>|function((Asset|Link|STACObject|null), string):(Object<string, string>|null)|null}
     * @private
     */
    this.getRequestHeaders_ = options.getRequestHeaders || null;

    /**
     * @type {function((Asset|Link|STACObject|null), string, boolean):(string|null)|null}
     * @private
     */
    this.getRequestUrl_ = options.getRequestUrl || null;

    /**
     * @type {Array<STAC>|null}
     * @private
     */
    this.children_ = null;

    /**
     * @type {Options}
     * @private
     */
    this.childrenOptions_ = options.childrenOptions || {};

    /**
     * @type {Array<Asset|Link>|null}
     * @private
     */
    this.dataSources_ = null;

    /**
     * @type {WeakMap<Object, Asset|Link>}
     * @private
     */
    this.convertedDataSources_ = new WeakMap();

    /**
     * @type {Promise}
     * @private
     */
    this.pendingUpdate_ = Promise.resolve();

    /**
     * @type {Array<number|string>}
     * @private
     */
    this.bands_ = [];

    /**
     * @type {string|null}
     * @private
     */
    this.crossOrigin_ = options.crossOrigin || null;

    /**
     * @type {boolean}
     * @private
     */
    this.displayFootprint_ = options.displayFootprint === false ? false : true;

    /**
     * @type {boolean}
     * @private
     */
    this.displayGeoTiffByDefault_ = Boolean(options.displayGeoTiffByDefault);

    /**
     * @type {boolean}
     * @private
     */
    this.displayPreview_ = Boolean(options.displayPreview);

    /**
     * @type {boolean}
     * @private
     */
    this.displayOverview_ = options.displayOverview === false ? false : true;

    /**
     * @type {string|boolean|Array<Link|string>}
     */
    this.displayWebMapLink_ = options.displayWebMapLink || false;

    /**
     * @type {Required<Limits>}
     * @private
     */
    this.limits_ = assignLimits(
      {
        pixels: options.maxDisplayPixels ?? MAX_DEFAULT_DISPLAY_PIXELS,
        bytes: 20 * 1024 * 1024,
      },
      options.limits,
    );

    /**
     * @type {function((Asset|Link)):Promise<string|null>|string|null}
     * @private
     */
    this.buildTileUrlTemplate_ = options.buildTileUrlTemplate || null;

    /**
     * @type {boolean}
     * @private
     */
    this.useTileLayerAsFallback_ = options.useTileLayerAsFallback || false;

    /**
     * @type {boolean}
     * @private
     */
    this.applyStyles_ = options.applyStyles === false ? false : true;

    /**
     * @type {string|false}
     * @private
     */
    this.styleWebfonts_ = options.styleWebfonts || false;

    /**
     * Aborts pending requests once the layer is disposed.
     * @type {AbortController}
     * @private
     */
    this.abortController_ = new AbortController();

    /**
     * @type {globalThis.Map<string, Promise<Object>>}
     * @private
     */
    this.styles_ = new Map();

    /**
     * The layers whose style asset is requested through the data sources.
     * @type {WeakSet<import("ol/layer/Base.js").default>}
     * @private
     */
    this.selectedStyleLayers_ = new WeakSet();

    /**
     * @type {import("ol/layer/WebGLTile.js").Style|null}
     * @private
     */
    this.style_ = options.style || null;

    /**
     * @type {Array<import("ol/color.js").Color|string>|null}
     * @private
     */
    this.defaultColormap_ = options.defaultColormap || null;

    /**
     * @type {Style}
     * @private
     */
    this.boundsStyle_ = options.boundsStyle || defaultBoundsStyle;

    /**
     * @type {Style}
     * @private
     */
    this.collectionStyle_ = options.collectionStyle || defaultCollectionStyle;

    /**
     * @type {VectorLayer|null}
     * @private
     */
    this.boundsLayer_ = null;

    /**
     * The bounding boxes (WGS84) that web map link layers declare.
     * @type {WeakMap<import("ol/layer/Base.js").default, Array<number>>}
     * @private
     */
    this.layerBounds_ = new WeakMap();

    /**
     * @type {boolean}
     * @private
     */
    this.disableMigration_ = options.disableMigration || false;

    /**
     * @type {Map|null}
     * @private
     */
    this.map_ = null;

    /**
     * @type {Array<string|ErrorEvent>}
     * @private
     */
    this.eventQueue_ = [];

    /**
     * Resolves once the initial layers are added.
     * @type {Promise}
     * @private
     */
    this.initialLayers_ = Promise.resolve();

    /**
     * @type {function(string,string):(*)|null}
     * @private
     */
    this.httpRequestFn_ = options.httpRequestFn || null;
    if (this.httpRequestFn_) {
      this.fetch_ = this.httpRequestFn_;
    }

    if (options.data) {
      try {
        this.configure_(
          options.data,
          options.url,
          options.children,
          options.dataSources !== undefined
            ? options.dataSources
            : options.assets,
          options.bands,
        );
      } catch (error) {
        this.handleError_(error);
      }
      return;
    }

    if (!options.url) {
      throw new Error('Either url or data must be provided');
    }

    this.fetch_(this.getRequestUrlFor_(options.url))
      .then((data) =>
        this.configure_(
          data,
          options.url,
          options.children,
          options.dataSources !== undefined
            ? options.dataSources
            : options.assets,
          options.bands,
        ),
      )
      .catch((error) => this.handleError_(error));
  }

  /**
   * Gets the attribution for the given reference, see the attribution extension.
   * Assets inherit the attribution from their STAC entity, Links fall back to the STAC entity.
   *
   * @param {Asset|Link|STACObject} ref The STAC Asset, Link or entity that is shown.
   * @return {string|undefined} The attribution, if available.
   * @private
   */
  getAttributionFor_(ref) {
    const candidates = [ref, ref?.getContext?.() || this.getData()];
    for (const candidate of candidates) {
      const attribution = candidate?.getMetadata?.('attribution');
      if (typeof attribution === 'string' && attribution.length > 0) {
        return attribution;
      }
    }
    return undefined;
  }

  /**
   * Rewrites the given URL based on the `getRequestUrl` option.
   *
   * @param {string} url The URL that is requested.
   * @param {Asset|Link|STACObject|null} [ref] The STAC Asset or Link that is shown, if available.
   * @return {string} The rewritten URL, or the given URL if it is not rewritten.
   */
  getRequestUrlFor_(url, ref = null) {
    if (typeof this.getRequestUrl_ === 'function' && typeof url === 'string') {
      const newUrl = this.getRequestUrl_(ref, url, false);
      if (typeof newUrl === 'string' && newUrl.length > 0) {
        return newUrl;
      }
    }
    return url;
  }

  /**
   * Rewrites each tile URL of the given source based on the `getRequestUrl` option,
   * once the placeholders are filled.
   *
   * @param {import("ol/source/UrlTile.js").default} source The tile source.
   * @param {Asset|Link|STACObject|null} ref The STAC Asset or Link that is shown, if available.
   * @param {string|null} [baseUrl] The URL to resolve relative tile URLs against.
   */
  rewriteTileUrls_(source, ref, baseUrl = null) {
    if (typeof this.getRequestUrl_ !== 'function' && !baseUrl) {
      return;
    }
    // Tile URL functions are deprecated, use ImageTile sources with a url function once OpenLayers >= 10 is required.
    const fillTemplate = source.getTileUrlFunction();
    source.setTileUrlFunction((tileCoord, pixelRatio, projection) => {
      const tileUrl = fillTemplate(tileCoord, pixelRatio, projection);
      if (!tileUrl) {
        return tileUrl;
      }
      return this.getRequestUrlFor_(
        baseUrl ? toAbsolute(tileUrl, baseUrl) : tileUrl,
        ref,
      );
    });
  }

  /**
   * Returns the HTTP headers to send for the given URL, based on the
   * `getRequestHeaders` option.
   *
   * @param {string} url The URL that is requested.
   * @param {Asset|Link|STACObject|null} [ref] The STAC Asset or Link that is shown, if available.
   * @return {Object<string, string>|null} The headers, or `null` if there are none.
   */
  getRequestHeadersFor_(url, ref = null) {
    let headers = this.getRequestHeaders_;
    if (typeof headers === 'function') {
      headers = headers(ref, url);
    }
    if (isObject(headers) && Object.keys(headers).length > 0) {
      return /** @type {Object<string, string>} */ (headers);
    }
    return null;
  }

  /**
   * Creates a load function for images or tiles that attaches the headers
   * from the `getRequestHeaders` option and reports errors through the
   * layer's error event, or `undefined` if no headers are configured.
   *
   * @param {function(GetHeadersFn, OnErrorFn=):LoadFunction} factory `createImageLoadFunction` or `createTileLoadFunction`.
   * @param {Asset|Link|STACObject|null} ref The STAC Asset or Link that is shown, if available.
   * @return {LoadFunction|undefined} The load function.
   */
  createLoadFunction_(factory, ref) {
    if (!this.getRequestHeaders_) {
      return undefined;
    }
    return factory(
      (url) => this.getRequestHeadersFor_(url, ref),
      (error) => this.handleError_(error),
    );
  }

  /**
   * Requests STAC documents, replaced by `httpRequestFn` if given.
   *
   * @param {string} url The URL to request and the output is a promise that resolves with the response body.
   * @param {string} responseType The return type, either `json` (default) or `text`.
   * @param {Asset|Link|STACObject|null} [ref] The STAC Asset or Link the request is made for, if available.
   * @return {Promise<*>} The (parsed) response body.
   */
  async fetch_(url, responseType = 'json', ref = null) {
    return await this.fetchData_(url, responseType, ref);
  }

  /**
   * Requests data and web map service documents (e.g. GeoJSON, styles, TileJSON, WMTS capabilities)
   * with the Fetch API, `getRequestHeaders` and `getRequestUrl`, also if `httpRequestFn` is given.
   *
   * @param {string} url The URL to request.
   * @param {string} responseType The return type, either `json` (default) or `text`.
   * @param {Asset|Link|STACObject|null} [ref] The STAC Asset or Link the request is made for, if available.
   * @param {{maxBytes?: number, signal?: AbortSignal}} [options] `maxBytes` is the
   * maximum size of the response body, checked through the `Content-Length` and while it is downloaded.
   * `signal` aborts the request.
   * @return {Promise<*>} The (parsed) response body, `null` if it exceeds `maxBytes`.
   */
  async fetchData_(url, responseType = 'json', ref = null, options = {}) {
    const {maxBytes = Infinity, signal} = options;
    const headers = this.getRequestHeadersFor_(url, ref);
    const controller = maxBytes < Infinity ? new AbortController() : null;
    const signals = [signal, controller?.signal].filter(Boolean);
    /** @type {RequestInit} */
    const init = {};
    if (headers) {
      init.headers = headers;
    }
    if (signals.length > 0) {
      init.signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    }
    const response = await fetch(
      url,
      Object.keys(init).length > 0 ? init : undefined,
    );
    if (!response.ok) {
      throw new Error(`Unexpected response from ${url}: ${response.status}`);
    }
    let text;
    if (controller && response.body) {
      if (Number(response.headers.get('Content-Length')) > maxBytes) {
        controller.abort();
        return null;
      }
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const {done, value} = await reader.read();
        if (done) {
          break;
        }
        total += value.byteLength;
        if (total > maxBytes) {
          controller.abort();
          return null;
        }
        chunks.push(value);
      }
      const body = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
      }
      text = new TextDecoder().decode(body);
    } else {
      text = await response.text();
    }
    if (responseType === 'json') {
      return JSON.parse(text);
    }
    if (responseType === 'text') {
      return text;
    }
    return null;
  }

  /**
   * Returns the vector layer that visualizes the bounds / footprint.
   * @return {VectorLayer|null} The vector layer for the bounds
   * @api
   */
  getBoundsLayer() {
    return this.boundsLayer_;
  }

  /**
   * Returns `true` if the layer shows nothing.
   *
   * This method should be called after the layersready event only.
   *
   * @return {boolean} Is the layer empty?
   * @api
   */
  isEmpty() {
    const hasContent = this.getLayers()
      .getArray()
      .some(
        (layer) =>
          layer !== this.boundsLayer_ &&
          (!(layer instanceof STACLayer) || !layer.isEmpty()),
      );
    if (hasContent) {
      return false;
    }
    const bbox = this.getData()?.getBoundingBox();
    if (!bbox || isEmpty(toContinuousBBox(bbox))) {
      return true;
    }
    return !this.boundsLayer_ || !this.displayFootprint_;
  }

  /**
   * @param {Error} error The error.
   * @private
   */
  handleError_(error) {
    const listeners = this.getListeners('error');
    if (!Array.isArray(listeners) || listeners.length === 0) {
      // To avoid swallowing errors when no listener is registered, log them to the console.
      console.error(error); // eslint-disable-line no-console
    }
    /**
     * Error event.
     *
     * @event ErorEvent#event:error
     * @type {Object}
     * @property {Error} error - Provides the original error.
     */
    this.dispatch_(new ErrorEvent(error));
  }

  /**
   * @param {STAC|Asset|Object} data The STAC data.
   * @param {string} url The url to the data.
   * @param {APICollection|Object|Array<STAC>|string|null} children The child STAC entities to show.
   * @param {Array<Asset|Link|string>|null} dataSources The assets and web map links to show.
   * @param {Array<number|string>} bands The bands to show.
   * @private
   */
  configure_(
    data,
    url = null,
    children = null,
    dataSources = null,
    bands = [],
  ) {
    let stac;
    if (data.isAsset || data.isSTAC) {
      stac = data;
    } else {
      stac = create(data, !this.disableMigration_);
      if (url && url.includes('://')) {
        stac.setAbsoluteUrl(url);
      }
    }
    this.set('stac', stac);
    this.bands_ = bands;

    try {
      this.boundsLayer_ = this.addFootprint_();
    } catch (error) {
      // Don't fail the whole layer if the footprint can't be shown,
      // the map can still zoom to the bounding box of the STAC entity
      this.handleError_(error);
    }
    const updateBoundsStyle = () => {
      if (this.boundsLayer_) {
        this.boundsLayer_.setStyle(getBoundsStyle(this.boundsStyle_, this));
      }
    };
    this.getLayers().on('add', updateBoundsStyle);
    this.getLayers().on('remove', updateBoundsStyle);

    const errorHandler = (error) => this.handleError_(error);
    const promises = [];
    if (children) {
      promises.push(
        this.setChildren(children, null, false).catch(errorHandler),
      );
    }
    if (dataSources) {
      promises.push(
        this.setDataSources(dataSources, false).catch(errorHandler),
      );
    }
    this.initialLayers_ = Promise.all(promises).then(() =>
      this.updateLayers().catch((error) => {
        errorHandler(error);
        this.flushIfEmpty_();
      }),
    );

    /**
     * Invoked once the STAC entity is loaded and available.
     *
     * @event sourceready
     */
    this.dispatch_('sourceready');
  }

  /**
   * Dispatch an event.
   * Move it to the queue if the map is not yet set.
   * This is necessary as otherwise some events would be
   * dispatched before someone could listen to them.
   *
   * @param {string|ErrorEvent} event The event.
   * @private
   */
  dispatch_(event) {
    this.eventQueue_.push(event);
    this.flush_();
  }

  /**
   * Flush all events.
   * @param {boolean} [force] Flush even if the map is not set.
   * @private
   */
  flush_(force = false) {
    if (this.map_ || force) {
      for (const event of this.eventQueue_) {
        this.dispatchEvent(event);
      }
      this.eventQueue_ = [];
    }
  }

  /**
   * Set the map and flush all events.
   * The events should only be flushed once the map is set, otherwise some
   * functions such as getExtent() return no meaningul values.
   *
   * @param {Map} map The map
   */
  setMap_(map) {
    if (this.map_ === map) {
      return;
    }
    this.map_ = map;
    this.flush_();
  }

  /**
   * @param {Array<STAC>} collection The list of STAC entities to show.
   * @param {Options} [options] Options for the children.
   * @return {Promise} Resolves when complete.
   * @private
   */
  async addChildren_(collection, options = {}) {
    const promises = collection.map((obj) => {
      const defaultOptions = {
        data: obj,
        crossOrigin: this.crossOrigin_,
        boundsStyle: this.collectionStyle_,
        displayGeoTiffByDefault: this.displayGeoTiffByDefault_,
        displayOverview: this.displayOverview_,
        displayPreview: this.displayPreview_,
        displayFootprint: this.displayFootprint_,
        useTileLayerAsFallback: this.useTileLayerAsFallback_,
        buildTileUrlTemplate: this.buildTileUrlTemplate_,
        applyStyles: this.applyStyles_,
        styleWebfonts: this.styleWebfonts_,
        getSourceOptions: this.getSourceOptions_,
        getLayerOptions: this.getLayerOptions_,
        getRequestHeaders: this.getRequestHeaders_,
        getRequestUrl: this.getRequestUrl_,
        httpRequestFn: this.httpRequestFn_,
      };
      // The deprecated option of the children takes precedence over the inherited limit
      const limits = assignLimits(
        assignLimits(Object.assign({}, this.limits_), {
          pixels: options.maxDisplayPixels,
        }),
        options.limits,
      );
      const subgroup = new STACLayer(
        Object.assign(defaultOptions, options, {limits}),
      );
      // If no data is given, but items are provided, then we don't get a map from the
      // footprint layer so we need to get it from this new STAC Layer so that extent
      // calculations etc. work.
      // @ts-ignore
      subgroup.on('sourceready', () => {
        if (subgroup.map_) {
          this.setMap_(subgroup.map_);
        }
      });
      this.addLayer_(subgroup, null);
      return subgroup;
    });
    return await Promise.all(promises);
  }

  /**
   * @param {Asset|Link} [image] A STAC Link or Asset
   * @return {Promise<ImageLayer|undefined>} Resolves with am ImageLayer or udnefined when complete.
   * @private
   */
  async addPreviewImage_(image) {
    const projection = await getProjection(image, 'EPSG:4326');
    // For alternate assets (e.g. as returned by getThumbnails), the context
    // is the parent asset, so walk up until we reach the STAC entity.
    let context = image.getContext();
    while (context instanceof Asset) {
      context = context.getContext();
    }
    const bboxes = context ? context.getBoundingBoxes() : [];
    if (bboxes.length !== 1) {
      return;
    }
    const bbox = bboxes[0];
    /**
     * wrapX requires OpenLayers > 10.11.0 and is ignored before.
     * @type {import("ol/source/ImageStatic.js").Options & {wrapX: (boolean|undefined)}}
     */
    let options = {
      url: this.getRequestUrlFor_(image.getAbsoluteUrl(), image),
      projection,
      imageExtent: toOlExtent(bbox, projection),
      crossOrigin: this.crossOrigin_,
      attributions: this.getAttributionFor_(image),
      wrapX: true,
    };
    const imageLoadFunction = this.createLoadFunction_(
      createImageLoadFunction,
      image,
    );
    if (imageLoadFunction) {
      options.imageLoadFunction = imageLoadFunction;
    }
    if (this.getSourceOptions_) {
      // @ts-ignore
      options = await this.getSourceOptions_(
        SourceType.ImageStatic,
        options,
        image,
      );
    }
    const layerOptions = await this.updateLayerOptions_(
      LayerType.Image,
      {source: new StaticImage(options)},
      image,
    );
    const layer = new ImageLayer(layerOptions);
    this.addLayer_(layer, image);
    return layer;
  }

  /**
   * Adds a layer for a link that implements the web-map-links extension.
   * Supports: PMTiles, TileJSON, WMS, WMTS, XYZ
   * @see https://github.com/stac-extensions/web-map-links
   * @param {Link} link A web map link
   * @return {Promise<Array<Layer>|undefined>} Resolves with a list of layers or undefined when complete.
   * @api
   */
  async addLayerForLink(link) {
    return await this.addLayerForLink_(link);
  }

  /**
   * @param {Link} link A web map link
   * @param {boolean} [autoDisplay] Whether the link was chosen automatically: skip it
   * if its TileJSON manifest or WMTS capabilities exceed `limits.bytes`.
   * @return {Promise<Array<Layer>|undefined>} Resolves with a list of layers or undefined when complete.
   * @private
   */
  async addLayerForLink_(link, autoDisplay = false) {
    const result = await this.createSourcesForLink_(
      link,
      autoDisplay ? this.limits_.bytes : Infinity,
    );
    if (!result) {
      return;
    }
    const {sources, sourceBounds} = result;
    return await Promise.all(
      sources.map(async (source) => {
        let layer;
        if (source instanceof VectorTileSource) {
          const layerOptions = await this.updateLayerOptions_(
            LayerType.VectorTile,
            {source, declutter: true},
            link,
          );
          layer = new VectorTileLayer(layerOptions);
          await this.applyStyleAssets_(
            layer,
            link,
            'vector',
            layerOptions.style === undefined,
          );
        } else if (source instanceof PMTilesRasterSource) {
          const layerOptions = await this.updateLayerOptions_(
            LayerType.WebGLTile,
            {source},
            link,
          );
          layer = new WebGLTileLayer(layerOptions);
        } else {
          const layerOptions = await this.updateLayerOptions_(
            LayerType.Tile,
            {source},
            link,
          );
          layer = new TileLayer(layerOptions);
        }
        if (sourceBounds.has(source)) {
          this.layerBounds_.set(layer, sourceBounds.get(source));
        }
        this.addLayer_(layer, link);
        return layer;
      }),
    );
  }

  /**
   * Creates the sources for a web map link.
   * @param {Link} link A web map link
   * @param {number} [maxBytes] The maximum size of a TileJSON manifest or WMTS capabilities document.
   * @return {Promise<{sources: Array<import("ol/source/Source.js").default>, sourceBounds: globalThis.Map<import("ol/source/Source.js").default, Array<number>>}|undefined>}
   * The sources and the bounding boxes (WGS84) that they declare, or undefined if the link can't be shown.
   * @private
   */
  async createSourcesForLink_(link, maxBytes = Infinity) {
    // Replace any occurances of {s} if possible, otherwise return
    let url = getSpecificWebMapUrl(link);
    if (!url) {
      return;
    }
    if (link.rel !== 'xyz') {
      url = this.getRequestUrlFor_(url, link);
    }

    const options = {
      attributions: this.getAttributionFor_(link),
      crossOrigin: this.crossOrigin_,
      url,
    };
    const tileLoadFunction = this.createLoadFunction_(
      createTileLoadFunction,
      link,
    );
    if (tileLoadFunction && link.rel !== 'pmtiles') {
      options.tileLoadFunction = tileLoadFunction;
    }

    const updateOptions = async (type, options) => {
      if (this.getSourceOptions_) {
        options = await this.getSourceOptions_(type, options, link);
      }
      return options;
    };

    const sources = [];
    // The bounding boxes (WGS84) that the sources declare
    const sourceBounds = new Map();
    switch (link.rel) {
      case 'pmtiles': {
        // Raster sources don't wrap by default, vector sources do
        const baseOptions = Object.assign({wrapX: true}, options);
        const snapshot = JSON.stringify(baseOptions);
        /** @type {*} */
        let pmOptions = await updateOptions(SourceType.PMTiles, baseOptions);
        // Whether getSourceOptions reacted to SourceType.PMTiles,
        // see the backward compatibility handling below
        const handled = JSON.stringify(pmOptions) !== snapshot;
        const headers = this.getRequestHeadersFor_(pmOptions.url, link);
        const withHeaders = (url) =>
          headers && typeof url === 'string'
            ? new pmtiles.FetchSource(url, new Headers(headers))
            : url;
        let pmtilesHeader;
        try {
          const p = new pmtiles.PMTiles(withHeaders(pmOptions.url));
          pmtilesHeader = await p.getHeader();
        } catch (error) {
          this.handleError_(error);
          return;
        }
        let type;
        switch (pmtilesHeader.tileType) {
          case pmtiles.TileType.Mvt:
            type = SourceType.PMTilesVector;
            break;
          case pmtiles.TileType.Avif:
          case pmtiles.TileType.Jpeg:
          case pmtiles.TileType.Png:
          case pmtiles.TileType.Webp:
            type = SourceType.PMTilesRaster;
            break;
          default:
            return; // Unsupported
        }
        if (!handled) {
          // Backward compatibility for getSourceOptions callbacks that don't
          // handle SourceType.PMTiles yet: call them with the deprecated
          // type-specific source type once the tile type is known.
          // As before v1.6.0, these rewrites don't apply to the tile type
          // sniff above. TODO: Remove in 2.0.0
          pmOptions = await updateOptions(type, pmOptions);
        }
        pmOptions.url = withHeaders(pmOptions.url);
        const source =
          type === SourceType.PMTilesVector
            ? new PMTilesVectorSource(pmOptions)
            : new PMTilesRasterSource(pmOptions);
        sources.push(source);
        sourceBounds.set(source, [
          pmtilesHeader.minLon,
          pmtilesHeader.minLat,
          pmtilesHeader.maxLon,
          pmtilesHeader.maxLat,
        ]);
        break;
      }
      case 'tilejson': {
        /** @type {*} */
        const tjOptions = await updateOptions(SourceType.TileJSON, options);
        let tileJSON = tjOptions.tileJSON;
        if (!tileJSON && !tjOptions.jsonp) {
          // Load the manifest through the request function so that
          // credentials are attached
          try {
            tileJSON = await this.fetchData_(tjOptions.url, 'json', link, {
              maxBytes,
            });
          } catch (error) {
            this.handleError_(error);
            return;
          }
          if (tileJSON === null) {
            return;
          }
        }
        let source;
        if (isVectorTileJSON(tileJSON)) {
          const tileLoadFunction = this.createLoadFunction_(
            createVectorTileLoadFunction,
            link,
          );
          source = new VectorTileSource({
            format: new MVT(),
            urls: tileJSON.tiles,
            minZoom: tileJSON.minzoom,
            maxZoom: tileJSON.maxzoom,
            attributions: tjOptions.attributions ?? tileJSON.attribution,
            tileLoadFunction,
          });
        } else {
          if (tileJSON) {
            // OpenLayers prefers the URL over an inline manifest
            delete tjOptions.url;
            tjOptions.tileJSON = tileJSON;
          }
          // Without a manifest, the source loads it itself (e.g. via JSONP)
          source = new TileJSON(tjOptions);
        }
        if (tileJSON) {
          this.rewriteTileUrls_(source, link);
        }
        sources.push(source);
        if (Array.isArray(tileJSON?.bounds) && tileJSON.bounds.length === 4) {
          sourceBounds.set(source, tileJSON.bounds);
        }
        break;
      }
      case 'wms':
        if (!Array.isArray(link['wms:layers'])) {
          break;
        }
        for (const i in link['wms:layers']) {
          const layers = link['wms:layers'][i] || '';
          let styles = '';
          if (
            Array.isArray(link['wms:styles']) &&
            typeof link['wms:styles'][i] === 'string'
          ) {
            styles = link['wms:styles'][i];
          }
          const params = Object.assign(
            {
              LAYERS: layers,
              STYLES: styles,
            },
            link['wms:dimensions'],
          );
          if (typeof link['wms:transparent'] === 'boolean') {
            params.TRANSPARENT = String(link['wms:transparent']);
          }
          if (typeof link.type === 'string' && link.type.startsWith('image/')) {
            params.FORMAT = link.type;
          }
          const wmsOptions = await updateOptions(
            SourceType.TileWMS,
            Object.assign({}, options, {params}),
          );
          sources.push(new WMS(wmsOptions));
        }
        break;
      case 'wmts':
        const wmtsCapabilities = await this.getWmtsCapabilities_(
          url,
          link,
          link['wmts:encoding'],
          maxBytes,
        );
        if (!wmtsCapabilities) {
          return;
        }
        let layers = [];
        if (Array.isArray(link['wmts:layer'])) {
          layers = link['wmts:layer'];
        } else if (typeof link['wmts:layer'] === 'string') {
          layers = [link['wmts:layer']];
        }
        layers: for (const layer of layers) {
          let wmtsOptions = Object.assign({}, options, {
            layer,
            requestEncoding: link['wmts:encoding'] === 'rest' ? 'REST' : 'KVP',
          });
          if (typeof link.type === 'string' && link.type.startsWith('image/')) {
            wmtsOptions.format = link.type;
          }
          wmtsOptions = await updateOptions(SourceType.WMTS, wmtsOptions);
          const opts = optionsFromCapabilities(wmtsCapabilities, wmtsOptions);
          if (opts === null) {
            continue;
          }
          if (wmtsOptions.tileLoadFunction) {
            // Not passed through by optionsFromCapabilities
            opts.tileLoadFunction = wmtsOptions.tileLoadFunction;
          }

          if (typeof link.uriTemplate === 'string') {
            let uriTemplate = link.uriTemplate;
            const vars = isObject(link.variables) ? link.variables : {};
            for (const key in vars) {
              const schema = vars[key];
              let value;
              if (isScalar(schema.const)) {
                value = schema.const;
              } else if (isScalar(schema.default)) {
                value = schema.default;
              } else if (Array.isArray(schema.enum) && schema.enum.length > 0) {
                value = schema.enum[0];
              }
              if (typeof value !== 'undefined') {
                uriTemplate = uriTemplate.replaceAll(`{${key}}`, String(value));
              } else {
                // We don't know which value to use, so we can't visualize the layer
                continue layers;
              }
            }
            delete opts.urls;
            opts.url = uriTemplate;
          }

          const source = new WMTS(opts);
          this.rewriteTileUrls_(source, link);
          sources.push(source);
          const capabilitiesLayer = wmtsCapabilities.Contents?.Layer?.find(
            (l) => l.Identifier === opts.layer,
          );
          if (Array.isArray(capabilitiesLayer?.WGS84BoundingBox)) {
            sourceBounds.set(source, capabilitiesLayer.WGS84BoundingBox);
          }
        }
        break;
      case 'xyz': {
        const xyzOptions = await updateOptions(SourceType.XYZ, options);
        const source = new XYZ(xyzOptions);
        // Resolve after filling the placeholders, resolving the template would percent-encode them
        const baseUrl = URI(url).is('relative')
          ? link.getContext?.()?.getAbsoluteUrl()
          : null;
        this.rewriteTileUrls_(source, link, baseUrl);
        sources.push(source);
        break;
      }
      default:
        return;
    }

    return {sources, sourceBounds};
  }

  /**
   * @param {Asset} [asset] A STAC Asset
   * @param {boolean} [autoDisplay] Whether the asset was chosen automatically
   * (not explicitly requested): skip it silently instead of reporting an
   * error when it can't be displayed within the configured limits.
   * @return {Promise<Layer|undefined>} Resolves with a Layer or undefined when complete.
   * @private
   */
  async addGeoTiff_(asset, autoDisplay = false) {
    if (this.buildTileUrlTemplate_ && !this.useTileLayerAsFallback_) {
      const layer = await this.addTileLayerForImagery_(asset);
      // If no tile server URL was provided for the asset, continue with client-side rendering
      if (layer) {
        return layer;
      }
    }

    const sourceInfo = getGeoTiffSourceInfoFromAsset(asset, this.bands_);
    sourceInfo.url = this.getRequestUrlFor_(sourceInfo.url, asset);

    /**
     * @type {import("ol/source/GeoTIFF.js").Options}
     */
    let options = {
      sources: [sourceInfo],
      convertToRGB: 'auto',
      loadMissingProjection: true,
      attributions: this.getAttributionFor_(asset),
      // Data tiles repeat with a shift before OpenLayers 10.11.1, see https://github.com/openlayers/openlayers/pull/17769
      wrapX: olVersionAtLeast('10.11.1'),
    };

    const projection = await getProjection(asset);
    if (projection) {
      options.projection = projection;
    }

    const metadataStyle = getGeoTiffStyleFromAsset(
      asset,
      sourceInfo,
      this.defaultColormap_,
    );
    if (metadataStyle) {
      options.normalize = false;
    }
    if (isClassifiedGeoTiff(asset, sourceInfo)) {
      options.interpolate = false;
    }

    const headers = this.getRequestHeadersFor_(sourceInfo.url, asset);
    if (headers) {
      options.sourceOptions = {headers};
    }

    if (this.getSourceOptions_) {
      // @ts-ignore
      options = await this.getSourceOptions_(
        SourceType.GeoTIFF,
        options,
        asset,
      );
    }

    const source = new GeoTIFF(options);
    // OpenLayers < 10.8 doesn't pass the attributions option through
    source.setAttributions(options.attributions);
    const status = new Promise((resolve, reject) => {
      source.on('error', reject);
      source.on('change', () => {
        // see https://github.com/openlayers/openlayers/issues/14926
        if (source.getState() === 'error') {
          reject(source.getError());
        } else {
          resolve();
        }
      });
    });
    try {
      await status;
      if (this.checkDisplayLimit_(source, asset, autoDisplay)) {
        return;
      }
      /**
       * @type {import("ol/layer/WebGLTile.js").Options}
       */
      let layerOptions = {source};
      if (this.style_) {
        layerOptions.style = this.style_;
      } else if (metadataStyle) {
        layerOptions.style = metadataStyle;
      }
      layerOptions = await this.updateLayerOptions_(
        LayerType.WebGLTile,
        layerOptions,
        asset,
      );
      const layer = new WebGLTileLayer(layerOptions);
      this.addLayer_(layer, asset);
      return layer;
    } catch (error) {
      if (this.useTileLayerAsFallback_) {
        const layer = await this.addTileLayerForImagery_(asset);
        if (layer) {
          return layer;
        }
      }
      this.handleError_(error);
    }
  }

  /**
   * @param {Asset|Link} [data] A STAC Asset or Link
   * @return {Promise<TileLayer|undefined>} Resolves with a TileLayer, or undefined if no tile server URL was provided.
   * @private
   */
  async addTileLayerForImagery_(data) {
    if (typeof this.buildTileUrlTemplate_ !== 'function') {
      return;
    }
    let url = this.buildTileUrlTemplate_(data);
    if (url instanceof Promise) {
      url = await url;
    }
    if (!url) {
      return;
    }
    /**
     * @type {import("ol/source/XYZ.js").Options}
     */
    let options = {
      attributions: this.getAttributionFor_(data),
      crossOrigin: this.crossOrigin_,
      url,
    };
    const tileLoadFunction = this.createLoadFunction_(
      createTileLoadFunction,
      data,
    );
    if (tileLoadFunction) {
      options.tileLoadFunction = tileLoadFunction;
    }
    if (this.getSourceOptions_) {
      options = await this.getSourceOptions_(SourceType.XYZ, options, data);
    }
    const source = new XYZ(options);
    this.rewriteTileUrls_(source, data);
    const layerOptions = await this.updateLayerOptions_(
      LayerType.Tile,
      {source},
      data,
    );
    const layer = new TileLayer(layerOptions);
    this.addLayer_(layer, data);
    return layer;
  }

  /**
   * Passes the layer options through the `getLayerOptions` function, if given.
   *
   * @param {LayerType} type The type of the layer that is going to be created.
   * @param {LayerOptions} options The layer options.
   * @param {Asset|Link} reference The STAC Asset or Link the layer is created for.
   * @return {Promise<*>} The updated layer options.
   * @private
   */
  async updateLayerOptions_(type, options, reference) {
    if (this.getLayerOptions_) {
      options = await this.getLayerOptions_(type, options, reference);
    }
    return options;
  }

  /**
   * @param {Layer|LayerGroup} [layer] A Layer to add to the LayerGroup
   * @param {STACObject} [data] The STAC object, can be any class exposed by stac-js
   * @param {number} [zIndex] The z-index for the layer
   * @private
   */
  addLayer_(layer, data = null, zIndex = 0) {
    if (this.disposed) {
      // A removed group may still finish loading, don't keep its layers
      layer.dispose();
      return;
    }
    if (data) {
      layer.set('stac', data);
    }
    layer.setZIndex(zIndex);
    // The footprint sets the map once rendered, which defers the events until listeners are registered.
    // Without a footprint, the other layers are the only way to learn about the map.
    if (!(layer instanceof LayerGroup) && !layer.get('bounds')) {
      layer.addEventListener('change:map', () => {
        const map = layer.getMapInternal();
        if (map) {
          this.setMap_(map);
        } else if (!this.getLayersArray().some((l) => l.getMapInternal())) {
          this.setMap_(null);
        }
      });
    }
    this.insertLayer_(layer);
  }

  /**
   * Inserts the layer so that the layers of the requested data sources follow the
   * order of the data sources, regardless of the order in which they finish loading,
   * and are rendered above all other layers.
   * @param {import("ol/layer/Base.js").default} layer The layer to insert.
   * @private
   */
  insertLayer_(layer) {
    const layers = this.getLayers();
    const position = this.getLayerPosition_(layer);
    // Other layers (e.g. web map links from `displayWebMapLink`) are kept below the data sources
    const next = layers.getArray().findIndex((l) => {
      const pos = this.getLayerPosition_(l);
      return position >= 0 ? pos > position : pos >= 0;
    });
    if (next >= 0) {
      layers.insertAt(next, layer);
    } else {
      layers.push(layer);
    }
  }

  /**
   * @param {*} data The STAC object of a layer.
   * @return {number} The position in the requested data sources, or -1.
   * @private
   */
  getDataSourcePosition_(data) {
    if (!data || !this.dataSources_) {
      return -1;
    }
    // Plain objects (e.g. from `displayWebMapLink`) are converted for the data sources
    return this.dataSources_.indexOf(
      this.convertedDataSources_.get(data) || data,
    );
  }

  /**
   * @param {import("ol/layer/Base.js").default} layer The layer.
   * @return {number} The position of the layer's data in the requested data sources,
   * otherwise of its style asset (for data that is only shown for a requested style), or -1.
   * @private
   */
  getLayerPosition_(layer) {
    const position = this.getDataSourcePosition_(layer.get('stac'));
    return position >= 0
      ? position
      : this.getDataSourcePosition_(layer.get('stacStyle'));
  }

  /**
   * Removes (and disposes) the layers that match the filter.
   * @param {function(import("ol/layer/Base.js").default):boolean} filter The filter.
   * @private
   */
  removeLayers_(filter) {
    const layers = this.getLayers();
    for (let i = layers.getLength() - 1; i >= 0; i--) {
      const layer = layers.item(i);
      if (filter(layer)) {
        layers.removeAt(i);
        // Releases the WebGL contexts, browsers only allow a few of them
        if (layer instanceof LayerGroup) {
          layer.getLayersArray().forEach((l) => l.dispose());
        }
        layer.dispose();
      }
    }
  }

  /**
   * @return {VectorLayer|null} The vector layer showing the geometry/bbox.
   * @private
   */
  addFootprint_() {
    let geojson = null;
    const data = this.getData();
    // Split geometries that cross the antimeridian into multi-geometries
    // so that they render correctly on the map.
    // Uses flat interpolation for the crossing points, which corresponds to
    // how the straight edges between the vertices are rendered by OpenLayers.
    const fixAntimeridian = {greatCircle: false};
    if (data.isApiCollection) {
      geojson = toGeoJSON(data.getBoundingBox(), fixAntimeridian);
    } else {
      geojson = data.toGeoJSON(fixAntimeridian);
    }

    if (geojson) {
      const layer = new VectorLayer(
        this.getGeoJsonLayerOptions_(
          geojson,
          getBoundsStyle(this.boundsStyle_, this),
          this.displayFootprint_,
        ),
      );
      layer.set('bounds', true);
      layer.on('change', () => this.setMap_(layer.getMapInternal()));
      this.addLayer_(layer, data, 1);
      return layer;
    }

    return null;
  }

  /**
   * @param {Asset} [asset] A STAC Asset
   * @param {boolean} [autoDisplay] Whether the asset was chosen automatically: skip it
   * silently if it exceeds `limits.bytes` or its size can't be checked.
   * @return {Promise<Layer|undefined>} Resolves with a Layer or undefined when complete.
   * @private
   */
  async addGeoJson_(asset, autoDisplay = false) {
    try {
      const vectorOptions = await this.getGeoJsonAssetLayerOptions_(
        asset,
        autoDisplay ? this.limits_.bytes : Infinity,
      );
      if (!vectorOptions) {
        return;
      }
      // getLayerOptions may change the options in place
      const defaultStyle = vectorOptions.style;
      const layerOptions = await this.updateLayerOptions_(
        LayerType.Vector,
        vectorOptions,
        asset,
      );
      const layer = new VectorLayer(layerOptions);
      await this.applyStyleAssets_(
        layer,
        asset,
        'geojson',
        layerOptions.style === defaultStyle,
      );
      this.addLayer_(layer, asset);
      return layer;
    } catch (error) {
      this.handleError_(error);
    }
  }

  /**
   * Loads a GeoJSON asset and creates the options for a vector layer.
   * @param {Asset} asset The GeoJSON asset.
   * @param {number} [maxBytes] The maximum size of the file.
   * @return {Promise<import("ol/layer/Vector.js").Options|null>} The vector layer options,
   * `null` if the file exceeds `maxBytes` or its size can't be checked.
   * @private
   */
  async getGeoJsonAssetLayerOptions_(asset, maxBytes = Infinity) {
    const url = this.getRequestUrlFor_(asset.getAbsoluteUrl(), asset);
    const size = asset.getMetadata('file:size');
    if (typeof size === 'number' && size > maxBytes) {
      return null;
    }
    const geojson = await this.fetchData_(url, 'json', asset, {maxBytes});
    if (geojson === null) {
      return null;
    }
    const vectorOptions = this.getGeoJsonLayerOptions_(geojson);
    vectorOptions.source.setAttributions(this.getAttributionFor_(asset));
    return vectorOptions;
  }

  /**
   * Creates the options for a GeoJSON vector layer from the given GeoJSON object.
   *
   * @param {GeoJSON} [geojson] The GeoJSON object.
   * @param {Style} [style] The style for the layer.
   * @param {boolean} [visible] Whether the layer is visible.
   * @return {import("ol/layer/Vector.js").Options} The vector layer options.
   * @private
   */
  getGeoJsonLayerOptions_(geojson, style = null, visible = true) {
    const format = new GeoJSON();
    const source = new VectorSource({
      format,
      loader: (extent, resolution, projection) => {
        geojson = fixGeoJson(geojson);
        const features = format.readFeatures(geojson, {
          featureProjection: projection,
        });
        source.addFeatures(features);
      },
    });
    if (!style) {
      style = defaultCollectionStyle;
    }
    return {source, style, visible};
  }

  /**
   * Adds GeoJSON labels and GeoTIFF source imagery to the map based on the label extension.
   *
   * @return {Promise<Layer|undefined>} The layer added to the map.
   * @private
   */
  async addLabelExtension_() {
    const data = this.getData();
    if (!data || !data.isItem) {
      return;
    }
    // determine the asset with the geojson labels
    let assets = data.getAssetsWithRoles(['labels', 'labels-vector'], true);
    let labelAsset;
    if (assets.length > 1) {
      labelAsset = assets.find((asset) =>
        asset.roles.includes('labels-vector'),
      );
    }
    if (!labelAsset) {
      labelAsset = data.getAsset('vector_labels');
    }
    if (!labelAsset) {
      assets = data
        .getAssets()
        .filter((asset) => asset.type === geojsonMediaType && !asset.roles);
      if (assets.length === 1) {
        labelAsset = assets[0];
      }
    }

    // Add the source imagery
    const sourceLinks = data.getLinksWithRels(['source']);
    if (labelAsset && sourceLinks.length > 0) {
      const promises = sourceLinks.map(async (link) => {
        try {
          const response = await this.fetch_(
            this.getRequestUrlFor_(link.getAbsoluteUrl(), link),
            'json',
            link,
          );
          const stac = create(response);
          return stac;
        } catch (error) {
          this.handleError_(error);
          return null;
        }
      });
      const items = (await Promise.all(promises)).filter(
        (item) => item && item.isSTAC,
      );
      await this.addChildren_(items, {displayFootprint: false});
    }

    // Add the GeoJSON labels
    try {
      await this.addGeoJson_(labelAsset);
    } catch (error) {
      this.handleError_(error);
    }
  }

  /**
   * Checks `limits.pixels` for the given source.
   * Returns `true` when the layer must not be added: automatically chosen
   * assets are limited silently, for explicitly requested assets an error
   * is thrown so that callers can fall back or report it.
   * @param {import('ol/source/Tile.js').default} source The configured (ready) source.
   * @param {Asset} asset The asset the source was created for.
   * @param {boolean} autoDisplay Whether the asset was chosen automatically.
   * @return {boolean} `true` if the asset must not be displayed.
   * @private
   */
  checkDisplayLimit_(source, asset, autoDisplay) {
    if (!exceedsDisplayLimit(source, this.limits_.pixels)) {
      return false;
    }
    if (!autoDisplay) {
      const megapixels = Math.ceil(getDisplayPixels(source) / 1048576);
      const error = new Error(
        `Asset ${asset.getKey()} is too large to display safely` +
          ` (~${megapixels} megapixels at the coarsest resolution);` +
          ` set limits.pixels to display it anyway`,
      );
      // The name allows applications to detect the error without matching the message,
      // the asset to find out which data source was rejected
      throw Object.assign(error, {name: 'DisplayLimitError', asset});
    }
    return true;
  }

  /**
   * Adds a layer for a GeoZarr asset.
   * @param {Asset} asset The Zarr asset to show.
   * @param {boolean} [autoDisplay] Whether the asset was chosen automatically
   * (not explicitly requested): skip it silently instead of reporting an
   * error when it doesn't declare what to render or can't be displayed
   * within the configured limits.
   * @return {Promise<Layer|undefined>} The layer, if one was added.
   * @private
   */
  async addGeoZarr_(asset, autoDisplay = false) {
    if (this.buildTileUrlTemplate_ && !this.useTileLayerAsFallback_) {
      const layer = await this.addTileLayerForImagery_(asset);
      // If no tile server URL was provided for the asset, continue with client-side rendering
      if (layer) {
        return layer;
      }
    }

    let options = getGeoZarrSourceOptionsFromAsset(asset, this.bands_);
    options.attributions = this.getAttributionFor_(asset);
    // Data tiles repeat with a shift before OpenLayers 10.11.1, see https://github.com/openlayers/openlayers/pull/17769
    options.wrapX = olVersionAtLeast('10.11.1');
    // Web-Optimized Zarr describes its bands in the store metadata,
    // everything else must declare what to render in the STAC metadata
    // (or provide it through getSourceOptions for explicitly selected assets)
    const declaresRendering = () =>
      asset.isType(wozMediaTypes) ||
      Boolean(options.variable) ||
      Boolean(options.bands && options.bands.length > 0);
    if (autoDisplay && !declaresRendering()) {
      return;
    }
    options.url = this.getRequestUrlFor_(options.url, asset);

    const projection = await getProjection(asset);
    if (projection) {
      options.projection = projection;
    }

    const headers = this.getRequestHeadersFor_(options.url, asset);
    if (headers) {
      options.storeOptions = {headers};
    }

    if (this.getSourceOptions_) {
      // @ts-ignore
      options = await this.getSourceOptions_(
        SourceType.GeoZarr,
        options,
        asset,
      );
    }

    try {
      if (!declaresRendering()) {
        throw new Error(
          `Asset ${asset.getKey()} declares neither bands nor a datacube variable to render`,
        );
      }
      const GeoZarr = (await import('../source/GeoZarr.js')).default;
      const source = new GeoZarr(options);
      // The source doesn't pass the attributions option through
      source.setAttributions(options.attributions);
      await new Promise((resolve, reject) => {
        source.on('change', () => {
          if (source.getState() === 'error') {
            reject(source.error_);
          } else {
            resolve();
          }
        });
      });
      if (this.checkDisplayLimit_(source, asset, autoDisplay)) {
        return;
      }
      /**
       * @type {import("ol/layer/WebGLTile.js").Options}
       */
      let layerOptions = {source};
      if (this.style_) {
        layerOptions.style = this.style_;
      } else {
        const style = getGeoZarrStyleFromAsset(
          asset,
          options,
          this.defaultColormap_,
        );
        if (style) {
          layerOptions.style = style;
        }
      }
      layerOptions = await this.updateLayerOptions_(
        LayerType.WebGLTile,
        layerOptions,
        asset,
      );
      const layer = new WebGLTileLayer(layerOptions);
      this.addLayer_(layer, asset);
      return layer;
    } catch (error) {
      if (this.useTileLayerAsFallback_) {
        const layer = await this.addTileLayerForImagery_(asset);
        if (layer) {
          return layer;
        }
      }
      this.handleError_(error);
    }
  }

  /**
   * Returns the Mapbox/MapLibre GL style assets of the given STAC entity,
   * the ones with the role `default` first.
   * @param {*} data The STAC entity.
   * @return {Array<Asset>} The style assets.
   * @private
   */
  getStyleAssets_(data) {
    if (!data?.isSTAC) {
      return [];
    }
    const assets = data
      .getAssets()
      .filter((asset) => asset.isType(mapboxStyleMediaType));
    const defaults = assets.filter((asset) => asset.hasRole('default'));
    return defaults.concat(assets.filter((asset) => !defaults.includes(asset)));
  }

  /**
   * Loads the style document of a style asset through the request options of this layer.
   * @param {Asset} asset The style asset.
   * @param {number} [maxBytes] The maximum size of the document, larger documents
   * reject with an error named `SizeLimitError`.
   * @return {Promise<Object>} The style.
   * @private
   */
  async loadStyle_(asset, maxBytes = Infinity) {
    const styleUrl = asset.getAbsoluteUrl();
    if (!styleUrl) {
      throw new Error(`Style asset ${asset.getKey()} has no absolute URL`);
    }
    const url = this.getRequestUrlFor_(styleUrl, asset);
    let style = this.styles_.get(url);
    if (!style) {
      style = loadStyle(url, {
        request: async (u) => {
          const body = await this.fetchData_(u, 'text', asset, {
            maxBytes,
            signal: this.abortController_.signal,
          });
          if (body === null) {
            const error = new Error(`Style ${u} exceeds limits.bytes`);
            throw Object.assign(error, {name: 'SizeLimitError'});
          }
          return body;
        },
      });
      this.styles_.set(url, style);
      style.catch(() => this.styles_.delete(url));
    }
    try {
      // Applying a style may change it
      return structuredClone(await style);
    } catch (error) {
      if (error.name === 'SizeLimitError' && maxBytes === Infinity) {
        // Loaded with a limit for another layer, load it again without the limit
        return await this.loadStyle_(asset);
      }
      throw error;
    }
  }

  /**
   * Creates the `transformRequest` function for ol-mapbox-style (e.g. for sprites),
   * which applies the `getRequestUrl` and `getRequestHeaders` options.
   * @param {Asset} asset The style asset.
   * @return {function(string):(Request|undefined)} The function.
   * @private
   */
  createStyleTransformRequest_(asset) {
    return (url) => {
      const newUrl = this.getRequestUrlFor_(url, asset);
      const headers = this.getRequestHeadersFor_(newUrl, asset);
      if (headers) {
        return new Request(newUrl, {headers});
      }
      return newUrl !== url ? new Request(newUrl) : undefined;
    };
  }

  /**
   * Returns the absolute URL of the data of a web map link or asset.
   * @param {Link|Asset|Object} ref The web map link or asset.
   * @return {string|null} The URL.
   * @private
   */
  getDataUrl_(ref) {
    return ref.rel ? getSpecificWebMapUrl(ref) : ref.getAbsoluteUrl();
  }

  /**
   * Finds the web map link or asset of the STAC entity that a style source references:
   * PMTiles and TileJSON links for `vector` sources, GeoJSON assets for `geojson` sources.
   * @param {*} data The STAC entity.
   * @param {string} url The absolute URL that the style source references.
   * @param {string} type The type of the style source.
   * @return {Link|Asset|null} The link or asset.
   * @private
   */
  findStyleDataSource_(data, url, type) {
    if (!data?.isSTAC) {
      return null;
    }
    let refs = [];
    if (type === 'vector') {
      refs = data.getLinksWithRels(['pmtiles', 'tilejson']);
    } else if (type === 'geojson') {
      refs = data.getAssets().filter((asset) => asset.isType(geojsonMediaType));
    }
    return refs.find((ref) => isSameUrl(this.getDataUrl_(ref), url)) || null;
  }

  /**
   * Loads a style asset and finds its source for the data at the given URL.
   * Errors are reported through the `error` event.
   * @param {Asset} asset The style asset.
   * @param {string} url The absolute URL of the data.
   * @param {string} type The type of the style source (`vector` or `geojson`).
   * @param {number} [maxBytes] The maximum size of the style document, larger styles are skipped silently.
   * @return {Promise<{asset: Asset, glStyle: Object, source: string}|null>} The style and its source, or `null`.
   * @private
   */
  async matchStyle_(asset, url, type, maxBytes = Infinity) {
    try {
      const glStyle = await this.loadStyle_(asset, maxBytes);
      const source = findSource(glStyle, asset.getAbsoluteUrl(), url, type);
      return source ? {asset, glStyle, source} : null;
    } catch (error) {
      if (!this.disposed && error.name !== 'SizeLimitError') {
        this.handleError_(error);
      }
      return null;
    }
  }

  /**
   * Finds the last style asset in the requested data sources that references the data at the given URL.
   * @param {string} url The absolute URL of the data.
   * @param {string} type The type of the style source (`vector` or `geojson`).
   * @return {Promise<{asset: Asset, glStyle: Object, source: string}|null>} The style and its source, or `null`.
   * @private
   */
  async findSelectedStyle_(url, type) {
    const assets = (this.getDataSources() || []).filter(
      (ref) => ref?.isAsset && ref.isType(mapboxStyleMediaType),
    );
    for (let i = assets.length - 1; i >= 0; i--) {
      const match = await this.matchStyle_(assets[i], url, type);
      if (match) {
        return match;
      }
    }
    return null;
  }

  /**
   * Applies a style to the layer and stores the style asset in the layer.
   * Errors are reported through the `error` event.
   * @param {VectorTileLayer|VectorLayer} layer The layer.
   * @param {{asset: Asset, glStyle: Object, source: string}} match The style and its source.
   * @return {Promise<boolean>} Whether the style was applied.
   * @private
   */
  async applyStyleAsset_(layer, match) {
    const {asset, glStyle, source} = match;
    try {
      await applyStyle(layer, glStyle, {
        styleUrl: asset.getAbsoluteUrl(),
        source,
        webfonts: this.styleWebfonts_,
        transformRequest: this.createStyleTransformRequest_(asset),
      });
    } catch (error) {
      if (!this.disposed) {
        this.handleError_(error);
      }
      return false;
    }
    layer.set('stacStyle', asset);
    return true;
  }

  /**
   * Applies the requested style asset that references the data of the given web map link
   * or asset to the layer, otherwise the first style asset of the STAC entity, see the `applyStyles` option.
   * @param {VectorTileLayer|VectorLayer} layer The layer that shows the data.
   * @param {Link|Asset|Object} ref The web map link or asset.
   * @param {string} type The type of the style source (`vector` or `geojson`).
   * @param {boolean} automatic Whether a style asset that isn't requested may be applied.
   * @return {Promise<void>} Resolves once the style is applied or no style applies.
   * @private
   */
  async applyStyleAssets_(layer, ref, type, automatic) {
    const url = this.getDataUrl_(ref);
    if (!url) {
      return;
    }
    let fallback = null;
    if (automatic && this.applyStyles_) {
      const assets = this.getStyleAssets_(ref.getContext?.() || this.getData());
      for (const asset of assets) {
        fallback = await this.matchStyle_(asset, url, type, this.limits_.bytes);
        if (fallback || this.disposed) {
          break;
        }
      }
    }
    if (fallback) {
      layer.set('stacDefaultStyle', fallback.asset);
    }
    const selected = await this.findSelectedStyle_(url, type);
    const match = selected || fallback;
    if (match && (await this.applyStyleAsset_(layer, match)) && selected) {
      this.selectedStyleLayers_.add(layer);
    }
  }

  /**
   * @param {import("ol/layer/Base.js").default} layer The layer.
   * @return {string|null} The type of the style sources for the data of the layer
   * (`vector` or `geojson`), or `null` if style assets don't apply to the layer.
   * @private
   */
  getStyleSourceType_(layer) {
    if (layer instanceof VectorTileLayer) {
      return 'vector';
    }
    const stac = layer.get('stac');
    if (layer instanceof VectorLayer && stac?.isAsset) {
      return stac.isType(geojsonMediaType) ? 'geojson' : null;
    }
    return null;
  }

  /**
   * Finds the layers whose style no longer matches the style assets in the requested data sources.
   * @param {function(import("ol/layer/Base.js").default):boolean} filter Selects the layers to check.
   * @return {Promise<Set<import("ol/layer/Base.js").default>>} The layers.
   * @private
   */
  async getOutdatedStyleLayers_(filter) {
    const outdated = new Set();
    const layers = this.getLayers().getArray().filter(filter);
    for (const layer of layers) {
      const type = this.getStyleSourceType_(layer);
      const url = type && this.getDataUrl_(layer.get('stac'));
      if (!url) {
        continue;
      }
      const selected = await this.findSelectedStyle_(url, type);
      const applied = layer.get('stacStyle');
      if (selected) {
        if (
          !applied ||
          !isSameUrl(selected.asset.getAbsoluteUrl(), applied.getAbsoluteUrl())
        ) {
          outdated.add(layer);
        } else {
          layer.set('stacStyle', selected.asset);
          this.selectedStyleLayers_.add(layer);
        }
      } else if (this.selectedStyleLayers_.has(layer)) {
        outdated.add(layer);
      }
    }
    return outdated;
  }

  /**
   * @param {Link|Asset|Object} ref A web map link or asset.
   * @return {boolean} Whether a layer shows the data of the web map link or asset.
   * @private
   */
  hasLayerForData_(ref) {
    return this.getLayers()
      .getArray()
      .some((layer) => this.isLayerForData_(layer, ref));
  }

  /**
   * @param {import("ol/layer/Base.js").default} layer The layer.
   * @param {Link|Asset|Object} ref A web map link or asset.
   * @return {boolean} Whether the layer shows the data of the web map link or asset.
   * @private
   */
  isLayerForData_(layer, ref) {
    const stac = layer.get('stac');
    if (!stac || layer.get('bounds')) {
      return false;
    }
    if (stac === ref) {
      return true;
    }
    // Only the data that styles reference is compared by URL, e.g. WMS links can share the URL, but show other layers
    const byUrl = (r) =>
      r.isAsset || r.rel === 'pmtiles' || r.rel === 'tilejson';
    if (!byUrl(ref) || !byUrl(stac)) {
      return false;
    }
    const url = this.getDataUrl_(ref);
    return Boolean(url) && isSameUrl(this.getDataUrl_(stac), url);
  }

  /**
   * Shows the data that a Mapbox/MapLibre GL style asset references, drawn with the style.
   * Only the style sources that reference PMTiles or TileJSON links (`vector` sources)
   * or GeoJSON assets (`geojson` sources) of the same STAC entity are shown.
   * Data that is already shown gets the style through `applyStyleAssets_` instead.
   * @param {Asset} asset The style asset.
   * @return {Promise<Array<import("ol/layer/Base.js").default>|undefined>} The layers that were added.
   * @private
   */
  async addStyle_(asset) {
    let glStyle;
    try {
      glStyle = await this.loadStyle_(asset);
    } catch (error) {
      if (!this.disposed) {
        this.handleError_(error);
      }
      return;
    }
    const data = asset.getContext?.() || this.getData();
    const styleUrl = asset.getAbsoluteUrl();
    const refs = [];
    // In drawing order, as each source gets its own layer
    for (const id of getDrawnSources(glStyle)) {
      const glSource = glStyle.sources[id];
      const url = getSourceUrl(glSource, styleUrl);
      const ref = url && this.findStyleDataSource_(data, url, glSource.type);
      if (ref && !refs.includes(ref)) {
        refs.push(ref);
      }
    }
    const layers = [];
    for (const ref of refs) {
      if (this.disposed || this.hasLayerForData_(ref)) {
        continue;
      }
      try {
        const added = ref.isLink
          ? await this.addLayerForLink(ref)
          : await this.addGeoJson_(ref);
        layers.push(...[added].flat().filter(Boolean));
      } catch (error) {
        this.handleError_(error);
      }
    }
    // Data that is added next to kept layers of the style follows the drawing order of the style
    if (layers.length > 0 && refs.length > 1) {
      const collection = this.getLayers();
      const styleLayers = refs
        .map((ref) =>
          collection.getArray().find((l) => this.isLayerForData_(l, ref)),
        )
        .filter(Boolean);
      styleLayers.forEach((layer) => collection.remove(layer));
      styleLayers.forEach((layer) => this.insertLayer_(layer));
    }
    return layers;
  }

  /**
   * Update the layers shown manually based on the current configuration.
   * Usually this doesn't need to be called manually.
   * The layers of the requested data sources that are already shown are kept.
   * Updates run one after another.
   * @param {boolean} [emit] Whether to emit the `layersready` event once the layers are updated.
   * @return {Promise} Resolves once the layers are updated.
   * @api
   */
  async updateLayers(emit = true) {
    // Overlapping updates would create the layers of sources that are still loading twice
    const update = this.pendingUpdate_.then(() => this.updateLayers_(emit));
    this.pendingUpdate_ = update.catch(() => {});
    return update;
  }

  /**
   * @param {boolean} emit Whether to emit the `layersready` event once the layers are updated.
   * @return {Promise} Resolves once the layers are updated.
   * @private
   */
  async updateLayers_(emit) {
    if (this.disposed) {
      return;
    }
    // Remove old layers, but keep the layers of the requested data sources to avoid reloading them
    const isOldLayer = (layer) => layer.get('stac') && !layer.get('bounds');
    const isKept = (layer) => this.getLayerPosition_(layer) >= 0;
    // Layers whose requested style asset changed are created again with the new style
    const outdated = await this.getOutdatedStyleLayers_(
      (layer) => isOldLayer(layer) && isKept(layer),
    );
    if (this.disposed) {
      return;
    }
    this.removeLayers_(
      (layer) => isOldLayer(layer) && (!isKept(layer) || outdated.has(layer)),
    );
    const keptLayers = this.getLayers().getArray().filter(isOldLayer);
    const keptPositions = keptLayers.map((layer) =>
      this.getLayerPosition_(layer),
    );
    if (keptPositions.some((pos, i) => i > 0 && pos < keptPositions[i - 1])) {
      // The order of the data sources changed
      keptLayers.forEach((layer) => this.getLayers().remove(layer));
      keptLayers.forEach((layer) => this.insertLayer_(layer));
    }

    // Add layers by priority
    const data = this.getData();

    // Show the web map links provided by the user
    if (Array.isArray(this.displayWebMapLink_)) {
      const promises = this.getWebMapLinks()
        .filter(
          (link) =>
            this.getDataSourcePosition_(link) < 0 &&
            !this.hasLayerForData_(link),
        )
        .map(async (link) => await this.addLayerForLink(link));
      await Promise.all(promises);
    }

    // Show children if provided
    if (this.children_) {
      await this.addChildren_(this.children_, this.childrenOptions_);
    }

    // Show the assets and web map links provided by the user
    const dataSources = this.getDataSources();
    if (dataSources) {
      const isStyle = (ref) => ref?.isAsset && ref.isType(mapboxStyleMediaType);
      const promises = dataSources.map(async (ref) => {
        if (
          !ref ||
          isStyle(ref) ||
          keptPositions.includes(this.getDataSourcePosition_(ref))
        ) {
          return;
        }
        if (ref.isLink) {
          try {
            return await this.addLayerForLink(ref);
          } catch (error) {
            this.handleError_(error);
            return;
          }
        }
        if (ref.isType(geojsonMediaType)) {
          return await this.addGeoJson_(ref);
        }
        if (ref.isType(geotiffMediaTypes)) {
          return await this.addGeoTiff_(ref);
        }
        if (ref.isType(zarrMediaTypes)) {
          return await this.addGeoZarr_(ref);
        }
        if (ref.canBrowserDisplayImage()) {
          return await this.addPreviewImage_(ref);
        }
      });
      await Promise.all(promises);
      // After the other data sources, so that a style is applied to the layer of its data
      // instead of showing the data twice
      // Also for kept styles, of which only some data may be shown (e.g. after removing another style)
      for (const ref of dataSources.filter(isStyle)) {
        await this.addStyle_(ref);
      }
    }

    // If the user didn't provide any specific asset/map link/children to show,
    // choose a sensible default visualization.
    // An empty list of data sources explicitly shows none.
    if (this.dataSources_ === null && this.hasOnlyBounds()) {
      // Show the ItemCollection/CollectionCollection entries
      if (data.isApiCollection) {
        await this.addChildren_(data.getAll(), this.childrenOptions_);
      } else if (data.isSTAC) {
        // Show label extension
        if (
          data.isItem &&
          data.supportsExtension(LABEL_EXTENSION) &&
          data.getMetadata('label:type') === 'vector'
        ) {
          await this.addLabelExtension_();
          if (emit) {
            this.dispatch_('layersready');
          }
          return;
        }
        await this.addDefaultVisualization_(data);
      }
    }
    if (emit) {
      this.dispatch_('layersready');
    }
    this.flushIfEmpty_();
  }

  /**
   * Returns the candidates for the default visualization, best first (see `STACLayer`).
   * @param {STAC} data The STAC entity.
   * @return {Array<{ref: (Asset|Link), kind: ('raster'|'vector'|'alone'), add: function():Promise<Array<Layer>|null>}>}
   * The candidates: `add` adds the layers and resolves with them, or with `null` if the candidate can't be shown.
   * @private
   */
  getDefaultCandidates_(data) {
    const links = this.getWebMapLinks().map((link) => ({
      ref: link,
      kind: /** @type {'alone'} */ ('alone'),
      add: async () => {
        const layers = await this.addLayerForLink_(link, true);
        return layers && layers.length > 0 ? layers : null;
      },
    }));
    const forAsset = ({asset, type}) => ({
      ref: asset,
      kind: /** @type {'raster'|'vector'} */ (
        type === 'geojson' ? 'vector' : 'raster'
      ),
      add: async () => {
        let layer;
        if (type === 'geotiff') {
          layer = await this.addGeoTiff_(asset, true);
        } else if (type === 'geozarr') {
          layer = await this.addGeoZarr_(asset, true);
        } else {
          layer = await this.addGeoJson_(asset, true);
        }
        return layer ? [layer] : null;
      },
    });
    let optimized = [];
    let others = [];
    if (this.displayOverview_) {
      optimized = getGeoFiles(data, ['geotiff', 'geozarr'], true, true);
      const urls = optimized.map(({asset}) => asset.getAbsoluteUrl());
      const types = ['geozarr', 'geojson'];
      if (this.displayGeoTiffByDefault_) {
        types.unshift('geotiff');
      }
      others = getGeoFiles(data, types, true, false).filter(
        ({asset}) => !urls.includes(asset.getAbsoluteUrl()),
      );
    }
    return [
      ...links.filter(({ref}) => ref.rel === 'pmtiles'),
      ...optimized.map(forAsset),
      ...links.filter(({ref}) => ref.rel !== 'pmtiles'),
      ...others.map(forAsset),
    ];
  }

  /**
   * Adds the default visualization (see `STACLayer`).
   * @param {STAC} data The STAC entity.
   * @return {Promise} Resolves when complete.
   * @private
   */
  async addDefaultVisualization_(data) {
    const candidates = this.getDefaultCandidates_(data);
    // A failing candidate (e.g. a rejected getSourceOptions) doesn't stop the others
    const add = async (candidate) => {
      try {
        return await candidate.add();
      } catch (error) {
        this.removeLayers_((layer) => layer.get('stac') === candidate.ref);
        this.handleError_(error);
        return null;
      }
    };
    let chosen = null;
    let layers = null;
    for (const candidate of candidates) {
      layers = await add(candidate);
      if (layers) {
        chosen = candidate;
        break;
      }
    }
    if (chosen && chosen.kind !== 'alone') {
      // Rasters are shown below vector data
      const kind = chosen.kind === 'raster' ? 'vector' : 'raster';
      for (const candidate of candidates.filter((c) => c.kind === kind)) {
        const added = await add(candidate);
        if (added) {
          const all = this.getLayers();
          const index = all.getArray().indexOf(layers[0]);
          if (kind === 'raster' && index >= 0) {
            added.forEach((layer) => all.remove(layer));
            added.forEach((layer, i) => all.insertAt(index + i, layer));
          }
          break;
        }
      }
    }
    // If no other layer is available, try to visualize the default thumbnail
    if (!chosen && this.displayPreview_) {
      // This may return Links or Assets
      const thumbnails = data.getThumbnails(true, 'overview');
      if (thumbnails.length > 0) {
        await this.addPreviewImage_(thumbnails[0]);
      }
    }
  }

  /**
   * Flushes the events if the group has no layer.
   * Without any layer, the map can't be detected, but nothing depends on it either.
   * Child groups may still add layers, so wait for them first.
   * @private
   */
  flushIfEmpty_() {
    if (this.map_) {
      return;
    }
    const groups = this.getLayers()
      .getArray()
      .filter((layer) => layer instanceof STACLayer);
    Promise.all(groups.map((group) => group.initialLayers_)).then(() => {
      if (!this.map_ && this.getLayersArray().length === 0) {
        this.flush_(true);
      }
    });
  }

  /**
   * Indicates whether the LayerGroup shows only the bounds layer (i.e. no imagery/tile layers).
   * @return {boolean} `true` if only the bounds layer is shown, `false` otherwise.
   * @api
   */
  hasOnlyBounds() {
    const boundsLayer = this.getBoundsLayer();
    const imgLayer = this.getLayersArray().find(
      (layer) => layer !== boundsLayer,
    );
    return typeof imgLayer === 'undefined';
  }

  /**
   * Returns all potential web map links based on the given value for `displayWebMapLink`.
   * @return {Array<Link>} An array of links.
   * @api
   */
  getWebMapLinks() {
    return getWebMapLinks(this.getData(), this.displayWebMapLink_);
  }

  /**
   * Set the style for GeoTIFF and GeoZarr layers (WebGLTileLayer style).
   * @param {import("ol/layer/WebGLTile.js").Style|null} style The style to apply.
   * @api
   */
  setStyle(style) {
    this.style_ = style || null;
    for (const layer of this.getLayersArray()) {
      if (layer instanceof WebGLTileLayer) {
        layer.setStyle(this.style_);
      }
    }
  }

  /**
   * Set the colors of the colormap that is used for continuous single-band
   * data when neither the STAC metadata nor the `style` option define a
   * coloring. The colors are evenly distributed over the value range of the
   * data (e.g. from the STAC `statistics`). Set to `null` to stretch the
   * data to grayscale instead.
   * @param {Array<import("ol/color.js").Color|string>|null} colormap The colors of the colormap.
   * @return {Promise} Resolves once the layers are updated.
   * @api
   */
  async setDefaultColormap(colormap) {
    if (colormap === this.defaultColormap_) {
      return;
    }
    this.defaultColormap_ = colormap || null;
    // The layers are recreated, as switching between a styled and an
    // unstyled visualization also changes how the sources are configured
    // (e.g. the normalization of GeoTIFF sources)
    await this.pendingUpdate_;
    this.removeLayers_((layer) => layer.get('stac') && !layer.get('bounds'));
    await this.updateLayers();
  }

  /**
   * Update the assets and web map links to be rendered.
   * The data sources are rendered in the given order, i.e. the last one is rendered on top.
   * The layers of data sources that were shown before are kept and not reloaded.
   *
   * Strings refer to asset keys, plain objects are converted to Links (if they have a `rel`)
   * or Assets. Data sources are identified by object identity, so pass the same objects again
   * to keep their layers.
   * @param {Array<string|Asset|Link|Object>|null} dataSources The data sources to show.
   * @param {boolean} [updateLayers] Whether to update the layers right away.
   * @return {Promise} Resolves when all data sources are rendered.
   * @api
   */
  async setDataSources(dataSources, updateLayers = true) {
    if (dataSources === this.dataSources_) {
      return;
    }
    if (Array.isArray(dataSources)) {
      const data = this.getData();
      this.dataSources_ = dataSources.map((source) => {
        if (typeof source === 'string') {
          return data.isSTAC ? data.getAsset(source) : null;
        }
        if (source.isAsset || source.isLink) {
          return source;
        }
        let converted = this.convertedDataSources_.get(source);
        if (!converted) {
          converted = source.rel ? new Link(source, data) : new Asset(source);
          this.convertedDataSources_.set(source, converted);
        }
        return converted;
      });
    } else {
      this.dataSources_ = null;
    }
    if (updateLayers) {
      await this.updateLayers();
    }
  }

  /**
   * Update the assets to be rendered.
   * @param {Array<string|Asset>|null} assets The assets to show.
   * @param {boolean} [updateLayers] Whether to update the layers right away.
   * @return {Promise} Resolves when all assets are rendered.
   * @deprecated Use `setDataSources` instead.
   * @api
   */
  async setAssets(assets, updateLayers = true) {
    await this.setDataSources(assets, updateLayers);
  }

  /**
   * Updates the children STAC entities to be rendered.
   *
   * If an object is passed, it must be a GeoJSON FeatureCollection.
   *
   * @param {APICollection|Object|Array<STAC|Object>|null} childs The children to show.
   * @param {Options|null} [options] Optionally, new STACLayer options for the children. Only applies if `children` are given.
   * @param {boolean} [updateLayers] Whether to update the layers right away.
   * @return {Promise} Resolves when all items are rendered.
   * @api
   */
  async setChildren(childs, options = null, updateLayers = true) {
    const childsIsObj = isObject(childs);
    if (childsIsObj && childs.isItemCollection) {
      this.children_ = childs.getAll();
    } else if (childsIsObj && childs.isCollectionCollection) {
      this.children_ = childs.getAll();
    } else if (childsIsObj && childs.type === 'FeatureCollection') {
      this.children_ = create(childs, !this.disableMigration_).getAll();
    } else if (Array.isArray(childs)) {
      this.children_ = childs.map((child) => {
        if (child.isSTAC) {
          return child;
        }
        return create(child, !this.disableMigration_);
      });
    } else {
      this.children_ = null; // Invalid input
    }
    if (this.children_ && this.children_.length === 0) {
      this.children_ = null;
    }
    if (this.children_ && isObject(options)) {
      this.childrenOptions_ = options;
    }
    if (updateLayers) {
      await this.updateLayers();
    }
  }

  /**
   * Get the STAC object.
   *
   * @return {STAC|Asset} The STAC object.
   * @api
   */
  getData() {
    return this.get('stac');
  }

  /**
   * Get the children STAC entities.
   *
   * @return {Array<STAC>} The STAC child entities.
   * @api
   */
  getChildren() {
    return this.children_;
  }

  /**
   * Get the assets and web map links requested to be shown.
   *
   * @return {Array<Asset|Link>|null} The data sources.
   * @api
   */
  getDataSources() {
    return this.dataSources_;
  }

  /**
   * Get the STAC assets requested to be shown.
   *
   * @return {Array<Asset>|null} The STAC assets.
   * @deprecated Use `getDataSources` instead.
   * @api
   */
  getAssets() {
    if (!this.dataSources_) {
      return null;
    }
    return this.dataSources_.filter((source) => source?.isAsset);
  }

  /**
   * Get the extent of the layer.
   * If `displayFootprint` is set to `false`, the extent is always returned in
   * EPSG:4326 instead of the map projection. Make sure to transform it with the
   * ol.proj.transformExtent function if needed.
   *
   * For STAC entities without spatial extent (e.g. Catalogs), the extent is derived from
   * the bounds that the shown web map links declare (PMTiles, TileJSON, WMTS), if available.
   * Returns `undefined` if no extent is known or the layer is not added to a map.
   *
   * @return {Extent|undefined} The layer extent.
   * @api
   */
  getExtent() {
    if (!this.map_) {
      return;
    }

    const view = this.map_.getView();
    if (!view) {
      return;
    }

    // todo: In general it might be better to get the actual extent of the layers/sources.
    // Unfortunately, the extent is requested before it is available
    // at least for the footprint layer due to the use of the GeoJSON loader.
    // So we stick to the bounding box of the STAC entity for now,
    // which sometimes is too small.
    // See https://github.com/radiantearth/stac-browser/issues/634 for details.

    let bbox;
    const data = this.getData();
    if (data) {
      bbox = data.getBoundingBox();
    }

    const items = this.getChildren();
    if (items) {
      const bboxes = items.map((item) => item.getBoundingBox());
      bbox = unionBoundingBox(bboxes);
    }

    if (!data?.getBoundingBox()) {
      bbox = unionBoundingBox([bbox, ...this.getLayerBounds_()]);
    }

    if (bbox) {
      return toOlExtent(bbox, view.getProjection());
    }
  }

  /**
   * @return {Array<Array<number>>} The bounding boxes (WGS84) that the shown web map link layers declare,
   * including the layers of the children.
   * @private
   */
  getLayerBounds_() {
    const bounds = [];
    for (const layer of this.getLayers().getArray()) {
      if (layer instanceof STACLayer) {
        bounds.push(...layer.getLayerBounds_());
      } else if (this.layerBounds_.has(layer)) {
        bounds.push(this.layerBounds_.get(layer));
      }
    }
    return bounds;
  }

  /**
   * Clean up.
   */
  disposeInternal() {
    this.abortController_.abort();
    super.disposeInternal();
  }

  getLayerState() {
    const state = super.getLayerState();
    // Fixes the issue that the view is clipped based on the extent of the layer.
    // The extent is usually the bbox, but sometimes there are even items outside of the bbox.
    // See https://github.com/radiantearth/stac-browser/issues/634 for details.
    state.extent = undefined;
    return state;
  }

  /**
   * Get the attributions of the STAC entity assigned to this layer.
   *
   * @return {Array<string>} Attributions for this layer.
   * @api
   */
  getAttributions() {
    const attribution = this.getAttributionFor_(this.getData());
    return attribution ? [attribution] : [];
  }

  /**
   * Get the layer source.
   * @return {SourceType|null} The layer source (or `null` if not yet set).
   */
  getSource() {
    return null;
  }

  /**
   * Gets the WMTS capabilities from the given web-map-links URL.
   * @param {string} url Base URL for the WMTS
   * @param {Link} link The web map link the request is made for.
   * @param {string} [encoding] The request encoding, either `kvp` (default) or `rest`.
   * @param {number} [maxBytes] The maximum size of the document.
   * @return {Promise<Object|null>} Resolves with the WMTS Capabilities object,
   * `null` if it can't be loaded or exceeds `maxBytes`.
   * @private
   */
  async getWmtsCapabilities_(url, link, encoding = 'kvp', maxBytes = Infinity) {
    try {
      const urlObj = new URL(url);
      if (encoding !== 'rest') {
        urlObj.searchParams.set('service', 'wmts');
        urlObj.searchParams.set('request', 'GetCapabilities');
      }
      const response = await this.fetchData_(urlObj.toString(), 'text', link, {
        maxBytes,
      });
      return response === null ? null : new WMTSCapabilities().read(response);
    } catch (_) {
      return null;
    }
  }
}

export default STACLayer;
