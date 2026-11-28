# Denny Studio QA — 유튜브 완성본 웹검수기

완성본(1080p mp4)을 **자막·STT·샷 타임라인과 자동 대조**해 의심 구간을 카드로 뽑아 주고,
사람이 **프레임·구간 오디오·발화 대조**를 보며 판정하면 **수정 지시서**로 한 번에 내보내는 검수 콘솔입니다.

- 주소: `https://hjh7085-bit.github.io/qa/`
- 바로 열기: `https://hjh7085-bit.github.io/qa/?k=<PIN>` (PIN 을 파라미터로 넘기면 잠금 화면 없이 진입)
- PIN 은 오른쪽 위 ⚙ 에서 이 기기 기준으로 변경할 수 있습니다. 기본값은 코드에 평문으로 두지 않고
  해시(`app.js` 의 `CONFIG.PIN_HASH`)만 둡니다. 새 해시는 콘솔에서 `await pinHash('새PIN')` 결과를 붙여 넣습니다.

## 쓰는 순서
1. 회차를 열면 위쪽에 **11대 공통 제작 기준** 자동 체크와 KPI(길이·자동 일치율·의심 구간·진행률)가 뜹니다.
2. 카드마다 **타임코드 · 화자(색) · 이슈 유형 · 스틸컷 · 구간 오디오(1.0/1.25/1.5배속, 3초 되감기) · STT vs 자막 diff** 를 확인합니다.
3. `✅ 이상 없음` / `✏️ 수정 필요` 로 판정합니다. 수정 필요를 고르면 유형(자막 오타·음성 컷/대체·화자 색 변경·소제목 위치·화면/도표)과 메모를 적습니다.
   판정·메모·직접 추가한 구간은 브라우저(`localStorage`)에 이 기기 기준으로 자동 저장됩니다.
4. 오른쪽 **수정 지시서 복사** 로 타임코드 순 텍스트를 복사해 채팅에 붙여 넣고, **검수 결과 JSON 저장** 으로 전체 판정을 파일로 남깁니다.
5. 자동 탐지에 없는 지점은 `＋ 구간` 으로 타임코드·화자·메모를 직접 추가합니다.

단축키: `J`/`K` 다음·이전 구간, `Space` 재생·정지, `1` 확인 완료, `2` 수정 필요, `N` 구간 추가.

## 회차 데이터 만들기 (새 편 제작 시)

```bash
python3 work/qa_builder.py \
  --ep 19 --title "제로음료, 정말 몸에 좋을까" \
  --video work/yt_nb19/ep19_1080p.mp4 \
  --ass   work/yt_nb19/build/caps19.ass \
  --stt   work/yt_nb19/build/asr30_merged.json \
  --shots work/yt_nb19/build/shots19.json \
  --out-dir <repo>/qa --max-items 26
```

- ffmpeg/ffprobe 는 PATH → `FFMPEG`/`FFPROBE` 환경변수 → imageio-ffmpeg → static_ffmpeg 순으로 찾습니다.
- 결과: `qa/data/epNN.json`, `qa/assets/epNN/seg-XX.jpg|mp3`, `qa/data/index.json` 자동 갱신(회차 선택기에 바로 뜸).
- `--shots` 가 없으면 `--chapter "03:04=1부,07:35=2부"` 로 소제목 지점만 넘겨도 됩니다.
- `--max-items`, `--clip-sec`(기본 9초), `--min-gap`(기본 22초)로 분량을 조절합니다.
- `--debug` 로 뽑힌 후보를 미리 볼 수 있습니다.

## 데이터 스키마 (epNN.json)

| 키 | 내용 |
|---|---|
| `ep`, `title`, `series`, `duration` | 회차 정보 |
| `source` | 영상 규격·비트레이트·용량·MD5·자막/STT 블록 수 |
| `stats` | 자막 수, 화자 분포(F/M), 자동 일치율, 카드 수 |
| `rules[]` | 11대 기준: `{id,label,status:'pass\|warn\|fail\|manual',metric,detail}` |
| `chapters[]` | 소제목 카드 `{t,tc,label,card_len,silence_before}` |
| `items[]` | 검수 구간 `{id,t,end,tc,kind:'mismatch\|chapter\|manual',speaker,speakerName,color,types[],caption,captionLines[],stt,sttSpan,image,audio,audioStart,audioLen,shot,chapter}` |

## 판정 자동 체크 방식

- **음성-자막 일치**: 자막 블록마다 시간이 겹치는 STT 구간 중 가장 잘 맞는 연속 구간을 골라 **자막 단어가 발화에서 확인되는 비율(단어 일치율)** 을 잽니다. 70% 이하이면서 전사가 구간을 50% 이상 덮은 블록을 ‘의심’으로 올리고, 전사 누락·미포착 구간은 자동 판정에서 빼고 카드에 “오디오로 직접 확인” 안내를 답니다.
- **문장 끝 미소멸**: 대조 발화 종료가 자막 종료보다 0.8초 이상 뒤인 블록 수.
- **소제목 카드**: 샷 타임라인의 카드 구간 길이(4.5초)·직전 무음(0.4초 이상)을 실측해 판정.
- **백슬래시·겹침**: ASS 오버라이드 태그를 제거한 뒤 `\` 노출과 블록 시간 겹침을 0건으로 확인.
- **화질·길이**: ffprobe 로 1920×1080·20분 이상을 확인.

검수 기록·메모는 서버로 보내지 않습니다. 전부 브라우저 안에만 저장됩니다.
