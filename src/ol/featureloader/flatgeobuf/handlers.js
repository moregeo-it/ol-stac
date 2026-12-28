/**
 * @module ol/featureloader/flatgeobuf/handlers
 */
import {createReaderHandlers} from '../range/reader.js';
import FlatGeobufReader from './reader.js';

export default createReaderHandlers((url, options) =>
  FlatGeobufReader.open(url, options),
);
