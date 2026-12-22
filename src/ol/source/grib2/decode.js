/**
 * @module ol/source/grib2/decode
 */
import {toNorthUp} from './scan.js';

/**
 * Decodes the values of single-field GRIB2 messages.
 * @typedef {Object} Decoder
 * @property {function(Uint8Array, number): ArrayLike<number>} decode Decodes the
 * values of the given message (with the given number of grid points) in the
 * scanning order of the grid, with `NaN` for missing values.
 */

/**
 * The decoded and reordered values of a field.
 * @typedef {Object} DecodedGrid
 * @property {Float32Array} data The values in north-up rows from west to east, `NaN` for missing values.
 * @property {number} min The minimum value.
 * @property {number} max The maximum value.
 * @property {boolean} missing Whether values are missing.
 */

/**
 * Creates the default decoder, based on gribberish (WebAssembly).
 * It supports the data representation templates 5.0, 5.2, 5.3, 5.41 and
 * 5.42, but not 5.40 (JPEG 2000).
 * @param {function(Object=): Promise<*>} loadGribberishCodec `loadGribberishCodec`
 * from `@mattnucc/gribberish/zarr`.
 * @param {string|BufferSource|undefined} wasm The WebAssembly module (its URL
 * or bytes), by default the URL that the bundler resolves.
 * @return {Promise<Decoder>} The decoder.
 */
export async function createGribberishDecoder(loadGribberishCodec, wasm) {
  const Codec = await loadGribberishCodec(wasm ? {wasmUrl: wasm} : undefined);
  return {
    decode(bytes, points) {
      const codec = new Codec({}, {dataType: 'float64', shape: [points]});
      return codec.decode(bytes).data;
    },
  };
}

/**
 * Decodes a field and reorders the values into north-up rows.
 * @param {Decoder} decoder The decoder.
 * @param {Uint8Array} bytes The single-field message.
 * @param {import('./scan.js').GridLayout} layout The grid layout.
 * @return {DecodedGrid} The decoded grid.
 */
export function decodeGrid(decoder, bytes, layout) {
  const values = decoder.decode(bytes, layout.nx * layout.ny);
  return toNorthUp(values, layout);
}
