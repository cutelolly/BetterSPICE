// LU with partial pivoting on a flat row-major matrix (S x S), two ways with the same bits:
// - DenseLu: the dense algorithm (the pivot is the largest |entry| at or below the diagonal, the first of equals; rows
//   swapped; only nonzero multipliers and nonzero pivot-row entries used), kept as the reference;
// - Lu: the same algorithm on the sparsity pattern of the last factorization (sparse refactor). The pattern of A (every
//   position that has held a nonzero), the pivot order and the fill are kept from one factorization to the next; each
//   factorization checks that A has no nonzero outside the pattern and that every pivot the dense search would choose is
//   the one kept, else it runs the dense algorithm and keeps its pattern and order. The rows are not moved (a position's
//   row is perm[position]); every entry gets the same updates in the same order as in the dense algorithm and every solve
//   sums the same products in the same order, so the results are bit for bit those of DenseLu (ui/tests/js-sparse-lu-f18).

/** Dense LU with partial pivoting (the reference of Lu). */
export class DenseLu {
  S = 0;
  M = new Float64Array(0);
  perm = new Int32Array(0);
  idx = new Int32Array(0);
  /** the rows below the pivot with a nonzero in its column (factor's work list) */
  rows = new Int32Array(0);
  /** Column index where factoring failed (singular), or -1. */
  failCol = -1;

  /** Factor a copy of the matrix (size x size). Returns false when singular. */
  factor(matrix: Float64Array, size: number): boolean {
    if (this.S !== size) {
      this.S = size; this.M = new Float64Array(size * size); this.perm = new Int32Array(size); this.idx = new Int32Array(size); this.rows = new Int32Array(size);
    }
    const factors = this.M, permutation = this.perm, pivotColumns = this.idx, nonzeroRows = this.rows;
    factors.set(matrix.subarray(0, size * size));
    for (let row = 0; row < size; row++) permutation[row] = row;
    this.failCol = -1;
    for (let column = 0; column < size; column++) {
      // the pivot (the largest |M[r][c]|, r >= c, the first of equals) and the rows below with a nonzero in column c, in one
      // pass: the elimination then visits only those rows (each row's update is its own, so the order of the rows does not
      // change a bit, and a row whose entry is 0 was skipped before as well)
      const diagonalBeforeSwap = factors[column * size + column];
      let pivotRow = column, largestMagnitude = Math.abs(diagonalBeforeSwap), nonzeroRowCount = 0;
      for (let row = column + 1; row < size; row++) {
        const entry = factors[row * size + column];
        if (entry !== 0) { nonzeroRows[nonzeroRowCount++] = row; const magnitude = Math.abs(entry); if (magnitude > largestMagnitude) { largestMagnitude = magnitude; pivotRow = row; } }
      }
      if (largestMagnitude < 1e-18) { this.failCol = column; return false; }
      if (pivotRow !== column) {
        const currentRowOffset = column * size, pivotRowOffset = pivotRow * size;
        for (let columnIndex = 0; columnIndex < size; columnIndex++) { const temporary = factors[currentRowOffset + columnIndex]; factors[currentRowOffset + columnIndex] = factors[pivotRowOffset + columnIndex]; factors[pivotRowOffset + columnIndex] = temporary; }
        const temporaryPermutation = permutation[column]; permutation[column] = permutation[pivotRow]; permutation[pivotRow] = temporaryPermutation;
        // pivotRow now holds the old row from `column`: it stays in the list only when that row had a nonzero in that column
        if (diagonalBeforeSwap === 0) { let writeIndex = 0; for (let rowListIndex = 0; rowListIndex < nonzeroRowCount; rowListIndex++) if (nonzeroRows[rowListIndex] !== pivotRow) nonzeroRows[writeIndex++] = nonzeroRows[rowListIndex]; nonzeroRowCount = writeIndex; }
      }
      const pivotRowOffset = column * size, pivotValue = factors[pivotRowOffset + column];
      // the nonzero columns of the pivot row once, then only those in every row below (the same operations in the same
      // order as the full loop that skipped the zeros, so the same bits)
      let pivotColumnCount = 0;
      for (let columnIndex = column + 1; columnIndex < size; columnIndex++) if (factors[pivotRowOffset + columnIndex] !== 0) pivotColumns[pivotColumnCount++] = columnIndex;
      for (let rowListIndex = 0; rowListIndex < nonzeroRowCount; rowListIndex++) {
        const row = nonzeroRows[rowListIndex], targetRowOffset = row * size;
        const entryValue = factors[targetRowOffset + column];
        if (entryValue === 0) continue;
        const multiplier = entryValue / pivotValue;
        factors[targetRowOffset + column] = multiplier;
        for (let pivotColumnIndex = 0; pivotColumnIndex < pivotColumnCount; pivotColumnIndex++) { const columnIndex = pivotColumns[pivotColumnIndex]; factors[targetRowOffset + columnIndex] -= multiplier * factors[pivotRowOffset + columnIndex]; }
      }
    }
    return true;
  }

