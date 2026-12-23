<script lang="ts">
import {
	copyLineDown,
	defaultKeymap,
	history,
	historyKeymap,
	moveLineDown,
	moveLineUp,
} from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import {
	Compartment,
	EditorSelection,
	EditorState,
	Prec,
	Transaction,
} from "@codemirror/state";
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
import { AUTO_PAIR_HINTS, markdownSmartEditing } from "../editor/auto-pair";
import {
	createStudioEditorTheme,
	type StudioEditorViewMode,
} from "../editor/cm-theme";
import { createLivePreviewExtension } from "../editor/live-preview";
import {
	type ActiveMarkdownFormats,
	type CalloutType,
	clearHeading,
	EMPTY_ACTIVE_FORMATS,
	filenameToAlt,
	getActiveFormats,
	indentListOrLine,
	insertBlockTemplate,
	insertCallout,
	insertCodeBlock,
	insertDetailsToggle,
	insertDivider,
	insertFootnote,
	insertImageMarkdown,
	insertImageUrl,
	insertLink,
	insertMathBlock,
	insertTable,
	insertTodayDate,
	outdentListOrLine,
	setHeadingLevel,
	toggleBlockquote,
	toggleBulletList,
	toggleInlineMath,
	toggleOrderedList,
	toggleStrikethrough,
	toggleTaskCheckbox,
	toggleTaskList,
	toggleWrap,
} from "../editor/markdown-commands";
import {
	detectSlashQuery,
	EDITOR_SHORTCUTS,
	type EditorShortcutGroup,
	filterSlashCommands,
	SLASH_GROUP_ORDER,
	type SlashCommandGroup,
	type SlashCommandItem,
	type SlashQueryMatch,
} from "../editor/slash-commands";

interface Props {
	value: string;
	docKey: string;
	theme: "light" | "dark";
	viewMode?: StudioEditorViewMode;
	disabled?: boolean;
	onchange: (nextValue: string) => void;
	onsave: () => void;
	onuploadimage: (file: File) => Promise<MediaUploadResult>;
	onViewModeChange?: (mode: StudioEditorViewMode) => void;
	resolveImageUrl?: (src: string) => string | null;
}

let {
	value,
	docKey,
	theme,
	viewMode = "source",
	disabled = false,
	onchange,
	onsave,
	onuploadimage,
	onViewModeChange,
	resolveImageUrl,
}: Props = $props();

interface CalloutOption {
	readonly type: CalloutType;
	readonly label: string;
	readonly badge: string;
	readonly hint: string;
	readonly tone: "info" | "success" | "accent" | "warning" | "danger";
}

const CALLOUT_OPTIONS: readonly CalloutOption[] = [
	{
		type: "NOTE",
		label: "Note",
		badge: "i",
		hint: "General context or note",
		tone: "info",
	},
	{
		type: "TIP",
		label: "Tip",
		badge: "T",
		hint: "Helpful advice or shortcut",
		tone: "success",
	},
	{
		type: "IMPORTANT",
		label: "Important",
		badge: "!",
		hint: "Key information to highlight",
		tone: "accent",
	},
	{
		type: "WARNING",
		label: "Warning",
		badge: "W",
		hint: "Caution before proceeding",
		tone: "warning",
	},
	{
		type: "CAUTION",
		label: "Caution",
		badge: "C",
		hint: "Critical or destructive risk",
		tone: "danger",
	},
];

const SHORTCUT_GROUPS: readonly EditorShortcutGroup[] = [
	"Inline",
	"Structure",
	"Blocks & Editing",
];

let rootEl = $state<HTMLDivElement | null>(null);
let editorHostEl = $state<HTMLDivElement | null>(null);
let fileInputEl = $state<HTMLInputElement | null>(null);
let slashMenuEl = $state<HTMLDivElement | null>(null);
let calloutWrapperEl = $state<HTMLDivElement | null>(null);
let shortcutsWrapperEl = $state<HTMLDivElement | null>(null);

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

let calloutMenuOpen = $state(false);
let shortcutsOpen = $state(false);
let isMac = $state(true);
let activeFormats = $state<ActiveMarkdownFormats>(EMPTY_ACTIVE_FORMATS);

let isUploading = $state(false);
let uploadCount = $state(0);
let uploadError = $state<string | null>(null);
let isDraggingOver = $state(false);

const isSlashFiltering = $derived(
	Boolean(slashMatch && slashMatch.query.trim().length > 0),
);

const groupedSlashSections = $derived.by(() => {
	if (!slashMatch || isSlashFiltering) {
		return [] as Array<{
			group: SlashCommandGroup;
			items: Array<{ cmd: SlashCommandItem; index: number }>;
		}>;
	}
	const all = filterSlashCommands("");
	const sections: Array<{
		group: SlashCommandGroup;
		items: Array<{ cmd: SlashCommandItem; index: number }>;
	}> = [];
	let flatIndex = 0;
	for (const group of SLASH_GROUP_ORDER) {
		const groupCmds = all.filter((cmd) => cmd.group === group);
		if (groupCmds.length === 0) {
			continue;
		}
		sections.push({
			group,
			items: groupCmds.map((cmd) => ({ cmd, index: flatIndex++ })),
		});
	}
	return sections;
});

