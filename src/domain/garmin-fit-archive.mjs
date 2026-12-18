import { inflateRawSync, crc32 } from 'node:zlib';

export const FIT_MAX_BYTES = 12 * 1024 * 1024;
export const ZIP_MAX_BYTES = 16 * 1024 * 1024;
export class GarminError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new GarminError(code); };
const check = (v, code = 'ZIP_STRUCTURE') => { if (!v) fail(code); };

// Strict subset: single ordinary FIT entry; no disk extraction, no Zip64,
// encryption, path components, other entries, or trailing data.
function extract(input, allowTcx) {
  const b = Buffer.from(input);
  check(b.length >= 22 && b.length <= ZIP_MAX_BYTES, 'ZIP_SIZE');
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (b.readUInt32LE(i) === 0x06054b50 && i + 22 + b.readUInt16LE(i + 20) === b.length) {
      end = i; break;
    }
  }
  check(end >= 0);
  check(b.readUInt16LE(end+4) === 0 && b.readUInt16LE(end+6) === 0);
  check(b.readUInt16LE(end+8) === 1 && b.readUInt16LE(end+10) === 1, 'ZIP_ENTRY_COUNT');
  const size = b.readUInt32LE(end+12), cd = b.readUInt32LE(end+16);
  check(size >= 46 && cd + size === end && cd >= 30 && b.readUInt32LE(cd) === 0x02014b50);
  const flags = b.readUInt16LE(cd+8), method = b.readUInt16LE(cd+10);
  // Ordinary deflate options, data descriptor and UTF-8 only.
  check((flags & ~0x080e) === 0 && [0,8].includes(method), 'ZIP_UNSUPPORTED');
  const crc = b.readUInt32LE(cd+16), packed = b.readUInt32LE(cd+20), unpacked = b.readUInt32LE(cd+24);
  check(packed > 0 && unpacked > 0 && unpacked <= FIT_MAX_BYTES, 'FIT_SIZE');
  const nameLength = b.readUInt16LE(cd+28), extra = b.readUInt16LE(cd+30), comment = b.readUInt16LE(cd+32);
  check(b.readUInt16LE(cd+34) === 0 && b.readUInt32LE(cd+42) === 0);
  check(46 + nameLength + extra + comment === size);
  const name = b.subarray(cd+46,cd+46+nameLength);
  const filename=name.toString('latin1');
  check((allowTcx?/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}\.(?:fit|tcx)$/i:/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}\.fit$/i).test(filename), 'ZIP_FILENAME');
  const format=filename.toLowerCase().endsWith('.tcx')?'tcx':'fit';
  if(format==='tcx')check(!filename.includes('..'),'ZIP_FILENAME');
  // Reject symlink and non-regular Unix file types.
  const mode = b.readUInt32LE(cd+38) >>> 16;
  check((mode & 0xf000) === 0 || (mode & 0xf000) === 0x8000, 'ZIP_UNSUPPORTED');
  check(b.readUInt32LE(0) === 0x04034b50 && b.readUInt16LE(6) === flags && b.readUInt16LE(8) === method);
  const localName = b.readUInt16LE(26), localExtra = b.readUInt16LE(28);
  const offset = 30 + localName + localExtra;
  check(offset <= cd && name.equals(b.subarray(30,30+localName)));
  const stop = offset + packed;
  check(stop <= cd);
  if (flags & 8) {
    const length = cd-stop;
    check(length === 12 || length === 16);
    const d = stop+(length === 16 ? 4 : 0);
    if (length === 16) check(b.readUInt32LE(stop) === 0x08074b50);
    check(b.readUInt32LE(d) === crc && b.readUInt32LE(d+4) === packed && b.readUInt32LE(d+8) === unpacked);
  } else {
    check(stop === cd && b.readUInt32LE(14) === crc && b.readUInt32LE(18) === packed && b.readUInt32LE(22) === unpacked);
  }
  let fit;
  try {
    fit = method === 0 ? b.subarray(offset,stop) : inflateRawSync(b.subarray(offset,stop), {maxOutputLength: FIT_MAX_BYTES});
  } catch { fail('ZIP_DEFLATE'); }
  check(fit.length === unpacked && crc32(fit) === crc, 'ZIP_INTEGRITY');
  if(format==='fit')check(fit.length >= 14 && [12,14].includes(fit[0]) && fit.toString('ascii',8,12) === '.FIT', 'FIT_SIGNATURE');
  return {format,bytes:Buffer.from(fit)};
}

// Legacy FIT-only contract remains strict. Activity dispatch must validate TCX XML separately.
export function extractSingleFit(input){return extract(input,false).bytes;}
export function extractSingleActivity(input){return extract(input,true);}
