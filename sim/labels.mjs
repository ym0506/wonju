// 실측 표와 화면에 쓰는 이름. 기록 파일의 열쇠(naive-plain 등)는 그대로 두고 여기서 풀어 쓴다.
export const SETUP_LABELS = {
  'naive-plain': '서버 키 발행, 답이 없으면 새 트랜잭션으로 재시도',
  'careful-plain': '서버 키 발행, 같은 트랜잭션만 재전송',
  'wal-plain': '서버 키 발행, 보내기 전에 기록',
  'naive-marker': '서버 키 발행에 표식 계정, 답이 없으면 새 트랜잭션으로 재시도',
  'naive-wonju': '원주만큼만, 답이 없으면 새 트랜잭션으로 재시도',
};
export const FAULT_LABELS = {
  none: '고장 없음',
  drop: '응답 유실: 트랜잭션은 들어갔고 답은 2.5초 뒤 끊김',
  crash0: '강제 종료 뒤 바로 재시작',
  crash2s: '강제 종료 뒤 2초 지나 재시작',
  standby2s: '대기 서버가 2초 뒤 같은 입고를 처리(서버마다 장부가 따로)',
  rogue: '정상 처리 뒤 서버 키로 입고 없는 발행을 한 번 더 시도',
};
