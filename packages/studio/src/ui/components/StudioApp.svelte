<script lang="ts">
import { onMount, tick } from "svelte";
import type {
	MediaUploadResult,
	StudioFieldDef,
	StudioItemDetail,
	StudioItemSummary,
} from "../../types.ts";
import {
	createItem,
	deleteItem,
	fetchConfig,
	fetchItem,
	fetchItems,
	StudioApiClientError,
	type StudioConfigCollection,
	updateItem,
	uploadMedia,
} from "../api-client.ts";
import ConfirmDeleteModal from "./ConfirmDeleteModal.svelte";
import CreateItemModal from "./CreateItemModal.svelte";
import MarkdownEditor from "./MarkdownEditor.svelte";
import PreviewPane from "./PreviewPane.svelte";
import PropertiesPanel from "./PropertiesPanel.svelte";
import Sidebar from "./Sidebar.svelte";

type StudioTheme = "light" | "dark";
type StudioEditorViewMode = "source" | "live";

interface ToastMessage {
	id: number;
	text: string;
	tone: "success" | "info" | "error";
}

type PendingNavigation =
	| { kind: "collection"; collection: string }
	| { kind: "item"; item: StudioItemSummary }
	| { kind: "create"; parent: StudioItemSummary | null }
	| { kind: "duplicate"; item: StudioItemSummary };

interface ViteFullReloadPayload {
	type?: string;
	path?: string;
}

interface ViteHotContext {
	on: (
		event: string,
		cb: (payload: ViteFullReloadPayload | undefined) => void,
	) => void;
	off?: (
		event: string,
		cb: (payload: ViteFullReloadPayload | undefined) => void,
	) => void;
}

let collections = $state<StudioConfigCollection[]>([]);
let activeCollection = $state<string>("");
let items = $state<StudioItemSummary[]>([]);
let activeItem = $state<StudioItemDetail | null>(null);

let draftFrontmatter = $state<Record<string, unknown>>({});
let draftBody = $state<string>("");
let savedSnapshot = $state<string>("");

let bootstrapping = $state(true);
let loadingItems = $state(false);
let loadingItem = $state(false);
let saving = $state(false);

const SIDEBAR_WIDTH_STORAGE_KEY = "arkiri-studio-sidebar-width";
const VIEW_MODE_STORAGE_KEY = "arkiri-studio-view-mode";
const MIN_SIDEBAR_WIDTH = 210;
const DEFAULT_SIDEBAR_WIDTH = 260;
const MAX_SIDEBAR_WIDTH = 480;

let sidebarOpen = $state(true);
let sidebarWidth = $state(DEFAULT_SIDEBAR_WIDTH);
let previewOpen = $state(true);
let previewWidth = $state(440);
let previewRefreshKey = $state(1);
let suppressPreview = $state(false);
let isCompactViewport = $state(false);
let desktopPaneState = { sidebar: true, preview: true };

let theme = $state<StudioTheme>("light");
let editorViewMode = $state<StudioEditorViewMode>("source");
let isMac = $state(true);

let errorBanner = $state<string | null>(null);
let toasts = $state<ToastMessage[]>([]);

let createModalOpen = $state(false);
let createParentItem = $state<StudioItemSummary | null>(null);
let deleteTarget = $state<StudioItemSummary | null>(null);
let deleting = $state(false);
let deleteError = $state<string | null>(null);

let pendingNav = $state<PendingNavigation | null>(null);

let toastSeq = 0;
let itemsLoadSeq = 0;
let itemLoadSeq = 0;
let lastContentMutationAt = 0;
let hmrPreviewTimer: number | null = null;

const activeCollectionObj = $derived(
	collections.find((col) => col.name === activeCollection) ?? null,
);

const currentSnapshot = $derived(
	serializeDraftState(
		draftFrontmatter,
		draftBody,
		activeCollectionObj?.fields ?? [],
	),
);

const isDirty = $derived(
	activeItem !== null && currentSnapshot !== savedSnapshot,
);

const pageTitleValue = $derived(
	typeof draftFrontmatter.title === "string" ? draftFrontmatter.title : "",
);

const saveShortcutLabel = $derived(isMac ? "⌘S" : "Ctrl+S");

const deleteDescendantCount = $derived.by(() => {
	const target = deleteTarget;
	if (!target) {
		return 0;
	}
	const prefix = `${target.slug}/`;
	return items.filter((entry) => entry.slug.startsWith(prefix)).length;
});

const fieldSuggestions = $derived.by(() => {
	const countMaps: Record<
		"tags" | "category" | "group",
		Map<string, { value: string; count: number; variants: Map<string, number> }>
	> = {
		tags: new Map(),
		category: new Map(),
		group: new Map(),
	};

	const recordValue = (
		fieldName: "tags" | "category" | "group",
		raw: string,
	) => {
		const trimmed = raw.trim();
		if (trimmed.length === 0) {
			return;
		}
		const key = trimmed.toLowerCase();
		const map = countMaps[fieldName];
		let entry = map.get(key);
		if (!entry) {
			entry = { value: trimmed, count: 0, variants: new Map() };
			map.set(key, entry);
		}
		entry.count += 1;
		const variantCount = (entry.variants.get(trimmed) ?? 0) + 1;
		entry.variants.set(trimmed, variantCount);
		const bestCount = entry.variants.get(entry.value) ?? 0;
		if (variantCount > bestCount) {
			entry.value = trimmed;
		}
	};

	for (const item of items) {
		if (item.tags) {
			for (const tag of item.tags) {
				recordValue("tags", tag);
			}
		}
		if (item.category) {
			recordValue("category", item.category);
		}
		if (item.group) {
			recordValue("group", item.group);
		}
	}

	const result: Record<string, Array<{ value: string; count: number }>> = {};
	for (const [fieldName, map] of Object.entries(countMaps)) {
		const list = Array.from(map.values())
			.map(({ value, count }) => ({ value, count }))
			.sort((a, b) => {
				if (b.count !== a.count) {
					return b.count - a.count;
				}
				return a.value.localeCompare(b.value, undefined, {
					sensitivity: "base",
				});
			});
		if (list.length > 0) {
			result[fieldName] = list;
		}
	}

	return result;
});

function clampSidebarWidth(value: number): number {
	const maxWidth =
		typeof window === "undefined"
			? MAX_SIDEBAR_WIDTH
			: Math.max(
					MIN_SIDEBAR_WIDTH,
					Math.min(MAX_SIDEBAR_WIDTH, Math.floor(window.innerWidth * 0.45)),
				);
	return Math.round(Math.min(maxWidth, Math.max(MIN_SIDEBAR_WIDTH, value)));
}

function handleSidebarWidthChange(nextWidth: number) {
	const clamped = clampSidebarWidth(nextWidth);
	sidebarWidth = clamped;
	try {
		window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped));
	} catch {
		// Ignore storage restrictions in private browsing modes.
	}
}

