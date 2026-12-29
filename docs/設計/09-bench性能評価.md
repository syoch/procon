# bench 性能評価

## 概要

経路探索の所要時間を段ごとに測るための設計判断を記す。
使い方と測定項目の一覧は [`bench/README.md`](../../bench/README.md) に置く。

## Vite / SvelteKit を通さず esbuild でバンドルする

`bench` はアプリの TypeScript ソースを直接 import する。
`$lib` などのエイリアス解決が必要なので、`bench/build.mjs` が esbuild の alias を再現する。
`$env/dynamic/private` は `env-stub.ts` に差し替え、`process.env` から値を差し込めるようにする。
バンドル時に `minify` を外すのは、`node --cpu-prof` で関数名を読めるようにするため。

## 測定モードは car に固定する

経路探索の特性はモードで変わる。
bench はアプリの既定モード `car` を対象に測る。
固定モードは `bench/scenarios/pipeline.ts` の定数 1 箇所で決める。
モードの切り替えはこの定数の書き換えで行う。

## 測定項目 ID を一元管理しない

ID は `{シナリオ}/{段}` の文字列で、型と実行時の検証はそのまま受け流す。
組み立ては `run.ts` の `stageId()` 1 箇所だけに置く。
`pipeline` シナリオは固定モードで 1 個だけ作る。

ID の一覧表を持つと、シナリオを追加するたびに段の一覧を
2 箇所直す必要が増えて破綻する。
段の名前を変えると JSON のキーが変わるので、出力を見たときに変更に気づける。
typo の検出はコンパイルではなく、出力の読み合わせに任せる。

## 中央値と暖機を使う

CPU の負荷は一定ではないので、1 回の値ではなく暖機を除いた複数回の中央値を採用する。
`StageRecorder` が暖機ぶんを捨て、`median` / `min` / `max` / `iterations` / `total` にまとめる。
`min` と `max` の開きが大きい段は、GC や他プロセスの負荷の影響を示す。

## 基準測定は測定項目に含めない

`lib/reference.ts` はアプリに依存しない固定仕事量の整数演算を測る。
仕事量は `--iterations` と独立の固定値で、所要時間だけが実行環境の速さを反映する。
整数演算と固定長テーブルだけを使い、浮動小数点演算や大きな確保を混ぜない。
結果は `reference` として単独で出し、段の所要時間を読む前の目安にする。

## フィクスチャは本番キャッシュと共有する

`bench/scripts/fetch-fixture.ts` は本番と同じ `getOsmDataFetcher` を通してセルを取得する。
フィクスチャを別形式で持たないため、セル名と中身の形式は本番キャッシュと一致する。
`cache-read` シナリオはこのセルを実際に `read` する。
取得領域は長岡市中心の 8 セルに固定し、データ規模を揃える。

## pnpm check に bench を含める

`bench/**/*.ts` は `jsconfig.json` の `include` に入れて型検査の対象にしている。
`include` を自前で書くと `.svelte-kit/tsconfig.json` の include は効かないため、
`.svelte-kit/ambient.d.ts` ほか必要な型定義を列挙している。