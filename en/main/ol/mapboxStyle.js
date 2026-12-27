/**
 * @module ol/mapboxStyle
 */
/**
 * @typedef {import("ol/layer/VectorTile.js").default|import("ol/layer/Vector.js").default} Layer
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
 * @property {string} source The id of the style source whose layers are applied.
 * @property {string|false} [webfonts=false] The URL template for loading web fonts, see the
 * `webfonts` option of ol-mapbox-style. `false` doesn't load any fonts, which also ignores
 * the `ol:webfonts` metadata of the style.
 * @property {function(string, string):(Request|string|Response|Promise<Request|string|Response>|void)} [transformRequest]
 * Changes the requests made by ol-mapbox-style (e.g. for sprites), see the `transformRequest`
 * option of ol-mapbox-style.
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
    }
    else {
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
    }
    catch (error) {
        throw new Error(`Invalid style ${url}: ${error.message}`, { cause: error });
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
    }
    catch (_) {
        return null;
    }
}
/**
 * @param {*} url The URL.
 * @return {boolean} Whether the URL uses the `pmtiles://` protocol.
 */
function isPMTilesUrl(url) {
    return (typeof url === 'string' &&
        url.slice(0, PMTILES_PROTOCOL.length).toLowerCase() === PMTILES_PROTOCOL);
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
    if ((glSource === null || glSource === void 0 ? void 0 : glSource.type) === 'vector') {
        url = glSource.url;
    }
    else if ((glSource === null || glSource === void 0 ? void 0 : glSource.type) === 'geojson') {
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
    }
    catch (_) {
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
        if (type && (glSource === null || glSource === void 0 ? void 0 : glSource.type) !== type) {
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
    const byId = new Map(layers.filter(Boolean).map((glLayer) => [glLayer.id, glLayer]));
    return layers.map((glLayer) => {
        const ref = (glLayer === null || glLayer === void 0 ? void 0 : glLayer.ref) && byId.get(glLayer.ref);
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
 * Returns the ids of the sources that the layers of a style use, in the order in which they are drawn first.
 * Layers with `ref` use the source of the referenced layer.
 * @param {Object} glStyle The style.
 * @return {Array<string>} The source ids.
 */
export function getDrawnSources(glStyle) {
    var _a;
    const ids = [];
    for (const glLayer of derefLayers(glStyle.layers || [])) {
        const id = glLayer === null || glLayer === void 0 ? void 0 : glLayer.source;
        if (typeof id === 'string' && ((_a = glStyle.sources) === null || _a === void 0 ? void 0 : _a[id]) && !ids.includes(id)) {
            ids.push(id);
        }
    }
    return ids;
}
/**
 * Resolves layers with `ref` and removes the web fonts location from the style metadata
 * unless web fonts are enabled.
 * @param {Object} glStyle The style.
 * @param {string|false} webfonts The `webfonts` option.
 * @return {Object} The style to apply.
 */
function prepareStyle(glStyle, webfonts) {
    var _a;
    const style = Object.assign({}, glStyle);
    if (Array.isArray(glStyle.layers)) {
        // ol-mapbox-style reads the source of the first layer that is applied, which may have `ref`
        style.layers = derefLayers(glStyle.layers);
    }
    if (webfonts === false && ((_a = glStyle.metadata) === null || _a === void 0 ? void 0 : _a['ol:webfonts'])) {
        style.metadata = Object.assign({}, glStyle.metadata);
        delete style.metadata['ol:webfonts'];
    }
    return style;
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
    var _a;
    const webfonts = (_a = options.webfonts) !== null && _a !== void 0 ? _a : false;
    const olms = await import('ol-mapbox-style');
    const previous = layer.getStyle();
    try {
        await olms.applyStyle(layer, prepareStyle(glStyle, webfonts), {
            source: options.source,
            updateSource: false,
            styleUrl: options.styleUrl,
            webfonts,
            transformRequest: options.transformRequest,
        });
    }
    catch (error) {
        layer.setStyle(previous);
        throw error;
    }
}
//# sourceMappingURL=mapboxStyle.js.map