import { c as register, l as WebGLTileLayer, m as View, o as proj4, s as OSM, t as STACLayer, u as Map } from "./common.js";
// examples/stac-collection-tilejson-raster.js
register(proj4);
var layer = new STACLayer({
	displayWebMapLink: "tilejson",
	data: {
		"stac_version": "1.1.0",
		"stac_extensions": ["https://stac-extensions.github.io/web-map-links/v1.2.0/schema.json"],
		"type": "Collection",
		"id": "sentinel-2-tci",
		"description": "Sentinel-2 L2A true color image, served as raster tiles by TiTiler.",
		"license": "proprietary",
		"attribution": "Contains modified Copernicus Sentinel data 2020",
		"extent": {
			"spatial": { "bbox": [[
				33,
				16.19,
				34.03,
				17.18
			]] },
			"temporal": { "interval": [["2020-07-01T00:00:00Z", "2020-07-01T23:59:59Z"]] }
		},
		"links": [{
			"href": `https://titiler.xyz/cog/WebMercatorQuad/tilejson.json?tilesize=256&url=${encodeURIComponent("https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/36/Q/WD/2020/7/S2A_36QWD_20200701_0_L2A/TCI.tif")}`,
			"rel": "tilejson",
			"type": "application/json",
			"title": "True color"
		}]
	}
});
var background = new WebGLTileLayer({ source: new OSM() });
var map = new Map({
	target: "map",
	layers: [background, layer],
	view: new View({
		center: [0, 0],
		zoom: 0
	})
});
layer.on("sourceready", () => {
	map.getView().fit(layer.getExtent());
});

//# sourceMappingURL=stac-collection-tilejson-raster.js.map