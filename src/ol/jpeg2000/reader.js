/**
 * @module ol/jpeg2000/reader
 */
import {
  IncompleteDataError,
  Marker,
  buildTileCodestream,
  createHeaderTemplate,
  getPacketPrefix,
  isCodestream,
  isJP2,
  parseMainHeader,
  parseTilePartHeader,
  readBox,
  readUint16,
  readUint32,
} from './codestream.js';
import {findGeoreferenceBoxes} from './georeference.js';

/**
 * @typedef {Object} RangeResult
 * @property {Uint8Array} bytes The bytes, fewer than requested at the end of the file.
 * @property {number|null} size The size of the file, if known.
 */

/**
 * Reads the bytes from `start` (inclusive) to `end` (exclusive) of a file.
 * @typedef {function(number, number, AbortSignal): Promise<RangeResult>} ReadRange
 */

/**
 * @typedef {Object} TilePart
 * @property {number} offset The offset of the SOT marker in the file.
 * @property {number} length The length of the tile-part.
 * @property {number} tile The tile index.
 * @property {boolean} [implied] Whether the tile index is implied by the order of TLM markers without tile indices.
 * @property {import('./codestream.js').TilePartHeader|null} header The tile-part header, once read.
 * @property {Promise<void>|null} headerPromise Resolves once the header is read.
 */

class TileMismatchError extends Error {
  /**
   * @param {number} offset The offset of the tile-part.
   */
  constructor(offset) {
    super(`Invalid tile-part at offset ${offset}`);
    this.name = 'TileMismatchError';
  }
}

/**
 * @typedef {Object} FileInfo
 * @property {import('./codestream.js').MainHeader} header The main header.
 * @property {import('./georeference.js').GeoreferenceBoxes} georeference The georeferencing boxes.
 */

/**
 * @typedef {Object} Options
 * @property {ReadRange} read Reads a byte range of the file.
 * @property {number} [maxConcurrentRequests=16] The maximum number of parallel requests.
 * @property {number} [cacheSize=16777216] The maximum number of bytes of tile-parts to keep in memory.
 * @property {number} [headerWindow=8192] The number of bytes to read for a tile-part header.
 * Complete tile-parts that follow in the window are indexed without further requests.
 * @property {number} [maxSearchWindow=4194304] The maximum number of bytes to read to search
 * for a tile-part. Searching is skipped if the tile-parts are larger.
 * @property {number} [coalesceRatio=1] Reads of tile-part data that are issued together are combined
 * into one request if the bytes in between don't exceed this ratio of the bytes that are needed
 * (or 16 KB). Set to 0 to disable.
 * @property {number} [maxCoalescedBytes=8388608] The maximum size of a combined request.
 */

const HEADER_WINDOW = 16384;
const MAX_HEADER_LENGTH = 20 * 1024 * 1024;
const MAX_METADATA_BOX = 1024 * 1024;
const TAIL_WINDOW = 65536;
const SEARCH_DISTANCE = 32;
const MIN_SEARCH_WINDOW = 16384;
const MAX_FAILED_SEARCHES = 8;
const MIN_COALESCE_GAP = 16384;
const SMALL_SEARCH_WINDOW = 524288;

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
 * @param {Uint8Array} a The first array.
 * @param {Uint8Array} b The second array.
 * @return {Uint8Array} The concatenation.
 */
