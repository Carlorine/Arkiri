<script lang="ts">
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import {
	drawSelection,
	dropCursor,
	EditorView,
	highlightActiveLine,
	keymap,
	placeholder,
	type ViewUpdate,
} from "@codemirror/view";
import { onMount, tick, untrack } from "svelte";
import type { MediaUploadResult } from "../../types";
import { createStudioEditorTheme } from "../editor/cm-theme";
import {
	filenameToAlt,
	indentListOrLine,
	insertBlockTemplate,
	insertCodeBlock,
	insertImageMarkdown,
	insertLink,
	outdentListOrLine,
	setHeadingLevel,
	toggleWrap,
} from "../editor/markdown-commands";
import {
	detectSlashQuery,
	filterSlashCommands,
	type SlashCommandItem,
	type SlashQueryMatch,
} from "../editor/slash-commands";

interface Props {
	value: string;
	docKey: string;
	theme: "light" | "dark";
	disabled?: boolean;
	onchange: (nextValue: string) => void;
	onsave: () => void;
	onuploadimage: (file: File) => Promise<MediaUploadResult>;
}

let {
	value,
	docKey,
	theme,
	disabled = false,
	onchange,
	onsave,
	onuploadimage,
}: Props = $props();

let rootEl = $state<HTMLDivElement | null>(null);
let editorHostEl = $state<HTMLDivElement | null>(null);
let fileInputEl = $state<HTMLInputElement | null>(null);
let slashMenuEl = $state<HTMLDivElement | null>(null);

let slashMatch = $state<SlashQueryMatch | null>(null);
let slashActiveIndex = $state(0);
let slashPosition = $state<{
	top: number;
	left: number;
	placement: "below" | "above";
}>({
	top: 52,
	left: 12,
	placement: "below",
});

let isUploading = $state(false);
let uploadCount = $state(0);
let uploadError = $state<string | null>(null);
let isDraggingOver = $state(false);

const filteredSlashCommands = $derived(
	slashMatch ? filterSlashCommands(slashMatch.query) : [],
);

let view: EditorView | null = null;
let activeDocKey = "";
let isExternalSync = false;
let dismissedSlashFrom: number | null = null;
let pendingImagePos: number | null = null;
let dragDepth = 0;

const themeCompartment = new Compartment();
const editableCompartment = new Compartment();

function isSlashMenuOpen(): boolean {
	return slashMatch !== null && !disabled;
}

function closeSlashMenu(rememberDismissed = false): void {
	if (rememberDismissed && slashMatch) {
		dismissedSlashFrom = slashMatch.from;
	}
	slashMatch = null;
	slashActiveIndex = 0;
}

function updateSlashMenuPosition(
	editorView: EditorView,
	match: SlashQueryMatch,
): void {
	if (!rootEl) {
		return;
	}
	const coords =
		editorView.coordsAtPos(match.from) ?? editorView.coordsAtPos(match.to);
	if (!coords) {
		return;
	}
	const rootRect = rootEl.getBoundingClientRect();
	const menuWidth = 288;
	const estimatedHeight = 300;
	const spaceBelow = window.innerHeight - coords.bottom;
	const placement: "below" | "above" =
		spaceBelow < estimatedHeight && coords.top > estimatedHeight
			? "above"
			: "below";

	const rawLeft = coords.left - rootRect.left;
	const maxLeft = Math.max(8, rootRect.width - menuWidth - 8);
	const left = Math.max(8, Math.min(rawLeft, maxLeft));
	const top =
		placement === "below"
			? coords.bottom - rootRect.top + 6
			: coords.top - rootRect.top - 6;

	slashPosition = { top, left, placement };
}

function syncSlashMenu(editorView: EditorView): void {
	if (disabled) {
		closeSlashMenu();
		return;
	}

	const detected = detectSlashQuery(editorView.state);
	if (!detected) {
		dismissedSlashFrom = null;
		if (slashMatch !== null) {
			closeSlashMenu();
		}
		return;
	}

	if (dismissedSlashFrom !== null && detected.from === dismissedSlashFrom) {
		return;
	}

	const queryChanged = slashMatch?.query !== detected.query;
	slashMatch = detected;
	if (queryChanged) {
		slashActiveIndex = 0;
	}
	updateSlashMenuPosition(editorView, detected);
}

