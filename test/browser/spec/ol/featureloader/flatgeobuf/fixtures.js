import * as flatbuffers from 'flatbuffers';
import {SIZE_PREFIX_LEN, magicbytes} from 'flatgeobuf/lib/mjs/constants.js';
import {Column} from 'flatgeobuf/lib/mjs/flat-geobuf/column.js';
import {Crs} from 'flatgeobuf/lib/mjs/flat-geobuf/crs.js';
import {Header} from 'flatgeobuf/lib/mjs/flat-geobuf/header.js';
import {fromByteBuffer} from 'flatgeobuf/lib/mjs/header-meta.js';
import {serialize} from 'flatgeobuf/lib/mjs/ol.js';
import {
  NODE_ITEM_BYTE_LEN,
  generateLevelBounds,
} from 'flatgeobuf/lib/mjs/packedrtree.js';
import Feature from 'ol/Feature.js';
import Point from 'ol/geom/Point.js';

/**
 * Builds a header with a spatial index and an envelope, which the header
 * builder of flatgeobuf doesn't write.
 * @param {import("flatgeobuf/lib/mjs/header-meta.js").HeaderMeta} meta The header of the serializer.
 * @param {Array<number>} envelope The envelope.
 * @param {number} indexNodeSize The node size.
 * @param {number} featuresCount The number of features, 0 if unknown.
 * @param {string} [wkt] The WKT of the coordinate reference system, EPSG:4326 if not given.
 * @return {Uint8Array} The size-prefixed header.
 */
function buildHeader(meta, envelope, indexNodeSize, featuresCount, wkt) {
  const builder = new flatbuffers.Builder();
  const columns = meta.columns.map((column) => {
    const name = builder.createString(column.name);
    Column.startColumn(builder);
    Column.addName(builder, name);
    Column.addType(builder, column.type);
    return Column.endColumn(builder);
  });
  const columnsOffset = Header.createColumnsVector(builder, columns);
  const envelopeOffset = Header.createEnvelopeVector(builder, envelope);
  const wktOffset = wkt ? builder.createString(wkt) : 0;
  Crs.startCrs(builder);
  if (wkt) {
    Crs.addWkt(builder, wktOffset);
  } else {
    Crs.addCode(builder, 4326);
  }
  const crs = Crs.endCrs(builder);
  Header.startHeader(builder);
  Header.addCrs(builder, crs);
  Header.addEnvelope(builder, envelopeOffset);
  Header.addFeaturesCount(builder, BigInt(featuresCount));
  Header.addGeometryType(builder, meta.geometryType);
  Header.addIndexNodeSize(builder, indexNodeSize);
  Header.addColumns(builder, columnsOffset);
  builder.finishSizePrefixed(Header.endHeader(builder));
  return builder.asUint8Array();
}

/**
 * Builds a FlatGeobuf file with points, with a packed R-tree if `indexNodeSize` > 0.
 * The JS serializer of flatgeobuf doesn't write spatial indexes, so the header is
 * rebuilt and the tree is added here. The points should be ordered spatially.
 * @param {Array<[number, number]>} points The points in EPSG:4326.
 * @param {number} indexNodeSize The node size, 0 for no index.
 * @param {boolean} [withCount] Whether the header has the number of features, true by default.
 * @param {string} [wkt] The WKT of the coordinate reference system, EPSG:4326 if not given.
 * @return {Uint8Array} The file.
 */
