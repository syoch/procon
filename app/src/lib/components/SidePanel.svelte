<script lang="ts">
	import { fade } from "svelte/transition";
	import BackButton from "./figma/BackButton.svelte";
	import WideNaviLogo from "./figma/WideNaviLogo.svelte";
	import SpeedSafetySlider from "$lib/components/SpeedSafetySlider.svelte";
	import { formatDuration } from "$lib/utils/duration";
	import VehicleSelect from "$lib/components/figma/VehicleSelect.svelte";
	import GreenButton from "$lib/components/figma/GreenButton.svelte";
	import SearchField from "$lib/components/figma/SearchField.svelte";
	import Navigation from "$lib/navigation/Navigation.svelte";
	import { MainAppContext } from "$lib/app_state.svelte";
	import type { WidthCoverage } from "$lib/road_width";

	let {
		onback,
		startSearch,
		speedSafety,
		totalDistance,
		totalTime,
		researchWithNewBalance,
		showSliders,
		informationGraph,
		widthCoverage,
		scoreSliders,
	}: {
		onback: (e: MouseEvent) => void;
		startSearch: (e: MouseEvent) => void;
		speedSafety: number;
		totalDistance?: number;
		totalTime?: number;
		researchWithNewBalance: () => void;
		showSliders: boolean;
		informationGraph: App.InformationGraph | null;
		widthCoverage?: WidthCoverage;
		scoreSliders: () => any;
	} = $props();

	const ctx = MainAppContext.getInstance();
</script>

<div class="panel">
	<div class="header">
		<div class="logo" transition:fade={{ duration: 140 }}><WideNaviLogo /></div>

		<div class="back-layer">
			<BackButton onclick={onback} />
		</div>
	</div>

	{#if ctx.state.appState === "menu-detail"}
		<div transition:fade={{ duration: 140 }} style="margin-bottom: 24px;">
			<SearchField placeholder="始点を入力" target="begin" />
		</div>
		<div transition:fade={{ duration: 140 }} style="margin-bottom: 64px;">
			<SearchField placeholder="終点を入力" target="end" />
		</div>

		<div
			style="margin-bottom: 48px; display: flex;"
			transition:fade={{ duration: 140 }}
		>
			<div transition:fade={{ duration: 140 }}>
				<VehicleSelect />
			</div>
			<div style="margin-left: auto;">
				<GreenButton label="検索" width={60} onclick={startSearch} />
			</div>
		</div>
		<div style="margin-bottom: 24px;" transition:fade={{ duration: 140 }}>
			<SpeedSafetySlider bind:value={speedSafety} />
		</div>
		{@render scoreSliders()}
	{:else}
		<div class="item location" style="height: 124px;">
			<span>始点</span><br />
			<span style="white-space: nowrap; padding-left: 12px;">
				{ctx.state.begin.query}
			</span><br />
			<span class="addr-scroll" style="padding-left: 12px;">
				{ctx.state.begin.displayName ?? ""}
			</span>
		</div>

		<div class="item location" style="height: 124px;">
			<span>終点</span><br />
			<span style="white-space: nowrap; padding-left: 12px;">
				{ctx.state.end.query}
			</span><br />
			<span class="addr-scroll" style="padding-left: 12px;">
				{ctx.state.end.displayName ?? ""}
			</span>
		</div>

		<div class="item">
			<span style="white-space: nowrap;">
				総走行距離: {((totalDistance ?? 0) / 1000).toFixed(2)} km
			</span><br />
			<!-- <span style="white-space: nowrap;">
					総通過交差点数: {totalIntersections ?? 0} 個
				</span><br /> -->
			{#if totalTime != null}
				<span style="white-space: nowrap;">
					所要時間の目安: {formatDuration(totalTime)}
					<span class="summary-note">(信号・渋滞を除く)</span>
				</span>
			{/if}
			<br />
		</div>

		<div
			style="display: flex; padding: 0 16px; margin-top: 8px; margin-bottom: 16px;"
			transition:fade={{ duration: 140 }}
		>
			<div transition:fade={{ duration: 140 }}>
				<VehicleSelect />
			</div>
			<div style="flex: 0 0 36px;"></div>
			<GreenButton label="検索" width={60} onclick={startSearch} />
		</div>

		<div style="margin-bottom: 16px;">
			<SpeedSafetySlider
				bind:value={speedSafety}
				onchange={researchWithNewBalance}
			/>
		</div>

		<div style="display: flex; vertical-align: middle; margin-bottom: 24px;">
			<button
				type="button"
				class="slider-toggle"
				onclick={() => (showSliders = !showSliders)}
			>
				{showSliders ? "▲ スコア調整を閉じる" : "▼ スコアを調整する"}
			</button>

			{#if widthCoverage && widthCoverage.ratio !== null}
				<span
					class="summary-note"
					style="white-space: nowrap; margin-left: auto;"
					title="経路の {widthCoverage.total} 区間のうち {widthCoverage.known} 区間で、国土地理院の幅員データが対応付いています。割合が低いほど、道幅による判定が効く区間が少なくなります。"
				>
					幅員データ: 経路の {Math.round(widthCoverage.ratio * 100)}%
				</span>
			{/if}
		</div>

		{#if showSliders}
			{@render scoreSliders()}
		{:else if informationGraph && informationGraph.type && informationGraph.type.length > 0}
			<Navigation
				begin={ctx.state.begin.query}
				end={ctx.state.end.query}
				{informationGraph}
			/>
		{:else}
			<div class="summary-note" style="text-align: center; margin-top: 32px;">
				経路案内はありません。
			</div>
		{/if}
	{/if}
</div>

<style>
	.panel {
		position: relative;
		width: var(--wn-panel-width);
		height: var(--wn-panel-height);
		background: var(--wn-white);
		box-shadow: var(--wn-shadow);
		overflow: hidden;
		padding: 8px 16px 0 16px;
		box-sizing: border-box;

		display: flex;
		flex-direction: column;
	}

	.header {
		width: 100%;
		box-sizing: border-box;
		padding-bottom: 16px;
	}

	.logo {
		float: left;
	}

	.back-layer {
		width: 64px;
		height: 64px;
		margin-left: auto;
		vertical-align: middle;
	}

	div.item {
		margin: 0px;

		padding-bottom: 8px;
		margin-bottom: 16px;
		border-bottom: 1px solid var(--wn-divider);
	}

	div.location {
		position: relative;
	}

	span.addr-scroll {
		width: 100%;
		font-size: 14px;
		line-height: 1.4;

		display: block;
		position: absolute;
		bottom: 0;

		/* 2 行を超過した分をスクロール領域に閉じ込める */
		max-height: 2.8em;
		overflow-y: auto;
		overflow-wrap: anywhere;
		overscroll-behavior: contain;
		scrollbar-width: thin;
	}

	/* 結果画面の補足 (所要時間のただし書き、幅員データの網羅率) */
	.summary-note {
		font-size: 12px;
		color: var(--wn-spinner-gray);
	}
	.slider-toggle {
		background: #f0f0f0;
		border: 1px solid #ccc;
		padding: 4px 10px;
		border-radius: 4px;
		cursor: pointer;
		font-size: 12px;
	}
</style>
