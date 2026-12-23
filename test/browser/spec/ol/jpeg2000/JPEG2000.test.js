import JPEG2000 from '../../../../../src/ol/source/JPEG2000.js';
import {
  TILED_CODESTREAM,
  fromBase64,
  gml,
  gmlBox,
  jp2,
  pixel,
} from './fixtures.js';

function createLoader(bytes, requests = []) {
  return async (url, headers) => {
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(headers.Range).map(Number);
    requests.push(headers);
    const body = bytes.slice(start, Math.min(end + 1, bytes.length));
    return new Response(body, {
      status: 206,
      headers: {
        'Content-Range': `bytes ${start}-${start + body.length - 1}/${bytes.length}`,
      },
    });
  };
}

function whenReady(source) {
  return new Promise((resolve, reject) => {
    const check = () => {
      const state = source.getState();
      if (state === 'ready') {
        resolve();
      } else if (state === 'error') {
        reject(source.getError());
      }
    };
    source.on('change', check);
    check();
  });
}

function loadTile(source, z, x, y) {
  return source.loadTile_(z, x, y, {signal: new AbortController().signal});
}

describe('ol/source/JPEG2000', () => {
  const codestream = fromBase64(TILED_CODESTREAM);
  let source;

  afterEach(() => {
    source?.dispose();
    source = null;
  });

  it('configures the tile grid from the georeferencing of the file', async () => {
    const xml = gml(
      'urn:ogc:def:crs:EPSG::3857',
      [400005, 5399995],
      [
        [10, 0],
        [0, -10],
      ],
    );
    const file = jp2(codestream, [gmlBox(xml)]);
    const requests = [];
    source = new JPEG2000({
      sources: [{url: 'memory.jp2', loader: createLoader(file, requests)}],
      sourceOptions: {headers: {Authorization: 'secret'}},
    });
    await whenReady(source);
    expect(source.getProjection().getCode()).toBe('EPSG:3857');
    const tileGrid = source.getTileGrid();
    expect(tileGrid.getExtent()).toEqual([400000, 5399520, 400640, 5400000]);
    expect(tileGrid.getResolutions()).toEqual([40, 20, 10]);
    expect(tileGrid.getTileSize(0)).toEqual([8, 8]);
    expect(tileGrid.getTileSize(2)).toEqual([32, 32]);
    // The last tile row is only partially covered by the image
    expect(source.hasAlpha).toBe(true);
    expect(source.bandCount).toBe(2);
    expect(source.nodataBandIndex).toBe(2);
    // Without PLT markers, the whole tiles are read at any resolution
    expect(source.getDisplayPixels()).toBe(64 * 48);
    expect(requests.length).toBeGreaterThan(0);
    for (const headers of requests) {
      expect(headers.Authorization).toBe('secret');
    }
  });

  it('reads GML with the latitude first', async () => {
    const xml = gml(
      'urn:ogc:def:crs:EPSG::4326',
      [50, 10],
      [
        [0, 0.1],
        [-0.1, 0],
      ],
    );
    source = new JPEG2000({
      sources: [
        {
          url: 'memory.jp2',
          loader: createLoader(jp2(codestream, [gmlBox(xml)])),
        },
      ],
    });
    await whenReady(source);
    expect(source.getProjection().getCode()).toBe('EPSG:4326');
    const extent = source.getTileGrid().getExtent();
    [9.95, 50.05 - 4.8, 9.95 + 6.4, 50.05].forEach((value, i) =>
      expect(extent[i]).toBeCloseTo(value, 6),
    );
  });

  it('uses the projection of the file with a given extent', async () => {
    const xml = gml(
      'urn:ogc:def:crs:EPSG::3857',
      [400005, 5399995],
      [
        [10, 0],
        [0, -10],
      ],
    );
    source = new JPEG2000({
      sources: [
        {
          url: 'memory.jp2',
          loader: createLoader(jp2(codestream, [gmlBox(xml)])),
        },
      ],
      extent: [0, 0, 640, 480],
    });
    await whenReady(source);
    expect(source.getProjection().getCode()).toBe('EPSG:3857');
    expect(source.getTileGrid().getExtent()).toEqual([0, 0, 640, 480]);
  });

  it('decodes the tiles at full resolution', async () => {
    source = new JPEG2000({
      sources: [{url: 'memory.j2k', loader: createLoader(codestream)}],
      extent: [0, 0, 64, 48],
      projection: 'EPSG:3857',
      normalize: false,
    });
    await whenReady(source);
    const data = await loadTile(source, 2, 1, 1);
    expect(data).toBeInstanceOf(Float32Array);
    expect(data.length).toBe(32 * 32 * 2);
    // Tile 3 covers the pixels 32-63 and 32-47
    expect(data[0]).toBe(pixel(32, 32));
    expect(data[1]).toBe(255);
    expect(data[(15 * 32 + 31) * 2]).toBe(pixel(63, 47));
    // Below the image
    expect(data[16 * 32 * 2]).toBe(0);
    expect(data[16 * 32 * 2 + 1]).toBe(0);
  });

  it('decodes reduced resolutions', async () => {
    source = new JPEG2000({
      sources: [{url: 'memory.j2k', loader: createLoader(codestream)}],
      extent: [0, 0, 64, 48],
      normalize: false,
    });
    await whenReady(source);
    const data = await loadTile(source, 1, 1, 0);
    expect(data.length).toBe(16 * 16 * 2);
    // Every second pixel of tile 1, which starts at x = 32
    expect(data[0]).toBeCloseTo(pixel(32, 0), -0.5);
    expect(data[2]).toBeCloseTo(pixel(34, 0), -0.5);
    expect(data[16 * 2 * 4]).toBeCloseTo(pixel(32, 8), -0.5);
  });

  it('normalizes the values and applies nodata', async () => {
    source = new JPEG2000({
      sources: [
        {
          url: 'memory.j2k',
          loader: createLoader(codestream),
          min: 0,
          max: 100,
          nodata: pixel(0, 0),
        },
      ],
      extent: [0, 0, 64, 48],
    });
    await whenReady(source);
    const data = await loadTile(source, 2, 0, 0);
    expect(data).toBeInstanceOf(Uint8Array);
    // nodata
    expect(data[0]).toBe(0);
    expect(data[1]).toBe(0);
    // 3 * 255 / 100, truncated like the GeoTIFF source
    expect(data[2]).toBe(7);
    expect(data[3]).toBe(255);
    // 93 + 2 * 31 = 155, clamped
    expect(data[(31 * 32 + 31) * 2]).toBe(255);
  });

  it('combines the bands of multiple files', async () => {
    source = new JPEG2000({
      sources: [
        {url: 'a.j2k', loader: createLoader(codestream)},
        {url: 'b.j2k', loader: createLoader(codestream), min: 0, max: 510},
      ],
      extent: [0, 0, 64, 48],
    });
    await whenReady(source);
    expect(source.bandCount).toBe(3);
    const data = await loadTile(source, 2, 0, 0);
    expect(data[3]).toBe(pixel(1, 0));
    expect(data[4]).toBe(Math.trunc(pixel(1, 0) / 2));
    expect(data[5]).toBe(255);
  });

  it('limits the resolution levels to decode', async () => {
    source = new JPEG2000({
      sources: [{url: 'memory.j2k', loader: createLoader(codestream)}],
      extent: [0, 0, 64, 48],
      maxDecodePixels: 16 * 16,
    });
    await whenReady(source);
    expect(source.getTileGrid().getResolutions()).toEqual([4, 2]);

    source.dispose();
    source = new JPEG2000({
      sources: [{url: 'memory.j2k', loader: createLoader(codestream)}],
      extent: [0, 0, 64, 48],
      maxDecodePixels: 10,
    });
    await expect(whenReady(source)).rejects.toThrow('too large');
  });

  it('does not download whole files', async () => {
    let cancelled = false;
    source = new JPEG2000({
      sources: [
        {
          url: 'memory.j2k',
          loader: async () => {
            const body = new ReadableStream({
              pull(controller) {
                controller.enqueue(new Uint8Array(1024));
              },
              cancel() {
                cancelled = true;
              },
            });
            return new Response(body, {
              status: 200,
              headers: {'Content-Length': String(100 * 1024 * 1024)},
            });
          },
        },
      ],
    });
    await expect(whenReady(source)).rejects.toThrow(
      "doesn't support range requests",
    );
    expect(cancelled).toBe(true);
  });

  it('rejects servers without range requests for small files too', async () => {
    source = new JPEG2000({
      sources: [
        {
          url: 'memory.j2k',
          loader: async () =>
            new Response(codestream.slice(), {
              status: 200,
              headers: {'Content-Length': String(codestream.length)},
            }),
        },
      ],
    });
    await expect(whenReady(source)).rejects.toThrow(
      "doesn't support range requests",
    );
  });

  it('rejects the view if the source fails', async () => {
    source = new JPEG2000({
      sources: [
        {
          url: 'memory.j2k',
          loader: async () => new Response('', {status: 404}),
        },
      ],
    });
    await expect(source.getView()).rejects.toThrow();
    expect(source.getState()).toBe('error');
  });

  it('shares and aborts the decoding of file tiles', async () => {
    source = new JPEG2000({
      sources: [{url: 'memory.j2k', loader: createLoader(codestream)}],
      extent: [0, 0, 64, 48],
      maxDecodePixels: 16 * 16,
    });
    await whenReady(source);
    const first = new AbortController();
    const second = new AbortController();
    const a = source.loadTile_(1, 0, 0, {signal: first.signal});
    const b = source.loadTile_(1, 0, 0, {signal: second.signal});
    expect(source.pending_.size).toBe(1);
    first.abort();
    await expect(a).rejects.toThrow();
    expect(source.pending_.size).toBe(1);
    await expect(b).resolves.toBeInstanceOf(Uint8Array);
    expect(source.decodedCache_.size).toBe(1);
  });
});
