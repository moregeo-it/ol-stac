/**
 * @module ol/source/flatgeobuf/reader
 */
import Config from 'flatgeobuf/lib/mjs/config.js';
import {ColumnType} from 'flatgeobuf/lib/mjs/flat-geobuf/column-type.js';
import {HttpReader} from 'flatgeobuf/lib/mjs/http-reader.js';
import {getFromFeatureFn} from 'flatgeobuf/lib/mjs/ol/feature.js';
import {
  NODE_ITEM_BYTE_LEN,
  generateLevelBounds,
} from 'flatgeobuf/lib/mjs/packedrtree.js';
import RangeClient from '../vector/RangeClient.js';

/**
 * @typedef {import("ol/extent.js").Extent} Extent
 */
/**
 * @typedef {import("ol/Feature.js").default} Feature
 */

// The header and the upper levels of the spatial index (up to 273 nodes with
// the default node size), read with the first request
const PREFETCH_BYTES = 2024 + (1 + 16 + 256) * NODE_ITEM_BYTE_LEN;

// The maximum size of a request for features
const MAX_BATCH_BYTES = 2 * 1024 * 1024;

/**
 * @param {Array<number>} node The node: minX, minY, maxX, maxY.
 * @param {Extent} extent The extent.
 * @return {boolean} Whether they intersect.
 */
function intersects(node, extent) {
  return !(
    node[0] > extent[2] ||
    node[1] > extent[3] ||
    node[2] < extent[0] ||
    node[3] < extent[1]
  );
}

/**
 * @param {Array<number>} node The node: minX, minY, maxX, maxY.
 * @param {Extent} extent The extent.
 * @return {number} The share of the node's area within the extent.
 */
function overlap(node, extent) {
  const w = node[2] - node[0];
  const h = node[3] - node[1];
  const iw = Math.min(node[2], extent[2]) - Math.max(node[0], extent[0]);
  const ih = Math.min(node[3], extent[3]) - Math.max(node[1], extent[1]);
  if (w <= 0 && h <= 0) {
    return 1;
  }
  if (w <= 0) {
    return Math.max(0, Math.min(1, ih / h));
  }
  if (h <= 0) {
    return Math.max(0, Math.min(1, iw / w));
  }
  return Math.max(0, Math.min(1, (iw * ih) / (w * h)));
}

/**
 * Reads FlatGeobuf files through HTTP range requests, see `VectorReader` in
 * `../vector/reader.js`.
 */
export default class FlatGeobufReader {
  /**
   * @param {RangeClient} client The client.
   * @param {HttpReader} reader The FlatGeobuf reader.
   */
  constructor(client, reader) {
    /**
     * @type {RangeClient}
     * @private
     */
    this.client_ = client;

    /**
     * @type {HttpReader}
     * @private
     */
    this.reader_ = reader;

    const header = reader.header;

    /**
     * @type {Array<Array<number>>}
     * @private
     */
    this.levels_ =
      header.indexNodeSize > 0 && header.featuresCount > 0
        ? generateLevelBounds(header.featuresCount, header.indexNodeSize)
        : [];

    /**
     * @type {import("../vector/reader.js").ReadStats}
     */
    this.stats = client.stats;

    const crs = header.crs;
    /**
     * @type {import("../vector/reader.js").ReaderInfo}
     */
    this.info = {
      crs:
        crs && (crs.code > 0 || crs.wkt)
          ? {
              code:
                crs.code > 0 ? `${crs.org || 'EPSG'}:${crs.code}` : undefined,
              definition: crs.wkt || undefined,
            }
          : null,
      extent:
        header.envelope && header.envelope.length >= 4
          ? Array.from(header.envelope.slice(0, 4))
          : null,
      count: header.featuresCount > 0 ? header.featuresCount : null,
      indexed: this.levels_.length > 0,
      schema: (header.columns || []).map((column) => ({
        name: column.name,
        type: ColumnType[column.type] || String(column.type),
      })),
    };

    /**
     * @type {function(number, *, *):Feature}
     * @private
     */
    this.toFeature_ = /** @type {*} */ (getFromFeatureFn({}));

    /**
     * Serializes the operations, as the requests share the abort signal.
     * @type {Promise<*>}
     * @private
     */
    this.queue_ = Promise.resolve();
  }

