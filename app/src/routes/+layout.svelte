<script>
	import favicon from "$lib/assets/favicon.svg";
	import "leaflet/dist/leaflet.css";
	import "svelte-material-ui/bare.css";

	import L from "leaflet";

	import markerIcon2x from "leaflet/dist/images/marker-icon-2x.png";
	import markerIcon from "leaflet/dist/images/marker-icon.png";
	import markerShadow from "leaflet/dist/images/marker-shadow.png";

	let { children } = $props();

	L.Icon.Default.mergeOptions({
		iconUrl: markerIcon,
		iconRetinaUrl: markerIcon2x,
		shadowUrl: markerShadow,
	});
	// Leaflet の Icon.Default は imagePath を画像 URL の前に無条件で付ける。
	// Vite は小さな画像を data URI にインライン化するので、imagePath が付くと
	// "https://<host>data:image/png;base64,..." のような壊れた URL になる。
	// 空文字にすると前置されない (typeof が string なので自動検出も走らない)。
	L.Icon.Default.imagePath = "";
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

{@render children()}

<style>
	@import url("https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@100..900&display=swap");

	:global(body) {
		font-family: "Noto Sans JP", sans-serif;
	}
	:global(html),
	:global(body) {
		margin: 0;
		padding: 0;
		width: 100%;
		height: 100%;
	}

	/* WideNavi デザイントークン (Figma「プロコン (コピー)」より抽出) */
	:root {
		/* 色 */
		--wn-green: #609382; /* アクセント / 検索・再検索ボタン */
		--wn-green-dark: #406357; /* 緑ボタンの枠線 */
		--wn-ink: #4b4b4b; /* アイコン・本文 */
		--wn-logo-dark: #4e4b63; /* ロゴ "Wide" */
		--wn-orange: #e5a422; /* ロゴのドット */
		--wn-white: #ffffff;
		--wn-placeholder: #8f8f8f; /* プレースホルダ・入力枠 */
		--wn-caret: #b9b9b9; /* セレクトの矢印 */
		--wn-divider: #8f8f8f; /* 区切り線 */

		/* 検索中オーバーレイ */
		--wn-scrim: rgba(255, 255, 255, 0.3);

		/* スピナー */
		--wn-spinner-green: #304b42;
		--wn-spinner-gray: #808080;

		/* エフェクト */
		--wn-shadow: 4px 4px 4px rgba(0, 0, 0, 0.25);

		/* タイポグラフィ */
		--wn-font: "Noto Sans JP", sans-serif;

		/* レイアウト (Figma パネル幅 398 / 高さは画面いっぱい) */
		--wn-panel-width: 400px;
		--wn-panel-height: 100dvh;
		--wn-panel-left: 0px;
		--wn-panel-top: 0px;
	}
</style>
