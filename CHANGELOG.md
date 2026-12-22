# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Implement support for FlatGeobuf visualization (`application/vnd.fgb`), loads features for the visible map extent
  through HTTP range requests in a web worker, limited by the new `flatGeobufMaxFeatures` option and the
  amount of data transferred per view. Handles very large files (verified with 12 GB /
  11 million features) by estimating the number of features in the view from the spatial index and deferring
  loading until sufficiently zoomed in, and never loads the same area twice
- Views with too many features or too much data to load show where the data is, as cluster markers with the number of features,
  as a heatmap or as samples of the features (new option `vectorOverview`)
- Event `loadlimit` reports why the data of a view isn't loaded
- Loaders `createFlatGeobufLoader` and `RangeLoader` (for vector files that are read through HTTP range requests) to use them without STAC with a vector source
- Experimental support for vector features in GeoPackage assets (`application/geopackage+sqlite3`), read through
  HTTP range requests like FlatGeobuf, but only shown if requested through `dataSources`, never by default
- Loader `createGeoPackageLoader` to use GeoPackages without STAC with a vector source

## [1.10.0] - 2026-12-27

### Added

- Support for Mapbox/MapLibre GL style assets (`application/vnd.mapbox.style+json`):
  Styles that reference a shown PMTiles or TileJSON web map link or GeoJSON asset are applied automatically
  (option `applyStyles`), and style assets requested through `dataSources` replace the style of the data they reference
- Option `styleWebfonts` to load the web fonts that style assets use

### Changed

- `getRequestUrl` is called for each tile URL once the placeholders are filled instead of for tile URL templates
  (XYZ web map links, TileJSON, WMTS and `buildTileUrlTemplate`). `getSourceOptions` receives the templates unchanged.

### Deprecated

- The third argument `isTemplate` of `getRequestUrl` is always `false` and will be removed in 2.0.0

### Fixed

- Relative URLs in web map links (e.g. PMTiles and XYZ) are resolved against the STAC entity instead of the page

## [1.9.1] - 2026-12-11

### Fixed

- TileJSON links for vector tiles are shown as vector tile layers instead of being requested as images
- Classified GeoTIFFs use nearest-neighbor resampling, so that no gaps appear between classes
- PMTiles raster layers repeat across the antimeridian like other layers
- GeoTIFF and GeoZarr layers and preview images repeat across the antimeridian (requires OpenLayers > 10.11.0)

## [1.9.0] - 2026-11-06

### Added

- Option `dataSources` and the methods `setDataSources` and `getDataSources` to show assets and web map links
  together, in the given order
- The error for assets that exceed `maxDisplayPixels` (`DisplayLimitError`) provides the rejected asset in `asset`

### Changed

- Changing the data sources keeps the layers of the data sources that are still shown instead of reloading them.
  Data sources are identified by object, so pass the same objects (or asset keys) again to keep their layers.
- `updateLayers` runs one update after another instead of running them in parallel
- Layers that are no longer shown are disposed to release their resources (e.g. WebGL contexts)

### Deprecated

- Option `assets` and the methods `setAssets` and `getAssets`, use `dataSources`, `setDataSources` and `getDataSources` instead

### Fixed

- Multiple assets are rendered in the given order instead of the order in which they finish loading
- An empty list of assets shows no asset instead of the default visualization, as documented

## [1.8.1] - 2026-11-02

### Added

- `getExtent` returns the bounds of the shown PMTiles, TileJSON and WMTS web map links
  for STAC entities without spatial extent (e.g. catalogs)
- Layers for assets (GeoTIFF, GeoZarr, GeoJSON, preview images, tile server) show the attribution
  of the asset or its STAC entity

### Fixed

- STAC entities without spatial extent (e.g. catalogs with web map links):
  - The events `layersready`, `sourceready` and `error` are emitted, also if nothing can be shown
    (e.g. a web map link fails to load)
  - `isEmpty` returns `false` if a layer is shown
- `isEmpty` takes into account whether the children show something (e.g. only hidden footprints)
- `getAttributions` returns the attribution of the STAC entity instead of throwing an error or returning an empty list
- TileJSON manifests provided through `getSourceOptions` are used instead of the manifest that the web map link points to