async function scrollActiveSlashItemIntoView(): Promise<void> {
	await tick();
	const activeEl = slashMenuEl?.querySelector<HTMLElement>(
		'[aria-selected="true"]',
	);
	activeEl?.scrollIntoView({ block: "nearest" });
}

function executeSlashCommand(cmd: SlashCommandItem): void {
	if (!view || !slashMatch) {
		return;
	}

	const replaceRange = { from: slashMatch.from, to: slashMatch.to };
	closeSlashMenu();

	if (cmd.action === "upload-image") {
		view.dispatch({
			changes: { from: replaceRange.from, to: replaceRange.to, insert: "" },
			selection: { anchor: replaceRange.from },
		});
		pendingImagePos = replaceRange.from;
		openImagePicker();
		return;
	}

	if (cmd.template !== undefined) {
		insertBlockTemplate(view, cmd.template, cmd.cursorOffset, replaceRange);
		view.focus();
	}
}

function createEditorState(
	initialDoc: string,
	mode: "light" | "dark",
	isDisabled: boolean,
): EditorState {
	const slashAndSaveKeymap = Prec.highest(
		keymap.of([
			{
				key: "Mod-s",
				preventDefault: true,
				run: () => {
					onsave();
					return true;
				},
			},
			{
				key: "ArrowDown",
				run: () => {
					if (!isSlashMenuOpen() || filteredSlashCommands.length === 0) {
						return false;
					}
					slashActiveIndex =
						(slashActiveIndex + 1) % filteredSlashCommands.length;
					void scrollActiveSlashItemIntoView();
					return true;
				},
			},
			{
				key: "ArrowUp",
				run: () => {
					if (!isSlashMenuOpen() || filteredSlashCommands.length === 0) {
						return false;
					}
					slashActiveIndex =
						(slashActiveIndex - 1 + filteredSlashCommands.length) %
						filteredSlashCommands.length;
					void scrollActiveSlashItemIntoView();
					return true;
				},
			},
			{
				key: "Enter",
				run: () => {
					if (!isSlashMenuOpen() || filteredSlashCommands.length === 0) {
						return false;
					}
					const selected = filteredSlashCommands[slashActiveIndex];
					if (!selected) {
						return false;
					}
					executeSlashCommand(selected);
					return true;
				},
			},
			{
				key: "Escape",
				run: () => {
					if (!isSlashMenuOpen()) {
						return false;
					}
					closeSlashMenu(true);
					return true;
				},
			},
		]),
	);

	const markdownShortcutsKeymap = Prec.high(
		keymap.of([
			{
				key: "Mod-b",
				preventDefault: true,
				run: (editorView) => toggleWrap(editorView, "**", "bold text"),
			},
			{
				key: "Mod-i",
				preventDefault: true,
				run: (editorView) => toggleWrap(editorView, "*", "italic text"),
			},
			{
				key: "Mod-e",
				preventDefault: true,
				run: (editorView) => toggleWrap(editorView, "`", "code"),
			},
			{
				key: "Mod-k",
				preventDefault: true,
				run: (editorView) => insertLink(editorView),
			},
			{
				key: "Mod-1",
				preventDefault: true,
				run: (editorView) => setHeadingLevel(editorView, 1),
			},
			{
				key: "Mod-2",
				preventDefault: true,
				run: (editorView) => setHeadingLevel(editorView, 2),
			},
			{
				key: "Mod-3",
				preventDefault: true,
				run: (editorView) => setHeadingLevel(editorView, 3),
			},
			{
				key: "Mod-4",
				preventDefault: true,
				run: (editorView) => setHeadingLevel(editorView, 4),
			},
			{
				key: "Mod-Shift-c",
				preventDefault: true,
				run: (editorView) => insertCodeBlock(editorView),
			},
			{
				key: "Tab",
				run: (editorView) => indentListOrLine(editorView),
			},
			{
				key: "Shift-Tab",
				run: (editorView) => outdentListOrLine(editorView),
			},
		]),
	);

	const updateListener = EditorView.updateListener.of((update: ViewUpdate) => {
		if (update.docChanged && !isExternalSync) {
			onchange(update.state.doc.toString());
		}
		if (update.docChanged || update.selectionSet) {
			syncSlashMenu(update.view);
		}
	});

	const domHandlers = EditorView.domEventHandlers({
		paste(event) {
			if (disabled) {
				return false;
			}
			const imageFiles = extractImageFiles(event.clipboardData);
			if (imageFiles.length === 0) {
				return false;
			}
			event.preventDefault();
			void handleUploadFiles(imageFiles);
			return true;
		},
		drop(event, editorView) {
			dragDepth = 0;
			isDraggingOver = false;
			if (disabled) {
				return false;
			}
			const imageFiles = extractImageFiles(event.dataTransfer);
			if (imageFiles.length === 0) {
				return false;
			}
			event.preventDefault();
			const dropPos =
				editorView.posAtCoords({ x: event.clientX, y: event.clientY }) ??
				editorView.state.selection.main.head;
			void handleUploadFiles(imageFiles, dropPos);
			return true;
		},
		blur() {
			closeSlashMenu();
			return false;
		},
	});

	return EditorState.create({
		doc: initialDoc,
		extensions: [
			history(),
			drawSelection(),
			dropCursor(),
			indentOnInput(),
			bracketMatching(),
			highlightActiveLine(),
			markdown({ base: markdownLanguage, codeLanguages: languages }),
			placeholder(
				"Write in Markdown, or type / at the start of a line for commands...",
			),
			themeCompartment.of(createStudioEditorTheme(mode)),
			editableCompartment.of([
				EditorView.editable.of(!isDisabled),
				EditorState.readOnly.of(isDisabled),
			]),
			slashAndSaveKeymap,
			markdownShortcutsKeymap,
			keymap.of([...defaultKeymap, ...historyKeymap]),
			updateListener,
			domHandlers,
		],
	});
}

