// Helpers to build small synthetic JPEG 2000 codestreams and JP2 files for the tests.

export function u16(value) {
  return [(value >> 8) & 0xff, value & 0xff];
}

export function u32(value) {
  return [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ];
}

export function segment(marker, body) {
  return [...u16(marker), ...u16(body.length + 2), ...body];
}

export function siz({
  width,
  height,
  tileWidth,
  tileHeight,
  components = [{precision: 8, signed: false}],
}) {
  return segment(0xff51, [
    ...u16(0),
    ...u32(width),
    ...u32(height),
    ...u32(0),
    ...u32(0),
    ...u32(tileWidth),
    ...u32(tileHeight),
    ...u32(0),
    ...u32(0),
    ...u16(components.length),
    ...components.flatMap((c) => [
      (c.precision - 1) | (c.signed ? 0x80 : 0),
      1,
      1,
    ]),
  ]);
}

export function cod({progression = 0, layers = 1, levels = 2, precincts}) {
  return segment(0xff52, [
    precincts ? 1 : 0,
    progression,
    ...u16(layers),
    0,
    levels,
    4,
    4,
    0,
    1,
    ...(precincts || []).map(([ppx, ppy]) => ppx | (ppy << 4)),
  ]);
}

export function qcd() {
  return segment(0xff5c, [0x40, 0x40, 0x48, 0x48, 0x50, 0x48, 0x48, 0x50]);
}

export function tlm(index, entries, {tileSize = 2, lengthSize = 4} = {}) {
  const stlm = (tileSize << 4) | (lengthSize === 4 ? 0x40 : 0);
  const body = [index, stlm];
  for (const {tile, length} of entries) {
    if (tileSize === 1) {
      body.push(tile);
    } else if (tileSize === 2) {
      body.push(...u16(tile));
    }
    body.push(...(lengthSize === 4 ? u32(length) : u16(length)));
  }
  return segment(0xff55, body);
}

export function encodePacketLength(value) {
  const bytes = [value & 0x7f];
  value = Math.floor(value / 128);
  while (value > 0) {
    bytes.unshift((value & 0x7f) | 0x80);
    value = Math.floor(value / 128);
  }
  return bytes;
}

export function plt(index, lengths) {
  return segment(0xff58, [index, ...lengths.flatMap(encodePacketLength)]);
}

// Builds a tile-part with the given packets (filled with dummy bytes).
// @param tile
// @param packetLengths
// @param root0
// @param root0.part
// @param root0.parts
// @param root0.markers Additional marker segments of the tile-part header.
export function tilePart(
  tile,
  packetLengths,
  {part = 0, parts = 1, markers: extra = []} = {},
) {
  const markers = [...extra, ...(packetLengths ? plt(0, packetLengths) : [])];
  const dataLength = (packetLengths || [10]).reduce((a, b) => a + b, 0);
  const headerLength = 12 + markers.length + 2;
  const length = headerLength + dataLength;
  const data = new Array(dataLength)
    .fill(0)
    .map((_, i) => (i * 7 + tile) % 255);
  return [
    ...u16(0xff90),
    ...u16(10),
    ...u16(tile),
    ...u32(length),
    part,
    parts,
    ...markers,
    ...u16(0xff93),
    ...data,
  ];
}

export function box(type, contents) {
  return [
    ...u32(contents.length + 8),
    ...Array.from(type, (c) => c.charCodeAt(0)),
    ...contents,
  ];
}

export function text(value) {
  return Array.from(new TextEncoder().encode(value));
}

// Wraps a codestream into a JP2 file with the given extra boxes before the codestream box.
// @param codestream
// @param boxes
export function jp2(codestream, boxes = []) {
  return new Uint8Array([
    ...u32(12),
    ...text('jP  '),
    ...u32(0x0d0a870a),
    ...box('ftyp', [...text('jp2 '), ...u32(0), ...text('jp2 ')]),
    ...boxes.flat(),
    ...u32(0),
    ...text('jp2c'),
    ...codestream,
  ]);
}

