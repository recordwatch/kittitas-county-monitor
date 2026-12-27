// Header checks and the drop guard. Pages are built in the live page's shape
// (checked 2026-12-09) with made-up people, so these never touch ./data or the
// network. End-to-end runs use SKIP_DETAILS=1 (no postbacks).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseRoster, parseDetails, ROSTER_HEADERS, RELEASED_HEADERS, DETAILS_HEADERS } from '../scrapers/kittitas.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const th = hs => hs.map(h => `<th>${h}</th>`).join('');
const td = cs => cs.map(c => `<td>${c}</td>`).join('');
const button = id => `<input type="button" class="get-details" id="id-${id}" value="Details">`;

const person = n => ({ n, id: String(50000 + n), localId: String(100000 + n) });
const people = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => person(from + i));

function page(here, released = [], { hereTh = ROSTER_HEADERS, releasedTh = RELEASED_HEADERS } = {}) {
  const hereRows = here.map(p => `<tr class="inmateRow">${td([`LAST${p.n}, FIRST`, '44', 'ELLENSBURG, WA', p.localId,
    p.arrest ?? '12/3/2026 8:15:00 PM', button(p.id), 'VINE'])}</tr>`).join('');
  const relRows = released.map(p => `<tr>${td([`LAST${p.n}, FIRST`, '44', 'ELLENSBURG, WA',
    p.arrest ?? '12/3/2026 8:15:00 PM', p.releasedAt ?? '12/9/2026 9:30:00 AM', button(p.id), 'VINE'])}</tr>`).join('');
  return '<html><body><form>' +
    '<input type="hidden" id="__VIEWSTATE" value="vs"><input type="hidden" id="__VIEWSTATEGENERATOR" value="g">' +
    '<input type="hidden" id="__EVENTVALIDATION" value="ev">' +
    `<table id="tblRoster-here"><thead><tr>${th(hereTh)}</tr></thead><tbody>${hereRows}</tbody></table>` +
    `<table id="tblRoster-released"><thead><tr>${th(releasedTh)}</tr></thead><tbody>${relRows}</tbody></table>` +
    '</form></body></html>';
}

function detailsPage(headers = DETAILS_HEADERS) {
  return '<html><body><div id="pnDetails">LAST1, FIRST Sex: M Offenses: ' +
    `<table><tr>${th(headers)}</tr><tr>${td(['9A.56.050', 'THEFT 3', '26-1-00001-19', 'LDC'])}</tr></table>` +
    ' Total Bail: $2,500.00</div></body></html>';
}

const changed = expected => ({
  renamed: expected.map((h, i) => (i === 1 ? `${h} X` : h)),
  reordered: [expected[1], expected[0], ...expected.slice(2)],
  added: [...expected, 'Extra'],
  missing: expected.slice(0, -1),
  none: [],
});

// ── Parser header checks ─────────────────────────────────────────────────────

test('expected headers: both tables and the details panel parse', () => {
  const r = parseRoster(page([person(1)], [person(2)]));
  assert.equal(r.releasedHeaderError, null);
  assert.equal(r.inCustody[0].id, '50001');
  assert.equal(r.inCustody[0].bookedAt, '2026-12-03T20:15:00');
  assert.equal(r.released[0].releasedAt, '2026-12-09T09:30:00');
  const d = parseDetails(detailsPage());
  assert.equal(d.sex, 'M');
  assert.equal(d.bondTotal, 2500);
  assert.deepEqual(d.charges[0], { description: 'THEFT 3', statute: '9A.56.050', caseNumber: '26-1-00001-19', court: 'LDC' });
});

test('in-custody headers renamed, reordered, added, missing or absent: throws', () => {
  for (const [name, hs] of Object.entries(changed(ROSTER_HEADERS))) {
    assert.throws(() => parseRoster(page([person(1)], [], { hereTh: hs })), /Roster: column headers changed/, name);
  }
  assert.throws(() => parseRoster('<html><body>Site maintenance</body></html>'), /Roster: column headers changed/, 'placeholder page');
});

test('released headers changed: released table dropped, error returned, in-custody still parses', () => {
  for (const [name, hs] of Object.entries(changed(RELEASED_HEADERS))) {
    const r = parseRoster(page([person(1)], [person(2)], { releasedTh: hs }));
    assert.equal(r.inCustody.length, 1, name);
    assert.equal(r.released.length, 0, name);
    assert.match(r.releasedHeaderError, /Released: column headers changed/, name);
  }
});

test('details headers changed: throws (fetchDetails turns it into a failed fetch)', () => {
  for (const [name, hs] of Object.entries(changed(DETAILS_HEADERS))) {
    assert.throws(() => parseDetails(detailsPage(hs)), /Details: column headers changed/, name);
  }
  assert.equal(parseDetails('<html><body>error</body></html>'), null, 'no details panel -> null, as before');
});

// ── End to end: the real scrape.js against built pages in a temp DATA_DIR ────

