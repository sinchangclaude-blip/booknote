/**
 * (선택) 표지 사진 드라이브 저장 — 이 파일을 Apps Script 프로젝트에 '추가'하고 '설정' 탭 표지업로드허용 = Y 로 바꿨을 때만 동작합니다.
 * 이 파일이 없으면 Code.gs 는 DriveApp 을 전혀 쓰지 않으므로 드라이브 권한을 요청하지 않습니다.
 * 이 파일을 추가하면 Google 이 '드라이브의 모든 파일 보기·관리' 권한을 요청합니다(DriveApp 의 권한 범위가 넓기 때문).
 */
function uploadCoverToDrive_(st, r, b64, year, seat) {
  var data = String(b64).replace(/^data:image\/\w+;base64,/, '');
  if (data.length > 400000) return '';
  var root, fid = getSetting_('드라이브폴더ID');
  if (fid) root = DriveApp.getFolderById(fid);
  else {
    var it = DriveApp.getFoldersByName('신창독서노트_표지');
    root = it.hasNext() ? it.next() : DriveApp.createFolder('신창독서노트_표지');
    setSetting_('드라이브폴더ID', root.getId());
  }
  var y = driveSub_(root, String(year));
  var cls = driveSub_(y, seat.grade + '-' + seat['class']);
  var name = st.studentId + '_' + String(r.bookId).replace(/[^\w-]/g, '') + '.jpg';
  var old = cls.getFilesByName(name);
  while (old.hasNext()) old.next().setTrashed(true);
  return cls.createFile(Utilities.newBlob(Utilities.base64Decode(data), 'image/jpeg', name)).getUrl();
}
function driveSub_(parent, name) { var it = parent.getFoldersByName(name); return it.hasNext() ? it.next() : parent.createFolder(name); }
