/**
 * @module ol/source/grib2/grid
 */
import proj4 from 'proj4';
import {ScanMode} from './scan.js';

/**
 * How the decoded values are placed on the map.
 * @typedef {Object} Georeference
 * @property {string} projection `EPSG:4326` or a proj4 definition.
 * @property {Array<number>} extent The extent of the grid cells, in the projection.
 * @property {number} width The number of columns.
 * @property {number} height The number of rows.
 * @property {number} shift The number of columns to move from the start to the
 * end of each row, so that a global longitude grid starts at -180°.
 */

/**
 * Builds the proj4 parameters for the shape of the earth.
 * @param {import('./sections.js').EarthShape} earth The shape of the earth.
 * @return {string} The parameters.
 */
function earthParams(earth) {
  return earth.a === earth.b ? `+R=${earth.a}` : `+a=${earth.a} +b=${earth.b}`;
}

/**
 * Normalizes a longitude to [-180, 180).
 * @param {number} lon The longitude.
 * @return {number} The normalized longitude.
 */
export function normalizeLongitude(lon) {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/**
 * Determines the georeference of a regular latitude/longitude grid
 * (template 3.0, also used for 3.1 in rotated coordinates and as an
 * approximation for 3.40).
 * @param {import('./sections.js').GridDefinition} grid The grid definition.
 * @param {string} projection The projection.
 * @return {Georeference} The georeference.
 */
function getLatLonGeoreference(grid, projection) {
  const {nx, ny, scanMode} = grid;
  const negativeI = (scanMode & ScanMode.NEGATIVE_I) !== 0;
  const positiveJ = (scanMode & ScanMode.POSITIVE_J) !== 0;
  let dx = grid.dx;
  if (!(dx > 0)) {
    const span = negativeI ? grid.lo1 - grid.lo2 : grid.lo2 - grid.lo1;
    dx = (((span % 360) + 360) % 360) / (nx - 1);
  }
  let dy = grid.dy;
  if (!(dy > 0) || grid.template === 40) {
    // Gaussian latitudes are not equidistant, this spreads them evenly
    dy = Math.abs(grid.la2 - grid.la1) / (ny - 1);
  }
  if (!(dx > 0) || !(dy > 0)) {
    throw new Error('GRIB2: invalid grid increments');
  }
  let west = normalizeLongitude(
    negativeI ? grid.lo1 - (nx - 1) * dx : grid.lo1,
  );
  if (nx * dx - 360 >= dx / 2) {
    throw new Error(
      'GRIB2: grids with more than 360° of longitude (e.g. a repeated column at 0° and 360°) are not supported',
    );
  }
  let shift = 0;
  if (Math.abs(nx * dx - 360) < dx / 2) {
    // Global grid: start at the column closest to -180°
    shift = ((Math.round((180 - west) / dx) % nx) + nx) % nx;
    west = normalizeLongitude(west + shift * dx);
    if (west > 0) {
      west -= 360;
    }
  }
  const north = positiveJ ? grid.la1 + (ny - 1) * dy : grid.la1;
  return {
    projection,
    extent: [
      west - dx / 2,
      north - (ny - 1) * dy - dy / 2,
      west + (nx - 1) * dx + dx / 2,
      north + dy / 2,
    ],
    width: nx,
    height: ny,
    shift,
  };
}

/**
 * Determines the georeference of a projected grid from the projected
 * coordinates of the first grid point and the increments.
 * @param {import('./sections.js').GridDefinition} grid The grid definition.
 * @param {string} projection The proj4 definition.
 * @return {Georeference} The georeference.
 */
function getProjectedGeoreference(grid, projection) {
  const {nx, ny, dx, dy, scanMode} = grid;
  if (!(dx > 0) || !(dy > 0)) {
    throw new Error('GRIB2: invalid grid increments');
  }
  const [x1, y1] = proj4(projection).forward([
    normalizeLongitude(grid.lo1),
    grid.la1,
  ]);
  if (!Number.isFinite(x1) || !Number.isFinite(y1)) {
    throw new Error('GRIB2: the first grid point can not be projected');
  }
  const west = scanMode & ScanMode.NEGATIVE_I ? x1 - (nx - 1) * dx : x1;
  const north = scanMode & ScanMode.POSITIVE_J ? y1 + (ny - 1) * dy : y1;
  return {
    projection,
    extent: [
      west - dx / 2,
      north - (ny - 1) * dy - dy / 2,
      west + (nx - 1) * dx + dx / 2,
      north + dy / 2,
    ],
    width: nx,
    height: ny,
    shift: 0,
  };
}

/**
 * Determines how a grid is placed on the map.
 * Supported are the grid definition templates 3.0 (latitude/longitude),
 * 3.1 (rotated latitude/longitude), 3.10 (Mercator), 3.20 (polar
 * stereographic), 3.30 (Lambert conformal) and 3.40 (Gaussian, approximated
 * with equidistant latitudes).
 * Latitude/longitude grids are placed in EPSG:4326 regardless of the shape of
 * the earth, as usual for GRIB data.
 * @param {import('./sections.js').GridDefinition} grid The grid definition.
 * @return {Georeference} The georeference.
 * @throws {Error} If the grid is not supported.
 */
export function getGeoreference(grid) {
  if (grid.hasPointList) {
    throw new Error(
      'GRIB2: grids with a varying number of points per row are not supported',
    );
  }
  if (!(grid.nx > 0) || !(grid.ny > 0) || grid.nx * grid.ny !== grid.points) {
    throw new Error(
      `GRIB2: grid definition template 3.${grid.template} is not supported`,
    );
  }
  if (grid.scanMode & 0x0f) {
    throw new Error(
      'GRIB2: grids with offset (staggered) rows are not supported',
    );
  }
  const earth = earthParams(grid.earth);
  switch (grid.template) {
    case 0:
    case 40:
      return getLatLonGeoreference(grid, 'EPSG:4326');
    case 1:
      return getLatLonGeoreference(
        grid,
        `+proj=ob_tran +o_proj=longlat +o_lon_p=${grid.rotation || 0}` +
          ` +o_lat_p=${-grid.southPoleLat} +lon_0=${grid.southPoleLon} ${earth} +no_defs`,
      );
    case 10:
      return getProjectedGeoreference(
        grid,
        `+proj=merc +lat_ts=${grid.lad} +lon_0=0 +x_0=0 +y_0=0 ${earth} +units=m +no_defs`,
      );
    case 20:
      return getProjectedGeoreference(
        grid,
        `+proj=stere +lat_0=${grid.southPole ? -90 : 90} +lat_ts=${grid.lad}` +
          ` +lon_0=${grid.lov} +k=1 +x_0=0 +y_0=0 ${earth} +units=m +no_defs`,
      );
    case 30:
      return getProjectedGeoreference(
        grid,
        `+proj=lcc +lat_1=${grid.latin1} +lat_2=${grid.latin2} +lat_0=${grid.lad}` +
          ` +lon_0=${grid.lov} +x_0=0 +y_0=0 ${earth} +units=m +no_defs`,
      );
    default:
      throw new Error(
        `GRIB2: grid definition template 3.${grid.template} is not supported`,
      );
  }
}
