/**
 * @module ol/layer/overview
 */
import {getCenter, getHeight, getWidth} from 'ol/extent.js';
import Point from 'ol/geom/Point.js';
import HeatmapLayer from 'ol/layer/Heatmap.js';
import VectorLayer from 'ol/layer/Vector.js';
import Cluster from 'ol/source/Cluster.js';
import VectorSource from 'ol/source/Vector.js';
import Circle from 'ol/style/Circle.js';
import Fill from 'ol/style/Fill.js';
import Stroke from 'ol/style/Stroke.js';
import Style from 'ol/style/Style.js';
import Text from 'ol/style/Text.js';

const MIN_HEATMAP_WEIGHT = 0.3;
const MAX_HEATMAP_WEIGHT = 0.8;

/**
 * How views with too many features or too much data to load are shown:
 * `clusters` as markers with the number of features, `heatmap` as a heatmap of the
 * number of features, `none` (or `0`) not at all. A number shows up to this number of the
 * features as samples (one per cell of the spatial index, see `RangeLoader#getSamples` for the costs).
 * @typedef {'clusters'|'heatmap'|'none'|number} OverviewMode
 */

/**
 * @typedef {Object} Options
 * @property {OverviewMode} [mode='clusters'] The mode.
 * @property {string} [color='#ff9933'] The color of the cluster markers.
 * @property {number} [distance=48] The minimum distance between cluster markers in pixels.
 * @property {import("ol/style/Style.js").StyleLike} [style] The style for samples.
 */

/**
 * Formats a number of features for a cluster marker, e.g. `12k`.
 * @param {number} count The number.
 * @param {boolean} [exact] Whether the number is exact.
 * @return {string} The label.
 * @api
 */
export function formatCount(count, exact = true) {
  let label;
  if (count < 1000) {
    label = String(Math.round(count));
  } else {
    /** @type {Array<[number, string]>} */
    const units = [
      [1e9, 'G'],
      [1e6, 'M'],
      [1e3, 'k'],
    ];
    const [size, unit] = units.find(([s]) => count >= s);
    const value = count / size;
    label = (value < 10 ? value.toFixed(1) : Math.round(value).toString())
      .replace(/\.0$/, '')
      .concat(unit);
  }
  return exact ? label : `~${label}`;
}

/**
 * @param {string} color The color.
 * @return {function(import("ol/Feature.js").FeatureLike):Style} The style function for cluster markers.
 */
function createClusterStyle(color) {
  /**
   * @type {Map<string, Style>}
   */
  const styles = new Map();
  return (cluster) => {
    let count = 0;
    let exact = true;
    for (const member of cluster.get('features')) {
      count += member.get('count');
      exact = exact && member.get('exact');
    }
    const label = formatCount(count, exact);
    const radius = Math.min(
      32,
      Math.round(10 + 3 * Math.log10(Math.max(1, count))),
    );
    const key = `${label}|${radius}`;
    let style = styles.get(key);
    if (!style) {
      style = new Style({
        image: new Circle({
          radius,
          fill: new Fill({color}),
          stroke: new Stroke({color: '#ffffff', width: 2}),
        }),
        text: new Text({
          text: label,
          font: 'bold 11px sans-serif',
          fill: new Fill({color: '#ffffff'}),
          stroke: new Stroke({color: 'rgba(0, 0, 0, 0.6)', width: 3}),
        }),
      });
      styles.set(key, style);
    }
    return style;
  };
}

/**
 * Draws features that are smaller than a few pixels as dots, so that samples
 * of small features are visible at low zoom levels.
 * @param {import("ol/style/Style.js").StyleLike|undefined} style The style of the features.
 * @param {string} color The color of the dots.
 * @return {import("ol/style/Style.js").StyleFunction} The style function.
 */
