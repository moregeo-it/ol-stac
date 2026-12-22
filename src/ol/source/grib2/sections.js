/**
 * @module ol/source/grib2/sections
 */

/**
 * The location of a section in a GRIB2 message.
 * @typedef {Object} SectionRef
 * @property {number} number The section number.
 * @property {number} offset The byte offset relative to the start of the message.
 * @property {number} length The length of the section in bytes.
 */

/**
 * A field (one grid of values) in a GRIB2 message. A message holds one or
 * more fields, which share the sections that are not repeated.
 * @typedef {Object<number, SectionRef>} FieldSections
 */

/**
 * The size of section 0 (indicator section) in bytes.
 * @type {number}
 */
export const INDICATOR_LENGTH = 16;

const END_LENGTH = 4;

/**
 * Reads an unsigned integer of the given byte size (big endian).
 * @param {Uint8Array} bytes The bytes.
 * @param {number} offset The offset.
 * @param {number} size The number of bytes (1-6).
 * @return {number} The value.
 */
export function readUint(bytes, offset, size) {
  let value = 0;
  for (let i = 0; i < size; i++) {
    value = value * 256 + bytes[offset + i];
  }
  return value;
}

/**
 * Reads a signed integer in the sign-magnitude form used by GRIB2.
 * @param {Uint8Array} bytes The bytes.
 * @param {number} offset The offset.
 * @param {number} size The number of bytes (1-4).
 * @return {number} The value.
 */
export function readInt(bytes, offset, size) {
  const value = readUint(bytes, offset, size);
  const signBit = 2 ** (8 * size - 1);
  return value >= signBit ? -(value - signBit) : value;
}

/**
 * Checks whether the value has all bits set, which GRIB2 uses for missing values.
 * @param {Uint8Array} bytes The bytes.
 * @param {number} offset The offset.
 * @param {number} size The number of bytes.
 * @return {boolean} `true` if missing.
 */
function isMissing(bytes, offset, size) {
  for (let i = 0; i < size; i++) {
    if (bytes[offset + i] !== 255) {
      return false;
    }
  }
  return true;
}

/**
 * Parses section 0 (indicator section) of a GRIB2 message.
 * @param {Uint8Array} bytes At least the first 16 bytes of the message.
 * @return {{discipline: number, edition: number, length: number}} The discipline,
 * the GRIB edition and the total length of the message in bytes.
 * @throws {Error} If the bytes are not the start of a GRIB2 message.
 */
export function parseIndicator(bytes) {
  if (
    bytes.length < INDICATOR_LENGTH ||
    bytes[0] !== 0x47 ||
    bytes[1] !== 0x52 ||
    bytes[2] !== 0x49 ||
    bytes[3] !== 0x42
  ) {
    throw new Error('GRIB2: no GRIB message at the given position');
  }
  const edition = bytes[7];
  if (edition !== 2) {
    throw new Error(`GRIB2: GRIB edition ${edition} is not supported`);
  }
  return {
    discipline: bytes[6],
    edition,
    length: readUint(bytes, 8, 8),
  };
}

/**
 * Checks whether the section at the given offset is the end section (`7777`).
 * @param {Uint8Array} bytes The bytes.
 * @param {number} offset The offset.
 * @return {boolean} `true` for the end section.
 */
function isEndSection(bytes, offset) {
  return (
    bytes[offset] === 0x37 &&
    bytes[offset + 1] === 0x37 &&
    bytes[offset + 2] === 0x37 &&
    bytes[offset + 3] === 0x37
  );
}

/**
 * Walks the sections of a GRIB2 message and groups them into fields.
 * Each field lists the sections that apply to it, including the shared ones.
 * A bitmap section that refers to a previously defined bitmap (indicator 254)
 * is resolved to the section that defines it.
 * @param {Uint8Array} bytes The complete message.
 * @return {Array<FieldSections>} The fields.
 * @throws {Error} If the message is invalid.
 */
