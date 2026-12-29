# 화면 규칙

빌드가 없다. `public/*.html`이 `/ui.css`(색, 글자, 부품)를 함께 쓰고, 한 화면에만 필요한 규칙은 `public/css/<화면>.css`에 둔다.

- **색은 뜻이 있을 때만.** 오름과 이익은 빨강(`.up`), 내림과 손실은 파랑(`.down`), 주의는 황색(`.warn-text`, `.chip.caution`). 단추와 탭은 먹색이다. 밝은 화면과 어두운 화면의 색은 `ui.css` 맨 위 변수에서만 정한다.
- **이름은 `public/lib/words.js` 한 곳에서.** 서버와 계산 모듈의 이름(id, label)은 바꾸지 않고, 그릴 때만 `plainWords`, `strategyName`, `reboundState` 등을 거친다. 화면 파일에 이름표를 따로 두지 않는다.
- **숫자와 날짜는 `public/lib/format.js`로.** `pct`와 `pctTone`은 짝이다. 0은 회색 `0%`.
- **비슷하지만 다른 값.** 반등 상태(`confirmation.reboundState`)와 반등 매수 단계(`scout.status`)는 기준이 다르다. 52주 고점 대비(주도주)와 2년 고점 대비(반등)도 다르다. 이름을 줄이지 말고 갈라 쓴다.
- **표는 `.tbl.stack`.** 1080px 이하에서 줄이 카드로 바뀌므로 칸마다 `data-label`을 적는다. 종목 목록 세 화면(주도주, 반등, 전략)은 `public/lib/ranking-page.js`를 함께 쓴다.
- **실패는 `.failure`로.** 무엇을 못 받았고 무엇을 하면 되는지 쓰고, 다시 받을 때까지 남긴다. 이전 자료를 보여 주는 중이면 그렇게 적는다.
- **휴대폰(390px)부터.** 옆으로 밀리는 화면이 없어야 하고 누르는 자리는 40px 이상이다.

글꼴 `Radar Sans`는 Pretendard를 자주 쓰는 한글로 줄인 것이다. 고지는 `public/fonts/OFL.txt`에 있다. 목록에 없는 글자는 기기 글꼴로 나온다.

새 화면을 넣으면 `ui-shell.test.mjs`가 위쪽 메뉴와 연결된 파일을, `ui-words.test.mjs`가 이름을 검사한다.
