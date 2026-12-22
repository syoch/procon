<script lang="ts">
  import L from "leaflet";
  import { fade, fly } from "svelte/transition";
  import { cubicOut, backOut } from "svelte/easing";

  import widenaviLogo from "$lib/assets/widenavi-logo.svg";

  import type { SharpTurn } from "$lib/sharp_turn";
  import type { PathFindResult } from "$lib/api/path-find";
  import type { WidthCoverage } from "$lib/road_width";
  import { sliderToLambda } from "$lib/speed_safety";
  import { createLatestGuard } from "$lib/utils/latest";
  import { MODE_IDS, MODE_PROFILES } from "$lib/mode_profiles";
  import type { ModeId } from "$lib/mode_rules";
  import { debounce } from "$lib/utils/debounce";
  import { MainAppContext, type ParameterVariant } from "$lib/app_state.svelte";

  import { SelectMarker } from "$lib/utils/selectMarker.svelte";
  import DetailButton from "$lib/components/DetailButton.svelte";
  import Spinner from "$lib/components/Spinner.svelte";

  import DetailPanel from "./SidePanel.svelte";
  import MapViewer from "./MapViewer.svelte";
    import type z from "zod";
    import type { pathFindReqSchema } from "./api/path-find/query";

  /** 端点の連続変更をまとめてから先読みを出すまでの待ち時間 [ms] */
  const PRELOAD_DEBOUNCE_MS = 400;
  /** 速さ⇔安全スライダーの連続操作をまとめてから探し直すまでの待ち時間 [ms] */
  const RESEARCH_DEBOUNCE_MS = 300;

  let map: L.Map | undefined = $state(undefined);
  let error: string | null = $state(null);
  let beginMarker: SelectMarker | null = $state(null);
  let endMarker: SelectMarker | null = $state(null);

  let pathResult: App.Coordinate[] = $state([]);
  let sharpTurns: SharpTurn[] = $state([]);
  let totalDistance = $state<number | undefined>(undefined);
  let totalIntersections = $state<number | undefined>(undefined);
  /** 想定の所要時間 [秒] (信号・渋滞を含まない。mode なしの検索では null) */
  let totalTime = $state<number | undefined>(undefined);
  /** 経路の区間のうち、幅員が分かっている区間の割合 */
  let widthCoverage = $state<WidthCoverage | undefined>(undefined);
  /** 手動・自動を問わず検索を実行済みか（$state ではない） */
  let hasSearched = false;
  /** 最後に始めた検索の応答だけを画面に反映するための目印（$state ではない） */
  const latestSearch = createLatestGuard();
  let informationGraph = $state<App.InformationGraph>({
    type: [],
    distance: [],
    tags: [],
    crossingRoadNames: [],
  });
  // 移動モード (徒歩・自転車・車・バイク・大型トラック) ごとのプリセット。
  // 表示名と重みは mode_profiles.ts を唯一の定義元とし、ここでは並べるだけにする
  const parameterVariants: (ParameterVariant & { mode: ModeId })[] = MODE_IDS.map(
    (mode) => ({
      name: MODE_PROFILES[mode].name,
      mode,
      ...MODE_PROFILES[mode].defaultParameters,
    }),
  );

  /** name / defaultParameters を除き、Set を配列にして送る */
  function requestProfile(mode: ModeId) {
    const { name: _name, defaultParameters: _defaultParameters, ...profile } = MODE_PROFILES[mode];
    return {
      ...profile,
      highways: [...profile.highways],
      pavedOnlyHighways: profile.pavedOnlyHighways
        ? [...profile.pavedOnlyHighways]
        : undefined,
      conditionalHighways: profile.conditionalHighways
        ? [...profile.conditionalHighways]
        : [],
    };
  }
  const locationProvider = async (q: string) => {
    const res = await fetch(`/api/location?q=${encodeURIComponent(q)}&limit=5`);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      candidates?: import("$lib/app_state.svelte").LocationCandidate[];
    };
    return data.candidates ?? [];
  };

  // 初期選択は「車」
  const ctx = MainAppContext.create(
    locationProvider,
    parameterVariants,
    MODE_IDS.indexOf("car"),
  );

  function onClick(lat: number, lng: number) {
    console.debug("Clicked at", lat, lng);
    if (!ctx.state.locationSelection) {
      return; // no selection mode
    }

    let locationState =
      ctx.state.locationSelection === "begin" ? ctx.state.begin : ctx.state.end;
    locationState.state = "confirmed";
    locationState.query = `${lat}, ${lng}`;
    locationState.displayName = undefined;
    ctx.state.setCoordinate(ctx.state.locationSelection, { lat, lng });
  }
  $effect(() => {
    const coordinate = ctx.state.coordinate("begin");
    if (coordinate) {
      beginMarker?.setCoordinate(coordinate);
    }
  });
  $effect(() => {
    const coordinate = ctx.state.coordinate("end");
    if (coordinate) {
      endMarker?.setCoordinate(coordinate);
    }
  });

  /**
   * 端点を設定してから検索が走るまでの間に、経路探索と同じ範囲を温める。
   * 閲覧中の pan/zoom では出さない。端点は連続で変わりうるのでデバウンスする。
   */
  const preloadAroundEndpoints = debounce(() => {
    const begin = ctx.state.coordinate("begin");
    const end = ctx.state.coordinate("end");
    if (!begin && !end) return;

    // 片方だけのときは、その端点の周辺だけを温める。null を送ると 400 になるため片方だけにする
    const payload = begin && end ? { begin, end } : { begin: begin ?? end };
    fetch("/api/preload-osm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).catch((e) => console.error("Error preloading map:", e));
  }, PRELOAD_DEBOUNCE_MS);

  $effect(() => {
    // 端点の変化を依存として読む。先読みの実行は debounce に任せる
    const begin = ctx.state.coordinate("begin");
    const end = ctx.state.coordinate("end");
    if (!begin && !end) return;

    preloadAroundEndpoints();
    // 破棄時に未実行の先読みタイマーを止める
    return () => preloadAroundEndpoints.cancel();
  });

  /** 結果画面で速さ⇔安全を動かしたとき、同じ始点・終点で探し直す */
  const researchWithNewBalance = debounce(() => {
    if (ctx.state.appState !== "menu-result") return;
    startSearch();
  }, RESEARCH_DEBOUNCE_MS);

  async function startSearch(): Promise<boolean> {
    const begin = ctx.state.coordinate("begin");
    const end = ctx.state.coordinate("end");
    if (!begin) {
      error = "始点が指定されていません";
      return false;
    }
    if (!end) {
      error = "終点が指定されていません";
      return false;
    }
    // 検索は先読みを待たない。未実行の先読みは捨て、実行中なら ongoingDedupedFetcher 側で 1 回にまとめる
    preloadAroundEndpoints.cancel();
    // 手動の検索が始まったら、待機中の探し直しは捨てる
    researchWithNewBalance.cancel();
    const isLatest = latestSearch.begin();
    error = null;
    hasSearched = true;
    pathResult = [];
    totalDistance = 0;
    totalIntersections = 0;
    totalTime = undefined;
    widthCoverage = undefined;
    sharpTurns = [];
    informationGraph = {
      type: [],
      distance: [],
      tags: [],
      crossingRoadNames: [],
    };

    const totalSlider =
      ctx.state.mixScoreWeight +
      ctx.state.viewScoreWeight +
      ctx.state.widthScoreWeight;

    const params: App.SearchParameters = {
      ...ctx.searchParameters,
      lambda: sliderToLambda(ctx.state.safetyWeight),
      mix_score_weight:
        totalSlider === 0 ? 0 : ctx.state.mixScoreWeight / totalSlider,
      view_score_weight:
        totalSlider === 0 ? 0 : ctx.state.viewScoreWeight / totalSlider,
      width_score_weight:
        totalSlider === 0 ? 0 : ctx.state.widthScoreWeight / totalSlider,
    };

    // 送るのは重みの数値だけ (プリセットの表示名などは含めない)
    const { lambda, mix_score_weight, view_score_weight, width_score_weight } =
      params;
    const parameters = {
      lambda,
      mix_score_weight,
      view_score_weight,
      width_score_weight,
    };
    const mode = parameterVariants[ctx.state.selectedVariantIndex]?.mode ?? "car";
    const profile = requestProfile(mode);
    const requestBody: z.input<typeof pathFindReqSchema> = { begin, end, parameters, profile };
    // 検索中はスピナーを出す。応答でもエラーでも finally で必ず消す
    isSearching = true;
    try {
      const res = await fetch("/api/path-find", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      });

      if (!res.ok) {
        if (!isLatest()) return true;
        // 上限超過などは応答の message をそのまま表示する
        const body: { message?: unknown } = await res.json().catch(() => ({}));
        error =
          typeof body.message === "string"
            ? body.message
            : `/api/path-find API エラー: ${res.status}`;
        return false;
      }

      try {
        const resObj: PathFindResult = await res.json();

        if (!resObj.found) {
          if (!isLatest()) return true;
          // 到達できない理由 (目的地の近くに通れる道が無い など) をそのまま表示する
          error = resObj.message ?? "経路が見つかりませんでした。";
          return false;
        }

        // 待っている間に次の検索が始まっていたら、この応答は反映しない (失敗ではないので true)
        if (!isLatest()) return true;
        pathResult = resObj.coords;
        totalDistance = resObj.totalDistance;
        totalIntersections = resObj.totalIntersections;
        totalTime = resObj.totalTime ?? undefined;
        widthCoverage = resObj.widthCoverage;
        sharpTurns = resObj.sharpTurns ?? [];
        informationGraph = resObj.infoGraph;
        ctx.state.appState = "menu-result";
      } catch (e) {
        if (!isLatest()) return true;
        error = "サーバー応答の読み取りエラーが発生しました";
        return false;
      }
      return true;
    } finally {
      if (isLatest()) {
        isSearching = false;
      }
    }
  }

  // 起動演出。
  $effect(() => {
    const timer = setTimeout(() => (ctx.state.booted = true), 1500 * 0);
    return () => clearTimeout(timer);
  });

  // Leaflet.Map オブジェクトが生成された後の処理
  $effect(() => {
    if (!map) return;

    beginMarker = new SelectMarker(map);
    endMarker = new SelectMarker(map);

    // 地図の viewpoint と URL の同期は状態モジュールが受け持つ
    const unbindMap = ctx.state.bindMap(map);
    return unbindMap;
  });

  /**
   * 共有リンク (v=menu-result) で開かれた場合は経路検索も実行する。
   * 経路そのものは URL に載せない（サイズが大きいため）ので、復元時に
   * 取り直す。地図データと起動演出の完了を待ってから実行する。
   */
  $effect(() => {
    if (!ctx.state.booted) return;
    if (ctx.state.appState !== "menu-result") return;
    if (hasSearched) return;

    (async () => {
      if (!(await startSearch())) {
        // 経路が出せない共有リンクでは詳細メニューへ戻す
        ctx.state.appState = "menu-detail";
      }
    })();
  });

  /** /api/path-find の応答を待っている間 true。スピナーを出す */
  let isSearching = $state(false);
