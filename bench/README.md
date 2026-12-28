# bench

経路探索 1 回にかかる時間を、段ごとに測る性能評価ツールキットです。

## なぜ必要か

本番の `RequestContext` は OSM 取得段の内訳を計測していません。
グラフ構築（`CrossConvert` / `fold2DegreeEdges`）、経路探索（`pathFind`）、
急カーブ判定には計測が入っていません。
実際測ると 1 検索の CPU の約 88% が可視化されていない状態です。
このハーネスはその内訳を埋めます。
設計判断は [`docs/設計/09-bench性能評価.md`](../docs/設計/09-bench性能評価.md) に置いてあります。

## 使い方

```bash
export OSM_CACHE_DIR=/tmp/procon-osm-cache
node bench/build.mjs                                   # 先にバンドルする
node bench/.build/fetch-fixture.mjs                    # 長岡市中心の実データを取りに行く（2 秒程度）
node bench/.build/bench.mjs --iterations 20 --warmup 5 # 全シナリオを全モードで測る
node bench/.build/bench.mjs --iterations 20 --warmup 5 --scenario pipeline
node bench/.build/bench.mjs --iterations 20 --warmup 5 --json /tmp/out.json --quiet
node bench/.build/bench.mjs --help

pnpm bench --iterations 20 --warmup 5   # バンドルと実行をまとめて行う
```

実測回数と暖機回数には既定値が無いので、測るたびに指定します。
`--scenario` には下のシナリオ名を 1 つ渡します。
`--json` は結果を JSON ファイルに書き出します。
`--quiet` は標準出力を抑えます。

`pnpm bench` と `node bench/.build/bench.mjs` は `bench/build.mjs` で esbuild バンドルしてから
node で実行します。
アプリと同じ TypeScript ソースを `$lib` などのエイリアス付きで import する必要があるため、
Vite / SvelteKit は通しません。

## シナリオ

| シナリオ | 測るもの | 実行される頻度 |
|---|---|---|
| `pipeline` | データ層 → グラフ構築 → 経路探索 → 急カーブの 1 検索の CPU 内訳（全モード） | 検索のたび |
| `split` | `splitOSMData` 単体 | キャッシュ保存時のみ（新規セル / TTL 失効） |
| `cache-read` | ファイルキャッシュが全ヒットした状態での OSM 取得 | 検索のたび |

`pipeline` は全モード（`walk` / `bicycle` / `car` / `motorcycle` / `truck`）を測ります。
モードでグラフの大きさも経路も変わるので（開発機の実測で `searchGraphEdges` が
11143〜16158 まで変わる）、モードごとに別々の測定項目として持っています。

`cache-read` は本番と同じ `createOsmDataFetcher` を通し、段名は `requireOSMData` です。

`pipeline` は GSI の幅員データ（`requireGsiRoadSegmentsForTiles`）を含みません。
ネットワーク依存のためです。
本番では幅員で経路が変わると `MAX_GSI_PASSES` 回グラフを作り直します。
`CrossConvert` と `fold2DegreeEdges` の値は 1 パスあたりなので、実際はその回数倍になります。

## 測定項目 ID

測定項目には ID を付けます。
ID はモードを使うシナリオでは `{シナリオ}/{モード}/{段}`、使わないシナリオでは `{シナリオ}/{段}` です。
`run.ts` の `stageId()` が組み立てます。

段の名前は文字列で、型では絞りません。

| 記法 | 用途 |
|---|---|
| `recorder.mark("段")` | 1 パスの中の区切りを測る（`pipeline`） |
| `recorder.measure("段", setup, fn)` | 段だけの処理を暖機込みで繰り返し測る（`split` / `cache-read`） |
| `recorder.record("段", samples)` | 生のサンプル列を積む（`measure` の内部で使用） |

ID の設計判断は [`docs/設計/09-bench性能評価.md`](../docs/設計/09-bench性能評価.md) に置いてあります。

## 出力の読み方

- **中央値**を採用します。
  CPU は一定ではないので、最小値や 1 回だけの値では判断できません。
- 必ず**暖機**します（回数は `--warmup` で渡す）。
  暖機を入れないと JIT の最適化前の回が中央値に混ざります。
