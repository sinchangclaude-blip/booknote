/** @OnlyCurrentDoc */
/**
 * 신창독서노트 — Google Apps Script 백엔드 (Code.gs, v1.2)
 * 구글시트에 붙여 넣고 setup() 을 한 번 실행한 뒤 웹앱으로 배포하세요. 자세한 방법은 README.md.
 *
 * 학생 식별: 최초 등록 때 서버가 studentId(UUID)를 발급합니다. 학년·반·번호가 바뀌어도(진급) studentId 는 그대로입니다.
 * 검증 상태는 서버가 정합니다: 제출 때 ISBN 으로 국립중앙도서관(→네이버→알라딘)을 다시 조회해 표기가 같으면 verified,
 *   키가 없거나 다르면 needs_check, 교사가 확인하면 teacher_ok.
 *
 * GET  ?action=status | recommend&month= | lookup&isbn=|&q= | schoolConfig | rosterHint&grade=&class=&no=&deviceId=
 *      | rosterVerify&grade=&class=&no=&name=&deviceId= | prompt&date= | bestGeuldong&grade=&class=
 * POST (Content-Type: text/plain 의 JSON)
 *      register | recover | updateStudent | changePin | submit | myFeedback | myRecords      (학생: PIN 해시)
 *      teacherLogin{password} → token(2시간) | teacherData | teacherUpdate | neisClass | teacherLogout   (교사: token)
 * 표지 사진 드라이브 저장은 선택 파일 Drive.gs 를 추가했을 때만 동작합니다(없으면 드라이브 권한을 요구하지 않음).
 */

var APP_NAME = '신창독서노트';
var PIN_FAIL = { max: 5, windowSec: 600, lockSec: 1800 };     // studentId 당 PIN 10분 5회 실패 → 그 studentId 30분 잠금(교사 해제 가능)
var DEV_FAIL = { max: 10, windowSec: 600, lockSec: 1800 };    // 기기당 10분 10회 실패 → 그 기기 30분 잠금
var SEAT_FAIL = { max: 20, windowSec: 3600, lockSec: 1800 };  // 학적 자리당 명렬표 불일치 시간당 20회(높은 상한) → 30분 잠금(교사 해제 가능)
var TEACHER_DEV_FAIL = { max: 5, windowSec: 900, lockSec: 900 };   // 교사 로그인: 기기당 5회 → 그 기기 15분
var TEACHER_ALL_FAIL = { max: 30, windowSec: 3600, lockSec: 900 }; // 교사 로그인: 전체 시간당 30회 → 15분
var RECOVER_ALL_PER_HOUR = 60;   // '이전 기록 이어가기' 전체 시간당 상한
var RC_HOURS = 24;               // 교사 발급 복구 코드 유효 시간
var TOKEN_SEC = 7200;

var SHEET_DEFS = {
  '기록': ['serverId', '제출시각', '학년도', '학기', '학년', '반', '번호', '이름', 'studentId', 'studentKey', 'bookId', 'ISBN', '도서명', '저자', '생기부표기', '서버표기', '출판사', '검증출처', '검증상태', '학생검증상태', '학생확인', '학생수정', '서재', '영역', '장르', '시작일', '완료일', '쪽수', '별점', '감정태그', '인상깊은구절', '느낀점', '생각질문', '독후활동', '독서로기록', '표지URL', '교사표기', '교사영역', '교사ISBN', '교사확정시각', '교사메모', '피드백시각'],
  '학생': ['studentId', 'pinHash', '최초등록', '최근제출', '학년도', '학년', '반', '번호', '이름', 'studentKey', '학적이력'],
  '명렬표': ['학년도', '학년', '반', '번호', '이름'],
  '추천도서': ['연월', '순서', '대상', '분류', '도서명', '부제', '저자', '옮긴이', '출판사', 'ISBN', '표지URL', '추천문구', '출처기관', '출처URL', '표시여부', '서지확인중'],
  '독서비법': ['연월', '순서', '제목', '본문', '출처기관', '출처URL', '표시여부'],
  '설정': ['key', 'value', '설명'],
  '로그': ['시각', '동작', '대상', '결과'],
  'NEIS정리': ['학년도', '학기', '학년', '반', '번호', '이름', '영역', '독서활동상황', '글자수', '초과', '생성시각'],
  '글똥': ['serverId', '제출시각', '학년도', '학년', '반', '번호', '이름', 'studentId', 'studentKey', '날짜', '도서명(저자)', 'ISBN', '주제', '내용', '베스트', '표시이름', 'localId'],
  '글똥주제': ['날짜', '요일', '주제', '표시여부']
};

// 시트 '기록' 열 ↔ 앱 필드
var REC_KEYS = {
  serverId: 'serverId', '제출시각': 'submittedAt', '학년도': 'schoolYear', '학기': 'semester', '학년': 'grade', '반': 'class', '번호': 'number',
  '이름': 'name', studentId: 'studentId', studentKey: 'studentKey', bookId: 'bookId', ISBN: 'isbn', '도서명': 'title', '저자': 'author', '생기부표기': 'recordLabel',
  '서버표기': 'serverLabel', '출판사': 'publisher', '검증출처': 'verifySource', '검증상태': 'verifyStatus', '학생검증상태': 'clientStatus', '학생확인': 'studentConfirmed',
  '학생수정': 'studentEdited', '서재': 'shelf', '영역': 'area', '장르': 'genre', '시작일': 'startDate', '완료일': 'endDate', '쪽수': 'totalPages', '별점': 'rating',
  '감정태그': 'emotions', '인상깊은구절': 'quotes', '느낀점': 'reflection', '생각질문': 'questions', '독후활동': 'activities', '독서로기록': 'read365', '표지URL': 'coverUrl',
  '교사표기': 'teacherLabel', '교사영역': 'teacherArea', '교사ISBN': 'teacherIsbn', '교사확정시각': 'teacherAt', '교사메모': 'memo', '피드백시각': 'feedbackAt'
};
// 학생이 다시 제출해도 바뀌지 않는 열(교사 값·고정 학적·서버 판정)
var KEEP_ON_RESUBMIT = ['교사표기', '교사영역', '교사ISBN', '교사확정시각', '교사메모', '피드백시각', '학년도', '학년', '반', '번호', '이름', '표지URL'];

var SETTING_DEFAULTS = [
  ['교사비밀번호', '미설정', '직접 입력하지 마세요. Apps Script 편집기에서 runSetTeacherPassword() 를 실행하면 "설정됨"으로 바뀝니다. 비밀번호 해시는 스크립트 속성에만 저장됩니다.'],
  ['학교명', '신창여자중학교', ''],
  ['제출허용', 'Y', 'N 으로 바꾸면 학생 제출 마감'],
  ['표지업로드허용', 'N', 'Y 로 바꾸고 Drive.gs 를 추가하면 학생이 고른 표지 사진을 드라이브에 저장'],
  ['드라이브폴더ID', '', '표지 사진 저장 폴더 ID(비우면 "신창독서노트_표지" 폴더 자동 생성)'],
  ['classesJson', '', '학년별 반 구성(JSON). 교사 화면 > 학교 설정 탭에서 바꾸세요. 비어 있으면 학년마다 매반(1)·난반(2), 최대 25번'],
  ['학기시작월', '3,9', '1학기·2학기 시작 월 (예: 3,9). 1~2월은 직전 학년도 2학기'],
  ['AUTHOR2_STYLE', 'comma', '공저 2인 표기: comma = 저자1, 저자2 / oe = 저자1 외'],
  ['부제포함', 'N', 'Y 면 서버 검증 표기에 부제 포함(학생 앱 기본값도 따라감)'],
  ['NEIS최대글자수', '500', '2026 기재요령의 영역별 입력 가능 최대 글자수 표에서 확인 후 조정'],
  ['NEIS글자수기준', 'char', 'char = 글자 수, byte = 바이트(한글 3바이트) — 기재요령 확인 후 선택'],
  ['명렬표안내', '', "'명렬표' 탭에 학년도·학년·반·번호·이름을 붙여 넣으세요(나이스 명렬표 엑셀에서 복사). 새 학년도에는 새 행만 추가하면 됩니다."],
  ['안내', '', '교사 비밀번호 설정: 확장 프로그램 → Apps Script → runSetTeacherPassword 함수의 따옴표 안 비밀번호를 바꾸고 ▶실행.']
];

/* ================= 설치 ================= */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEET_DEFS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var head = SHEET_DEFS[name];
    var cur = sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0] : [];
    if (!cur.length || String(cur[0]) === '') {
      sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#1F2A44').setFontColor('#FBF7F0');
      sh.setFrozenRows(1);
    } else {
      head.forEach(function (h) { if (cur.indexOf(h) < 0) { sh.getRange(1, sh.getLastColumn() + 1).setValue(h).setFontWeight('bold'); } });
    }
  });
  // ISBN·날짜 열은 열 전체를 텍스트 서식으로(13자리 숫자·날짜 자동 변환 방지)
  [['기록', ['ISBN', '교사ISBN', '시작일', '완료일']], ['글똥', ['ISBN', '날짜']]].forEach(function (x) {
    var sh = ss.getSheetByName(x[0]), head = headers_(sh);
    x[1].forEach(function (h) { var i = head.indexOf(h); if (i >= 0) sh.getRange(1, i + 1, sh.getMaxRows(), 1).setNumberFormat('@'); });
  });
  var st = ss.getSheetByName('설정');
  var keys = st.getDataRange().getValues().map(function (r) { return r[0]; });
  SETTING_DEFAULTS.forEach(function (d) { if (keys.indexOf(d[0]) < 0) st.appendRow(d); });
  st.setColumnWidth(3, 520);
  var s1 = ss.getSheetByName('Sheet1') || ss.getSheetByName('시트1');
  if (s1 && s1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s1);
  log_('setup', '', 'ok');
  return '설치 완료: 이제 runSetTeacherPassword() 의 비밀번호를 바꿔 실행하세요.';
}

