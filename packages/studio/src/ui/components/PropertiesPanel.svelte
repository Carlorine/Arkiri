<script lang="ts">
import type { MediaUploadResult, StudioFieldDef } from "../../types.ts";

export interface FieldSuggestion {
	value: string;
	count: number;
}

type TagSuggestionOption =
	| { kind: "existing"; value: string; count: number }
	| { kind: "create"; value: string };

interface Props {
	fields: readonly StudioFieldDef[];
	frontmatter: Record<string, unknown>;
	docKey?: string;
	excludeFields?: readonly string[];
	disabled?: boolean;
	fieldSuggestions?: Readonly<Record<string, readonly FieldSuggestion[]>>;
	onchange: (fieldName: string, value: unknown) => void;
	onuploadimage: (file: File) => Promise<MediaUploadResult>;
}

const {
	fields,
	frontmatter,
	docKey = "",
	excludeFields = [],
	disabled = false,
	fieldSuggestions = {},
	onchange,
	onuploadimage,
}: Props = $props();

let collapsed = $state(false);
let tagDrafts = $state<Record<string, string>>({});
let openSuggestField = $state<string | null>(null);
let suggestActiveIndex = $state(0);
let suggestNavigated = $state(false);
let uploadingField = $state<string | null>(null);
let uploadErrors = $state<Record<string, string>>({});
let fileInputs = $state<Record<string, HTMLInputElement | null>>({});
let lastDocKey = "";

$effect(() => {
	if (docKey !== lastDocKey) {
		lastDocKey = docKey;
		tagDrafts = {};
		uploadErrors = {};
		openSuggestField = null;
		suggestActiveIndex = 0;
		suggestNavigated = false;
	}
});

const visibleFields = $derived(
	fields.filter((field) => !excludeFields.includes(field.name)),
);

const summaryPublished = $derived(
	typeof frontmatter.published === "string" && frontmatter.published.length > 0
		? frontmatter.published
		: null,
);

const summaryDraft = $derived.by(() => {
	if (typeof frontmatter.draft === "boolean") {
		return frontmatter.draft;
	}
	return fields.some((field) => field.name === "draft") ? false : null;
});

const summaryTagCount = $derived(
	Array.isArray(frontmatter.tags) ? frontmatter.tags.length : null,
);

const summaryStatus = $derived(
	typeof frontmatter.status === "string" && frontmatter.status.length > 0
		? frontmatter.status
		: null,
);

function getStringValue(field: StudioFieldDef): string {
	const raw = frontmatter[field.name];
	if (typeof raw === "string") {
		return raw;
	}
	return "";
}

function getBooleanValue(field: StudioFieldDef): boolean {
	const raw = frontmatter[field.name];
	if (typeof raw === "boolean") {
		return raw;
	}
	// Existing Markdown files that omit `draft` are published (`false`) in both
	// Astro Content Collections (`zodDefault: false`) and `LocalFsStorageAdapter`.
	if (field.name === "draft") {
		return false;
	}
	return typeof field.default === "boolean" ? field.default : false;
}

function getTagsValue(field: StudioFieldDef): string[] {
	const raw = frontmatter[field.name];
	if (Array.isArray(raw)) {
		return raw.filter((item): item is string => typeof item === "string");
	}
	return [];
}

function rankSuggestions(
	candidates: readonly FieldSuggestion[],
	query: string,
	excludeLower: ReadonlySet<string>,
): FieldSuggestion[] {
	const q = query.trim().toLowerCase();
	const scored: Array<{ item: FieldSuggestion; tier: number }> = [];

	for (const item of candidates) {
		const lower = item.value.toLowerCase();
		if (excludeLower.has(lower)) {
			continue;
		}
		if (q.length === 0) {
			scored.push({ item, tier: 0 });
			continue;
		}
		if (lower === q) {
			scored.push({ item, tier: 3 });
		} else if (lower.startsWith(q)) {
			scored.push({ item, tier: 2 });
		} else if (lower.includes(q)) {
			scored.push({ item, tier: 1 });
		}
	}

	scored.sort((a, b) => {
		if (b.tier !== a.tier) {
			return b.tier - a.tier;
		}
		if (b.item.count !== a.item.count) {
			return b.item.count - a.item.count;
		}
		return a.item.value.localeCompare(b.item.value, undefined, {
			sensitivity: "base",
		});
	});

	return scored.map((entry) => entry.item);
}