</script>

<MapViewer bind:map bind:pathResult {sharpTurns} {onClick}></MapViewer>

{#if ctx.state.appState === "app"}
  <div class="menu-button" transition:fade={{ duration: 120 }}>
    <DetailButton onclick={() => (ctx.state.appState = "menu-detail")} />
  </div>
{:else if ctx.state.appState === "menu-detail" || ctx.state.appState === "menu-result"}
  <div
    class="panel-layer"
    in:fly={{ x: -398, duration: 300, easing: cubicOut }}
  >
    <DetailPanel
      onback={() => {
        ctx.state.appState =
          ctx.state.appState === "menu-result" ? "menu-detail" : "app";
      }}
      {startSearch}
      {totalDistance}
      {totalTime}
      {researchWithNewBalance}
      {informationGraph}
      {widthCoverage}
    />
  </div>
{:else if ctx.state.appState === "boot"}
  <div class="title-screen full-overlay" aria-hidden="true">
    <img
      class="splash-logo"
      src={widenaviLogo}
      alt="Wide Navi"
      in:fly={{ delay: 500, y: -600, duration: 958, easing: backOut }}
    />
  </div>
{/if}

{#if isSearching}
  <div class="searching-overlay full-overlay">
    <Spinner variant="gray" dotRadius={7.16} ringRadius={64} duration={800} />
  </div>
{/if}

{#if error}
  <div class="error-banner" transition:fade={{ duration: 150 }}>{error}</div>
{/if}

<style>
  .menu-button {
    position: fixed;
    top: 0;
    left: 0;
    z-index: 10;
  }

  .panel-layer {
    position: fixed;
    top: var(--wn-panel-top);
    left: var(--wn-panel-left);
    z-index: 20;
  }

  .error-banner {
    position: fixed;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 60;
    max-width: 70vw;
    padding: 8px 16px;
    border: 1px solid var(--wn-green-dark);
    border-radius: 4px;
    background: var(--wn-white);
    color: var(--wn-ink);
    font-family: var(--wn-font);
    font-size: 14px;
    box-shadow: var(--wn-shadow);
  }

  .full-overlay {
    position: fixed;
    inset: 0;
    z-index: 100;
  }

  .title-screen {
    background: var(--wn-green);
  }

  .searching-overlay {
    background: var(--wn-scrim);
    display: grid;
    place-items: center;
  }

  .splash-logo {
    object-fit: contain;
    pointer-events: none;
  }
</style>
