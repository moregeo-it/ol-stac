/**
 * @module ol/featureloader/flatgeobuf/reader
 */
import Config from 'flatgeobuf/lib/mjs/config.js';
import {ColumnType} from 'flatgeobuf/lib/mjs/flat-geobuf/column-type.js';
import {HttpReader} from 'flatgeobuf/lib/mjs/http-reader.js';
import {getFromFeatureFn} from 'flatgeobuf/lib/mjs/ol/feature.js';
import {
  NODE_ITEM_BYTE_LEN,
  generateLevelBounds,
} from 'flatgeobuf/lib/mjs/packedrtree.js';
import RangeClient from '../range/RangeClient.js';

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

// The maximum gap between scattered reads (samples) that are combined into one request
const MAX_SCATTERED_GAP = 16 * 1024;

// Index levels up to this size are read completely, so that later searches
// (e.g. for the world copies of a view) are served from the cache
const MAX_LEVEL_BYTES = 256 * 1024;

// Browsers open at most 6 HTTP/1.1 connections per host, more requests only queue
const CONCURRENCY = 6;

/**
 * Runs a function for all items, a limited number at once.
 * @template T, R
 * @param {Array<T>} items The items.
 * @param {function(T):Promise<R>} fn The function.
 * @return {Promise<Array<R>>} The results in the order of the items. After a failure, no
 * further items are started and the started ones are awaited before the failure is rethrown.
 */
async function mapConcurrent(items, fn) {
  const results = new Array(items.length);
  let next = 0;
  let failed = false;
  const work = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const settled = await Promise.allSettled(
    Array.from({length: Math.min(CONCURRENCY, items.length)}, work),
  );
  const rejected = settled.find((result) => result.status === 'rejected');
  if (rejected) {
    throw /** @type {PromiseRejectedResult} */ (rejected).reason;
  }
  return results;
}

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
 * Only used to decide how features are read, the end of the file is detected while reading,
 * so that a wrong size in the metadata can't cut off features.
 * @param {number|undefined} size The size of the file.
 * @param {number} offset The offset of the first feature.
 * @return {number|null} The number of bytes of the features, if known.
 */
function getFeatureBytes(size, offset) {
  return typeof size === 'number' && Number.isFinite(size) && size > offset
    ? size - offset
    : null;
}

const MIN_SCAN_READ = 256 * 1024;
const MAX_SCAN_READ = 4 * 1024 * 1024;

/**
 * Reads FlatGeobuf files through HTTP range requests, see `VectorReader` in
 * `../range/reader.js`.
 */
