/**
 * @module ol/source/flatgeobuf/handlers
 */
import {createReaderHandlers} from '../vector/reader.js';
import FlatGeobufReader from './reader.js';

export default createReaderHandlers((url, options) =>
  FlatGeobufReader.open(url, options),
);
