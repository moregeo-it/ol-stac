import {formatCount} from '../../../../../src/ol/layer/overview.js';

describe('ol/layer/overview', function () {
  it('formats the number of features', function () {
    expect(formatCount(999)).to.equal('999');
    expect(formatCount(1000)).to.equal('1k');
    expect(formatCount(1250)).to.equal('1.3k');
    expect(formatCount(65536)).to.equal('66k');
    expect(formatCount(2074668)).to.equal('2.1M');
    expect(formatCount(12000, false)).to.equal('~12k');
  });
});