/** 교사 비밀번호 설정 — 따옴표 안을 바꾸고 이 함수를 선택해 ▶실행. 실행 후 다시 기본 문구로 되돌려 저장하세요. */
function runSetTeacherPassword() {
  setTeacherPassword('여기에-새-비밀번호');
}
function setTeacherPassword(pw) {
  pw = String(pw || '');
  if (pw.length < 8 || pw === '여기에-새-비밀번호') throw new Error('비밀번호를 8자 이상, 기본 문구가 아닌 값으로 바꾼 뒤 실행하세요.');
  var salt = Utilities.getUuid();
  var P = PropertiesService.getScriptProperties();
  P.setProperty('TEACHER_SALT', salt);
  P.setProperty('TEACHER_HASH', slowHash_(salt, pw));
  setSetting_('교사비밀번호', '설정됨 (' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm') + ')');
  log_('setTeacherPassword', '', 'ok');
  return '교사 비밀번호 설정 완료';
}
function slowHash_(salt, pw) { var h = pw; for (var i = 0; i < 300; i++) h = sha256Hex_(salt + ':' + h); return h; }

/** 학생 PIN 초기화 — studentId 와 새 PIN 4자리를 넣고 실행(실행 후 지우기) */
function runResetStudentPin() {
  resetStudentPin('', '');
}
function resetStudentPin(studentId, pin) {
  if (!/^\d{4}$/.test(String(pin || ''))) throw new Error('새 PIN 은 숫자 4자리로 넣어 주세요.');
  var T = studentTable_(), i = T.find(String(studentId || ''));
  if (i < 0) throw new Error("'학생' 탭에 그 studentId 가 없어요.");
  T.data[i][T.I.pinHash] = sha256Hex_(sha256Hex_('sr-pin:' + pin) + ':' + studentId); T.save(i);
  clearFail_('sid:' + studentId); cache_().remove('lock_sid:' + studentId);
  log_('resetStudentPin', studentId, 'ok');
  return 'PIN 을 초기화했어요.';
}

/** API 키 입력 도우미 — 값을 넣고 실행한 뒤 다시 지워 저장(또는 프로젝트 설정 → 스크립트 속성) */
function runSetApiKeys() {
  var p = PropertiesService.getScriptProperties();
  var keys = { NLK_CERT_KEY: '', NAVER_CLIENT_ID: '', NAVER_CLIENT_SECRET: '', ALADIN_TTB_KEY: '' };
  Object.keys(keys).forEach(function (k) { if (keys[k]) p.setProperty(k, keys[k]); });
  return keyStatus_();
}

/* ================= HTTP ================= */
function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    switch (p.action) {
      case 'recommend': return json_(recommend_(p.month));
      case 'lookup':
        if (!rate_('lookup_all', 120, 60)) return json_({ ok: false, error: 'RATE_LIMIT' });
        return json_(lookup_(p.isbn, p.q));
      case 'schoolConfig': return json_(schoolConfig_());
      case 'rosterHint': return json_(rosterHint_(p));
      case 'rosterVerify': return json_(rosterVerify_(p));
      case 'prompt': return json_({ ok: true, date: p.date, prompt: SRLabel.pickPrompt(p.date || today_(), readPrompts_()) });
      case 'bestGeuldong': return json_(bestGeuldong_(p.grade, p['class']));
      case 'status': case 'ping': default:
        return json_({ ok: true, app: APP_NAME, school: getSetting_('학교명'), schoolYear: currentYear_(), keys: keyStatus_(), submitOpen: getSetting_('제출허용') !== 'N', teacherReady: !!PropertiesService.getScriptProperties().getProperty('TEACHER_HASH'), time: new Date().toISOString() });
    }
  } catch (err) {
    log_('GET ' + p.action, '', 'error: ' + err.message);
    return json_({ ok: false, error: 'SERVER_ERROR', message: String(err.message) });
  }
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { return json_({ ok: false, error: 'BAD_JSON' }); }
  try {
    switch (body.action) {
      case 'register': return json_(withLock_(function () { return register_(body); }));
      case 'recover': return json_(withLock_(function () { return recover_(body); }));
      case 'updateProfile': case 'updateStudent': return json_(withLock_(function () { return updateProfile_(body); }));
      case 'changePin': return json_(withLock_(function () { return changePin_(body); }));
      case 'submit': return json_(submit_(body));
      case 'myFeedback': return json_(myFeedback_(body));
      case 'myRecords': return json_(myRecords_(body));
      case 'teacherLogin': return json_(teacherLogin_(body));
      case 'teacherLogout': CacheService.getScriptCache().remove('tok_' + String(body.token || '')); return json_({ ok: true });
      case 'teacherData': return json_(teacherGuard_(body) || teacherData_(body));
      case 'teacherUpdate': return json_(teacherGuard_(body) || teacherUpdate_(body));
      case 'neisClass': return json_(teacherGuard_(body) || neisClass_(body));
      default: return json_({ ok: false, error: 'UNKNOWN_ACTION' });
    }
  } catch (err) {
    log_('POST ' + body.action, body.studentId || (body.student && body.student.studentId) || '', 'error: ' + err.message);
    return json_({ ok: false, error: 'SERVER_ERROR', message: String(err.message) });
  }
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'BUSY', message: '잠시 후 다시 시도하세요.' };
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ================= 남용 방지(잠금·횟수 제한) ================= */
function cache_() { return CacheService.getScriptCache(); }
/** 일정 시간 안의 호출 횟수 제한(성공·실패 무관) */
function rate_(key, max, sec) {
  var k = 'rt_' + key + '_' + Math.floor(Date.now() / (sec * 1000));
  var n = +(cache_().get(k) || 0) + 1; cache_().put(k, String(n), sec * 2);
  return n <= max;
}
function isLocked_(keys) { for (var i = 0; i < keys.length; i++) if (keys[i] && cache_().get('lock_' + keys[i])) return true; return false; }
/** 실패 1회 기록. 한도 넘으면 잠그고 '로그' 탭에 남김 */
function fail_(key, cfg, action) {
  if (!key) return;
  var k = 'fail_' + key, n = +(cache_().get(k) || 0) + 1;
  cache_().put(k, String(n), cfg.windowSec);
  if (n >= cfg.max) {
    cache_().put('lock_' + key, '1', cfg.lockSec);
    lockRegistry_(function (reg) { reg[key] = { until: Date.now() + cfg.lockSec * 1000, action: action }; });
    log_('LOCK ' + action, key, n + '회 실패 → ' + Math.round(cfg.lockSec / 60) + '분 잠금');
  }
}
function clearFail_(key) { if (key) cache_().remove('fail_' + key); }
/** 잠금 목록(교사 화면 표시·해제용) — 스크립트 속성 LOCKS 에 {key:{until, action}} */
function lockRegistry_(fn) {
  var P = PropertiesService.getScriptProperties(), reg = {};
  try { reg = JSON.parse(P.getProperty('LOCKS') || '{}'); } catch (e) { reg = {}; }
  Object.keys(reg).forEach(function (k) { if (reg[k].until < Date.now()) delete reg[k]; });
  if (fn) { fn(reg); P.setProperty('LOCKS', JSON.stringify(reg)); }
  return reg;
}
function unlock_(key) {
  cache_().remove('lock_' + key); cache_().remove('fail_' + key);
  lockRegistry_(function (reg) { delete reg[key]; });
  log_('unlock', key, 'ok');
}
/** 편집기에서 실행: 모든 잠금 해제(교사 로그인 잠금 포함) */
function runUnlockAll() { Object.keys(lockRegistry_()).concat(['teacher_all']).forEach(unlock_); return '모든 잠금을 해제했어요.'; }
function devKey_(d) { var id = String(d || '').replace(/[^\w-]/g, '').slice(0, 64); return 'dev:' + (id || 'anon'); }
function tgtKey_(y, g, c, n) { return 'tgt:' + y + ':' + (+g) + '-' + (+c) + '-' + (+n); }
var LOCKED = { ok: false, error: 'LOCKED', message: '실패가 여러 번 반복되어 잠시 잠겼어요. 30분 뒤 다시 시도하거나 선생님께 문의하세요.' };

