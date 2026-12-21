# 배너 템플릿 스튜디오 (Cloudflare 무료 버전)

팀이 함께 쓰는 배너 편집기예요. Cloudflare Pages 무료 플랜에서 돌아가요.

## 폴더 구성

- `public/index.html` — 배너 편집기
- `public/gallery.html` — 소재 갤러리 (Meta 광고 이름에 소재명이 들어 있으면 성과가 카드에 붙어요)
- `public/dashboard.html` — 성과 대시보드 (Meta 소재별 성과, 스튜디오 소재와 연결)
- `functions/api/[[path]].js` — 팀 서버 (라이브러리 · 팀 작업함 · 팀 현황 · 갤러리)
- `functions/_middleware.js` — 사이트 비밀번호 (모든 페이지·API 앞에서 로그인 확인, `/logout` 로그아웃)

## Cloudflare에서 연결할 것

| 종류 | 이름(Variable name) | 용도 |
|---|---|---|
| D1 데이터베이스 | `DB` | 목록, 작업 내용, 팀 현황 기록 |
| KV 네임스페이스 | `FILES` | 이미지 파일 |
| 환경 변수(Secret) | `SITE_PASSWORD` | 사이트 접속 비밀번호 (**필수** · 없으면 사이트가 열리지 않아요) |
| 환경 변수(Secret) | `TEAM_PASSWORD` | 라이브러리·팀 작업함 비밀번호 (선택) |
| 서비스 바인딩(Service binding) | `META` → `meta-creative-dashboard` | 성과 대시보드 데이터 (선택 · 없으면 성과만 안 보여요) |
| 환경 변수(Secret) | `META_KEY` | 성과 대시보드 연결 키 (meta-dashboard 폴더의 `5_스튜디오 연결하기`로 만들어요) |

빌드 설정: Framework preset `None`, Build command 비움, Build output directory `public`.

## 무료 한도 (2026년 11월 기준)

- 요청: 하루 100,000회 (페이지·이미지 같은 정적 파일은 횟수에 안 들어가요)
- D1: 하루 읽기 500만 행, 쓰기 10만 행, DB 하나당 500MB
- KV: 하루 쓰기 1,000회, 저장 공간 1GB

소재를 저장할 때마다 KV에 2번(미리보기·큰 이미지) 써요. 하루 수백 장까지는 넉넉해요.

## 성과 대시보드 연결 방식

Meta 데이터는 지금처럼 `meta-creative-dashboard` Worker가 10분마다 모아요(Pages에는 예약 실행이 없어서). 팀 사이트는 서비스 바인딩으로 그 Worker에서 데이터만 받아와요 (`/api/meta/data`, `/api/meta/refresh`, `/api/meta/img/:광고ID`). 스튜디오 소재와 Meta 광고는 **광고 이름 안에 소재명이 들어 있으면** 연결돼요(띄어쓰기·`_`·`-`는 무시, 소재명 3글자 이상).
