import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/WebGLTile.js';
import {register} from 'ol/proj/proj4.js';
import OSM from 'ol/source/OSM.js';
import proj4 from 'proj4';
import STAC from '../src/ol/layer/STAC.js';

register(proj4); // required to support source reprojection

const cog =
  'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/36/Q/WD/2020/7/S2A_36QWD_20200701_0_L2A/TCI.tif';

const layer = new STAC({
  displayWebMapLink: 'tilejson',
  data: {
    'stac_version': '1.1.0',
    'stac_extensions': [
      'https://stac-extensions.github.io/web-map-links/v1.2.0/schema.json',
    ],
    'type': 'Collection',
    'id': 'sentinel-2-tci',
    'description':
      'Sentinel-2 L2A true color image, served as raster tiles by TiTiler.',
    'license': 'proprietary',
    'attribution': 'Contains modified Copernicus Sentinel data 2020',
    'extent': {
      'spatial': {
        'bbox': [[33.0, 16.19, 34.03, 17.18]],
      },
      'temporal': {
        'interval': [['2020-07-01T00:00:00Z', '2020-07-01T23:59:59Z']],
      },
    },
    'links': [
      {
        'href': `https://titiler.xyz/cog/WebMercatorQuad/tilejson.json?tilesize=256&url=${encodeURIComponent(cog)}`,
        'rel': 'tilejson',
        'type': 'application/json',
        'title': 'True color',
      },
    ],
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
