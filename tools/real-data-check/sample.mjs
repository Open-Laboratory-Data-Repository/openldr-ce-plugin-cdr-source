// Which rows of the table the check samples.
//
// `makePicker(total, sampleSize)` returns a function to call with row index 0, 1, 2, ... in key
// order. It says whether to take that row. With more rows than the sample size it takes row
// floor(i * total / sampleSize) for i from 0 to sampleSize - 1: exactly sampleSize rows, spread
// across the whole table. With no more rows than the sample size it takes every row.
export function makePicker(total, sampleSize) {
  if (total <= sampleSize) return () => true;
  let taken = 0;
  let target = 0;
  return (index) => {
    if (index !== target) return false;
    taken++;
    target = taken < sampleSize ? Math.floor((taken * total) / sampleSize) : Infinity;
    return true;
  };
}
