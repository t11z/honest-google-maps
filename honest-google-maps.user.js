// ==UserScript==
// @name            Honest Google Maps - Bereinigte Sternebewertung
// @name:de         Honest Google Maps - Bereinigte Sternebewertung
// @name:en         Honest Google Maps - Adjusted Rating (Defamation Removals)
// @namespace       https://github.com/t11z/honest-google-maps
// x-release-please-start-version
// @version         1.0.0
// x-release-please-end
// @description     Rechnet bei Google Maps wegen Diffamierung entfernte Bewertungen als 1-Stern-Bewertungen (Band-Mitte) gegen die Gesamtbewertung gegen.
// @description:de  Rechnet bei Google Maps wegen Diffamierung entfernte Bewertungen als 1-Stern-Bewertungen (Band-Mitte) gegen die Gesamtbewertung gegen.
// @description:en  Recalculates Google Maps star ratings by counting reviews removed due to defamation complaints as 1-star reviews (band midpoint).
// @author          t11z
// @license         MIT
// @homepageURL     https://github.com/t11z/honest-google-maps
// @supportURL      https://github.com/t11z/honest-google-maps/issues
// @icon            https://www.google.com/s2/favicons?sz=64&domain=maps.google.com
// @match           https://www.google.com/maps*
// @match           https://www.google.de/maps*
// @match           https://www.google.at/maps*
// @match           https://www.google.ch/maps*
// @match           https://maps.google.com/*
// @match           https://maps.google.de/*
// @include         /^https:\/\/(www|maps)\.google\.[a-z]{2,3}(\.[a-z]{2})?\/maps/
// @run-at          document-idle
// @grant           none
// ==/UserScript==

