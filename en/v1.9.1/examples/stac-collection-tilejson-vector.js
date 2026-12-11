import { c as register, d as Style, f as Stroke, l as WebGLTileLayer, m as View, n as LayerType, o as proj4, p as Fill, s as OSM, t as STACLayer, u as Map } from "./common.js";
// examples/stac-collection-tilejson-vector.js
register(proj4);
var countryStyle = new Style({
	fill: new Fill({ color: "rgba(0, 102, 204, 0.3)" }),
	stroke: new Stroke({
		color: "#003366",
		width: 1
	})
});
var layer = new STACLayer({
	displayWebMapLink: "tilejson",
	displayFootprint: false,
	getLayerOptions(type, options) {
		if (type === LayerType.VectorTile) options.style = (feature) => feature.get("layer") === "countries" ? countryStyle : void 0;
		return options;
	},
	data: {
		"stac_version": "1.1.0",
		"stac_extensions": ["https://stac-extensions.github.io/web-map-links/v1.2.0/schema.json"],
		"type": "Collection",
		"id": "maplibre-demotiles",
		"description": "Country polygons from Natural Earth as vector tiles, provided by the MapLibre demo tiles.",
		"license": "BSD-3-Clause",
		"attribution": "MapLibre, Natural Earth",
		"extent": {
			"spatial": { "bbox": [[
				-180,
				-85.05,
				180,
				85.05
			]] },
			"temporal": { "interval": [[null, null]] }
		},
		"links": [{
			"href": "https://demotiles.maplibre.org/tiles/tiles.json",
			"rel": "tilejson",
			"type": "application/json",
			"title": "Countries"
		}]
	}
});
var background = new WebGLTileLayer({ source: new OSM() });
new Map({
	target: "map",
	layers: [background, layer],
	view: new View({
		center: [0, 0],
		zoom: 2
	})
});

//# sourceMappingURL=stac-collection-tilejson-vector.js.map