function cloneFrontmatter(
	source: Record<string, unknown>,
): Record<string, unknown> {
	const copy: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(source)) {
		if (Array.isArray(value)) {
			copy[key] = [...value];
		} else {
			copy[key] = value;
		}
	}
	return copy;
}

function getCollectionFields(
	collectionName: string,
): readonly StudioFieldDef[] {
	return collections.find((col) => col.name === collectionName)?.fields ?? [];
}

function canonicalizeValue(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(canonicalizeValue);
	}
	if (value !== null && typeof value === "object") {
		const record = value as Record<string, unknown>;
		const sorted: Record<string, unknown> = {};
		for (const key of Object.keys(record).sort()) {
			if (record[key] !== undefined) {
				sorted[key] = canonicalizeValue(record[key]);
			}
		}
		return sorted;
	}
	return value;
}

function canonicalizeFrontmatter(
	frontmatter: Record<string, unknown>,
	fields: readonly StudioFieldDef[],
): Record<string, unknown> {
	const fieldByName = new Map(fields.map((field) => [field.name, field]));
	const normalized: Record<string, unknown> = {};

	for (const key of Object.keys(frontmatter).sort()) {
		const raw = frontmatter[key];
		if (raw === undefined) {
			continue;
		}
		const field = fieldByName.get(key);
		if (field && !field.required) {
			if (
				(field.type === "date" || field.type === "enum") &&
				(raw === null || (typeof raw === "string" && raw.trim() === ""))
			) {
				continue;
			}
			if (
				(field.type === "string" ||
					field.type === "text" ||
					field.type === "image" ||
					field.type === "url") &&
				(field.default === undefined || field.default === "") &&
				(raw === null || raw === "")
			) {
				continue;
			}
			if (
				field.type === "string[]" &&
				(field.default === undefined ||
					(Array.isArray(field.default) && field.default.length === 0)) &&
				Array.isArray(raw) &&
				raw.length === 0
			) {
				continue;
			}
			if (field.name === "draft" && raw === false) {
				continue;
			}
		}
		normalized[key] = canonicalizeValue(raw);
	}

	return normalized;
}

function serializeFrontmatterState(
	frontmatter: Record<string, unknown>,
	fields: readonly StudioFieldDef[],
): string {
	return JSON.stringify(canonicalizeFrontmatter(frontmatter, fields));
}

function serializeDraftState(
	frontmatter: Record<string, unknown>,
	body: string,
	fields: readonly StudioFieldDef[] = [],
): string {
	const normalizedBody = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	return JSON.stringify({
		frontmatter: canonicalizeFrontmatter(frontmatter, fields),
		body: normalizedBody,
	});
}

function toSummary(detail: StudioItemDetail): StudioItemSummary {
	const summary: StudioItemSummary = {
		id: detail.id,
		slug: detail.slug,
		collection: detail.collection,
		title: detail.title,
		published: detail.published,
		draft: detail.draft,
		isBundle: detail.isBundle,
		filePath: detail.filePath,
		previewUrl: detail.previewUrl,
	};
	if (detail.updated !== undefined) summary.updated = detail.updated;
	if (detail.category !== undefined) summary.category = detail.category;
	if (detail.tags !== undefined) summary.tags = [...detail.tags];
	if (detail.status !== undefined) summary.status = detail.status;
	if (detail.featured !== undefined) summary.featured = detail.featured;
	if (detail.group !== undefined) summary.group = detail.group;
	if (detail.parentId !== undefined) summary.parentId = detail.parentId;
	return summary;
}

function sortItemSummaries(
	list: readonly StudioItemSummary[],
): StudioItemSummary[] {
	return [...list].sort((a, b) => {
		if (a.published !== b.published) {
			return b.published.localeCompare(a.published);
		}
		return a.slug.localeCompare(b.slug);
	});
}

function formatError(error: unknown, fallback: string): string {
	if (error instanceof StudioApiClientError) {
		return error.message;
	}
	if (error instanceof Error && error.message.length > 0) {
		return error.message;
	}
	return fallback;
}

function showToast(
	text: string,
	tone: "success" | "info" | "error" = "success",
) {
	const id = ++toastSeq;
	toasts = [...toasts.slice(-2), { id, text, tone }];
	window.setTimeout(() => {
		toasts = toasts.filter((toast) => toast.id !== id);
	}, 2600);
}

function applyLoadedItem(detail: StudioItemDetail) {
	const fields = getCollectionFields(detail.collection);
	const cloned = cloneFrontmatter(detail.frontmatter);
	activeItem = detail;
	draftFrontmatter = cloned;
	draftBody = detail.body;
	savedSnapshot = serializeDraftState(cloned, detail.body, fields);
	errorBanner = null;
}

function clearActiveItem() {
	activeItem = null;
	draftFrontmatter = {};
	draftBody = "";
	savedSnapshot = "";
}

async function loadItemDetail(collection: string, id: string) {
	const seq = ++itemLoadSeq;
	loadingItem = true;
	errorBanner = null;
	try {
		const detail = await fetchItem(collection, id);
		if (seq !== itemLoadSeq) {
			return;
		}
		applyLoadedItem(detail);
	} catch (error) {
		if (seq !== itemLoadSeq) {
			return;
		}
		errorBanner = formatError(error, "Failed to load document.");
	} finally {
		if (seq === itemLoadSeq) {
			loadingItem = false;
		}
	}
}

async function loadCollection(
	collectionName: string,
	preferredItemId?: string,
) {
	const seq = ++itemsLoadSeq;
	activeCollection = collectionName;
	loadingItems = true;
	errorBanner = null;
	clearActiveItem();

	try {
		const loaded = await fetchItems(collectionName);
		if (seq !== itemsLoadSeq) {
			return;
		}
		items = loaded;
		const target =
			(preferredItemId
				? loaded.find((entry) => entry.id === preferredItemId)
				: undefined) ?? loaded[0];
		if (target) {
			await loadItemDetail(collectionName, target.id);
		}
	} catch (error) {
		if (seq !== itemsLoadSeq) {
			return;
		}
		items = [];
		errorBanner = formatError(error, "Failed to load collection items.");
	} finally {
		if (seq === itemsLoadSeq) {
			loadingItems = false;
		}
	}
}

function requestSelectCollection(collectionName: string) {
	if (collectionName === activeCollection) {
		return;
	}
	if (isDirty) {
		pendingNav = { kind: "collection", collection: collectionName };
		return;
	}
	void loadCollection(collectionName);
}

function requestSelectItem(item: StudioItemSummary) {
	if (
		activeItem?.id === item.id &&
		activeItem?.collection === item.collection
	) {
		if (isCompactViewport) {
			sidebarOpen = false;
		}
		return;
	}
	if (isDirty) {
		pendingNav = { kind: "item", item };
		return;
	}
	if (isCompactViewport) {
		sidebarOpen = false;
	}
	void loadItemDetail(item.collection, item.id);
}

function openCreateModal(parent: StudioItemSummary | null) {
	createParentItem = parent;
	createModalOpen = true;
}

