/**
 * @module ol/worker/expose
 */
import {getTransferables} from './transfer.js';

/**
 * @param {*} error The error.
 * @return {{name: string, message: string}} The serialized error.
 */
function serializeError(error) {
  if (error instanceof Error || error instanceof DOMException) {
    return {name: error.name, message: error.message};
  }
  return {name: 'Error', message: String(error)};
}

/**
 * Exposes functions to `WorkerClient` (see `./client.js`) in a web worker.
 * Each function receives the parameters and an `AbortSignal`. The buffers of
 * the typed arrays in the results are transferred.
 * @param {import('./client.js').Handlers} handlers The functions.
 * @param {*} [scope] The worker scope.
 */
export function expose(handlers, scope = self) {
  /**
   * @type {Map<number, AbortController>}
   */
  const controllers = new Map();
  scope.onmessage = async (event) => {
    const {id, method, params, abort} = event.data;
    if (abort) {
      controllers.get(id)?.abort(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const controller = new AbortController();
    controllers.set(id, controller);
    try {
      const handler = handlers[method];
      if (!handler) {
        throw new Error(`Unknown method ${method}`);
      }
      const result = await handler(params, controller.signal);
      if (!controller.signal.aborted) {
        scope.postMessage({id, result}, getTransferables(result));
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        scope.postMessage({id, error: serializeError(error)});
      }
    } finally {
      controllers.delete(id);
    }
  };
}