function getTagSuggestionOptions(field: StudioFieldDef): TagSuggestionOption[] {
	const draft = tagDrafts[field.name] ?? "";
	const existing = getTagsValue(field);
	const excludeLower = new Set(existing.map((tag) => tag.toLowerCase()));
	const candidates = fieldSuggestions[field.name] ?? [];
	const matches = rankSuggestions(candidates, draft, excludeLower);

	const options: TagSuggestionOption[] = matches.map((item) => ({
		kind: "existing",
		value: item.value,
		count: item.count,
	}));

	const trimmed = draft.trim();
	const trimmedLower = trimmed.toLowerCase();
	if (
		trimmed.length > 0 &&
		!excludeLower.has(trimmedLower) &&
		!matches.some((item) => item.value.toLowerCase() === trimmedLower)
	) {
		options.push({ kind: "create", value: trimmed });
	}

	return options;
}

function getStringSuggestions(field: StudioFieldDef): FieldSuggestion[] {
	const candidates = fieldSuggestions[field.name];
	if (!candidates || candidates.length === 0) {
		return [];
	}
	const currentVal = getStringValue(field);
	const matches = rankSuggestions(candidates, currentVal, new Set());
	if (matches.length === 1 && matches[0]?.value === currentVal.trim()) {
		return [];
	}
	return matches;
}

function openSuggestions(fieldName: string) {
	openSuggestField = fieldName;
	suggestActiveIndex = 0;
	suggestNavigated = false;
}

function closeSuggestions(fieldName?: string) {
	if (!fieldName || openSuggestField === fieldName) {
		openSuggestField = null;
		suggestActiveIndex = 0;
		suggestNavigated = false;
	}
}

function addTag(field: StudioFieldDef, rawValue: string) {
	const cleaned = rawValue.trim();
	if (cleaned.length === 0) {
		return;
	}
	const existing = getTagsValue(field);
	const cleanedLower = cleaned.toLowerCase();
	if (!existing.some((tag) => tag.toLowerCase() === cleanedLower)) {
		onchange(field.name, [...existing, cleaned]);
	}
	tagDrafts = { ...tagDrafts, [field.name]: "" };
	suggestActiveIndex = 0;
	suggestNavigated = false;
}

function removeTag(field: StudioFieldDef, tagToRemove: string) {
	const existing = getTagsValue(field);
	onchange(
		field.name,
		existing.filter((tag) => tag !== tagToRemove),
	);
}

function selectTagOption(field: StudioFieldDef, option: TagSuggestionOption) {
	addTag(field, option.value);
}

function handleTagKeydown(event: KeyboardEvent, field: StudioFieldDef) {
	const draft = tagDrafts[field.name] ?? "";
	const options = getTagSuggestionOptions(field);
	const isOpen = openSuggestField === field.name && options.length > 0;

	if (event.key === "ArrowDown") {
		if (options.length > 0) {
			event.preventDefault();
			if (!isOpen) {
				openSuggestField = field.name;
				suggestActiveIndex = 0;
			} else {
				suggestActiveIndex = (suggestActiveIndex + 1) % options.length;
			}
			suggestNavigated = true;
		}
		return;
	}

	if (event.key === "ArrowUp") {
		if (isOpen) {
			event.preventDefault();
			suggestActiveIndex =
				(suggestActiveIndex - 1 + options.length) % options.length;
			suggestNavigated = true;
		}
		return;
	}

	if (event.key === "Escape") {
		if (openSuggestField === field.name) {
			event.preventDefault();
			closeSuggestions(field.name);
		}
		return;
	}

	if (event.key === "Tab") {
		if (isOpen && (draft.trim().length > 0 || suggestNavigated)) {
			const clamped = Math.min(suggestActiveIndex, options.length - 1);
			const picked = options[clamped];
			if (picked) {
				event.preventDefault();
				selectTagOption(field, picked);
			}
		}
		return;
	}

	if (event.key === "Enter") {
		event.preventDefault();
		if (isOpen) {
			const clamped = Math.min(suggestActiveIndex, options.length - 1);
			const picked = options[clamped];
			if (picked) {
				selectTagOption(field, picked);
				return;
			}
		}
		addTag(field, draft);
		return;
	}

	if (event.key === ",") {
		event.preventDefault();
		addTag(field, draft);
		return;
	}

	if (event.key === "Backspace" && draft.length === 0) {
		const existing = getTagsValue(field);
		if (existing.length > 0) {
			event.preventDefault();
			onchange(field.name, existing.slice(0, -1));
		}
	}
}