  /** Solve with the last factorization: solution = A^-1 rhs. */
  solve(rhs: Float64Array, solution: Float64Array) {
    const size = this.S, factors = this.M, permutation = this.perm;
    for (let position = 0; position < size; position++) solution[position] = rhs[permutation[position]];
    for (let row = 1; row < size; row++) {
      const rowOffset = row * size;
      let sum = solution[row];
      for (let column = 0; column < row; column++) { const multiplier = factors[rowOffset + column]; if (multiplier !== 0) sum -= multiplier * solution[column]; }
      solution[row] = sum;
    }
    for (let row = size - 1; row >= 0; row--) {
      const rowOffset = row * size;
      let sum = solution[row];
      for (let column = row + 1; column < size; column++) { const multiplier = factors[rowOffset + column]; if (multiplier !== 0) sum -= multiplier * solution[column]; }
      solution[row] = sum / factors[rowOffset + row];
    }
  }
}

/** One pivot order and the pattern of its factors (Lu): per column c the row at position c before the pivot search, the
 *  pivot row, the candidates (the rows at positions after c that can hold an entry in column c, in position order), the
 *  rows eliminated and the pivot row's columns after c (its U row); per position the columns of its row's multipliers. */
interface LuSym {
  rowBeforePivot: Int32Array; pivotRows: Int32Array;
  candidatePtr: Int32Array; candidateRow: Int32Array; eliminationPtr: Int32Array; eliminationRow: Int32Array; upperPtr: Int32Array; upperColumn: Int32Array;
  lowerPtr: Int32Array; lowerColumn: Int32Array; lastUsed: number;
  // the same, compiled to positions in M: per column whether it has candidates or rows to eliminate (else only the
  // pivot's size is checked), the diagonal before the search, each candidate's entry in the column, the pivot; per row
  // eliminated its multiplier's place and its updates (target, the pivot row's entry it takes)
  hasColumnWork: Uint8Array; diagonalOffset: Int32Array; candidateValueOffset: Int32Array; pivotValueOffset: Int32Array; multiplierOffset: Int32Array; updatePairPtr: Int32Array; updateTargetSource: Int32Array;
}
/** the pivot orders kept (an MNA matrix of a switching circuit goes between a few as its parts switch) */
const LU_KEEP = 256;

export class Lu {
  S = 0;
  /** the factors by original row: a row's multipliers (the columns before its position) and its U entries */
  M = new Float64Array(0);
  /** position -> original row */
  perm = new Int32Array(0);
  /** Column index where factoring failed (singular), or -1. */
  failCol = -1;
  /** factorizations along a kept pattern, with a switch to another kept order on the way, with the dense algorithm (from
   *  the start, or from the column where the pivot differed), and the new nonzero positions of A seen */
  stats = { sparse: 0, switched: 0, dense: 0, denseFrom: 0, newEntry: 0, trusted: 0 };
  /** 1 at every position outside the pattern of A (the stamp guard of devices.ts watches these) */
  mask = new Uint8Array(0);
  /** counts the pattern's resets (a new size): a matrix found zero outside the pattern stays so while this is the same
   *  (the pattern only grows in between) */
  epoch = 0;
  /** tests: every trusted factorization checks A outside the pattern too, and every factorization and solve is done by
   *  DenseLu as well and compared bit for bit (Object.is on every factor entry, the pivot order and the solution); a
   *  difference throws */
  static verify = false;
  private denseReference: DenseLu | null = null;
  // the pattern of A (membership by position), the positions outside it, its rows (sorted columns) for the products
  private patternPresent = new Uint8Array(0);
  private outsidePattern = new Int32Array(0);
  private matrixRowPtr = new Int32Array(1);
  private matrixColumn = new Int32Array(0);
  private orders: LuSym[] = [];
  private currentOrder: LuSym | null = null;
  private useCounter = 0;
  private pivotColumnWork = new Int32Array(0);
  private nonzeroRowWork = new Int32Array(0);
  private rowBeforePivotWork = new Int32Array(0);
  private pivotRowsWork = new Int32Array(0);

