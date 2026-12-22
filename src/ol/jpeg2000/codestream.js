/**
 * @module ol/jpeg2000/codestream
 */

/**
 * Marker codes (ISO/IEC 15444-1, Annex A).
 * @enum {number}
 */
export const Marker = {
  SOC: 0xff4f,
  SIZ: 0xff51,
  COD: 0xff52,
  COC: 0xff53,
  TLM: 0xff55,
  PLM: 0xff57,
  PLT: 0xff58,
  POC: 0xff5f,
  PPM: 0xff60,
  PPT: 0xff61,
  SOT: 0xff90,
  SOD: 0xff93,
  EOC: 0xffd9,
};

/**
 * Progression orders (COD marker).
 * @enum {number}
 */
export const Progression = {
  LRCP: 0,
  RLCP: 1,
  RPCL: 2,
  PCRL: 3,
  CPRL: 4,
};

/**
 * Thrown if the given bytes end before the requested structure is complete.
 */
export class IncompleteDataError extends Error {
  /**
   * @param {number} required The (minimum) number of bytes required from the start of the buffer.
   */
  constructor(required) {
    super(`Incomplete data, at least ${required} bytes are required`);
    this.name = 'IncompleteDataError';
    /**
     * @type {number}
     */
    this.required = required;
  }
}

/**
 * @typedef {Object} Box
 * @property {string} type The box type, e.g. `jp2c`.
 * @property {number} offset The offset of the box in the buffer (plus the base offset).
 * @property {number} dataOffset The offset of the box contents.
 * @property {number|null} length The total length of the box, `null` if it extends to the end of the file.
 */

/**
 * @typedef {Object} Component
 * @property {number} precision The bit depth.
 * @property {boolean} signed Whether the values are signed.
 * @property {number} dx Horizontal subsampling.
 * @property {number} dy Vertical subsampling.
 */

/**
 * @typedef {Object} Size
 * @property {number} width Xsiz, the right edge of the image on the reference grid.
 * @property {number} height Ysiz, the bottom edge of the image on the reference grid.
 * @property {number} x0 XOsiz, the image offset.
 * @property {number} y0 YOsiz, the image offset.
 * @property {number} tileWidth XTsiz.
 * @property {number} tileHeight YTsiz.
 * @property {number} tileX0 XTOsiz, the tile grid offset.
 * @property {number} tileY0 YTOsiz, the tile grid offset.
 * @property {number} tilesX The number of tile columns.
 * @property {number} tilesY The number of tile rows.
 * @property {Array<Component>} components The components.
 */

/**
 * @typedef {Object} CodingStyle
 * @property {number} levels The number of decomposition levels.
 * @property {Array<Array<number>>} precincts The precinct size exponents [PPx, PPy] per resolution level.
 */

/**
 * @typedef {Object} DefaultCodingStyle
 * @property {number} progression The progression order.
 * @property {number} layers The number of quality layers.
 * @property {number} levels The number of decomposition levels.
 * @property {Array<Array<number>>} precincts The precinct size exponents [PPx, PPy] per resolution level.
 */

/**
 * @typedef {Object} TileLength
 * @property {number|null} tile The tile index, or `null` if implicit (tile-parts in tile order).
 * @property {number} length The length of the tile-part.
 */

/**
 * @typedef {Object} MainHeader
 * @property {Size} siz The image and tile size.
 * @property {DefaultCodingStyle} cod The default coding style.
 * @property {Object<number, CodingStyle>} cocs Component-specific coding styles.
 * @property {Array<TileLength>|null} tlm The tile-part lengths from TLM markers, if any.
 * @property {boolean} hasPOC Whether a progression order change is declared.
 * @property {boolean} hasPPM Whether packed packet headers are used.
 * @property {number} length The length of the main header (from SOC to the first SOT).
 * @property {Uint8Array} bytes A copy of the main header.
 */

