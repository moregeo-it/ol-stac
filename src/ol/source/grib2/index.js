/**
 * @module ol/source/grib2/index
 */
import {
  INDICATOR_LENGTH,
  parseDataRepresentation,
  parseGridDefinition,
  parseIdentification,
  parseIndicator,
  parseProductDefinition,
  readUint,
} from './sections.js';

export {getSidecarIndexUrls} from './sidecar.js';

/**
 * Describes a field of a GRIB2 file. Which properties are available depends
 * on where the information comes from: a NOAA `.idx` sidecar file provides
 * `date`, `variable`, `level` and `forecast`, an ECMWF `.index` sidecar file
 * provides its MARS keys (e.g. `param`, `levtype`, `levelist`, `step`), and
 * reading the headers of the message provides the GRIB2 codes (`discipline`,
 * `category`, `parameter`, `surfaceType`, ...).
 * @typedef {Object} FieldInfo
 * @property {number} index The zero-based position of the field in the file,
 * counting the fields of multi-field messages separately.
 * @property {number} offset The byte offset of the message that contains the field.
 * @property {number} [length] The length of the message in bytes, if known.
 * @property {number} field The zero-based position of the field in its message.
 * @property {number} [message] The one-based number of the message (NOAA index only).
 * @property {string} [variable] The variable, e.g. `TMP` (NOAA) or `2t` (ECMWF).
 * @property {string} [level] The level, e.g. `2 m above ground` (NOAA) or `sfc` (ECMWF).
 * @property {string} [forecast] The forecast time, e.g. `anl` or `3 hour fcst` (NOAA) or `6` (ECMWF).
 * @property {number} [discipline] The discipline (code table 0.0).
 * @property {number} [category] The parameter category (code table 4.1).
 * @property {number} [parameter] The parameter number (code table 4.2).
 * @property {number} [productTemplate] The product definition template number.
 * @property {number} [gridTemplate] The grid definition template number.
 * @property {number} [packingTemplate] The data representation template number.
 * @property {number} [surfaceType] The type of the first fixed surface (code table 4.5).
 * @property {number} [surfaceValue] The value of the first fixed surface.
 * @property {number} [forecastTime] The forecast time in units of `forecastTimeUnit`.
 * @property {number} [forecastTimeUnit] The unit of the forecast time (code table 4.4).
 * @property {string} [referenceTime] The reference time (ISO 8601, UTC).
 * @property {number} [points] The number of grid points.
 */

/**
 * The keys of {@link FieldInfo} that are read from the message headers.
 * @type {Array<string>}
 */
export const HEADER_KEYS = [
  'discipline',
  'category',
  'parameter',
  'productTemplate',
  'gridTemplate',
  'packingTemplate',
  'surfaceType',
  'surfaceValue',
  'surface2Type',
  'surface2Value',
  'forecastTime',
  'forecastTimeUnit',
  'referenceTime',
  'centre',
  'points',
];

/**
 * The maximum size of a sidecar index file.
 * @type {number}
 */
const MAX_SIDECAR_BYTES = 20 * 1024 * 1024;

/**
 * Reads a byte range of a file: `length` bytes from `offset`, or up to the
 * end of the file if `length` is not given.
 * @typedef {function(number, number=): Promise<Uint8Array>} RangeReader
 */

/**
 * Reads the body of a response, but at most `limit` bytes.
 * @param {Response} response The response.
 * @param {number} limit The maximum number of bytes.
 * @return {Promise<Uint8Array|null>} The body, or `null` if it exceeds the limit.
 */
async function readBody(response, limit) {
  const size = Number(response.headers.get('Content-Length'));
  if (size > limit || !response.body) {
    await response.body?.cancel();
    return size > limit ? null : new Uint8Array(0);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) {
      break;
    }
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, position);
    position += chunk.length;
  }
  return bytes;
}

/**
 * Creates a function that reads byte ranges of a file through HTTP range
 * requests. Never downloads more than `maxBytes` per request, servers that
 * ignore the range are rejected.
 * @param {string} url The URL of the file.
 * @param {Object} [options] Options.
 * @param {Object<string, string>} [options.headers] Additional HTTP headers.
 * @param {AbortSignal} [options.signal] Aborts the requests.
 * @param {number} [options.maxBytes] The maximum number of bytes per request.
 * @return {RangeReader} The reader.
 */
