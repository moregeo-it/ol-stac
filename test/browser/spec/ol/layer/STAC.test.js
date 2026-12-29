import {PMTilesVectorSource} from 'ol-pmtiles';
import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/Tile.js';
import VectorLayer from 'ol/layer/Vector.js';
import VectorTileLayer from 'ol/layer/VectorTile.js';
import {transformExtent} from 'ol/proj.js';
import GeoTIFF from 'ol/source/GeoTIFF.js';
import XYZ from 'ol/source/XYZ.js';
import {createDefaultStyle} from 'ol/style/Style.js';
import create from 'stac-js';
import STAC from '../../../../../src/ol/layer/STAC.js';
import LayerType from '../../../../../src/ol/layer/type.js';
import SourceType from '../../../../../src/ol/source/type.js';
import {getWebMapLinks, olVersionAtLeast} from '../../../../../src/ol/util.js';

function getItem() {
  return {
    stac_version: '1.0.0',
    type: 'Feature',
    id: 'test-item',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [172, -42],
          [175, -42],
          [175, -39],
          [172, -39],
          [172, -42],
        ],
      ],
    },
    bbox: [172, -42, 175, -39],
    properties: {
      datetime: '2024-01-01T00:00:00Z',
    },
    links: [
      {
        href: 'https://example.com/tiles/{z}/{x}/{y}.png',
        rel: 'xyz',
        id: 'tiles',
        type: 'image/png',
      },
    ],
    assets: {},
  };
}

/**
 * Polls until the given condition is truthy.
 * @param {function():*} condition The condition to wait for.
 * @return {Promise} Resolves once the condition is truthy.
 */
function waitFor(condition) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (condition()) {
        resolve();
      } else if (Date.now() - start > 2000) {
        reject(new Error('Timeout waiting for condition'));
      } else {
        setTimeout(check, 10);
      }
    };
    check();
  });
}

/**
 * Creates a minimal STAC Item.
 * @param {Object} assets The assets.
 * @param {Array<Object>} links Additional links.
 * @return {Object} The STAC Item.
 */
function createItem(assets = {}, links = []) {
  return {
    type: 'Feature',
    stac_version: '1.0.0',
    id: 'test-item',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
          [0, 0],
        ],
      ],
    },
    bbox: [0, 0, 1, 1],
    properties: {
      datetime: '2024-01-01T00:00:00Z',
    },
    links,
    assets,
  };
}

/**
 * Creates a minimal STAC Collection.
 * @return {Object} The STAC Collection.
 */
function createCollection() {
  return {
    type: 'Collection',
    stac_version: '1.0.0',
    id: 'test-collection',
    description: 'Test',
    license: 'proprietary',
    extent: {
      spatial: {bbox: [[0, 0, 1, 1]]},
      temporal: {interval: [['2024-01-01T00:00:00Z', null]]},
    },
    links: [],
  };
}

const COG_ASSET = {
  href: 'https://example.com/asset.tif',
  type: 'image/tiff; application=geotiff; profile=cloud-optimized',
  roles: ['visual'],
};

const THUMBNAIL_ASSET = {
  href: 'https://example.com/thumb.png',
  type: 'image/png',
  roles: ['thumbnail'],
};

const GEOZARR_ASSET = {
  href: 'https://example.com/store.zarr/measurements/reflectance',
  type: 'application/vnd.zarr; version=3; profile=multiscales',
  roles: ['data'],
};

const AUTH_HEADERS = {Authorization: 'Bearer 123'};

