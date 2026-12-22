/**
 * @module ol/featureloader/geopackage/reader
 */
import Feature from 'ol/Feature.js';
import WKB from 'ol/format/WKB.js';
import RangeClient from '../range/RangeClient.js';
import GeoPackage from './GeoPackage.js';
import HttpReader from './HttpReader.js';

// Sample keys combine the node number and its level, which can't exceed this
const MAX_LEVELS = 64;

/**
 * @typedef {import("ol/extent.js").Extent} Extent
 */

/**
 * @typedef {Object} Options
 * @property {string} [table] The name of the feature table, defaults to the first feature table.
 */

/**
 * @typedef {Object} Table
 * @property {string} name The name of the table.
 * @property {string|null} title The human-readable identifier of the table, if given.
 */

/**
 * Information about the data, plus the feature tables of the GeoPackage.
 * @typedef {import("../range/reader.js").ReaderInfo & {table: string, tables: Array<Table>}} GeoPackageInfo
 */

/**
 * @param {import('./GeoPackage.js').SpatialReferenceSystem|undefined} srs The spatial reference system.
 * @return {import("../range/reader.js").CrsInfo|null} The coordinate reference system.
 */
function toCrsInfo(srs) {
  if (!srs) {
    return null;
  }
  if (srs.srsId === 0) {
    return {code: 'EPSG:4326'};
  }
  if (srs.srsId === -1) {
    // Undefined Cartesian coordinates
    return {};
  }
  const org = (srs.organization || '').toUpperCase();
  const code =
    org && org !== 'NONE' && srs.organizationCoordsysId > 0
      ? `${org}:${srs.organizationCoordsysId}`
      : undefined;
  const definition = [srs.definition, srs.definition12063].find(
    (def) => def && def !== 'undefined',
  );
  return {code, definition};
}

/**
 * Reads the features of a GeoPackage table through HTTP range requests
 * and the RTree spatial index of the table.
 *
 * Only the main database file is read: for databases in WAL mode, changes that are not
 * checkpointed yet are not visible.
 */
export default class GeoPackageReader {
  /**
   * @param {HttpReader} pages The page reader.
   * @param {import('./GeoPackage.js').FeatureTable} table The feature table.
   * @param {GeoPackageInfo} info Information about the data.
   */
  constructor(pages, table, info) {
    /**
     * @type {HttpReader}
     * @private
     */
    this.pages_ = pages;

    /**
     * @type {import('./GeoPackage.js').FeatureTable}
     * @private
     */
    this.table_ = table;

    /**
     * @type {GeoPackageInfo}
     */
    this.info = info;

    /**
     * @type {import("../range/reader.js").ReadStats}
     */
    this.stats = pages.stats;

    /**
     * @type {WKB}
     * @private
     */
    this.wkb_ = new WKB();
  }

  /**
   * @param {string} url The URL.
   * @param {import("../range/reader.js").OpenOptions & Options} [options] Options.
   * @return {Promise<GeoPackageReader>} The reader.
   */
  static async open(url, options = {}) {
    const client = new RangeClient(url, {
      headers: options.headers,
      // The page reader has its own cache
      maxCacheBytes: 0,
    });
    const pages = new HttpReader(client);
    const geopackage = await GeoPackage.open(pages, options.signal);
    const table = await geopackage.getFeatureTable(
      options.table,
      options.signal,
    );
    const extent = await table.getExtent(options.signal);
    const columns = table.table.columns.filter(
      (column, index) =>
        index !== table.table.rowidColumn &&
        !column.virtual &&
        column.name !== table.geometryColumn,
    );
    return new GeoPackageReader(pages, table, {
      crs: toCrsInfo(geopackage.spatialReferenceSystems.get(table.srsId)),
      extent: /** @type {Extent|null} */ (extent),
      count: null,
      indexed: table.hasSpatialIndex(),
      schema: columns.map((column) => ({name: column.name, type: column.type})),
      table: table.name,
      tables: geopackage.getFeatureContents().map((content) => ({
        name: content.tableName,
        title: content.identifier,
      })),
    });
  }