/* ================= 학적·명렬표 ================= */
function semCfg_() { var m = String(getSetting_('학기시작월') || '3,9').split(/[^\d]+/).map(Number); return { sem1Start: m[0] || 3, sem2Start: m[1] || 9 }; }
function currentYear_() { return SRLabel.semesterOf(today_(), semCfg_()).schoolYear; }
function classCfg_() {
  var j = getSetting_('classesJson');
  if (j) { try { return SRLabel.normClassConfig(JSON.parse(j)); } catch (e) { /* 아래 기본값 */ } }
  if (getSetting_('classes_1')) { var legacy = {}; [1, 2, 3].forEach(function (g) { legacy[g] = { classes: +getSetting_('classes_' + g) || 2, maxNo: +getSetting_('maxNo') || 25 }; }); return SRLabel.normClassConfig(legacy); }
  return SRLabel.normClassConfig(SRLabel.DEFAULT_CLASSES);
}
function appSettings_() {
  var sc = semCfg_();
  return { neisMaxChars: +getSetting_('NEIS최대글자수') || 500, neisCountMode: getSetting_('NEIS글자수기준') || 'char', sem1Start: sc.sem1Start, sem2Start: sc.sem2Start,
    author2Style: getSetting_('AUTHOR2_STYLE') || 'comma', keepSubtitle: getSetting_('부제포함') === 'Y', coverUpload: getSetting_('표지업로드허용') === 'Y', submitOpen: getSetting_('제출허용') !== 'N' };
}
function schoolConfig_() { return { ok: true, classes: classCfg_(), settings: appSettings_(), schoolYear: currentYear_() }; }
/** 명렬표 '반' 열은 '매반'·'1'·'1반' 모두 인식(반 번호로 정규화) */
function rosterFor_(year) {
  var cfg = classCfg_();
  return readObjects_('명렬표').filter(function (r) { return +r['학년도'] === +year && r['이름']; })
    .map(function (r) { r['반'] = SRLabel.parseClass(cfg, r['학년'], r['반']); return r; });
}
/** 현재 학년도 명렬표만 조회 */
function rosterRow_(g, c, n) {
  var rows = rosterFor_(currentYear_());
  for (var i = 0; i < rows.length; i++) if (+rows[i]['학년'] === +g && +rows[i]['반'] === +c && +rows[i]['번호'] === +n) return rows[i];
  return null;
}
function rosterHint_(p) {
  if (!rate_('roster_all', 600, 60) || !rate_('rh_' + devKey_(p.deviceId), 20, 60)) return { ok: false, error: 'RATE_LIMIT', message: '잠시 후 다시 시도하세요.' };
  var tgt = tgtKey_(currentYear_(), p.grade, p['class'], p.no);
  if (isLocked_([tgt, devKey_(p.deviceId)])) return LOCKED;
  var r = rosterRow_(p.grade, p['class'], p.no);
  return r ? { ok: true, found: true, masked: SRLabel.maskName(r['이름']) } : { ok: true, found: false, rosterExists: rosterFor_(currentYear_()).length > 0 };
}
function rosterVerify_(p) {
  if (!rate_('roster_all', 600, 60) || !rate_('rh_' + devKey_(p.deviceId), 20, 60)) return { ok: false, error: 'RATE_LIMIT', message: '잠시 후 다시 시도하세요.' };
  var tgt = tgtKey_(currentYear_(), p.grade, p['class'], p.no), dev = devKey_(p.deviceId);
  if (isLocked_([tgt, dev])) return LOCKED;
  var r = rosterRow_(p.grade, p['class'], p.no);
  if (!r) return { ok: true, found: false, match: rosterFor_(currentYear_()).length === 0 };
  var match = SRLabel.sameName(r['이름'], p.name);
  if (!match) rosterFail_(tgt, dev, 'rosterVerify');
  return { ok: true, found: true, match: match };
}
/** 명렬표 확인: 현재 학년도 명렬표가 있으면 이름이 일치해야 함 */
function rosterCheck_(st, tgt, dev) {
  var rows = rosterFor_(currentYear_());
  if (!rows.length) return null;
  var r = rosterRow_(st.grade, st['class'], st.number);
  if (!r) { rosterFail_(tgt, dev, 'roster'); return { ok: false, error: 'NOT_IN_ROSTER', message: '올해 명렬표에 없는 학년·반·번호예요. 선생님께 문의하세요.' }; }
  if (!SRLabel.sameName(r['이름'], st.name)) { rosterFail_(tgt, dev, 'roster'); return { ok: false, error: 'ROSTER_MISMATCH', message: '명렬표의 이름과 다릅니다. 선생님께 문의하세요.' }; }
  return null;
}
/** 명렬표 이름 불일치: 기기 단위로 잠그고, 자리(학적)는 시간당 20회라는 높은 상한만 둠 — 번호를 잘못 고른 친구 때문에 자리 주인이 막히지 않게 */
function rosterFail_(tgt, dev, action) { fail_(dev, DEV_FAIL, action); fail_(tgt, SEAT_FAIL, action); }
function rosterExists_() { return rosterFor_(currentYear_()).length > 0; }

/* ================= 학생 계정(studentId) ================= */
function validStudent_(st) {
  return st && +st.grade >= 1 && +st.grade <= 3 && +st['class'] >= 1 && +st['class'] <= 30 && +st.number >= 1 && +st.number <= 60 && String(st.name || '').trim() && /^[0-9a-f]{64}$/.test(String(st.pinHash || ''));
}
function studentTable_() {
  var sh = sheet_('학생'), head = headers_(sh);
  var data = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues() : [];
  var I = {}; head.forEach(function (h, i) { I[h] = i; });
  return { sh: sh, head: head, data: data, I: I,
    save: function (i) { sh.getRange(i + 2, 1, 1, head.length).setValues([data[i]]); },
    find: function (id) { for (var i = 0; i < data.length; i++) if (data[i][I.studentId] === id) return i; return -1; },
    findSeat: function (y, g, c, n, exceptId) { for (var i = 0; i < data.length; i++) if (+data[i][I['학년도']] === +y && +data[i][I['학년']] === +g && +data[i][I['반']] === +c && +data[i][I['번호']] === +n && data[i][I.studentId] !== exceptId) return i; return -1; } };
}
function pinOk_(T, i, pinHash) { return !!T.data[i][T.I.pinHash] && T.data[i][T.I.pinHash] === sha256Hex_(String(pinHash) + ':' + T.data[i][T.I.studentId]); }
function setSeat_(T, i, st) {
  var y = currentYear_(), row = T.data[i];
  var hist = {}; try { hist = JSON.parse(row[T.I['학적이력']] || '{}'); } catch (e) { hist = {}; }
  hist[y] = (+st.grade) + '-' + (+st['class']) + '-' + (+st.number);
  row[T.I['학년도']] = y; row[T.I['학년']] = +st.grade; row[T.I['반']] = +st['class']; row[T.I['번호']] = +st.number;
  row[T.I['이름']] = SRLabel.sheetSafe(clip_(st.name, 20)); row[T.I.studentKey] = hist[y]; row[T.I['학적이력']] = JSON.stringify(hist);
}
/** studentId + PIN 확인(실패 잠금 포함). 성공 시 {T, i} */
function auth_(studentId, pinHash, deviceId) {
  var sid = 'sid:' + String(studentId || ''), dev = devKey_(deviceId);
  if (isLocked_([sid, dev])) return { err: LOCKED };
  var T = studentTable_(), i = T.find(String(studentId || ''));
  if (i < 0 || !pinOk_(T, i, pinHash)) { fail_(sid, PIN_FAIL, 'pin'); fail_(dev, DEV_FAIL, 'pin'); log_('pin 실패', sid, ''); return { err: { ok: false, error: 'PIN_MISMATCH', message: 'PIN 이 맞지 않아요. 잊었다면 선생님께 초기화를 요청하세요.' } }; }
  clearFail_(sid);
  return { T: T, i: i };
}
function register_(b) {
  var st = b.student || b;
  if (!validStudent_(st)) return { ok: false, error: 'BAD_STUDENT' };
  var y = currentYear_(), tgt = tgtKey_(y, st.grade, st['class'], st.number), dev = devKey_(st.deviceId || b.deviceId);
  if (isLocked_([tgt, dev])) return LOCKED;
  var rc = rosterCheck_(st, tgt, dev); if (rc) return rc;
  var T = studentTable_();
  if (T.findSeat(y, st.grade, st['class'], st.number, '') >= 0) return { ok: false, error: 'TAKEN', message: '이미 등록된 학년·반·번호예요. 전에 쓰던 학생이면 "이전 기록 이어가기"를 선택하세요.' };
  // 명렬표 이름과 같은 이름의 이전 학년도 계정이 있으면 새로 만들기 전에 '이어가기'를 안내(학생이 '다른 사람이에요'를 고르면 forceNew)
  if (!b.forceNew && rosterExists_()) {
    var prev = T.data.some(function (row) { return +row[T.I['학년도']] < y && SRLabel.sameName(row[T.I['이름']], st.name); });
    if (prev) return { ok: false, error: 'MAYBE_RETURNING', message: '이전 학년도에 같은 이름의 기록이 있어요. 전에 이 앱을 썼다면 "이전 기록 이어가기"로 진행하세요.' };
  }
  var id = Utilities.getUuid(), now = new Date();
  var row = T.head.map(function () { return ''; });
  row[T.I.studentId] = id; row[T.I.pinHash] = sha256Hex_(String(st.pinHash) + ':' + id); row[T.I['최초등록']] = now;
  T.data.push(row); setSeat_(T, T.data.length - 1, st);
  T.sh.appendRow(T.data[T.data.length - 1]);
  log_('register', id, 'ok');
  return { ok: true, studentId: id, schoolYear: y };
}
/**
 * 새 기기·재설치 '이전 기록 이어가기'
 * - 올해 명렬표가 없으면: 교사가 발급한 복구 코드(6자리·1회용·24시간)만 허용, 새 PIN 설정
 * - 올해 명렬표가 있으면: 명렬표 이름 일치 + PIN. PIN 실패는 후보 studentId 기준으로 누적(10분 5회 → 30분 잠금)
 * - 전체 이어가기 시도는 시간당 RECOVER_ALL_PER_HOUR 회
 */
