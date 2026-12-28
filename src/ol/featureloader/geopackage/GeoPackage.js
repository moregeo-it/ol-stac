/**
 * @module ol/featureloader/geopackage/GeoPackage
 */
import Database from './Database.js';

/**
 * @typedef {import('./Database.js').Value} Value
 */

/**
 * @typedef {Object} Content
 * @property {string} tableName The table name.
 * @property {string} dataType The data type, e.g. `features` or `tiles`.
 * @property {string|null} identifier A human-readable identifier.
 * @property {string|null} description A description.
 * @property {Array<number>|null} extent The extent `[minX, minY, maxX, maxY]` in the SRS of the content, if given.
 * @property {number|null} srsId The id of the spatial reference system.
 */

/**
 * @typedef {Object} SpatialReferenceSystem
 * @property {number} srsId The id.
 * @property {string|null} name The name.
 * @property {string|null} organization The defining organization, e.g. `EPSG`.
 * @property {number|null} organizationCoordsysId The id assigned by the organization.
 * @property {string|null} definition The WKT definition (or `undefined`).
 * @property {string|null} definition12063 The WKT2 definition, if the CRS WKT extension is used.
 */

/**
 * @typedef {Object} Geometry
 * @property {number} srsId The id of the spatial reference system.
 * @property {Array<number>|null} envelope The envelope `[minX, maxX, minY, maxY, ...]`, if stored.
 * @property {boolean} empty Whether the geometry is empty.
 * @property {Uint8Array} wkb The geometry as Well-Known Binary.
 */

/**
 * @typedef {Object} Feature
 * @property {number} id The feature id (rowid).
 * @property {Geometry|null} geometry The geometry.
 * @property {Object<string, Value|boolean>} properties The other columns.
 */

/**
 * @typedef {Object} Cell
 * @property {Array<number>} extent The extent `[minX, minY, maxX, maxY]` of an RTree node.
 * @property {number} count The estimated number of features in the node.
 */

/**
 * @typedef {Object} SearchResult
 * @property {Array<number>} ids The ids of the features whose bounding boxes intersect the extent,
 * empty if skipped.
 * @property {number} estimate The (estimated) number of features in the extent.
 * @property {boolean} skipped Whether the search was skipped as the estimate exceeded the limit.
 * @property {Array<Cell>} [cells] The RTree nodes where the search stopped, if skipped.
 */

/**
 * @typedef {Object} NodeLevel
 * @property {number} depth The depth of the tree, only stored in the root node (1).
 * @property {number} nodes The number of nodes that were read.
 * @property {Array<{box: Array<number>, id: number}>} entries The entries of the nodes:
 * child nodes, or features for leaves.
 */

/**
 * Parses a GeoPackage geometry blob (GeoPackageBinary header followed by WKB).
 * @param {Uint8Array} blob The blob.
 * @return {Geometry} The geometry.
 */
export function parseGeometry(blob) {
  if (blob.length < 8 || blob[0] !== 0x47 || blob[1] !== 0x50) {
    throw new Error('Invalid GeoPackage geometry');
  }
  const flags = blob[3];
  if (flags & 0x20) {
    throw new Error('Extended GeoPackage geometries are not supported');
  }
  const littleEndian = (flags & 1) === 1;
  const envelopeType = (flags >> 1) & 7;
  const envelopeLength = [0, 4, 6, 6, 8][envelopeType];
  if (envelopeLength === undefined) {
    throw new Error(`Invalid envelope indicator ${envelopeType}`);
  }
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const srsId = view.getInt32(4, littleEndian);
  let envelope = null;
  if (envelopeLength > 0) {
    envelope = [];
    for (let i = 0; i < envelopeLength; i++) {
      envelope.push(view.getFloat64(8 + i * 8, littleEndian));
    }
  }
  return {
    srsId,
    envelope,
    empty: (flags & 0x10) !== 0,
    wkb: blob.subarray(8 + envelopeLength * 8),
  };
}

/**
 * @param {Array<number>} a An extent.
 * @param {Array<number>} b Another extent.
 * @return {boolean} Whether the extents intersect.
 */