export function createRangeReader(url, options = {}) {
  const maxBytes = options.maxBytes ?? Infinity;
  return async (offset, length) => {
    if (length > maxBytes) {
      throw new Error(
        `GRIB2: refusing to read ${length} bytes, the limit is ${maxBytes} bytes`,
      );
    }
    const last = length === undefined ? '' : offset + length - 1;
    const headers = Object.assign({}, options.headers, {
      Range: `bytes=${offset}-${last}`,
    });
    // Chromium's HTTP cache serializes parallel range requests to the same URL
    const response = await fetch(url, {
      headers,
      signal: options.signal,
      cache: 'no-store',
    });
    if (response.status === 206) {
      const limit = length ?? maxBytes;
      const buffer = await readBody(response, limit);
      if (!buffer) {
        throw new Error(
          `GRIB2: refusing to read more than ${limit} bytes from ${url}`,
        );
      }
      return buffer;
    }
    if (response.ok) {
      // The server ignored the range
      await response.body?.cancel();
      throw new Error(
        `GRIB2: the server doesn't support range requests for ${url}`,
      );
    }
    await response.body?.cancel();
    throw Object.assign(
      new Error(`GRIB2: unexpected response from ${url}: ${response.status}`),
      {status: response.status},
    );
  };
}

/**
 * Parses a NOAA (wgrib2) inventory file (`.idx`), e.g.
 * `1:0:d=2026121600:PRMSL:mean sea level:anl:`.
 * @param {string} text The inventory.
 * @return {Array<FieldInfo>|null} The fields, or `null` if the text is not an inventory.
 */
export function parseNoaaIndex(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const entries = [];
  for (const line of lines) {
    const parts = line.split(':');
    const match = /^(\d+)(?:\.(\d+))?$/.exec(parts[0]);
    const offset = Number(parts[1]);
    if (!match || parts.length < 6 || !Number.isSafeInteger(offset)) {
      return null;
    }
    entries.push({
      message: Number(match[1]),
      field: match[2] ? Number(match[2]) - 1 : 0,
      offset,
      date: parts[2].replace(/^d=/, ''),
      variable: parts[3],
      level: parts[4],
      forecast: parts[5],
    });
  }
  return toFields(entries, (entry) => entry);
}

/**
 * Parses an ECMWF index file (`.index`, JSON lines with `_offset` and `_length`).
 * The MARS keys are kept as they are, `param`, `levtype` (with `levelist`)
 * and `step` are also provided as `variable`, `level` and `forecast`.
 * @param {string} text The index.
 * @return {Array<FieldInfo>|null} The fields, or `null` if the text is not an index.
 */
export function parseEcmwfIndex(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const entries = [];
  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return null;
    }
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !Number.isSafeInteger(entry._offset) ||
      !Number.isSafeInteger(entry._length)
    ) {
      return null;
    }
    const {_offset, _length, ...keys} = entry;
    entries.push(
      Object.assign({}, keys, {
        offset: _offset,
        length: _length,
        field: 0,
        variable: keys.param,
        level:
          keys.levelist !== undefined
            ? `${keys.levtype} ${keys.levelist}`
            : keys.levtype,
        forecast: keys.step,
      }),
    );
  }
  return toFields(entries, (entry) => entry);
}

/**
 * Sorts the entries in file order, numbers them and derives the message
 * lengths from the offset of the next message where not given.
 * @param {Array<Object>} entries The entries.
 * @param {function(Object): Object} map Maps an entry to the field properties.
 * @return {Array<FieldInfo>|null} The fields, or `null` if there are none.
 */
function toFields(entries, map) {
  if (entries.length === 0) {
    return null;
  }
  const sorted = entries
    .map((entry, i) => ({entry, i}))
    .sort((a, b) => a.entry.offset - b.entry.offset || a.i - b.i)
    .map(({entry}) => entry);
  const offsets = [...new Set(sorted.map((entry) => entry.offset))];
  return sorted.map((entry, index) => {
    const field = /** @type {FieldInfo} */ (Object.assign({index}, map(entry)));
    if (field.length === undefined) {
      const next = offsets[offsets.indexOf(entry.offset) + 1];
      if (next !== undefined) {
        field.length = next - entry.offset;
      }
    }
    return field;
  });
}

