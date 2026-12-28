import Map from 'ol/Map.js';
import View from 'ol/View.js';
import VectorLayer from 'ol/layer/Vector.js';
import TileLayer from 'ol/layer/WebGLTile.js';
import {register} from 'ol/proj/proj4.js';
import OSM from 'ol/source/OSM.js';
import VectorSource from 'ol/source/Vector.js';
import proj4 from 'proj4';
import {createGeoPackageLoader} from '../src/ol/featureloader/geopackage.js';
import {createOverviewLayer} from '../src/ol/layer/overview.js';

register(proj4); // required for the spatial reference systems of the GeoPackages

const map = new Map({
  target: 'map',
  layers: [new TileLayer({source: new OSM()})],
  view: new View({
    center: [0, 0],
    zoom: 0,
  }),
});

const urlSelect = document.getElementById('url-select');
const tableSelect = document.getElementById('table-select');
const overviewSelect = document.getElementById('overview-select');
const status = document.getElementById('status');

const reasons = {
  estimate: 'Too many features in this view, zoom in',
  features: 'Feature limit reached, zoom in to see all features',
  bytes: 'Data limit reached, zoom in to see all features',
  requests: 'Request limit reached, zoom in to see all features',
  time: 'Time limit reached, zoom in to see all features',
  nospatialindex: 'The table has no spatial index and is too large to show',
};

/**
 * @type {{loader: import('../src/ol/featureloader/RangeLoader.js').default, layers: Array<import('ol/layer/Base.js').default>}|null}
 */
let current = null;

function updateStatus(loader, source) {
  const stats = loader.getStats();
  const limit = loader.getLimit();
  const parts = [
    `${source.getFeatures().length} features`,
    `${stats.requests} requests`,
    `${(stats.bytes / 1024 / 1024).toFixed(1)} MB loaded in total`,
  ];
  if (limit) {
    const estimate = limit.estimate ? ` (~${limit.estimate} features)` : '';
    parts.push(reasons[limit.reason] + estimate);
  }
  status.textContent = parts.join(' · ');
}

async function load(newFile, keepView = false) {
  if (current) {
    current.layers.forEach((layer) => map.removeLayer(layer));
    current.loader.dispose();
  }
  const loader = createGeoPackageLoader({
    url: urlSelect.value,
    table: tableSelect.value || undefined,
  });
  const source = new VectorSource({
    loader: loader.loader,
    strategy: loader.strategy,
  });
  const layers = [
    new VectorLayer({source}),
    createOverviewLayer(loader, {
      mode: /^\d+$/.test(overviewSelect.value)
        ? Number(overviewSelect.value)
        : overviewSelect.value,
    }),
  ];
  layers.forEach((layer) => map.addLayer(layer));
  current = {loader, layers};
  loader.on('change', () => updateStatus(loader, source));
  loader.on('error', (event) => (status.textContent = event.error.message));
  status.textContent = 'Opening…';
  try {
    const info =
      /** @type {import('../src/ol/featureloader/geopackage.js').GeoPackageInfo} */ (
        await loader.getInfo()
      );
    if (current.loader !== loader) {
      return;
    }
    if (newFile) {
      tableSelect.replaceChildren(
        ...info.tables.map((table) => {
          const option = document.createElement('option');
          option.value = table.name;
          option.textContent = table.title || table.name;
          option.selected = table.name === info.table;
          return option;
        }),
      );
    }
    const extent = keepView
      ? null
      : await loader.getDataExtent(map.getView().getProjection());
    if (extent && current.loader === loader) {
      map.getView().fit(extent);
    }
    updateStatus(loader, source);
  } catch (error) {
    if (current.loader === loader) {
      status.textContent = error.message;
    }
  }
}

urlSelect.addEventListener('change', () => {
  tableSelect.replaceChildren();
  load(true);
});
tableSelect.addEventListener('change', () => load(false));
overviewSelect.addEventListener('change', () => load(false, true));
load(true);
