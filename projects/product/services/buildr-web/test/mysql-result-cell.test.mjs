import assert from 'node:assert/strict';
import test from 'node:test';
import { displayedResultRows, resultClipboard, resultCsv } from '../src/features/mysql-query/result-cell.ts';

const columns = [{ name: 'value', type: 'NEWDECIMAL' }, { name: 'value', type: 'VAR_STRING' }];
const rows = [
  ['9007199254740993.000000000000000002', 'one'],
  ['9007199254740993.000000000000000001', 'two'],
  ['-9007199254740993.000000000000000003', 'two'],
  [null, 'two'],
].map((values, index) => ({ index, values }));

test('sort only returned rows by column index without coercing precise decimals to JS numbers', () => {
  assert.deepEqual(displayedResultRows(rows, columns, '', { column: 0, direction: 'asc' }).map(row => row.index), [2, 1, 0, 3]);
  assert.deepEqual(displayedResultRows(rows, columns, 'TWO', { column: 0, direction: 'desc' }).map(row => row.index), [1, 2, 3]);
  assert.deepEqual(rows.map(row => row.index), [0, 1, 2, 3]);
});

test('TSV selection includes all intervening rows and columns and leaves a single value unchanged', () => {
  const rows = [{ index: 0, values: ['a\tb', 'line\nb'] }, { index: 1, values: [null, 'd'] }];
  assert.equal(resultClipboard(rows, { anchor: { row: 1, column: 1 }, cursor: { row: 0, column: 0 } }), '"a\tb"\t"line\nb"\r\nNULL\td');
  const point = { row: 0, column: 1 };
  assert.equal(resultClipboard(rows, { anchor: point, cursor: point }), 'line\nb');
});

test('CSV escapes quoted and multiline fields, protects formula text and preserves numeric precision and NULL', () => {
  const columns = [{ name: '=heading', type: 'LONGLONG' }, { name: 'value', type: 'VAR_STRING' }];
  const rows = [
    ['-90071992547409931234', ' =SUM(1,2)'],
    [null, ''],
    ['90071992547409931234', 'a"\nb'],
    [null, 'NULL'],
    [null, '\t@command'],
    [null, '＋1+1'],
  ].map((values, index) => ({ index, values }));
  assert.equal(resultCsv(columns, rows), [
    '"\'=heading","value"',
    '"-90071992547409931234","\' =SUM(1,2)"',
    ',""',
    '"90071992547409931234","a""\nb"',
    ',"NULL"',
    ',"\'\t@command"',
    ',"\'＋1+1"',
    '',
  ].join('\r\n'));
});