function intersects(a, b) {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

/**
 * @classdesc
 * A table with features in a GeoPackage.
 */
export class FeatureTable {
  /**
   * @param {Database} db The database.
   * @param {import('./Database.js').Table} table The table.
   * @param {string} geometryColumn The geometry column.
   * @param {Content} content The entry in `gpkg_contents`.
   * @param {Object<string, *>} geometryInfo The entry in `gpkg_geometry_columns`.
   * @param {import('./Database.js').Table|null} rtreeNodes The RTree node table, if indexed.
   */
  constructor(db, table, geometryColumn, content, geometryInfo, rtreeNodes) {
    /**
     * @type {Database}
     * @private
     */
    this.db_ = db;

    /**
     * @type {import('./Database.js').Table}
     */
    this.table = table;

    /**
     * @type {string}
     */
    this.name = table.name;

    /**
     * @type {string}
     */
    this.geometryColumn = geometryColumn;

    /**
     * @type {string}
     */
    this.geometryType = String(geometryInfo.geometry_type_name || 'GEOMETRY');

    /**
     * @type {number|null}
     */
    this.srsId =
      typeof geometryInfo.srs_id === 'number'
        ? geometryInfo.srs_id
        : content.srsId;

    /**
     * @type {Content}
     */
    this.content = content;

    /**
     * @type {import('./Database.js').Table|null}
     * @private
     */
    this.rtreeNodes_ = rtreeNodes;
  }

  /**
   * @return {boolean} Whether the table has an RTree spatial index.
   */
  hasSpatialIndex() {
    return this.rtreeNodes_ !== null;
  }

  /**
   * Returns the extent from `gpkg_contents` or, if not given, from the spatial index.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Array<number>|null>} The extent `[minX, minY, maxX, maxY]`, if known.
   */
  async getExtent(signal) {
    if (this.content.extent) {
      return this.content.extent;
    }
    const view = await this.readRoot_(signal);
    if (!view) {
      return null;
    }
    const extent = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0, pos = 4; i < view.getUint16(2); i++, pos += 24) {
      extent[0] = Math.min(extent[0], view.getFloat32(pos + 8));
      extent[2] = Math.max(extent[2], view.getFloat32(pos + 12));
      extent[1] = Math.min(extent[1], view.getFloat32(pos + 16));
      extent[3] = Math.max(extent[3], view.getFloat32(pos + 20));
    }
    return extent[0] <= extent[2] ? extent : null;
  }

  /**
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<boolean>} Whether the spatial index has no entries, `false` without spatial index.
   */
  async isEmpty(signal) {
    const view = await this.readRoot_(signal);
    return view !== null && view.getUint16(2) === 0;
  }

  /**
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<DataView|null>} The root node of the spatial index, if any.
   * @private
   */
  async readRoot_(signal) {
    if (!this.rtreeNodes_) {
      return null;
    }
    const rows = await this.db_.getRows(this.rtreeNodes_.rootPage, [1], signal);
    const blob = rows.get(1)?.[1];
    if (!(blob instanceof Uint8Array)) {
      return null;
    }
    return new DataView(blob.buffer, blob.byteOffset, blob.length);
  }

  /**
   * Reads RTree nodes.
   * @param {Array<number>} nodes The node numbers.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<NodeLevel>} The entries of the nodes.
   * @private
   */
  async readNodes_(nodes, signal) {
    const rows = await this.db_.getRows(
      this.rtreeNodes_.rootPage,
      nodes,
      signal,
    );
    let depth = 0;
    const entries = [];
    for (const nodeno of nodes) {
      const blob = rows.get(nodeno)?.[1];
      if (!(blob instanceof Uint8Array)) {
        continue;
      }
      const view = new DataView(blob.buffer, blob.byteOffset, blob.length);
      if (nodeno === 1) {
        depth = view.getUint16(0);
      }
      for (let i = 0, pos = 4; i < view.getUint16(2); i++, pos += 24) {
        entries.push({
          box: [
            view.getFloat32(pos + 8),
            view.getFloat32(pos + 16),
            view.getFloat32(pos + 12),
            view.getFloat32(pos + 20),
          ],
          id: Number(view.getBigInt64(pos)),
        });
      }
    }
    return {depth, nodes: nodes.length, entries};
  }

  /**
   * Finds the ids of the features whose bounding boxes intersect the extent,
   * using the RTree spatial index. The tree is traversed level by level.
   * After each level, the number of features is estimated from the fill of the
   * nodes and the overlap with the extent. If it exceeds `maxEstimate`, the search
   * stops and returns the nodes where it stopped, refined while there are at most
   * `maxCells` of them and they are above the leaves.
   * @param {Array<number>} extent The extent `[minX, minY, maxX, maxY]` in the SRS of the table.
   * @param {{signal?: AbortSignal, maxEstimate?: number, maxCells?: number}} [options] Options.
   * @return {Promise<SearchResult>} The result.
   */
  async search(extent, options = {}) {
    if (!this.rtreeNodes_) {
      throw new Error(`Table ${this.name} has no spatial index`);
    }
    const maxEstimate = options.maxEstimate ?? Infinity;
    const ids = [];
    let nodes = [1];
    for (let level = -1; nodes.length > 0; level--) {
      const {
        depth,
        nodes: count,
        entries,
      } = await this.readNodes_(nodes, options.signal);
      if (level < 0) {
        level = depth;
      }
      const next = [];
      /** @type {Array<Cell>} */
      const cells = [];
      // Underestimates for the root, which is usually less filled than other nodes
      const fill = entries.length / Math.max(1, count);
      const perEntry = fill ** level;
      let estimate = 0;
      for (const {box, id} of entries) {
        if (!intersects(box, extent)) {
          continue;
        }
        if (level === 0) {
          ids.push(id);
          continue;
        }
        next.push(id);
        cells.push({extent: box, count: Math.max(1, Math.round(perEntry))});
        const area = (box[2] - box[0]) * (box[3] - box[1]);
        if (area > 0) {
          const w = Math.min(box[2], extent[2]) - Math.max(box[0], extent[0]);
          const h = Math.min(box[3], extent[3]) - Math.max(box[1], extent[1]);
          estimate += Math.min(1, (w * h) / area) * perEntry;
        } else {
          estimate += perEntry;
        }
      }
      if (level > 0 && estimate > maxEstimate) {
        // The next level has about `fill` cells per node
        if (level > 1 && next.length * fill <= (options.maxCells || 0)) {
          nodes = next.sort((a, b) => a - b);
          continue;
        }
        return {ids: [], estimate, skipped: true, cells};
      }
      nodes = next.sort((a, b) => a - b);
    }
    return {ids, estimate: ids.length, skipped: false};
  }

  /**
   * Summarizes where the features are: the entries of the deepest RTree level
   * with at most about `maxCells` entries, with estimated counts.
   * @param {number} maxCells The maximum number of cells.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Array<Cell>>} The cells, empty without spatial index.
   */
  async overview(maxCells, signal) {
    if (!this.rtreeNodes_) {
      return [];
    }
    let nodes = [1];
    for (let level = -1; ; level--) {
      const {
        depth,
        nodes: count,
        entries,
      } = await this.readNodes_(nodes, signal);
      if (level < 0) {
        level = depth;
      }
      const fill = entries.length / Math.max(1, count);
      if (level > 1 && entries.length * fill <= maxCells) {
        nodes = entries.map((entry) => entry.id).sort((a, b) => a - b);
        continue;
      }
      const perEntry = Math.max(1, Math.round(fill ** level));
      return entries.map(({box}) => ({extent: box, count: perEntry}));
    }
  }

  /**
   * @param {number} id The rowid.
   * @param {Array<Value>} record The record.
   * @return {Feature} The feature.
   * @private
   */
  toFeature_(id, record) {
    const values = this.db_.toObject(this.table, id, record);
    /** @type {Object<string, Value|boolean>} */
    const properties = {};
    let geometry = null;
    this.table.columns.forEach((column, index) => {
      if (index === this.table.rowidColumn || column.virtual) {
        return;
      }
      const value = values[column.name];
      if (column.name === this.geometryColumn) {
        if (value instanceof Uint8Array) {
          geometry = parseGeometry(value);
        }
        return;
      }
      properties[column.name] =
        column.type === 'BOOLEAN' && typeof value === 'number'
          ? value !== 0
          : value;
    });
    return {id, geometry, properties};
  }

  /**
   * @param {Array<number>} ids The feature ids.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @param {number} [maxBytes] Reads only the first features (by id) that fit, at least one.
   * @return {Promise<{features: Array<Feature>, truncated: boolean}>} The features, sorted by id,
   * and whether features were left out because of `maxBytes`.
   */
  async getFeatures(ids, signal, maxBytes = Infinity) {
    const {rows, truncated} = await this.db_.getRowsWithin(
      this.table.rootPage,
      ids,
      maxBytes,
      signal,
    );
    const features = [];
    for (const [id, record] of rows) {
      features.push(this.toFeature_(id, record));
    }
    return {features, truncated};
  }

  /**
   * Iterates over all features in id order.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @yields {Feature} The features.
   */
  async *scan(signal) {
    for await (const [id, record] of this.db_.scan(
      this.table.rootPage,
      signal,
    )) {
      yield this.toFeature_(id, record);
    }
  }
}

