/**
 * @module ol/featureloader/geopackage/handlers
 */
import {createReaderHandlers} from '../range/reader.js';
import GeoPackageReader from './reader.js';

export default createReaderHandlers((url, options) =>
  GeoPackageReader.open(url, options),
);
