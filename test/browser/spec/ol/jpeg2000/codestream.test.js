import {
  IncompleteDataError,
  Progression,
  buildTileCodestream,
  createHeaderTemplate,
  decodePacketLengths,
  getPacketCounts,
  getPacketPrefix,
  getReducedTileSize,
  getTileBounds,
  isCodestream,
  isJP2,
  parseMainHeader,
  parseTilePartHeader,
  readBox,
  readBoxes,
  readUint16,
  readUint32,
} from '../../../../../src/ol/jpeg2000/codestream.js';
import {
  box,
  cod,
  encodePacketLength,
  jp2,
  plt,
  qcd,
  siz,
  tilePart,
  tlm,
  u16,
} from './fixtures.js';

const SOC = u16(0xff4f);

function mainHeader(extra = [], options = {}) {
  return [
    ...SOC,
    ...siz({width: 100, height: 80, tileWidth: 32, tileHeight: 32, ...options}),
    ...cod({levels: 2}),
    ...qcd(),
    ...extra,
  ];
}

describe('ol/jpeg2000/codestream', () => {
  describe('isCodestream / isJP2', () => {
    it('detects raw codestreams and JP2 files', () => {
      const codestream = new Uint8Array([...mainHeader(), ...tilePart(0)]);
      expect(isCodestream(codestream)).toBe(true);
      expect(isJP2(codestream)).toBe(false);
      const file = jp2(codestream);
      expect(isJP2(file)).toBe(true);
      expect(isCodestream(file)).toBe(false);
    });
  });

  describe('readBox / readBoxes', () => {
    it('reads boxes, including boxes extending to the end of the file', () => {
      const file = jp2([1, 2, 3, 4]);
      const boxes = readBoxes(file);
      expect(boxes.map((b) => b.type)).toEqual(['jP  ', 'ftyp', 'jp2c']);
      const codestream = boxes[2];
      expect(codestream.length).toBe(null);
      expect(codestream.dataOffset).toBe(file.length - 4);
    });

    it('reads extended lengths and applies the base offset', () => {
      const bytes = new Uint8Array([
        0,
        0,
        0,
        1,
        ...Array.from('xml ', (c) => c.charCodeAt(0)),
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        20,
        1,
        2,
        3,
        4,
      ]);
      const result = readBox(bytes, 0, 100);
      expect(result).toEqual({
        type: 'xml ',
        offset: 100,
        dataOffset: 116,
        length: 20,
      });
    });

    it('throws an IncompleteDataError for truncated box headers', () => {
      expect(() => readBox(new Uint8Array(4), 0)).toThrow(IncompleteDataError);
    });

    it('skips incomplete boxes at the end', () => {
      const bytes = new Uint8Array([...box('abcd', [1, 2]), 0, 0, 0, 50]);
      expect(readBoxes(bytes).length).toBe(1);
    });
  });

  describe('parseMainHeader', () => {
    it('parses SIZ and COD', () => {
      const bytes = new Uint8Array([
        ...mainHeader([], {
          components: [
            {precision: 15, signed: false},
            {precision: 12, signed: true},
          ],
        }),
        ...tilePart(0),
      ]);
      const header = parseMainHeader(bytes, 0);
      expect(header.siz.width).toBe(100);
      expect(header.siz.height).toBe(80);
      expect(header.siz.tilesX).toBe(4);
      expect(header.siz.tilesY).toBe(3);
      expect(header.siz.components).toEqual([
        {precision: 15, signed: false, dx: 1, dy: 1},
        {precision: 12, signed: true, dx: 1, dy: 1},
      ]);
      expect(header.cod).toEqual({
        progression: Progression.LRCP,
        layers: 1,
        levels: 2,
        precincts: [
          [15, 15],
          [15, 15],
          [15, 15],
        ],
      });
      expect(header.tlm).toBe(null);
      expect(header.length).toBe(mainHeader([], {components: [{}, {}]}).length);
      expect(readUint16(header.bytes, 0)).toBe(0xff4f);
    });

    it('parses TLM markers in index order', () => {
      const bytes = new Uint8Array([
        ...mainHeader([
          ...tlm(1, [{tile: 2, length: 300}], {tileSize: 1, lengthSize: 2}),
          ...tlm(0, [
            {tile: 0, length: 100000},
            {tile: 1, length: 200},
          ]),
        ]),
        ...tilePart(0),
      ]);
      expect(parseMainHeader(bytes, 0).tlm).toEqual([
        {tile: 0, length: 100000},
        {tile: 1, length: 200},
        {tile: 2, length: 300},
      ]);
    });

    it('parses TLM markers without tile indices', () => {
      const bytes = new Uint8Array([
        ...mainHeader([
          ...tlm(
            0,
            [
              {tile: 0, length: 10},
              {tile: 1, length: 20},
            ],
            {tileSize: 0, lengthSize: 2},
          ),
        ]),
        ...tilePart(0),
      ]);
      expect(parseMainHeader(bytes, 0).tlm).toEqual([
        {tile: null, length: 10},
        {tile: null, length: 20},
      ]);
    });

    it('throws an IncompleteDataError if the header is truncated', () => {
      const bytes = new Uint8Array(mainHeader());
      try {
        parseMainHeader(bytes.subarray(0, 30), 0);
        throw new Error('Expected an error');
      } catch (error) {
        expect(error).toBeInstanceOf(IncompleteDataError);
        expect(error.required).toBeGreaterThan(30);
      }
    });

    it('rejects data that is not a codestream', () => {
      expect(() => parseMainHeader(new Uint8Array(10), 0)).toThrow(
        'Not a JPEG 2000 codestream',
      );
    });
  });

  describe('decodePacketLengths', () => {
    it('decodes variable length integers', () => {
      const bytes = new Uint8Array([
        ...encodePacketLength(5),
        ...encodePacketLength(128),
        ...encodePacketLength(862073),
      ]);
      const lengths = [];
      expect(decodePacketLengths(bytes, 0, bytes.length, lengths)).toBe(0);
      expect(lengths).toEqual([5, 128, 862073]);
    });

    it('carries incomplete values over to the next segment', () => {
      const bytes = new Uint8Array(encodePacketLength(300));
      const lengths = [];
      const carry = decodePacketLengths(bytes, 0, 1, lengths);
      decodePacketLengths(bytes, 1, 2, lengths, carry);
      expect(lengths).toEqual([300]);
    });
  });

  describe('parseTilePartHeader', () => {
    it('parses SOT and PLT', () => {
      const part = new Uint8Array(
        tilePart(7, [20, 300, 5], {part: 1, parts: 2}),
      );
      const header = parseTilePartHeader(part, 0, 1);
      expect(header.tile).toBe(7);
      expect(header.part).toBe(1);
      expect(header.parts).toBe(2);
      expect(header.length).toBe(part.length);
      expect(header.packetLengths).toEqual([20, 300, 5]);
      expect(header.headerLength).toBe(part.length - 325);
      expect(header.hasPPT).toBe(false);
    });

    it('concatenates the lengths of multiple PLT markers', () => {
      const part = new Uint8Array([
        ...u16(0xff90),
        ...u16(10),
        ...u16(0),
        0,
        0,
        0,
        0,
        0,
        1,
        ...plt(1, [3]),
        ...plt(0, [1, 2]),
        ...u16(0xff93),
      ]);
      expect(parseTilePartHeader(part, 0, 1).packetLengths).toEqual([1, 2, 3]);
    });

    it('returns null packet lengths without PLT', () => {
      const part = new Uint8Array(tilePart(0));
      expect(parseTilePartHeader(part, 0, 1).packetLengths).toBe(null);
    });

    it('throws an IncompleteDataError if the header is truncated', () => {
      const part = new Uint8Array(tilePart(0, [1, 2, 3]));
      expect(() => parseTilePartHeader(part.subarray(0, 16), 0, 1)).toThrow(
        IncompleteDataError,
      );
    });
  });

  describe('tile geometry', () => {
    const header = parseMainHeader(
      new Uint8Array([...mainHeader(), ...tilePart(0)]),
      0,
    );

    it('computes the tile bounds', () => {
      expect(getTileBounds(header.siz, 0)).toEqual([0, 0, 32, 32]);
      expect(getTileBounds(header.siz, 5)).toEqual([32, 32, 64, 64]);
      expect(getTileBounds(header.siz, 11)).toEqual([96, 64, 100, 80]);
    });

    it('computes the reduced tile sizes', () => {
      expect(getReducedTileSize(header.siz, 0, 2)).toEqual([8, 8]);
      expect(getReducedTileSize(header.siz, 11, 0)).toEqual([4, 16]);
      expect(getReducedTileSize(header.siz, 11, 2)).toEqual([1, 4]);
    });
  });

  describe('getPacketCounts / getPacketPrefix', () => {
    // The layout of Sentinel-2 bands at 10 m: 10980 pixels, 1024 pixel tiles,
    // 4 decomposition levels, 256 pixel precincts
    const s2 = parseMainHeader(
      new Uint8Array([
        ...SOC,
        ...siz({
          width: 10980,
          height: 10980,
          tileWidth: 1024,
          tileHeight: 1024,
          components: [{precision: 15}],
        }),
        ...cod({levels: 4, precincts: new Array(5).fill([8, 8])}),
        ...qcd(),
        ...tilePart(0),
      ]),
      0,
    );

    it('counts the precincts per resolution level', () => {
      expect(getPacketCounts(s2.siz, s2.cod, s2.cocs, 0)).toEqual([
        1, 1, 1, 4, 16,
      ]);
      // The last column is 740 pixels wide
      expect(getPacketCounts(s2.siz, s2.cod, s2.cocs, 10)).toEqual([
        1, 1, 1, 4, 12,
      ]);
    });

    it('computes the packets for reduced resolutions', () => {
      expect(getPacketPrefix(s2.siz, s2.cod, s2.cocs, 0, 1)).toEqual({
        needed: 7,
        total: 23,
      });
      expect(getPacketPrefix(s2.siz, s2.cod, s2.cocs, 0, 4)).toEqual({
        needed: 1,
        total: 23,
      });
    });

    it('takes layers into account for resolution-first progressions', () => {
      for (const progression of [Progression.RLCP, Progression.RPCL]) {
        const cod = {...s2.cod, progression, layers: 2};
        expect(getPacketPrefix(s2.siz, cod, s2.cocs, 0, 1)).toEqual({
          needed: 14,
          total: 46,
        });
      }
    });

    it('returns null if the packets of the lower resolutions are not a prefix', () => {
      const layered = {...s2.cod, layers: 2};
      expect(getPacketPrefix(s2.siz, layered, s2.cocs, 0, 1)).toBe(null);
      for (const progression of [Progression.PCRL, Progression.CPRL]) {
        const cod = {...s2.cod, progression};
        expect(getPacketPrefix(s2.siz, cod, s2.cocs, 0, 1)).toBe(null);
      }
    });

    it('counts all components', () => {
      const siz = {
        ...s2.siz,
        components: [s2.siz.components[0], s2.siz.components[0]],
      };
      expect(getPacketCounts(siz, s2.cod, {}, 0)).toEqual([2, 2, 2, 8, 32]);
      const cocs = {1: {levels: 3, precincts: new Array(4).fill([8, 8])}};
      expect(getPacketCounts(siz, s2.cod, cocs, 0)).toBe(null);
    });
  });

  describe('createHeaderTemplate / buildTileCodestream', () => {
    it('builds a single-tile codestream', () => {
      const header = parseMainHeader(
        new Uint8Array([
          ...mainHeader(tlm(0, [{tile: 0, length: 100}])),
          ...tilePart(0),
        ]),
        0,
      );
      const template = createHeaderTemplate(header);
      expect(template.bytes.length).toBe(mainHeader().length);
      expect(readUint16(template.bytes, template.sizOffset)).toBe(0xff51);

      const parts = [
        new Uint8Array(tilePart(5, [4, 4], {part: 0, parts: 3})),
        new Uint8Array(tilePart(5, [6], {part: 1, parts: 3})).subarray(0, 20),
      ];
      const codestream = buildTileCodestream(template, header.siz, 5, parts);
      const s = template.sizOffset;
      expect(readUint32(codestream, s + 6)).toBe(64);
      expect(readUint32(codestream, s + 10)).toBe(64);
      expect(readUint32(codestream, s + 14)).toBe(32);
      expect(readUint32(codestream, s + 18)).toBe(32);
      expect(readUint32(codestream, s + 22)).toBe(32);
      expect(readUint32(codestream, s + 30)).toBe(32);
      expect(readUint32(codestream, s + 34)).toBe(32);

      let offset = template.bytes.length;
      parts.forEach((part, index) => {
        expect(readUint16(codestream, offset)).toBe(0xff90);
        expect(readUint16(codestream, offset + 4)).toBe(0);
        expect(readUint32(codestream, offset + 6)).toBe(part.length);
        expect(codestream[offset + 10]).toBe(index);
        expect(codestream[offset + 11]).toBe(2);
        offset += part.length;
      });
      expect(readUint16(codestream, offset)).toBe(0xffd9);
      expect(codestream.length).toBe(offset + 2);
      // The tile-parts are copied, not modified
      expect(readUint16(parts[0], 4)).toBe(5);

      const parsed = parseMainHeader(codestream, 0);
      expect(parsed.tlm).toBe(null);
      expect(parsed.siz.tilesX).toBe(1);
      expect(parsed.siz.tilesY).toBe(1);
    });
  });
});
