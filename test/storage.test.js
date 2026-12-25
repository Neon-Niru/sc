import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createJsonStorage, createD1Storage, createUnavailableStorage } from '../lib/storage.js';

test('JSON storage persists reports and verifications atomically with separate dates', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shade-storage-'));
  const file = path.join(dir, 'reports.json');
  try {
    const storage = createJsonStorage({ file });
    assert.equal(storage.available, true);
    const created = await storage.createReport({
      category: 'seating', access: 'public', lat: 13.08, lon: 80.27, name: 'Bench', notes: '', source: 'walk',
      confirmedDate: '2026-12-20', fieldVerifiedDate: null
    });
    assert.equal(created.status, 'pending');
    assert.match(created.id, /^report-\d+$/);
    const updated = await storage.updateReport(created.id, { status: 'approved' });
    assert.equal(updated.status, 'approved');
    assert.equal(await storage.updateReport('missing', { status: 'rejected' }), null);
    await storage.createVerification({ reportId: created.id, category: 'seating', access: 'public', lat: 13.08, lon: 80.27, notes: 'ok', verifiedDate: '2026-12-23' });

    // A fresh adapter reads the same file, proving the write was persisted.
    const again = createJsonStorage({ file });
    const reports = await again.listReports();
    assert.equal(reports.length, 1);
    assert.equal(reports[0].confirmedDate, '2026-12-20');
    assert.equal(reports[0].fieldVerifiedDate, null);
    assert.equal((await again.listReports({ status: 'approved' })).length, 1);
    assert.equal((await again.listReports({ status: 'pending' })).length, 0);
    const verifications = await again.listVerifications({ reportId: created.id });
    assert.equal(verifications.length, 1);
    assert.equal(verifications[0].verifiedDate, '2026-12-23');
    const tmpLeftovers = (await fs.readdir(dir)).filter(f => f.endsWith('.tmp'));
    assert.deepEqual(tmpLeftovers, []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('unavailable and unbound D1 storage fail cleanly and report availability', async () => {
  const unavailable = createUnavailableStorage('no durable storage');
  assert.equal(unavailable.available, false);
  await assert.rejects(() => unavailable.listReports(), /no durable storage/);
  const noBinding = createD1Storage(undefined);
  assert.equal(noBinding.available, false);
  assert.ok(noBinding.reason.includes('D1'));
  await assert.rejects(() => noBinding.createReport({}), /D1/);
});

test('D1 adapter maps rows and binds writes through the D1 prepare API', async () => {
  const calls = [];
  const row = { id: 'report-1', category: 'tree', access: 'unknown', lat: 13.08, lon: 80.27, name: 'Tree', notes: '', source: 'osm', confirmed_date: null, field_verified_date: '2026-12-22', status: 'pending', created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' };
  let lastStatus = row.status;
  const db = {
    prepare(sql) {
      const entry = { sql, params: [] };
      calls.push(entry);
      const stmt = {
        bind(...params) { entry.params = params; return stmt; },
        async run() { if (sql.startsWith('UPDATE reports') && entry.params.length === 3) lastStatus = entry.params[0]; return { success: true }; },
        async all() { return { results: [row] }; },
        async first() { return { ...row, status: lastStatus }; }
      };
      return stmt;
    }
  };
  const storage = createD1Storage(db);
  assert.equal(storage.available, true);
  const list = await storage.listReports();
  assert.equal(list[0].id, 'report-1');
  assert.equal(list[0].fieldVerifiedDate, '2026-12-22');
  assert.equal(list[0].confirmedDate, null);
  const created = await storage.createReport({ category: 'shelter', access: 'public', lat: 13, lon: 80, name: 'Bus stop', notes: '', source: '', confirmedDate: null, fieldVerifiedDate: null });
  assert.equal(created.status, 'pending');
  assert.ok(calls.some(c => c.sql.startsWith('INSERT INTO reports')));
  const updated = await storage.updateReport('report-1', { status: 'approved' });
  assert.equal(updated.status, 'approved');
  const verifications = await storage.listVerifications();
  assert.equal(verifications[0].fieldVerifiedDate, undefined);
  assert.equal(verifications[0].notes, '');
});
