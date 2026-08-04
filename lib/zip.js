// A streaming ZIP writer with no dependencies.
//
// Entries are stored uncompressed (method 0). A .nupkg is itself a deflated
// ZIP, so re-compressing it costs CPU for roughly nothing — and storing means
// we never have to hold more than one package in memory at a time. The archive
// is emitted as a ReadableStream so a Vercel function can pipe hundreds of
// megabytes to the browser without buffering the whole thing.
//
// ZIP64 records are added automatically once an offset or size crosses 4 GiB,
// or once the entry count passes 65535.

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const U32_MAX = 0xffffffff;
const U16_MAX = 0xffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date) {
  const year = date.getFullYear();
  // The DOS epoch starts in 1980; clamp anything earlier.
  const safeYear = year < 1980 ? 1980 : year;
  const dosDate = ((safeYear - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dosDate: dosDate & U16_MAX, dosTime: dosTime & U16_MAX };
}

function sanitizeEntryName(name) {
  return String(name)
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\.\.\//g, '')
    .slice(0, 512);
}

class ByteWriter {
  constructor(size) {
    this.bytes = new Uint8Array(size);
    this.view = new DataView(this.bytes.buffer);
    this.offset = 0;
  }

  u16(value) {
    this.view.setUint16(this.offset, value, true);
    this.offset += 2;
    return this;
  }

  u32(value) {
    this.view.setUint32(this.offset, value >>> 0, true);
    this.offset += 4;
    return this;
  }

  u64(value) {
    this.view.setBigUint64(this.offset, BigInt(value), true);
    this.offset += 8;
    return this;
  }

  raw(chunk) {
    this.bytes.set(chunk, this.offset);
    this.offset += chunk.length;
    return this;
  }
}

function buildLocalHeader(entry) {
  const needsZip64 = entry.size > U32_MAX;
  const extraLength = needsZip64 ? 20 : 0;
  const writer = new ByteWriter(30 + entry.nameBytes.length + extraLength);

  writer
    .u32(LOCAL_HEADER_SIGNATURE)
    .u16(needsZip64 ? 45 : 20) // version needed to extract
    .u16(0x0800) // UTF-8 filename
    .u16(0) // stored
    .u16(entry.dosTime)
    .u16(entry.dosDate)
    .u32(entry.crc)
    .u32(needsZip64 ? U32_MAX : entry.size)
    .u32(needsZip64 ? U32_MAX : entry.size)
    .u16(entry.nameBytes.length)
    .u16(extraLength)
    .raw(entry.nameBytes);

  if (needsZip64) {
    writer.u16(0x0001).u16(16).u64(entry.size).u64(entry.size);
  }

  return writer.bytes;
}

function buildCentralHeader(entry) {
  // The ZIP64 extra field carries a fixed field order: uncompressed size,
  // compressed size, then the local header offset. Only the fields that were
  // masked out with 0xFFFFFFFF above are present.
  const sizeNeedsZip64 = entry.size > U32_MAX;
  const offsetNeedsZip64 = entry.offset > U32_MAX;
  const zip64Values = [];
  if (sizeNeedsZip64) zip64Values.push(entry.size, entry.size);
  if (offsetNeedsZip64) zip64Values.push(entry.offset);
  const extraLength = zip64Values.length ? 4 + zip64Values.length * 8 : 0;

  const writer = new ByteWriter(46 + entry.nameBytes.length + extraLength);
  writer
    .u32(CENTRAL_HEADER_SIGNATURE)
    .u16(0x031e) // made by: UNIX, spec 3.0
    .u16(extraLength ? 45 : 20)
    .u16(0x0800)
    .u16(0)
    .u16(entry.dosTime)
    .u16(entry.dosDate)
    .u32(entry.crc)
    .u32(entry.size > U32_MAX ? U32_MAX : entry.size)
    .u32(entry.size > U32_MAX ? U32_MAX : entry.size)
    .u16(entry.nameBytes.length)
    .u16(extraLength)
    .u16(0) // comment length
    .u16(0) // disk number start
    .u16(0) // internal attributes
    .u32(0o644 << 16) // external attributes: regular file, rw-r--r--
    .u32(offsetNeedsZip64 ? U32_MAX : entry.offset)
    .raw(entry.nameBytes);

  if (extraLength) {
    writer.u16(0x0001).u16(extraLength - 4);
    for (const value of zip64Values) writer.u64(value);
  }

  return writer.bytes;
}

function buildEndRecords(entries, centralOffset, centralSize) {
  const needsZip64 =
    entries.length > U16_MAX || centralOffset > U32_MAX || centralSize > U32_MAX;

  const writer = new ByteWriter(needsZip64 ? 56 + 20 + 22 : 22);

  if (needsZip64) {
    writer
      .u32(ZIP64_EOCD_SIGNATURE)
      .u64(44) // size of this record, minus its first 12 bytes
      .u16(0x031e)
      .u16(45)
      .u32(0)
      .u32(0)
      .u64(entries.length)
      .u64(entries.length)
      .u64(centralSize)
      .u64(centralOffset)
      .u32(ZIP64_LOCATOR_SIGNATURE)
      .u32(0)
      .u64(centralOffset + centralSize)
      .u32(1);
  }

  writer
    .u32(EOCD_SIGNATURE)
    .u16(0)
    .u16(0)
    .u16(needsZip64 ? U16_MAX : entries.length)
    .u16(needsZip64 ? U16_MAX : entries.length)
    .u32(needsZip64 ? U32_MAX : centralSize)
    .u32(needsZip64 ? U32_MAX : centralOffset)
    .u16(0);

  return writer.bytes;
}

/**
 * Build a ZIP archive as a ReadableStream.
 *
 * @param {AsyncIterable<{name: string, data: Uint8Array, date?: Date}>
 *        | Iterable<{name: string, data: Uint8Array, date?: Date}>} source
 * @returns {ReadableStream<Uint8Array>}
 */
export function createZipStream(source) {
  const encoder = new TextEncoder();
  const iterator =
    typeof source[Symbol.asyncIterator] === 'function'
      ? source[Symbol.asyncIterator]()
      : source[Symbol.iterator]();

  const entries = [];
  let offset = 0;
  let done = false;

  return new ReadableStream({
    async pull(controller) {
      if (done) return;

      let next;
      try {
        next = await iterator.next();
      } catch (error) {
        done = true;
        controller.error(error);
        return;
      }

      if (next.done) {
        done = true;
        const centralOffset = offset;
        let centralSize = 0;
        for (const entry of entries) {
          const header = buildCentralHeader(entry);
          centralSize += header.length;
          controller.enqueue(header);
        }
        controller.enqueue(buildEndRecords(entries, centralOffset, centralSize));
        controller.close();
        return;
      }

      const item = next.value;
      if (!item) return;

      const data = item.data instanceof Uint8Array ? item.data : new Uint8Array(item.data);
      const { dosDate, dosTime } = toDosDateTime(item.date || new Date());
      const entry = {
        nameBytes: encoder.encode(sanitizeEntryName(item.name)),
        crc: crc32(data),
        size: data.length,
        dosDate,
        dosTime,
        offset,
      };

      const header = buildLocalHeader(entry);
      controller.enqueue(header);
      controller.enqueue(data);
      offset += header.length + data.length;
      entries.push(entry);
    },

    cancel(reason) {
      done = true;
      if (typeof iterator.return === 'function') {
        iterator.return(reason);
      }
    },
  });
}
