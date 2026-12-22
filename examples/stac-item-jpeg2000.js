import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/WebGLTile.js';
import {register} from 'ol/proj/proj4.js';
import OSM from 'ol/source/OSM.js';
import proj4 from 'proj4';
import STAC from '../src/ol/layer/STAC.js';
import SourceType from '../src/ol/source/type.js';

register(proj4); // required to support source reprojection

// The JSON API of Google Cloud Storage allows cross-origin requests, the XML API doesn't
function getUrl(band) {
  const path =
    'L2/tiles/32/U/MU/S2A_MSIL2A_20260704T102701_N0512_R108_T32UMU_20260704T170718.SAFE/GRANULE/L2A_T32UMU_A057620_20260704T103201/IMG_DATA/R10m/T32UMU_20260704T102701_' +
    band +
    '_10m.jp2';
  return (
    'https://storage.googleapis.com/download/storage/v1/b/gcp-public-data-sentinel-2/o/' +
    encodeURIComponent(path) +
    '?alt=media'
  );
}

const projection = {
  'proj:code': 'EPSG:32632',
  'proj:shape': [10980, 10980],
  'proj:transform': [10, 0, 399960, 0, -10, 5400000],
};

const item = {
  'stac_version': '1.1.0',
  'stac_extensions': [
    'https://stac-extensions.github.io/eo/v2.0.0/schema.json',
    'https://stac-extensions.github.io/projection/v2.0.0/schema.json',
  ],
  'type': 'Feature',
  'id': 'S2A_MSIL2A_20260704T102701_N0512_R108_T32UMU_20260704T170718',
  'bbox': [7.63918, 47.7574, 9.13278, 48.75294],
  'geometry': {
    'type': 'Polygon',
    'coordinates': [
      [
        [7.66514, 47.7574],
        [9.13025, 47.76509],
        [9.13278, 48.75294],
        [7.63918, 48.74498],
        [7.66514, 47.7574],
      ],
    ],
  },
  'properties': {
    'datetime': '2026-07-04T10:27:01Z',
    'platform': 'sentinel-2a',
    'constellation': 'sentinel-2',
    'attribution': 'Contains modified Copernicus Sentinel data 2026',
  },
  'links': [],
  'assets': {
    'TCI': {
      'href': getUrl('TCI'),
      'type': 'image/jp2',
      'title': 'True color image',
      'roles': ['visual'],
      'nodata': 0,
      'bands': [
        {'name': 'red', 'eo:common_name': 'red', 'data_type': 'uint8'},
        {'name': 'green', 'eo:common_name': 'green', 'data_type': 'uint8'},
        {'name': 'blue', 'eo:common_name': 'blue', 'data_type': 'uint8'},
      ],
      ...projection,
    },
    'B04': {
      'href': getUrl('B04'),
      'type': 'image/jp2',
      'title': 'Red (band 4)',
      'roles': ['data'],
      'nodata': 0,
      'data_type': 'uint16',
      'eo:common_name': 'red',
      ...projection,
    },
  },
};

const status = document.getElementById('status');
const select = document.getElementById('data-source');

function getDataSources() {
  return select.value === 'default' ? null : [select.value];
}

const layer = new STAC({
  data: item,
  dataSources: getDataSources(),
  getSourceOptions(type, options, asset) {
    // The Item doesn't provide statistics, so the value range is set manually.
    // Otherwise the whole range of the data type would be used, which renders almost black.
    if (type === SourceType.JPEG2000 && asset.getKey() === 'B04') {
      for (const source of options.sources) {
        source.min = 1000;
        source.max = 2500;
      }
    }
    return options;
  },
});
let failed = false;
layer.on('error', (event) => {
  failed = true;
  status.textContent = 'Error: ' + event.error.message;
});
layer.on('layersready', () => {
  if (!failed) {
    status.textContent = layer.hasOnlyBounds()
      ? 'Only the footprint is shown, JPEG 2000 assets are never chosen by default.'
      : '';
  }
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

select.addEventListener('change', () => {
  failed = false;
  status.textContent = '';
  layer.setDataSources(getDataSources());
});
