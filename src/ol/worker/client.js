/**
 * @module ol/worker/client
 */
import {getTransferables} from './transfer.js';

/**
 * @typedef {Object<string, function(*, AbortSignal):*>} Handlers
 */

/**
 * @typedef {Object} CallOptions
 * @property {AbortSignal} [signal] Aborts the call.
 * @property {Array<Transferable>} [transfer] Objects to transfer to the worker,
 * by default the buffers of the typed arrays in the parameters.
 */

/**
 * @typedef {Object} PendingCall
 * @property {function(*):void} resolve Resolves the call.
 * @property {function(*):void} reject Rejects the call.
 * @property {function():void} [cleanup] Removes the abort listener.
 */

/**
 * @param {{name?: string, message?: string}} data The serialized error.
 * @return {Error} The error.
 */
function toError(data) {
  if (data.name === 'AbortError') {
    return new DOMException(data.message || 'Aborted', 'AbortError');
  }
  const error = new Error(data.message || 'The web worker failed');
  if (data.name) {
    error.name = data.name;
  }
  return error;
}

/**
 * @return {boolean} Whether web workers are available.
 */
export function hasWorkers() {
  return typeof Worker !== 'undefined' && typeof Blob !== 'undefined';
}

/**
 * Calls the functions that a module exposes (see `expose` in `./expose.js`)
 * in a web worker. Without web workers, the functions run on the main thread.
 */
export class WorkerClient {
  /**
   * @param {Object} options Options.
   * @param {function():Promise<Worker>|Worker} [options.create] Creates the worker.
   * @param {function():Promise<Handlers>} options.handlers Loads the functions for the
   * main thread, used if `create` isn't given, web workers aren't available or the worker
   * can't be created.
   */
  constructor(options) {
    /**
     * @type {function():Promise<Worker>|Worker|undefined}
     * @private
     */
    this.create_ = options.create;

    /**
     * @type {function():Promise<Handlers>}
     * @private
     */
    this.loadHandlers_ = options.handlers;

    /**
     * @type {Promise<{worker: Worker|null, handlers: Handlers|null}>|null}
     * @private
     */
    this.target_ = null;

    /**
     * @type {Map<number, PendingCall>}
     * @private
     */
    this.pending_ = new Map();

    /**
     * @type {number}
     * @private
     */
    this.nextId_ = 1;

    /**
     * @type {boolean}
     * @private
     */
    this.terminated_ = false;

    /**
     * The error of a failed worker, which can't answer later calls.
     * @type {Error|null}
     * @private
     */
    this.error_ = null;
  }

  /**
   * @return {Promise<{worker: Worker|null, handlers: Handlers|null}>} The worker or the handlers.
   * @private
   */
  getTarget_() {
    if (!this.target_) {
      this.target_ = (async () => {
        if (this.create_ && hasWorkers()) {
          try {
            const worker = await this.create_();
            worker.onmessage = (event) => this.handleMessage_(event.data);
            worker.onerror = (event) => {
              event.preventDefault();
              this.error_ = new Error(
                `The web worker failed: ${event.message || 'unknown'}`,
              );
              this.failAll_(this.error_);
            };
            return {worker, handlers: null};
          } catch (_) {
            // E.g. a Content Security Policy that forbids blob: workers
          }
        }
        return {worker: null, handlers: await this.loadHandlers_()};
      })();
    }
    return this.target_;
  }

  /**
   * @param {{id: number, result?: *, error?: {name?: string, message?: string}}} data The message.
   * @private
   */
  handleMessage_(data) {
    const call = this.pending_.get(data.id);
    if (!call) {
      return;
    }
    this.pending_.delete(data.id);
    call.cleanup?.();
    if (data.error) {
      call.reject(toError(data.error));
    } else {
      call.resolve(data.result);
    }
  }

  /**
   * @param {Error} error The error.
   * @private
   */
  failAll_(error) {
    const calls = Array.from(this.pending_.values());
    this.pending_.clear();
    for (const call of calls) {
      call.cleanup?.();
      call.reject(error);
    }
  }

  /**
   * Calls a function.
   * @param {string} method The name of the function.
   * @param {*} params The parameters, must be structured-cloneable.
   * @param {CallOptions} [options] Options.
   * @return {Promise<*>} The result.
   */
  async call(method, params, options = {}) {
    const {signal} = options;
    signal?.throwIfAborted();
    if (this.terminated_) {
      throw new Error('The web worker was terminated');
    }
    const {worker, handlers} = await this.getTarget_();
    signal?.throwIfAborted();
    if (this.terminated_) {
      throw new Error('The web worker was terminated');
    }
    if (this.error_) {
      throw this.error_;
    }
    if (!worker) {
      const handler = handlers[method];
      if (!handler) {
        throw new Error(`Unknown method ${method}`);
      }
      return handler(params, signal || new AbortController().signal);
    }
    const id = this.nextId_++;
    return new Promise((resolve, reject) => {
      /** @type {PendingCall} */
      const call = {resolve, reject};
      if (signal) {
        const abort = () => {
          this.pending_.delete(id);
          worker.postMessage({id, abort: true});
          reject(signal.reason);
        };
        signal.addEventListener('abort', abort, {once: true});
        call.cleanup = () => signal.removeEventListener('abort', abort);
      }
      this.pending_.set(id, call);
      worker.postMessage(
        {id, method, params},
        options.transfer || getTransferables(params),
      );
    });
  }

  /**
   * Terminates the worker and rejects the pending calls.
   */
  terminate() {
    this.terminated_ = true;
    this.failAll_(
      new DOMException('The web worker was terminated', 'AbortError'),
    );
    if (this.target_) {
      this.target_.then(({worker}) => worker?.terminate()).catch(() => {});
    }
  }
}
