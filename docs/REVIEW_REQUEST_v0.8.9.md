# v0.8.9 검토 요청서 (Claude 검토용)

작성: Gemini · 2026-12-02 · 기준 명세서: `HANDOFF_v0.8.9b_gemini.md`

---

## 1. 커밋 및 작업 목록

### 이미 GitHub `main`에 반영된 커밋 (Actions ✓)
- `d77ad45` — **v0.8.9b (1묶음 A·B)**: 홈 시장 지표 띠(`home-mkt-strip`) 삭제, 안내 탭 720px 단일 칼럼 읽기용 글 재작성
- `b610dcc` — **v0.8.9b (2묶음 C·J)**: 기술적 지표 15종(`t_*`)·초보자 용어(`b_*`) 툴팁 추가, 점수 조건(`c_*`) 실제 계산 일치, 전 화면 용어 통일
- `82a5b98` — **v0.8.9b (3묶음 D·E·F + 앞 묶음 정정)**: 서버 날짜 `fmtDate_`(GMT 제거), `150>200` 화면 예/아니오, Q2 순현금, 한국 연말값 대비, 업종명+코드 툴팁, 신고가 근접 고점 대비 %, 시장별 `getMarketBriefingAI(market)`(`liteFirst`·캐시), `getStockTechnical` `oneLine` 관찰형 통일+고정 문구, `mkBand` 라벨 및 안내 탭 메일 분류 정정
- `a3832be` — **v0.8.9b (4·5묶음 H·I)**: `company_brief` 6칸 탭 신설 및 종목 상세 1줄 회사 소개(`getCompanyBrief`·`saveCompanyBrief_`), 관심 종목 주가 흐름 5그룹 분류·배지(`watchTrendGroup_`·`getWatchTrends`)
- `ff53176` — **v0.8.9c (Claude)**: `computeHoldingAtrMap_` 가격 이력 파일·야후 보충 수정 및 명세서 L 추가

### 이번 최종 일괄 반영 대상 (`ff53176` 위)
- **v0.8.9c (3장 L — 3분해 점검 패널)**: `WebApp.gs`(`getThreeSplitCheck`·`sectorEtfFor_`·`calcYahooPeriodRet_`), `Dashboard.html`(홈·내 자산 표·모바일 카드 배지 클릭 → 상세 상단 3분해 점검 패널·`tip_3split` 툴팁 보강), `webapp.test.js`
- **v0.8.9c (4장 G1~G8 — Gemini 무료 등급 대책)**:
  - **G1**: 빠른 정성 분석(`generateQualAI(..., 'fast')`)·커뮤니티 요약(`getCommunitySummary`)·섹터 요약(`getMarketBriefingAI`) Flash-Lite 우선. 심층 분석(`3.8 → 3.6 → Flash-Lite`, 45초 상한) 유지.
  - **G2**: `PropertiesService`에 `GEMINI_USE_yyyyMMdd_모델` 일일 사용량 기록, `settings` 한도(`GEMINI_LIMIT_FLASH` 기본 18 / `GEMINI_LIMIT_LITE` 기본 450) 초과 시 다음 모델 스킵, HTTP 429 수신 시 당일 소진 표시.
  - **G3**: 커뮤니티 요약 6시간 캐시(`comm_v1_<m>_<c>`) 추가(섹터 요약 시장별 캐시·`qual` 저장 우선 표시 유지).
  - **G4**: `generateQualAI` 근거 목록에 `[1][2]...` 번호 부여 및 인용 지시(무료 등급 검색 건너뛰기 유지).
  - **G5**: `saveQualFromApp(market, code, name, jsonText)` 공개 함수(반드시 `saveQualNote_(..., 'gemini_app')` 호출) + 종목 상세에 프롬프트 복사 버튼·JSON 붙여 넣기 UI 추가.
  - **G6**: 공통 시스템 프롬프트 `GEMINI_SYS_PROMPT_`(1장 금지 원칙·근거 인용·미확인 표기·순수 JSON) `callGeminiJson_` 적용.
  - **G7**: `getAliveGeminiModels_`로 `v1beta/models` 목록 1일 1회 캐시 조회, 목록에 없는 모델 건너뜀(조회 실패 시 1시간 fail-open 캐시).
  - **G8**: `callGeminiJson_` 전송 payload에 보유 수량·평단가·현금·이메일·API 키·시트 주소가 없음을 검증하는 단위 시험 추가.

