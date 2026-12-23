import MVT from 'ol/format/MVT.js';
import VectorLayer from 'ol/layer/Vector.js';
import VectorTileLayer from 'ol/layer/VectorTile.js';
import VectorSource from 'ol/source/Vector.js';
import VectorTileSource from 'ol/source/VectorTile.js';
import Style, {createDefaultStyle} from 'ol/style/Style.js';
import {
  applyStyle,
  createLayers,
  findSource,
  getLayerGroups,
  getSourceUrl,
  isSameUrl,
  loadStyle,
  resolvePMTilesUrl,
} from '../../../../src/ol/mapboxStyle.js';

const STYLE_URL = 'https://example.com/collection/styles/default.json';

function createStyle() {
  return {
    version: 8,
    sources: {
      data: {type: 'vector', url: 'pmtiles://../data.pmtiles'},
    },
    layers: [
      {
        id: 'fill',
        type: 'fill',
        source: 'data',
        'source-layer': 'data',
        paint: {'fill-color': '#ff0000'},
      },
      {
        id: 'line',
        type: 'line',
        source: 'data',
        'source-layer': 'data',
        paint: {'line-color': '#000000'},
      },
    ],
  };
}

function createVectorTileSource() {
  return new VectorTileSource({
    format: new MVT(),
    url: 'https://example.com/{z}/{x}/{y}.pbf',
  });
}

