<script lang="ts">
  import type { PerfMeasurement, RequestRecord } from "$lib/tracing";

  let {
    request,
  }: {
    request: RequestRecord;
  } = $props();

  let wholeTime = $derived(request.perf.end - request.perf.start);
  let nonRecordTime = $derived(
    wholeTime -
      request.perf.entries.reduce(
        (acc, entry) => acc + (entry.endTime - entry.startTime),
        0,
      ),
  );
  const formatter = new Intl.NumberFormat("ja-JP", {
    maximumFractionDigits: 0,
  });

  let showAbsTiming = $state(false);

  // pathFind.ts が Tracing に残す経路の詳細 (path_detail.ts の formatPathDetailLines)。
  // 「path-edge {JSON}」「path-node {JSON}」の行は、ふつうのログとは分けて表にする
  type Row = Record<string, unknown>;
  const PATH_PREFIXES = { edge: "path-edge ", node: "path-node " } as const;

  function parseRow(log: string, prefix: string): Row | undefined {
    if (!log.startsWith(prefix)) return undefined;
    try {
      const value: unknown = JSON.parse(log.slice(prefix.length));
      return value !== null && typeof value === "object" ? (value as Row) : undefined;
    } catch {
      return undefined;
    }
  }

  /** 行に出てくる列名を、出現順に重複なく並べる */
  const columnsOf = (rows: Row[]) => [...new Set(rows.flatMap((row) => Object.keys(row)))];

  let pathEdges = $derived(
    request.logs.map((l) => parseRow(l.log, PATH_PREFIXES.edge)).filter((r) => r !== undefined),
  );
  let pathNodes = $derived(
    request.logs.map((l) => parseRow(l.log, PATH_PREFIXES.node)).filter((r) => r !== undefined),
  );
  /** 表にした行を除いた、ふつうのログ */
  let otherLogs = $derived(
    request.logs.filter(
      (l) => parseRow(l.log, PATH_PREFIXES.edge) === undefined && parseRow(l.log, PATH_PREFIXES.node) === undefined,
    ),
  );
</script>

{#snippet duration_us(duration?: number)}
  {#if duration === undefined}
    <span color="gray">N/A</span>
  {:else}
    {formatter.format(duration)} <span color="gray">μs</span>
  {/if}
{/snippet}

{#snippet timing(p: PerfMeasurement["entries"][number])}
  <tr>
    <td>{p.name}</td>
    {#if showAbsTiming}
      <td>{@render duration_us(p.startTime * 1000)}</td>
      <td>{@render duration_us(p.endTime * 1000)}</td>
    {/if}
    <td>{@render duration_us((p.endTime - p.startTime) * 1000)}</td>
    <td>{@render duration_us(p.userDuration)}</td>
    <td>{@render duration_us(p.systemDuration)}</td>
    <td>{(((p.endTime - p.startTime) / wholeTime) * 100).toFixed(2)}%</td>
  </tr>
{/snippet}

<table>
  <thead>
    <tr>
      <th>label</th>
      <th>value</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>Boot ID</td>
      <td>{request.bootId}</td>
    </tr>
    <tr>
      <td>Requested At</td>
      <td>{request.requestedAt}</td>
    </tr>
    <tr>
      <td>Whole time</td>
      <td>{@render duration_us(wholeTime * 1000)}</td>
    </tr>
    <tr>
      <td>Non-record time</td>
      <td>{@render duration_us(nonRecordTime * 1000)}</td>
    </tr>
  </tbody>
</table>

<table>
  <thead>
    <tr>
      <th>label</th>
      {#if showAbsTiming}
        <th>start</th>
        <th>end</th>
      {/if}
      <th>wall</th>
      <th>user</th>
      <th>system</th>
      <th>percent</th>
    </tr>
  </thead>
  <tbody>
    {#each request.perf.entries as p}
      {@render timing(p)}
    {/each}
  </tbody>
</table>

{#snippet rowsTable(title: string, rows: Row[])}
  {#if rows.length > 0}
    {let columns = columnsOf(rows)}
    <h3>{title} ({rows.length})</h3>
    <div class="scroll">
      <table>
        <thead>
          <tr>
            {#each columns as column}
              <th>{column}</th>
            {/each}
          </tr>
        </thead>
        <tbody>
          {#each rows as row}
            <tr>
              {#each columns as column}
                <td class:num={typeof row[column] === "number"}>{row[column] ?? "-"}</td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
{/snippet}

{@render rowsTable("経路の辺 (走行順)", pathEdges)}
{@render rowsTable("経路のノード (走行順)", pathNodes)}

{#if otherLogs.length > 0}
  <table>
    <thead>
      <tr>
        <th>logged at</th>
        <th>log</th>
      </tr>
    </thead>
    <tbody>
      {#each otherLogs as line}
        <tr>
          <td>{new Date(line.loggedAt).toISOString()}</td>
          <td>{line.log}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}

<style>
  .scroll {
    overflow-x: auto;
  }
  .scroll td,
  .scroll th {
    white-space: nowrap;
  }
  .num {
    text-align: right;
  }
</style>