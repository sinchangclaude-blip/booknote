/*!
 * 신창독서노트 — 생기부 표기·서지 정제 순수 함수 모음 (label.js)
 * - 브라우저: window.SRLabel 로 노출, 콘솔에서 SR_runTests() 실행
 * - Node:   const L = require('./label.js')  (tests/label.test.mjs 참고)
 * DOM·네트워크·전역 상태를 쓰지 않는 순수 함수만 둔다.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SRLabel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------- 문자열 기본 정제 ---------- */
  function decodeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
      .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(+n); })
      .replace(/&amp;/g, '&');
  }
  function nfkc(s) { s = String(s == null ? '' : s); return s.normalize ? s.normalize('NFKC') : s; }
  function normSpace(s) {
    return nfkc(decodeHtml(s)).replace(/[ 　\s]+/g, ' ').trim();
  }

  /* ---------- 도서명 정제 ----------
   * 부제 구분자: 콜론(: ：), 물결(~ ～ 〜, 앞 또는 뒤에 공백), 공백 둘러싼 대시( - – — ― ),
   * 국중도 대등서명( = ), 책임표시( / ). 시리즈 권차(… 1, 1권)는 유지.
   */
  var SUB_SEP = /\s*[:：]\s*|(?<=[^\d\s~～〜])[~～〜](?=[^\d\s~～〜])|\s+[~～〜]\s*|\s*[~～〜]\s+|\s+[-–—―]\s+|\s+=\s+|\s+\/\s+/;
  function cleanTitle(raw, opts) {
    opts = opts || {};
    var s = normSpace(raw);
    var main = s, sub = '';
    var m = SUB_SEP.exec(s);
    if (m && m.index > 0) {
      main = s.slice(0, m.index).trim();
      sub = s.slice(m.index + m[0].length).replace(/[~～〜]\s*$/, '').trim();
      // ' / 책임표시', ' = 대등서명' 은 부제가 아니므로 버림
      if (/^\s*[\/=]/.test(m[0].trim())) sub = '';
      // 부제 안에 또 다른 ' / 손원평 지음' 등이 있으면 잘라냄
      sub = sub.split(/\s+\/\s+|\s+=\s+/)[0].trim();
    }
    var extra = opts.subtitle ? normSpace(opts.subtitle) : '';
    if (!sub && extra) sub = extra;
    var title = (opts.keepSubtitle && sub) ? (main + ': ' + sub) : main;
    return { title: title, main: main, subtitle: sub, hasParen: /[()（）\[\]]/.test(main) };
  }

  /* ---------- 저자 파싱 ---------- */
  var ROLE_MAP = {
    author: ['지은이', '저자', '지음', '글', '저', '著', '作', '공저', '공著', '글그림', '원작', '원저', '작'],
    translator: ['옮긴이', '역자', '번역', '옮김', '역', '譯', '공역', '편역'],
    illustrator: ['그림', '그린이', '삽화', '사진', '일러스트'],
    editor: ['엮은이', '편저', '편자', '엮음', '편', '編', '기획', '편집', '공편', '공편저'],
    other: ['감수', '해설', '감역']
  };
  var ROLE_OF = {};
  Object.keys(ROLE_MAP).forEach(function (r) { ROLE_MAP[r].forEach(function (w) { ROLE_OF[w] = r; }); });
  var ROLE_WORDS = Object.keys(ROLE_OF).sort(function (a, b) { return b.length - a.length; })
    .map(function (w) { return w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|');
  var RE_PAREN_ROLE = new RegExp('\\s*[\\(（\\[]\\s*(' + ROLE_WORDS + ')\\s*[\\)）\\]]\\s*$');
  var RE_SUFFIX_ROLE = new RegExp('\\s+(' + ROLE_WORDS + ')$');
  var RE_PREFIX_ROLE = new RegExp('^(' + ROLE_WORDS + ')\\s*(?:[:：]\\s*|\\s+)');
  var RE_ETAL = /\s*(?:외|등)\s*(?:\d+\s*(?:명|인))?\s*$/;

  function detectRole(tok) {
    var t = tok, role = null, backward = false, m;
    if ((m = RE_PAREN_ROLE.exec(t))) { role = ROLE_OF[m[1]]; t = t.slice(0, m.index); backward = true; }
    else if ((m = RE_SUFFIX_ROLE.exec(t))) { role = ROLE_OF[m[1]]; t = t.slice(0, m.index); backward = true; }
    else if ((m = RE_PREFIX_ROLE.exec(t)) && t.length > m[0].length) { role = ROLE_OF[m[1]]; t = t.slice(m[0].length); }
    // 이름에 남은 역할어 꼬리 반복 제거 (예: '홍길동 글 지음')
    var guard = 0;
    while (guard++ < 3 && (m = RE_SUFFIX_ROLE.exec(t))) { t = t.slice(0, m.index); }
    return { name: t.trim(), role: role, backward: backward };
  }

  /**
   * 저자 원문(문자열 또는 Google Books authors 배열) → 역할별 이름 목록
   * 구분자: 세미콜론(;) 캐럿(^, 네이버) 은 '구역' 경계, 쉼표·가운뎃점·슬래시는 같은 구역 안의 이름 구분.
   * '최홍섭, 원미르 (지은이)'처럼 뒤에 붙은 역할은 같은 구역의 앞 이름들에도 적용(알라딘·국중도 방식).
   */
  function parseAuthors(input) {
    var s = Array.isArray(input) ? input.filter(Boolean).map(String).join(', ') : String(input == null ? '' : input);
    s = normSpace(s);
    // 영문 'Last, First' (예: Gaiman, Neil) → 'First Last'
    var lf = !Array.isArray(input) && /^([A-Za-z][A-Za-z.'\-]*),\s*([A-Za-z][A-Za-z.'\-]*(?:\s+[A-Za-z][A-Za-z.'\-]*)?)$/.exec(s);
    if (lf) s = lf[2] + ' ' + lf[1];
    s = s
      .replace(/\s*(?:등|외)\s*(저|지음|공저|편|엮음|편저)(?=$|[\s,;)])/g, ' 외 $1')
      .replace(/글\s*[·\/,]\s*그림/g, '글그림')
      .replace(/지음\s*[·\/]\s*옮김/g, '지음');
    var out = { authors: [], translators: [], illustrators: [], editors: [], others: [], etAl: false };
    if (!s) return out;
    var push = function (role, name) {
      if (!name) return;
      var key = role === 'author' ? 'authors' : role === 'translator' ? 'translators' : role === 'illustrator' ? 'illustrators' : role === 'editor' ? 'editors' : 'others';
      if (out[key].indexOf(name) < 0) out[key].push(name);
    };
    s.split(/\s*[;^；]\s*/).forEach(function (seg) {
      var pending = [];
      seg.split(/\s*[,，、·・\/]\s*/).forEach(function (raw) {
        var tok = raw.trim();
        if (!tok) return;
        var et = RE_ETAL.exec(tok);
        if (et && et.index > 0) { tok = tok.slice(0, et.index).trim(); out.etAl = true; }
        else if (et && et.index === 0) { out.etAl = true; return; }
        var d = detectRole(tok);
        // '손원평 외 지음' 처럼 역할어 제거 뒤에 '외'가 드러나는 경우
        var et2 = RE_ETAL.exec(d.name);
        if (et2 && et2.index > 0) { d.name = d.name.slice(0, et2.index).trim(); out.etAl = true; }
        if (d.role) {
          if (d.backward) { pending.forEach(function (n) { push(d.role, n); }); pending = []; }
          push(d.role, d.name);
        } else {
          pending.push(d.name);
        }
      });
      pending.forEach(function (n) { push('author', n); });
    });
    return out;
  }

  /** 역할별 목록 → 생기부 저자 표기.
   * 1인: 그대로 / 2인: '저자1, 저자2'(기본, author2Style='comma') 또는 '저자1 외'('oe'), 'dot'=가운뎃점(구버전)
   * 3인 이상 또는 원문에 '외': '첫 저자 외'  — 교육부 기재요령 '도서명(OOO 외)' / '도서명(OOO, XXX)' */
  function formatAuthorLabel(parsed, opts) {
    opts = opts || {};
    var style = opts.author2Style || 'comma';
    var tr = parseAuthors(opts.translator || '');
    var trNames = tr.authors.concat(tr.translators);
    var list = parsed.authors.length ? parsed.authors
      : parsed.editors.length ? parsed.editors
      : parsed.illustrators.length ? parsed.illustrators : [];
    list = list.filter(function (n) { return trNames.indexOf(n) < 0; });
    if (!list.length) return '';
    if (parsed.etAl || list.length >= 3) return list[0] + ' 외';
    if (list.length === 2) return style === 'oe' ? list[0] + ' 외' : style === 'dot' ? list.join('·') : list.join(', ');
    return list[0];
  }

  function cleanAuthor(raw, opts) {
    return formatAuthorLabel(parseAuthors(raw), opts);
  }

  /** 저자 원문에서 번역자 이름(있으면) 추출 */
  function extractTranslator(raw) {
    return parseAuthors(raw).translators.join('·');
  }

  /**
   * 생기부 표기 생성 (핵심 순수 함수)
   * book: { title|titleRaw, author|authorRaw, subtitle?, translator? }
   * opts: { keepSubtitle: bool, author2Style: 'comma'|'oe' }
   * → '도서명(저자)'  (저자가 없으면 '도서명')
   */
  function makeRecordLabelInfo(book, opts) {
    book = book || {}; opts = opts || {};
    var keep = opts.keepSubtitle != null ? !!opts.keepSubtitle : !!book.keepSubtitle;
    var t = cleanTitle(book.title != null && book.title !== '' ? book.title : book.titleRaw, { keepSubtitle: keep, subtitle: book.subtitle });
    var authorSrc = book.author != null && book.author !== '' ? book.author : book.authorRaw;
    var author = cleanAuthor(authorSrc, { translator: book.translator, author2Style: opts.author2Style });
    var label = t.title ? (author ? t.title + '(' + author + ')' : t.title) : '';
    var warnings = [];
    if (t.hasParen) warnings.push('paren');
    if (!author) warnings.push('noAuthor');
    if (!t.title) warnings.push('noTitle');
    return { label: label, title: t.title, author: author, subtitle: t.subtitle, warnings: warnings };
  }
  function makeRecordLabel(book, opts) { return makeRecordLabelInfo(book, opts).label; }
  function joinRecordLabels(list, opts) {
    return (list || []).map(function (x) { return typeof x === 'string' ? x : makeRecordLabel(x, opts); })
      .filter(Boolean).join(', ');
  }

  /* ---------- ISBN ---------- */
  function cleanIsbn(s) { return nfkc(s).toUpperCase().replace(/[^0-9X]/g, ''); }
  function isValidIsbn13(s) {
    s = cleanIsbn(s);
    if (!/^\d{13}$/.test(s)) return false;
    var sum = 0;
    for (var i = 0; i < 12; i++) sum += (+s[i]) * (i % 2 ? 3 : 1);
    return (10 - (sum % 10)) % 10 === +s[12];
  }
  function isValidIsbn10(s) {
    s = cleanIsbn(s);
    if (!/^\d{9}[\dX]$/.test(s)) return false;
    var sum = 0;
    for (var i = 0; i < 10; i++) sum += (s[i] === 'X' ? 10 : +s[i]) * (10 - i);
    return sum % 11 === 0;
  }
  function isbn10to13(s) {
    s = cleanIsbn(s);
    if (!isValidIsbn10(s)) return '';
    var core = '978' + s.slice(0, 9), sum = 0;
    for (var i = 0; i < 12; i++) sum += (+core[i]) * (i % 2 ? 3 : 1);
    return core + ((10 - (sum % 10)) % 10);
  }
  /** 아무 ISBN 문자열 → 유효한 ISBN-13 또는 '' (여러 개가 공백으로 섞인 경우 13자리 우선) */
  function toIsbn13(s) {
    var parts = String(s == null ? '' : s).split(/[\s,;]+/).map(cleanIsbn).filter(Boolean);
    for (var i = 0; i < parts.length; i++) if (parts[i].length === 13 && isValidIsbn13(parts[i])) return parts[i];
    for (var j = 0; j < parts.length; j++) if (parts[j].length === 10 && isValidIsbn10(parts[j])) return isbn10to13(parts[j]);
    var all = cleanIsbn(s);
    if (all.length === 13 && isValidIsbn13(all)) return all;
    if (all.length === 10 && isValidIsbn10(all)) return isbn10to13(all);
    return '';
  }
  function isBookIsbn13(s) { s = cleanIsbn(s); return isValidIsbn13(s) && /^97[89]/.test(s); }

  /* ---------- 장르 매핑 (앱 장르 10종) ---------- */
  var GENRES = ['소설', '시·에세이', '인문', '사회', '과학', '수학', '역사', '예술', '진로·자기계발', '만화·기타'];
  function genreFromKdc(kdc) {
    var k = String(kdc || '').replace(/[^\d.]/g, '');
    if (!k) return '';
    if (/^41/.test(k)) return '수학';
    if (/^81[14]/.test(k)) return '시·에세이';
    if (/^325|^18[0-9]|^199/.test(k)) return '진로·자기계발';
    var d = k[0];
    return { '0': '만화·기타', '1': '인문', '2': '인문', '3': '사회', '4': '과학', '5': '과학', '6': '예술', '7': '인문', '8': '소설', '9': '역사' }[d] || '';
  }
  function genreFromCategory(cat) {
    var c = String(cat || '').toLowerCase();
    if (!c) return '';
    var rules = [
      [/comic|graphic|만화|웹툰/, '만화·기타'], [/poetry|시집|에세이|essay|수필|^시$|시\/|>시/, '시·에세이'],
      [/math|수학/, '수학'], [/history|역사/, '역사'], [/art|music|예술|미술|음악|인문예술/, '예술'],
      [/self-help|career|자기계발|진로|청소년 교양/, '진로·자기계발'],
      [/science|nature|과학|자연|technology|기술|computer/, '과학'],
      [/social|politic|econom|사회|정치|경제|business/, '사회'],
      [/philosoph|religion|인문|철학|종교|psychology|심리/, '인문'],
      [/fiction|novel|소설|문학|literature/, '소설']
    ];
    for (var i = 0; i < rules.length; i++) if (rules[i][0].test(c)) return rules[i][1];
    return '';
  }
  // 추천도서 category → 앱 장르 (recommend.json 의 '문학', '인문예술', '사회과학', '자연과학')
  function genreFromRecommendCategory(cat) {
    return { '문학': '소설', '인문예술': '인문', '사회과학': '사회', '자연과학': '과학' }[cat] || genreFromCategory(cat) || '만화·기타';
  }

  /* ---------- 추천도서 정규화 ---------- */
  var TIP_SOURCE = '신창독서노트 편집';
  var LEVEL_ORDER = { '청소년': 0, '도전': 1 };
  function hashId(s) { var h = 5381; s = String(s); for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return 'r' + (h >>> 0).toString(36); }
  function matchSourceUrl(sourceText, sources) {
    sourceText = String(sourceText || '');
    for (var i = 0; i < (sources || []).length; i++) {
      var head = String(sources[i].name || '').split(/\s+/)[0];
      if (head && sourceText.indexOf(head) === 0) return sources[i].url || '';
    }
    return '';
  }
  function normBook(b, sources, month) {
    var o = {
      id: b.id || hashId((month || '') + '|' + b.title + '|' + b.author),
      level: b.level || b.target || '',
      category: b.category || '',
      title: normSpace(b.title), subtitle: normSpace(b.subtitle), author: normSpace(b.author),
      translator: normSpace(b.translator), illustrator: normSpace(b.illustrator),
      publisher: normSpace(b.publisher), isbn: toIsbn13(b.isbn || ''), cover: b.cover || '',
      note: normSpace(b.note || b.comment), source: normSpace(b.source || b.sourceName),
      sourceUrl: b.sourceUrl || '', verify: b.verify === true || b.verify === 'Y' || b.verify === 'y', order: +b.order || 0
    };
    if (!o.sourceUrl) o.sourceUrl = matchSourceUrl(o.source, sources);
    return o;
  }
  function sortBooks(list) {
    return list.map(function (b, i) { return [b, i]; }).sort(function (a, b) {
      var la = LEVEL_ORDER[a[0].level] != null ? LEVEL_ORDER[a[0].level] : 2;
      var lb = LEVEL_ORDER[b[0].level] != null ? LEVEL_ORDER[b[0].level] : 2;
      return la - lb || (a[0].order - b[0].order) || a[1] - b[1];
    }).map(function (x) { return x[0]; });
  }
  /**
   * recommend.json(팀장 데이터) 또는 시트 응답 → { month, title, books[], sources[], tips[] }
   * month 미지정 시 데이터의 가장 최근 달.
   */
  function normalizeRecommend(data, month) {
    data = data || {};
    var months = Array.isArray(data.months) ? data.months.slice() : [];
    months.sort(function (a, b) { return String(b.month).localeCompare(String(a.month)); });
    var m = null;
    if (month) m = months.filter(function (x) { return x.month === month; })[0];
    if (!m) m = months[0] || { month: month || '', books: [] };
    var sources = (m.sources || []).map(function (s) { return { name: normSpace(s.name), url: s.url || '' }; });
    var books = sortBooks((m.books || []).filter(function (b) { return b && b.title && b.show !== 'N'; })
      .map(function (b) { return normBook(b, sources, m.month); }));
    var tipsSrc = (m.tips && m.tips.length) ? m.tips : (data.tips || []);
    var tips = tipsSrc.filter(function (t) { return t && t.title && t.show !== 'N'; }).map(function (t) {
      return { title: normSpace(t.title), body: normSpace(t.body), sourceName: normSpace(t.sourceName) || TIP_SOURCE, sourceUrl: t.sourceUrl || '' };
    });
    return { month: m.month || '', title: m.title || '', books: books, sources: sources, tips: tips, origin: data.origin || 'builtin' };
  }
  /** Apps Script action=recommend 응답 {ok, month, title?, books[], tips[], sources?} → 같은 형태 */
  function normalizeSheetRecommend(res) {
    if (!res || !res.ok || !Array.isArray(res.books) || !res.books.length) return null;
    var srcs = res.sources || [];
    if (!srcs.length) {
      var seen = {};
      res.books.forEach(function (b) { if (b.source && b.sourceUrl && !seen[b.source]) { seen[b.source] = 1; srcs.push({ name: b.source, url: b.sourceUrl }); } });
    }
    var r = normalizeRecommend({ months: [{ month: res.month, title: res.title || '', books: res.books, sources: srcs, tips: res.tips || [] }] }, res.month);
    r.origin = 'sheet';
    return r;
  }

  /* ---------- 시트 수식 주입 방지 (앱·Apps Script 공통 규칙) ---------- */
  function sheetSafe(v) {
    if (typeof v !== 'string') return v;
    return /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
  }

  /* ---------- SHA-256 (crypto.subtle 미지원 환경 폴백, UTF-8) ---------- */
  function sha256Hex(str) {
    var bytes = [], i, c;
    str = String(str);
    for (i = 0; i < str.length; i++) {
      c = str.charCodeAt(i);
      if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length) { c = 0x10000 + ((c - 0xd800) << 10) + (str.charCodeAt(++i) - 0xdc00); }
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | c >> 6, 0x80 | c & 63);
      else if (c < 0x10000) bytes.push(0xe0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63);
      else bytes.push(0xf0 | c >> 18, 0x80 | c >> 12 & 63, 0x80 | c >> 6 & 63, 0x80 | c & 63);
    }
    var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var l = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (l >>> (i * 8)) & 0xff);
    var w = new Array(64);
    for (var off = 0; off < bytes.length; off += 64) {
      for (i = 0; i < 16; i++) w[i] = (bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) | (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3];
      for (i = 16; i < 64; i++) {
        var s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = H[0], b = H[1], cc = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (i = 0; i < 64; i++) {
        var t1 = (h + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        var t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & cc) ^ (b & cc))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = cc; cc = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + cc) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return H.map(function (x) { return ('00000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
    function ror(x, n) { return (x >>> n) | (x << (32 - n)); }
  }


  /* ---------- 학기·학년도 판정 ----------
   * 기본: 3~8월 = 1학기, 9~12월 = 2학기, 1~2월 = 직전 학년도 2학기
   * cfg: { sem1Start: 3, sem2Start: 9 } */
  function semesterOf(dateStr, cfg) {
    cfg = cfg || {};
    var s1 = cfg.sem1Start || 3, s2 = cfg.sem2Start || 9;
    var m = /^(\d{4})-(\d{1,2})/.exec(String(dateStr || ''));
    if (!m) return null;
    var y = +m[1], mo = +m[2];
    if (mo >= s1 && mo < s2) return { schoolYear: y, semester: 1 };
    if (mo >= s2) return { schoolYear: y, semester: 2 };
    return { schoolYear: y - 1, semester: 2 };
  }

  /* ---------- NEIS 입력 문자열 정리 ----------
   * 탭·줄바꿈 → 공백, 이모지·제어문자·변형선택자 제거, 연속 공백 정리 */
  var RE_EMOJI;
  try { RE_EMOJI = new RegExp('[\\p{Extended_Pictographic}\\u{1F1E6}-\\u{1F1FF}\\u{1F3FB}-\\u{1F3FF}\\uFE0E\\uFE0F\\u200D\\u20E3]', 'gu'); }
  catch (e) { RE_EMOJI = /[\uD800-\uDFFF\uFE0E\uFE0F\u200D☀-➿]/g; }
  // 허용 문자(화이트리스트): 한글·영문·숫자·공백·기본 문장부호. 그 밖(★, ①→1 은 NFKC 후 유지, 이모지 등)은 제거
  var RE_NEIS_DENY = /[^0-9A-Za-z\uAC00-\uD7A3\u3131-\u318E\u1100-\u11FF\s()\[\],.·:;'"!?&\/~\-+=%#]/g;
  function neisSanitize(s) {
    return nfkc(s)
      .replace(/[\t\r\n\v\f]+/g, ' ')
      .replace(RE_EMOJI, '')
      .replace(RE_NEIS_DENY, '')
      .replace(/[\u0000-\u001F\u007F\u200B\u2028\u2029\uFEFF]/g, '')
      .replace(/[ 　\s]+/g, ' ').trim();
  }

  /** 글자수(char) 또는 바이트(byte, UTF-8: 한글 3바이트) — CONFIG.NEIS_COUNT_MODE */
  function neisLength(s, mode) {
    s = String(s || '');
    if (mode !== 'byte') return Array.from(s).length;
    var n = 0; for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); n += c < 0x80 ? 1 : c < 0x800 ? 2 : (c >= 0xD800 && c < 0xDC00) ? (i++, 4) : 3; }
    return n;
  }

  /* ---------- NEIS 반별 정리 (교사 화면·Apps Script 공통 로직) ----------
   * recs: [{ studentKey, grade, class, number, name, isbn, title, author, recordLabel, area,
   *          verifyStatus, studentConfirmed, shelf, endDate, serverId }]  (시트 '기록' 탭 전체)
   * opt: { schoolYear, semester, grade, class, maxChars, semCfg }
   * → { rows:[{number,name,studentKey,area,text,chars,over,overBooks[],books[]}], excluded:[{...,reason,reasonLabel}] }
   */
  var NEIS_REASONS = { periodical: '정기간행물 의심', noIsbn: 'ISBN 없음', unverified: '미확인(교사확인 필요)', unconfirmed: '학생 미확인', notDone: '다 읽음 아님', noEndDate: '완료일 없음', dupPrev: '이전 학기 중복', dupSame: '같은 학기 중복' };
  var RE_PERIODICAL = /(월간|계간|격월간|주간|매거진|magazine|잡지|\d+\s*월호|통권|vol\.?\s*\d+|\d+\s*호$)/i;
  function truthy(v) { return v === true || v === 'Y' || v === 'y' || v === 'TRUE' || v === 'true' || v === 1; }
  /** NEIS 에 넣을 실제 값: 교사 확정값 > (서버 확인 시) 서버 표기 > 학생 표기 */
  function neisEffective(r) {
    return {
      label: r.teacherLabel || (r.verifyStatus === 'verified' && r.serverLabel) || r.recordLabel || makeRecordLabel(r),
      isbn: r.teacherIsbn || r.isbn,
      area: r.teacherArea || r.area || '공통'
    };
  }
  // 포함 조건: (서버 verified 또는 teacher_ok) + 학생확인 + 유효 ISBN(978/979) + 다 읽음.
  // teacher_ok 는 제목 기반 '정기간행물 의심'만 해제한다(ISBN 없음·977 은 해제 불가).
  function neisReason(r) {
    var raw = cleanIsbn(neisEffective(r).isbn);
    var teacherOk = r.verifyStatus === 'teacher_ok';
    if (/^977/.test(raw)) return 'periodical';
    if (!isBookIsbn13(raw)) return 'noIsbn';
    if (!teacherOk && RE_PERIODICAL.test(String(r.title || r.recordLabel || ''))) return 'periodical';
    if (!teacherOk && r.verifyStatus !== 'verified') return 'unverified';
    if (!truthy(r.studentConfirmed)) return 'unconfirmed';
    if (r.shelf && r.shelf !== 'done') return 'notDone';
    return '';
  }
  function whoKey(r) { return String(r.studentId || r.studentKey || ''); }
  /**
   * recs: 시트 '기록' 전체 [{ studentId, studentKey, schoolYear, grade, class, number, name, isbn, recordLabel, serverLabel, area,
   *          teacherLabel, teacherArea, teacherIsbn, verifyStatus, studentConfirmed, shelf, endDate, serverId }]
   *   grade/class/number 는 '그 학년도에 기록할 당시' 값(서버가 고정 저장).
   * opt: { schoolYear, semester, grade, class, maxChars, countMode:'char'|'byte', semCfg }
   * 중복 검사는 학년이 바뀌어도 같은 studentId(없으면 studentKey) + ISBN 기준.
   */
  function buildNeisClass(recs, opt) {
    opt = opt || {};
    var maxChars = +opt.maxChars || 500, mode = opt.countMode === 'byte' ? 'byte' : 'char';
    var targetKey = (+opt.schoolYear) * 10 + (+opt.semester);
    var rows = [], excluded = [];
    var prevIsbn = {};
    var inClass = [];
    var inThisClass = function (r) { return (!opt.grade || +r.grade === +opt.grade) && (!opt['class'] || +r['class'] === +opt['class']); };
    (recs || []).forEach(function (r) {
      var sem = semesterOf(r.endDate, opt.semCfg);
      if (!sem) {
        // 완료일이 없는 '다 읽음' 기록: 제출 학년도가 같으면 제외 패널에 표시
        if ((!r.shelf || r.shelf === 'done') && +r.schoolYear === +opt.schoolYear && inThisClass(r)) {
          excluded.push(exRow(r, 'noEndDate', ''));
        }
        return;
      }
      var key = sem.schoolYear * 10 + sem.semester;
      var isbn = toIsbn13(neisEffective(r).isbn);
      if (key < targetKey && isbn && !neisReason(r)) prevIsbn[whoKey(r) + '|' + isbn] = sem.schoolYear + '-' + sem.semester;
      if (key === targetKey && inThisClass(r)) inClass.push(r);
    });
    var students = {};
    var seenSame = {};
    inClass.sort(function (a, b) { return (+a.number - +b.number) || String(a.endDate).localeCompare(String(b.endDate)); });
    inClass.forEach(function (r) {
      var eff = neisEffective(r);
      var isbn = toIsbn13(eff.isbn);
      var reason = neisReason(r);
      if (!reason && prevIsbn[whoKey(r) + '|' + isbn]) reason = 'dupPrev';
      if (!reason && seenSame[whoKey(r) + '|' + isbn]) reason = 'dupSame';
      if (reason) { excluded.push(exRow(r, reason, prevIsbn[whoKey(r) + '|' + isbn] || '')); return; }
      seenSame[whoKey(r) + '|' + isbn] = 1;
      var area = neisSanitize(eff.area) || '공통';
      var k = whoKey(r) + '|' + area;
      if (!students[k]) students[k] = { number: +r.number, name: r.name || '', studentKey: r.studentKey, studentId: r.studentId || '', area: area, books: [] };
      students[k].books.push({ label: neisSanitize(eff.label), isbn: isbn, serverId: r.serverId || '' });
    });
    function exRow(r, reason, prev) {
      var eff = neisEffective(r);
      return { serverId: r.serverId || '', studentKey: r.studentKey, studentId: r.studentId || '', number: +r.number, name: r.name || '', label: neisSanitize(eff.label),
        isbn: toIsbn13(eff.isbn) || cleanIsbn(eff.isbn), area: eff.area, reason: reason, reasonLabel: NEIS_REASONS[reason], prev: prev, studentEdited: truthy(r.studentEdited), studentLabel: neisSanitize(r.recordLabel || '') };
    }
    Object.keys(students).forEach(function (k) {
      var st = students[k];
      var text = st.books.map(function (b) { return b.label; }).join(', ');
      var overBooks = [], acc = '';
      st.books.forEach(function (b, i) { acc += (i ? ', ' : '') + b.label; if (neisLength(acc, mode) > maxChars) overBooks.push(b.label); });
      var len = neisLength(text, mode);
      rows.push({ number: st.number, name: st.name, studentKey: st.studentKey, studentId: st.studentId, area: st.area, text: text, chars: len, bytes: neisLength(text, 'byte'), over: len > maxChars, overBooks: overBooks, books: st.books });
    });
    rows.sort(function (a, b) { return (a.number - b.number) || (a.area === '공통' ? -1 : b.area === '공통' ? 1 : a.area.localeCompare(b.area)); });
    return { rows: rows, excluded: excluded, maxChars: maxChars, countMode: mode };
  }



  /* ---------- 학급 구성(반 번호 ↔ 반 이름) ----------
   * cfg: { 1: { classes: [{no:1, name:'매반', maxNo:25}, …], maxNo:25 }, 2: …, 3: … }
   * 옛 형식 { 1: { classes: 7, maxNo: 30 } } 도 받아 '1반'…'7반' 으로 바꾼다. 기록은 항상 반 번호로 저장 → 이름이 바뀌어도 안 깨짐 */
  var DEFAULT_CLASSES = { 1: { classes: [{ no: 1, name: '매반' }, { no: 2, name: '난반' }], maxNo: 25 }, 2: { classes: [{ no: 1, name: '매반' }, { no: 2, name: '난반' }], maxNo: 25 }, 3: { classes: [{ no: 1, name: '매반' }, { no: 2, name: '난반' }], maxNo: 25 } };
  function normClassConfig(cfg) {
    cfg = cfg || DEFAULT_CLASSES; var out = {};
    [1, 2, 3].forEach(function (g) {
      var c = cfg[g] || cfg[String(g)] || DEFAULT_CLASSES[g];
      var maxNo = +c.maxNo || 25, list;
      if (Array.isArray(c.classes)) list = c.classes.map(function (x, i) { return { no: +x.no || i + 1, name: normSpace(x.name) || ((+x.no || i + 1) + '반'), maxNo: +x.maxNo || maxNo }; });
      else list = Array.from({ length: +c.classes || 0 }, function (_, i) { return { no: i + 1, name: (i + 1) + '반', maxNo: maxNo }; });
      list.sort(function (a, b) { return a.no - b.no; });
      out[g] = { classes: list, maxNo: Math.max.apply(null, [maxNo].concat(list.map(function (x) { return x.maxNo; }))) };
    });
    return out;
  }
  function classInfo(cfg, g, c) {
    var list = (normClassConfig(cfg)[+g] || { classes: [] }).classes;
    for (var i = 0; i < list.length; i++) if (list[i].no === +c) return list[i];
    return { no: +c, name: (+c) + '반', maxNo: 25 };
  }
  function className(cfg, g, c) { return classInfo(cfg, g, c).name; }
  /** 짧은 반 표기: '매반' → '매', '3반' → '3' */
  function classShort(cfg, g, c) { var n = className(cfg, g, c); return /^\d+반$/.test(n) ? n.replace('반', '') : n.replace(/반$/, '').slice(0, 2); }
  function seatLabel(cfg, g, c, n) { return (+g) + '학년 ' + className(cfg, g, c) + (n ? ' ' + (+n) + '번' : ''); }
  function seatShort(cfg, g, c, n) { var sh = classShort(cfg, g, c); return (+g) + (/^\d+$/.test(sh) ? '-' + sh : sh) + (n ? ' ' + (+n) : ''); }
  /** 명렬표 '반' 열 정규화: '매반'·'매'·'1'·'1반'·'01' → 반 번호 */
  function parseClass(cfg, g, v) {
    var t = normSpace(v).replace(/\s/g, '');
    if (/^\d+(반)?$/.test(t)) return parseInt(t, 10);
    var list = (normClassConfig(cfg)[+g] || { classes: [] }).classes;
    for (var i = 0; i < list.length; i++) { var nm = list[i].name.replace(/\s/g, ''); if (nm === t || nm.replace(/반$/, '') === t.replace(/반$/, '')) return list[i].no; }
    return 0;
  }

  /* ---------- 오늘의 글똥 ---------- */
  var GEULDONG_PROMPTS = [
    '오늘 읽은 부분을 한 문장으로 요약하면?', '주인공에게 한마디 해 준다면?', '이 책을 색깔로 표현하면? 그 이유는?',
    '오늘 새로 알게 된 단어와 그 뜻은?', '작가에게 묻고 싶은 것 한 가지', '오늘 읽은 장면 중 가장 마음에 남은 장면은?',
    '내가 주인공이라면 어떤 선택을 했을까?', '이 책을 한 단어로 표현한다면?', '친구에게 이 책을 추천한다면 뭐라고 말할까?',
    '오늘 읽은 부분에서 공감한 문장은?', '등장인물 중 친구가 되고 싶은 사람과 그 이유는?', '다음 장면에서 어떤 일이 일어날지 예상해 보자',
    '오늘 읽으면서 떠오른 나의 경험은?', '이 책의 배경 속으로 들어간다면 무엇을 하고 싶을까?', '이 책을 음식에 비유하면?',
    '오늘 읽은 부분에 제목을 붙인다면?', '이해가 잘 안 된 부분과 궁금한 점은?', '등장인물에게 선물을 준다면 무엇을 줄까?',
    '이 책이 나에게 던진 질문 하나', '오늘 읽은 부분의 분위기를 날씨로 표현하면?', '가장 인상 깊은 인물의 말 한마디와 그 이유',
    '작가가 이 부분에서 하고 싶었던 말은 무엇일까?', '오늘 읽은 장면에 어울리는 노래 제목은?', '오늘 독서로 달라진 생각이 있다면?',
    '책 속 인물에게 쓰는 편지의 첫 문장', '읽기 전의 기대와 지금의 느낌은 어떻게 다를까?', '이 책의 한 장면을 사진으로 찍는다면 어떤 장면?',
    '오늘 읽은 부분을 해시태그 세 개로 표현하면?', '내가 작가라면 바꾸고 싶은 장면은?', '이 책과 비슷한 다른 책이나 영화가 떠오른다면?',
    '오늘 읽은 내용 중 수업과 연결되는 것이 있다면?', '책 속 인물의 기분을 이모티콘 없이 말로 설명해 보자'
  ];
  var WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  /** 날짜 기반 결정적 주제 선택. sheetPrompts: [{date:'YYYY-MM-DD'|'', weekday:'월'|'', prompt, show}] — 날짜 일치 > 요일 일치 > 내장 로테이션 */
  function pickPrompt(dateStr, sheetPrompts) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || ''));
    if (!m) return GEULDONG_PROMPTS[0];
    var t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    var dayIdx = Math.floor(t / 86400000);
    var wd = WEEKDAYS[new Date(t).getUTCDay()];
    var list = (sheetPrompts || []).filter(function (p) { return p && p.prompt && String(p.show || 'Y').toUpperCase() !== 'N'; });
    var byDate = list.filter(function (p) { return String(p.date || '').slice(0, 10) === m[0]; });
    if (byDate.length) return normSpace(byDate[dayIdx % byDate.length].prompt);
    var byWd = list.filter(function (p) { return !p.date && String(p.weekday || '').replace('요일', '') === wd; });
    if (byWd.length) return normSpace(byWd[dayIdx % byWd.length].prompt);
    return GEULDONG_PROMPTS[((dayIdx % GEULDONG_PROMPTS.length) + GEULDONG_PROMPTS.length) % GEULDONG_PROMPTS.length];
  }
  var GD_MIN = 30, GD_MAX = 150;
  function validateGeuldong(text) {
    var t = normSpace(text);
    var n = Array.from ? Array.from(t).length : t.length;
    if (n < GD_MIN) return { ok: false, len: n, msg: GD_MIN + '자 이상 써 주세요 (지금 ' + n + '자)' };
    if (n > GD_MAX) return { ok: false, len: n, msg: GD_MAX + '자까지만 쓸 수 있어요' };
    return { ok: true, len: n, msg: '' };
  }
  var CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
  function initialsOf(name) {
    return Array.from(normSpace(name).replace(/\s/g, '')).map(function (ch) {
      var c = ch.charCodeAt(0);
      if (c >= 0xAC00 && c <= 0xD7A3) return CHO[Math.floor((c - 0xAC00) / 588)];
      return /[a-z]/i.test(ch) ? ch.toUpperCase() : '';
    }).join('').slice(0, 4);
  }
  /** 베스트 글똥 표시 이름: 닉네임(최대 10자) 또는 '학년+반 초성' (예: 1매 ㄱㅁ, cfg 없으면 1-3 ㄱㅁ) */
  function displayNameOf(p, cfg) {
    p = p || {};
    var nick = neisSanitize(p.nickname || '').slice(0, 10);
    if (nick) return nick;
    var ini = initialsOf(p.name || '');
    var seat = p.grade && p['class'] ? (cfg ? (+p.grade) + classShort(cfg, p.grade, p['class']) : p.grade + '-' + p['class']) + ' ' : '';
    return seat + ini.slice(0, 2);
  }


  /* ---------- 명렬표 이름 마스킹 (2자: 김○, 3자: 김○희, 4자 이상: 첫·끝 글자만) ---------- */
  function maskName(name) {
    var a = Array.from(normSpace(name).replace(/\s/g, ''));
    if (!a.length) return '';
    if (a.length === 1) return '○';
    if (a.length === 2) return a[0] + '○';
    return a[0] + new Array(a.length - 1).join('○') + a[a.length - 1];
  }
  function sameName(a, b) { return normSpace(a).replace(/\s/g, '') === normSpace(b).replace(/\s/g, '') && !!normSpace(a); }

  /* ---------- 테스트 (브라우저 SR_runTests() / Node tests/label.test.mjs 공용) ---------- */
  var TESTS = [
    ['기본: 아몬드(손원평)', function () { return makeRecordLabel({ title: '아몬드', author: '손원평' }); }, '아몬드(손원평)'],
    ['역할어 제거: 손원평 지음', function () { return makeRecordLabel({ titleRaw: '아몬드', authorRaw: '손원평 지음' }); }, '아몬드(손원평)'],
    ['부제 제거: 아몬드 : 손원평 장편소설', function () { return makeRecordLabel({ titleRaw: '아몬드 : 손원평 장편소설', authorRaw: '손원평 저' }); }, '아몬드(손원평)'],
    ['번역서(국중도식): 지음 ; 옮김', function () { return makeRecordLabel({ titleRaw: '어린 왕자', authorRaw: '앙투안 드 생텍쥐페리 지음 ; 김화영 옮김' }); }, '어린 왕자(앙투안 드 생텍쥐페리)'],
    ['번역서(알라딘식): (지은이), (옮긴이)', function () { return makeRecordLabel({ titleRaw: '어린 왕자', authorRaw: '앙투안 드 생텍쥐페리 (지은이), 황현산 (옮긴이)' }); }, '어린 왕자(앙투안 드 생텍쥐페리)'],
    ['Google Books 배열 + translator 필드로 번역자 제외', function () { return makeRecordLabel({ titleRaw: '어린 왕자', authorRaw: ['앙투안 드 생텍쥐페리', '김화영'], translator: '김화영' }); }, '어린 왕자(앙투안 드 생텍쥐페리)'],
    ['공저 2인: 가운뎃점 원문 → 쉼표+공백(기본)', function () { return makeRecordLabel({ title: '피지컬 AI 메가 트렌드', author: '최홍섭·원미르' }); }, '피지컬 AI 메가 트렌드(최홍섭, 원미르)'],
    ['공저 2인(알라딘): 최홍섭, 원미르 (지은이)', function () { return makeRecordLabel({ titleRaw: '피지컬 AI 메가 트렌드 - 행동하는 인공지능이 만들어낼 70경 원 시장과 미래 생존 전략', authorRaw: '최홍섭, 원미르 (지은이)' }); }, '피지컬 AI 메가 트렌드(최홍섭, 원미르)'],
    ['공저 2인 AUTHOR2_STYLE=oe → 첫 저자 외', function () { return makeRecordLabel({ title: '피지컬 AI 메가 트렌드', author: '최홍섭·원미르' }, { author2Style: 'oe' }); }, '피지컬 AI 메가 트렌드(최홍섭 외)'],
    ['쉼표 표기 재정제해도 동일(멱등)', function () { return makeRecordLabel({ title: '피지컬 AI 메가 트렌드', author: '최홍섭, 원미르' }); }, '피지컬 AI 메가 트렌드(최홍섭, 원미르)'],
    ['Google Books "Author1, Author2" 배열', function () { return makeRecordLabel({ titleRaw: '우리가 빛의 속도로 갈 수 없다면', authorRaw: ['김초엽, 정소연'] }); }, '우리가 빛의 속도로 갈 수 없다면(김초엽, 정소연)'],
    ['3인 이상 → 첫 저자 외', function () { return makeRecordLabel({ titleRaw: '그 여름, 우리는', authorRaw: '김가람, 박나래, 이다솜 지음' }); }, '그 여름, 우리는(김가람 외)'],
    ['이미 "외" 표기(국중도 "외 지음")', function () { return makeRecordLabel({ titleRaw: '청소년을 위한 수학 이야기', authorRaw: '홍길동 외 지음' }); }, '청소년을 위한 수학 이야기(홍길동 외)'],
    ['시리즈 권차 유지 + 번역자 제외', function () { return makeRecordLabel({ titleRaw: '해리 포터와 마법사의 돌 1', authorRaw: 'J.K. 롤링 지음 ; 강동혁 옮김' }); }, '해리 포터와 마법사의 돌 1(J.K. 롤링)'],
    ['연속 공백·앞뒤 공백 제거', function () { return makeRecordLabel({ titleRaw: '  구름   사람들 ', authorRaw: ' 이유리 ' }); }, '구름 사람들(이유리)'],
    ['글·그림 역할어 제거', function () { return makeRecordLabel({ titleRaw: '알사탕', authorRaw: '백희나 글·그림' }); }, '알사탕(백희나)'],
    ['글/그림 분리 → 글 작가만', function () { return makeRecordLabel({ titleRaw: '파랑새 언어', authorRaw: '이상권 글, 이단후 그림' }); }, '파랑새 언어(이상권)'],
    ['엮은이만 있으면 엮은이', function () { return makeRecordLabel({ titleRaw: '한국 대표 단편선', authorRaw: '김영하 엮음' }); }, '한국 대표 단편선(김영하)'],
    ['영어 원서 그대로', function () { return makeRecordLabel({ titleRaw: 'Wonder', authorRaw: ['R. J. Palacio'] }); }, 'Wonder(R. J. Palacio)'],
    ['네이버 HTML 태그·^ 구분', function () { return makeRecordLabel({ titleRaw: '<b>아몬드</b>', authorRaw: '손원평^' }); }, '아몬드(손원평)'],
    ['국중도 책임표시 " / " 제거', function () { return makeRecordLabel({ titleRaw: '아몬드 / 손원평 지음', authorRaw: '손원평 지음' }); }, '아몬드(손원평)'],
    ['부제 포함 토글(Q1)', function () { return makeRecordLabel({ titleRaw: '미츠 : 블룸즈버리의 마모셋', authorRaw: '시그리드 누네즈' }, { keepSubtitle: true }); }, '미츠: 블룸즈버리의 마모셋(시그리드 누네즈)'],
    ['도서명 괄호 → 경고', function () { return makeRecordLabelInfo({ titleRaw: '나는 (아직) 괜찮아', authorRaw: '김작가' }).warnings.indexOf('paren') >= 0; }, true],
    ['여러 권 쉼표+공백 연결', function () { return joinRecordLabels([{ title: '아몬드', author: '손원평' }, { title: '페인트', author: '이희영' }]); }, '아몬드(손원평), 페인트(이희영)'],
    ['ISBN-10 → 13 변환', function () { return toIsbn13('0-306-40615-2'); }, '9780306406157'],
    ['ISBN-13 체크섬 오류 거부', function () { return isValidIsbn13('9788936434121') === false && isValidIsbn13('9780306406157'); }, true],
    ['SHA-256("abc")', function () { return sha256Hex('abc'); }, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['KDC 장르: 813.7 → 소설, 410 → 수학', function () { return genreFromKdc('813.7') + '/' + genreFromKdc('410'); }, '소설/수학'],
    ['추천도서 정렬: 청소년 먼저 + 출처 URL 매칭', function () {
      var r = normalizeRecommend({ months: [{ month: '2026-12', sources: [{ name: '국립어린이청소년도서관 사서추천도서', url: 'https://a' }, { name: '국립중앙도서관 사서추천도서', url: 'https://b' }], books: [{ level: '도전', title: 'B', author: 'y', source: '국립중앙도서관 2026년 12월' }, { level: '청소년', title: 'A', author: 'x', source: '국립어린이청소년도서관 2026년 12월' }] }], tips: [{ title: 't', body: 'b' }] });
      return r.books.map(function (b) { return b.title + ':' + b.sourceUrl; }).join(',') + '|' + r.tips[0].sourceName;
    }, 'A:https://a,B:https://b|신창독서노트 편집'],
    ['학기 판정: 5월=1학기, 10월=2학기, 2027-02=2026학년도 2학기', function () {
      var f = function (d) { var x = semesterOf(d); return x.schoolYear + '-' + x.semester; };
      return [f('2026-05-02'), f('2026-10-11'), f('2027-02-14')].join(','); }, '2026-1,2026-2,2026-2'],
    ['NEIS 문자 정리: 탭·줄바꿈·이모지 제거', function () { return neisSanitize('아몬드\t(손원평)\n 📚✨  '); }, '아몬드 (손원평)'],
    ['NEIS 반별 정리: 포함 기준·이전 학기 중복·영역 분리', function () {
      var base = { studentKey: '1-3-1', grade: 1, 'class': 3, number: 1, name: '가', verifyStatus: 'verified', studentConfirmed: true, shelf: 'done' };
      var mk = function (o) { var r = {}; for (var k in base) r[k] = base[k]; for (var j in o) r[j] = o[j]; return r; };
      var recs = [
        mk({ isbn: '9780306406157', recordLabel: '아몬드(손원평)', endDate: '2026-05-01' }),
        mk({ isbn: '9780306406157', recordLabel: '아몬드(손원평)', endDate: '2026-10-01' }),
        mk({ isbn: '9788936434120', recordLabel: '페인트(이희영)', endDate: '2026-10-02' }),
        mk({ isbn: '9791190090018', recordLabel: '수학책(가)', endDate: '2026-10-03', area: '수학' }),
        mk({ isbn: '', recordLabel: '무ISBN(나)', endDate: '2026-10-04' }),
        mk({ isbn: '9791190090018', recordLabel: '수학책(가)', endDate: '2026-10-05', area: '수학', verifyStatus: 'unverified' })
      ];
      var r = buildNeisClass(recs, { schoolYear: 2026, semester: 2, grade: 1, 'class': 3 });
      return r.rows.map(function (x) { return x.area + ':' + x.text; }).join(' | ') + ' / ' + r.excluded.map(function (x) { return x.reason; }).join(',');
    }, '공통:페인트(이희영) | 수학:수학책(가) / dupPrev,noIsbn,unverified'],
    ['글똥 주제: 내장 30개 이상·날짜 결정적', function () { return GEULDONG_PROMPTS.length >= 30 && pickPrompt('2026-12-03') === pickPrompt('2026-12-03') && pickPrompt('2026-12-03') !== pickPrompt('2026-12-04'); }, true],
    ['글똥 주제: 시트 날짜 > 요일 우선', function () { return pickPrompt('2026-12-03', [{ weekday: '목', prompt: '요일주제' }, { date: '2026-12-03', prompt: '날짜주제' }]) + '/' + pickPrompt('2026-12-10', [{ weekday: '목요일', prompt: '요일주제' }]); }, '날짜주제/요일주제'],
    ['글똥 길이 30~150자', function () { return [validateGeuldong('짧다').ok, validateGeuldong(new Array(31).join('가')).ok, validateGeuldong(new Array(152).join('가')).ok].join(','); }, 'false,true,false'],
    ['표시 이름: 닉네임 또는 학년-반 초성', function () { return displayNameOf({ grade: 1, 'class': 3, name: '김민지' }) + '/' + displayNameOf({ nickname: '책벌레', name: '김민지' }); }, '1-3 ㄱㅁ/책벌레'],
    ['명렬표 이름 마스킹 2·3·4자', function () { return [maskName('김민'), maskName('김민희'), maskName('남궁민수'), maskName('제갈 공명이')].join(','); }, '김○,김○희,남○○수,제○○○이'],
    ['[회귀 2-1] 같은 학적 번호의 다른 학생(작년)은 중복 아님', function () {
      var b = { grade: 1, 'class': 3, number: 15, studentKey: '1-3-15', verifyStatus: 'verified', studentConfirmed: true, shelf: 'done', isbn: '9788936434120', recordLabel: '아몬드(손원평)' };
      var a1 = JSON.parse(JSON.stringify(b)); a1.studentId = 'old'; a1.endDate = '2026-05-01';
      var a2 = JSON.parse(JSON.stringify(b)); a2.studentId = 'new'; a2.endDate = '2027-05-01';
      return buildNeisClass([a1, a2], { schoolYear: 2027, semester: 1, grade: 1, 'class': 3 }).rows.length; }, 1],
    ['[회귀 2-1] 진급한 같은 studentId 의 같은 책은 이전 학기 중복', function () {
      var a1 = { studentId: 'S', studentKey: '1-3-15', grade: 1, 'class': 3, number: 15, verifyStatus: 'verified', studentConfirmed: true, shelf: 'done', isbn: '9788936434120', recordLabel: '아몬드(손원평)', endDate: '2026-05-01' };
      var a2 = { studentId: 'S', studentKey: '2-1-7', grade: 2, 'class': 1, number: 7, verifyStatus: 'verified', studentConfirmed: true, shelf: 'done', isbn: '9788936434120', recordLabel: '아몬드(손원평)', endDate: '2027-05-01' };
      var r = buildNeisClass([a1, a2], { schoolYear: 2027, semester: 1, grade: 2, 'class': 1 }); return r.rows.length + ':' + r.excluded[0].reason; }, '0:dupPrev'],
    ['[회귀 2-3] Google 후보(gb_candidate)·needs_check 는 NEIS 제외', function () {
      var r = { isbn: '9788936434120', verifyStatus: 'gb_candidate', studentConfirmed: true, shelf: 'done' }; var r2 = { isbn: '9788936434120', verifyStatus: 'needs_check', studentConfirmed: true };
      return neisReason(r) + ',' + neisReason(r2); }, 'unverified,unverified'],
    ['[회귀] teacher_ok 도 학생확인 필요', function () { return neisReason({ isbn: '9788936434120', verifyStatus: 'teacher_ok', studentConfirmed: false }); }, 'unconfirmed'],
    ['[회귀 2-5] NEIS 는 교사표기·교사영역 우선, verified 는 서버표기', function () {
      var e1 = neisEffective({ recordLabel: '학생값', teacherLabel: '교사값', area: '공통', teacherArea: '국어', verifyStatus: 'teacher_ok' });
      var e2 = neisEffective({ recordLabel: '학생값', serverLabel: '서버값', verifyStatus: 'verified' });
      return e1.label + '/' + e1.area + '/' + e2.label; }, '교사값/국어/서버값'],
    ['[회귀 1-3] 완료일 없는 다 읽음 기록은 제외 패널(완료일 없음)', function () {
      var r = buildNeisClass([{ studentId: 'S', schoolYear: 2026, grade: 1, 'class': 3, number: 1, shelf: 'done', endDate: '', isbn: '9788936434120', verifyStatus: 'verified', studentConfirmed: true, recordLabel: 'x(y)' }], { schoolYear: 2026, semester: 2, grade: 1, 'class': 3 });
      return r.excluded.length ? r.excluded[0].reason : 'none'; }, 'noEndDate'],
    ['[2-11] 역할어 등저·공편, 영문 Last, First', function () { return [cleanAuthor('홍길동 등저'), cleanAuthor('김철수 공편'), cleanAuthor('Gaiman, Neil')].join('|'); }, '홍길동 외|김철수|Neil Gaiman'],
    ['[2-11] 물결 부제(공백 없음) 분리, 숫자 범위는 유지', function () { return cleanTitle('미움받을 용기~자유').title + '|' + cleanTitle('10~20대를 위한 책').title; }, '미움받을 용기|10~20대를 위한 책'],
    ['[2-11] 전각 숫자 ISBN 인식(NFKC)', function () { return toIsbn13('９７８０３０６４０６１５７'); }, '9780306406157'],
    ['[2-11] NEIS 문자 화이트리스트(★ 제거, ① → 1)', function () { return neisSanitize('★아몬드(손원평)① '); }, '아몬드(손원평)1'],
    ['[5-4] NEIS 바이트 계산(한글 3바이트)', function () { return neisLength('아몬드(A)', 'byte') + '/' + neisLength('아몬드(A)', 'char'); }, '12/6'],
    ['[E] 반 이름: 1학년 매반 15번 / 1매 15 / 베스트 표시 1매 ㄱㅁ', function () { return [seatLabel(DEFAULT_CLASSES, 1, 1, 15), seatShort(DEFAULT_CLASSES, 1, 1, 15), displayNameOf({ grade: 1, 'class': 1, name: '김민희' }, DEFAULT_CLASSES)].join('|'); }, '1학년 매반 15번|1매 15|1매 ㄱㅁ'],
    ['[E] 명렬표 반 정규화: 매반·1·1반·난', function () { return [parseClass(null, 1, '매반'), parseClass(null, 1, '1'), parseClass(null, 1, '1반'), parseClass(null, 1, '난'), parseClass(null, 1, '없는반')].join(','); }, '1,1,1,2,0'],
    ['[E] 옛 학급 설정(반 수 숫자)도 변환', function () { var c = normClassConfig({ 1: { classes: 3, maxNo: 30 } }); return c[1].classes.map(function (x) { return x.name; }).join(',') + '/' + c[1].maxNo + '/' + c[2].classes[1].name; }, '1반,2반,3반/30/난반'],
    ['[R6] 제외 항목에 학생 표기·교사 표기 둘 다', function () {
      var r = buildNeisClass([{ studentId: 'S', grade: 1, 'class': 1, number: 1, isbn: '9788936434120', recordLabel: '아몬드 개정판(손원평)', teacherLabel: '아몬드(손원평)', verifyStatus: 'needs_check', studentEdited: true, studentConfirmed: true, shelf: 'done', endDate: '2026-10-01' }], { schoolYear: 2026, semester: 2, grade: 1, 'class': 1 });
      return r.excluded[0].label + '/' + r.excluded[0].studentLabel; }, '아몬드(손원평)/아몬드 개정판(손원평)'],
    ['시트 수식 주입 방지', function () { return [sheetSafe('=HYPERLINK(1)'), sheetSafe('+1'), sheetSafe('-x'), sheetSafe('@a'), sheetSafe('아몬드')].join('|'); }, "'=HYPERLINK(1)|'+1|'-x|'@a|아몬드"]
  ];
  function runTests(log) {
    log = log || (typeof console !== 'undefined' ? console : { log: function () {} });
    var pass = 0, fail = 0, rows = [];
    TESTS.forEach(function (t) {
      var got;
      try { got = t[1](); } catch (e) { got = 'ERROR: ' + e.message; }
      var ok = got === t[2];
      ok ? pass++ : fail++;
      rows.push({ 결과: ok ? 'PASS' : 'FAIL', 테스트: t[0], 기대값: String(t[2]), 실제값: String(got) });
    });
    if (log.table) log.table(rows); else rows.forEach(function (r) { log.log(r.결과 + '  ' + r.테스트 + (r.결과 === 'FAIL' ? '  기대=' + r.기대값 + ' 실제=' + r.실제값 : '')); });
    log.log('SR_runTests: ' + pass + ' 통과 / ' + fail + ' 실패 (총 ' + TESTS.length + ')');
    return { pass: pass, fail: fail, total: TESTS.length, rows: rows };
  }

  return {
    decodeHtml: decodeHtml, normSpace: normSpace, cleanTitle: cleanTitle, parseAuthors: parseAuthors,
    formatAuthorLabel: formatAuthorLabel, cleanAuthor: cleanAuthor, extractTranslator: extractTranslator,
    makeRecordLabel: makeRecordLabel, makeRecordLabelInfo: makeRecordLabelInfo, joinRecordLabels: joinRecordLabels,
    cleanIsbn: cleanIsbn, isValidIsbn13: isValidIsbn13, isValidIsbn10: isValidIsbn10, isbn10to13: isbn10to13,
    toIsbn13: toIsbn13, isBookIsbn13: isBookIsbn13,
    GENRES: GENRES, genreFromKdc: genreFromKdc, genreFromCategory: genreFromCategory, genreFromRecommendCategory: genreFromRecommendCategory,
    normalizeRecommend: normalizeRecommend, normalizeSheetRecommend: normalizeSheetRecommend, TIP_SOURCE: TIP_SOURCE,
    semesterOf: semesterOf, neisSanitize: neisSanitize, neisLength: neisLength, neisEffective: neisEffective, buildNeisClass: buildNeisClass, neisReason: neisReason, NEIS_REASONS: NEIS_REASONS,
    GEULDONG_PROMPTS: GEULDONG_PROMPTS, pickPrompt: pickPrompt, validateGeuldong: validateGeuldong, GD_MIN: GD_MIN, GD_MAX: GD_MAX, initialsOf: initialsOf, displayNameOf: displayNameOf,
    maskName: maskName, sameName: sameName,
    DEFAULT_CLASSES: DEFAULT_CLASSES, normClassConfig: normClassConfig, classInfo: classInfo, className: className, classShort: classShort, seatLabel: seatLabel, seatShort: seatShort, parseClass: parseClass,
    sheetSafe: sheetSafe, sha256Hex: sha256Hex, TESTS: TESTS, runTests: runTests
  };
});