## [1.8.0] - 2026-11-01

### Added

- GeoZarr layers apply the nodata values from STAC and the render extension

### Changed

- Render extension support follows the current draft of the extension:
  - Renders only apply if their `assets` field only lists the asset
  - Bands are selected through `bidx` (1-based indices or band names) instead of `bands`
  - The `nodata` of a render overrides the nodata values from STAC
  - `rescale` applies per band, also for GeoTIFF layers
  - `colormap` only applies if a single band is shown and takes precedence over `colormap_name`
  - Renders with an `expression` of any type are ignored
  - Renders that only select bands or set nodata keep the default visualization (e.g. classification colors)

### Fixed

- GeoZarr datacubes use the metadata of their bands for styling and recognize the STAC band names
  in band selections, renders and for the RGB detection

## [1.7.1] - 2026-10-05

### Fixed

- `getWebMapLinks` (and thus the automatic web map link selection) excludes links that are not accessible through HTTP(S).
  - Can be disabled through the new `httpOnly` parameter
  - Links provided explicitly through `displayWebMapLink` are not affected.
- Children inherit the options `maxDisplayPixels`, `getSourceOptions`, `getLayerOptions`, `getRequestHeaders`,
  `getRequestUrl` and `httpRequestFn` from their parent layer (can be overridden through `childrenOptions`),
  so that e.g. authentication also applies to children.

## [1.7.0] - 2026-09-04

### Added

- New `getWebMapLinks` utility function
- The `getRequestUrl` function receives a third argument `isTemplate` that indicates whether
  the given URL is a tile URL template (from XYZ web map links, TileJSON manifests,
  WMTS links (`uriTemplate`) and capabilities, or `buildTileUrlTemplate`), so that consumers
  can preserve the placeholders such as `{z}/{x}/{y}` when rewriting the URL.

### Changed

- Modernized the development tooling to match OpenLayers: vite (examples) instead of webpack, vitest with Playwright (tests) instead of karma/mocha, and upgraded eslint 10, TypeScript 6 and related dev dependencies. No changes to the published package.
- Documented that a `getRequestUrl` function must not percent-encode URL template placeholders such as `{z}/{x}/{y}`.

### Fixed

- A footprint that can't be converted to GeoJSON no longer breaks the whole layer; an `error` event is dispatched instead.
- WMTS tile URLs derived from the capabilities document (when the link has no `uriTemplate`) are also rewritten via `getRequestUrl`
- WMTS layers are skipped as intended when a `uriTemplate` variable has no usable value, instead of requesting tiles with the placeholder left in the URL

## [1.6.0] - 2026-08-13

### Added

- Support for rendering generic Zarr datacubes, not just Web-Optimized Zarr (WOZ)
- Add `getLayerOptions` option to customize the options of the individual layers that are created for assets and links, e.g. to apply a style to a GeoTIFF or GeoZarr layer.
- Add examples for computing an NDVI visualization for a GeoZarr datacube via `getLayerOptions` and header-based authentication
- Add `getRequestHeaders` option to attach HTTP headers (e.g. for authentication) to the requests made by the layer.
  Errors from image/tile requests with headers are reported through the layer's `error` event.
- Add `getRequestUrl` option to rewrite URLs before requests are made or sources are created, e.g. to append query parameters for authentication.
- Add `geozarr-datacube` example that visualizes a variety of real-world Zarr datacubes through STAC metadata.
- Add `defaultColormap` option and `setDefaultColormap` method to color continuous single-band data
  with a colormap (instead of grayscale) when neither the STAC metadata nor the `style` option define a coloring.

### Changed

- All Zarr assets are considered for the default visualization, not only WOZ.
  Non-WOZ assets are only shown automatically when the STAC metadata declares what to render.
- Slightly adapted default visualization for raster assets
- Partial support for the render extension
- GeoTIFF and Zarr assets whose coarsest resolution level exceeds the new `maxDisplayPixels` option
  (default: 16 megapixels) are skipped for the default visualization, as displaying them requires
  excessive tile loads. When such an asset is selected explicitly, an error is reported through
  the `error` event, or the asset is rendered through the tile server if one is configured
  (`buildTileUrlTemplate` with `useTileLayerAsFallback`). Raise the limit (e.g. to `Infinity`) to
  display such assets anyway. The reported error can be detected through its name, `DisplayLimitError`.
