/**
 * @module ol/shim/proj4
 */
import {get as getProjection} from 'ol/proj.js';
import * as olProj4 from 'ol/proj/proj4.js';
import proj4 from 'proj4';

/**
 * `fromProjectionDefinition` from `ol/proj/proj4.js`, with a fallback for
 * OpenLayers versions that do not provide it (< 10.10): the definition is
 * registered through this package's own proj4 dependency.
 * @param {*} def Projection definition.
 * @return {import("ol/proj/Projection.js").default|null} The projection.
 */
export function fromProjectionDefinition(def) {
  if (olProj4.fromProjectionDefinition) {
    return olProj4.fromProjectionDefinition(def);
  }
  if (!olProj4.isRegistered()) {
    throw new Error('Proj4 must be registered first with register(proj4)');
  }
  const code = typeof def === 'string' ? def : JSON.stringify(def);
  if (!proj4.defs(code)) {
    proj4.defs(code, def);
    olProj4.register(proj4);
  }
  return getProjection(code);
}

/**
 * Returns a function that looks up the proj4 definition of a projection code,
 * through `getProjectionCodeLookup` from `ol/proj/proj4.js` (OpenLayers >= 10.8)
 * or `getEPSGLookup` (EPSG codes only) for older OpenLayers versions.
 * @return {(function(string):Promise<string|null>)|null} The lookup function, if available.
 */
export function getProjectionCodeLookup() {
  if (olProj4.getProjectionCodeLookup) {
    return olProj4.getProjectionCodeLookup();
  }
  if (olProj4.getEPSGLookup) {
    return async (code) => {
      if (!code.startsWith('EPSG:')) {
        return null;
      }
      return olProj4.getEPSGLookup()(Number(code.slice(5)));
    };
  }
  return null;
}

/**
 * Returns the projection for a code (e.g. `EPSG:32632`) and registers its
 * definition through this package's own proj4 dependency if it is not known yet.
 * @param {string} code Projection code.
 * @return {Promise<import("ol/proj/Projection.js").default|null>} The projection.
 */
export async function fromProjectionCode(code) {
  const known = getProjection(code);
  if (known) {
    return known;
  }
  if (!olProj4.isRegistered()) {
    throw new Error('Proj4 must be registered first with register(proj4)');
  }
  const lookup = getProjectionCodeLookup();
  const definition = lookup && (await lookup(code));
  if (!definition) {
    return null;
  }
  proj4.defs(code, definition);
  olProj4.register(proj4);
  return getProjection(code);
}