function executePendingNavigation(nav: PendingNavigation) {
	pendingNav = null;
	if (nav.kind === "collection") {
		void loadCollection(nav.collection);
	} else if (nav.kind === "item") {
		if (isCompactViewport) {
			sidebarOpen = false;
		}
		void loadItemDetail(nav.item.collection, nav.item.id);
	} else if (nav.kind === "create") {
		openCreateModal(nav.parent);
	} else if (nav.kind === "duplicate") {
		void performDuplicateItem(nav.item);
	}
}

async function handleSaveAndContinue() {
	if (!pendingNav) {
		return;
	}
	const nav = pendingNav;
	const ok = await handleSave();
	if (ok) {
		executePendingNavigation(nav);
	} else {
		pendingNav = null;
	}
}

function handlePropertyChange(fieldName: string, value: unknown) {
	draftFrontmatter = {
		...draftFrontmatter,
		[fieldName]: value,
	};
}

function handleBodyChange(nextBody: string) {
	draftBody = nextBody;
}

function schedulePreviewRefresh(delayMs = 180) {
	if (hmrPreviewTimer !== null) {
		window.clearTimeout(hmrPreviewTimer);
	}
	hmrPreviewTimer = window.setTimeout(() => {
		hmrPreviewTimer = null;
		if (activeItem) {
			previewRefreshKey += 1;
		}
	}, delayMs);
}

async function handleSave(): Promise<boolean> {
	if (!activeItem || saving) {
		return false;
	}

	const targetCollection = activeItem.collection;
	const targetId = activeItem.id;
	const targetFields = getCollectionFields(targetCollection);
	const sentFrontmatter = cloneFrontmatter(draftFrontmatter);
	const sentBody = draftBody;
	const sentFmCanonical = serializeFrontmatterState(
		sentFrontmatter,
		targetFields,
	);

	saving = true;
	errorBanner = null;
	lastContentMutationAt = Date.now();

	try {
		const updated = await updateItem({
			collection: targetCollection,
			id: targetId,
			frontmatter: sentFrontmatter,
			body: sentBody,
		});

		const stillActive =
			activeItem !== null &&
			activeItem.collection === targetCollection &&
			activeItem.id === targetId;

		if (stillActive) {
			activeItem = updated;
			const currentFmCanonical = serializeFrontmatterState(
				draftFrontmatter,
				targetFields,
			);
			const updatedFmCanonical = serializeFrontmatterState(
				updated.frontmatter,
				targetFields,
			);
			if (
				currentFmCanonical === sentFmCanonical &&
				updatedFmCanonical !== currentFmCanonical
			) {
				draftFrontmatter = cloneFrontmatter(updated.frontmatter);
			}
			// Keep draftBody untouched so saving never triggers full-doc replacement or
			// cursor jump from trailing newline normalization, and never loses edits typed mid-save.
			savedSnapshot = serializeDraftState(
				updated.frontmatter,
				sentBody,
				targetFields,
			);
			errorBanner = null;
		}

		const summary = toSummary(updated);
		items = sortItemSummaries(
			items.map((entry) => (entry.id === summary.id ? summary : entry)),
		);
		lastContentMutationAt = Date.now();
		previewRefreshKey += 1;
		showToast("Saved", "success");
		return true;
	} catch (error) {
		const msg = formatError(error, "Failed to save document.");
		errorBanner = msg;
		showToast("Save failed", "error");
		return false;
	} finally {
		saving = false;
	}
}

async function handleImageUpload(file: File): Promise<MediaUploadResult> {
	if (!activeItem) {
		throw new Error("Select a document before uploading images.");
	}
	try {
		const result = await uploadMedia(
			activeItem.collection,
			activeItem.id,
			file,
		);
		showToast("Image uploaded", "info");
		return result;
	} catch (error) {
		const msg = formatError(error, "Image upload failed.");
		errorBanner = msg;
		showToast("Image upload failed", "error");
		throw error;
	}
}

function handleOpenCreateRoot() {
	if (isDirty) {
		pendingNav = { kind: "create", parent: null };
		return;
	}
	openCreateModal(null);
}

function handleOpenCreateSubpage(parent: StudioItemSummary) {
	if (isDirty) {
		pendingNav = { kind: "create", parent };
		return;
	}
	openCreateModal(parent);
}

function handleItemCreated(created: StudioItemDetail) {
	const createdUnderParent = createParentItem;
	createModalOpen = false;
	createParentItem = null;
	const summary = toSummary(created);
	const updatedExisting = items
		.filter((entry) => entry.id !== summary.id)
		.map((entry) =>
			createdUnderParent &&
			entry.id === createdUnderParent.id &&
			!entry.isBundle
				? { ...entry, isBundle: true }
				: entry,
		);
	items = sortItemSummaries([summary, ...updatedExisting]);
	applyLoadedItem(created);
	lastContentMutationAt = Date.now();
	previewRefreshKey += 1;
	schedulePreviewRefresh(400);
	showToast(`Created "${created.title}"`, "success");

	// When creating a sub-page (especially under a single-file parent promoted to a bundle),
	// refresh collection items so parent metadata (isBundle, filePath, parentId) stays exact.
	if (createdUnderParent) {
		const collectionName = created.collection;
		void fetchItems(collectionName)
			.then((fresh) => {
				if (activeCollection === collectionName) {
					items = fresh;
				}
			})
			.catch(() => {
				// Ignore transient refresh failure; local optimistic state is already applied.
			});
	}
}

async function copyTextToClipboard(text: string): Promise<boolean> {
	try {
		if (
			navigator.clipboard &&
			typeof navigator.clipboard.writeText === "function"
		) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// Fall through to execCommand fallback.
	}
	try {
		const textarea = document.createElement("textarea");
		textarea.value = text;
		textarea.setAttribute("readonly", "");
		textarea.style.position = "fixed";
		textarea.style.opacity = "0";
		textarea.style.pointerEvents = "none";
		document.body.appendChild(textarea);
		textarea.select();
		const ok = document.execCommand("copy");
		document.body.removeChild(textarea);
		return ok;
	} catch {
		return false;
	}
}

function handleCopyLink(item: StudioItemSummary) {
	const absoluteUrl = new URL(
		item.previewUrl,
		window.location.origin,
	).toString();
	void copyTextToClipboard(absoluteUrl).then((ok) => {
		if (ok) {
			showToast("Copied link", "info");
		} else {
			showToast("Failed to copy link", "error");
		}
	});
}

function handleCopyPath(item: StudioItemSummary) {
	void copyTextToClipboard(item.filePath).then((ok) => {
		if (ok) {
			showToast("Copied path", "info");
		} else {
			showToast("Failed to copy path", "error");
		}
	});
}

