# bench 性能評価

## 概要

OSMCache の取得経路ごとの所要時間を測るための設計判断を記す。
使い方とシナリオ一覧は [`bench/README.md`](../../bench/README.md) に置く。

## Vite / SvelteKit を通さず esbuild でバンドルする

`bench` はアプリの TypeScript ソースを直接 import する。
`$lib` などのエイリアス解決が必要なので、`bench/build.mjs` が esbuild の alias を再現する。
`$env/dynamic/private` は `env-stub.ts` に差し替え、`process.env` から値を差し込めるようにする。
バンドル時に `minify` を外すのは、`node --cpu-prof` で関数名を読めるようにするため。

## 本番と同じ RequestContext で測る

本番の `RequestContext` と同じ `measure` / `measureAsync` で段を計測する。
計測ごとに新しいコンテキストを作り、トレース DB へ書かない空の backend を渡す。
段の名前と計測の形を本番と揃え、ユーザー時間・システム時間も同じ経路で集められるようにする。

## 中央値と暖機を使う

CPU の負荷は一定ではないので、1 回の値ではなく暖機を除いた複数回の中央値を採用する。
`runContextIterations` が暖機ぶんを捨て、`summarizeContexts` が
`median` / `min` / `max` / `iterations` / `total` にまとめる。
`min` と `max` の開きが大きい段は、GC や他プロセスの負荷の影響を示す。

## 5 層の fetcher を積み上げて測る

シナリオ 1 から 5 は、前のシナリオに 1 層ずつ足した構成にする。
`ongoingDedupedFetcher` → `TableCache`(4) → 遅延付き `TableCache`(16) → `switchFetcher` の順に足す。
本番の `createOsmDataFetcher` と同じ合成順にすることで、
各層の追加が取得時間に与える差を同じ土台で読めるようにする。
`switchFetcher` の条件は self カバレッジに完全に収まるセルだけを自前へ送る本番の判定に合わせる。
シナリオ 6 は純粋な調査として、self 側にも重複排除とメモリ・ファイルキャッシュを適用する。
selfhost OSM の応答が速くない前提で、self 側に層を足したときの改善幅を読めるようにする。

## 3 つの重なる範囲を 50ms 間隔で送る

どのシナリオも同じ 3 範囲を 50ms 間隔で送り、すべての応答を待つ。
範囲は lat 0-3 / lng 0-2、lat 0-2 / lng 0-3、lat 0-4 / lng 2-4 で、
セル番号の `[start, end)` として解釈する。
範囲どうしが重なり、リクエストが in-flight で重なるため、重複排除とキャッシュの効果が出る。

## 固定待ちと回線速度で取得をシミュレーションする

`createMockOSMFetcher` のタイミングモデルを流用し、固定待ちと JSON 文字数 × 回線速度で応答時間を決める。
ext fetcher は固定待ち 1550ms・16Mbps、self fetcher は 120ms・288Mbps とする。
値は試験用 VM（`procon@procon.syoch.org`）で小／大 2 クエリを各 10 回測り、
`t = fixedWaitMs + bytes * 8 / lineSpeedBps * 1000` の差分でフィットした。
小クエリは 1 セル（268 KB）、大クエリは 8 セル（1823 KB）で、bbox は長岡市中心に揃えた。

| 取得元 | 小クエリ中央値 | 大クエリ中央値 | fixedWaitMs | lineSpeedBps |
|---|---|---|---|---|
| self (127.0.0.1:3001) | 129.9 ms | 173.1 ms | 122.5 | 288066419 |
| ext (overpass.openstreetmap.fr) | 1681.7 ms | 2474.1 ms | 1545.2 | 15700281 |

self は 10 回ずつ取得できた。
ext は外部ミラーが断続的に 405 を返したため有効サンプルが小 4 回・大 3 回で、
fixedWaitMs にはミラー側の待ち時間が乗っている。
self fetcher は小さいリクエストキューとインターネットを経由しない転送を表す。
self 担当範囲はセル番号で lat 1-4・lng 0-4 とし、フィクスチャの端で丸める。
実ネットワークを使わないため、取得時間の揺れはキャッシュと重複排除の差として読める。

## 遅延付き TableCache で低速層を再現する

本番の `getOsmFsCache` は `TableCache`（1024 セル）の下にあるため、
8 セル・1 プロセスの bench ではほとんど到達しない。
合成セルのファイル読み込みは 0.036ms で、200ms の固定待ちに対して差がノイズに埋もれる。
そこで bench では高速 `TableCache` を 4 セルに絞り、
その下に 16 セルで read 2ms・save 3ms の固定遅延を挟む `TableCache` を置く。
Node のタイマーは 1ms 未満を 1ms に丸めるため、2〜3ms を採用した。
遅延は `total` に現れ、キャッシュの `user` / `sys` は実コードのまま測れる。

## 測定項目 ID を一元管理しない

ID は `{シナリオ}/{取得}` の文字列で、型と実行時の検証はそのまま受け流す。
組み立ては `run.ts` の `stageId()` 1 箇所だけに置く。
3 つの取得範囲は `osm-cache.ts` の `SEARCH_RANGES` 1 箇所で定義する。

ID の一覧表を持つと、取得範囲を追加するたびに段の一覧を
2 箇所直す必要が増えて破綻する。
段の名前を変えると JSON のキーが変わるので、出力を見たときに変更に気づける。
typo の検出はコンパイルではなく、出力の読み合わせに任せる。

## フィクスチャは実規模の 8 セルをリポジトリに固定する

`bench/fixture/` に長岡市中心 4×4 = 16 セルの実データを置く。
3 取得範囲の和集合は 14 セルで、残り 2 セルを含めて格子を揃えている。
合計約 2.8MB で、試験 VM の Overpass 応答（小 268KB・大 1823KB）と同じ規模になる。
これにより Overpass や `OSM_CACHE_DIR` の準備なしで bench を再現できる。
セル名と中身の形式は本番キャッシュと揃え、`OSM_CACHE_DIR` で差し替えられるようにする。
`bench/scripts/fetch-fixture.ts` は別キャッシュを更新するときだけ使う。

## pnpm check に bench を含める

`bench/**/*.ts` は `jsconfig.json` の `include` に入れて型検査の対象にしている。
`include` を自前で書くと `.svelte-kit/tsconfig.json` の include は効かないため、
`.svelte-kit/ambient.d.ts` ほか必要な型定義を列挙している。