export function gmlBox(xml) {
  return box('asoc', [
    ...box('lbl ', text('gml.data')),
    ...box('asoc', [
      ...box('lbl ', text('gml.root-instance')),
      ...box('xml ', text(xml)),
    ]),
  ]);
}

export function gml(srsName, origin, offsetVectors) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<gml:FeatureCollection xmlns:gml="http://www.opengis.net/gml">
  <gml:featureMember>
    <gml:RectifiedGridCoverage dimension="2" gml:id="RGC0001">
      <gml:rectifiedGridDomain>
        <gml:RectifiedGrid dimension="2">
          <gml:limits><gml:GridEnvelope><gml:low>0 0</gml:low><gml:high>63 47</gml:high></gml:GridEnvelope></gml:limits>
          <gml:axisName>x</gml:axisName>
          <gml:axisName>y</gml:axisName>
          <gml:origin>
            <gml:Point gml:id="P0001" srsName="${srsName}"><gml:pos>${origin.join(' ')}</gml:pos></gml:Point>
          </gml:origin>
          <gml:offsetVector srsName="${srsName}">${offsetVectors[0].join(' ')}</gml:offsetVector>
          <gml:offsetVector srsName="${srsName}">${offsetVectors[1].join(' ')}</gml:offsetVector>
        </gml:RectifiedGrid>
      </gml:rectifiedGridDomain>
    </gml:RectifiedGridCoverage>
  </gml:featureMember>
</gml:FeatureCollection>`;
}

// A 64x48 single-component 8-bit codestream with 32x32 tiles, two decomposition
// levels, RLCP progression and reversible (lossless) compression, encoded with
// OpenJPEG 2.5.4. The pixel values are `(x * 3 + y * 2) & 255`.
export const TILED_CODESTREAM =
  '/0//UQApAAAAAABAAAAAMAAAAAAAAAAAAAAAIAAAACAAAAAAAAAAAAABBwEB/1IADAABAAEAAgQEAAH/XAAKQEBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAABgAAH/k9+BkBIrZwyp/HuJZyqYmEH3z/8I4dgtqSCHDqsqsUUU8nKt5wAVAhXM5d+iSS/tu983QvEPwHwiQHwiADahhT89pjQvwDokA6IAX6fHMZ2sKT//kAAKAAEAAABfAAH/k8+0xDO3vWeXNSd7atT0jNYI0TYGfqbElP4htHom7QPPbD8qdfB1MjxP5qSU3BCf9KE3gZ/AfCJAfCIANqGFPz2mNC/AOiQDogBfp8cxnawpP/+QAAoAAgAAAEkAAf+Tz7RsEh3Vp/AADaNcsoP8hi5XpF7otZ0nFnlSzJ9HwHwhwHwiADactwOEp3/AOiQDooBfp3N/Zq5D/3//kAAKAAMAAAC6AAH/k9+A8C6fAptRhfaa8HXyfSTHer9A2wDEDd5vGoL2lDroE9+YfH2iMfgIADTGhVtK02k2CQd9jTj0XzKVdBUndtEIAPRdWFrcoYeQMktnef0ekfNHY2Qq24oF4s/Aan4D0fgIgFdLpg56sLJnogMNHgidDof/R9a1/EGJCFMfh0Aoy4QT2davCRYRrsU5b6EowJWaW3mDWGkt+4tfV4EeAeCbzf8PCKIg7f4N/3//2Q==';

export function fromBase64(value) {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

export function pixel(x, y) {
  return (x * 3 + y * 2) & 255;
}

// Creates a range reader for the given bytes that records the requested ranges.
// @param bytes
// @param requests
export function createMemoryReader(bytes, requests = []) {
  return async (start, end) => {
    requests.push([start, end]);
    return {bytes: bytes.slice(start, end), size: bytes.length};
  };
}