/**
 * @typedef {Object} TilePartHeader
 * @property {number} tile The tile index (Isot).
 * @property {number} length The length of the tile-part (Psot), 0 if it extends to the EOC marker.
 * @property {number} part The tile-part index (TPsot).
 * @property {number} parts The number of tile-parts of the tile (TNsot), 0 if unknown.
 * @property {number} headerLength The length of the tile-part header, including SOT and SOD.
 * @property {Array<number>|null} packetLengths The packet lengths from PLT markers, if any.
 * @property {DefaultCodingStyle|null} cod The coding style of the tile, if overridden.
 * @property {Object<number, CodingStyle>} cocs Component-specific coding styles of the tile.
 * @property {boolean} hasPOC Whether a progression order change is declared.
 * @property {boolean} hasPPT Whether packed packet headers are used.
 */

/**
 * @param {Uint8Array} b The bytes.
 * @param {number} o The offset.
 * @return {number} The value.
 */
export function readUint16(b, o) {
  return (b[o] << 8) | b[o + 1];
}

/**
 * @param {Uint8Array} b The bytes.
 * @param {number} o The offset.
 * @return {number} The value.
 */
export function readUint32(b, o) {
  return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
}

/**
 * @param {Uint8Array} b The bytes.
 * @param {number} o The offset.
 * @param {number} v The value.
 */
function writeUint16(b, o, v) {
  b[o] = (v >> 8) & 0xff;
  b[o + 1] = v & 0xff;
}

/**
 * @param {Uint8Array} b The bytes.
 * @param {number} o The offset.
 * @param {number} v The value.
 */
function writeUint32(b, o, v) {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
}

/**
 * @param {Uint8Array} b The bytes.
 * @param {number} o The offset.
 * @return {string} The four character code.
 */
function readType(b, o) {
  return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
}

/**
 * Checks whether the bytes start with a JPEG 2000 codestream (SOC followed by SIZ).
 * @param {Uint8Array} bytes The bytes.
 * @return {boolean} `true` for a raw codestream.
 */
export function isCodestream(bytes) {
  return (
    bytes.length >= 4 &&
    readUint16(bytes, 0) === Marker.SOC &&
    readUint16(bytes, 2) === Marker.SIZ
  );
}

/**
 * Checks whether the bytes start with the JP2 signature box.
 * @param {Uint8Array} bytes The bytes.
 * @return {boolean} `true` for the JP2 file format.
 */
export function isJP2(bytes) {
  return (
    bytes.length >= 12 &&
    readUint32(bytes, 0) === 12 &&
    readType(bytes, 4) === 'jP  ' &&
    readUint32(bytes, 8) === 0x0d0a870a
  );
}

/**
 * Reads the header of the box at the given offset.
 * @param {Uint8Array} bytes The bytes.
 * @param {number} offset The offset of the box in `bytes`.
 * @param {number} [base] The offset of `bytes` in the file, added to the returned offsets.
 * @return {Box} The box.
 * @throws {IncompleteDataError} If the box header is incomplete.
 */
export function readBox(bytes, offset, base = 0) {
  if (offset + 8 > bytes.length) {
    throw new IncompleteDataError(offset + 8);
  }
  let length = readUint32(bytes, offset);
  const type = readType(bytes, offset + 4);
  let headerLength = 8;
  if (length === 1) {
    if (offset + 16 > bytes.length) {
      throw new IncompleteDataError(offset + 16);
    }
    length = readUint32(bytes, offset + 8) * 4294967296;
    length += readUint32(bytes, offset + 12);
    headerLength = 16;
  } else if (length !== 0 && length < 8) {
    throw new Error(`Invalid length ${length} for box ${type}`);
  }
  return {
    type,
    offset: base + offset,
    dataOffset: base + offset + headerLength,
    length: length === 0 ? null : length,
  };
}

/**
 * Reads all complete boxes from the given bytes, e.g. the contents of a superbox.
 * @param {Uint8Array} bytes The bytes.
 * @return {Array<Box>} The boxes, with offsets relative to `bytes`.
 */
export function readBoxes(bytes) {
  const boxes = [];
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    let box;
    try {
      box = readBox(bytes, offset);
    } catch {
      break;
    }
    const length = box.length === null ? bytes.length - offset : box.length;
    if (offset + length > bytes.length) {
      break;
    }
    boxes.push(box);
    offset += length;
  }
  return boxes;
}

/**
 * @param {number} byte The precinct size byte (SPcod/SPcoc).
 * @return {Array<number>} The precinct size exponents [PPx, PPy].
 */
function parsePrecinctSize(byte) {
  return [byte & 0x0f, byte >> 4];
}