export default class FlatGeobufReader {
  /**
   * @param {RangeClient} client The client.
   * @param {HttpReader} reader The FlatGeobuf reader.
   * @param {number} [size] The size of the file, if the server doesn't tell it.
   */
  constructor(client, reader, size) {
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
     * @type {import("../range/reader.js").ReadStats}
     */
    this.stats = client.stats;

    const crs = header.crs;
    /**
     * @type {import("../range/reader.js").ReaderInfo}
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
      featureBytes: getFeatureBytes(
        Number.isFinite(client.size) ? client.size : size,
        reader.lengthBeforeFeatures(),
      ),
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
   * @param {import("../range/reader.js").OpenOptions} [options] Options.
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
    return new FlatGeobufReader(client, reader, options.size);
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
   * @param {number} levelStart The start of the level.
   * @param {number} end The end of the level.
   * @param {boolean} withNext Also read the node after each node (for the feature lengths).
   * @param {number} [maxGap] The maximum gap in bytes between nodes that are read with one request.
   * @return {Promise<Map<number, Array<number>>>} The nodes: minX, minY, maxX, maxY, offset.
   * @private
   */
  async readNodes_(nodes, levelStart, end, withNext, maxGap) {
    const result = new Map();
    const gap =
      (end - levelStart) * NODE_ITEM_BYTE_LEN <= MAX_LEVEL_BYTES
        ? Infinity
        : (maxGap ?? Config.global.extraRequestThreshold()) /
          NODE_ITEM_BYTE_LEN;
    const start = this.reader_.lengthBeforeTree();
    /** @type {Array<[number, number]>} */
    const ranges = [];
    for (let i = 0; i < nodes.length;) {
      let last = nodes[i];
      let j = i + 1;
      while (j < nodes.length && nodes[j] - last <= gap) {
        last = nodes[j++];
      }
      const whole = gap === Infinity;
      ranges.push([
        whole ? levelStart : nodes[i],
        whole ? end : Math.min(end, last + (withNext ? 2 : 1)),
      ]);
      i = j;
    }
    const chunks = await mapConcurrent(ranges, ([first, stop]) =>
      this.client_.read(
        start + first * NODE_ITEM_BYTE_LEN,
        (stop - first) * NODE_ITEM_BYTE_LEN,
      ),
    );
    ranges.forEach(([first, stop], index) => {
      const bytes = chunks[index];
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
    });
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
   * @param {number} level The level (0 for the leaves).
   * @param {number} node The node index.
   * @return {number} The id of the first feature below the node.
   * @private
   */
  firstId_(level, node) {
    return (
      (node - this.levels_[level][0]) *
      this.reader_.header.indexNodeSize ** level
    );
  }

  /**
   * Searches the spatial index level by level. If the estimated number of
   * features exceeds `maxEstimate`, the search descends further only while at
   * most `maxCells` nodes need to be read, to refine the estimate and the cells
   * that tell where the features are.
   * @param {Extent} extent The extent.
   * @param {{signal?: AbortSignal, maxEstimate: number, maxCells?: number}} options Options.
   * @return {Promise<import("../range/reader.js").SearchResult>} The result.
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
        const records = await this.readNodes_(
          nodes,
          levelStart,
          levelEnd,
          leaf,
        );
        const next = [];
        /** @type {Array<{level: number, node: number, record: Array<number>}>} */
        const cells = [];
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
          cells.push({level, node, record});
          const childEnd = Math.min(
            record[4] + nodeSize,
            this.levels_[level - 1][1],
          );
          for (let child = record[4]; child < childEnd; child++) {
            next.push(child);
          }
        }
        if (!leaf && estimate > options.maxEstimate) {
          // Refines down to the level above the leaves at most
          if (
            level > 1 &&
            next.length > 0 &&
            next.length <= (options.maxCells || 0)
          ) {
            nodes = next;
            continue;
          }
          return {
            hits: [],
            estimate,
            skipped: true,
            cells: await this.splitWideCells_(
              cells,
              extent,
              options.maxCells || 0,
            ),
          };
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
   * Replaces the nodes that are wider or higher than half of the extent by their children,
   * as their center doesn't tell where the features are (e.g. nodes with features on both
   * sides of the antimeridian). Single features can't be split.
   * @param {Array<{level: number, node: number, record: Array<number>}>} nodes The nodes.
   * @param {Extent} extent The searched extent.
   * @param {number} maxCells The maximum number of cells.
   * @return {Promise<Array<import("../range/reader.js").OverviewCell>>} The cells.
   * @private
   */
  async splitWideCells_(nodes, extent, maxCells) {
    const bounds = extent.every(Number.isFinite) ? extent : this.info.extent;
    const nodeSize = this.reader_.header.indexNodeSize;
    const wide = (entry) =>
      bounds &&
      entry.level > 0 &&
      (entry.record[2] - entry.record[0] > (bounds[2] - bounds[0]) / 2 ||
        entry.record[3] - entry.record[1] > (bounds[3] - bounds[1]) / 2);
    let current = nodes;
    for (let level = this.levels_.length - 1; level > 0; level--) {
      const split = current.filter(
        (entry) => entry.level === level && wide(entry),
      );
      if (
        split.length === 0 ||
        current.length + split.length * (nodeSize - 1) > maxCells
      ) {
        continue;
      }
      const [start, end] = this.levels_[level - 1];
      const children = split.flatMap(({record}) =>
        Array.from(
          {
            length: Math.max(
              0,
              Math.min(record[4] + nodeSize, end) - record[4],
            ),
          },
          (_, i) => record[4] + i,
        ),
      );
      const records = await this.readNodes_(children, start, end, false);
      current = current.filter((entry) => !split.includes(entry));
      for (const node of children) {
        const record = records.get(node);
        if (record && intersects(record, extent)) {
          current.push({level: level - 1, node, record});
        }
      }
    }
    return current.map(({level, node, record}) => ({
      extent: record.slice(0, 4),
      count: this.countBelow_(level, node),
      exact: true,
      sample: this.firstId_(level, node),
    }));
  }

  /**
   * Reads the features of hits.
   * @param {Array<Array<number>>} hits The hits: id, offset, length.
   * @param {{signal?: AbortSignal, maxBytes?: number}} options Options.
   * @return {Promise<{features: Array<Feature>, truncated: boolean}>} The features in the coordinate
   * reference system of the data, only of the first hits (in file order) that fit into `maxBytes`, but at least one.
   */
  read(hits, options) {
    return this.run_(options.signal, async () => {
      const features = await this.readHits_(hits, undefined, options.maxBytes);
      return {features, truncated: features.length < hits.length};
    });
  }

  /**
   * Reads features by their ids (the position in the file).
   * @param {Array<number>} ids The ids.
   * @param {{signal?: AbortSignal}} options Options.
   * @return {Promise<Array<Feature>>} The features in the coordinate reference system of the data.
   */
  readIds(ids, options) {
    return this.run_(options.signal, async () => {
      if (!this.info.indexed) {
        throw new Error('The FlatGeobuf file has no spatial index');
      }
      const [start, end] = this.levels_[0];
      const nodes = Array.from(new Set(ids))
        .map((id) => start + id)
        .filter((node) => node < end)
        .sort((a, b) => a - b);
      const records = await this.readNodes_(
        nodes,
        start,
        end,
        true,
        MAX_SCATTERED_GAP,
      );
      /** @type {Array<Array<number>>} */
      const hits = [];
      for (const node of nodes) {
        const record = records.get(node);
        if (record) {
          const following = records.get(node + 1);
          hits.push([
            node - start,
            record[4],
            following ? following[4] - record[4] : 0,
          ]);
        }
      }
      return this.readHits_(hits, MAX_SCATTERED_GAP);
    });
  }

  /**
   * @param {Array<Array<number>>} hits The hits: id, offset, length.
   * @param {number} [maxGap] The maximum gap in bytes between features that are read with one request.
   * @param {number} [maxBytes] The maximum number of bytes to read.
   * @return {Promise<Array<Feature>>} The features.
   * @private
   */
  async readHits_(hits, maxGap, maxBytes = Infinity) {
    const sorted = hits.slice().sort((a, b) => a[1] - b[1]);
    const threshold = maxGap ?? Config.global.extraRequestThreshold();
    /** @type {Array<Array<[number, number, number]>>} */
    const batches = [];
    /** @type {Array<[number, number, number]>} */
    let batch = [];
    let batchStart = 0;
    let bytes = 0;
    for (const [id, offset, length] of sorted) {
      const size = length || 4;
      let cost = size;
      if (batch.length > 0) {
        const [lastOffset, lastSize] = batch[batch.length - 1];
        const gap = offset - (lastOffset + lastSize);
        if (gap > threshold || offset + size - batchStart > MAX_BATCH_BYTES) {
          batches.push(batch);
          batch = [];
        } else {
          cost += Math.max(0, gap);
        }
      }
      if (bytes + cost > maxBytes && (batches.length > 0 || batch.length > 0)) {
        break;
      }
      bytes += cost;
      if (batch.length === 0) {
        batchStart = offset;
      }
      batch.push([offset, size, id]);
    }
    if (batch.length > 0) {
      batches.push(batch);
    }
    const header = this.reader_.header;
    const results = await mapConcurrent(batches, async (items) => {
      const features = [];
      for await (const item of this.reader_.readFeatureBatch(items, false)) {
        features.push(this.toFeature_(item.id, item.feature, header));
      }
      return features;
    });
    return results.flat();
  }

  /**
   * Reads all features in file order, `null` if a limit is reached.
   * @param {import("../range/reader.js").ScanOptions} options Options.
   * @return {Promise<Array<Feature>|null>} The features.
   */
  scan(options) {
    return this.run_(options.signal, async () => {
      const count = this.reader_.header.featuresCount;
      const featureBytes = this.info.featureBytes;
      if (
        count > options.maxFeatures ||
        (featureBytes !== null && featureBytes > options.maxBytes)
      ) {
        return null;
      }
      const features = [];
      const bytes = this.stats.bytes;
      const requests = this.stats.requests;
      let offset = this.reader_.lengthBeforeFeatures();
      const header = this.reader_.header;
      const client = this.reader_.buildFeatureClient(false);
      // Larger requests if the size is known, as the features are read one after another
      const readAhead =
        featureBytes !== null
          ? Math.min(Math.max(featureBytes, MIN_SCAN_READ), MAX_SCAN_READ)
          : MIN_SCAN_READ;
      for (let id = 0; offset < this.client_.size; id++) {
        if (
          features.length >= options.maxFeatures ||
          this.stats.bytes - bytes > options.maxBytes ||
          this.stats.requests - requests > options.maxRequests
        ) {
          return null;
        }
        const relative = offset - this.reader_.lengthBeforeFeatures();
        let feature;
        try {
          feature = await this.reader_.readFeature(client, relative, readAhead);
        } catch (error) {
          if (
            count === 0 &&
            features.length > 0 &&
            offset >= this.client_.size
          ) {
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
   * @return {Promise<Array<import("../range/reader.js").OverviewCell>>} The cells.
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
      const records = await this.readNodes_(nodes, start, end, false);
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
