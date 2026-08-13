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
        type: 'application/vnd.flatgeobuf',
        roles: ['data'],
      },
    },
    links: [],
  },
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
