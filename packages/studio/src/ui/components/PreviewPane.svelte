<script lang="ts">
type ViewportMode = "desktop" | "mobile";

interface Props {
	previewUrl: string | null;
	refreshKey: number;
	width: number;
	onwidthchange: (nextWidth: number) => void;
	onrefresh: () => void;
}

const { previewUrl, refreshKey, width, onwidthchange, onrefresh }: Props =
	$props();

const MIN_WIDTH = 320;

let viewport = $state<ViewportMode>("desktop");
let isResizing = $state(false);
let iframeLoading = $state(false);
let lastLoadedSrc = $state<string | null>(null);

const iframeSrc = $derived.by(() => {
	if (!previewUrl) {
		return null;
	}
	const separator = previewUrl.includes("?") ? "&" : "?";
	return `${previewUrl}${separator}_studio_ts=${refreshKey}`;
});

$effect(() => {
	if (iframeSrc && iframeSrc !== lastLoadedSrc) {
		iframeLoading = true;
	} else if (!iframeSrc) {
		iframeLoading = false;
	}
});

function handleIframeLoad() {
	lastLoadedSrc = iframeSrc;
	iframeLoading = false;
}

function startResize(event: PointerEvent) {
	event.preventDefault();
	isResizing = true;
	const startX = event.clientX;
	const startWidth = width;

	const handleMove = (moveEvent: PointerEvent) => {
		const delta = startX - moveEvent.clientX;
		const maxWidth = Math.max(MIN_WIDTH, Math.floor(window.innerWidth * 0.6));
		const clamped = Math.min(maxWidth, Math.max(MIN_WIDTH, startWidth + delta));
		onwidthchange(clamped);
	};

	const handleUp = () => {
		isResizing = false;
		window.removeEventListener("pointermove", handleMove);
		window.removeEventListener("pointerup", handleUp);
		window.removeEventListener("pointercancel", handleUp);
	};

	window.addEventListener("pointermove", handleMove);
	window.addEventListener("pointerup", handleUp);
	window.addEventListener("pointercancel", handleUp);
}
</script>

<section
	class="st-preview"
	style={`width: ${width}px;`}
	aria-label="Live preview"
