/**
 * @module ol/jpeg2000/decoder.worker
 */
import OpenJPEGWASM from '@cornerstonejs/codec-openjpeg/decodewasmjs';
// Provided when the worker is bundled into ./worker.js by tasks/serialize-workers.js
// @ts-ignore
import wasm from 'virtual:openjpeg-wasm';

/**
 * @type {Promise<*>|null}
 */
let codec = null;

/**
 * @return {Promise<*>} The OpenJPEG module.
 */
function getCodec() {
  if (!codec) {
    const wasmBinary = Uint8Array.from(atob(wasm), (c) => c.charCodeAt(0));
    // OpenJPEG logs informational messages for every decoded tile
    codec = OpenJPEGWASM({wasmBinary, print: () => {}});
  }
  return codec;
}

self.onmessage = async (event) => {
  const {id, codestream, reduce} = event.data;
  try {
    const module = await getCodec();
    const decoder = new module.J2KDecoder();
    try {
      const bytes = new Uint8Array(codestream);
      decoder.getEncodedBuffer(bytes.length).set(bytes);
      decoder.decodeSubResolution(reduce, 0);
      const info = decoder.getFrameInfo();
      // Copy out of the WebAssembly memory, which is reused for the next decode
      const data = decoder.getDecodedBuffer().slice().buffer;
      self.postMessage(
        {
          id,
          data,
          bitsPerSample: info.bitsPerSample,
          components: info.componentCount,
          signed: info.isSigned,
        },
        // @ts-ignore The worker variant of postMessage
        [data],
      );
    } finally {
      decoder.delete();
    }
  } catch (error) {
    // An aborted WebAssembly instance can't be reused
    codec = null;
    const message =
      error instanceof Error
        ? error.message
        : `OpenJPEG failed to decode the tile (${error})`;
    self.postMessage({id, error: message});
  }
};
