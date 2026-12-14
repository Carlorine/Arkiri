<script lang="ts">
import type { StudioItemSummary } from "../../types.ts";
import type { StudioConfigResponse } from "../api-client.ts";

export type DraftFilterMode = "all" | "draft" | "published";
export type SerializedCollection = StudioConfigResponse["collections"][number];

interface Props {
	collections: readonly SerializedCollection[];
	activeCollection: string;
	items: readonly StudioItemSummary[];
	selectedItemId: string | null;
	loading?: boolean;
	onselectcollection: (collectionName: string) => void;
	onselectitem: (item: StudioItemSummary) => void;
	oncreate: () => void;
	ondelete: (item: StudioItemSummary) => void;
}

const {
	collections,
	activeCollection,
	items,
	selectedItemId,
	loading = false,
	onselectcollection,
	onselectitem,
	oncreate,
	ondelete,
}: Props = $props();

let searchQuery = $state("");
let draftFilter = $state<DraftFilterMode>("all");
let lastCollection = $state("");

$effect(() => {
	if (activeCollection !== lastCollection) {
		lastCollection = activeCollection;
		searchQuery = "";
		draftFilter = "all";
	}
});

const FILTER_OPTIONS: readonly { mode: DraftFilterMode; label: string }[] = [
	{ mode: "all", label: "All" },
	{ mode: "draft", label: "Draft" },
	{ mode: "published", label: "Published" },
];

const filteredItems = $derived.by(() => {
	const query = searchQuery.trim().toLowerCase();
	return items.filter((item) => {
		if (draftFilter === "draft" && !item.draft) {
			return false;
		}
		if (draftFilter === "published" && item.draft) {
			return false;
		}
		if (query.length === 0) {
			return true;
		}
		const inTitle = item.title.toLowerCase().includes(query);
		const inSlug = item.slug.toLowerCase().includes(query);
		const inTags =
			item.tags?.some((tag) => tag.toLowerCase().includes(query)) ?? false;
		const inCategory = item.category?.toLowerCase().includes(query) ?? false;
		const inGroup = item.group?.toLowerCase().includes(query) ?? false;
		return inTitle || inSlug || inTags || inCategory || inGroup;
	});
});

const activeCollectionObj = $derived(
	collections.find((col) => col.name === activeCollection) ?? null,
);

const hasActiveFilters = $derived(
	searchQuery.trim().length > 0 || draftFilter !== "all",
);

function clearFilters() {
	searchQuery = "";
	draftFilter = "all";
}

function handleDeleteClick(event: MouseEvent, item: StudioItemSummary) {
	event.stopPropagation();
	ondelete(item);
}
</script>

