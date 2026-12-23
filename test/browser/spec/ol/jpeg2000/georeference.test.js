import {
  GEOJP2_UUID,
  findGeoreferenceBoxes,
  parseGMLJP2,
  parseGeoJP2,
  parseSrsName,
} from '../../../../../src/ol/jpeg2000/georeference.js';
import {box, fromBase64, gml, gmlBox} from './fixtures.js';

// The GeoJP2 box of an orthophoto of the National Land Survey of Finland
// (EPSG:3067, origin 176000/6642000, 0.5 m pixels), written by GDAL
const GEOJP2 =
  'SUkqAAoAAAAAAA4AAAEDAAEAAAABAAAAAQEDAAEAAAABAAAAAgEDAAEAAAAIAAAAAwEDAAEAAAABAAAABgEDAAEAAAABAAAAEQEEAAEAAAAIAAAAFQEDAAEAAAABAAAAFgEDAAEAAAABAAAAFwEEAAEAAAABAAAAHAEDAAEAAAABAAAADoMMAAMAAAAcAQAAgoQMAAYAAAA0AQAAr4cDACAAAAC4AAAAsYcCACQAAAD4AAAAAAAAAAEAAQAAAAcAAAQAAAEAAQABBAAAAQABAAIEsYcZAAAAAQixhwoAGQAGCAAAAQCOIwAMAAABAPsLBAwAAAEAKSNFVVJFRi1GSU4gLyBUTTM1RklOKEUsTil8RVVSRUYtRklOfAAAAAAAAADgPwAAAAAAAOA/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHwFQQAAAABUVllBAAAAAAAAAAA=';

function uuidBox(payload) {
  const uuid = GEOJP2_UUID.match(/../g).map((hex) => parseInt(hex, 16));
  return box('uuid', [...uuid, ...payload]);
}

describe('ol/jpeg2000/georeference', () => {
  describe('parseSrsName', () => {
    it('parses EPSG URNs, URIs and codes', () => {
      expect(parseSrsName('urn:ogc:def:crs:EPSG::32632')).toEqual({
        code: 'EPSG:32632',
        authorityAxisOrder: true,
      });
      expect(parseSrsName('urn:ogc:def:crs:EPSG:6.6:4326')).toEqual({
        code: 'EPSG:4326',
        authorityAxisOrder: true,
      });
      expect(
        parseSrsName('http://www.opengis.net/def/crs/EPSG/0/3067'),
      ).toEqual({code: 'EPSG:3067', authorityAxisOrder: true});
      expect(parseSrsName('EPSG:3857')).toEqual({
        code: 'EPSG:3857',
        authorityAxisOrder: false,
      });
      expect(parseSrsName('foo')).toEqual({
        code: null,
        authorityAxisOrder: false,
      });
    });
  });

  describe('parseGMLJP2', () => {
    it('converts the pixel center origin to the corner (Sentinel-2)', () => {
      const xml = gml(
        'urn:ogc:def:crs:EPSG::32632',
        [399965, 5399995],
        [
          [10, 0],
          [0, -10],
        ],
      );
      expect(parseGMLJP2(xml, () => false)).toEqual({
        code: 'EPSG:32632',
        origin: [399960, 5400000],
        resolution: [10, -10],
      });
    });

    it('reads comma-separated gml:coordinates', () => {
      const xml = gml(
        'urn:ogc:def:crs:EPSG::32632',
        [399965, 5399995],
        [
          [10, 0],
          [0, -10],
        ],
      ).replace(
        '<gml:pos>399965 5399995</gml:pos>',
        '<gml:coordinates>399965,5399995</gml:coordinates>',
      );
      expect(parseGMLJP2(xml, () => false)).toEqual({
        code: 'EPSG:32632',
        origin: [399960, 5400000],
        resolution: [10, -10],
      });
    });

    it('swaps the axes for CRS with northing (latitude) first', () => {
      const xml = gml(
        'urn:ogc:def:crs:EPSG::4326',
        [50.5, 7.5],
        [
          [0, 1],
          [-1, 0],
        ],
      );
      const isNorthingFirst = (code) => code === 'EPSG:4326';
      expect(parseGMLJP2(xml, isNorthingFirst)).toEqual({
        code: 'EPSG:4326',
        origin: [7, 51],
        resolution: [1, -1],
      });
    });

    it('rejects rotated grids', () => {
      const xml = gml(
        'EPSG:32632',
        [0, 0],
        [
          [10, 1],
          [0, -10],
        ],
      );
      expect(() => parseGMLJP2(xml)).toThrow('Rotated');
    });

    it('returns null without a RectifiedGrid', () => {
      expect(parseGMLJP2('<root/>')).toBe(null);
    });
  });

  describe('parseGeoJP2', () => {
    it('reads the tie point, pixel scale and projected CRS', () => {
      expect(parseGeoJP2(fromBase64(GEOJP2))).toEqual({
        code: 'EPSG:3067',
        origin: [176000, 6642000],
        resolution: [0.5, -0.5],
      });
    });

    it('returns null for other data', () => {
      expect(parseGeoJP2(new Uint8Array(16))).toBe(null);
    });
  });

  describe('findGeoreferenceBoxes', () => {
    it('finds GMLJP2 and GeoJP2 boxes', () => {
      const xml = gml(
        'EPSG:32632',
        [5, 5],
        [
          [10, 0],
          [0, -10],
        ],
      );
      const geotiff = Array.from(fromBase64(GEOJP2));
      const bytes = new Uint8Array([
        ...box('xml ', [1, 2, 3]),
        ...gmlBox(xml),
        ...uuidBox(geotiff),
      ]);
      const result = findGeoreferenceBoxes(bytes);
      expect(result.gml).toBe(xml);
      expect(Array.from(result.geotiff)).toEqual(geotiff);
    });

    it('ignores other UUID boxes', () => {
      const bytes = new Uint8Array(box('uuid', new Array(20).fill(1)));
      expect(findGeoreferenceBoxes(bytes)).toEqual({gml: null, geotiff: null});
    });
  });
});
