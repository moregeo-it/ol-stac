/**
 * @module ol/mapboxStyle
 */
import {PMTilesVectorSource} from 'ol-pmtiles';
import VectorLayer from 'ol/layer/Vector.js';
import VectorTileLayer from 'ol/layer/VectorTile.js';
import VectorTileSource from 'ol/source/VectorTile.js';

/**
 * @typedef {import("ol/source/VectorTile.js").default|import("ol/source/Vector.js").default} Source
 */

/**
 * @typedef {VectorTileLayer|VectorLayer} Layer
 */

/**
 * The media type of Mapbox/MapLibre GL style documents.
 * @type {string}
 */
export const mapboxStyleMediaType = 'application/vnd.mapbox.style+json';

const PMTILES_PROTOCOL = 'pmtiles://';

/**
 * @typedef {Object} LoadOptions
 * @property {Object<string, string>|null} [headers] The HTTP headers to send.
 * @property {AbortSignal} [signal] Aborts the request.
 * @property {function(string):Promise<string|Object>} [request] Requests the style document
 * instead of the Fetch API and resolves with the response body as text (or as parsed JSON).
 * `headers` and `signal` are not used then.
 */

/**
 * @typedef {Object} ApplyOptions
 * @property {string} styleUrl The absolute URL of the style document,
 * which relative URLs in the style (e.g. `pmtiles://../data.pmtiles` or the sprite) are resolved against.
 * @property {string} [source] The id of the style source whose layers are applied.
 * @property {Array<string>} [layers] The ids of the style layers that are applied (all from the same source).
 * @property {string|false} [webfonts=false] The URL template for loading web fonts, see the
 * `webfonts` option of ol-mapbox-style. `false` doesn't load any fonts, which also ignores
 * the `ol:webfonts` metadata of the style.
 * @property {function(string, string):(Request|string|Response|Promise<Request|string|Response>|void)} [transformRequest]
 * Changes the requests made by ol-mapbox-style (e.g. for sprites), see the `transformRequest`
 * option of ol-mapbox-style.
 */

/**
 * @typedef {Object} CreateLayersOptions
 * @property {string} styleUrl The absolute URL of the style document.
 * @property {string|false} [webfonts=false] See {@link module:ol/mapboxStyle~ApplyOptions}.
 * @property {function(string, string):(Request|string|Response|Promise<Request|string|Response>|void)} [transformRequest]
 * See {@link module:ol/mapboxStyle~ApplyOptions}.
 * @property {function(string, string, Object):(Source|null|Promise<Source|null>)} [createSource]
 * Creates the source for the absolute URL of the data (see {@link getSourceUrl}), the id of the style source
 * and the style source. Style sources for which `null` is returned are skipped.
 * Defaults to a `PMTilesVectorSource` for `vector` sources with `pmtiles://` URLs.
 * @property {function(Source, string):(Layer|Promise<Layer>)} [createLayer]
 * Creates the layer for the given source and the id of the style source.
 * Defaults to a decluttered `VectorTileLayer` for vector tile sources and a `VectorLayer` otherwise.
 * @property {function(Error):void} [onError] Called for the sources and styles that can't be created or applied.
 */

/**
 * Checks the basic structure of a Mapbox/MapLibre GL style (version 8).
 * @param {*} glStyle The style.
 * @throws {Error} If the style is invalid.
 */
export function validateStyle(glStyle) {
  if (typeof glStyle !== 'object' || glStyle === null) {
    throw new Error('The style is not an object');
  }
  if (glStyle.version !== 8) {
    throw new Error('Only styles with version 8 are supported');
  }
  if (typeof glStyle.sources !== 'object' || glStyle.sources === null) {
    throw new Error('The style has no sources');
  }
  if (!Array.isArray(glStyle.layers)) {
    throw new Error('The style has no layers');
  }
}

/**
 * Loads and validates a Mapbox/MapLibre GL style document.
 * @param {string} url The URL of the style document.
 * @param {LoadOptions} [options] Options.
 * @return {Promise<Object>} The style.
 */
export async function loadStyle(url, options = {}) {
  let body;
  if (options.request) {
    body = await options.request(url);
  } else {
    const response = await fetch(url, {
      headers: options.headers || undefined,
      signal: options.signal,
    });
    if (!response.ok) {
      throw new Error(`Unexpected response from ${url}: ${response.status}`);
    }
    body = await response.text();
  }
  try {
    if (typeof body === 'string') {
      body = JSON.parse(body);
    }
    validateStyle(body);
  } catch (error) {
    throw new Error(`Invalid style ${url}: ${error.message}`, {cause: error});
  }
  return body;
}

/**
 * Resolves a URL against the style URL, allowing only HTTP(S) URLs.
 * @param {string} url The URL.
 * @param {string} [styleUrl] The absolute URL of the style document.
 * @return {string|null} The absolute URL.
 */