export function buildFlatGeobuf(
  points,
  indexNodeSize,
  withCount = true,
  wkt = undefined,
) {
  const features = points.map(
    ([x, y], i) => new Feature({geometry: new Point([x, y]), name: `p${i}`}),
  );
  const plain = serialize(features);
  const view = new DataView(plain.buffer, plain.byteOffset);
  const headerLength = view.getUint32(magicbytes.length, true);
  const headerStart = magicbytes.length + SIZE_PREFIX_LEN;
  const meta = fromByteBuffer(
    new flatbuffers.ByteBuffer(
      plain.slice(magicbytes.length, headerStart + headerLength),
    ),
  );
  const featureBytes = plain.subarray(headerStart + headerLength);

  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const envelope = [
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs),
    Math.max(...ys),
  ];
  const header = buildHeader(
    meta,
    envelope,
    indexNodeSize,
    withCount ? meta.featuresCount : 0,
    wkt,
  );

  let tree = new Uint8Array(0);
  if (indexNodeSize > 0) {
    const levels = generateLevelBounds(points.length, indexNodeSize);
    const count = levels[0][1];
    /** @type {Array<Array<number>>} */
    const nodes = new Array(count);
    // Leaves: the features in file order with their byte offsets
    let offset = 0;
    for (let i = 0; i < points.length; i++) {
      const [x, y] = points[i];
      nodes[levels[0][0] + i] = [x, y, x, y, offset];
      offset +=
        new DataView(
          featureBytes.buffer,
          featureBytes.byteOffset + offset,
        ).getUint32(0, true) + SIZE_PREFIX_LEN;
    }
    for (let level = 1; level < levels.length; level++) {
      const [childStart, childEnd] = levels[level - 1];
      const [start, end] = levels[level];
      for (let node = start; node < end; node++) {
        const first = childStart + (node - start) * indexNodeSize;
        const last = Math.min(first + indexNodeSize, childEnd);
        const box = [Infinity, Infinity, -Infinity, -Infinity, first];
        for (let child = first; child < last; child++) {
          const c = nodes[child];
          box[0] = Math.min(box[0], c[0]);
          box[1] = Math.min(box[1], c[1]);
          box[2] = Math.max(box[2], c[2]);
          box[3] = Math.max(box[3], c[3]);
        }
        nodes[node] = box;
      }
    }
    tree = new Uint8Array(count * NODE_ITEM_BYTE_LEN);
    const treeView = new DataView(tree.buffer);
    nodes.forEach((n, i) => {
      const o = i * NODE_ITEM_BYTE_LEN;
      treeView.setFloat64(o, n[0], true);
      treeView.setFloat64(o + 8, n[1], true);
      treeView.setFloat64(o + 16, n[2], true);
      treeView.setFloat64(o + 24, n[3], true);
      treeView.setBigUint64(o + 32, BigInt(n[4]), true);
    });
  }

  const file = new Uint8Array(
    magicbytes.length + header.length + tree.length + featureBytes.length,
  );
  file.set(magicbytes);
  file.set(header, magicbytes.length);
  file.set(tree, magicbytes.length + header.length);
  file.set(featureBytes, magicbytes.length + header.length + tree.length);
  return file;
}

/**
 * Creates points on a grid, ordered row by row.
 * @param {number} columns The number of columns.
 * @param {number} rows The number of rows.
 * @return {Array<[number, number]>} The points.
 */
export function createGrid(columns, rows) {
  /** @type {Array<[number, number]>} */
  const points = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      points.push([column, row]);
    }
  }
  return points;
}

/**
 * Serves files with HTTP range requests through a fetch mock.
 * @param {Object<string, Uint8Array>} files The files.
 * @param {{hideSize?: boolean}} [options] `hideSize` omits the `Content-Range` header,
 * like servers that don't expose it to the browser.
 * @return {{fetch: function(*, *):Promise<Response>, requests: Array<{url: string, range: string}>}} The mock.
 */
export function createRangeFetch(files, options = {}) {
  const requests = [];
  const fetch = async (input, init = {}) => {
    const url = String(input);
    const range = init.headers?.Range || init.headers?.range;
    requests.push({url, range});
    const file = files[url];
    if (!file) {
      return new Response('Not found', {status: 404});
    }
    const [start, end] = range.replace('bytes=', '').split('-').map(Number);
    if (start >= file.length) {
      return new Response('', {status: 416});
    }
    const last = Math.min(end, file.length - 1);
    return new Response(file.slice(start, last + 1), {
      status: 206,
      headers: options.hideSize
        ? {}
        : {'Content-Range': `bytes ${start}-${last}/${file.length}`},
    });
  };
  return {fetch, requests};
}
