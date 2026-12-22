import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/WebGLTile.js';
import {transformExtent} from 'ol/proj.js';
import {register} from 'ol/proj/proj4.js';
import OSM from 'ol/source/OSM.js';
import proj4 from 'proj4';
import JPEG2000 from '../src/ol/source/JPEG2000.js';

proj4.defs(
  'EPSG:3067',
  '+proj=utm +zone=35 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs',
);
proj4.defs(
  'EPSG:32632',
  '+proj=utm +zone=32 +datum=WGS84 +units=m +no_defs +type=crs',
);
register(proj4); // required to support source reprojection

// The JSON API of Google Cloud Storage allows cross-origin requests, the XML API doesn't
function getSentinel2Url(band) {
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

const files = {
  'sentinel-2-tci': {
    sources: [{url: getSentinel2Url('TCI'), nodata: 0}],
    attributions: 'Contains modified Copernicus Sentinel data 2026',
  },
  'sentinel-2-bands': {
    // The digital numbers of Sentinel-2 L2A (processing baseline 04.00 and later)
    // are reflectance * 10000 + 1000, the value range is chosen for display
    sources: ['B04', 'B03', 'B02'].map((band) => ({
      url: getSentinel2Url(band),
      min: 1000,
      max: 2500,
      nodata: 0,
    })),
    attributions: 'Contains modified Copernicus Sentinel data 2026',
  },
  'orthophoto': {
    sources: [
      {
        url: 'https://www.nic.funet.fi/index/geodata/mml/orto/normal_color_3067/mara_v_25000_50/2026/K32/02m/1/K3232F.jp2',
      },
    ],
    attributions: 'Orthophoto: National Land Survey of Finland',
  },
};

// The number of pixels that may be read to show the full extent of a file
const maxDisplayPixels = 16 * 1024 * 1024;

const status = document.getElementById('status');
const select = document.getElementById('file');

const layer = new TileLayer({});

const map = new Map({
  target: 'map',
  layers: [new TileLayer({source: new OSM()}), layer],
  view: new View({
    center: [0, 0],
    zoom: 0,
  }),
});

function update() {
  status.textContent = 'Loading...';
  const source = new JPEG2000(files[select.value]);
  layer.getSource()?.dispose();
  layer.setSource(source);
  source.on('change', () => {
    if (source.getState() === 'error') {
      status.textContent = 'Error: ' + source.getError().message;
      return;
    }
    // Files that can't provide lower resolutions separately (e.g. without PLT markers)
    // are read completely to show their full extent, so they are only shown when zoomed in
    const tooLarge = source.getDisplayPixels() > maxDisplayPixels;
    layer.setMaxResolution(tooLarge ? 4 : Infinity);
    status.textContent = tooLarge
      ? 'The file is only shown when zoomed in, as it would be read completely to show its full extent.'
      : '';
    const extent = transformExtent(
      source.getTileGrid().getExtent(),
      source.getProjection(),
      map.getView().getProjection(),
    );
    map.getView().fit(extent);
  });
}

select.addEventListener('change', update);
update();
