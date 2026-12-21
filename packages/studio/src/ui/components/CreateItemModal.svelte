<script lang="ts">
import { tick } from "svelte";
import type {
	CreateStyle,
	StudioItemDetail,
	StudioItemSummary,
} from "../../types.ts";
import {
	createItem,
	StudioApiClientError,
	type StudioConfigResponse,
	suggestSlug,
} from "../api-client.ts";

type SerializedCollection = StudioConfigResponse["collections"][number];

interface Props {
	open: boolean;
	collection: SerializedCollection | null;
	parentItem?: StudioItemSummary | null;
	onclose: () => void;
	oncreated: (item: StudioItemDetail) => void;
}

const {
	open,
	collection,
	parentItem = null,
	onclose,
	oncreated,
}: Props = $props();

const STRICT_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

let title = $state("");
let slug = $state("");
let slugEditedManually = $state(false);
let createStyle = $state<CreateStyle>("file");
let extraFields = $state<Record<string, string>>({});
let submitting = $state(false);
let errorMessage = $state<string | null>(null);
let titleInputEl = $state<HTMLInputElement | null>(null);

const requiredExtraFields = $derived(
	(collection?.fields ?? []).filter(
		(field) =>
			field.required && field.name !== "title" && field.type !== "date",
	),
);

const isSlugValid = $derived(
	slug.length > 0 && STRICT_SLUG_REGEX.test(slug.trim()),
);

const pathPreview = $derived.by(() => {
	if (!collection) {
		return "";
	}
	const displaySlug = slug.trim() || "your-slug";
	const baseDir = parentItem
		? `${collection.dir}/${parentItem.slug}`
		: collection.dir;
	return createStyle === "bundle"
		? `${baseDir}/${displaySlug}/index.md`
		: `${baseDir}/${displaySlug}.md`;
});

$effect(() => {
	if (open && collection) {
		title = "";
		slug = "";
		slugEditedManually = false;
		createStyle = collection.defaultCreateStyle;
		extraFields = {};
		errorMessage = null;
		submitting = false;
		void tick().then(() => {
			titleInputEl?.focus();
		});
	}
});

function handleTitleInput(event: Event) {
	const nextTitle = (event.currentTarget as HTMLInputElement).value;
	title = nextTitle;
	if (!slugEditedManually) {
		slug = nextTitle.trim().length > 0 ? suggestSlug(nextTitle) : "";
	}
	errorMessage = null;
}

function handleSlugInput(event: Event) {
	slugEditedManually = true;
	slug = (event.currentTarget as HTMLInputElement).value;
	errorMessage = null;
}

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

async function handleSubmit(event: SubmitEvent) {
	event.preventDefault();
	if (!collection || submitting) {
		return;
	}

	const trimmedTitle = title.trim();
	const trimmedSlug = slug.trim();

	if (trimmedTitle.length === 0) {
		errorMessage = "Please enter a title.";
		return;
	}
	if (!STRICT_SLUG_REGEX.test(trimmedSlug)) {
		errorMessage =
			"Slug must use lowercase letters, numbers, and single hyphens (e.g. my-first-post).";
		return;
	}

	const frontmatter: Record<string, unknown> = { title: trimmedTitle };
	for (const field of requiredExtraFields) {
		const val = (extraFields[field.name] ?? "").trim();
		if (val.length === 0) {
			errorMessage = `Please enter a value for ${field.label}.`;
			return;
		}
		frontmatter[field.name] = val;
	}

	submitting = true;
	errorMessage = null;

	try {
		const created = await createItem({
			collection: collection.name,
			slug: trimmedSlug,
			...(parentItem ? { parentId: parentItem.id } : {}),
			title: trimmedTitle,
			frontmatter,
			body: "",
			createStyle,
		});
		oncreated(created);
	} catch (error) {
		if (error instanceof StudioApiClientError) {
			errorMessage = error.message;
		} else {
			errorMessage =
				error instanceof Error ? error.message : "Failed to create item.";
		}
	} finally {
		submitting = false;
	}
}
</script>

