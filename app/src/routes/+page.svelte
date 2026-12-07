<script lang="ts">
	import L from "leaflet";
	import { fade, fly } from "svelte/transition";
	import { cubicOut, backOut } from "svelte/easing";

	import MapViewer from "$lib/components/MapViewer.svelte";
	import type { SharpTurn } from "$lib/sharp_turn";
	import type { PathFindResult } from "$lib/api/path-find";
	import type { WidthCoverage } from "$lib/road_width";

	import { SPEED_SAFETY_CENTER, sliderToLambda } from "$lib/speed_safety";
	import { createLatestGuard } from "$lib/utils/latest";
	import DetailButton from "$lib/components/figma/DetailButton.svelte";
	import DetailPanel from "$lib/components/SidePanel.svelte";
	import TitleScreen from "$lib/components/figma/TitleScreen.svelte";
	import SearchingOverlay from "$lib/components/figma/SearchingOverlay.svelte";
	import widenaviLogo from "$lib/assets/widenavi-logo.svg";

	import { MainAppContext, type ParameterVariant } from "$lib/app_state.svelte";
	import { SelectMarker } from "$lib/utils/selectMarker.svelte";
	import { MODE_IDS, MODE_PROFILES } from "$lib/mode_profiles";
	import { debounce } from "$lib/utils/debounce";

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
	const parameterVariants: ParameterVariant[] = MODE_IDS.map((mode) => ({
		name: MODE_PROFILES[mode].name,
		mode,
		...MODE_PROFILES[mode].defaultParameters,
	}));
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
		// 検索は先読みを待たない。未実行の先読みは捨て、実行中なら requireOSMData 側で 1 回にまとめる
		preloadAroundEndpoints.cancel();
		// 手動の検索が始まったら、待機中の探し直しは捨てる
		researchWithNewBalance.cancel();
		const isLatest = latestSearch.begin();
		showSliders = false;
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

		const totalSlider = slider1 + slider2 + slider3;

		const params: App.SearchParameters = {
			...ctx.searchParameters,
			lambda: sliderToLambda(speedSafety),
			mix_score_weight: totalSlider === 0 ? 0 : slider1 / totalSlider,
			view_score_weight: totalSlider === 0 ? 0 : slider2 / totalSlider,
			width_score_weight: totalSlider === 0 ? 0 : slider3 / totalSlider,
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
		const mode = ctx.searchMode;
		// 検索中はスピナーを出す。応答でもエラーでも finally で必ず消す
		isSearching = true;
		try {
			const res = await fetch("/api/path-find", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				// モードがあるプリセットは mode で (通れる道はサーバー側のモード定義で決まる)、
				// 無いプリセットは従来どおり wayHighway で探索する
				body: JSON.stringify(
					mode
						? { begin, end, parameters, mode }
						: {
								begin,
								end,
								parameters,
								wayHighway: [
									"motorway",
									"trunk",
									"primary",
									"secondary",
									"tertiary",
									"unclassified",
									"residential",
								],
							},
				),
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
		const timer = setTimeout(() => (ctx.state.booted = true), 1500);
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

	let showSliders = $state(false);
	/** /api/path-find の応答を待っている間 true。スピナーを出す */
	let isSearching = $state(false);
	//スライダー初期値
	let slider1 = $state(50);
	let slider2 = $state(50);
	let slider3 = $state(50);
	/** 速さ⇔安全スライダーの位置 (車種を変えても保つ) */
	let speedSafety = $state(SPEED_SAFETY_CENTER);
	$effect(() => {
		const params = ctx.state.parameterVariants[ctx.state.selectedVariantIndex];
		slider1 = params.mix_score_weight * 100;
		slider2 = params.view_score_weight * 100;
		slider3 = params.width_score_weight * 100;
	});
</script>

<MapViewer bind:map bind:pathResult {sharpTurns} {onClick}></MapViewer>

{#snippet scoreSliders()}
	<div
		class="slider-group"
		class:slider-popover={ctx.state.appState === "menu-result"}
	>
		<label for="slider1">混在スコア: {slider1}</label>
		<input
			type="range"
			min="0"
			max="100"
			id="slider1"
			bind:value={slider1}
			class="custom-slider"
		/>
		<label for="slider2">視界(曲率)スコア: {slider2}</label>
		<input
			type="range"
			min="0"
			max="100"
			id="slider2"
			bind:value={slider2}
			class="custom-slider"
		/>
		<label for="slider3">幅員スコア: {slider3}</label>
		<input
			type="range"
			min="0"
			max="100"
			id="slider3"
			bind:value={slider3}
			class="custom-slider"
		/>
	</div>
{/snippet}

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
			{speedSafety}
			{totalDistance}
			{totalTime}
			{researchWithNewBalance}
			{showSliders}
			{informationGraph}
			{widthCoverage}
			{scoreSliders}
		/>
	</div>
{:else if ctx.state.appState === "boot"}
	<button
		type="button"
		class="boot"
		aria-label="スキップ"
		in:fade={{ duration: 300 }}
		out:fade={{ duration: 500 }}
	>
		<TitleScreen />
		<img
			class="splash-logo"
			src={widenaviLogo}
			alt="Wide Navi"
			in:fly={{ delay: 500, y: -600, duration: 958, easing: backOut }}
		/>
	</button>
{/if}

{#if isSearching}
	<SearchingOverlay />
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

	.boot {
		position: fixed;
		inset: 0;
		z-index: 100;
		padding: 0;
		border: none;
		background: transparent;
		cursor: pointer;
	}

	.splash-logo {
		position: fixed;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: contain;
		pointer-events: none;
		z-index: 101;
	}

	/* スライダーグループのスタイル */
	.slider-group {
		display: flex;
		flex-direction: column; /* 縦向きに並べる */
		gap: 15px; /* スライダー同士の隙間をあける */
		padding: 15px;
		background: white;
		border-radius: 8px;
		z-index: 1000; /* 地図などの手前に表示させる */
	}

	.slider-popover {
		top: 575px; /* 開閉ボタン (542px) のすぐ下 */
		max-height: calc(
			100% - 590px
		); /* 低い画面では、はみ出さずスクロールにする */
		overflow-y: auto;
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
	}
</style>
