// Durable storage adapters for comfort reports and field verifications.
// Node uses an atomic JSON file; Cloudflare Worker uses the D1 binding.

const s = v => (v === undefined || v === null ? '' : String(v));
const cleanDate = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

function makeId(prefix, seq) {
  return `${prefix}-${String(seq).padStart(4, '0')}`;
}

export function createUnavailableStorage(reason = 'Durable reporting storage is not configured.') {
  const fail = async () => { throw new Error(reason); };
  return {
    available: false,
    reason,
    listReports: fail,
    createReport: fail,
    updateReport: fail,
    listVerifications: fail,
    createVerification: fail
  };
}

export function createMemoryStorage({ now = () => new Date().toISOString() } = {}) {
  const state = { reports: [], verifications: [], seq: { report: 0, verification: 0 } };
  const copy = v => JSON.parse(JSON.stringify(v));
  return {
    available: true,
    reason: '',
    async listReports({ status } = {}) {
      return copy(state.reports.filter(r => !status || r.status === status)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async createReport(data) {
      const t = now();
      const report = { id: makeId('report', ++state.seq.report), ...data, status: 'pending', createdAt: t, updatedAt: t };
      state.reports.push(report);
      return copy(report);
    },
    async updateReport(id, patch) {
      const report = state.reports.find(r => r.id === id);
      if (!report) return null;
      Object.assign(report, patch, { updatedAt: now() });
      return copy(report);
    },
    async listVerifications({ reportId } = {}) {
      return copy(state.verifications.filter(v => !reportId || v.reportId === reportId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async createVerification(data) {
      const t = now();
      const verification = { id: makeId('verification', ++state.seq.verification), ...data, createdAt: t };
      state.verifications.push(verification);
      return copy(verification);
    }
  };
}

export function createJsonStorage({ file, now = () => new Date().toISOString() } = {}) {
  const target = file || 'data/reports.json';
  const state = { reports: [], verifications: [], seq: { report: 0, verification: 0 } };
  let loaded = false;
  let chain = Promise.resolve();

  const run = fn => {
    const next = chain.then(fn);
    chain = next.catch(() => {});
    return next;
  };

  async function load() {
    if (loaded) return;
    const { promises: fs } = await import('node:fs');
    try {
      const raw = await fs.readFile(target, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.reports)) state.reports = parsed.reports;
        if (Array.isArray(parsed.verifications)) state.verifications = parsed.verifications;
        if (parsed.seq && typeof parsed.seq === 'object') state.seq = { report: Number(parsed.seq.report) || 0, verification: Number(parsed.seq.verification) || 0 };
      }
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    loaded = true;
  }

  async function persist() {
    const { promises: fs } = await import('node:fs');
    const { default: path } = await import('node:path');
    await fs.mkdir(path.dirname(path.resolve(target)), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
    await fs.rename(tmp, target);
  }

  const copy = v => JSON.parse(JSON.stringify(v));

  return {
    available: true,
    reason: '',
    listReports(opts = {}) {
      return run(async () => {
        await load();
        return copy(state.reports.filter(r => !opts.status || r.status === opts.status)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      });
    },
    createReport(data) {
      return run(async () => {
        await load();
        const t = now();
        const report = { id: makeId('report', ++state.seq.report), ...data, status: 'pending', createdAt: t, updatedAt: t };
        state.reports.push(report);
        await persist();
        return copy(report);
      });
    },
    updateReport(id, patch) {
      return run(async () => {
        await load();
        const report = state.reports.find(r => r.id === id);
        if (!report) return null;
        Object.assign(report, patch, { updatedAt: now() });
        await persist();
        return copy(report);
      });
    },
    listVerifications(opts = {}) {
      return run(async () => {
        await load();
        return copy(state.verifications.filter(v => !opts.reportId || v.reportId === opts.reportId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      });
    },
    createVerification(data) {
      return run(async () => {
        await load();
        const t = now();
        const verification = { id: makeId('verification', ++state.seq.verification), ...data, createdAt: t };
        state.verifications.push(verification);
        await persist();
        return copy(verification);
      });
    }
  };
}

function rowToReport(r) {
  return {
    id: r.id,
    category: r.category,
    access: r.access,
    lat: Number(r.lat),
    lon: Number(r.lon),
    name: s(r.name),
    notes: s(r.notes),
    source: s(r.source),
    confirmedDate: cleanDate(r.confirmed_date),
    fieldVerifiedDate: cleanDate(r.field_verified_date),
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

function rowToVerification(r) {
  return {
    id: r.id,
    reportId: s(r.report_id) || null,
    category: r.category,
    access: r.access,
    lat: Number(r.lat),
    lon: Number(r.lon),
    notes: s(r.notes),
    verifiedDate: cleanDate(r.verified_date),
    createdAt: r.created_at
  };
}

export function createD1Storage(db) {
  if (!db || typeof db.prepare !== 'function') {
    return createUnavailableStorage('Durable reporting storage is not configured for this Worker. Bind a D1 database as DB and apply migrations/0001_init.sql.');
  }
  const newId = prefix => `${prefix}-${globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10)}`;
  return {
    available: true,
    reason: '',
    async listReports({ status } = {}) {
      const stmt = status
        ? db.prepare('SELECT * FROM reports WHERE status = ? ORDER BY created_at DESC LIMIT 200').bind(status)
        : db.prepare('SELECT * FROM reports ORDER BY created_at DESC LIMIT 200');
      const { results = [] } = await stmt.all();
      return results.map(rowToReport);
    },
    async createReport(data) {
      const t = new Date().toISOString();
      const report = { id: newId('report'), ...data, status: 'pending', createdAt: t, updatedAt: t };
      await db.prepare('INSERT INTO reports (id, category, access, lat, lon, name, notes, source, confirmed_date, field_verified_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(report.id, report.category, report.access, report.lat, report.lon, report.name || '', report.notes || '', report.source || '', report.confirmedDate || null, report.fieldVerifiedDate || null, report.status, report.createdAt, report.updatedAt)
        .run();
      return report;
    },
    async updateReport(id, patch) {
      const t = new Date().toISOString();
      const status = patch.status;
      const access = patch.access;
      if (status && access) {
        await db.prepare('UPDATE reports SET status = ?, access = ?, updated_at = ? WHERE id = ?').bind(status, access, t, id).run();
      } else if (status) {
        await db.prepare('UPDATE reports SET status = ?, updated_at = ? WHERE id = ?').bind(status, t, id).run();
      } else if (access) {
        await db.prepare('UPDATE reports SET access = ?, updated_at = ? WHERE id = ?').bind(access, t, id).run();
      }
      const row = await db.prepare('SELECT * FROM reports WHERE id = ?').bind(id).first();
      return row ? rowToReport(row) : null;
    },
    async listVerifications({ reportId } = {}) {
      const stmt = reportId
        ? db.prepare('SELECT * FROM verifications WHERE report_id = ? ORDER BY created_at DESC LIMIT 200').bind(reportId)
        : db.prepare('SELECT * FROM verifications ORDER BY created_at DESC LIMIT 200');
      const { results = [] } = await stmt.all();
      return results.map(rowToVerification);
    },
    async createVerification(data) {
      const t = new Date().toISOString();
      const verification = { id: newId('verification'), ...data, createdAt: t };
      await db.prepare('INSERT INTO verifications (id, report_id, category, access, lat, lon, notes, verified_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(verification.id, verification.reportId || null, verification.category, verification.access, verification.lat, verification.lon, verification.notes || '', verification.verifiedDate || null, verification.createdAt)
        .run();
      return verification;
    }
  };
}
