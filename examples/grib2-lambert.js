import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/WebGLTile.js';
import {transformExtent} from 'ol/proj.js';
import {register} from 'ol/proj/proj4.js';
import OSM from 'ol/source/OSM.js';
import proj4 from 'proj4';
import GRIB2 from '../src/ol/source/GRIB2.js';

register(proj4); // required for projected grids

const source = new GRIB2({
  url: 'https://noaa-hrrr-bdp-pds.s3.amazonaws.com/hrrr.20261216/conus/hrrr.t00z.wrfsfcf00.grib2',
  message: {variable: 'TMP', level: '2 m above ground'},
});

// Temperature in Kelvin, from -30 °C to +35 °C
const layer = new TileLayer({
  source,
  opacity: 0.8,
  style: {
    color: [
      'interpolate',
      ['linear'],
      ['band', 1],
      243,
      '#313695',
      263,
      '#74add1',
      278,
      '#ffffbf',
      293,
      '#f46d43',
      308,
      '#a50026',
    ],
  },
});

const map = new Map({
  target: 'map',
  layers: [new TileLayer({source: new OSM()}), layer],
  view: new View({
    center: [-10800000, 4700000],
    zoom: 4,
  }),
});

const info = document.getElementById('info');
source.on('change', () => {
  if (source.getState() === 'error') {
    info.textContent = source.getError().message;
  } else if (source.getState() === 'ready') {
    const extent = source.getTileGrid().getExtent();
    map
      .getView()
      .fit(transformExtent(extent, source.getProjection(), 'EPSG:3857'));
    const [min, max] = source.getRange().map((k) => (k - 273.15).toFixed(1));
    info.textContent = `${source.getField().variable}: ${min} °C to ${max} °C`;
  }
});
