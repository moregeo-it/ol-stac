import {decodeWithDefaultDecoder} from '../../../../../../src/ol/source/grib2/decoder.js';
import {getGeoreference} from '../../../../../../src/ol/source/grib2/grid.js';
import {
  Grib2Index,
  clearIndexCache,
  createRangeReader,
  getSidecarIndexUrls,
  getWindow,
  matchesFilter,
  parseEcmwfIndex,
  parseNoaaIndex,
  parseSidecarIndex,
  readMessageHeaders,
} from '../../../../../../src/ol/source/grib2/index.js';
import {toNorthUp} from '../../../../../../src/ol/source/grib2/scan.js';
import {
  extractField,
  getFields,
  parseGridDefinition,
  parseIndicator,
  readInt,
} from '../../../../../../src/ol/source/grib2/sections.js';
import {buildFile, buildMessage, createFetchMock} from './fixtures.js';

const LATLON = {
  template: 0,
  nx: 3,
  ny: 2,
  la1: 10,
  lo1: 20,
  la2: 9,
  lo2: 22,
  dx: 1,
  dy: 1,
};

function memoryReader(bytes, requests = []) {
  return async (offset, length) => {
    requests.push([offset, length]);
    if (offset >= bytes.length) {
      throw Object.assign(new Error('416'), {status: 416});
    }
    return bytes.slice(offset, offset + length);
  };
}