function recover_(b) {
  var st = b.student || b;
  if (!validStudent_(st)) return { ok: false, error: 'BAD_STUDENT' };
  if (!rate_('recover_all', RECOVER_ALL_PER_HOUR, 3600)) return { ok: false, error: 'RATE_LIMIT', message: '지금은 이어가기 요청이 많아요. 잠시 후 다시 시도하거나 선생님께 문의하세요.' };
  var y = currentYear_(), tgt = tgtKey_(y, st.grade, st['class'], st.number), dev = devKey_(st.deviceId || b.deviceId);
  if (isLocked_([dev])) return LOCKED;
  var T = studentTable_(), i = -1;
  if (!rosterExists_()) {
    var code = String(b.recoveryCode || '').replace(/\D/g, '');
    if (!code) return { ok: false, error: 'NEED_RECOVERY_CODE', message: '올해 명렬표가 아직 없어요. 담임 선생님께 복구 코드(6자리)를 받아 입력하세요.' };
    var P = PropertiesService.getScriptProperties(), key = 'RC_' + sha256Hex_('rc:' + code), raw = P.getProperty(key), rc = null;
    try { rc = JSON.parse(raw || 'null'); } catch (e) { rc = null; }
    if (!rc || rc.exp < Date.now()) { fail_(dev, DEV_FAIL, 'recoverCode'); if (rc) P.deleteProperty(key); return { ok: false, error: 'BAD_CODE', message: '복구 코드가 맞지 않거나 만료되었어요. 선생님께 다시 받아 주세요.' }; }
    i = T.find(rc.studentId);
    if (i < 0 || !SRLabel.sameName(T.data[i][T.I['이름']], st.name)) { fail_(dev, DEV_FAIL, 'recoverCode'); return { ok: false, error: 'BAD_CODE', message: '복구 코드와 이름이 맞지 않아요.' }; }
    if (T.findSeat(y, st.grade, st['class'], st.number, rc.studentId) >= 0) return { ok: false, error: 'TAKEN', message: '그 학년·반·번호는 다른 학생이 쓰고 있어요. 선생님께 문의하세요.' };
    P.deleteProperty(key); // 1회용
    T.data[i][T.I.pinHash] = sha256Hex_(String(st.pinHash) + ':' + rc.studentId); // 새 PIN
  } else {
    var rcErr = rosterCheck_(st, tgt, dev); if (rcErr) return rcErr;
    var cands = [];
    var seat = T.findSeat(y, st.grade, st['class'], st.number, '');
    if (seat >= 0) cands = [seat];
    else T.data.forEach(function (row, k) { if (SRLabel.sameName(row[T.I['이름']], st.name) && +row[T.I['학년도']] < y) cands.push(k); });
    if (!cands.length) { fail_(dev, DEV_FAIL, 'recover'); return { ok: false, error: 'NOT_FOUND', message: '이어갈 기록을 찾지 못했어요. 처음 쓰는 학생이면 "처음 시작해요"를 고르세요.' }; }
    var open = cands.filter(function (k) { return !isLocked_(['rsid:' + T.data[k][T.I.studentId]]); });
    if (!open.length) return { ok: false, error: 'LOCKED', message: '이 학생의 이어가기가 PIN 실패로 잠겼어요. 30분 뒤 다시 시도하거나 선생님께 해제를 요청하세요.' };
    open.forEach(function (k) { if (i < 0 && pinOk_(T, k, st.pinHash)) i = k; });
    if (i < 0) { open.forEach(function (k) { fail_('rsid:' + T.data[k][T.I.studentId], PIN_FAIL, 'recover'); }); fail_(dev, DEV_FAIL, 'recover'); return { ok: false, error: 'PIN_MISMATCH', message: 'PIN 이 맞지 않아요. 잊었다면 선생님께 초기화를 요청하세요.' }; }
    clearFail_('rsid:' + T.data[i][T.I.studentId]);
  }
  if (+T.data[i][T.I['학년도']] !== y || +T.data[i][T.I['학년']] !== +st.grade || +T.data[i][T.I['반']] !== +st['class'] || +T.data[i][T.I['번호']] !== +st.number) {
    if (T.findSeat(y, st.grade, st['class'], st.number, T.data[i][T.I.studentId]) >= 0) return { ok: false, error: 'TAKEN', message: '그 학년·반·번호는 다른 학생이 쓰고 있어요. 선생님께 문의하세요.' };
    setSeat_(T, i, st);
  }
  T.save(i);
  log_('recover', T.data[i][T.I.studentId], 'ok');
  return { ok: true, studentId: T.data[i][T.I.studentId], schoolYear: y };
}
/**
 * 학적 갱신(명시적 행위로만): 새 학년도 진급 또는 같은 학년도 안 오타 수정.
 * - PIN 필수. 올해 명렬표가 있으면 이름 일치 필수, 없으면 PIN 만.
 * - 같은 학년도 안에서는 학년을 바꿀 수 없음(1~2월 진급 방지 → NOT_YET). 같은 학년도 기록·글똥 행의 학적도 함께 고침.
 */
function updateProfile_(b) {
  var st = b.student || b;
  if (!validStudent_(st)) return { ok: false, error: 'BAD_STUDENT' };
  var a = auth_(st.studentId, st.pinHash, st.deviceId); if (a.err) return a.err;
  var T = a.T, i = a.i, y = currentYear_();
  if (+T.data[i][T.I['학년도']] === y && +T.data[i][T.I['학년']] !== +st.grade) return { ok: false, error: 'NOT_YET', message: '학년은 새 학년도(' + semCfg_().sem1Start + '월)부터 바꿀 수 있어요.' };
  var tgt = tgtKey_(y, st.grade, st['class'], st.number), dev = devKey_(st.deviceId);
  if (isLocked_([dev])) return LOCKED;
  var rc = rosterCheck_(st, tgt, dev); if (rc) return rc;
  if (T.findSeat(y, st.grade, st['class'], st.number, st.studentId) >= 0) return { ok: false, error: 'TAKEN', message: '그 학년·반·번호는 다른 학생이 쓰고 있어요. 선생님께 문의하세요.' };
  var sameYear = +T.data[i][T.I['학년도']] === y;
  setSeat_(T, i, st); T.save(i);
  var fixed = sameYear ? reseatRows_(st.studentId, y, st, T.data[i][T.I['이름']]) : 0;
  log_('updateProfile', st.studentId, (sameYear ? '같은 학년도 수정, 행 ' + fixed : '새 학년도'));
  return { ok: true, studentId: st.studentId, schoolYear: y, reseated: fixed };
}
/** 같은 학년도에 이미 제출한 기록·글똥 행의 학적·이름을 새 값으로(이전 학년도 행은 그대로) */
function reseatRows_(studentId, y, st, name) {
  var n = 0;
  ['기록', '글똥'].forEach(function (tab) {
    var sh = sheet_(tab), head = headers_(sh);
    if (sh.getLastRow() < 2) return;
    var data = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues(), H = {}; head.forEach(function (h, k) { H[h] = k; });
    data.forEach(function (row, k) {
      if (row[H.studentId] !== studentId || +row[H['학년도']] !== +y) return;
      row[H['학년']] = +st.grade; row[H['반']] = +st['class']; row[H['번호']] = +st.number; row[H['이름']] = SRLabel.sheetSafe(clip_(name, 20));
      row[H.studentKey] = (+st.grade) + '-' + (+st['class']) + '-' + (+st.number);
      sh.getRange(k + 2, 1, 1, head.length).setValues([row]); n++;
    });
  });
  return n;
}
function changePin_(b) {
  if (!/^[0-9a-f]{64}$/.test(String(b.newPinHash || ''))) return { ok: false, error: 'BAD_PIN' };
  var a = auth_(b.studentId, b.pinHash, b.deviceId); if (a.err) return a.err;
  a.T.data[a.i][a.T.I.pinHash] = sha256Hex_(String(b.newPinHash) + ':' + b.studentId); a.T.save(a.i);
  log_('changePin', b.studentId, 'ok');
  return { ok: true };
}
/** 교사 화면에서 복구 코드 발급(6자리·1회용·24시간) — 명렬표가 없을 때 학생 이어가기용 */
function issueRecoveryCode_(studentId) {
  var T = studentTable_(); if (T.find(String(studentId || '')) < 0) return { ok: false, error: 'NOT_FOUND' };
  var P = PropertiesService.getScriptProperties();
  var code = String(100000 + Math.floor(Math.random() * 900000));
  P.setProperty('RC_' + sha256Hex_('rc:' + code), JSON.stringify({ studentId: studentId, exp: Date.now() + RC_HOURS * 3600e3 }));
  log_('issueRecoveryCode', studentId, 'ok');
  return { ok: true, code: code, hours: RC_HOURS };
}
/** 그 학년도에 학생이 있던 학적(학적이력) — 없으면 현재 학적 */
function seatFor_(T, i, year) {
  var hist = {}; try { hist = JSON.parse(T.data[i][T.I['학적이력']] || '{}'); } catch (e) { hist = {}; }
  var s = hist[year] || hist[String(year)];
  if (s) { var p = s.split('-'); return { schoolYear: +year, grade: +p[0], 'class': +p[1], number: +p[2] }; }
  return { schoolYear: +T.data[i][T.I['학년도']], grade: +T.data[i][T.I['학년']], 'class': +T.data[i][T.I['반']], number: +T.data[i][T.I['번호']] };
}