function extractImageFiles(data: DataTransfer | null): File[] {
	if (!data) {
		return [];
	}
	const files: File[] = [];
	if (data.items && data.items.length > 0) {
		for (const item of Array.from(data.items)) {
			if (item.kind === "file" && item.type.startsWith("image/")) {
				const file = item.getAsFile();
				if (file) {
					files.push(file);
				}
			}
		}
	}
	if (files.length === 0 && data.files && data.files.length > 0) {
		for (const file of Array.from(data.files)) {
			if (file.type.startsWith("image/")) {
				files.push(file);
			}
		}
	}
	return files;
}

function hasFileTransfer(event: DragEvent): boolean {
	const types = event.dataTransfer?.types;
	if (!types) {
		return false;
	}
	return Array.from(types).includes("Files");
}

function handleRootDragEnter(event: DragEvent): void {
	if (disabled || !hasFileTransfer(event)) {
		return;
	}
	dragDepth += 1;
	isDraggingOver = true;
}

function handleRootDragOver(event: DragEvent): void {
	if (disabled || !hasFileTransfer(event)) {
		return;
	}
	event.preventDefault();
	if (event.dataTransfer) {
		event.dataTransfer.dropEffect = "copy";
	}
}

function handleRootDragLeave(event: DragEvent): void {
	if (!hasFileTransfer(event)) {
		return;
	}
	dragDepth = Math.max(0, dragDepth - 1);
	if (dragDepth === 0) {
		isDraggingOver = false;
	}
}

function handleRootDrop(event: DragEvent): void {
	dragDepth = 0;
	isDraggingOver = false;
	if (disabled || event.defaultPrevented) {
		return;
	}
	const imageFiles = extractImageFiles(event.dataTransfer);
	if (imageFiles.length === 0) {
		return;
	}
	event.preventDefault();
	void handleUploadFiles(imageFiles);
}

function openImagePicker(): void {
	if (disabled || !fileInputEl) {
		return;
	}
	fileInputEl.value = "";
	fileInputEl.click();
}

function handleFileInputChange(event: Event): void {
	const input = event.currentTarget as HTMLInputElement;
	const files = input.files ? Array.from(input.files) : [];
	const targetPos = pendingImagePos;
	pendingImagePos = null;
	if (files.length === 0) {
		view?.focus();
		return;
	}
	void handleUploadFiles(files, targetPos ?? undefined);
}

