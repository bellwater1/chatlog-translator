# ESO ChatLog Translator

ESO 플레이 중 영어 채팅과 텍스트를 한국어로 읽기 쉽게 보여주고, 한국어 채팅을 영어로 번역해 게임에 붙여넣을 수 있게 돕는 Windows 데스크톱 번역기입니다.

현재 프로젝트의 실제 결과물은 `ChatLog.log`를 읽는 Electron 기반 번역기이며, 메인 대시보드, 오버레이, 채팅 입력 번역창, 용어사전, API 설정까지 포함되어 있습니다.

## 주요 기능

- `ChatLog.log` 파싱
  - 최근 채팅 로그를 읽어 채널, 화자, 시간, 본문을 분리합니다.
- 선택 채널만 처리
  - `파티`, `귓속말`, `일반`, `존`, `이벤트`, `길드`, `오피서`, `NPC` 채널을 켜고 끌 수 있습니다.
  - `OFF` 채널은 화면 필터가 아니라 파싱/번역/캐시 대상에서 제외됩니다.
- 영어 -> 한국어 읽기 번역
  - 설정된 공급자에 따라 `Azure Translator` 또는 `DeepL`로 번역합니다.
  - 앱 시작 시에는 최신 5건만 번역해 초기 API 호출량을 줄입니다.
- 한국어 -> 영어 채팅 보조
  - 항상 위 채팅 번역창에서 한국어를 입력하면 영어로 번역하고 결과를 클립보드에 복사합니다.
  - 기본 포커스 단축키는 `Ctrl + Enter`입니다.
- 오버레이
  - 최근 번역 채팅을 게임 위 반투명 오버레이로 표시합니다.
  - 폰트 크기, 투명도, 표시 개수, 위치/크기, `ESO 실행 중에만 표시` 옵션을 저장합니다.
- 용어사전
  - `약어`, `고유명사`, `게임 용어`, `패턴`, `표현 보정` 역할로 항목을 관리할 수 있습니다.
  - ESOKR 용어집 기본 항목을 포함합니다.
- 테마 선택
  - 레드 테마
  - 흑백/회색 테마
- 오류 로그 기록
  - 번역 API 실패, 렌더러 오류, 메인 프로세스 예외를 `error.log`에 남깁니다.

## 기술 스택

- 런타임: `Node.js`
- 언어: `TypeScript`
- 데스크톱 앱: `Electron`
- UI: `React`
- 프런트엔드 빌드: `Vite`
- 배포: `electron-builder`

## 프로젝트 구조

- `src/electron`
  - Electron 메인 프로세스, preload, 창 생성, 파일 감시, 번역 API 호출
- `src/renderer`
  - React UI, 대시보드, 설정 모달, 용어사전 모달
- `resources`
  - 기본 용어사전 리소스
- `build`
  - 아이콘과 빌드 자산
- `release/win-unpacked`
  - 최신 포터블 실행 결과물

## 개발 실행

`chatlog-translator` 폴더에서 실행합니다.

```powershell
npm.cmd install
npm.cmd run dev
```

자주 쓰는 명령:

- 개발 실행: `npm.cmd run dev`
- 전체 빌드: `npm.cmd run build`
- 렌더러 빌드: `npm.cmd run build:renderer`
- Electron 빌드: `npm.cmd run build:electron`
- 포터블 릴리즈 생성: `npx.cmd electron-builder --dir`

PowerShell 환경에서는 `npm` 대신 `npm.cmd`를 쓰는 편이 안전합니다.

## 포터블 실행 파일

최신 포터블 실행 파일은 아래 경로에 생성됩니다.

- `release/win-unpacked/ESO ChatLog Translator.exe`

## 설정과 데이터 저장 위치

포터블 버전이라도 현재 구현 기준 저장 위치는 exe 폴더가 아니라 Electron `userData` 경로입니다.

저장되는 주요 파일:

- `overlay-settings.json`
- `dictionary.json`
- `translated-chatlog.txt`
- `error.log`

예시 경로:

```text
C:\Users\<사용자명>\AppData\Roaming\chatlog-translator\
```

## API 연동

설정창의 `API 연동` 섹션에서 번역 공급자를 선택할 수 있습니다.

지원 공급자:

- `Azure Translator`
- `DeepL`

### Azure Translator

필요한 값:

- `Azure API Key`
- `Azure Region`

### DeepL

필요한 값:

- `DeepL API Key`
- `DeepL Endpoint`

기본 Endpoint:

```text
https://api-free.deepl.com
```

공급자별 설정값은 따로 저장되므로, Azure와 DeepL을 번갈아 선택해도 이전 값이 유지됩니다.

## 현재 지원 설정

설정 모달에서 아래 항목을 다룰 수 있습니다.

- ChatLog 파일 경로
- 번역 공급자 선택
- Azure API Key / Region
- DeepL API Key / Endpoint
- API 연결 테스트
- 대시보드 테마
- 오버레이 폰트 크기
- 오버레이 투명도
- 오버레이 표시 개수
- `ESO 실행 중에만 표시`
- 오버레이 위치/크기 조정
- 표시 방식
  - `원문 + 번역`
  - `번역만`
  - `원문만`
- 반복 메시지 처리
- 용어사전 관리

## 용어사전 역할

용어사전 항목은 단순 문자열 치환이 아니라 번역 전후 보정 레이어로 동작합니다.

- `약어`
  - 예: `WTT`, `LFG`, `DPS`
  - 번역 전에 의미를 보정합니다.
- `고유명사`
  - 예: 지역명, 인물명, 세트명
  - 오역을 줄이기 위해 번역 전에 고정합니다.
- `게임 용어`
  - 예: `trial`, `set`, `trait`
  - 번역 후 ESO 문맥에 맞게 보정합니다.
- `패턴`
  - 예: 반복 모집 문구
  - 번역 전 문장 구조를 정리합니다.
- `표현 보정`
  - 번역 후 어색한 문장을 더 읽기 쉬운 표현으로 다듬습니다.

## 번역 동작 방식

기본 흐름:

1. `ChatLog.log` 읽기
2. 채널 설정 기준으로 파싱 대상 결정
3. ESO 링크/마크업 정리
4. 용어사전 전처리 적용
5. 선택한 번역 API 호출
6. 용어사전 후처리 적용
7. 대시보드와 오버레이에 반영

번역이 `OFF`일 때는 번역 API를 호출하지 않습니다.

## 채팅 입력 번역창

채팅 입력 번역창은 읽기 번역과 별도의 쓰기 번역 보조 기능입니다.

- 한국어 한 줄 입력
- 영어 번역
- 결과 자동 클립보드 복사

게임 채팅창 자동 입력은 하지 않고, 사용자가 직접 붙여넣는 방식으로 설계되어 있습니다.

## 현재 한계

- `ChatLog.log` 실제 갱신 타이밍은 게임 내부 버퍼링 영향이 있을 수 있습니다.
- 번역 API 한도와 속도는 공급자와 요금제에 따라 달라집니다.
- ESO 링크 마크업이 포함된 문장은 전처리 상태에 따라 표시가 다소 어색할 수 있습니다.
- 현재 배포는 설치형보다 `win-unpacked` 포터블 실행을 우선 사용하고 있습니다.

## 다음에 확장하기 좋은 항목

- 포터블 모드에서 exe 옆 폴더 저장
- 용어사전 import/export
- 번역 실패 상태를 UI에 더 자세히 표시
- 단축키 사용자 설정
- 오버레이와 채팅 입력창 테마 분리
