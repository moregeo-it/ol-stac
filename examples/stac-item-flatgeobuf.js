import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/WebGLTile.js';
import {register} from 'ol/proj/proj4.js';
import OSM from 'ol/source/OSM.js';
import proj4 from 'proj4';
import STAC from '../src/ol/layer/STAC.js';

register(proj4); // required to support source reprojection

const layer = new STAC({
  data: {
    stac_version: '1.0.0',
    type: 'Feature',
    id: 'us-counties',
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
      datetime: '2015-01-01T00:00:00Z',
      title: 'US Counties',
    },
    assets: {
      counties: {
        href: 'https://flatgeobuf.org/test/data/UScounties.fgb',
        title: 'US Counties',
        type: 'application/vnd.fgb',
        roles: ['data'],
      },
    },
    links: [],
  },
  // Views with more than twice this number of features are not loaded, the
  // cluster markers show where the features are until the view is small enough.
  flatGeobufMaxFeatures: 1000,
});

const status = document.getElementById('status');
layer.on('loadlimit', (event) => {
  const {reason, estimate} = event.limit;
  status.textContent =
    reason === 'estimate'
      ? `Too many features in the view (~${estimate.toLocaleString()}), zoom in to see them.`
      : `Not all features are shown (${reason} limit), zoom in to see all of them.`;
});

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
