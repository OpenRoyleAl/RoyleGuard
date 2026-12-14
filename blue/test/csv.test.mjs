import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseCsv, csvToObjects, toCsv } from '../src/csv.mjs';
import { main } from '../src/cli.mjs';

test('csv: quotes, embedded commas, newlines and CRLF', () => {
  const text = 'id,text\r\n1,"He said ""go"", then left."\r\n2,"two\nlines"\r\n';
  const { header, rows } = csvToObjects(text);
  assert.deepEqual(header, ['id', 'text']);
  assert.equal(rows[0].text, 'He said "go", then left.');
  assert.equal(rows[1].text, 'two\nlines');
});

test('csv: UTF-8 BOM and trailing newline', () => {
  const { rows } = csvToObjects('\ufeffid,text\n1,plain\n');
  assert.deepEqual(rows, [{ id: '1', text: 'plain' }]);
});

test('csv: writer round-trips special characters', () => {
  const rows = [{ id: '1', text: 'a, "b"\nc' }];
  const csv = toCsv(rows, ['id', 'text']);
  assert.deepEqual(csvToObjects(csv).rows, rows);
});

test('csv: blank lines are skipped when mapping rows', () => {
  assert.deepEqual(csvToObjects('a,b\n\n1,2\n').rows, [{ a: '1', b: '2' }]);
});

function capture() {
  const out = [];
  const err = [];
  return { io: { out: (s) => out.push(s), err: (s) => err.push(s) }, out, err };
}

test('cli audit --csv --format kaggle writes id,status', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'royle-csv-'));
  try {
    const input = join(dir, 'in.csv');
    const output = join(dir, 'out.csv');
    writeFileSync(input, 'id,text\n1,The release approved the auditor.\n2,"Two\nlines."\n');
    const c = capture();
    const code = await main(['audit', '--csv', input, '--out', output, '--format', 'kaggle'], {}, c.io);
    assert.equal(code, 0);
    const { header, rows } = csvToObjects(readFileSync(output, 'utf8'));
    assert.deepEqual(header, ['id', 'status']);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].id, '1');
    assert.ok(rows[0].status);
    assert.match(c.err.join(''), /2 row\(s\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli audit --csv --format full keeps readings and operations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'royle-csv-'));
  try {
    const input = join(dir, 'in.csv');
    const output = join(dir, 'out.csv');
    writeFileSync(input, 'id,text\nx,The decision was made by the committee.\n');
    const c = capture();
    const code = await main(['audit', '--csv', input, '--out', output], {}, c.io);
    assert.equal(code, 0);
    const row = csvToObjects(readFileSync(output, 'utf8')).rows[0];
    assert.equal(row.id, 'x');
    assert.match(row.operations, /AGENCY INVERTED \(actor demoted after verb\)=1/);
    assert.ok(row.words);
    assert.ok(row.PIC);
    assert.ok(row.battery_status);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli audit --csv rejects a missing text column', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'royle-csv-'));
  try {
    const input = join(dir, 'in.csv');
    writeFileSync(input, 'id,body\n1,hello\n');
    const c = capture();
    const code = await main(['audit', '--csv', input, '--out', join(dir, 'out.csv')], {}, c.io);
    assert.equal(code, 1);
    assert.match(c.err.join(''), /no "text" column/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