describe('ol/source/grib2', function () {
  describe('sections', function () {
    it('reads sign-magnitude integers', function () {
      expect(readInt(new Uint8Array([0x80, 0, 0, 5]), 0, 4)).to.equal(-5);
      expect(readInt(new Uint8Array([0, 0, 0, 5]), 0, 4)).to.equal(5);
    });

    it('parses the indicator section', function () {
      const message = buildMessage(LATLON, [{values: [1, 2, 3, 4, 5, 6]}], 10);
      expect(parseIndicator(message)).to.eql({
        discipline: 10,
        edition: 2,
        length: message.length,
      });
      expect(() => parseIndicator(new Uint8Array(16))).to.throw(
        /no GRIB message/,
      );
    });

    it('splits multi-field messages and resolves referenced bitmaps', function () {
      const message = buildMessage(LATLON, [
        {values: [1, null, 3, 4, 5, 6], parameter: 1},
        {values: [7, null, 9, 10, 11, 12], parameter: 2, bitmapRef: true},
      ]);
      const fields = getFields(message);
      expect(fields).to.have.length(2);
      expect(fields[1][3]).to.equal(fields[0][3]);
      expect(fields[1][6]).to.equal(fields[0][6]);

      const second = extractField(message, 1);
      expect(parseIndicator(second).length).to.equal(second.length);
      const secondFields = getFields(second);
      expect(secondFields).to.have.length(1);
      const sec4 = secondFields[0][4];
      expect(second[sec4.offset + 10]).to.equal(2);
      const sec6 = secondFields[0][6];
      expect(second[sec6.offset + 5]).to.equal(0);
      expect(
        extractField(buildMessage(LATLON, [{values: [1, 2, 3, 4, 5, 6]}]), 0),
      ).to.be.ok;
    });

    it('parses the grid definition', function () {
      const message = buildMessage(LATLON, [{values: [1, 2, 3, 4, 5, 6]}]);
      const sec3 = getFields(message)[0][3];
      const grid = parseGridDefinition(
        message.subarray(sec3.offset, sec3.offset + sec3.length),
      );
      expect(grid).to.include({
        template: 0,
        nx: 3,
        ny: 2,
        la1: 10,
        lo1: 20,
        dx: 1,
        dy: 1,
        scanMode: 0,
      });
      expect(grid.earth).to.eql({a: 6371229, b: 6371229});
    });
  });

  describe('sidecar index files', function () {
    it('parses NOAA inventories', function () {
      const fields = parseNoaaIndex(
        [
          '1:0:d=2026121600:PRMSL:mean sea level:anl:',
          '2.1:100:d=2026121600:UGRD:10 m above ground:anl:',
          '2.2:100:d=2026121600:VGRD:10 m above ground:anl:',
          '3:250:d=2026121600:var discipline=0 center=7 local_table=1 parmcat=16 parm=201:entire atmosphere:anl:',
        ].join('\n'),
      );
      expect(fields).to.have.length(4);
      expect(fields[0]).to.include({
        index: 0,
        offset: 0,
        length: 100,
        field: 0,
        variable: 'PRMSL',
        level: 'mean sea level',
        forecast: 'anl',
      });
      expect(fields[2]).to.include({
        index: 2,
        offset: 100,
        length: 150,
        field: 1,
      });
      expect(fields[3].length).to.equal(undefined);
      expect(fields[3].variable).to.match(/^var discipline=0/);
    });

    it('parses ECMWF indexes in file order', function () {
      const fields = parseEcmwfIndex(
        [
          '{"param": "swh", "levtype": "sfc", "step": "6", "_offset": 500, "_length": 400}',
          '{"param": "mwd", "levtype": "sfc", "step": "6", "_offset": 0, "_length": 500}',
        ].join('\n'),
      );
      expect(fields.map((f) => f.param)).to.eql(['mwd', 'swh']);
      expect(fields[1]).to.include({
        index: 1,
        offset: 500,
        length: 400,
        variable: 'swh',
        level: 'sfc',
        forecast: '6',
      });
    });

    it('detects the format and rejects other content', function () {
      expect(parseSidecarIndex('{"_offset": 0, "_length": 1}')).to.have.length(
        1,
      );
      expect(parseSidecarIndex('<html></html>')).to.equal(null);
      expect(parseSidecarIndex('')).to.equal(null);
    });

    it('derives the index URLs', function () {
      expect(getSidecarIndexUrls('https://x.org/a/f.grib2?sig=1')).to.eql([
        'https://x.org/a/f.grib2.idx?sig=1',
        'https://x.org/a/f.index?sig=1',
      ]);
      expect(getSidecarIndexUrls('https://x.org/gfs.t00z.f000')).to.eql([
        'https://x.org/gfs.t00z.f000.idx',
      ]);
    });

    it('matches filters', function () {
      const field = {index: 1, variable: 'TMP', step: '6', category: 0};
      expect(matchesFilter(field, {variable: 'TMP', step: 6})).to.equal(true);
      expect(matchesFilter(field, {variable: 'RH'})).to.equal(false);
      expect(matchesFilter(field, {parameter: 0})).to.equal(false);
    });
  });

  describe('reading message headers', function () {
    const messages = [
      buildMessage(LATLON, [{values: [1, 2, 3, 4, 5, 6], parameter: 0}]),
      buildMessage(LATLON, [
        {values: [1, 2, 3, 4, 5, 6], parameter: 1},
        {values: [1, 2, 3, 4, 5, 6], parameter: 2, surfaceValue: 10},
      ]),
      buildMessage(LATLON, [{values: [1, 2, 3, 4, 5, 6], parameter: 3}], 10),
    ];
    const {bytes, offsets} = buildFile(messages);

    // Messages of about 10 kB, larger than the initial window of 4 kB
    const LARGE = Object.assign({}, LATLON, {
      nx: 100,
      ny: 100,
      la2: -89,
      lo2: 119,
    });
    const values = new Array(10000).fill(1);
    const large = buildFile(
      [0, 1, 2, 3].map((parameter) =>
        buildMessage(LARGE, [{values, parameter}]),
      ),
    );

    beforeEach(function () {
      clearIndexCache();
    });

    it('reads the headers without the data', async function () {
      const requests = [];
      const headers = await readMessageHeaders(
        memoryReader(bytes, requests),
        offsets[1],
      );
      expect(headers.length).to.equal(messages[1].length);
      expect(headers.fields).to.have.length(2);
      expect(headers.fields[1]).to.include({
        discipline: 0,
        category: 0,
        parameter: 2,
        surfaceType: 103,
        surfaceValue: 10,
        gridTemplate: 0,
        packingTemplate: 0,
        points: 6,
        referenceTime: '2026-12-16T06:00:00Z',
      });
      for (const [offset, length] of requests) {
        expect(offset + length).to.be.at.most(offsets[1] + messages[1].length);
        // Section 7 is skipped, only its head is read
        expect(length).to.be.below(100);
      }
    });

    it('reads the headers of small messages with one request', async function () {
      const requests = [];
      const index = new Grib2Index('memory');
      const fields = await index.scan(
        memoryReader(bytes, requests),
        (f) => f.parameter === 2,
      );
      expect(fields.map((f) => f.parameter)).to.eql([0, 1, 2]);
      expect(fields[2]).to.include({index: 2, offset: offsets[1], field: 1});

      // Continues where it stopped, from the bytes read before
      const all = await index.scan(memoryReader(bytes, requests));
      expect(all.map((f) => f.discipline)).to.eql([0, 0, 0, 10]);
      expect(requests).to.eql([[0, 4096]]);

      // The message is read from the cache, too
      const message = await index.read(
        memoryReader(bytes, requests),
        offsets[2],
        messages[2].length,
      );
      expect([...message]).to.eql([...messages[2]]);
      expect(requests).to.have.length(1);
    });

    it('hops from message to message and widens the window', async function () {
      const requests = [];
      const index = new Grib2Index('memory');
      const fields = await index.scan(
        memoryReader(large.bytes, requests),
        (f) => f.parameter === 1,
      );
      expect(fields.map((f) => f.parameter)).to.eql([0, 1]);
      expect(requests).to.eql([
        [0, 4096],
        [large.offsets[1], 4096],
      ]);

      // After two small messages, one request covers the remaining messages
      const all = await index.scan(memoryReader(large.bytes, requests));
      expect(all.map((f) => f.parameter)).to.eql([0, 1, 2, 3]);
      expect(requests).to.have.length(3);
      expect(requests[2][0]).to.equal(large.offsets[2]);
      expect(requests[2][1]).to.be.above(2 * 10000);
    });

    it('only widens the window where the last messages needed it', function () {
      const big = {needed: 140000, length: 600000};
      const plain = {needed: 200, length: 600000};
      const small = {needed: 200, length: 20000};
      expect(getWindow([])).to.equal(4096);
      expect(getWindow([big])).to.equal(141024);
      expect(getWindow([big, plain])).to.equal(4096);
      expect(getWindow([plain, big])).to.equal(141024);
      expect(getWindow([small])).to.equal(4096);
      expect(getWindow([small, plain])).to.equal(4096);
      expect(getWindow([small, small])).to.equal(160000);
      expect(getWindow([{needed: 900000, length: 1000000}, big])).to.equal(
        141024,
      );
    });

    it('stops after the maximum number of messages', async function () {
      const index = new Grib2Index('memory', {maxScanMessages: 1});
      let error;
      try {
        await index.scan(memoryReader(bytes), (f) => f.parameter === 3);
      } catch (e) {
        error = e;
      }
      expect(error?.message).to.match(/first 1 messages/);
    });
  });

  describe('reading message headers at the sidecar offsets', function () {
    // Twelve messages, the fields at positions 2 and 4 match
    const messages = new Array(12)
      .fill(0)
      .map((_, i) =>
        buildMessage(LATLON, [
          {values: [1, 2, 3, 4, 5, 6], parameter: i === 2 || i === 4 ? 99 : i},
        ]),
      );
    const {bytes, offsets} = buildFile(messages);
    const sidecar = parseNoaaIndex(
      offsets
        .map((offset, i) => `${i + 1}:${offset}:d=2026121606:V${i}:sfc:anl:`)
        .join('\n'),
    );
    const match = (f) => f.parameter === 99;

    // Answers later messages faster, so that later matches are read first
    function slowReader(requests, stats = {inflight: 0, max: 0}) {
      return async (offset, length) => {
        const position = offsets.indexOf(offset);
        requests.push(position);
        stats.inflight++;
        stats.max = Math.max(stats.max, stats.inflight);
        await new Promise((resolve) =>
          setTimeout(resolve, (offsets.length - position) * 5),
        );
        stats.inflight--;
        return bytes.slice(offset, offset + length);
      };
    }

    beforeEach(function () {
      clearIndexCache();
    });

    it('returns the first match in file order and stops after it', async function () {
      const requests = [];
      const stats = {inflight: 0, max: 0};
      const index = new Grib2Index('memory');
      const field = await index.searchHeaders(
        slowReader(requests, stats),
        sidecar,
        match,
      );
      expect(field).to.include({
        index: 2,
        offset: offsets[2],
        length: messages[2].length,
        field: 0,
        parameter: 99,
        variable: 'V2',
      });
      expect(stats.max).to.equal(6);
      // One request per message, the messages after the match are not read
      expect(requests.sort((a, b) => a - b)).to.eql([0, 1, 2, 3, 4, 5, 6]);
    });

    it('returns the same match as a sequential scan', async function () {
      const index = new Grib2Index('memory');
      const parallel = await index.searchHeaders(
        slowReader([]),
        sidecar,
        match,
      );
      clearIndexCache();
      const scanned = await new Grib2Index('memory').scan(
        memoryReader(bytes),
        match,
      );
      expect(parallel.index).to.equal(scanned.find(match).index);
      expect(
        await index.searchHeaders(slowReader([]), sidecar, () => false),
      ).to.equal(null);
    });

    it('respects the maximum number of messages', async function () {
      const requests = [];
      const index = new Grib2Index('memory', {maxScanMessages: 2});
      let error;
      try {
        await index.searchHeaders(slowReader(requests), sidecar, match);
      } catch (e) {
        error = e;
      }
      expect(error?.message).to.match(/first 2 messages/);
      expect(requests.sort()).to.eql([0, 1]);
    });

    it('throws the first error in file order', async function () {
      const failing = (position) => async (offset, length) => {
        if (offsets.indexOf(offset) === position) {
          throw new Error(`failed at ${position}`);
        }
        return bytes.slice(offset, offset + length);
      };
      let error;
      try {
        await new Grib2Index('memory').searchHeaders(
          failing(1),
          sidecar,
          match,
        );
      } catch (e) {
        error = e;
      }
      expect(error?.message).to.equal('failed at 1');
      clearIndexCache();
      const field = await new Grib2Index('memory').searchHeaders(
        failing(3),
        sidecar,
        match,
      );
      expect(field.index).to.equal(2);
    });

    it('stops reading once aborted', async function () {
      const requests = [];
      const controller = new AbortController();
      const reader = slowReader(requests);
      const read = async (offset, length) => {
        const result = await reader(offset, length);
        controller.abort();
        return result;
      };
      let error;
      try {
        await new Grib2Index('memory').searchHeaders(
          read,
          sidecar,
          () => false,
          controller.signal,
        );
      } catch (e) {
        error = e;
      }
      expect(error?.name).to.equal('AbortError');
      expect(requests).to.have.length(6);
    });
  });

  describe('range requests', function () {
    let originalFetch;
    beforeEach(function () {
      originalFetch = window.fetch;
    });
    afterEach(function () {
      window.fetch = originalFetch;
    });

    it('reads byte ranges with the given headers', async function () {
      const mock = createFetchMock({
        'https://x.org/f.grib2': new Uint8Array([1, 2, 3, 4, 5]),
      });
      window.fetch = /** @type {*} */ (mock.fetch);
      const read = createRangeReader('https://x.org/f.grib2', {
        headers: {Authorization: 'Bearer x'},
      });
      expect([...(await read(1, 2))]).to.eql([2, 3]);
      expect(mock.requests[0].range).to.equal('bytes=1-2');
      expect(mock.requests[0].headers.Authorization).to.equal('Bearer x');
      expect(mock.requests[0].cache).to.equal('no-store');
    });

    it("doesn't download large files if the range is ignored", async function () {
      const mock = createFetchMock(
        {'https://x.org/f.grib2': new Uint8Array(1000)},
        {ignoreRange: true},
      );
      window.fetch = /** @type {*} */ (mock.fetch);
      const read = createRangeReader('https://x.org/f.grib2', {maxBytes: 100});
      let error;
      try {
        await read(0, 16);
      } catch (e) {
        error = e;
      }
      expect(error?.message).to.match(/doesn't support range requests/);
    });

    it('reads up to the end of the file within the limit', async function () {
      const mock = createFetchMock({
        'https://x.org/f.grib2': new Uint8Array([1, 2, 3, 4, 5]),
      });
      window.fetch = /** @type {*} */ (mock.fetch);
      const read = createRangeReader('https://x.org/f.grib2', {maxBytes: 3});
      expect([...(await read(2))]).to.eql([3, 4, 5]);
      expect(mock.requests[0].range).to.equal('bytes=2-');
      let error;
      try {
        await read(1);
      } catch (e) {
        error = e;
      }
      expect(error?.message).to.match(/more than 3 bytes/);
    });

    it('refuses requests above the limit', async function () {
      const read = createRangeReader('https://x.org/f.grib2', {maxBytes: 10});
      let error;
      try {
        await read(0, 11);
      } catch (e) {
        error = e;
      }
      expect(error?.message).to.match(/refusing/);
    });
  });

  describe('georeferencing', function () {
    it('shifts global 0..360 grids to -180..180', function () {
      const georeference = getGeoreference({
        template: 0,
        points: 1440 * 721,
        nx: 1440,
        ny: 721,
        scanMode: 0,
        earth: {a: 6371229, b: 6371229},
        la1: 90,
        lo1: 0,
        la2: -90,
        lo2: 359.75,
        dx: 0.25,
        dy: 0.25,
      });
      expect(georeference.projection).to.equal('EPSG:4326');
      expect(georeference.shift).to.equal(720);
      expect(georeference.extent).to.eql([-180.125, -90.125, 179.875, 90.125]);
    });

    it('places regional grids east of 180° at negative longitudes', function () {
      const georeference = getGeoreference({
        template: 0,
        points: 4 * 3,
        nx: 4,
        ny: 3,
        scanMode: 0x40,
        earth: {a: 6371229, b: 6371229},
        la1: 20,
        lo1: 230,
        la2: 22,
        lo2: 233,
        dx: 1,
        dy: 1,
      });
      expect(georeference.shift).to.equal(0);
      expect(georeference.extent).to.eql([-130.5, 19.5, -126.5, 22.5]);
    });

    it('derives missing increments from the corner points', function () {
      const georeference = getGeoreference({
        template: 0,
        points: 3 * 2,
        nx: 3,
        ny: 2,
        scanMode: 0x80,
        earth: {a: 6371229, b: 6371229},
        la1: 10,
        lo1: 22,
        la2: 9,
        lo2: 20,
        dx: NaN,
        dy: NaN,
      });
      expect(georeference.extent).to.eql([19.5, 8.5, 22.5, 10.5]);
    });

    it('georeferences Lambert conformal grids (HRRR)', function () {
      const georeference = getGeoreference({
        template: 30,
        points: 1799 * 1059,
        nx: 1799,
        ny: 1059,
        scanMode: 0x40,
        earth: {a: 6371229, b: 6371229},
        la1: 21.138123,
        lo1: 237.280472,
        lad: 38.5,
        lov: 262.5,
        dx: 3000,
        dy: 3000,
        latin1: 38.5,
        latin2: 38.5,
      });
      expect(georeference.projection).to.contain('+proj=lcc');
      // Edges of the outer grid cells
      const expected = [-2699020.14, -1588806.15, 2697979.86, 1588193.85];
      georeference.extent.forEach((value, i) =>
        expect(value).to.be.closeTo(expected[i], 1),
      );
    });

    it('rejects unsupported grids', function () {
      expect(() =>
        getGeoreference({
          template: 90,
          points: 4,
          nx: 2,
          ny: 2,
          scanMode: 0,
          earth: {a: 1, b: 1},
          la1: 0,
          lo1: 0,
        }),
      ).to.throw(/3.90 is not supported/);
    });

    it('rejects grids that repeat the first column at 360°', function () {
      expect(() =>
        getGeoreference({
          template: 0,
          points: 361 * 181,
          nx: 361,
          ny: 181,
          scanMode: 0,
          earth: {a: 6371229, b: 6371229},
          la1: 90,
          lo1: 0,
          la2: -90,
          lo2: 360,
          dx: 1,
          dy: 1,
        }),
      ).to.throw(/more than 360°/);
    });
  });

  describe('default decoder', function () {
    it("doesn't decode once aborted", async function () {
      const controller = new AbortController();
      controller.abort();
      const message = buildMessage(Object.assign({scanMode: 0}, LATLON), [
        {values: [1, 2, 3, 4, 5, 6], parameter: 0},
      ]);
      let error = null;
      try {
        await decodeWithDefaultDecoder(
          message,
          {nx: 3, ny: 2, scanMode: 0, shift: 0},
          {signal: controller.signal},
        );
      } catch (e) {
        error = e;
      }
      expect(error?.name).to.equal('AbortError');
    });

    it('sets up the worker once for concurrent first decodes', async function () {
      // A new instance of the module, without a worker
      const {decodeWithDefaultDecoder: decode} =
        await import('../../../../../../src/ol/source/grib2/decoder.js?concurrent');
      const spy = vi.spyOn(Worker.prototype, 'addEventListener');
      try {
        const controller = new AbortController();
        controller.abort();
        const message = buildMessage(Object.assign({scanMode: 0}, LATLON), [
          {values: [1, 2, 3, 4, 5, 6], parameter: 0},
        ]);
        const layout = {nx: 3, ny: 2, scanMode: 0, shift: 0};
        await Promise.allSettled([
          decode(message, layout, {signal: controller.signal}),
          decode(message, layout, {signal: controller.signal}),
        ]);
        expect(spy.mock.calls.filter((c) => c[0] === 'error')).to.have.length(
          1,
        );
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('scanning modes', function () {
    // The grid in north-up order, rows from west to east:
    // 1 2 3
    // 4 5 6
    const northUp = [1, 2, 3, 4, 5, 6];
    const cases = {
      0x00: [1, 2, 3, 4, 5, 6],
      0x80: [3, 2, 1, 6, 5, 4],
      0x40: [4, 5, 6, 1, 2, 3],
      0xc0: [6, 5, 4, 3, 2, 1],
      0x20: [1, 4, 2, 5, 3, 6],
      0x60: [4, 1, 5, 2, 6, 3],
      0x10: [1, 2, 3, 6, 5, 4],
      0x50: [4, 5, 6, 3, 2, 1],
    };
    for (const [mode, values] of Object.entries(cases)) {
      it(`reorders scanning mode 0x${Number(mode).toString(16)}`, function () {
        const {data} = toNorthUp(values, {
          nx: 3,
          ny: 2,
          scanMode: Number(mode),
          shift: 0,
        });
        expect([...data]).to.eql(northUp);
      });
    }

    it('shifts columns and determines the value range', function () {
      const result = toNorthUp([1, 2, 3, 4, NaN, 6], {
        nx: 3,
        ny: 2,
        scanMode: 0,
        shift: 1,
      });
      expect([...result.data].slice(0, 3)).to.eql([2, 3, 1]);
      expect(Number.isNaN(result.data[3])).to.be.true;
      expect(result).to.include({min: 1, max: 6, missing: true});
    });
  });
});