  /**
   * @param {Array<import('./GeoPackage.js').Feature>} rows The rows.
   * @return {Array<Feature>} The features in the coordinate reference system of the data.
   * @private
   */
  toFeatures_(rows) {
    return rows.map((row) => {
      const feature = new Feature();
      feature.setId(row.id);
      feature.setProperties(row.properties, true);
      if (row.geometry && !row.geometry.empty) {
        try {
          feature.setGeometry(
            /** @type {import("ol/geom/Geometry.js").default} */ (
              this.wkb_.readGeometry(row.geometry.wkb)
            ),
          );
        } catch (_) {
          // Unsupported geometry types (e.g. curves) are shown without geometry
        }
      }
      return feature;
    });
  }

  /**
   * Searches the spatial index.
   * @param {Extent} extent The extent in the coordinate reference system of the data.
   * @param {{signal?: AbortSignal, maxEstimate: number, maxCells?: number}} options Options.
   * @return {Promise<import("../range/reader.js").SearchResult>} The result, the hits are `[id]`.
   */
  async search(extent, options) {
    const result = await this.table_.search(extent, options);
    return {
      hits: result.ids.map((id) => [id]),
      estimate: result.estimate,
      skipped: result.skipped,
      cells: result.cells?.map((cell) => ({
        extent: /** @type {Extent} */ (cell.extent),
        count: cell.count,
        exact: false,
        sample: cell.node * MAX_LEVELS + cell.level,
      })),
    };
  }

  /**
   * Reads the features of hits.
   * @param {Array<Array<number>>} hits The hits.
   * @param {{signal?: AbortSignal}} options Options.
   * @return {Promise<Array<Feature>>} The features.
   */
  read(hits, options) {
    return this.readIds(
      hits.map((hit) => hit[0]),
      options,
    );
  }

  /**
   * Reads features by their ids.
   * @param {Array<number>} ids The ids.
   * @param {{signal?: AbortSignal}} options Options.
   * @return {Promise<Array<Feature>>} The features.
   */
  async readIds(ids, options) {
    return this.toFeatures_(await this.table_.getFeatures(ids, options.signal));
  }

  /**
   * Reads the first feature below each of the RTree nodes that the sample keys refer to.
   * @param {Array<number>} keys The sample keys of the cells.
   * @param {{signal?: AbortSignal}} options Options.
   * @return {Promise<Array<Array<*>>>} Pairs of key and feature.
   */
  async readSamples(keys, options) {
    const ids = await this.table_.firstIds(
      keys.map((key) => ({
        node: Math.floor(key / MAX_LEVELS),
        level: key % MAX_LEVELS,
      })),
      options.signal,
    );
    const found = [...new Set(ids.filter((id) => id !== undefined))];
    const features = await this.readIds(
      found.sort((a, b) => a - b),
      options,
    );
    const byId = new Map(features.map((feature) => [feature.getId(), feature]));
    return keys
      .map((key, i) => [key, byId.get(ids[i])])
      .filter((sample) => sample[1]);
  }

  /**
   * Reads all features, if within the limits.
   * @param {import("../range/reader.js").ScanOptions} options Options.
   * @return {Promise<Array<Feature>|null>} The features, `null` if a limit is reached.
   */
  async scan(options) {
    const bytes = this.stats.bytes;
    const requests = this.stats.requests;
    const rows = [];
    for await (const row of this.table_.scan(options.signal)) {
      if (
        rows.length >= options.maxFeatures ||
        this.stats.bytes - bytes > options.maxBytes ||
        this.stats.requests - requests > options.maxRequests
      ) {
        return null;
      }
      rows.push(row);
    }
    return this.toFeatures_(rows);
  }

  /**
   * Summarizes where the data is, with estimated counts.
   * @param {{signal?: AbortSignal, maxCells: number}} options Options.
   * @return {Promise<Array<import("../range/reader.js").OverviewCell>>} The cells.
   */
  async overview(options) {
    const cells = await this.table_.overview(options.maxCells, options.signal);
    return cells.map((cell) => ({
      extent: /** @type {Extent} */ (cell.extent),
      count: cell.count,
      exact: false,
    }));
  }

  /**
   * Releases the cached pages.
   */
  close() {
    this.pages_.clearCache();
  }
}