  private resize(size: number) {
    this.S = size; this.M = new Float64Array(size * size); this.perm = new Int32Array(size); this.pivotColumnWork = new Int32Array(size); this.nonzeroRowWork = new Int32Array(size);
    this.patternPresent = new Uint8Array(size * size); this.rowBeforePivotWork = new Int32Array(size); this.pivotRowsWork = new Int32Array(size);
    this.orders = []; this.currentOrder = null; this.epoch++; this.buildPattern();
  }

  /** the positions outside the pattern of A, and its rows */
  private buildPattern() {
    const size = this.S, patternPresent = this.patternPresent, outsidePositions: number[] = [], rowPtr = new Int32Array(size + 1), columnIndices: number[] = [];
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) { if (patternPresent[row * size + column]) columnIndices.push(column); else outsidePositions.push(row * size + column); }
      rowPtr[row + 1] = columnIndices.length;
    }
    this.outsidePattern = Int32Array.from(outsidePositions); this.matrixRowPtr = rowPtr; this.matrixColumn = Int32Array.from(columnIndices);
    const mask = new Uint8Array(size * size); for (const position of this.outsidePattern) mask[position] = 1; this.mask = mask;
  }

  /** Whether there is a pattern of A (and so a mask) for this size. */
  ready(): boolean { return this.currentOrder !== null; }

  /** Whether the matrix (size x size, this size) is zero at every position outside the pattern of A (false before a pattern). */
  zeroOutside(matrix: Float64Array, size: number): boolean {
    if (this.S !== size || !this.currentOrder) return false;
    const outsidePositions = this.outsidePattern;
    for (let outsideIndex = 0; outsideIndex < outsidePositions.length; outsideIndex++) if (matrix[outsidePositions[outsideIndex]] !== 0) return false;
    return true;
  }

  /** Factor a copy of A (S x S). Returns false when singular. `trusted`: the caller knows that A is zero outside the
   *  pattern (a matrix zeroOutside found so in this epoch, plus stamps the guard saw leave no nonzero outside it), so the
   *  check of those positions is left out. */
  factor(matrix: Float64Array, size: number, trusted = false): boolean {
    if (!Lu.verify) return this.factorWithPattern(matrix, size, trusted);
    const succeeded = this.factorWithPattern(matrix, size, trusted), dense = this.denseReference ?? (this.denseReference = new DenseLu()), denseSucceeded = dense.factor(matrix, size);
    if (succeeded !== denseSucceeded || (!succeeded && this.failCol !== dense.failCol)) throw new Error(`Lu: factor ${succeeded} at column ${this.failCol}, DenseLu ${denseSucceeded} at ${dense.failCol}`);
    if (succeeded) for (let row = 0; row < size; row++) {
      if (this.perm[row] !== dense.perm[row]) throw new Error(`Lu: pivot row ${this.perm[row]} at ${row}, DenseLu ${dense.perm[row]}`);
      for (let column = 0; column < size; column++) if (!Object.is(this.M[this.perm[row] * size + column], dense.M[row * size + column])) throw new Error(`Lu: factor entry ${row},${column} ${this.M[this.perm[row] * size + column]}, DenseLu ${dense.M[row * size + column]}`);
    }
    return succeeded;
  }
  private factorWithPattern(matrix: Float64Array, size: number, trusted: boolean): boolean {
    if (this.S !== size) { this.resize(size); trusted = false; }
    const factors = this.M;
    factors.set(matrix.subarray(0, size * size));
    this.failCol = -1;
    let order = this.currentOrder;
    if (!order) return this.dense(matrix, 0);
    // a nonzero outside the pattern of A: the pattern grows and every kept order is built again
    const outsidePositions = this.outsidePattern;
    if (!trusted) { for (let outsideIndex = 0; outsideIndex < outsidePositions.length; outsideIndex++) if (matrix[outsidePositions[outsideIndex]] !== 0) { this.stats.newEntry++; return this.dense(matrix, 0); } }
    else {
      this.stats.trusted++;
      if (Lu.verify) for (let outsideIndex = 0; outsideIndex < outsidePositions.length; outsideIndex++) if (matrix[outsidePositions[outsideIndex]] !== 0) throw new Error(`Lu: a nonzero outside the pattern at ${outsidePositions[outsideIndex]} in a trusted factorization (a matrix write the stamp guard did not see)`);
    }
    let pivotRows = order.pivotRows, candidatePtr = order.candidatePtr, candidateRow = order.candidateRow, eliminationPtr = order.eliminationPtr, hasColumnWork = order.hasColumnWork, diagonalOffset = order.diagonalOffset, candidateValueOffset = order.candidateValueOffset, pivotValueOffset = order.pivotValueOffset, multiplierOffset = order.multiplierOffset, updatePairPtr = order.updatePairPtr, updateTargetSource = order.updateTargetSource;
    let switched = false;
    for (let column = 0; column < size; column++) {
      // a column without candidates or rows to eliminate: its pivot is the row at c, only its size decides
      if (hasColumnWork[column] === 0) { if (Math.abs(factors[diagonalOffset[column]]) < 1e-18) { this.failCol = column; return false; } continue; }
      // the dense pivot search over the rows that can hold an entry in column c, in position order (the same rows for
      // every kept order with the same pivots before c)
      let selectedPivotRow = order.rowBeforePivot[column], largestMagnitude = Math.abs(factors[diagonalOffset[column]]);
      for (let candidateIndex = candidatePtr[column], candidateEnd = candidatePtr[column + 1]; candidateIndex < candidateEnd; candidateIndex++) {
        const entry = factors[candidateValueOffset[candidateIndex]];
        if (entry !== 0) { const magnitude = Math.abs(entry); if (magnitude > largestMagnitude) { largestMagnitude = magnitude; selectedPivotRow = candidateRow[candidateIndex]; } }
      }
      if (largestMagnitude < 1e-18) { this.failCol = column; return false; }
      if (selectedPivotRow !== pivotRows[column]) {
        // another pivot: a kept order with the same pivots before c and this one goes on from here, else the dense
        // algorithm does (M is the dense algorithm's matrix up to here, the rows in other places)
        const matchingOrder = this.findMatchingOrder(pivotRows, column, selectedPivotRow);
        if (!matchingOrder) return this.dense(matrix, column, order);
        order = matchingOrder; switched = true;
        pivotRows = order.pivotRows; candidatePtr = order.candidatePtr; candidateRow = order.candidateRow; eliminationPtr = order.eliminationPtr; hasColumnWork = order.hasColumnWork; diagonalOffset = order.diagonalOffset; candidateValueOffset = order.candidateValueOffset; pivotValueOffset = order.pivotValueOffset; multiplierOffset = order.multiplierOffset; updatePairPtr = order.updatePairPtr; updateTargetSource = order.updateTargetSource;
      }
      // every row with an entry in column c takes m times the pivot row (its nonzero entries after c: a zero is left out,
      // as the dense algorithm's list of the pivot row's nonzero columns does)
      const pivotValue = factors[pivotValueOffset[column]];
      for (let eliminationIndex = eliminationPtr[column], eliminationEnd = eliminationPtr[column + 1]; eliminationIndex < eliminationEnd; eliminationIndex++) {
        const multiplierPosition = multiplierOffset[eliminationIndex], entryValue = factors[multiplierPosition];
        if (entryValue === 0) continue;
        const multiplier = entryValue / pivotValue;
        factors[multiplierPosition] = multiplier;
        for (let updateIndex = updatePairPtr[eliminationIndex], updateEnd = updatePairPtr[eliminationIndex + 1]; updateIndex < updateEnd; updateIndex += 2) { const pivotEntry = factors[updateTargetSource[updateIndex + 1]]; if (pivotEntry !== 0) factors[updateTargetSource[updateIndex]] -= multiplier * pivotEntry; }
      }
    }
    if (switched) { this.stats.switched++; this.activateOrder(order); } else this.stats.sparse++;
    this.perm.set(pivotRows);
    return true;
  }

  /** a kept order with the pivots of `pivotPrefix` before column column and pivot row selectedPivotRow at column */
  private findMatchingOrder(pivotPrefix: Int32Array, column: number, selectedPivotRow: number): LuSym | null {
    for (const order of this.orders) {
      const candidatePivotRows = order.pivotRows;
      if (candidatePivotRows[column] !== selectedPivotRow) continue;
      let prefixIndex = 0; while (prefixIndex < column && candidatePivotRows[prefixIndex] === pivotPrefix[prefixIndex]) prefixIndex++;
      if (prefixIndex === column) return order;
    }
    return null;
  }

  private activateOrder(order: LuSym) { this.currentOrder = order; order.lastUsed = ++this.useCounter; }

  /** The dense algorithm on M from column c0 without moving rows (M holds the dense algorithm's matrix after the columns
   *  before c0, with the pivot order of `from` there; from the start: M a copy of A, the pattern of A grown by its new
   *  nonzeros), then its pivot order and pattern kept. */
  private dense(matrix: Float64Array, startColumn: number, from: LuSym | null = null): boolean {
    const size = this.S, factors = this.M, permutation = this.perm, pivotColumns = this.pivotColumnWork, nonzeroRows = this.nonzeroRowWork, rowBeforePivot = this.rowBeforePivotWork, pivotRows = this.pivotRowsWork, patternPresent = this.patternPresent;
    if (startColumn === 0) {
      this.stats.dense++;
      let patternGrown = false;
      for (let position = 0; position < size * size; position++) if (matrix[position] !== 0 && !patternPresent[position]) { patternPresent[position] = 1; patternGrown = true; }
      if (patternGrown) { this.buildPattern(); this.orders = []; this.currentOrder = null; }
      for (let position = 0; position < size; position++) permutation[position] = position;
    } else {
      this.stats.denseFrom++;
      // the positions after the pivots before startColumn
      for (let position = 0; position < size; position++) permutation[position] = position;
      for (let column = 0; column < startColumn; column++) {
        const rowAtStart = from!.rowBeforePivot[column], pivotRow = from!.pivotRows[column];
        rowBeforePivot[column] = rowAtStart; pivotRows[column] = pivotRow;
        if (pivotRow !== rowAtStart) { let pivotPosition = column + 1; while (permutation[pivotPosition] !== pivotRow) pivotPosition++; permutation[pivotPosition] = rowAtStart; permutation[column] = pivotRow; }
      }
    }
    for (let column = startColumn; column < size; column++) {
      const rowAtStart = permutation[column], diagonalBeforeSwap = factors[rowAtStart * size + column];
      let pivotPosition = column, largestMagnitude = Math.abs(diagonalBeforeSwap), nonzeroRowCount = 0;
      for (let position = column + 1; position < size; position++) {
        const entry = factors[permutation[position] * size + column];
        if (entry !== 0) { nonzeroRows[nonzeroRowCount++] = position; const magnitude = Math.abs(entry); if (magnitude > largestMagnitude) { largestMagnitude = magnitude; pivotPosition = position; } }
      }
      if (largestMagnitude < 1e-18) { this.failCol = column; return false; }
      rowBeforePivot[column] = rowAtStart;
      if (pivotPosition !== column) {
        permutation[column] = permutation[pivotPosition]; permutation[pivotPosition] = rowAtStart;
        // position pivotPosition now holds the old row at column: it is eliminated only when that row had a nonzero in column column
        if (diagonalBeforeSwap === 0) { let writeIndex = 0; for (let rowListIndex = 0; rowListIndex < nonzeroRowCount; rowListIndex++) if (nonzeroRows[rowListIndex] !== pivotPosition) nonzeroRows[writeIndex++] = nonzeroRows[rowListIndex]; nonzeroRowCount = writeIndex; }
      }
      pivotRows[column] = permutation[column];
      const pivotRowOffset = permutation[column] * size, pivotValue = factors[pivotRowOffset + column];
      let pivotColumnCount = 0;
      for (let columnIndex = column + 1; columnIndex < size; columnIndex++) if (factors[pivotRowOffset + columnIndex] !== 0) pivotColumns[pivotColumnCount++] = columnIndex;
      for (let rowListIndex = 0; rowListIndex < nonzeroRowCount; rowListIndex++) {
        const targetRowOffset = permutation[nonzeroRows[rowListIndex]] * size;
        const entryValue = factors[targetRowOffset + column];
        if (entryValue === 0) continue;
        const multiplier = entryValue / pivotValue;
        factors[targetRowOffset + column] = multiplier;
        for (let pivotColumnIndex = 0; pivotColumnIndex < pivotColumnCount; pivotColumnIndex++) { const columnIndex = pivotColumns[pivotColumnIndex]; factors[targetRowOffset + columnIndex] -= multiplier * factors[pivotRowOffset + columnIndex]; }
      }
    }
    // keep this order (the least recently used one makes room)
    const order = this.buildSymbolic(rowBeforePivot, pivotRows);
    if (this.orders.length >= LU_KEEP) { let leastRecentIndex = 0; for (let orderIndex = 1; orderIndex < this.orders.length; orderIndex++) if (this.orders[orderIndex].lastUsed < this.orders[leastRecentIndex].lastUsed) leastRecentIndex = orderIndex; this.orders.splice(leastRecentIndex, 1); }
    this.orders.push(order);
    this.activateOrder(order);
    return true;
  }

  /** The pattern of the factors for a pivot order: from the pattern of A and the fill of every elimination (a row
   *  eliminated in column c takes the pivot row's columns after c). */
  private buildSymbolic(rowBeforePivotInput: Int32Array, pivotRowsInput: Int32Array): LuSym {
    const size = this.S, factorPattern = Uint8Array.from(this.patternPresent), rowBeforePivot = rowBeforePivotInput.slice(), pivotRows = pivotRowsInput.slice();
    const rowPositions = new Int32Array(size); for (let position = 0; position < size; position++) rowPositions[position] = position;
    const candidateRows: number[] = [], eliminatedRows: number[] = [], upperColumns: number[] = [];
    const candidatePtr = new Int32Array(size + 1), eliminationPtr = new Int32Array(size + 1), upperPtr = new Int32Array(size + 1);
    for (let column = 0; column < size; column++) {
      const rowAtStart = rowBeforePivot[column], pivotRow = pivotRows[column];
      if (rowPositions[column] !== rowAtStart) throw new Error('Lu: pivot order out of step');
      let pivotPosition = -1;
      for (let position = column + 1; position < size; position++) { const row = rowPositions[position]; if (factorPattern[row * size + column]) candidateRows.push(row); if (row === pivotRow) pivotPosition = position; }
      if (pivotRow !== rowAtStart) { if (pivotPosition < 0) throw new Error('Lu: pivot row not found'); rowPositions[pivotPosition] = rowAtStart; rowPositions[column] = pivotRow; }
      candidatePtr[column + 1] = candidateRows.length;
      const eliminationStart = eliminatedRows.length;
      for (let position = column + 1; position < size; position++) { const row = rowPositions[position]; if (factorPattern[row * size + column]) eliminatedRows.push(row); }
      eliminationPtr[column + 1] = eliminatedRows.length;
      const upperStart = upperColumns.length;
      for (let columnIndex = column + 1; columnIndex < size; columnIndex++) if (factorPattern[pivotRow * size + columnIndex]) upperColumns.push(columnIndex);
      upperPtr[column + 1] = upperColumns.length;
      for (let eliminationListIndex = eliminationStart; eliminationListIndex < eliminatedRows.length; eliminationListIndex++) { const rowOffset = eliminatedRows[eliminationListIndex] * size; for (let upperListIndex = upperStart; upperListIndex < upperColumns.length; upperListIndex++) factorPattern[rowOffset + upperColumns[upperListIndex]] = 1; }
    }
    const lowerColumns: number[] = [], lowerPtr = new Int32Array(size + 1);
    for (let position = 0; position < size; position++) { const rowOffset = pivotRows[position] * size; for (let column = 0; column < position; column++) if (factorPattern[rowOffset + column]) lowerColumns.push(column); lowerPtr[position + 1] = lowerColumns.length; }
    // compiled to positions in M
    const hasColumnWork = new Uint8Array(size), diagonalOffset = new Int32Array(size), pivotValueOffset = new Int32Array(size), candidateValueOffset = new Int32Array(candidateRows.length), multiplierOffset = new Int32Array(eliminatedRows.length);
    const updatePairPtr = new Int32Array(eliminatedRows.length + 1), updateTargetSource: number[] = [];
    for (let column = 0; column < size; column++) {
      hasColumnWork[column] = candidatePtr[column + 1] > candidatePtr[column] || eliminationPtr[column + 1] > eliminationPtr[column] ? 1 : 0;
      diagonalOffset[column] = rowBeforePivot[column] * size + column; pivotValueOffset[column] = pivotRows[column] * size + column;
      for (let candidateIndex = candidatePtr[column]; candidateIndex < candidatePtr[column + 1]; candidateIndex++) candidateValueOffset[candidateIndex] = candidateRows[candidateIndex] * size + column;
      for (let eliminationIndex = eliminationPtr[column]; eliminationIndex < eliminationPtr[column + 1]; eliminationIndex++) {
        const targetRowOffset = eliminatedRows[eliminationIndex] * size, pivotRowOffset = pivotRows[column] * size;
        multiplierOffset[eliminationIndex] = targetRowOffset + column;
        for (let upperIndex = upperPtr[column]; upperIndex < upperPtr[column + 1]; upperIndex++) updateTargetSource.push(targetRowOffset + upperColumns[upperIndex], pivotRowOffset + upperColumns[upperIndex]);
        updatePairPtr[eliminationIndex + 1] = updateTargetSource.length;
      }
    }
    return {
      rowBeforePivot, pivotRows, candidatePtr, candidateRow: Int32Array.from(candidateRows), eliminationPtr, eliminationRow: Int32Array.from(eliminatedRows), upperPtr, upperColumn: Int32Array.from(upperColumns), lowerPtr, lowerColumn: Int32Array.from(lowerColumns), lastUsed: 0,
      hasColumnWork, diagonalOffset, candidateValueOffset, pivotValueOffset, multiplierOffset, updatePairPtr, updateTargetSource: Int32Array.from(updateTargetSource),
    };
  }

  /** Solve with the last factorization: x = A^-1 z. */
  solve(rhs: Float64Array, solution: Float64Array) {
    if (!Lu.verify || !this.denseReference) return this.solveWithPattern(rhs, solution);
    const denseSolution = new Float64Array(this.S); this.denseReference.solve(rhs, denseSolution); this.solveWithPattern(rhs, solution);
    for (let row = 0; row < this.S; row++) if (!Object.is(solution[row], denseSolution[row])) throw new Error(`Lu: solution ${row} ${solution[row]}, DenseLu ${denseSolution[row]}`);
  }
  private solveWithPattern(rhs: Float64Array, solution: Float64Array) {
    const size = this.S, factors = this.M, permutation = this.perm, order = this.currentOrder!;
    if (size === 0) return;
    const lowerPtr = order.lowerPtr, lowerColumn = order.lowerColumn, upperPtr = order.upperPtr, upperColumn = order.upperColumn;
    for (let position = 0; position < size; position++) solution[position] = rhs[permutation[position]];
    for (let position = 1; position < size; position++) {
      const rowOffset = permutation[position] * size;
      let sum = solution[position];
      for (let lowerIndex = lowerPtr[position], lowerEnd = lowerPtr[position + 1]; lowerIndex < lowerEnd; lowerIndex++) { const column = lowerColumn[lowerIndex], multiplier = factors[rowOffset + column]; if (multiplier !== 0) sum -= multiplier * solution[column]; }
      solution[position] = sum;
    }
    for (let position = size - 1; position >= 0; position--) {
      const rowOffset = permutation[position] * size;
      let sum = solution[position];
      for (let upperIndex = upperPtr[position], upperEnd = upperPtr[position + 1]; upperIndex < upperEnd; upperIndex++) { const column = upperColumn[upperIndex], multiplier = factors[rowOffset + column]; if (multiplier !== 0) sum -= multiplier * solution[column]; }
      solution[position] = sum / factors[rowOffset + position];
    }
  }

  /** residual = rhs - matrix solution over the pattern of A (each row's nonzeros in column order, as the dense loop that skips zeros), for
   *  the A last factored. */
  residual(matrix: Float64Array, solution: Float64Array, rhs: Float64Array, residual: Float64Array) {
    const size = this.S, rowPtr = this.matrixRowPtr, columnIndices = this.matrixColumn;
    for (let row = 0; row < size; row++) {
      const rowOffset = row * size; let sum = rhs[row];
      for (let entryIndex = rowPtr[row], entryEnd = rowPtr[row + 1]; entryIndex < entryEnd; entryIndex++) { const column = columnIndices[entryIndex], value = matrix[rowOffset + column]; if (value !== 0) sum -= value * solution[column]; }
      residual[row] = sum;
    }
  }

  /** The largest row sum of |A_ik x_k| over the pattern of A, for the A last factored. */
  rowAbsMax(matrix: Float64Array, solution: Float64Array): number {
    const size = this.S, rowPtr = this.matrixRowPtr, columnIndices = this.matrixColumn;
    let maximum = 0;
    for (let row = 0; row < size; row++) {
      const rowOffset = row * size; let rowSum = 0;
      for (let entryIndex = rowPtr[row], entryEnd = rowPtr[row + 1]; entryIndex < entryEnd; entryIndex++) { const column = columnIndices[entryIndex], value = matrix[rowOffset + column]; if (value !== 0) rowSum += Math.abs(value * solution[column]); }
      if (rowSum > maximum) maximum = rowSum;
    }
    return maximum;
  }
}

