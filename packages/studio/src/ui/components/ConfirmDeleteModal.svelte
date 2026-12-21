<script lang="ts">
import { tick } from "svelte";
import type { StudioItemSummary } from "../../types.ts";

interface Props {
	open: boolean;
	item: StudioItemSummary | null;
	descendantCount?: number;
	submitting?: boolean;
	error?: string | null;
	onclose: () => void;
	onconfirm: (deleteMedia: boolean) => void;
}

const {
	open,
	item,
	descendantCount = 0,
	submitting = false,
	error = null,
	onclose,
	onconfirm,
}: Props = $props();

let deleteMedia = $state(false);
let cancelBtnEl = $state<HTMLButtonElement | null>(null);

$effect(() => {
	if (open && item) {
		deleteMedia = false;
		void tick().then(() => {
			cancelBtnEl?.focus();
		});
	}
});

function handleBackdropClick(event: MouseEvent) {
	if (event.target === event.currentTarget && !submitting) {
		onclose();
	}
}

function handleKeydown(event: KeyboardEvent) {
	if (event.key === "Escape" && !submitting) {
		event.preventDefault();
		onclose();
	}
}
</script>

{#if open && item}
	<div
		class="st-modal-backdrop"
		role="presentation"
		onclick={handleBackdropClick}
		onkeydown={handleKeydown}
	>
		<div
			class="st-modal"
			role="dialog"
			aria-modal="true"
			aria-labelledby="st-delete-modal-title"
			data-testid="studio-delete-modal"
		>
			<div class="st-modal-header">
				<h2 id="st-delete-modal-title" class="st-modal-title">
					Delete "{item.title || item.slug}"?
				</h2>
				<button
					type="button"
					class="st-modal-close"
					aria-label="Close modal"
					disabled={submitting}
					onclick={onclose}
				>
					×
				</button>
			</div>

			<p class="st-modal-desc">
				This permanently removes the Markdown file from disk and cannot be undone.
			</p>

			<div class="st-file-box">
				<span class="st-file-badge">
					{item.isBundle ? "Bundle" : "File"}
				</span>
				<code class="st-file-path">{item.filePath}</code>
			</div>

			{#if descendantCount > 0}
				<div
					class="st-descendant-warning"
					role="alert"
					data-testid="studio-delete-descendants-warning"
				>
					Deleting this page will also delete its
					<strong>
						{descendantCount}
						{descendantCount === 1 ? "sub-page" : "sub-pages"}
					</strong>.
				</div>
			{/if}

			{#if item.isBundle}
				<p class="st-bundle-note">
					Because this is a Page Bundle, its folder and colocated images will also be removed.
				</p>
			{:else}
				<label class="st-checkbox-row">
					<input
						type="checkbox"
						data-testid="studio-delete-media-checkbox"
						bind:checked={deleteMedia}
						disabled={submitting}
					/>
					<span>
						Also delete associated files in
						<code>public/media/{item.collection}/{item.slug}/</code>
					</span>
				</label>
			{/if}

			{#if error}
				<div class="st-modal-error" role="alert" data-testid="studio-delete-error">
					{error}
				</div>
			{/if}

			<div class="st-modal-footer">
				<button
					type="button"
					class="st-btn-secondary"
					disabled={submitting}
					bind:this={cancelBtnEl}
					onclick={onclose}
				>
					Cancel
				</button>
				<button
					type="button"
					class="st-btn-danger"
					data-testid="studio-confirm-delete"
					disabled={submitting}
					onclick={() => onconfirm(deleteMedia)}
				>
					{submitting ? "Deleting..." : "Delete"}
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
.st-modal-backdrop {
	position: fixed;
	inset: 0;
	z-index: 100;
	background: rgba(15, 15, 15, 0.42);
	backdrop-filter: blur(2px);
	display: flex;
	align-items: center;
	justify-content: center;
	padding: 20px;
}

.st-modal {
	width: 100%;
	max-width: 430px;
	background: var(--st-surface-elevated);
	border: 1px solid var(--st-border);
	border-radius: var(--st-radius-lg);
	box-shadow: var(--st-shadow-md);
	padding: 20px;
	display: flex;
	flex-direction: column;
	gap: 12px;
	color: var(--st-text);
}

.st-modal-header {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: 10px;
}

.st-modal-title {
	margin: 0;
	font-size: 15.5px;
	font-weight: 600;
	line-height: 1.35;
	word-break: break-word;
}

.st-modal-close {
	width: 26px;
	height: 26px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-muted);
	font-size: 18px;
	line-height: 1;
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
}

.st-modal-close:hover {
	background: var(--st-bg-hover);
	color: var(--st-text);
}

.st-modal-desc {
	margin: 0;
	font-size: 13px;
	color: var(--st-text-muted);
	line-height: 1.5;
}

.st-file-box {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 8px 10px;
	border-radius: var(--st-radius-md);
	background: var(--st-bg-subtle);
	border: 1px solid var(--st-border);
	min-width: 0;
}

.st-file-badge {
	height: 18px;
	padding: 0 6px;
	border-radius: var(--st-radius-sm);
	background: var(--st-bg-active);
	color: var(--st-text-muted);
	font-size: 10.5px;
	font-weight: 500;
	display: inline-flex;
	align-items: center;
	flex-shrink: 0;
}

.st-file-path {
	font-family: var(--st-font-mono);
	font-size: 11.5px;
	color: var(--st-text);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.st-descendant-warning {
	padding: 8px 10px;
	border-radius: var(--st-radius-md);
	background: var(--st-danger-soft);
	border: 1px solid var(--st-danger);
	color: var(--st-danger);
	font-size: 12.5px;
	line-height: 1.45;
}

.st-bundle-note {
	margin: 0;
	font-size: 12px;
	color: var(--st-text-muted);
	line-height: 1.45;
}

.st-checkbox-row {
	display: flex;
	align-items: flex-start;
	gap: 8px;
	font-size: 12.5px;
	color: var(--st-text-muted);
	line-height: 1.45;
	cursor: pointer;
}

.st-checkbox-row input {
	margin-top: 2px;
	accent-color: var(--st-accent);
}

.st-checkbox-row code {
	font-family: var(--st-font-mono);
	font-size: 11px;
	color: var(--st-text);
}

.st-modal-error {
	padding: 8px 10px;
	border-radius: var(--st-radius-md);
	background: var(--st-danger-soft);
	color: var(--st-danger);
	font-size: 12.5px;
	line-height: 1.45;
}

.st-modal-footer {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: 8px;
	margin-top: 4px;
}

.st-btn-secondary,
.st-btn-danger {
	height: 32px;
	padding: 0 14px;
	border-radius: var(--st-radius-md);
	font-family: var(--st-font-sans);
	font-size: 13px;
	font-weight: 500;
	cursor: pointer;
	transition: background-color 110ms ease, opacity 110ms ease;
}

.st-btn-secondary {
	border: 1px solid var(--st-border-strong);
	background: var(--st-surface);
	color: var(--st-text);
}

.st-btn-secondary:hover:not(:disabled) {
	background: var(--st-bg-hover);
}

.st-btn-danger {
	border: 1px solid transparent;
	background: var(--st-danger);
	color: #ffffff;
}

.st-btn-danger:hover:not(:disabled) {
	filter: brightness(0.94);
}

.st-btn-danger:disabled,
.st-btn-secondary:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}
</style>