const displayedSlashCommands = $derived.by(() => {
	if (!slashMatch) {
		return [] as SlashCommandItem[];
	}
	if (isSlashFiltering) {
		return filterSlashCommands(slashMatch.query);
	}
	return groupedSlashSections.flatMap((section) =>
		section.items.map((entry) => entry.cmd),
	);
});

const groupedShortcuts = $derived(
	SHORTCUT_GROUPS.map((group) => ({
		group,
		items: EDITOR_SHORTCUTS.filter((item) => item.group === group),
	})).filter((section) => section.items.length > 0),
);

const docStats = $derived(computeDocStats(value));

let uncontrolledViewMode = $state<StudioEditorViewMode | null>(null);
const activeViewMode = $derived<StudioEditorViewMode>(
	onViewModeChange ? viewMode : (uncontrolledViewMode ?? viewMode),
);

let view: EditorView | null = null;
let activeDocKey = "";
let appliedViewMode: StudioEditorViewMode | null = null;
let isExternalSync = false;
let dismissedSlashFrom: number | null = null;
let pendingImagePos: number | null = null;
let dragDepth = 0;

const themeCompartment = new Compartment();
const livePreviewCompartment = new Compartment();
const editableCompartment = new Compartment();

function buildLivePreview(mode: StudioEditorViewMode) {
	if (mode !== "live") {
		return [];
	}
	return createLivePreviewExtension({
		resolveImageUrl: (src: string) => resolveImageUrl?.(src) ?? null,
	});
}

function setViewMode(nextMode: StudioEditorViewMode): void {
	closePopovers();
	if (nextMode === activeViewMode) {
		view?.focus();
		return;
	}
	if (onViewModeChange) {
		onViewModeChange(nextMode);
	} else {
		uncontrolledViewMode = nextMode;
	}
	view?.focus();
}

function toggleViewMode(): void {
	setViewMode(activeViewMode === "live" ? "source" : "live");
}

function computeDocStats(text: string): { words: number; chars: number } {
	const chars = text.length;
	if (chars === 0) {
		return { words: 0, chars: 0 };
	}
	const cjkMatches = text.match(
		/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g,
	);
	const cjkCount = cjkMatches ? cjkMatches.length : 0;
	const withoutCjk = text.replace(
		/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g,
		" ",
	);
	const latinWords = withoutCjk.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
	return {
		words: cjkCount + (latinWords ? latinWords.length : 0),
		chars,
	};
}

function formatShortcutLabel(keys: string): string {
	if (!isMac) {
		return keys.replaceAll("Mod+", "Ctrl+");
	}
	return keys
		.replaceAll("Mod+", "⌘")
		.replaceAll("Shift+", "⇧")
		.replaceAll("Alt+", "⌥");
}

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