/**
 * @classdesc
 * A read-only GeoPackage that is read on demand, e.g. through HTTP range requests.
 * Has no dependencies on OpenLayers.
 */
class GeoPackage {
  /**
   * @param {Database} db The database.
   */
  constructor(db) {
    /**
     * @type {Database}
     */
    this.db = db;

    /**
     * @type {Array<Content>}
     */
    this.contents = [];

    /**
     * @type {Map<number, SpatialReferenceSystem>}
     */
    this.spatialReferenceSystems = new Map();

    /**
     * @type {Array<Object<string, Value>>}
     * @private
     */
    this.geometryColumns_ = [];
  }

  /**
   * Opens a GeoPackage.
   * @param {import('./Database.js').PageReader} reader Reads the pages of the file.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<GeoPackage>} The GeoPackage.
   */
  static async open(reader, signal = undefined) {
    const db = await Database.open(reader, signal);
    const geopackage = new GeoPackage(db);
    await geopackage.init_(signal);
    return geopackage;
  }

  /**
   * @param {string} name The table name.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Array<Object<string, Value>>>} The rows, empty if the table doesn't exist.
   * @private
   */
  async readTable_(name, signal) {
    const table = await this.db.getTable(name, signal);
    if (!table) {
      return [];
    }
    const rows = [];
    for await (const [rowid, record] of this.db.scan(table.rootPage, signal)) {
      rows.push(this.db.toObject(table, rowid, record));
    }
    return rows;
  }

