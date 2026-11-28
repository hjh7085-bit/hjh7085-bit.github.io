# Denny Studio QA — 영상 원클릭 검수 콘솔

완성본(preview.mp4)을 **실제 플레이어로 바로 재생**하면서, 지금 나오는 음성 타이밍의 자막만 실시간으로 보여 주고
**원클릭 판정 → 다음 의심 구간 자동 이동 → 수정 지시서 → 구글 드라이브 전송**까지 한 화면에서 끝내는 검수기입니다.

- 주소: `https://hjh7085-bit.github.io/qa/`
- 바로 열기: `https://hjh7085-bit.github.io/qa/?k=<PIN>` (PIN 파라미터로 잠금 화면 없이 진입)
- PIN 은 ⚙ 에서 이 기기 기준으로 변경할 수 있습니다. 기본값은 코드에 평문으로 두지 않고 해시(`app.js` 의 `CONFIG.PIN_HASH`)만 둡니다.

## 쓰는 순서 (종목 스캔 방식)

1. 회차를 열고 **[🔍 의심 구간 자동 스캔]** 한 번. (재방문 시엔 이미 추려진 목록이 바로 뜨고 `🔁 다시 스캔` 으로 새로 돌릴 수 있습니다)
2. 목록에서 구간을 누르면 **의심 지점 12초 전부터 딱 30초**(`clipStart = segStart - 12`, `clipEnd = clipStart + 30`)만 재생됩니다.
   - 진행바·시간은 `00:00 / 00:30` (＋ 실제 본편 타임코드) 기준, 30초 끝에서 자동 정지(🔁 로 반복).
   - `풀영상 이어보기` 를 누르면 30초 제한이 풀리고 전체 영상 모드로 전환됩니다.
3. 플레이어 아래 **실시간 자막 박스** 는 `video.currentTime` 을 프레임 단위로 따라가며 그 시각의 자막 블록만 표시합니다.
   화자 색·시작~끝 시각·STT 발화 대조(일치율, 틀린 단어 강조)가 함께 나오고, 음성이 없는 구간은 `(무음 n.n초)` / `🎬 소제목 카드` 로 표시됩니다.
   의심 지점을 지나갈 때는 `⚠️ 의심 지점` 배지가 뜹니다.
4. **[✓ 이상 없음]**(`1`) 또는 **[✏️ 수정 필요]**(`2`) 한 번 → 판정 저장, **자동으로 다음 의심 구간의 30초 클립이 이어서 재생**됩니다(자동 넘김 on/off).
   `📍 지금 구간 찍기`(`M`)는 재생 중 아무 지점이나 즉시 수정 목록에 담습니다.
5. 우측(모바일은 하단) **수정 지시서** → `📋 지시서 복사` · `📤 드라이브로 보내기` · `💾 JSON 저장`.
6. 상단 **📁 드라이브 최종본 열기** 는 그 회차의 1080p 최종본 링크(`drive_url`)로 바로 갑니다.

단축키: `Space`/`K` 재생·정지, `←`/`→` 3초, `1` 이상 없음, `2` 수정 필요, `M` 지금 찍기, `J` 다음 구간, `S` 스캔, `F` 풀영상.

## 구글 드라이브 전송 (연결 완료)

`📤 드라이브로 보내기` 는 Apps Script 웹 앱(`doPost`)으로 `ep{N}_qa_YYYYMMDD_HHMMSS.json` + `.txt` 를 보내고,
드라이브의 **`Denny_QA_수정지시서`** 폴더에 저장합니다.

- 웹 앱: 프로젝트 `Denny QA Drive` (계정 hjh7085@gmail.com, 실행: 나 / 액세스: 모든 사용자)
- 기본 웹훅은 `app.js` 의 `CONFIG.HOOK` 에 들어 있고, ⚙ 설정에서 다른 URL 로 바꿀 수 있습니다(비우면 기본값).
- Apps Script 응답에는 CORS 헤더가 없으므로 브라우저는 `mode:'no-cors'` 로 보냅니다 → 전송은 되지만 응답 본문은 읽지 않습니다.
  배포 코드(`Code.gs`)는 ⚙ 설정 창에 내장돼 있고 `코드 복사` 로 꺼낼 수 있습니다.

## 회차 데이터 만들기 (새 편 제작 시)

```bash
python3 work/qa_builder.py \
  --ep 20 --title "제로음료, 정말 몸에 좋을까" \
  --video work/yt_nb20/ep20_1080p.mp4 \
  --ass   work/yt_nb20/build/caps20.ass \
  --stt   work/yt_nb20/build/asr30_ep20.json \
  --shots work/yt_nb20/build/shots20.json \
  --drive-url "https://drive.google.com/file/d/<최종본ID>/view" \
  --out-dir <repo>/qa --max-items 28
```

- 빌더가 **검수용 경량 mp4**(`assets/ep20/preview.mp4`, 854×480 · H.264 CRF33 · 오디오 64k 모노 · `+faststart`)를 자동 생성합니다.
  80MB 를 넘으면 640×360/CRF34 로 다시 인코딩하고, 600초 단위로 나눠 인코딩한 뒤 이어 붙입니다(긴 영상 한 번 인코딩은 메모리 부족으로 죽는 환경이 있음).
  이미 원본보다 새 파일이 있으면 인코딩을 건너뜁니다(`--no-preview` 로 생략).
- ffmpeg/ffprobe 는 PATH → `FFMPEG`/`FFPROBE` 환경변수 → imageio-ffmpeg → static_ffmpeg 순으로 찾습니다.
- 결과: `qa/data/epNN.json`, `qa/data/index.json` 자동 갱신, `qa/assets/epNN/preview.mp4`.

## 데이터 스키마 (epNN.json)

| 키 | 내용 |
|---|---|
| `ep`, `title`, `series`, `duration` | 회차 정보 |
| `video_url` | 검수용 경량 영상 경로(`assets/epNN/preview.mp4`) |
| `preview` | `{video, scale, crf, size_mb}` |
| `drive_url` | 수정 완료 후 최종 1080p 드라이브 링크 |
| `cues[]` | 전체 자막 블록 `{s,e,lines[],text,spk,color,sim,recall,stt,flag:'sus'|'blind'|null}` — 실시간 자막 동기화의 원본 |
| `gaps[]` | 음성 없는 구간 `{s,e,kind:'silence'|'chapter',label}` — 자막이 밀리는 곳을 눈에 보이게 |
| `items[]` | 의심 구간 `{id,t,end,tc,kind:'mismatch'|'chapter',severity,caption,stt,...}` |
| `rules[]` | 11대 기준 `{id,label,status,metric,detail}` |
| `chapters[]` | 소제목 카드 `{t,tc,label,card_len,silence_before}` |
| `stats`, `source` | 자막 수·화자 분포·일치율 / 원본 규격 |

## 보안

PIN 잠금, `noindex`, 외부 라이브러리 0, 판정·메모는 브라우저 localStorage 에만 저장(서버 전송 없음, 드라이브 전송은 사용자가 버튼을 누를 때만).