/**
 * Parses a sidecar index file (NOAA `.idx` or ECMWF `.index`).
 * @param {string} text The content.
 * @return {Array<FieldInfo>|null} The fields, or `null` if the format is not recognized.
 */
export function parseSidecarIndex(text) {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    return parseEcmwfIndex(text);
  }
  return parseNoaaIndex(text);
}

/**
 * Reads exactly `size` bytes at an absolute offset of the file.
 * @typedef {function(number, number): Promise<Uint8Array>} ExactReader
 */

/**
 * Reads the headers of the fields of the message at the given offset.
 * The data sections are not read.
 * @param {ExactReader} readAt Reads bytes of the file.
 * @param {number} offset The offset of the message.
 * @return {Promise<{length: number, fields: Array<Object>, headerEnd: number}>}
 * The length of the message, the header information per field and the number
 * of bytes from the start of the message that were needed.
 */
export async function readMessageHeaders(readAt, offset) {
  const {discipline, length} = parseIndicator(
    await readAt(offset, INDICATOR_LENGTH),
  );
  let headerEnd = INDICATOR_LENGTH;
  const bytes = async (start, size) => {
    if (start + size > length) {
      throw new Error('GRIB2: invalid section structure');
    }
    headerEnd = Math.max(headerEnd, start + size);
    return readAt(offset + start, size);
  };
  const fields = [];
  let info = {discipline};
  let position = INDICATOR_LENGTH;
  while (position + 4 <= length) {
    const sectionHead = await bytes(position, Math.min(5, length - position));
    if (
      sectionHead[0] === 0x37 &&
      sectionHead[1] === 0x37 &&
      sectionHead[2] === 0x37 &&
      sectionHead[3] === 0x37
    ) {
      break;
    }
    const sectionLength = readUint(sectionHead, 0, 4);
    const number = sectionHead[4];
    if (sectionLength < 5 || position + sectionLength > length) {
      throw new Error('GRIB2: invalid section structure');
    }
    if (number === 1) {
      const {centre, referenceTime} = parseIdentification(
        await bytes(position, sectionLength),
      );
      Object.assign(info, {centre, referenceTime});
    } else if (number === 3) {
      const grid = parseGridDefinition(
        await bytes(position, Math.min(sectionLength, 96)),
      );
      Object.assign(info, {gridTemplate: grid.template, points: grid.points});
    } else if (number === 4) {
      const product = parseProductDefinition(
        await bytes(position, Math.min(sectionLength, 64)),
      );
      Object.assign(info, {
        productTemplate: product.template,
        category: product.category,
        parameter: product.parameter,
        forecastTime: product.forecastTime,
        forecastTimeUnit: product.forecastTimeUnit,
        surfaceType: product.surfaceType,
        surfaceValue: product.surfaceValue,
        surface2Type: product.surface2Type,
        surface2Value: product.surface2Value,
      });
    } else if (number === 5) {
      info.packingTemplate = parseDataRepresentation(
        await bytes(position, 11),
      ).template;
    } else if (number === 7) {
      fields.push(info);
      info = Object.assign({}, info);
      if (position + sectionLength >= length - 4) {
        // Only the end section follows, no need to read it
        break;
      }
    }
    position += sectionLength;
  }
  return {length, fields, headerEnd};
}

/**
 * Keeps recently read byte ranges per file, so that header windows and
 * messages are not requested twice.
 */
class ChunkCache {
  /**
   * @param {number} maxBytes The maximum number of bytes to keep.
   */
  constructor(maxBytes) {
    /**
     * @type {number}
     * @private
     */
    this.maxBytes_ = maxBytes;
    /**
     * @type {Array<{url: string, offset: number, bytes: Uint8Array}>}
     * @private
     */
    this.chunks_ = [];
    /**
     * @type {number}
     * @private
     */
    this.size_ = 0;
  }

  /**
   * @param {string} url The key of the file (URL and headers).
   * @param {number} offset The offset.
   * @param {number} size The number of bytes.
   * @return {Uint8Array|null} The bytes, if cached.
   */
  get(url, offset, size) {
    for (let i = this.chunks_.length - 1; i >= 0; i--) {
      const chunk = this.chunks_[i];
      const start = offset - chunk.offset;
      if (
        chunk.url === url &&
        start >= 0 &&
        start + size <= chunk.bytes.length
      ) {
        return chunk.bytes.subarray(start, start + size);
      }
    }
    return null;
  }

