// Builds small synthetic GRIB2 messages (simple packing, 8 bits per value)
// so that the tests don't depend on downloaded data.

function u(value, size) {
  const bytes = [];
  for (let i = size - 1; i >= 0; i--) {
    bytes[i] = value % 256;
    value = Math.floor(value / 256);
  }
  return bytes;
}

// Sign-magnitude, as used by GRIB2
function s(value, size) {
  const bytes = u(Math.abs(value), size);
  if (value < 0) {
    bytes[0] |= 0x80;
  }
  return bytes;
}

function section(number, content) {
  return [...u(content.length + 5, 4), number, ...content];
}

const micro = (deg) => s(Math.round(deg * 1e6), 4);
const milli = (m) => u(Math.round(m * 1e3), 4);
const EARTH = [6, ...new Array(15).fill(0)];

/**
 * @param {Object} grid Grid parameters.
 * @return {Array<number>} Section 3.
 */
function gridSection(grid) {
  const points = grid.nx * grid.ny;
  const head = [0, ...u(points, 4), 0, 0, ...u(grid.template, 2)];
  if (grid.template === 30) {
    return section(3, [
      ...head,
      ...EARTH,
      ...u(grid.nx, 4),
      ...u(grid.ny, 4),
      ...micro(grid.la1),
      ...micro(grid.lo1),
      0x08,
      ...micro(grid.lad),
      ...micro(grid.lov),
      ...milli(grid.dx),
      ...milli(grid.dy),
      0,
      grid.scanMode || 0,
      ...micro(grid.latin1),
      ...micro(grid.latin2),
      ...micro(-90),
      ...micro(0),
    ]);
  }
  return section(3, [
    ...head,
    ...EARTH,
    ...u(grid.nx, 4),
    ...u(grid.ny, 4),
    ...u(0, 4),
    255,
    255,
    255,
    255,
    ...micro(grid.la1),
    ...micro(grid.lo1),
    0x30,
    ...micro(grid.la2),
    ...micro(grid.lo2),
    ...micro(grid.dx),
    ...micro(grid.dy),
    grid.scanMode || 0,
  ]);
}

/**
 * @param {Object} product Product parameters.
 * @return {Array<number>} Section 4.
 */
function productSection(product) {
  return section(4, [
    ...u(0, 2),
    ...u(0, 2),
    product.category ?? 0,
    product.parameter ?? 0,
    2,
    0,
    96,
    ...u(0, 2),
    0,
    1,
    ...s(product.forecastTime ?? 0, 4),
    product.surfaceType ?? 103,
    0,
    ...s(product.surfaceValue ?? 2, 4),
    255,
    255,
    255,
    255,
    255,
    255,
  ]);
}

/**
 * Builds the sections 4-7 of a field.
 * @param {Object} field The field: `values` (0-255, `null` for missing) and product parameters.
 * @return {Array<number>} The sections.
 */
function fieldSections(field) {
  const values = field.values;
  const present = values.filter((v) => v !== null);
  const hasBitmap = present.length < values.length;
  const sec5 = section(5, [
    ...u(present.length, 4),
    ...u(0, 2),
    0,
    0,
    0,
    0, // reference value 0 (float32)
    0,
    0, // binary scale factor
    0,
    0, // decimal scale factor
    8,
    0,
  ]);
  let sec6;
  if (field.bitmapRef) {
    sec6 = section(6, [254]);
  } else if (hasBitmap) {
    const bits = new Array(Math.ceil(values.length / 8)).fill(0);
    values.forEach((v, i) => {
      if (v !== null) {
        bits[i >> 3] |= 0x80 >> (i % 8);
      }
    });
    sec6 = section(6, [0, ...bits]);
  } else {
    sec6 = section(6, [255]);
  }
  return [...productSection(field), ...sec5, ...sec6, ...section(7, present)];
}

/**
 * Builds a GRIB2 message.
 * @param {Object} grid The grid (template 0 or 30).
 * @param {Array<Object>} fields The fields of the message.
 * @param {number} [discipline] The discipline.
 * @return {Uint8Array} The message.
 */
export function buildMessage(grid, fields, discipline = 0) {
  const body = [
    ...section(1, [
      ...u(7, 2),
      ...u(0, 2),
      2,
      1,
      1,
      ...u(2026, 2),
      12,
      16,
      6,
      0,
      0,
      0,
      1,
    ]),
    ...gridSection(grid),
  ];
  for (const field of fields) {
    body.push(...fieldSections(field));
  }
  const length = 16 + body.length + 4;
  return new Uint8Array([
    0x47,
    0x52,
    0x49,
    0x42,
    0,
    0,
    discipline,
    2,
    ...u(length, 8),
    ...body,
    0x37,
    0x37,
    0x37,
    0x37,
  ]);
}

/**
 * Concatenates messages to a file.
 * @param {Array<Uint8Array>} messages The messages.
 * @return {{bytes: Uint8Array, offsets: Array<number>}} The file and the message offsets.
 */
export function buildFile(messages) {
  const offsets = [];
  let length = 0;
  for (const message of messages) {
    offsets.push(length);
    length += message.length;
  }
  const bytes = new Uint8Array(length);
  messages.forEach((message, i) => bytes.set(message, offsets[i]));
  return {bytes, offsets};
}

/**
 * Creates a fetch mock that serves files with range requests.
 * @param {Object<string, Uint8Array|string>} files The files by URL.
 * @param {Object} [options] Options.
 * @param {boolean} [options.ignoreRange] Responds with the whole file.
 * @param {function(string, Object): Promise<Response>} [options.passThrough] Handles requests to other origins.
 * @return {{fetch: function(string, Object): Promise<Response>, requests: Array<{url: string, range: (string|undefined)}>}} The mock.
 */
export function createFetchMock(files, options = {}) {
  const requests = [];
  const fetch = async (url, init = {}) => {
    const range = init.headers?.Range;
    requests.push({
      url: String(url),
      range,
      headers: init.headers,
      cache: init.cache,
    });
    const delay = options.delays?.[String(url)];
    if (delay) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    const file = files[String(url)];
    const origins = Object.keys(files).map((key) => new URL(key).origin);
    if (
      file === undefined &&
      options.passThrough &&
      !origins.includes(new URL(String(url), location.href).origin)
    ) {
      // E.g. the WebAssembly module of the decoder
      requests.pop();
      return options.passThrough(url, init);
    }
    if (file === undefined) {
      return new Response('Not found', {status: 404});
    }
    if (typeof file === 'string') {
      return new Response(file, {status: 200});
    }
    if (!range || options.ignoreRange) {
      return new Response(file, {
        status: 200,
        headers: {'Content-Length': String(file.length)},
      });
    }
    const [start, last] = range.replace('bytes=', '').split('-');
    const end = last === '' ? file.length - 1 : Number(last);
    if (Number(start) >= file.length) {
      return new Response('', {status: 416});
    }
    return new Response(
      file.slice(Number(start), Math.min(end + 1, file.length)),
      {
        status: 206,
      },
    );
  };
  return {fetch, requests};
}
