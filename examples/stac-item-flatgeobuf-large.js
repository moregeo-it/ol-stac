import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/WebGLTile.js';
import {register} from 'ol/proj/proj4.js';
import OSM from 'ol/source/OSM.js';
import proj4 from 'proj4';
import STAC from '../src/ol/layer/STAC.js';

register(proj4); // required to support source reprojection

const reasons = {
  estimate: 'Too many features in the view',
  features: 'Feature limit reached',
  bytes: 'Data limit reached',
  requests: 'Request limit reached',
  time: 'Time limit reached',
  nospatialindex: 'The file has no spatial index and is too large to load',
};

const status = document.getElementById('status');
const select = document.getElementById('overview');

function createLayer(mode) {
  const stac = new STAC({
    data: {
      stac_version: '1.0.0',
      type: 'Feature',
      id: 'us-population-areas',
      bbox: [-179.14734, 17.884813, -64.564909, 71.352561],
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-179.14734, 17.884813],
            [-64.564909, 17.884813],
            [-64.564909, 71.352561],
            [-179.14734, 71.352561],
            [-179.14734, 17.884813],
          ],
        ],
      },
      properties: {
        datetime: '2022-04-01T00:00:00Z',
        title: 'US Population Areas',
      },
      assets: {
        population: {
          href: 'https://flatgeobuf.septima.dk/population_areas.fgb',
          title: 'US Population Areas (12 GB, 11 million features)',
          type: 'application/vnd.fgb',
          roles: ['data'],
        },
      },
      links: [],
    },
    vectorOverview: /^\d+$/.test(mode) ? Number(mode) : mode,
  });
  stac.on('loadlimit', (event) => {
    const {reason, estimate} = event.limit;
    const count = estimate ? ` (~${estimate.toLocaleString()} features)` : '';
    status.textContent =
      reason === 'nospatialindex'
        ? reasons[reason]
        : `${reasons[reason]}${count}, zoom in to see all features.`;
  });
  return stac;
}

let layer = createLayer(select.value);

const background = new TileLayer({
  source: new OSM(),
});

const map = new Map({
  target: 'map',
  layers: [background, layer],
  view: new View({
    center: [0, 0],
    zoom: 0,
  }),
});

layer.on('sourceready', () => {
  map.getView().fit(layer.getExtent());
});

map.on('movestart', () => (status.textContent = ''));

select.addEventListener('change', () => {
  map.removeLayer(layer);
  layer.dispose();
  status.textContent = '';
  layer = createLayer(select.value);
  map.addLayer(layer);
});