export function getFields(bytes) {
  const {length} = parseIndicator(bytes);
  if (bytes.length < length) {
    throw new Error('GRIB2: the message is incomplete');
  }
  const fields = [];
  /** @type {FieldSections} */
  let current = {};
  let lastBitmap = null;
  let offset = INDICATOR_LENGTH;
  while (offset + END_LENGTH <= length) {
    if (isEndSection(bytes, offset)) {
      return fields;
    }
    const sectionLength = readUint(bytes, offset, 4);
    const number = bytes[offset + 4];
    if (sectionLength < 5 || offset + sectionLength > length || number > 7) {
      break;
    }
    let ref = {number, offset, length: sectionLength};
    if (number === 6) {
      const indicator = bytes[offset + 5];
      if (indicator === 0) {
        lastBitmap = ref;
      } else if (indicator === 254) {
        if (!lastBitmap) {
          throw new Error('GRIB2: reference to an undefined bitmap');
        }
        ref = lastBitmap;
      }
    }
    current = Object.assign({}, current, {[number]: ref});
    if (number === 7) {
      fields.push(current);
      current = Object.assign({}, current);
      delete current[4];
      delete current[5];
      delete current[6];
      delete current[7];
    }
    offset += sectionLength;
  }
  throw new Error('GRIB2: invalid section structure');
}

/**
 * Returns a standalone single-field GRIB2 message for a field of a message.
 * Returns the given bytes if the message has only one field.
 * @param {Uint8Array} bytes The complete message.
 * @param {number} fieldIndex The zero-based index of the field in the message.
 * @return {Uint8Array} The single-field message.
 */
export function extractField(bytes, fieldIndex) {
  const fields = getFields(bytes);
  const field = fields[fieldIndex];
  if (!field) {
    throw new Error(`GRIB2: the message has no field ${fieldIndex + 1}`);
  }
  if (fields.length === 1) {
    return bytes;
  }
  const refs = [1, 2, 3, 4, 5, 6, 7]
    .map((number) => field[number])
    .filter(Boolean);
  const length =
    INDICATOR_LENGTH +
    refs.reduce((sum, ref) => sum + ref.length, 0) +
    END_LENGTH;
  const out = new Uint8Array(length);
  out.set(bytes.subarray(0, INDICATOR_LENGTH), 0);
  let value = length;
  for (let i = 15; i >= 8; i--) {
    out[i] = value % 256;
    value = Math.floor(value / 256);
  }
  let offset = INDICATOR_LENGTH;
  for (const ref of refs) {
    out.set(bytes.subarray(ref.offset, ref.offset + ref.length), offset);
    if (ref.number === 6) {
      // A referenced bitmap is copied, so it is defined in this message
      out[offset + 5] = bytes[ref.offset + 5] === 254 ? 0 : out[offset + 5];
    }
    offset += ref.length;
  }
  out.set([0x37, 0x37, 0x37, 0x37], offset);
  return out;
}

/**
 * Parses section 1 (identification section).
 * @param {Uint8Array} bytes The section.
 * @return {{centre: number, subCentre: number, referenceTime: string}} The
 * originating centre and the reference time (ISO 8601, UTC).
 */
export function parseIdentification(bytes) {
  const pad = (value) => String(value).padStart(2, '0');
  const year = readUint(bytes, 12, 2);
  const referenceTime =
    `${String(year).padStart(4, '0')}-${pad(bytes[14])}-${pad(bytes[15])}` +
    `T${pad(bytes[16])}:${pad(bytes[17])}:${pad(bytes[18])}Z`;
  return {
    centre: readUint(bytes, 5, 2),
    subCentre: readUint(bytes, 7, 2),
    referenceTime,
  };
}

/**
 * The shape of the earth from the grid definition.
 * @typedef {Object} EarthShape
 * @property {number} a The semi-major axis in meters.
 * @property {number} b The semi-minor axis in meters (equal to `a` for a sphere).
 */

/**
 * Parses the shape of the earth (code table 3.2), which starts at byte 14 of
 * the grid definition templates that are supported.
 * @param {Uint8Array} bytes The section.
 * @return {EarthShape} The shape of the earth.
 */
