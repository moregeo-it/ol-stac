import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/WebGLTile.js';
import {register} from 'ol/proj/proj4.js';
import OSM from 'ol/source/OSM.js';
import {Fill, Stroke, Style} from 'ol/style.js';
import proj4 from 'proj4';
import STAC from '../src/ol/layer/STAC.js';
import LayerType from '../src/ol/layer/type.js';

register(proj4); // required to support source reprojection

const countryStyle = new Style({
  fill: new Fill({color: 'rgba(0, 102, 204, 0.3)'}),
  stroke: new Stroke({color: '#003366', width: 1}),
});

const layer = new STAC({
  displayWebMapLink: 'tilejson',
  displayFootprint: false,
  // Show only the countries layer of the vector tiles, with a custom style
  getLayerOptions(type, options) {
    if (type === LayerType.VectorTile) {
      options.style = (feature) =>
        feature.get('layer') === 'countries' ? countryStyle : undefined;
    }
    return options;
  },
  data: {
    'stac_version': '1.1.0',
    'stac_extensions': [
      'https://stac-extensions.github.io/web-map-links/v1.2.0/schema.json',
    ],
    'type': 'Collection',
    'id': 'maplibre-demotiles',
    'description':
      'Country polygons from Natural Earth as vector tiles, provided by the MapLibre demo tiles.',
    'license': 'BSD-3-Clause',
    'attribution': 'MapLibre, Natural Earth',
    'extent': {
      'spatial': {
        'bbox': [[-180, -85.05, 180, 85.05]],
      },
      'temporal': {
        'interval': [[null, null]],
      },
    },
    'links': [
      {
        'href': 'https://demotiles.maplibre.org/tiles/tiles.json',
        'rel': 'tilejson',
        'type': 'application/json',
        'title': 'Countries',
      },
    ],
  },
});

const background = new TileLayer({
  source: new OSM(),
});

new Map({
  target: 'map',
  layers: [background, layer],
  view: new View({
    center: [0, 0],
    zoom: 2,
  }),
});
