// Decoder for the desktop's packed results (src-tauri/src/packed.rs, `simulate_packed`):
//   "BSP1" | u32 LE header length | header JSON | zero padding to 8 | f64 LE numbers
// Every `{"$f64": [first, count]}` in the header becomes the plain number array it stands for, so the result is the
// same object `simulate` returns as JSON; with `typed`, a Float64Array view of the buffer instead (no copy: a long run
// is gigabytes). No imports: also loaded directly by node in tests (a compressed piece is then inflated in the thread).

export function unpackResult(buf: ArrayBuffer, typed = false): any {
  const u8 = new Uint8Array(buf);
  if (u8.length < 8 || u8[0] !== 0x42 || u8[1] !== 0x53 || u8[2] !== 0x50 || u8[3] !== 0x31) throw new Error('packed result: bad magic (expected BSP1)');
  const hl = new DataView(buf).getUint32(4, true);
  if (8 + hl > u8.length) throw new Error('packed result: truncated header');
  const header = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hl)));
  const data = Math.ceil((8 + hl) / 8) * 8;
  const nums = new Float64Array(buf, data, Math.floor((u8.length - data) / 8));
  const walk = (v: any): any => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const r = v.$f64;
      if (Array.isArray(r) && Object.keys(v).length === 1) {
        const [first, n] = r as [number, number];
        if (first + n > nums.length) throw new Error('packed result: array outside the data block');
        return typed ? nums.subarray(first, first + n) : Array.from(nums.subarray(first, first + n));
      }
      const o: Record<string, any> = {};
      for (const k of Object.keys(v)) o[k] = walk(v[k]);
      return o;
    }
    return v;
  };
  return walk(header);
}

/** A result too big for one reply comes as a ticket ("BSPC" | u32 flags | u64 id | u64 length, packed.rs) and is fetched
 *  in pieces with `piece(id, offset, len, z)` into one buffer. Returns null when `buf` is no ticket.
 *  Flags bit 0: the app can send a piece compressed (`z`, a BSZ1 container, see inflatePiece). Then the first piece is
 *  asked for compressed (a smaller one, a probe) and timed: the rest come compressed only when that was quicker than
 *  carrying them as they are would have been (compressing pays where the window's transfer is slow and the cores are
 *  free; on a fast transfer it costs more than it saves). `opts.z` forces it on or off. The bytes are the same either way. */
export async function fetchTicketed(buf: ArrayBuffer, piece: (id: number, offset: number, len: number, z?: boolean) => Promise<ArrayBuffer>, chunk = 256 * 1024 * 1024,
  opts: { z?: boolean; stats?: TransferStats } = {}): Promise<ArrayBuffer | null> {
  const u8 = new Uint8Array(buf);
  if (u8.length !== 24 || u8[0] !== 0x42 || u8[1] !== 0x53 || u8[2] !== 0x50 || u8[3] !== 0x43) return null;
  const dataView = new DataView(buf);
  const flags = dataView.getUint32(4, true);
  const id = Number(dataView.getBigUint64(8, true)), total = Number(dataView.getBigUint64(16, true));
  let whole: ArrayBuffer;
  try { whole = new ArrayBuffer(total); }
  catch { throw new Error(`The result is ${(total / 1e9).toFixed(1)} GB, more than this window can hold in one piece. Run it again with Keep less, or with a shorter stop time.`); }
  const out = new Uint8Array(whole);
  const canZ = (flags & 1) === 1 && typeof DecompressionStream === 'function' && opts.z !== false;
  // undecided: probe with a compressed piece of 1/8 of a chunk first
  let z: boolean | null = canZ ? (opts.z === true ? true : null) : false;
  const st = opts.stats;
  if (st) Object.assign(st, { pieces: 0, raw: 0, sent: 0, zPieces: 0, inflateMs: 0, decided: '' });
  // compressed pieces are inflated in a worker (where there is one) while the next piece comes: at most two at a time
  const jobs: Promise<unknown>[] = [];
  for (let at = 0; at < total;) {
    const want = Math.min(z === null ? Math.max(1, chunk >> 3) : chunk, total - at);
    const ask = z !== false;
    const t0 = performance.now();
    const b = await piece(id, at, want, ask || undefined);
    const t1 = performance.now();
    let n: number;
    const sent = b.byteLength;
    if (ask && isZ(b)) {
      n = zRawLength(b);
      if (n > total - at) throw new Error(`The result's piece at ${at} is longer than the result.`);
      // (read before the piece moves to the worker)
      const zMs = zipMs(b);
      const job = inflateAt(b, out, at);
      if (st) st.zPieces++;
      if (z === null) {
        // what carrying this piece as it is would have taken: the transfer time scaled to its raw size (the app's
        // compressing time, which it reports, is not transfer), against the compressed piece's time and its inflating
        const inflateMs = await job;
        if (st) st.inflateMs += inflateMs;
        const carry = Math.max(0, t1 - t0 - zMs);
        const asIs = carry * (n / sent), withZ = t1 - t0 + inflateMs;
        z = withZ < asIs * 0.9;
        if (st) st.decided = `${z ? 'compressed' : 'as is'}: ${withZ.toFixed(0)} ms compressed against about ${asIs.toFixed(0)} ms as is for ${(n / 1048576).toFixed(0)} MB`;
      } else {
        jobs.push(job.then(ms => { if (st) st.inflateMs += ms; }));
        if (jobs.length >= 2) await jobs.shift();
      }
    } else {
      const raw = new Uint8Array(b);
      if (raw.length > total - at) throw new Error(`The result's piece at ${at} is longer than the result.`);
      out.set(raw, at);
      n = raw.length;
      if (z === null) z = false;
    }
    if (st) { st.pieces++; st.raw += n; st.sent += sent; }
    if (!n) throw new Error(`The result stopped at ${at} of ${total} bytes.`);
    at += n;
  }
  await Promise.all(jobs);
  return whole;
}

