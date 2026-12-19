/**
 * @module ol/layer/overview
 */
import HeatmapLayer from 'ol/layer/Heatmap.js';
import VectorLayer from 'ol/layer/Vector.js';
import Cluster from 'ol/source/Cluster.js';
import VectorSource from 'ol/source/Vector.js';
import Circle from 'ol/style/Circle.js';
import Fill from 'ol/style/Fill.js';
import Stroke from 'ol/style/Stroke.js';
import Style from 'ol/style/Style.js';
import Text from 'ol/style/Text.js';

/**
 * How views with too many features to load are shown:
 * `clusters` as markers with the number of features, `heatmap` as a heatmap of the
 * number of features, `none` not at all.
 * @typedef {'clusters'|'heatmap'|'none'} OverviewMode
 */

/**
 * @typedef {Object} Options
 * @property {OverviewMode} [mode='clusters'] The mode.
 * @property {string} [color='#ff9933'] The color of the cluster markers.
 * @property {number} [distance=48] The minimum distance between cluster markers in pixels.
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
 * Creates a layer that shows where the data of a range vector source is (see
 * `getOverview` in `ol/source/RangeVector`), while the current view has too
 * many features to load or the data can't be loaded without spatial index.
 * Cluster markers combine nearby cells and show the number of features in them.
 * @param {import("../source/RangeVector.js").default} source The source.
 * @param {Options} [options] Options.
 * @return {VectorLayer|HeatmapLayer} The layer.
 * @api
 */
export function createOverviewLayer(source, options = {}) {
  const color = options.color || '#ff9933';
  const cells = new VectorSource();
  let maxCount = 1;
  /**
   * @type {Map<string, Style>}
   */
  const styles = new Map();
  /**
   * @param {string} label The label.
   * @param {number} radius The radius.
   * @return {Style} The style.
   */
  const getStyle = (label, radius) => {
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
  const layer =
    options.mode === 'heatmap'
      ? new HeatmapLayer({
          source: cells,
          // Low weights, so that the density of the cells shows
          weight: (feature) => (0.1 * feature.get('count')) / maxCount,
          radius: 10,
          blur: 16,
        })
      : new VectorLayer({
          source: new Cluster({
            source: cells,
            distance: options.distance ?? 48,
          }),
          style: (cluster) => {
            const members = cluster.get('features');
            let count = 0;
            let exact = true;
            for (const member of members) {
              count += member.get('count');
              exact = exact && member.get('exact');
            }
            const radius = Math.min(
              32,
              Math.round(10 + 3 * Math.log10(Math.max(1, count))),
            );
            return getStyle(formatCount(count, exact), radius);
          },
        });
  layer.setOpacity(0.85);
  layer.setVisible(false);
  layer.set('overview', true);

  let loading = false;
  let loaded = false;
  const update = () => {
    const limit = source.getLimit();
    const visible =
      !!limit &&
      (limit.reason === 'estimate' || limit.reason === 'nospatialindex');
    layer.setVisible(visible);
    const projection = source.getViewProjection();
    if (!visible || loaded || loading || !projection) {
      return;
    }
    loading = true;
    source
      .getOverviewFeatures(projection)
      .then((features) => {
        maxCount = Math.max(1, ...features.map((f) => f.get('count')));
        cells.addFeatures(features);
        loaded = true;
      })
      .catch(() => {})
      .finally(() => (loading = false));
  };
  source.on('change', update);
  return layer;
}