- Header-based authentication (`getRequestHeaders`) and URL rewriting (`getRequestUrl`) also apply to all requests made by the GeoZarr source.
- The TileJSON manifest is loaded through the new request function and passed to the source, unless the `jsonp` or `tileJSON` source options are set.
- `getSourceOptions` is called with `SourceType.PMTiles` before the PMTiles tile type is sniffed, so that URL
  rewrites (e.g. signed URLs) apply to all PMTiles requests.
- The default `httpRequestFn` passes the STAC Asset or Link a request is made for to `getRequestHeaders`;
  custom `httpRequestFn` implementations receive it as an optional third parameter.

### Deprecated

- `SourceType.PMTilesRaster` and `SourceType.PMTilesVector` — use `SourceType.PMTiles` instead.
  Callbacks that leave the options unchanged for `SourceType.PMTiles` are still called with the
  deprecated values after the tile type is known; this fallback will be removed in 2.0.0.

### Fixes

- Fix the automatic projection lookup
- Fix antimeridian handling, which resulted in polygons not showing in certain cases

## [1.5.1] - 2026-07-20

- `getExtent` and `isEmpty` handle bounding boxes that cross the antimeridian (west > east) so that maps zoom to the correct region
- Add `toContinuousBBox` and `toOlExtent` helpers so that consumers can convert STAC bounding boxes into continuous OpenLayers extents

## [1.5.0] - 2026-07-13

- Alternate assets are considered as candidates for the preview image and the GeoTiff/GeoZarr visualization if the original asset can't be accessed via HTTP(S)
- Footprints that cross the antimeridian are split into multi-geometries so that they render correctly on the map
- Add example for a STAC Item crossing the antimeridian
- Update stac-js to v0.5.0

## [1.4.0] - 2026-05-04

- Only visualize Web-Optimized Zarr, not normal Zarr
- Prefer loading WOZ/COG over Web Map Links

## [1.3.0] - 2026-04-17

- Support for WKT2 and PROJJSON (`proj:wkt2` and `proj:projjson`)
- Removed GeoTIFF source and `loadProjection` helper in favor of ol
- Render GeoTiffs better based on statistical values
- Better per-band Visualization of GeoTiffs
- Add `style` option / `setStyle` method to configure styling of GeoTiffs and GeoZarrs
- Recommend usage of ol >= 10.9.0, require ol >= 9.0.0
- Update stac-js
- Fix examples

## [1.2.0] - 2026-03-13

- Support for `classification:classes`
- Limit upper ol version to (< 10.8.0) until we can remove the GeoTIFF.js
- Update stac-js
- Fix examples

## [1.1.1] - 2026-03-06

- Updated dependencies
- Fixes for CI and examples

## [1.1.0] - 2025-11-27

- Implement WMTS REST request encoding
- Fix issues with loading missing projections (adds the `GeoTIFF.js` source from ol temporarily)
- Use `fromProjectionCode` for loading projections (and fall back to `fromEPSGCode`)
- Support the visualization of Collections as children

## [1.0.5] - 2025-09-16

- Improve default visualization of COGs with multiple bands and min/max/nodata values per band

## [1.0.4] - 2025-09-12

- Avoid duplicate updating of layers
- Allow manual update of layers
- Flag to omit events

## [1.0.3] - 2025-08-12

- Avoid duplicate layers on first load
- Make WMTS handling more robust

## [1.0.2] - 2025-07-12

- Set `convertToRGB` option for GeoTIFF sources to `auto`

## [1.0.1] - 2025-07-09

- Only use the `url` option for non-stac-js objects
- Fix clipping outside of bbox

## [1.0.0] - 2025-07-05

- `childrenOptions` get lost when using `setChildren`
- Fixed various examples
- Updated ol-pmtiles and stac-js

## [1.0.0-rc.10] - 2025-03-06

- `getStacObjectsForEvent`: Detection works correctly for polygons without a fill