function concat(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Reads tiles of a JPEG 2000 file (JP2 or raw codestream) through range
 * requests: only the main header and the tile-parts of the requested tiles
 * are read. Without TLM markers, the tile-parts are indexed by following the
 * chain of tile-part headers (SOT markers) up to the requested tile. If the
 * tile-parts are small and ordered by tile, the chain is split by searching for
 * tile-parts, so that it can be followed from several positions in parallel.
 * For reduced resolutions, only the packets of the lower resolution levels are
 * read if the progression order allows it and PLT markers declare the packet
 * lengths.
 */
export default class CodestreamReader {
  /**
   * @param {Options} options The options.
   */
  constructor(options) {
    /**
     * @type {ReadRange}
     * @private
     */
    this.readRange_ = options.read;

    /**
     * @type {number}
     * @private
     */
    this.maxConcurrentRequests_ = options.maxConcurrentRequests || 16;

    /**
     * @type {number}
     * @private
     */
    this.cacheSize_ = options.cacheSize ?? 16 * 1024 * 1024;

    /**
     * @type {number}
     * @private
     */
    this.headerWindow_ = options.headerWindow ?? 8192;

    /**
     * @type {number}
     * @private
     */
    this.maxSearchWindow_ = options.maxSearchWindow ?? 4 * 1024 * 1024;

    /**
     * @type {number}
     * @private
     */
    this.coalesceRatio_ = options.coalesceRatio ?? 1;

    /**
     * @type {number}
     * @private
     */
    this.maxCoalescedBytes_ = options.maxCoalescedBytes ?? 8 * 1024 * 1024;

    /**
     * Reads waiting to be combined.
     * @type {Array<{start: number, end: number, resolve: function(Uint8Array): void, reject: function(*): void, signal: (AbortSignal|undefined)}>}
     * @private
     */
    this.batch_ = [];

    /**
     * @type {ReturnType<typeof setTimeout>|null}
     * @private
     */
    this.batchTimer_ = null;

    /**
     * @type {number}
     * @private
     */
    this.activeRequests_ = 0;

    /**
     * @type {Array<{resolve: function(): void, reject: function(*): void, signal: AbortSignal|undefined}>}
     * @private
     */
    this.queue_ = [];

    /**
     * @type {AbortController}
     * @private
     */
    this.controller_ = new AbortController();

    /**
     * Tile-part bytes (from the SOT marker) by offset, in least recently used order.
     * @type {Map<number, Uint8Array>}
     * @private
     */
    this.cache_ = new Map();

    /**
     * @type {number}
     * @private
     */
    this.cachedBytes_ = 0;

    /**
     * @type {number|null}
     * @private
     */
    this.size_ = null;

    /**
     * @type {number|null}
     * @private
     */
    this.codestreamEnd_ = null;

    /**
     * @type {import('./codestream.js').MainHeader|null}
     * @private
     */
    this.header_ = null;

    /**
     * @type {import('./codestream.js').HeaderTemplate|null}
     * @private
     */
    this.template_ = null;

    /**
     * @type {Map<number, Array<TilePart>>}
     * @private
     */
    this.tileParts_ = new Map();

    /**
     * The offset of the first tile-part.
     * @type {number}
     * @private
     */
    this.firstPart_ = 0;

    /**
     * Whether all tile-parts are known (from TLM markers).
     * @type {boolean}
     * @private
     */
    this.indexed_ = false;

    /**
     * Whether the tile indices of the indexed tile-parts are implied by the order of
     * TLM markers without tile indices.
     * @type {boolean}
     * @private
     */
    this.impliedTiles_ = false;

    /**
     * The known tile-parts, sorted by offset.
     * @type {Array<TilePart>}
     * @private
     */
    this.parts_ = [];

    /**
     * Tile-part header reads by offset.
     * @type {Map<number, Promise<TilePart|null>>}
     * @private
     */
    this.reads_ = new Map();

    /**
     * Searches for tile-parts by the start offset of the searched gap.
     * @type {Map<number, Promise<void>>}
     * @private
     */
    this.searches_ = new Map();

    /**
     * Whether the tile-parts are ordered by tile with one tile-part per tile,
     * which allows to search for tile-parts instead of following the chain.
     * @type {boolean}
     * @private
     */
    this.ordered_ = true;

    /**
     * @type {number}
     * @private
     */
    this.failedSearches_ = 0;

    /**
     * The offset of the end of the codestream (EOC marker), once found.
     * @type {number|null}
     * @private
     */
    this.endOffset_ = null;
  }

  /**
   * @param {AbortSignal} [signal] The abort signal.
   * @return {Promise<void>} Resolves once a request may be made.
   * @private
   */
  acquire_(signal) {
    if (this.activeRequests_ < this.maxConcurrentRequests_) {
      this.activeRequests_++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const entry = {resolve, reject, signal};
      this.queue_.push(entry);
      signal?.addEventListener(
        'abort',
        () => {
          const index = this.queue_.indexOf(entry);
          if (index >= 0) {
            this.queue_.splice(index, 1);
            reject(signal.reason);
          }
        },
        {once: true},
      );
    });
  }

  /**
   * @private
   */
  release_() {
    const next = this.queue_.shift();
    if (next) {
      next.resolve();
    } else {
      this.activeRequests_--;
    }
  }

  /**
   * @param {number} start The start offset.
   * @param {number} end The end offset (exclusive).
   * @param {AbortSignal} [signal] The abort signal.
   * @return {Promise<RangeResult>} The bytes.
   * @private
   */
  async read_(start, end, signal) {
    signal = anySignal([signal, this.controller_.signal]);
    await this.acquire_(signal);
    try {
      signal?.throwIfAborted();
      const result = await this.readRange_(start, end, signal);
      if (typeof result.size === 'number') {
        this.size_ = result.size;
      }
      return result;
    } finally {
      this.release_();
    }
  }

  /**
   * Reads the file header (boxes and main header of the codestream).
   * @param {Object} [options] Options.
   * @param {boolean} [options.georeference] Whether to look for georeferencing boxes.
   * @param {AbortSignal} [options.signal] The abort signal.
   * @return {Promise<FileInfo>} The file information.
   */
  async open(options = {}) {
    const wantGeoreference = options.georeference !== false;
    const signal = options.signal;
    const window = (await this.read_(0, HEADER_WINDOW, signal)).bytes;
    // A shorter response means that the window contains the whole file
    const wholeFile = window.length < HEADER_WINDOW;
    const getBytes = async (start, end) => {
      if (end <= window.length || wholeFile) {
        return window.subarray(start, end);
      }
      return (await this.read_(start, end, signal)).bytes;
    };

    const georeference = {gml: null, geotiff: null};
    const addGeoreference = (bytes) => {
      const found = findGeoreferenceBoxes(bytes);
      georeference.gml = georeference.gml || found.gml;
      georeference.geotiff = georeference.geotiff || found.geotiff;
    };

    let codestreamOffset;
    if (isCodestream(window)) {
      codestreamOffset = 0;
    } else if (isJP2(window)) {
      for (let offset = 0; ;) {
        const box = readBox(await getBytes(offset, offset + 16), 0, offset);
        if (box.type === 'jp2c') {
          codestreamOffset = box.dataOffset;
          this.codestreamEnd_ =
            box.length === null ? null : offset + box.length;
          break;
        }
        if (box.length === null) {
          throw new Error('The JP2 file contains no codestream');
        }
        if (
          wantGeoreference &&
          (box.type === 'asoc' || box.type === 'uuid') &&
          box.length <= MAX_METADATA_BOX
        ) {
          addGeoreference(await getBytes(offset, offset + box.length));
        }
        offset += box.length;
      }
    } else {
      throw new Error('Not a JPEG 2000 file');
    }

    let length = HEADER_WINDOW;
    let bytes = await getBytes(codestreamOffset, codestreamOffset + length);
    for (;;) {
      try {
        this.header_ = parseMainHeader(bytes, 0);
        break;
      } catch (error) {
        if (
          !(error instanceof IncompleteDataError) ||
          bytes.length < length ||
          length >= MAX_HEADER_LENGTH
        ) {
          throw error;
        }
        length = Math.min(
          MAX_HEADER_LENGTH,
          Math.max(error.required, length * 4),
        );
        bytes = await getBytes(codestreamOffset, codestreamOffset + length);
      }
    }
    if (this.header_.hasPPM) {
      throw new Error('Packed packet headers (PPM) are not supported');
    }
    this.template_ = createHeaderTemplate(this.header_);

    this.firstPart_ = codestreamOffset + this.header_.length;
    const tlm = this.header_.tlm;
    const {tilesX, tilesY} = this.header_.siz;
    // Without tile indices, the tile-parts can only be assigned with one tile-part per tile
    if (
      tlm &&
      (tlm.length === tilesX * tilesY || tlm.every((e) => e.tile !== null))
    ) {
      let offset = this.firstPart_;
      this.header_.tlm.forEach((entry, index) => {
        this.addTilePart_({
          offset,
          length: entry.length,
          tile: entry.tile === null ? index : entry.tile,
          implied: entry.tile === null,
          header: null,
          headerPromise: null,
        });
        offset += entry.length;
      });
      this.indexed_ = true;
      this.impliedTiles_ = tlm.some((entry) => entry.tile === null);
    }

    if (
      wantGeoreference &&
      !georeference.gml &&
      !georeference.geotiff &&
      this.codestreamEnd_ !== null
    ) {
      try {
        const end = this.codestreamEnd_;
        addGeoreference(
          (await this.read_(end, end + TAIL_WINDOW, signal)).bytes,
        );
      } catch (_) {
        signal?.throwIfAborted();
        // Nothing after the codestream (e.g. HTTP 416)
      }
    }

    return {header: this.header_, georeference};
  }

  /**
   * @return {import('./codestream.js').MainHeader} The main header.
   */
  getHeader() {
    return this.header_;
  }

  /**
   * @param {TilePart} part The tile-part.
   * @private
   */
  addTilePart_(part) {
    let parts = this.tileParts_.get(part.tile);
    if (!parts) {
      parts = [];
      this.tileParts_.set(part.tile, parts);
    }
    // Searches may find a later tile-part of a tile before the earlier ones
    let index = parts.length;
    while (index > 0 && parts[index - 1].offset > part.offset) {
      index--;
    }
    parts.splice(index, 0, part);
  }

  /**
   * @param {number} offset The offset.
   * @return {Uint8Array|undefined} The cached bytes.
   * @private
   */
  getCached_(offset) {
    const bytes = this.cache_.get(offset);
    if (bytes) {
      this.cache_.delete(offset);
      this.cache_.set(offset, bytes);
    }
    return bytes;
  }

  /**
   * @param {number} offset The offset.
   * @param {Uint8Array} bytes The bytes.
   * @private
   */
  setCached_(offset, bytes) {
    const previous = this.cache_.get(offset);
    if (previous) {
      this.cachedBytes_ -= previous.length;
      this.cache_.delete(offset);
    }
    if (bytes.length > this.cacheSize_) {
      return;
    }
    this.cache_.set(offset, bytes);
    this.cachedBytes_ += bytes.length;
    for (const [key, value] of this.cache_) {
      if (this.cachedBytes_ <= this.cacheSize_) {
        break;
      }
      this.cache_.delete(key);
      this.cachedBytes_ -= value.length;
    }
  }

  /**
   * Reads the tile-part header at the given offset.
   * @param {number} offset The offset of the SOT marker.
   * @param {number|null} length The length of the tile-part, if known.
   * @param {AbortSignal} [signal] The abort signal.
   * @return {Promise<import('./codestream.js').TilePartHeader|null>} The header, `null` at the end of the codestream.
   * @private
   */
  async readTilePartHeader_(offset, length, signal) {
    let bytes = this.getCached_(offset);
    let window = this.headerWindow_;
    if (!bytes) {
      const end = length ? offset + Math.min(length, window) : offset + window;
      bytes = length
        ? await this.readCoalesced_(offset, end, signal)
        : (await this.read_(offset, end, signal)).bytes;
    }
    if (bytes.length < 2 || readUint16(bytes, 0) === Marker.EOC) {
      return null;
    }
    const components = this.header_.siz.components.length;
    for (;;) {
      try {
        const header = parseTilePartHeader(bytes, 0, components);
        if (header.length > 0 && bytes.length > header.length) {
          // The window may contain the next tile-parts, which saves requests for small tile-parts
          const next = offset + header.length;
          if (!this.cache_.has(next)) {
            this.setCached_(next, bytes.slice(header.length));
          }
          bytes = bytes.slice(0, header.length);
        }
        this.setCached_(offset, bytes);
        return header;
      } catch (error) {
        if (!(error instanceof IncompleteDataError)) {
          throw error;
        }
        if (bytes.length >= MAX_HEADER_LENGTH) {
          throw new Error(
            `The tile-part header at offset ${offset} exceeds ${MAX_HEADER_LENGTH} bytes`,
          );
        }
        window = Math.min(
          MAX_HEADER_LENGTH,
          Math.max(error.required, window * 4),
        );
        if (length) {
          if (error.required > length) {
            throw new Error(`Invalid tile-part header at offset ${offset}`);
          }
          window = Math.min(window, length);
        }
        const more = await this.read_(
          offset + bytes.length,
          offset + window,
          signal,
        );
        if (more.bytes.length === 0) {
          throw new Error(`Truncated tile-part header at offset ${offset}`);
        }
        bytes = concat(bytes, more.bytes);
      }
    }
  }

  /**
   * @return {number|null} The end of the codestream, if known.
   * @private
   */
  getCodestreamEnd_() {
    return this.codestreamEnd_ ?? this.size_;
  }

  /**
   * Reads the tile-part header at the given offset and adds the tile-part to the index.
   * @param {number} offset The offset of the SOT marker.
   * @return {Promise<TilePart|null>} The tile-part, `null` at the end of the codestream.
   * @private
   */
  readTilePartAt_(offset) {
    let promise = this.reads_.get(offset);
    if (!promise) {
      promise = this.readTilePartAtImpl_(offset);
      this.reads_.set(offset, promise);
      promise.catch(() => this.reads_.delete(offset));
    }
    return promise;
  }

  /**
   * @param {number} offset The offset of the SOT marker.
   * @return {Promise<TilePart|null>} The tile-part, `null` at the end of the codestream.
   * @private
   */
  async readTilePartAtImpl_(offset) {
    const end = this.getCodestreamEnd_();
    const header =
      end !== null && offset + 2 >= end
        ? null
        : await this.readTilePartHeader_(offset, null);
    if (!header) {
      this.endOffset_ = offset;
      return null;
    }
    let length = header.length;
    if (length === 0) {
      if (end === null) {
        throw new Error(
          'The length of the last tile-part is unknown, the file size is not available',
        );
      }
      length = end - 2 - offset;
    }
    const part = {
      offset,
      length,
      tile: header.tile,
      header,
      headerPromise: null,
    };
    const index = this.findPartIndex_(offset);
    const previous = this.parts_[index - 1];
    const next = this.parts_[index];
    if (
      header.parts !== 1 ||
      (previous && previous.tile >= part.tile) ||
      (next && next.tile <= part.tile)
    ) {
      this.ordered_ = false;
    }
    this.parts_.splice(index, 0, part);
    this.addTilePart_(part);
    return part;
  }

  /**
   * @param {number} offset The offset.
   * @return {number} The index of the first known tile-part at or after the offset.
   * @private
   */
  findPartIndex_(offset) {
    let low = 0;
    let high = this.parts_.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.parts_[mid].offset < offset) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    return low;
  }

  /**
   * Returns the gap of unknown tile-parts between the known tile-parts before
   * and after the tile. Only valid for ordered tile-parts.
   * @param {number} tile The tile index.
   * @return {{start: number, startTile: number, end: number|null, endTile: number}} The gap.
   * @private
   */
  getGap_(tile) {
    let low = 0;
    let high = this.parts_.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.parts_[mid].tile < tile) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    const previous = this.parts_[low - 1];
    const next = this.parts_[low];
    const {tilesX, tilesY} = this.header_.siz;
    return {
      start: previous ? previous.offset + previous.length : this.firstPart_,
      startTile: previous ? previous.tile : -1,
      end: next ? next.offset : this.getCodestreamEnd_(),
      endTile: next ? next.tile : tilesX * tilesY,
    };
  }

  /**
   * @return {number} The end of the chain of known tile-parts from the first tile-part.
   * @private
   */
  getChainEnd_() {
    let offset = this.firstPart_;
    for (const part of this.parts_) {
      if (part.offset !== offset) {
        break;
      }
      offset += part.length;
    }
    return offset;
  }

  /**
   * @param {number} tile The tile index.
   * @return {boolean} Whether all tile-parts of the tile are known.
   * @private
   */
  isComplete_(tile) {
    if (this.indexed_) {
      return true;
    }
    if (this.ordered_) {
      if (this.tileParts_.has(tile)) {
        return true;
      }
      const gap = this.getGap_(tile);
      if (gap.start !== gap.end && gap.start !== this.endOffset_) {
        return false;
      }
      // A tile without tile-part in its place may come later, so follow the chain
      this.ordered_ = false;
    }
    const parts = this.tileParts_.get(tile);
    if (parts) {
      const last = parts[parts.length - 1].header;
      if (last.parts > 0 && parts.length === last.parts) {
        return true;
      }
    }
    return this.endOffset_ !== null && this.getChainEnd_() === this.endOffset_;
  }

  /**
   * Makes progress in finding the tile-parts of the tile: reads the next
   * tile-part of the chain, or searches the gap that contains the tile if it is
   * far away from the known tile-parts, so that the gap can be followed in
   * parallel from several positions.
   * @param {number} tile The tile index.
   * @return {Promise<*>} Resolves once done.
   * @private
   */
  findStep_(tile) {
    if (!this.ordered_) {
      return this.readTilePartAt_(this.getChainEnd_());
    }
    const gap = this.getGap_(tile);
    if (
      tile - gap.startTile > SEARCH_DISTANCE &&
      gap.end !== null &&
      this.getSearchWindow_(gap) !== null &&
      this.failedSearches_ < MAX_FAILED_SEARCHES
    ) {
      let search = this.searches_.get(gap.start);
      if (!search) {
        search = this.search_(gap).finally(() =>
          this.searches_.delete(gap.start),
        );
        this.searches_.set(gap.start, search);
      }
      return search;
    }
    return this.readTilePartAt_(gap.start);
  }

  /**
   * Returns the size of the window to search for tile-parts in a gap, which
   * likely contains a tile-part and the start of the next one, based on the
   * average size of the unknown tile-parts in the gap.
   * @param {{start: number, startTile: number, end: number|null, endTile: number}} gap The gap.
   * @return {number|null} The size, or `null` if the tile-parts are too large
   * to be found more efficiently than by following the chain.
   * @private
   */
  getSearchWindow_(gap) {
    const count = gap.endTile - gap.startTile - 1;
    if (gap.end === null || count < 1) {
      return null;
    }
    // Twice the average size finds a tile-part and the next one with one request,
    // which is only worth the bytes for small tile-parts
    const average = Math.ceil((gap.end - gap.start) / count);
    const size = Math.max(Math.min(2 * average, SMALL_SEARCH_WINDOW), average);
    return size > this.maxSearchWindow_
      ? null
      : Math.max(MIN_SEARCH_WINDOW, size);
  }

  /**
   * Searches for a tile-part in the middle of a gap by reading a window and
   * scanning it for SOT markers, so that the gap is split in halves that can be
   * followed in parallel. Packet data never contains a 0xFF byte followed by a
   * byte above 0x8F, and a candidate is only accepted if the next tile-part (or
   * the end of the gap) follows it.
   * @param {{start: number, startTile: number, end: number, endTile: number}} gap The gap.
   * @return {Promise<void>} Resolves once done.
   * @private
   */
  async search_(gap) {
    const size = this.getSearchWindow_(gap);
    const estimate = (gap.start + gap.end) / 2;
    const from = Math.max(
      gap.start,
      Math.min(Math.floor(estimate - size / 2), gap.end - size),
    );
    const bytes = (await this.read_(from, Math.min(gap.end, from + size)))
      .bytes;
    for (let i = 0; i + 12 <= bytes.length; ++i) {
      if (
        bytes[i] !== 0xff ||
        bytes[i + 1] !== 0x90 ||
        bytes[i + 2] !== 0 ||
        bytes[i + 3] !== 10
      ) {
        continue;
      }
      const candidate = readUint16(bytes, i + 4);
      const length = readUint32(bytes, i + 6);
      const offset = from + i;
      if (
        candidate <= gap.startTile ||
        candidate >= gap.endTile ||
        length < 14 ||
        offset + length > gap.end
      ) {
        continue;
      }
      const next = i + length;
      let confirmed = offset + length === gap.end;
      if (!confirmed && next + 4 <= bytes.length) {
        confirmed =
          bytes[next] === 0xff &&
          ((bytes[next + 1] === 0x90 &&
            bytes[next + 2] === 0 &&
            bytes[next + 3] === 10) ||
            bytes[next + 1] === 0xd9);
      } else if (!confirmed) {
        try {
          await this.readTilePartAt_(offset + length);
          confirmed = true;
        } catch (_) {
          confirmed = false;
        }
      }
      if (confirmed) {
        if (!this.cache_.has(offset)) {
          this.setCached_(offset, bytes.slice(i));
        }
        await this.readTilePartAt_(offset);
        return;
      }
    }
    this.failedSearches_++;
  }

  /**
   * @param {TilePart} part The tile-part.
   * @param {AbortSignal} [signal] The abort signal.
   * @return {Promise<void>} Resolves once the header is read.
   * @private
   */
  ensureHeader_(part, signal) {
    if (part.header) {
      return Promise.resolve();
    }
    if (!part.headerPromise) {
      part.headerPromise = this.readTilePartHeader_(part.offset, part.length)
        .then((header) => {
          if (!header || header.tile !== part.tile) {
            throw header
              ? new TileMismatchError(part.offset)
              : new Error(`Invalid tile-part at offset ${part.offset}`);
          }
          part.header = header;
        })
        .finally(() => {
          part.headerPromise = null;
        });
    }
    return part.headerPromise;
  }

  /**
   * Returns the tile-parts of the given tile, with their headers.
   * @param {number} tile The tile index.
   * @param {AbortSignal} [signal] The abort signal.
   * @return {Promise<Array<TilePart>>} The tile-parts.
   */
  async getTileParts(tile, signal) {
    const {tilesX, tilesY} = this.header_.siz;
    if (!(tile >= 0 && tile < tilesX * tilesY)) {
      throw new Error(`Invalid tile index ${tile}`);
    }
    while (!this.isComplete_(tile)) {
      signal?.throwIfAborted();
      await this.findStep_(tile);
    }
    signal?.throwIfAborted();
    const parts = this.tileParts_.get(tile);
    if (!parts) {
      throw new Error(`Tile ${tile} not found`);
    }
    try {
      await Promise.all(parts.map((part) => this.ensureHeader_(part, signal)));
    } catch (error) {
      if (!(error instanceof TileMismatchError) || !parts[0].implied) {
        throw error;
      }
      // TLM markers without tile indices may list the tile-parts in another order than the tiles
      if (this.impliedTiles_) {
        this.impliedTiles_ = false;
        this.indexed_ = false;
        this.tileParts_ = new Map();
      }
      return this.getTileParts(tile, signal);
    }
    signal?.throwIfAborted();
    return parts;
  }

  /**
   * Returns the number of bytes to read from each tile-part to decode the tile
   * with `reduce` resolution levels discarded.
   * @param {number} tile The tile index.
   * @param {Array<TilePart>} parts The tile-parts with their headers.
   * @param {number} reduce The number of discarded resolution levels.
   * @return {Array<number>} The lengths, possibly fewer than tile-parts.
   */
  getRequiredLengths(tile, parts, reduce) {
    const full = parts.map((part) => part.length);
    const main = this.header_;
    if (
      reduce === 0 ||
      main.hasPOC ||
      parts.some(
        (part) =>
          part.header.hasPOC ||
          part.header.hasPPT ||
          !part.header.packetLengths ||
          part.header.headerLength +
            part.header.packetLengths.reduce((a, b) => a + b, 0) !==
            part.length,
      )
    ) {
      return full;
    }
    const first = parts[0].header;
    const cod = first.cod || main.cod;
    const cocs = first.cod ? first.cocs : {...main.cocs, ...first.cocs};
    const prefix = getPacketPrefix(main.siz, cod, cocs, tile, reduce);
    const total = parts.reduce(
      (sum, part) => sum + part.header.packetLengths.length,
      0,
    );
    if (!prefix || prefix.total !== total) {
      return full;
    }
    const lengths = [];
    let remaining = prefix.needed;
    for (const part of parts) {
      if (remaining <= 0) {
        break;
      }
      const packetLengths = part.header.packetLengths;
      if (packetLengths.length <= remaining) {
        lengths.push(part.length);
        remaining -= packetLengths.length;
        continue;
      }
      let length = part.header.headerLength;
      for (let i = 0; i < remaining; ++i) {
        length += packetLengths[i];
      }
      lengths.push(length);
      remaining = 0;
    }
    return lengths;
  }

  /**
   * Returns the number of bytes to read to decode the tile with `reduce`
   * resolution levels discarded.
   * @param {number} tile The tile index.
   * @param {number} reduce The number of discarded resolution levels.
   * @param {AbortSignal} [signal] The abort signal.
   * @return {Promise<number>} The number of bytes.
   */
  async getRequiredBytes(tile, reduce, signal) {
    const parts = await this.getTileParts(tile, signal);
    return this.getRequiredLengths(tile, parts, reduce).reduce(
      (a, b) => a + b,
      0,
    );
  }

  /**
   * @param {TilePart} part The tile-part.
   * @param {number} length The number of bytes to read from the start of the tile-part.
   * @param {AbortSignal} [signal] The abort signal.
   * @return {Promise<Uint8Array>} The bytes.
   * @private
   */
  async readTilePart_(part, length, signal) {
    const cached = this.getCached_(part.offset);
    if (cached && cached.length >= length) {
      return cached.subarray(0, length);
    }
    const start = cached ? cached.length : 0;
    const read = await this.readCoalesced_(
      part.offset + start,
      part.offset + length,
      signal,
    );
    if (read.length < length - start) {
      throw new Error(`Truncated tile-part at offset ${part.offset}`);
    }
    const bytes = cached ? concat(cached, read) : read;
    // A concurrent read may have cached more already
    const latest = this.cache_.get(part.offset);
    if (!latest || latest.length < bytes.length) {
      this.setCached_(part.offset, bytes);
    }
    return bytes;
  }

  /**
   * Reads a byte range, combined with other reads that are issued in the same
   * task if they are close (see the `coalesceRatio` option).
   * @param {number} start The start offset.
   * @param {number} end The end offset (exclusive).
   * @param {AbortSignal} [signal] The abort signal.
   * @return {Promise<Uint8Array>} The bytes.
   * @private
   */
  readCoalesced_(start, end, signal) {
    if (!this.coalesceRatio_) {
      return this.read_(start, end, signal).then((result) => result.bytes);
    }
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      this.batch_.push({start, end, resolve, reject, signal});
      if (!this.batchTimer_) {
        this.batchTimer_ = setTimeout(() => this.flushCoalesced_(), 0);
      }
    });
  }

  /**
   * @private
   */
  flushCoalesced_() {
    this.batchTimer_ = null;
    const items = this.batch_
      .filter((item) => {
        if (item.signal?.aborted) {
          item.reject(item.signal.reason);
          return false;
        }
        return true;
      })
      .sort((a, b) => a.start - b.start);
    this.batch_ = [];
    const groups = [];
    for (const item of items) {
      const group = groups[groups.length - 1];
      const gap = group ? item.start - group.end : Infinity;
      const needed = group ? group.needed + item.end - item.start : 0;
      if (
        gap <= Math.max(MIN_COALESCE_GAP, this.coalesceRatio_ * needed) &&
        Math.max(group.end, item.end) - group.start <= this.maxCoalescedBytes_
      ) {
        group.items.push(item);
        group.end = Math.max(group.end, item.end);
        group.needed = needed;
      } else {
        groups.push({
          start: item.start,
          end: item.end,
          needed: item.end - item.start,
          items: [item],
        });
      }
    }
    for (const group of groups) {
      // The combined request is aborted once all reads are aborted
      const controller = new AbortController();
      let active = group.items.length;
      const listeners = group.items.map((item) => {
        const listener = () => {
          item.reject(item.signal.reason);
          if (--active === 0) {
            controller.abort();
          }
        };
        item.signal?.addEventListener('abort', listener, {once: true});
        return listener;
      });
      // Long-lived signals would otherwise keep the results alive
      const unlisten = () =>
        group.items.forEach((item, i) =>
          item.signal?.removeEventListener('abort', listeners[i]),
        );
      this.read_(group.start, group.end, controller.signal).then(
        ({bytes}) => {
          unlisten();
          for (const item of group.items) {
            item.resolve(
              bytes.slice(item.start - group.start, item.end - group.start),
            );
          }
        },
        (error) => {
          unlisten();
          group.items.forEach((item) => item.reject(error));
        },
      );
    }
  }

  /**
   * Reads a tile and builds a codestream that contains only that tile, with
   * the data needed for the given resolution.
   * @param {number} tile The tile index.
   * @param {number} reduce The number of discarded resolution levels.
   * @param {Object} [options] Options.
   * @param {AbortSignal} [options.signal] The abort signal.
   * @param {number} [options.maxBytes] The maximum number of bytes to read for the tile.
   * @return {Promise<Uint8Array>} The codestream.
   */
  async readTile(tile, reduce, options = {}) {
    const {signal, maxBytes = Infinity} = options;
    const parts = await this.getTileParts(tile, signal);
    const first = parts[0].header;
    const cod = first.cod || this.header_.cod;
    const cocs = first.cod ? first.cocs : {...this.header_.cocs, ...first.cocs};
    const levels = Math.min(
      cod.levels,
      ...Object.values(cocs).map((style) => style.levels),
    );
    if (reduce > levels) {
      throw new Error(
        `Tile ${tile} has ${levels} decomposition levels, fewer than the ${reduce} needed for this resolution`,
      );
    }
    const lengths = this.getRequiredLengths(tile, parts, reduce);
    const total = lengths.reduce((a, b) => a + b, 0);
    if (total > maxBytes) {
      const megabytes = (total / 1048576).toFixed(1);
      throw new Error(
        `Tile ${tile} requires ${megabytes} MB, which exceeds the limit of ${(maxBytes / 1048576).toFixed(1)} MB`,
      );
    }
    const chunks = await Promise.all(
      lengths.map((length, i) => this.readTilePart_(parts[i], length, signal)),
    );
    return buildTileCodestream(this.template_, this.header_.siz, tile, chunks);
  }

  /**
   * Aborts all requests and releases the cached data.
   */
  dispose() {
    this.controller_.abort();
    if (this.batchTimer_) {
      clearTimeout(this.batchTimer_);
      this.batchTimer_ = null;
    }
    this.batch_.forEach((item) => item.reject(this.controller_.signal.reason));
    this.batch_ = [];
    this.cache_.clear();
    this.cachedBytes_ = 0;
  }
}
