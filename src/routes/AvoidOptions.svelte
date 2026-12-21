<script lang="ts">
	// Figma「避けたいもの」パネル (v353_857) の実装。
	// チェックされた項目 (value: "signal" / "turn" / "stop") は SidePanel.svelte がアプリの状態 (ctx.state.avoid) に書き、
	// 経路探索のパラメータ (avoid) として渡す。考慮する項目の罰の秒数は avoid.ts

	type AvoidItem = { value: string; label: string };

	const items: AvoidItem[] = [
		{ value: "signal", label: "信号" },
		{ value: "turn", label: "交差点で曲がる" },
		{ value: "stop", label: "一時停止" },
	];

	let {
		selected = $bindable([]),
	}: {
		/** チェックされた項目の value の配列 */
		selected?: string[];
	} = $props();

	$effect(() => {
		console.debug("避けたいもの:", $state.snapshot(selected));
	});
</script>

<fieldset class="avoid">
	<legend class="title">避けたいもの</legend>

	{#each items as item (item.value)}
		<label class="item">
			<input
				type="checkbox"
				name="avoid"
				value={item.value}
				bind:group={selected}
			/>
			<span>{item.label}</span>
		</label>
	{/each}
</fieldset>

<style>
	.avoid {
		display: flex;
		flex-direction: column;
		gap: 12px;
		margin: 0;
		padding: 0 0 0 24px;
		border: none;
		font-family: var(--wn-font);
		color: var(--wn-ink);
	}

	.title {
		padding: 0;
		margin-bottom: 12px;
		margin-left: -24px;
		font-size: 20px;
	}

	.item {
		display: flex;
		align-items: center;
		gap: 16px;
		font-size: 20px;
		cursor: pointer;
	}

	.item input {
		width: 24px;
		height: 24px;
		margin: 0;
		accent-color: var(--wn-green);
		cursor: pointer;
	}
</style>