function parseEarthShape(bytes) {
  const scaled = (offset) => {
    if (isMissing(bytes, offset, 5)) {
      return NaN;
    }
    return readUint(bytes, offset + 1, 4) / 10 ** readInt(bytes, offset, 1);
  };
  switch (bytes[14]) {
    case 0:
      return {a: 6367470, b: 6367470};
    case 1: {
      const r = scaled(15);
      return Number.isFinite(r) && r > 0
        ? {a: r, b: r}
        : {a: 6371229, b: 6371229};
    }
    case 2:
      return {a: 6378160, b: 6356775};
    case 3:
    case 7: {
      const unit = bytes[14] === 3 ? 1000 : 1;
      const a = scaled(20) * unit;
      const b = scaled(25) * unit;
      return a > 0 && b > 0 ? {a, b} : {a: 6371229, b: 6371229};
    }
    case 4:
      return {a: 6378137, b: 6356752.314140356};
    case 5:
      return {a: 6378137, b: 6356752.314245179};
    case 8:
      return {a: 6371200, b: 6371200};
    case 9:
      return {a: 6377563.396, b: 6356256.909};
    default:
      return {a: 6371229, b: 6371229};
  }
}

/**
 * The grid definition (section 3) of a field.
 * Angles are in degrees, distances in meters.
 * @typedef {Object} GridDefinition
 * @property {number} template The grid definition template number.
 * @property {number} points The number of data points.
 * @property {number} nx The number of points along a parallel (or the x-axis).
 * @property {number} ny The number of points along a meridian (or the y-axis).
 * @property {number} scanMode The scanning mode flags (flag table 3.4).
 * @property {EarthShape} earth The shape of the earth.
 * @property {number} la1 Latitude of the first grid point.
 * @property {number} lo1 Longitude of the first grid point.
 * @property {number} [la2] Latitude of the last grid point.
 * @property {number} [lo2] Longitude of the last grid point.
 * @property {number} [dx] The increment along the x-axis (degrees or meters).
 * @property {number} [dy] The increment along the y-axis (degrees or meters).
 * @property {number} [lad] The latitude at which `dx` and `dy` are specified.
 * @property {number} [lov] The orientation of the grid (longitude of the meridian parallel to the y-axis).
 * @property {number} [latin1] First standard parallel (Lambert).
 * @property {number} [latin2] Second standard parallel (Lambert).
 * @property {boolean} [southPole] Whether the projection centre is the south pole.
 * @property {number} [southPoleLat] Latitude of the southern pole of a rotated grid.
 * @property {number} [southPoleLon] Longitude of the southern pole of a rotated grid.
 * @property {number} [rotation] Angle of rotation of a rotated grid.
 * @property {boolean} [hasPointList] Whether the grid has a list of points per row (e.g. reduced Gaussian grid).
 */

/**
 * Parses section 3 (grid definition section). The grid parameters are only
 * read for the templates 3.0, 3.1, 3.10, 3.20, 3.30 and 3.40.
 * @param {Uint8Array} bytes The section.
 * @return {GridDefinition} The grid definition.
 */
