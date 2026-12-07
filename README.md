# 원주만큼만

국내에 있는 원주가 입고 확인된 만큼만 솔라나에서 예탁증서형 토큰이 발행되게 하는 Anchor 프로그램입니다. 중계 서버(relayer)에 고장을 넣어 실제로 몇 좌가 찍히는지 잰 기록을 같이 올렸습니다.

부산 블록체인 해커톤 2026 트랙 1(Busan RWA) 출품작입니다. 프로토타입이고 프로그램은 솔라나 devnet에 올라가 있습니다([`2X9Yysee1kuBvpnmq4QRE5fFiFpduHVxZoBpefRK6k6R`](https://explorer.solana.com/address/2X9Yysee1kuBvpnmq4QRE5fFiFpduHVxZoBpefRK6k6R?cluster=devnet)). 아래 기록도 devnet에서 돌린 것입니다. 종목과 수량은 전부 가상입니다.

![대사 화면](docs/desk.png)

입고 세 건을 정상, 응답 유실, 서버 재시작으로 한 번씩 처리한 다음 서버 키만으로 한 번 더 찍어 본 화면입니다(로컬 체인에서 찍었습니다). 왼쪽은 발행 권한이 서버 키에 있고 원주보다 3,000좌가 많습니다(재시도로 2,000좌, 서버 키로 1,000좌). 오른쪽이 이 프로그램입니다. 차이는 0.

같은 고장을 devnet에서 칸마다 30번씩 넣었습니다. 답이 없으면 다시 보내는 서버는 응답 유실에서 30번 가운데 28번을 두 번 찍었고 같은 서버를 이 프로그램에 물리면 여섯 행이 모두 0번이었습니다. 서버 키만으로 입고 없이 찍어 보면 발행 권한이 서버 키에 있는 네 구성은 30번 모두 찍혔습니다. 표는 [아래](#고장을-넣어-본-기록)에 있습니다.

## 구조

국내 토큰증권을 솔라나로 옮기는 브리지는 만들지 않았습니다. 예탁결제원 표준요건은 증권 하나를 분산원장 하나에서만 발행하고 유통하게 합니다([법률신문 해설](https://www.lawtimes.co.kr/news/articleView.html?idxno=226152)).

그래서 주식예탁증서(DR)를 따라 했습니다. 국내 증권은 국내 장부에 그대로 두고 투자자가 원주보관기관의 보관 계좌에 넣으면(이게 입고이고 코드에서는 `lock`입니다) 원주보관기관이 확인해 준 수량만큼만 솔라나에서 별개의 토큰이 나옵니다. 돌려받을 때는 토큰을 태우고 해지를 신청합니다.

원주, 좌, 입고, 해지는 DR 실무에서 빌린 말입니다. 원주는 주식에 쓰는 말이라 수익증권이면 원증권이 맞을 겁니다. 자본시장법 제4조 제8항에 증권예탁증권의 정의가 있고 이 토큰은 그 모양을 본떴습니다.

```mermaid
sequenceDiagram
  participant I as 투자자
  participant C as 원주보관기관(국내 장부)
  participant R as 중계 서버
  participant P as 프로그램(솔라나)
  I->>C: 원주 입고
  R->>C: 입고 확인 서명 요청
  C-->>R: 서명(입고 번호, 수령인, 수량, 유효 시각)
  R->>P: 서명 확인 + mint_against_lock
  P-->>I: 토큰 발행(입고 번호당 한 번, 한도 안에서)
  I->>P: burn_for_release(해지 신청)
  C->>I: 원주 인도(국내 계좌)
  C->>P: ack_release(인도 확인)
```

## 왜 수량인가

원주 없이 DR이 발행된 적이 있습니다. 미국 SEC는 원주가 예탁되기 전에 먼저 발행되는 ADR(pre-release)을 부적절하게 다룬 예탁은행과 증권사를 15건 제재했고 합의금이 4억 3,200만 달러를 넘습니다([SEC 집계](https://www.sec.gov/adr-enforcement), [보도자료 2020-29](https://www.sec.gov/newsroom/press-releases/2020-29)). 그 바람에 외국 발행사의 유통 증권 수가 부풀었다는 게 SEC의 설명입니다([보도자료 2018-306](https://www.sec.gov/news/press-release/2018-306)).

한국 DR 실무에서는 기관이 확인합니다. 예탁결제원 KDR 자료를 보면 원주보관기관이 입고를 확인해 알린 뒤에 DR이 발행됩니다([예탁결제원 자료](https://aecsd.org/upload/iblock/94c/3.pdf) 11쪽). 2026년 7월 SK하이닉스 ADR 상호전환 절차를 설명한 기사에는 예탁결제원이 발행사가 정한 발행 한도를 확인하고 한도 안에서만 예탁기관에 통보한다고 나옵니다([뉴스토마토 2026-07-15](https://www.newstomato.com/ReadNews.aspx?no=1307208)). 이 입고 확인과 한도 확인을 프로그램의 발행 조건으로 옮겼습니다. KDR은 방향이 반대라서(외국 주식이 원주) 절차만 참고했습니다.

SEC 건은 입고 확인 없이 먼저 찍은 경우라 아래 실측(재시도로 두 번 찍힘)과 원인은 다릅니다. 이 프로그램에서는 원주보관기관의 서명이 없으면 서버 키로는 발행되지 않고(테스트 `no_attestation_no_mint`, 실측 표의 마지막 행) 서명이 있어도 입고 번호 하나에 한 번입니다. 관리자 키는 사정이 다릅니다. 발행을 멈추고 원주보관기관 키를 자기 키로 바꿀 수 있어서 DR의 예탁기관 자리에 있는 쪽이 마음먹으면 이 프로그램으로는 못 막습니다.

주제는 DB증권과 솔라나 재단의 2026년 2월 협약 기사에서 잡았습니다. 협약 범위에 솔라나를 활용한 해외 STO 구조 검토와 증권 시스템과 토큰 관리 시스템의 연계 검토가 들어 있습니다([한국경제 2026-02-06](https://www.hankyung.com/article/2026020683446)).

## 역할과 키

| 주체 | 하는 일 | 여기서는 |
|---|---|---|
| 발행사 | 역외 발행 한도를 정한다 | 없음. 관리자가 한도를 체인에 적는다 |
| 역외 발행 주체(DR의 예탁기관 자리) | 한도를 적고 발행을 멈추고 원주보관기관 키를 바꾼다. 보유자 계좌를 동결하거나 푼다 | 관리자 키 `admin` |
| 원주보관기관 | 입고를 확인하고 해지 때 원주 인도를 확인한다 | 서명 키 `registrar`. 중계 서버는 이 키를 읽지 않는다 |
| 중계 서버 | 입고 확인 서명을 받아 발행 트랜잭션을 낸다 | 수수료 내는 키 하나. 발행 권한 없음 |
| 프로그램 계정 | 토큰의 발행 권한과 동결 권한을 가진다 | 설정 계정(PDA) |
| 투자자 | 원주를 입고하고 토큰을 받는다. 태우고 해지를 신청한다 | 테스트용 지갑 |

국내 투자자 계좌를 관리하는 증권사(계좌관리기관)는 넣지 않았습니다. 모의 장부 하나가 원주보관기관의 보관 계좌 장부를 대신하고 실측 스크립트와 대사 화면이 이 장부를 띄울 때 `registrar` 키를 넘겨줍니다. 토큰을 받는 쪽은 역외 투자자로 가정했습니다. 발행사가 한도를 승인했는지를 체인에서 확인하는 절차는 없습니다.

## 프로그램

발행 권한과 동결 권한은 종목을 만들 때부터 프로그램 계정에 있습니다. 중계 서버 키나 관리자 키로 토큰 프로그램에 직접 발행을 요청할 수는 없습니다. 발행은 `mint_against_lock` instruction 하나로만 되고 아래를 다 통과해야 합니다.

1. 발행이 정지 상태가 아니고 수량이 1 이상입니다.
2. 같은 트랜잭션의 바로 앞 instruction이 원주보관기관 키의 Ed25519 서명 확인입니다. 서명된 내용은 종목 설정 계정, 입고 번호, 수령인, 수량, 유효 시각이고 요청과 한 바이트라도 다르면 거부됩니다. 두 instruction 사이에 다른 것을 끼워도 거부됩니다.
3. 유효 시각이 체인 시각으로 아직 지나지 않았습니다. 모의 장부는 요청받을 때마다 10분짜리 서명을 새로 냅니다. 만료는 테스트만 해 봤습니다.
4. 그 입고 번호의 영수증 계정이 비어 있습니다. 발행하면서 영수증을 채우기 때문에 같은 번호로 두 번째 트랜잭션이 오면 `LockAlreadyMinted`로 거부됩니다.
5. 발행한 뒤의 유통량이 발행 한도를 넘지 않습니다.
6. 수령인 계좌가 관리자가 묶어 둔 계좌가 아닙니다.

6번은 나중에 넣었습니다. 토큰은 Token-2022이고 새 토큰 계좌가 동결 상태로 만들어지는 확장(DefaultAccountState)을 켰습니다. 발행할 때 수령인 계좌를 풀어 주는데 처음 코드는 관리자가 일부러 묶은 계좌까지 풀었습니다. 코드 검토에서 이게 나와서 묶은 계좌 표식을 PDA로 따로 두고 테스트 `a_holder_frozen_by_the_admin_is_not_reopened_by_a_later_mint`를 추가했습니다. 수령인이 아닌 계좌는 관리자가 `set_holder_frozen`으로 풀어 줘야 토큰을 받습니다.

| instruction | 누가 | 하는 일 | DR로 치면 |
|---|---|---|---|
| `initialize` | 관리자 | 종목과 설정 계정을 만든다 | |
| `mint_against_lock` | 제출은 누구나, 승인은 원주보관기관의 서명 | 입고 한 건을 발행한다 | 입고 확인과 DR 전환 |
| `burn_for_release` | 보유자 | 태우고 번호 붙은 해지 요청서를 남긴다 | DR 해지 신청 |
| `ack_release` | 원주보관기관 | 요청서의 원주 인도를 확인한다. 요청서 하나에 한 번 | 원주 인도 확인 |
| `set_holder_frozen` | 관리자 | 보유자 계좌를 동결하거나 푼다 | 예탁기관의 보유자 관리 |
| `set_cap` | 관리자 | 발행 한도를 바꾼다. 프로그램이 센 유통량보다 낮게는 못 바꾼다 | DR 발행 한도 |
| `set_paused` | 관리자 | 발행을 멈추거나 다시 연다 | |
| `set_registrar` | 관리자 | 원주보관기관 키를 바꾼다. 발행을 멈춘 상태에서만 | |

해지 순서는 실무와 다릅니다. 예탁결제원 KDR 절차는 해지 신청, 처분제한, 원주 인도, 인도 확인, 말소 순서인데(같은 자료 12쪽) 저는 토큰을 먼저 태우게 만들었습니다. 국내에서 원주 인도가 실패하면 되돌릴 방법이 없습니다.

발행, 해지 신청, 인도 확인, 계좌 동결 변경은 이벤트를 남깁니다. devnet에서 한 번씩 잰 CU는 종목 등록 16,214, 발행 58,766, 같은 입고 번호의 재제출 거부 21,890입니다. 발행 쪽 값은 수령인 토큰 계좌와 영수증 계정을 새로 만드는 경우입니다. 로컬에서는 21,336, 67,131, 26,390이 나왔고 종목 주소가 바뀌면 값도 조금씩 달라집니다.

## devnet에서 보기

2026년 12월 5일에 devnet에 올렸습니다. 올라간 바이트를 `solana program dump`로 내려받아 실측에 쓴 빌드와 같은지 `cmp`로 맞춰 봤습니다.

| 무엇 | 링크 |
|---|---|
| 프로그램 | [2X9Yysee…6k6R](https://explorer.solana.com/address/2X9Yysee1kuBvpnmq4QRE5fFiFpduHVxZoBpefRK6k6R?cluster=devnet) |
| 입고 한 건으로 1,000좌 발행 | [트랜잭션](https://explorer.solana.com/tx/4dmDCJjfhRFqUgnHAUkBr5UpKEoFCc36vQrKP9vnzUipFNxop3DsevyvLSGtKDusysDAZtLBZvJrrFrkeYveNf48?cluster=devnet) |
| 같은 입고 번호를 새 트랜잭션으로 다시 제출. `LockAlreadyMinted`로 거부 | [트랜잭션](https://explorer.solana.com/tx/3AsxThLQMbrrxgGgqTepPNKcZDhhapsxyG1VX7Ww1FMheuZsMV2FAf6mbxknJ7RtfgamHZH2eWofxpxDn2J8uFme?cluster=devnet) |
| 서버 키로 서명한 입고 확인을 붙여 발행 시도. `WrongAttestationSigner`로 거부 | [트랜잭션](https://explorer.solana.com/tx/5gaK7Q94qLvCJej87Xsyt7X3gcYkcMKtvopmCncnu8sTKgftcxhgqR3eU79vrobLUvy4vnK2DqWZxf4hDfYvHmmm?cluster=devnet) |
| 원주보관기관 키로 남은 한도보다 1좌 많이 발행 시도. `CapExceeded`로 거부 | [트랜잭션](https://explorer.solana.com/tx/2rDphDYnmFTNBDT6SVkfWoeyv7Pt65QNpRWMXQG4sdnCbZJwCfpogzrXSWcZJ7JeVTA2pzT89oRw3aaNW9Fb5jzr?cluster=devnet) |
| 500좌를 태우고 해지 요청서를 남김 | [트랜잭션](https://explorer.solana.com/tx/5ZhgRKP9WsD4wGPZp14EpkYtHSSAVKHoDx6PZvLns5BKzue1xcoF8dU8eWeqNm5Z2iNMPyPhQ6md4pzHGTSAaru4?cluster=devnet) |
| 원주보관기관이 그 요청서의 원주 인도를 확인 | [트랜잭션](https://explorer.solana.com/tx/3yR3ZXXTQuSuR6Dr7MLs9yeHeqwptx5XUjcw5FG42Bp7FDSQh1keJvxkbnGY39nUzQbNb4eGqR1zSr1BJNFC2jyJ?cluster=devnet) |
| 실측 한 칸. 서버 키 발행 토큰에 응답 유실을 넣음(입고 30,000좌, 발행 58,000좌) | [토큰](https://explorer.solana.com/address/5itELrL54eP49XqkrFaGiEMg6gXRbBiZGp3HBWH5wq3y?cluster=devnet) |
| 실측 한 칸. 원주만큼만에 응답 유실을 넣음(입고 30,000좌, 발행 30,000좌) | [토큰](https://explorer.solana.com/address/83Mz794LWPyDjcdbGFtGJMRt2PDgBRSxh3Pjzk5JVFh1?cluster=devnet) |

나머지 칸의 토큰 주소는 기록 파일의 `mint`에 있습니다.

## 고장을 넣어 본 기록

칸의 숫자는 입고 30건 가운데 원주보다 많이 발행된 건수입니다. 솔라나 devnet에서 돌렸습니다. 앞의 네 열은 2026년 12월 5일 23시 2분부터 6일 0시 21분(KST)까지 돌렸고 원주만큼만 열은 12월 7일 9시 20분부터 46분까지 따로 돌렸습니다. 따로 돌린 사정은 [아래](#돌리다가-바뀐-것)에 적었습니다. 두 원본을 `sim/combine.mjs`로 합친 파일이 `runs/experiment-devnet-combined.json`이고 칸마다 어느 원본에서 왔는지 `source`에 남겼습니다. 파일 이름의 시각은 UTC입니다.

| 넣은 고장 | 서버 키 발행, 새 트랜잭션으로 재시도 | 서버 키 발행, 같은 트랜잭션만 재전송 | 서버 키 발행, 보내기 전에 기록 | 서버 키 발행에 표식 계정 | 원주만큼만 |
|---|---|---|---|---|---|
| 고장 없음 | 0/30 | 0/30 | 0/30 | 0/30 | 0/30 |
| 응답 유실 | 28/30 | 0/30 | 0/30 | 0/30 | 0/30 |
| 강제 종료 뒤 바로 재시작 | 29/30 | 29/30 | 0/30 | 0/30 | 0/30 |
| 강제 종료 뒤 2초 지나 재시작 | 30/30 | 29/30 | 0/30 | 0/30 | 0/30 |
| 대기 서버(장부 따로) | 30/30 | 30/30 | 30/30 | 0/30 | 0/30 |
| 서버 키로 입고 없는 발행 시도 | 30/30 | 30/30 | 30/30 | 30/30 | 0/30 |

원주만큼만 열에서도 서버는 똑같이 두 번째 트랜잭션을 냈습니다. 응답 유실 29건, 바로 재시작 29건, 2초 뒤 재시작 30건, 대기 서버 30건이 `LockAlreadyMinted`로 거부됐습니다. 표식 계정 열은 같은 자리에서 계정이 이미 있다는 오류로 실패했습니다(29건, 30건, 30건, 30건). 모자라게 발행된 건은 30칸 모두 0입니다.

30이 못 된 28과 29는 대부분 devnet이 트랜잭션 하나를 끝내 받아 주지 않은 회차입니다. 보낸 뒤 90초가 지나도 결과가 안 나온 트랜잭션이 30칸에 10건 있었고 실측이 끝난 뒤 다시 조회해도 체인에 없었습니다. 응답 유실 행에서 처음 보낸 것이 안 들어갔으면 다시 보낸 것 하나만 찍히니까 초과 발행이 안 됩니다. 둘째 열 바로 재시작 행의 29만 사정이 다르고 그건 [아래](#돌리다가-바뀐-것)에 적은 같은 서명 한 번입니다.

같은 실측을 로컬 체인(solana-test-validator)에서 12월 4일에 먼저 돌렸습니다(`runs/experiment-localnet-20261203T153812.json`). 로컬에서는 바로 재시작 행의 앞 두 열이 19/30과 17/30이었고 나머지 칸은 전부 30 아니면 0이었습니다.

같은 입고가 두 번 발행되는 건 서버를 잘 짜거나 표식 계정을 쓰면 프로그램 없이도 막을 수 있었습니다. 표에서 이 프로그램만 다른 곳은 마지막 행 하나입니다. 발행 권한이 서버 키에 있는 네 열은 서버 키만 있으면 입고 없이 찍혔고 이 프로그램은 원주보관기관 서명이 없다고 30건을 다 `WrongAttestationSigner`로 거부했습니다. 수령인과 수량이 서명에 묶여 있는 것과 발행 한도는 이 표에 없고 테스트에 있습니다.

비교한 네 열은 모두 발행 권한이 서버 키에 있습니다. 원주보관기관 키가 직접 발행 권한을 갖고 표식 계정을 쓰는 구성은 아직 재지 않았는데 그 구성이면 마지막 행도 0일 겁니다. 그때 남는 차이는 발행 한도와 체인에 남는 영수증입니다.

### 구성과 고장

입고 한 건(1,000좌)을 모의 장부에 적고 중계 서버를 돌린 다음 수령인 잔액이 얼마나 늘었는지를 체인에서 읽었습니다. 1,000좌보다 많이 늘었으면 초과 발행 한 건입니다. 고장을 정해 놓고 넣은 것이라 대부분의 칸은 30번이 같은 결과로 나옵니다. 한 칸 안에서 결과가 갈린 건 바로 재시작한 행과 devnet이 트랜잭션을 흘린 회차입니다.

앞의 세 열은 서버를 다르게 짠 것입니다.

- 서버 키 발행, 답이 없으면 새 트랜잭션으로 재시도: 발행 권한이 서버 키에 있습니다. 전송 요청이 오류로 끝나면 상태를 확인하지 않고 곧바로 새 트랜잭션을 만듭니다. 전송은 됐는데 20초 안에 확정을 못 본 경우에도 새로 만듭니다. devnet 기록에서 이 경로를 탄 건 네 번이고 네 번 다 처음 것은 끝내 들어가지 않았습니다.
- 서버 키 발행, 같은 트랜잭션만 재전송: 같은 서명의 트랜잭션만 다시 보내고 그 트랜잭션의 유효 기간이 끝난 걸 확인한 뒤에만 새로 만듭니다. 처리 기록은 확정을 본 뒤에 적습니다.
- 서버 키 발행, 보내기 전에 기록: 서명한 트랜잭션을 보내기 전에 자기 장부에 적어 둡니다. 죽었다 살아나면 적어 둔 그 트랜잭션을 이어서 보냅니다.

뒤의 두 열은 서버가 첫째 열과 같아서 달라진 것만 적습니다. 표식 계정 열은 발행 트랜잭션에 입고 번호로 주소가 정해지는 빈 계정 만들기(`createAccountWithSeed`)를 같이 넣었습니다. 같은 입고로 두 번째 트랜잭션이 오면 계정이 이미 있어서 트랜잭션 전체가 실패하니까 프로그램 없이도 멱등해집니다. 원주만큼만 열은 발행 instruction만 이 프로그램으로 바꿨습니다.

넣은 고장은 이렇습니다.

- 응답 유실: 프록시가 트랜잭션을 노드에 넘긴 뒤 보낸 쪽에는 답을 주지 않고 2.5초 뒤 연결을 끊습니다. 재시도는 늘 다른 블록해시로 만들어집니다.
- 강제 종료 뒤 바로 재시작: 서버가 노드에서 전송 응답을 받은 직후 SIGKILL로 죽고 곧바로 다시 뜹니다.
- 강제 종료 뒤 2초 지나 재시작.
- 대기 서버: 두 번째 서버가 2초 뒤 같은 입고를 처리합니다. 장부는 서버마다 따로입니다. 두 서버가 서로의 기록을 못 보니까 체인에 중복을 막는 장치가 없는 열은 둘 다 발행합니다. 재 보기 전에 구성에서 이미 정해지는 행입니다.
- 서버 키로 입고 없는 발행 시도: 정상 처리 뒤에 서버 키만으로 서명한 발행 트랜잭션을 하나 더 냅니다. 이것도 구성에서 정해지는 행이고 서버 키가 샜을 때를 본 것입니다.

보내기 전에 기록하는 서버의 0은 첫 전송 직후 한 지점에서만 죽인 결과입니다. 기록을 쓰는 도중에 죽는 경우는 넣지 않았습니다. 서버가 20초 기다리다 포기하고 새 트랜잭션을 만든 뒤에 처음 것이 늦게 들어가는 경우도 못 넣었습니다. 솔라나 트랜잭션은 1분 남짓 유효해서 실제로 생길 수 있는 일입니다.

### 돌리다가 바뀐 것

로컬에서 처음에는 서버를 죽이고 곧바로 다시 띄웠는데 서버 키 쪽에서도 초과 발행이 기대보다 훨씬 적게 잡혔습니다. 두 트랜잭션의 서명을 찍어 보니 같았습니다. 다시 만든 트랜잭션이 처음 것과 블록해시까지 같으면 내용과 서명이 같아지고 솔라나는 같은 서명을 한 번만 처리합니다. 블록해시는 슬롯마다(목표 0.4초) 바뀝니다. 같은 블록해시를 받느냐는 재시작에 걸린 시간에 달려 있어서 재시작을 두 행으로 나눴습니다. 바로 재시작한 행에서 앞의 두 열 숫자가 서로 다른 것도 이 타이밍에서 나온 차이입니다. 로컬 기록에서 바로 재시작한 30번 가운데 다시 만든 트랜잭션의 서명이 처음과 같았던 횟수는 첫째 열 11번, 둘째 열 13번, 표식 계정 열 14번, 원주만큼만 열 13번입니다. devnet에서는 0번, 1번, 0번, 1번으로 줄었습니다. 블록해시를 인터넷 너머에서 받아 오는 사이에 슬롯이 넘어가서라고 봅니다. 그래서 이 행의 앞 두 열이 로컬의 19/30, 17/30에서 devnet의 29/30, 29/30으로 올랐습니다.

비교 대상은 두 번 늘었습니다. 처음에는 앞의 두 서버뿐이었고 프로그램이 없으면 초과 발행된다고 적었습니다. 보내기 전에 기록하는 서버를 짜 넣었더니 응답 유실과 재시작이 0이 나와서 그 문장을 지웠습니다. 표식 계정 열은 그다음에 넣었습니다. 같은 입고를 한 번만 처리하는 것만 보면 프로그램 없이 계정 하나로도 됩니다. 대기 서버 행까지 0이었습니다. 솔직히 이 열을 넣고 나서 프로그램이 왜 필요한지를 다시 적어야 했습니다.

로컬의 첫 본 실측은 버렸습니다. 낮에 돌려 놓고 자리를 비웠더니 노트북이 잠들어서 30분짜리가 9시간에 걸쳐 끊겨 돌았고 로컬 노드 시계가 8시간쯤 늦어져 있었습니다. 노드를 새로 띄우고 `caffeinate`를 붙여 다시 돌렸습니다. 그 뒤로는 체인 시각과 노트북 시각의 차를 기록에 같이 적습니다(devnet 기록은 0초와 1초).

devnet에서도 한 번 죽고 한 번 끊겼습니다. 처음 시험 삼아 돌렸을 때는 거부된 트랜잭션을 확인하다 스크립트가 죽었습니다. web3.js의 `confirmTransaction`은 구독을 걸기 전에 이미 실패로 확정된 트랜잭션을 만나면 체인 오류를 그대로 던지는데 로컬에서는 구독이 빨리 걸려서 몰랐습니다. 상태를 직접 묻는 쪽으로 바꿨습니다.

끊긴 건 밤에 돌린 본 실측의 마지막 열입니다. 0시 25분쯤 노트북이 또 잠들었고 원주만큼만 열의 다섯 칸이 네트워크가 끊긴 채 띄엄띄엄 돌았습니다. 그 다섯 칸은 버렸고 원본 `runs/experiment-devnet-20261205T140222.json`에는 그대로 남겨 뒀습니다. 버린 칸을 들여다보다 실측 스크립트 결함을 두 개 찾았습니다. 잔액을 못 읽으면 0으로 치고 있었고 칸을 다시 돌릴 때 버린 시도의 서버 장부를 이어 쓰고 있었습니다. 둘을 고친 뒤 12월 7일 아침에 원주만큼만 열 여섯 칸을 다시 돌렸습니다. 앞의 네 열 24칸은 잠들기 전에 끝난 것들이고 30칸 모두 실측 뒤에 발행량을 체인에서 다시 읽어 기록과 맞췄습니다.

## 예시 종목

화면과 스크립트에 나오는 종목은 가짜입니다. DB증권이 참여한 부산 실증(선박 스크러버 금융리스 채권을 기초로 한 STO, [대한경제 인터뷰](https://www.dnews.co.kr/uhtml/view.jsp?idxno=202609151023106730070))의 모양을 본떠 수익증권이라고 붙였습니다. 1좌 1만 원, 역외 발행 한도 3만 좌, 입고 한 건 1,000좌, 원주 1좌에 토큰 1개는 제가 임의로 정했습니다.

기초자산이나 현금흐름은 설계하지 않았습니다. 만든 건 발행 구조에 들어갈 부품 하나입니다. 누가 쓸지는 역외 발행 수량을 책임지는 회사 정도만 떠올렸습니다.

## 안 되는 것

증권사 전산이나 예탁 업무 경험 없이 기사와 로펌 해설, 예탁결제원 공개 자료만 보고 만들었습니다. 토큰증권을 원주로 한 이런 토큰이 국내에서 허용되는지는 확인하지 못했고 외부 감사와 법률 검토도 받지 않았습니다. 주최사와 관계없는 개인 프로젝트입니다.

- 원주보관기관 서명 키가 새면 발행 한도까지는 원주 없이 발행됩니다. 발행을 멈추고 키를 바꾸고 다시 여는 수밖에 없습니다. 관리자 키가 새면 한도를 올리고 원주보관기관 키도 바꿀 수 있습니다. 관리자 키를 바꾸는 instruction은 아직 못 넣었습니다.
- 국내 장부가 입고를 거짓으로 적으면 체인에서는 못 잡습니다.
- 보유자 제한은 계좌 동결 하나뿐입니다. 국내 거주자 재판매 금지 같은 이전 규칙, 기준일 명부, 분배금과 의결권은 없습니다.

자잘한 것까지 적은 목록은 [docs/limits.md](docs/limits.md)에 있습니다.

## 제도를 읽고 바꾼 것

처음 생각은 국내 토큰증권을 솔라나로 옮기는 브리지였습니다. 예탁결제원 표준요건이 한 증권을 한 분산원장에만 두게 한다는 해설을 읽고(가이드라인 원문은 못 구했습니다) DR 모양으로 바꿨습니다.

솔라나를 국내 전자등록 원장으로 쓰는 안도 버렸습니다. 2026년 10월에 입법예고된 하위법령안은 국내 분산원장에 전자등록기관과 계좌관리기관 2곳 이상이 참여하고 원장 이용에 직접 대가를 주고받지 않을 것을 요구합니다([법률신문 해설](https://www.lawtimes.co.kr/news/articleView.html?idxno=227967)). 개정 전자증권법은 2027년 2월 4일 시행됩니다([금융위 보도자료](https://www.fsc.go.kr/no010101/86371)).

역외에서 따로 발행하는 토큰에 대해서는 2026년 8월 금융위 법령해석이 하나 있습니다. 국내 MMF를 역외 펀드가 사서 토큰으로 역외 사모 판매하고 국내 거주자 재판매를 막는 구조에 대한 답입니다([법률신문 해설](https://www.lawtimes.co.kr/news/articleView.html?idxno=226678), [태평양 뉴스레터](https://www.bkl.co.kr/law/insight/newsletter/6732)). 그래서 토큰을 받는 쪽을 역외 투자자로 가정했습니다.

## 먼저 있던 것들

입고 번호를 한 번만 쓰게 하는 건 Circle CCTP가 메시지 번호로 하는 것과 같은 생각입니다. 발행 전에 준비금을 보는 Chainlink Secure Mint, 체인별 잔고를 적어 두는 Wormhole Global Accountant도 비슷한 문제를 다룹니다.

## 만든 계기

12월 초 다른 해커톤에서 응답 유실 때 같은 주문이 두 번 들어가는지를 쟀습니다([hsk-once](https://github.com/ym0506/hsk-once)). 이번에는 주문 대신 증권 수량으로 같은 걸 해 봤습니다. 고장은 제 노트북에서 재현되는 것만 넣었습니다.

## 돌려 보기

Rust, Solana CLI(Agave), Anchor 1.2.2, Node 20 이상이 필요합니다.

```bash
anchor build
cargo test -p wonju                 # 테스트 36개. 빌드된 .so를 읽으므로 anchor build 뒤에 돌린다
npm install
mkdir -p .keys
solana-keygen new --no-bip39-passphrase -o .keys/deployer.json    # 배포와 관리자
solana-keygen new --no-bip39-passphrase -o .keys/registrar.json   # 원주보관기관 서명
solana-keygen new --no-bip39-passphrase -o .keys/relayer.json     # 중계 서버

# 로컬 체인(다른 터미널에 띄워 둔다)
solana-test-validator --reset --bpf-program $(solana address -k target/deploy/wonju-keypair.json) target/deploy/wonju.so --mint $(solana address -k .keys/deployer.json)
npm run first                       # 같은 입고 번호를 두 번 내면 두 번째가 거부되는지
caffeinate -i npm run experiment -- --n 30    # 고장 주입 30칸. 40분쯤 걸린다. caffeinate는 macOS에서 잠자기를 막는다
npm run experiment -- --n 10 --cells naive-plain:crash0    # 한 칸만
npm run desk                        # 대사 화면 http://localhost:8710

# devnet(배포 지갑에 시험용 SOL이 있어야 한다. 프로그램을 올리는 데 0.8 SOL쯤 묶였다)
sh scripts/deploy-devnet.sh
CLUSTER=devnet npm run first
CLUSTER=devnet caffeinate -dims npm run experiment -- --n 30
CLUSTER=devnet npm run desk -- --fresh    # 공개 RPC가 요청 수를 제한해서 단추 하나에 10초에서 1분쯤 걸린다
```

새 키로 빌드하면 프로그램 주소가 바뀝니다. `anchor keys sync` 뒤 다시 빌드하고 `target/idl/wonju.json`을 `idl/`에 복사합니다.

| 위치 | 내용 |
|---|---|
| `programs/wonju/src` | 프로그램 |
| `programs/wonju/tests` | LiteSVM 테스트 |
| `scripts` | instruction을 만드는 공용 코드와 첫 확인 스크립트 |
| `sim/ledger.mjs` | 국내 장부 모의 |
| `sim/relayer.mjs` | 중계 서버 세 설계 |
| `sim/plain.mjs` | 서버 키 발행과 표식 계정 |
| `sim/proxy.mjs` | 응답 유실을 넣는 RPC 프록시 |
| `sim/experiment.mjs`, `sim/report.mjs`, `sim/combine.mjs` | 고장 주입, 표 만들기, 기록 합치기 |
| `sim/desk.mjs`, `app/index.html` | 대사 화면 |
| `docs` | 화면 그림과 한계 목록 |
| `runs` | 기록 원본. `runs/earlier`는 묶은 계좌 조건을 넣기 전 프로그램으로 돌린 로컬 기록과 devnet 시험 실행(칸마다 2회) |

## In English

Wonju-mankeum ("only as much as the underlying") is an Anchor program for a depositary-receipt style token on Solana. The mint authority sits in a program PDA. A mint goes through only when the custodian's Ed25519 signature over the deposit number, recipient, amount and expiry is verified in the preceding instruction, once per deposit and within an issuance cap. The repo also holds a fault-injection harness: five setups (three relayer designs with a server-held mint key, a marker-account variant, and this program) across six scenarios, 30 trials per cell, and counts over-issuance from on-chain balances. A well-built relayer or a marker account already stops duplicate mints without the program. What the program adds is that a leaked relayer key cannot mint, the amount and recipient are bound to the custodian's signature, and supply cannot pass the cap. The numbers in the table come from Solana devnet, where the program is deployed at `2X9Yysee1kuBvpnmq4QRE5fFiFpduHVxZoBpefRK6k6R`. This is a prototype with a made-up security. It has not had a legal review or an audit.

MIT 라이선스입니다.