function scrapeWith(n, html, env = {}, edit = l => l) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kittitas-test-'));
  const log = Array.from({ length: n }, (_, i) => ({
    id: String(50001 + i), localId: String(100001 + i), name: `LAST${i + 1}, FIRST`, age: 44, city: 'ELLENSBURG, WA',
    bookedAt: '2026-12-03T20:15:00', sex: 'M', charges: [], bondTotal: null, detailsCheckedAt: '2026-12-09T09:00:00',
    status: 'in_custody', firstSeen: '2026-12-03T20:47:00', releasedAt: null, baseline: false,
  }));
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(path.join(dir, 'data/change_log.json'), JSON.stringify(edit(log)));
  fs.writeFileSync(path.join(dir, 'data/status.json'), JSON.stringify({ inCustody: n, lastUpdated: '2026-12-09T10:00:00' }));
  fs.writeFileSync(path.join(dir, 'page.html'), html);
  // stdout and stderr both kept: a run that succeeds can still log an error.
  const run = spawnSync('node', ['scrape.js'], { cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, DATA_DIR: path.join(dir, 'data'), ROSTER_HTML_FILE: path.join(dir, 'page.html'),
      SKIP_DETAILS: '1', ALLOW_LARGE_DROP: '', ...env } });
  const after = JSON.parse(fs.readFileSync(path.join(dir, 'data/change_log.json'), 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  const released = after.filter(e => e.status === 'released');
  return { code: run.status, out: `${run.stdout}${run.stderr}`, rows: after.length, after,
    released: released.length, official: released.filter(e => e.releaseSource === 'official').length };
}

test('guard: 8 of 100 leave (worst real run) -> goes through', () => {
  const r = scrapeWith(100, page(people(1, 92)));
  assert.equal(r.code, 0, r.out);
  assert.equal(r.released, 8);
});

test('guard: 15 of 100 leave -> goes through; 16 -> stops, nothing released', () => {
  assert.equal(scrapeWith(100, page(people(1, 85))).code, 0);
  const r = scrapeWith(100, page(people(1, 84)));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /16 of the 100 in custody last run are missing/);
  assert.equal(r.released, 0);
});

test('guard: 20 missing stops; allow_large_drop accepts it', () => {
  const html = page(people(1, 80));
  assert.equal(scrapeWith(100, html).code, 1);
  const ok = scrapeWith(100, html, { ALLOW_LARGE_DROP: '1' });
  assert.equal(ok.code, 0, ok.out);
  assert.equal(ok.released, 20);
  assert.match(ok.out, /ALLOW_LARGE_DROP: accepting 20 of 100 missing/);
});

test('guard: 20 missing hidden by 20 junk new rows (head count flat) -> stops', () => {
  const r = scrapeWith(100, page([...people(1, 80), ...people(501, 520)]));
  assert.equal(r.code, 1, r.out);
  assert.equal(r.rows, 100);
});

test('Details buttons gone (no booking ids) under the same header -> stops, nothing released', () => {
  const html = page(people(1, 100)).replace(/<input type="button" class="get-details"[^>]*>/g, '');
  const r = scrapeWith(100, html);
  assert.equal(r.code, 1, r.out);
  assert.equal(r.released, 0);
});

test('extra in-custody column (header and cells) -> stops, nothing released', () => {
  const html = page(people(1, 100), [], { hereTh: ['Photo', ...ROSTER_HEADERS] })
    .replace(/<tr class="inmateRow"><td>/g, '<tr class="inmateRow"><td>img</td><td>');
  const r = scrapeWith(100, html);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Roster: column headers changed/);
  assert.equal(r.released, 0);
});

test('released table: good header gives official; changed header falls back to observed', () => {
  const good = scrapeWith(3, page(people(1, 2), [person(3)]));
  assert.equal(good.code, 0, good.out);
  assert.equal(good.official, 1);
  const bad = scrapeWith(3, page(people(1, 2), [person(3)], { releasedTh: [...RELEASED_HEADERS, 'Extra'] }));
  assert.equal(bad.code, 0, bad.out);
  assert.match(bad.out, /Released: column headers changed/);
  assert.equal(bad.released, 1);
  assert.equal(bad.official, 0);
});

test('guard: small roster, 5 of 8 leave -> goes through; 6 of 8 -> stops', () => {
  assert.equal(scrapeWith(8, page(people(1, 3))).released, 5);
  assert.equal(scrapeWith(8, page(people(1, 2))).code, 1);
});

test('empty roster or a maintenance page -> stops', () => {
  assert.equal(scrapeWith(8, page([])).code, 1);
  const r = scrapeWith(8, '<html><body>Site maintenance</body></html>');
  assert.equal(r.code, 1);
  assert.match(r.out, /Roster: column headers changed/);
});

// ── Release times: only a time that parses is official ───────────────────────

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const BAD_TIMES = { blank: '', pending: 'Pending', 'date only': '12/9/2026', 'out of range': '12/9/2026 13:75:00 PM', garbage: 'N/A' };

