import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/WebGLTile.js';
import {register} from 'ol/proj/proj4.js';
import OSM from 'ol/source/OSM.js';
import proj4 from 'proj4';
import STAC from '../src/ol/layer/STAC.js';
import GRIB2 from '../src/ol/source/GRIB2.js';
import SourceType from '../src/ol/source/type.js';

register(proj4); // required to support source reprojection

const gfs =
  'https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.20261216/00/atmos/gfs.t00z.pgrb2.0p25.f000';

// The field to show: a filter by the properties from the NOAA index file, or its position
let message = {variable: 'TMP', level: '2 m above ground'};

const layer = new STAC({
  data: {
    type: 'Feature',
    stac_version: '1.1.0',
    stac_extensions: [
      'https://stac-extensions.github.io/forecast/v0.2.0/schema.json',
    ],
    id: 'gfs.t00z.pgrb2.0p25.f000',
    bbox: [-180, -90, 180, 90],
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [-180, -90],
          [180, -90],
          [180, 90],
          [-180, 90],
          [-180, -90],
        ],
      ],
    },
    properties: {
      'datetime': '2026-12-16T00:00:00Z',
      'forecast:reference_datetime': '2026-12-16T00:00:00Z',
      'forecast:horizon': 'PT0H',
    },
    links: [],
    assets: {
      gfs: {
        href: gfs,
        type: 'application/grib; edition=2',
        title: 'GFS 0.25° analysis',
        roles: ['data'],
      },
    },
  },
  displayFootprint: false,
  dataSources: ['gfs'],
  defaultColormap: ['#313695', '#74add1', '#ffffbf', '#f46d43', '#a50026'],
  getSourceOptions(type, options) {
    if (type === SourceType.GRIB2) {
      options.message = message;
    }
    return options;
  },
});

const map = new Map({
  target: 'map',
  layers: [new TileLayer({source: new OSM()}), layer],
  view: new View({
    center: [0, 0],
    zoom: 1,
  }),
});

const select = document.getElementById('field');
const info = document.getElementById('info');

function getSource() {
  const grib = layer
    .getLayersArray()
    .find((l) => l.getSource() instanceof GRIB2);
  return grib ? /** @type {GRIB2} */ (grib.getSource()) : null;
}

layer.on('error', (event) => {
  info.textContent = event.error.message;
});

layer.on('layersready', async () => {
  const source = getSource();
  if (!source) {
    return;
  }
  const field = source.getField();
  const range = source.getRange();
  info.textContent = `${field.variable}, ${field.level}, ${field.forecast}: ${range ? range.join(' to ') : 'no data'}`;
  if (select.disabled) {
    const fields = await source.listFields();
    select.replaceChildren(
      ...fields.map((f) => {
        const option = document.createElement('option');
        option.value = String(f.index);
        option.textContent = `${f.index + 1}: ${f.variable}, ${f.level}, ${f.forecast}`;
        return option;
      }),
    );
    select.disabled = false;
  }
  select.value = String(field.index);
});

select.addEventListener('change', async () => {
  message = Number(select.value);
  info.textContent = 'Loading...';
  // The data source stays the same, so remove it first to create a new source
  await layer.setDataSources([]);
  await layer.setDataSources(['gfs']);
});
