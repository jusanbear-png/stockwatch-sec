# stockwatch-sec

종목감시 프로그램(구글 시트 + Apps Script)의 **미국 재무 점수**를 만드는 저장소예요.
구글 Apps Script 요청은 SEC가 막기 때문에, GitHub Actions가 매주 SEC 공식 자료(data.sec.gov)를 받아 점수를 계산하고
`out/us_scores.csv`, `out/us_universe.csv`, `out/status.json`을 올려요. 구글 시트는 이 파일만 읽어요.

- 일정: 매주 월요일 07:00(한국 시각), 또는 Actions 탭에서 수동 실행
- 비밀값: `SEC_EMAIL`(SEC가 요구하는 연락처, Settings → Secrets → Actions)
- 설정: `config.json`(범위 크기, 꼭 넣을 보유·관심 종목)
- 가격은 Yahoo Finance 월봉(공식 출처 아님). 못 받으면 PER·PBR 관련 칸은 N/A
- 점수는 백테스트 전 참고용이고, 이 저장소는 주문하지 않아요.
