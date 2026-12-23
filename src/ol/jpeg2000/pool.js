/**
 * @module ol/jpeg2000/pool
 */
import {create as createWorker} from './worker.js';

/**
 * @typedef {Object} DecodedImage
 * @property {ArrayBuffer} data The pixel data, pixel interleaved.
 * @property {number} bitsPerSample The bits per sample.
 * @property {number} components The number of components.
 * @property {boolean} signed Whether the samples are signed.
 */

/**
 * @typedef {Object} Job
 * @property {number} id The job id.
 * @property {ArrayBuffer} codestream The codestream.
 * @property {number} reduce The number of discarded resolution levels.
 * @property {function(DecodedImage): void} resolve Resolves the job.
 * @property {function(*): void} reject Rejects the job.
 * @property {AbortSignal|undefined} signal The abort signal.
 */

/**
 * @typedef {Object} WorkerState
 * @property {Worker} worker The worker.
 * @property {Job|null} job The job that is being decoded.
 */

/**
 * Decodes JPEG 2000 codestreams in a bounded pool of web workers.
 * Jobs are queued until a worker is idle.
 */
export class DecoderPool {
  /**
   * @param {number} size The maximum number of workers.
   */
  constructor(size) {
    /**
     * @type {number}
     * @private
     */
    this.size_ = size;

    /**
     * @type {Array<WorkerState>}
     * @private
     */
    this.workers_ = [];

    /**
     * @type {Array<Job>}
     * @private
     */
    this.queue_ = [];

    /**
     * @type {number}
     * @private
     */
    this.nextId_ = 0;
  }

  /**
   * @return {WorkerState} The worker.
   * @private
   */
  createWorker_() {
    const worker = createWorker();
    const state = {worker, job: null};
    worker.onmessage = (event) => {
      const job = state.job;
      state.job = null;
      if (job && job.id === event.data.id) {
        if (event.data.error) {
          job.reject(new Error(event.data.error));
        } else {
          job.resolve(event.data);
        }
      }
      this.next_();
    };
    worker.onerror = (event) => {
      event.preventDefault();
      const job = state.job;
      state.job = null;
      worker.terminate();
      this.workers_.splice(this.workers_.indexOf(state), 1);
      job?.reject(
        new Error(
          `The JPEG 2000 decoder failed: ${event.message || 'unknown'}`,
        ),
      );
      this.next_();
    };
    this.workers_.push(state);
    return state;
  }

  /**
   * Starts the next queued jobs on idle workers.
   * @private
   */
  next_() {
    while (this.queue_.length > 0) {
      let state = this.workers_.find((s) => !s.job);
      if (!state) {
        if (this.workers_.length >= this.size_) {
          return;
        }
        state = this.createWorker_();
      }
      const job = this.queue_.shift();
      if (job.signal?.aborted) {
        continue;
      }
      state.job = job;
      state.worker.postMessage(
        {id: job.id, codestream: job.codestream, reduce: job.reduce},
        [job.codestream],
      );
    }
  }

  /**
   * Decodes a codestream. The codestream's buffer is transferred to the worker.
   * @param {Uint8Array} codestream The codestream.
   * @param {number} reduce The number of discarded resolution levels.
   * @param {AbortSignal} [signal] The abort signal. An aborted job is removed
   * from the queue, a running job is discarded once decoded.
   * @return {Promise<DecodedImage>} The decoded image.
   */
  decode(codestream, reduce, signal) {
    signal?.throwIfAborted();
    const buffer =
      codestream.byteOffset === 0 &&
      codestream.byteLength === codestream.buffer.byteLength
        ? codestream.buffer
        : codestream.slice().buffer;
    /** @type {function(): void} */
    let onAbort;
    const promise = new Promise((resolve, reject) => {
      const job = {
        id: this.nextId_++,
        codestream: /** @type {ArrayBuffer} */ (buffer),
        reduce,
        resolve,
        reject,
        signal,
      };
      onAbort = () => {
        const index = this.queue_.indexOf(job);
        if (index >= 0) {
          this.queue_.splice(index, 1);
        }
        reject(signal.reason);
      };
      signal?.addEventListener('abort', onAbort, {once: true});
      this.queue_.push(job);
      this.next_();
    });
    if (signal) {
      // Long-lived signals would otherwise keep the decoded images alive
      const unlisten = () => signal.removeEventListener('abort', onAbort);
      promise.then(unlisten, unlisten);
    }
    return promise;
  }
}

/**
 * @type {DecoderPool|null}
 */
let pool = null;

/**
 * Returns the shared decoder pool, which uses up to four workers (one less than
 * the number of logical processors).
 * @return {DecoderPool} The pool.
 */
export function getDecoderPool() {
  if (!pool) {
    const cores =
      typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
    pool = new DecoderPool(Math.max(1, Math.min(4, cores - 1)));
  }
  return pool;
}