  /**
   * @param {string} url The key of the file (URL and headers).
   * @param {number} offset The offset.
   * @param {Uint8Array} bytes The bytes.
   */
  put(url, offset, bytes) {
    if (bytes.length > this.maxBytes_ / 2) {
      return;
    }
    this.chunks_.push({url, offset, bytes});
    this.size_ += bytes.length;
    while (this.size_ > this.maxBytes_) {
      this.size_ -= this.chunks_.shift().bytes.length;
    }
  }

  clear() {
    this.chunks_ = [];
    this.size_ = 0;
  }
}

const chunks = new ChunkCache(16 * 1024 * 1024);

const MIN_WINDOW = 4096;
export const MAX_WINDOW = 256 * 1024;

// Browsers open at most 6 HTTP/1.1 connections per host, more requests only queue
const HEADER_CONCURRENCY = 6;

/**
 * Sizes the window for reading the next message headers from the last two
 * messages, so that it only grows where that may save requests: to cover the
 * headers (e.g. a bitmap) that the last message needed, which would otherwise
 * take a second request per message, or to cover several messages if the
 * last two messages were small.
 * @param {Array<{needed: number, length: number}>} recent The last two messages.
 * @return {number} The number of bytes to read at once.
 */
export function getWindow(recent) {
  if (recent.length === 0) {
    return MIN_WINDOW;
  }
  const needed = recent[recent.length - 1].needed + 1024;
  let window = needed > MIN_WINDOW ? needed : MIN_WINDOW;
  const several = 8 * Math.max(...recent.map((m) => m.length));
  if (recent.length > 1 && several <= MAX_WINDOW) {
    window = Math.max(window, several);
  }
  return Math.min(window, MAX_WINDOW);
}

/**
 * Index of the fields of a GRIB2 file. Uses a sidecar index file if one is
 * found, otherwise reads the headers of the messages one after another
 * through range requests, as far as needed.
 */
export class Grib2Index {
  /**
   * @param {string} url The URL of the GRIB2 file.
   * @param {Object} [options] Options.
   * @param {Array<string>} [options.indexUrls] The URLs of sidecar index files to try, in order.
   * @param {number} [options.maxScanMessages] The maximum number of messages whose headers are read.
   * @param {Object<string, string>|null} [options.headers] The HTTP headers of the requests, the
   * cached bytes are only shared between indexes with the same headers.
   */
  constructor(url, options = {}) {
    /**
     * @type {string}
     */
    this.url = url;

    /**
     * @type {string}
     * @private
     */
    this.cacheKey_ = JSON.stringify([url, options.headers || null]);

    /**
     * @type {Array<string>}
     * @private
     */
    this.indexUrls_ = options.indexUrls || [];

    /**
     * @type {number}
     * @private
     */
    this.maxScanMessages_ = options.maxScanMessages ?? 100;

    /**
     * The fields from the sidecar index, `null` if there's none.
     * @type {Promise<Array<FieldInfo>|null>|null}
     * @private
     */
    this.sidecar_ = null;

    /**
     * The fields found by reading the message headers so far.
     * @type {Array<FieldInfo>}
     */
    this.scanned = [];

    /**
     * The offset of the next message to read, `null` once the end is reached.
     * @type {number|null}
     * @private
     */
    this.nextOffset_ = 0;

    /**
     * @type {number}
     * @private
     */
    this.scannedMessages_ = 0;

    /**
     * The number of bytes to read at once while scanning, adapted to the
     * size of the headers (incl. bitmaps) and messages seen so far.
     * @type {number}
     * @private
     */
    this.window_ = MIN_WINDOW;

    /**
     * The bytes needed for the headers and the lengths of the last two
     * messages, to size the window.
     * @type {Array<{needed: number, length: number}>}
     * @private
     */
    this.recent_ = [];

    /**
     * The size of the file, once a read reached its end.
     * @type {number}
     * @private
     */
    this.fileSize_ = Infinity;

    /**
     * @type {Promise<void>}
     * @private
     */
    this.pending_ = Promise.resolve();
  }

