// The live engine's whole frame (every node voltage and pin current) at the scope's sample spacing, so a paused playhead
// reads the moment under it, not the nearest of the UI's ~30-per-second copies. One flat buffer, no object per frame.
// When the budget is full every other frame goes and the spacing doubles (like the scope history): a long run keeps its
// start at a coarser spacing.

const MAX_FLOATS = 8e6;
const MAX_FRAMES = 1 << 18;

export class SnapRing {
  private buffer = new Float64Array(0);
  private recordLength = 0;
  private nodeVoltageCount = 0;
  private capacity = 0;
  private frameCount = 0;
  private stride = 1;
  private skippedFrames = 0;
  private lastTime = -Infinity;
  /** `tail`: a short memory of the newest frames at a fixed spacing (the Energy view): when full the oldest half goes and the
   *  spacing stays, where the playhead's ring thins itself and doubles the spacing */
  private tail: boolean;
  constructor(tail = false) { this.tail = tail; }

  reset() { this.frameCount = 0; this.stride = 1; this.skippedFrames = 0; this.lastTime = -Infinity; this.recordLength = 0; this.buffer = new Float64Array(0); }
  get count() { return this.frameCount; }
  get spacing() { return this.stride; }

  push(time: number, nodeV: Float64Array, pinI: Float64Array) {
    const recordLength = 1 + nodeV.length + pinI.length;
    // the circuit changed shape, or the run went back in time: what is stored belongs to another run
    if (recordLength !== this.recordLength || time < this.lastTime) {
      this.reset();
      this.recordLength = recordLength; this.nodeVoltageCount = nodeV.length;
      this.capacity = Math.max(64, Math.min(MAX_FRAMES, Math.floor((this.tail ? 3e6 : MAX_FLOATS) / recordLength)));
    }
    if (time === this.lastTime) return;
    if (this.skippedFrames > 0) { this.skippedFrames--; return; }
    this.skippedFrames = this.stride - 1;
    if (this.frameCount === this.capacity && this.tail) {
      const keep = this.frameCount >> 1;
      this.buffer.copyWithin(0, (this.frameCount - keep) * recordLength, this.frameCount * recordLength);
      this.frameCount = keep;
    } else if (this.frameCount === this.capacity) {
      for (let sourceIndex = 1; 2 * sourceIndex < this.frameCount; sourceIndex++) this.buffer.copyWithin(sourceIndex * recordLength, 2 * sourceIndex * recordLength, (2 * sourceIndex + 1) * recordLength);
      this.frameCount = (this.frameCount + 1) >> 1;
      this.stride *= 2; this.skippedFrames = this.stride - 1;
    }
    if ((this.frameCount + 1) * recordLength > this.buffer.length) {
      const grown = new Float64Array(Math.min(this.capacity, Math.max(256, this.frameCount * 2)) * recordLength);
      grown.set(this.buffer.subarray(0, this.frameCount * recordLength));
      this.buffer = grown;
    }
    const recordOffset = this.frameCount * recordLength;
    this.buffer[recordOffset] = time; this.buffer.set(nodeV, recordOffset + 1); this.buffer.set(pinI, recordOffset + 1 + nodeV.length);
    this.frameCount++; this.lastTime = time;
  }

  /** The stored frames after run time `from`, at most about `max` of them (every k-th, the newest always), as one flat copy:
   *  per frame [t, node voltages, pin currents]. For the Energy view, which averages over what the engine really did
   *  between two UI frames instead of the one frame it was shown. */
  range(from: number, max: number): { n: number; rec: number; nv: number; data: Float64Array } | null {
    if (!this.frameCount) return null;
    const recordLength = this.recordLength, buffer = this.buffer;
    let low = 0, high = this.frameCount;
    while (low < high) { const middle = (low + high) >> 1; if (buffer[middle * recordLength] <= from) low = middle + 1; else high = middle; }
    const count = this.frameCount - low;
    if (count <= 0) return null;
    const step = Math.max(1, Math.ceil(count / Math.max(2, max)));
    const pickedFrameIndexes: number[] = [];
    for (let frameIndex = low; frameIndex < this.frameCount; frameIndex += step) pickedFrameIndexes.push(frameIndex);
    if (pickedFrameIndexes[pickedFrameIndexes.length - 1] !== this.frameCount - 1) pickedFrameIndexes.push(this.frameCount - 1);
    const data = new Float64Array(pickedFrameIndexes.length * recordLength);
    pickedFrameIndexes.forEach((frameIndex, pickIndex) => data.set(buffer.subarray(frameIndex * recordLength, (frameIndex + 1) * recordLength), pickIndex * recordLength));
    return { n: pickedFrameIndexes.length, rec: recordLength, nv: this.nodeVoltageCount, data };
  }

  /** The stored frame nearest to run time `time` (copies, ready to transfer). */
  at(time: number): { time: number; nodeV: Float64Array; pinI: Float64Array } | null {
    if (!this.frameCount) return null;
    const recordLength = this.recordLength, buffer = this.buffer;
    let low = 0, high = this.frameCount - 1;
    while (low < high) { const middle = (low + high) >> 1; if (buffer[middle * recordLength] < time) low = middle + 1; else high = middle; }
    if (low > 0 && Math.abs(buffer[(low - 1) * recordLength] - time) < Math.abs(buffer[low * recordLength] - time)) low--;
    const recordOffset = low * recordLength;
    return { time: buffer[recordOffset], nodeV: buffer.slice(recordOffset + 1, recordOffset + 1 + this.nodeVoltageCount), pinI: buffer.slice(recordOffset + 1 + this.nodeVoltageCount, recordOffset + recordLength) };
  }
}