async function handleUploadFiles(
	files: File[],
	insertPos?: number,
): Promise<void> {
	if (!view || files.length === 0) {
		return;
	}

	const startDocKey = activeDocKey;
	uploadError = null;
	uploadCount += files.length;
	isUploading = true;

	let cursorOverride = insertPos;

	try {
		for (const file of files) {
			const result = await onuploadimage(file);
			if (!view || activeDocKey !== startDocKey) {
				return;
			}
			const alt = filenameToAlt(file.name || result.filename);
			if (cursorOverride !== undefined) {
				const clamped = Math.max(
					0,
					Math.min(cursorOverride, view.state.doc.length),
				);
				insertImageMarkdown(view, result.url, alt, {
					from: clamped,
					to: clamped,
				});
				cursorOverride = view.state.selection.main.head;
			} else {
				insertImageMarkdown(view, result.url, alt);
			}
		}
		view?.focus();
	} catch (err) {
		const message =
			err instanceof Error ? err.message : "Failed to upload image.";
		uploadError = message;
	} finally {
		uploadCount = Math.max(0, uploadCount - files.length);
		isUploading = uploadCount > 0;
	}
}

function runToolbarAction(action: (editorView: EditorView) => boolean): void {
	if (!view || disabled) {
		return;
	}
	action(view);
	view.focus();
}

onMount(() => {
	if (!editorHostEl) {
		return;
	}
	activeDocKey = docKey;
	view = new EditorView({
		state: createEditorState(value, theme, Boolean(disabled)),
		parent: editorHostEl,
	});

	return () => {
		view?.destroy();
		view = null;
	};
});

$effect(() => {
	const nextDocKey = docKey;
	const nextValue = value;
	if (!view) {
		return;
	}

	if (nextDocKey !== activeDocKey) {
		activeDocKey = nextDocKey;
		dismissedSlashFrom = null;
		slashMatch = null;
		slashActiveIndex = 0;
		uploadError = null;
		pendingImagePos = null;

		const currentTheme = untrack(() => theme);
		const currentDisabled = untrack(() => Boolean(disabled));
		isExternalSync = true;
		try {
			view.setState(
				createEditorState(nextValue, currentTheme, currentDisabled),
			);
		} finally {
			isExternalSync = false;
		}
		return;
	}

	if (nextValue !== view.state.doc.toString()) {
		isExternalSync = true;
		try {
			view.dispatch({
				changes: { from: 0, to: view.state.doc.length, insert: nextValue },
			});
		} finally {
			isExternalSync = false;
		}
	}
});

$effect(() => {
	const nextTheme = theme;
	if (!view) {
		return;
	}
	view.dispatch({
		effects: themeCompartment.reconfigure(createStudioEditorTheme(nextTheme)),
	});
});

$effect(() => {
	const isDisabled = Boolean(disabled);
	if (!view) {
		return;
	}
	view.dispatch({
		effects: editableCompartment.reconfigure([
			EditorView.editable.of(!isDisabled),
			EditorState.readOnly.of(isDisabled),
		]),
	});
});
</script>

<div
	bind:this={rootEl}
	class="st-editor-root"
	class:is-disabled={disabled}
	data-testid="studio-editor"
	role="region"
	aria-label="Markdown editor"
	ondragenter={handleRootDragEnter}
	ondragover={handleRootDragOver}
	ondragleave={handleRootDragLeave}
	ondrop={handleRootDrop}
