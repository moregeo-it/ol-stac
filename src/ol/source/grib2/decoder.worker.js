/**
 * @module ol/source/grib2/decoder.worker
 */
import {loadGribberishCodec} from '@mattnucc/gribberish/zarr';
// Provided when the worker is bundled into ./worker.js by tasks/serialize-workers.js
// @ts-ignore
import wasm from 'virtual:gribberish-wasm';
import {createGribberishDecoder, decodeGrid} from './decode.js';

const scope = /** @type {DedicatedWorkerGlobalScope} */ (
  /** @type {*} */ (self)
);

/**
 * @type {Promise<import('./decode.js').Decoder>|null}
 */
let decoder = null;

scope.addEventListener('message', async (event) => {
  const {id, bytes, layout, wasmUrl} = event.data;
  let loaded;
  try {
    decoder =
      decoder ||
      createGribberishDecoder(
        loadGribberishCodec,
        wasmUrl || Uint8Array.from(atob(wasm), (c) => c.charCodeAt(0)),
      );
    loaded = await decoder;
  } catch (error) {
    decoder = null;
    scope.postMessage({id, error: String(error?.message || error), load: true});
    return;
  }
  try {
    const result = decodeGrid(loaded, bytes, layout);
    scope.postMessage({id, result}, [result.data.buffer]);
  } catch (error) {
    scope.postMessage({id, error: String(error?.message || error)});
  }
});
