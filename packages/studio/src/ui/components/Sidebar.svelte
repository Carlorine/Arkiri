<script lang="ts">
import { onDestroy, tick, untrack } from "svelte";
import type { StudioItemSummary } from "../../types.ts";
import type { StudioConfigResponse } from "../api-client.ts";

export type DraftFilterMode = "all" | "draft" | "published";
export type SerializedCollection = StudioConfigResponse["collections"][number];

const MIN_SIDEBAR_WIDTH = 210;
const DEFAULT_SIDEBAR_WIDTH = 260;
const MAX_SIDEBAR_WIDTH = 480;
const MENU_WIDTH = 236;
const MENU_ESTIMATED_HEIGHT = 380;
const RENAME_POPOVER_WIDTH = 268;
const RENAME_POPOVER_HEIGHT = 96;

interface Props {
	collections: readonly SerializedCollection[];
	activeCollection: string;
	items: readonly StudioItemSummary[];
	selectedItemId: string | null;
	width: number;
	loading?: boolean;
	onwidthchange: (nextWidth: number) => void;
	onselectcollection: (collectionName: string) => void;
	onselectitem: (item: StudioItemSummary) => void;
	oncreate: () => void;
	onaddsubpage: (item: StudioItemSummary) => void;
	onrename: (item: StudioItemSummary, newTitle: string) => Promise<void> | void;
	onduplicate: (item: StudioItemSummary) => Promise<void> | void;
	ontoggledraft: (item: StudioItemSummary) => Promise<void> | void;
	oncopylink: (item: StudioItemSummary) => void;
	oncopypath: (item: StudioItemSummary) => void;
	ondelete: (item: StudioItemSummary) => void;
}

interface TreeRow {
	item: StudioItemSummary;
	depth: number;
	hasChildren: boolean;
	isExpanded: boolean;
}

const {
	collections,
	activeCollection,
	items,
	selectedItemId,
	width,
	loading = false,
	onwidthchange,
	onselectcollection,
	onselectitem,
	oncreate,
	onaddsubpage,
	onrename,
	onduplicate,
	ontoggledraft,
	oncopylink,
	oncopypath,
	ondelete,
}: Props = $props();

let searchQuery = $state("");
let draftFilter = $state<DraftFilterMode>("all");
let lastCollection = $state("");

let isResizing = $state(false);
let collapsedIds = $state<Set<string>>(new Set());
let lastAutoExpandedFor = "";

let menuItemId = $state<string | null>(null);
let menuPos = $state({ top: 0, left: 0 });
let menuEl = $state<HTMLDivElement | null>(null);
let menuTriggerEl: HTMLButtonElement | null = null;

let renameItemId = $state<string | null>(null);
let renameValue = $state("");
let renamePos = $state({ top: 0, left: 0 });
let renameSubmitting = $state(false);
let renamePopoverEl = $state<HTMLDivElement | null>(null);
let renameInputEl = $state<HTMLInputElement | null>(null);

let stopActiveResize: (() => void) | null = null;

$effect(() => {
	if (activeCollection !== lastCollection) {
		lastCollection = activeCollection;
		searchQuery = "";
		draftFilter = "all";
		collapsedIds = new Set();
		lastAutoExpandedFor = "";
		menuItemId = null;
		renameItemId = null;
	}
});

// Auto-expand ancestor chain whenever the selected item changes or a new sub-page is selected.
$effect(() => {
	const currentId = selectedItemId;
	if (!currentId || currentId === lastAutoExpandedFor) {
		return;
	}
	const itemMap = new Map<string, StudioItemSummary>();
	for (const entry of items) {
		itemMap.set(entry.id, entry);
	}
	if (!itemMap.has(currentId)) {
		return;
	}
	lastAutoExpandedFor = currentId;

	const ancestors: string[] = [];
	let cursor = itemMap.get(currentId)?.parentId;
	const seen = new Set<string>([currentId]);
	while (cursor && !seen.has(cursor)) {
		seen.add(cursor);
		ancestors.push(cursor);
		cursor = itemMap.get(cursor)?.parentId;
	}
	if (ancestors.length > 0) {
		untrack(() => {
			if (ancestors.some((id) => collapsedIds.has(id))) {
				const next = new Set(collapsedIds);
				for (const id of ancestors) {
					next.delete(id);
				}
				collapsedIds = next;
			}
		});
	}
});