function toHttpUrl(url, styleUrl) {
  try {
    const resolved = new URL(url, styleUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    return resolved.href;
  } catch (_) {
    return null;
  }
}

/**
 * @param {*} url The URL.
 * @return {boolean} Whether the URL uses the `pmtiles://` protocol.
 */
function isPMTilesUrl(url) {
  return (
    typeof url === 'string' &&
    url.slice(0, PMTILES_PROTOCOL.length).toLowerCase() === PMTILES_PROTOCOL
  );
}

/**
 * Resolves the URL of a source that references a PMTiles archive
 * (`pmtiles://` followed by an absolute URL or a URL relative to the style document).
 * @param {string} url The URL of the style source, e.g. `pmtiles://../data.pmtiles`.
 * @param {string} [styleUrl] The absolute URL of the style document.
 * @return {string|null} The absolute HTTP(S) URL of the archive, or `null` if the URL
 * doesn't use the `pmtiles://` protocol or can't be resolved.
 */
export function resolvePMTilesUrl(url, styleUrl) {
  if (!isPMTilesUrl(url)) {
    return null;
  }
  return toHttpUrl(url.slice(PMTILES_PROTOCOL.length), styleUrl);
}

/**
 * Returns the absolute URL of the data that a `vector` or `geojson` source of a style references:
 * the `url` of `vector` sources (a TileJSON document or, with `pmtiles://`, a PMTiles archive)
 * and the `data` of `geojson` sources, if it is a URL.
 * The `pmtiles://` protocol is removed and relative URLs are resolved against the style URL.
 * @param {Object} glSource The style source.
 * @param {string} [styleUrl] The absolute URL of the style document.
 * @return {string|null} The absolute HTTP(S) URL, or `null` for other sources.
 */
export function getSourceUrl(glSource, styleUrl) {
  let url;
  if (glSource?.type === 'vector') {
    url = glSource.url;
  } else if (glSource?.type === 'geojson') {
    url = glSource.data;
  }
  if (typeof url !== 'string') {
    return null;
  }
  if (isPMTilesUrl(url)) {
    url = url.slice(PMTILES_PROTOCOL.length);
  }
  return toHttpUrl(url, styleUrl);
}

/**
 * Normalizes a URL for comparisons.
 * @param {string} url The URL.
 * @return {string|null} The normalized URL.
 */
function normalizeUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.href;
  } catch (_) {
    return null;
  }
}

/**
 * Checks whether two absolute URLs reference the same resource (ignoring the fragment).
 * @param {string} a The first URL.
 * @param {string} b The second URL.
 * @return {boolean} Whether the URLs are the same.
 */
export function isSameUrl(a, b) {
  const normalized = normalizeUrl(a);
  return normalized !== null && normalized === normalizeUrl(b);
}

/**
 * Finds the source of the style that references the data at the given URL, see {@link getSourceUrl}.
 * @param {Object} glStyle The style.
 * @param {string} styleUrl The absolute URL of the style document.
 * @param {string} url The absolute URL of the data.
 * @param {string} [type] The type of the source (`vector` or `geojson`), any type by default.
 * @return {string|null} The source id, or `null` if no source references the data.
 */
export function findSource(glStyle, styleUrl, url, type) {
  for (const id in glStyle.sources) {
    const glSource = glStyle.sources[id];
    if (type && glSource?.type !== type) {
      continue;
    }
    const sourceUrl = getSourceUrl(glSource, styleUrl);
    if (sourceUrl && isSameUrl(sourceUrl, url)) {
      return id;
    }
  }
  return null;
}

const REF_PROPERTIES = [
  'type',
  'source',
  'source-layer',
  'minzoom',
  'maxzoom',
  'filter',
  'layout',
];

/**
 * Copies the properties that layers with `ref` inherit from the referenced layer.
 * @param {Array<Object>} layers The style layers.
 * @return {Array<Object>} The layers.
 */
function derefLayers(layers) {
  const byId = new Map(
    layers.filter(Boolean).map((glLayer) => [glLayer.id, glLayer]),
  );
  return layers.map((glLayer) => {
    const ref = glLayer?.ref && byId.get(glLayer.ref);
    if (!ref) {
      return glLayer;
    }
    const resolved = Object.assign({}, glLayer);
    for (const key of REF_PROPERTIES) {
      if (!(key in resolved) && key in ref) {
        resolved[key] = ref[key];
      }
    }
    return resolved;
  });
}

/**
 * Groups consecutive style layers that use the same source, so that the
 * rendering order of the style is kept (like ol-mapbox-style's `apply` does).
 * Layers without source (e.g. `background`) are skipped, layers with `ref` use the source of the referenced layer.
 * @param {Object} glStyle The style.
 * @return {Array<{source: string, layers: Array<string>}>} The groups.
 */
