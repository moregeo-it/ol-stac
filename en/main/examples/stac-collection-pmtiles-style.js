import { h as fromLonLat, l as WebGLTileLayer, m as View, s as OSM, t as STACLayer, u as Map } from "./common.js";
// examples/stac-collection-pmtiles-style.js
var url = "https://data.source.coop/cholmes/trimet/district-boundary/collection.json";
var modes = {
	automatic: { displayWebMapLink: "pmtiles" },
	context: { dataSources: ["style-context"] },
	outline: { dataSources: ["style-outline"] },
	none: {
		displayWebMapLink: "pmtiles",
		applyStyles: false
	}
};
function createLayer(mode) {
	return new STACLayer(Object.assign({
		url,
		displayFootprint: false
	}, modes[mode]));
}
var background = new WebGLTileLayer({ source: new OSM() });
var layer = createLayer("automatic");
var map = new Map({
	target: "map",
	layers: [background, layer],
	view: new View({
		center: fromLonLat([-122.7, 45.46]),
		zoom: 9
	})
});
document.getElementById("mode").addEventListener("change", (event) => {
	map.removeLayer(layer);
	layer.dispose();
	layer = createLayer(
		/** @type {HTMLSelectElement} */
		event.target.value
	);
	map.addLayer(layer);
});

//# sourceMappingURL=stac-collection-pmtiles-style.js.map