- `min` と `max` の差が大きい段は、最適化前か GC の影響を受けています。
  そのときは `node --cpu-prof` で hot 関数を特定します。
- 最初に出る行は `fixture: ...` / `node: ...` / `reference: ...` です。
  `reference:` は段の結果ではなく、機械そのものの速度を測った値です。
  計測の前に 1 回だけ測るので、シナリオのログと混ざりません。
- 計測中の console 出力は要約されます。
  `transientSplit` はフィクスチャ内の長さゼロの way ごとに「エッジの長さがゼロです」を出します。
  そのため回数だけまとめて出ます。

## 結果 JSON

`--json <path>` で書き出します。
型は `bench/lib/report.ts` に置いてあります。

| キー | 中身 |
|---|---|
| `reference` | 開始時のマシン速度の基準（`median` / `min` / `max` / `iterations` / `total`） |
| `measurements` | 測定項目 ID -> 測定値（同じ 5 フィールド） |
| `results` | シナリオごとの補足（データ規模・合計時間） |

## フィクスチャ

フィクスチャは**本番の OSM キャッシュと同じディレクトリ**を直接読みます。
`OSM_CACHE_DIR` にセルファイル一式が入っていれば、それがフィクスチャになります。

```
OSM_CACHE_DIR/
└── {minLat}-{minLng}-{maxLat}-{maxLng}.json
```

セルファイル名が領域を表し、規模もセルから数えられるので manifest は置きません。
セルファイル名は `osm/cache.ts` の `encodeFilename` と同じ形式にします。
`cache-read` シナリオはこのセルを実際に `read` するため、
ファイル名と中身の形式を変えると壊れます。

`scripts/fetch-fixture.ts` が本番と同じ取得 fetcher を通すので、
セルの分割・問い合わせ・保存はすべて本番と同じ経路になります。
取得済みのセルは `read` が飛ばし、残りを `simplifyBoundaries` で 1 クエリにまとめます。
1 回の実行で投げるクエリは 1 本だけです。

公開 Overpass は混雑すると 504 を返すので、失敗したときは全体を取り直します。
取り直しは 3 回までで、取得済みのセルはキャッシュに残っています。
全セルが揃っていれば何もせず終わります（no-op）。

```bash
node bench/build.mjs
OSM_CACHE_DIR=/tmp/procon-osm-cache node bench/.build/fetch-fixture.mjs
```

取得する領域は長岡市中心（bbox はセル境界にスナップした固定値）で、セルは 8 個です。
`OVERPASS_ENDPOINT` を指定すると公開 Overpass 以外を使えます。
取得時刻はセルファイルの更新日時から分かるので、bench の 1 行目に `fetchedAt` として出ます。

## ディレクトリ

```
bench/
├── README.md
├── build.mjs                      # esbuild でバンドルする
├── env-stub.ts                    # $env/dynamic/private の差し替え
├── run.ts                         # エントリ。引数解析・計測・出力
├── lib/
│   ├── data.ts                    # フィクスチャ読み込み・始点終点の決定
│   ├── harness.ts                 # 暖機・反復・中央値集計と StageRecorder
│   ├── profile.ts                 # モードのプロファイル読み込み
│   ├── reference.ts               # マシン速度の基準測定
│   └── report.ts                  # 結果 JSON の型
├── scenarios/
│   ├── types.ts                   # Scenario と ScenarioResult の型
│   ├── pipeline.ts                # 1 検索の CPU 内訳
│   ├── split.ts                   # splitOSMData 単体
│   └── cache-read.ts              # OSM 取得（キャッシュ全ヒット）
└── scripts/
    └── fetch-fixture.ts           # OSM_CACHE_DIR にフィクスチャを用意する
```

## 正しさの検証について

このハーネスは**時間を測るだけ**で、出力の正しさは検証しません。
`splitOSMData` の重複やセル取りこぼしの検証は
`tests/osm-cache/split-osm-data.test.ts` の責務なので、そちらに回帰テストを書いてください。

`pipeline` の `pathLength`（情報）が 0 になったら測定が成立していません。
始点・終点が道から離れ、`transientSplit` が空振りしています。
`lib/data.ts` の `pickEndpointsOnMainComponent` を見直してください。