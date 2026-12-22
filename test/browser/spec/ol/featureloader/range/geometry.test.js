import Feature from 'ol/Feature.js';
import GeometryCollection from 'ol/geom/GeometryCollection.js';
import LineString from 'ol/geom/LineString.js';
import MultiLineString from 'ol/geom/MultiLineString.js';
import MultiPoint from 'ol/geom/MultiPoint.js';
import MultiPolygon from 'ol/geom/MultiPolygon.js';
import Point from 'ol/geom/Point.js';
import Polygon from 'ol/geom/Polygon.js';
import {
  deserializeFeature,
  serializeFeature,
} from '../../../../../../src/ol/featureloader/range/geometry.js';

const ring = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 0],
];

describe('ol/featureloader/range/geometry', function () {
  it('round-trips all geometry types', function () {
    const geometries = [
      new Point([1, 2, 3]),
      new LineString([
        [0, 0],
        [1, 1],
      ]),
      new Polygon([ring]),
      new MultiPoint([
        [0, 0],
        [1, 1],
      ]),
      new MultiLineString([
        [
          [0, 0],
          [1, 1],
        ],
        [
          [2, 2],
          [3, 3],
        ],
      ]),
      new MultiPolygon([[ring], [ring]]),
    ];
    geometries.push(new GeometryCollection(geometries.slice(0, 2)));
    for (const geometry of geometries) {
      const feature = new Feature({geometry, name: 'x'});
      feature.setId(7);
      const copy = deserializeFeature(
        structuredClone(serializeFeature(feature)),
      );
      expect(copy.getId()).to.equal(7);
      expect(copy.get('name')).to.equal('x');
      expect(copy.getGeometry().getType()).to.equal(geometry.getType());
      if (geometry.getType() !== 'GeometryCollection') {
        expect(/** @type {*} */ (copy.getGeometry()).getCoordinates()).to.eql(
          /** @type {*} */ (geometry).getCoordinates(),
        );
      }
    }
  });
});
