/**
 * @module ol/featureloader/geopackage/Database
 */

/**
 * @typedef {null|number|string|Uint8Array} Value
 */

/**
 * @typedef {Object} PageReader
 * @property {number} pageSize The page size in bytes, 0 if not set yet.
 * @property {function(number):void} setPageSize Sets the page size.
 * @property {function(number, Uint8Array):void} putPages Caches consecutive pages.
 * @property {function(number, number, AbortSignal=):Promise<Uint8Array>} readRange Reads a byte range.
 * @property {function(Array<number>, AbortSignal=, boolean=):Promise<Array<Uint8Array>>} getPages Reads pages.
 */

/**
 * @typedef {Object} Header
 * @property {number} pageSize The page size in bytes.
 * @property {number} usableSize The usable size of a page in bytes.
 * @property {number} pageCount The number of pages, `Infinity` if unknown.
 * @property {boolean} wal Whether the database is in WAL mode. Changes that are not
 * checkpointed into the database file yet are not visible.
 * @property {string} encoding The text encoding.
 */

/**
 * @typedef {Object} Column
 * @property {string} name The name.
 * @property {string} type The declared type (upper case).
 * @property {boolean} primaryKey Whether the column is the primary key.
 * @property {boolean} descending Whether the column is declared as `PRIMARY KEY DESC`.
 * @property {boolean} virtual Whether the column is a virtual generated column (not stored).
 * @property {Value} defaultValue The literal default value, `null` for other defaults.
 */

/**
 * @typedef {Object} Table
 * @property {string} name The name.
 * @property {number} rootPage The root page of the table B-tree.
 * @property {Array<Column>} columns The columns.
 * @property {number} rowidColumn The index of the column that is an alias for the rowid, or -1.
 * @property {boolean} withoutRowid Whether this is a `WITHOUT ROWID` table.
 */

/**
 * @typedef {Object} SchemaEntry
 * @property {string} type The type (`table`, `index`, `view` or `trigger`).
 * @property {string} name The name.
 * @property {string} tableName The name of the table it belongs to.
 * @property {number} rootPage The root page, 0 for views, triggers and virtual tables.
 * @property {string|null} sql The SQL statement that created it.
 */

const MAGIC = 'SQLite format 3\u0000';
const LEAF_TABLE = 13;
const INTERIOR_TABLE = 5;
const LEAF_INDEX = 10;
const INTERIOR_INDEX = 2;
const ENCODINGS = {1: 'utf-8', 2: 'utf-16le', 3: 'utf-16be'};
const PREFETCH_CHILDREN = 16;

/**
 * Reads a variable-length integer.
 * @param {Uint8Array} bytes The bytes.
 * @param {number} offset The offset.
 * @return {Array<number>} The value and the number of bytes read.
 */
export function readVarint(bytes, offset) {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    const byte = bytes[offset + i];
    value = value * 128 + (byte & 0x7f);
    if (byte < 0x80) {
      return [value, i + 1];
    }
  }
  // Nine bytes hold 64 bits, more than numbers can represent exactly (e.g. -1)
  let big = BigInt(0);
  for (let i = 0; i < 8; i++) {
    big = big * BigInt(128) + BigInt(bytes[offset + i] & 0x7f);
  }
  big = big * BigInt(256) + BigInt(bytes[offset + 8]);
  return [Number(BigInt.asIntN(64, big)), 9];
}

/**
 * @param {Uint8Array} bytes The bytes.
 * @param {number} offset The offset.
 * @return {number} The big-endian unsigned 32-bit integer.
 */
function readUint32(bytes, offset) {
  return (
    bytes[offset] * 0x1000000 +
    ((bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3])
  );
}

/**
 * Decodes a record.
 * @param {Uint8Array} payload The payload of the record.
 * @param {TextDecoder} [decoder] The decoder for text values.
 * @return {Array<Value>} The values.
 */
