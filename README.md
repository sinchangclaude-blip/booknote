# 신창독서노트

신창여자중학교 학생 독서기록 앱(PWA)입니다.

- 학생용 앱: https://sinchangclaude-blip.github.io/booknote/
- 교사용 관리: https://sinchangclaude-blip.github.io/booknote/#teacher

## 구성
- `index.html`, `label.js`, `sw.js`, `manifest.json`, `recommend.json`, `icons/` — GitHub Pages로 배포되는 앱
- `apps-script/` — 선생님 구글시트에 붙이는 서버 코드(`Code.gs`, 선택 `Drive.gs`)와 설치 안내(`apps-script/README.md`)

학생 개인정보와 독서 기록은 이 저장소에 저장되지 않으며, 학생 기기와 담당 교사의 구글시트에만 저장됩니다.

## 설정
1. `apps-script/README.md`대로 구글시트와 Apps Script 웹앱을 배포합니다.
2. `index.html` 상단 `CONFIG.APPS_SCRIPT_URL`에 웹앱 URL을 넣고 커밋합니다.
3. 매월 추천도서는 구글시트 '추천도서' 탭에서 바꿉니다(없으면 `recommend.json` 사용).