export function pnjlim(newVoltage: number, oldVoltage: number, nTimesThermalVoltage: number, criticalVoltage: number): number {
  if (newVoltage > criticalVoltage && Math.abs(newVoltage - oldVoltage) > nTimesThermalVoltage + nTimesThermalVoltage) {
    if (oldVoltage > 0) {
      const logArgument = 1 + (newVoltage - oldVoltage) / nTimesThermalVoltage;
      return logArgument > 0 ? oldVoltage + nTimesThermalVoltage * Math.log(logArgument) : criticalVoltage;
    }
    return nTimesThermalVoltage * Math.log(newVoltage / nTimesThermalVoltage);
  }
  if (newVoltage < 0) {
    const limit = oldVoltage > 0 ? -oldVoltage - 1 : 2 * oldVoltage - 1;
    return newVoltage < limit ? limit : newVoltage;
  }
  return newVoltage;
}
/** pnjlim and whether it limited (num.rs pnjlim's flag, which sets LoadCtx noncon). */
export function pnjlimL(newVoltage: number, oldVoltage: number, nTimesThermalVoltage: number, criticalVoltage: number): [number, boolean] {
  if (newVoltage > criticalVoltage && Math.abs(newVoltage - oldVoltage) > nTimesThermalVoltage + nTimesThermalVoltage) {
    if (oldVoltage > 0) {
      const logArgument = 1 + (newVoltage - oldVoltage) / nTimesThermalVoltage;
      return [logArgument > 0 ? oldVoltage + nTimesThermalVoltage * Math.log(logArgument) : criticalVoltage, true];
    }
    return [nTimesThermalVoltage * Math.log(newVoltage / nTimesThermalVoltage), true];
  }
  if (newVoltage < 0) {
    const limit = oldVoltage > 0 ? -oldVoltage - 1 : 2 * oldVoltage - 1;
    return newVoltage < limit ? [limit, true] : [newVoltage, false];
  }
  return [newVoltage, false];
}