describe('ol/layer/STAC', function () {
  describe('constructor (defaults)', function () {
    /** @type {STAC} */
    let group;

    beforeEach(function () {
      group = new STAC({data: createItem()});
    });

    it('creates an instance', function () {
      expect(group).to.be.a.instanceOf(STAC);
    });
  });

  describe('getLayerOptions', function () {
    it('is called with the layer type, options and reference and its result is used', async function () {
      const calls = [];
      const group = new STAC({
        data: getItem(),
        getLayerOptions(type, options, reference) {
          calls.push({type, options, reference});
          return Object.assign({}, options, {
            opacity: 0.5,
            properties: {custom: true},
          });
        },
      });

      const link = group.getData().getLinksWithRels(['xyz'])[0];
      const [layer] = await group.addLayerForLink(link);

      expect(calls.length).to.equal(1);
      expect(calls[0].type).to.equal(LayerType.Tile);
      expect(calls[0].options.source).to.be.an.instanceOf(XYZ);
      expect(calls[0].reference.rel).to.equal('xyz');

      expect(layer).to.be.a.instanceOf(TileLayer);
      expect(layer.getOpacity()).to.equal(0.5);
      expect(layer.get('custom')).to.equal(true);
    });

    it('supports asynchronous functions', async function () {
      const group = new STAC({
        data: getItem(),
        getLayerOptions(type, options) {
          return Promise.resolve(Object.assign({}, options, {opacity: 0.25}));
        },
      });

      const link = group.getData().getLinksWithRels(['xyz'])[0];
      const [layer] = await group.addLayerForLink(link);

      expect(layer.getOpacity()).to.equal(0.25);
    });
  });

  describe('getWebMapLinks', function () {
    const S3_XYZ_LINK = {
      rel: 'xyz',
      href: 's3://bucket/tiles/{z}/{x}/{y}.png',
      type: 'image/png',
    };
    const HTTPS_XYZ_LINK = {
      rel: 'xyz',
      href: 'https://example.com/{z}/{x}/{y}.png',
      type: 'image/png',
    };

    /**
     * Creates a STAC layer for an item with an s3 and an https XYZ link.
     * @return {STAC} The STAC layer.
     */
    function createGroup() {
      const group = new STAC({
        data: createItem({}, [S3_XYZ_LINK, HTTPS_XYZ_LINK]),
        displayWebMapLink: true,
      });
      group.on('error', () => {});
      return group;
    }

    it('excludes links that are not accessible via HTTP(S)', function () {
      const links = createGroup().getWebMapLinks();
      expect(links.length).to.equal(1);
      expect(links[0].href).to.equal(HTTPS_XYZ_LINK.href);
    });

    it('keeps non-HTTP links when httpOnly is disabled', function () {
      const links = getWebMapLinks(createGroup().getData(), true, false);
      expect(links.length).to.equal(2);
    });
  });

  describe('getRequestUrl', function () {
    let fetchStub;
    let captured;
    let urlCalls;

    beforeEach(function () {
      captured = [];
      urlCalls = [];
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() =>
          Promise.resolve(new Response('', {status: 404})),
        );
    });

    afterEach(function () {
      fetchStub.mockRestore();
      fetchStub = null;
    });

    /**
     * A getSourceOptions function that captures all calls.
     * @param {SourceType} type The source type.
     * @param {Object} options The source options.
     * @return {Object} The unchanged source options.
     */
    function captureSourceOptions(type, options) {
      captured.push({type, options});
      return options;
    }

    /**
     * Get the captured source options for the given source type.
     * @param {SourceType} type The source type.
     * @return {Object|undefined} The source options.
     */
    function getCaptured(type) {
      const entry = captured.find((c) => c.type === type);
      return entry && entry.options;
    }

    /**
     * Appends a token query parameter to the given URL, records the call.
     * @param {Object} ref The STAC Asset or Link.
     * @param {string} url The URL.
     * @param {boolean} isTemplate Whether the URL is a tile URL template.
     * @return {string} The URL with the token appended.
     */
    function appendToken(ref, url, isTemplate) {
      urlCalls.push({url, isTemplate});
      return `${url}${url.includes('?') ? '&' : '?'}token=1`;
    }

    /**
     * Get the URL of a tile from the first source of the given type.
     * @param {STAC} group The STAC layer.
     * @param {Function} SourceClass The source class.
     * @param {Array<number>} tileCoord The tile coordinate.
     * @return {string|undefined} The tile URL.
     */
    function getTileUrl(group, SourceClass, tileCoord) {
      const source = group
        .getLayersArray()
        .map((layer) => layer.getSource())
        .find((s) => s instanceof SourceClass);
      return source.getTileUrlFunction()(tileCoord, 1, null);
    }

    it('rewrites the GeoTIFF source URLs', async function () {
      const group = new STAC({
        data: createItem({cog: COG_ASSET}),
        getRequestUrl: appendToken,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoTIFF));
      const options = getCaptured(SourceType.GeoTIFF);
      expect(options.sources[0].url).to.equal(`${COG_ASSET.href}?token=1`);
      expect(urlCalls).to.deep.include({
        url: COG_ASSET.href,
        isTemplate: false,
      });
    });

    it('rewrites the GeoTIFF source URLs of children', async function () {
      const group = new STAC({
        data: createCollection(),
        children: [createItem({cog: COG_ASSET})],
        getRequestUrl: appendToken,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoTIFF));
      const options = getCaptured(SourceType.GeoTIFF);
      expect(options.sources[0].url).to.equal(`${COG_ASSET.href}?token=1`);
    });

    it('rewrites the preview image URL', async function () {
      const group = new STAC({
        data: createItem({thumbnail: THUMBNAIL_ASSET}),
        displayPreview: true,
        getRequestUrl: appendToken,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.ImageStatic));
      const options = getCaptured(SourceType.ImageStatic);
      expect(options.url).to.equal(`${THUMBNAIL_ASSET.href}?token=1`);
    });

    it('rewrites web map link URLs', async function () {
      const group = new STAC({
        data: createItem({}, [
          {
            rel: 'xyz',
            href: 'https://example.com/{z}/{x}/{y}.png',
            type: 'image/png',
          },
        ]),
        displayWebMapLink: true,
        getRequestUrl: appendToken,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.XYZ));
      expect(getCaptured(SourceType.XYZ).url).to.equal(
        'https://example.com/{z}/{x}/{y}.png',
      );
      expect(getTileUrl(group, XYZ, [3, 2, 1])).to.equal(
        'https://example.com/3/2/1.png?token=1',
      );
      expect(urlCalls).to.deep.equal([
        {url: 'https://example.com/3/2/1.png', isTemplate: false},
      ]);
    });

    it('replaces {s} before the XYZ tile URLs are rewritten', async function () {
      const group = new STAC({
        data: createItem({}, [
          {
            rel: 'xyz',
            href: 'https://{s}.example.com/{z}/{x}/{y}.png',
            'href:servers': ['a'],
            type: 'image/png',
          },
        ]),
        displayWebMapLink: true,
        getRequestUrl: appendToken,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.XYZ));
      expect(getCaptured(SourceType.XYZ).url).to.equal(
        'https://a.example.com/{z}/{x}/{y}.png',
      );
      expect(getTileUrl(group, XYZ, [3, 2, 1])).to.equal(
        'https://a.example.com/3/2/1.png?token=1',
      );
    });

    it('fills relative XYZ URL templates before resolving and rewriting them', async function () {
      const data = create(
        createItem({}, [
          {
            rel: 'xyz',
            href: '../tiles/{z}/{x}/{y}.png?style=a',
            type: 'image/png',
          },
        ]),
        false,
      );
      data.setAbsoluteUrl('https://example.com/catalog/item.json');
      const group = new STAC({
        data,
        displayWebMapLink: true,
        getRequestUrl: appendToken,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.XYZ));
      expect(getCaptured(SourceType.XYZ).url).to.equal(
        '../tiles/{z}/{x}/{y}.png?style=a',
      );
      expect(getTileUrl(group, XYZ, [3, 2, 1])).to.equal(
        'https://example.com/tiles/3/2/1.png?style=a&token=1',
      );
      expect(urlCalls).to.deep.equal([
        {
          url: 'https://example.com/tiles/3/2/1.png?style=a',
          isTemplate: false,
        },
      ]);
    });

    it('rewrites WMS web map link URLs', async function () {
      const group = new STAC({
        data: createItem({}, [
          {
            rel: 'wms',
            href: 'https://example.com/wms',
            type: 'image/png',
            'wms:layers': ['test'],
          },
        ]),
        displayWebMapLink: true,
        getRequestUrl: appendToken,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.TileWMS));
      const options = getCaptured(SourceType.TileWMS);
      expect(options.url).to.equal('https://example.com/wms?token=1');
      expect(urlCalls).to.deep.include({
        url: 'https://example.com/wms',
        isTemplate: false,
      });
    });

    it('rewrites PMTiles web map link URLs', async function () {
      const group = new STAC({
        data: createItem({}, [
          {
            rel: 'pmtiles',
            href: 'https://example.com/tiles.pmtiles',
          },
        ]),
        displayWebMapLink: true,
        getRequestUrl: appendToken,
      });
      group.on('error', () => {});
      await waitFor(() => urlCalls.length > 0);
      expect(urlCalls).to.deep.include({
        url: 'https://example.com/tiles.pmtiles',
        isTemplate: false,
      });
    });

    it('rewrites the URL for the default fetch function', async function () {
      fetchStub.mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify(createItem()), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          }),
        ),
      );
      const group = new STAC({
        url: 'https://example.com/item.json',
        getRequestUrl: appendToken,
      });
      group.on('error', () => {});
      await waitFor(() => fetchStub.mock.calls.length > 0);
      expect(fetchStub.mock.calls[0][0]).to.equal(
        'https://example.com/item.json?token=1',
      );
    });

    it('keeps the URLs when null is returned', async function () {
      const group = new STAC({
        data: createItem({cog: COG_ASSET}),
        getRequestUrl: () => null,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoTIFF));
      const options = getCaptured(SourceType.GeoTIFF);
      expect(options.sources[0].url).to.equal(COG_ASSET.href);
    });

    const WMTS_CAPABILITIES = `<?xml version="1.0" encoding="UTF-8"?>
<Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1" version="1.0.0">
  <Contents>
    <Layer>
      <ows:Title>Test</ows:Title>
      <ows:Identifier>test</ows:Identifier>
      <Style isDefault="true"><ows:Identifier>default</ows:Identifier></Style>
      <Format>image/png</Format>
      <TileMatrixSetLink><TileMatrixSet>matrix</TileMatrixSet></TileMatrixSetLink>
      <ResourceURL format="image/png" resourceType="tile" template="https://example.com/wmts/{TileMatrix}/{TileRow}/{TileCol}.png"/>
    </Layer>
    <TileMatrixSet>
      <ows:Identifier>matrix</ows:Identifier>
      <ows:SupportedCRS>urn:ogc:def:crs:EPSG::3857</ows:SupportedCRS>
      <TileMatrix>
        <ows:Identifier>0</ows:Identifier>
        <ScaleDenominator>559082264.0287178</ScaleDenominator>
        <TopLeftCorner>-20037508.342789244 20037508.342789244</TopLeftCorner>
        <TileWidth>256</TileWidth>
        <TileHeight>256</TileHeight>
        <MatrixWidth>1</MatrixWidth>
        <MatrixHeight>1</MatrixHeight>
      </TileMatrix>
    </TileMatrixSet>
  </Contents>
</Capabilities>`;

    /**
     * Creates a STAC layer for a WMTS link and waits for the WMTS source.
     * @param {Object} linkProps Additional properties for the WMTS link.
     * @param {Object} [layerOptions] Additional options for the STAC layer.
     * @return {Promise<Object>} Resolves with the WMTS source.
     */
    async function createWmtsSource(linkProps, layerOptions = {}) {
      fetchStub.mockImplementation(() =>
        Promise.resolve(new Response(WMTS_CAPABILITIES, {status: 200})),
      );
      const group = new STAC({
        data: createItem({}, [
          Object.assign(
            {
              rel: 'wmts',
              href: 'https://example.com/wmts',
              type: 'application/xml',
              'wmts:layer': 'test',
              'wmts:encoding': 'rest',
            },
            linkProps,
          ),
        ]),
        displayWebMapLink: true,
        getRequestUrl: appendToken,
        ...layerOptions,
      });
      group.on('error', () => {});
      await waitFor(() =>
        group
          .getLayersArray()
          .some(
            (layer) =>
              typeof layer.getSource === 'function' &&
              layer.getSource() &&
              typeof layer.getSource().getUrls === 'function' &&
              (layer.getSource().getUrls() || []).length > 0,
          ),
      );
      return group
        .getLayersArray()
        .map(
          (layer) => typeof layer.getSource === 'function' && layer.getSource(),
        )
        .find(
          (s) =>
            s &&
            typeof s.getUrls === 'function' &&
            (s.getUrls() || []).length > 0,
        );
    }

    it('rewrites the WMTS tile URLs from the URI template', async function () {
      const source = await createWmtsSource({
        uriTemplate:
          'https://example.com/tiles/{TileMatrix}/{TileRow}/{TileCol}.png',
      });
      expect(source.getUrls()[0]).to.equal(
        'https://example.com/tiles/{TileMatrix}/{TileRow}/{TileCol}.png',
      );
      expect(source.getTileUrlFunction()([0, 0, 0], 1, null)).to.equal(
        'https://example.com/tiles/0/0/0.png?token=1',
      );
      expect(urlCalls).to.deep.include({
        url: 'https://example.com/wmts',
        isTemplate: false,
      });
    });

    it('rewrites the WMTS tile URLs from the capabilities', async function () {
      const source = await createWmtsSource({});
      expect(source.getUrls()[0]).to.equal(
        'https://example.com/wmts/{TileMatrix}/{TileRow}/{TileCol}.png',
      );
      expect(source.getTileUrlFunction()([0, 0, 0], 1, null)).to.equal(
        'https://example.com/wmts/0/0/0.png?token=1',
      );
    });

    it('skips WMTS layers with unresolvable uriTemplate variables', async function () {
      fetchStub.mockImplementation(() =>
        Promise.resolve(new Response(WMTS_CAPABILITIES, {status: 200})),
      );
      const group = new STAC({
        data: createItem({}, [
          {
            rel: 'wmts',
            href: 'https://example.com/wmts',
            type: 'application/xml',
            'wmts:layer': 'test',
            'wmts:encoding': 'rest',
            uriTemplate:
              'https://example.com/tiles/{custom}/{TileMatrix}/{TileRow}/{TileCol}.png',
            variables: {custom: {type: 'string'}},
          },
        ]),
        getRequestUrl: appendToken,
      });
      group.on('error', () => {});
      const link = group.getData().getLinksWithRels(['wmts'])[0];
      const layers = await group.addLayerForLink(link);
      expect(layers).to.eql([]);
    });

    it('rewrites the tile URLs from buildTileUrlTemplate', async function () {
      const group = new STAC({
        data: createItem({cog: COG_ASSET}),
        buildTileUrlTemplate: (asset) =>
          `https://tiles.example.com/{z}/{x}/{y}.png?url=${encodeURIComponent(asset.getAbsoluteUrl())}`,
        getRequestUrl: appendToken,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.XYZ));
      const query = `url=${encodeURIComponent(COG_ASSET.href)}`;
      expect(getCaptured(SourceType.XYZ).url).to.equal(
        `https://tiles.example.com/{z}/{x}/{y}.png?${query}`,
      );
      expect(getTileUrl(group, XYZ, [3, 2, 1])).to.equal(
        `https://tiles.example.com/3/2/1.png?${query}&token=1`,
      );
    });
  });

  describe('TileJSON manifest', function () {
    const TILEJSON_LINK = {
      rel: 'tilejson',
      href: 'https://example.com/manifest.json',
      type: 'application/json',
    };
    const TILEJSON_DOC = {
      tilejson: '2.2.0',
      tiles: ['https://example.com/tiles/{z}/{x}/{y}.png'],
    };

    let fetchStub;

    beforeEach(function () {
      fetchStub = vi.spyOn(window, 'fetch').mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify(TILEJSON_DOC), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          }),
        ),
      );
    });

    afterEach(function () {
      fetchStub.mockRestore();
      fetchStub = null;
    });

    it('is fetched through the request function and passed to the source', async function () {
      const group = new STAC({
        data: createItem({}, [TILEJSON_LINK]),
        displayWebMapLink: true,
      });
      group.on('error', () => {});
      await waitFor(() => fetchStub.mock.calls.length > 0);
      expect(fetchStub.mock.calls[0][0]).to.equal(TILEJSON_LINK.href);
      await waitFor(() =>
        group
          .getLayersArray()
          .some(
            (layer) =>
              typeof layer.getSource === 'function' &&
              layer.getSource() &&
              typeof layer.getSource().getTileJSON === 'function' &&
              layer.getSource().getTileJSON(),
          ),
      );
    });

    it('carries the configured request headers', async function () {
      const refs = [];
      const group = new STAC({
        data: createItem({}, [TILEJSON_LINK]),
        displayWebMapLink: true,
        getRequestHeaders: (ref) => {
          refs.push(ref);
          return AUTH_HEADERS;
        },
      });
      group.on('error', () => {});
      await waitFor(() => fetchStub.mock.calls.length > 0);
      const init = fetchStub.mock.calls[0][1];
      expect(init.headers).to.eql(AUTH_HEADERS);
      // The headers callback receives the STAC reference of the request
      expect(refs.some((ref) => ref && ref.rel === 'tilejson')).to.equal(true);
    });

    it('rewrites the tile URLs with getRequestUrl', async function () {
      const urlCalls = [];
      const group = new STAC({
        data: createItem({}, [TILEJSON_LINK]),
        displayWebMapLink: true,
        getRequestUrl: (ref, url, isTemplate) => {
          urlCalls.push({url, isTemplate});
          return `${url}${url.includes('?') ? '&' : '?'}token=1`;
        },
      });
      group.on('error', () => {});
      await waitFor(() =>
        group
          .getLayersArray()
          .some(
            (layer) =>
              typeof layer.getSource === 'function' &&
              layer.getSource() &&
              typeof layer.getSource().getTileJSON === 'function' &&
              layer.getSource().getTileJSON(),
          ),
      );
      const source = group
        .getLayersArray()
        .map(
          (layer) => typeof layer.getSource === 'function' && layer.getSource(),
        )
        .find(
          (s) => s && typeof s.getTileJSON === 'function' && s.getTileJSON(),
        );
      expect(source.getTileJSON().tiles).to.deep.equal(TILEJSON_DOC.tiles);
      expect(source.getTileUrlFunction()([3, 2, 1], 1, null)).to.equal(
        'https://example.com/tiles/3/2/1.png?token=1',
      );
      expect(urlCalls).to.deep.include({
        url: TILEJSON_LINK.href,
        isTemplate: false,
      });
      expect(urlCalls).to.deep.include({
        url: 'https://example.com/tiles/3/2/1.png',
        isTemplate: false,
      });
    });

    describe('with vector tiles', function () {
      const VECTOR_DOC = {
        tilejson: '3.0.0',
        tiles: ['https://example.com/tiles/{z}/{x}/{y}.pbf'],
        minzoom: 2,
        maxzoom: 14,
        attribution: 'Example',
        vector_layers: [{id: 'sites', fields: {}}],
      };

      function respondWith(doc) {
        fetchStub.mockImplementation(() =>
          Promise.resolve(
            new Response(JSON.stringify(doc), {
              status: 200,
              headers: {'Content-Type': 'application/json'},
            }),
          ),
        );
      }

      async function getVectorTileLayer(group) {
        await waitFor(() =>
          group
            .getLayersArray()
            .some((layer) => layer instanceof VectorTileLayer),
        );
        return group
          .getLayersArray()
          .find((layer) => layer instanceof VectorTileLayer);
      }

      it('adds a vector tile layer for a manifest with vector_layers', async function () {
        respondWith(VECTOR_DOC);
        const group = new STAC({
          data: createItem({}, [TILEJSON_LINK]),
          displayWebMapLink: true,
        });
        group.on('error', () => {});
        const source = (await getVectorTileLayer(group)).getSource();
        expect(source.getUrls()).to.deep.equal(VECTOR_DOC.tiles);
        expect(source.getTileGrid().getMinZoom()).to.equal(2);
        expect(source.getTileGrid().getMaxZoom()).to.equal(14);
        expect(source.getAttributions()()).to.deep.equal(['Example']);
        expect(
          group.getLayersArray().some((layer) => layer instanceof TileLayer),
        ).to.equal(false);
      });

      it('adds a raster tile layer for a manifest without vector_layers', async function () {
        respondWith({
          tilejson: '2.2.0',
          tiles: ['https://example.com/tiles/{z}/{x}/{y}.pbf'],
        });
        const group = new STAC({
          data: createItem({}, [TILEJSON_LINK]),
          displayWebMapLink: true,
        });
        group.on('error', () => {});
        await waitFor(() =>
          group.getLayersArray().some((layer) => layer instanceof TileLayer),
        );
        expect(
          group
            .getLayersArray()
            .some((layer) => layer instanceof VectorTileLayer),
        ).to.equal(false);
      });

      it('rewrites the tile URLs and attaches the request headers', async function () {
        respondWith(VECTOR_DOC);
        const group = new STAC({
          data: createItem({}, [TILEJSON_LINK]),
          displayWebMapLink: true,
          getRequestUrl: (ref, url) => `${url}?token=1`,
          getRequestHeaders: () => AUTH_HEADERS,
        });
        group.on('error', () => {});
        const source = (await getVectorTileLayer(group)).getSource();
        expect(source.getUrls()).to.deep.equal(VECTOR_DOC.tiles);
        expect(source.getTileUrlFunction()([3, 2, 1], 1, null)).to.equal(
          'https://example.com/tiles/3/2/1.pbf?token=1',
        );
        const loaded = vi.fn();
        const tile = {
          setLoader: loaded,
        };
        source.getTileLoadFunction()(tile, source.getUrls()[0]);
        expect(loaded).toHaveBeenCalledOnce();
      });

      it('uses an inline manifest from getSourceOptions', async function () {
        const group = new STAC({
          data: createItem({}, [TILEJSON_LINK]),
          displayWebMapLink: true,
          getSourceOptions: (type, options) =>
            type === SourceType.TileJSON
              ? Object.assign({}, options, {tileJSON: VECTOR_DOC})
              : options,
        });
        group.on('error', () => {});
        const source = (await getVectorTileLayer(group)).getSource();
        expect(source.getUrls()).to.deep.equal(VECTOR_DOC.tiles);
        expect(fetchStub).not.toHaveBeenCalled();
      });
    });
  });

  describe('getRequestHeaders', function () {
    let fetchStub;
    let captured;

    beforeEach(function () {
      captured = [];
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() =>
          Promise.resolve(new Response('', {status: 404})),
        );
    });

    afterEach(function () {
      fetchStub.mockRestore();
      fetchStub = null;
    });

    /**
     * A getSourceOptions function that captures all calls.
     * @param {SourceType} type The source type.
     * @param {Object} options The source options.
     * @return {Object} The unchanged source options.
     */
    function captureSourceOptions(type, options) {
      captured.push({type, options});
      return options;
    }

    /**
     * Get the captured source options for the given source type.
     * @param {SourceType} type The source type.
     * @return {Object|undefined} The source options.
     */
    function getCaptured(type) {
      const entry = captured.find((c) => c.type === type);
      return entry && entry.options;
    }

    it('passes headers to the GeoTIFF source options', async function () {
      const group = new STAC({
        data: createItem({cog: COG_ASSET}),
        getRequestHeaders: () => AUTH_HEADERS,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoTIFF));
      const options = getCaptured(SourceType.GeoTIFF);
      expect(options.sourceOptions).to.be.an('object');
      expect(options.sourceOptions.headers).to.eql(AUTH_HEADERS);
    });

    it('accepts a plain object for getRequestHeaders', async function () {
      const group = new STAC({
        data: createItem({cog: COG_ASSET}),
        getRequestHeaders: AUTH_HEADERS,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoTIFF));
      const options = getCaptured(SourceType.GeoTIFF);
      expect(options.sourceOptions.headers).to.eql(AUTH_HEADERS);
    });

    it('does not change the GeoTIFF source options by default', async function () {
      const group = new STAC({
        data: createItem({cog: COG_ASSET}),
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoTIFF));
      const options = getCaptured(SourceType.GeoTIFF);
      expect(options.sourceOptions).to.equal(undefined);
    });

    it('excludes URLs for which no headers are returned', async function () {
      const group = new STAC({
        data: createItem({cog: COG_ASSET}),
        getRequestHeaders: (ref, url) =>
          url.includes('example.com') ? null : AUTH_HEADERS,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoTIFF));
      const options = getCaptured(SourceType.GeoTIFF);
      expect(options.sourceOptions).to.equal(undefined);
    });

    it('passes headers to the GeoTIFF source options of children', async function () {
      const group = new STAC({
        data: createCollection(),
        children: [createItem({cog: COG_ASSET})],
        getRequestHeaders: () => AUTH_HEADERS,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoTIFF));
      const options = getCaptured(SourceType.GeoTIFF);
      expect(options.sourceOptions.headers).to.eql(AUTH_HEADERS);
    });

    it('passes headers to the GeoZarr store options', async function () {
      const group = new STAC({
        data: createItem({zarr: GEOZARR_ASSET}),
        getRequestHeaders: () => AUTH_HEADERS,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoZarr));
      const options = getCaptured(SourceType.GeoZarr);
      expect(options.storeOptions).to.be.an('object');
      expect(options.storeOptions.headers).to.eql(AUTH_HEADERS);
    });

    it('does not change the GeoZarr store options by default', async function () {
      const group = new STAC({
        data: createItem({zarr: GEOZARR_ASSET}),
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoZarr));
      const options = getCaptured(SourceType.GeoZarr);
      expect(options.storeOptions).to.equal(undefined);
    });

    it('wraps GeoTIFF sources across the antimeridian', async function () {
      const group = new STAC({
        data: createItem({cog: COG_ASSET}),
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoTIFF));
      expect(getCaptured(SourceType.GeoTIFF).wrapX).to.equal(
        olVersionAtLeast('10.11.1'),
      );
    });

    it('wraps GeoZarr sources across the antimeridian', async function () {
      const group = new STAC({
        data: createItem({zarr: GEOZARR_ASSET}),
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoZarr));
      expect(getCaptured(SourceType.GeoZarr).wrapX).to.equal(
        olVersionAtLeast('10.11.1'),
      );
    });

    it('wraps preview images across the antimeridian', async function () {
      const group = new STAC({
        data: createItem({thumbnail: THUMBNAIL_ASSET}),
        displayPreview: true,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.ImageStatic));
      expect(getCaptured(SourceType.ImageStatic).wrapX).to.equal(true);
    });

    it('sets an imageLoadFunction for preview images', async function () {
      const group = new STAC({
        data: createItem({thumbnail: THUMBNAIL_ASSET}),
        displayPreview: true,
        getRequestHeaders: () => AUTH_HEADERS,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.ImageStatic));
      const options = getCaptured(SourceType.ImageStatic);
      expect(options.imageLoadFunction).to.be.a('function');
    });

    it('sets no imageLoadFunction by default', async function () {
      const group = new STAC({
        data: createItem({thumbnail: THUMBNAIL_ASSET}),
        displayPreview: true,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.ImageStatic));
      const options = getCaptured(SourceType.ImageStatic);
      expect(options.imageLoadFunction).to.equal(undefined);
    });

    it('sets a tileLoadFunction for XYZ web map links', async function () {
      const group = new STAC({
        data: createItem({}, [
          {
            rel: 'xyz',
            href: 'https://example.com/{z}/{x}/{y}.png',
            type: 'image/png',
          },
        ]),
        displayWebMapLink: true,
        getRequestHeaders: () => AUTH_HEADERS,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.XYZ));
      const options = getCaptured(SourceType.XYZ);
      expect(options.tileLoadFunction).to.be.a('function');
    });

    it('sets no tileLoadFunction by default', async function () {
      const group = new STAC({
        data: createItem({}, [
          {
            rel: 'xyz',
            href: 'https://example.com/{z}/{x}/{y}.png',
            type: 'image/png',
          },
        ]),
        displayWebMapLink: true,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.XYZ));
      const options = getCaptured(SourceType.XYZ);
      expect(options.tileLoadFunction).to.equal(undefined);
    });

    it('sends headers with the default fetch function', async function () {
      fetchStub.mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify(createItem()), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          }),
        ),
      );
      const group = new STAC({
        url: 'https://example.com/item.json',
        getRequestHeaders: () => AUTH_HEADERS,
      });
      group.on('error', () => {});
      await waitFor(() => fetchStub.mock.calls.length > 0);
      const init = fetchStub.mock.calls[0][1];
      expect(init.headers).to.eql(AUTH_HEADERS);
    });

    it('sends no headers with the default fetch function by default', async function () {
      fetchStub.mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify(createItem()), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          }),
        ),
      );
      const group = new STAC({
        url: 'https://example.com/item.json',
      });
      group.on('error', () => {});
      await waitFor(() => fetchStub.mock.calls.length > 0);
      const init = fetchStub.mock.calls[0][1];
      expect(init && init.headers).to.equal(undefined);
    });

    describe('PMTiles', function () {
      const PMTILES_LINK = {
        rel: 'pmtiles',
        href: 'https://example.com/tiles.pmtiles',
        type: 'application/vnd.pmtiles',
      };

      it('calls getSourceOptions before the type is sniffed', async function () {
        const group = new STAC({
          data: createItem({}, [PMTILES_LINK]),
          displayWebMapLink: true,
          getSourceOptions: (type, options) => {
            captured.push({type, options});
            if (type === SourceType.PMTiles) {
              options.url = 'https://rewritten.example/tiles.pmtiles';
            }
            return options;
          },
        });
        group.on('error', () => {});
        await waitFor(() => fetchStub.mock.calls.length > 0);
        expect(getCaptured(SourceType.PMTiles)).to.be.an('object');
        const url = fetchStub.mock.calls[0][0];
        expect(url).to.contain('rewritten.example');
      });

      it('passes headers to the PMTiles requests', async function () {
        const group = new STAC({
          data: createItem({}, [PMTILES_LINK]),
          displayWebMapLink: true,
          getRequestHeaders: () => AUTH_HEADERS,
          getSourceOptions: captureSourceOptions,
        });
        group.on('error', () => {});
        await waitFor(() => fetchStub.mock.calls.length > 0);
        const init = fetchStub.mock.calls[0][1];
        expect(init.headers.get('authorization')).to.equal('Bearer 123');
      });

      it('wraps PMTiles sources across the antimeridian', async function () {
        const group = new STAC({
          data: createItem({}, [PMTILES_LINK]),
          displayWebMapLink: true,
          getSourceOptions: captureSourceOptions,
        });
        group.on('error', () => {});
        await waitFor(() => getCaptured(SourceType.PMTiles));
        expect(getCaptured(SourceType.PMTiles).wrapX).to.equal(true);
      });

      /**
       * Creates the first bytes of a minimal PMTiles v3 archive.
       * @param {number} tileType The tile type (1 = Mvt, 2 = Png).
       * @return {Uint8Array} The archive bytes.
       */
      function createPmtilesArchive(tileType) {
        const bytes = new Uint8Array(200);
        const view = new DataView(bytes.buffer);
        view.setUint16(0, 19792, true); // magic number 'PM'
        bytes[7] = 3; // spec version
        view.setUint32(8, 127, true); // root directory offset
        view.setUint32(16, 1, true); // root directory length
        bytes[97] = 1; // internal compression: none
        bytes[98] = 1; // tile compression: none
        bytes[99] = tileType;
        bytes[127] = 0; // root directory: no entries
        return bytes;
      }

      /**
       * Serves a minimal PMTiles archive; the Content-Length header is
       * required by the PMTiles client for 200 responses.
       * @param {number} tileType The tile type (1 = Mvt, 2 = Png).
       * @return {Response} The response.
       */
      function pmtilesResponse(tileType) {
        const bytes = createPmtilesArchive(tileType);
        return new Response(bytes, {
          status: 200,
          headers: {'Content-Length': String(bytes.length)},
        });
      }

      // Remove together with SourceType.PMTilesRaster/PMTilesVector in 2.0.0
      it('still calls getSourceOptions with the deprecated type-specific source type', async function () {
        fetchStub.mockImplementation(() => Promise.resolve(pmtilesResponse(2)));
        const group = new STAC({
          data: createItem({}, [PMTILES_LINK]),
          displayWebMapLink: true,
          // Does not react to SourceType.PMTiles, i.e. a pre-1.6.0 callback
          getSourceOptions: captureSourceOptions,
        });
        group.on('error', () => {});
        await waitFor(() => getCaptured(SourceType.PMTilesRaster));
        // The generic source type is passed before the sniff,
        // the deprecated type-specific one after the sniff
        expect(captured[0].type).to.equal(SourceType.PMTiles);
        expect(getCaptured(SourceType.PMTilesRaster)).to.be.an('object');
      });

      it('skips the deprecated call when the callback handles SourceType.PMTiles', async function () {
        fetchStub.mockImplementation(() => Promise.resolve(pmtilesResponse(1)));
        const group = new STAC({
          data: createItem({}, [PMTILES_LINK]),
          displayWebMapLink: true,
          getSourceOptions: (type, options) => {
            captured.push({type, options});
            if (type === SourceType.PMTiles) {
              options.url += '?token=1';
            }
            return options;
          },
        });
        group.on('error', () => {});
        await waitFor(() => group.getLayersArray().length >= 2);
        expect(getCaptured(SourceType.PMTiles)).to.be.an('object');
        expect(getCaptured(SourceType.PMTilesVector)).to.equal(undefined);
        expect(getCaptured(SourceType.PMTilesRaster)).to.equal(undefined);
      });
    });
  });

  describe('GeoTIFF interpolation', function () {
    let fetchStub;
    let captured;

    beforeEach(function () {
      captured = null;
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() =>
          Promise.resolve(new Response('', {status: 404})),
        );
    });

    afterEach(function () {
      fetchStub.mockRestore();
      fetchStub = null;
    });

    async function getGeoTiffOptions(asset) {
      const group = new STAC({
        data: createItem({cog: asset}),
        getSourceOptions: (type, options) => {
          if (type === SourceType.GeoTIFF) {
            captured = options;
          }
          return options;
        },
      });
      group.on('error', () => {});
      await waitFor(() => captured);
      return captured;
    }

    it('disables interpolation for classified data', async function () {
      const options = await getGeoTiffOptions({
        ...COG_ASSET,
        'raster:bands': [
          {
            data_type: 'uint8',
            'classification:classes': [
              {value: 1, name: 'water', color_hint: '0000FF'},
              {value: 2, name: 'land', color_hint: '00FF00'},
            ],
          },
        ],
      });
      expect(options.interpolate).toBe(false);
    });

    it('keeps the default interpolation for other data', async function () {
      const options = await getGeoTiffOptions(COG_ASSET);
      expect(options.interpolate).toBeUndefined();
    });
  });

  describe('without spatial extent', function () {
    /**
     * @param {Array<Object>} links The links.
     * @return {Object} A STAC Catalog without spatial extent.
     */
    function createCatalog(links = []) {
      return {
        type: 'Catalog',
        stac_version: '1.0.0',
        id: 'test-catalog',
        description: 'Test',
        links,
      };
    }

    /**
     * @param {STAC} group The layer group.
     * @param {string} type The event type.
     * @return {Promise} Resolves with the event.
     */
    function once(group, type) {
      return new Promise((resolve) => group.once(type, resolve));
    }

    const XYZ_LINK = {
      rel: 'xyz',
      href: 'https://example.com/tiles/{z}/{x}/{y}.png',
      type: 'image/png',
    };
    const TILEJSON_LINK = {
      rel: 'tilejson',
      href: 'https://example.com/manifest.json',
      type: 'application/json',
    };

    let fetchStub;
    let map;

    afterEach(function () {
      if (fetchStub) {
        fetchStub.mockRestore();
        fetchStub = null;
      }
      if (map) {
        map.dispose();
        map = null;
      }
    });

    it('emits layersready once the layer group is added to a map', async function () {
      const group = new STAC({
        data: createCatalog([XYZ_LINK]),
        displayWebMapLink: true,
      });
      const layersReady = once(group, 'layersready');
      map = new Map({layers: [group]});
      await layersReady;
      expect(group.getLayersArray().length).to.equal(1);
      expect(group.isEmpty()).to.equal(false);
    });

    it('emits the events if nothing can be shown', async function () {
      const group = new STAC({data: createCatalog()});
      const sourceReady = once(group, 'sourceready');
      const layersReady = once(group, 'layersready');
      map = new Map({layers: [group]});
      await Promise.all([sourceReady, layersReady]);
      expect(group.isEmpty()).to.equal(true);
    });

    it('emits the error if a web map link fails to load', async function () {
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() =>
          Promise.resolve(new Response('Not found', {status: 404})),
        );
      const group = new STAC({
        data: createCatalog([TILEJSON_LINK]),
        displayWebMapLink: true,
      });
      const error = once(group, 'error');
      const layersReady = once(group, 'layersready');
      map = new Map({layers: [group]});
      await Promise.all([error, layersReady]);
      expect(group.isEmpty()).to.equal(true);
    });

    it('emits the error if a callback fails', async function () {
      const group = new STAC({
        data: createCatalog([XYZ_LINK]),
        displayWebMapLink: true,
        getSourceOptions: () => Promise.reject(new Error('Failed')),
      });
      const sourceReady = once(group, 'sourceready');
      const error = once(group, 'error');
      map = new Map({layers: [group]});
      await Promise.all([sourceReady, error]);
      expect(group.isEmpty()).to.equal(true);
    });

    it('emits the events if the children show nothing', async function () {
      const group = new STAC({
        data: createCatalog(),
        children: [createCatalog(), createCatalog()],
      });
      const sourceReady = once(group, 'sourceready');
      const layersReady = once(group, 'layersready');
      map = new Map({layers: [group]});
      await Promise.all([sourceReady, layersReady]);
      expect(group.isEmpty()).to.equal(true);
    });

    it('returns the extent from the TileJSON bounds', async function () {
      fetchStub = vi.spyOn(window, 'fetch').mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              tilejson: '2.2.0',
              tiles: ['https://example.com/tiles/{z}/{x}/{y}.png'],
              bounds: [10, 20, 30, 40],
            }),
            {status: 200, headers: {'Content-Type': 'application/json'}},
          ),
        ),
      );
      const group = new STAC({
        data: createCatalog([TILEJSON_LINK]),
        displayWebMapLink: true,
      });
      const layersReady = once(group, 'layersready');
      map = new Map({layers: [group]});
      await layersReady;
      const extent = group.getExtent();
      const expected = transformExtent(
        [10, 20, 30, 40],
        'EPSG:4326',
        'EPSG:3857',
      );
      expect(extent.map(Math.round)).to.deep.equal(expected.map(Math.round));
    });

    it('returns the extent from the bounds of an inline TileJSON manifest', async function () {
      const group = new STAC({
        data: createCatalog([TILEJSON_LINK]),
        displayWebMapLink: true,
        getSourceOptions: (type, options) =>
          type === SourceType.TileJSON
            ? Object.assign({}, options, {
                tileJSON: {
                  tilejson: '2.2.0',
                  tiles: ['https://example.com/tiles/{z}/{x}/{y}.png'],
                  bounds: [10, 20, 30, 40],
                },
              })
            : options,
      });
      const layersReady = once(group, 'layersready');
      map = new Map({layers: [group]});
      await layersReady;
      const source = group.getLayersArray()[0].getSource();
      expect(source.getTileJSON().bounds).to.deep.equal([10, 20, 30, 40]);
      const expected = transformExtent(
        [10, 20, 30, 40],
        'EPSG:4326',
        'EPSG:3857',
      );
      expect(group.getExtent().map(Math.round)).to.deep.equal(
        expected.map(Math.round),
      );
    });

    it('returns the extent from the web map links of the children', async function () {
      fetchStub = vi.spyOn(window, 'fetch').mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              tilejson: '2.2.0',
              tiles: ['https://example.com/tiles/{z}/{x}/{y}.png'],
              bounds: [10, 20, 30, 40],
            }),
            {status: 200, headers: {'Content-Type': 'application/json'}},
          ),
        ),
      );
      const group = new STAC({
        data: createCatalog(),
        children: [createCatalog([TILEJSON_LINK])],
        childrenOptions: {displayWebMapLink: true},
      });
      map = new Map({layers: [group]});
      await waitFor(() => group.getExtent());
      const expected = transformExtent(
        [10, 20, 30, 40],
        'EPSG:4326',
        'EPSG:3857',
      );
      expect(group.getExtent().map(Math.round)).to.deep.equal(
        expected.map(Math.round),
      );
    });

    it('returns the extent from the children and their web map links', async function () {
      fetchStub = vi.spyOn(window, 'fetch').mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              tilejson: '2.2.0',
              tiles: ['https://example.com/tiles/{z}/{x}/{y}.png'],
              bounds: [10, 20, 30, 40],
            }),
            {status: 200, headers: {'Content-Type': 'application/json'}},
          ),
        ),
      );
      const group = new STAC({
        data: createCatalog(),
        children: [createItem(), createCatalog([TILEJSON_LINK])],
        childrenOptions: {displayWebMapLink: true},
      });
      map = new Map({layers: [group]});
      const expected = transformExtent(
        [0, 0, 30, 40],
        'EPSG:4326',
        'EPSG:3857',
      ).map(Math.round);
      await waitFor(
        () =>
          JSON.stringify(group.getExtent()?.map(Math.round)) ===
          JSON.stringify(expected),
      );
    });

    it('returns the extent of the WMTS layer that is shown', async function () {
      const layer = (id, bbox) => `
    <Layer>
      <ows:Title>${id}</ows:Title>
      <ows:Identifier>${id}</ows:Identifier>
      <ows:WGS84BoundingBox>
        <ows:LowerCorner>${bbox[0]} ${bbox[1]}</ows:LowerCorner>
        <ows:UpperCorner>${bbox[2]} ${bbox[3]}</ows:UpperCorner>
      </ows:WGS84BoundingBox>
      <Style isDefault="true"><ows:Identifier>default</ows:Identifier></Style>
      <Format>image/png</Format>
      <TileMatrixSetLink><TileMatrixSet>matrix</TileMatrixSet></TileMatrixSetLink>
      <ResourceURL format="image/png" resourceType="tile" template="https://example.com/wmts/${id}/{TileMatrix}/{TileRow}/{TileCol}.png"/>
    </Layer>`;
      const capabilities = `<?xml version="1.0" encoding="UTF-8"?>
<Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1" version="1.0.0">
  <Contents>${layer('a', [1, 2, 3, 4])}${layer('b', [10, 20, 30, 40])}
    <TileMatrixSet>
      <ows:Identifier>matrix</ows:Identifier>
      <ows:SupportedCRS>urn:ogc:def:crs:EPSG::3857</ows:SupportedCRS>
      <TileMatrix>
        <ows:Identifier>0</ows:Identifier>
        <ScaleDenominator>559082264.0287178</ScaleDenominator>
        <TopLeftCorner>-20037508.342789244 20037508.342789244</TopLeftCorner>
        <TileWidth>256</TileWidth>
        <TileHeight>256</TileHeight>
        <MatrixWidth>1</MatrixWidth>
        <MatrixHeight>1</MatrixHeight>
      </TileMatrix>
    </TileMatrixSet>
  </Contents>
</Capabilities>`;
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() =>
          Promise.resolve(new Response(capabilities, {status: 200})),
        );
      const group = new STAC({
        data: createCatalog([
          {
            rel: 'wmts',
            href: 'https://example.com/wmts',
            type: 'image/png',
            'wmts:layer': 'a',
          },
        ]),
        displayWebMapLink: true,
        // The callback may choose another layer than the STAC link
        getSourceOptions: (type, options) =>
          type === SourceType.WMTS
            ? Object.assign({}, options, {layer: 'b'})
            : options,
      });
      const layersReady = once(group, 'layersready');
      map = new Map({layers: [group]});
      await layersReady;
      const expected = transformExtent(
        [10, 20, 30, 40],
        'EPSG:4326',
        'EPSG:3857',
      );
      expect(group.getExtent().map(Math.round)).to.deep.equal(
        expected.map(Math.round),
      );
    });

    it('returns no extent for links without bounds', async function () {
      const group = new STAC({
        data: createCatalog([XYZ_LINK]),
        displayWebMapLink: true,
      });
      const layersReady = once(group, 'layersready');
      map = new Map({layers: [group]});
      await layersReady;
      expect(group.getExtent()).to.equal(undefined);
    });

    it('is not empty if a web map link is shown', async function () {
      const group = new STAC({
        data: createCatalog([XYZ_LINK]),
        displayWebMapLink: true,
      });
      await waitFor(() => group.getLayersArray().length > 0);
      expect(group.getLayersArray().length).to.equal(1);
      expect(group.getBoundsLayer()).to.equal(null);
      expect(group.isEmpty()).to.equal(false);
    });

    it('is empty if nothing is shown', async function () {
      const group = new STAC({data: createCatalog()});
      await group.updateLayers(false);
      expect(group.isEmpty()).to.equal(true);
    });

    it('is empty if the children only have hidden footprints', async function () {
      const group = new STAC({
        data: createCatalog(),
        children: [createItem()],
        displayFootprint: false,
      });
      await waitFor(() => group.getLayers().getLength() > 0);
      expect(group.isEmpty()).to.equal(true);
    });

    it('is not empty if the children show their footprints', async function () {
      const group = new STAC({
        data: createCatalog(),
        children: [createItem()],
      });
      await waitFor(() => group.getLayers().getLength() > 0);
      expect(group.isEmpty()).to.equal(false);
    });
  });

  describe('isEmpty', function () {
    it('is not empty if the footprint is shown', async function () {
      const group = new STAC({data: createItem()});
      await group.updateLayers(false);
      expect(group.isEmpty()).to.equal(false);
    });

    it('is empty if only the hidden footprint is available', async function () {
      const group = new STAC({data: createItem(), displayFootprint: false});
      await group.updateLayers(false);
      expect(group.isEmpty()).to.equal(true);
    });
  });

  describe('events', function () {
    let map;
    let target;

    afterEach(function () {
      map?.dispose();
      target?.remove();
      map = null;
      target = null;
    });

    it('defers sourceready for synchronous data until listeners are registered', async function () {
      target = document.createElement('div');
      target.style.width = '200px';
      target.style.height = '200px';
      document.body.appendChild(target);
      const group = new STAC({data: createItem()});
      map = new Map({
        target,
        layers: [group],
        view: new View({center: [0, 0], zoom: 2}),
      });
      let sourceReady = false;
      group.on('sourceready', () => (sourceReady = true));
      await waitFor(() => sourceReady);
    });

    it('forgets the map once the layer group is removed from it', async function () {
      const group = new STAC({
        data: createItem({}, [
          {
            rel: 'xyz',
            href: 'https://example.com/tiles/{z}/{x}/{y}.png',
            type: 'image/png',
          },
        ]),
        displayWebMapLink: true,
      });
      const layersReady = new Promise((resolve) =>
        group.once('layersready', resolve),
      );
      map = new Map({layers: [group]});
      await layersReady;
      expect(group.getExtent()).to.be.an('array');
      map.removeLayer(group);
      expect(group.getExtent()).to.equal(undefined);
    });
  });

  describe('attributions', function () {
    const ITEM_ATTRIBUTION = '<a href="https://example.com">Item</a>';
    const ASSET_ATTRIBUTION = 'Asset';
    const LINK_ATTRIBUTION = 'Link';

    let fetchStub;
    let captured;

    beforeEach(function () {
      captured = [];
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() =>
          Promise.resolve(new Response('', {status: 404})),
        );
    });

    afterEach(function () {
      fetchStub.mockRestore();
      fetchStub = null;
    });

    /**
     * A getSourceOptions function that captures all calls.
     * @param {SourceType} type The source type.
     * @param {Object} options The source options.
     * @return {Object} The unchanged source options.
     */
    function captureSourceOptions(type, options) {
      captured.push({type, options});
      return options;
    }

    /**
     * Get the captured source options for the given source type.
     * @param {SourceType} type The source type.
     * @return {Object|undefined} The source options.
     */
    function getCaptured(type) {
      const entry = captured.find((c) => c.type === type);
      return entry && entry.options;
    }

    /**
     * @param {Object} assets The assets.
     * @param {Array<Object>} links The links.
     * @return {Object} A STAC Item with attribution.
     */
    function createAttributedItem(assets = {}, links = []) {
      const item = createItem(assets, links);
      item.properties.attribution = ITEM_ATTRIBUTION;
      return item;
    }

    it('getAttributions returns the attribution of the STAC entity', function () {
      const group = new STAC({data: createAttributedItem()});
      expect(group.getAttributions()).to.deep.equal([ITEM_ATTRIBUTION]);
    });

    it('getAttributions returns an empty list without attribution', function () {
      const group = new STAC({data: createItem()});
      expect(group.getAttributions()).to.deep.equal([]);
    });

    it('uses the attribution of a GeoTIFF asset', async function () {
      const group = new STAC({
        data: createAttributedItem({
          cog: Object.assign({attribution: ASSET_ATTRIBUTION}, COG_ASSET),
        }),
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoTIFF));
      expect(getCaptured(SourceType.GeoTIFF).attributions).to.equal(
        ASSET_ATTRIBUTION,
      );
    });

    it('inherits the attribution of the STAC entity for assets', async function () {
      const group = new STAC({
        data: createAttributedItem({cog: COG_ASSET}),
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.GeoTIFF));
      expect(getCaptured(SourceType.GeoTIFF).attributions).to.equal(
        ITEM_ATTRIBUTION,
      );
    });

    it('sets the attribution on the GeoTIFF source', async function () {
      // OpenLayers < 10.8 ignores the attributions option of GeoTIFF sources
      const spy = vi.spyOn(GeoTIFF.prototype, 'setAttributions');
      try {
        const group = new STAC({
          data: createAttributedItem({
            cog: Object.assign({attribution: ASSET_ATTRIBUTION}, COG_ASSET),
          }),
        });
        group.on('error', () => {});
        await waitFor(() => spy.mock.calls.length > 0);
        const source = spy.mock.contexts[0];
        expect(source.getAttributions()({})).to.deep.equal([ASSET_ATTRIBUTION]);
      } finally {
        spy.mockRestore();
      }
    });

    it('uses the attribution of a web map link', async function () {
      const group = new STAC({
        data: createAttributedItem({}, [
          {
            rel: 'xyz',
            href: 'https://example.com/tiles/{z}/{x}/{y}.png',
            type: 'image/png',
            attribution: LINK_ATTRIBUTION,
          },
        ]),
        displayWebMapLink: true,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.XYZ));
      expect(getCaptured(SourceType.XYZ).attributions).to.equal(
        LINK_ATTRIBUTION,
      );
    });

    it('falls back to the attribution of the STAC entity for web map links', async function () {
      const group = new STAC({
        data: createAttributedItem({}, [
          {
            rel: 'xyz',
            href: 'https://example.com/tiles/{z}/{x}/{y}.png',
            type: 'image/png',
          },
        ]),
        displayWebMapLink: true,
        getSourceOptions: captureSourceOptions,
      });
      group.on('error', () => {});
      await waitFor(() => getCaptured(SourceType.XYZ));
      expect(getCaptured(SourceType.XYZ).attributions).to.equal(
        ITEM_ATTRIBUTION,
      );
    });

    it('sets the attribution on GeoJSON asset layers', async function () {
      fetchStub.mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({type: 'FeatureCollection', features: []}),
            {status: 200, headers: {'Content-Type': 'application/geo+json'}},
          ),
        ),
      );
      const group = new STAC({
        data: createAttributedItem({
          labels: {
            href: 'https://example.com/labels.geojson',
            type: 'application/geo+json',
            roles: ['data'],
            attribution: ASSET_ATTRIBUTION,
          },
        }),
        assets: ['labels'],
      });
      await waitFor(() => group.getLayersArray().length > 1);
      const layer = group
        .getLayersArray()
        .find((l) => l !== group.getBoundsLayer());
      const attributions = layer.getSource().getAttributions();
      expect(attributions({})).to.deep.equal([ASSET_ATTRIBUTION]);
    });
  });

  describe('data sources', function () {
    const ASSETS = {
      a: {href: 'https://example.com/a.png', type: 'image/png'},
      b: {href: 'https://example.com/b.png', type: 'image/png'},
      c: {href: 'https://example.com/c.png', type: 'image/png'},
    };

    // The first asset finishes loading last
    const getSourceOptions = async (type, options, asset) => {
      await new Promise((resolve) =>
        setTimeout(resolve, asset.isAsset && asset.getKey() === 'a' ? 50 : 0),
      );
      return options;
    };

    function getAssetLayers(group) {
      return group
        .getLayersArray()
        .filter((layer) => layer.get('stac')?.isAsset);
    }

    function getAssetKeys(group) {
      return getAssetLayers(group).map((layer) => layer.get('stac').getKey());
    }

    function getDataSourceNames(group) {
      return group
        .getLayersArray()
        .map((layer) => layer.get('stac'))
        .filter((stac) => stac?.isAsset || stac?.isLink)
        .map((stac) => (stac.isLink ? stac.rel : stac.getKey()));
    }

    const XYZ_LINK = {
      rel: 'xyz',
      href: 'https://example.com/tiles/{z}/{x}/{y}.png',
      type: 'image/png',
    };

    it('renders the assets in the given order', async function () {
      const group = new STAC({
        data: createItem(ASSETS),
        dataSources: ['a', 'b', 'c'],
        getSourceOptions,
      });
      await waitFor(() => getAssetLayers(group).length === 3);
      expect(getAssetKeys(group)).to.deep.equal(['a', 'b', 'c']);
    });

    it('keeps the layers of assets that are still shown', async function () {
      const group = new STAC({
        data: createItem(ASSETS),
        dataSources: ['a', 'b'],
        getSourceOptions,
      });
      await waitFor(() => getAssetLayers(group).length === 2);
      const [layerA, layerB] = getAssetLayers(group);
      layerA.setVisible(false);

      await group.setDataSources(['a', 'b', 'c']);
      expect(getAssetKeys(group)).to.deep.equal(['a', 'b', 'c']);
      expect(getAssetLayers(group)[0]).to.equal(layerA);
      expect(getAssetLayers(group)[1]).to.equal(layerB);
      expect(layerA.getVisible()).to.equal(false);

      await group.setDataSources(['c', 'a']);
      expect(getAssetKeys(group)).to.deep.equal(['c', 'a']);
      expect(getAssetLayers(group)[1]).to.equal(layerA);
      expect(layerB.getSource()).to.equal(null);
    });

    it('inserts new assets below the shown ones if requested', async function () {
      const group = new STAC({
        data: createItem(ASSETS),
        dataSources: ['b'],
        getSourceOptions,
      });
      await waitFor(() => getAssetLayers(group).length === 1);
      await group.setDataSources(['a', 'b']);
      expect(getAssetKeys(group)).to.deep.equal(['a', 'b']);
    });

    it('recreates the layers if the default colormap changes', async function () {
      const group = new STAC({
        data: createItem(ASSETS),
        dataSources: ['a'],
      });
      await waitFor(() => getAssetLayers(group).length === 1);
      const [layer] = getAssetLayers(group);
      await group.setDefaultColormap(['#000', '#fff']);
      expect(getAssetLayers(group).length).to.equal(1);
      expect(getAssetLayers(group)[0]).not.to.equal(layer);
    });

    it('renders web map links and assets in the given order', async function () {
      const group = new STAC({
        data: createItem(ASSETS),
        dataSources: ['a', XYZ_LINK, 'b'],
        getSourceOptions,
      });
      await waitFor(() => getDataSourceNames(group).length === 3);
      expect(getDataSourceNames(group)).to.deep.equal(['a', 'xyz', 'b']);
      expect(group.getDataSources()[1].isLink).to.equal(true);

      const [linkLayer] = group
        .getLayersArray()
        .filter((layer) => layer.get('stac')?.isLink);
      await group.setDataSources(['b', group.getDataSources()[1]]);
      expect(getDataSourceNames(group)).to.deep.equal(['b', 'xyz']);
      expect(
        group.getLayersArray().find((layer) => layer.get('stac')?.isLink),
      ).to.equal(linkLayer);
    });

    it('shows web map links that are also data sources only once', async function () {
      const group = new STAC({
        data: createItem(ASSETS, [{...XYZ_LINK, id: 'tiles'}]),
        displayWebMapLink: ['tiles'],
      });
      await waitFor(() => getDataSourceNames(group).length > 0);
      await group.setDataSources(group.getWebMapLinks());
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(getDataSourceNames(group)).to.deep.equal(['xyz']);
    });

    it('distinguishes web map links that only differ in their layers', async function () {
      const wms = (layer) => ({
        rel: 'wms',
        href: 'https://example.com/wms',
        type: 'image/png',
        'wms:layers': [layer],
      });
      const getWmsLayers = (group) =>
        group
          .getLayersArray()
          .filter((layer) => layer.get('stac')?.isLink)
          .map((layer) => layer.getSource().getParams().LAYERS);

      const group = new STAC({
        data: createItem(ASSETS),
        dataSources: [wms('a'), wms('b')],
      });
      await waitFor(() => getWmsLayers(group).length === 2);
      expect(getWmsLayers(group)).to.deep.equal(['a', 'b']);

      await group.setDataSources([wms('b'), wms('a')]);
      expect(getWmsLayers(group)).to.deep.equal(['b', 'a']);

      await group.setDataSources([wms('b'), wms('c')]);
      expect(getWmsLayers(group)).to.deep.equal(['b', 'c']);
    });

    it('keeps web map links that share the URL with a data source', async function () {
      const wms = (layer) => ({
        rel: 'wms',
        href: 'https://example.com/wms',
        type: 'image/png',
        'wms:layers': [layer],
      });
      const getWmsLayers = (group) =>
        group
          .getLayersArray()
          .filter((layer) => layer.get('stac')?.isLink)
          .map((layer) => layer.getSource().getParams().LAYERS)
          .sort();

      const group = new STAC({
        data: createItem(ASSETS, [{...wms('b'), id: 'b'}]),
        dataSources: [wms('a')],
        displayWebMapLink: ['b'],
      });
      await waitFor(() => getWmsLayers(group).length === 2);
      await group.updateLayers();
      expect(getWmsLayers(group)).to.deep.equal(['a', 'b']);
    });

    it('distinguishes web map links that only differ in properties without prefix', async function () {
      const link = (version) => ({
        ...XYZ_LINK,
        variables: {version: {const: version}},
      });
      const getLayer = (group) =>
        group.getLayersArray().find((layer) => layer.get('stac')?.isLink);

      const group = new STAC({
        data: createItem(ASSETS),
        dataSources: [link('1')],
      });
      await waitFor(() => getLayer(group));
      const layer = getLayer(group);

      await group.setDataSources([link('2')]);
      expect(getLayer(group)).not.to.equal(layer);
      expect(getLayer(group).get('stac').variables.version.const).to.equal('2');
    });

    it('distinguishes assets that share a URL', async function () {
      const asset = (band) => ({
        href: 'https://example.com/shared.png',
        type: 'image/png',
        bands: [{name: band}],
      });
      const getLayer = (group) =>
        group.getLayersArray().find((layer) => layer.get('stac')?.isAsset);

      const group = new STAC({
        data: createItem({
          one: asset('b1'),
          other: asset('b2'),
        }),
        dataSources: ['one'],
      });
      await waitFor(() => getLayer(group));
      const layer = getLayer(group);

      // The same asset again keeps the layer
      await group.setDataSources(['one']);
      expect(getLayer(group)).to.equal(layer);

      await group.setDataSources(['other']);
      expect(getLayer(group)).not.to.equal(layer);
      expect(getLayer(group).get('stac').getKey()).to.equal('other');
    });

    it('keeps the layers of plain objects that are passed again', async function () {
      const link = {...XYZ_LINK};
      const getLayer = (group) =>
        group.getLayersArray().find((layer) => layer.get('stac')?.isLink);

      const group = new STAC({
        data: createItem(ASSETS),
        dataSources: [link],
      });
      await waitFor(() => getLayer(group));
      const layer = getLayer(group);

      await group.setDataSources([link, 'a']);
      expect(getLayer(group)).to.equal(layer);

      // An equal, but different object is a different data source
      await group.setDataSources([{...XYZ_LINK}]);
      expect(getLayer(group)).not.to.equal(layer);
    });

    it('creates sources that are still loading only once', async function () {
      const group = new STAC({
        data: createItem(ASSETS),
        dataSources: ['a'],
        getSourceOptions,
      });
      // The first asset is still loading
      await group.setDataSources(['a', 'b']);
      expect(getAssetKeys(group)).to.deep.equal(['a', 'b']);
    });

    it('shows a plain web map link that is also a data source only once', async function () {
      const link = {...XYZ_LINK};
      const group = new STAC({
        data: createItem(ASSETS),
        displayWebMapLink: [link],
        dataSources: [link],
      });
      const getLayers = () =>
        group.getLayersArray().filter((l) => l !== group.getBoundsLayer());
      await waitFor(() => getLayers().length > 0);
      await group.updateLayers();
      expect(getLayers().length).to.equal(1);
    });

    it('disposes the layers of removed children', async function () {
      const group = new STAC({
        data: createItem(ASSETS),
        children: [createItem()],
      });
      await waitFor(() => group.getLayersArray().length > 1);
      const childLayers = group
        .getLayersArray()
        .filter((layer) => layer !== group.getBoundsLayer());
      expect(childLayers.length).to.be.greaterThan(0);

      await group.setChildren(null);
      expect(childLayers.every((layer) => layer.disposed)).to.equal(true);
    });

    it('adds no layers once it is disposed', async function () {
      const group = new STAC({
        data: createItem(ASSETS),
        dataSources: ['a'],
        getSourceOptions,
      });
      // The first asset is still loading
      group.dispose();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(getAssetLayers(group).length).to.equal(0);
    });

    it('keeps other web map links below the data sources', async function () {
      const group = new STAC({
        data: createItem(ASSETS, [{...XYZ_LINK, id: 'tiles'}]),
        displayWebMapLink: ['tiles'],
        dataSources: ['a'],
      });
      await waitFor(() => getDataSourceNames(group).length === 2);
      expect(getDataSourceNames(group)).to.deep.equal(['xyz', 'a']);

      await group.updateLayers();
      expect(getDataSourceNames(group)).to.deep.equal(['xyz', 'a']);
    });

    it('shows no default visualization for an empty list', async function () {
      const group = new STAC({
        data: createItem({thumbnail: THUMBNAIL_ASSET}),
        displayPreview: true,
      });
      await waitFor(() => getAssetLayers(group).length === 1);

      await group.setDataSources([]);
      expect(getAssetLayers(group).length).to.equal(0);

      await group.setDataSources(null);
      expect(getAssetLayers(group).length).to.equal(1);
    });

    it('supports the deprecated assets option and methods', async function () {
      const group = new STAC({
        data: createItem(ASSETS),
        assets: ['a'],
      });
      await waitFor(() => getAssetLayers(group).length === 1);
      await group.setAssets(['a', 'b']);
      expect(getAssetKeys(group)).to.deep.equal(['a', 'b']);
      await group.setDataSources([XYZ_LINK, 'b']);
      expect(group.getAssets().map((asset) => asset.getKey())).to.deep.equal([
        'b',
      ]);
    });
  });

  describe('default visualization', function () {
    const COG = {
      href: 'https://example.com/cog.tif',
      type: 'image/tiff; application=geotiff; profile=cloud-optimized',
      roles: ['data'],
    };
    const TIFF = {
      href: 'https://example.com/plain.tif',
      type: 'image/tiff; application=geotiff',
      roles: ['data'],
    };
    const WOZ = {
      href: 'https://example.com/store.zarr',
      type: 'application/vnd.zarr; version=3; profile=multiscales',
      roles: ['overview'],
    };
    const GEOJSON = {
      href: 'https://example.com/data.geojson',
      type: 'application/geo+json',
      roles: ['data'],
    };
    const PMTILES = {
      rel: 'pmtiles',
      href: 'https://example.com/tiles.pmtiles',
      type: 'application/vnd.pmtiles',
    };
    const XYZ = {
      rel: 'xyz',
      href: 'https://example.com/{z}/{x}/{y}.png',
      type: 'image/png',
    };

    let spies = [];
    let calls;
    let failing;
    let throwing;

    /**
     * Replaces a method that adds a layer: it records the call and adds a layer,
     * unless the data source is in `failing`. For data sources in `throwing`, it
     * adds the layer and rejects then.
     * @param {string} name The method name.
     * @param {boolean} [list] Whether the method resolves with a list of layers.
     */
    function mock(name, list = false) {
      spies.push(
        vi
          .spyOn(STAC.prototype, /** @type {*} */ (name))
          .mockImplementation(async function (ref) {
            const key = ref.isLink ? ref.rel : ref.getKey();
            calls.push(key);
            if (failing.includes(key)) {
              return list ? [] : undefined;
            }
            const layer = new VectorLayer();
            this.addLayer_(layer, ref);
            if (throwing.includes(key)) {
              throw new Error(`${key} failed`);
            }
            return list ? [layer] : layer;
          }),
      );
    }

    beforeEach(function () {
      calls = [];
      failing = [];
      throwing = [];
      mock('addLayerForLink_', true);
      mock('addGeoTiff_');
      mock('addGeoZarr_');
      mock('addGeoJson_');
      mock('addPreviewImage_');
    });

    afterEach(function () {
      spies.forEach((spy) => spy.mockRestore());
      spies = [];
    });

    /**
     * @param {Object} assets The assets.
     * @param {Array<Object>} [links] The links.
     * @param {Object} [options] The options.
     * @return {Promise<Array<string>>} The data sources that are shown, bottom first.
     */
    async function show(assets, links = [], options = {}) {
      calls = [];
      const group = new STAC(
        Object.assign(
          {
            data: createItem(assets, links),
            dataSources: [],
            displayWebMapLink: true,
          },
          options,
        ),
      );
      group.on('error', () => {});
      // Wait for the initial update, which shows no data
      await group.initialLayers_;
      await group.setDataSources(null);
      return group
        .getLayersArray()
        .map((layer) => layer.get('stac'))
        .filter((stac) => stac?.isAsset || stac?.isLink)
        .map((stac) => (stac.isLink ? stac.rel : stac.getKey()));
    }

    it('chooses PMTiles, optimized files, web map links and other data in this order', async function () {
      const assets = {geojson: GEOJSON, cog: COG};
      const links = [XYZ, PMTILES];
      expect(await show(assets, links)).to.deep.equal(['pmtiles']);

      failing = ['pmtiles'];
      expect(await show(assets, links)).to.deep.equal(['cog', 'geojson']);

      failing = ['pmtiles', 'cog'];
      expect(await show(assets, links)).to.deep.equal(['xyz']);

      failing = ['pmtiles', 'cog', 'xyz'];
      expect(await show(assets, links)).to.deep.equal(['geojson']);
    });

    it('reports failing candidates and tries the next ones', async function () {
      const errors = vi.spyOn(STAC.prototype, 'handleError_');
      spies.push(errors);
      errors.mockImplementation(() => {});
      throwing = ['pmtiles', 'geojson'];
      expect(await show({cog: COG, geojson: GEOJSON}, [PMTILES])).to.deep.equal(
        ['cog'],
      );
      expect(calls).to.deep.equal(['pmtiles', 'cog', 'geojson']);
      expect(errors.mock.calls.map(([error]) => error.message)).to.deep.equal([
        'pmtiles failed',
        'geojson failed',
      ]);
    });

    it('ranks optimized GeoTIFF and Zarr assets together', async function () {
      expect(await show({cog: COG, woz: WOZ})).to.deep.equal(['woz']);
    });

    it('shows web map links alone', async function () {
      expect(await show({geojson: GEOJSON}, [XYZ])).to.deep.equal(['xyz']);
    });

    it('shows the raster data below the vector data', async function () {
      const assets = {
        tiff: TIFF,
        geojson: Object.assign({}, GEOJSON, {roles: ['visual']}),
      };
      expect(
        await show(assets, [], {displayGeoTiffByDefault: true}),
      ).to.deep.equal(['tiff', 'geojson']);
      expect(calls).to.deep.equal(['geojson', 'tiff']);
    });

    it('skips other data if displayOverview is disabled', async function () {
      expect(
        await show({cog: COG, geojson: GEOJSON}, [XYZ], {
          displayOverview: false,
        }),
      ).to.deep.equal(['xyz']);
    });

    it('shows a preview only if nothing else can be shown', async function () {
      const assets = {cog: COG, thumbnail: THUMBNAIL_ASSET};
      expect(await show(assets, [], {displayPreview: true})).to.deep.equal([
        'cog',
      ]);
      failing = ['cog'];
      expect(await show(assets, [], {displayPreview: true})).to.deep.equal([
        'thumbnail',
      ]);
    });
  });

  describe('GeoJSON size limit', function () {
    let fetchStub;

    afterEach(function () {
      fetchStub?.mockRestore();
      fetchStub = null;
    });

    const FEATURES = JSON.stringify({type: 'FeatureCollection', features: []});

    const GEOJSON = {
      href: 'https://example.com/data.geojson',
      type: 'application/geo+json',
    };

    /**
     * @param {Object} asset The GeoJSON asset.
     * @param {Object} [options] The options.
     * @return {Promise<number>} The number of asset layers shown by default.
     */
    async function show(asset, options = {}) {
      const group = new STAC(
        Object.assign(
          {data: createItem({geojson: asset}), dataSources: []},
          options,
        ),
      );
      group.on('error', () => {});
      // Wait for the initial update, which shows no data
      await group.initialLayers_;
      await group.setDataSources(null);
      return group
        .getLayersArray()
        .filter((layer) => layer.get('stac')?.isAsset).length;
    }

    it('uses file:size', async function () {
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() => Promise.resolve(new Response(FEATURES)));
      const big = Object.assign({'file:size': 1000}, GEOJSON);
      expect(await show(big, {limits: {bytes: 999}})).to.equal(0);
      expect(fetchStub).not.toHaveBeenCalled();
      expect(await show(big, {limits: {bytes: 1000}})).to.equal(1);
    });

    it('aborts downloads that exceed the limit', async function () {
      const signals = [];
      fetchStub = vi.spyOn(window, 'fetch').mockImplementation((url, init) => {
        signals.push(init.signal);
        return Promise.resolve(new Response(FEATURES));
      });
      const length = new TextEncoder().encode(FEATURES).byteLength;
      expect(await show(GEOJSON, {limits: {bytes: length - 1}})).to.equal(0);
      expect(signals[0].aborted).to.equal(true);
      expect(await show(GEOJSON, {limits: {bytes: length}})).to.equal(1);
    });

    it('checks the Content-Length before the download', async function () {
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() =>
          Promise.resolve(
            new Response(FEATURES, {headers: {'Content-Length': '1000000'}}),
          ),
        );
      // The body itself is within the limit
      expect(await show(GEOJSON, {limits: {bytes: 1000}})).to.equal(0);
    });

    it('checks the size also with a custom httpRequestFn', async function () {
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() =>
          Promise.resolve(
            new Response(FEATURES, {headers: {'Content-Length': '1000000'}}),
          ),
        );
      const httpRequestFn = vi.fn(() => Promise.resolve(JSON.parse(FEATURES)));
      expect(
        await show(GEOJSON, {httpRequestFn, limits: {bytes: 1000}}),
      ).to.equal(0);
      expect(await show(GEOJSON, {httpRequestFn})).to.equal(1);
      expect(httpRequestFn).not.toHaveBeenCalled();
    });

    it('requests data and web map services with fetch, also with a custom httpRequestFn', async function () {
      const tileJsonLink = {
        rel: 'tilejson',
        href: 'https://example.com/tiles.json',
        type: 'application/json',
      };
      fetchStub = vi.spyOn(window, 'fetch').mockImplementation((url) =>
        Promise.resolve(
          new Response(
            String(url).endsWith('tiles.json')
              ? JSON.stringify({
                  tilejson: '3.0.0',
                  tiles: ['https://example.com/{z}/{x}/{y}.png'],
                })
              : FEATURES,
          ),
        ),
      );
      const httpRequestFn = vi.fn(() => Promise.resolve({}));
      const group = new STAC({
        data: createItem({geojson: GEOJSON}, [tileJsonLink]),
        dataSources: ['geojson', tileJsonLink],
        httpRequestFn,
        getRequestHeaders: () => AUTH_HEADERS,
      });
      group.on('error', () => {});
      await waitFor(() => fetchStub.mock.calls.length === 2);
      const requests = fetchStub.mock.calls.map(([url, init]) => [
        String(url),
        init.headers,
      ]);
      expect(requests).to.have.deep.members([
        [GEOJSON.href, AUTH_HEADERS],
        [tileJsonLink.href, AUTH_HEADERS],
      ]);
      expect(httpRequestFn).not.toHaveBeenCalled();
    });

    it('applies no limit to requested GeoJSON assets', async function () {
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation(() => Promise.resolve(new Response(FEATURES)));
      const group = new STAC({
        data: createItem({geojson: GEOJSON}),
        dataSources: ['geojson'],
        limits: {bytes: 1},
      });
      await waitFor(
        () =>
          group.getLayersArray().filter((layer) => layer.get('stac')?.isAsset)
            .length === 1,
      );
    });
  });

  describe('limits', function () {
    it('merges the given limits with the defaults', function () {
      const group = new STAC({data: createItem(), limits: {bytes: 5}});
      expect(group.limits_).to.deep.equal({
        pixels: 16 * 1024 * 1024,
        bytes: 5,
      });
    });

    it('supports the deprecated maxDisplayPixels option', function () {
      expect(
        new STAC({data: createItem(), maxDisplayPixels: 10}).limits_.pixels,
      ).to.equal(10);
      expect(
        new STAC({
          data: createItem(),
          maxDisplayPixels: 10,
          limits: {pixels: 20},
        }).limits_.pixels,
      ).to.equal(20);
    });

    it('ignores undefined and null limits', function () {
      expect(
        new STAC({data: createItem(), limits: {pixels: null, bytes: undefined}})
          .limits_,
      ).to.deep.equal({pixels: 16 * 1024 * 1024, bytes: 20 * 1024 * 1024});
    });

    it('keeps the limits of the parent for undefined and null limits of the children', async function () {
      const group = new STAC({
        data: createCollection(),
        children: [createItem()],
        limits: {pixels: 100, bytes: 5},
        childrenOptions: {limits: {pixels: undefined, bytes: null}},
      });
      await waitFor(() =>
        group
          .getLayers()
          .getArray()
          .some((layer) => layer instanceof STAC),
      );
      const child = group
        .getLayers()
        .getArray()
        .find((layer) => layer instanceof STAC);
      expect(child.limits_).to.deep.equal({pixels: 100, bytes: 5});
    });

    it('passes the limits to the children', async function () {
      const group = new STAC({
        data: createCollection(),
        children: [createItem()],
        limits: {bytes: 5},
        childrenOptions: {maxDisplayPixels: 10},
      });
      await waitFor(() =>
        group
          .getLayers()
          .getArray()
          .some((layer) => layer instanceof STAC),
      );
      const child = group
        .getLayers()
        .getArray()
        .find((layer) => layer instanceof STAC);
      expect(child.limits_).to.deep.equal({pixels: 10, bytes: 5});
    });
  });

  describe('display limit', function () {
    let fetchStub;
    let map;
    let target;

    afterEach(function () {
      fetchStub?.mockRestore();
      fetchStub = null;
      map?.dispose();
      target?.remove();
      map = null;
      target = null;
    });

    it('reports the rejected asset in the error', async function () {
      const metadata = {
        zarr_consolidated_format: 1,
        metadata: {
          '.zgroup': {zarr_format: 2},
          '.zattrs': {},
          'velocity/.zarray': {
            zarr_format: 2,
            shape: [8000, 8000],
            chunks: [2048, 2048],
            dtype: '<f4',
            compressor: null,
            fill_value: 'NaN',
            order: 'C',
            filters: null,
          },
          'velocity/.zattrs': {_ARRAY_DIMENSIONS: ['y', 'x']},
        },
      };
      fetchStub = vi
        .spyOn(window, 'fetch')
        .mockImplementation((url) =>
          Promise.resolve(
            String(url?.url ?? url).endsWith('/.zmetadata')
              ? new Response(JSON.stringify(metadata), {status: 200})
              : new Response(null, {status: 404}),
          ),
        );
      const item = createItem({
        big: {
          href: 'https://example.com/big.zarr',
          type: 'application/vnd.zarr; version=2',
          roles: ['data'],
        },
      });
      item.stac_extensions = [
        'https://stac-extensions.github.io/datacube/v2.2.0/schema.json',
      ];
      item.properties['cube:dimensions'] = {
        y: {type: 'spatial', axis: 'y', extent: [0, 1]},
        x: {type: 'spatial', axis: 'x', extent: [0, 1]},
      };
      item.properties['cube:variables'] = {
        velocity: {type: 'data', dimensions: ['y', 'x']},
      };

      const errors = [];
      const group = new STAC({data: item, dataSources: ['big']});
      group.on('error', (event) => errors.push(event.error));
      // Events are only dispatched once the layer is on a map
      target = document.createElement('div');
      target.style.width = '200px';
      target.style.height = '200px';
      document.body.appendChild(target);
      map = new Map({
        target,
        layers: [group],
        view: new View({center: [0, 0], zoom: 2}),
      });
      await waitFor(() => errors.length > 0);
      expect(errors[0].name).to.equal('DisplayLimitError');
      expect(errors[0].asset).to.equal(group.getDataSources()[0]);
    });
  });

  describe('style assets', function () {
    const COLLECTION_URL = 'https://example.com/collection/collection.json';
    const STYLE_URL = 'https://example.com/collection/styles/default.json';
    const OTHER_STYLE_URL = 'https://example.com/collection/styles/other.json';
    const PMTILES_URL = 'https://example.com/collection/data.pmtiles';
    const SECOND_PMTILES_URL = 'https://example.com/collection/second.pmtiles';

    const TILEJSON_URL = 'https://example.com/collection/tiles.json';
    const GEOJSON_URL = 'https://example.com/collection/data.geojson';

    let fetchStub;
    let styleBody;
    let jsonResponses;
    let map;

    beforeEach(function () {
      styleBody = JSON.stringify(createStyle());
      jsonResponses = {
        [TILEJSON_URL]: {
          tilejson: '3.0.0',
          tiles: ['https://example.com/tiles/{z}/{x}/{y}.pbf'],
          vector_layers: [{id: 'data', fields: {}}],
        },
        [GEOJSON_URL]: {type: 'FeatureCollection', features: []},
      };
      fetchStub = vi.spyOn(window, 'fetch').mockImplementation((input) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.endsWith('.pmtiles')) {
          return Promise.resolve(pmtilesResponse());
        }
        if (url === STYLE_URL) {
          return Promise.resolve(new Response(styleBody, {status: 200}));
        }
        if (url === OTHER_STYLE_URL) {
          const other = createStyle();
          other.layers[0].id = 'other';
          return Promise.resolve(
            new Response(JSON.stringify(other), {status: 200}),
          );
        }
        if (url in jsonResponses) {
          return Promise.resolve(
            new Response(JSON.stringify(jsonResponses[url]), {status: 200}),
          );
        }
        return Promise.resolve(new Response('', {status: 404}));
      });
    });

    afterEach(function () {
      fetchStub.mockRestore();
      fetchStub = null;
      map?.dispose();
      map = null;
    });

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
        ],
      };
    }

    /**
     * Serves a minimal PMTiles archive with vector tiles.
     * @return {Response} The response.
     */
    function pmtilesResponse() {
      const bytes = new Uint8Array(200);
      const view = new DataView(bytes.buffer);
      view.setUint16(0, 19792, true); // magic number 'PM'
      bytes[7] = 3; // spec version
      view.setUint32(8, 127, true); // root directory offset
      view.setUint32(16, 1, true); // root directory length
      bytes[97] = 1; // internal compression: none
      bytes[98] = 1; // tile compression: none
      bytes[99] = 1; // tile type: Mvt
      return new Response(bytes, {
        status: 200,
        headers: {'Content-Length': String(bytes.length)},
      });
    }

    function createStyledCollection() {
      const collection = createCollection();
      collection.links.push({
        rel: 'pmtiles',
        href: PMTILES_URL,
        type: 'application/vnd.pmtiles',
      });
      collection.assets = {
        style: {
          href: './styles/default.json',
          type: 'application/vnd.mapbox.style+json',
          roles: ['style', 'default'],
        },
      };
      return collection;
    }

    function getStyleRequests() {
      return fetchStub.mock.calls.filter(([input]) => input === STYLE_URL);
    }

    async function getVectorTileLayers(group) {
      await waitFor(() =>
        group.getLayersArray().some((l) => l instanceof VectorTileLayer),
      );
      return group
        .getLayersArray()
        .filter((layer) => layer instanceof VectorTileLayer);
    }

    function collectErrors(group) {
      const errors = [];
      group.on('error', (event) => errors.push(event.error));
      map = new Map({layers: [group]});
      return errors;
    }

    it('applies a style that references the PMTiles archive of the web map link', async function () {
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        displayWebMapLink: true,
      });
      const [layer] = await getVectorTileLayers(group);
      expect(layer.getStyle()).not.to.equal(createDefaultStyle);
      expect(layer.get('mapbox-layers')).to.eql(['fill']);
    });

    it('skips automatic styles that exceed limits.bytes silently', async function () {
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        displayWebMapLink: true,
        limits: {bytes: 10},
      });
      const errors = collectErrors(group);
      const [layer] = await getVectorTileLayers(group);
      await group.updateLayers();
      expect(layer.get('mapbox-layers')).to.equal(undefined);
      expect(errors).to.eql([]);
    });

    it('applies requested styles regardless of limits.bytes', async function () {
      const collection = createStyledCollection();
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        dataSources: ['style', collection.links.at(-1)],
        limits: {bytes: 10},
      });
      const [layer] = await getStyledLayers(group);
      expect(layer.get('stacStyle')).to.equal(
        group.getData().getAsset('style'),
      );
    });

    it('skips TileJSON links of the default visualization that exceed limits.bytes', async function () {
      const link = {
        rel: 'tilejson',
        href: TILEJSON_URL,
        type: 'application/json',
      };
      const collection = createCollection();
      collection.links.push(link);
      const automatic = new STAC({
        data: collection,
        url: COLLECTION_URL,
        displayWebMapLink: true,
        limits: {bytes: 10},
      });
      await automatic.initialLayers_;
      expect(
        automatic.getLayersArray().filter((l) => l.get('stac')?.isLink),
      ).to.have.length(0);
      const requested = new STAC({
        data: collection,
        url: COLLECTION_URL,
        dataSources: [link],
        limits: {bytes: 10},
      });
      await requested.initialLayers_;
      expect(
        requested.getLayersArray().filter((l) => l.get('stac')?.isLink),
      ).to.have.length(1);
    });

    it('skips WMTS capabilities that exceed the limit', async function () {
      const capabilities =
        '<Capabilities xmlns="http://www.opengis.net/wmts/1.0" version="1.0.0"></Capabilities>';
      fetchStub.mockImplementation(() =>
        Promise.resolve(new Response(capabilities, {status: 200})),
      );
      const link = {rel: 'wmts', href: 'https://example.com/wmts'};
      const group = new STAC({data: createCollection()});
      const url = 'https://example.com/wmts/WMTSCapabilities.xml';
      expect(await group.getWmtsCapabilities_(url, link, 'rest', 10)).to.equal(
        null,
      );
      expect(await group.getWmtsCapabilities_(url, link, 'rest')).not.to.equal(
        null,
      );
    });

    it('tries the style with the role default first', async function () {
      const collection = createStyledCollection();
      collection.assets = {
        other: {
          href: './styles/other.json',
          type: 'application/vnd.mapbox.style+json',
          roles: ['style'],
        },
        style: collection.assets.style,
      };
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        displayWebMapLink: true,
      });
      const [layer] = await getVectorTileLayers(group);
      expect(layer.get('mapbox-layers')).to.eql(['fill']);
      const urls = fetchStub.mock.calls.map(([input]) => input);
      expect(urls).not.to.contain(
        'https://example.com/collection/styles/other.json',
      );
    });

    it('applies the first matching style if no style has the role default', async function () {
      const collection = createStyledCollection();
      collection.assets = {
        other: {
          href: './styles/other.json',
          type: 'application/vnd.mapbox.style+json',
          roles: ['style'],
        },
        style: {...collection.assets.style, roles: ['style']},
      };
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        displayWebMapLink: true,
      });
      const [layer] = await getStyledLayers(group);
      const other = group.getData().getAsset('other');
      expect(layer.get('mapbox-layers')).to.eql(['other']);
      expect(layer.get('stacStyle')).to.equal(other);
      expect(layer.get('stacDefaultStyle')).to.equal(other);
    });

    it('does not apply styles if applyStyles is false', async function () {
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        displayWebMapLink: true,
        applyStyles: false,
      });
      const [layer] = await getVectorTileLayers(group);
      expect(layer.getStyle()).to.equal(createDefaultStyle);
      expect(getStyleRequests()).to.have.length(0);
    });

    it('keeps the style from getLayerOptions', async function () {
      const style = () => null;
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        displayWebMapLink: true,
        getLayerOptions: (type, options) => Object.assign(options, {style}),
      });
      const [layer] = await getVectorTileLayers(group);
      expect(layer.getStyle()).to.equal(style);
      expect(getStyleRequests()).to.have.length(0);
    });

    it('keeps a null style from getLayerOptions', async function () {
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        displayWebMapLink: true,
        getLayerOptions: (type, options) =>
          Object.assign(options, {style: null}),
      });
      const [layer] = await getVectorTileLayers(group);
      expect(layer.getStyle()).to.equal(null);
      expect(getStyleRequests()).to.have.length(0);
    });

    it('ignores styles that reference other archives', async function () {
      const style = createStyle();
      style.sources.data.url = 'pmtiles://https://example.com/other.pmtiles';
      styleBody = JSON.stringify(style);
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        displayWebMapLink: true,
      });
      const [layer] = await getVectorTileLayers(group);
      expect(getStyleRequests()).to.have.length(1);
      expect(layer.getStyle()).to.equal(createDefaultStyle);
    });

    it('reports invalid styles and keeps the default style', async function () {
      styleBody = '{"version": 8, "layers": [';
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        displayWebMapLink: true,
      });
      const errors = collectErrors(group);
      const [layer] = await getVectorTileLayers(group);
      expect(layer.getStyle()).to.equal(createDefaultStyle);
      await waitFor(() => errors.length > 0);
      expect(errors[0].message).to.contain('Invalid style');
    });

    it('sends the request headers for the style', async function () {
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        displayWebMapLink: true,
        getRequestHeaders: () => AUTH_HEADERS,
      });
      await getVectorTileLayers(group);
      const [request] = getStyleRequests();
      expect(request[1].headers).to.eql(AUTH_HEADERS);
    });

    it('shows a style asset requested through dataSources', async function () {
      const captured = [];
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        dataSources: ['style'],
        getSourceOptions: (type, options) => {
          captured.push({type, url: options.url});
          return options;
        },
      });
      const layers = await getVectorTileLayers(group);
      expect(layers).to.have.length(1);
      expect(layers[0].get('stac').rel).to.equal('pmtiles');
      expect(layers[0].get('stacStyle')).to.equal(
        group.getData().getAsset('style'),
      );
      expect(layers[0].getSource()).to.be.instanceOf(PMTilesVectorSource);
      expect(layers[0].get('mapbox-layers')).to.eql(['fill']);
      expect(captured[0]).to.eql({type: SourceType.PMTiles, url: PMTILES_URL});
    });

    it('applies a requested style to the layer of its requested data', async function () {
      const collection = createStyledCollection();
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        dataSources: ['style', collection.links.at(-1)],
      });
      const [layer] = await getStyledLayers(group);
      await group.updateLayers();
      const layers = group
        .getLayersArray()
        .filter((l) => l instanceof VectorTileLayer);
      expect(layers).to.eql([layer]);
      expect(layer.get('stac').rel).to.equal('pmtiles');
      expect(layer.get('stacStyle')).to.equal(
        group.getData().getAsset('style'),
      );
      expect(getStyleRequests()).to.have.length(1);
    });

    function addOtherStyle(collection) {
      collection.assets.other = {
        href: './styles/other.json',
        type: 'application/vnd.mapbox.style+json',
        roles: ['style'],
      };
      return collection;
    }

    it('reports the style asset that is applied automatically', async function () {
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        displayWebMapLink: true,
      });
      const [layer] = await getStyledLayers(group);
      expect(layer.get('stacStyle')).to.equal(
        group.getData().getAsset('style'),
      );
      expect(layer.get('stacDefaultStyle')).to.equal(
        group.getData().getAsset('style'),
      );
    });

    it('applies a requested style instead of the default style', async function () {
      const collection = addOtherStyle(createStyledCollection());
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        dataSources: [collection.links.at(-1), 'other'],
      });
      const [layer] = await getStyledLayers(group);
      expect(layer.get('mapbox-layers')).to.eql(['other']);
      expect(layer.get('stacStyle')).to.equal(
        group.getData().getAsset('other'),
      );
      expect(layer.get('stacDefaultStyle')).to.equal(
        group.getData().getAsset('style'),
      );
      expect(
        group.getLayersArray().filter((l) => l instanceof VectorTileLayer),
      ).to.have.length(1);
    });

    it('applies the last requested style that references the data', async function () {
      const collection = addOtherStyle(createStyledCollection());
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        dataSources: ['style', 'other'],
      });
      const [layer] = await getStyledLayers(group);
      expect(layer.get('mapbox-layers')).to.eql(['other']);
      expect(
        group.getLayersArray().filter((l) => l instanceof VectorTileLayer),
      ).to.have.length(1);
    });

    it('restores the default style when the requested style is removed', async function () {
      const collection = addOtherStyle(createStyledCollection());
      const link = collection.links.at(-1);
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        dataSources: [link, 'other'],
      });
      await getStyledLayers(group);
      await group.setDataSources([group.getDataSources()[0]]);
      const [layer] = await getStyledLayers(group);
      expect(layer.get('mapbox-layers')).to.eql(['fill']);
      expect(layer.get('stacStyle')).to.equal(
        group.getData().getAsset('style'),
      );
    });

    it('keeps the layer if the requested style is already applied', async function () {
      const collection = createStyledCollection();
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        dataSources: [collection.links.at(-1)],
      });
      const [layer] = await getStyledLayers(group);
      await group.setDataSources([group.getDataSources()[0], 'style']);
      const [kept] = await getStyledLayers(group);
      expect(kept).to.equal(layer);
    });

    function addSecondArchive(collection) {
      collection.links.push({
        rel: 'pmtiles',
        href: SECOND_PMTILES_URL,
        type: 'application/vnd.pmtiles',
      });
      const style = createStyle();
      style.sources.second = {
        type: 'vector',
        url: 'pmtiles://../second.pmtiles',
      };
      style.layers.push({
        id: 'second',
        type: 'line',
        source: 'second',
        'source-layer': 'second',
      });
      return style;
    }

    function getStyledLayersNow(group) {
      return group.getLayersArray().filter((l) => l.get('mapbox-layers'));
    }

    it('adds the data of a requested style in the drawing order of its sources', async function () {
      const collection = createStyledCollection();
      const style = addSecondArchive(collection);
      // The sources are listed in another order than the layers draw them
      style.sources = {second: style.sources.second, data: style.sources.data};
      styleBody = JSON.stringify(style);
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        dataSources: ['style'],
      });
      await waitFor(() => getStyledLayersNow(group).length === 2);
      expect(
        getStyledLayersNow(group).map((l) => l.get('mapbox-layers')),
      ).to.eql([['fill'], ['second']]);
    });

    it('shows the data of a kept style again that a removed style replaced', async function () {
      const collection = addOtherStyle(createStyledCollection());
      styleBody = JSON.stringify(addSecondArchive(collection));
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        dataSources: ['style', 'other'],
      });
      await waitFor(() => getStyledLayersNow(group).length === 2);
      await group.setDataSources(['style']);
      await waitFor(() => getStyledLayersNow(group).length === 2);
      const style = group.getData().getAsset('style');
      expect(getStyledLayersNow(group).map((l) => l.get('stacStyle'))).to.eql([
        style,
        style,
      ]);
    });

    it('restores the drawing order of a style after a removed style', async function () {
      const collection = addOtherStyle(createStyledCollection());
      styleBody = JSON.stringify(addSecondArchive(collection));
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        dataSources: ['style', 'other'],
      });
      await waitFor(() => getStyledLayersNow(group).length === 2);
      await group.setDataSources(['style']);
      await waitFor(() => getStyledLayersNow(group).length === 2);
      expect(
        getStyledLayersNow(group).map((l) => l.get('mapbox-layers')),
      ).to.eql([['fill'], ['second']]);
    });

    it('does not add a web map link twice that a requested style styles', async function () {
      const collection = createStyledCollection();
      collection.links.at(-1).id = 'tiles';
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        displayWebMapLink: ['tiles'],
        dataSources: ['style'],
      });
      await getStyledLayers(group);
      await group.updateLayers();
      await group.updateLayers();
      expect(
        group.getLayersArray().filter((l) => l instanceof VectorTileLayer),
      ).to.have.length(1);
    });

    it('removes the data that is only shown for a removed style', async function () {
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        dataSources: ['style'],
      });
      await getStyledLayers(group);
      await group.setDataSources([]);
      expect(
        group.getLayersArray().filter((l) => l instanceof VectorTileLayer),
      ).to.have.length(0);
    });

    async function getStyledLayers(group) {
      await waitFor(() =>
        group.getLayersArray().some((l) => l.get('mapbox-layers')),
      );
      return group.getLayersArray().filter((l) => l.get('mapbox-layers'));
    }

    function setStyleSource(source, layer = {}) {
      const style = createStyle();
      style.sources.data = source;
      Object.assign(style.layers[0], layer);
      styleBody = JSON.stringify(style);
    }

    it('matches style sources with plain URLs to PMTiles links', async function () {
      setStyleSource({type: 'vector', url: '../data.pmtiles'});
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        displayWebMapLink: true,
      });
      const [layer] = await getStyledLayers(group);
      expect(layer.getSource()).to.be.instanceOf(PMTilesVectorSource);
      expect(layer.get('mapbox-layers')).to.eql(['fill']);
    });

    it('shows style sources with plain URLs through dataSources', async function () {
      setStyleSource({type: 'vector', url: '../data.pmtiles'});
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        dataSources: ['style'],
      });
      const [layer] = await getStyledLayers(group);
      expect(layer.getSource()).to.be.instanceOf(PMTilesVectorSource);
    });

    it('skips style sources without a matching link or asset', async function () {
      const style = createStyle();
      style.sources.other = {
        type: 'vector',
        url: 'pmtiles://https://example.com/other.pmtiles',
      };
      style.layers.push({
        id: 'other',
        type: 'line',
        source: 'other',
        'source-layer': 'other',
      });
      styleBody = JSON.stringify(style);
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        dataSources: ['style'],
      });
      const errors = collectErrors(group);
      const layers = await getStyledLayers(group);
      expect(layers.map((l) => l.get('mapbox-layers'))).to.eql([['fill']]);
      expect(errors).to.have.length(0);
      const urls = fetchStub.mock.calls.map(([input]) =>
        typeof input === 'string' ? input : input.url,
      );
      expect(urls).not.to.contain('https://example.com/other.pmtiles');
    });

    it('applies styles to vector TileJSON links', async function () {
      setStyleSource({type: 'vector', url: '../tiles.json'});
      const collection = createStyledCollection();
      collection.links = collection.links.filter((l) => l.rel !== 'pmtiles');
      collection.links.push({
        rel: 'tilejson',
        href: TILEJSON_URL,
        type: 'application/json',
      });
      const group = new STAC({
        data: collection,
        url: COLLECTION_URL,
        displayWebMapLink: true,
      });
      const [layer] = await getStyledLayers(group);
      expect(layer).to.be.instanceOf(VectorTileLayer);
      expect(layer.getSource()).not.to.be.instanceOf(PMTilesVectorSource);
      expect(layer.get('mapbox-layers')).to.eql(['fill']);
    });

    function createGeoJsonCollection() {
      setStyleSource(
        {type: 'geojson', data: '../data.geojson'},
        {'source-layer': undefined},
      );
      const collection = createStyledCollection();
      collection.assets.data = {
        href: './data.geojson',
        type: 'application/geo+json',
        roles: ['data'],
      };
      return collection;
    }

    it('applies styles to GeoJSON assets', async function () {
      const group = new STAC({
        data: createGeoJsonCollection(),
        url: COLLECTION_URL,
        dataSources: ['data'],
      });
      const [layer] = await getStyledLayers(group);
      expect(layer).to.be.instanceOf(VectorLayer);
      expect(layer.get('stac')).to.equal(group.getData().getAsset('data'));
      expect(layer.get('mapbox-layers')).to.eql(['fill']);
    });

    it('keeps the GeoJSON style from getLayerOptions', async function () {
      const style = () => null;
      const group = new STAC({
        data: createGeoJsonCollection(),
        url: COLLECTION_URL,
        dataSources: ['data'],
        getLayerOptions: (type, options) =>
          type === LayerType.Vector ? Object.assign(options, {style}) : options,
      });
      const dataLayer = () =>
        group
          .getLayersArray()
          .find((l) => l.get('stac') === group.getData().getAsset('data'));
      await waitFor(() => dataLayer());
      expect(dataLayer().getStyle()).to.equal(style);
      expect(getStyleRequests()).to.have.length(0);
    });

    it('shows GeoJSON sources of a style asset', async function () {
      const group = new STAC({
        data: createGeoJsonCollection(),
        url: COLLECTION_URL,
        dataSources: ['style'],
      });
      const [layer] = await getStyledLayers(group);
      expect(layer).to.be.instanceOf(VectorLayer);
      expect(layer.get('stac')).to.equal(group.getData().getAsset('data'));
      expect(layer.get('stacStyle')).to.equal(
        group.getData().getAsset('style'),
      );
      expect(layer.get('mapbox-layers')).to.eql(['fill']);
    });

    it('aborts the style request when the layer is disposed', async function () {
      let signal;
      fetchStub.mockImplementation((input, init) => {
        signal = init?.signal;
        return new Promise(() => {});
      });
      const group = new STAC({
        data: createStyledCollection(),
        url: COLLECTION_URL,
        dataSources: ['style'],
      });
      await waitFor(() => signal);
      group.dispose();
      expect(signal.aborted).to.equal(true);
    });
  });
});