function closePopovers(): void {
	calloutMenuOpen = false;
	shortcutsOpen = false;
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
	const menuWidth = 324;
	const estimatedHeight = 340;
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

	if (cmd.action === "command" && cmd.commandId) {
		switch (cmd.commandId) {
			case "view-live":
			case "view-source":
				view.dispatch({
					changes: {
						from: replaceRange.from,
						to: replaceRange.to,
						insert: "",
					},
					selection: { anchor: replaceRange.from },
				});
				setViewMode(cmd.commandId === "view-live" ? "live" : "source");
				return;
			case "footnote":
				insertFootnote(view, replaceRange);
				break;
			case "today":
				insertTodayDate(view, replaceRange);
				break;
			case "link":
				insertLink(view, replaceRange);
				break;
			case "inline-math":
				toggleInlineMath(view, replaceRange);
				break;
			case "image-url":
				insertImageUrl(view, replaceRange);
				break;
			case "details":
				insertDetailsToggle(view, replaceRange);
				break;
			case "table-2x2":
				insertTable(view, 2, 2, replaceRange);
				break;
			case "table-3x2":
				insertTable(view, 3, 2, replaceRange);
				break;
		}
		view.focus();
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
	editorViewMode: StudioEditorViewMode,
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
				key: "Mod-Shift-e",
				preventDefault: true,
				run: () => {
					toggleViewMode();
					return true;
				},
			},
			{
				key: "ArrowDown",
				run: () => {
					if (!isSlashMenuOpen() || displayedSlashCommands.length === 0) {
						return false;
					}
					slashActiveIndex =
						(slashActiveIndex + 1) % displayedSlashCommands.length;
					void scrollActiveSlashItemIntoView();
					return true;
				},
			},
			{
				key: "ArrowUp",
				run: () => {
					if (!isSlashMenuOpen() || displayedSlashCommands.length === 0) {
						return false;
					}
					slashActiveIndex =
						(slashActiveIndex - 1 + displayedSlashCommands.length) %
						displayedSlashCommands.length;
					void scrollActiveSlashItemIntoView();
					return true;
				},
			},
			{
				key: "Enter",
				run: () => {
					if (!isSlashMenuOpen() || displayedSlashCommands.length === 0) {
						return false;
					}
					const selected = displayedSlashCommands[slashActiveIndex];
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
				key: "Mod-Shift-x",
				preventDefault: true,
				run: (editorView) => toggleStrikethrough(editorView),
			},
			{
				key: "Mod-e",
				preventDefault: true,
				run: (editorView) => toggleWrap(editorView, "`", "code"),
			},
			{
				key: "Mod-Shift-m",
				preventDefault: true,
				run: (editorView) => toggleInlineMath(editorView),
			},
			{
				key: "Mod-Alt-m",
				preventDefault: true,
				run: (editorView) => insertMathBlock(editorView),
			},
			{
				key: "Mod-k",
				preventDefault: true,
				run: (editorView) => insertLink(editorView),
			},
			{
				key: "Mod-0",
				preventDefault: true,
				run: (editorView) => clearHeading(editorView),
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
				key: "Mod-Shift-q",
				preventDefault: true,
				run: (editorView) => toggleBlockquote(editorView),
			},
			{
				key: "Mod-Shift-7",
				preventDefault: true,
				run: (editorView) => toggleOrderedList(editorView),
			},
			{
				key: "Mod-Shift-8",
				preventDefault: true,
				run: (editorView) => toggleBulletList(editorView),
			},
			{
				key: "Mod-Shift-9",
				preventDefault: true,
				run: (editorView) => toggleTaskList(editorView),
			},
			{
				key: "Mod-Enter",
				run: (editorView) => toggleTaskCheckbox(editorView),
			},
			{
				key: "Mod-Shift-c",
				preventDefault: true,
				run: (editorView) => insertCodeBlock(editorView),
			},
			{
				key: "Mod-Shift-h",
				preventDefault: true,
				run: (editorView) => insertDivider(editorView),
			},
			{
				key: "Alt-ArrowUp",
				preventDefault: true,
				run: moveLineUp,
			},
			{
				key: "Alt-ArrowDown",
				preventDefault: true,
				run: moveLineDown,
			},
			{
				key: "Mod-Shift-d",
				preventDefault: true,
				run: copyLineDown,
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
			activeFormats = getActiveFormats(update.state);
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
			themeCompartment.of(createStudioEditorTheme(mode, editorViewMode)),
			livePreviewCompartment.of(buildLivePreview(editorViewMode)),
			editableCompartment.of(EditorState.readOnly.of(isDisabled)),
			slashAndSaveKeymap,
			markdownSmartEditing({ isSlashMenuOpen }),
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
	closePopovers();
	action(view);
	view.focus();
}

function handleInsertCalloutOption(type: CalloutType): void {
	calloutMenuOpen = false;
	runToolbarAction((v) => insertCallout(v, type));
}

onMount(() => {
	isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);

	if (!editorHostEl) {
		return;
	}
	activeDocKey = docKey;
	appliedViewMode = activeViewMode;
	view = new EditorView({
		state: createEditorState(value, theme, activeViewMode, Boolean(disabled)),
		parent: editorHostEl,
	});
	activeFormats = getActiveFormats(view.state);

	const handleWindowPointerDown = (event: PointerEvent) => {
		const target = event.target as Node | null;
		if (!target) {
			return;
		}
		if (
			calloutMenuOpen &&
			calloutWrapperEl &&
			!calloutWrapperEl.contains(target)
		) {
			calloutMenuOpen = false;
		}
		if (
			shortcutsOpen &&
			shortcutsWrapperEl &&
			!shortcutsWrapperEl.contains(target)
		) {
			shortcutsOpen = false;
		}
	};

	const handleWindowKeyDown = (event: KeyboardEvent) => {
		if (event.key === "Escape" && (calloutMenuOpen || shortcutsOpen)) {
			closePopovers();
		}
	};

	window.addEventListener("pointerdown", handleWindowPointerDown);
	window.addEventListener("keydown", handleWindowKeyDown);

	return () => {
		window.removeEventListener("pointerdown", handleWindowPointerDown);
		window.removeEventListener("keydown", handleWindowKeyDown);
		view?.destroy();
		view = null;
	};
});

function computeMinimalTextChange(
	prev: string,
	next: string,
): { from: number; to: number; insert: string } {
	const prevLen = prev.length;
	const nextLen = next.length;
	let start = 0;
	const minLen = Math.min(prevLen, nextLen);
	while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
		start++;
	}
	let prevEnd = prevLen;
	let nextEnd = nextLen;
	while (
		prevEnd > start &&
		nextEnd > start &&
		prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
	) {
		prevEnd--;
		nextEnd--;
	}
	return {
		from: start,
		to: prevEnd,
		insert: next.slice(start, nextEnd),
	};
}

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
		calloutMenuOpen = false;
		shortcutsOpen = false;
		uploadError = null;
		pendingImagePos = null;

		const currentTheme = untrack(() => theme);
		const currentViewMode = untrack(() => activeViewMode);
		const currentDisabled = untrack(() => Boolean(disabled));
		appliedViewMode = currentViewMode;
		isExternalSync = true;
		try {
			view.setState(
				createEditorState(
					nextValue,
					currentTheme,
					currentViewMode,
					currentDisabled,
				),
			);
			activeFormats = getActiveFormats(view.state);
		} finally {
			isExternalSync = false;
		}
		return;
	}

	const currentDoc = view.state.doc.toString();
	if (nextValue !== currentDoc) {
		const changeSpec = computeMinimalTextChange(currentDoc, nextValue);
		const changeSet = view.state.changes(changeSpec);
		const mappedSelection = EditorSelection.create(
			view.state.selection.ranges.map((range) =>
				EditorSelection.range(
					changeSet.mapPos(range.anchor, -1),
					changeSet.mapPos(range.head, -1),
				),
			),
			view.state.selection.mainIndex,
		);
		isExternalSync = true;
		try {
			view.dispatch({
				changes: changeSet,
				selection: mappedSelection,
				annotations: Transaction.addToHistory.of(false),
			});
		} finally {
			isExternalSync = false;
		}
	}
});

