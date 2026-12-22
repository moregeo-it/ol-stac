import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/WebGLTile.js';
import {fromLonLat} from 'ol/proj.js';
import OSM from 'ol/source/OSM.js';
import STAC from '../src/ol/layer/STAC.js';

// The Collection links the PMTiles archive and the styles with relative URLs
const url =
  'https://data.source.coop/cholmes/trimet/district-boundary/collection.json';

const modes = {
  automatic: {displayWebMapLink: 'pmtiles'},
  context: {dataSources: ['style-context']},
  outline: {dataSources: ['style-outline']},
  none: {displayWebMapLink: 'pmtiles', applyStyles: false},
};

function createLayer(mode) {
  return new STAC(Object.assign({url, displayFootprint: false}, modes[mode]));
}

const background = new TileLayer({
  source: new OSM(),
});

let layer = createLayer('automatic');

const map = new Map({
  target: 'map',
  layers: [background, layer],
  view: new View({
    center: fromLonLat([-122.7, 45.46]),
    zoom: 9,
  }),
});

document.getElementById('mode').addEventListener('change', (event) => {
  map.removeLayer(layer);
  layer.dispose();
  layer = createLayer(/** @type {HTMLSelectElement} */ (event.target).value);
  map.addLayer(layer);
});
