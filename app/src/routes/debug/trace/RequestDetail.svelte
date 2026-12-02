<script lang="ts">
  import type { RequestRecord } from "$lib/tracing";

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
  const formatter = new Intl.NumberFormat("ja-JP");
</script>

{#snippet duration_us(duration?: number)}
  {#if duration === undefined}
    <span color="gray">N/A</span>
  {:else}
    {formatter.format(duration)} <span color="gray">μs</span>
  {/if}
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
      <th>wall</th>
      <th>user</th>
      <th>system</th>
      <th>percent</th>
    </tr>
  </thead>
  <tbody>
    {#each request.perf.entries as p}
      {let wallTime = p.endTime - p.startTime}
      {let percent = (wallTime / wholeTime) * 100}
      <tr>
        <td>{p.name}</td>
        <td>{@render duration_us(wallTime * 1000)}</td>
        <td>{@render duration_us(p.userDuration)}</td>
        <td>{@render duration_us(p.systemDuration)}</td>
        <td>{percent.toFixed(2)}%</td>
      </tr>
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