describe('ol/mapboxStyle', function () {
  describe('resolvePMTilesUrl', function () {
    it('resolves URLs relative to the style', function () {
      expect(
        resolvePMTilesUrl(
          'pmtiles://../district-boundary.pmtiles',
          'https://data.source.coop/cholmes/trimet/district-boundary/styles/default.json',
        ),
      ).to.equal(
        'https://data.source.coop/cholmes/trimet/district-boundary/district-boundary.pmtiles',
      );
      expect(resolvePMTilesUrl('pmtiles://data.pmtiles', STYLE_URL)).to.equal(
        'https://example.com/collection/styles/data.pmtiles',
      );
    });

    it('keeps absolute URLs', function () {
      const url = 'https://data.source.coop/wri-data-lab/trazo3.pmtiles';
      expect(resolvePMTilesUrl(`pmtiles://${url}`, STYLE_URL)).to.equal(url);
      expect(resolvePMTilesUrl(`PMTiles://${url}`)).to.equal(url);
    });

    it('ignores other URLs', function () {
      expect(resolvePMTilesUrl('https://example.com/data.pmtiles', STYLE_URL))
        .to.be.null;
      expect(resolvePMTilesUrl('mapbox://mapbox.streets', STYLE_URL)).to.be
        .null;
      expect(resolvePMTilesUrl('pmtiles://file:///data.pmtiles', STYLE_URL)).to
        .be.null;
      expect(resolvePMTilesUrl(undefined, STYLE_URL)).to.be.null;
    });

    it('returns null for relative URLs without style URL', function () {
      expect(resolvePMTilesUrl('pmtiles://../data.pmtiles')).to.be.null;
    });
  });

  describe('getSourceUrl', function () {
    it('resolves the URLs of vector and GeoJSON sources', function () {
      expect(
        getSourceUrl(
          {type: 'vector', url: 'pmtiles://../data.pmtiles'},
          STYLE_URL,
        ),
      ).to.equal('https://example.com/collection/data.pmtiles');
      expect(
        getSourceUrl({type: 'vector', url: '../data.pmtiles'}, STYLE_URL),
      ).to.equal('https://example.com/collection/data.pmtiles');
      expect(
        getSourceUrl({type: 'vector', url: '../tiles.json'}, STYLE_URL),
      ).to.equal('https://example.com/collection/tiles.json');
      expect(
        getSourceUrl({type: 'geojson', data: '../data.geojson'}, STYLE_URL),
      ).to.equal('https://example.com/collection/data.geojson');
    });

    it('ignores other sources', function () {
      expect(
        getSourceUrl({type: 'raster', url: '../raster.pmtiles'}, STYLE_URL),
      ).to.be.null;
      expect(
        getSourceUrl(
          {type: 'vector', tiles: ['https://example.com/{z}/{x}/{y}.pbf']},
          STYLE_URL,
        ),
      ).to.be.null;
      expect(
        getSourceUrl(
          {type: 'geojson', data: {type: 'FeatureCollection', features: []}},
          STYLE_URL,
        ),
      ).to.be.null;
      expect(
        getSourceUrl(
          {type: 'vector', url: 'mapbox://mapbox.streets'},
          STYLE_URL,
        ),
      ).to.be.null;
      expect(getSourceUrl({type: 'vector', url: '../data.pmtiles'})).to.be.null;
    });
  });

  describe('isSameUrl', function () {
    it('ignores the fragment', function () {
      expect(
        isSameUrl(
          'https://example.com/a.pmtiles#x',
          'https://example.com/a.pmtiles',
        ),
      ).to.equal(true);
      expect(
        isSameUrl('https://example.com/a', 'https://example.com/b'),
      ).to.equal(false);
      expect(isSameUrl('a.pmtiles', 'a.pmtiles')).to.equal(false);
    });
  });

  describe('findSource', function () {
    it('finds the source that references the data', function () {
      const style = createStyle();
      style.sources.points = {type: 'geojson', data: '../points.geojson'};
      expect(
        findSource(
          style,
          STYLE_URL,
          'https://example.com/collection/data.pmtiles#fragment',
        ),
      ).to.equal('data');
      expect(
        findSource(
          style,
          STYLE_URL,
          'https://example.com/collection/points.geojson',
          'geojson',
        ),
      ).to.equal('points');
    });

    it('returns null if no source of the type references the data', function () {
      const style = createStyle();
      expect(
        findSource(
          style,
          STYLE_URL,
          'https://example.com/collection/styles/data.pmtiles',
        ),
      ).to.be.null;
      expect(
        findSource(
          style,
          STYLE_URL,
          'https://example.com/collection/data.pmtiles',
          'geojson',
        ),
      ).to.be.null;
      expect(findSource(style, STYLE_URL, 'data.pmtiles')).to.be.null;
    });
  });

  describe('getLayerGroups', function () {
    it('groups consecutive layers of the same source', function () {
      const style = createStyle();
      style.layers.unshift({id: 'background', type: 'background'});
      style.layers.splice(2, 0, {id: 'raster', type: 'raster', source: 'r'});
      expect(getLayerGroups(style)).to.eql([
        {source: 'data', layers: ['fill']},
        {source: 'r', layers: ['raster']},
        {source: 'data', layers: ['line']},
      ]);
    });

    it('uses the source of the referenced layer for layers with ref', function () {
      const style = createStyle();
      style.layers[1] = {id: 'line', ref: 'fill'};
      expect(getLayerGroups(style)).to.eql([
        {source: 'data', layers: ['fill', 'line']},
      ]);
    });
  });

  describe('loadStyle', function () {
    let fetchStub;

    afterEach(function () {
      fetchStub?.mockRestore();
      fetchStub = null;
    });

    function respond(body, headers = {}) {
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() =>
          Promise.resolve(new Response(body, {status: 200, headers})),
        );
    }

    it('loads the style with the given headers', async function () {
      respond(JSON.stringify(createStyle()));
      const style = await loadStyle(STYLE_URL, {
        headers: {Authorization: 'Bearer 123'},
      });
      expect(style.version).to.equal(8);
      expect(fetchStub.mock.calls[0][0]).to.equal(STYLE_URL);
      expect(fetchStub.mock.calls[0][1].headers).to.eql({
        Authorization: 'Bearer 123',
      });
    });

    it('rejects invalid JSON', async function () {
      respond('{"version": 8,');
      let error;
      try {
        await loadStyle(STYLE_URL);
      } catch (e) {
        error = e;
      }
      expect(error.message).to.contain('Invalid style');
    });

    it('rejects styles that are not version 8', async function () {
      respond(JSON.stringify(Object.assign(createStyle(), {version: 7})));
      let error;
      try {
        await loadStyle(STYLE_URL);
      } catch (e) {
        error = e;
      }
      expect(error.message).to.contain('version 8');
    });

    it('uses a custom request function', async function () {
      const requested = [];
      const style = await loadStyle(STYLE_URL, {
        request: (url) => {
          requested.push(url);
          return Promise.resolve(JSON.stringify(createStyle()));
        },
      });
      expect(requested).to.eql([STYLE_URL]);
      expect(style.layers).to.have.length(2);
    });
  });

  describe('applyStyle', function () {
    it('applies the style without changing the source', async function () {
      const source = createVectorTileSource();
      const layer = new VectorTileLayer({source});
      await applyStyle(layer, createStyle(), {
        styleUrl: STYLE_URL,
        source: 'data',
      });
      expect(layer.getStyle()).to.be.a('function');
      expect(layer.getStyle()).not.to.equal(createDefaultStyle);
      expect(layer.get('mapbox-layers')).to.eql(['fill', 'line']);
      expect(layer.getSource()).to.equal(source);
      expect(source.getUrls()).to.eql(['https://example.com/{z}/{x}/{y}.pbf']);
    });

    it('keeps the previous style if the style can not be applied', async function () {
      const previous = new Style();
      const layer = new VectorTileLayer({
        source: createVectorTileSource(),
        style: previous,
      });
      const style = createStyle();
      style.sources.data.type = 'raster';
      let error;
      try {
        await applyStyle(layer, style, {styleUrl: STYLE_URL, source: 'data'});
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(Error);
      expect(layer.getStyle()).to.equal(previous);
    });
  });

  describe('createLayers', function () {
    it('creates a layer per group of layers and skips sources without data', async function () {
      const style = createStyle();
      style.sources.other = {type: 'geojson', data: 'https://example.com/x'};
      style.sources.inline = {
        type: 'geojson',
        data: {type: 'FeatureCollection', features: []},
      };
      style.layers.splice(
        1,
        0,
        {id: 'points', type: 'circle', source: 'other'},
        {id: 'inline', type: 'circle', source: 'inline'},
      );
      const created = [];
      const errors = [];
      const layers = await createLayers(style, {
        styleUrl: STYLE_URL,
        createSource: (url, id, glSource) => {
          created.push([url, id, glSource.type]);
          return id === 'data' ? createVectorTileSource() : null;
        },
        onError: (error) => errors.push(error),
      });
      expect(created).to.eql([
        ['https://example.com/collection/data.pmtiles', 'data', 'vector'],
        ['https://example.com/x', 'other', 'geojson'],
      ]);
      expect(layers).to.have.length(2);
      expect(layers[0]).to.be.instanceOf(VectorTileLayer);
      expect(layers[0].get('mapbox-layers')).to.eql(['fill']);
      expect(layers[1].get('mapbox-layers')).to.eql(['line']);
      expect(layers[0].getSource()).to.equal(layers[1].getSource());
      expect(errors).to.have.length(0);
    });

    it('supports source ids that are names of object properties', async function () {
      const style = createStyle();
      style.sources.constructor = style.sources.data;
      delete style.sources.data;
      style.layers.forEach((layer) => (layer.source = 'constructor'));
      const ids = [];
      const layers = await createLayers(style, {
        styleUrl: STYLE_URL,
        createSource: (url, id) => {
          ids.push(id);
          return createVectorTileSource();
        },
      });
      expect(ids).to.eql(['constructor']);
      expect(layers).to.have.length(1);
      expect(layers[0].getSource()).to.be.instanceOf(VectorTileSource);
    });

    it('applies the style to groups that start with a layer with ref', async function () {
      const style = createStyle();
      style.sources.other = {type: 'vector', url: 'pmtiles://../other.pmtiles'};
      style.layers[1] = {
        id: 'other',
        type: 'line',
        source: 'other',
        'source-layer': 'other',
      };
      style.layers.push({
        id: 'outline',
        ref: 'fill',
        paint: {'fill-outline-color': '#000000'},
      });
      const errors = [];
      const layers = await createLayers(style, {
        styleUrl: STYLE_URL,
        createSource: (url, id) =>
          id === 'data' ? createVectorTileSource() : null,
        onError: (error) => errors.push(error),
      });
      expect(errors).to.have.length(0);
      expect(layers.map((layer) => layer.get('mapbox-layers'))).to.eql([
        ['fill'],
        ['outline'],
      ]);
      expect(layers[1].getStyle()).not.to.equal(createDefaultStyle);
    });

    it('creates vector layers for GeoJSON sources', async function () {
      const style = createStyle();
      style.sources.data = {type: 'geojson', data: '../data.geojson'};
      delete style.layers[0]['source-layer'];
      delete style.layers[1]['source-layer'];
      const layers = await createLayers(style, {
        styleUrl: STYLE_URL,
        createSource: () => new VectorSource(),
      });
      expect(layers).to.have.length(1);
      expect(layers[0]).to.be.instanceOf(VectorLayer);
      expect(layers[0].get('mapbox-layers')).to.eql(['fill', 'line']);
    });

    it('creates PMTiles sources only for pmtiles:// URLs by default', async function () {
      const style = createStyle();
      style.sources.plain = {type: 'vector', url: '../plain.pmtiles'};
      style.layers.push({
        id: 'plain',
        type: 'line',
        source: 'plain',
        'source-layer': 'plain',
      });
      // The PMTiles source must not send requests
      const fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() => new Promise(() => {}));
      try {
        const layers = await createLayers(style, {styleUrl: STYLE_URL});
        expect(layers).to.have.length(1);
        expect(layers[0].get('mapbox-layers')).to.eql(['fill', 'line']);
      } finally {
        fetchStub.mockRestore();
      }
    });

    it('reports sources that can not be created once', async function () {
      const errors = [];
      const style = createStyle();
      style.layers.splice(1, 0, {id: 'other', type: 'fill', source: 'data'});
      const layers = await createLayers(style, {
        styleUrl: STYLE_URL,
        createSource: () => {
          throw new Error('Failed');
        },
        onError: (error) => errors.push(error),
      });
      expect(layers).to.have.length(0);
      expect(errors.map((e) => e.message)).to.eql(['Failed']);
    });

    it('keeps the layers with the default style if the style fails', async function () {
      const layer = new VectorTileLayer({source: createVectorTileSource()});
      const style = createStyle();
      style.version = 7;
      const errors = [];
      const layers = await createLayers(style, {
        styleUrl: STYLE_URL,
        createLayer: () => layer,
        createSource: () => createVectorTileSource(),
        onError: (error) => errors.push(error),
      });
      expect(layers).to.eql([layer]);
      expect(layer.getStyle()).to.equal(createDefaultStyle);
      expect(errors).to.have.length(1);
    });
  });
});
