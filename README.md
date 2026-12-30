# cartridge-q

문제를 내 분류대로 모아 보고, 풀이 기록과 메모를 남기는 개인용 웹앱입니다.
홈 화면에 설치해 오프라인으로 쓰고, 인터넷이 될 때 본인 Google Drive와 동기화합니다.

- 이 저장소에는 프로그램 코드만 있습니다. 문제 이미지와 기록은 들어 있지 않으며, 사용자의 기기와 사용자의 Google Drive(`CartridgeQ` 폴더)에만 저장됩니다.
- 빌드 과정이 없습니다. 이 폴더를 그대로 정적 웹 서버에 올리면 됩니다.
- Google Drive 동기화를 쓰려면 `config.js`의 `googleClientId`에 본인 Google Cloud 프로젝트의 OAuth 클라이언트 ID를 넣습니다.
