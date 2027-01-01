import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCRIPT_PATH = path.join(ROOT, 'honest-google-maps.user.js');
const PACKAGE_JSON_PATH = path.join(ROOT, 'package.json');
const MANIFEST_PATH = path.join(ROOT, '.release-please-manifest.json');

const scriptSource = fs.readFileSync(SCRIPT_PATH, 'utf8');
const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));

function loadUserscriptApi() {
  const sandbox = {
    console,
    navigator: { language: 'de-DE' },
    location: { href: 'https://www.google.de/maps/place/Beispiel-Bistro' },
    document: {
      readyState: 'loading',
      documentElement: { getAttribute: () => 'de' },
      addEventListener: () => {},
    },
    __HGM_ENABLE_TEST_HOOK__: true,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    addEventListener: () => {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(scriptSource, sandbox, { filename: 'honest-google-maps.user.js' });
  return sandbox.__HGM_TEST__;
}

const api = loadUserscriptApi();

describe('userscript metadata and release-please markers', () => {
  it('contains valid UserScript boundaries and required directives', () => {
    assert.match(scriptSource, /^\/\/ ==UserScript==\r?\n/, 'Must start with ==UserScript==');
    assert.match(scriptSource, /\r?\n\/\/ ==\/UserScript==\r?\n/, 'Must close with ==/UserScript==');
    for (const directive of ['@name', '@namespace', '@description', '@license         MIT', '@match', '@grant           none']) {
      assert.ok(scriptSource.includes(`// ${directive}`), `Missing directive: ${directive}`);
    }
    assert.ok(!/\/\/\s*@updateURL\b/.test(scriptSource), 'Omit @updateURL for Greasy Fork compatibility');
    assert.ok(!/\/\/\s*@downloadURL\b/.test(scriptSource), 'Omit @downloadURL for Greasy Fork compatibility');
  });

  it('has clean release-please version block aligned with package.json and manifest', () => {
    const match = scriptSource.match(
      /\/\/ x-release-please-start-version\r?\n\/\/ @version\s+(\d+\.\d+\.\d+)\r?\n\/\/ x-release-please-end/
    );
    assert.ok(match, 'Expected release-please start/end markers around @version without trailing comments');
    const scriptVersion = match[1];
    assert.equal(scriptVersion, pkg.version, 'Userscript @version must match package.json version');
    if (manifest['.'] !== '0.0.0') {
      assert.equal(scriptVersion, manifest['.'], 'Userscript @version must match .release-please-manifest.json');
    }
  });
});

describe('CSP and Trusted Types safety', () => {
  it('uses no HTML string injection or dynamic eval sinks', () => {
    const codeOnly = scriptSource.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.ok(!/\binnerHTML\b/.test(codeOnly), 'Must not use innerHTML');
    assert.ok(!/\bouterHTML\b/.test(codeOnly), 'Must not use outerHTML');
    assert.ok(!/\binsertAdjacentHTML\b/.test(codeOnly), 'Must not use insertAdjacentHTML');
    assert.ok(!/\bdocument\.write\b/.test(codeOnly), 'Must not use document.write');
    assert.ok(!/\beval\s*\(/.test(codeOnly), 'Must not use eval()');
  });
});

describe('number and rating parsers', () => {
  it('parses integer counts with locale thousand separators and units', () => {
    assert.equal(api.parseIntegerCount('1.553'), 1553);
    assert.equal(api.parseIntegerCount('1,553'), 1553);
    assert.equal(api.parseIntegerCount('1\u00A0553'), 1553);
    assert.equal(api.parseIntegerCount("12'345"), 12345);
    assert.equal(api.parseIntegerCount('1,2 Tsd.'), 1200);
    assert.equal(api.parseIntegerCount('1.5K'), 1500);
    assert.equal(api.parseIntegerCount('0'), 0);
  });

  it('rejects decimal star ratings in parseIntegerCount', () => {
    assert.equal(api.parseIntegerCount('4,8'), null);
    assert.equal(api.parseIntegerCount('4.8'), null);
  });

  it('parses valid star ratings and rejects out-of-range values', () => {
    assert.equal(api.parseStarRating('4,8'), 4.8);
    assert.equal(api.parseStarRating('4.8'), 4.8);
    assert.equal(api.parseStarRating('5,0'), 5);
    assert.equal(api.parseStarRating('1,0'), 1);
    assert.equal(api.parseStarRating('0,5'), null);
    assert.equal(api.parseStarRating('5,5'), null);
  });
});

describe('defamation notice band parser', () => {
  const cases = [
    ['Eine Bewertung aufgrund von Beschwerden wegen Diffamierung entfernt.', 1, 1, 1, false],
    ['1 Bewertung aufgrund von Beschwerden wegen Diffamierung entfernt.', 1, 1, 1, false],
    ['2 bis 5 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.', 2, 5, 3.5, false],
    ['6 bis 10 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.', 6, 10, 8, false],
    ['11 bis 20 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.', 11, 20, 15.5, false],
    ['21 bis 50 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.', 21, 50, 35.5, false],
    ['51 bis 100 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.', 51, 100, 75.5, false],
    ['101 bis 150 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.', 101, 150, 125.5, false],
    ['151 bis 200 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.', 151, 200, 175.5, false],
    ['201 bis 250 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.', 201, 250, 225.5, false],
    ['Über 250 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.', 251, 300, 275.5, true],
    ['Mehr als 250 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.', 251, 300, 275.5, true],
    ['1 review removed due to defamation complaints.', 1, 1, 1, false],
    ['11 to 20 reviews removed due to defamation complaints.', 11, 20, 15.5, false],
    ['Over 250 reviews removed due to defamation complaints.', 251, 300, 275.5, true],
  ];

  for (const [text, min, max, mid, openEnded] of cases) {
    it(`parses "${text}"`, () => {
      const res = api.parseDefamationNotice(text);
      assert.ok(res);
      assert.equal(res.min, min);
      assert.equal(res.max, max);
      assert.equal(res.mid, mid);
      assert.equal(res.openEnded, openEnded);
    });
  }

  it('ignores unrelated texts', () => {
    assert.equal(api.parseDefamationNotice('101 bis 150 Bewertungen insgesamt.'), null);
    assert.equal(api.parseDefamationNotice('Rezensionen werden nicht überprüft'), null);
  });
});

describe('histogram parsing and rating recalculation', () => {
  it('parses German and English histogram aria-labels', () => {
    assert.deepEqual({ ...api.parseHistogramRowAria('5 Sterne,1.333\u00A0Rezensionen') }, { star: 5, count: 1333 });
    assert.deepEqual({ ...api.parseHistogramRowAria('4 Sterne,171\u00A0Rezensionen') }, { star: 4, count: 171 });
    assert.deepEqual({ ...api.parseHistogramRowAria('3 Sterne,16\u00A0Rezensionen') }, { star: 3, count: 16 });
    assert.deepEqual({ ...api.parseHistogramRowAria('2 Sterne,14\u00A0Rezensionen') }, { star: 2, count: 14 });
    assert.deepEqual({ ...api.parseHistogramRowAria('1 Sterne,19\u00A0Rezensionen') }, { star: 1, count: 19 });
    assert.deepEqual({ ...api.parseHistogramRowAria('4 stars, 171 reviews') }, { star: 4, count: 171 });
  });

  it('computes exact adjusted rating for Beispiel-Bistro using histogram counts', () => {
    const band = api.parseDefamationNotice(
      '101 bis 150 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.'
    );
    const result = api.calculateHonestMetrics({
      origRating: 4.8,
      origCount: 1553,
      band,
      histCounts: { 5: 1333, 4: 171, 3: 16, 2: 14, 1: 19 },
    });
    assert.equal(result.usedExactHistogram, true);
    assert.equal(result.baseStarSum, 7444);
    assert.ok(Math.abs(result.honestExact - 7569.5 / 1678.5) < 1e-9);
    assert.equal(result.honestRounded1, 4.5);
    assert.ok(Math.abs(result.honestWorstCase - 7594 / 1703) < 1e-9);
    assert.ok(Math.abs(result.honestBestCase - 7545 / 1654) < 1e-9);
    assert.equal(result.severity, 'moderate');
  });

  it('falls back to displayed average when histogram counts are missing', () => {
    const band = api.parseDefamationNotice(
      '101 bis 150 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.'
    );
    const result = api.calculateHonestMetrics({
      origRating: 4.8,
      origCount: 1553,
      band,
      histCounts: null,
    });
    assert.equal(result.usedExactHistogram, false);
    assert.ok(Math.abs(result.honestExact - (1553 * 4.8 + 125.5) / 1678.5) < 1e-9);
  });

  it('marks large rating drops as severe', () => {
    const band = api.parseDefamationNotice(
      '101 bis 150 Bewertungen aufgrund von Beschwerden wegen Diffamierung entfernt.'
    );
    const result = api.calculateHonestMetrics({
      origRating: 4.9,
      origCount: 80,
      band,
      histCounts: null,
    });
    assert.ok(Math.abs(result.honestExact - (80 * 4.9 + 125.5) / 205.5) < 1e-9);
    assert.equal(result.severity, 'severe');
  });
});
