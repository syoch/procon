<script lang="ts">
	import { fade } from "svelte/transition";

	import { formatDuration } from "$lib/utils/duration";
	import type { WidthCoverage } from "$lib/road_width";
	import { MainAppContext } from "$lib/app_state.svelte";

	import BackButton from "$lib/components/BackButton.svelte";
	import WideNaviLogo from "$lib/components/WideNaviLogo.svelte";
	import GreenButton from "$lib/components/GreenButton.svelte";
	import Navigation from "$lib/navigation/Navigation.svelte";

	import VehicleSelect from "./VehicleSelect.svelte";
	import SearchField from "./SearchField.svelte";
	import SpeedSafetySlider from "./SpeedSafetySlider.svelte";
	import AvoidOptions from "./AvoidOptions.svelte";
	import { AVOID_ITEMS, type Maneuvers } from "$lib/avoid";

	let {
		onback,
		startSearch,
		totalDistance,
		totalTime,
		researchWithNewBalance,
		informationGraph,
		widthCoverage,
		maneuvers,
	}: {
		onback: (e: MouseEvent) => void;
		startSearch: (e: MouseEvent) => void;
		totalDistance?: number;
		totalTime?: number;
		researchWithNewBalance: () => void;
		informationGraph: App.InformationGraph | null;
		widthCoverage?: WidthCoverage;
		maneuvers?: Maneuvers;
	} = $props();

	const ctx = MainAppContext.getInstance();

	let showSliders = $state(false);

	/** 「避けたいもの」の欄でチェックされている項目 (value の配列)。アプリの状態 (ctx.state.avoid) から作る */
	function getAvoidList(): string[] {
		return AVOID_ITEMS.filter((item) => ctx.state.avoid[item]);
	}
	/** 欄でチェックが変わったら状態に書き、検索に渡す (結果画面ではすぐ探し直す) */
	function setAvoidList(list: string[]) {
		ctx.state.avoid = {
			turn: list.includes("turn"),
			signal: list.includes("signal"),
			stop: list.includes("stop"),
		};
		researchWithNewBalance();
	}
</script>

{#snippet scoreSliders()}
	<div
		class="slider-group"
		class:slider-popover={ctx.state.appState === "menu-result"}
	>
		<label for="slider1">
			混在スコア: {(ctx.state.mixScoreWeight * 100).toFixed(0)}
		</label>
		<input
			type="range"
			min="0"
			max="1"
			step="0.01"
			id="slider1"
			bind:value={ctx.state.mixScoreWeight}
			class="custom-slider"
		/>
		<label for="slider2">
			視界(曲率)スコア: {(ctx.state.viewScoreWeight * 100).toFixed(0)}
		</label>
		<input
			type="range"
			min="0"
			max="1"
			step="0.01"
			id="slider2"
			bind:value={ctx.state.viewScoreWeight}
			class="custom-slider"
		/>
		<label for="slider3">
			幅員スコア: {(ctx.state.widthScoreWeight * 100).toFixed(0)}
		</label>
		<input
			type="range"
			min="0"
			max="1"
			step="0.01"
			id="slider3"
			bind:value={ctx.state.widthScoreWeight}
			class="custom-slider"
		/>
	</div>
{/snippet}

<div
	class="panel"
	class:panel-scroll={ctx.state.appState === "menu-detail"}
>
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
			<SpeedSafetySlider />
		</div>
		{@render scoreSliders()}
		<div class="avoid-layer" transition:fade={{ duration: 140 }}>
			<AvoidOptions bind:selected={getAvoidList, setAvoidList} />
			{#if ctx.searchMode === "truck"}
				<p class="avoid-note">大型トラックは、この設定と関係なく右折を自動で避けます。</p>
			{/if}
		</div>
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
			{#if maneuvers}
				<br />
				<span class="summary-note" style="white-space: nowrap;">
					右左折 {maneuvers.turns} 回 (うち右折 {maneuvers.rightTurns} 回)・信号 {maneuvers.signals} か所・一時停止 {maneuvers.stops} か所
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
			<GreenButton
				label="検索"
				width={60}
				onclick={(e) => {
					showSliders = false;
					startSearch(e);
				}}
			/>
		</div>

		<div style="margin-bottom: 16px;">
			<SpeedSafetySlider onchange={researchWithNewBalance} />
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
			<!-- スライダーとチェックボックスをまとめて、ホイールでスクロールできる枠に入れる -->
			<div class="result-adjust">
				{@render scoreSliders()}
				<div class="avoid-layer">
					<AvoidOptions bind:selected={getAvoidList, setAvoidList} />
					{#if ctx.searchMode === "truck"}
						<p class="avoid-note">大型トラックは、この設定と関係なく右折を自動で避けます。</p>
					{/if}
				</div>
			</div>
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

	/* 検索前の画面は項目が多いので、パネル全体をホイールでスクロールできるようにする。
	   結果画面は Navigation が自分でスクロールするので対象外 */
	.panel-scroll {
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-width: thin;
	}

	.panel-scroll > :global(*) {
		flex-shrink: 0;
	}

	.avoid-layer {
		margin-top: 24px;
		padding-bottom: 32px;
	}

	.avoid-note {
		margin: 12px 0 0;
		font-size: 12px;
		color: var(--wn-spinner-gray);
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
		flex-shrink: 0;
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
	}

	.custom-slider {
	accent-color: var(--wn-green);
	}

	/* 結果画面でスコア調整を開いたときの枠。パネルの残りの高さを使い、はみ出す分はスクロールにする */
	.result-adjust {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-width: thin;
	}
</style>