  /**
   * Reads bytes of the file, from the cache if possible. Requests at least
   * `window` bytes to serve later reads from the cache.
   * @param {RangeReader} read Reads byte ranges of the file.
   * @param {number} offset The offset.
   * @param {number} [size] The number of bytes, up to the end of the file if not given.
   * @param {number} [window] The minimum number of bytes to request.
   * @return {Promise<Uint8Array>} The bytes.
   */
  async read(read, offset, size, window = 0) {
    if (size === undefined && Number.isFinite(this.fileSize_)) {
      const cached = chunks.get(
        this.cacheKey_,
        offset,
        this.fileSize_ - offset,
      );
      if (cached) {
        return cached;
      }
    } else if (size !== undefined) {
      const cached = chunks.get(this.cacheKey_, offset, size);
      if (cached) {
        return cached;
      }
    }
    const bytes =
      size === undefined
        ? await read(offset)
        : await read(offset, Math.max(size, window));
    chunks.put(this.cacheKey_, offset, bytes);
    if (size === undefined || bytes.length < Math.max(size, window)) {
      this.fileSize_ = offset + bytes.length;
    }
    if (size === undefined) {
      return bytes;
    }
    if (bytes.length < size) {
      throw new Error('GRIB2: the message is incomplete');
    }
    return bytes.subarray(0, size);
  }

  /**
   * Returns the fields from the sidecar index file, if one is found.
   * The result, also the absence of an index file, is kept.
   * @param {Object<string, string>|null} headers HTTP headers.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Array<FieldInfo>|null>} The fields, or `null`.
   */
  async getSidecarFields(headers, signal) {
    if (!this.sidecar_) {
      this.sidecar_ = this.loadSidecar_(headers, signal);
      this.sidecar_.catch(() => {
        this.sidecar_ = null;
      });
    }
    try {
      return await this.sidecar_;
    } catch (error) {
      if (signal?.aborted || error?.name !== 'AbortError') {
        throw error;
      }
      // Aborted by another source that shares the request
      return this.getSidecarFields(headers, signal);
    }
  }

  /**
   * Tries the index URLs one after another, which needs fewer requests
   * than trying them in parallel if one of the first is found.
   * @param {Object<string, string>|null} headers HTTP headers.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Array<FieldInfo>|null>} The fields, or `null`.
   * @private
   */
  async loadSidecar_(headers, signal) {
    for (const url of this.indexUrls_) {
      let response;
      try {
        response = await fetch(url, headers ? {headers, signal} : {signal});
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        continue;
      }
      const body = await readBody(response, MAX_SIDECAR_BYTES);
      const fields = body && parseSidecarIndex(new TextDecoder().decode(body));
      if (fields) {
        return fields;
      }
    }
    return null;
  }

  /**
   * Reads the message headers until a field matches or the scan limit is reached.
   * @param {RangeReader} read Reads byte ranges of the GRIB2 file.
   * @param {function(FieldInfo): boolean} [stop] Stops once a field matches.
   * @return {Promise<Array<FieldInfo>>} The fields found so far.
   */
  scan(read, stop = () => false) {
    const readAt = (offset, size) =>
      this.read(read, offset, size, this.window_);
    const run = async () => {
      if (this.scanned.some(stop)) {
        return;
      }
      while (this.nextOffset_ !== null) {
        if (this.scannedMessages_ >= this.maxScanMessages_) {
          throw new Error(
            `GRIB2: no matching field found in the first ${this.maxScanMessages_} messages`,
          );
        }
        const offset = this.nextOffset_;
        if (offset >= this.fileSize_) {
          this.nextOffset_ = null;
          break;
        }
        let headers;
        try {
          headers = await readMessageHeaders(readAt, offset);
        } catch (error) {
          if (
            offset > 0 &&
            (error.status === 416 ||
              /no GRIB message|incomplete/.test(error.message))
          ) {
            // The end of the file (or trailing bytes that are no message)
            this.nextOffset_ = null;
            break;
          }
          throw error;
        }
        const found = headers.fields.map((info, field) =>
          Object.assign(info, {
            index: this.scanned.length + field,
            offset,
            length: headers.length,
            field,
          }),
        );
        this.scanned.push(...found);
        this.scannedMessages_++;
        this.nextOffset_ = offset + headers.length;
        this.adaptWindow_(headers);
        if (found.some(stop)) {
          return;
        }
      }
    };
    const result = this.pending_.then(run);
    this.pending_ = result.catch(() => {});
    return result.then(() => this.scanned);
  }