async function handleRenameItem(item: StudioItemSummary, nextTitle: string) {
	const trimmed = nextTitle.trim();
	if (trimmed.length === 0 || trimmed === item.title) {
		return;
	}
	errorBanner = null;
	lastContentMutationAt = Date.now();

	const isActive =
		activeItem !== null &&
		activeItem.collection === item.collection &&
		activeItem.id === item.id;

	try {
		let updated: StudioItemDetail;
		if (isActive && !isDirty) {
			const nextFrontmatter = {
				...cloneFrontmatter(draftFrontmatter),
				title: trimmed,
			};
			updated = await updateItem({
				collection: item.collection,
				id: item.id,
				frontmatter: nextFrontmatter,
				body: draftBody,
			});
			applyLoadedItem(updated);
		} else {
			const detail = await fetchItem(item.collection, item.id);
			const nextFrontmatter = {
				...cloneFrontmatter(detail.frontmatter),
				title: trimmed,
			};
			updated = await updateItem({
				collection: item.collection,
				id: item.id,
				frontmatter: nextFrontmatter,
				body: detail.body,
			});
			if (isActive && activeItem) {
				const fields = getCollectionFields(item.collection);
				activeItem = {
					...activeItem,
					title: updated.title,
					frontmatter: cloneFrontmatter(updated.frontmatter),
				};
				draftFrontmatter = {
					...draftFrontmatter,
					title: trimmed,
				};
				savedSnapshot = serializeDraftState(
					updated.frontmatter,
					updated.body,
					fields,
				);
			}
		}

		const summary = toSummary(updated);
		items = sortItemSummaries(
			items.map((entry) => (entry.id === summary.id ? summary : entry)),
		);
		lastContentMutationAt = Date.now();
		if (isActive) {
			previewRefreshKey += 1;
		}
		showToast("Renamed", "success");
	} catch (error) {
		const msg = formatError(error, "Failed to rename item.");
		errorBanner = msg;
		showToast("Rename failed", "error");
	}
}

async function handleToggleDraftItem(item: StudioItemSummary) {
	const nextDraft = !item.draft;
	errorBanner = null;
	lastContentMutationAt = Date.now();

	const isActive =
		activeItem !== null &&
		activeItem.collection === item.collection &&
		activeItem.id === item.id;

	try {
		let updated: StudioItemDetail;
		if (isActive && !isDirty) {
			const nextFrontmatter = {
				...cloneFrontmatter(draftFrontmatter),
				draft: nextDraft,
			};
			updated = await updateItem({
				collection: item.collection,
				id: item.id,
				frontmatter: nextFrontmatter,
				body: draftBody,
			});
			applyLoadedItem(updated);
		} else {
			const detail = await fetchItem(item.collection, item.id);
			const nextFrontmatter = {
				...cloneFrontmatter(detail.frontmatter),
				draft: nextDraft,
			};
			updated = await updateItem({
				collection: item.collection,
				id: item.id,
				frontmatter: nextFrontmatter,
				body: detail.body,
			});
			if (isActive && activeItem) {
				const fields = getCollectionFields(item.collection);
				activeItem = {
					...activeItem,
					draft: updated.draft,
					frontmatter: cloneFrontmatter(updated.frontmatter),
				};
				draftFrontmatter = {
					...draftFrontmatter,
					draft: nextDraft,
				};
				savedSnapshot = serializeDraftState(
					updated.frontmatter,
					updated.body,
					fields,
				);
			}
		}

		const summary = toSummary(updated);
		items = sortItemSummaries(
			items.map((entry) => (entry.id === summary.id ? summary : entry)),
		);
		lastContentMutationAt = Date.now();
		if (isActive) {
			previewRefreshKey += 1;
		}
		showToast(nextDraft ? "Moved to Draft" : "Published", "success");
	} catch (error) {
		const msg = formatError(error, "Failed to update draft status.");
		errorBanner = msg;
		showToast("Update failed", "error");
	}
}

function pickUniqueDuplicateLeafSlug(
	source: StudioItemDetail,
	existingItems: readonly StudioItemSummary[],
): string {
	const existingSlugs = new Set(existingItems.map((entry) => entry.slug));
	const leaf = source.slug.split("/").pop() ?? source.slug;
	const parentPrefix = source.parentId
		? `${source.parentId}/`
		: source.slug.includes("/")
			? `${source.slug.slice(0, source.slug.lastIndexOf("/"))}/`
			: "";

	let candidateLeaf = `${leaf}-copy`;
	let counter = 2;
	while (existingSlugs.has(`${parentPrefix}${candidateLeaf}`)) {
		candidateLeaf = `${leaf}-copy-${counter}`;
		counter += 1;
	}
	return candidateLeaf;
}

function handleDuplicateItem(item: StudioItemSummary) {
	if (isDirty) {
		pendingNav = { kind: "duplicate", item };
		return;
	}
	void performDuplicateItem(item);
}

async function performDuplicateItem(item: StudioItemSummary) {
	errorBanner = null;
	lastContentMutationAt = Date.now();

	try {
		const detail = await fetchItem(item.collection, item.id);
		const candidateLeaf = pickUniqueDuplicateLeafSlug(detail, items);
		const createSlug = detail.parentId
			? candidateLeaf
			: detail.slug.includes("/")
				? `${detail.slug.slice(0, detail.slug.lastIndexOf("/"))}/${candidateLeaf}`
				: candidateLeaf;
		const copyTitle = `${detail.title || detail.slug} (Copy)`;
		const clonedFrontmatter = cloneFrontmatter(detail.frontmatter);
		clonedFrontmatter.title = copyTitle;
		clonedFrontmatter.draft = true;

		const created = await createItem({
			collection: detail.collection,
			slug: createSlug,
			...(detail.parentId ? { parentId: detail.parentId } : {}),
			...(detail.isBundle ? { copyMediaFromId: detail.id } : {}),
			title: copyTitle,
			frontmatter: clonedFrontmatter,
			body: detail.body,
			createStyle: detail.isBundle ? "bundle" : "file",
		});

		const summary = toSummary(created);
		items = sortItemSummaries([
			summary,
			...items.filter((entry) => entry.id !== summary.id),
		]);
		applyLoadedItem(created);
		lastContentMutationAt = Date.now();
		previewRefreshKey += 1;
		schedulePreviewRefresh(400);
		showToast("Duplicated", "success");
	} catch (error) {
		const msg = formatError(error, "Failed to duplicate item.");
		errorBanner = msg;
		showToast("Duplicate failed", "error");
	}
}

function handleOpenDeleteModal(item: StudioItemSummary) {
	deleteTarget = item;
	deleteError = null;
}

