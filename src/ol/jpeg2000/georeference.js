/**
 * @module ol/jpeg2000/georeference
 */
import {readBoxes} from './codestream.js';

/**
 * The UUID of GeoJP2 boxes (a degenerate GeoTIFF).
 * @type {string}
 */
export const GEOJP2_UUID = 'b14bf8bd083d4b43a5ae8cd7d5a6ce03';

/**
 * @typedef {Object} GeoreferenceBoxes
 * @property {string|null} gml The GML root instance of GMLJP2.
 * @property {Uint8Array|null} geotiff The GeoTIFF of GeoJP2.
 */

/**
 * @typedef {Object} Georeference
 * @property {string|null} code The CRS code, e.g. `EPSG:32632`.
 * @property {Array<number>} origin The coordinates of the outer corner of the first pixel.
 * @property {Array<number>} resolution The pixel size in x and y direction (negative for north-up images).
 */

/**
 * @param {Uint8Array} bytes The bytes.
 * @param {import('./codestream.js').Box} box The box.
 * @return {Uint8Array} The contents of the box.
 */
function getContents(bytes, box) {
  const end = box.length === null ? bytes.length : box.offset + box.length;
  return bytes.subarray(box.dataOffset, end);
}

/**
 * @param {Uint8Array} bytes The bytes.
 * @return {string} The text.
 */
function decodeText(bytes) {
  return new TextDecoder().decode(bytes).replace(/\0+$/, '');
}

/**
 * Finds the GMLJP2 root instance in an association box.
 * @param {Uint8Array} asoc The contents of an `asoc` box.
 * @return {string|null} The GML.
 */
function findGML(asoc) {
  const children = readBoxes(asoc);
  const label = children[0]?.type === 'lbl ' ? children[0] : null;
  if (label && decodeText(getContents(asoc, label)) === 'gml.root-instance') {
    const xml = children.find((box) => box.type === 'xml ');
    return xml ? decodeText(getContents(asoc, xml)) : null;
  }
  for (const child of children) {
    if (child.type === 'asoc') {
      const gml = findGML(getContents(asoc, child));
      if (gml) {
        return gml;
      }
    }
  }
  return null;
}

/**
 * Finds the boxes with georeferencing information (GMLJP2 and GeoJP2).
 * @param {Uint8Array} bytes The bytes, starting at a box boundary.
 * @return {GeoreferenceBoxes} The georeferencing information.
 */
