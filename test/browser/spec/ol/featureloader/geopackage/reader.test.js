import GeoPackage, {
  parseGeometry,
} from '../../../../../../src/ol/featureloader/geopackage/GeoPackage.js';
import GeoPackageReader from '../../../../../../src/ol/featureloader/geopackage/reader.js';
import {
  createPageReader,
  createRangeFetch,
  loadSample,
  restoreFetch,
  stubFetch,
} from './fixtures.js';

describe('ol/featureloader/geopackage/reader', function () {
  let bytes;

  beforeAll(async function () {
    bytes = await loadSample();
  });

  beforeEach(function () {
    stubFetch(createRangeFetch(bytes));
  });

  afterEach(function () {
    restoreFetch();
  });

  describe('GeoPackage', function () {
    let geopackage;

    beforeEach(async function () {
      geopackage = await GeoPackage.open(createPageReader('sample.gpkg'));
    });

    it('reads the contents and spatial reference systems', function () {
      expect(
        geopackage.getFeatureContents().map((c) => c.tableName),
      ).to.deep.equal(['points', 'no_index']);
      expect(geopackage.contents[0].extent).to.deep.equal([0, 0, 32.99, 30.5]);
      expect(
        geopackage.spatialReferenceSystems.get(4326).organization,
      ).to.equal('EPSG');
    });

    it('opens the first feature table by default', async function () {
      const table = await geopackage.getFeatureTable();
      expect(table.name).to.equal('points');
      expect(table.geometryColumn).to.equal('geom');
      expect(table.srsId).to.equal(4326);
      expect(table.hasSpatialIndex()).to.equal(true);
      const other = await geopackage.getFeatureTable('no_index');
      expect(other.hasSpatialIndex()).to.equal(false);
    });

    it('searches the spatial index', async function () {
      const table = await geopackage.getFeatureTable();
      const result = await table.search([2.5, 3.5, 5.5, 4.5]);
      expect(result.skipped).to.equal(false);
      // x in 3..5, y = 4
      expect(result.ids.sort((a, b) => a - b)).to.deep.equal([84, 85, 86]);
      const polygon = await table.search([31, 30.1, 31.5, 30.2]);
      expect(polygon.ids).to.deep.equal([401]);
    });

    it('reads features with properties and geometry', async function () {
      const table = await geopackage.getFeatureTable();
      const [feature] = await table.getFeatures([22]);
      expect(feature.id).to.equal(22);
      expect(feature.properties.name).to.equal('point 22 ü');
      expect(feature.properties.flag).to.equal(true);
      expect(Array.from(feature.properties.data)).to.deep.equal([21, 1, 2]);
      expect(feature.geometry.srsId).to.equal(4326);
      expect(feature.geometry.envelope).to.deep.equal([1, 1, 1, 1]);
      expect(feature.geometry.wkb.length).to.equal(21);
    });

    it('rejects invalid geometry blobs', function () {
      expect(() => parseGeometry(new Uint8Array(10))).to.throw();
    });
  });

  describe('GeoPackageReader', function () {
    it('provides information about the table', async function () {
      const reader = await GeoPackageReader.open('sample.gpkg');
      expect(reader.info.crs.code).to.equal('EPSG:4326');
      expect(reader.info.extent).to.deep.equal([0, 0, 32.99, 30.5]);
      expect(reader.info.indexed).to.equal(true);
      expect(reader.info.count).to.equal(null);
      expect(reader.info.table).to.equal('points');
      expect(reader.info.tables).to.eql([
        {name: 'points', title: 'Points'},
        {name: 'no_index', title: 'No index'},
      ]);
      const names = reader.info.schema.map((column) => column.name);
      expect(names).to.include.members(['name', 'value', 'category']);
      expect(names).not.to.include('fid');
      expect(names).not.to.include('geom');
      expect(reader.stats.requests).to.be.greaterThan(0);
    });

    it('opens the given table', async function () {
      const reader = await GeoPackageReader.open('sample.gpkg', {
        table: 'no_index',
      });
      expect(reader.info.indexed).to.equal(false);
    });

    it('fails for files that are not GeoPackages', async function () {
      stubFetch(createRangeFetch(new Uint8Array(4096)));
      let error;
      try {
        await GeoPackageReader.open('sample.gpkg');
      } catch (e) {
        error = e;
      }
      expect(error.message).to.equal('Not an SQLite database');
    });

    it('searches the spatial index and reads OpenLayers features', async function () {
      const reader = await GeoPackageReader.open('sample.gpkg');
      const result = await reader.search([2.5, 3.5, 5.5, 4.5], {
        maxEstimate: 1000,
      });
      expect(result.skipped).to.equal(false);
      const features = await reader.read(result.hits, {});
      expect(features.map((f) => f.getId()).sort((a, b) => a - b)).to.eql([
        84, 85, 86,
      ]);
      const feature = features.find((f) => f.getId() === 85);
      expect(feature.get('name')).to.equal('point 85 ü');
      expect(feature.getGeometry().getCoordinates()).to.eql([4, 4]);
      const [polygon] = await reader.readIds([401], {});
      expect(polygon.getGeometry().getType()).to.equal('Polygon');
    });

    it('stops searching when the estimate exceeds the limit and returns cells', async function () {
      const reader = await GeoPackageReader.open('sample.gpkg');
      const result = await reader.search([-1, -1, 40, 40], {maxEstimate: 50});
      expect(result.skipped).to.equal(true);
      expect(result.hits).to.have.length(0);
      expect(result.estimate).to.be.greaterThan(50);
      expect(result.cells.length).to.be.greaterThan(0);
      for (const cell of result.cells) {
        expect(cell.exact).to.equal(false);
        expect(cell.count).to.be.greaterThan(0);
        expect(cell.sample).to.be.a('number');
      }
      const keys = result.cells.map((cell) => cell.sample);
      const samples = await reader.readSamples(keys, {});
      expect(samples.map(([key]) => key)).to.eql(keys);
      samples.forEach(([key, feature], i) => {
        const [x, y] = feature.getGeometry().getCoordinates();
        const [minX, minY, maxX, maxY] = result.cells[i].extent;
        expect(x >= minX && x <= maxX && y >= minY && y <= maxY).to.equal(true);
      });
    });

    it('refines the cells up to maxCells', async function () {
      const reader = await GeoPackageReader.open('sample.gpkg');
      const coarse = await reader.search([-1, -1, 40, 40], {maxEstimate: 50});
      const fine = await reader.search([-1, -1, 40, 40], {
        maxEstimate: 50,
        maxCells: 1000,
      });
      expect(fine.skipped).to.equal(true);
      expect(fine.cells.length).to.be.greaterThan(coarse.cells.length);
    });

    it('summarizes where the data is', async function () {
      const reader = await GeoPackageReader.open('sample.gpkg');
      const cells = await reader.overview({maxCells: 4096});
      expect(cells.length).to.be.greaterThan(1);
      const total = cells.reduce((sum, cell) => sum + cell.count, 0);
      // The counts are estimated from the fill of the nodes
      expect(total).to.be.within(200, 800);
      const few = await reader.overview({maxCells: 1});
      expect(few.length).to.be.lessThan(cells.length);
    });

    it('scans tables without spatial index within the limits', async function () {
      const reader = await GeoPackageReader.open('sample.gpkg', {
        table: 'no_index',
      });
      const limits = {maxBytes: Infinity, maxRequests: Infinity};
      const features = await reader.scan(
        Object.assign({maxFeatures: 10}, limits),
      );
      expect(features.map((f) => f.get('label'))).to.eql([
        'label 1',
        'label 2',
        'label 3',
        'label 4',
        'label 5',
      ]);
      expect(
        await reader.scan(Object.assign({maxFeatures: 3}, limits)),
      ).to.equal(null);
      expect(await reader.overview({maxCells: 10})).to.eql([]);
    });
  });
});
