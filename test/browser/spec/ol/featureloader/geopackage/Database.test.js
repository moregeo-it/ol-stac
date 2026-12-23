import Database, {
  decodeRecord,
  parseCreateTable,
  readVarint,
} from '../../../../../../src/ol/featureloader/geopackage/Database.js';
import {
  createPageReader,
  createRangeFetch,
  loadSample,
  restoreFetch,
  stubFetch,
} from './fixtures.js';

describe('ol/featureloader/geopackage/Database', function () {
  describe('readVarint', function () {
    it('reads one-byte varints', function () {
      expect(readVarint(new Uint8Array([0x7f]), 0)).to.deep.equal([127, 1]);
    });

    it('reads multi-byte varints', function () {
      expect(readVarint(new Uint8Array([0x81, 0x00]), 0)).to.deep.equal([
        128, 2,
      ]);
      expect(
        readVarint(new Uint8Array([0, 0x82, 0x80, 0x01]), 1),
      ).to.deep.equal([32769, 3]);
    });

    it('reads nine-byte varints', function () {
      const bytes = new Uint8Array(9).fill(0x80);
      bytes[7] = 0x81;
      bytes[8] = 0x02;
      expect(readVarint(bytes, 0)).to.deep.equal([2 ** 8 + 2, 9]);
    });

    it('reads negative nine-byte varints', function () {
      // e.g. the srs_id -1 in gpkg_spatial_ref_sys
      const bytes = new Uint8Array(9).fill(0xff);
      expect(readVarint(bytes, 0)).to.deep.equal([-1, 9]);
      bytes[8] = 0xfe;
      expect(readVarint(bytes, 0)).to.deep.equal([-2, 9]);
    });
  });

  describe('decodeRecord', function () {
    it('decodes all serial types', function () {
      const text = new TextEncoder().encode('hé');
      // Header: size, NULL, int8, int16, int24, int32, int48, int64, float, 0, 1, text, blob
      const header = [13, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 13 + 2 * 3, 12 + 2 * 2];
      const body = [
        0xff, // -1
        0x01,
        0x00, // 256
        0xff,
        0xff,
        0xfe, // -2
        0x7f,
        0xff,
        0xff,
        0xff, // 2147483647
        0x00,
        0x01,
        0x00,
        0x00,
        0x00,
        0x00, // 2^32
        0x00,
        0x00,
        0x00,
        0x01,
        0x00,
        0x00,
        0x00,
        0x00, // 2^32
        0x3f,
        0xf8,
        0,
        0,
        0,
        0,
        0,
        0, // 1.5
        ...text,
        0xca,
        0xfe,
      ];
      const values = decodeRecord(new Uint8Array([...header, ...body]));
      expect(values.slice(0, 11)).to.deep.equal([
        null,
        -1,
        256,
        -2,
        2147483647,
        2 ** 32,
        2 ** 32,
        1.5,
        0,
        1,
        'hé',
      ]);
      expect(Array.from(values[11])).to.deep.equal([0xca, 0xfe]);
    });
  });

  describe('parseCreateTable', function () {
    it('detects the rowid alias and quoted names', function () {
      const {columns, withoutRowid} = parseCreateTable(
        'CREATE TABLE "t" ("fid" INTEGER PRIMARY KEY AUTOINCREMENT, [a b] TEXT NOT NULL, `c` DOUBLE DEFAULT (1,2), d)',
      );
      expect(withoutRowid).to.equal(false);
      expect(columns.map((c) => c.name)).to.deep.equal([
        'fid',
        'a b',
        'c',
        'd',
      ]);
      expect(columns.map((c) => c.type)).to.deep.equal([
        'INTEGER',
        'TEXT',
        'DOUBLE',
        '',
      ]);
      expect(columns[0].primaryKey).to.equal(true);
    });

    it('handles table constraints, generated columns and WITHOUT ROWID', function () {
      const {columns, withoutRowid} = parseCreateTable(
        'CREATE TABLE t (id INTEGER, x REAL, y REAL AS (x * 2), CONSTRAINT pk PRIMARY KEY (id)) WITHOUT ROWID',
      );
      expect(withoutRowid).to.equal(true);
      expect(columns.map((c) => c.name)).to.deep.equal(['id', 'x', 'y']);
      expect(columns[0].primaryKey).to.equal(true);
      expect(columns[2].virtual).to.equal(true);
    });

    it('finds the columns of tables with parentheses in the name', function () {
      const {columns} = parseCreateTable(
        'CREATE TABLE "roads (2024)" (fid INTEGER PRIMARY KEY, geom LINESTRING)',
      );
      expect(columns.map((c) => c.name)).to.deep.equal(['fid', 'geom']);
    });

    it('reads literal default values', function () {
      const {columns} = parseCreateTable(
        "CREATE TABLE t (fid INTEGER PRIMARY KEY, a TEXT DEFAULT 'it''s', b INTEGER DEFAULT -5, c REAL DEFAULT 1.5e2, d BLOB DEFAULT X'CAFE', e BOOLEAN DEFAULT TRUE, f INTEGER DEFAULT 0x10, g TEXT DEFAULT NULL, h TEXT DEFAULT (lower('X')), i TEXT)",
      );
      const defaults = columns.map((c) => c.defaultValue);
      expect(defaults.slice(0, 4)).to.deep.equal([null, "it's", -5, 150]);
      expect(Array.from(defaults[4])).to.deep.equal([0xca, 0xfe]);
      expect(defaults.slice(5)).to.deep.equal([1, 16, null, null, null]);
    });

    it('ignores keywords in quoted literals', function () {
      const {columns} = parseCreateTable(
        "CREATE TABLE t (fid INTEGER PRIMARY KEY, label TEXT DEFAULT 'AS (unknown)', note TEXT DEFAULT 'PRIMARY KEY DESC', geom BLOB)",
      );
      expect(columns.map((c) => c.virtual)).to.deep.equal([
        false,
        false,
        false,
        false,
      ]);
      expect(columns.map((c) => c.primaryKey)).to.deep.equal([
        true,
        false,
        false,
        false,
      ]);
      expect(columns[1].defaultValue).to.equal('AS (unknown)');
      expect(columns[2].defaultValue).to.equal('PRIMARY KEY DESC');
    });

    it('does not use INTEGER PRIMARY KEY DESC as rowid alias', async function () {
      const getTable = (sql) =>
        Database.prototype.getTable.call(
          {
            getSchema: async () => [
              {type: 'table', name: 't', sql, rootPage: 2},
            ],
          },
          't',
        );
      expect(
        (
          await getTable(
            'CREATE TABLE t (fid INTEGER PRIMARY KEY DESC, v TEXT)',
          )
        ).rowidColumn,
      ).to.equal(-1);
      // Unlike the column constraint, the table constraint keeps the alias
      expect(
        (
          await getTable(
            'CREATE TABLE t (fid INTEGER, v TEXT, PRIMARY KEY (fid DESC))',
          )
        ).rowidColumn,
      ).to.equal(0);
      expect(
        (await getTable('CREATE TABLE t (fid INTEGER PRIMARY KEY ASC, v TEXT)'))
          .rowidColumn,
      ).to.equal(0);
    });
  });

  describe('toObject', function () {
    it('fills in the defaults of columns that are missing in the record', function () {
      const {columns} = parseCreateTable(
        "CREATE TABLE t (fid INTEGER PRIMARY KEY, a TEXT DEFAULT 'x', b TEXT DEFAULT 'unknown', c INTEGER)",
      );
      const table = {
        name: 't',
        rootPage: 2,
        columns,
        rowidColumn: 0,
        withoutRowid: false,
      };
      // A stored NULL keeps its value, b and c were added later
      const object = Database.prototype.toObject(table, 7, [null, null]);
      expect(object).to.deep.equal({fid: 7, a: null, b: 'unknown', c: null});
    });
  });

  describe('reading a database', function () {
    let db;

    beforeAll(async function () {
      stubFetch(createRangeFetch(await loadSample()));
      db = await Database.open(createPageReader('sample.gpkg'));
    });

    afterAll(function () {
      restoreFetch();
    });

    it('reads the header', function () {
      expect(db.header.pageSize).to.equal(512);
      expect(db.header.usableSize).to.equal(512);
      expect(db.header.wal).to.equal(false);
      expect(db.header.encoding).to.equal('utf-8');
    });

    it('reads the schema, which spans several pages', async function () {
      const schema = await db.getSchema();
      const names = schema.map((entry) => entry.name);
      expect(names).to.include.members([
        'gpkg_contents',
        'points',
        'rtree_points_geom_node',
        'idx_points_category',
      ]);
    });

    it('scans a multi-level table B-tree in rowid order', async function () {
      const table = await db.getTable('points');
      expect(table.rowidColumn).to.equal(0);
      const ids = [];
      for await (const [rowid, record] of db.scan(table.rootPage)) {
        ids.push(rowid);
        if (rowid === 5) {
          const object = db.toObject(table, rowid, record);
          expect(object.fid).to.equal(5);
          expect(object.name).to.equal('point 5 ü');
          expect(object.value).to.equal(6);
          expect(object.category).to.equal(4);
        }
      }
      expect(ids.length).to.equal(401);
      expect(ids).to.deep.equal(ids.slice().sort((a, b) => a - b));
    });

    it('reads rows by rowid, including overflow pages', async function () {
      const table = await db.getTable('points');
      const rows = await db.getRows(table.rootPage, [401, 3, 250, 999]);
      expect(Array.from(rows.keys()).sort((a, b) => a - b)).to.deep.equal([
        3, 250, 401,
      ]);
      expect(rows.get(250)[2]).to.equal('point 250 ü');
      // 300 vertices as WKB plus the GeoPackage header with envelope
      expect(rows.get(401)[1].length).to.equal(8 + 32 + 13 + 300 * 16);
      expect(rows.get(401)[2]).to.equal('polygon');
    });

    it('finds index entries', async function () {
      const schema = await db.getSchema();
      const index = schema.find((e) => e.name === 'idx_points_category');
      const entries = await db.findInIndex(index.rootPage, [3]);
      expect(entries.length).to.equal(57);
      for (const entry of entries) {
        expect(entry[0]).to.equal(3);
        expect((entry[1] - 1) % 7).to.equal(3);
      }
    });
  });

  describe('overflow chains', function () {
    /**
     * @param {Array<number>} chain The overflow pages in chain order.
     * @return {{db: Database, requested: Array<number>, calls: number}} A database with the chain.
     */
    function createChain(chain) {
      const usableSize = 512;
      const target = {requested: [], calls: 0, db: null};
      const reader = {
        getPages: async (numbers) => {
          target.calls++;
          target.requested.push(...numbers);
          return numbers.map((number) => {
            const bytes = new Uint8Array(usableSize).fill(number & 0xff);
            const next = chain[chain.indexOf(number) + 1] ?? 0;
            new DataView(bytes.buffer).setUint32(0, next);
            return bytes;
          });
        },
      };
      target.db = new Database(
        /** @type {*} */ (reader),
        /** @type {*} */ ({
          usableSize,
          pageCount: 1000,
        }),
      );
      return target;
    }

    it('reads contiguous chains with one request', async function () {
      const chain = Array.from({length: 40}, (_, i) => 10 + i);
      const target = createChain(chain);
      const payload = await target.db.readOverflow_(
        new Uint8Array(4),
        chain[0],
        4 + chain.length * 508,
      );
      expect(target.calls).to.equal(1);
      expect(payload[4 + 39 * 508]).to.equal(49);
    });

    it('reads fragmented chains without reading most pages repeatedly', async function () {
      const chain = Array.from({length: 40}, (_, i) => 2 + i * 2);
      const target = createChain(chain);
      const payload = await target.db.readOverflow_(
        new Uint8Array(4),
        chain[0],
        4 + chain.length * 508,
      );
      chain.forEach((page, i) =>
        expect(payload[4 + i * 508]).to.equal(page & 0xff),
      );
      expect(target.requested.length).to.be.lessThan(chain.length * 3);
    });
  });
});
