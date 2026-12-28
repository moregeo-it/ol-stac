/**
 * @module ol/featureloader/flatgeobuf/reader.worker
 */
import {expose} from '../../worker/expose.js';
import handlers from './handlers.js';

expose(handlers);