<aside class="st-sidebar" aria-label="Studio navigation">
	<div class="st-sidebar-header">
		<div class="st-brand">
			<span class="st-brand-mark" aria-hidden="true">
				<svg width="16" height="16" viewBox="0 0 16 16" fill="none">
					<rect
						x="1.5"
						y="1.5"
						width="13"
						height="13"
						rx="3"
						stroke="currentColor"
						stroke-width="1.4"
					/>
					<path
						d="M5 10.75L7.9 4.75L10.9 10.75M6.1 8.8H9.7"
						stroke="currentColor"
						stroke-width="1.3"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
			</span>
			<span class="st-brand-title">Arkiri Studio</span>
		</div>

		<button
			type="button"
			class="st-new-btn"
			data-testid="studio-new-btn"
			onclick={oncreate}
			title="Create new item"
		>
			<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path
					d="M8 3.25V12.75M3.25 8H12.75"
					stroke="currentColor"
					stroke-width="1.6"
					stroke-linecap="round"
				/>
			</svg>
			<span>New</span>
		</button>
	</div>

	<div class="st-collections" role="tablist" aria-label="Content collections">
		{#each collections as col (col.name)}
			<button
				type="button"
				role="tab"
				class="st-col-tab"
				class:is-active={col.name === activeCollection}
				aria-selected={col.name === activeCollection}
				data-testid={`studio-col-${col.name}`}
				onclick={() => onselectcollection(col.name)}
			>
				{col.label}
			</button>
		{/each}
	</div>

	<div class="st-filters">
		<div class="st-search-wrap">
			<svg
				class="st-search-icon"
				width="13"
				height="13"
				viewBox="0 0 16 16"
				fill="none"
				aria-hidden="true"
			>
				<circle
					cx="7.2"
					cy="7.2"
					r="4.7"
					stroke="currentColor"
					stroke-width="1.4"
				/>
				<path
					d="M10.7 10.7L13.75 13.75"
					stroke="currentColor"
					stroke-width="1.4"
					stroke-linecap="round"
				/>
			</svg>
			<input
				type="search"
				class="st-search-input"
				data-testid="studio-search"
				placeholder="Search title, slug, tags..."
				aria-label="Search documents"
				bind:value={searchQuery}
			/>
			{#if searchQuery.length > 0}
				<button
					type="button"
					class="st-search-clear"
					aria-label="Clear search"
					onclick={() => {
						searchQuery = "";
					}}
				>
					×
				</button>
			{/if}
		</div>

		<div class="st-filter-row">
			<div class="st-filter-pills" role="group" aria-label="Filter by draft status">
				{#each FILTER_OPTIONS as option (option.mode)}
					<button
						type="button"
						class="st-filter-pill"
						class:is-active={draftFilter === option.mode}
						aria-pressed={draftFilter === option.mode}
						data-testid={`studio-filter-${option.mode}`}
						onclick={() => {
							draftFilter = option.mode;
						}}
					>
						{option.label}
					</button>
				{/each}
			</div>
			<span class="st-item-count" title="Visible items">
				{filteredItems.length}
			</span>
		</div>
	</div>

	<div class="st-doc-list" role="list" aria-label="Documents">
		{#if loading}
			<div class="st-list-state">
				<span class="st-loading-dot"></span>
				<span>Loading items...</span>
			</div>
		{:else if filteredItems.length === 0}
			<div class="st-empty-state">
				{#if hasActiveFilters}
					<p class="st-empty-title">No matching items</p>
					<p class="st-empty-sub">
						Try a different search query or filter.
					</p>
					<button
						type="button"
						class="st-empty-action"
						onclick={clearFilters}
					>
						Clear filters
					</button>
				{:else}
					<p class="st-empty-title">
						No {activeCollectionObj?.label.toLowerCase() ?? "items"} yet
					</p>
					<p class="st-empty-sub">
						Create your first entry to start writing.
					</p>
					<button
						type="button"
						class="st-empty-action"
						onclick={oncreate}
					>
						+ New {activeCollectionObj?.label ?? "item"}
					</button>
				{/if}
			</div>
		{:else}
			{#each filteredItems as item (item.id)}
				{@const isSelected = item.id === selectedItemId}
				<div
					class="st-doc-row"
					class:is-selected={isSelected}
					role="listitem"
				>
					<button
						type="button"
						class="st-doc-select"
						data-testid={`studio-item-${item.id}`}
						aria-current={isSelected ? "true" : undefined}
						onclick={() => onselectitem(item)}
					>
						<span class="st-doc-top">
							<span class="st-doc-title">{item.title || item.slug}</span>
							{#if item.draft}
								<span
									class="st-draft-dot"
									title="Draft"
									aria-label="Draft"
								></span>
							{/if}
						</span>
						<span class="st-doc-meta">
							<span class="st-doc-date">{item.published || "No date"}</span>
							{#if item.draft}
								<span class="st-doc-draft-label">Draft</span>
							{/if}
						</span>
					</button>

					<button
						type="button"
						class="st-doc-delete"
						data-testid={`studio-delete-${item.id}`}
						aria-label={`Delete ${item.title || item.slug}`}
						title="Delete item"
						onclick={(event) => handleDeleteClick(event, item)}
					>
						<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
							<path
								d="M3.5 4.5H12.5M6 4.5V3.25C6 2.84 6.34 2.5 6.75 2.5H9.25C9.66 2.5 10 2.84 10 3.25V4.5M5 4.5L5.45 12.25C5.48 12.67 5.83 13 6.25 13H9.75C10.17 13 10.52 12.67 10.55 12.25L11 4.5"
								stroke="currentColor"
								stroke-width="1.25"
								stroke-linecap="round"
								stroke-linejoin="round"
							/>
						</svg>
					</button>
				</div>
			{/each}
		{/if}
	</div>
</aside>

<style>
.st-sidebar {
	width: 252px;
	min-width: 252px;
	height: 100%;
	display: flex;
	flex-direction: column;
	background: var(--st-bg-subtle);
	border-right: 1px solid var(--st-border);
	user-select: none;
	flex-shrink: 0;
}

.st-sidebar-header {
	height: 44px;
	padding: 0 12px;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	border-bottom: 1px solid var(--st-border);
	flex-shrink: 0;
}

.st-brand {
	display: flex;
	align-items: center;
	gap: 7px;
	min-width: 0;
	color: var(--st-text);
}

.st-brand-mark {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	color: var(--st-text);
	flex-shrink: 0;
}

.st-brand-title {
	font-size: 13px;
	font-weight: 600;
	letter-spacing: -0.01em;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}

.st-new-btn {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	height: 26px;
	padding: 0 9px;
	border: 1px solid var(--st-border-strong);
	border-radius: var(--st-radius-sm);
	background: var(--st-surface);
	color: var(--st-text);
	font-family: var(--st-font-sans);
	font-size: 12px;
	font-weight: 500;
	cursor: pointer;
	transition: background-color 120ms ease, border-color 120ms ease;
	flex-shrink: 0;
}

.st-new-btn:hover {
	background: var(--st-bg-hover);
	border-color: var(--st-text-faint);
}

.st-new-btn:focus-visible {
	outline: 2px solid var(--st-accent);
	outline-offset: 1px;
}

.st-collections {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(52px, 1fr));
	gap: 2px;
	padding: 8px 10px 6px;
	flex-shrink: 0;
}

.st-col-tab {
	height: 28px;
	padding: 0 4px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-muted);
	font-family: var(--st-font-sans);
	font-size: 12px;
	font-weight: 500;
	cursor: pointer;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	transition: background-color 120ms ease, color 120ms ease;
}

.st-col-tab:hover {
	background: var(--st-bg-hover);
	color: var(--st-text);
}

.st-col-tab.is-active {
	background: var(--st-bg-active);
	color: var(--st-text);
	font-weight: 600;
}

.st-col-tab:focus-visible {
	outline: 2px solid var(--st-accent);
	outline-offset: -1px;
}

.st-filters {
	padding: 4px 10px 10px;
	display: flex;
	flex-direction: column;
	gap: 7px;
	border-bottom: 1px solid var(--st-border);
	flex-shrink: 0;
}

.st-search-wrap {
	position: relative;
	display: flex;
	align-items: center;
}

.st-search-icon {
	position: absolute;
	left: 8px;
	color: var(--st-text-faint);
	pointer-events: none;
}

.st-search-input {
	width: 100%;
	height: 28px;
	padding: 0 24px 0 26px;
	border: 1px solid var(--st-border);
	border-radius: var(--st-radius-sm);
	background: var(--st-surface);
	color: var(--st-text);
	font-family: var(--st-font-sans);
	font-size: 12px;
	transition: border-color 120ms ease, box-shadow 120ms ease;
}

.st-search-input::placeholder {
	color: var(--st-text-faint);
}

.st-search-input:focus {
	outline: none;
	border-color: var(--st-accent);
	box-shadow: 0 0 0 2px var(--st-accent-soft);
}

.st-search-input::-webkit-search-cancel-button {
	-webkit-appearance: none;
}

.st-search-clear {
	position: absolute;
	right: 4px;
	width: 18px;
	height: 18px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-muted);
	font-size: 14px;
	line-height: 1;
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}

.st-search-clear:hover {
	background: var(--st-bg-hover);
	color: var(--st-text);
}

.st-filter-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 6px;
}

.st-filter-pills {
	display: inline-flex;
	align-items: center;
	gap: 2px;
}

.st-filter-pill {
	height: 22px;
	padding: 0 7px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-muted);
	font-family: var(--st-font-sans);
	font-size: 11px;
	font-weight: 500;
	cursor: pointer;
	transition: background-color 120ms ease, color 120ms ease;
}

.st-filter-pill:hover {
	background: var(--st-bg-hover);
	color: var(--st-text);
}

.st-filter-pill.is-active {
	background: var(--st-bg-active);
	color: var(--st-text);
	font-weight: 600;
}

.st-item-count {
	font-size: 11px;
	color: var(--st-text-faint);
	font-variant-numeric: tabular-nums;
	padding-right: 2px;
}

.st-doc-list {
	flex: 1;
	overflow-y: auto;
	padding: 6px;
	display: flex;
	flex-direction: column;
	gap: 2px;
}

.st-doc-row {
	position: relative;
	display: flex;
	align-items: center;
	border-radius: var(--st-radius-md);
	transition: background-color 110ms ease;
}

.st-doc-row:hover {
	background: var(--st-bg-hover);
}

.st-doc-row.is-selected {
	background: var(--st-bg-active);
}

.st-doc-select {
	flex: 1;
	min-width: 0;
	padding: 7px 28px 7px 9px;
	border: none;
	background: transparent;
	text-align: left;
	cursor: pointer;
	display: flex;
	flex-direction: column;
	gap: 3px;
	font-family: var(--st-font-sans);
	color: var(--st-text);
	border-radius: var(--st-radius-md);
}

.st-doc-select:focus-visible {
	outline: 2px solid var(--st-accent);
	outline-offset: -2px;
}

.st-doc-top {
	display: flex;
	align-items: center;
	gap: 6px;
	min-width: 0;
}

.st-doc-title {
	font-size: 13px;
	font-weight: 500;
	line-height: 1.3;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	color: var(--st-text);
}

.st-doc-row.is-selected .st-doc-title {
	font-weight: 600;
}

.st-draft-dot {
	width: 6px;
	height: 6px;
	border-radius: 999px;
	background: var(--st-warning);
	flex-shrink: 0;
}

.st-doc-meta {
	display: flex;
	align-items: center;
	gap: 6px;
	font-size: 11px;
	color: var(--st-text-faint);
	font-variant-numeric: tabular-nums;
}

.st-doc-draft-label {
	font-size: 10px;
	font-weight: 500;
	color: var(--st-warning);
}

.st-doc-delete {
	position: absolute;
	right: 5px;
	top: 50%;
	transform: translateY(-50%);
	width: 22px;
	height: 22px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-faint);
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	opacity: 0;
	transition: opacity 110ms ease, background-color 110ms ease, color 110ms ease;
}

.st-doc-row:hover .st-doc-delete,
.st-doc-row:focus-within .st-doc-delete,
.st-doc-row.is-selected .st-doc-delete {
	opacity: 1;
}

.st-doc-delete:hover {
	background: var(--st-danger-soft);
	color: var(--st-danger);
}

.st-doc-delete:focus-visible {
	opacity: 1;
	outline: 2px solid var(--st-danger);
	outline-offset: 1px;
}

.st-list-state,
.st-empty-state {
	padding: 28px 14px;
	text-align: center;
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 6px;
	color: var(--st-text-muted);
	font-size: 12px;
}

.st-loading-dot {
	width: 8px;
	height: 8px;
	border-radius: 999px;
	background: var(--st-accent);
	opacity: 0.7;
}

.st-empty-title {
	margin: 0;
	font-size: 13px;
	font-weight: 500;
	color: var(--st-text);
}

.st-empty-sub {
	margin: 0;
	font-size: 12px;
	color: var(--st-text-muted);
	line-height: 1.45;
}

.st-empty-action {
	margin-top: 6px;
	height: 26px;
	padding: 0 10px;
	border: 1px solid var(--st-border-strong);
	border-radius: var(--st-radius-sm);
	background: var(--st-surface);
	color: var(--st-text);
	font-family: var(--st-font-sans);
	font-size: 12px;
	font-weight: 500;
	cursor: pointer;
}

.st-empty-action:hover {
	background: var(--st-bg-hover);
}
</style>