---

## 2. 하지 못한 것과 이유
- 없음. 명세서 3장 A~L(K는 Claude 완료) 및 4장 G1~G8 전 항목을 구현하고 로컬 단위 시험을 통과시켰습니다.

---

## 3. 확인하지 못한 것
- **실제 Apps Script 웹 앱 실배포 및 Google 시트 연동 동작**: 로컬 Node.js 모의 환경(JS 5종 192개·Python 20개)에서는 모두 통과했으나, 실제 Google Apps Script 환경에서의 `CacheService`·`PropertiesService`·`UrlFetchApp.fetchAll` 실응답, 무료 Gemini API 실제 429/모델 목록 응답, 모바일 화면에서의 3분해 점검 패널·JSON 붙여 넣기 레이아웃은 사용자가 GitHub 반영 → Actions 초록 확인 → Apps Script 새 버전 배포 후 직접 확인해야 합니다.
- **Google 공식 문서 모델별 무료 등급 정확한 RPD 수치**: 공식 가격표(`aistudio.google.com/docs/pricing`) 및 `rate-limits` 문서에서 무료 등급의 Google Search Grounding 미지원(`Not available`)과 제품 개선 활용(`Yes`), 프로젝트별·모델별 한도 및 태평양 자정 초기화를 확인했으나, 개별 모델의 최신 무료 RPD 숫자는 프로젝트별 AI Studio 할당량 페이지(`aistudio.google.com/usage`)에서 최종 확인이 필요합니다.

---

## 4. 2장 "건드리지 말 것" 변경 여부
- **건드리지 않음 (예외 1건·확장 1건 모두 명세서 허용 범위 내)**:
  - `WebApp.gs` `toggleWatchlistItem`, `lookupUsExchange_`, `saveQualNote_`, `qualIsProtected_`, `QUAL_AI_SOURCES_`, `generateQualAI` 저장 로직, `aiLog_`, `computeHoldingAtrMap_` — **수정 안 함**.
  - `WebApp.gs` `callGeminiJson_` — 기존 모델 순서(`3.8 → 3.6 → Flash-Lite`)·45초 상한·`GEMINI_SEARCH` 조건·`aiLog_`를 그대로 유지한 채, 명세서 2장·4장 허용 범위대로 `liteFirst`·G2 사용량/429 스킵·G6 `systemInstruction`·G7 살아 있는 모델 확인만 확장함.
  - `Code.gs` `Lib` 손절 코어·`ymOf_`·`quarterlyFundDue_`·`maybeQuarterlyFundKR_`·기존 `APP.SHEETS` 칸 목록 — **수정 안 함** (3장 H에서 명세서가 허용한 `APP.SHEETS` 맨 끝 `company_brief` 1줄 추가만 수행).
  - `Fund.gs` `startFundKR`, `startFundKR_` — **수정 안 함**.
  - `Dashboard.html` `runQualAI`, `syncQualUI`, `startQualTick`, `state.qualBusy` — **수정 안 함**.
  - `apps-script/test/webapp.test.js` 모의 `Range.setValues` 크기 검사 — **수정 안 함**. (기존 시험 삭제 없음. 단, G1에서 빠른 정성 분석을 Flash-Lite 우선으로 바꿈에 따라 233~234행 기대값만 `gemini-3.5-flash-lite`·`temperature: 0.3`으로 갱신하고 `CHANGELOG.md`에 사유를 기록함.)

---

## 5. 로컬 시험 결과 요약
- `apps-script/test/fund.test.js`: 25 passed, 0 failed
- `apps-script/test/gas_sim.test.js`: 57 passed, 0 failed
- `apps-script/test/lib.test.js`: 49 passed, 0 failed
- `apps-script/test/parity.test.js`: 31 passed, 0 failed
- `apps-script/test/webapp.test.js`: 30 passed, 0 failed (JS 총 **192 passed, 0 failed**)
- `python3 -m unittest discover -s tests`: **20 passed, 0 failed** (전체 **212 passed, 0 failed**)
