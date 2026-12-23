/**
 * @module ol/source/grib2/sidecar
 */

/**
 * Returns the URLs at which a sidecar index file may be found for a GRIB2
 * file, most common first: `<file>.idx` (wgrib2 inventory, used by NOAA and
 * recommended by the wgrib2 documentation) and `<file without .grib2>.index`
 * (ECMWF open data). The query string of the URL is kept.
 * @param {string} url The URL of the GRIB2 file.
 * @return {Array<string>} The candidate URLs.
 */
export function getSidecarIndexUrls(url) {
  const match = /^([^?#]*)([?#].*)?$/.exec(url);
  const path = match[1];
  const query = match[2] || '';
  const urls = [`${path}.idx${query}`];
  const base = path.replace(/\.(grib2?|grb2?)$/i, '');
  if (base !== path) {
    urls.push(`${base}.index${query}`);
  }
  return urls;
}
