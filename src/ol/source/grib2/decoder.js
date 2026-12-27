/**
 * @module ol/source/grib2/decoder
 */
import {createGribberishDecoder, decodeGrid} from './decode.js';

export {decodeGrid};

/**
 * @typedef {import('./decode.js').Decoder} Decoder
 */
/**
 * @typedef {import('./decode.js').DecodedGrid} DecodedGrid
 */

/**
 * @type {Promise<Decoder>|null}
 */
let gribberish = null;

/**
 * Loads the default decoder on the main thread, only used if no web worker is
 * available, see {@link createGribberishDecoder}.
 * @param {string} [wasmUrl] The URL of `gribberish_bg.wasm`, if the bundler
 * doesn't resolve it.
 * @return {Promise<Decoder>} The decoder.
 */
export function loadDefaultDecoder(wasmUrl) {
  if (!gribberish) {
    gribberish = import('@mattnucc/gribberish/zarr')
      .then(({loadGribberishCodec}) =>
        createGribberishDecoder(loadGribberishCodec, wasmUrl),
      )
      .catch((error) => {
        gribberish = null;
        throw error;
      });
  }
  return gribberish;
}

/**
 * @type {Worker|null}
 */
let worker = null;
let workerFailed = false;
let nextId = 0;
/**
 * @type {Map<number, {resolve: function(DecodedGrid): void, reject: function(Error): void}>}
 */
const pending = new Map();
let idleTimer = null;
const WORKER_IDLE_MS = 30000;

/**
 * Stops the worker, which releases the memory of the decoder.
 */
function stopWorker() {
  if (worker && pending.size === 0) {
    worker.terminate();
    worker = null;
  }
}

/**
 * @return {Promise<Worker|null>} The worker, or `null` if workers are not available.
 */
async function getWorker() {
  if (workerFailed || typeof Worker === 'undefined') {
    return null;
  }
  if (!worker) {
    let created;
    try {
      // The inlined worker (incl. WebAssembly) is only loaded when needed
      const {create} = await import('./worker.js');
      if (worker) {
        // Created by a concurrent call while the module was loading
        return worker;
      }
      created = create();
    } catch {
      workerFailed = true;
      return null;
    }
    worker = created;
    created.addEventListener('message', (event) => {
      const {id, result, error, load} = event.data;
      const request = pending.get(id);
      if (!request) {
        return;
      }
      pending.delete(id);
      if (load) {
        // The decoder can't be loaded in the worker, try the main thread
        workerFailed = true;
        request.reject(Object.assign(new Error(error), {fallback: true}));
      } else if (error) {
        request.reject(new Error(error));
      } else {
        request.resolve(result);
      }
    });
    created.addEventListener('error', (event) => {
      // E.g. blocked by a Content Security Policy, decode on the main thread instead
      event.preventDefault();
      workerFailed = true;
      created.terminate();
      if (worker === created) {
        worker = null;
      }
      const requests = [...pending.values()];
      pending.clear();
      requests.forEach((request) =>
        request.reject(
          Object.assign(new Error('worker failed'), {fallback: true}),
        ),
      );
    });
  }
  return worker;
}

/**
 * Decodes a field with the default decoder, in a web worker if possible.
 * @param {Uint8Array} bytes The single-field message.
 * @param {import('./scan.js').GridLayout} layout The grid layout.
 * @param {Object} [options] Options.
 * @param {string} [options.wasmUrl] The URL of `gribberish_bg.wasm`.
 * @param {boolean} [options.worker] Whether to decode in a web worker.
 * @param {AbortSignal} [options.signal] Aborts waiting for the result.
 * @return {Promise<DecodedGrid>} The decoded grid.
 */
export async function decodeWithDefaultDecoder(bytes, layout, options = {}) {
  const w = options.worker === false ? null : await getWorker();
  if (w) {
    clearTimeout(idleTimer);
    const id = nextId++;
    try {
      // The abort listener doesn't fire if the signal aborted while the worker was loading
      options.signal?.throwIfAborted();
      return await new Promise((resolve, reject) => {
        pending.set(id, {resolve, reject});
        options.signal?.addEventListener('abort', () => {
          pending.delete(id);
          reject(options.signal.reason);
        });
        const copy = bytes.slice();
        w.postMessage({id, bytes: copy, layout, wasmUrl: options.wasmUrl}, [
          copy.buffer,
        ]);
      });
    } catch (error) {
      if (!error?.fallback) {
        throw error;
      }
    } finally {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stopWorker, WORKER_IDLE_MS);
    }
  }
  const decoder = await loadDefaultDecoder(options.wasmUrl);
  options.signal?.throwIfAborted();
  return decodeGrid(decoder, bytes, layout);
}