/**
 * Parses the SPcod/SPcoc parameters.
 * @param {Uint8Array} b The bytes.
 * @param {number} o The offset of the parameters.
 * @param {boolean} hasPrecincts Whether precinct sizes are defined.
 * @return {CodingStyle} The coding style.
 */
function parseCodingStyle(b, o, hasPrecincts) {
  const levels = b[o];
  const precincts = [];
  for (let r = 0; r <= levels; ++r) {
    precincts.push(hasPrecincts ? parsePrecinctSize(b[o + 5 + r]) : [15, 15]);
  }
  return {levels, precincts};
}

/**
 * @param {Uint8Array} b The bytes.
 * @param {number} o The offset of the COD marker.
 * @return {DefaultCodingStyle} The coding style.
 */
function parseCOD(b, o) {
  const scod = b[o + 4];
  const style = parseCodingStyle(b, o + 9, (scod & 1) === 1);
  return {
    progression: b[o + 5],
    layers: readUint16(b, o + 6),
    levels: style.levels,
    precincts: style.precincts,
  };
}

/**
 * @param {Uint8Array} b The bytes.
 * @param {number} o The offset of the COC marker.
 * @param {number} componentCount The number of components (Csiz).
 * @return {{component: number, style: CodingStyle}} The component and its coding style.
 */
function parseCOC(b, o, componentCount) {
  const wide = componentCount >= 257;
  const component = wide ? readUint16(b, o + 4) : b[o + 4];
  const p = o + (wide ? 6 : 5);
  return {component, style: parseCodingStyle(b, p + 1, (b[p] & 1) === 1)};
}

/**
 * @param {Uint8Array} b The bytes.
 * @param {number} o The offset of the SIZ marker.
 * @return {Size} The size.
 */
function parseSIZ(b, o) {
  const width = readUint32(b, o + 6);
  const height = readUint32(b, o + 10);
  const tileWidth = readUint32(b, o + 22);
  const tileHeight = readUint32(b, o + 26);
  const tileX0 = readUint32(b, o + 30);
  const tileY0 = readUint32(b, o + 34);
  const count = readUint16(b, o + 38);
  const components = [];
  for (let c = 0; c < count; ++c) {
    const ssiz = b[o + 40 + c * 3];
    components.push({
      precision: (ssiz & 0x7f) + 1,
      signed: (ssiz & 0x80) !== 0,
      dx: b[o + 41 + c * 3],
      dy: b[o + 42 + c * 3],
    });
  }
  return {
    width,
    height,
    x0: readUint32(b, o + 14),
    y0: readUint32(b, o + 18),
    tileWidth,
    tileHeight,
    tileX0,
    tileY0,
    tilesX: Math.ceil((width - tileX0) / tileWidth),
    tilesY: Math.ceil((height - tileY0) / tileHeight),
    components,
  };
}

/**
 * Parses the entries of a TLM marker segment.
 * @param {Uint8Array} b The bytes.
 * @param {number} o The offset of the TLM marker.
 * @return {Array<TileLength>} The entries.
 */
export function parseTLM(b, o) {
  const end = o + 2 + readUint16(b, o + 2);
  const stlm = b[o + 5];
  const tileSize = (stlm >> 4) & 3;
  const lengthSize = (stlm >> 6) & 1 ? 4 : 2;
  if (tileSize === 3) {
    throw new Error('Invalid TLM marker');
  }
  const entries = [];
  for (let p = o + 6; p + tileSize + lengthSize <= end;) {
    let tile = null;
    if (tileSize === 1) {
      tile = b[p];
    } else if (tileSize === 2) {
      tile = readUint16(b, p);
    }
    p += tileSize;
    const length = lengthSize === 4 ? readUint32(b, p) : readUint16(b, p);
    p += lengthSize;
    entries.push({tile, length});
  }
  return entries;
}

/**
 * Decodes the packet lengths of PLT marker segments (variable length integers,
 * 7 bits per byte, the most significant bit marks a continuation).
 * @param {Uint8Array} b The bytes.
 * @param {number} start The offset of the first length byte.
 * @param {number} end The end of the segment.
 * @param {Array<number>} lengths The array to add the lengths to.
 * @param {number} [carry] An incomplete value from a previous segment.
 * @return {number} An incomplete value to carry over to the next segment.
 */