  /**
   * @param {string} url The URL.
   * @param {import("../vector/reader.js").OpenOptions} [options] Options.
   * @return {Promise<FlatGeobufReader>} The reader.
   */
  static async open(url, options = {}) {
    const client = new RangeClient(url, {headers: options.headers});
    client.signal = options.signal;
    const reader = await HttpReader.openSource(
      {
        getRange: async (begin, length) => {
          const bytes = await client.read(
            begin,
            length,
            begin === 0 ? Math.max(length, PREFETCH_BYTES) : length,
          );
          return bytes.slice().buffer;
        },
      },
      false,
      options.headers,
      false,
    );
    client.signal = undefined;
    return new FlatGeobufReader(client, reader);
  }

  /**
   * Runs an operation after the previous ones, with the given abort signal.
   * @template T
   * @param {AbortSignal|undefined} signal The signal.
   * @param {function():Promise<T>} operation The operation.
   * @return {Promise<T>} The result.
   * @private
   */
  run_(signal, operation) {
    const result = this.queue_.then(async () => {
      signal?.throwIfAborted();
      this.client_.signal = signal;
      try {
        return await operation();
      } finally {
        this.client_.signal = undefined;
      }
    });
    this.queue_ = result.catch(() => {});
    return result;
  }

  /**
   * Reads index nodes. Nearby nodes are read with one request.
   * @param {Array<number>} nodes The sorted node indices.
   * @param {number} end The end of the level.
   * @param {boolean} withNext Also read the node after each node (for the feature lengths).
   * @return {Promise<Map<number, Array<number>>>} The nodes: minX, minY, maxX, maxY, offset.
   * @private
   */
  async readNodes_(nodes, end, withNext) {
    const result = new Map();
    const gap = Config.global.extraRequestThreshold() / NODE_ITEM_BYTE_LEN;
    const start = this.reader_.lengthBeforeTree();
    for (let i = 0; i < nodes.length;) {
      let last = nodes[i];
      let j = i + 1;
      while (j < nodes.length && nodes[j] - last <= gap) {
        last = nodes[j++];
      }
      const first = nodes[i];
      const stop = Math.min(end, last + (withNext ? 2 : 1));
      const bytes = await this.client_.read(
        start + first * NODE_ITEM_BYTE_LEN,
        (stop - first) * NODE_ITEM_BYTE_LEN,
      );
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      for (let node = first; node < stop; node++) {
        const o = (node - first) * NODE_ITEM_BYTE_LEN;
        if (o + NODE_ITEM_BYTE_LEN > bytes.length) {
          break;
        }
        result.set(node, [
          view.getFloat64(o, true),
          view.getFloat64(o + 8, true),
          view.getFloat64(o + 16, true),
          view.getFloat64(o + 24, true),
          Number(view.getBigUint64(o + 32, true)),
        ]);
      }
      i = j;
    }
    return result;
  }

  /**
   * @param {number} level The level (0 for the leaves).
   * @param {number} node The node index.
   * @return {number} The number of features below the node.
   * @private
   */
  countBelow_(level, node) {
    const count = this.reader_.header.featuresCount;
    const span = this.reader_.header.indexNodeSize ** level;
    const position = node - this.levels_[level][0];
    return Math.max(
      0,
      Math.min(count, (position + 1) * span) - position * span,
    );
  }

  /**
   * Searches the spatial index level by level and stops as soon as the
   * estimated number of features exceeds `maxEstimate`.
   * @param {Extent} extent The extent.
   * @param {{signal?: AbortSignal, maxEstimate: number}} options Options.
   * @return {Promise<import("../vector/reader.js").SearchResult>} The result.
   */
  search(extent, options) {
    return this.run_(options.signal, async () => {
      if (!this.info.indexed) {
        throw new Error('The FlatGeobuf file has no spatial index');
      }
      const nodeSize = this.reader_.header.indexNodeSize;
      let nodes = [0];
      let estimate = 0;
      /** @type {Array<Array<number>>} */
      const hits = [];
      for (let level = this.levels_.length - 1; level >= 0; level--) {
        const [levelStart, levelEnd] = this.levels_[level];
        const leaf = level === 0;
        const records = await this.readNodes_(nodes, levelEnd, leaf);
        const next = [];
        estimate = 0;
        for (const node of nodes) {
          const record = records.get(node);
          if (!record || !intersects(record, extent)) {
            continue;
          }
          if (leaf) {
            const following = records.get(node + 1);
            hits.push([
              node - levelStart,
              record[4],
              following ? following[4] - record[4] : 0,
            ]);
            continue;
          }
          estimate += this.countBelow_(level, node) * overlap(record, extent);
          const childEnd = Math.min(
            record[4] + nodeSize,
            this.levels_[level - 1][1],
          );
          for (let child = record[4]; child < childEnd; child++) {
            next.push(child);
          }
        }
        if (!leaf && estimate > options.maxEstimate) {
          return {hits: [], estimate, skipped: true};
        }
        nodes = next;
        if (nodes.length === 0) {
          break;
        }
      }
      return {hits, estimate: hits.length, skipped: false};
    });
  }

