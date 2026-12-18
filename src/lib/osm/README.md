# OSM Cache

OSM から取得した地図情報をキャッシュする仕組みです。
取得経路は検索経路 (`getOsmDataFetcher`) と、失効したキャッシュを更新する `refreshExpiredOSMCache` の 2 経路です。

## 検索経路

`createOsmDataFetcher` が fetcher を組み立てます。
経路は次の順です。

1. bbox を `divideBoundary` で 1/64° セルへ分けます
2. セルを `isSelfHostedBoundary` で自前と外部へ振り分けます
3. 自前担当のセルは `osmFetcher` で取得します
4. 外部担当のセルはキャッシュを読み、未キャッシュ分だけを取得します
5. 取得は `ongoingDedupedFetcher` でセル単位に共有します
6. 取得結果をセルへ分割してキャッシュへ保存します
7.  selfhost と外部の結果を `mergeOSMData` で結合します
8. bbox で `trimOSMData` して返します

壊れた JSON は新規とみなして取り直します。
取得結果の無いセルも空の OSMData として保存します。

セルは `OSM_CACHE_DIR/{minLat}-{minLng}-{maxLat}-{maxLng}.json` に 1 セル 1 ファイルで保存します。
`cache.ts` はメモリとファイルのキャッシュマネージャを個別に作ります。
2 層を並べるのは呼び出し側です。
メモリキャッシュ (`TableCache`) はセルを文字列キーで保持します。

## 層の構成

| 層 | 関数 | 担当 |
|---|---|---|
| endpoint | `osmFetcher(endpoint, maxCellLimit)` | 0 セルを空で返す。上限を確認し、矩形をまとめ、60 秒でタイムアウトする |
| 共有 | `ongoingDedupedFetcher` | 進行中の取得をセル単位で共有する |
| キャッシュ | `cachedArrayFetcher` | メモリとファイルのキャッシュを読む。未ヒット分を保存する |
| 振り分け | `switchFetcher` | カバレッジで自前と外部へ分ける |
| 変換 | `mapFetcher` | bbox をセルへ分け、結果を bbox で trim する |

自前の結果はキャッシュしません。
自前が失敗しても外部へ再送しません。
アプリと自前 Overpass は同じホストで動くためです。

セルの振り分けは座標で決めます。
空の応答では判定しません。
振り分けの詳細と環境変数は [`infra/README.md`](../../../infra/README.md#環境変数) を参照してください。

## 取得時刻と TTL

セルがいつ取得されたかは**ファイル mtime** で保持します。

`OSM_CACHE_TTL_DAYS` の解釈:

| 値                                           | 結果                 |
| -------------------------------------------- | -------------------- |
| 未設定・空文字                               | 30 日                |
| `0`                                          | 失効させない         |
| `30日` / `-0` / `1e301` などの解釈できない値 | 警告して 30 日に倒す |

`0` と不正値を区別するのは、不正値を「失効しない」側に倒すと
`OSM_CACHE_TTL_DAYS=30日` という打ち間違いで更新がログも残らず永久に止まるためです。
`1e301` は日数の値としては有限でもミリ秒に換算すると `Infinity` になるため、積も検証しています。

## `remark` による取得の失敗判定

Overpass はエラーを HTTP status で伝えず、`remark` として返します（status は 200 のまま）。
`osmFetcher` は `remark` があれば throw します。

このクエリは `out` 文が 2 つあるので、`out body` で way が写出された後に
`>` や 2 つ目の `out` が timeout / OOM になると、要素が一部だけ入ったまま `remark` が付きます。
実測でも `ways=7008 / nodes=0` + `remark` のような応答が得られます。

これを返すと欠けたデータがキャッシュに保存され、TTL が解けて不完全な地図が使われ続けます。
失敗として扱うのはこのためです。
応答全体に対する例外なので、セル単位のカウントにはしません。

## 一時ファイル

`save` は `{base}.{uuid}.json` に書いてから `rename` することで atomic に更新します。
プロセスが `rename` 前に死ぬ（SIGKILL / OOM）と一時ファイルが残ります。
更新ジョブの冒頭で **1 時間以上古いものだけ**削除します（削除件数は journal に出ます）。
`my-important-tmp.backup.json` のような無関係なファイルは消しません。

## 既知の制約

- **同時失効（thundering herd）**: セルは探索された時点で入るので TTL も一斉に満了します。
  猶予 30 日が経過すると全セルが同じ実行で失効し、1 クエリに大量の bbox 句が詰まります。
  1 回の更新で扱う失効セルは `MAX_OSM_CELLS` 枚までなので、残りは次回の実行に回します。
  上限値は実測ログで見直す余地があります
- **取得の待ち時間**: `osmFetcher` は 60 秒でタイムアウトします。
  クライアント側の時間予算は持っていません
- **レートリミットは未実装**: 同時接続数の制限・429 の待機・リトライはありません (Issue #116)
- **`remark` の付かない空応答は検出できません**: プロキシ異常などで空が来ると 30 日間そのままキャッシュされます
- **eviction（使われなくなったセルの削除）は未実装**: TTL は上書きのみです

## データフロー

```mermaid
flowchart TB
    Boundary["bbox (Boundary)"]
    Cells["divideBoundary (1/64° セル)"]
    Route{"カバレッジ内?"}
    Self["osmFetcher (自前)"]
    CacheRead["cachedArrayFetcher (read)"]
    Dedup{"進行中?"}
    External["osmFetcher (外部)"]
    CacheSave["splitOSMData → cache.save"]
    Merge["mergeOSMData"]
    Trim["trimOSMData"]
    Result["OSMData"]
    Refresh["refreshExpiredOSMCache (定期更新)"]
    RefreshSave["fsCache.save"]

    Boundary --> Cells --> Route
    Route -- 内 --> Self --> Merge
    Route -- 外 --> CacheRead --> Dedup
    Dedup -- join --> Merge
    Dedup -- missing --> External --> CacheSave --> Merge
    Merge --> Trim --> Result
    Refresh --> RefreshSave
```