export function decodePacketLengths(b, start, end, lengths, carry = 0) {
  let value = carry;
  for (let i = start; i < end; ++i) {
    value = value * 128 + (b[i] & 0x7f);
    if ((b[i] & 0x80) === 0) {
      lengths.push(value);
      value = 0;
    }
  }
  return value;
}

/**
 * Parses the main header of a codestream.
 * @param {Uint8Array} bytes The bytes.
 * @param {number} offset The offset of the SOC marker in `bytes`.
 * @return {MainHeader} The main header.
 * @throws {IncompleteDataError} If the main header is incomplete.
 */
export function parseMainHeader(bytes, offset) {
  if (offset + 4 > bytes.length) {
    throw new IncompleteDataError(offset + 4);
  }
  if (readUint16(bytes, offset) !== Marker.SOC) {
    throw new Error('Not a JPEG 2000 codestream');
  }
  let siz = null;
  let cod = null;
  /** @type {Object<number, CodingStyle>} */
  const cocs = {};
  const tlms = [];
  let hasPOC = false;
  let hasPPM = false;
  let p = offset + 2;
  for (;;) {
    if (p + 4 > bytes.length) {
      throw new IncompleteDataError(p + 4);
    }
    const marker = readUint16(bytes, p);
    if (marker === Marker.SOT) {
      break;
    }
    if (marker === Marker.EOC) {
      throw new Error('Codestream contains no tiles');
    }
    if (marker >> 8 !== 0xff) {
      throw new Error(`Invalid marker at offset ${p}`);
    }
    const end = p + 2 + readUint16(bytes, p + 2);
    if (end > bytes.length) {
      throw new IncompleteDataError(end + 4);
    }
    switch (marker) {
      case Marker.SIZ:
        siz = parseSIZ(bytes, p);
        break;
      case Marker.COD:
        cod = parseCOD(bytes, p);
        break;
      case Marker.COC: {
        if (!siz) {
          throw new Error('COC marker before SIZ marker');
        }
        const coc = parseCOC(bytes, p, siz.components.length);
        cocs[coc.component] = coc.style;
        break;
      }
      case Marker.TLM:
        tlms.push({index: bytes[p + 4], entries: parseTLM(bytes, p)});
        break;
      case Marker.POC:
        hasPOC = true;
        break;
      case Marker.PPM:
        hasPPM = true;
        break;
      default:
        break;
    }
    p = end;
  }
  if (!siz || !cod) {
    throw new Error('Main header is missing the SIZ or COD marker');
  }
  tlms.sort((a, b) => a.index - b.index);
  return {
    siz,
    cod,
    cocs,
    tlm: tlms.length > 0 ? tlms.flatMap((tlm) => tlm.entries) : null,
    hasPOC,
    hasPPM,
    length: p - offset,
    bytes: bytes.slice(offset, p),
  };
}

/**
 * Parses a tile-part header.
 * @param {Uint8Array} bytes The bytes.
 * @param {number} offset The offset of the SOT marker in `bytes`.
 * @param {number} componentCount The number of components (Csiz).
 * @return {TilePartHeader} The tile-part header.
 * @throws {IncompleteDataError} If the tile-part header is incomplete.
 */
