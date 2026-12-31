export function resultCell(value: unknown): string {
  if (value === null) return 'NULL';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value ?? '');
}

type ResultColumn = { name: string; type: string };
export type ResultRow = { index: number; values: unknown[] };
export type ResultSort = { column: number; direction: 'asc' | 'desc' };
export type ResultPoint = { row: number; column: number };
export type ResultSelection = { anchor: ResultPoint; cursor: ResultPoint };

const NUMBER_TYPES = new Set(['DECIMAL', 'NEWDECIMAL', 'DOUBLE', 'FLOAT', 'TINY', 'SHORT', 'LONG', 'LONGLONG', 'INT24', 'YEAR']);
const DATE_TYPES = new Set(['DATE', 'NEWDATE', 'DATETIME', 'DATETIME2', 'TIMESTAMP', 'TIMESTAMP2']);
const textOrder = new Intl.Collator(undefined, { numeric: true });
const numericText = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i;

function exactNumber(value: string) {
  const match = numericText.exec(value);
  if (!match) return null;
  const [, sign, whole, fractional = '', exponent = '0'] = match;
  const combined = whole + fractional;
  const significant = combined.replace(/^0+/, '');
  const digits = significant.replace(/0+$/, '');
  const leadingZeros = combined.length - significant.length;
  return { sign: digits ? (sign === '-' ? -1 : 1) : 0, magnitude: whole.length - leadingZeros + Number(exponent), digits };
}

function compareNumbers(left: string, right: string): number | undefined {
  const a = exactNumber(left), b = exactNumber(right);
  if (!a || !b) return undefined;
  if (a.sign !== b.sign || !a.sign) return a.sign - b.sign;
  const length = Math.max(a.digits.length, b.digits.length);
  const aDigits = a.digits.padEnd(length, '0'), bDigits = b.digits.padEnd(length, '0');
  return a.sign * (a.magnitude - b.magnitude || Number(aDigits > bDigits) - Number(aDigits < bDigits));
}

function timeSeconds(value: string) {
  const parts = /^(-?)(\d+):(\d\d):(\d\d(?:\.\d+)?)$/.exec(value);
  if (!parts) return NaN;
  return (parts[1] ? -1 : 1) * (Number(parts[2]) * 3600 + Number(parts[3]) * 60 + Number(parts[4]));
}

function compareResultCells(left: unknown, right: unknown, type: string) {
  const a = resultCell(left), b = resultCell(right);
  if (NUMBER_TYPES.has(type)) return compareNumbers(a, b) ?? textOrder.compare(a, b);
  if (DATE_TYPES.has(type)) return Number(a > b) - Number(a < b);
  if (type === 'TIME' || type === 'TIME2') return timeSeconds(a) - timeSeconds(b) || textOrder.compare(a, b);
  return textOrder.compare(a, b);
}

export function displayedResultRows(rows: ResultRow[], columns: ResultColumn[], search: string, sort: ResultSort | null) {
  const query = search.trim().toLocaleLowerCase();
  const visible = query ? rows.filter(({ values }) => values.some(value => resultCell(value).toLocaleLowerCase().includes(query))) : rows;
  if (!sort) return visible;
  const { column, direction } = sort;
  const type = columns[column]?.type;
  if (!type) return visible;
  return visible.slice().sort((a, b) => {
    const left = a.values[column], right = b.values[column];
    if (left == null || right == null) return Number(left == null) - Number(right == null);
    return (direction === 'asc' ? 1 : -1) * compareResultCells(left, right, type) || a.index - b.index;
  });
}

export function selectionBounds({ anchor, cursor }: ResultSelection) {
  return {
    firstRow: Math.min(anchor.row, cursor.row), lastRow: Math.max(anchor.row, cursor.row),
    firstColumn: Math.min(anchor.column, cursor.column), lastColumn: Math.max(anchor.column, cursor.column),
  };
}

function delimitCell(text: string) {
  return '"' + text.replaceAll('"', '""') + '"';
}

export function resultClipboard(rows: ResultRow[], selection: ResultSelection) {
  const { firstRow, lastRow, firstColumn, lastColumn } = selectionBounds(selection);
  if (firstRow === lastRow && firstColumn === lastColumn) return resultCell(rows[firstRow].values[firstColumn]);
  return rows.slice(firstRow, lastRow + 1).map(({ values }) => values.slice(firstColumn, lastColumn + 1).map(value => {
    const text = resultCell(value);
    return /[\t\r\n"]/.test(text) ? delimitCell(text) : text;
  }).join('\t')).join('\r\n');
}

// Keep SQL NULL as an unquoted empty field and text (including the empty string) quoted.
export function resultCsv(columns: ResultColumn[], rows: ResultRow[]) {
  const safeField = (text: string, numeric: boolean) => {
    const formula = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(text);
    return delimitCell(formula && !(numeric && numericText.test(text)) ? "'" + text : text);
  };
  const lines = [columns.map(column => safeField(column.name, false)).join(',')];
  for (const { values } of rows) {
    lines.push(columns.map((column, index) => values[index] == null ? '' : safeField(resultCell(values[index]), NUMBER_TYPES.has(column.type))).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