function createSampleStyle(style, color) {
  const dot = new Style({
    image: new Circle({
      radius: 5,
      fill: new Fill({color}),
      // Dark, as base maps often have lines in similar colors
      stroke: new Stroke({color: '#333333', width: 1.5}),
    }),
    geometry: (feature) => {
      const geometry = feature.getGeometry();
      return geometry ? new Point(getCenter(geometry.getExtent())) : undefined;
    },
  });
  const outline = new Style({stroke: new Stroke({color, width: 2})});
  return (feature, resolution) => {
    const extent = feature.getGeometry()?.getExtent();
    if (
      !extent ||
      Math.max(getWidth(extent), getHeight(extent)) / resolution < 6
    ) {
      return dot;
    }
    if (typeof style === 'function') {
      return style(feature, resolution);
    }
    return style || outline;
  };
}

/**
 * Creates a layer that shows where the data of a range loader is (see
 * `getOverviewFeatures` in `ol/featureloader/RangeLoader`), while the current view has too
 * many features to load or the data can't be loaded without spatial index.
 * The layer follows the view: cluster markers combine nearby cells and show the number
 * of features in them, the heatmap is scaled to the cells in the view, and samples are
 * read for each view.
 * @param {import("../featureloader/RangeLoader.js").default} loader The loader.
 * @param {Options} [options] Options.
 * @return {VectorLayer|HeatmapLayer} The layer.
 * @api
 */
export function createOverviewLayer(loader, options = {}) {
  const mode = options.mode ?? 'clusters';
  const samples = typeof mode === 'number' ? Math.max(0, Math.floor(mode)) : 0;
  const target = new VectorSource();
  /** @type {VectorLayer|HeatmapLayer} */
  let layer;
  if (mode === 'heatmap') {
    layer = new HeatmapLayer({
      source: target,
      weight: 'weight',
      // Follows the size of the cells, so that the heatmap adapts to the view
      radius: ['clamp', ['/', ['get', 'radius'], ['resolution']], 6, 24],
      blur: 12,
    });
  } else if (samples > 0) {
    layer = new VectorLayer({
      source: target,
      style: createSampleStyle(options.style, options.color || '#ff9933'),
    });
  } else {
    layer = new VectorLayer({
      source: new Cluster({source: target, distance: options.distance ?? 48}),
      style: createClusterStyle(options.color || '#ff9933'),
    });
  }
  layer.setOpacity(0.85);
  layer.setVisible(false);
  layer.set('overview', true);

  let revision = -1;
  /** @type {AbortController|null} */
  let controller = null;
  const update = () => {
    const limit = loader.getLimit();
    const visible = mode !== 'none' && mode !== 0 && !!limit;
    layer.setVisible(visible);
    const projection = loader.getViewProjection();
    if (!visible || !projection || revision === loader.getOverviewRevision()) {
      return;
    }
    revision = loader.getOverviewRevision();
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    const features =
      samples > 0
        ? loader.getSamples(samples, signal)
        : loader.getOverviewFeatures(projection);
    features
      .then((list) => {
        if (signal.aborted) {
          return;
        }
        if (mode === 'heatmap') {
          // The density of the features, as the cells of a level often have the same number of features
          const densities = list.map((f) => {
            const [minX, minY, maxX, maxY] = f.get('extent');
            const area = Math.max((maxX - minX) * (maxY - minY), 1e-9);
            return f.get('count') / area;
          });
          // Ranks instead of the densities, which differ by orders of magnitude,
          // so that all cells with features stay visible
          const levels = Array.from(new Set(densities)).sort((a, b) => a - b);
          const steps = Math.max(1, levels.length - 1);
          list.forEach((f, i) => {
            const rank = levels.indexOf(densities[i]) / steps;
            f.set(
              'weight',
              MIN_HEATMAP_WEIGHT +
                (MAX_HEATMAP_WEIGHT - MIN_HEATMAP_WEIGHT) * rank,
            );
          });
        }
        target.clear(true);
        target.addFeatures(list);
      })
      .catch(() => {});
  };
  loader.on('change', update);
  return layer;
}
