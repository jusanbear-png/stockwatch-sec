# 변경 기록

새 변경은 맨 위에 한 줄씩 추가한다. 형식: 날짜 | 버전 | 파일·함수 | 바꾼 내용 | 이유 | 확인 결과

| 날짜 | 버전 | 파일·함수 | 바꾼 내용 | 이유 | 확인 결과 |
| --- | --- | --- | --- | --- | --- |
| 2026-12-02 | v0.8.7 | `Code.gs` · `WebApp.gs` · `Dashboard.html` · `webapp.test.js` | ① 상단 금액 숨김 토글(기본 ON) ② 홈 WAEDGE 실시간 시장 티커 바 ③ 종목 상세 3단(정량·정성·기술적) 상단 1줄 요약 + 5년 PER/PBR 가치밴드 + 사이클 이익 정점(W006) 배지 ④ 2단 AI 정성 분석(`gemini-3.8-flash` 빠른 LOW / 심층 HIGH+구글검색) ⑤ B10 기술적 분석·6개월 SVG 차트 기본 접힘 아코디언(15분 캐시·예상 손절선 자동 시뮬레이션) ⑥ 평단 −20% 이하 3분해 재점검 배지 · 종목 검색 프리셋 4종 · 시장 온도(200일선 이격·VIX) & 섹터 52주 신고가 근접 배지 + v0.8.6 GICS 11·보유 삭제·실시간 섹터 흐름·툴팁 통합 | 사용자 A/B v4.3.0·C 정의판 9·엉드루 113편 핵심 점검 항목을 가치→정성→기술적 흐름으로 통합하고 프라이버시·시인성·버그 안정성 강화 | JS 5종·Python 20종·실데이터 전 탭 시뮬레이션 통과 |
| 2026-12-01 | v0.8.5 | Code.gs(buy_reason·dailyKR 시총재채점·⑦-2 Gemini키), Fund.gs(refreshKrMcapAndRescore_), WebApp.gs(AI정성·커뮤니티요약·뉴스fallback·CacheService), Dashboard.html(8탭 안내·히트맵·더보기·모바일카드·섹터비중·가로게이지·5규칙), webapp.test.js | 종목검색 KR/정렬/★·시장/기록 빈화면 버그 수정, 20개+더보기·분류 히트맵 복원, 가치형/추세형·buy_reason 열 분리·원/만원 토글·섹터 비중·모바일 카드, AI 정성 분석(Gemini API)·커뮤니티 접이식 요약·뉴스 fallback, 가로 게이지·5항목 규칙 점검·안내 탭·그래픽 개선 | 실사용 피드백 전수 반영 및 데이터·렌더링 안정화 | 시험 통과(JS 25·50·49·31·6, Py 20 · 실데이터 검증) |
| 2026-12-01 | v0.8.4 | WebApp.gs(2단계 로딩·ATR 보강·viewport), Dashboard.html(모바일·저장표시·TNX), Code.gs(VERSION), webapp.test.js | 모바일 최적화(doGet viewport·터치 탭), 2단계 분할 로딩(getFastData ~1초 + scores 백그라운드 분리), 이력 기반 ATR22 보강, 저장 중/완료 즉시 표시, TNX 금리(%) 표기 및 원화 정수 반올림 | 실사용 모바일·속도·저장 피드백·메모 수정 시 ATR 유실 문제 일괄 해결 | 시험 통과(JS 25·50·49·31·7, Py 20) |
| 2026-11-30 | v0.8.2 | Code.gs(qual 탭), WebApp.gs, Dashboard.html, webapp.test.js | 웹 앱 최종 통합: 현금·안전장치·보유(수량·평단가·메모, 손절가 보호)·★관심·관심이유 시트 저장 + 종목 상세 DART공시·주요경제지뉴스·커뮤니티링크 지연 로딩·내재가치 밴드·qual 정성 분석 저장 | 시안 v7의 모든 실사용 기능을 내 구글 계정 전용 웹 앱으로 완성 | 시험 통과(JS 25·50·49·31·6, Py 20) |
| 2026-11-30 | v0.8.0 | WebApp.gs, Dashboard.html, Code.gs(분기 자동 수집), webapp.test.js | Apps Script 웹 앱(읽기 전용 7탭·상단 새로고침·1종목 실시간 PER/PBR 새로고침·채움 n개 배지) 추가 및 4·5·8·11월 한국 재무 자동 수집 연동 | Claude 아티팩트에서 독립해 내 구글 계정 전용 웹 앱으로 직접 실행·조회 | 시험 통과(JS 25·50·49·31·4, Py 20) |
| 2026-11-30 | v0.7.6 | Fund.gs(computeScoresKR_), sec_scores.py(main), Code.gs(VERSION·설명), shared/parity_cases.json, parity 시험 | 섹터 ROE 기준을 평균(mean) → 중앙값(median)으로 한·미 동시 통일 및 극단값 parity 사례 추가 | 일부 초고ROE 극단값이 섹터 평균을 끌어올려 정상 기업이 저평가되는 왜곡 제거(PER·PBR 중앙값과 일관성) | 시험 통과(JS 25·50·49, Py 20, 한·미 일치 31) |
| 2026-11-30 | v0.7.5 | Code.gs(scores_history·weeklyHeartbeat), Fund.gs(snapshotScoresKR_·메뉴), fund.test.js | 한국 scores 월 1회 스냅숏을 scores_history 탭(25열)에 자동 누적(같은 달 중복 방지, 수동 갱신 메뉴 추가) | 한국 점수는 덮어써져 과거가 남지 않으므로 3·6·12개월 전진 검증 이력 확보 | 시험 통과(JS 25·50·49, 한·미 일치 20) |
| 2026-11-30 | v0.7.4 | Fund.gs(FLib.fillNA, computeScoresKR_), sec_scores.py(fill_na), Code.gs(scores 헤더) | 모르는 조건(N/A)을 동종 중앙값(업종→대분류→전체)으로 채워 순위용 total 계산. total_known·total_max·na_filled·s_* 17열 추가 | 0점 처리 시 상위 100곳 중 98곳이 자료 완비 회사(모집단 62%)로 쏠림. 평균×10은 반대로 낙관 쏠림 | 시험 통과(JS 24·49·49, Py 20, 한·미 일치 20) |
| 2026-11-30 | v0.7.4 | 대시보드(claude.ai) sw-data.js·sw-draw-a.js·index.html | 10점 척도 표시(소수 1자리, 7점 강조, 최소 총점 0~10) | 점수 척도 변경 | 화면 시험 오류 없음 |
| 2026-11-30 | v0.7.4 | dashboard/stockwatch_dashboard_v7.html | 하프 켈리 → 내 규칙 점검(목표 비중·승률 삭제, 사용자 한도 대비만) | 목표 비중 미제공 원칙 | 화면 시험 오류 없음 |
| 2026-11-30 | v0.7.3 | Fund.gs(isFinancialKR), sec_scores.py | 649 판정을 세 자리 649·64992로 좁힘. 미국을 한국과 같은 10점 연속 점수로. GOOG 주식 수 dei+가중평균, BRK-B ×1500 | Gemini v0.7.2 검토 | 시험 통과 |
| 2026-11-29~30 | v0.7.1~0.7.2 | Fund.gs (Gemini) | 텍스트 서식 고정, P3 보완, 10점 연속 점수, 649 지주 복원 | Gemini 점검 | 실환경 확인 |
| 2026-11-29 | v0.7.0 | Code.gs·Fund.gs·sec_scores.py | 긴급 메일 분리, 기업행위 의심 보류, 30분 재시도, 누락 감시, 키 가림, 미국 신선도, EXTRA_TICKERS, XOM 옛 CIK | Gemini 1차 피드백 | 시험 통과 |
