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

{#if request.logs.length > 0}
  <table>
    <thead>
      <tr>
        <th>logged at</th>
        <th>log</th>
      </tr>
    </thead>
    <tbody>
      {#each request.logs as line}
        <tr>
          <td>{new Date(line.loggedAt).toISOString()}</td>
          <td>{line.log}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}