(function () {
  'use strict';

  const CONFIG = {
    REMOVED_STAR_VALUE: 1,
    // Bei "Über 250" gibt Google keine obere Grenze an.
    // Standardannahme: Band 251–300 (Mitte 275,5).
    OPEN_BAND_ASSUMED_WIDTH: 50,
    // Nutzt exakte Einzelzahlen aus den aria-label-Attributen der 5 Balken, falls konsistent.
    USE_EXACT_HISTOGRAM: true,
    // Speichert Ergebnisse pro Ort in sessionStorage, um auch im Tab "Übersicht" zu annotieren.
    CACHE_IN_SESSION: true,
    CACHE_STORAGE_KEY: 'hgm_cache_v1',
    CACHE_MAX_ENTRIES: 100,
    SCAN_DEBOUNCE_MS: 80,
    URL_POLL_MS: 750,
  };

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STAR_PATH_D =
    'M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z';
  const STYLE_ID = 'hgm-styles';

  const MARK_ATTR = 'data-hgm';
  const ROLE_ATTR = 'data-hgm-role';
  const FP_ATTR = 'data-hgm-fingerprint';
  const ORIG_PL_ATTR = 'data-hgm-orig-pl';

  const CLS_STRUCK = 'hgm-orig-rating-struck';
  const CLS_STARS_HIDDEN = 'hgm-orig-stars-hidden';
  const CLS_TRACK_REL = 'hgm-track-rel';
  const CLS_DARK = 'hgm-dark';
  const CLS_LIGHT = 'hgm-light';

  let cachedStyleNonce = null;
  let scanTimer = null;
  let lastUrl = '';

  function normalizeText(str) {
    if (str == null) return '';
    return String(str).replace(/[\u00A0\u202F\s]+/g, ' ').trim();
  }

  function detectIsGerman(hintText) {
    const sample = normalizeText(hintText);
    if (/diffamierung|bewertung|rezension|bericht|sterne/i.test(sample)) return true;
    if (/defamation|review|stars?/i.test(sample)) return false;
    const lang = (document.documentElement.getAttribute('lang') || navigator.language || 'de').toLowerCase();
    return !lang.startsWith('en');
  }

  function getLocale(isGerman) {
    return isGerman ? 'de-DE' : 'en-US';
  }

  function fmtInt(n, isGerman) {
    if (!Number.isFinite(n)) return '—';
    return Math.round(n).toLocaleString(getLocale(isGerman));
  }

  function fmtMaybeHalf(n, isGerman) {
    if (!Number.isFinite(n)) return '—';
    const isInt = Math.abs(n - Math.round(n)) < 1e-6;
    return n.toLocaleString(getLocale(isGerman), {
      minimumFractionDigits: isInt ? 0 : 1,
      maximumFractionDigits: isInt ? 0 : 1,
    });
  }

  function fmtDec(n, decimals, isGerman) {
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString(getLocale(isGerman), {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  function fmtSignedDelta(delta, isGerman) {
    if (!Number.isFinite(delta)) return '—';
    const absText = fmtDec(Math.abs(delta), 2, isGerman);
    if (delta < -0.0005) return '−' + absText;
    if (delta > 0.0005) return '+' + absText;
    return '±' + absText;
  }

  function parseIntegerCount(raw) {
    const s = normalizeText(raw);
    if (!s) return null;

    const unitMatch = s.match(/^(\d+(?:[.,]\d+)?)\s*(Tsd\.?|Mio\.?|K|M)$/i);
    if (unitMatch) {
      const numStr = unitMatch[1].replace(',', '.');
      const val = parseFloat(numStr);
      if (!Number.isFinite(val)) return null;
      const unit = unitMatch[2].toLowerCase();
      const mult = unit.startsWith('mio') || unit === 'm' ? 1e6 : 1e3;
      return Math.round(val * mult);
    }

    // Require either pure digits or proper 3-digit thousand groups so "4,8" is never parsed as 48.
    if (!/^(?:\d{1,3}(?:[.,'\s\u00A0]\d{3})+|\d+)$/.test(s)) {
      return null;
    }
    const digits = s.replace(/\D/g, '');
    if (!digits) return null;
    const parsed = parseInt(digits, 10);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }

  function parseStarRating(raw) {
    const s = normalizeText(raw);
    const m = s.match(/^([1-5])(?:[.,](\d{1,2}))?$/);
    if (!m) return null;
    const val = parseFloat(m[2] !== undefined ? `${m[1]}.${m[2]}` : m[1]);
    if (!Number.isFinite(val) || val < 1 || val > 5) return null;
    return val;
  }

  function parseDefamationNotice(rawText) {
    const text = normalizeText(rawText);
    if (!text) return null;
    if (!/diffamierung|defamation/i.test(text) || !/entfernt|removed/i.test(text)) {
      return null;
    }

    const isGerman = detectIsGerman(text);

    // 1. Open-ended upper band (check before closed range to avoid partial matches)
    const openMatch = text.match(
      /(?:(?:über|mehr\s+als|over|more\s+than|>)\s*(\d[\d.,']*)|(\d[\d.,']*)\+)\s*(?:Bewertungen|Rezensionen|Berichte|reviews?)\b/i
    );
    if (openMatch) {
      const floor = parseIntegerCount(openMatch[1] || openMatch[2]);
      if (floor !== null && floor >= 1) {
        const min = floor + 1;
        const max = floor + CONFIG.OPEN_BAND_ASSUMED_WIDTH;
        const mid = (min + max) / 2;
        return {
          min,
          max,
          mid,
          openEnded: true,
          openFloor: floor,
          bandLabel: `>${fmtInt(floor, isGerman)} (${fmtInt(min, isGerman)}–${fmtInt(max, isGerman)})`,
          shortLabel: `>${fmtInt(floor, isGerman)}`,
          rawText: text,
          isGerman,
        };
      }
    }

    // 2. Closed range: "101 bis 150 Bewertungen", "11 to 20 reviews", "101–150 Bewertungen"
    const rangeMatch = text.match(
      /\b(\d[\d.,']*)\s*(?:bis|to|[-–—])\s*(\d[\d.,']*)\s*(?:Bewertungen|Rezensionen|Berichte|reviews?)\b/i
    );
    if (rangeMatch) {
      const min = parseIntegerCount(rangeMatch[1]);
      const max = parseIntegerCount(rangeMatch[2]);
      if (min !== null && max !== null && min >= 0 && max >= min) {
        const mid = (min + max) / 2;
        return {
          min,
          max,
          mid,
          openEnded: false,
          bandLabel: `${fmtInt(min, isGerman)}–${fmtInt(max, isGerman)}`,
          shortLabel: `${fmtInt(min, isGerman)}–${fmtInt(max, isGerman)}`,
          rawText: text,
          isGerman,
        };
      }
    }

    // 3. Single review: "Eine Bewertung", "1 Bewertung", "One review", "1 review"
    const singleMatch = text.match(
      /\b(?:eine|einer|one|1)\s+(?:Bewertung|Rezension|Bericht|review)\b/i
    );
    if (singleMatch) {
      return {
        min: 1,
        max: 1,
        mid: 1,
        openEnded: false,
        bandLabel: '1',
        shortLabel: '1',
        rawText: text,
        isGerman,
      };
    }

    return null;
  }

  function parseHistogramRowAria(ariaLabel) {
    const s = normalizeText(ariaLabel);
    if (!s) return null;
    const m = s.match(
      /^([1-5])\s*(?:Sterne?|stars?)\s*[,;:\s]\s*(\d[\d.,'\s\u00A0]*)\s*(?:Rezension(?:en)?|Berichte?|Bewertung(?:en)?|reviews?)\b/i
    );
    if (!m) return null;
    const star = Number(m[1]);
    const count = parseIntegerCount(m[2]);
    if (count === null) return null;
    return { star, count };
  }

  function calculateHonestMetrics({ origRating, origCount, band, histCounts }) {
    let isValidHist = false;
    let sumCounts = 0;
    let sumStars = 0;

    if (histCounts && typeof histCounts === 'object') {
      let ok = true;
      for (let star = 1; star <= 5; star++) {
        const c = histCounts[star];
        if (!Number.isInteger(c) || c < 0) {
          ok = false;
          break;
        }
        sumCounts += c;
        sumStars += c * star;
      }
      if (ok && sumCounts === origCount && sumCounts > 0) {
        const histAvg = sumStars / sumCounts;
        if (Math.abs(histAvg - origRating) <= 0.06) {
          isValidHist = true;
        }
      }
    }

    const usedExactHistogram = Boolean(CONFIG.USE_EXACT_HISTOGRAM && isValidHist);
    const baseStarSum = usedExactHistogram ? sumStars : origRating * origCount;
    const baseExactAvg = usedExactHistogram ? sumStars / origCount : origRating;

    const scoreAt = (removed) =>
      (baseStarSum + removed * CONFIG.REMOVED_STAR_VALUE) / (origCount + removed);

    const honestExact = scoreAt(band.mid);
    const honestRounded1 = Math.round(honestExact * 10) / 10;
    const honestBestCase = scoreAt(band.min);
    const honestWorstCase = scoreAt(band.max);
    const newTotal = origCount + band.mid;
    const deltaDisplayed = honestExact - origRating;
    const deltaExact = honestExact - baseExactAvg;
    const removalSharePct = newTotal > 0 ? (band.mid / newTotal) * 100 : 0;

    let severity = 'mild';
    const absDelta = Math.abs(deltaDisplayed);
    if (absDelta >= 0.4) {
      severity = 'severe';
    } else if (absDelta >= 0.1) {
      severity = 'moderate';
    }

    return {
      origRating,
      origCount,
      band,
      histCounts: isValidHist ? { ...histCounts } : null,
      usedExactHistogram,
      baseStarSum,
      baseExactAvg,
      honestExact,
      honestRounded1,
      honestBestCase,
      honestWorstCase,
      newTotal,
      deltaDisplayed,
      deltaExact,
      removalSharePct,
      severity,
    };
  }

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.setAttribute(MARK_ATTR, '1');
    if (cachedStyleNonce === null) {
      const ref = document.querySelector('style[nonce], script[nonce]');
      cachedStyleNonce = ref ? ref.nonce || ref.getAttribute('nonce') || '' : '';
    }
    if (cachedStyleNonce) {
      style.nonce = cachedStyleNonce;
    }

    style.textContent = `
      .hgm-orig-rating-struck {
        font-size: 13px !important;
        line-height: 16px !important;
        font-weight: 400 !important;
        text-decoration: line-through !important;
        opacity: 0.62 !important;
        margin-bottom: 1px !important;
      }
      .hgm-orig-stars-hidden {
        display: none !important;
      }
      .hgm-track-rel {
        position: relative !important;
      }
      .hgm-hero {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        margin: 1px 0 3px 0;
        font-family: "Google Sans", Roboto, Arial, sans-serif;
      }
      .hgm-hero-score {
        font-size: 42px;
        line-height: 44px;
        font-weight: 500;
        letter-spacing: -0.5px;
        color: var(--hgm-accent);
        white-space: nowrap;
      }
      .hgm-stars-wrap {
        position: relative;
        width: 78px;
        height: 14px;
        line-height: 0;
      }
      .hgm-stars-layer {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        gap: 2px;
        overflow: hidden;
      }
      .hgm-stars-layer svg {
        flex: 0 0 14px;
        width: 14px;
        height: 14px;
        display: block;
      }
      .hgm-stars-bg svg {
        fill: var(--hgm-star-empty);
      }
      .hgm-stars-fg svg {
        fill: var(--hgm-accent);
      }
      .hgm-delta-pill {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        margin-top: 2px;
        padding: 1px 7px;
        border-radius: 999px;
        font-size: 11px;
        line-height: 16px;
        font-weight: 600;
        background: var(--hgm-pill-bg);
        color: var(--hgm-accent);
        border: 1px solid var(--hgm-pill-border);
        white-space: nowrap;
      }
      .hgm-count-sub {
        margin-top: 2px;
        font-size: 11px;
        line-height: 14px;
        text-align: center;
        color: var(--hgm-muted);
        font-family: Roboto, Arial, sans-serif;
      }
      .hgm-count-sub-line {
        display: block;
        white-space: nowrap;
      }
      .hgm-count-sub-warn {
        color: var(--hgm-accent);
        font-weight: 500;
      }
      .hgm-hist-removed {
        position: absolute;
        top: 0;
        bottom: 0;
        min-width: 3px;
        border-radius: 0 4px 4px 0;
        background-image: repeating-linear-gradient(
          -45deg,
          var(--hgm-hist-a),
          var(--hgm-hist-a) 4px,
          var(--hgm-hist-b) 4px,
          var(--hgm-hist-b) 7px
        );
        z-index: 2;
        pointer-events: auto;
      }
      .hgm-card {
        margin: 0 24px 12px 24px;
        padding: 12px 14px;
        border-radius: 8px;
        border: 1px solid var(--hgm-card-border);
        border-left: 4px solid var(--hgm-accent);
        background: var(--hgm-card-bg);
        color: var(--hgm-text);
        font-family: Roboto, Arial, sans-serif;
        font-size: 12.5px;
        line-height: 17px;
        box-sizing: border-box;
      }
      .hgm-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 6px;
      }
      .hgm-card-title {
        font-family: "Google Sans", Roboto, Arial, sans-serif;
        font-size: 13px;
        font-weight: 600;
        color: var(--hgm-accent);
      }
      .hgm-card-compare {
        font-size: 12.5px;
        font-weight: 500;
        color: var(--hgm-text);
        padding: 6px 8px;
        margin-bottom: 8px;
        border-radius: 6px;
        background: var(--hgm-compare-bg);
      }
      .hgm-card-grid {
        display: grid;
        grid-template-columns: auto 1fr;
        column-gap: 10px;
        row-gap: 4px;
        font-size: 12px;
        align-items: baseline;
      }
      .hgm-card-label {
        color: var(--hgm-muted);
        white-space: nowrap;
      }
      .hgm-card-value {
        color: var(--hgm-text);
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      .hgm-card-formula {
        margin-top: 8px;
        padding-top: 6px;
        border-top: 1px solid var(--hgm-divider);
        font-size: 11px;
        line-height: 15px;
        color: var(--hgm-muted);
        font-variant-numeric: tabular-nums;
      }
      .hgm-overview-pill {
        display: inline-flex;
        align-items: center;
        margin-left: 6px;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 11px;
        line-height: 15px;
        font-weight: 600;
        color: var(--hgm-accent);
        background: var(--hgm-pill-bg);
        border: 1px solid var(--hgm-pill-border);
        vertical-align: middle;
        white-space: nowrap;
      }

      .${CLS_LIGHT} {
        --hgm-text: #202124;
        --hgm-muted: #5f6368;
        --hgm-star-empty: #dadce0;
        --hgm-card-bg: #fff8f7;
        --hgm-compare-bg: rgba(0, 0, 0, 0.04);
        --hgm-card-border: #e8cbc8;
        --hgm-divider: rgba(0, 0, 0, 0.09);
      }
      .${CLS_LIGHT}[data-hgm-severity="mild"] {
        --hgm-accent: #b06000;
        --hgm-pill-bg: #fef7e0;
        --hgm-pill-border: #f5d280;
        --hgm-card-bg: #fffbf0;
        --hgm-card-border: #f0dfb0;
        --hgm-hist-a: #e37400;
        --hgm-hist-b: #f9ab00;
      }
      .${CLS_LIGHT}[data-hgm-severity="moderate"] {
        --hgm-accent: #c5221f;
        --hgm-pill-bg: #fce8e6;
        --hgm-pill-border: #f2b8b5;
        --hgm-card-bg: #fff5f4;
        --hgm-card-border: #ecc8c4;
        --hgm-hist-a: #d93025;
        --hgm-hist-b: #ea6b60;
      }
      .${CLS_LIGHT}[data-hgm-severity="severe"] {
        --hgm-accent: #a50e0e;
        --hgm-pill-bg: #fad2cf;
        --hgm-pill-border: #e5938d;
        --hgm-card-bg: #fdeeec;
        --hgm-card-border: #e5a8a3;
        --hgm-hist-a: #a50e0e;
        --hgm-hist-b: #d93025;
      }

      .${CLS_DARK} {
        --hgm-text: #e8eaed;
        --hgm-muted: #9aa0a6;
        --hgm-star-empty: #5f6368;
        --hgm-card-bg: #2b2020;
        --hgm-compare-bg: rgba(255, 255, 255, 0.06);
        --hgm-card-border: #5a3a3a;
        --hgm-divider: rgba(255, 255, 255, 0.12);
      }
      .${CLS_DARK}[data-hgm-severity="mild"] {
        --hgm-accent: #fdd663;
        --hgm-pill-bg: rgba(253, 214, 99, 0.15);
        --hgm-pill-border: rgba(253, 214, 99, 0.4);
        --hgm-card-bg: #2b271c;
        --hgm-card-border: #5c502e;
        --hgm-hist-a: #f29900;
        --hgm-hist-b: #fdd663;
      }
      .${CLS_DARK}[data-hgm-severity="moderate"] {
        --hgm-accent: #f28b82;
        --hgm-pill-bg: rgba(242, 139, 130, 0.15);
        --hgm-pill-border: rgba(242, 139, 130, 0.42);
        --hgm-card-bg: #2f2020;
        --hgm-card-border: #633b39;
        --hgm-hist-a: #e05d53;
        --hgm-hist-b: #f28b82;
      }
      .${CLS_DARK}[data-hgm-severity="severe"] {
        --hgm-accent: #f6aea9;
        --hgm-pill-bg: rgba(246, 174, 169, 0.2);
        --hgm-pill-border: rgba(246, 174, 169, 0.5);
        --hgm-card-bg: #351d1d;
        --hgm-card-border: #783a38;
        --hgm-hist-a: #d93025;
        --hgm-hist-b: #f28b82;
      }
    `;

    (document.head || document.documentElement).appendChild(style);
  }

  function detectDarkMode(startEl) {
    let el = startEl;
    while (el && el.nodeType === 1) {
      const bg = window.getComputedStyle(el).backgroundColor;
      const m = bg && bg.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\s*\)/i);
      if (m) {
        const alpha = m[4] === undefined ? 1 : parseFloat(m[4]);
        if (alpha > 0.1) {
          const r = Number(m[1]);
          const g = Number(m[2]);
          const b = Number(m[3]);
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          return lum < 128;
        }
      }
      el = el.parentElement;
    }
    const ref = startEl || document.body;
    if (ref && ref.nodeType === 1) {
      const fg = window.getComputedStyle(ref).color;
      const cm = fg && fg.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/i);
      if (cm) {
        const lum = 0.299 * Number(cm[1]) + 0.587 * Number(cm[2]) + 0.114 * Number(cm[3]);
        return lum > 160;
      }
    }
    return false;
  }

  function el(tag, attrs, text) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) {
          node.setAttribute(k, String(v));
        }
      }
    }
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    return node;
  }

  function buildStarSvg() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', STAR_PATH_D);
    svg.appendChild(path);
    return svg;
  }

  function buildStarRow(rating, isGerman) {
    const clamped = Math.max(0, Math.min(5, rating));
    const fillPct = (clamped / 5) * 100;
    const label = isGerman
      ? `${fmtDec(clamped, 2, true)} von 5 Sternen`
      : `${fmtDec(clamped, 2, false)} out of 5 stars`;

    const wrap = el('div', { class: 'hgm-stars-wrap', role: 'img', 'aria-label': label });
    const bgLayer = el('div', { class: 'hgm-stars-layer hgm-stars-bg', 'aria-hidden': 'true' });
    const fgLayer = el('div', { class: 'hgm-stars-layer hgm-stars-fg', 'aria-hidden': 'true' });
    fgLayer.style.width = `${fillPct.toFixed(2)}%`;

    for (let i = 0; i < 5; i++) {
      bgLayer.appendChild(buildStarSvg());
      fgLayer.appendChild(buildStarSvg());
    }
    wrap.appendChild(bgLayer);
    wrap.appendChild(fgLayer);
    return wrap;
  }

  function readCache() {
    if (!CONFIG.CACHE_IN_SESSION) return {};
    try {
      const raw = window.sessionStorage.getItem(CONFIG.CACHE_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeCacheEntry(key, value) {
    if (!CONFIG.CACHE_IN_SESSION || !key) return;
    try {
      const cache = readCache();
      cache[key] = { ...value, ts: Date.now() };
      const keys = Object.keys(cache);
      if (keys.length > CONFIG.CACHE_MAX_ENTRIES) {
        keys.sort((a, b) => (cache[a].ts || 0) - (cache[b].ts || 0));
        while (keys.length > CONFIG.CACHE_MAX_ENTRIES) {
          delete cache[keys.shift()];
        }
      }
      window.sessionStorage.setItem(CONFIG.CACHE_STORAGE_KEY, JSON.stringify(cache));
    } catch {
      // sessionStorage might be disabled
    }
  }

  function makeCacheKey(placeName, origCount, origRating) {
    if (!placeName || !Number.isFinite(origCount) || !Number.isFinite(origRating)) return '';
    return `${normalizeText(placeName)}|${origCount}|${origRating.toFixed(1)}`;
  }

  function isElementVisible(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.offsetParent !== null) return true;
    const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
    return Boolean(rect && (rect.width > 0 || rect.height > 0));
  }

  function findCandidatePanels() {
    const mains = Array.from(document.querySelectorAll('div[role="main"], [role="main"]'));
    const visible = mains.filter((m) => isElementVisible(m));
    if (visible.length > 0) return visible;
    if (mains.length > 0) return mains;
    return document.body ? [document.body] : [];
  }

  function getPlaceName(panel) {
    const aria = normalizeText(panel && panel.getAttribute ? panel.getAttribute('aria-label') : '');
    if (aria) return aria;
    const h1 = panel && panel.querySelector ? panel.querySelector('h1') : null;
    const h1Text = normalizeText(h1 ? h1.textContent : '');
    if (h1Text) return h1Text;
    return normalizeText(document.title.replace(/\s*-\s*Google Maps.*$/i, ''));
  }

  function findDefamationNotice(panel) {
    const candidates = [];

    // Fast path via known jslog container
    const fastNodes = panel.querySelectorAll('[jslog*="188468"]');
    for (const fn of fastNodes) {
      if (fn.closest(`[${MARK_ATTR}]`)) continue;
      const band = parseDefamationNotice(fn.textContent);
      if (band) {
        candidates.push({ textNodeEl: fn, band });
      }
    }

    // Class-independent text scan fallback
    if (candidates.length === 0) {
      const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
      let current;
      while ((current = walker.nextNode())) {
        const val = current.nodeValue;
        if (!val || !/diffamierung|defamation/i.test(val)) continue;
        const parent = current.parentElement;
        if (!parent || parent.closest(`[${MARK_ATTR}]`)) continue;
        const band = parseDefamationNotice(val);
        if (band) {
          candidates.push({ textNodeEl: parent, band });
          break;
        }
      }
    }

    if (candidates.length === 0) return null;

    const { textNodeEl, band } = candidates[0];

    // Prefer Google's outer card wrapper if present
    const knownCard = textNodeEl.closest('.dGZREb');
    if (knownCard && panel.contains(knownCard) && knownCard !== panel) {
      return { noticeCardEl: knownCard, band };
    }

    const jslogWrapper = textNodeEl.closest('[jslog*="188468"]');
    if (jslogWrapper && jslogWrapper.parentElement && panel.contains(jslogWrapper.parentElement) && jslogWrapper.parentElement !== panel) {
      const parentEl = jslogWrapper.parentElement;
      const parentText = normalizeText(parentEl.textContent);
      if (
        !parentEl.querySelector('table') &&
        !parentEl.querySelector('[role="tablist"]') &&
        !/rezensionen werden nicht überprüft|reviews aren't verified/i.test(parentText)
      ) {
        return { noticeCardEl: parentEl, band };
      }
      return { noticeCardEl: jslogWrapper, band };
    }

    // General structural heuristic: walk up to max 6 ancestors, prefer bordered wrapper
    let elPtr = textNodeEl;
    let best = textNodeEl;
    let bestBordered = null;
    for (let depth = 0; depth < 6; depth++) {
      const parent = elPtr.parentElement;
      if (!parent || parent === panel) break;
      const pText = normalizeText(parent.textContent);
      if (
        parent.querySelector('table') ||
        parent.querySelector('[role="tablist"]') ||
        /rezensionen werden nicht überprüft|reviews aren't verified/i.test(pText)
      ) {
        break;
      }
      best = parent;
      const borderWidth = parseFloat(window.getComputedStyle(parent).borderTopWidth || '0');
      if (borderWidth > 0) {
        bestBordered = parent;
      }
      elPtr = parent;
    }

    return { noticeCardEl: bestBordered || best, band };
  }

  function extractCountFromText(raw) {
    const s = normalizeText(raw);
    if (!s) return null;
    const m = s.match(
      /(\d{1,3}(?:[.,'\s\u00A0]\d{3})+|\d+)(?:\s*(Tsd\.?|Mio\.?|K|M))?\s*(?:Berichte?|Rezension(?:en)?|Bewertung(?:en)?|reviews?)\b/i
    );
    if (!m) return null;
    const numPart = m[2] ? `${m[1]}${m[2]}` : m[1];
    return parseIntegerCount(numPart);
  }

  function extractCountInParens(raw) {
    const s = normalizeText(raw);
    const m = s.match(/\(\s*(\d{1,3}(?:[.,'\s\u00A0]\d{3})+|\d+(?:[.,]\d+)?\s*(?:Tsd\.?|Mio\.?|K|M)?)\s*\)/i);
    if (!m) return null;
    return parseIntegerCount(m[1]);
  }

  function findHistogramRows(summaryBlock) {
    const table = summaryBlock.querySelector('table');
    const searchRoot = table || summaryBlock;
    let rowEls = Array.from(searchRoot.querySelectorAll('tr[role="img"][aria-label]'));
    if (rowEls.length !== 5) {
      rowEls = Array.from(
        searchRoot.querySelectorAll('[role="img"][aria-label*="Stern"], [role="img"][aria-label*="star"]')
      ).filter((n) => parseHistogramRowAria(n.getAttribute('aria-label')) !== null);
    }

    const counts = {};
    const rowsByStar = {};
    const pctByStar = {};
    let parsedCount = 0;

    for (const row of rowEls) {
      const aria = row.getAttribute('aria-label');
      const parsed = parseHistogramRowAria(aria);
      if (parsed) {
        counts[parsed.star] = parsed.count;
        rowsByStar[parsed.star] = row;
        parsedCount++;
      } else {
        const firstCell = row.querySelector('td');
        const starText = normalizeText(firstCell ? firstCell.textContent : '');
        if (/^[1-5]$/.test(starText)) {
          rowsByStar[Number(starText)] = row;
        }
      }

      const starKey = parsed ? parsed.star : null;
      if (starKey !== null) {
        const fillEl = findBarFillEl(row);
        if (fillEl) {
          const origPl = fillEl.getAttribute(ORIG_PL_ATTR) || fillEl.style.paddingLeft || '';
          const pm = origPl.match(/([0-9.]+)\s*%/);
          if (pm) {
            pctByStar[starKey] = parseFloat(pm[1]);
          }
        }
      }
    }

    // Fallback: match plain 5-row table even if aria-label is missing
    if (Object.keys(rowsByStar).length < 5 && table) {
      const trs = Array.from(table.querySelectorAll('tr'));
      for (const tr of trs) {
        const firstTd = tr.querySelector('td');
        const st = normalizeText(firstTd ? firstTd.textContent : '');
        if (/^[1-5]$/.test(st)) {
          const star = Number(st);
          if (!rowsByStar[star]) rowsByStar[star] = tr;
          const fillEl = findBarFillEl(tr);
          if (fillEl && pctByStar[star] === undefined) {
            const origPl = fillEl.getAttribute(ORIG_PL_ATTR) || fillEl.style.paddingLeft || '';
            const pm = origPl.match(/([0-9.]+)\s*%/);
            if (pm) pctByStar[star] = parseFloat(pm[1]);
          }
        }
      }
    }

    return {
      rowsByStar,
      histCounts: parsedCount === 5 ? counts : null,
      pctByStar,
    };
  }

  function findBarTrackEl(rowEl) {
    if (!rowEl) return null;
    const known = rowEl.querySelector('.XINzN');
    if (known) return known;
    const lastTd = rowEl.querySelector('td:last-child');
    if (lastTd) {
      const div = lastTd.querySelector('div');
      if (div) return div;
    }
    return null;
  }

  function findBarFillEl(rowEl) {
    if (!rowEl) return null;
    const known = rowEl.querySelector('.oxIpGd');
    if (known) return known;
    const track = findBarTrackEl(rowEl);
    if (track && track.firstElementChild) return track.firstElementChild;
    return null;
  }

  function findSummaryBlock(panel, noticeCardEl) {
    const scope = (noticeCardEl && noticeCardEl.parentElement) || panel;
    const candidates = [];

    // Fast path
    const fast = scope.querySelector('[jslog^="25990;"]') || panel.querySelector('[jslog^="25990;"]');
    if (fast) candidates.push(fast);

    // Structural fallback inside scope
    if (candidates.length === 0) {
      const tables = Array.from(scope.querySelectorAll('table'));
      for (const table of tables) {
        if (noticeCardEl) {
          const pos = table.compareDocumentPosition(noticeCardEl);
          if (!(pos & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        }
        let container = table.parentElement;
        for (let i = 0; i < 4 && container && container !== panel; i++) {
          candidates.push(container);
          container = container.parentElement;
        }
      }
    }

    for (const block of candidates) {
      if (block.closest(`[${MARK_ATTR}]`)) continue;

      let ratingEl = block.querySelector('.fontDisplayLarge');
      if (!ratingEl || parseStarRating(ratingEl.textContent) === null) {
        ratingEl = null;
        const nodes = Array.from(block.querySelectorAll('div, span'));
        for (const n of nodes) {
          if (n.closest(`[${MARK_ATTR}]`)) continue;
          if (n.children.length > 0) continue;
          const val = parseStarRating(n.textContent);
          if (val === null) continue;
          const fs = parseFloat(window.getComputedStyle(n).fontSize || '0');
          if (fs >= 22) {
            ratingEl = n;
            break;
          }
        }
      }
      if (!ratingEl) continue;

      const origRating = parseStarRating(ratingEl.textContent);
      if (origRating === null) continue;

      const summaryCol = ratingEl.parentElement;
      if (!summaryCol) continue;

      let countEl = summaryCol.querySelector('[jslog^="25991;"]');
      if (!countEl || extractCountFromText(countEl.textContent) === null) {
        countEl = null;
        const colChildren = Array.from(summaryCol.querySelectorAll('div, span, button'));
        for (const n of colChildren) {
          if (n === ratingEl || n.closest(`[${MARK_ATTR}]`)) continue;
          if (n.children.length > 0) continue;
          if (extractCountFromText(n.textContent) !== null) {
            countEl = n;
            break;
          }
        }
      }
      if (!countEl) continue;

      const origCount = extractCountFromText(countEl.textContent);
      if (origCount === null || origCount <= 0) continue;

      const starsEl = summaryCol.querySelector(
        '[role="img"][aria-label*="Stern"], [role="img"][aria-label*="star"]'
      );
      const { rowsByStar, histCounts, pctByStar } = findHistogramRows(block);

      return {
        summaryBlock: block,
        summaryCol,
        ratingEl,
        starsEl,
        countEl,
        origRating,
        origCount,
        rowsByStar,
        histCounts,
        pctByStar,
      };
    }

    return null;
  }

  function findOverviewHeaderRating(panel) {
    const h1 = panel.querySelector('h1');
    if (!h1) return null;
    const headerRoot = h1.parentElement && h1.parentElement.parentElement ? h1.parentElement.parentElement : panel;
    const starImgs = Array.from(
      headerRoot.querySelectorAll('[role="img"][aria-label*="Stern"], [role="img"][aria-label*="star"]')
    );
    for (const img of starImgs) {
      if (img.closest(`[${MARK_ATTR}]`) || img.closest('table') || img.closest('[jslog^="25990;"]')) continue;
      const aria = normalizeText(img.getAttribute('aria-label'));
      const m = aria.match(/([1-5][.,]\d)\s*(?:Sterne?|stars?)/i);
      if (!m) continue;
      const origRating = parseStarRating(m[1]);
      if (origRating === null) continue;
      const row = img.parentElement && img.parentElement.parentElement ? img.parentElement.parentElement : img.parentElement;
      if (!row) continue;
      const rowText = normalizeText(row.textContent);
      const origCount = extractCountInParens(rowText) || extractCountFromText(rowText);
      if (origCount === null || origCount <= 0) continue;
      return { anchorEl: row, origRating, origCount };
    }
    return null;
  }

  function cleanupPanel(panel) {
    if (!panel || !panel.querySelectorAll) return;
    panel.querySelectorAll(`[${MARK_ATTR}="1"]`).forEach((node) => node.remove());
    panel.querySelectorAll(`.${CLS_STRUCK}`).forEach((node) => node.classList.remove(CLS_STRUCK));
    panel.querySelectorAll(`.${CLS_STARS_HIDDEN}`).forEach((node) => node.classList.remove(CLS_STARS_HIDDEN));
    panel.querySelectorAll(`.${CLS_TRACK_REL}`).forEach((node) => node.classList.remove(CLS_TRACK_REL));
    panel.querySelectorAll(`[${ORIG_PL_ATTR}]`).forEach((node) => {
      node.style.paddingLeft = node.getAttribute(ORIG_PL_ATTR) || '';
      node.removeAttribute(ORIG_PL_ATTR);
    });
    panel.removeAttribute(FP_ATTR);
  }

  function applyHistogramOverlay(summary, metrics, themeCls, isGerman) {
    const { rowsByStar, pctByStar } = summary;
    const oneRow = rowsByStar && rowsByStar[1];
    if (!oneRow) return;
    const trackEl = findBarTrackEl(oneRow);
    if (!trackEl) return;

    let counts = metrics.histCounts;
    if (!counts) {
      let sumPct = 0;
      for (let s = 1; s <= 5; s++) {
        if (typeof pctByStar[s] === 'number' && pctByStar[s] >= 0) sumPct += pctByStar[s];
      }
      if (sumPct > 0) {
        counts = {};
        for (let s = 1; s <= 5; s++) {
          counts[s] = ((pctByStar[s] || 0) / sumPct) * metrics.origCount;
        }
      }
    }
    if (!counts) return;

    const oldMax = Math.max(counts[1], counts[2], counts[3], counts[4], counts[5], 1);
    const newN1 = counts[1] + metrics.band.mid;
    const newMax = Math.max(oldMax, newN1);

    // Rescale all 5 existing yellow bars only if the new 1-star bar becomes the tallest bar
    if (newMax > oldMax) {
      const ratio = oldMax / newMax;
      for (let s = 1; s <= 5; s++) {
        const fillEl = findBarFillEl(rowsByStar[s]);
        if (!fillEl) continue;
        if (!fillEl.hasAttribute(ORIG_PL_ATTR)) {
          fillEl.setAttribute(ORIG_PL_ATTR, fillEl.style.paddingLeft || '');
        }
        const origPlStr = fillEl.getAttribute(ORIG_PL_ATTR) || '';
        const pm = origPlStr.match(/([0-9.]+)\s*%/);
        if (pm) {
          fillEl.style.paddingLeft = `${(parseFloat(pm[1]) * ratio).toFixed(4)}%`;
        }
      }
    } else {
      for (let s = 1; s <= 5; s++) {
        const fillEl = findBarFillEl(rowsByStar[s]);
        if (fillEl && fillEl.hasAttribute(ORIG_PL_ATTR)) {
          fillEl.style.paddingLeft = fillEl.getAttribute(ORIG_PL_ATTR) || '';
          fillEl.removeAttribute(ORIG_PL_ATTR);
        }
      }
    }

    const leftPct = Math.max(0, Math.min(100, (counts[1] / newMax) * 100));
    const widthPct = Math.max(0, Math.min(100 - leftPct, (metrics.band.mid / newMax) * 100));

    trackEl.classList.add(CLS_TRACK_REL);
    const overlay = el('div', {
      [MARK_ATTR]: '1',
      [ROLE_ATTR]: 'hist-bar',
      class: `hgm-hist-removed ${themeCls}`,
      'data-hgm-severity': metrics.severity,
      title: isGerman
        ? `1 Stern: ${fmtInt(counts[1], true)} sichtbar + ~${fmtMaybeHalf(metrics.band.mid, true)} entfernt = ~${fmtMaybeHalf(newN1, true)}`
        : `1 star: ${fmtInt(counts[1], false)} visible + ~${fmtMaybeHalf(metrics.band.mid, false)} removed = ~${fmtMaybeHalf(newN1, false)}`,
    });
    overlay.style.left = `${leftPct.toFixed(4)}%`;
    overlay.style.width = `${widthPct.toFixed(4)}%`;
    trackEl.appendChild(overlay);
  }

  function buildHeroNode(metrics, themeCls, isGerman) {
    const heroDecimals = metrics.honestRounded1 === metrics.origRating ? 2 : 1;
    const prefix = metrics.band.openEnded ? '≤\u2009' : '';
    const bigText = `${prefix}${fmtDec(metrics.honestExact, heroDecimals, isGerman)}`;

    const hero = el('div', {
      [MARK_ATTR]: '1',
      [ROLE_ATTR]: 'hero',
      class: `hgm-hero ${themeCls}`,
      'data-hgm-severity': metrics.severity,
    });

    const scoreEl = el('div', { class: 'hgm-hero-score' }, bigText);
    const starsWrap = buildStarRow(metrics.honestExact, isGerman);
    const pillText = `${prefix}${fmtDec(metrics.honestExact, 2, isGerman)} ★ (${fmtSignedDelta(metrics.deltaDisplayed, isGerman)})`;
    const pill = el('div', { class: 'hgm-delta-pill' }, pillText);

    hero.appendChild(scoreEl);
    hero.appendChild(starsWrap);
    hero.appendChild(pill);
    return hero;
  }

  function buildCountSubNode(metrics, themeCls, isGerman) {
    const wrap = el('div', {
      [MARK_ATTR]: '1',
      [ROLE_ATTR]: 'count-sub',
      class: `hgm-count-sub ${themeCls}`,
      'data-hgm-severity': metrics.severity,
    });
    const line1 = el(
      'span',
      { class: 'hgm-count-sub-line hgm-count-sub-warn' },
      isGerman
        ? `+ ~${fmtMaybeHalf(metrics.band.mid, true)} entfernt (${CONFIG.REMOVED_STAR_VALUE}★)`
        : `+ ~${fmtMaybeHalf(metrics.band.mid, false)} removed (${CONFIG.REMOVED_STAR_VALUE}★)`
    );
    const line2 = el(
      'span',
      { class: 'hgm-count-sub-line' },
      isGerman
        ? `= ~${fmtMaybeHalf(metrics.newTotal, true)} gesamt`
        : `= ~${fmtMaybeHalf(metrics.newTotal, false)} total`
    );
    wrap.appendChild(line1);
    wrap.appendChild(line2);
    return wrap;
  }

  function buildBreakdownCard(metrics, themeCls, isGerman, fromCache) {
    const card = el('div', {
      [MARK_ATTR]: '1',
      [ROLE_ATTR]: 'card',
      class: `hgm-card ${themeCls}`,
      'data-hgm-severity': metrics.severity,
    });

    const head = el('div', { class: 'hgm-card-head' });
    const title = el(
      'div',
      { class: 'hgm-card-title' },
      isGerman
        ? `Bereinigte Bewertung (${CONFIG.REMOVED_STAR_VALUE}★-Gegenrechnung)`
        : `Adjusted Rating (${CONFIG.REMOVED_STAR_VALUE}★ Counter-Calculation)`
    );
    const badge = el(
      'span',
      { class: 'hgm-delta-pill' },
      `${fmtSignedDelta(metrics.deltaDisplayed, isGerman)} ★`
    );
    head.appendChild(title);
    head.appendChild(badge);
    card.appendChild(head);

    const prefix = metrics.band.openEnded ? '≤ ' : '';
    let compareText;
    if (isGerman) {
      compareText = metrics.usedExactHistogram
        ? `Offiziell ${fmtDec(metrics.origRating, 1, true)} ★ (exakt ${fmtDec(metrics.baseExactAvg, 2, true)} ★) → Bereinigt ${prefix}${fmtDec(metrics.honestExact, 2, true)} ★ (gerundet ${prefix}${fmtDec(metrics.honestRounded1, 1, true)} ★)`
        : `Offiziell ${fmtDec(metrics.origRating, 1, true)} ★ → Bereinigt ${prefix}${fmtDec(metrics.honestExact, 2, true)} ★ (gerundet ${prefix}${fmtDec(metrics.honestRounded1, 1, true)} ★)`;
    } else {
      compareText = metrics.usedExactHistogram
        ? `Official ${fmtDec(metrics.origRating, 1, false)} ★ (exact ${fmtDec(metrics.baseExactAvg, 2, false)} ★) → Adjusted ${prefix}${fmtDec(metrics.honestExact, 2, false)} ★ (rounded ${prefix}${fmtDec(metrics.honestRounded1, 1, false)} ★)`
        : `Official ${fmtDec(metrics.origRating, 1, false)} ★ → Adjusted ${prefix}${fmtDec(metrics.honestExact, 2, false)} ★ (rounded ${prefix}${fmtDec(metrics.honestRounded1, 1, false)} ★)`;
    }
    card.appendChild(el('div', { class: 'hgm-card-compare' }, compareText));

    const grid = el('div', { class: 'hgm-card-grid' });
    const addRow = (label, value) => {
      grid.appendChild(el('div', { class: 'hgm-card-label' }, label));
      grid.appendChild(el('div', { class: 'hgm-card-value' }, value));
    };

    const bandDesc = metrics.band.openEnded
      ? isGerman
        ? `${fmtMaybeHalf(metrics.band.mid, true)} × ${CONFIG.REMOVED_STAR_VALUE} ★ (Band ${fmtInt(metrics.band.min, true)}–${fmtInt(metrics.band.max, true)} angenommen)`
        : `${fmtMaybeHalf(metrics.band.mid, false)} × ${CONFIG.REMOVED_STAR_VALUE} ★ (band ${fmtInt(metrics.band.min, false)}–${fmtInt(metrics.band.max, false)} assumed)`
      : isGerman
        ? `${fmtMaybeHalf(metrics.band.mid, true)} × ${CONFIG.REMOVED_STAR_VALUE} ★ (Band-Mitte aus ${metrics.band.bandLabel})`
        : `${fmtMaybeHalf(metrics.band.mid, false)} × ${CONFIG.REMOVED_STAR_VALUE} ★ (midpoint of ${metrics.band.bandLabel})`;

    addRow(
      isGerman ? 'Angenommene Löschungen' : 'Assumed removals',
      bandDesc
    );

    if (metrics.histCounts) {
      const old1 = metrics.histCounts[1];
      const new1 = old1 + metrics.band.mid;
      addRow(
        isGerman ? '1-Stern-Bewertungen' : '1-star reviews',
        isGerman
          ? `~${fmtMaybeHalf(new1, true)} statt ${fmtInt(old1, true)} (Löschquote ${fmtDec(metrics.removalSharePct, 1, true)} %)`
          : `~${fmtMaybeHalf(new1, false)} instead of ${fmtInt(old1, false)} (${fmtDec(metrics.removalSharePct, 1, false)}% removed)`
      );
    } else {
      addRow(
        isGerman ? 'Löschquote' : 'Removal share',
        `${fmtDec(metrics.removalSharePct, 1, isGerman)} %`
      );
    }

    addRow(
      isGerman ? 'Neue Gesamtzahl' : 'New total count',
      isGerman
        ? `${fmtMaybeHalf(metrics.newTotal, true)} (${fmtInt(metrics.origCount, true)} sichtbar + ${fmtMaybeHalf(metrics.band.mid, true)} entfernt)`
        : `${fmtMaybeHalf(metrics.newTotal, false)} (${fmtInt(metrics.origCount, false)} visible + ${fmtMaybeHalf(metrics.band.mid, false)} removed)`
    );

    if (metrics.band.min !== metrics.band.max) {
      addRow(
        isGerman
          ? `Spanne (${fmtInt(metrics.band.min, true)}–${fmtInt(metrics.band.max, true)} je ${CONFIG.REMOVED_STAR_VALUE}★)`
          : `Range (${fmtInt(metrics.band.min, false)}–${fmtInt(metrics.band.max, false)} at ${CONFIG.REMOVED_STAR_VALUE}★)`,
        isGerman
          ? `${fmtDec(metrics.honestWorstCase, 2, true)} ★ (bei ${fmtInt(metrics.band.max, true)}) bis ${fmtDec(metrics.honestBestCase, 2, true)} ★ (bei ${fmtInt(metrics.band.min, true)})`
          : `${fmtDec(metrics.honestWorstCase, 2, false)} ★ (at ${fmtInt(metrics.band.max, false)}) to ${fmtDec(metrics.honestBestCase, 2, false)} ★ (at ${fmtInt(metrics.band.min, false)})`
      );
    }

    card.appendChild(grid);

    const starSumStr = metrics.usedExactHistogram
      ? `${fmtInt(metrics.baseStarSum, isGerman)} ★`
      : `${fmtInt(metrics.origCount, isGerman)} × ${fmtDec(metrics.origRating, 1, isGerman)} ★`;
    const removedTerm =
      CONFIG.REMOVED_STAR_VALUE === 1
        ? `${fmtMaybeHalf(metrics.band.mid, isGerman)} × 1 ★`
        : `${fmtMaybeHalf(metrics.band.mid, isGerman)} × ${CONFIG.REMOVED_STAR_VALUE} ★`;
    let formulaText = `(${starSumStr} + ${removedTerm}) ÷ ${fmtMaybeHalf(metrics.newTotal, isGerman)} = ${prefix}${fmtDec(metrics.honestExact, 2, isGerman)} ★`;
    if (fromCache) {
      formulaText += isGerman
        ? ' · aus Tab „Rezensionen“ zwischengespeichert'
        : ' · cached from Reviews tab';
    }
    card.appendChild(el('div', { class: 'hgm-card-formula' }, formulaText));

    return card;
  }

  function applyThemeClassesToSummary(summary, metrics, themeCls, isGerman) {
    const { ratingEl, starsEl, countEl } = summary;
    ratingEl.classList.add(CLS_STRUCK);
    if (starsEl) {
      starsEl.classList.add(CLS_STARS_HIDDEN);
    }

    const hero = buildHeroNode(metrics, themeCls, isGerman);
    ratingEl.insertAdjacentElement('afterend', hero);

    const countSub = buildCountSubNode(metrics, themeCls, isGerman);
    countEl.insertAdjacentElement('afterend', countSub);

    applyHistogramOverlay(summary, metrics, themeCls, isGerman);
  }

  function processPanel(panel) {
    const placeName = getPlaceName(panel);
    const notice = findDefamationNotice(panel);

    if (notice) {
      const summary = findSummaryBlock(panel, notice.noticeCardEl);
      if (!summary) return;

      const fp = `live|${placeName}|${summary.origRating}|${summary.origCount}|${notice.band.min}-${notice.band.max}|${summary.histCounts ? Object.values(summary.histCounts).join(',') : 'nohist'}`;
      if (panel.getAttribute(FP_ATTR) === fp && panel.querySelector(`[${ROLE_ATTR}="hero"]`)) {
        return;
      }

      cleanupPanel(panel);
      injectStyles();

      const isGerman = notice.band.isGerman;
      const metrics = calculateHonestMetrics({
        origRating: summary.origRating,
        origCount: summary.origCount,
        band: notice.band,
        histCounts: summary.histCounts,
      });

      const isDark = detectDarkMode(notice.noticeCardEl || summary.summaryBlock || panel);
      const themeCls = isDark ? CLS_DARK : CLS_LIGHT;

      applyThemeClassesToSummary(summary, metrics, themeCls, isGerman);
      const card = buildBreakdownCard(metrics, themeCls, isGerman, false);
      notice.noticeCardEl.insertAdjacentElement('afterend', card);

      panel.setAttribute(FP_ATTR, fp);

      const cacheKey = makeCacheKey(placeName, summary.origCount, summary.origRating);
      writeCacheEntry(cacheKey, {
        band: notice.band,
        histCounts: metrics.histCounts,
        isGerman,
      });
      return;
    }

    // No live defamation notice: check session cache for Übersicht tab
    const summary = findSummaryBlock(panel, null);
    const header = findOverviewHeaderRating(panel);
    const refCount = summary ? summary.origCount : header ? header.origCount : null;
    const refRating = summary ? summary.origRating : header ? header.origRating : null;

    if (refCount !== null && refRating !== null) {
      const cacheKey = makeCacheKey(placeName, refCount, refRating);
      const cache = readCache();
      const entry = cacheKey ? cache[cacheKey] : null;
      if (entry && entry.band) {
        const fp = `cache|${cacheKey}|${entry.band.min}-${entry.band.max}|${summary ? 'sum' : 'hdr'}`;
        if (panel.getAttribute(FP_ATTR) === fp) return;

        cleanupPanel(panel);
        injectStyles();

        const isGerman = entry.isGerman !== undefined ? entry.isGerman : entry.band.isGerman;
        const metrics = calculateHonestMetrics({
          origRating: refRating,
          origCount: refCount,
          band: entry.band,
          histCounts: (summary && summary.histCounts) || entry.histCounts || null,
        });
        const isDark = detectDarkMode((summary && summary.summaryBlock) || (header && header.anchorEl) || panel);
        const themeCls = isDark ? CLS_DARK : CLS_LIGHT;

        if (summary) {
          applyThemeClassesToSummary(summary, metrics, themeCls, isGerman);
          const card = buildBreakdownCard(metrics, themeCls, isGerman, true);
          summary.summaryBlock.insertAdjacentElement('afterend', card);
        }
        if (header) {
          const prefix = metrics.band.openEnded ? '≤ ' : '';
          const pillText = isGerman
            ? `→ ${prefix}${fmtDec(metrics.honestRounded1, 1, true)} ★ ehrlich (~${fmtMaybeHalf(metrics.band.mid, true)} gelöscht)`
            : `→ ${prefix}${fmtDec(metrics.honestRounded1, 1, false)} ★ adjusted (~${fmtMaybeHalf(metrics.band.mid, false)} removed)`;
          const pill = el(
            'span',
            {
              [MARK_ATTR]: '1',
              [ROLE_ATTR]: 'overview-pill',
              class: `hgm-overview-pill ${themeCls}`,
              'data-hgm-severity': metrics.severity,
              title: isGerman
                ? 'Berechnet aus dem Hinweis im Tab „Rezensionen“'
                : 'Calculated from notice in Reviews tab',
            },
            pillText
          );
          header.anchorEl.appendChild(pill);
        }

        panel.setAttribute(FP_ATTR, fp);
        return;
      }
    }

    if (panel.hasAttribute(FP_ATTR) || panel.querySelector(`[${MARK_ATTR}="1"]`)) {
      cleanupPanel(panel);
    }
  }

  function scanAll() {
    scanTimer = null;
    try {
      const panels = findCandidatePanels();
      for (const panel of panels) {
        processPanel(panel);
      }
    } catch (err) {
      if (window.console && typeof console.warn === 'function') {
        console.warn('[Honest Google Maps]', err);
      }
    }
  }

  function scheduleScan() {
    if (scanTimer !== null) return;
    scanTimer = window.setTimeout(scanAll, CONFIG.SCAN_DEBOUNCE_MS);
  }

  function isOwnMutation(mutation) {
    const isInsideOwn = (node) => {
      if (!node) return false;
      const elNode = node.nodeType === 1 ? node : node.parentElement;
      return Boolean(elNode && elNode.closest && elNode.closest(`[${MARK_ATTR}]`));
    };

    if (isInsideOwn(mutation.target)) return true;

    const added = mutation.addedNodes || [];
    const removed = mutation.removedNodes || [];
    if (added.length === 0 && removed.length === 0) return false;

    for (const n of added) {
      if (!isInsideOwn(n)) return false;
    }
    for (const n of removed) {
      if (!isInsideOwn(n)) return false;
    }
    return true;
  }

  function startObserver() {
    if (!document.body) return;
    lastUrl = location.href;

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (!isOwnMutation(m)) {
          scheduleScan();
          return;
        }
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    window.addEventListener('popstate', scheduleScan);
    window.setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        scheduleScan();
      }
    }, CONFIG.URL_POLL_MS);

    scanAll();
  }

  if (window.__HGM_ENABLE_TEST_HOOK__) {
    window.__HGM_TEST__ = {
      CONFIG,
      normalizeText,
      parseIntegerCount,
      parseStarRating,
      parseDefamationNotice,
      parseHistogramRowAria,
      calculateHonestMetrics,
      scanAll,
      cleanupPanel,
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver, { once: true });
  } else {
    startObserver();
  }
})();