// Global dismissal listeners for the floating `...` menu and inline rename popover.
$effect(() => {
	if (menuItemId === null && renameItemId === null) {
		return;
	}

	const handlePointerDown = (event: PointerEvent) => {
		const target = event.target as Node | null;
		if (!target) {
			return;
		}
		if (menuItemId !== null) {
			if (menuEl?.contains(target) || menuTriggerEl?.contains(target)) {
				return;
			}
			closeItemMenu();
		}
		if (renameItemId !== null) {
			if (renamePopoverEl?.contains(target)) {
				return;
			}
			closeRenamePopover();
		}
	};

	const handleKeydown = (event: KeyboardEvent) => {
		if (event.key === "Escape") {
			if (renameItemId !== null) {
				event.preventDefault();
				closeRenamePopover();
				return;
			}
			if (menuItemId !== null) {
				event.preventDefault();
				const trigger = menuTriggerEl;
				closeItemMenu();
				trigger?.focus();
			}
		}
	};

	const handleResize = () => {
		closeItemMenu();
		closeRenamePopover();
	};

	window.addEventListener("pointerdown", handlePointerDown, true);
	window.addEventListener("keydown", handleKeydown);
	window.addEventListener("resize", handleResize);

	return () => {
		window.removeEventListener("pointerdown", handlePointerDown, true);
		window.removeEventListener("keydown", handleKeydown);
		window.removeEventListener("resize", handleResize);
	};
});

