# WideNavi

## ビルド

```shell
nix build .#procon-server
```

## 開発サーバー (Linux)

自前 Overpass API を使う場合、以下のコマンドを先に実行しておく

```shell
export OSM_SELF_HOSTED_ENDPOINT=(セルフホストしてる Overpass API のエンドポイント)
export OSM_SELF_HOSTED_COVERAGE=(セルフホストしてる Overpass API のカバレッジ, min lat, min lon, max lat, max lon の順にカンマ区切りで指定)
```

Tracing を使う場合は以下のコマンドを先に実行しておく

```shell
export DATABASE_LOCATOR=(Tracing 等で使う sqlite データベースへのパス. ファイルが存在してなくても OK)
```

サーバーの起動は以下のコマンドで行う

```shell
export OVERPASS_ENDPOINT=(Overpass API のエンドポイント)
export OSM_CACHE_DIR=(キャッシュに使うディレクトリ)
pnpm run dev --port 10002 --host 0.0.0.0
```

## 開発サーバー (Windows, cmd.exe)

自前 Overpass API を使う場合、以下のコマンドを先に実行しておく

```shell
set OSM_SELF_HOSTED_ENDPOINT=(セルフホストしてる Overpass API のエンドポイント)
set OSM_SELF_HOSTED_COVERAGE=(セルフホストしてる Overpass API のカバレッジ, min lat, min lon, max lat, max lon の順にカンマ区切りで指定)
```

Tracing を使う場合は以下のコマンドを先に実行しておく

```shell
set DATABASE_LOCATOR=(Tracing 等で使う sqlite データベースへのパス. ファイルが存在してなくても OK)
```

サーバーの起動は以下のコマンドで行う

```shell
set OVERPASS_ENDPOINT=(Overpass API のエンドポイント)
set OSM_CACHE_DIR=(キャッシュに使うディレクトリ)
pnpm run dev --port 10002 --host 0.0.0.0
```
