/**
 * @module ol/events/LoadLimitEvent
 */
import BaseEvent from 'ol/events/Event.js';

/**
 * @classdesc
 * Event emitted when loading the data of a view hit a limit, e.g. because the view has
 * too many features to load from a vector file without overviews.
 * @api
 */
class LoadLimitEvent extends BaseEvent {
  /**
   * @param {import("../source/vector/RangeLoader.js").Limit} limit The limit.
   * @param {import('stac-js').STACReference} data The asset or link.
   * @param {import("ol/layer/Base.js").default} layer The layer.
   * @api
   */
  constructor(limit, data, layer) {
    super('loadlimit');

    /**
     * @type {import("../source/vector/RangeLoader.js").Limit}
     * @api
     */
    this.limit = limit;

    /**
     * @type {import('stac-js').STACReference}
     * @api
     */
    this.data = data;

    /**
     * @type {import("ol/layer/Base.js").default}
     * @api
     */
    this.layer = layer;
  }
}

export default LoadLimitEvent;