export function parseGridDefinition(bytes) {
  const template = readUint(bytes, 12, 2);
  /** @type {GridDefinition} */
  const grid = {
    template,
    points: readUint(bytes, 6, 4),
    nx: NaN,
    ny: NaN,
    scanMode: 0,
    earth: {a: 6371229, b: 6371229},
    la1: NaN,
    lo1: NaN,
    hasPointList: bytes[10] > 0,
  };
  const micro = (offset) => readInt(bytes, offset, 4) / 1e6;
  const milli = (offset) => readUint(bytes, offset, 4) / 1e3;
  switch (template) {
    case 0:
    case 1:
    case 40: {
      grid.earth = parseEarthShape(bytes);
      grid.nx = readUint(bytes, 30, 4);
      grid.ny = readUint(bytes, 34, 4);
      const basicAngle = readUint(bytes, 38, 4);
      const subdivisions = readUint(bytes, 42, 4);
      let unit = 1e-6;
      if (
        basicAngle !== 0 &&
        !isMissing(bytes, 38, 4) &&
        subdivisions !== 0 &&
        !isMissing(bytes, 42, 4)
      ) {
        unit = basicAngle / subdivisions;
      }
      const angle = (offset) => readInt(bytes, offset, 4) * unit;
      grid.la1 = angle(46);
      grid.lo1 = angle(50);
      grid.la2 = angle(55);
      grid.lo2 = angle(59);
      grid.dx = isMissing(bytes, 63, 4) ? NaN : readUint(bytes, 63, 4) * unit;
      grid.dy =
        template === 40 || isMissing(bytes, 67, 4)
          ? NaN
          : readUint(bytes, 67, 4) * unit;
      grid.scanMode = bytes[71];
      if (template === 1) {
        grid.southPoleLat = angle(72);
        grid.southPoleLon = angle(76);
        grid.rotation = new DataView(
          bytes.buffer,
          bytes.byteOffset + 80,
          4,
        ).getFloat32(0);
      }
      break;
    }
    case 10:
      grid.earth = parseEarthShape(bytes);
      grid.nx = readUint(bytes, 30, 4);
      grid.ny = readUint(bytes, 34, 4);
      grid.la1 = micro(38);
      grid.lo1 = micro(42);
      grid.lad = micro(47);
      grid.la2 = micro(51);
      grid.lo2 = micro(55);
      grid.scanMode = bytes[59];
      grid.dx = milli(64);
      grid.dy = milli(68);
      break;
    case 20:
    case 30:
      grid.earth = parseEarthShape(bytes);
      grid.nx = readUint(bytes, 30, 4);
      grid.ny = readUint(bytes, 34, 4);
      grid.la1 = micro(38);
      grid.lo1 = micro(42);
      grid.lad = micro(47);
      grid.lov = micro(51);
      grid.dx = milli(55);
      grid.dy = milli(59);
      grid.southPole = (bytes[63] & 0x80) !== 0;
      grid.scanMode = bytes[64];
      if (template === 30) {
        grid.latin1 = micro(65);
        grid.latin2 = micro(69);
      }
      break;
    default:
      break;
  }
  return grid;
}

/**
 * The product definition (section 4) of a field.
 * @typedef {Object} ProductDefinition
 * @property {number} template The product definition template number.
 * @property {number} category The parameter category (code table 4.1).
 * @property {number} parameter The parameter number (code table 4.2).
 * @property {number} [forecastTime] The forecast time in units of `forecastTimeUnit`.
 * @property {number} [forecastTimeUnit] The unit of the forecast time (code table 4.4).
 * @property {number} [surfaceType] The type of the first fixed surface (code table 4.5).
 * @property {number} [surfaceValue] The value of the first fixed surface.
 * @property {number} [surface2Type] The type of the second fixed surface (code table 4.5).
 * @property {number} [surface2Value] The value of the second fixed surface.
 */

/**
 * Parses section 4 (product definition section). Time and surface are only
 * read for the templates that share the layout of template 4.0 (4.0-4.15)
 * and for the atmospheric chemical templates 4.40-4.43.
 * @param {Uint8Array} bytes The section.
 * @return {ProductDefinition} The product definition.
 */
export function parseProductDefinition(bytes) {
  const template = readUint(bytes, 7, 2);
  /** @type {ProductDefinition} */
  const product = {
    template,
    category: bytes[9],
    parameter: bytes[10],
  };
  let shift = -1;
  if (template <= 15) {
    shift = 0;
  } else if (template >= 40 && template <= 43) {
    shift = 2;
  }
  if (shift >= 0 && bytes.length >= 34 + shift) {
    const surface = (offset) => {
      if (bytes[offset] === 255) {
        return [undefined, undefined];
      }
      const value = isMissing(bytes, offset + 1, 5)
        ? undefined
        : readInt(bytes, offset + 2, 4) / 10 ** readInt(bytes, offset + 1, 1);
      return [bytes[offset], value];
    };
    product.forecastTimeUnit = bytes[17 + shift];
    product.forecastTime = readInt(bytes, 18 + shift, 4);
    [product.surfaceType, product.surfaceValue] = surface(22 + shift);
    [product.surface2Type, product.surface2Value] = surface(28 + shift);
  }
  return product;
}

/**
 * Parses the template number of section 5 (data representation section).
 * @param {Uint8Array} bytes The section.
 * @return {{template: number, values: number}} The data representation
 * template number and the number of encoded values.
 */
export function parseDataRepresentation(bytes) {
  return {
    template: readUint(bytes, 9, 2),
    values: readUint(bytes, 5, 4),
  };
}
