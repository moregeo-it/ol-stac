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
        type: 'application/vnd.flatgeobuf',
        roles: ['data'],
      },
    },
    links: [],
  },
  // Stop loading features for the current map view after this number of
  // features has been received. Loading resumes once the view changes,
  // so zooming in adds the features that are missing for the smaller extent.
  flatGeobufMaxFeatures: 1000,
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
  const view = map.getView();
  view.fit(layer.getExtent());
});