export function decodeRecord(payload, decoder = new TextDecoder()) {
  const view = new DataView(
    payload.buffer,
    payload.byteOffset,
    payload.byteLength,
  );
  const [headerSize, n] = readVarint(payload, 0);
  let headerPos = n;
  let pos = headerSize;
  const values = [];
  while (headerPos < headerSize) {
    const [type, m] = readVarint(payload, headerPos);
    headerPos += m;
    switch (type) {
      case 0:
        values.push(null);
        break;
      case 1:
        values.push(view.getInt8(pos));
        pos += 1;
        break;
      case 2:
        values.push(view.getInt16(pos));
        pos += 2;
        break;
      case 3:
        values.push(view.getInt8(pos) * 0x10000 + view.getUint16(pos + 1));
        pos += 3;
        break;
      case 4:
        values.push(view.getInt32(pos));
        pos += 4;
        break;
      case 5:
        values.push(view.getInt16(pos) * 0x100000000 + view.getUint32(pos + 2));
        pos += 6;
        break;
      case 6:
        values.push(Number(view.getBigInt64(pos)));
        pos += 8;
        break;
      case 7:
        values.push(view.getFloat64(pos));
        pos += 8;
        break;
      case 8:
        values.push(0);
        break;
      case 9:
        values.push(1);
        break;
      case 10:
      case 11:
        throw new Error(`Invalid serial type ${type}`);
      default: {
        const length = type % 2 === 0 ? (type - 12) / 2 : (type - 13) / 2;
        const bytes = payload.slice(pos, pos + length);
        values.push(type % 2 === 0 ? bytes : decoder.decode(bytes));
        pos += length;
      }
    }
  }
  return values;
}

/**
 * Compares values in the order that SQLite uses for the BINARY collation.
 * @param {Value} a A value.
 * @param {Value} b Another value.
 * @return {number} Negative if `a` sorts first, positive if `b` sorts first, 0 if equal.
 */
function compareValues(a, b) {
  const rank = (v) =>
    v === null ? 0 : typeof v === 'number' ? 1 : typeof v === 'string' ? 2 : 3;
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) {
    return ra - rb;
  }
  if (ra === 1 || ra === 2) {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (ra === 3) {
    const x = /** @type {Uint8Array} */ (a);
    const y = /** @type {Uint8Array} */ (b);
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      if (x[i] !== y[i]) {
        return x[i] - y[i];
      }
    }
    return x.length - y.length;
  }
  return 0;
}

/**
 * Splits the given SQL at top-level commas, respecting parentheses and quotes.
 * @param {string} sql The SQL.
 * @return {Array<string>} The parts.
 */
function splitTopLevel(sql) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === '"' || c === "'" || c === '`' || c === '[') {
      const end = c === '[' ? ']' : c;
      i = sql.indexOf(end, i + 1);
      if (i < 0) {
        break;
      }
    } else if (c === '(') {
      depth++;
    } else if (c === ')') {
      depth--;
    } else if (c === ',' && depth === 0) {
      parts.push(sql.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(sql.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/**
 * @param {string} text The text, starting with an identifier.
 * @return {Array<string>} The unquoted identifier and the remaining text.
 */
function readIdentifier(text) {
  const c = text[0];
  if (c === '"' || c === "'" || c === '`' || c === '[') {
    const end = c === '[' ? ']' : c;
    let i = 1;
    let name = '';
    while (i < text.length) {
      if (text[i] === end) {
        if (end !== ']' && text[i + 1] === end) {
          name += end;
          i += 2;
          continue;
        }
        break;
      }
      name += text[i++];
    }
    return [name, text.slice(i + 1).trim()];
  }
  const match = /^[^\s(]+/.exec(text);
  const name = match ? match[0] : '';
  return [name, text.slice(name.length).trim()];
}

/**
 * @param {string} sql The SQL.
 * @return {number} The index of the first opening parenthesis outside of quotes, -1 if none.
 */
function findOpeningParenthesis(sql) {
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === '"' || c === "'" || c === '`' || c === '[') {
      i = sql.indexOf(c === '[' ? ']' : c, i + 1);
      if (i < 0) {
        return -1;
      }
    } else if (c === '(') {
      return i;
    }
  }
  return -1;
}

/**
 * Replaces the text in quotes with spaces, so that keywords are only found outside of
 * string literals and quoted names.
 * @param {string} text The text.
 * @return {string} The text, with the same length.
 */
function maskQuoted(text) {
  let result = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== '"' && c !== "'" && c !== '`' && c !== '[') {
      result += c;
      continue;
    }
    const end = c === '[' ? ']' : c;
    let j = i + 1;
    while (j < text.length) {
      if (text[j] === end) {
        if (end !== ']' && text[j + 1] === end) {
          j += 2;
          continue;
        }
        break;
      }
      j++;
    }
    j = Math.min(j, text.length);
    result += c + ' '.repeat(j - i - 1) + (j < text.length ? end : '');
    i = j;
  }
  return result;
}

