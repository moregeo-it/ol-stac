/**
 * @module ol/source/type
 */

/**
 * @typedef {import("ol/source/GeoTIFF.js").Options} GeoTIFFOptions
 * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_GeoTIFF-GeoTIFFSource.html}
 */
/**
 * @typedef {import("./GeoZarr.js").Options} GeoZarrOptions
 */
/**
 * @typedef {import("ol/source/ImageStatic.js").Options} ImageStaticOptions
 * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_ImageStatic-Static.html}
 */
/**
 * @typedef {import("ol/source/TileJSON.js").Options} TileJSONOptions
 * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_TileJSON-TileJSON.html}
 */
/**
 * @typedef {import("ol/source/TileWMS.js").Options} TileWMSOptions
 * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_TileWMS-TileWMS.html}
 */
/**
 * @typedef {import("ol/source/WMTS.js").Options} WMTSOptions
 * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_WMTS-WMTS.html}
 */
/**
 * @typedef {import("ol/source/XYZ.js").Options} XYZOptions
 * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_XYZ-XYZ.html}
 */
/**
 * The options of the FlatGeobuf loader, `attributions` are passed to the vector source.
 * @typedef {import("../featureloader/flatgeobuf.js").Options & {attributions?: import("ol/source/Source.js").AttributionLike}} FlatGeobufOptions
 */
/**
 * The options of the GeoPackage loader, `attributions` are passed to the vector source.
 * @typedef {import("../featureloader/geopackage.js").Options & {attributions?: import("ol/source/Source.js").AttributionLike}} GeoPackageOptions
 */
/**
 * @typedef {FlatGeobufOptions|GeoPackageOptions|GeoTIFFOptions|GeoZarrOptions|ImageStaticOptions|TileJSONOptions|TileWMSOptions|WMTSOptions|XYZOptions|Object<string, *>} SourceOptions
 */

/**
 * @classdesc
 * The source type for `getSourceOptions`.
 * @api
 */
class SourceType {
  /**
   * FlatGeobuf
   * @see {@link https://flatgeobuf.org}
   * @api
   */
  static FlatGeobuf = new SourceType('FlatGeobuf');
  /**
   * GeoPackage (vector features)
   * @see {@link https://www.geopackage.org}
   * @api
   */
  static GeoPackage = new SourceType('GeoPackage');
  /**
   * GeoTiff
   * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_GeoTIFF.html}
   * @api
   */
  static GeoTIFF = new SourceType('GeoTIFF');
  /**
   * GeoZarr
   * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_GeoZarr.html}
   * @api
   */
  static GeoZarr = new SourceType('GeoZarr');
  /**
   * Static Image (`ImageStatic`)
   * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_ImageStatic.html}
   * @api
   */
  static ImageStatic = new SourceType('ImageStatic');
  /**
   * PMTiles.
   * Used before the tile type (raster or vector) has been determined,
   * i.e. `options.url` applies to both raster and vector tiles.
   * Also used for the PMTiles archives that style assets reference, which are vector tiles;
   * the style asset is passed then.
   * @see {@link https://protomaps.com/docs/pmtiles/}
   * @api
   */
  static PMTiles = new SourceType('PMTiles');
  /**
   * PMTilesRaster
   * @see {@link https://protomaps.com/docs/pmtiles/}
   * @deprecated Use {@link SourceType.PMTiles} instead, `getSourceOptions` is
   * called with it before the tile type is known. For backward compatibility,
   * callbacks that leave the options unchanged for {@link SourceType.PMTiles}
   * are still called with this type after the tile type has been determined.
   * This fallback will be removed in 2.0.0.
   * @api
   */
  static PMTilesRaster = new SourceType('PMTilesRaster');
  /**
   * PMTilesVector
   * @see {@link https://protomaps.com/docs/pmtiles/}
   * @deprecated Use {@link SourceType.PMTiles} instead, `getSourceOptions` is
   * called with it before the tile type is known. For backward compatibility,
   * callbacks that leave the options unchanged for {@link SourceType.PMTiles}
   * are still called with this type after the tile type has been determined.
   * This fallback will be removed in 2.0.0.
   * @api
   */
  static PMTilesVector = new SourceType('PMTilesVector');
  /**
   * TileJSON.
   * Used for raster and vector tiles, the tile type is determined from the manifest afterwards.
   * The options are passed to `TileJSON` for raster tiles, vector tiles only use `url`, `tileJSON` and `attributions`.
   * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_TileJSON.html}
   * @api
   */
  static TileJSON = new SourceType('TileJSON');
  /**
   * WMS (`TileWMS`)
   * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_TileWMS.html}
   * @api
   */
  static TileWMS = new SourceType('TileWMS');
  /**
   * WMTS
   * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_WMTS.html}
   * @api
   */
  static WMTS = new SourceType('WMTS');
  /**
   * XYZ
   * @see {@link https://openlayers.org/en/latest/apidoc/module-ol_source_XYZ.html}
   * @api
   */
  static XYZ = new SourceType('XYZ');

  /**
   * Creates a new SourceType.
   * @param {string} name The internal string identifier.
   * @protected
   * @api
   */
  constructor(name) {
    this.name = name;
  }

  /**
   * Converts to a string.
   * @return {string} The internal string identifier.
   * @api
   */
  toString() {
    return this.name;
  }
}

export default SourceType;