function handleTagBlur(field: StudioFieldDef) {
	closeSuggestions(field.name);
	const draft = tagDrafts[field.name] ?? "";
	if (draft.trim().length > 0) {
		addTag(field, draft);
	}
}

function selectStringSuggestion(field: StudioFieldDef, value: string) {
	onchange(field.name, value);
	closeSuggestions(field.name);
}

function handleStringKeydown(event: KeyboardEvent, field: StudioFieldDef) {
	const matches = getStringSuggestions(field);
	const isOpen = openSuggestField === field.name && matches.length > 0;

	if (event.key === "ArrowDown") {
		if (matches.length > 0) {
			event.preventDefault();
			if (!isOpen) {
				openSuggestField = field.name;
				suggestActiveIndex = 0;
			} else {
				suggestActiveIndex = (suggestActiveIndex + 1) % matches.length;
			}
			suggestNavigated = true;
		}
		return;
	}

	if (event.key === "ArrowUp") {
		if (isOpen) {
			event.preventDefault();
			suggestActiveIndex =
				(suggestActiveIndex - 1 + matches.length) % matches.length;
			suggestNavigated = true;
		}
		return;
	}

	if (event.key === "Escape") {
		if (openSuggestField === field.name) {
			event.preventDefault();
			closeSuggestions(field.name);
		}
		return;
	}

	if (event.key === "Enter" && isOpen && suggestNavigated) {
		const clamped = Math.min(suggestActiveIndex, matches.length - 1);
		const picked = matches[clamped];
		if (picked) {
			event.preventDefault();
			selectStringSuggestion(field, picked.value);
		}
		return;
	}

	if (event.key === "Tab" && isOpen && suggestNavigated) {
		const clamped = Math.min(suggestActiveIndex, matches.length - 1);
		const picked = matches[clamped];
		if (picked) {
			event.preventDefault();
			selectStringSuggestion(field, picked.value);
		}
	}
}

async function uploadImageForField(field: StudioFieldDef, file: File) {
	uploadingField = field.name;
	uploadErrors = { ...uploadErrors, [field.name]: "" };
	try {
		const result = await onuploadimage(file);
		onchange(field.name, result.url);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Failed to upload image.";
		uploadErrors = { ...uploadErrors, [field.name]: message };
	} finally {
		uploadingField = null;
	}
}

function handleImageFileSelected(event: Event, field: StudioFieldDef) {
	const input = event.currentTarget as HTMLInputElement;
	const file = input.files?.[0];
	input.value = "";
	if (!file) {
		return;
	}
	void uploadImageForField(field, file);
}

function handleImagePaste(event: ClipboardEvent, field: StudioFieldDef) {
	if (disabled) {
		return;
	}
	const items = event.clipboardData?.items;
	if (!items) {
		return;
	}
	for (const item of items) {
		if (item.kind === "file" && item.type.startsWith("image/")) {
			const file = item.getAsFile();
			if (file) {
				event.preventDefault();
				void uploadImageForField(field, file);
				return;
			}
		}
	}
}

function isSafeHttpUrl(value: string): boolean {
	return value.startsWith("http://") || value.startsWith("https://");
}
</script>

