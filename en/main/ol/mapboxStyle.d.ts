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
export function validateStyle(glStyle: any): void;
/**
 * Loads and validates a Mapbox/MapLibre GL style document.
 * @param {string} url The URL of the style document.
 * @param {LoadOptions} [options] Options.
 * @return {Promise<Object>} The style.
 */
export function loadStyle(url: string, options?: LoadOptions): Promise<any>;
/**
 * Resolves the URL of a source that references a PMTiles archive
 * (`pmtiles://` followed by an absolute URL or a URL relative to the style document).
 * @param {string} url The URL of the style source, e.g. `pmtiles://../data.pmtiles`.
 * @param {string} [styleUrl] The absolute URL of the style document.
 * @return {string|null} The absolute HTTP(S) URL of the archive, or `null` if the URL
 * doesn't use the `pmtiles://` protocol or can't be resolved.
 */
export function resolvePMTilesUrl(url: string, styleUrl?: string): string | null;
/**
 * Returns the absolute URL of the data that a `vector` or `geojson` source of a style references:
 * the `url` of `vector` sources (a TileJSON document or, with `pmtiles://`, a PMTiles archive)
 * and the `data` of `geojson` sources, if it is a URL.
 * The `pmtiles://` protocol is removed and relative URLs are resolved against the style URL.
 * @param {Object} glSource The style source.
 * @param {string} [styleUrl] The absolute URL of the style document.
 * @return {string|null} The absolute HTTP(S) URL, or `null` for other sources.
 */
export function getSourceUrl(glSource: any, styleUrl?: string): string | null;
/**
 * Checks whether two absolute URLs reference the same resource (ignoring the fragment).
 * @param {string} a The first URL.
 * @param {string} b The second URL.
 * @return {boolean} Whether the URLs are the same.
 */
export function isSameUrl(a: string, b: string): boolean;
/**
 * Finds the source of the style that references the data at the given URL, see {@link getSourceUrl}.
 * @param {Object} glStyle The style.
 * @param {string} styleUrl The absolute URL of the style document.
 * @param {string} url The absolute URL of the data.
 * @param {string} [type] The type of the source (`vector` or `geojson`), any type by default.
 * @return {string|null} The source id, or `null` if no source references the data.
 */
export function findSource(glStyle: any, styleUrl: string, url: string, type?: string): string | null;
/**
 * Returns the ids of the sources that the layers of a style use, in the order in which they are drawn first.
 * Layers with `ref` use the source of the referenced layer.
 * @param {Object} glStyle The style.
 * @return {Array<string>} The source ids.
 */
export function getDrawnSources(glStyle: any): Array<string>;
/**
 * Applies the layers of a Mapbox/MapLibre GL style to an existing vector tile layer,
 * without changing the source of the layer. ol-mapbox-style is loaded on demand.
 * If the style can't be applied, the previous style of the layer is restored.
 * @param {Layer} layer The layer.
 * @param {Object} glStyle The style.
 * @param {ApplyOptions} options Options.
 * @return {Promise<void>} Resolves once the style is applied.
 */
export function applyStyle(layer: Layer, glStyle: any, options: ApplyOptions): Promise<void>;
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
export const mapboxStyleMediaType: string;
export type LoadOptions = {
    /**
     * The HTTP headers to send.
     */
    headers?: {
        [x: string]: string;
    } | null | undefined;
    /**
     * Aborts the request.
     */
    signal?: AbortSignal | undefined;
    /**
     * Requests the style document
     * instead of the Fetch API and resolves with the response body as text (or as parsed JSON).
     * `headers` and `signal` are not used then.
     */
    request?: ((arg0: string) => Promise<string | any>) | undefined;
};
export type ApplyOptions = {
    /**
     * The absolute URL of the style document,
     * which relative URLs in the style (e.g. `pmtiles://../data.pmtiles` or the sprite) are resolved against.
     */
    styleUrl: string;
    /**
     * The id of the style source whose layers are applied.
     */
    source: string;
    /**
     * The URL template for loading web fonts, see the
     * `webfonts` option of ol-mapbox-style. `false` doesn't load any fonts, which also ignores
     * the `ol:webfonts` metadata of the style.
     */
    webfonts?: string | false | undefined;
    /**
     * Changes the requests made by ol-mapbox-style (e.g. for sprites), see the `transformRequest`
     * option of ol-mapbox-style.
     */
    transformRequest?: ((arg0: string, arg1: string) => (Request | string | Response | Promise<Request | string | Response> | void)) | undefined;
};
export type Layer = import("ol/layer/VectorTile.js").default | import("ol/layer/Vector.js").default;
//# sourceMappingURL=mapboxStyle.d.ts.map