## [1.0.0-rc.9] - 2025-02-14

- Pass `useTileLayerAsFallback` and `buildTileUrlTemplate` options to the layer of childrens

## [1.0.0-rc.8] - 2025-02-03

- `getExtent`: Compute extent correctly when children are provided but no parent
- `buildTileUrlTemplate` supports async functions

## [1.0.0-rc.7] - 2025-01-29

- Parameter to retrieve the features through `getStacObjectsForEvent`
- Parameter to set the hit tolerance for `getStacObjectsForEvent`
- Properly visualize (GeoJSON) points and multi-points
- Don't import from barrel files, see <https://github.com/openlayers/openlayers/issues/16461>

## [1.0.0-rc.6] - 2025-01-28

- Fix adding children through `setChildren`

## [1.0.0-rc.5] - 2025-01-27

- Fix `isEmpty`

## [1.0.0-rc.4] - 2025-01-27

- Fix GeoJSON coordinates before projection
- Ensure bounding boxes are valid
- STAC Collection with Items example shows all items correctly
- Support for visualizing Items that implement the label extension (vector only)

## [1.0.0-rc.3] - 2025-01-26

- Support visualizing GeoJSON
- Replaced event `assetsready` with `layersready`
- Add methods `isEmpty`
- Make events always fire the earliest after the contstructor has been executed

## [1.0.0-rc.2] - 2025-01-25

- Fix setting the `stac` property for children
- Allow to set specific options for children
- Update stac-js to only return 2D bounding boxes
- Better prioritize what is shown from user input or by default

## [1.0.0-rc.1] - 2025-01-25

- Add `disableMigration` option
- Only show preview image if a single bbox is given
- Set `stac` property for the layer group
- Don't add children multiple times on subsequent `setChildren` calls

## [1.0.0-beta.12] - 2025-01-24

- STAC 1.1 support
- Handling of default GeoTiff and previews improved
- `displayPreview` and `displayOverview` have no influence on setting specific assets via `assets`
- Fallback mechanism to tile servers improved
- Doesn't filter previews with additional role `example` by default
- Fix PMTiles CORS errors in examples

## [1.0.0-beta.11] - 2025-01-23

- Allow to pass in children that are visualized as part of the Catalog/Collection
- Added parameter to `getStacObjectsForEvent` to exclude a STAC entity
- Default stroke width for children is 2 instead of 1
- Added methods `getChildren` and `setChildren`
- Added example that shows a collection with its children
- Add `getAttirbutions` to get attribution from STAC entity

## [1.0.0-beta.10] - 2024-04-10

- Correctly create WMS links if styles and/or layers are not provided

## [1.0.0-beta.9] - 2024-03-08

- Allow a list of web map links to be shown through the `displayWebMapLink` option,
  which includes selecting links by id.
- Require ol >= 7.5.2 (before: >= 7.0.0)

## [1.0.0-beta.8] - 2024-01-30

- Fixes the broken 1.0.0-beta.7 release
- Update stac-js dependency to 0.0.9

## [1.0.0-beta.7] - 2024-01-26

- Added an option to hide footprints (geometry/bounding box) by default
- Added support for image formats in WMS and WMTS
- Expose `SourceType` as public API
- Removed note about Firefox issues in the examples

## [1.0.0-beta.6] - 2023-08-28

- OpenLayers is now a peer dependency
- Add support for PMTiles (via Web Map Links extension)
- New general purpose option `getSourceOptions(type, options, ref)` to customize source options.
  It also applies to all web-map-link source options now.
  It replaces:
  - `getGeoTIFFSourceOptions(options, ref)`
  - `getImageStaticSourceOptions(options, ref)`
  - `getXYZSourceOptions(options, ref)`

- Added `SourceType` enum for `getSourceOptions`

## [1.0.0-beta.5] - 2023-08-23

- Don't enforce the nodata value to be `NaN` if not present in STAC metadata

## [1.0.0-beta.4] - 2023-08-22

- Fix the default entry point (you can now really use `import STAC from 'ol-stac';`)

## [1.0.0-beta.3] - 2023-08-22

- Pass `properties` option to the LayerGroup.

## [1.0.0-beta.2] - 2023-08-22

