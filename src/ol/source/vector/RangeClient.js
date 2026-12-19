/**
 * @module ol/source/vector/RangeClient
 */

/**
 * @typedef {Object} Options
 * @property {Object<string, string>} [headers] The HTTP headers to send.
 * @property {number} [maxCacheBytes=8388608] The number of recently read bytes to keep.
 * @property {number} [maxFileBytes=16777216] The maximum size of a file that is read completely
 * if the server ignores the range.
 */

/**
 * Reads byte ranges of a file through HTTP range requests, counts the requests
 * and keeps recently read ranges.
 */
export default class RangeClient {
  /**
   * @param {string} url The URL.
   * @param {Options} [options] Options.
   */
  constructor(url, options = {}) {
    /**
     * @type {string}
     */
    this.url = url;

    /**
     * @type {Object<string, string>}
     * @private
     */
    this.headers_ = options.headers || {};

    /**
     * @type {number}
     * @private
     */
    this.maxCacheBytes_ = options.maxCacheBytes ?? 8 * 1024 * 1024;

    /**
     * @type {number}
     * @private
     */
    this.maxFileBytes_ = options.maxFileBytes ?? 16 * 1024 * 1024;

    /**
     * @type {{bytes: number, requests: number}}
     */
    this.stats = {bytes: 0, requests: 0};

    /**
     * The signal for the requests of the current operation.
     * @type {AbortSignal|undefined}
     */
    this.signal = undefined;

    /**
     * @type {Array<{offset: number, bytes: Uint8Array}>}
     * @private
     */
    this.chunks_ = [];

    /**
     * @type {number}
     * @private
     */
    this.cacheSize_ = 0;

    /**
     * The size of the file, once known.
     * @type {number}
     */
    this.size = Infinity;
  }

  /**
   * @param {number} offset The offset.
   * @param {number} length The number of bytes.
   * @return {Uint8Array|null} The bytes, if cached.
   * @private
   */
  fromCache_(offset, length) {
    for (let i = this.chunks_.length - 1; i >= 0; i--) {
      const chunk = this.chunks_[i];
      const start = offset - chunk.offset;
      if (start >= 0 && start + length <= chunk.bytes.length) {
        return chunk.bytes.subarray(start, start + length);
      }
    }
    return null;
  }

  /**
   * @param {number} offset The offset.
   * @param {Uint8Array} bytes The bytes.
   * @private
   */
  toCache_(offset, bytes) {
    if (bytes.length > this.maxCacheBytes_ / 2) {
      return;
    }
    this.chunks_.push({offset, bytes});
    this.cacheSize_ += bytes.length;
    while (this.cacheSize_ > this.maxCacheBytes_) {
      this.cacheSize_ -= this.chunks_.shift().bytes.length;
    }
  }

  /**
   * Reads bytes of the file. Requests at least `minLength` bytes, so that
   * later reads can be served from the cache.
   * @param {number} offset The offset.
   * @param {number} length The number of bytes.
   * @param {number} [minLength] The minimum number of bytes to request.
   * @return {Promise<Uint8Array>} The bytes, fewer at the end of the file.
   */
  async read(offset, length, minLength = length) {
    const available = Math.min(length, this.size - offset);
    const cached = this.fromCache_(offset, Math.max(0, available));
    if (cached) {
      return cached;
    }
    const request = Math.max(length, minLength);
    const headers = Object.assign({}, this.headers_, {
      Range: `bytes=${offset}-${offset + request - 1}`,
    });
    this.stats.requests++;
    // Chromium's HTTP cache serializes parallel range requests to the same URL
    const response = await fetch(this.url, {
      headers,
      signal: this.signal,
      cache: 'no-store',
    });
    let bytes;
    if (response.status === 206) {
      bytes = new Uint8Array(await response.arrayBuffer());
      const total = response.headers.get('Content-Range')?.split('/')[1];
      if (total && total !== '*') {
        this.size = Number(total);
      } else if (bytes.length < request) {
        this.size = offset + bytes.length;
      }
    } else if (response.status === 416) {
      await response.body?.cancel();
      this.size = Math.min(this.size, offset);
      return new Uint8Array(0);
    } else if (response.ok) {
      // The server ignored the range: only small files are read completely
      const size = Number(response.headers.get('Content-Length'));
      if (!(size <= this.maxFileBytes_)) {
        await response.body?.cancel();
        throw new Error(
          `The server doesn't support HTTP range requests for ${this.url}`,
        );
      }
      const file = new Uint8Array(await response.arrayBuffer());
      this.stats.bytes += file.length;
      this.size = file.length;
      this.toCache_(0, file);
      return file.subarray(offset, offset + length);
    } else {
      await response.body?.cancel();
      throw new Error(
        `Request failed with status ${response.status} for ${this.url}`,
      );
    }
    this.stats.bytes += bytes.length;
    this.toCache_(offset, bytes);
    return bytes.subarray(0, length);
  }

  /**
   * Clears the cache.
   */
  clear() {
    this.chunks_ = [];
    this.cacheSize_ = 0;
  }
}
