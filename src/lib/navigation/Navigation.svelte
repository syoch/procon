<script lang="ts">
  import straightLogo from "$lib/assets/straight-logo.svg";
  import turnrightLogo from "$lib/assets/turnright-logo.svg";
  import turnleftLogo from "$lib/assets/turnleft-logo.svg";
  import startpointLogo from "$lib/assets/startpoint-logo.svg";
  import finishpointLogo from "$lib/assets/finishpoint-logo.svg";
  import uturnLogo from "$lib/assets/Uturn-logo.svg";
  import { calculateSteps } from "$lib/navigation";

  const {
    begin,
    informationGraph,
    end,
  }: {
    begin: string;
    informationGraph: App.InformationGraph;
    end: string;
  } = $props();

  const steps = $derived(calculateSteps(informationGraph));
</script>

<div class="text-title">経路案内</div>
<div class="route-scroll-container">
  <!-- 開始地点 -->
  <div class="route-row">
    <img src={startpointLogo} alt="" />
    <div class="route-info">
      <div class="text-title">始点</div>
      <div class="text-sub">{begin}</div>
    </div>
  </div>

  <!-- まとめたステップをループして表示 -->
  {#each steps as step}
    <div class="route-row">
      <img
        src={step.type === "right"
          ? turnrightLogo
          : step.type === "left"
            ? turnleftLogo
            : step.type === "uturn"
              ? uturnLogo
              : straightLogo}
        alt={step.type}
      />

      <div class="route-info">
        <div class="text-title">
          {#if step.type === "straight"}
            {step.distance}m道なり
          {:else if step.type === "finish"}
            {step.distance}m道なり
          {:else if step.type === "right"}
            {step.cross}個目の交差点を右折
          {:else if step.type === "left"}
            {step.cross}個目の交差点を左折
          {:else if step.type === "uturn"}
            {step.cross}個目の交差点をUターン
          {/if}
        </div>

        <!--後で道路名を表示させるかも-->
        <div class="text-sub">
          {#if step.type === "straight"}
            {step.name}
          {:else if step.type === "finish"}
            {step.name}
          {/if}

          {#if (step.type === "right" || step.type === "left") && step.nextname !== ""}
            {step.nextname}へ
          {/if}
        </div>
      </div>
    </div>
  {/each}

  <!-- 終点 -->
  <div class="route-row">
    <img src={finishpointLogo} alt="終点" />
    <div class="route-info">
      <div class="text-title">終点</div>
      <div class="text-sub">{end}</div>
    </div>
  </div>
</div>

<style>
  /*経路探索結果のスクロール可能なコンテナ*/
  .route-scroll-container {
    flex: 1;
    width: 95%;
    overflow-y: scroll;
    overflow-x: hidden;
  }

  .route-scroll-container::-webkit-scrollbar {
    width: 6px;
  }
  .route-scroll-container::-webkit-scrollbar-thumb {
    background: rgba(0, 0, 0, 0.2);
    border-radius: 3px;
  }

  .route-row {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 12px 16px;
    background-color: var(--wn-white);
    border-bottom: 1px solid var(--wn-spinner-gray);
  }

  .route-info {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .text-title {
    font-size: 20px;
    font-weight: 500;
    color: var(--wn-ink);
  }

  .text-sub {
    font-size: 16px;
    color: var(--wn-spinner-gray);
  }
</style>