async function handleConfirmDelete(deleteMediaFlag: boolean) {
	if (!deleteTarget || deleting) {
		return;
	}
	const target = deleteTarget;
	const descendantPrefix = `${target.slug}/`;
	const isRemoved = (entry: { id: string; slug: string }) =>
		entry.id === target.id ||
		(target.isBundle && entry.slug.startsWith(descendantPrefix));
	const deletedWasActive =
		activeItem !== null &&
		activeItem.collection === target.collection &&
		isRemoved(activeItem);

	deleting = true;
	deleteError = null;
	if (hmrPreviewTimer !== null) {
		window.clearTimeout(hmrPreviewTimer);
		hmrPreviewTimer = null;
	}

	if (deletedWasActive) {
		// Unmount preview iframe BEFORE deleting files so it cannot react to
		// Astro/Vite HMR with a stale SSR request for deleted assets.
		suppressPreview = true;
		await tick();
	}

	try {
		await deleteItem(target.collection, target.id, deleteMediaFlag);
		const prevIndex = items.findIndex((entry) => entry.id === target.id);
		const remaining = items.filter((entry) => !isRemoved(entry));
		items = remaining;

		deleteTarget = null;
		showToast(`Deleted "${target.title || target.slug}"`, "info");

		if (deletedWasActive) {
			const nextItem =
				remaining[Math.min(Math.max(prevIndex, 0), remaining.length - 1)] ??
				null;
			if (nextItem) {
				await loadItemDetail(nextItem.collection, nextItem.id);
			} else {
				clearActiveItem();
			}
			suppressPreview = false;
			previewRefreshKey += 1;
		}
	} catch (error) {
		suppressPreview = false;
		deleteError = formatError(error, "Failed to delete item.");
	} finally {
		deleting = false;
		suppressPreview = false;
	}
}

function toggleSidebarPane() {
	const next = !sidebarOpen;
	sidebarOpen = next;
	if (isCompactViewport && next) {
		previewOpen = false;
	} else if (!isCompactViewport) {
		desktopPaneState.sidebar = next;
	}
}

function togglePreviewPane() {
	const next = !previewOpen;
	previewOpen = next;
	if (isCompactViewport && next) {
		sidebarOpen = false;
	} else if (!isCompactViewport) {
		desktopPaneState.preview = next;
	}
}

function closeCompactDrawers() {
	if (isCompactViewport) {
		sidebarOpen = false;
		previewOpen = false;
	}
}

function handleViewModeChange(nextMode: StudioEditorViewMode) {
	if (editorViewMode === nextMode) {
		return;
	}
	editorViewMode = nextMode;
	try {
		window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, nextMode);
	} catch {
		// Ignore storage restrictions in private browsing modes.
	}
}

function resolveEditorImageUrl(rawSrc: string): string | null {
	let src = rawSrc.trim();
	if (src.startsWith("<") && src.endsWith(">")) {
		src = src.slice(1, -1).trim();
	}
	if (src.length === 0) {
		return null;
	}
	if (
		src.startsWith("http://") ||
		src.startsWith("https://") ||
		src.startsWith("data:") ||
		src.startsWith("blob:") ||
		src.startsWith("/")
	) {
		return src;
	}
	if (!activeItem) {
		return null;
	}
	const cleanPath = src.replace(/^(?:\.\/)+/, "");
	if (
		cleanPath.length === 0 ||
		cleanPath.includes("\\") ||
		cleanPath.includes("\0") ||
		cleanPath
			.split("/")
			.some((seg) => seg.length === 0 || seg === "." || seg === "..")
	) {
		return null;
	}
	const params = new URLSearchParams({
		collection: activeItem.collection,
		id: activeItem.id,
		file: cleanPath,
	});
	return `/_studio/api/media?${params.toString()}`;
}

function toggleTheme() {
	const next: StudioTheme = theme === "dark" ? "light" : "dark";
	theme = next;
	document.documentElement.dataset.theme = next;
	try {
		window.localStorage.setItem("arkiri-studio-theme", next);
	} catch {
		// Ignore storage restrictions in private browsing modes.
	}
}

onMount(() => {
	const detectedTheme =
		document.documentElement.dataset.theme === "dark" ? "dark" : "light";
	theme = detectedTheme;
	isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);

	try {
		const storedWidth = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
		if (storedWidth !== null) {
			const parsed = Number.parseInt(storedWidth, 10);
			if (Number.isFinite(parsed)) {
				sidebarWidth = clampSidebarWidth(parsed);
			}
		}
		const storedViewMode = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
		if (storedViewMode === "source" || storedViewMode === "live") {
			editorViewMode = storedViewMode;
		}
	} catch {
		// Ignore storage restrictions in private browsing modes.
	}

	const compactMediaQuery = window.matchMedia("(max-width: 1024px)");
	const syncViewportMode = (matches: boolean, isInitial: boolean) => {
		if (matches) {
			if (!isCompactViewport && !isInitial) {
				desktopPaneState = { sidebar: sidebarOpen, preview: previewOpen };
			}
			isCompactViewport = true;
			sidebarOpen = false;
			previewOpen = false;
		} else {
			if (isCompactViewport) {
				isCompactViewport = false;
				sidebarOpen = desktopPaneState.sidebar;
				previewOpen = desktopPaneState.preview;
			}
		}
	};
	syncViewportMode(compactMediaQuery.matches, true);
	const handleCompactMediaChange = (event: MediaQueryListEvent) => {
		syncViewportMode(event.matches, false);
	};
	compactMediaQuery.addEventListener("change", handleCompactMediaChange);

	const handleGlobalKeydown = (event: KeyboardEvent) => {
		if (
			(event.metaKey || event.ctrlKey) &&
			!event.altKey &&
			event.key.toLowerCase() === "s"
		) {
			event.preventDefault();
			if (activeItem && !saving) {
				void handleSave();
			}
			return;
		}
		if (
			!event.defaultPrevented &&
			(event.metaKey || event.ctrlKey) &&
			event.shiftKey &&
			!event.altKey &&
			event.key.toLowerCase() === "e"
		) {
			event.preventDefault();
			handleViewModeChange(editorViewMode === "live" ? "source" : "live");
			return;
		}
		if (
			event.key === "Escape" &&
			isCompactViewport &&
			(sidebarOpen || previewOpen) &&
			!createModalOpen &&
			!deleteTarget &&
			!pendingNav
		) {
			closeCompactDrawers();
		}
	};

	const handleBeforeUnload = (event: BeforeUnloadEvent) => {
		if (isDirty) {
			event.preventDefault();
			event.returnValue = "";
		}
	};

	const handleBeforeFullReload = (
		payload: ViteFullReloadPayload | undefined,
	) => {
		if (payload && typeof payload === "object") {
			payload.path = "/__studio-ignore-reload.html";
		}
		if (deleting || suppressPreview) {
			return;
		}
		if (
			createModalOpen ||
			(activeItem && Date.now() - lastContentMutationAt < 6000)
		) {
			schedulePreviewRefresh(180);
		}
	};

	const viteHot = (import.meta as ImportMeta & { hot?: ViteHotContext }).hot;
	viteHot?.on("vite:beforeFullReload", handleBeforeFullReload);

	window.addEventListener("keydown", handleGlobalKeydown);
	window.addEventListener("beforeunload", handleBeforeUnload);

	void (async () => {
		try {
			const config = await fetchConfig();
			collections = config.collections;
			const firstCollection =
				config.collections.find((col) => col.name === "posts")?.name ??
				config.collections[0]?.name ??
				"";
			if (firstCollection) {
				await loadCollection(firstCollection);
			}
		} catch (error) {
			errorBanner = formatError(error, "Failed to load Studio configuration.");
		} finally {
			bootstrapping = false;
		}
	})();

	return () => {
		compactMediaQuery.removeEventListener("change", handleCompactMediaChange);
		viteHot?.off?.("vite:beforeFullReload", handleBeforeFullReload);
		if (hmrPreviewTimer !== null) {
			window.clearTimeout(hmrPreviewTimer);
			hmrPreviewTimer = null;
		}
		window.removeEventListener("keydown", handleGlobalKeydown);
		window.removeEventListener("beforeunload", handleBeforeUnload);
	};
});
</script>