/* ================= 추천도서 ================= */
function recommend_(month) {
  month = /^\d{4}-\d{2}$/.test(String(month || '')) ? month : Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM');
  var books = readObjects_('추천도서').filter(function (r) { return ym_(r['연월']) === month && String(r['표시여부'] || 'Y').toUpperCase() !== 'N' && r['도서명']; })
    .map(function (r) {
      return { order: +r['순서'] || 0, level: String(r['대상'] || ''), category: String(r['분류'] || ''), title: String(r['도서명']), subtitle: String(r['부제'] || ''),
        author: String(r['저자'] || ''), translator: String(r['옮긴이'] || ''), publisher: String(r['출판사'] || ''), isbn: String(r['ISBN'] || ''),
        cover: String(r['표지URL'] || ''), note: String(r['추천문구'] || ''), source: String(r['출처기관'] || ''), sourceUrl: String(r['출처URL'] || ''),
        verify: String(r['서지확인중'] || '').toUpperCase() === 'Y' };
    });
  var tips = readObjects_('독서비법').filter(function (r) { return ym_(r['연월']) === month && String(r['표시여부'] || 'Y').toUpperCase() !== 'N' && r['제목']; })
    .sort(function (a, b) { return (+a['순서'] || 0) - (+b['순서'] || 0); })
    .map(function (r) { return { title: String(r['제목']), body: String(r['본문'] || ''), sourceName: String(r['출처기관'] || ''), sourceUrl: String(r['출처URL'] || '') }; });
  return { ok: true, month: month, books: books, tips: tips, prompts: readPrompts_() };
}
function readPrompts_() {
  return readObjects_('글똥주제').map(function (r) {
    return { date: r['날짜'] instanceof Date ? Utilities.formatDate(r['날짜'], 'Asia/Seoul', 'yyyy-MM-dd') : String(r['날짜'] || ''), weekday: String(r['요일'] || ''), prompt: String(r['주제'] || ''), show: String(r['표시여부'] || 'Y') };
  }).filter(function (p) { return p.prompt && p.show.toUpperCase() !== 'N'; });
}
function today_() { return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd'); }

function ym_(v) { return v instanceof Date ? Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM') : String(v || '').trim().slice(0, 7); }


/* ================= 글똥 ================= */
function bestGeuldong_(grade, cls) {
  grade = +grade; cls = +cls;
  if (!grade || !cls) return { ok: false, error: 'BAD_CLASS' };
  var since = new Date(Date.now() - 7 * 86400000);
  var sinceStr = Utilities.formatDate(since, 'Asia/Seoul', 'yyyy-MM-dd');
  var items = readObjects_('글똥').filter(function (r) {
    var d = r['날짜'] instanceof Date ? Utilities.formatDate(r['날짜'], 'Asia/Seoul', 'yyyy-MM-dd') : String(r['날짜']);
    r._d = d;
    return String(r['베스트']).toUpperCase() === 'Y' && +r['학년'] === grade && +r['반'] === cls && d >= sinceStr;
  }).sort(function (a, b) { return a._d < b._d ? 1 : -1; }).slice(0, 20).map(function (r) {
    return { date: r._d, recordLabel: String(r['도서명(저자)'] || ''), prompt: String(r['주제'] || ''), text: String(r['내용'] || ''), displayName: String(r['표시이름'] || '') };
  });
  return { ok: true, items: items };
}


/* ================= 서지 조회 프록시 ================= */
function keyStatus_() {
  var p = PropertiesService.getScriptProperties();
  return { nlk: !!p.getProperty('NLK_CERT_KEY'), naver: !!(p.getProperty('NAVER_CLIENT_ID') && p.getProperty('NAVER_CLIENT_SECRET')), aladin: !!p.getProperty('ALADIN_TTB_KEY') };
}

function lookup_(isbn, q) {
  var P = PropertiesService.getScriptProperties();
  isbn = String(isbn || '').replace(/[^0-9Xx]/g, '');
  q = String(q || '').trim().slice(0, 100);
  if (!isbn && !q) return { ok: false, error: 'NO_QUERY' };
  var cache = CacheService.getScriptCache(), ck = 'lk_' + (isbn || Utilities.base64EncodeWebSafe(q)).slice(0, 200);
  var hit = cache.get(ck);
  if (hit) return JSON.parse(hit);
  var tried = [], items = [], source = '';
  var steps = [
    ['nlk', function () { return P.getProperty('NLK_CERT_KEY') && isbn ? nlk_(P.getProperty('NLK_CERT_KEY'), isbn) : null; }],
    ['naver', function () { return P.getProperty('NAVER_CLIENT_ID') ? naver_(P.getProperty('NAVER_CLIENT_ID'), P.getProperty('NAVER_CLIENT_SECRET'), isbn, q) : null; }],
    ['aladin', function () { return P.getProperty('ALADIN_TTB_KEY') ? aladin_(P.getProperty('ALADIN_TTB_KEY'), isbn, q) : null; }]
  ];
  for (var i = 0; i < steps.length && !items.length; i++) {
    try {
      var r = steps[i][1]();
      if (r === null) continue;
      tried.push(steps[i][0]);
      if (r && r.length) { items = r; source = steps[i][0]; }
    } catch (err) { tried.push(steps[i][0] + ':error'); log_('lookup ' + steps[i][0], '', 'error: ' + err.message); }
  }
  var out = { ok: true, source: source, tried: tried, items: items.slice(0, 10), keys: keyStatus_() };
  if (items.length) cache.put(ck, JSON.stringify(out), 21600);
  return out;
}

function fetchJson_(url, headers) {
  var res = UrlFetchApp.fetch(url, { headers: headers || {}, muteHttpExceptions: true, followRedirects: true });
  if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
  var txt = res.getContentText('UTF-8').trim().replace(/;\s*$/, '');
  return JSON.parse(txt);
}
function normItem_(o) {
  return { title: String(o.title || '').replace(/<[^>]+>/g, '').trim(), subtitle: String(o.subtitle || ''), author: String(o.author || '').replace(/<[^>]+>/g, '').trim(),
    translator: String(o.translator || ''), publisher: String(o.publisher || '').trim(), pubYear: String(o.pubYear || '').slice(0, 4),
    isbn13: pickIsbn13_(o.isbn13 || ''), cover: String(o.cover || '').replace(/^http:/, 'https:'), kdc: String(o.kdc || ''), category: String(o.category || ''), source: o.source };
}
function pickIsbn13_(s) { var m = String(s).match(/97[89]\d{10}/); return m ? m[0] : ''; }

// 국립중앙도서관 ISBN 서지정보 (https://www.nl.go.kr/seoji/SearchApi.do)
function nlk_(key, isbn) {
  var url = 'https://www.nl.go.kr/seoji/SearchApi.do?cert_key=' + encodeURIComponent(key) + '&result_style=json&page_no=1&page_size=10&isbn=' + encodeURIComponent(isbn);
  var j = fetchJson_(url);
  return (j.docs || []).map(function (d) {
    var title = String(d.TITLE || ''); if (d.VOL) title += ' ' + d.VOL;
    return normItem_({ title: title, author: d.AUTHOR, publisher: d.PUBLISHER, pubYear: d.PUBLISH_PREDATE || d.REAL_PUBLISH_DATE, isbn13: d.EA_ISBN || isbn,
      cover: d.TITLE_URL, kdc: d.KDC, category: d.SUBJECT, source: 'nlk' });
  }).filter(function (x) { return x.title; });
}
// 네이버 책 검색 (https://openapi.naver.com/v1/search/book.json)
function naver_(id, secret, isbn, q) {
  var url = isbn ? 'https://openapi.naver.com/v1/search/book_adv.json?d_isbn=' + encodeURIComponent(isbn)
                 : 'https://openapi.naver.com/v1/search/book.json?display=10&query=' + encodeURIComponent(q);
  var j = fetchJson_(url, { 'X-Naver-Client-Id': id, 'X-Naver-Client-Secret': secret });
  return (j.items || []).map(function (d) {
    return normItem_({ title: d.title, author: String(d.author || '').split('^').join(', '), publisher: d.publisher, pubYear: d.pubdate, isbn13: d.isbn, cover: d.image, source: 'naver' });
  });
}
// 알라딘 ItemLookUp / ItemSearch (output=js, Version=20131101)
function aladin_(key, isbn, q) {
  var base = 'https://www.aladin.co.kr/ttb/api/';
  var url = isbn
    ? base + 'ItemLookUp.aspx?ttbkey=' + encodeURIComponent(key) + '&itemIdType=' + (isbn.length === 13 ? 'ISBN13' : 'ISBN') + '&ItemId=' + encodeURIComponent(isbn) + '&output=js&Version=20131101&Cover=Big'
    : base + 'ItemSearch.aspx?ttbkey=' + encodeURIComponent(key) + '&Query=' + encodeURIComponent(q) + '&QueryType=Keyword&MaxResults=10&start=1&SearchTarget=Book&output=js&Version=20131101&Cover=Big';
  var j = fetchJson_(url);
  return (j.item || []).map(function (d) {
    return normItem_({ title: d.title, subtitle: (d.subInfo && d.subInfo.subTitle) || '', author: d.author, publisher: d.publisher, pubYear: d.pubDate, isbn13: d.isbn13 || d.isbn, cover: d.cover, category: d.categoryName, source: 'aladin' });
  });
}


/* ================= 학생 제출 ================= */
function submit_(body) {
  var st = body.student || {}, recs = Array.isArray(body.records) ? body.records : [], gds = Array.isArray(body.geuldong) ? body.geuldong : [];
  if (!validStudent_(st)) return { ok: false, error: 'BAD_STUDENT' };
  if (getSetting_('제출허용') === 'N') return { ok: false, error: 'SUBMIT_CLOSED', message: '선생님이 제출을 마감했습니다.' };
  if (recs.length > 200 || gds.length > 300) return { ok: false, error: 'TOO_MANY' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'BUSY', message: '잠시 후 다시 시도하세요.' };
  try {
    var newId = '';
    if (!st.studentId) { // 아직 서버 등록 전(오프라인 첫 설정) → 이 자리에서 등록
      var reg = register_(st); if (!reg.ok) return reg;
      st.studentId = newId = reg.studentId;
    }
    var a = auth_(st.studentId, st.pinHash, st.deviceId); if (a.err) return a.err;
    var T = a.T, si = a.i, y = currentYear_();
    // 학적은 submit 에서 절대 자동으로 바꾸지 않음: 올해 등록 학적과 다르거나 올해 등록이 없으면 학생 앱에서 updateProfile 을 먼저
    if (+T.data[si][T.I['학년도']] !== y || +T.data[si][T.I['학년']] !== +st.grade || +T.data[si][T.I['반']] !== +st['class'] || +T.data[si][T.I['번호']] !== +st.number) {
      return { ok: false, error: 'NEED_PROFILE_UPDATE', schoolYear: y, message: '새 학년도(또는 바뀐) 학년·반·번호를 먼저 확인해 주세요.' };
    }
    T.data[si][T.I['최근제출']] = new Date(); T.save(si);

    var sh = sheet_('기록'), head = headers_(sh);
    var data = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues() : [];
    var H = {}; head.forEach(function (h, i) { H[h] = i; });
    var bySid = {}, byBook = {};
    data.forEach(function (row, i) { bySid[row[H.serverId]] = i; byBook[row[H.studentId] + '|' + row[H.bookId]] = i; });
    var now = new Date(), allowCover = getSetting_('표지업로드허용') === 'Y' && typeof uploadCoverToDrive_ === 'function';
    var style = getSetting_('AUTHOR2_STYLE') || 'comma';
    var results = [], appends = [];
    recs.forEach(function (r) {
      try {
        var idx = r.serverId && bySid[r.serverId] != null && data[bySid[r.serverId]][H.studentId] === st.studentId ? bySid[r.serverId] : byBook[st.studentId + '|' + r.bookId];
        if (idx === -1) idx = null;
        var old = idx != null ? data[idx] : null;
        var sid = old ? old[H.serverId] : Utilities.getUuid();
        var obj = recordToRow_(sid, now, st, r);
        // 학적 고정: 새 행이면 '그 기록의 학년도' 학적, 기존 행이면 처음 저장한 학적 유지
        var ry = (SRLabel.semesterOf(r.endDate, semCfg_()) || {}).schoolYear || y;
        var seat = seatFor_(T, si, ry);
        obj['학년도'] = ry; obj['학년'] = seat.grade; obj['반'] = seat['class']; obj['번호'] = seat.number; obj['이름'] = SRLabel.sheetSafe(clip_(T.data[si][T.I['이름']], 20));
        if (allowCover && r.coverBase64) obj['표지URL'] = uploadCoverToDrive_(st, r, r.coverBase64, ry, seat) || '';
        var v = serverVerify_(old, H, obj, r, style);
        obj['검증상태'] = v.status; obj['서버표기'] = v.serverLabel; obj['학생수정'] = v.studentEdited ? 'Y' : (old ? old[H['학생수정']] : '');
        var sameYear = old && +old[H['학년도']] === +ry; // 완료일을 다른 학년도로 고친 경우엔 학적을 그 학년도 기준으로 다시 정함
        var row = head.map(function (h, c) {
          if (old && KEEP_ON_RESUBMIT.indexOf(h) >= 0 && !(h === '표지URL' && obj['표지URL'])) {
            if (!sameYear && ['학년도', '학년', '반', '번호', '이름'].indexOf(h) >= 0) return obj[h];
            return old[c];
          }
          return obj[h] != null ? obj[h] : '';
        });
        if (old) { sh.getRange(idx + 2, 1, 1, head.length).setValues([row]); data[idx] = row; }
        else { appends.push(row); byBook[st.studentId + '|' + r.bookId] = -1; }
        results.push({ bookId: r.bookId, serverId: sid, ok: true, verifyStatus: v.status, serverLabel: v.serverLabel, teacherLabel: old ? old[H['교사표기']] : '' });
      } catch (err) { results.push({ bookId: r.bookId, ok: false, error: String(err.message) }); }
    });
    if (appends.length) sh.getRange(sh.getLastRow() + 1, 1, appends.length, head.length).setValues(appends);
    var gdResults = gds.length ? upsertGeuldong_(T, si, st, gds, now) : [];
    log_('submit', st.studentId, results.filter(function (x) { return x.ok; }).length + '/' + results.length + ' 글똥 ' + gdResults.length);
    return { ok: true, studentId: st.studentId, newStudentId: newId, results: results, geuldongResults: gdResults };
  } finally { lock.releaseLock(); }
}

/**
 * 서버 검증: 클라이언트 verifyStatus 는 참고용('학생검증상태' 열).
 * - 교사가 확정한 기록: 학생이 표기를 바꾸지 않았으면 teacher_ok 유지, 바꿨으면 needs_check + 학생수정 표시
 * - 그 밖: ISBN 으로 국중도→네이버→알라딘 재조회, 서버가 만든 표기와 같으면 verified, 아니면 needs_check
 */
function serverVerify_(old, H, obj, r, style) {
  var label = String(obj['생기부표기'] || '');
  if (old && old[H['교사확정시각']]) {
    var changed = String(old[H['생기부표기']]) !== label || String(old[H.ISBN]) !== String(obj.ISBN);
    if (!changed && old[H['검증상태']] === 'teacher_ok') return { status: 'teacher_ok', serverLabel: old[H['서버표기']] || '' };
    if (changed) return { status: 'needs_check', serverLabel: old[H['서버표기']] || '', studentEdited: true };
  }
  var isbn = SRLabel.toIsbn13(obj.ISBN);
  if (!isbn || !SRLabel.isBookIsbn13(isbn)) return { status: 'needs_check', serverLabel: '' };
  if (old && old[H['검증상태']] === 'verified' && String(old[H.ISBN]) === isbn && String(old[H['생기부표기']]) === label) return { status: 'verified', serverLabel: old[H['서버표기']] || label };
  var k = keyStatus_();
  if (!k.nlk && !k.naver && !k.aladin) return { status: 'needs_check', serverLabel: '' };
  var res = lookup_(isbn, '');
  var item = (res.items || []).filter(function (x) { return SRLabel.toIsbn13(x.isbn13) === isbn; })[0];
  if (!item) return { status: 'needs_check', serverLabel: '' };
  var sl = SRLabel.makeRecordLabel({ titleRaw: item.title, authorRaw: item.author, subtitle: item.subtitle, translator: item.translator }, { keepSubtitle: r.keepSubtitle != null ? !!r.keepSubtitle : getSetting_('부제포함') === 'Y', author2Style: style });
  return { status: SRLabel.normSpace(sl) === SRLabel.normSpace(label) ? 'verified' : 'needs_check', serverLabel: sl };
}

function recordToRow_(sid, now, st, r) {
  var sem = SRLabel.semesterOf(r.endDate, semCfg_()) || {};
  var join = function (a, f) { return (Array.isArray(a) ? a : []).map(f || String).join(' / '); };
  var o = {
    serverId: sid, '제출시각': now, '학기': sem.semester || '', studentId: st.studentId, studentKey: (+st.grade) + '-' + (+st['class']) + '-' + (+st.number),
    bookId: clip_(r.bookId, 60), ISBN: clip_(SRLabel.toIsbn13(r.isbn13) || r.isbn13, 20), '도서명': clip_(r.title, 200), '저자': clip_(r.author, 120),
    '생기부표기': clip_(r.recordLabel, 300), '출판사': clip_(r.publisher, 80), '검증출처': clip_(r.verifySource, 10), '학생검증상태': clip_(r.verifyStatus, 20),
    '학생확인': r.studentConfirmed ? 'Y' : 'N', '서재': clip_(r.shelf, 10), '영역': clip_(r.area || '공통', 20), '장르': clip_(r.genre, 20), '시작일': clip_(r.startDate, 10),
    '완료일': clip_(r.endDate, 10), '쪽수': +r.totalPages || '', '별점': +r.rating || '', '감정태그': join(r.emotions),
    '인상깊은구절': join(r.quotes, function (q) { return (q.page ? 'p.' + q.page + ' ' : '') + q.text; }), '느낀점': clip_(r.reflection, 2000),
    '생각질문': join(r.questions), '독후활동': clip_(r.activitiesText, 3000), '독서로기록': r.read365 ? 'Y' : ''
  };
  Object.keys(o).forEach(function (k) { o[k] = SRLabel.sheetSafe(o[k]); });
  return o;
}
function clip_(v, n) { return String(v == null ? '' : v).slice(0, n); }

function upsertGeuldong_(T, si, st, list, now) {
  var sh = sheet_('글똥'), head = headers_(sh);
  var data = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues() : [];
  var H = {}; head.forEach(function (h, i) { H[h] = i; });
  var bySid = {}, byLoc = {};
  data.forEach(function (row, i) { bySid[row[H.serverId]] = i; byLoc[row[H.studentId] + '|' + row[H.localId]] = i; });
  var out = [], appends = [];
  list.slice(0, 300).forEach(function (g) {
    try {
      var idx = g.serverId && bySid[g.serverId] != null && data[bySid[g.serverId]][H.studentId] === st.studentId ? bySid[g.serverId] : byLoc[st.studentId + '|' + g.id];
      if (idx === -1) idx = null;
      var sid = idx != null ? data[idx][H.serverId] : Utilities.getUuid();
      var gy = (SRLabel.semesterOf(g.date, semCfg_()) || {}).schoolYear || currentYear_();
      var seat = seatFor_(T, si, gy);
      var o = { serverId: sid, '제출시각': now, '학년도': gy, '학년': seat.grade, '반': seat['class'], '번호': seat.number,
        '이름': clip_(T.data[si][T.I['이름']], 20), studentId: st.studentId, studentKey: seat.grade + '-' + seat['class'] + '-' + seat.number, '날짜': clip_(g.date, 10),
        '도서명(저자)': clip_(g.recordLabel, 300), ISBN: clip_(g.isbn13, 20), '주제': clip_(g.prompt, 100), '내용': clip_(SRLabel.neisSanitize(g.text), 150),
        '베스트': idx != null ? data[idx][H['베스트']] : 'N', '표시이름': clip_(st.displayName, 20), localId: clip_(g.id, 60) };
      if (idx != null) ['학년도', '학년', '반', '번호'].forEach(function (k) { o[k] = data[idx][H[k]]; });
      var row = head.map(function (h) { return o[h] != null ? SRLabel.sheetSafe(o[h]) : ''; });
      if (idx != null) { sh.getRange(idx + 2, 1, 1, head.length).setValues([row]); data[idx] = row; }
      else { appends.push(row); byLoc[st.studentId + '|' + g.id] = -1; }
      out.push({ id: g.id, serverId: sid, ok: true });
    } catch (err) { out.push({ id: g.id, ok: false, error: String(err.message) }); }
  });
  if (appends.length) sh.getRange(sh.getLastRow() + 1, 1, appends.length, head.length).setValues(appends);
  return out;
}

/* ================= 학생: 피드백·내 기록 복구 ================= */
function myFeedback_(b) {
  var a = auth_(b.studentId, b.pinHash, b.deviceId); if (a.err) return a.err;
  var items = readRecords_().filter(function (r) { return r.studentId === b.studentId; }).map(function (r) {
    return { serverId: r.serverId, bookId: r.bookId, recordLabel: r.recordLabel, verifyStatus: r.verifyStatus, serverLabel: r.serverLabel || '', area: r.area,
      teacherLabel: r.teacherLabel || '', teacherArea: r.teacherArea || '', teacherIsbn: r.teacherIsbn || '', memo: String(r.memo || ''), feedbackAt: r.feedbackAt ? new Date(r.feedbackAt).toISOString() : '' };
  });
  return { ok: true, items: items };
}
/** 기기를 잃었을 때: 제출했던 기록·글똥을 다시 내려받기 */
function myRecords_(b) {
  var a = auth_(b.studentId, b.pinHash, b.deviceId); if (a.err) return a.err;
  var recs = readRecords_().filter(function (r) { return r.studentId === b.studentId; }).map(function (r) {
    var o = {}; Object.keys(r).forEach(function (k) { if (k !== 'name' && k !== 'memo') o[k] = r[k]; }); o.memo = r.memo; return o;
  });
  var gds = readGeuldong_().filter(function (g) { return g.studentId === b.studentId; }).map(function (g) { return { serverId: g.serverId, localId: g.localId, date: g.date, recordLabel: g.recordLabel, isbn: g.isbn, prompt: g.prompt, text: g.text }; });
  return { ok: true, records: recs, geuldong: gds };
}

/* ================= 교사 ================= */
function teacherLogin_(b) {
  var P = PropertiesService.getScriptProperties();
  if (!P.getProperty('TEACHER_HASH')) return { ok: false, error: 'NO_TEACHER_PASSWORD', message: 'Apps Script 에서 runSetTeacherPassword() 를 먼저 실행하세요.' };
  var dev = 'tdev:' + devKey_(b.deviceId);
  if (isLocked_([dev])) return { ok: false, error: 'LOCKED', message: '이 기기에서 로그인 실패가 반복되어 15분 동안 잠겼어요.' };
  if (isLocked_(['teacher_all'])) return { ok: false, error: 'LOCKED', message: '로그인 실패가 너무 많아 잠시 잠겼어요. 15분 뒤 다시 시도하거나 편집기에서 runUnlockAll() 을 실행하세요.' };
  if (slowHash_(P.getProperty('TEACHER_SALT'), String(b.password || '')) !== P.getProperty('TEACHER_HASH')) {
    fail_(dev, TEACHER_DEV_FAIL, 'teacherLogin'); fail_('teacher_all', TEACHER_ALL_FAIL, 'teacherLogin(전체)');
    return { ok: false, error: 'AUTH_FAILED', message: '교사 비밀번호가 맞지 않습니다.' };
  }
  clearFail_(dev);
  var token = Utilities.getUuid() + Utilities.getUuid().slice(0, 8);
  cache_().put('tok_' + token, '1', TOKEN_SEC);
  log_('teacherLogin', '', 'ok');
  return { ok: true, token: token, expiresIn: TOKEN_SEC };
}
function teacherGuard_(b) {
  var t = String(b.token || '');
  if (!t || !cache_().get('tok_' + t)) return { ok: false, error: 'AUTH_REQUIRED', message: '다시 로그인하세요(2시간이 지나면 자동 로그아웃).' };
  return null;
}
function readRecords_() {
  return readObjects_('기록').map(function (r) {
    var o = {};
    Object.keys(REC_KEYS).forEach(function (h) { var v = r[h]; o[REC_KEYS[h]] = v instanceof Date ? (/일$/.test(h) ? Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd') : v.toISOString()) : v; });
    o.studentConfirmed = o.studentConfirmed === 'Y' || o.studentConfirmed === true;
    o.studentEdited = o.studentEdited === 'Y';
    o.isbn = String(o.isbn || ''); o.teacherIsbn = String(o.teacherIsbn || '');
    return o;
  });
}
function readGeuldong_() {
  return readObjects_('글똥').map(function (r) {
    return { serverId: r.serverId, studentId: r.studentId, studentKey: r.studentKey, grade: r['학년'], 'class': r['반'], number: r['번호'], name: r['이름'],
      date: r['날짜'] instanceof Date ? Utilities.formatDate(r['날짜'], 'Asia/Seoul', 'yyyy-MM-dd') : String(r['날짜'] || ''), localId: r.localId, isbn: String(r.ISBN || ''),
      recordLabel: r['도서명(저자)'], prompt: r['주제'], text: r['내용'], best: String(r['베스트']).toUpperCase() === 'Y', displayName: r['표시이름'] };
  });
}
function teacherData_(b) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var f = function (x) { return (!b.grade || +x.grade === +b.grade) && (!b['class'] || +x['class'] === +b['class']); };
  var students = readObjects_('학생').map(function (s) { return { studentId: s.studentId, studentKey: s.studentKey, schoolYear: s['학년도'], grade: s['학년'], 'class': s['반'], number: s['번호'], name: s['이름'], hasPin: !!s.pinHash, lastSubmit: s['최근제출'] ? new Date(s['최근제출']).toISOString() : '' }; });
  return { ok: true, sheetUrl: ss.getUrl(), recommendSheetUrl: ss.getUrl() + '#gid=' + sheet_('추천도서').getSheetId(), keys: keyStatus_(), schoolYear: currentYear_(),
    classes: classCfg_(), settings: appSettings_(), submitOpen: getSetting_('제출허용') !== 'N', neisMaxChars: +getSetting_('NEIS최대글자수') || 500, neisCountMode: getSetting_('NEIS글자수기준') || 'char',
    rosterCount: rosterFor_(currentYear_()).length, locks: lockList_(), students: students.filter(f), records: readRecords_().filter(f), geuldong: readGeuldong_().filter(f) };
}
/** 교사 화면 잠금 목록: 학생 이름·학적을 붙여 보여 줌 */
function lockList_() {
  var reg = lockRegistry_(), T = studentTable_();
  return Object.keys(reg).map(function (k) {
    var o = { key: k, until: new Date(reg[k].until).toISOString(), action: reg[k].action, label: k };
    var m = /^(?:rsid|sid):(.+)$/.exec(k);
    if (m) { var i = T.find(m[1]); if (i >= 0) o.label = T.data[i][T.I['이름']] + ' (' + T.data[i][T.I.studentKey] + ') 이어가기·PIN'; }
    else if (/^tgt:/.test(k)) o.label = '자리 ' + k.slice(4) + ' 명렬표 확인';
    else if (/^tdev:|^dev:/.test(k)) o.label = '기기 ' + k.split(':').pop().slice(0, 8) + '…';
    else if (k === 'teacher_all') o.label = '교사 로그인(전체)';
    return o;
  });
}
/** updates: [{serverId, confirm?, label?, area?, isbn?, memo?}] 또는 [{kind:'geuldong', serverId, best:'Y'|'N'}] — 교사 값은 교사 열에만 */
function teacherUpdate_(body) {
  if (body.type === 'schoolConfig') return saveSchoolConfig_(body.config || {});
  if (body.type === 'recoveryCode') return issueRecoveryCode_(body.studentId);
  if (body.type === 'unlock') { unlock_(String(body.key || '')); return { ok: true, locks: lockList_() }; }
  var ups = Array.isArray(body.updates) ? body.updates : [];
  return withLock_(function () {
    var n = 0, now = new Date();
    var gdUps = ups.filter(function (u) { return u.kind === 'geuldong'; });
    ups = ups.filter(function (u) { return u.kind !== 'geuldong'; });
    if (gdUps.length) {
      var gs = sheet_('글똥'), gh = headers_(gs), gd = gs.getLastRow() > 1 ? gs.getRange(2, 1, gs.getLastRow() - 1, gh.length).getValues() : [];
      gdUps.forEach(function (u) { for (var j = 0; j < gd.length; j++) if (gd[j][gh.indexOf('serverId')] === u.serverId) { gs.getRange(j + 2, gh.indexOf('베스트') + 1).setValue(u.best === 'Y' ? 'Y' : 'N'); n++; break; } });
    }
    var sh = sheet_('기록'), head = headers_(sh);
    var data = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues() : [];
    var H = {}; head.forEach(function (h, i) { H[h] = i; });
    ups.forEach(function (u) {
      for (var i = 0; i < data.length; i++) {
        if (data[i][H.serverId] !== u.serverId) continue;
        var row = data[i], touched = false;
        if (u.label != null) { row[H['교사표기']] = SRLabel.sheetSafe(clip_(SRLabel.neisSanitize(u.label), 300)); touched = true; }
        if (u.area != null) { row[H['교사영역']] = clip_(u.area, 20); touched = true; }
        if (u.isbn != null && u.isbn !== '') { var i13 = SRLabel.toIsbn13(u.isbn); if (i13) { row[H['교사ISBN']] = i13; touched = true; } }
        if (u.memo != null) { row[H['교사메모']] = SRLabel.sheetSafe(clip_(u.memo, 1000)); row[H['피드백시각']] = now; }
        if (u.confirm) {
          if (!row[H['교사표기']]) row[H['교사표기']] = row[H['생기부표기']];
          if (!row[H['교사영역']]) row[H['교사영역']] = row[H['영역']];
          row[H['검증상태']] = 'teacher_ok'; row[H['학생수정']] = ''; touched = true;
        }
        if (touched) row[H['교사확정시각']] = now;
        sh.getRange(i + 2, 1, 1, head.length).setValues([row]); n++;
        break;
      }
    });
    log_('teacherUpdate', '', n + '건');
    return { ok: true, updated: n };
  });
}
/** 교사 화면 '학교 설정' 저장 → 시트 '설정' 탭 */
function saveSchoolConfig_(cfg) {
  if (cfg.classes) {
    var norm = SRLabel.normClassConfig(cfg.classes);
    var bad = [1, 2, 3].some(function (g) { var nos = norm[g].classes.map(function (x) { return x.no; }); return !nos.length || nos.length !== new Set(nos).size || norm[g].classes.some(function (x) { return !x.name || x.maxNo < 1 || x.maxNo > 60; }); });
    if (bad) return { ok: false, error: 'BAD_CONFIG', message: '학년마다 반이 1개 이상이고, 반 번호가 겹치지 않으며, 최대 번호는 1~60이어야 해요.' };
    setSetting_('classesJson', JSON.stringify(norm));
  }
  var s = cfg.settings || {};
  if (s.neisMaxChars) setSetting_('NEIS최대글자수', String(Math.max(50, Math.min(4000, +s.neisMaxChars))));
  if (s.neisCountMode) setSetting_('NEIS글자수기준', s.neisCountMode === 'byte' ? 'byte' : 'char');
  if (s.sem1Start && s.sem2Start) setSetting_('학기시작월', (+s.sem1Start) + ',' + (+s.sem2Start));
  if (s.author2Style) setSetting_('AUTHOR2_STYLE', s.author2Style === 'oe' ? 'oe' : 'comma');
  if (s.keepSubtitle != null) setSetting_('부제포함', s.keepSubtitle ? 'Y' : 'N');
  if (s.coverUpload != null) setSetting_('표지업로드허용', s.coverUpload ? 'Y' : 'N');
  if (s.submitOpen != null) setSetting_('제출허용', s.submitOpen ? 'Y' : 'N');
  log_('schoolConfig', '', 'saved');
  return Object.assign({ ok: true }, schoolConfig_());
}
function neisClass_(body) {
  var max = +body.maxChars || +getSetting_('NEIS최대글자수') || 500;
  var mode = body.countMode || getSetting_('NEIS글자수기준') || 'char';
  var res = SRLabel.buildNeisClass(readRecords_(), { schoolYear: +body.schoolYear, semester: +body.semester, grade: +body.grade, 'class': +body['class'], maxChars: max, countMode: mode, semCfg: semCfg_() });
  var cfg = classCfg_(); res.rows.forEach(function (r) { r.className = SRLabel.className(cfg, body.grade, body['class']); });
  if (body.writeSheet) {
    var sh = sheet_('NEIS정리'), head = SHEET_DEFS['NEIS정리'];
    sh.clearContents();
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    var now = new Date();
    var rows = res.rows.map(function (r) { return [body.schoolYear, body.semester, body.grade, r.className + ' (' + body['class'] + '반)', r.number, r.name, r.area, SRLabel.sheetSafe(r.text), r.chars, r.over ? '초과' : '', now]; });
    if (rows.length) sh.getRange(2, 1, rows.length, head.length).setValues(rows);
  }
  return { ok: true, rows: res.rows, excluded: res.excluded, maxChars: res.maxChars, countMode: res.countMode };
}

/* ================= 공통 도우미 ================= */
function sheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) { setup(); sh = ss.getSheetByName(name); }
  return sh;
}
function headers_(sh) { return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String); }
function readObjects_(name) {
  var sh = sheet_(name);
  if (sh.getLastRow() < 2) return [];
  var vals = sh.getDataRange().getValues(), head = vals.shift().map(String);
  return vals.filter(function (r) { return r.join('') !== ''; }).map(function (r) { var o = {}; head.forEach(function (h, i) { o[h] = r[i]; }); return o; });
}
function getSetting_(k) {
  var rows = sheet_('설정').getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) if (rows[i][0] === k) return String(rows[i][1] == null ? '' : rows[i][1]).trim();
  return '';
}
function setSetting_(k, v) {
  var sh = sheet_('설정'), rows = sh.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) if (rows[i][0] === k) { sh.getRange(i + 1, 2).setValue(v); return; }
  sh.appendRow([k, v, '']);
}
function log_(action, key, result) {
  try {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('로그');
    if (!sh) return;
    sh.appendRow([new Date(), action, key || '', String(result).slice(0, 300)]);
    if (sh.getLastRow() > 5000) sh.deleteRows(2, 1000);
  } catch (e) { /* 로그 실패는 무시 */ }
}
function sha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

/* ===== 아래는 앱의 label.js 사본(생기부 표기·NEIS 정리 공통 로직). 앱과 같은 결과를 내도록 그대로 둡니다. ===== */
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