  /**
   * Reads the features of hits.
   * @param {Array<Array<number>>} hits The hits: id, offset, length.
   * @param {{signal?: AbortSignal}} options Options.
   * @return {Promise<Array<Feature>>} The features in the coordinate reference system of the data.
   */
  read(hits, options) {
    return this.run_(options.signal, async () => {
      const sorted = hits.slice().sort((a, b) => a[1] - b[1]);
      const threshold = Config.global.extraRequestThreshold();
      /** @type {Array<Array<[number, number, number]>>} */
      const batches = [];
      /** @type {Array<[number, number, number]>} */
      let batch = [];
      let batchStart = 0;
      for (const [id, offset, length] of sorted) {
        const size = length || 4;
        if (batch.length > 0) {
          const [lastOffset, lastSize] = batch[batch.length - 1];
          if (
            offset - (lastOffset + lastSize) > threshold ||
            offset + size - batchStart > MAX_BATCH_BYTES
          ) {
            batches.push(batch);
            batch = [];
          }
        }
        if (batch.length === 0) {
          batchStart = offset;
        }
        batch.push([offset, size, id]);
      }
      if (batch.length > 0) {
        batches.push(batch);
      }
      const features = [];
      const header = this.reader_.header;
      for (const items of batches) {
        for await (const item of this.reader_.readFeatureBatch(items, false)) {
          features.push(this.toFeature_(item.id, item.feature, header));
        }
      }
      return features;
    });
  }

  /**
   * Reads all features in file order, `null` if a limit is reached.
   * @param {import("../vector/reader.js").ScanOptions} options Options.
   * @return {Promise<Array<Feature>|null>} The features.
   */
  scan(options) {
    return this.run_(options.signal, async () => {
      const count = this.reader_.header.featuresCount;
      if (count > options.maxFeatures) {
        return null;
      }
      const features = [];
      let offset = this.reader_.lengthBeforeFeatures();
      const header = this.reader_.header;
      const client = this.reader_.buildFeatureClient(false);
      for (let id = 0; offset < this.client_.size; id++) {
        if (
          features.length >= options.maxFeatures ||
          this.stats.bytes > options.maxBytes ||
          this.stats.requests > options.maxRequests
        ) {
          return null;
        }
        const relative = offset - this.reader_.lengthBeforeFeatures();
        let feature;
        try {
          feature = await this.reader_.readFeature(
            client,
            relative,
            256 * 1024,
          );
        } catch (error) {
          if (count === 0 && features.length > 0) {
            // The end of a file without feature count
            break;
          }
          throw error;
        }
        features.push(this.toFeature_(id, feature, header));
        // The size prefix and the feature
        offset += feature.bb.capacity();
        if (count > 0 && features.length >= count) {
          break;
        }
      }
      return features;
    });
  }

  /**
   * Summarizes where the data is: the nodes of the deepest level of the
   * spatial index with at most `maxCells` nodes, with exact counts.
   * @param {{signal?: AbortSignal, maxCells: number}} options Options.
   * @return {Promise<Array<import("../vector/reader.js").OverviewCell>>} The cells.
   */
  overview(options) {
    return this.run_(options.signal, async () => {
      if (!this.info.indexed) {
        return [];
      }
      let level = this.levels_.length - 1;
      while (
        level > 1 &&
        this.levels_[level - 1][1] - this.levels_[level - 1][0] <=
          options.maxCells
      ) {
        level--;
      }
      const [start, end] = this.levels_[level];
      const nodes = [];
      for (let node = start; node < end; node++) {
        nodes.push(node);
      }
      const records = await this.readNodes_(nodes, end, false);
      const cells = [];
      for (const node of nodes) {
        const record = records.get(node);
        if (record) {
          cells.push({
            extent: record.slice(0, 4),
            count: level === 0 ? 1 : this.countBelow_(level, node),
            exact: true,
          });
        }
      }
      return cells;
    });
  }

  /**
   * Releases the cached bytes.
   */
  close() {
    this.client_.clear();
  }
}
