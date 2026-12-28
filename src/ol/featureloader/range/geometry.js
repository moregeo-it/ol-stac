/**
 * @module ol/featureloader/range/geometry
 */
import Feature from 'ol/Feature.js';
import GeometryCollection from 'ol/geom/GeometryCollection.js';
import LineString from 'ol/geom/LineString.js';
import MultiLineString from 'ol/geom/MultiLineString.js';
import MultiPoint from 'ol/geom/MultiPoint.js';
import MultiPolygon from 'ol/geom/MultiPolygon.js';
import Point from 'ol/geom/Point.js';
import Polygon from 'ol/geom/Polygon.js';

/**
 * A geometry in a form that can be transferred to and from web workers.
 * @typedef {Object} GeometryData
 * @property {string} type The OpenLayers geometry type.
 * @property {import("ol/geom/Geometry.js").GeometryLayout} [layout] The layout.
 * @property {Float64Array} [coordinates] The flat coordinates.
 * @property {Array<number>} [ends] The ends (LineString parts, Polygon rings).
 * @property {Array<Array<number>>} [endss] The ends per polygon.
 * @property {Array<GeometryData>} [geometries] The geometries of a collection.
 */

/**
 * A feature in a form that can be transferred to and from web workers.
 * @typedef {Object} FeatureData
 * @property {number|string|undefined} id The id.
 * @property {Object<string, *>} properties The properties.
 * @property {GeometryData|null} geometry The geometry.
 */

/**
 * @param {import("ol/geom/Geometry.js").default} geometry The geometry.
 * @return {GeometryData} The data.
 */
export function serializeGeometry(geometry) {
  const type = geometry.getType();
  if (type === 'GeometryCollection') {
    return {
      type,
      geometries: /** @type {GeometryCollection} */ (geometry)
        .getGeometriesArray()
        .map(serializeGeometry),
    };
  }
  const simple = /** @type {import("ol/geom/SimpleGeometry.js").default} */ (
    geometry
  );
  /** @type {GeometryData} */
  const data = {
    type,
    layout: simple.getLayout(),
    coordinates: Float64Array.from(simple.getFlatCoordinates()),
  };
  if (type === 'Polygon' || type === 'MultiLineString') {
    data.ends = /** @type {Polygon|MultiLineString} */ (simple)
      .getEnds()
      .slice();
  } else if (type === 'MultiPolygon') {
    data.endss = /** @type {MultiPolygon} */ (simple)
      .getEndss()
      .map((ends) => ends.slice());
  }
  return data;
}

/**
 * @param {GeometryData} data The data.
 * @return {import("ol/geom/Geometry.js").default} The geometry.
 */
export function deserializeGeometry(data) {
  if (data.type === 'GeometryCollection') {
    return new GeometryCollection(data.geometries.map(deserializeGeometry));
  }
  const flat = Array.from(data.coordinates);
  switch (data.type) {
    case 'Point':
      return new Point(flat, data.layout);
    case 'LineString':
      return new LineString(flat, data.layout);
    case 'LinearRing':
    case 'Polygon':
      return new Polygon(flat, data.layout, data.ends);
    case 'MultiPoint':
      return new MultiPoint(flat, data.layout);
    case 'MultiLineString':
      return new MultiLineString(flat, data.layout, data.ends);
    case 'MultiPolygon':
      return new MultiPolygon(flat, data.layout, data.endss);
    default:
      throw new Error(`Unsupported geometry type ${data.type}`);
  }
}

/**
 * @param {Feature} feature The feature.
 * @return {FeatureData} The data.
 */
export function serializeFeature(feature) {
  const geometry = feature.getGeometry();
  const properties = Object.assign({}, feature.getProperties());
  delete properties[feature.getGeometryName()];
  return {
    id: feature.getId(),
    properties,
    geometry: geometry ? serializeGeometry(geometry) : null,
  };
}

/**
 * @param {FeatureData} data The data.
 * @return {Feature} The feature.
 */
export function deserializeFeature(data) {
  const feature = new Feature();
  if (data.id !== undefined) {
    feature.setId(data.id);
  }
  feature.setProperties(data.properties, true);
  if (data.geometry) {
    feature.setGeometry(deserializeGeometry(data.geometry));
  }
  return feature;
}