  /**
   * @param {AbortSignal} [signal] Aborts the requests.
   * @private
   */
  async init_(signal) {
    const [contents, srs, geometryColumns] = await Promise.all([
      this.readTable_('gpkg_contents', signal),
      this.readTable_('gpkg_spatial_ref_sys', signal),
      this.readTable_('gpkg_geometry_columns', signal),
    ]);
    if (contents.length === 0 && srs.length === 0) {
      throw new Error('Not a GeoPackage');
    }
    const num = (v) => (typeof v === 'number' ? v : null);
    const str = (v) => (typeof v === 'string' ? v : null);
    this.contents = contents.map((row) => {
      const extent = [row.min_x, row.min_y, row.max_x, row.max_y];
      return {
        tableName: String(row.table_name),
        dataType: String(row.data_type),
        identifier: str(row.identifier),
        description: str(row.description),
        extent: extent.every((v) => typeof v === 'number')
          ? /** @type {Array<number>} */ (extent)
          : null,
        srsId: num(row.srs_id),
      };
    });
    for (const row of srs) {
      this.spatialReferenceSystems.set(Number(row.srs_id), {
        srsId: Number(row.srs_id),
        name: str(row.srs_name),
        organization: str(row.organization),
        organizationCoordsysId: num(row.organization_coordsys_id),
        definition: str(row.definition),
        definition12063: str(row.definition_12_063),
      });
    }
    this.geometryColumns_ = geometryColumns;
  }

  /**
   * @return {Array<Content>} The contents with features.
   */
  getFeatureContents() {
    return this.contents.filter(
      (c) =>
        c.dataType === 'features' &&
        this.geometryColumns_.some(
          (g) =>
            String(g.table_name).toLowerCase() === c.tableName.toLowerCase(),
        ),
    );
  }

  /**
   * Opens a feature table.
   * @param {string} [name] The table name, defaults to the first feature table whose spatial index
   * isn't empty (tables without spatial index count as not empty), or the first feature table.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<FeatureTable>} The feature table.
   */
  async getFeatureTable(name = undefined, signal = undefined) {
    const candidates = this.getFeatureContents();
    if (name) {
      const content = candidates.find(
        (c) => c.tableName.toLowerCase() === name.toLowerCase(),
      );
      if (!content) {
        throw new Error(`No feature table ${name}`);
      }
      return this.openFeatureTable_(content, signal);
    }
    if (candidates.length === 0) {
      throw new Error('The GeoPackage has no features');
    }
    let first;
    for (const content of candidates) {
      const table = await this.openFeatureTable_(content, signal);
      if (!(await table.isEmpty(signal))) {
        return table;
      }
      first ??= table;
    }
    return first;
  }

  /**
   * @param {Content} content The content of the feature table.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<FeatureTable>} The feature table.
   * @private
   */
  async openFeatureTable_(content, signal) {
    const info = this.geometryColumns_.find(
      (g) =>
        String(g.table_name).toLowerCase() === content.tableName.toLowerCase(),
    );
    const table = await this.db.getTable(content.tableName, signal);
    if (!table) {
      throw new Error(`Table ${content.tableName} not found`);
    }
    if (table.withoutRowid) {
      throw new Error(`WITHOUT ROWID table ${table.name} is not supported`);
    }
    const column = String(info.column_name);
    const rtreeNodes = await this.db.getTable(
      `rtree_${table.name}_${column}_node`,
      signal,
    );
    if (rtreeNodes && table.rowidColumn < 0) {
      // The spatial index refers to the primary key, but rows can only be read by rowid
      throw new Error(
        `Table ${table.name} has a spatial index, but its primary key is no INTEGER PRIMARY KEY (rowid alias), which is not supported`,
      );
    }
    return new FeatureTable(this.db, table, column, content, info, rtreeNodes);
  }
}

export default GeoPackage;