test('released table with an unparseable release time: release is observed at our scrape time, never official', () => {
  for (const [label, value] of Object.entries(BAD_TIMES)) {
    const r = scrapeWith(3, page(people(1, 2), [{ ...person(3), releasedAt: value }]));
    assert.equal(r.code, 0, `${label}: ${r.out}`);
    const e = r.after.find(x => x.id === person(3).id);
    assert.equal(e.status, 'released', label);
    assert.equal(e.releaseSource, 'observed', `${label}: labeled ${e.releaseSource} with releasedAt ${JSON.stringify(e.releasedAt)}`);
    assert.match(e.releasedAt, ISO, label);
  }
});

test('earlier observed release, released table now shows an unparseable time: stays observed', () => {
  const r = scrapeWith(2, page(people(1, 2), [{ ...person(3), releasedAt: 'Pending' }]), {}, log => [...log, {
    ...log[0], id: person(3).id, localId: person(3).localId, name: 'LAST3, FIRST',
    status: 'released', releasedAt: '2026-12-26T09:00:00', releaseSource: 'observed',
  }]);
  assert.equal(r.code, 0, r.out);
  const e = r.after.find(x => x.id === person(3).id);
  assert.equal(e.releaseSource, 'observed', `releasedAt ${JSON.stringify(e.releasedAt)}`);
  assert.equal(e.releasedAt, '2026-12-26T09:00:00');
});

test('released-list-only booking with an unparseable time: not stored as official', () => {
  const r = scrapeWith(2, page(people(1, 2), [{ ...person(9), releasedAt: 'Pending' }]));
  assert.equal(r.code, 0, r.out);
  const bad = r.after.filter(e => e.releaseSource === 'official' && !ISO.test(e.releasedAt || ''));
  assert.deepEqual(bad.map(e => [e.id, e.releasedAt]), []);
});

test('a good release time is still official (control)', () => {
  const r = scrapeWith(3, page(people(1, 2), [person(3)]));
  const e = r.after.find(x => x.id === person(3).id);
  assert.equal(e.releaseSource, 'official');
  assert.equal(e.releasedAt, '2026-12-09T09:30:00');
});

// ── Reappearance: a released booking listed again keeps its release ─────────

const releasedFirst = (extra = {}) => log => log.map((e, i) => i === 0
  ? { ...e, status: 'released', releasedAt: '2026-12-08T14:00:00', releaseSource: 'official', ...extra } : e);

test('reappearance: release undone, kept in releaseReversals, REAPPEARED logged, no duplicate', () => {
  const r = scrapeWith(3, page(people(1, 3)), {}, releasedFirst());
  assert.equal(r.code, 0, r.out);
  assert.equal(r.rows, 3);
  const e = r.after.find(x => x.id === person(1).id);
  assert.equal(e.status, 'in_custody');
  assert.equal(e.releasedAt, null);
  assert.equal(e.releaseSource, null);
  assert.match(r.out, /REAPPEARED/);
  assert.equal(e.releaseReversals?.length, 1, 'no releaseReversals kept');
  assert.equal(e.releaseReversals[0].releasedAt, '2026-12-08T14:00:00');
  assert.equal(e.releaseReversals[0].releaseSource, 'official');
  assert.match(e.releaseReversals[0].reversedAt, ISO);
});

test('reappearance a second time: earlier reversal kept, new one added after it', () => {
  const earlier = { releasedAt: '2026-12-05T10:00:00', releaseSource: 'observed', reversedAt: '2026-12-05T11:00:00' };
  const r = scrapeWith(3, page(people(1, 3)), {}, releasedFirst({ releaseReversals: [earlier] }));
  const e = r.after.find(x => x.id === person(1).id);
  assert.equal(e.releaseReversals?.length, 2);
  assert.deepEqual(e.releaseReversals[0], earlier);
  assert.equal(e.releaseReversals[1].releasedAt, '2026-12-08T14:00:00');
});

test('released-list-only booking later listed in custody: reversal kept', () => {
  const r = scrapeWith(3, page(people(1, 3)), {}, releasedFirst({ fromReleasedList: true }));
  const e = r.after.find(x => x.id === person(1).id);
  assert.equal(e.status, 'in_custody');
  assert.equal(e.releaseReversals?.length, 1);
});

test('someone simply still in custody: no REAPPEARED line, no releaseReversals', () => {
  const r = scrapeWith(3, page(people(1, 3)));
  assert.doesNotMatch(r.out, /REAPPEARED/);
  assert.ok(r.after.every(e => !e.releaseReversals));
});

test('isLocalIso: only a real time in range passes', async () => {
  const { isLocalIso } = await import('../scrapers/kittitas.js');
  for (const ok of ['2026-12-09T09:30:00', '2026-12-31T23:59:59', '2028-02-29T00:00:00']) assert.equal(isLocalIso(ok), true, ok);
  for (const bad of [null, undefined, '', 'Pending', '12/9/2026', '2026-12-09T13:75:00', '2026-12-09T24:00:00',
    '2026-02-30T09:00:00', '2026-13-01T09:00:00', '2026-12-09', ' 2026-12-09T09:30:00']) assert.equal(isLocalIso(bad), false, String(bad));
});
