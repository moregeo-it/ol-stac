import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/WebGLTile.js';
import {register} from 'ol/proj/proj4.js';
import OSM from 'ol/source/OSM.js';
import proj4 from 'proj4';
import STAC from '../src/ol/layer/STAC.js';
import LayerType from '../src/ol/layer/type.js';

register(proj4); // required to support source reprojection

const checkbox = document.getElementById('show-mask');

function getDataSources() {
  return checkbox.checked ? ['visual', 'data-mask'] : ['visual'];
}

const layer = new STAC({
  url: 'https://maxar-opendata.s3.amazonaws.com/events/BayofBengal-Cyclone-Mocha-May-23/ard/46/033111330333/2023-05-22/10300100E6747500.json',
  dataSources: getDataSources(),
  getLayerOptions(type, options, asset) {
    // The mask covers the image, so fill it to make it visible
    if (type === LayerType.Vector && asset.getKey() === 'data-mask') {
      options.style = {
        'fill-color': 'rgba(255, 153, 51, 0.4)',
        'stroke-color': '#ff9933',
        'stroke-width': 2,
      };
    }
    return options;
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

checkbox.addEventListener('change', () =>
  layer.setDataSources(getDataSources()),
);

layer.on('sourceready', () => {
  const view = map.getView();
  view.fit(layer.getExtent());
});
