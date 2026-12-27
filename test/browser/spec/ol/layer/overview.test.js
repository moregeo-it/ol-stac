import HeatmapLayer from 'ol/layer/Heatmap.js';
import Cluster from 'ol/source/Cluster.js';
import {
  createOverviewLayer,
  formatCount,
} from '../../../../../src/ol/layer/overview.js';

/**
 * @param {*} limit The limit.
 * @return {*} A loader that only provides the limit.
 */
function createLoader(limit) {
  const listeners = [];
  return {
    on: (type, listener) => listeners.push(listener),
    getLimit: () => limit,
    getViewProjection: () => null,
    getOverviewRevision: () => 0,
    changed: () => listeners.forEach((listener) => listener()),
  };
}

describe('ol/layer/overview', function () {
  it('formats the number of features', function () {
    expect(formatCount(999)).to.equal('999');
    expect(formatCount(1000)).to.equal('1k');
    expect(formatCount(1250)).to.equal('1.3k');
    expect(formatCount(65536)).to.equal('66k');
    expect(formatCount(2074668)).to.equal('2.1M');
    expect(formatCount(12000, false)).to.equal('~12k');
  });

  it('creates the layer for the mode', function () {
    const limit = {reason: 'estimate', estimate: 1000};
    const clusters = createOverviewLayer(
      /** @type {*} */ (createLoader(limit)),
    );
    expect(clusters.getSource()).to.be.instanceOf(Cluster);
    const heatmap = createOverviewLayer(
      /** @type {*} */ (createLoader(limit)),
      {mode: 'heatmap'},
    );
    expect(heatmap).to.be.instanceOf(HeatmapLayer);
    const samples = createOverviewLayer(
      /** @type {*} */ (createLoader(limit)),
      {mode: 10},
    );
    expect(samples.getSource()).not.to.be.instanceOf(Cluster);
  });

  it('is shown only for views that hit a limit, unless disabled', function () {
    for (const [mode, visible] of [
      ['clusters', true],
      [10, true],
      ['none', false],
      [0, false],
    ]) {
      const loader = createLoader({reason: 'estimate', estimate: 1000});
      const layer = createOverviewLayer(/** @type {*} */ (loader), {
        mode: /** @type {*} */ (mode),
      });
      loader.changed();
      expect(layer.getVisible()).to.equal(visible);
    }
    for (const [limit, visible] of [
      [{reason: 'bytes', estimate: 1000}, true],
      [{reason: 'features', estimate: 1000}, true],
      [null, false],
    ]) {
      const loader = createLoader(limit);
      const layer = createOverviewLayer(/** @type {*} */ (loader));
      loader.changed();
      expect(layer.getVisible()).to.equal(visible);
    }
  });
});
