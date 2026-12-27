import {DecoderPool} from '../../../../../src/ol/jpeg2000/pool.js';
import {TILED_CODESTREAM, fromBase64} from './fixtures.js';

describe('ol/jpeg2000/pool', () => {
  it('removes the abort listeners of finished decodes', async () => {
    const pool = new DecoderPool(1);
    const signal = new AbortController().signal;
    let listeners = 0;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = (...args) => {
      listeners++;
      add(...args);
    };
    signal.removeEventListener = (...args) => {
      listeners--;
      remove(...args);
    };
    const image = await pool.decode(fromBase64(TILED_CODESTREAM), 0, signal);
    expect(image.components).toBe(1);
    expect(listeners).toBe(0);
  });
});