export function parseTilePartHeader(bytes, offset, componentCount) {
  if (offset + 12 > bytes.length) {
    throw new IncompleteDataError(offset + 12);
  }
  if (readUint16(bytes, offset) !== Marker.SOT) {
    throw new Error(`Expected a SOT marker at offset ${offset}`);
  }
  const header = {
    tile: readUint16(bytes, offset + 4),
    length: readUint32(bytes, offset + 6),
    part: bytes[offset + 10],
    parts: bytes[offset + 11],
    headerLength: 0,
    packetLengths: null,
    cod: null,
    cocs: {},
    hasPOC: false,
    hasPPT: false,
  };
  const plts = [];
  let p = offset + 12;
  for (;;) {
    if (p + 2 > bytes.length) {
      throw new IncompleteDataError(p + 2);
    }
    const marker = readUint16(bytes, p);
    if (marker === Marker.SOD) {
      p += 2;
      break;
    }
    if (p + 4 > bytes.length) {
      throw new IncompleteDataError(p + 4);
    }
    const end = p + 2 + readUint16(bytes, p + 2);
    if (end > bytes.length) {
      throw new IncompleteDataError(end + 2);
    }
    switch (marker) {
      case Marker.COD:
        header.cod = parseCOD(bytes, p);
        break;
      case Marker.COC: {
        const coc = parseCOC(bytes, p, componentCount);
        header.cocs[coc.component] = coc.style;
        break;
      }
      case Marker.PLT:
        plts.push({index: bytes[p + 4], start: p + 5, end});
        break;
      case Marker.POC:
        header.hasPOC = true;
        break;
      case Marker.PPT:
        header.hasPPT = true;
        break;
      default:
        break;
    }
    p = end;
  }
  header.headerLength = p - offset;
  if (plts.length > 0) {
    plts.sort((a, b) => a.index - b.index);
    const lengths = [];
    let carry = 0;
    for (const plt of plts) {
      carry = decodePacketLengths(bytes, plt.start, plt.end, lengths, carry);
    }
    header.packetLengths = lengths;
  }
  return header;
}

/**
 * Returns the bounds of a tile on the reference grid.
 * @param {Size} siz The image and tile size.
 * @param {number} tile The tile index.
 * @return {Array<number>} The bounds [x0, y0, x1, y1].
 */
export function getTileBounds(siz, tile) {
  const p = tile % siz.tilesX;
  const q = Math.floor(tile / siz.tilesX);
  return [
    Math.max(siz.tileX0 + p * siz.tileWidth, siz.x0),
    Math.max(siz.tileY0 + q * siz.tileHeight, siz.y0),
    Math.min(siz.tileX0 + (p + 1) * siz.tileWidth, siz.width),
    Math.min(siz.tileY0 + (q + 1) * siz.tileHeight, siz.height),
  ];
}

/**
 * @param {number} a The dividend.
 * @param {number} b The divisor.
 * @return {number} The quotient, rounded up.
 */
function ceilDiv(a, b) {
  return Math.ceil(a / b);
}

/**
 * Returns the size of a tile at a reduced resolution, as decoded with
 * `reduce` resolution levels discarded.
 * @param {Size} siz The image and tile size.
 * @param {number} tile The tile index.
 * @param {number} reduce The number of discarded resolution levels.
 * @return {Array<number>} The width and height.
 */
export function getReducedTileSize(siz, tile, reduce) {
  const [x0, y0, x1, y1] = getTileBounds(siz, tile);
  const f = 2 ** reduce;
  return [ceilDiv(x1, f) - ceilDiv(x0, f), ceilDiv(y1, f) - ceilDiv(y0, f)];
}

/**
 * Returns the number of packets per resolution level (summed over the
 * components, for a single quality layer) of a tile.
 * @param {Size} siz The image and tile size.
 * @param {DefaultCodingStyle} cod The coding style.
 * @param {Object<number, CodingStyle>} cocs Component-specific coding styles.
 * @param {number} tile The tile index.
 * @return {Array<number>|null} The packet count per resolution level, or `null` if the
 * components have different numbers of decomposition levels.
 */
export function getPacketCounts(siz, cod, cocs, tile) {
  const [tx0, ty0, tx1, ty1] = getTileBounds(siz, tile);
  let counts = null;
  for (let c = 0; c < siz.components.length; ++c) {
    const {dx, dy} = siz.components[c];
    const style = cocs[c] || cod;
    if (counts && counts.length !== style.levels + 1) {
      return null;
    }
    counts = counts || new Array(style.levels + 1).fill(0);
    const tcx0 = ceilDiv(tx0, dx);
    const tcy0 = ceilDiv(ty0, dy);
    const tcx1 = ceilDiv(tx1, dx);
    const tcy1 = ceilDiv(ty1, dy);
    for (let r = 0; r <= style.levels; ++r) {
      const f = 2 ** (style.levels - r);
      const trx0 = ceilDiv(tcx0, f);
      const try0 = ceilDiv(tcy0, f);
      const trx1 = ceilDiv(tcx1, f);
      const try1 = ceilDiv(tcy1, f);
      const [ppx, ppy] = style.precincts[r];
      const pw = 2 ** ppx;
      const ph = 2 ** ppy;
      const nx = trx1 > trx0 ? ceilDiv(trx1, pw) - Math.floor(trx0 / pw) : 0;
      const ny = try1 > try0 ? ceilDiv(try1, ph) - Math.floor(try0 / ph) : 0;
      counts[r] += nx * ny;
    }
  }
  return counts;
}

