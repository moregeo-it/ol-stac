import {
  parseMainHeader,
  parseTilePartHeader,
  readUint16,
  readUint32,
} from '../../../../../src/ol/jpeg2000/codestream.js';
import CodestreamReader from '../../../../../src/ol/jpeg2000/reader.js';
import {
  cod,
  createMemoryReader,
  gml,
  gmlBox,
  jp2,
  qcd,
  siz,
  tilePart,
  tlm,
  u16,
} from './fixtures.js';

// 4 x 3 tiles of 32 pixels, 2 decomposition levels, LRCP with one layer and
// default precincts: 3 packets per tile (one per resolution level)
function createFile({
  withTLM = false,
  withPLT = true,
  wrap = false,
  lastPacket = 400,
} = {}) {
  const parts = [];
  for (let tile = 0; tile < 12; ++tile) {
    parts.push(tilePart(tile, withPLT ? [10 + tile, 20, lastPacket] : null));
  }
  const header = [
    ...u16(0xff4f),
    ...siz({width: 100, height: 80, tileWidth: 32, tileHeight: 32}),
    ...cod({levels: 2}),
    ...qcd(),
    ...(withTLM
      ? tlm(
          0,
          parts.map((part, tile) => ({tile, length: part.length})),
        )
      : []),
  ];
  const codestream = [...header, ...parts.flat(), ...u16(0xffd9)];
  if (wrap) {
    const xml = gml(
      'EPSG:32632',
      [5, 95],
      [
        [10, 0],
        [0, -10],
      ],
    );
    return {bytes: jp2(codestream, [gmlBox(xml)]), parts, header};
  }
  return {bytes: new Uint8Array(codestream), parts, header};
}