/**
 * Parses a literal default value, the only kind of default that columns added through
 * `ALTER TABLE ... ADD COLUMN` (and thus missing in older records) can have.
 * @param {string} rest The column definition after the name.
 * @return {Value} The value, `null` for `NULL` and other defaults.
 */
function parseDefaultValue(rest) {
  const match = /\bDEFAULT\b\s*/i.exec(maskQuoted(rest));
  if (!match) {
    return null;
  }
  const text = rest.slice(match.index + match[0].length);
  if (text[0] === "'") {
    return readIdentifier(text)[0];
  }
  const blob = /^X'([0-9a-f]*)'/i.exec(text);
  if (blob) {
    return Uint8Array.from(blob[1].match(/../g) || [], (h) => parseInt(h, 16));
  }
  const number =
    /^([+-]?)\s*(0x[0-9a-f]+|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)/i.exec(
      text,
    );
  if (number) {
    const value = /^0x/i.test(number[2])
      ? parseInt(number[2], 16)
      : Number(number[2]);
    return number[1] === '-' ? -value : value;
  }
  if (/^TRUE\b/i.test(text)) {
    return 1;
  }
  if (/^FALSE\b/i.test(text)) {
    return 0;
  }
  return null;
}

/**
 * Parses the column definitions of a `CREATE TABLE` statement.
 * @param {string} sql The SQL statement.
 * @return {{columns: Array<Column>, withoutRowid: boolean}} The columns.
 */
export function parseCreateTable(sql) {
  const open = findOpeningParenthesis(sql);
  const close = sql.lastIndexOf(')');
  if (open < 0 || close < open) {
    throw new Error('Unsupported CREATE TABLE statement');
  }
  const withoutRowid = /\bWITHOUT\s+ROWID\b/i.test(sql.slice(close));
  /**
   * @type {Array<Column>}
   */
  const columns = [];
  let tablePrimaryKey = null;
  for (const definition of splitTopLevel(sql.slice(open + 1, close))) {
    if (/^(CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)\b/i.test(definition)) {
      const pk = /PRIMARY\s+KEY\s*\(([^)]*)\)/i.exec(definition);
      if (pk) {
        const keys = splitTopLevel(pk[1]);
        if (keys.length === 1) {
          tablePrimaryKey = readIdentifier(keys[0])[0];
        }
      }
      continue;
    }
    const [name, rest] = readIdentifier(definition);
    const bare = maskQuoted(rest);
    const typeMatch =
      /^(.*?)(?=\b(CONSTRAINT|PRIMARY|NOT|NULL|UNIQUE|CHECK|DEFAULT|COLLATE|REFERENCES|GENERATED|AS)\b|$)/i.exec(
        rest,
      );
    const type = (typeMatch ? typeMatch[1] : '')
      .trim()
      .replace(/\s+/g, ' ')
      .toUpperCase();
    columns.push({
      name,
      type,
      primaryKey: /\bPRIMARY\s+KEY\b/i.test(bare),
      // `INTEGER PRIMARY KEY DESC` is no alias for the rowid in SQLite
      descending: /\bPRIMARY\s+KEY\s+DESC\b/i.test(bare),
      virtual: /\bAS\s*\(/i.test(bare) && !/\bSTORED\b/i.test(bare),
      defaultValue: parseDefaultValue(rest),
    });
  }
  if (tablePrimaryKey !== null) {
    const column = columns.find(
      (c) => c.name.toLowerCase() === tablePrimaryKey.toLowerCase(),
    );
    if (column) {
      column.primaryKey = true;
    }
  }
  return {columns, withoutRowid};
}

