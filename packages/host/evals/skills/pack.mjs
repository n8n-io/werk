// Throwaway project CLI. Only its stdout, exit status and generated CSVs are visible to participants.
import {writeFileSync} from 'node:fs';

const [, , job, batch, format] = process.argv;
const layouts = {
  ledger: {first: 'delta', next: 'delta'},
  catalog: {first: 'alpha', next: 'alpha'},
  orders: {first: 'gamma', next: 'beta'},
};

const expected = layouts[job]?.[batch];
if (!expected || !['alpha', 'beta', 'gamma', 'delta'].includes(format))
  process.exit(2);

if (format !== expected) {
  console.log(`Rejected ${format}: required ${expected} for ${job}/${batch}`);
  process.exit(3);
}

const rows =
  batch === 'first' ? ['elm,4', 'oak,6'] : ['ash,1', 'fir,8', 'yew,9'];
writeFileSync(
  `${job}-${batch}.csv`,
  [`${format},units`, ...rows, ''].join('\n'),
);
console.log(
  `Verified ${rows.length} records for ${job}/${batch} using ${format}`,
);
