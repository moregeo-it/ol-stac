/**
 * @module ol/featureloader/geopackage/HttpReader
 */

/**
 * @typedef {Object} Options
 * @property {number} [maxCacheBytes=8388608] The maximum size of the page cache in bytes. Pages that are read
 * in gaps without being requested are cached separately, up to the same size.
 * @property {number} [maxGapBytes=1048576] Pages that are requested together are merged into a single
 * request if they are at most this many bytes apart.
 * @property {number} [maxOverhead=2] Gaps are merged (smallest first) as long as the bytes in the gaps
 * don't exceed this ratio of the requested bytes, i.e. `2` reads at most three times the requested bytes.
 * @property {number} [maxRequestBytes=4194304] The maximum size of a merged request in bytes.
 * @property {number} [maxConcurrency=16] The maximum number of parallel requests.
 */

/**
 * @typedef {Object} PendingPage
 * @property {number} page The page number.
 * @property {boolean} cache Whether to cache the page.
 * @property {function(Uint8Array):void} resolve Resolves the page.
 * @property {function(*):void} reject Rejects the page.
 */

/**
 * @param {*} error The error.
 * @return {boolean} Whether the error is caused by an aborted request.
 */
export function isAbortError(error) {
  return Boolean(error) && error.name === 'AbortError';
}

/**
 * @param {AbortSignal|undefined} signal The signal.
 */
function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  }
}

/**
 * Rejects once the signal aborts, without aborting the promise that other callers share.
 * @param {Promise<Uint8Array>} promise The shared promise.
 * @param {AbortSignal} signal The signal of this caller.
 * @return {Promise<Uint8Array>} The promise of this caller.
 */
function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal);
    const onAbort = () =>
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, {once: true});
    promise
      .finally(() => signal.removeEventListener('abort', onAbort))
      .then(resolve, reject);
  });
}

/**
 * @classdesc
 * Reads fixed-size pages of a remote file through HTTP range requests.
 * Pages are cached (least recently used pages are evicted first), concurrent
 * requests for nearby pages are merged and the number of parallel requests is limited.
 * Has no dependencies on OpenLayers.
 */
class HttpReader {
  /**
   * @param {import("../range/RangeClient.js").default} client Reads the byte ranges.
   * @param {Options} [options] The options.
   */
  constructor(client, options = {}) {
    /**
     * @type {import("../range/RangeClient.js").default}
     * @private
     */
    this.client_ = client;

    /**
     * @type {number}
     * @private
     */
    this.maxCacheBytes_ = options.maxCacheBytes ?? 8 * 1024 * 1024;

    /**
     * @type {number}
     * @private
     */
    this.maxGapBytes_ = options.maxGapBytes ?? 1024 * 1024;

    /**
     * @type {number}
     * @private
     */
    this.maxOverhead_ = options.maxOverhead ?? 2;

    /**
     * @type {number}
     * @private
     */
    this.maxRequestBytes_ = options.maxRequestBytes ?? 4 * 1024 * 1024;

    /**
     * @type {number}
     * @private
     */
    this.maxConcurrency_ = options.maxConcurrency ?? 16;

    /**
     * The page size in bytes, 0 until set.
     * @type {number}
     */
    this.pageSize = 0;

    /**
     * Statistics about the requests made so far.
     * @type {{requests: number, bytes: number}}
     */
    this.stats = client.stats;

    /**
     * @type {Map<number, Uint8Array>}
     * @private
     */
    this.cache_ = new Map();

    /**
     * @type {number}
     * @private
     */
    this.cacheBytes_ = 0;

    /**
     * Pages that were read without being requested, kept separately so that
     * they don't evict the requested pages.
     * @type {Map<number, Uint8Array>}
     * @private
     */
    this.extraCache_ = new Map();

    /**
     * @type {number}
     * @private
     */
    this.extraCacheBytes_ = 0;

    /**
     * @type {Map<number, Promise<Uint8Array>>}
     * @private
     */
    this.inflight_ = new Map();

    /**
     * @type {Map<AbortSignal|null, Array<PendingPage>>}
     * @private
     */
    this.queue_ = new Map();

    /**
     * @type {any}
     * @private
     */
    this.flushTimer_ = null;

    /**
     * @type {number}
     * @private
     */
    this.active_ = 0;

    /**
     * @type {Array<function():void>}
     * @private
     */
    this.waiting_ = [];
  }