$effect(() => {
	const nextTheme = theme;
	const nextViewMode = activeViewMode;
	if (!view) {
		return;
	}
	view.dispatch({
		effects: themeCompartment.reconfigure(
			createStudioEditorTheme(nextTheme, nextViewMode),
		),
	});
});

$effect(() => {
	const nextViewMode = activeViewMode;
	if (!view || appliedViewMode === nextViewMode) {
		return;
	}
	appliedViewMode = nextViewMode;
	view.dispatch({
		effects: livePreviewCompartment.reconfigure(buildLivePreview(nextViewMode)),
	});
});

$effect(() => {
	const isDisabled = Boolean(disabled);
	if (!view) {
		return;
	}
	view.dispatch({
		effects: editableCompartment.reconfigure(
			EditorState.readOnly.of(isDisabled),
		),
	});
});
</script>

<div
	bind:this={rootEl}
	class="st-editor-root"
	class:is-disabled={disabled}
	data-testid="studio-editor"
	data-view-mode={activeViewMode}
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
		<!-- Inline formatting group -->
		<div class="st-toolbar-group">
			<button
				type="button"
				class="st-tb-btn st-tb-strong"
				class:is-active={activeFormats.bold}
				aria-pressed={activeFormats.bold}
				title={`Bold (${formatShortcutLabel("Mod+B")})`}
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
				class:is-active={activeFormats.italic}
				aria-pressed={activeFormats.italic}
				title={`Italic (${formatShortcutLabel("Mod+I")})`}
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
				class="st-tb-btn st-tb-strike"
				class:is-active={activeFormats.strikethrough}
				aria-pressed={activeFormats.strikethrough}
				title={`Strikethrough (${formatShortcutLabel("Mod+Shift+X")})`}
				aria-label="Strikethrough"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => toggleStrikethrough(v))}
			>
				S
			</button>
			<button
				type="button"
				class="st-tb-btn st-tb-mono"
				class:is-active={activeFormats.inlineCode}
				aria-pressed={activeFormats.inlineCode}
				title={`Inline Code (${formatShortcutLabel("Mod+E")})`}
				aria-label="Inline code"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => toggleWrap(v, "`", "code"))}
			>
				&lt;/&gt;
			</button>
			<button
				type="button"
				class="st-tb-btn st-tb-mono"
				class:is-active={activeFormats.inlineMath}
				aria-pressed={activeFormats.inlineMath}
				title={`Inline Math (${formatShortcutLabel("Mod+Shift+M")})`}
				aria-label="Inline math"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => toggleInlineMath(v))}
			>
				$
			</button>
			<button
				type="button"
				class="st-tb-btn"
				class:is-active={activeFormats.link}
				aria-pressed={activeFormats.link}
				title={`Insert Link (${formatShortcutLabel("Mod+K")})`}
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

		<!-- Structure group -->
		<div class="st-toolbar-group">
			<button
				type="button"
				class="st-tb-btn"
				class:is-active={activeFormats.heading === 1}
				aria-pressed={activeFormats.heading === 1}
				title={`Heading 1 (${formatShortcutLabel("Mod+1")})`}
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
				class:is-active={activeFormats.heading === 2}
				aria-pressed={activeFormats.heading === 2}
				title={`Heading 2 (${formatShortcutLabel("Mod+2")})`}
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
				class:is-active={activeFormats.heading === 3}
				aria-pressed={activeFormats.heading === 3}
				title={`Heading 3 (${formatShortcutLabel("Mod+3")})`}
				aria-label="Heading 3"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => setHeadingLevel(v, 3))}
			>
				H3
			</button>
			<button
				type="button"
				class="st-tb-btn st-tb-mono"
				class:is-active={activeFormats.blockquote}
				aria-pressed={activeFormats.blockquote}
				title={`Blockquote (${formatShortcutLabel("Mod+Shift+Q")})`}
				aria-label="Blockquote"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => toggleBlockquote(v))}
			>
				&gt;
			</button>
			<button
				type="button"
				class="st-tb-btn"
				class:is-active={activeFormats.bulletList}
				aria-pressed={activeFormats.bulletList}
				title={`Bulleted List (${formatShortcutLabel("Mod+Shift+8")})`}
				aria-label="Bulleted list"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => toggleBulletList(v))}
			>
				•
			</button>
			<button
				type="button"
				class="st-tb-btn st-tb-mono"
				class:is-active={activeFormats.orderedList}
				aria-pressed={activeFormats.orderedList}
				title={`Numbered List (${formatShortcutLabel("Mod+Shift+7")})`}
				aria-label="Numbered list"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => toggleOrderedList(v))}
			>
				1.
			</button>
			<button
				type="button"
				class="st-tb-btn"
				class:is-active={activeFormats.taskList}
				aria-pressed={activeFormats.taskList}
				title={`Task List (${formatShortcutLabel("Mod+Shift+9")})`}
				aria-label="Task list"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => toggleTaskList(v))}
			>
				☑
			</button>
		</div>

		<span class="st-toolbar-sep" aria-hidden="true"></span>

		<!-- Blocks & media group -->
		<div class="st-toolbar-group">
			<button
				type="button"
				class="st-tb-btn"
				class:is-active={activeFormats.codeBlock}
				aria-pressed={activeFormats.codeBlock}
				title={`Code Block (${formatShortcutLabel("Mod+Shift+C")})`}
				aria-label="Insert code block"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => insertCodeBlock(v))}
			>
				Code
			</button>

			<div bind:this={calloutWrapperEl} class="st-popover-anchor">
				<button
					type="button"
					class="st-tb-btn"
					class:is-open={calloutMenuOpen}
					class:is-active={activeFormats.callout !== null}
					aria-pressed={activeFormats.callout !== null}
					data-testid="studio-callout-btn"
					title="Insert GitHub Alert Callout"
					aria-label="Insert callout"
					aria-haspopup="menu"
					aria-expanded={calloutMenuOpen}
					{disabled}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => {
						shortcutsOpen = false;
						calloutMenuOpen = !calloutMenuOpen;
					}}
				>
					<span>Callout</span>
					<svg
						class="st-tb-caret"
						viewBox="0 0 12 12"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M3 4.5 6 7.5 9 4.5" />
					</svg>
				</button>

				{#if calloutMenuOpen && !disabled}
					<div
						class="st-callout-popover"
						data-testid="studio-callout-menu"
						role="menu"
						aria-label="Callout types"
					>
						<div class="st-popover-title">GitHub Alerts</div>
						{#each CALLOUT_OPTIONS as opt (opt.type)}
							<button
								type="button"
								class="st-callout-option"
								class:is-active={activeFormats.callout === opt.type}
								data-callout-type={opt.type}
								role="menuitem"
								aria-checked={activeFormats.callout === opt.type}
								onmousedown={(e) => e.preventDefault()}
								onclick={() => handleInsertCalloutOption(opt.type)}
							>
								<span class={`st-callout-badge is-${opt.tone}`}>
									{opt.badge}
								</span>
								<span class="st-callout-copy">
									<span class="st-callout-label">{opt.label}</span>
									<span class="st-callout-hint">{opt.hint}</span>
								</span>
							</button>
						{/each}
					</div>
				{/if}
			</div>

			<button
				type="button"
				class="st-tb-btn"
				class:is-active={activeFormats.table}
				aria-pressed={activeFormats.table}
				title="Insert 3×2 Table"
				aria-label="Insert table"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => insertTable(v, 3, 2))}
			>
				Table
			</button>
			<button
				type="button"
				class="st-tb-btn st-tb-mono"
				class:is-active={activeFormats.mathBlock}
				aria-pressed={activeFormats.mathBlock}
				title={`Math Block (${formatShortcutLabel("Mod+Alt+M")})`}
				aria-label="Insert math block"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => insertMathBlock(v))}
			>
				$$
			</button>
			<button
				type="button"
				class="st-tb-btn st-tb-mono"
				class:is-active={activeFormats.divider}
				aria-pressed={activeFormats.divider}
				title={`Divider (${formatShortcutLabel("Mod+Shift+H")})`}
				aria-label="Insert divider"
				{disabled}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => runToolbarAction((v) => insertDivider(v))}
			>
				---
			</button>
			<button
				type="button"
				class="st-tb-btn st-tb-image"
				title="Upload Image (or paste / drag & drop)"
				aria-label="Upload image"
				disabled={disabled || isUploading}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => {
					closePopovers();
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

		<!-- Right side: Upload status + View mode toggle + Shortcuts & Auto-Pair Help popover -->
		<div class="st-toolbar-status">
			{#if isUploading}
				<span class="st-upload-badge" role="status" aria-live="polite">
					<span class="st-upload-dot"></span>
					Uploading…
				</span>
			{/if}

			<div
				class="st-mode-switch"
				role="group"
				aria-label="Editor view mode"
				data-testid="studio-mode-switch"
			>
				<button
					type="button"
					class="st-mode-btn"
					class:is-active={activeViewMode === "source"}
					aria-pressed={activeViewMode === "source"}
					data-testid="studio-mode-source"
					title={`Pure Source Mode (${formatShortcutLabel("Mod+Shift+E")})`}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => setViewMode("source")}
				>
					Source
				</button>
				<button
					type="button"
					class="st-mode-btn"
					class:is-active={activeViewMode === "live"}
					aria-pressed={activeViewMode === "live"}
					data-testid="studio-mode-live"
					title={`Obsidian-style Live Preview (${formatShortcutLabel("Mod+Shift+E")})`}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => setViewMode("live")}
				>
					Live
				</button>
			</div>

			<div bind:this={shortcutsWrapperEl} class="st-popover-anchor">
				<button
					type="button"
					class="st-tb-btn st-help-btn"
					class:is-open={shortcutsOpen}
					data-testid="studio-shortcuts-btn"
					title="Keyboard shortcuts & smart auto-pair reference"
					aria-label="Shortcuts and auto-pair help"
					aria-haspopup="dialog"
					aria-expanded={shortcutsOpen}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => {
						calloutMenuOpen = false;
						shortcutsOpen = !shortcutsOpen;
					}}
				>
					?
				</button>

				{#if shortcutsOpen}
					<div
						class="st-shortcuts-popover"
						data-testid="studio-shortcuts-popover"
						role="dialog"
						aria-label="Keyboard shortcuts and smart editing"
					>
						<div class="st-shortcuts-header">
							<span>Shortcuts &amp; Auto-Pair</span>
							<button
								type="button"
								class="st-shortcuts-close"
								aria-label="Close shortcuts help"
								onclick={() => {
									shortcutsOpen = false;
									view?.focus();
								}}
							>
								×
							</button>
						</div>

						<div class="st-shortcuts-body">
							{#each groupedShortcuts as section (section.group)}
								<div class="st-help-section">
									<div class="st-help-section-title">{section.group}</div>
									<div class="st-shortcut-rows">
										{#each section.items as item (item.keys + item.label)}
											<div class="st-shortcut-row">
												<span class="st-shortcut-label">{item.label}</span>
												<kbd class="st-shortcut-kbd">
													{formatShortcutLabel(item.keys)}
												</kbd>
											</div>
										{/each}
									</div>
								</div>
							{/each}

							<div class="st-help-section st-help-section-autopair">
								<div class="st-help-section-title">
									Smart Auto-Pair &amp; Editing
								</div>
								<div class="st-autopair-rows">
									{#each AUTO_PAIR_HINTS as hint (hint.trigger)}
										<div class="st-autopair-row">
											<div class="st-autopair-top">
												<code class="st-autopair-trigger">{hint.trigger}</code>
												<span class="st-autopair-arrow" aria-hidden="true">
													→
												</span>
												<code class="st-autopair-result">{hint.result}</code>
											</div>
											<div class="st-autopair-desc">{hint.description}</div>
										</div>
									{/each}
								</div>
							</div>
						</div>
					</div>
				{/if}
			</div>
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

	<div class="st-editor-footer" data-testid="studio-editor-footer">
		<span class="st-slash-hint">
			Type <kbd>/</kbd> for commands · English &amp; 中文
		</span>
		<span class="st-editor-stats" data-testid="studio-editor-stats">
			{docStats.words.toLocaleString()} words · {docStats.chars.toLocaleString()}
			chars
		</span>
	</div>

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
				<span>Commands</span>
				{#if slashMatch.query}
					<span class="st-slash-query">/{slashMatch.query}</span>
				{:else}
					<span class="st-slash-count">{displayedSlashCommands.length}</span>
				{/if}
			</div>

			{#if displayedSlashCommands.length === 0}
				<div class="st-slash-empty">No matching commands</div>
			{:else if isSlashFiltering}
				<div class="st-slash-list">
					{#each displayedSlashCommands as cmd, idx (cmd.id)}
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
							{#if cmd.shortcut}
								<kbd class="st-slash-shortcut">
									{formatShortcutLabel(cmd.shortcut)}
								</kbd>
							{/if}
						</button>
					{/each}
				</div>
			{:else}
				<div class="st-slash-list">
					{#each groupedSlashSections as section (section.group)}
						<div class="st-slash-group-header" role="presentation">
							{section.group}
						</div>
						{#each section.items as entry (entry.cmd.id)}
							<button
								type="button"
								class="st-slash-item"
								class:is-active={entry.index === slashActiveIndex}
								data-slash-id={entry.cmd.id}
								role="option"
								aria-selected={entry.index === slashActiveIndex}
								onmousedown={(e) => e.preventDefault()}
								onmouseenter={() => {
									slashActiveIndex = entry.index;
								}}
								onclick={() => executeSlashCommand(entry.cmd)}
							>
								<span class="st-slash-badge">{entry.cmd.badge}</span>
								<span class="st-slash-meta">
									<span class="st-slash-label">{entry.cmd.label}</span>
									<span class="st-slash-desc">{entry.cmd.description}</span>
								</span>
								{#if entry.cmd.shortcut}
									<kbd class="st-slash-shortcut">
										{formatShortcutLabel(entry.cmd.shortcut)}
									</kbd>
								{/if}
							</button>
						{/each}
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
		z-index: 15;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 3px;
		padding: 6px 0;
		margin-bottom: 4px;
		background: var(--st-bg);
		border-bottom: 1px solid var(--st-border);
	}

	.st-toolbar-group {
		display: inline-flex;
		align-items: center;
		gap: 1px;
	}

	.st-toolbar-sep {
		width: 1px;
		height: 15px;
		margin: 0 3px;
		background: var(--st-border);
		flex-shrink: 0;
	}

	.st-tb-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 4px;
		height: 25px;
		min-width: 25px;
		padding: 0 6px;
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

	.st-tb-btn:hover:not(:disabled),
	.st-tb-btn.is-open {
		background: var(--st-bg-hover);
		color: var(--st-text);
	}

	.st-tb-btn.is-active {
		background: var(--st-accent-soft);
		color: var(--st-accent);
	}

	.st-tb-btn.is-active:hover:not(:disabled) {
		background: color-mix(in srgb, var(--st-accent) 20%, transparent);
		color: var(--st-accent);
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

	.st-tb-strike {
		text-decoration: line-through;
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

	.st-tb-caret {
		width: 11px;
		height: 11px;
		opacity: 0.7;
	}

	.st-toolbar-status {
		margin-left: auto;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding-left: 6px;
	}

	.st-mode-switch {
		display: inline-flex;
		align-items: center;
		gap: 1px;
		padding: 2px;
		border: 1px solid var(--st-border);
		border-radius: var(--st-radius-sm);
		background: var(--st-bg-subtle);
		flex-shrink: 0;
	}

	.st-mode-btn {
		height: 20px;
		padding: 0 7px;
		border: none;
		border-radius: 3px;
		background: transparent;
		color: var(--st-text-muted);
		font-family: var(--st-font-sans);
		font-size: 11px;
		font-weight: 500;
		line-height: 1;
		cursor: pointer;
		transition:
			background-color 110ms ease,
			color 110ms ease;
	}

	.st-mode-btn:hover {
		color: var(--st-text);
	}

	.st-mode-btn.is-active {
		background: var(--st-surface);
		color: var(--st-text);
		box-shadow: var(--st-shadow-sm);
	}

	.st-popover-anchor {
		position: relative;
		display: inline-flex;
		align-items: center;
	}

	.st-help-btn {
		width: 24px;
		min-width: 24px;
		height: 24px;
		padding: 0;
		border: 1px solid var(--st-border);
		border-radius: 999px;
		font-size: 11.5px;
		font-weight: 600;
		color: var(--st-text-muted);
	}

	.st-help-btn:hover:not(:disabled),
	.st-help-btn.is-open {
		border-color: var(--st-border-strong);
		color: var(--st-text);
	}

	.st-callout-popover {
		position: absolute;
		top: calc(100% + 6px);
		left: 0;
		z-index: 35;
		width: 224px;
		padding: 4px;
		border: 1px solid var(--st-border-strong);
		border-radius: var(--st-radius-md);
		background: var(--st-surface-elevated);
		box-shadow: var(--st-shadow-md);
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.st-popover-title {
		padding: 5px 8px 4px;
		font-size: 10.5px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--st-text-faint);
	}

	.st-callout-option {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 6px 8px;
		border: none;
		border-radius: var(--st-radius-sm);
		background: transparent;
		text-align: left;
		cursor: pointer;
		transition: background-color 100ms ease;
	}

	.st-callout-option:hover {
		background: var(--st-bg-hover);
	}

	.st-callout-option.is-active {
		background: var(--st-accent-soft);
	}

	.st-callout-option.is-active .st-callout-label {
		color: var(--st-accent);
		font-weight: 600;
	}

	.st-callout-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		border-radius: var(--st-radius-sm);
		font-family: var(--st-font-mono);
		font-size: 11px;
		font-weight: 700;
		flex-shrink: 0;
	}

	.st-callout-badge.is-info {
		background: var(--st-accent-soft);
		color: var(--st-accent);
	}

	.st-callout-badge.is-success {
		background: color-mix(in srgb, var(--st-success) 14%, transparent);
		color: var(--st-success);
	}

	.st-callout-badge.is-accent {
		background: color-mix(in srgb, #8957e5 15%, transparent);
		color: #8957e5;
	}

	.st-callout-badge.is-warning {
		background: color-mix(in srgb, var(--st-warning) 15%, transparent);
		color: var(--st-warning);
	}

	.st-callout-badge.is-danger {
		background: var(--st-danger-soft);
		color: var(--st-danger);
	}

	.st-callout-copy {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.st-callout-label {
		font-size: 12.5px;
		font-weight: 500;
		color: var(--st-text);
		line-height: 1.2;
	}

	.st-callout-hint {
		font-size: 11px;
		color: var(--st-text-muted);
		line-height: 1.25;
	}

	.st-shortcuts-popover {
		position: absolute;
		top: calc(100% + 6px);
		right: 0;
		z-index: 35;
		width: 380px;
		max-width: min(380px, calc(100vw - 32px));
		max-height: 460px;
		display: flex;
		flex-direction: column;
		border: 1px solid var(--st-border-strong);
		border-radius: var(--st-radius-md);
		background: var(--st-surface-elevated);
		box-shadow: var(--st-shadow-md);
		overflow: hidden;
	}

	.st-shortcuts-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 8px 12px;
		border-bottom: 1px solid var(--st-border);
		font-size: 12px;
		font-weight: 600;
		color: var(--st-text);
		background: var(--st-bg-subtle);
	}

	.st-shortcuts-close {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		border-radius: var(--st-radius-sm);
		color: var(--st-text-muted);
		font-size: 16px;
		line-height: 1;
	}

	.st-shortcuts-close:hover {
		background: var(--st-bg-hover);
		color: var(--st-text);
	}

	.st-shortcuts-body {
		overflow-y: auto;
		padding: 8px 12px 12px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.st-help-section {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.st-help-section-autopair {
		padding-top: 8px;
		border-top: 1px solid var(--st-border);
	}

	.st-help-section-title {
		font-size: 10.5px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--st-text-faint);
		margin-bottom: 2px;
	}

	.st-shortcut-rows {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.st-shortcut-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 3px 0;
		font-size: 12px;
	}

	.st-shortcut-label {
		color: var(--st-text);
	}

	.st-shortcut-kbd {
		flex-shrink: 0;
		padding: 1px 6px;
		border: 1px solid var(--st-border);
		border-radius: 4px;
		background: var(--st-bg-subtle);
		font-family: var(--st-font-mono);
		font-size: 10.5px;
		color: var(--st-text-muted);
		white-space: nowrap;
	}

	.st-autopair-rows {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.st-autopair-row {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 4px 6px;
		border-radius: var(--st-radius-sm);
		background: var(--st-bg-subtle);
	}

	.st-autopair-top {
		display: flex;
		align-items: center;
		gap: 5px;
		flex-wrap: wrap;
	}

	.st-autopair-trigger,
	.st-autopair-result {
		font-family: var(--st-font-mono);
		font-size: 11px;
		padding: 0 4px;
		border-radius: 3px;
	}

	.st-autopair-trigger {
		background: var(--st-bg-hover);
		color: var(--st-text);
		font-weight: 600;
	}

	.st-autopair-arrow {
		font-size: 11px;
		color: var(--st-text-faint);
	}

	.st-autopair-result {
		color: var(--st-accent);
		background: var(--st-accent-soft);
	}

	.st-autopair-desc {
		font-size: 11px;
		color: var(--st-text-muted);
		line-height: 1.35;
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

	.st-editor-footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 8px 2px 2px;
		margin-top: 8px;
		border-top: 1px solid var(--st-border);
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
		font-size: 10.5px;
		color: var(--st-text-muted);
	}

	.st-editor-stats {
		font-variant-numeric: tabular-nums;
		color: var(--st-text-faint);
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
		width: 324px;
		max-height: 344px;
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

	.st-slash-count {
		font-family: var(--st-font-mono);
		font-size: 10.5px;
		color: var(--st-text-faint);
	}

	.st-slash-list {
		overflow-y: auto;
		padding: 4px;
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.st-slash-group-header {
		padding: 6px 8px 3px;
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--st-text-faint);
		user-select: none;
	}

	.st-slash-group-header:not(:first-child) {
		margin-top: 4px;
		padding-top: 7px;
		border-top: 1px solid var(--st-border);
	}

	.st-slash-item {
		display: flex;
		align-items: center;
		gap: 9px;
		width: 100%;
		padding: 5px 8px;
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
		font-size: 10.5px;
		font-weight: 600;
	}

	.st-slash-meta {
		display: flex;
		flex-direction: column;
		flex: 1 1 auto;
		min-width: 0;
		gap: 1px;
	}

	.st-slash-label {
		font-size: 12.5px;
		font-weight: 500;
		color: var(--st-text);
		line-height: 1.25;
	}

	.st-slash-desc {
		font-size: 11px;
		color: var(--st-text-muted);
		line-height: 1.25;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.st-slash-shortcut {
		flex-shrink: 0;
		padding: 1px 5px;
		border: 1px solid var(--st-border);
		border-radius: 3px;
		background: var(--st-bg-subtle);
		font-family: var(--st-font-mono);
		font-size: 10px;
		color: var(--st-text-faint);
		white-space: nowrap;
	}

	.st-slash-empty {
		padding: 14px 12px;
		font-size: 12.5px;
		color: var(--st-text-faint);
		text-align: center;
	}
</style>