/**
 * Returns how many packets from the start of a tile's bitstream are needed to
 * decode the tile with `reduce` resolution levels discarded. This is only
 * possible if the packets of the lower resolution levels come first, i.e. for
 * the progression orders RLCP and RPCL, and for LRCP with a single quality layer.
 * @param {Size} siz The image and tile size.
 * @param {DefaultCodingStyle} cod The coding style of the tile.
 * @param {Object<number, CodingStyle>} cocs Component-specific coding styles of the tile.
 * @param {number} tile The tile index.
 * @param {number} reduce The number of discarded resolution levels.
 * @return {{needed: number, total: number}|null} The number of packets needed and the total
 * number of packets, or `null` if the needed packets are not a prefix of the bitstream.
 */
export function getPacketPrefix(siz, cod, cocs, tile, reduce) {
  const resolutionFirst =
    cod.progression === Progression.RLCP ||
    cod.progression === Progression.RPCL ||
    (cod.progression === Progression.LRCP && cod.layers === 1);
  if (!resolutionFirst) {
    return null;
  }
  const counts = getPacketCounts(siz, cod, cocs, tile);
  if (!counts || reduce >= counts.length) {
    return null;
  }
  let needed = 0;
  let total = 0;
  for (let r = 0; r < counts.length; ++r) {
    const packets = counts[r] * cod.layers;
    total += packets;
    if (r < counts.length - reduce) {
      needed += packets;
    }
  }
  return {needed, total};
}

/**
 * @typedef {Object} HeaderTemplate
 * @property {Uint8Array} bytes The main header without TLM and PLM markers.
 * @property {number} sizOffset The offset of the SIZ marker in `bytes`.
 */

/**
 * Creates the main header for single-tile codestreams: markers that index the
 * tile-parts of the original codestream (TLM, PLM) are removed.
 * @param {MainHeader} header The main header.
 * @return {HeaderTemplate} The template.
 */
export function createHeaderTemplate(header) {
  const source = header.bytes;
  const parts = [source.subarray(0, 2)];
  let length = 2;
  let sizOffset = -1;
  for (let p = 2; p < source.length;) {
    const marker = readUint16(source, p);
    const end = p + 2 + readUint16(source, p + 2);
    if (marker !== Marker.TLM && marker !== Marker.PLM) {
      if (marker === Marker.SIZ) {
        sizOffset = length;
      }
      parts.push(source.subarray(p, end));
      length += end - p;
    }
    p = end;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return {bytes, sizOffset};
}

/**
 * Builds a codestream that contains only the given tile: the image is cropped
 * to the tile on the reference grid (which keeps the tile's coordinates, so
 * that reduced resolutions are computed like for the original image) and the
 * tile-parts are renumbered.
 * @param {HeaderTemplate} template The main header template.
 * @param {Size} siz The image and tile size.
 * @param {number} tile The tile index.
 * @param {Array<Uint8Array>} parts The tile-parts (from SOT, possibly truncated at a packet boundary).
 * @return {Uint8Array} The codestream.
 */
export function buildTileCodestream(template, siz, tile, parts) {
  const [x0, y0, x1, y1] = getTileBounds(siz, tile);
  let length = template.bytes.length + 2;
  for (const part of parts) {
    length += part.length;
  }
  const out = new Uint8Array(length);
  out.set(template.bytes, 0);
  const s = template.sizOffset;
  writeUint32(out, s + 6, x1);
  writeUint32(out, s + 10, y1);
  writeUint32(out, s + 14, x0);
  writeUint32(out, s + 18, y0);
  writeUint32(out, s + 30, x0);
  writeUint32(out, s + 34, y0);
  let offset = template.bytes.length;
  parts.forEach((part, index) => {
    out.set(part, offset);
    writeUint16(out, offset + 4, 0);
    writeUint32(out, offset + 6, part.length);
    out[offset + 10] = index;
    out[offset + 11] = parts.length;
    offset += part.length;
  });
  writeUint16(out, offset, Marker.EOC);
  return out;
}
