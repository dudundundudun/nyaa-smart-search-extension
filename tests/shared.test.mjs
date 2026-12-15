import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const S = require(path.join(ROOT, 'shared.js'));

test('getProfileKey isolates sukebei.nyaa.si from nyaa.si and merges mirrors', () => {
  assert.equal(S.getProfileKey('nyaa.si'), 'nyaa.si');
  assert.equal(S.getProfileKey('www.nyaa.land'), 'nyaa.si');
  assert.equal(S.getProfileKey('sukebei.nyaa.si'), 'sukebei.nyaa.si');
  assert.equal(S.getProfileKey('www.sukebei.nyaa.si'), 'sukebei.nyaa.si');
  assert.equal(S.getProfileKey('e-hentai.org'), 'exhentai.org');
  assert.equal(S.getProfileKey('exhentai.org'), 'exhentai.org');
  assert.equal(S.hasNyaaSelects('nyaa.si'), true);
  assert.equal(S.hasNyaaSelects('sukebei.nyaa.si'), true);
  assert.equal(S.hasNyaaSelects('nhentai.net'), false);
});

test('isDomainEnabled supports exact subdomain disable without disabling parent', () => {
  const enabled = ['nyaa.si', 'nhentai.net'];
  const disabled = ['sukebei.nyaa.si'];
  assert.equal(S.isDomainEnabled('nyaa.si', enabled, disabled), true);
  assert.equal(S.isDomainEnabled('sukebei.nyaa.si', enabled, disabled), false);
  assert.equal(S.isDomainEnabled('bank.example.test', enabled, disabled), false);
});

test('normalizeQueryText & normalizeQueryKey collapse internal spaces', () => {
  assert.equal(S.normalizeQueryText('  News   Test  '), 'News Test');
  assert.equal(S.normalizeQueryKey('News   Test'), S.normalizeQueryKey('news test'));
});

test('sanitizeProfile filters broken colon chips without wiping valid chips or empty lists', () => {
  const cleaned = S.sanitizeProfile('exhentai.org', {
    chips: ['language:russian$', 'artist:', 'my_tag', 'MY_TAG'],
    favorites: [],
    history: []
  });
  assert.deepEqual(cleaned.chips, ['language:russian$', 'my_tag']);
  assert.deepEqual(cleaned.favorites, []);
  assert.deepEqual(cleaned.history, []);
});

test('validateBackupPayload rejects empty siteProfiles & invalid types, accepts valid v3.6 payload', () => {
  assert.equal(S.validateBackupPayload({ siteProfiles: {} }).ok, false);
  assert.equal(S.validateBackupPayload({ enabledDomains: 'nyaa.si' }).ok, false);
  assert.equal(S.validateBackupPayload([]).ok, false);
  assert.equal(S.validateBackupPayload({ unknownKey: 123 }).ok, false);

  const valid = S.validateBackupPayload({
    version: '3.6.0',
    enabledDomains: ['nyaa.si', 'sukebei.nyaa.si'],
    disabledDomains: [],
    siteProfiles: {
      'nyaa.si': { chips: ['1080p'], favorites: [{ id: 'f1', text: 'Test Query' }], history: [] }
    },
    settings: { pageTagHover: true, theme: 'light', panelMode: 'side' }
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.data.settings.theme, 'light');
  assert.equal(valid.data.settings.panelMode, 'side');
  assert.equal(valid.summary.profileCount, 1);
});

test('parseExternalTagFile handles CSV quoted commas, text categories, BOM, and EhTagTranslation descriptions', () => {
  const csv = '\uFEFFtag,category,count\n"hello,world",artist,500\n1girl,0,1000\n';
  const parsedCsv = S.parseExternalTagFile('danbooru.csv', csv);
  assert.equal(parsedCsv.length, 2);
  assert.deepEqual(parsedCsv[0], { t: '1girl', c: 'general', p: 1000 });
  assert.deepEqual(parsedCsv[1], { t: 'hello,world', c: 'artist', p: 500 });

  const ehJson = JSON.stringify({
    data: [
      { namespace: 'female', data: { 'sole female': { name: 'Одна героиня' } } },
      { namespace: 'rows', data: { ignored: { name: 'Skip' } } }
    ]
  });
  const parsedEh = S.parseExternalTagFile('db.text.json', ehJson);
  assert.equal(parsedEh.length, 1);
  assert.deepEqual(parsedEh[0], { t: 'female:sole female', c: 'female', p: 500, d: 'Одна героиня' });
});

test('truncateByWord never leaves dangling opening parenthesis before ellipsis', () => {
  assert.equal(S.truncateByWord('Весь сезон целиком (пачка)', 22), 'Весь сезон целиком');
  const cut = S.truncateByWord('Исключить китайские релизы здесь', 22);
  assert.ok(!cut.includes('('));
  assert.ok(cut.endsWith('…'));
});

test('manifest.json and data/tags_db.json invariants hold', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(!manifest.permissions.includes('scripting'));
  assert.equal(manifest.web_accessible_resources, undefined);

  const db = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'tags_db.json'), 'utf8'));
  assert.equal(db.nyaa.length + db.hentai.length + db.booru.length, 215);
  assert.ok(db.booru.some(x => x.t === 'sousou_no_frieren'));
  for (const section of ['nyaa', 'hentai', 'booru']) {
    for (let i = 1; i < db[section].length; i++) {
      assert.ok((db[section][i - 1].p || 0) >= (db[section][i].p || 0), `${section} not sorted at ${i}`);
    }
  }
});