describe('ol/jpeg2000/reader', () => {
  it('reads the header and georeferencing boxes of JP2 files', async () => {
    const {bytes} = createFile({wrap: true});
    const requests = [];
    const reader = new CodestreamReader({
      read: createMemoryReader(bytes, requests),
    });
    const info = await reader.open();
    expect(info.header.siz.width).toBe(100);
    expect(info.georeference.gml).toContain('RectifiedGrid');
    expect(info.georeference.geotiff).toBe(null);
    expect(requests.length).toBe(1);
  });

  it('follows the tile-part chain up to the requested tile', async () => {
    const {bytes, parts} = createFile();
    const requests = [];
    const reader = new CodestreamReader({
      read: createMemoryReader(bytes, requests),
      // Smaller than a tile-part
      headerWindow: 64,
    });
    await reader.open();
    requests.length = 0;

    const tileParts = await reader.getTileParts(3);
    expect(tileParts.length).toBe(1);
    expect(tileParts[0].tile).toBe(3);
    expect(tileParts[0].length).toBe(parts[3].length);
    // One request per tile-part header up to the tile
    expect(requests.length).toBe(4);

    // Tiles before are known now
    await reader.getTileParts(1);
    expect(requests.length).toBe(4);
  });

  it('indexes the tile-parts that follow in the same window', async () => {
    const {bytes} = createFile();
    const requests = [];
    const reader = new CodestreamReader({
      read: createMemoryReader(bytes, requests),
    });
    await reader.open();
    requests.length = 0;
    // The tile-parts are about 470 bytes, the window is 8 KB
    const tileParts = await reader.getTileParts(11);
    expect(tileParts[0].tile).toBe(11);
    expect(requests.length).toBe(1);
  });

  it('combines close reads of tile data', async () => {
    const {bytes, parts} = createFile({withTLM: true, lastPacket: 20000});
    const requests = [];
    const reader = new CodestreamReader({
      read: createMemoryReader(bytes, requests),
      // The headers of the next tile-parts (8 KB) are read again
      coalesceRatio: 1,
    });
    await reader.open();
    await Promise.all([0, 1, 2].map((tile) => reader.getTileParts(tile)));
    requests.length = 0;
    const codestreams = await Promise.all(
      [0, 1, 2].map((tile) => reader.readTile(tile, 0)),
    );
    // The remainders of three adjacent tile-parts are read in one request
    expect(requests.length).toBe(1);
    codestreams.forEach((codestream, tile) => {
      const sot = parseMainHeader(codestream, 0).length;
      expect(readUint32(codestream, sot + 6)).toBe(parts[tile].length);
    });
  });

  it('reads tile-part headers that are larger than the window', async () => {
    const {bytes, parts} = createFile({withTLM: true, lastPacket: 20});
    const {headerLength} = parseTilePartHeader(new Uint8Array(parts[0]), 0, 1);
    const headerWindow = headerLength - 2;
    // The grown window exceeds the tile-part, the header doesn't
    expect(headerWindow * 4).toBeGreaterThan(parts[0].length);
    const reader = new CodestreamReader({
      read: createMemoryReader(bytes),
      headerWindow,
    });
    await reader.open();
    const [part] = await reader.getTileParts(0);
    expect(part.header.headerLength).toBe(headerLength);
  });

  it('uses TLM markers instead of following the chain', async () => {
    const {bytes} = createFile({withTLM: true});
    const requests = [];
    const reader = new CodestreamReader({
      read: createMemoryReader(bytes, requests),
    });
    await reader.open();
    requests.length = 0;
    const tileParts = await reader.getTileParts(11);
    expect(tileParts[0].tile).toBe(11);
    // Only the header of the tile-part itself
    expect(requests.length).toBe(1);
  });

  it('follows the chain if TLM markers without tile indices list more tile-parts than tiles', async () => {
    const {header, parts} = createFile();
    // Tile 0 has two tile-parts
    const tileParts = [
      tilePart(0, [10, 20, 400], {part: 0, parts: 2}),
      tilePart(0, [5], {part: 1, parts: 2}),
      ...parts.slice(1),
    ];
    const codestream = [
      ...header,
      ...tlm(
        0,
        tileParts.map((part) => ({tile: null, length: part.length})),
        {tileSize: 0},
      ),
      ...tileParts.flat(),
      ...u16(0xffd9),
    ];
    const reader = new CodestreamReader({
      read: createMemoryReader(new Uint8Array(codestream)),
    });
    await reader.open();
    expect((await reader.getTileParts(0)).length).toBe(2);
    const [part] = await reader.getTileParts(1);
    expect(part.tile).toBe(1);
  });

  it('orders the tile-parts of a tile by offset', async () => {
    const {header, parts} = createFile();
    const tileParts = [
      tilePart(0, [10, 20, 400], {part: 0, parts: 2}),
      tilePart(0, [5], {part: 1, parts: 2}),
      ...parts.slice(1),
    ];
    const bytes = new Uint8Array([
      ...header,
      ...tileParts.flat(),
      ...u16(0xffd9),
    ]);
    const reader = new CodestreamReader({read: createMemoryReader(bytes)});
    await reader.open();
    // As if a search found the second tile-part first
    const second = header.length + tileParts[0].length;
    await reader.readTilePartAt_(second);
    const found = await reader.getTileParts(0);
    expect(found.map((part) => part.header.part)).toEqual([0, 1]);
  });

  it('follows the chain if TLM markers without tile indices list the tiles in another order', async () => {
    const {header, parts} = createFile();
    const tileParts = [parts[1], parts[0], ...parts.slice(2)];
    const codestream = [
      ...header,
      ...tlm(
        0,
        tileParts.map((part) => ({tile: null, length: part.length})),
        {tileSize: 0},
      ),
      ...tileParts.flat(),
      ...u16(0xffd9),
    ];
    const reader = new CodestreamReader({
      read: createMemoryReader(new Uint8Array(codestream)),
    });
    await reader.open();
    const [zero] = await reader.getTileParts(0);
    expect(zero.header.tile).toBe(0);
    const [one] = await reader.getTileParts(1);
    expect(one.header.tile).toBe(1);
  });

  it('rejects tile-part headers that exceed the maximum header length', async () => {
    const header = [
      ...u16(0xff4f),
      ...siz({width: 32, height: 32, tileWidth: 32, tileHeight: 32}),
      ...cod({levels: 2}),
      ...qcd(),
    ];
    // A tile-part of unknown length with comments and without SOD marker
    const bytes = new Uint8Array(21 * 1024 * 1024);
    bytes.set(header);
    let p = header.length;
    bytes.set([...u16(0xff90), ...u16(10), ...u16(0), 0, 0, 0, 0, 0, 1], p);
    p += 12;
    while (p + 65537 <= bytes.length) {
      bytes.set([0xff, 0x64, 0xff, 0xff], p);
      p += 65537;
    }
    const requests = [];
    const reader = new CodestreamReader({
      read: createMemoryReader(bytes, requests),
    });
    await reader.open();
    await expect(reader.getTileParts(0)).rejects.toThrow('exceeds');
    const end = Math.max(...requests.map(([, e]) => e));
    expect(end).toBeLessThanOrEqual(header.length + 20 * 1024 * 1024);
  });

  it('rejects tiles with fewer decomposition levels than the main header', async () => {
    const {header, parts} = createFile();
    const tileParts = [
      tilePart(0, [10], {markers: cod({levels: 0})}),
      ...parts.slice(1),
    ];
    const bytes = new Uint8Array([
      ...header,
      ...tileParts.flat(),
      ...u16(0xffd9),
    ]);
    const reader = new CodestreamReader({read: createMemoryReader(bytes)});
    await reader.open();
    await expect(reader.readTile(0, 2)).rejects.toThrow('decomposition levels');
    await expect(reader.readTile(0, 0)).resolves.toBeInstanceOf(Uint8Array);
    await expect(reader.readTile(1, 2)).resolves.toBeInstanceOf(Uint8Array);
  });

  it('removes the abort listeners of combined reads', async () => {
    const {bytes} = createFile({withTLM: true, lastPacket: 20000});
    const reader = new CodestreamReader({read: createMemoryReader(bytes)});
    await reader.open();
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
    await reader.readTile(4, 0, {signal});
    expect(listeners).toBe(0);
  });

  it('reads only the packets of the lower resolutions', async () => {
    const {bytes, parts} = createFile();
    const reader = new CodestreamReader({read: createMemoryReader(bytes)});
    const {header} = await reader.open();
    const tileParts = await reader.getTileParts(5);
    const headerLength = parseTilePartHeader(
      new Uint8Array(parts[5]),
      0,
      1,
    ).headerLength;
    expect(reader.getRequiredLengths(5, tileParts, 0)).toEqual([
      parts[5].length,
    ]);
    expect(reader.getRequiredLengths(5, tileParts, 1)).toEqual([
      headerLength + 15 + 20,
    ]);
    expect(reader.getRequiredLengths(5, tileParts, 2)).toEqual([
      headerLength + 15,
    ]);

    const codestream = await reader.readTile(5, 2);
    const template = parseMainHeader(codestream, 0);
    expect(template.siz.tilesX * template.siz.tilesY).toBe(1);
    const sot = template.length;
    expect(readUint16(codestream, sot)).toBe(0xff90);
    expect(readUint32(codestream, sot + 6)).toBe(headerLength + 15);
    expect(codestream.length).toBe(header.length + headerLength + 15 + 2);
  });

  it('reads the whole tile-part without packet lengths', async () => {
    const {bytes, parts} = createFile({withPLT: false});
    const reader = new CodestreamReader({read: createMemoryReader(bytes)});
    await reader.open();
    const tileParts = await reader.getTileParts(2);
    expect(reader.getRequiredLengths(2, tileParts, 2)).toEqual([
      parts[2].length,
    ]);
  });

  it('rejects tiles that exceed the byte limit', async () => {
    const {bytes} = createFile();
    const reader = new CodestreamReader({read: createMemoryReader(bytes)});
    await reader.open();
    await expect(reader.readTile(0, 0, {maxBytes: 100})).rejects.toThrow(
      'exceeds the limit',
    );
    await expect(
      reader.readTile(0, 2, {maxBytes: 100}),
    ).resolves.toBeInstanceOf(Uint8Array);
  });

  it('reuses bytes that were read before', async () => {
    const {bytes, parts} = createFile({lastPacket: 20000});
    const requests = [];
    const reader = new CodestreamReader({
      read: createMemoryReader(bytes, requests),
    });
    await reader.open();
    await reader.readTile(0, 2);
    requests.length = 0;
    await reader.readTile(0, 0);
    // Only the remainder of the tile-part, the header window covered the start
    expect(requests.length).toBe(1);
    const [start, end] = requests[0];
    const offset = bytes.length - 2 - parts.flat().length;
    expect(start).toBe(offset + 8192);
    expect(end).toBe(offset + parts[0].length);
  });

  it('limits the number of parallel requests', async () => {
    const {bytes} = createFile({withTLM: true});
    let active = 0;
    let maxActive = 0;
    const read = async (start, end) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return {bytes: bytes.slice(start, end), size: bytes.length};
    };
    const reader = new CodestreamReader({
      read,
      maxConcurrentRequests: 2,
      coalesceRatio: 0,
    });
    await reader.open();
    await Promise.all(
      Array.from({length: 12}, (_, tile) => reader.readTile(tile, 0)),
    );
    expect(maxActive).toBe(2);
  });

  it('aborts queued reads', async () => {
    const {bytes} = createFile({withTLM: true});
    const reader = new CodestreamReader({
      read: createMemoryReader(bytes),
      maxConcurrentRequests: 1,
    });
    await reader.open();
    const controller = new AbortController();
    const promise = reader.readTile(4, 0, {signal: controller.signal});
    controller.abort();
    await expect(promise).rejects.toThrow();
  });

  describe('searching for tile-parts', () => {
    // 20 x 20 tiles, without TLM markers
    function createLargeFile(modify = (parts) => parts) {
      const parts = modify(
        Array.from({length: 400}, (_, tile) =>
          tilePart(tile, [10 + (tile % 50), 20, 300 + ((tile * 37) % 200)]),
        ),
      );
      const header = [
        ...u16(0xff4f),
        ...siz({width: 640, height: 640, tileWidth: 32, tileHeight: 32}),
        ...cod({levels: 2}),
        ...qcd(),
      ];
      const offsets = [];
      let offset = header.length;
      for (const part of parts) {
        offsets.push(offset);
        offset += part.length;
      }
      const bytes = new Uint8Array([
        ...header,
        ...parts.flat(),
        ...u16(0xffd9),
      ]);
      return {bytes, offsets};
    }

    it('finds distant tiles with fewer requests than following the chain', async () => {
      const {bytes, offsets} = createLargeFile();
      const requests = [];
      const reader = new CodestreamReader({
        read: createMemoryReader(bytes, requests),
      });
      await reader.open();
      requests.length = 0;
      const [part] = await reader.getTileParts(350);
      expect(part.tile).toBe(350);
      expect(part.offset).toBe(offsets[350]);
      expect(requests.length).toBeLessThan(60);
    });

    it('finds all tiles in parallel', async () => {
      const {bytes, offsets} = createLargeFile();
      const reader = new CodestreamReader({read: createMemoryReader(bytes)});
      await reader.open();
      const results = await Promise.all(
        offsets.map((_, tile) => reader.getTileParts(tile)),
      );
      results.forEach((parts, tile) => {
        expect(parts.length).toBe(1);
        expect(parts[0].offset).toBe(offsets[tile]);
      });
    });

    it('rejects SOT marker patterns that are not followed by a tile-part', async () => {
      const {bytes, offsets} = createLargeFile((parts) => {
        // A SOT marker pattern (tile 201, 40 bytes) in the data of tile 200
        const fake = [0xff, 0x90, 0, 10, 0, 201, 0, 0, 0, 40];
        parts[200].splice(parts[200].length - 20, fake.length, ...fake);
        return parts;
      });
      const reader = new CodestreamReader({read: createMemoryReader(bytes)});
      await reader.open();
      const [part] = await reader.getTileParts(201);
      expect(part.offset).toBe(offsets[201]);
    });

    it('follows the chain if the tile-parts are not ordered by tile', async () => {
      const {bytes, offsets} = createLargeFile((parts) => {
        [parts[1], parts[2]] = [parts[2], parts[1]];
        return parts;
      });
      const reader = new CodestreamReader({read: createMemoryReader(bytes)});
      await reader.open();
      const [part] = await reader.getTileParts(1);
      expect(part.offset).toBe(offsets[2]);
      const [last] = await reader.getTileParts(399);
      expect(last.offset).toBe(offsets[399]);
    });

    it('reports missing tiles', async () => {
      const {bytes} = createLargeFile((parts) => {
        parts.splice(100, 1);
        return parts;
      });
      const reader = new CodestreamReader({read: createMemoryReader(bytes)});
      await reader.open();
      await expect(reader.getTileParts(100)).rejects.toThrow('not found');
      const [part] = await reader.getTileParts(101);
      expect(part.tile).toBe(101);
    });
  });
});