export function getLayerGroups(glStyle) {
  const groups = [];
  let current = null;
  for (const glLayer of derefLayers(glStyle.layers)) {
    const source = glLayer?.source;
    if (typeof source !== 'string') {
      continue;
    }
    if (!current || current.source !== source) {
      current = {source, layers: []};
      groups.push(current);
    }
    current.layers.push(glLayer.id);
  }
  return groups;
}

/**
 * Resolves layers with `ref` and removes the web fonts location from the style metadata
 * unless web fonts are enabled.
 * @param {Object} glStyle The style.
 * @param {string|false} webfonts The `webfonts` option.
 * @return {Object} The style to apply.
 */
function prepareStyle(glStyle, webfonts) {
  const style = Object.assign({}, glStyle);
  if (Array.isArray(glStyle.layers)) {
    // ol-mapbox-style reads the source of the first layer that is applied, which may have `ref`
    style.layers = derefLayers(glStyle.layers);
  }
  if (webfonts === false && glStyle.metadata?.['ol:webfonts']) {
    style.metadata = Object.assign({}, glStyle.metadata);
    delete style.metadata['ol:webfonts'];
  }
  return style;
}

/**
 * @param {Layer} layer The layer.
 * @param {Object} glStyle The prepared style.
 * @param {ApplyOptions} options Options.
 * @return {Promise<void>} Resolves once the style is applied.
 */
async function applyPreparedStyle(layer, glStyle, options) {
  const olms = await import('ol-mapbox-style');
  const previous = layer.getStyle();
  try {
    await olms.applyStyle(layer, glStyle, {
      source: options.layers ? undefined : options.source,
      layers: options.layers,
      updateSource: false,
      styleUrl: options.styleUrl,
      webfonts: options.webfonts ?? false,
      transformRequest: options.transformRequest,
    });
  } catch (error) {
    layer.setStyle(previous);
    throw error;
  }
}

/**
 * Applies the layers of a Mapbox/MapLibre GL style to an existing vector tile layer,
 * without changing the source of the layer. ol-mapbox-style is loaded on demand.
 * If the style can't be applied, the previous style of the layer is restored.
 * @param {Layer} layer The layer.
 * @param {Object} glStyle The style.
 * @param {ApplyOptions} options Options.
 * @return {Promise<void>} Resolves once the style is applied.
 */
export async function applyStyle(layer, glStyle, options) {
  await applyPreparedStyle(
    layer,
    prepareStyle(glStyle, options.webfonts ?? false),
    options,
  );
}

/**
 * Creates the layers for a Mapbox/MapLibre GL style, one layer for each group of consecutive
 * style layers with the same source. The sources are created through `createSource`,
 * sources that it doesn't create are skipped. If the style can't be applied to a layer,
 * the layer is kept with its default style and the error is reported through `onError`.
 * @param {Object} glStyle The style.
 * @param {CreateLayersOptions} options Options.
 * @return {Promise<Array<Layer>>} The layers, in rendering order.
 */
export async function createLayers(glStyle, options) {
  const onError = options.onError || (() => {});
  const webfonts = options.webfonts ?? false;
  const style = prepareStyle(glStyle, webfonts);
  const createSource =
    options.createSource ||
    ((url, id, glSource) =>
      isPMTilesUrl(glSource.url) ? new PMTilesVectorSource({url}) : null);
  const createLayer =
    options.createLayer ||
    ((source) =>
      source instanceof VectorTileSource
        ? new VectorTileLayer({source, declutter: true})
        : new VectorLayer({source}));

  /** @type {Map<string, Promise<Source|null>>} */
  const sources = new Map();
  const getSource = (id) => {
    if (!sources.has(id)) {
      const glSource = glStyle.sources[id];
      const url = getSourceUrl(glSource, options.styleUrl);
      sources.set(
        id,
        url
          ? Promise.resolve()
              .then(() => createSource(url, id, glSource))
              .catch((error) => {
                onError(error);
                return null;
              })
          : Promise.resolve(null),
      );
    }
    return sources.get(id);
  };

  const layers = await Promise.all(
    getLayerGroups(glStyle).map(async (group) => {
      const source = await getSource(group.source);
      if (!source) {
        return null;
      }
      let layer;
      try {
        layer = await createLayer(source, group.source);
      } catch (error) {
        onError(error);
        return null;
      }
      try {
        await applyPreparedStyle(layer, style, {
          styleUrl: options.styleUrl,
          layers: group.layers,
          webfonts,
          transformRequest: options.transformRequest,
        });
      } catch (error) {
        onError(error);
      }
      return layer;
    }),
  );
  return layers.filter((layer) => layer !== null);
}