<div class="st-shell" class:is-compact={isCompactViewport} data-testid="studio-app">
	{#if isCompactViewport && (sidebarOpen || previewOpen)}
		<div
			class="st-drawer-backdrop"
			aria-hidden="true"
			onclick={closeCompactDrawers}
		></div>
	{/if}

	{#if sidebarOpen}
		<Sidebar
			{collections}
			{activeCollection}
			{items}
			selectedItemId={activeItem?.id ?? null}
			width={sidebarWidth}
			loading={bootstrapping || loadingItems}
			onwidthchange={handleSidebarWidthChange}
			onselectcollection={requestSelectCollection}
			onselectitem={requestSelectItem}
			oncreate={handleOpenCreateRoot}
			onaddsubpage={handleOpenCreateSubpage}
			onrename={handleRenameItem}
			onduplicate={handleDuplicateItem}
			ontoggledraft={handleToggleDraftItem}
			oncopylink={handleCopyLink}
			oncopypath={handleCopyPath}
			ondelete={handleOpenDeleteModal}
		/>
	{/if}

	<main class="st-workspace">
		<header class="st-topbar">
			<div class="st-topbar-left">
				<button
					type="button"
					class="st-icon-btn"
					data-testid="studio-sidebar-toggle"
					aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
					aria-pressed={sidebarOpen}
					title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
					onclick={toggleSidebarPane}
				>
					<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
						<rect x="1.75" y="2.5" width="12.5" height="11" rx="2" stroke="currentColor" stroke-width="1.3" />
						<path d="M5.75 2.75V13.25" stroke="currentColor" stroke-width="1.3" />
					</svg>
				</button>

				<div class="st-breadcrumb" title={activeItem?.filePath ?? ""}>
					{#if activeCollectionObj}
						<span class="st-crumb-col">{activeCollectionObj.label}</span>
					{/if}
					{#if activeItem}
						<span class="st-crumb-sep">/</span>
						<span class="st-crumb-id">{activeItem.id}</span>
						<span class="st-kind-badge">
							{activeItem.isBundle ? "Bundle" : "File"}
						</span>
					{/if}
				</div>
			</div>

			<div class="st-topbar-right">
				{#if activeItem}
					<div
						class="st-status-pill"
						class:is-dirty={isDirty}
						data-testid="studio-dirty-indicator"
						aria-live="polite"
					>
						<span class="st-status-dot"></span>
						<span>
							{#if saving}
								Saving…
							{:else if isDirty}
								Unsaved
							{:else}
								Saved
							{/if}
						</span>
					</div>

					<button
						type="button"
						class="st-save-btn"
						class:is-dirty={isDirty}
						data-testid="studio-save-btn"
						disabled={saving}
						onclick={() => void handleSave()}
					>
						<span>{saving ? "Saving..." : "Save"}</span>
						<kbd class="st-kbd">{saveShortcutLabel}</kbd>
					</button>
				{/if}

				<button
					type="button"
					class="st-icon-btn"
					class:is-active={previewOpen}
					data-testid="studio-preview-toggle"
					aria-label={previewOpen ? "Hide preview pane" : "Show preview pane"}
					aria-pressed={previewOpen}
					title={previewOpen ? "Hide live preview" : "Show live preview"}
					onclick={togglePreviewPane}
				>
					<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
						<rect x="1.75" y="2.5" width="12.5" height="11" rx="2" stroke="currentColor" stroke-width="1.3" />
						<path d="M10.25 2.75V13.25" stroke="currentColor" stroke-width="1.3" />
					</svg>
				</button>

				<button
					type="button"
					class="st-icon-btn"
					data-testid="studio-theme-toggle"
					aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
					title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
					onclick={toggleTheme}
				>
					{#if theme === "dark"}
						<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
							<circle cx="8" cy="8" r="3" stroke="currentColor" stroke-width="1.3" />
							<path
								d="M8 1.75V3M8 13V14.25M1.75 8H3M13 8H14.25M3.58 3.58L4.46 4.46M11.54 11.54L12.42 12.42M12.42 3.58L11.54 4.46M4.46 11.54L3.58 12.42"
								stroke="currentColor"
								stroke-width="1.3"
								stroke-linecap="round"
							/>
						</svg>
					{:else}
						<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
							<path
								d="M12.8 9.65A5.25 5.25 0 0 1 6.35 3.2A5.5 5.5 0 1 0 12.8 9.65Z"
								stroke="currentColor"
								stroke-width="1.3"
								stroke-linecap="round"
								stroke-linejoin="round"
							/>
						</svg>
					{/if}
				</button>
			</div>
		</header>

		{#if errorBanner}
			<div class="st-error-banner" role="alert" data-testid="studio-error-banner">
				<span class="st-error-text">{errorBanner}</span>
				<button
					type="button"
					class="st-error-dismiss"
					aria-label="Dismiss error"
					onclick={() => {
						errorBanner = null;
					}}
				>
					×
				</button>
			</div>
		{/if}

		<div class="st-canvas-scroll">
			{#if bootstrapping || loadingItem}
				<div class="st-canvas-state">
					<p class="st-canvas-state-text">Loading document...</p>
				</div>
			{:else if activeItem && activeCollectionObj}
				<div class="st-document">
					<input
						type="text"
						class="st-page-title"
						data-testid="studio-prop-title"
						aria-label="Title"
						placeholder="Untitled"
						value={pageTitleValue}
						oninput={(event) =>
							handlePropertyChange(
								"title",
								(event.currentTarget as HTMLInputElement).value,
							)}
					/>

					<PropertiesPanel
						fields={activeCollectionObj.fields}
						frontmatter={draftFrontmatter}
						docKey={`${activeItem.collection}/${activeItem.id}`}
						excludeFields={["title"]}
						{fieldSuggestions}
						onchange={handlePropertyChange}
						onuploadimage={handleImageUpload}
					/>

					<hr class="st-doc-divider" />

					<div class="st-editor-host">
						<MarkdownEditor
							value={draftBody}
							docKey={`${activeItem.collection}/${activeItem.id}`}
							{theme}
							viewMode={editorViewMode}
							onViewModeChange={handleViewModeChange}
							resolveImageUrl={resolveEditorImageUrl}
							onchange={handleBodyChange}
							onsave={() => {
								void handleSave();
							}}
							onuploadimage={handleImageUpload}
						/>
					</div>
				</div>
			{:else}
				<div class="st-canvas-empty">
					<h2 class="st-canvas-empty-title">
						{activeCollectionObj
							? `No ${activeCollectionObj.label.toLowerCase()} selected`
							: "Arkiri Studio"}
					</h2>
					<p class="st-canvas-empty-sub">
						Pick an entry from the sidebar or create a new Markdown document to start writing.
					</p>
					{#if activeCollectionObj}
						<button
							type="button"
							class="st-empty-create-btn"
							onclick={handleOpenCreateRoot}
						>
							+ New {activeCollectionObj.label}
						</button>
					{/if}
				</div>
			{/if}
		</div>
	</main>

	{#if previewOpen}
		<PreviewPane
			previewUrl={suppressPreview ? null : (activeItem?.previewUrl ?? null)}
			refreshKey={previewRefreshKey}
			width={previewWidth}
			collection={activeItem?.collection ?? activeCollection}
			itemId={suppressPreview ? null : (activeItem?.id ?? null)}
			isBundle={activeItem?.isBundle ?? false}
			frontmatter={draftFrontmatter}
			body={draftBody}
			{theme}
			{isDirty}
			onwidthchange={(nextWidth) => {
				previewWidth = nextWidth;
			}}
			onrefresh={() => {
				previewRefreshKey += 1;
			}}
		/>
	{/if}
</div>

<CreateItemModal
	open={createModalOpen}
	collection={activeCollectionObj}
	parentItem={createParentItem}
	onclose={() => {
		createModalOpen = false;
		createParentItem = null;
	}}
	oncreated={handleItemCreated}
/>

<ConfirmDeleteModal
	open={deleteTarget !== null}
	item={deleteTarget}
	descendantCount={deleteDescendantCount}
	submitting={deleting}
	error={deleteError}
	onclose={() => {
		if (!deleting) {
			deleteTarget = null;
			deleteError = null;
		}
	}}
	onconfirm={(deleteMediaFlag) => {
		void handleConfirmDelete(deleteMediaFlag);
	}}
/>

{#if pendingNav}
	<div
		class="st-unsaved-backdrop"
		role="presentation"
		onclick={(event) => {
			if (event.target === event.currentTarget) {
				pendingNav = null;
			}
		}}
		onkeydown={(event) => {
			if (event.key === "Escape") {
				pendingNav = null;
			}
		}}
	>
		<div
			class="st-unsaved-modal"
			role="dialog"
			aria-modal="true"
			aria-labelledby="st-unsaved-title"
			data-testid="studio-unsaved-modal"
		>
			<h2 id="st-unsaved-title" class="st-unsaved-title">Unsaved changes</h2>
			<p class="st-unsaved-desc">
				You have unsaved edits in <strong>{activeItem?.title || activeItem?.id}</strong>.
				{#if pendingNav.kind === "create"}
					Save them before creating a new document?
				{:else if pendingNav.kind === "duplicate"}
					Save them before duplicating?
				{:else}
					Save them before switching?
				{/if}
			</p>
			<div class="st-unsaved-actions">
				<button
					type="button"
					class="st-btn-ghost"
					onclick={() => {
						pendingNav = null;
					}}
				>
					Cancel
				</button>
				<button
					type="button"
					class="st-btn-discard"
					data-testid="studio-unsaved-discard"
					onclick={() => {
						if (pendingNav) {
							executePendingNavigation(pendingNav);
						}
					}}
				>
					Discard
				</button>
				<button
					type="button"
					class="st-btn-save-continue"
					data-testid="studio-unsaved-save"
					disabled={saving}
					onclick={() => {
						void handleSaveAndContinue();
					}}
				>
					{saving ? "Saving..." : "Save & continue"}
				</button>
			</div>
		</div>
	</div>
{/if}

{#if toasts.length > 0}
	<div class="st-toast-stack" aria-live="polite" aria-atomic="true">
		{#each toasts as toast (toast.id)}
			<div
				class="st-toast"
				class:is-error={toast.tone === "error"}
				class:is-success={toast.tone === "success"}
				data-testid="studio-toast"
			>
				<span class="st-toast-dot"></span>
				<span>{toast.text}</span>
			</div>
		{/each}
	</div>
{/if}

<style>
.st-shell {
	position: relative;
	width: 100vw;
	height: 100vh;
	display: flex;
	overflow: hidden;
	background: var(--st-bg);
	color: var(--st-text);
}

.st-drawer-backdrop {
	position: absolute;
	top: 50px;
	left: 0;
	right: 0;
	bottom: 0;
	z-index: 35;
	background: rgba(15, 15, 15, 0.32);
}

.st-workspace {
	flex: 1;
	min-width: 0;
	height: 100%;
	display: flex;
	flex-direction: column;
	overflow: hidden;
	background: var(--st-bg);
}

.st-topbar {
	position: relative;
	z-index: 45;
	height: 50px;
	padding: 0 14px;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	border-bottom: 1px solid var(--st-border);
	background: var(--st-bg);
	flex-shrink: 0;
	overflow: hidden;
}

.st-topbar-left,
.st-topbar-right {
	display: flex;
	align-items: center;
	gap: 7px;
	min-width: 0;
}

.st-topbar-left {
	flex: 1;
	overflow: hidden;
}

.st-topbar-right {
	flex-shrink: 0;
}

.st-breadcrumb {
	flex: 1;
	display: flex;
	align-items: center;
	gap: 7px;
	min-width: 0;
	overflow: hidden;
	font-size: 14px;
	color: var(--st-text-muted);
}

.st-crumb-col {
	font-weight: 500;
	color: var(--st-text-muted);
	flex-shrink: 0;
}

.st-crumb-sep {
	color: var(--st-text-faint);
	flex-shrink: 0;
}

.st-crumb-id {
	color: var(--st-text);
	font-family: var(--st-font-mono);
	font-size: 14px;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}

.st-kind-badge {
	height: 22px;
	padding: 0 8px;
	border-radius: 999px;
	background: var(--st-bg-hover);
	color: var(--st-text-muted);
	font-size: 12px;
	font-weight: 500;
	display: inline-flex;
	align-items: center;
	flex-shrink: 0;
}

.st-status-pill {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	padding: 0 6px;
	font-size: 13.5px;
	color: var(--st-text-faint);
	user-select: none;
}

.st-status-dot {
	width: 7px;
	height: 7px;
	border-radius: 999px;
	background: var(--st-success);
}

.st-status-pill.is-dirty {
	color: var(--st-warning);
	font-weight: 500;
}

.st-status-pill.is-dirty .st-status-dot {
	background: var(--st-danger);
}

.st-save-btn {
	height: 32px;
	padding: 0 11px;
	border: 1px solid var(--st-border-strong);
	border-radius: var(--st-radius-sm);
	background: var(--st-surface);
	color: var(--st-text);
	font-size: 13.5px;
	font-weight: 500;
	display: inline-flex;
	align-items: center;
	gap: 7px;
	cursor: pointer;
	transition: background-color 110ms ease, border-color 110ms ease, color 110ms ease;
}

.st-save-btn:hover:not(:disabled) {
	background: var(--st-bg-hover);
}

.st-save-btn.is-dirty {
	background: var(--st-accent);
	border-color: var(--st-accent);
	color: #ffffff;
}

.st-save-btn.is-dirty:hover:not(:disabled) {
	filter: brightness(0.95);
}

.st-save-btn.is-dirty .st-kbd {
	background: rgba(255, 255, 255, 0.2);
	color: #ffffff;
	border-color: transparent;
}

.st-save-btn:disabled {
	opacity: 0.55;
	cursor: wait;
}

.st-kbd {
	padding: 1px 5px;
	border-radius: 3px;
	border: 1px solid var(--st-border);
	background: var(--st-bg-subtle);
	color: var(--st-text-muted);
	font-family: var(--st-font-mono);
	font-size: 11.5px;
	line-height: 1.35;
}

.st-icon-btn {
	width: 32px;
	height: 32px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-muted);
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	transition: background-color 110ms ease, color 110ms ease;
}

.st-icon-btn:hover {
	background: var(--st-bg-hover);
	color: var(--st-text);
}

.st-icon-btn.is-active {
	background: var(--st-bg-active);
	color: var(--st-text);
}

.st-error-banner {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	padding: 8px 16px;
	background: var(--st-danger-soft);
	border-bottom: 1px solid var(--st-danger);
	color: var(--st-danger);
	font-size: 12.5px;
	flex-shrink: 0;
}

.st-error-text {
	min-width: 0;
	word-break: break-word;
}

.st-error-dismiss {
	width: 22px;
	height: 22px;
	border-radius: var(--st-radius-sm);
	color: var(--st-danger);
	font-size: 16px;
	line-height: 1;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
}

.st-error-dismiss:hover {
	background: var(--st-danger-soft);
}

.st-canvas-scroll {
	flex: 1;
	min-height: 0;
	overflow-y: auto;
	overflow-x: hidden;
}

.st-document {
	max-width: 780px;
	width: 100%;
	margin: 0 auto;
	padding: 28px 36px 72px;
	display: flex;
	flex-direction: column;
}

.st-page-title {
	width: 100%;
	padding: 4px 2px;
	border: none;
	background: transparent;
	color: var(--st-text);
	font-family: var(--st-font-sans);
	font-size: 30px;
	font-weight: 700;
	line-height: 1.25;
	letter-spacing: -0.025em;
}

.st-page-title::placeholder {
	color: var(--st-text-faint);
}

.st-page-title:focus {
	outline: none;
}

.st-doc-divider {
	border: none;
	border-top: 1px solid var(--st-border);
	margin: 2px 0 16px;
}

.st-editor-host {
	min-height: 360px;
}

.st-canvas-state,
.st-canvas-empty {
	height: 100%;
	min-height: 320px;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	padding: 32px;
	text-align: center;
	gap: 8px;
}

.st-canvas-state-text {
	margin: 0;
	font-size: 13px;
	color: var(--st-text-muted);
}

.st-canvas-empty-title {
	margin: 0;
	font-size: 16px;
	font-weight: 600;
	color: var(--st-text);
}

.st-canvas-empty-sub {
	margin: 0;
	max-width: 320px;
	font-size: 13px;
	color: var(--st-text-muted);
	line-height: 1.5;
}

.st-empty-create-btn {
	margin-top: 8px;
	height: 32px;
	padding: 0 14px;
	border: 1px solid var(--st-border-strong);
	border-radius: var(--st-radius-md);
	background: var(--st-surface);
	color: var(--st-text);
	font-size: 13px;
	font-weight: 500;
	cursor: pointer;
}

.st-empty-create-btn:hover {
	background: var(--st-bg-hover);
}

.st-unsaved-backdrop {
	position: fixed;
	inset: 0;
	z-index: 110;
	background: rgba(15, 15, 15, 0.42);
	backdrop-filter: blur(2px);
	display: flex;
	align-items: center;
	justify-content: center;
	padding: 20px;
}

.st-unsaved-modal {
	width: 100%;
	max-width: 410px;
	padding: 20px;
	background: var(--st-surface-elevated);
	border: 1px solid var(--st-border);
	border-radius: var(--st-radius-lg);
	box-shadow: var(--st-shadow-md);
	display: flex;
	flex-direction: column;
	gap: 12px;
}

.st-unsaved-title {
	margin: 0;
	font-size: 15.5px;
	font-weight: 600;
}

.st-unsaved-desc {
	margin: 0;
	font-size: 13px;
	color: var(--st-text-muted);
	line-height: 1.5;
}

.st-unsaved-actions {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: 8px;
	margin-top: 4px;
}

.st-btn-ghost,
.st-btn-discard,
.st-btn-save-continue {
	height: 31px;
	padding: 0 12px;
	border-radius: var(--st-radius-md);
	font-size: 12.5px;
	font-weight: 500;
	cursor: pointer;
}

.st-btn-ghost {
	border: 1px solid var(--st-border-strong);
	background: var(--st-surface);
	color: var(--st-text);
}

.st-btn-ghost:hover {
	background: var(--st-bg-hover);
}

.st-btn-discard {
	border: 1px solid transparent;
	background: var(--st-danger-soft);
	color: var(--st-danger);
}

.st-btn-discard:hover {
	filter: brightness(0.95);
}

.st-btn-save-continue {
	border: 1px solid transparent;
	background: var(--st-accent);
	color: #ffffff;
}

.st-btn-save-continue:hover:not(:disabled) {
	filter: brightness(0.95);
}

.st-toast-stack {
	position: fixed;
	right: 18px;
	bottom: 18px;
	z-index: 120;
	display: flex;
	flex-direction: column;
	gap: 8px;
	pointer-events: none;
}

.st-toast {
	display: inline-flex;
	align-items: center;
	gap: 8px;
	padding: 8px 13px;
	border-radius: var(--st-radius-md);
	background: var(--st-surface-elevated);
	border: 1px solid var(--st-border);
	box-shadow: var(--st-shadow-md);
	color: var(--st-text);
	font-size: 12.5px;
	font-weight: 500;
}

.st-toast-dot {
	width: 7px;
	height: 7px;
	border-radius: 999px;
	background: var(--st-accent);
}

.st-toast.is-success .st-toast-dot {
	background: var(--st-success);
}

.st-toast.is-error .st-toast-dot {
	background: var(--st-danger);
}

@media (max-width: 768px) {
	.st-topbar {
		padding: 0 8px;
		gap: 6px;
	}

	.st-kind-badge {
		display: none;
	}

	.st-document {
		padding: 20px 18px 64px;
	}

	.st-page-title {
		font-size: 24px;
	}
}

@media (max-width: 640px) {
	.st-crumb-col,
	.st-crumb-sep,
	.st-save-btn .st-kbd {
		display: none;
	}
}
</style>