onDestroy(() => {
	stopActiveResize?.();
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

const hasActiveFilters = $derived(
	searchQuery.trim().length > 0 || draftFilter !== "all",
);

const visibleRows = $derived.by((): TreeRow[] => {
	const source = filteredItems;
	const byId = new Map<string, StudioItemSummary>();
	for (const item of source) {
		byId.set(item.id, item);
	}

	const childrenByParent = new Map<string | null, StudioItemSummary[]>();
	for (const item of source) {
		const effectiveParent =
			item.parentId && item.parentId !== item.id && byId.has(item.parentId)
				? item.parentId
				: null;
		const bucket = childrenByParent.get(effectiveParent);
		if (bucket) {
			bucket.push(item);
		} else {
			childrenByParent.set(effectiveParent, [item]);
		}
	}

	const rows: TreeRow[] = [];
	const visited = new Set<string>();

	const walk = (parentId: string | null, depth: number, visible: boolean) => {
		const siblings = childrenByParent.get(parentId);
		if (!siblings) {
			return;
		}
		for (const item of siblings) {
			if (visited.has(item.id)) {
				continue;
			}
			visited.add(item.id);
			const children = childrenByParent.get(item.id);
			const hasChildren = Boolean(children && children.length > 0);
			const isExpanded = hasActiveFilters ? true : !collapsedIds.has(item.id);
			if (visible) {
				rows.push({
					item,
					depth,
					hasChildren,
					isExpanded,
				});
			}
			if (hasChildren) {
				walk(item.id, depth + 1, visible && isExpanded);
			}
		}
	};

	walk(null, 0, true);

	// Fallback for any disconnected cycle.
	if (visited.size < source.length) {
		for (const item of source) {
			if (!visited.has(item.id)) {
				visited.add(item.id);
				rows.push({
					item,
					depth: 0,
					hasChildren: false,
					isExpanded: true,
				});
			}
		}
	}

	return rows;
});

const activeCollectionObj = $derived(
	collections.find((col) => col.name === activeCollection) ?? null,
);

const menuItem = $derived(
	menuItemId ? (items.find((entry) => entry.id === menuItemId) ?? null) : null,
);

const renameItem = $derived(
	renameItemId
		? (items.find((entry) => entry.id === renameItemId) ?? null)
		: null,
);

function getMaxSidebarWidth(): number {
	if (typeof window === "undefined") {
		return MAX_SIDEBAR_WIDTH;
	}
	return Math.max(
		MIN_SIDEBAR_WIDTH,
		Math.min(MAX_SIDEBAR_WIDTH, Math.floor(window.innerWidth * 0.45)),
	);
}

function clampSidebarWidth(value: number): number {
	return Math.round(
		Math.min(getMaxSidebarWidth(), Math.max(MIN_SIDEBAR_WIDTH, value)),
	);
}

function startResize(event: PointerEvent) {
	event.preventDefault();
	stopActiveResize?.();
	isResizing = true;
	const startX = event.clientX;
	const startWidth = width;

	const handleMove = (moveEvent: PointerEvent) => {
		const delta = moveEvent.clientX - startX;
		onwidthchange(clampSidebarWidth(startWidth + delta));
	};

	const handleUp = () => {
		isResizing = false;
		window.removeEventListener("pointermove", handleMove);
		window.removeEventListener("pointerup", handleUp);
		window.removeEventListener("pointercancel", handleUp);
		stopActiveResize = null;
	};

	stopActiveResize = handleUp;
	window.addEventListener("pointermove", handleMove);
	window.addEventListener("pointerup", handleUp);
	window.addEventListener("pointercancel", handleUp);
}

function resetWidth() {
	onwidthchange(clampSidebarWidth(DEFAULT_SIDEBAR_WIDTH));
}

function handleResizerKeydown(event: KeyboardEvent) {
	if (event.key === "ArrowLeft") {
		event.preventDefault();
		onwidthchange(clampSidebarWidth(width - 12));
	} else if (event.key === "ArrowRight") {
		event.preventDefault();
		onwidthchange(clampSidebarWidth(width + 12));
	} else if (event.key === "Home" || event.key === "0") {
		event.preventDefault();
		resetWidth();
	}
}

function clearFilters() {
	searchQuery = "";
	draftFilter = "all";
}

function toggleExpanded(event: MouseEvent, itemId: string) {
	event.stopPropagation();
	const next = new Set(collapsedIds);
	if (next.has(itemId)) {
		next.delete(itemId);
	} else {
		next.add(itemId);
	}
	collapsedIds = next;
}

function expandItem(itemId: string) {
	if (collapsedIds.has(itemId)) {
		const next = new Set(collapsedIds);
		next.delete(itemId);
		collapsedIds = next;
	}
}

function handleAddSubpageTrigger(event: MouseEvent, item: StudioItemSummary) {
	event.stopPropagation();
	closeItemMenu();
	expandItem(item.id);
	onaddsubpage(item);
}

function closeItemMenu() {
	menuItemId = null;
}

function closeRenamePopover() {
	renameItemId = null;
	renameSubmitting = false;
}

async function openItemMenu(event: MouseEvent, item: StudioItemSummary) {
	event.stopPropagation();
	const trigger = event.currentTarget as HTMLButtonElement;
	if (menuItemId === item.id) {
		closeItemMenu();
		return;
	}
	closeRenamePopover();
	menuTriggerEl = trigger;
	const rect = trigger.getBoundingClientRect();
	const initialLeft = Math.max(
		8,
		Math.min(rect.right + 6, window.innerWidth - MENU_WIDTH - 12),
	);
	const initialTop = Math.max(
		12,
		Math.min(rect.top - 4, window.innerHeight - MENU_ESTIMATED_HEIGHT - 12),
	);
	menuPos = { top: initialTop, left: initialLeft };
	menuItemId = item.id;

	await tick();
	if (menuEl && menuItemId === item.id) {
		const menuRect = menuEl.getBoundingClientRect();
		const clampedTop = Math.max(
			12,
			Math.min(rect.top - 4, window.innerHeight - menuRect.height - 12),
		);
		const clampedLeft = Math.max(
			8,
			Math.min(rect.right + 6, window.innerWidth - menuRect.width - 12),
		);
		menuPos = { top: clampedTop, left: clampedLeft };
	}
}

function handleMenuKeydown(event: KeyboardEvent) {
	if (!menuEl) {
		return;
	}
	if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
		return;
	}
	event.preventDefault();
	const buttons = Array.from(
		menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
	);
	if (buttons.length === 0) {
		return;
	}
	const activeIndex = buttons.indexOf(
		document.activeElement as HTMLButtonElement,
	);
	if (event.key === "ArrowDown") {
		const nextIndex = activeIndex < 0 ? 0 : (activeIndex + 1) % buttons.length;
		buttons[nextIndex]?.focus();
	} else {
		const prevIndex = activeIndex <= 0 ? buttons.length - 1 : activeIndex - 1;
		buttons[prevIndex]?.focus();
	}
}

async function openRenamePopover(item: StudioItemSummary) {
	const anchorRect = menuTriggerEl?.getBoundingClientRect();
	const rawTop = anchorRect ? anchorRect.bottom + 4 : menuPos.top;
	const rawLeft = anchorRect ? anchorRect.left - 180 : menuPos.left;
	const left = Math.max(
		12,
		Math.min(rawLeft, window.innerWidth - RENAME_POPOVER_WIDTH - 12),
	);
	const top = Math.max(
		12,
		Math.min(rawTop, window.innerHeight - RENAME_POPOVER_HEIGHT - 12),
	);
	menuItemId = null;
	renamePos = { top, left };
	renameValue = item.title || item.slug;
	renameSubmitting = false;
	renameItemId = item.id;

	await tick();
	renameInputEl?.focus();
	renameInputEl?.select();
}

async function handleRenameSubmit(event: SubmitEvent) {
	event.preventDefault();
	if (!renameItem || renameSubmitting) {
		return;
	}
	const trimmed = renameValue.trim();
	if (trimmed.length === 0) {
		renameInputEl?.focus();
		return;
	}
	const target = renameItem;
	if (trimmed === target.title) {
		closeRenamePopover();
		return;
	}
	renameSubmitting = true;
	try {
		await onrename(target, trimmed);
		closeRenamePopover();
	} finally {
		renameSubmitting = false;
	}
}

function handleListScroll() {
	if (menuItemId !== null) {
		closeItemMenu();
	}
	if (renameItemId !== null) {
		closeRenamePopover();
	}
}

function handleOpenInNewTab(item: StudioItemSummary) {
	closeItemMenu();
	window.open(item.previewUrl, "_blank", "noopener,noreferrer");
}
</script>

<aside
	class="st-sidebar"
	style={`width: ${width}px;`}
	aria-label="Studio navigation"
>
	<div class="st-sidebar-header">
		<div class="st-brand">
			<span class="st-brand-mark" aria-hidden="true">
				<svg width="18" height="18" viewBox="0 0 16 16" fill="none">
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
			<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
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

	<div
		class="st-doc-list"
		role="list"
		aria-label="Documents"
		onscroll={handleListScroll}
	>
		{#if loading}
			<div class="st-list-state">
				<span class="st-loading-dot"></span>
				<span>Loading items...</span>
			</div>
		{:else if visibleRows.length === 0}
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
			{#each visibleRows as row (row.item.id)}
				{@const item = row.item}
				{@const isSelected = item.id === selectedItemId}
				{@const isMenuOpen = menuItemId === item.id}
				{@const indentPx = 8 + Math.min(row.depth, 5) * 14}
				<div
					class="st-doc-row"
					class:is-selected={isSelected}
					class:is-menu-open={isMenuOpen}
					data-depth={row.depth}
					role="listitem"
					style={`padding-left: ${indentPx}px;`}
				>
					{#if row.hasChildren}
						<button
							type="button"
							class="st-tree-toggle"
							class:is-expanded={row.isExpanded}
							data-testid={`studio-tree-toggle-${item.id}`}
							aria-expanded={row.isExpanded}
							aria-label={row.isExpanded ? "Collapse sub-pages" : "Expand sub-pages"}
							onclick={(event) => toggleExpanded(event, item.id)}
						>
							<svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
								<path
									d="M4.25 2.75L7.75 6L4.25 9.25"
									stroke="currentColor"
									stroke-width="1.45"
									stroke-linecap="round"
									stroke-linejoin="round"
								/>
							</svg>
						</button>
					{:else}
						<span class="st-tree-leaf" aria-hidden="true">
							<svg width="12" height="12" viewBox="0 0 16 16" fill="none">
								<path
									d="M4.25 2.25H9.5L12.25 5V13.25C12.25 13.53 12.03 13.75 11.75 13.75H4.25C3.97 13.75 3.75 13.53 3.75 13.25V2.75C3.75 2.47 3.97 2.25 4.25 2.25Z"
									stroke="currentColor"
									stroke-width="1.2"
									stroke-linejoin="round"
								/>
								<path
									d="M9.25 2.5V5.25H12"
									stroke="currentColor"
									stroke-width="1.2"
									stroke-linejoin="round"
								/>
							</svg>
						</span>
					{/if}

					<button
						type="button"
						class="st-doc-select"
						data-testid={`studio-item-${item.id}`}
						aria-current={isSelected ? "true" : undefined}
						onclick={() => onselectitem(item)}
					>
						<span class="st-doc-top">
							<span class="st-doc-title">{item.title || item.slug}</span>
						</span>
						<span class="st-doc-meta">
							<span class="st-doc-date">{item.published || "No date"}</span>
							{#if item.draft}
								<span class="st-doc-draft-label">Draft</span>
							{/if}
						</span>
					</button>

					<div class="st-doc-actions">
						<button
							type="button"
							class="st-row-action"
							class:is-open={isMenuOpen}
							data-testid={`studio-more-${item.id}`}
							aria-label="More actions"
							aria-haspopup="menu"
							aria-expanded={isMenuOpen}
							title="Delete, duplicate, and more..."
							onclick={(event) => void openItemMenu(event, item)}
						>
							<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
								<circle cx="3.5" cy="8" r="1.25" fill="currentColor" />
								<circle cx="8" cy="8" r="1.25" fill="currentColor" />
								<circle cx="12.5" cy="8" r="1.25" fill="currentColor" />
							</svg>
						</button>
						<button
							type="button"
							class="st-row-action"
							data-testid={`studio-add-subpage-${item.id}`}
							aria-label="Add sub-page"
							title="Add sub-page"
							onclick={(event) => handleAddSubpageTrigger(event, item)}
						>
							<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
								<path
									d="M8 3.25V12.75M3.25 8H12.75"
									stroke="currentColor"
									stroke-width="1.5"
									stroke-linecap="round"
								/>
							</svg>
						</button>
					</div>
				</div>
			{/each}
		{/if}
	</div>

	<div
		class="st-sidebar-resizer"
		class:is-resizing={isResizing}
		data-testid="studio-sidebar-resizer"
		role="separator"
		aria-orientation="vertical"
		aria-label="Resize sidebar"
		aria-valuemin={MIN_SIDEBAR_WIDTH}
		aria-valuenow={width}
		tabindex="0"
		onpointerdown={startResize}
		ondblclick={resetWidth}
		onkeydown={handleResizerKeydown}
	></div>
</aside>

{#if isResizing}
	<div class="st-sidebar-resize-shield" aria-hidden="true"></div>
{/if}

{#if menuItem}
	<div
		class="st-item-menu"
		role="menu"
		aria-label={`Actions for ${menuItem.title || menuItem.slug}`}
		data-testid="studio-item-menu"
		style={`top: ${menuPos.top}px; left: ${menuPos.left}px;`}
		bind:this={menuEl}
		onkeydown={handleMenuKeydown}
	>
		<button
			type="button"
			role="menuitem"
			class="st-menu-item"
			data-testid="studio-menu-add-subpage"
			onclick={() => {
				const target = menuItem;
				closeItemMenu();
				expandItem(target.id);
				onaddsubpage(target);
			}}
		>
			<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path
					d="M8 3.25V12.75M3.25 8H12.75"
					stroke="currentColor"
					stroke-width="1.4"
					stroke-linecap="round"
				/>
			</svg>
			<span>Add sub-page</span>
		</button>

		<button
			type="button"
			role="menuitem"
			class="st-menu-item"
			data-testid="studio-menu-rename"
			onclick={() => void openRenamePopover(menuItem)}
		>
			<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path
					d="M11.15 2.85L13.15 4.85L5.5 12.5H3.5V10.5L11.15 2.85Z"
					stroke="currentColor"
					stroke-width="1.3"
					stroke-linejoin="round"
				/>
				<path d="M9.6 4.4L11.6 6.4" stroke="currentColor" stroke-width="1.3" />
			</svg>
			<span>Rename</span>
		</button>

		<button
			type="button"
			role="menuitem"
			class="st-menu-item"
			data-testid="studio-menu-duplicate"
			onclick={() => {
				const target = menuItem;
				closeItemMenu();
				void onduplicate(target);
			}}
		>
			<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<rect
					x="5.5"
					y="5.5"
					width="8"
					height="8"
					rx="1.5"
					stroke="currentColor"
					stroke-width="1.3"
				/>
				<path
					d="M10.5 5.5V3.75C10.5 3.06 9.94 2.5 9.25 2.5H3.75C3.06 2.5 2.5 3.06 2.5 3.75V9.25C2.5 9.94 3.06 10.5 3.75 10.5H5.5"
					stroke="currentColor"
					stroke-width="1.3"
				/>
			</svg>
			<span>Duplicate</span>
		</button>

		<button
			type="button"
			role="menuitem"
			class="st-menu-item"
			data-testid="studio-menu-toggle-draft"
			onclick={() => {
				const target = menuItem;
				closeItemMenu();
				void ontoggledraft(target);
			}}
		>
			{#if menuItem.draft}
				<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.3" />
					<path
						d="M5.6 8.15L7.25 9.75L10.6 6.4"
						stroke="currentColor"
						stroke-width="1.35"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
				<span>Publish</span>
			{:else}
				<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="M2.75 4.25H13.25V12.25C13.25 12.8 12.8 13.25 12.25 13.25H3.75C3.2 13.25 2.75 12.8 2.75 12.25V4.25Z"
						stroke="currentColor"
						stroke-width="1.3"
						stroke-linejoin="round"
					/>
					<path
						d="M6.25 7.5H9.75M2.25 4.25H13.75"
						stroke="currentColor"
						stroke-width="1.3"
						stroke-linecap="round"
					/>
				</svg>
				<span>Move to Draft</span>
			{/if}
		</button>

		<div class="st-menu-divider" role="separator"></div>

		<button
			type="button"
			role="menuitem"
			class="st-menu-item"
			data-testid="studio-menu-copy-link"
			onclick={() => {
				const target = menuItem;
				closeItemMenu();
				oncopylink(target);
			}}
		>
			<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path
					d="M6.4 9.6L9.6 6.4"
					stroke="currentColor"
					stroke-width="1.3"
					stroke-linecap="round"
				/>
				<path
					d="M7.2 11.4L5.6 13C4.4 14.2 2.4 14.2 1.2 13C0 11.8 0 9.8 1.2 8.6L2.8 7"
					stroke="currentColor"
					stroke-width="1.3"
					stroke-linecap="round"
				/>
				<path
					d="M8.8 4.6L10.4 3C11.6 1.8 13.6 1.8 14.8 3C16 4.2 16 6.2 14.8 7.4L13.2 9"
					stroke="currentColor"
					stroke-width="1.3"
					stroke-linecap="round"
				/>
			</svg>
			<span>Copy link</span>
		</button>

		<button
			type="button"
			role="menuitem"
			class="st-menu-item"
			data-testid="studio-menu-copy-path"
			onclick={() => {
				const target = menuItem;
				closeItemMenu();
				oncopypath(target);
			}}
		>
			<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path
					d="M5.25 4.25L2.25 8L5.25 11.75M10.75 4.25L13.75 8L10.75 11.75M8.75 3.25L7.25 12.75"
					stroke="currentColor"
					stroke-width="1.3"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
			<span>Copy file path</span>
		</button>

		<button
			type="button"
			role="menuitem"
			class="st-menu-item"
			data-testid="studio-menu-open-tab"
			onclick={() => handleOpenInNewTab(menuItem)}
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
			<span>Open in new tab</span>
		</button>

		<div class="st-menu-divider" role="separator"></div>

		<button
			type="button"
			role="menuitem"
			class="st-menu-item is-danger"
			data-testid="studio-menu-delete"
			onclick={() => {
				const target = menuItem;
				closeItemMenu();
				ondelete(target);
			}}
		>
			<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path
					d="M3.5 4.5H12.5M6 4.5V3.25C6 2.84 6.34 2.5 6.75 2.5H9.25C9.66 2.5 10 2.84 10 3.25V4.5M5 4.5L5.45 12.25C5.48 12.67 5.83 13 6.25 13H9.75C10.17 13 10.52 12.67 10.55 12.25L11 4.5"
					stroke="currentColor"
					stroke-width="1.3"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
			<span>Delete</span>
		</button>

		<div class="st-menu-footer">
			<div class="st-menu-meta-row">
				<span class="st-menu-meta-kind">
					{menuItem.isBundle ? "Bundle" : "File"}
				</span>
				<span>Published {menuItem.published || "—"}</span>
			</div>
			{#if menuItem.updated}
				<div class="st-menu-meta-row">
					<span>Updated {menuItem.updated}</span>
				</div>
			{/if}
			<code class="st-menu-meta-path" title={menuItem.filePath}>
				{menuItem.filePath}
			</code>
		</div>
	</div>
{/if}

{#if renameItem}
	<div
		class="st-rename-popover"
		role="dialog"
		aria-label="Rename page"
		data-testid="studio-rename-popover"
		style={`top: ${renamePos.top}px; left: ${renamePos.left}px;`}
		bind:this={renamePopoverEl}
	>
		<form class="st-rename-form" onsubmit={(event) => void handleRenameSubmit(event)}>
			<input
				type="text"
				class="st-rename-input"
				data-testid="studio-rename-input"
				aria-label="Page title"
				placeholder="Untitled"
				bind:value={renameValue}
				bind:this={renameInputEl}
				disabled={renameSubmitting}
			/>
			<div class="st-rename-actions">
				<span class="st-rename-hint">Enter to save · Esc to cancel</span>
				<button
					type="submit"
					class="st-rename-save"
					data-testid="studio-rename-submit"
					disabled={renameSubmitting || renameValue.trim().length === 0}
				>
					{renameSubmitting ? "Saving..." : "Save"}
				</button>
			</div>
		</form>
	</div>
{/if}

<style>
.st-sidebar {
	position: relative;
	min-width: 210px;
	max-width: 480px;
	height: 100%;
	display: flex;
	flex-direction: column;
	background: var(--st-bg-subtle);
	border-right: 1px solid var(--st-border);
	user-select: none;
	flex-shrink: 0;
}

.st-sidebar-resizer {
	position: absolute;
	right: 0;
	top: 0;
	bottom: 0;
	width: 6px;
	cursor: col-resize;
	z-index: 16;
}

.st-sidebar-resizer::after {
	content: "";
	position: absolute;
	right: 0;
	top: 0;
	bottom: 0;
	width: 2px;
	background: transparent;
	transition: background-color 140ms ease;
}

.st-sidebar-resizer:hover::after,
.st-sidebar-resizer:focus-visible::after,
.st-sidebar-resizer.is-resizing::after {
	background: var(--st-accent);
}

.st-sidebar-resizer:focus-visible {
	outline: none;
}

.st-sidebar-resize-shield {
	position: fixed;
	inset: 0;
	z-index: 95;
	cursor: col-resize;
}

.st-sidebar-header {
	height: 50px;
	padding: 0 12px;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	border-bottom: 1px solid var(--st-border);
	flex-shrink: 0;
	min-width: 0;
	overflow: hidden;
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
	font-size: 15px;
	font-weight: 600;
	letter-spacing: -0.01em;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}

.st-new-btn {
	display: inline-flex;
	align-items: center;
	gap: 5px;
	height: 30px;
	padding: 0 10px;
	border: 1px solid var(--st-border-strong);
	border-radius: var(--st-radius-sm);
	background: var(--st-surface);
	color: var(--st-text);
	font-family: var(--st-font-sans);
	font-size: 13.5px;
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
	display: flex;
	align-items: center;
	gap: 2px;
	padding: 6px 8px;
	flex-shrink: 0;
	min-width: 0;
	overflow: hidden;
}

.st-col-tab {
	flex: 1 1 auto;
	min-width: 0;
	height: 27px;
	padding: 0 5px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-muted);
	font-family: var(--st-font-sans);
	font-size: 11.5px;
	font-weight: 500;
	text-align: center;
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
	padding: 2px 8px 8px;
	display: flex;
	flex-direction: column;
	gap: 6px;
	border-bottom: 1px solid var(--st-border);
	flex-shrink: 0;
	min-width: 0;
	overflow: hidden;
}

.st-search-wrap {
	position: relative;
	display: flex;
	align-items: center;
	min-width: 0;
}

.st-search-icon {
	position: absolute;
	left: 8px;
	color: var(--st-text-faint);
	pointer-events: none;
}

.st-search-input {
	width: 100%;
	min-width: 0;
	height: 28px;
	padding: 0 22px 0 26px;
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
	gap: 4px;
	min-width: 0;
}

.st-filter-pills {
	display: inline-flex;
	align-items: center;
	gap: 2px;
	min-width: 0;
	overflow: hidden;
}

.st-filter-pill {
	height: 22px;
	padding: 0 6px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-muted);
	font-family: var(--st-font-sans);
	font-size: 11px;
	font-weight: 500;
	cursor: pointer;
	white-space: nowrap;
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
	flex-shrink: 0;
}

.st-doc-list {
	flex: 1;
	min-height: 0;
	overflow-y: auto;
	overflow-x: hidden;
	padding: 6px;
	display: flex;
	flex-direction: column;
	gap: 1px;
}

.st-doc-row {
	position: relative;
	display: flex;
	align-items: center;
	gap: 2px;
	min-width: 0;
	overflow: hidden;
	padding-right: 4px;
	border-radius: var(--st-radius-md);
	transition: background-color 110ms ease;
}

.st-doc-row:hover,
.st-doc-row.is-menu-open {
	background: var(--st-bg-hover);
}

.st-doc-row.is-selected {
	background: var(--st-bg-active);
}

.st-tree-toggle {
	width: 18px;
	height: 18px;
	border-radius: 3px;
	color: var(--st-text-faint);
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	transition: background-color 110ms ease, color 110ms ease;
}

.st-tree-toggle:hover {
	background: var(--st-bg-active);
	color: var(--st-text);
}

.st-tree-toggle svg {
	transition: transform 130ms ease;
}

.st-tree-toggle.is-expanded svg {
	transform: rotate(90deg);
}

.st-tree-leaf {
	width: 18px;
	height: 18px;
	color: var(--st-text-faint);
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	opacity: 0.75;
}

.st-doc-select {
	flex: 1;
	min-width: 0;
	padding: 6px 4px;
	border: none;
	background: transparent;
	text-align: left;
	cursor: pointer;
	display: flex;
	flex-direction: column;
	gap: 2px;
	font-family: var(--st-font-sans);
	color: var(--st-text);
	border-radius: var(--st-radius-sm);
}

.st-doc-select:focus-visible {
	outline: 2px solid var(--st-accent);
	outline-offset: -2px;
}

.st-doc-top {
	display: flex;
	align-items: center;
	gap: 5px;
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

.st-doc-meta {
	display: flex;
	align-items: center;
	gap: 6px;
	min-width: 0;
	font-size: 11px;
	color: var(--st-text-faint);
	font-variant-numeric: tabular-nums;
}

.st-doc-date {
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}

.st-doc-draft-label {
	display: inline-flex;
	align-items: center;
	height: 15px;
	padding: 0 5px;
	border-radius: 3px;
	background: var(--st-bg-hover);
	font-size: 10px;
	font-weight: 500;
	line-height: 1;
	color: var(--st-text-faint);
	flex-shrink: 0;
}

.st-doc-actions {
	position: absolute;
	right: 4px;
	top: 50%;
	transform: translateY(-50%);
	display: inline-flex;
	align-items: center;
	gap: 2px;
	padding: 2px;
	border-radius: var(--st-radius-sm);
	background: var(--st-bg-hover);
	opacity: 0;
	transition: opacity 110ms ease;
}

.st-doc-row.is-selected .st-doc-actions {
	background: var(--st-bg-active);
}

.st-doc-row:hover .st-doc-actions,
.st-doc-row:focus-within .st-doc-actions,
.st-doc-row.is-menu-open .st-doc-actions {
	opacity: 1;
}

.st-row-action {
	width: 22px;
	height: 22px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-muted);
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	transition: background-color 110ms ease, color 110ms ease;
}

.st-row-action:hover,
.st-row-action.is-open {
	background: var(--st-bg-active);
	color: var(--st-text);
}

.st-doc-row.is-selected .st-row-action:hover,
.st-doc-row.is-selected .st-row-action.is-open {
	background: var(--st-border);
	color: var(--st-text);
}

.st-row-action:focus-visible {
	outline: 2px solid var(--st-accent);
	outline-offset: 1px;
}

.st-item-menu {
	position: fixed;
	z-index: 120;
	width: 236px;
	padding: 4px;
	border-radius: var(--st-radius-md);
	background: var(--st-surface-elevated);
	border: 1px solid var(--st-border);
	box-shadow: var(--st-shadow-md);
	display: flex;
	flex-direction: column;
	gap: 1px;
	user-select: none;
}

.st-menu-item {
	width: 100%;
	height: 30px;
	padding: 0 8px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text);
	font-family: var(--st-font-sans);
	font-size: 12.5px;
	font-weight: 450;
	display: flex;
	align-items: center;
	gap: 8px;
	text-align: left;
	cursor: pointer;
	transition: background-color 100ms ease, color 100ms ease;
}

.st-menu-item svg {
	color: var(--st-text-muted);
	flex-shrink: 0;
}

.st-menu-item:hover,
.st-menu-item:focus-visible {
	background: var(--st-bg-hover);
	outline: none;
}

.st-menu-item.is-danger {
	color: var(--st-danger);
}

.st-menu-item.is-danger svg {
	color: var(--st-danger);
}

.st-menu-item.is-danger:hover,
.st-menu-item.is-danger:focus-visible {
	background: var(--st-danger-soft);
	color: var(--st-danger);
}

.st-menu-divider {
	height: 1px;
	margin: 4px 4px;
	background: var(--st-border);
}

.st-menu-footer {
	margin-top: 4px;
	padding: 6px 8px 4px;
	border-top: 1px solid var(--st-border);
	display: flex;
	flex-direction: column;
	gap: 3px;
	font-size: 11px;
	color: var(--st-text-faint);
}

.st-menu-meta-row {
	display: flex;
	align-items: center;
	gap: 6px;
	font-variant-numeric: tabular-nums;
}

.st-menu-meta-kind {
	padding: 0 5px;
	height: 16px;
	border-radius: 3px;
	background: var(--st-bg-hover);
	color: var(--st-text-muted);
	font-size: 10px;
	font-weight: 500;
	display: inline-flex;
	align-items: center;
}

.st-menu-meta-path {
	font-family: var(--st-font-mono);
	font-size: 10.5px;
	color: var(--st-text-muted);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}

.st-rename-popover {
	position: fixed;
	z-index: 125;
	width: 268px;
	padding: 10px;
	border-radius: var(--st-radius-md);
	background: var(--st-surface-elevated);
	border: 1px solid var(--st-border);
	box-shadow: var(--st-shadow-md);
}

.st-rename-form {
	display: flex;
	flex-direction: column;
	gap: 8px;
}

.st-rename-input {
	width: 100%;
	height: 32px;
	padding: 0 9px;
	border: 1px solid var(--st-border-strong);
	border-radius: var(--st-radius-sm);
	background: var(--st-surface);
	color: var(--st-text);
	font-family: var(--st-font-sans);
	font-size: 13px;
}

.st-rename-input:focus {
	outline: none;
	border-color: var(--st-accent);
	box-shadow: 0 0 0 2px var(--st-accent-soft);
}

.st-rename-actions {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
}

.st-rename-hint {
	font-size: 10.5px;
	color: var(--st-text-faint);
}

.st-rename-save {
	height: 24px;
	padding: 0 10px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: var(--st-accent);
	color: #ffffff;
	font-size: 11.5px;
	font-weight: 500;
	cursor: pointer;
}

.st-rename-save:hover:not(:disabled) {
	filter: brightness(0.95);
}

.st-rename-save:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}

.st-list-state,
.st-empty-state {
	padding: 28px 12px;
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

@media (max-width: 1024px) {
	.st-sidebar {
		position: absolute;
		top: 50px;
		left: 0;
		bottom: 0;
		height: auto;
		z-index: 40;
		width: min(85vw, 300px) !important;
		min-width: 0;
		max-width: 100vw;
		box-shadow: var(--st-shadow-md);
	}

	.st-sidebar-resizer {
		display: none;
	}
}
</style>