export function findGeoreferenceBoxes(bytes) {
  const result = {gml: null, geotiff: null};
  for (const box of readBoxes(bytes)) {
    const contents = getContents(bytes, box);
    if (box.type === 'asoc' && !result.gml) {
      result.gml = findGML(contents);
    } else if (box.type === 'uuid' && contents.length > 16 && !result.geotiff) {
      const uuid = Array.from(contents.subarray(0, 16), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('');
      if (uuid === GEOJP2_UUID) {
        result.geotiff = contents.slice(16);
      }
    }
  }
  return result;
}

/**
 * Reads the georeferencing of a GeoJP2 box, i.e. the GeoTIFF tags
 * ModelPixelScale, ModelTiepoint or ModelTransformation and the GeoKeys.
 * @param {Uint8Array} bytes The GeoTIFF.
 * @return {Georeference|null} The georeferencing.
 */
export function parseGeoJP2(bytes) {
  if (bytes.length < 8) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const order = String.fromCharCode(bytes[0], bytes[1]);
  if (order !== 'II' && order !== 'MM') {
    return null;
  }
  const le = order === 'II';
  if (view.getUint16(2, le) !== 42) {
    return null;
  }
  const typeSizes = {1: 1, 2: 1, 3: 2, 4: 4, 12: 8};
  const ifd = view.getUint32(4, le);
  const count = view.getUint16(ifd, le);
  const tags = {};
  for (let i = 0; i < count; ++i) {
    const entry = ifd + 2 + i * 12;
    const tag = view.getUint16(entry, le);
    const type = view.getUint16(entry + 2, le);
    const n = view.getUint32(entry + 4, le);
    const size = typeSizes[type];
    if (!size) {
      continue;
    }
    const offset = size * n > 4 ? view.getUint32(entry + 8, le) : entry + 8;
    if (offset + size * n > bytes.length) {
      continue;
    }
    const values = [];
    for (let j = 0; j < n; ++j) {
      const p = offset + j * size;
      if (type === 12) {
        values.push(view.getFloat64(p, le));
      } else if (type === 4) {
        values.push(view.getUint32(p, le));
      } else if (type === 3) {
        values.push(view.getUint16(p, le));
      } else {
        values.push(view.getUint8(p));
      }
    }
    tags[tag] = values;
  }

  const geoKeys = {};
  const directory = tags[34735];
  if (directory) {
    for (let i = 1; i <= directory[3]; ++i) {
      const [key, location, , value] = directory.slice(i * 4, i * 4 + 4);
      if (location === 0) {
        geoKeys[key] = value;
      }
    }
  }
  let code = null;
  for (const key of [3072, 2048]) {
    const value = geoKeys[key];
    if (value && value !== 32767) {
      code = `EPSG:${value}`;
      break;
    }
  }

  let origin;
  let resolution;
  const transformation = tags[34264];
  const scale = tags[33550];
  const tiepoint = tags[33922];
  if (transformation && transformation.length >= 8) {
    const [a, b, , d, e, f, , h] = transformation;
    if (b !== 0 || e !== 0) {
      throw new Error('Rotated images are not supported');
    }
    origin = [d, h];
    resolution = [a, f];
  } else if (scale && tiepoint && tiepoint.length >= 6) {
    const [i, j, , x, y] = tiepoint;
    resolution = [scale[0], -scale[1]];
    origin = [x - i * resolution[0], y - j * resolution[1]];
  } else {
    return null;
  }
  if (geoKeys[1025] === 2) {
    // PixelIsPoint: the tie point refers to the center of the pixel
    origin = [origin[0] - resolution[0] / 2, origin[1] - resolution[1] / 2];
  }
  return {code, origin, resolution};
}

/**
 * Returns the EPSG code of a CRS URN or URI, and whether it follows the
 * axis order of the EPSG database.
 * @param {string|null} srsName The CRS.
 * @return {{code: string|null, authorityAxisOrder: boolean}} The CRS code.
 */
export function parseSrsName(srsName) {
  if (!srsName) {
    return {code: null, authorityAxisOrder: false};
  }
  let match = /^urn:ogc:def:crs:EPSG:[^:]*:(\d+)$/i.exec(srsName);
  if (!match) {
    match =
      /^https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[^/]+\/(\d+)$/i.exec(
        srsName,
      );
  }
  if (match) {
    return {code: `EPSG:${match[1]}`, authorityAxisOrder: true};
  }
  match = /^EPSG:(\d+)$/i.exec(srsName);
  return {code: match ? `EPSG:${match[1]}` : null, authorityAxisOrder: false};
}

/**
 * @param {Element|null} element The element.
 * @return {Array<number>|null} The numbers in the text content.
 */
function readNumbers(element) {
  if (!element) {
    return null;
  }
  let text = element.textContent.trim();
  if (element.localName === 'coordinates') {
    // gml:coordinates separates the components of a tuple with `cs` (a comma by default)
    text = text.split(element.getAttribute('cs') || ',').join(' ');
  }
  const numbers = text.split(/\s+/).map(Number);
  return numbers.length >= 2 && numbers.every(Number.isFinite) ? numbers : null;
}

/**
 * @param {string} xml The GML.
 * @return {{origin: Array<number>, vectors: Array<Array<number>>, srsName: string|null}|null} The
 * first RectifiedGrid of a GMLJP2 root instance.
 */
function readRectifiedGrid(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const grid = doc.getElementsByTagNameNS('*', 'RectifiedGrid')[0];
  if (!grid) {
    return null;
  }
  const originElement = grid.getElementsByTagNameNS('*', 'origin')[0];
  const point = originElement?.getElementsByTagNameNS('*', 'Point')[0];
  const pos =
    originElement?.getElementsByTagNameNS('*', 'pos')[0] ||
    originElement?.getElementsByTagNameNS('*', 'coordinates')[0];
  const vectorElements = grid.getElementsByTagNameNS('*', 'offsetVector');
  const origin = readNumbers(pos);
  const vectors = Array.from(vectorElements, readNumbers);
  if (!origin || vectors.length < 2 || vectors.some((v) => !v)) {
    return null;
  }
  const srsName =
    point?.getAttribute('srsName') ||
    grid.getAttribute('srsName') ||
    vectorElements[0].getAttribute('srsName');
  return {origin, vectors, srsName};
}

/**
 * Reads the CRS code of a GMLJP2 root instance (the first RectifiedGrid),
 * e.g. to load the projection before the axis order is needed.
 * @param {string} xml The GML.
 * @return {string|null} The code, e.g. `EPSG:4326`.
 */
export function getGMLJP2Code(xml) {
  const grid = readRectifiedGrid(xml);
  return grid ? parseSrsName(grid.srsName).code || null : null;
}

/**
 * Reads the georeferencing of a GMLJP2 root instance (the first RectifiedGrid).
 * @param {string} xml The GML.
 * @param {function(string):boolean} [isNorthingFirst] Returns whether the axis order of the given
 * CRS code is northing (or latitude) first. Only used for CRS URNs and URIs, as
 * they follow the axis order of the authority.
 * @return {Georeference|null} The georeferencing.
 */
export function parseGMLJP2(xml, isNorthingFirst) {
  const grid = readRectifiedGrid(xml);
  if (!grid) {
    return null;
  }
  let {origin, vectors} = grid;
  const {code, authorityAxisOrder} = parseSrsName(grid.srsName);
  if (authorityAxisOrder && code && isNorthingFirst?.(code)) {
    origin = [origin[1], origin[0]];
    vectors = vectors.map((v) => [v[1], v[0]]);
  }
  const [[a, b], [c, d]] = vectors;
  if (b !== 0 || c !== 0) {
    throw new Error('Rotated images are not supported');
  }
  // The origin of a RectifiedGrid is the center of the first pixel
  return {
    code,
    origin: [origin[0] - a / 2, origin[1] - d / 2],
    resolution: [a, d],
  };
}