>
	<div
		class="st-toolbar"
		data-testid="studio-toolbar"
		role="toolbar"
		aria-label="Markdown formatting"
	>
		<div class="st-toolbar-group">
			<button
				type="button"
				class="st-tb-btn st-tb-strong"
				title="Bold (Cmd/Ctrl+B)"
				aria-label="Bold"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() =>
					runToolbarAction((v) => toggleWrap(v, "**", "bold text"))}
			>
				B
			</button>
			<button
				type="button"
				class="st-tb-btn st-tb-italic"
				title="Italic (Cmd/Ctrl+I)"
				aria-label="Italic"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() =>
					runToolbarAction((v) => toggleWrap(v, "*", "italic text"))}
			>
				I
			</button>
			<button
				type="button"
				class="st-tb-btn st-tb-mono"
				title="Inline Code (Cmd/Ctrl+E)"
				aria-label="Inline code"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => toggleWrap(v, "`", "code"))}
			>
				&lt;/&gt;
			</button>
			<button
				type="button"
				class="st-tb-btn"
				title="Link (Cmd/Ctrl+K)"
				aria-label="Insert link"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => insertLink(v))}
			>
				<svg
					class="st-tb-icon"
					viewBox="0 0 16 16"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path
						d="M6.8 9.2a3.2 3.2 0 0 0 4.5 0l1.9-1.9a3.2 3.2 0 0 0-4.5-4.5L7.6 3.9"
					/>
					<path
						d="M9.2 6.8a3.2 3.2 0 0 0-4.5 0L2.8 8.7a3.2 3.2 0 0 0 4.5 4.5l1.1-1.1"
					/>
				</svg>
			</button>
		</div>

		<span class="st-toolbar-sep" aria-hidden="true"></span>

		<div class="st-toolbar-group">
			<button
				type="button"
				class="st-tb-btn"
				title="Heading 1 (Cmd/Ctrl+1)"
				aria-label="Heading 1"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => setHeadingLevel(v, 1))}
			>
				H1
			</button>
			<button
				type="button"
				class="st-tb-btn"
				title="Heading 2 (Cmd/Ctrl+2)"
				aria-label="Heading 2"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => setHeadingLevel(v, 2))}
			>
				H2
			</button>
			<button
				type="button"
				class="st-tb-btn"
				title="Heading 3 (Cmd/Ctrl+3)"
				aria-label="Heading 3"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => setHeadingLevel(v, 3))}
			>
				H3
			</button>
		</div>

		<span class="st-toolbar-sep" aria-hidden="true"></span>

		<div class="st-toolbar-group">
			<button
				type="button"
				class="st-tb-btn"
				title="Code Block (Cmd/Ctrl+Shift+C)"
				aria-label="Insert code block"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => insertCodeBlock(v))}
			>
				Code
			</button>
			<button
				type="button"
				class="st-tb-btn"
				title="Insert Note Callout"
				aria-label="Insert callout"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() =>
					runToolbarAction((v) =>
						insertBlockTemplate(v, "> [!NOTE]\n> ", "> [!NOTE]\n> ".length),
					)}
			>
				Callout
			</button>
			<button
				type="button"
				class="st-tb-btn"
				title="Insert 3×2 Table"
				aria-label="Insert table"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() =>
					runToolbarAction((v) =>
						insertBlockTemplate(
							v,
							"| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |",
							2,
						),
					)}
			>
				Table
			</button>
			<button
				type="button"
				class="st-tb-btn"
				title="Insert Task List"
				aria-label="Insert task list"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() =>
					runToolbarAction((v) => insertBlockTemplate(v, "- [ ] ", 6))}
			>
				Task
			</button>
		</div>

		<span class="st-toolbar-sep" aria-hidden="true"></span>

		<div class="st-toolbar-group">
			<button
				type="button"
				class="st-tb-btn st-tb-image"
				title="Upload Image (or paste / drag & drop)"
				aria-label="Upload image"
				disabled={disabled || isUploading}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => {
					pendingImagePos = null;
					openImagePicker();
				}}
			>
				<svg
					class="st-tb-icon"
					viewBox="0 0 16 16"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<rect x="2" y="2.5" width="12" height="11" rx="1.8" />
					<circle cx="5.8" cy="6" r="1" />
					<path d="m2.5 11.5 3.3-3.1 2.4 2.2 2.2-2.2 3.1 3.1" />
				</svg>
				<span>Image</span>
			</button>
		</div>

		<div class="st-toolbar-status">
			{#if isUploading}
				<span class="st-upload-badge" role="status" aria-live="polite">
					<span class="st-upload-dot"></span>
					Uploading…
				</span>
			{:else}
				<span class="st-slash-hint">Type <kbd>/</kbd> for blocks</span>
			{/if}
		</div>
	</div>

	{#if uploadError}
		<div class="st-upload-error" role="alert">
			<span>{uploadError}</span>
			<button
				type="button"
				class="st-upload-error-close"
				aria-label="Dismiss upload error"
				onclick={() => {
					uploadError = null;
				}}
			>
				×
			</button>
		</div>
	{/if}

	<input
		bind:this={fileInputEl}
		type="file"
		accept="image/*"
		class="st-hidden-input"
		data-testid="studio-image-input"
		tabindex="-1"
		onchange={handleFileInputChange}
	/>

	<div bind:this={editorHostEl} class="st-cm-host"></div>

	{#if isDraggingOver}
		<div class="st-drop-overlay" aria-hidden="true">
			<div class="st-drop-card">
				<span class="st-drop-title">Drop image to upload</span>
				<span class="st-drop-sub">
					Automatically compressed and inserted as Markdown
				</span>
			</div>
		</div>
	{/if}

	{#if slashMatch && !disabled}
		<div
			bind:this={slashMenuEl}
			class="st-slash-menu"
			class:is-above={slashPosition.placement === "above"}
			style:top={`${slashPosition.top}px`}
			style:left={`${slashPosition.left}px`}
			data-testid="studio-slash-menu"
			role="listbox"
			aria-label="Insert Markdown block"
		>
			<div class="st-slash-header">
				<span>Blocks</span>
				{#if slashMatch.query}
					<span class="st-slash-query">/{slashMatch.query}</span>
				{/if}
			</div>

			{#if filteredSlashCommands.length === 0}
				<div class="st-slash-empty">No matching commands</div>
			{:else}
				<div class="st-slash-list">
					{#each filteredSlashCommands as cmd, idx (cmd.id)}
						<button
							type="button"
							class="st-slash-item"
							class:is-active={idx === slashActiveIndex}
							data-slash-id={cmd.id}
							role="option"
							aria-selected={idx === slashActiveIndex}
							onmousedown={(e) => e.preventDefault()}
							onmouseenter={() => {
								slashActiveIndex = idx;
							}}
							onclick={() => executeSlashCommand(cmd)}
						>
							<span class="st-slash-badge">{cmd.badge}</span>
							<span class="st-slash-meta">
								<span class="st-slash-label">{cmd.label}</span>
								<span class="st-slash-desc">{cmd.description}</span>
							</span>
						</button>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.st-editor-root {
		position: relative;
		display: flex;
		flex-direction: column;
		min-height: 460px;
		font-family: var(--st-font-sans);
		color: var(--st-text);
	}

	.st-editor-root.is-disabled {
		opacity: 0.65;
	}

	.st-toolbar {
		position: sticky;
		top: 0;
		z-index: 10;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		padding: 6px 0;
		margin-bottom: 4px;
		background: var(--st-bg);
		border-bottom: 1px solid var(--st-border);
	}

	.st-toolbar-group {
		display: inline-flex;
		align-items: center;
		gap: 2px;
	}

	.st-toolbar-sep {
		width: 1px;
		height: 16px;
		margin: 0 4px;
		background: var(--st-border);
		flex-shrink: 0;
	}

	.st-tb-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		height: 26px;
		min-width: 26px;
		padding: 0 7px;
		border: none;
		border-radius: var(--st-radius-sm);
		background: transparent;
		color: var(--st-text-muted);
		font-family: var(--st-font-sans);
		font-size: 12px;
		font-weight: 500;
		line-height: 1;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.st-tb-btn:hover:not(:disabled) {
		background: var(--st-bg-hover);
		color: var(--st-text);
	}

	.st-tb-btn:active:not(:disabled) {
		background: var(--st-bg-active);
	}

	.st-tb-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.st-tb-strong {
		font-weight: 700;
	}

	.st-tb-italic {
		font-style: italic;
		font-family: Georgia, "Times New Roman", serif;
		font-size: 13px;
	}

	.st-tb-mono {
		font-family: var(--st-font-mono);
		font-size: 11px;
	}

	.st-tb-icon {
		width: 14px;
		height: 14px;
		flex-shrink: 0;
	}

	.st-toolbar-status {
		margin-left: auto;
		display: inline-flex;
		align-items: center;
		padding-left: 8px;
	}

	.st-slash-hint {
		font-size: 11.5px;
		color: var(--st-text-faint);
		user-select: none;
	}

	.st-slash-hint kbd {
		display: inline-block;
		padding: 0 4px;
		border: 1px solid var(--st-border);
		border-radius: 3px;
		background: var(--st-bg-subtle);
		font-family: var(--st-font-mono);
		font-size: 11px;
		color: var(--st-text-muted);
	}

	.st-upload-badge {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 2px 8px;
		border-radius: var(--st-radius-sm);
		background: var(--st-accent-soft);
		color: var(--st-accent);
		font-size: 11.5px;
		font-weight: 500;
	}

	.st-upload-dot {
		width: 6px;
		height: 6px;
		border-radius: 999px;
		background: var(--st-accent);
		animation: st-pulse 1.1s ease-in-out infinite;
	}

	@keyframes st-pulse {
		0%,
		100% {
			opacity: 0.35;
			transform: scale(0.85);
		}
		50% {
			opacity: 1;
			transform: scale(1);
		}
	}

	.st-upload-error {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-top: 8px;
		padding: 8px 12px;
		border: 1px solid var(--st-danger);
		border-radius: var(--st-radius-md);
		background: var(--st-danger-soft);
		color: var(--st-danger);
		font-size: 12.5px;
	}

	.st-upload-error-close {
		border: none;
		background: transparent;
		color: var(--st-danger);
		font-size: 16px;
		line-height: 1;
		cursor: pointer;
		padding: 0 4px;
	}

	.st-hidden-input {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	.st-cm-host {
		flex: 1 1 auto;
		min-height: 420px;
	}

	.st-drop-overlay {
		position: absolute;
		inset: 40px 0 0 0;
		z-index: 20;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 1.5px dashed var(--st-accent);
		border-radius: var(--st-radius-md);
		background: color-mix(in srgb, var(--st-bg) 82%, transparent);
		backdrop-filter: blur(2px);
		pointer-events: none;
	}

	.st-drop-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
		padding: 16px 24px;
		border: 1px solid var(--st-border);
		border-radius: var(--st-radius-md);
		background: var(--st-surface-elevated);
		box-shadow: var(--st-shadow-md);
	}

	.st-drop-title {
		font-size: 13.5px;
		font-weight: 600;
		color: var(--st-text);
	}

	.st-drop-sub {
		font-size: 12px;
		color: var(--st-text-muted);
	}

	.st-slash-menu {
		position: absolute;
		z-index: 30;
		width: 288px;
		max-height: 312px;
		display: flex;
		flex-direction: column;
		border: 1px solid var(--st-border-strong);
		border-radius: var(--st-radius-md);
		background: var(--st-surface-elevated);
		box-shadow: var(--st-shadow-md);
		overflow: hidden;
	}

	.st-slash-menu.is-above {
		transform: translateY(-100%);
	}

	.st-slash-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 6px 10px;
		border-bottom: 1px solid var(--st-border);
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.03em;
		text-transform: uppercase;
		color: var(--st-text-faint);
	}

	.st-slash-query {
		font-family: var(--st-font-mono);
		text-transform: none;
		letter-spacing: 0;
		color: var(--st-accent);
	}

	.st-slash-list {
		overflow-y: auto;
		padding: 4px;
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.st-slash-item {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		padding: 6px 8px;
		border: none;
		border-radius: var(--st-radius-sm);
		background: transparent;
		text-align: left;
		cursor: pointer;
		transition: background-color 100ms ease;
	}

	.st-slash-item:hover,
	.st-slash-item.is-active {
		background: var(--st-bg-hover);
	}

	.st-slash-item.is-active .st-slash-badge {
		border-color: var(--st-accent);
		color: var(--st-accent);
		background: var(--st-accent-soft);
	}

	.st-slash-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		flex-shrink: 0;
		border: 1px solid var(--st-border);
		border-radius: var(--st-radius-sm);
		background: var(--st-bg-subtle);
		color: var(--st-text-muted);
		font-family: var(--st-font-mono);
		font-size: 11px;
		font-weight: 600;
	}

	.st-slash-meta {
		display: flex;
		flex-direction: column;
		min-width: 0;
		gap: 1px;
	}

	.st-slash-label {
		font-size: 13px;
		font-weight: 500;
		color: var(--st-text);
		line-height: 1.25;
	}

	.st-slash-desc {
		font-size: 11.5px;
		color: var(--st-text-muted);
		line-height: 1.25;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.st-slash-empty {
		padding: 14px 12px;
		font-size: 12.5px;
		color: var(--st-text-faint);
		text-align: center;
	}
</style>