/** How a ticketed result came (fetchTicketed's `opts.stats`, for the checks). */
export interface TransferStats { pieces: number; raw: number; sent: number; zPieces: number; inflateMs: number; decided: string }

/** The number of bytes a compressed piece holds (the sum of its blocks' lengths). */
export function zRawLength(b: ArrayBuffer): number {
  const dataView = new DataView(b), count = dataView.getUint32(4, true);
  let n = 0;
  for (let k = 0; k < count; k++) n += dataView.getUint32(12 + 8 * k, true);
  return n;
}

// ---- inflating off the main thread
let inflaterUp: Promise<Worker | null> | undefined;
let inflateSeq = 0;
const waiting = new Map<number, { ok: (r: { out: ArrayBuffer; ms: number }) => void; fail: (e: Error) => void }>();
/** The worker once it has said it is up (inflate.worker.ts), or null where there is none or it failed to start: a piece
 *  is handed to a worker only after that, because a handed-over piece cannot be taken back to inflate it here. */
function worker(): Promise<Worker | null> {
  if (inflaterUp) return inflaterUp;
  let w: Worker | null = null;
  try {
    w = typeof Worker === 'function' && typeof window !== 'undefined' ? new Worker(new URL('./inflate.worker.ts', import.meta.url), { type: 'module', name: 'betterspice-inflate' }) : null;
  } catch { w = null; }
  if (!w) return (inflaterUp = Promise.resolve(null));
  const up = w;
  return (inflaterUp = new Promise<Worker | null>(ready => {
    // a worker that neither says it is up nor fails within 5 s is not used (the page inflates the pieces itself)
    const late = setTimeout(() => { ready(null); inflaterUp = Promise.resolve(null); }, 5000);
    up.onmessage = (e: MessageEvent) => {
      if (e.data.ready) { clearTimeout(late); ready(up); return; }
      const j = waiting.get(e.data.id); if (!j) return; waiting.delete(e.data.id); if (e.data.err) j.fail(new Error(e.data.err)); else j.ok(e.data);
    };
    up.onerror = () => { clearTimeout(late); ready(null); for (const j of waiting.values()) j.fail(new Error('the inflating worker stopped')); waiting.clear(); inflaterUp = Promise.resolve(null); };
  }));
}
/** Inflate piece `b` into `out` at `at` (in the worker when there is one, which takes `b`, else here); resolves with
 *  the ms it took from the call. */
async function inflateAt(b: ArrayBuffer, out: Uint8Array, at: number): Promise<number> {
  const w = await worker();
  const t0 = performance.now();
  if (!w) { await inflatePiece(b, out, at); return performance.now() - t0; }
  const id = ++inflateSeq;
  const r = await new Promise<{ out: ArrayBuffer; ms: number }>((ok, fail) => { waiting.set(id, { ok, fail }); w.postMessage({ id, buf: b }, [b]); });
  out.set(new Uint8Array(r.out), at);
  return performance.now() - t0;
}

const isZ = (b: ArrayBuffer) => { const u = new Uint8Array(b, 0, Math.min(4, b.byteLength)); return u.length === 4 && u[0] === 0x42 && u[1] === 0x53 && u[2] === 0x5a && u[3] === 0x31; };
/** The time the app spent compressing the piece (µs in the container), in ms. */
const zipMs = (b: ArrayBuffer) => new DataView(b).getUint32(8, true) / 1000;

/** A compressed piece (packed.rs deflate_piece) into `out` at `at`; returns the number of bytes it holds.
 *    "BSZ1" | u32 block count | u32 µs spent compressing | per block: u32 length, u32 compressed length (0: stored) | blocks
 *  Every block is raw deflate on its own, inflated with DecompressionStream (all blocks at once). */
export async function inflatePiece(b: ArrayBuffer, out: Uint8Array, at: number): Promise<number> {
  const dataView = new DataView(b);
  if (!isZ(b)) throw new Error('compressed piece: bad magic (expected BSZ1)');
  const count = dataView.getUint32(4, true);
  let src = 12 + 8 * count, dst = at;
  const jobs: Promise<void>[] = [];
  for (let k = 0; k < count; k++) {
    const raw = dataView.getUint32(12 + 8 * k, true), zl = dataView.getUint32(16 + 8 * k, true);
    if (dst + raw > out.length) throw new Error('compressed piece: longer than the result');
    if (zl === 0) { out.set(new Uint8Array(b, src, raw), dst); src += raw; }
    else {
      const block = new Uint8Array(b, src, zl), to = dst;
      jobs.push((async () => {
        const ds = new DecompressionStream('deflate-raw');
        const w = ds.writable.getWriter();
        void w.write(block).catch(() => {}); void w.close().catch(() => {});
        const r = ds.readable.getReader();
        let o = to;
        for (;;) {
          const { done, value } = await r.read();
          if (done) break;
          if (o + value.length > to + raw) throw new Error('compressed piece: a block inflates past its length');
          out.set(value, o); o += value.length;
        }
        if (o !== to + raw) throw new Error(`compressed piece: a block gave ${o - to} of ${raw} bytes`);
      })());
      src += zl;
    }
    dst += raw;
  }
  if (src !== b.byteLength) throw new Error('compressed piece: its blocks do not fill it');
  await Promise.all(jobs);
  return dst - at;
}