{#if open && collection}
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
			aria-labelledby="st-create-modal-title"
			data-testid="studio-create-modal"
		>
			<div class="st-modal-header">
				<div>
					<h2 id="st-create-modal-title" class="st-modal-title">
						{parentItem ? "New sub-page" : `New ${collection.label}`}
					</h2>
					<p class="st-modal-subtitle">
						{#if parentItem}
							Inside <strong>{parentItem.title || parentItem.slug}</strong>
							(<code>{collection.dir}/{parentItem.slug}</code>).
						{:else}
							Create a standard Markdown entry in <code>{collection.dir}</code>.
						{/if}
					</p>
				</div>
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

			{#if errorMessage}
				<div class="st-modal-error" role="alert" data-testid="studio-create-error">
					{errorMessage}
				</div>
			{/if}

			<form class="st-modal-form" onsubmit={handleSubmit}>
				<label class="st-field">
					<span class="st-field-label">Title</span>
					<input
						type="text"
						class="st-field-input"
						data-testid="studio-create-title"
						placeholder={`Untitled ${collection.label.toLowerCase()}`}
						value={title}
						disabled={submitting}
						bind:this={titleInputEl}
						oninput={handleTitleInput}
					/>
				</label>

				<label class="st-field">
					<span class="st-field-label-row">
						<span class="st-field-label">Slug</span>
						<span class="st-style-badge">
							{createStyle === "bundle" ? "Page Bundle" : "Single File"}
						</span>
					</span>
					<input
						type="text"
						class="st-field-input st-mono"
						data-testid="studio-create-slug"
						placeholder="my-entry-slug"
						value={slug}
						disabled={submitting}
						oninput={handleSlugInput}
					/>
					<span class="st-field-hint" class:is-invalid={slug.length > 0 && !isSlugValid}>
						{#if slug.length > 0 && !isSlugValid}
							Lowercase letters, numbers, and hyphens only (no spaces or slashes).
						{:else}
							<code>{pathPreview}</code>
						{/if}
					</span>
				</label>

				{#each requiredExtraFields as field (field.name)}
					<label class="st-field">
						<span class="st-field-label">{field.label}</span>
						<input
							type={field.type === "url" ? "url" : "text"}
							class="st-field-input"
							data-testid={`studio-create-field-${field.name}`}
							placeholder={field.type === "url" ? "https://example.com" : field.description ?? ""}
							value={extraFields[field.name] ?? ""}
							disabled={submitting}
							oninput={(event) => {
								extraFields = {
									...extraFields,
									[field.name]: (event.currentTarget as HTMLInputElement).value,
								};
								errorMessage = null;
							}}
						/>
					</label>
				{/each}

				<div class="st-modal-footer">
					<button
						type="button"
						class="st-btn-secondary"
						disabled={submitting}
						onclick={onclose}
					>
						Cancel
					</button>
					<button
						type="submit"
						class="st-btn-primary"
						data-testid="studio-create-submit"
						disabled={submitting || title.trim().length === 0 || !isSlugValid}
					>
						{submitting ? "Creating..." : "Create"}
					</button>
				</div>
			</form>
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
	max-width: 440px;
	background: var(--st-surface-elevated);
	border: 1px solid var(--st-border);
	border-radius: var(--st-radius-lg);
	box-shadow: var(--st-shadow-md);
	padding: 20px;
	display: flex;
	flex-direction: column;
	gap: 14px;
	color: var(--st-text);
}

.st-modal-header {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: 12px;
}

.st-modal-title {
	margin: 0;
	font-size: 16px;
	font-weight: 600;
	letter-spacing: -0.01em;
}

.st-modal-subtitle {
	margin: 4px 0 0;
	font-size: 12px;
	color: var(--st-text-muted);
}

.st-modal-subtitle code {
	font-family: var(--st-font-mono);
	font-size: 11.5px;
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
}

.st-modal-close:hover {
	background: var(--st-bg-hover);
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

.st-modal-form {
	display: flex;
	flex-direction: column;
	gap: 13px;
}

.st-field {
	display: flex;
	flex-direction: column;
	gap: 5px;
}

.st-field-label-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
}

.st-field-label {
	font-size: 12px;
	font-weight: 500;
	color: var(--st-text-muted);
}

.st-style-badge {
	display: inline-flex;
	align-items: center;
	height: 19px;
	padding: 0 7px;
	border-radius: 999px;
	background: var(--st-bg-hover);
	color: var(--st-text-muted);
	font-size: 10.5px;
	font-weight: 500;
}

.st-field-input {
	width: 100%;
	height: 34px;
	padding: 0 10px;
	border: 1px solid var(--st-border-strong);
	border-radius: var(--st-radius-md);
	background: var(--st-surface);
	color: var(--st-text);
	font-family: var(--st-font-sans);
	font-size: 13.5px;
	transition: border-color 110ms ease, box-shadow 110ms ease;
}

.st-field-input.st-mono {
	font-family: var(--st-font-mono);
	font-size: 12.5px;
}

.st-field-input:focus {
	outline: none;
	border-color: var(--st-accent);
	box-shadow: 0 0 0 2px var(--st-accent-soft);
}

.st-field-hint {
	font-size: 11.5px;
	color: var(--st-text-faint);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.st-field-hint code {
	font-family: var(--st-font-mono);
	font-size: 11px;
}

.st-field-hint.is-invalid {
	color: var(--st-danger);
	white-space: normal;
}

.st-modal-footer {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: 8px;
	margin-top: 4px;
}

.st-btn-secondary,
.st-btn-primary {
	height: 32px;
	padding: 0 14px;
	border-radius: var(--st-radius-md);
	font-family: var(--st-font-sans);
	font-size: 13px;
	font-weight: 500;
	cursor: pointer;
	transition: opacity 110ms ease, background-color 110ms ease;
}

.st-btn-secondary {
	border: 1px solid var(--st-border-strong);
	background: var(--st-surface);
	color: var(--st-text);
}

.st-btn-secondary:hover:not(:disabled) {
	background: var(--st-bg-hover);
}

.st-btn-primary {
	border: 1px solid transparent;
	background: var(--st-accent);
	color: #ffffff;
}

.st-btn-primary:hover:not(:disabled) {
	filter: brightness(0.95);
}

.st-btn-primary:disabled,
.st-btn-secondary:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}
</style>
