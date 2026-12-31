# bench

OSMCache の取得経路ごとの性能を測るツールキットです。
設計判断は [`docs/設計/09-bench性能評価.md`](../docs/設計/09-bench性能評価.md) に置いてあります。

## 使い方

```bash
node bench/build.mjs                                   # 先にバンドルする
node bench/.build/bench.mjs --iterations 10 --warmup 3 # 全シナリオを測る（固定フィクスチャ）
node bench/.build/bench.mjs --iterations 10 --warmup 3 --scenario ext-dedup-table
node bench/.build/bench.mjs --iterations 10 --warmup 3 --json /tmp/out.json --quiet
node bench/.build/bench.mjs --help

pnpm bench --iterations 10 --warmup 3   # バンドルと実行をまとめて行う

# 別のキャッシュで測る場合
export OSM_CACHE_DIR=/tmp/procon-osm-cache
node bench/.build/fetch-fixture.mjs                    # 長岡市中心の実データを取りに行く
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

5 つの本番相当シナリオと、self 側のキャッシュ効果を見る調査シナリオの計 6 つです。
どのシナリオも 1 イテレーションで同じ 3 つの範囲を 50ms 間隔で送ります。

| 番号 | シナリオ | fetcher の構成 |
|---|---|---|
| 1 | `ext` | ext fetcher |
| 2 | `ext-dedup` | ext fetcher + `ongoingDedupedFetcher` |
| 3 | `ext-dedup-table` | + `TableCache` |
| 4 | `ext-dedup-table-delayed` | + 遅延付き `TableCache`(16) |
| 5 | `ext-dedup-table-delayed-switch` | + `switchFetcher` で self fetcher を統合 |
| 6 | `both-dedup-table-delayed` | 調査: self 側にも重複排除とキャッシュを適用 |

ext fetcher と self fetcher は `createMockOSMFetcher` と同じ待ち時間モデルを使います。
ext fetcher は固定待ち 1550ms・回線速度 16Mbps です。
self fetcher は固定待ち 120ms・回線速度 288Mbps で、小さいキューとインターネット経由なしの転送を想定しています。
これらの値は試験用 VM の Overpass へ小／大 2 クエリを投げた実測から、
応答バイト数と所要時間の差分でフィットしたものです。
self fetcher の担当領域はフィクスチャの lat 1-4・lng 0-4 のセルです。
`switchFetcher` はその領域に完全に収まるセルを self fetcher へ送ります。

3 つの取得範囲はフィクスチャのセル番号 `[latStart, latEnd)` × `[lngStart, lngEnd)` です。

| 取得 | 範囲 | 測定項目 ID の末尾 |
|---|---|---|
| 1 | lat 0-3, lng 0-2 | `lat0-3_lng0-2` |
| 2 | lat 0-2, lng 0-3 | `lat0-2_lng0-3` |
| 3 | lat 0-4, lng 2-4 | `lat0-4_lng2-4` |

範囲が重なり、リクエストが 50ms ずつずれて飛ぶため、in-flight の重複排除とキャッシュの効果が表れます。
高速な `TableCache` は 4 セル、遅延付き `TableCache` は 16 セルです。
遅延付き `TableCache` は read 2ms・save 3ms の固定遅延を挟み、低速なキャッシュ層を再現します。

## 測定項目 ID

ID は `{シナリオ}/{取得}` です。
`run.ts` の `stageId()` が組み立てます。

段の計測には本番と同じ `RequestContext.measureAsync` を使い、トレース DB には書き込みません。
`runContextIterations` が暖機込みで 3 回の取得を繰り返し、`summarizeContexts` が暖機を除いて中央値にまとめます。
## 出力の読み方

- **中央値**を採用します。
  CPU は一定ではないので、最小値や 1 回だけの値では判断できません。
- 必ず**暖機**します（回数は `--warmup` で渡す）。
  暖機を入れないと JIT の最適化前の回が中央値に混ざります。
- `min` と `max` の差が大きい段は、最適化前か GC の影響を受けています。
  そのときは `node --cpu-prof` で hot 関数を特定します。
- 最初に出る行は `fixture: ...` / `node: ...` です。
- 計測中の console 出力は要約されます。

## 結果 JSON

`--json <path>` で書き出します。
型は `bench/lib/report.ts` に置いてあります。

| キー | 中身 |
|---|---|
| `measurements` | 測定項目 ID -> 測定値（`median` / `min` / `max` / `iterations` / `total`） |
| `results` | シナリオごとの補足（取得回数・合計時間・`timing` の user / sys / total） |

`timing` は実測イテレーション全体の合計 [ms] です。
`user` と `system` は `RequestContext` が `process.cpuUsage` で記録した CPU 時間で、
`total` は 3 取得の経過時間の合計です。
シミュレーション待ちはタイマーなので、CPU 時間を見るとキャッシュの処理コストを読み分けられます。

## フィクスチャ

bench の実行には `bench/fixture/` の実規模フィクスチャを既定で使います。
長岡市中心 4×4 = 16 セルの実データ（合計約 2.8MB）を固定してあり、
3 取得範囲の和集合である 14 セルをすべて覆います。
Overpass へアクセスせず再現できます。
データは OpenStreetMap コントリビューターの提供による ODbL です。

```
bench/fixture/
└── {minLat}-{minLng}-{maxLat}-{maxLng}.json
```

セルファイル名が領域を表し、規模もセルから数えられるので manifest は置きません。
`OSM_CACHE_DIR` を指定するとそのディレクトリを代わりに読みます。
`scripts/fetch-fixture.ts` は `OSM_CACHE_DIR` へ本番と同じ経路でセルを取得します。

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
├── fixture/                       # 実規模の 16 セル（既定フィクスチャ）
├── run.ts                         # エントリ。引数解析・計測・出力
├── lib/
│   ├── data.ts                    # フィクスチャ読み込み
│   ├── delayed-cache.ts           # 固定遅延を挟む CacheManager
│   ├── harness.ts                 # RequestContext による反復・暖機・中央値集計
│   ├── mock-osm-fetcher.ts        # 固定待ちと回線速度を持つモック fetcher
│   └── report.ts                  # 結果 JSON の型
├── scenarios/
│   ├── types.ts                   # Scenario と ScenarioResult の型
│   └── osm-cache.ts               # OSMCache の 6 シナリオ
└── scripts/
    └── fetch-fixture.ts           # OSM_CACHE_DIR にフィクスチャを用意する
```

## 正しさの検証について

このハーネスは**時間を測るだけ**で、出力の正しさは検証しません。
`splitOSMData` の重複やセル取りこぼしの検証は
`tests/osm-cache/split-osm-data.test.ts` の責務なので、そちらに回帰テストを書いてください。