- Move the `stacUtils.js` from `ol/layer` to `ol-stac/utils.js`
- Provide a default entry point (you can now use `import STAC from 'ol-stac';`)
- Documentation improvements

## [1.0.0-beta.1] - 2023-08-22

- First release

[Unreleased]: <https://github.com/moregeo-it/ol-stac/compare/v1.10.0...HEAD>
[1.10.0]: <https://github.com/moregeo-it/ol-stac/compare/v1.9.1...v1.10.0>
[1.9.1]: <https://github.com/moregeo-it/ol-stac/compare/v1.9.0...v1.9.1>
[1.9.0]: <https://github.com/moregeo-it/ol-stac/compare/v1.8.1...v1.9.0>
[1.8.1]: <https://github.com/moregeo-it/ol-stac/compare/v1.8.0...v1.8.1>
[1.8.0]: <https://github.com/moregeo-it/ol-stac/compare/v1.7.1...v1.8.0>
[1.7.1]: <https://github.com/moregeo-it/ol-stac/compare/v1.7.0...v1.7.1>
[1.7.0]: <https://github.com/moregeo-it/ol-stac/compare/v1.6.0...v1.7.0>
[1.6.0]: <https://github.com/moregeo-it/ol-stac/compare/v1.5.1...v1.6.0>
[1.5.1]: <https://github.com/moregeo-it/ol-stac/compare/v1.5.0...v1.5.1>
[1.5.0]: <https://github.com/moregeo-it/ol-stac/compare/v1.4.0...v1.5.0>
[1.4.0]: <https://github.com/moregeo-it/ol-stac/compare/v1.3.0...v1.4.0>
[1.3.0]: <https://github.com/moregeo-it/ol-stac/compare/v1.2.0...v1.3.0>
[1.2.0]: <https://github.com/moregeo-it/ol-stac/compare/v1.1.1...v1.2.0>
[1.1.1]: <https://github.com/moregeo-it/ol-stac/compare/v1.1.0...v1.1.1>
[1.1.0]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.5...v1.1.0>
[1.0.5]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.4...v1.0.5>
[1.0.4]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.3...v1.0.4>
[1.0.3]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.2...v1.0.3>
[1.0.2]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.1...v1.0.2>
[1.0.1]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0...v1.0.1>
[1.0.0]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-rc.10...v1.0.0>
[1.0.0-rc.10]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-rc.9...v1.0.0-rc.10>
[1.0.0-rc.9]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-rc.8...v1.0.0-rc.9>
[1.0.0-rc.8]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-rc.7...v1.0.0-rc.8>
[1.0.0-rc.7]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-rc.6...v1.0.0-rc.7>
[1.0.0-rc.6]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-rc.5...v1.0.0-rc.6>
[1.0.0-rc.5]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-rc.4...v1.0.0-rc.5>
[1.0.0-rc.4]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-rc.3...v1.0.0-rc.4>
[1.0.0-rc.3]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-rc.2...v1.0.0-rc.3>
[1.0.0-rc.2]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-rc.1...v1.0.0-rc.2>
[1.0.0-rc.1]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.12...v1.0.0-rc.1>
[1.0.0-beta.12]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.11...v1.0.0-beta.12>
[1.0.0-beta.11]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.10...v1.0.0-beta.11>
[1.0.0-beta.10]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.9...v1.0.0-beta.10>
[1.0.0-beta.9]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.8...v1.0.0-beta.9>
[1.0.0-beta.8]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.7...v1.0.0-beta.8>
[1.0.0-beta.7]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.6...v1.0.0-beta.7>
[1.0.0-beta.6]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.5...v1.0.0-beta.6>
[1.0.0-beta.5]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.4...v1.0.0-beta.5>
[1.0.0-beta.4]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.3...v1.0.0-beta.4>
[1.0.0-beta.3]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.2...v1.0.0-beta.3>
[1.0.0-beta.2]: <https://github.com/moregeo-it/ol-stac/compare/v1.0.0-beta.1...v1.0.0-beta.2>
[1.0.0-beta.1]: <https://github.com/moregeo-it/ol-stac/tree/v1.0.0-beta.1>