/**
 * @param {Uint8Array} bytes The page.
 * @param {number} pageNumber The page number.
 * @return {{type: number, cells: Array<number>, right: number}} The B-tree page header.
 */
function parsePage(bytes, pageNumber) {
  const base = pageNumber === 1 ? 100 : 0;
  const type = bytes[base];
  const count = (bytes[base + 3] << 8) | bytes[base + 4];
  const interior = type === INTERIOR_TABLE || type === INTERIOR_INDEX;
  if (!interior && type !== LEAF_TABLE && type !== LEAF_INDEX) {
    throw new Error(`Page ${pageNumber} is not a B-tree page`);
  }
  const right = interior ? readUint32(bytes, base + 8) : 0;
  const cells = new Array(count);
  let pos = base + (interior ? 12 : 8);
  for (let i = 0; i < count; i++, pos += 2) {
    cells[i] = (bytes[pos] << 8) | bytes[pos + 1];
  }
  return {type, cells, right};
}

/**
 * @classdesc
 * A read-only reader for SQLite database files that reads pages on demand,
 * e.g. through HTTP range requests. Supports table and index B-trees, overflow
 * pages and the record format. Has no dependencies on OpenLayers.
 * Only the main database file is read, so for databases in WAL mode
 * changes that are not checkpointed yet are not visible.
 */
class Database {
  /**
   * @param {PageReader} reader The page reader.
   * @param {Header} header The parsed database header.
   */
  constructor(reader, header) {
    /**
     * @type {PageReader}
     */
    this.reader = reader;

    /**
     * @type {Header}
     */
    this.header = header;

    /**
     * @type {TextDecoder}
     * @private
     */
    this.decoder_ = new TextDecoder(header.encoding);

    /**
     * @type {Promise<Array<SchemaEntry>>|null}
     * @private
     */
    this.schema_ = null;
  }