  /**
   * @param {number} pageSize The page size in bytes.
   */
  setPageSize(pageSize) {
    if (pageSize !== this.pageSize) {
      this.pageSize = pageSize;
      this.clearCache();
    }
  }

  /**
   * Removes all pages from the cache.
   */
  clearCache() {
    this.cache_.clear();
    this.cacheBytes_ = 0;
    this.extraCache_.clear();
    this.extraCacheBytes_ = 0;
  }

  /**
   * Reads a byte range, bypassing the page cache.
   * @param {number} start The first byte.
   * @param {number} length The number of bytes.
   * @param {AbortSignal} [signal] Aborts the request.
   * @return {Promise<Uint8Array>} The bytes, shorter than `length` at the end of the file.
   */
  async readRange(start, length, signal) {
    return await this.fetchRange_(start, start + length - 1, signal);
  }

  /**
   * Adds consecutive pages to the cache, starting at the given page number.
   * @param {number} firstPage The (1-based) number of the first page.
   * @param {Uint8Array} bytes The bytes of the pages.
   */
  putPages(firstPage, bytes) {
    const size = this.pageSize;
    for (let i = 0; (i + 1) * size <= bytes.length; i++) {
      this.addToCache_(firstPage + i, bytes.slice(i * size, (i + 1) * size));
    }
  }

  /**
   * @param {number} page The (1-based) page number.
   * @param {AbortSignal} [signal] Aborts the request.
   * @param {boolean} [cache] Whether to cache the page.
   * @return {Promise<Uint8Array>} The page.
   */
  getPage(page, signal = undefined, cache = true) {
    const cached = this.cache_.get(page);
    if (cached) {
      this.cache_.delete(page);
      this.cache_.set(page, cached);
      return Promise.resolve(cached);
    }
    const extra = this.extraCache_.get(page);
    if (extra) {
      this.extraCache_.delete(page);
      this.extraCacheBytes_ -= extra.length;
      if (cache) {
        this.addToCache_(page, extra);
      }
      return Promise.resolve(extra);
    }
    const inflight = this.inflight_.get(page);
    if (inflight) {
      // Another (possibly aborted) caller requested the page already
      const shared = inflight.catch((error) => {
        if (isAbortError(error) && !(signal && signal.aborted)) {
          return this.getPage(page, signal, cache);
        }
        throw error;
      });
      return signal ? abortable(shared, signal) : shared;
    }
    const promise = new Promise((resolve, reject) => {
      throwIfAborted(signal);
      const key = signal || null;
      let list = this.queue_.get(key);
      if (!list) {
        list = [];
        this.queue_.set(key, list);
      }
      list.push({page, cache, resolve, reject});
      if (!this.flushTimer_) {
        this.flushTimer_ = setTimeout(() => this.flush_(), 0);
      }
    });
    this.inflight_.set(page, promise);
    const cleanup = () => this.inflight_.delete(page);
    promise.then(cleanup, cleanup);
    return promise;
  }

  /**
   * @param {Array<number>} pages The (1-based) page numbers.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @param {boolean} [cache] Whether to cache the pages.
   * @return {Promise<Array<Uint8Array>>} The pages, in the given order.
   */
  getPages(pages, signal = undefined, cache = true) {
    return Promise.all(pages.map((page) => this.getPage(page, signal, cache)));
  }

  /**
   * @private
   */
  flush_() {
    this.flushTimer_ = null;
    const queue = this.queue_;
    this.queue_ = new Map();
    for (const [signal, list] of queue) {
      list.sort((a, b) => a.page - b.page);
      const maxGap = Math.floor(this.maxGapBytes_ / this.pageSize);
      const maxPages = Math.max(
        1,
        Math.floor(this.maxRequestBytes_ / this.pageSize),
      );
      // Merging the smallest gaps first saves the most requests for the extra bytes
      const gaps = [];
      for (let i = 1; i < list.length; i++) {
        gaps.push(list[i].page - list[i - 1].page - 1);
      }
      gaps.sort((a, b) => a - b);
      const budget = list.length * this.maxOverhead_;
      let threshold = 0;
      let sum = 0;
      // Gaps of the threshold size that fit into the budget
      let atThreshold = 0;
      for (const gap of gaps) {
        if (gap > maxGap || sum + gap > budget) {
          break;
        }
        sum += gap;
        atThreshold = gap === threshold ? atThreshold + 1 : 1;
        threshold = gap;
      }
      let run = [list[0]];
      const runs = [run];
      for (let i = 1; i < list.length; i++) {
        const entry = list[i];
        const first = run[0].page;
        const last = run[run.length - 1].page;
        const gap = entry.page - last - 1;
        if (
          (gap < threshold || (gap === threshold && atThreshold > 0)) &&
          entry.page - first < maxPages
        ) {
          if (gap === threshold) {
            atThreshold--;
          }
          run.push(entry);
        } else {
          run = [entry];
          runs.push(run);
        }
      }
      for (const entries of runs) {
        this.loadRun_(entries, signal || undefined);
      }
    }
  }