<section class="st-props" data-testid="studio-properties" aria-label="Document properties">
	<div class="st-props-header">
		<button
			type="button"
			class="st-props-toggle"
			data-testid="studio-properties-toggle"
			aria-expanded={!collapsed}
			onclick={() => {
				collapsed = !collapsed;
			}}
		>
			<svg
				class="st-chevron"
				class:is-collapsed={collapsed}
				width="12"
				height="12"
				viewBox="0 0 16 16"
				fill="none"
				aria-hidden="true"
			>
				<path
					d="M4.5 6L8 9.5L11.5 6"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
			<span class="st-props-heading">Properties</span>
		</button>

		{#if collapsed}
			<div class="st-props-summary">
				{#if summaryPublished}
					<span class="st-summary-chip">{summaryPublished}</span>
				{/if}
				{#if summaryDraft !== null}
					<span class="st-summary-chip" class:is-draft={summaryDraft}>
						{summaryDraft ? "Draft" : "Published"}
					</span>
				{/if}
				{#if summaryStatus}
					<span class="st-summary-chip">{summaryStatus}</span>
				{/if}
				{#if summaryTagCount !== null}
					<span class="st-summary-chip">
						{summaryTagCount} {summaryTagCount === 1 ? "tag" : "tags"}
					</span>
				{/if}
			</div>
		{/if}
	</div>

	{#if !collapsed}
		<div class="st-props-table">
			{#each visibleFields as field (field.name)}
				<div class="st-prop-row">
					<div class="st-prop-label" title={field.description ?? field.label}>
						<span class="st-prop-icon" aria-hidden="true">
							{#if field.type === "date"}
								<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
									<rect x="2.25" y="3.25" width="11.5" height="10.5" rx="2" stroke="currentColor" stroke-width="1.25" />
									<path d="M5.25 1.75V4M10.75 1.75V4M2.25 6.5H13.75" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
								</svg>
							{:else if field.type === "boolean"}
								<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
									<rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2.5" stroke="currentColor" stroke-width="1.25" />
									<path d="M5.25 8.1L7.1 9.95L10.9 6.15" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
								</svg>
							{:else if field.type === "string[]"}
								<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
									<path d="M2.75 6H13.25M2.75 10H13.25M6.25 2.75L5 13.25M11 2.75L9.75 13.25" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
								</svg>
							{:else if field.type === "enum"}
								<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
									<circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.25" />
									<path d="M5.75 7.25L8 9.5L10.25 7.25" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
								</svg>
							{:else if field.type === "image"}
								<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
									<rect x="2.25" y="3" width="11.5" height="10" rx="1.75" stroke="currentColor" stroke-width="1.25" />
									<circle cx="5.75" cy="6.25" r="1.1" fill="currentColor" />
									<path d="M3.5 11.5L6.5 8.5L9 11L10.75 9.25L13 11.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
								</svg>
							{:else if field.type === "url"}
								<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
									<path d="M6.75 9.25L9.25 6.75M7.5 4.75L8.75 3.5C9.85 2.4 11.65 2.4 12.75 3.5C13.85 4.6 13.85 6.4 12.75 7.5L11.5 8.75M8.5 11.25L7.25 12.5C6.15 13.6 4.35 13.6 3.25 12.5C2.15 11.4 2.15 9.6 3.25 8.5L4.5 7.25" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
								</svg>
							{:else}
								<svg width="13" height="13" viewBox="0 0 16 16" fill="none">
									<path d="M3 4.5H13M3 8H10.5M3 11.5H8.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
								</svg>
							{/if}
						</span>
						<span class="st-prop-name">{field.label}</span>
						{#if field.required}
							<span class="st-prop-required" title="Required">*</span>
						{/if}
					</div>

					<div class="st-prop-value">
						{#if field.type === "boolean"}
							{@const checked = getBooleanValue(field)}
							<button
								type="button"
								role="switch"
								class="st-switch"
								class:is-checked={checked}
								aria-checked={checked}
								aria-label={field.label}
								data-testid={`studio-prop-${field.name}`}
								{disabled}
								onclick={() => onchange(field.name, !checked)}
							>
								<span class="st-switch-track">
									<span class="st-switch-thumb"></span>
								</span>
								<span class="st-switch-text">
									{#if field.name === "draft"}
										{checked ? "Draft" : "Published"}
									{:else}
										{checked ? "Yes" : "No"}
									{/if}
								</span>
							</button>
						{:else if field.type === "date"}
							{@const dateVal = getStringValue(field)}
							<div class="st-inline-control">
								<input
									type="date"
									class="st-input st-date-input"
									data-testid={`studio-prop-${field.name}`}
									aria-label={field.label}
									value={dateVal}
									{disabled}
									oninput={(event) =>
										onchange(
											field.name,
											(event.currentTarget as HTMLInputElement).value,
										)}
								/>
								{#if !field.required && dateVal.length > 0}
									<button
										type="button"
										class="st-clear-btn"
										aria-label={`Clear ${field.label}`}
										title={`Clear ${field.label}`}
										{disabled}
										onclick={() => onchange(field.name, "")}
									>
										×
									</button>
								{/if}
							</div>
						{:else if field.type === "enum"}
							{@const enumVal = getStringValue(field)}
							<select
								class="st-select"
								data-testid={`studio-prop-${field.name}`}
								aria-label={field.label}
								value={enumVal}
								{disabled}
								onchange={(event) =>
									onchange(
										field.name,
										(event.currentTarget as HTMLSelectElement).value,
									)}
							>
								{#if !field.required}
									<option value="">Empty</option>
								{/if}
								{#each field.options ?? [] as opt (opt)}
									<option value={opt}>{opt}</option>
								{/each}
							</select>
						{:else if field.type === "string[]"}
							{@const tags = getTagsValue(field)}
							{@const tagOptions = getTagSuggestionOptions(field)}
							{@const showTagSuggestions =
								openSuggestField === field.name &&
								!disabled &&
								tagOptions.length > 0}
							{@const activeIdx = Math.min(
								suggestActiveIndex,
								Math.max(0, tagOptions.length - 1),
							)}
							<div class="st-suggest-anchor">
								<div class="st-tags-control">
									{#each tags as tag (tag)}
										<span class="st-tag-pill">
											<span>{tag}</span>
											<button
												type="button"
												class="st-tag-remove"
												aria-label={`Remove tag ${tag}`}
												{disabled}
												onclick={() => removeTag(field, tag)}
											>
												×
											</button>
										</span>
									{/each}
									<input
										type="text"
										class="st-tag-input"
										data-testid={`studio-prop-${field.name}`}
										aria-label={field.label}
										role="combobox"
										aria-autocomplete="list"
										aria-expanded={showTagSuggestions}
										placeholder={tags.length === 0 ? "Add tag, press Enter..." : "Add tag..."}
										value={tagDrafts[field.name] ?? ""}
										{disabled}
										onfocus={() => openSuggestions(field.name)}
										oninput={(event) => {
											tagDrafts = {
												...tagDrafts,
												[field.name]: (event.currentTarget as HTMLInputElement)
													.value,
											};
											openSuggestions(field.name);
										}}
										onkeydown={(event) => handleTagKeydown(event, field)}
										onblur={() => handleTagBlur(field)}
									/>
								</div>

								{#if showTagSuggestions}
									<div
										class="st-suggest-dropdown"
										role="listbox"
										aria-label={`${field.label} suggestions`}
										data-testid="studio-tag-suggestions"
									>
										{#each tagOptions as option, idx (option.kind + ":" + option.value)}
											{#if option.kind === "create" && idx > 0}
												<div class="st-suggest-divider" role="presentation"></div>
											{/if}
											<button
												type="button"
												role="option"
												class="st-suggest-option"
												class:is-active={idx === activeIdx}
												class:is-create={option.kind === "create"}
												aria-selected={idx === activeIdx}
												data-testid={option.kind === "existing"
													? "studio-tag-suggestion"
													: "studio-tag-create"}
												onmousedown={(event) => event.preventDefault()}
												onmouseenter={() => {
													suggestActiveIndex = idx;
													suggestNavigated = true;
												}}
												onclick={() => selectTagOption(field, option)}
											>
												{#if option.kind === "existing"}
													<span class="st-suggest-label">{option.value}</span>
													<span class="st-suggest-count">{option.count}</span>
												{:else}
													<span class="st-suggest-create-badge">+</span>
													<span class="st-suggest-label">
														Create "{option.value}"
													</span>
												{/if}
											</button>
										{/each}
									</div>
								{/if}
							</div>
						{:else if field.type === "image"}
							{@const imageVal = getStringValue(field)}
							{@const isUploading = uploadingField === field.name}
							<div class="st-image-field">
								<div class="st-inline-control">
									<input
										type="text"
										class="st-input"
										data-testid={`studio-prop-${field.name}`}
										aria-label={field.label}
										placeholder="Paste image, upload, or enter URL..."
										value={imageVal}
										disabled={disabled || isUploading}
										oninput={(event) =>
											onchange(
												field.name,
												(event.currentTarget as HTMLInputElement).value,
											)}
										onpaste={(event) => handleImagePaste(event, field)}
									/>
									{#if imageVal.length > 0}
										<button
											type="button"
											class="st-clear-btn"
											aria-label={`Clear ${field.label}`}
											title={`Clear ${field.label}`}
											disabled={disabled || isUploading}
											onclick={() => onchange(field.name, "")}
										>
											×
										</button>
									{/if}
									<input
										type="file"
										accept="image/*"
										class="st-hidden-file"
										bind:this={fileInputs[field.name]}
										onchange={(event) => handleImageFileSelected(event, field)}
									/>
									<button
										type="button"
										class="st-upload-btn"
										data-testid={`studio-prop-${field.name}-upload`}
										disabled={disabled || isUploading}
										onclick={() => fileInputs[field.name]?.click()}
									>
										{isUploading ? "Uploading..." : "Upload"}
									</button>
								</div>
								{#if uploadErrors[field.name]}
									<p class="st-prop-error" role="alert">
										{uploadErrors[field.name]}
									</p>
								{/if}
							</div>
						{:else if field.type === "text"}
							<textarea
								rows="2"
								class="st-textarea"
								data-testid={`studio-prop-${field.name}`}
								aria-label={field.label}
								placeholder={field.description ?? "Empty"}
								value={getStringValue(field)}
								{disabled}
								oninput={(event) =>
									onchange(
										field.name,
										(event.currentTarget as HTMLTextAreaElement).value,
									)}
							></textarea>
						{:else if field.type === "url"}
							{@const urlVal = getStringValue(field)}
							<div class="st-inline-control">
								<input
									type="url"
									class="st-input"
									data-testid={`studio-prop-${field.name}`}
									aria-label={field.label}
									placeholder={field.description ?? "https://..."}
									value={urlVal}
									{disabled}
									oninput={(event) =>
										onchange(
											field.name,
											(event.currentTarget as HTMLInputElement).value,
										)}
								/>
								{#if isSafeHttpUrl(urlVal)}
									<a
										href={urlVal}
										target="_blank"
										rel="noopener noreferrer"
										class="st-url-open"
										title="Open URL in new tab"
										aria-label={`Open ${field.label} in new tab`}
									>
										↗
									</a>
								{/if}
							</div>
						{:else}
							{@const strSuggestions = getStringSuggestions(field)}
							{@const showStrSuggestions =
								openSuggestField === field.name &&
								!disabled &&
								strSuggestions.length > 0}
							{@const activeIdx = Math.min(
								suggestActiveIndex,
								Math.max(0, strSuggestions.length - 1),
							)}
							<div class="st-suggest-anchor">
								<input
									type="text"
									class="st-input"
									data-testid={`studio-prop-${field.name}`}
									aria-label={field.label}
									placeholder={field.description ?? "Empty"}
									value={getStringValue(field)}
									{disabled}
									onfocus={() => {
										if ((fieldSuggestions[field.name]?.length ?? 0) > 0) {
											openSuggestions(field.name);
										}
									}}
									oninput={(event) => {
										onchange(
											field.name,
											(event.currentTarget as HTMLInputElement).value,
										);
										if ((fieldSuggestions[field.name]?.length ?? 0) > 0) {
											openSuggestions(field.name);
										}
									}}
									onkeydown={(event) => handleStringKeydown(event, field)}
									onblur={() => closeSuggestions(field.name)}
								/>
								{#if showStrSuggestions}
									<div
										class="st-suggest-dropdown"
										role="listbox"
										aria-label={`${field.label} suggestions`}
										data-testid={`studio-prop-${field.name}-suggestions`}
									>
										{#each strSuggestions as option, idx (option.value)}
											<button
												type="button"
												role="option"
												class="st-suggest-option"
												class:is-active={suggestNavigated && idx === activeIdx}
												aria-selected={suggestNavigated && idx === activeIdx}
												data-testid={`studio-prop-${field.name}-suggestion`}
												onmousedown={(event) => event.preventDefault()}
												onmouseenter={() => {
													suggestActiveIndex = idx;
													suggestNavigated = true;
												}}
												onclick={() =>
													selectStringSuggestion(field, option.value)}
											>
												<span class="st-suggest-label">{option.value}</span>
												<span class="st-suggest-count">{option.count}</span>
											</button>
										{/each}
									</div>
								{/if}
							</div>
						{/if}
					</div>
				</div>
			{/each}
		</div>
	{/if}
</section>

<style>
.st-props {
	margin: 8px 0 18px;
}

.st-props-header {
	display: flex;
	align-items: center;
	gap: 10px;
	flex-wrap: wrap;
	margin-bottom: 6px;
}

.st-props-toggle {
	display: inline-flex;
	align-items: center;
	gap: 5px;
	height: 24px;
	padding: 0 6px 0 2px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-muted);
	font-family: var(--st-font-sans);
	font-size: 12px;
	font-weight: 500;
	cursor: pointer;
	transition: background-color 120ms ease, color 120ms ease;
}

.st-props-toggle:hover {
	background: var(--st-bg-hover);
	color: var(--st-text);
}

.st-chevron {
	transition: transform 140ms ease;
}

.st-chevron.is-collapsed {
	transform: rotate(-90deg);
}

.st-props-heading {
	letter-spacing: 0.01em;
}

.st-props-summary {
	display: flex;
	align-items: center;
	gap: 6px;
	flex-wrap: wrap;
}

.st-summary-chip {
	display: inline-flex;
	align-items: center;
	height: 20px;
	padding: 0 7px;
	border-radius: 999px;
	background: var(--st-bg-hover);
	color: var(--st-text-muted);
	font-size: 11px;
	font-variant-numeric: tabular-nums;
}

.st-summary-chip.is-draft {
	color: var(--st-text-faint);
}

.st-props-table {
	display: flex;
	flex-direction: column;
	gap: 2px;
}

.st-prop-row {
	display: grid;
	grid-template-columns: 128px minmax(0, 1fr);
	align-items: start;
	gap: 8px;
	min-height: 30px;
}

.st-prop-label {
	display: flex;
	align-items: center;
	gap: 6px;
	min-height: 30px;
	padding: 4px 6px 4px 4px;
	color: var(--st-text-muted);
	font-size: 12.5px;
	user-select: none;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}

.st-prop-icon {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	color: var(--st-text-faint);
	flex-shrink: 0;
}

.st-prop-name {
	overflow: hidden;
	text-overflow: ellipsis;
}

.st-prop-required {
	color: var(--st-danger);
	font-weight: 600;
	margin-left: -2px;
}

.st-prop-value {
	min-width: 0;
	display: flex;
	align-items: center;
	min-height: 30px;
}

.st-inline-control {
	width: 100%;
	display: flex;
	align-items: center;
	gap: 6px;
}

.st-input,
.st-select,
.st-textarea {
	width: 100%;
	min-width: 0;
	padding: 5px 8px;
	border: 1px solid transparent;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text);
	font-family: var(--st-font-sans);
	font-size: 13px;
	line-height: 1.4;
	transition: background-color 110ms ease, border-color 110ms ease, box-shadow 110ms ease;
}

.st-input::placeholder,
.st-textarea::placeholder {
	color: var(--st-text-faint);
}

.st-input:hover,
.st-select:hover,
.st-textarea:hover {
	background: var(--st-bg-hover);
}

.st-input:focus,
.st-select:focus,
.st-textarea:focus {
	outline: none;
	background: var(--st-surface);
	border-color: var(--st-accent);
	box-shadow: 0 0 0 2px var(--st-accent-soft);
}

.st-date-input {
	max-width: 170px;
	font-variant-numeric: tabular-nums;
}

.st-select {
	max-width: 190px;
	cursor: pointer;
}

.st-textarea {
	resize: vertical;
	min-height: 52px;
}

.st-clear-btn {
	width: 22px;
	height: 22px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text-faint);
	font-size: 15px;
	line-height: 1;
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
}

.st-clear-btn:hover {
	background: var(--st-bg-hover);
	color: var(--st-text);
}

.st-url-open {
	width: 24px;
	height: 24px;
	border-radius: var(--st-radius-sm);
	color: var(--st-text-muted);
	text-decoration: none;
	font-size: 13px;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
}

.st-url-open:hover {
	background: var(--st-bg-hover);
	color: var(--st-accent);
}

.st-switch {
	display: inline-flex;
	align-items: center;
	gap: 8px;
	padding: 4px 8px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	cursor: pointer;
	font-family: var(--st-font-sans);
	color: var(--st-text);
}

.st-switch:hover {
	background: var(--st-bg-hover);
}

.st-switch:focus-visible {
	outline: 2px solid var(--st-accent);
	outline-offset: 1px;
}

.st-switch-track {
	width: 30px;
	height: 17px;
	border-radius: 999px;
	background: var(--st-border-strong);
	padding: 2px;
	display: inline-flex;
	align-items: center;
	transition: background-color 140ms ease;
}

.st-switch.is-checked .st-switch-track {
	background: var(--st-accent);
}

.st-switch-thumb {
	width: 13px;
	height: 13px;
	border-radius: 999px;
	background: var(--st-surface);
	box-shadow: var(--st-shadow-sm);
	transition: transform 140ms ease;
}

.st-switch.is-checked .st-switch-thumb {
	transform: translateX(13px);
}

.st-switch-text {
	font-size: 12.5px;
	color: var(--st-text-muted);
}

.st-tags-control {
	width: 100%;
	min-height: 30px;
	padding: 3px 6px;
	border: 1px solid transparent;
	border-radius: var(--st-radius-sm);
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 5px;
	transition: background-color 110ms ease, border-color 110ms ease, box-shadow 110ms ease;
}

.st-suggest-anchor {
	position: relative;
	width: 100%;
	min-width: 0;
}

.st-suggest-dropdown {
	position: absolute;
	top: calc(100% + 4px);
	left: 0;
	right: 0;
	z-index: 30;
	max-height: 220px;
	overflow-y: auto;
	padding: 4px;
	border-radius: var(--st-radius-md);
	background: var(--st-surface-elevated);
	border: 1px solid var(--st-border);
	box-shadow: var(--st-shadow-md);
	display: flex;
	flex-direction: column;
	gap: 1px;
}

.st-suggest-divider {
	height: 1px;
	margin: 3px 4px;
	background: var(--st-border);
}

.st-suggest-option {
	width: 100%;
	min-height: 28px;
	padding: 4px 8px;
	border: none;
	border-radius: var(--st-radius-sm);
	background: transparent;
	color: var(--st-text);
	font-family: var(--st-font-sans);
	font-size: 12.5px;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	text-align: left;
	cursor: pointer;
	transition: background-color 90ms ease;
}

.st-suggest-option.is-create {
	justify-content: flex-start;
	color: var(--st-text-muted);
}

.st-suggest-option:hover,
.st-suggest-option.is-active {
	background: var(--st-bg-hover);
	color: var(--st-text);
}

.st-suggest-label {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.st-suggest-count {
	flex-shrink: 0;
	min-width: 18px;
	height: 17px;
	padding: 0 5px;
	border-radius: 999px;
	background: var(--st-bg-hover);
	color: var(--st-text-muted);
	font-size: 10.5px;
	font-weight: 500;
	font-variant-numeric: tabular-nums;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}

.st-suggest-option:hover .st-suggest-count,
.st-suggest-option.is-active .st-suggest-count {
	background: var(--st-bg-active);
	color: var(--st-text);
}

.st-suggest-create-badge {
	flex-shrink: 0;
	width: 16px;
	height: 16px;
	border-radius: 3px;
	background: var(--st-accent-soft);
	color: var(--st-accent);
	font-size: 12px;
	font-weight: 600;
	line-height: 1;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}

.st-tags-control:hover {
	background: var(--st-bg-hover);
}

.st-tags-control:focus-within {
	background: var(--st-surface);
	border-color: var(--st-accent);
	box-shadow: 0 0 0 2px var(--st-accent-soft);
}

.st-tag-pill {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	height: 22px;
	padding: 0 6px 0 8px;
	border-radius: var(--st-radius-sm);
	background: var(--st-accent-soft);
	color: var(--st-text);
	font-size: 12px;
	line-height: 1;
}

.st-tag-remove {
	width: 15px;
	height: 15px;
	border: none;
	border-radius: 3px;
	background: transparent;
	color: var(--st-text-muted);
	font-size: 13px;
	line-height: 1;
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	padding: 0;
}

.st-tag-remove:hover {
	background: var(--st-bg-active);
	color: var(--st-text);
}

.st-tag-input {
	flex: 1;
	min-width: 110px;
	height: 22px;
	border: none;
	background: transparent;
	color: var(--st-text);
	font-family: var(--st-font-sans);
	font-size: 13px;
	padding: 0 2px;
}

.st-tag-input::placeholder {
	color: var(--st-text-faint);
}

.st-tag-input:focus {
	outline: none;
}

.st-image-field {
	width: 100%;
	display: flex;
	flex-direction: column;
	gap: 4px;
}

.st-hidden-file {
	display: none;
}

.st-upload-btn {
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
	flex-shrink: 0;
	transition: background-color 110ms ease;
}

.st-upload-btn:hover:not(:disabled) {
	background: var(--st-bg-hover);
}

.st-upload-btn:disabled {
	opacity: 0.55;
	cursor: wait;
}

.st-prop-error {
	margin: 0;
	padding-left: 8px;
	font-size: 11.5px;
	color: var(--st-danger);
}

@media (max-width: 768px) {
	.st-prop-row {
		grid-template-columns: 104px minmax(0, 1fr);
		gap: 6px;
	}
}

@media (max-width: 560px) {
	.st-prop-row {
		grid-template-columns: minmax(0, 1fr);
		gap: 2px;
	}

	.st-prop-label {
		min-height: 22px;
		padding: 2px 4px 0;
	}
}
</style>
