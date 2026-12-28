/**
 * @module ol/worker/transfer
 */

/**
 * Collects the buffers of the typed arrays in a value, so that they are
 * transferred instead of copied.
 * @param {*} value The value.
 * @param {Set<ArrayBuffer>} [found] The buffers found so far.
 * @return {Array<ArrayBuffer>} The buffers.
 */
export function getTransferables(value, found = new Set()) {
  if (ArrayBuffer.isView(value)) {
    if (value.buffer instanceof ArrayBuffer) {
      found.add(value.buffer);
    }
  } else if (value instanceof ArrayBuffer) {
    found.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      if (item !== null && typeof item === 'object') {
        getTransferables(item, found);
      }
    }
  } else if (value !== null && typeof value === 'object') {
    for (const key in value) {
      const item = value[key];
      if (item !== null && typeof item === 'object') {
        getTransferables(item, found);
      }
    }
  }
  return Array.from(found);
}