>
	<div
		class="st-resize-handle"
		class:is-resizing={isResizing}
		role="separator"
		aria-orientation="vertical"
		aria-label="Resize preview pane"
		onpointerdown={startResize}
	></div>

	<div class="st-preview-toolbar">
		<div class="st-viewport-group" role="group" aria-label="Preview viewport width">
			<button
				type="button"
				class="st-vp-btn"
				class:is-active={viewport === "desktop"}
				aria-pressed={viewport === "desktop"}
				data-testid="studio-preview-desktop"
				title="Desktop width (100%)"
				onclick={() => {
					viewport = "desktop";
				}}
			>
				<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<rect x="1.75" y="2.75" width="12.5" height="8.5" rx="1.5" stroke="currentColor" stroke-width="1.3" />
					<path d="M5.5 13.25H10.5M8 11.25V13.25" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
				</svg>
				<span>Desktop</span>
			</button>
			<button
				type="button"
				class="st-vp-btn"
				class:is-active={viewport === "mobile"}
				aria-pressed={viewport === "mobile"}
				data-testid="studio-preview-mobile"
				title="Mobile width (390px)"
				onclick={() => {
					viewport = "mobile";
				}}
			>
				<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<rect x="4.25" y="1.75" width="7.5" height="12.5" rx="1.5" stroke="currentColor" stroke-width="1.3" />
					<path d="M7.25 11.75H8.75" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
				</svg>
				<span>Mobile</span>
			</button>
		</div>

		<div class="st-preview-url" title={previewUrl ?? "No preview URL"}>
			{previewUrl ?? "—"}
		</div>

		<div class="st-preview-actions">
			<button
				type="button"
				class="st-icon-btn"
				data-testid="studio-preview-refresh"
				title="Refresh preview"
				aria-label="Refresh preview"
				disabled={!previewUrl}
				onclick={onrefresh}
			>
				<svg
					class:is-spinning={iframeLoading}
					width="14"
					height="14"
					viewBox="0 0 16 16"
					fill="none"
					aria-hidden="true"
				>
					<path
						d="M13.25 8A5.25 5.25 0 1 1 11.7 4.25M13.25 2.75V5.5H10.5"
						stroke="currentColor"
						stroke-width="1.35"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
			</button>

			{#if previewUrl}
				<a
					class="st-icon-btn"
					href={previewUrl}
					target="_blank"
					rel="noopener noreferrer"
					data-testid="studio-preview-open"
					title="Open live page in new tab"
					aria-label="Open live page in new tab"
				>
					<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
						<path
							d="M9.5 2.75H13.25V6.5M13 3L7.5 8.5M11.75 9.25V12C11.75 12.69 11.19 13.25 10.5 13.25H4C3.31 13.25 2.75 12.69 2.75 12V5.5C2.75 4.81 3.31 4.25 4 4.25H6.75"
							stroke="currentColor"
							stroke-width="1.3"
							stroke-linecap="round"
							stroke-linejoin="round"
						/>
					</svg>
				</a>
			{/if}
		</div>
	</div>

	<div class="st-preview-body" class:is-mobile={viewport === "mobile"}>
		{#if iframeLoading}
			<div class="st-preview-loading" aria-live="polite">
				<span class="st-loading-bar"></span>
			</div>
		{/if}

		{#if isResizing}
			<div class="st-resize-shield" aria-hidden="true"></div>
		{/if}

		{#if iframeSrc}
			<div
				class="st-frame-shell"
				class:is-mobile={viewport === "mobile"}
			>
				<iframe
					class="st-iframe"
					data-testid="studio-preview-iframe"
					title="Live Astro preview"
					src={iframeSrc}
					onload={handleIframeLoad}
				></iframe>
			</div>
		{:else}
			<div class="st-preview-empty">
				<p class="st-preview-empty-title">No document selected</p>
				<p class="st-preview-empty-sub">
					Select or create an entry to preview its rendered Astro page.
				</p>
			</div>
		{/if}
	</div>
</section>

<style>
.st-preview {
	position: relative;
	height: 100%;
	min-width: 320px;
	max-width: 60vw;
	display: flex;
	flex-direction: column;
	background: var(--st-bg-subtle);
	border-left: 1px solid var(--st-border);
	flex-shrink: 0;
}

.st-resize-handle {
	position: absolute;
	left: -4px;
	top: 0;
	bottom: 0;
	width: 8px;
	cursor: col-resize;
	z-index: 15;
}

.st-resize-handle::after {
	content: "";
	position: absolute;
	left: 3px;
	top: 0;
	bottom: 0;
	width: 2px;
	background: transparent;
	transition: background-color 140ms ease;
}

.st-resize-handle:hover::after,
.st-resize-handle.is-resizing::after {
	background: var(--st-accent);
}

.st-preview-toolbar {
	height: 44px;
	padding: 0 10px;
	display: flex;
	align-items: center;
	gap: 8px;
	border-bottom: 1px solid var(--st-border);
	background: var(--st-surface);
	flex-shrink: 0;
}

.st-viewport-group {
	display: inline-flex;
	align-items: center;
	gap: 2px;
	padding: 2px;
	border-radius: var(--st-radius-sm);
	background: var(--st-bg-subtle);
	border: 1px solid var(--st-border);
	flex-shrink: 0;
}

.st-vp-btn {
	height: 22px;
	padding: 0 7px;
	border: none;
	border-radius: 3px;
	background: transparent;
	color: var(--st-text-muted);
	font-family: var(--st-font-sans);
	font-size: 11.5px;
	font-weight: 500;
	display: inline-flex;
	align-items: center;
	gap: 4px;
	cursor: pointer;
	transition: background-color 110ms ease, color 110ms ease;
}

.st-vp-btn:hover {
	color: var(--st-text);
}

.st-vp-btn.is-active {
	background: var(--st-surface);
	color: var(--st-text);
	box-shadow: var(--st-shadow-sm);
}

.st-preview-url {
	flex: 1;
	min-width: 0;
	height: 24px;
	padding: 0 8px;
	border-radius: var(--st-radius-sm);
	background: var(--st-bg-subtle);
	color: var(--st-text-muted);
	font-family: var(--st-font-mono);
	font-size: 11px;
	line-height: 24px;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}

.st-preview-actions {
	display: inline-flex;
	align-items: center;
	gap: 2px;
	flex-shrink: 0;
}

.st-icon-btn {
	width: 26px;
	height: 26px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-muted);
	text-decoration: none;
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	transition: background-color 110ms ease, color 110ms ease;
}

.st-icon-btn:hover:not(:disabled) {
	background: var(--st-bg-hover);
	color: var(--st-text);
}

.st-icon-btn:disabled {
	opacity: 0.45;
	cursor: not-allowed;
}

.is-spinning {
	animation: st-spin 850ms linear infinite;
}

@keyframes st-spin {
	from {
		transform: rotate(0deg);
	}
	to {
		transform: rotate(360deg);
	}
}

.st-preview-body {
	position: relative;
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
	overflow: hidden;
	background: var(--st-bg-subtle);
}

.st-preview-body.is-mobile {
	overflow: auto;
	padding: 16px 12px;
	align-items: center;
}

.st-preview-loading {
	position: absolute;
	top: 0;
	left: 0;
	right: 0;
	height: 2px;
	z-index: 10;
	overflow: hidden;
	background: var(--st-accent-soft);
}

.st-loading-bar {
	display: block;
	width: 38%;
	height: 100%;
	background: var(--st-accent);
	animation: st-indeterminate 1.1s ease-in-out infinite;
}

@keyframes st-indeterminate {
	0% {
		transform: translateX(-100%);
	}
	100% {
		transform: translateX(320%);
	}
}

.st-resize-shield {
	position: absolute;
	inset: 0;
	z-index: 12;
	cursor: col-resize;
}

.st-frame-shell {
	width: 100%;
	height: 100%;
	flex: 1;
	min-height: 0;
	background: var(--st-surface);
}

.st-frame-shell.is-mobile {
	width: 390px;
	max-width: 100%;
	min-height: 640px;
	height: 100%;
	border: 1px solid var(--st-border-strong);
	border-radius: 16px;
	box-shadow: var(--st-shadow-md);
	overflow: hidden;
	flex-shrink: 0;
}

.st-iframe {
	width: 100%;
	height: 100%;
	border: none;
	display: block;
	background: #ffffff;
}

.st-preview-empty {
	flex: 1;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	padding: 24px;
	text-align: center;
	gap: 6px;
}

.st-preview-empty-title {
	margin: 0;
	font-size: 13px;
	font-weight: 500;
	color: var(--st-text);
}

.st-preview-empty-sub {
	margin: 0;
	max-width: 240px;
	font-size: 12px;
	color: var(--st-text-muted);
	line-height: 1.5;
}
</style>
