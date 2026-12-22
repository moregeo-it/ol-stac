/**
 * @module ol/source/grib2/scan
 */

/**
 * Scanning mode flags (flag table 3.4).
 * @type {Object<string, number>}
 */
export const ScanMode = {
  NEGATIVE_I: 0x80,
  POSITIVE_J: 0x40,
  J_CONSECUTIVE: 0x20,
  ALTERNATE_ROWS: 0x10,
};

/**
 * The layout of the decoded values, i.e. how to reorder them into north-up rows
 * from west to east.
 * @typedef {Object} GridLayout
 * @property {number} nx The number of points along the x-axis.
 * @property {number} ny The number of points along the y-axis.
 * @property {number} scanMode The scanning mode flags (flag table 3.4).
 * @property {number} shift The number of columns to move from the start to the
 * end of each row, so that a global longitude grid starts at -180°.
 */

/**
 * Reorders the values from the scanning order of the grid into north-up rows
 * from west to east, applies the column shift and determines the value range.
 * Missing values must be `NaN`.
 * @param {ArrayLike<number>} values The values in scanning order.
 * @param {GridLayout} layout The layout.
 * @return {{data: Float32Array, min: number, max: number, missing: boolean}}
 * The reordered values, their range and whether values are missing.
 */
export function toNorthUp(values, layout) {
  const {nx, ny, scanMode, shift} = layout;
  if (values.length !== nx * ny) {
    throw new Error(
      `GRIB2: decoded ${values.length} values for a grid of ${nx * ny} points`,
    );
  }
  const negativeI = (scanMode & ScanMode.NEGATIVE_I) !== 0;
  const positiveJ = (scanMode & ScanMode.POSITIVE_J) !== 0;
  const jConsecutive = (scanMode & ScanMode.J_CONSECUTIVE) !== 0;
  const alternate = (scanMode & ScanMode.ALTERNATE_ROWS) !== 0;
  const data = new Float32Array(nx * ny);
  let min = Infinity;
  let max = -Infinity;
  let missing = false;
  const lineLength = jConsecutive ? ny : nx;
  const lines = jConsecutive ? nx : ny;
  for (let line = 0, k = 0; line < lines; line++) {
    const reverse = alternate && line % 2 === 1;
    for (let p = 0; p < lineLength; p++, k++) {
      const pos = reverse ? lineLength - 1 - p : p;
      const i = jConsecutive ? line : pos;
      const j = jConsecutive ? pos : line;
      let col = negativeI ? nx - 1 - i : i;
      const row = positiveJ ? ny - 1 - j : j;
      if (shift) {
        col = (col - shift + nx) % nx;
      }
      const value = values[k];
      data[row * nx + col] = value;
      if (value !== value) {
        missing = true;
      } else {
        if (value < min) {
          min = value;
        }
        if (value > max) {
          max = value;
        }
      }
    }
  }
  return {data, min, max, missing};
}
