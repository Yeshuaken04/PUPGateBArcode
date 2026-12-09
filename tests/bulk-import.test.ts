import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { normalizeHeader, normalizeId, normalizePhone } from '../src/lib/import/normalize.ts';
import { StudentFormSchema } from '../src/lib/validation/schemas.ts';

// Same alias list the modal uses for the ID column.
const ID_ALIASES = [
  'id', 'id / student number', 'studentnumber', 'idnumber', 'student_number', 'studentid',
  'studentno', 'idno', 'employeeid', 'employeenumber', 'employeeno', 'facultyid', 'idnum',
];

function findColumn(row: Record<string, unknown>, aliases: string[]): string {
  for (const alias of aliases) {
    const key = Object.keys(row).find((k) => normalizeHeader(k) === normalizeHeader(alias));
    if (key !== undefined && row[key] != null) return String(row[key]).trim();
  }
  return '';
}

test('the official template header "ID / Student Number" is recognised (was the bulk-upload bug)', () => {
  // Round-trip a real .xlsx with the template's headers, as the browser does.
  const ws = XLSX.utils.json_to_sheet([
    { 'ID / Student Number': '2021-12345', 'Role / Category': 'faculty', 'First Name': 'Juan' },
    { 'ID / Student Number': 202100456, 'Role / Category': 'student', 'First Name': 'Ana' },
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(XLSX.read(buf, { type: 'buffer' }).Sheets.Sheet1);

  assert.equal(findColumn(rows[0], ID_ALIASES), '2021-12345');
  assert.equal(findColumn(rows[1], ID_ALIASES), '202100456'); // numeric Excel cell
  assert.equal(findColumn(rows[0], ['role', 'role / category']), 'faculty');
});

test('other common ID headers are recognised', () => {
  for (const header of ['ID', 'Student No.', 'Student_Number', 'ID Number', 'Student ID', 'Employee ID']) {
    assert.equal(findColumn({ [header]: 'X-1' }, ID_ALIASES), 'X-1', header);
  }
});

test('IDs typed or pasted with Excel dashes / invisible characters pass server validation', () => {
  const pasted = ['2021–12345', '2021—12345', '​2021-12345 ', ' 2021‑12345 '];
  for (const raw of pasted) {
    const id = normalizeId(raw);
    assert.equal(id, '2021-12345', JSON.stringify(raw));
    const parsed = StudentFormSchema.safeParse({ student_number: id, first_name: 'Juan', last_name: 'Cruz' });
    assert.equal(parsed.success, true, JSON.stringify(raw));
  }
});

test('genuinely invalid IDs are still rejected', () => {
  for (const id of ['2021/12345', '2021 12345', '-1', 'ab']) {
    const parsed = StudentFormSchema.safeParse({ student_number: normalizeId(id), first_name: 'Juan', last_name: 'Cruz' });
    assert.equal(parsed.success, false, id);
  }
});

test('phone numbers that lost their leading zero in Excel are restored', () => {
  assert.equal(normalizePhone('9171234567'), '09171234567');
  assert.equal(normalizePhone('0917 123 4567'), '09171234567');
  assert.equal(normalizePhone('639171234567'), '09171234567');
  assert.equal(normalizePhone('+63 917-123-4567'), '+639171234567');
  assert.equal(normalizePhone('12345'), '12345'); // left for validation to reject
});