  /**
   * Reads the headers of the messages at the offsets of the sidecar index,
   * several at once, and returns the first field in file order that matches.
   * The properties from the sidecar index are kept.
   * @param {RangeReader} read Reads byte ranges of the GRIB2 file.
   * @param {Array<FieldInfo>} fields The fields of the sidecar index.
   * @param {function(FieldInfo): boolean} match Selects the field.
   * @param {AbortSignal} [signal] Stops reading further headers.
   * @return {Promise<FieldInfo|null>} The field, or `null` if none matches.
   */
  async searchHeaders(read, fields, match, signal) {
    /** @type {Array<{offset: number, length: number|undefined, fields: Array<FieldInfo>}>} */
    const messages = [];
    for (const field of fields) {
      const last = messages[messages.length - 1];
      if (last?.offset === field.offset) {
        last.fields.push(field);
      } else {
        messages.push({
          offset: field.offset,
          length: field.length,
          fields: [field],
        });
      }
    }
    const count = Math.min(messages.length, this.maxScanMessages_);
    /** @type {Array<{field?: FieldInfo, error?: Error}>} */
    const results = [];
    // Messages after a match or an error are not read, as in a sequential scan
    let limit = count;
    let next = 0;
    const work = async () => {
      while (next < limit && !signal?.aborted) {
        const i = next++;
        const message = messages[i];
        const end = message.offset + (message.length ?? Infinity);
        try {
          const headers = await readMessageHeaders(
            (offset, size) =>
              this.read(
                read,
                offset,
                size,
                Math.min(this.window_, end - offset),
              ),
            message.offset,
          );
          this.adaptWindow_(headers);
          const first = message.fields[0].index;
          const found = headers.fields.map((info, field) =>
            Object.assign({}, message.fields[field], info, {
              index: first + field,
              offset: message.offset,
              length: headers.length,
              field,
            }),
          );
          results[i] = {field: found.find(match)};
          if (results[i].field) {
            limit = Math.min(limit, i + 1);
          }
        } catch (error) {
          results[i] = {error};
          limit = Math.min(limit, i + 1);
        }
      }
    };
    await Promise.all(Array.from({length: HEADER_CONCURRENCY}, work));
    signal?.throwIfAborted();
    for (let i = 0; i < limit; i++) {
      if (results[i].error) {
        throw results[i].error;
      }
      if (results[i].field) {
        return results[i].field;
      }
    }
    if (count < messages.length) {
      throw new Error(
        `GRIB2: no matching field found in the first ${this.maxScanMessages_} messages`,
      );
    }
    return null;
  }

  /**
   * @param {{headerEnd: number, length: number}} headers The headers of the last message read.
   * @private
   */
  adaptWindow_(headers) {
    this.recent_ = this.recent_
      .slice(-1)
      .concat({needed: headers.headerEnd, length: headers.length});
    this.window_ = getWindow(this.recent_);
  }
}

/**
 * Checks whether a field matches a filter: all properties of the filter
 * must be equal to the properties of the field (compared as strings).
 * @param {FieldInfo} field The field.
 * @param {Object<string, *>} filter The filter.
 * @return {boolean} `true` if the field matches.
 */
export function matchesFilter(field, filter) {
  return Object.keys(filter).every(
    (key) =>
      field[key] !== undefined && String(field[key]) === String(filter[key]),
  );
}

/**
 * @type {Map<string, Grib2Index>}
 */
const cache = new Map();
const CACHE_SIZE = 20;

/**
 * Returns the (cached) index for the given URL.
 * @param {string} url The URL of the GRIB2 file.
 * @param {Object} [options] Options for a new index, see {@link Grib2Index}.
 * @return {Grib2Index} The index.
 */
export function getIndex(url, options) {
  const key = JSON.stringify([
    url,
    options?.indexUrls || [],
    options?.maxScanMessages ?? 100,
    options?.headers || null,
  ]);
  let index = cache.get(key);
  if (index) {
    // Keeps the most recently used entries
    cache.delete(key);
  } else {
    index = new Grib2Index(url, options);
  }
  cache.set(key, index);
  if (cache.size > CACHE_SIZE) {
    cache.delete(cache.keys().next().value);
  }
  return index;
}

/**
 * Clears the index cache and the cached bytes.
 */
export function clearIndexCache() {
  cache.clear();
  chunks.clear();
}