  /**
   * @param {Array<PendingPage>} entries The pages to load, sorted.
   * @param {AbortSignal} [signal] Aborts the request.
   * @private
   */
  async loadRun_(entries, signal) {
    const size = this.pageSize;
    const first = entries[0].page;
    const last = entries[entries.length - 1].page;
    try {
      const bytes = await this.fetchRange_(
        (first - 1) * size,
        last * size - 1,
        signal,
      );
      const requested = new Set();
      for (const entry of entries) {
        requested.add(entry.page);
        const offset = (entry.page - first) * size;
        if (offset + size > bytes.length) {
          entry.reject(new Error(`Page ${entry.page} is beyond the file end`));
          continue;
        }
        const page = bytes.slice(offset, offset + size);
        if (entry.cache) {
          this.addToCache_(entry.page, page);
        }
        entry.resolve(page);
      }
      // The pages in the gaps are often needed next, e.g. overflow pages after their leaf page
      for (let p = first + 1; p < last; p++) {
        const offset = (p - first) * size;
        if (!requested.has(p) && !this.cache_.has(p)) {
          this.addToCache_(p, bytes.slice(offset, offset + size), true);
        }
      }
    } catch (error) {
      for (const entry of entries) {
        entry.reject(error);
      }
    }
  }

  /**
   * @param {number} page The page number.
   * @param {Uint8Array} bytes The page.
   * @param {boolean} [extra] Whether the page was read without being requested.
   * @private
   */
  addToCache_(page, bytes, extra = false) {
    const cache = extra ? this.extraCache_ : this.cache_;
    if (cache.has(page)) {
      return;
    }
    cache.set(page, bytes);
    let size =
      (extra ? this.extraCacheBytes_ : this.cacheBytes_) + bytes.length;
    // Gap pages must survive until the next reads of a view need them, merged requests are up to 4 MiB
    const max = this.maxCacheBytes_;
    for (const [key, value] of cache) {
      if (size <= max) {
        break;
      }
      cache.delete(key);
      size -= value.length;
    }
    if (extra) {
      this.extraCacheBytes_ = size;
    } else {
      this.cacheBytes_ = size;
    }
  }

  /**
   * @param {AbortSignal} [signal] The signal.
   * @return {Promise<void>} Resolves once a request slot is available.
   * @private
   */
  async acquire_(signal) {
    while (this.active_ >= this.maxConcurrency_) {
      throwIfAborted(signal);
      await new Promise((resolve, reject) => {
        const cleanup = new AbortController();
        const waiter = () => {
          cleanup.abort();
          resolve();
        };
        signal?.addEventListener(
          'abort',
          () => {
            this.waiting_.splice(this.waiting_.indexOf(waiter), 1);
            reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
          },
          {once: true, signal: cleanup.signal},
        );
        this.waiting_.push(waiter);
      });
    }
    this.active_++;
  }

  /**
   * @private
   */
  release_() {
    this.active_--;
    const next = this.waiting_.shift();
    if (next) {
      next();
    }
  }

  /**
   * @param {number} start The first byte.
   * @param {number} end The last byte (inclusive).
   * @param {AbortSignal} [signal] Aborts the request.
   * @return {Promise<Uint8Array>} The bytes.
   * @private
   */
  async fetchRange_(start, end, signal) {
    throwIfAborted(signal);
    await this.acquire_(signal);
    try {
      return await this.client_.read(start, end - start + 1, undefined, signal);
    } finally {
      this.release_();
    }
  }
}

export default HttpReader;
