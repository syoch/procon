import { join } from "path";
import { randomUUID } from "crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "fs/promises";
import { existsSync } from "fs";
import type { CacheManager } from ".";

/** Windows は同じセルへの並行 rename で一時的に EPERM を返す。待機して再試行する */
const RENAME_EPERM_MAX_RETRY = 5;
const RENAME_EPERM_BASE_DELAY_MS = 10;

function isEPERM(e: unknown): boolean {
  return (e as { code?: string }).code === "EPERM";
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      if (attempt >= RENAME_EPERM_MAX_RETRY || isEPERM(e) === false) {
        throw e;
      }
      await new Promise((resolve) => setTimeout(resolve, RENAME_EPERM_BASE_DELAY_MS * 2 ** attempt));
    }
  }
}

const TEMP_FILE_RE = /\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i;

export type CachedEntry<Query> = { query: Query; fetchedAt: number; };

export class FSCacheManager<Query, Data> implements CacheManager<Query, Data> {
  constructor(
    private cacheDir: () => string,
    private encodeFilename: (query: Query) => string,
    private decodeFilename: (fileName: string) => Query | null,
    private validateData: (data: unknown) => data is Data
  ) { }

  async save(bound: Query, map: Data) {
    const CACHE_DIR = this.cacheDir();
    if (existsSync(CACHE_DIR) === false) {
      await mkdir(CACHE_DIR, { recursive: true });
    }

    const base = this.encodeFilename(bound).replace(/\.json$/, "");
    // 一意な名前 → rename の atomic で中断されても本番ファイルは壊れない。
    // 共有名にすると非同期 I/O が交錯して内容が混ざる
    const tmpFileName = join(CACHE_DIR, `${base}.${randomUUID()}.json`);
    try {
      await writeFile(tmpFileName, JSON.stringify(map));
      await renameWithRetry(tmpFileName, join(CACHE_DIR, `${base}.json`));
    } catch (e) {
      await rm(tmpFileName, { force: true }).catch(() => { }); // 掃除が失敗しても原因を隠さない
      throw e;
    }
  }

  async read(bound: Query): Promise<Data | null> {
    try {
      const CACHE_DIR = this.cacheDir();

      const fileName = join(CACHE_DIR, this.encodeFilename(bound));
      const content = (await readFile(fileName)).toString();
      const mapData: unknown = JSON.parse(content);

      // 壊れたデータだけを弾く。
      if (!this.validateData(mapData)) {
        return null;
      }

      return mapData;
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") {
        return null;
      } else if (e instanceof SyntaxError) {
        console.warn(`OSM キャッシュが破損してます: ${this.encodeFilename(bound)}`, e);
        return null;
      } else {
        throw e;
      }
    }
  }

  /**
 * 取得時刻はファイル mtime で持つ。`App.OSMData` に埋め込むと
 * trimOSMData が `{ elements: [] }` を作り直すときに失われるため。
 */
  async listCaches(): Promise<CachedEntry<Query>[]> {
    const CACHE_DIR = this.cacheDir();

    let fileNames: string[];
    try {
      fileNames = await readdir(CACHE_DIR);
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") {
        return [];
      }
      throw e;
    }

    const cells: CachedEntry<Query>[] = [];
    const undecodable: string[] = [];
    for (const fileName of fileNames) {
      const query = this.decodeFilename(fileName);
      if (!query) {
        // 一時ファイルは日常的に混ざる。それ以外は書式が変わった可能性があり、
        // 無音で無視するとキャッシュ全体が更新対象から消えたまま気づけない
        if (!TEMP_FILE_RE.test(fileName)) undecodable.push(fileName);
        continue;
      }
      try {
        const fileStat = await stat(join(CACHE_DIR, fileName));
        cells.push({ query, fetchedAt: fileStat.mtimeMs });
      } catch (e) {
        if ((e as { code?: string }).code !== "ENOENT") { // 列挙中に消えたものは無視
          throw e;
        }
      }
    }
    if (undecodable.length > 0) {
      console.warn(`復元できないキャッシュファイルが ${undecodable.length} 件ありました (更新対象から除外されます): ${undecodable.slice(0, 5).join(", ")}`);
    }
    return cells;
  }

  async cleanupStaleTempFiles(olderThanMs = 3600_000): Promise<number> {
    const CACHE_DIR = this.cacheDir();

    let fileNames: string[];
    try {
      fileNames = await readdir(CACHE_DIR);
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") {
        return 0;
      }
      throw e;
    }

    const cutoff = Date.now() - olderThanMs;
    let removed = 0;
    for (const fileName of fileNames) {
      if (!TEMP_FILE_RE.test(fileName)) continue;
      const filePath = join(CACHE_DIR, fileName);
      try {
        const fileStat = await stat(filePath);
        if (fileStat.mtimeMs >= cutoff) continue; // 実行中の書き込みかもしれない
        await rm(filePath, { force: true });
        removed += 1;
      } catch (e) {
        if ((e as { code?: string }).code !== "ENOENT") {
          throw e;
        }
      }
    }
    if (removed > 0) {
      console.warn(`OSM キャッシュの一時ファイルを ${removed} 件削除しました`);
    }
    return removed;
  }
}