  /**
   * Reads the database header.
   * @param {PageReader} reader The page reader.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Database>} The database.
   */
  static async open(reader, signal) {
    // Most databases use 4096 byte pages, so the first page is read completely
    const guess = reader.pageSize || 4096;
    const bytes = await reader.readRange(0, guess, signal);
    if (
      bytes.length < 100 ||
      String.fromCharCode(...bytes.subarray(0, 16)) !== MAGIC
    ) {
      throw new Error('Not an SQLite database');
    }
    const raw = (bytes[16] << 8) | bytes[17];
    const pageSize = raw === 1 ? 65536 : raw;
    if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0) {
      throw new Error(`Invalid page size ${raw}`);
    }
    if (bytes[19] > 2) {
      throw new Error(`Unsupported file format version ${bytes[19]}`);
    }
    const encoding = ENCODINGS[readUint32(bytes, 56)] || 'utf-8';
    const changeCounter = readUint32(bytes, 24);
    const pageCount = readUint32(bytes, 28);
    const valid = readUint32(bytes, 92) === changeCounter && pageCount > 0;
    reader.setPageSize(pageSize);
    reader.putPages(1, bytes);
    return new Database(reader, {
      pageSize,
      usableSize: pageSize - bytes[20],
      pageCount: valid ? pageCount : Infinity,
      wal: bytes[18] === 2 || bytes[19] === 2,
      encoding,
    });
  }

  /**
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Array<SchemaEntry>>} The entries of the schema table.
   */
  getSchema(signal) {
    if (!this.schema_) {
      this.schema_ = (async () => {
        const entries = [];
        for await (const [, record] of this.scan(1, signal)) {
          entries.push({
            type: String(record[0]),
            name: String(record[1]),
            tableName: String(record[2]),
            rootPage: Number(record[3]) || 0,
            sql: typeof record[4] === 'string' ? record[4] : null,
          });
        }
        return entries;
      })();
      this.schema_.catch(() => (this.schema_ = null));
    }
    return this.schema_;
  }

  /**
   * @param {string} name The table name (case-insensitive).
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Table|null>} The table, or `null` if it doesn't exist.
   */
  async getTable(name, signal) {
    const lower = name.toLowerCase();
    const entry = (await this.getSchema(signal)).find(
      (e) => e.type === 'table' && e.name.toLowerCase() === lower,
    );
    if (!entry || !entry.sql || entry.rootPage <= 0) {
      return null;
    }
    const {columns, withoutRowid} = parseCreateTable(entry.sql);
    const pks = columns.filter((c) => c.primaryKey);
    const rowidColumn =
      pks.length === 1 &&
      pks[0].type === 'INTEGER' &&
      !pks[0].descending &&
      !withoutRowid
        ? columns.indexOf(pks[0])
        : -1;
    return {
      name: entry.name,
      rootPage: entry.rootPage,
      columns,
      rowidColumn,
      withoutRowid,
    };
  }

  /**
   * Converts a record of a table to an object, with the rowid filled in.
   * @param {Table} table The table.
   * @param {number} rowid The rowid.
   * @param {Array<Value>} record The record.
   * @return {Object<string, Value>} The values by column name.
   */
  toObject(table, rowid, record) {
    /** @type {Object<string, Value>} */
    const object = {};
    let i = 0;
    table.columns.forEach((column, index) => {
      if (column.virtual) {
        return;
      }
      object[column.name] =
        index === table.rowidColumn
          ? rowid
          : i < record.length
            ? record[i]
            : column.defaultValue;
      i++;
    });
    return object;
  }

  /**
   * @param {number} payloadSize The payload size.
   * @param {boolean} table Whether the cell is a table leaf cell.
   * @return {number} The number of payload bytes stored on the page.
   * @private
   */
  localSize_(payloadSize, table) {
    const u = this.header.usableSize;
    const x = table ? u - 35 : Math.floor(((u - 12) * 64) / 255) - 23;
    if (payloadSize <= x) {
      return payloadSize;
    }
    const m = Math.floor(((u - 12) * 32) / 255) - 23;
    const k = m + ((payloadSize - m) % (u - 4));
    return k <= x ? k : m;
  }

  /**
   * Reads the payload of a cell, including overflow pages.
   * @param {Uint8Array} bytes The page.
   * @param {number} offset The offset of the payload on the page.
   * @param {number} size The payload size.
   * @param {boolean} table Whether the cell is a table leaf cell.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Uint8Array>|Uint8Array} The payload.
   * @private
   */
  readPayload_(bytes, offset, size, table, signal) {
    const local = this.localSize_(size, table);
    if (local === size) {
      return bytes.subarray(offset, offset + size);
    }
    return this.readOverflow_(
      bytes.subarray(offset, offset + local),
      readUint32(bytes, offset + local),
      size,
      signal,
    );
  }

  /**
   * @param {Uint8Array} local The locally stored part of the payload.
   * @param {number} firstPage The first overflow page.
   * @param {number} size The payload size.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Uint8Array>} The payload.
   * @private
   */
  async readOverflow_(local, firstPage, size, signal) {
    const perPage = this.header.usableSize - 4;
    const payload = new Uint8Array(size);
    payload.set(local);
    let pos = local.length;
    let page = firstPage;
    // Overflow chains are usually stored contiguously, so read ahead, but less after a jump
    let window = Infinity;
    while (pos < size) {
      if (page < 1) {
        throw new Error('Corrupt overflow chain');
      }
      const count = Math.max(
        1,
        Math.min(
          Math.ceil((size - pos) / perPage),
          this.header.pageCount - page + 1,
          window,
        ),
      );
      const numbers = Array.from({length: count}, (_, i) => page + i);
      const pages = await this.reader.getPages(numbers, signal, false);
      for (let i = 0; i < pages.length && pos < size; i++) {
        const bytes = pages[i];
        const n = Math.min(perPage, size - pos);
        payload.set(bytes.subarray(4, 4 + n), pos);
        pos += n;
        const next = readUint32(bytes, 0);
        if (next !== numbers[i] + 1) {
          window = 1;
          page = next;
          break;
        }
        if (i === pages.length - 1) {
          window *= 2;
          page = next;
          break;
        }
      }
    }
    return payload;
  }

  /**
   * Reads rows of a table by rowid. The B-tree is traversed level by level,
   * so that the pages of each level are requested together.
   * @param {number} rootPage The root page of the table.
   * @param {Array<number>} rowids The rowids.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Map<number, Array<Value>>>} The records by rowid, missing rows are omitted.
   */
  async getRows(rootPage, rowids, signal) {
    return (await this.getRowsWithin(rootPage, rowids, Infinity, signal)).rows;
  }

  /**
   * Reads rows of a table by rowid, like `getRows`, but only the first rows (by rowid) whose
   * payloads fit into `maxBytes`, at least one.
   * @param {number} rootPage The root page of the table.
   * @param {Array<number>} rowids The rowids.
   * @param {number} maxBytes The maximum size of the payloads in bytes.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<{rows: Map<number, Array<Value>>, truncated: boolean}>} The records by rowid
   * (missing rows are omitted) and whether rows were left out because of `maxBytes`.
   */
  async getRowsWithin(rootPage, rowids, maxBytes, signal) {
    const keys = Array.from(new Set(rowids)).sort((a, b) => a - b);
    /**
     * @type {Array<[number, Array<number>]>}
     */
    let groups = keys.length > 0 ? [[rootPage, keys]] : [];
    /**
     * @type {Array<[number, number, function():(Promise<Uint8Array>|Uint8Array)]>}
     */
    const cells = [];
    while (groups.length > 0) {
      const pages = await this.reader.getPages(
        groups.map((g) => g[0]),
        signal,
      );
      /**
       * @type {Map<number, Array<number>>}
       */
      const next = new Map();
      const add = (page, list) => {
        const existing = next.get(page);
        if (existing) {
          existing.push(...list);
        } else {
          next.set(page, list);
        }
      };
      groups.forEach(([pageNumber, list], index) => {
        const bytes = pages[index];
        const page = parsePage(bytes, pageNumber);
        if (page.type === INTERIOR_TABLE) {
          let k = 0;
          for (const cell of page.cells) {
            const key = readVarint(bytes, cell + 4)[0];
            const start = k;
            while (k < list.length && list[k] <= key) {
              k++;
            }
            if (k > start) {
              add(readUint32(bytes, cell), list.slice(start, k));
            }
            if (k >= list.length) {
              break;
            }
          }
          if (k < list.length) {
            add(page.right, list.slice(k));
          }
        } else if (page.type === LEAF_TABLE) {
          this.collectLeafRows_(bytes, page.cells, list, cells, signal);
        } else {
          throw new Error(`Page ${pageNumber} is not a table B-tree page`);
        }
      });
      groups = Array.from(next);
    }
    cells.sort((a, b) => a[0] - b[0]);
    let count = 0;
    for (let bytes = 0; count < cells.length; count++) {
      bytes += cells[count][1];
      if (bytes > maxBytes && count > 0) {
        break;
      }
    }
    const selected = cells.slice(0, count);
    const resolved = await Promise.all(selected.map((cell) => cell[2]()));
    const rows = new Map();
    selected.forEach(([rowid], i) => {
      rows.set(rowid, decodeRecord(resolved[i], this.decoder_));
    });
    return {rows, truncated: count < cells.length};
  }

  /**
   * @param {Uint8Array} bytes The leaf page.
   * @param {Array<number>} cells The cell offsets.
   * @param {Array<number>} keys The sorted rowids to find.
   * @param {Array<[number, number, function():(Promise<Uint8Array>|Uint8Array)]>} found Receives
   * the rowid, the payload size and a function that reads the payload of each row.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @private
   */
  collectLeafRows_(bytes, cells, keys, found, signal) {
    let low = 0;
    for (const key of keys) {
      let high = cells.length - 1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        let pos = cells[mid];
        const [size, n] = readVarint(bytes, pos);
        pos += n;
        const [rowid, m] = readVarint(bytes, pos);
        if (rowid < key) {
          low = mid + 1;
        } else if (rowid > key) {
          high = mid - 1;
        } else {
          const offset = pos + m;
          found.push([
            rowid,
            size,
            () => this.readPayload_(bytes, offset, size, true, signal),
          ]);
          low = mid + 1;
          break;
        }
      }
    }
  }

  /**
   * Iterates over all rows of a table in rowid order.
   * @param {number} rootPage The root page of the table.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @yields {[number, Array<Value>]} The rowid and the record.
   */
  async *scan(rootPage, signal) {
    const [bytes] = await this.reader.getPages([rootPage], signal);
    const page = parsePage(bytes, rootPage);
    if (page.type === INTERIOR_TABLE) {
      const children = page.cells.map((cell) => readUint32(bytes, cell));
      children.push(page.right);
      for (let i = 0; i < children.length; i += PREFETCH_CHILDREN) {
        const batch = children.slice(i, i + PREFETCH_CHILDREN);
        await this.reader.getPages(batch, signal);
        for (const child of batch) {
          yield* this.scan(child, signal);
        }
      }
    } else if (page.type === LEAF_TABLE) {
      for (const cell of page.cells) {
        let pos = cell;
        const [size, n] = readVarint(bytes, pos);
        pos += n;
        const [rowid, m] = readVarint(bytes, pos);
        const payload = await this.readPayload_(
          bytes,
          pos + m,
          size,
          true,
          signal,
        );
        yield [rowid, decodeRecord(payload, this.decoder_)];
      }
    } else {
      throw new Error(`Page ${rootPage} is not a table B-tree page`);
    }
  }

  /**
   * Finds the entries of an index whose first values equal the given values.
   * @param {number} rootPage The root page of the index.
   * @param {Array<Value>} prefix The values to match.
   * @param {AbortSignal} [signal] Aborts the requests.
   * @return {Promise<Array<Array<Value>>>} The matching index records, the last value is the rowid.
   */
  async findInIndex(rootPage, prefix, signal) {
    const results = [];
    const compare = (record) => {
      for (let i = 0; i < prefix.length; i++) {
        const c = compareValues(record[i] ?? null, prefix[i]);
        if (c !== 0) {
          return c;
        }
      }
      return 0;
    };
    const visit = async (pageNumber) => {
      const [bytes] = await this.reader.getPages([pageNumber], signal);
      const page = parsePage(bytes, pageNumber);
      const interior = page.type === INTERIOR_INDEX;
      if (!interior && page.type !== LEAF_INDEX) {
        throw new Error(`Page ${pageNumber} is not an index B-tree page`);
      }
      for (const cell of page.cells) {
        let pos = interior ? cell + 4 : cell;
        const [size, n] = readVarint(bytes, pos);
        pos += n;
        const payload = await this.readPayload_(
          bytes,
          pos,
          size,
          false,
          signal,
        );
        const record = decodeRecord(payload, this.decoder_);
        const c = compare(record);
        if (c >= 0 && interior) {
          await visit(readUint32(bytes, cell));
        }
        if (c === 0) {
          results.push(record);
        } else if (c > 0) {
          return;
        }
      }
      if (interior) {
        await visit(page.right);
      }
    };
    await visit(rootPage);
    return results;
  }
}

export default Database;
