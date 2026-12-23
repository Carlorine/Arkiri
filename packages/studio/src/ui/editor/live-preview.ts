import { syntaxTree } from "@codemirror/language";
import {
	EditorSelection,
	type EditorState,
	type Extension,
	Prec,
	RangeSetBuilder,
	StateField,
	type Text,
} from "@codemirror/state";
import {
	Decoration,
	type DecorationSet,
	EditorView,
	keymap,
	ViewPlugin,
	type ViewUpdate,
	WidgetType,
} from "@codemirror/view";
import katex from "katex";
import {
	focusTableWidgetAt,
	InteractiveTableWidget,
	liveTableBaseTheme,
	parseTableSeparator,
	setRawTableRangeEffect,
	splitTableCells,
	type TableBlockRange,
	tableEditAnnotation,
} from "./live-table.ts";

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

export interface LivePreviewOptions {
	resolveImageUrl?: (src: string) => string | null;
}

type CalloutKind = "note" | "tip" | "important" | "warning" | "caution";

interface DocRange {
	readonly from: number;
	readonly to: number;
}

interface BlockPreviewState {
	readonly decorations: DecorationSet;
	readonly replacedRanges: readonly DocRange[];
	readonly tableRanges: readonly TableBlockRange[];
	readonly rawTableRange: TableBlockRange | null;
}

interface CandidateDecoration {
	readonly from: number;
	readonly to: number;
	readonly deco: Decoration;
	readonly isReplace: boolean;
	readonly priority: number;
}

const CALLOUT_HEADER_RE =
	/^(\s*>\s*)\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+(.*))?$/i;
const MULTI_QUOTE_PREFIX_RE = /^((?:[ \t]*>[ \t]?)+)/;
const QUOTE_PREFIX_RE = /^\s*>[ \t]?/;
const TASK_TOGGLE_LINE_RE = /^(\s*(?:>\s*)*[-*+]\s+\[)([ xX])(\])/;
const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^\s*(`{3,}|~{3,})\s*$/;
const BLOCK_MATH_FENCE_RE = /^\s*\$\$\s*$/;
const SINGLE_LINE_DISPLAY_MATH_RE = /^\s*\$\$(.+?)\$\$\s*$/;
const STANDALONE_IMAGE_LINE_RE =
	/^\s*!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/;
const SPOILER_RE = /:spoiler\[([^\]\n]+)\]/g;
const FOOTNOTE_REF_RE = /\[\^([^\]\s]+)\](?!:)/g;
const FOOTNOTE_DEF_START_RE = /^(\[\^([^\]\s]+)\]:)/;

const CALLOUT_LABELS: Readonly<Record<CalloutKind, string>> = {
	note: "Note",
	tip: "Tip",
	important: "Important",
	warning: "Warning",
	caution: "Caution",
};

const CALLOUT_ICONS: Readonly<Record<CalloutKind, string>> = {
	note: "i",
	tip: "✦",
	important: "!",
	warning: "▲",
	caution: "✕",
};

const BULLET_GLYPHS = ["•", "◦", "▪"] as const;

function selectionOverlapsRange(
	state: EditorState,
	from: number,
	to: number,
): boolean {
	for (const range of state.selection.ranges) {
		if (range.from <= to && range.to >= from) {
			return true;
		}
	}
	return false;
}

function selectionOverlapsLines(
	state: EditorState,
	fromPos: number,
	toPos: number,
): boolean {
	const safeFrom = Math.max(0, Math.min(fromPos, state.doc.length));
	const safeTo = Math.max(safeFrom, Math.min(toPos, state.doc.length));
	const lineStart = state.doc.lineAt(safeFrom).from;
	const lineEnd = state.doc.lineAt(safeTo).to;
	return selectionOverlapsRange(state, lineStart, lineEnd);
}

function rangesOverlap(a: DocRange, b: DocRange): boolean {
	return a.from < b.to && b.from < a.to;
}

function isRangeInsideAny(
	from: number,
	to: number,
	ranges: readonly DocRange[],
): boolean {
	for (const r of ranges) {
		if (from < r.to && r.from < to) {
			return true;
		}
	}
	return false;
}

function isRangeContainedInAny(
	from: number,
	to: number,
	ranges: readonly DocRange[],
): boolean {
	for (const r of ranges) {
		if (r.from <= from && to <= r.to) {
			return true;
		}
	}
	return false;
}

function hasAncestor(node: SyntaxNode, targetName: string): boolean {
	let parent = node.parent;
	while (parent) {
		if (parent.name === targetName) {
			return true;
		}
		parent = parent.parent;
	}
	return false;
}

function countListAncestors(node: SyntaxNode): number {
	let count = 0;
	let parent = node.parent;
	while (parent) {
		if (parent.name === "BulletList" || parent.name === "OrderedList") {
			count++;
		}
		parent = parent.parent;
	}
	return count;
}

function countQuoteDepth(prefix: string): number {
	let depth = 0;
	for (let i = 0; i < prefix.length; i++) {
		if (prefix[i] === ">") {
			depth++;
		}
	}
	return Math.max(1, Math.min(4, depth));
}

function isSafeExternalUrl(url: string): boolean {
	try {
		const parsed = new URL(url);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

function defaultResolveImageUrl(src: string): string | null {
	const trimmed = src.trim();
	if (!trimmed) {
		return null;
	}
	if (
		trimmed.startsWith("http://") ||
		trimmed.startsWith("https://") ||
		trimmed.startsWith("/") ||
		trimmed.startsWith("data:image/")
	) {
		return trimmed;
	}
	return null;
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function renderKatexHtml(latex: string, displayMode: boolean): string {
	try {
		return katex.renderToString(latex.trim(), {
			displayMode,
			throwOnError: false,
			strict: "ignore",
		});
	} catch {
		return `<code>${escapeHtml(latex)}</code>`;
	}
}

function focusPosInView(view: EditorView, pos: number): void {
	const clamped = Math.max(0, Math.min(pos, view.state.doc.length));
	view.dispatch({
		selection: EditorSelection.cursor(clamped),
		scrollIntoView: true,
	});
	view.focus();
}

function resolveDomPos(view: EditorView, dom: HTMLElement): number | null {
	try {
		return view.posAtDOM(dom);
	} catch {
		return null;
	}
}

/**
 * Scan the entire document once for fenced code line numbers so multi-line
 * block math, table, and standalone image scanners never misinterpret syntax
 * inside code fences.
 */
function findFencedCodeLineSet(doc: Text): Set<number> {
	const fencedLines = new Set<number>();
	let fenceChar: "`" | "~" | null = null;
	let fenceLen = 0;

	for (let lineNum = 1; lineNum <= doc.lines; lineNum++) {
		const text = doc.line(lineNum).text;
		if (fenceChar === null) {
			const openMatch = text.match(FENCE_OPEN_RE);
			if (!openMatch) {
				continue;
			}
			const fence = openMatch[1];
			const info = openMatch[2] ?? "";
			const ch = fence[0] as "`" | "~";
			if (ch === "`" && info.includes("`")) {
				continue;
			}
			fenceChar = ch;
			fenceLen = fence.length;
			fencedLines.add(lineNum);
		} else {
			fencedLines.add(lineNum);
			const closeMatch = text.match(FENCE_CLOSE_RE);
			if (
				closeMatch &&
				closeMatch[1][0] === fenceChar &&
				closeMatch[1].length >= fenceLen
			) {
				fenceChar = null;
				fenceLen = 0;
			}
		}
	}

	return fencedLines;
}

class MathBlockWidget extends WidgetType {
	readonly latex: string;

	constructor(latex: string) {
		super();
		this.latex = latex;
	}

	override eq(other: MathBlockWidget): boolean {
		return this.latex === other.latex;
	}

	override toDOM(view: EditorView): HTMLElement {
		const wrapper = document.createElement("div");
		wrapper.className = "cm-lp-math-block";
		wrapper.setAttribute("data-lp-widget", "math-block");
		wrapper.setAttribute("role", "button");
		wrapper.setAttribute("tabindex", "-1");
		wrapper.title = "Click to edit math block";
		wrapper.innerHTML = renderKatexHtml(this.latex, true);

		wrapper.addEventListener("mousedown", (event) => {
			event.preventDefault();
			const pos = resolveDomPos(view, wrapper);
			if (pos === null) {
				return;
			}
			const openLine = view.state.doc.lineAt(pos);
			const targetPos =
				openLine.number < view.state.doc.lines &&
				BLOCK_MATH_FENCE_RE.test(openLine.text)
					? view.state.doc.line(openLine.number + 1).from
					: openLine.from + Math.min(2, openLine.length);
			focusPosInView(view, targetPos);
		});

		return wrapper;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class LiveMathPreviewWidget extends WidgetType {
	readonly latex: string;

	constructor(latex: string) {
		super();
		this.latex = latex;
	}

	override eq(other: LiveMathPreviewWidget): boolean {
		return this.latex === other.latex;
	}

	override toDOM(): HTMLElement {
		const wrapper = document.createElement("div");
		wrapper.className = "cm-lp-math-live-preview";
		wrapper.setAttribute("data-lp-widget", "math-live-preview");

		const badge = document.createElement("span");
		badge.className = "cm-lp-math-live-badge";
		badge.textContent = "Preview";
		wrapper.appendChild(badge);

		const body = document.createElement("div");
		body.className = "cm-lp-math-live-body";
		body.innerHTML =
			this.latex.trim().length > 0
				? renderKatexHtml(this.latex, true)
				: '<span class="cm-lp-math-live-empty">Enter LaTeX equation…</span>';
		wrapper.appendChild(body);

		return wrapper;
	}

	override updateDOM(dom: HTMLElement): boolean {
		const body = dom.querySelector<HTMLElement>(".cm-lp-math-live-body");
		if (!body) {
			return false;
		}
		body.innerHTML =
			this.latex.trim().length > 0
				? renderKatexHtml(this.latex, true)
				: '<span class="cm-lp-math-live-empty">Enter LaTeX equation…</span>';
		return true;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class InlineMathWidget extends WidgetType {
	readonly latex: string;

	constructor(latex: string) {
		super();
		this.latex = latex;
	}

	override eq(other: InlineMathWidget): boolean {
		return this.latex === other.latex;
	}

	override toDOM(view: EditorView): HTMLElement {
		const span = document.createElement("span");
		span.className = "cm-lp-math-inline";
		span.setAttribute("data-lp-widget", "math-inline");
		span.title = "Click to edit math";
		span.innerHTML = renderKatexHtml(this.latex, false);

		span.addEventListener("mousedown", (event) => {
			event.preventDefault();
			const pos = resolveDomPos(view, span);
			if (pos !== null) {
				focusPosInView(view, pos + 1);
			}
		});

		return span;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class FootnoteRefWidget extends WidgetType {
	readonly id: string;

	constructor(id: string) {
		super();
		this.id = id;
	}

	override eq(other: FootnoteRefWidget): boolean {
		return this.id === other.id;
	}

	override toDOM(view: EditorView): HTMLElement {
		const sup = document.createElement("sup");
		sup.className = "cm-lp-footnote-ref";
		sup.setAttribute("data-lp-widget", "footnote-ref");
		sup.textContent = this.id;
		sup.title = `Footnote [^${this.id}] (click to edit)`;

		sup.addEventListener("mousedown", (event) => {
			event.preventDefault();
			const pos = resolveDomPos(view, sup);
			if (pos !== null) {
				focusPosInView(view, pos + 2);
			}
		});

		return sup;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class BulletMarkerWidget extends WidgetType {
	readonly depth: number;

	constructor(depth: number) {
		super();
		this.depth = depth;
	}

	override eq(other: BulletMarkerWidget): boolean {
		return this.depth === other.depth;
	}

	override toDOM(view: EditorView): HTMLElement {
		const span = document.createElement("span");
		span.className = `cm-lp-bullet-marker is-d${Math.min(2, this.depth)}`;
		span.setAttribute("data-lp-widget", "bullet-marker");
		span.textContent = BULLET_GLYPHS[Math.min(2, this.depth)];
		span.title = "Click to edit list marker";

		span.addEventListener("mousedown", (event) => {
			event.preventDefault();
			const pos = resolveDomPos(view, span);
			if (pos !== null) {
				focusPosInView(view, pos);
			}
		});

		return span;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class OrderedMarkerWidget extends WidgetType {
	readonly label: string;

	constructor(label: string) {
		super();
		this.label = label;
	}

	override eq(other: OrderedMarkerWidget): boolean {
		return this.label === other.label;
	}

	override toDOM(view: EditorView): HTMLElement {
		const span = document.createElement("span");
		span.className = "cm-lp-ordered-marker";
		span.setAttribute("data-lp-widget", "ordered-marker");
		span.textContent = this.label;
		span.title = "Click to edit list number";

		span.addEventListener("mousedown", (event) => {
			event.preventDefault();
			const pos = resolveDomPos(view, span);
			if (pos !== null) {
				focusPosInView(view, pos);
			}
		});

		return span;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class TaskCheckboxWidget extends WidgetType {
	readonly checked: boolean;

	constructor(checked: boolean) {
		super();
		this.checked = checked;
	}

	override eq(other: TaskCheckboxWidget): boolean {
		return this.checked === other.checked;
	}

	override toDOM(view: EditorView): HTMLElement {
		const wrap = document.createElement("span");
		wrap.className = "cm-lp-task-box-wrap";
		wrap.setAttribute("data-lp-widget", "task-checkbox");

		const input = document.createElement("input");
		input.type = "checkbox";
		input.className = "cm-lp-task-checkbox";
		input.checked = this.checked;
		input.setAttribute(
			"aria-label",
			this.checked ? "Mark task incomplete" : "Mark task complete",
		);
		input.tabIndex = -1;

		input.addEventListener("mousedown", (event) => {
			event.preventDefault();
			event.stopPropagation();
			if (view.state.readOnly) {
				return;
			}
			const pos = resolveDomPos(view, wrap);
			if (pos === null) {
				return;
			}
			const line = view.state.doc.lineAt(pos);
			const match = TASK_TOGGLE_LINE_RE.exec(line.text);
			if (!match) {
				return;
			}
			const markPos = line.from + match[1].length;
			const nextChar = match[2] === " " ? "x" : " ";
			view.dispatch({
				changes: { from: markPos, to: markPos + 1, insert: nextChar },
				userEvent: "input.toggle-task",
			});
		});

		input.addEventListener("click", (event) => {
			event.preventDefault();
			event.stopPropagation();
		});

		wrap.appendChild(input);
		return wrap;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class EmptyQuoteLineWidget extends WidgetType {
	override eq(): boolean {
		return true;
	}

	override toDOM(view: EditorView): HTMLElement {
		const span = document.createElement("span");
		span.className = "cm-lp-quote-empty";
		span.setAttribute("data-lp-widget", "quote-empty");
		span.innerHTML = "&nbsp;";

		span.addEventListener("mousedown", (event) => {
			event.preventDefault();
			const pos = resolveDomPos(view, span);
			if (pos !== null) {
				const line = view.state.doc.lineAt(pos);
				focusPosInView(view, line.to);
			}
		});

		return span;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class HorizontalRuleWidget extends WidgetType {
	override eq(): boolean {
		return true;
	}

	override toDOM(view: EditorView): HTMLElement {
		const wrap = document.createElement("span");
		wrap.className = "cm-lp-hr-wrap";
		wrap.setAttribute("data-lp-widget", "hr");
		wrap.title = "Click to edit divider";

		const hr = document.createElement("span");
		hr.className = "cm-lp-hr-line";
		wrap.appendChild(hr);

		wrap.addEventListener("mousedown", (event) => {
			event.preventDefault();
			const pos = resolveDomPos(view, wrap);
			if (pos !== null) {
				focusPosInView(view, pos);
			}
		});

		return wrap;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class CalloutHeaderWidget extends WidgetType {
	readonly kind: CalloutKind;
	readonly title: string;

	constructor(kind: CalloutKind, title: string) {
		super();
		this.kind = kind;
		this.title = title;
	}

	override eq(other: CalloutHeaderWidget): boolean {
		return this.kind === other.kind && this.title === other.title;
	}

	override toDOM(view: EditorView): HTMLElement {
		const header = document.createElement("span");
		header.className = `cm-lp-callout-header is-${this.kind}`;
		header.setAttribute("data-lp-widget", "callout-header");
		header.setAttribute("data-callout-kind", this.kind);
		header.title = "Click to edit callout header";

		const icon = document.createElement("span");
		icon.className = "cm-lp-callout-icon";
		icon.setAttribute("aria-hidden", "true");
		icon.textContent = CALLOUT_ICONS[this.kind];

		const label = document.createElement("span");
		label.className = "cm-lp-callout-title";
		label.textContent = this.title;

		header.appendChild(icon);
		header.appendChild(label);

		header.addEventListener("mousedown", (event) => {
			event.preventDefault();
			const pos = resolveDomPos(view, header);
			if (pos !== null) {
				const line = view.state.doc.lineAt(pos);
				focusPosInView(view, line.to);
			}
		});

		return header;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class CodeFenceHeaderWidget extends WidgetType {
	readonly lang: string;
	readonly meta: string;

	constructor(lang: string, meta: string) {
		super();
		this.lang = lang;
		this.meta = meta;
	}

	override eq(other: CodeFenceHeaderWidget): boolean {
		return this.lang === other.lang && this.meta === other.meta;
	}

	override toDOM(view: EditorView): HTMLElement {
		const bar = document.createElement("span");
		bar.className = "cm-lp-code-header";
		bar.setAttribute("data-lp-widget", "code-header");
		bar.title = "Click to edit code fence";

		const pill = document.createElement("span");
		pill.className = "cm-lp-code-lang";
		pill.textContent = this.lang || "code";
		bar.appendChild(pill);

		if (this.meta) {
			const metaEl = document.createElement("span");
			metaEl.className = "cm-lp-code-meta";
			metaEl.textContent = this.meta;
			bar.appendChild(metaEl);
		}

		bar.addEventListener("mousedown", (event) => {
			event.preventDefault();
			const pos = resolveDomPos(view, bar);
			if (pos !== null) {
				const line = view.state.doc.lineAt(pos);
				focusPosInView(view, line.to);
			}
		});

		return bar;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class CodeFenceFooterWidget extends WidgetType {
	override eq(): boolean {
		return true;
	}

	override toDOM(view: EditorView): HTMLElement {
		const cap = document.createElement("span");
		cap.className = "cm-lp-code-footer";
		cap.setAttribute("data-lp-widget", "code-footer");
		cap.title = "Click to edit closing fence";

		cap.addEventListener("mousedown", (event) => {
			event.preventDefault();
			const pos = resolveDomPos(view, cap);
			if (pos !== null) {
				focusPosInView(view, pos);
			}
		});

		return cap;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

class ImageWidget extends WidgetType {
	readonly alt: string;
	readonly rawSrc: string;
	readonly resolvedUrl: string | null;
	readonly standalone: boolean;
	readonly belowLine: boolean;

	constructor(
		alt: string,
		rawSrc: string,
		resolvedUrl: string | null,
		standalone: boolean,
		belowLine = false,
	) {
		super();
		this.alt = alt;
		this.rawSrc = rawSrc;
		this.resolvedUrl = resolvedUrl;
		this.standalone = standalone;
		this.belowLine = belowLine;
	}

	override eq(other: ImageWidget): boolean {
		return (
			this.alt === other.alt &&
			this.rawSrc === other.rawSrc &&
			this.resolvedUrl === other.resolvedUrl &&
			this.standalone === other.standalone &&
			this.belowLine === other.belowLine
		);
	}

	override toDOM(view: EditorView): HTMLElement {
		const container = document.createElement(this.standalone ? "div" : "span");
		container.className = this.belowLine
			? "cm-lp-image-block cm-lp-image-below"
			: this.standalone
				? "cm-lp-image-block"
				: "cm-lp-image-inline";
		container.setAttribute(
			"data-lp-widget",
			this.belowLine ? "image-live-preview" : "image",
		);
		container.title = this.belowLine
			? `${this.rawSrc} (live preview)`
			: `${this.rawSrc} (click to edit)`;

		const renderFallback = () => {
			container.innerHTML = "";
			const fallback = document.createElement("span");
			fallback.className = "cm-lp-image-fallback";
			const label = this.alt
				? `Image unavailable: ${this.alt} (${this.rawSrc})`
				: `Image unavailable: ${this.rawSrc}`;
			fallback.textContent = label;
			container.appendChild(fallback);
		};

		if (!this.resolvedUrl) {
			renderFallback();
		} else {
			const img = document.createElement("img");
			img.className = "cm-lp-image-el";
			img.src = this.resolvedUrl;
			img.alt = this.alt;
			img.loading = "lazy";
			img.decoding = "async";
			img.addEventListener("error", renderFallback, { once: true });
			container.appendChild(img);

			if (this.standalone && this.alt) {
				const caption = document.createElement("span");
				caption.className = "cm-lp-image-caption";
				caption.textContent = this.alt;
				container.appendChild(caption);
			}
		}

		if (!this.belowLine) {
			container.addEventListener("mousedown", (event) => {
				event.preventDefault();
				const pos = resolveDomPos(view, container);
				if (pos !== null) {
					focusPosInView(view, pos);
				}
			});
		}

		return container;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

/**
 * Create the `StateField` managing all multi-line and `block: true` decorations:
 * - Interactive in-place GFM Table widgets (stay interactive unless `rawTableRange` is toggled)
 * - Block Math (`$$ ... $$`): rendered widget when cursor outside, raw source + live KaTeX preview below when cursor inside
 * - Standalone Image (`![alt](src)`): `block: true` image widget when cursor outside; raw Markdown line + `block: true` live preview below when cursor inside (zero tall `<div>` inside inline `.cm-line`!)
 */
function createBlockPreviewField(
	options: LivePreviewOptions,
): StateField<BlockPreviewState> {
	const resolveImage = options.resolveImageUrl ?? defaultResolveImageUrl;

	let fieldRef!: StateField<BlockPreviewState>;

	const getTableRange = (
		state: EditorState,
		domPos: number,
	): TableBlockRange | null => {
		const blockState = state.field(fieldRef, false);
		if (!blockState) {
			return null;
		}
		for (const range of blockState.tableRanges) {
			if (range.from <= domPos && domPos <= range.to) {
				return range;
			}
		}
		return null;
	};

	const build = (
		state: EditorState,
		rawTableRange: TableBlockRange | null,
		enterRawIfCursorInsideTable: boolean,
	): BlockPreviewState => {
		const doc = state.doc;
		const fencedLines = findFencedCodeLineSet(doc);
		const replacedRanges: DocRange[] = [];
		const tableRanges: TableBlockRange[] = [];
		const entries: Array<{ from: number; to: number; deco: Decoration }> = [];

		let nextRawTableRange: TableBlockRange | null = null;
		if (
			rawTableRange &&
			rawTableRange.from <= doc.length &&
			selectionOverlapsLines(
				state,
				rawTableRange.from,
				Math.min(rawTableRange.to, doc.length),
			)
		) {
			nextRawTableRange = {
				from: Math.max(0, rawTableRange.from),
				to: Math.min(doc.length, rawTableRange.to),
			};
		}

		let lineNum = 1;
		while (lineNum <= doc.lines) {
			if (fencedLines.has(lineNum)) {
				lineNum++;
				continue;
			}

			const line = doc.line(lineNum);

			// 1a. Multi-line Display Math: $$\n...\n$$
			if (BLOCK_MATH_FENCE_RE.test(line.text)) {
				let closeNum = -1;
				for (let scan = lineNum + 1; scan <= doc.lines; scan++) {
					if (fencedLines.has(scan)) {
						break;
					}
					if (BLOCK_MATH_FENCE_RE.test(doc.line(scan).text)) {
						closeNum = scan;
						break;
					}
				}

				if (closeNum > lineNum) {
					const closeLine = doc.line(closeNum);
					const blockFrom = line.from;
					const blockTo = closeLine.to;

					const innerLines: string[] = [];
					for (let k = lineNum + 1; k < closeNum; k++) {
						innerLines.push(doc.line(k).text);
					}
					const latex = innerLines.join("\n").trim();

					if (!selectionOverlapsLines(state, blockFrom, blockTo)) {
						if (latex.length > 0) {
							entries.push({
								from: blockFrom,
								to: blockTo,
								deco: Decoration.replace({
									widget: new MathBlockWidget(latex),
									block: true,
								}),
							});
							replacedRanges.push({ from: blockFrom, to: blockTo });
						}
					} else {
						for (let k = lineNum; k <= closeNum; k++) {
							const srcLine = doc.line(k);
							const classes = ["cm-lp-math-source-line"];
							if (k === lineNum) classes.push("is-first");
							if (k === closeNum) classes.push("is-last");
							entries.push({
								from: srcLine.from,
								to: srcLine.from,
								deco: Decoration.line({ class: classes.join(" ") }),
							});
						}
						entries.push({
							from: blockTo,
							to: blockTo,
							deco: Decoration.widget({
								widget: new LiveMathPreviewWidget(latex),
								side: 1,
								block: true,
							}),
						});
					}

					lineNum = closeNum + 1;
					continue;
				}
			}

			// 1b. Single-line standalone Display Math: $$...$$
			const singleMathMatch = SINGLE_LINE_DISPLAY_MATH_RE.exec(line.text);
			if (singleMathMatch) {
				const latex = singleMathMatch[1].trim();
				if (!selectionOverlapsLines(state, line.from, line.to)) {
					if (latex.length > 0) {
						entries.push({
							from: line.from,
							to: line.to,
							deco: Decoration.replace({
								widget: new MathBlockWidget(latex),
								block: true,
							}),
						});
						replacedRanges.push({ from: line.from, to: line.to });
					}
				} else {
					entries.push({
						from: line.from,
						to: line.from,
						deco: Decoration.line({
							class: "cm-lp-math-source-line is-first is-last",
						}),
					});
					entries.push({
						from: line.to,
						to: line.to,
						deco: Decoration.widget({
							widget: new LiveMathPreviewWidget(latex),
							side: 1,
							block: true,
						}),
					});
				}
				lineNum++;
				continue;
			}

			// 2. GFM Pipe Table (header + separator + optional body rows)
			if (lineNum < doc.lines && !fencedLines.has(lineNum + 1)) {
				const nextLine = doc.line(lineNum + 1);
				const alignments = parseTableSeparator(nextLine.text);
				if (alignments) {
					const headers = splitTableCells(line.text);
					if (headers && headers.length === alignments.length) {
						const rows: string[][] = [];
						let endLineNum = lineNum + 1;
						for (let scan = lineNum + 2; scan <= doc.lines; scan++) {
							if (fencedLines.has(scan)) {
								break;
							}
							const candidateText = doc.line(scan).text;
							if (
								candidateText.trim().length === 0 ||
								/^\s*#{1,6}\s/.test(candidateText) ||
								BLOCK_MATH_FENCE_RE.test(candidateText)
							) {
								break;
							}
							const cells = splitTableCells(candidateText);
							if (!cells) {
								break;
							}
							rows.push(cells);
							endLineNum = scan;
						}

						const endLine = doc.line(endLineNum);
						const tableFrom = line.from;
						const tableTo = endLine.to;

						const cursorInsideTable = selectionOverlapsLines(
							state,
							tableFrom,
							tableTo,
						);
						if (enterRawIfCursorInsideTable && cursorInsideTable) {
							nextRawTableRange = { from: tableFrom, to: tableTo };
						}

						const isRawOverride =
							nextRawTableRange !== null &&
							rangesOverlap(nextRawTableRange, {
								from: tableFrom,
								to: tableTo,
							});

						if (!isRawOverride) {
							const rawText = doc.sliceString(tableFrom, tableTo);
							entries.push({
								from: tableFrom,
								to: tableTo,
								deco: Decoration.replace({
									widget: new InteractiveTableWidget(
										{
											rawText,
											headers,
											alignments,
											rows,
										},
										getTableRange,
									),
									block: true,
								}),
							});
							replacedRanges.push({ from: tableFrom, to: tableTo });
							tableRanges.push({ from: tableFrom, to: tableTo });
						}

						lineNum = endLineNum + 1;
						continue;
					}
				}
			}

			// 3. Standalone Image line (`![alt](src)`): ALWAYS use `block: true`
			// so no tall `<div>` ever sits inside an inline `.cm-line`!
			const imgMatch = STANDALONE_IMAGE_LINE_RE.exec(line.text);
			if (imgMatch) {
				const alt = imgMatch[1].trim();
				const rawSrc = imgMatch[2].trim();
				const resolvedUrl = resolveImage(rawSrc);
				if (selectionOverlapsRange(state, line.from, line.to)) {
					entries.push({
						from: line.to,
						to: line.to,
						deco: Decoration.widget({
							widget: new ImageWidget(alt, rawSrc, resolvedUrl, true, true),
							side: 1,
							block: true,
						}),
					});
				} else {
					entries.push({
						from: line.from,
						to: line.to,
						deco: Decoration.replace({
							widget: new ImageWidget(alt, rawSrc, resolvedUrl, true, false),
							block: true,
						}),
					});
					replacedRanges.push({ from: line.from, to: line.to });
				}
			}

			lineNum++;
		}

		entries.sort(
			(a, b) =>
				a.from - b.from || a.deco.startSide - b.deco.startSide || a.to - b.to,
		);

		const builder = new RangeSetBuilder<Decoration>();
		for (const entry of entries) {
			builder.add(entry.from, entry.to, entry.deco);
		}

		return {
			decorations: builder.finish(),
			replacedRanges,
			tableRanges,
			rawTableRange: nextRawTableRange,
		};
	};

	fieldRef = StateField.define<BlockPreviewState>({
		create(state) {
			return build(state, null, false);
		},
		update(value, tr) {
			let rawRange = value.rawTableRange;
			let effectSet = false;

			if (rawRange && tr.docChanged) {
				rawRange = {
					from: tr.changes.mapPos(rawRange.from, -1),
					to: tr.changes.mapPos(rawRange.to, 1),
				};
			}

			for (const effect of tr.effects) {
				if (effect.is(setRawTableRangeEffect)) {
					rawRange = effect.value;
					effectSet = true;
				}
			}

			if (tr.docChanged || tr.selection || effectSet) {
				const isTableWidgetEdit = Boolean(tr.annotation(tableEditAnnotation));
				const enterRawIfCursorInsideTable =
					!effectSet && tr.docChanged && !isTableWidgetEdit;
				return build(tr.state, rawRange, enterRawIfCursorInsideTable);
			}
			return value;
		},
		provide: (field) =>
			EditorView.decorations.from(field, (value) => value.decorations),
	});

	return fieldRef;
}

/**
 * Find the interactive (non-raw) table range that contains `lineNum` (or its boundary).
 */
function findTableRangeForLine(
	state: EditorState,
	blockField: StateField<BlockPreviewState>,
	lineNum: number,
): TableBlockRange | null {
	const blockState = state.field(blockField, false);
	if (!blockState || blockState.tableRanges.length === 0) {
		return null;
	}
	const line = state.doc.line(lineNum);
	for (const range of blockState.tableRanges) {
		if (range.from <= line.to && line.from <= range.to) {
			return range;
		}
	}
	return null;
}

function findTableRangeContainingPos(
	state: EditorState,
	blockField: StateField<BlockPreviewState>,
	pos: number,
): TableBlockRange | null {
	const blockState = state.field(blockField, false);
	if (!blockState || blockState.tableRanges.length === 0) {
		return null;
	}
	for (const range of blockState.tableRanges) {
		if (pos >= range.from && pos <= range.to) {
			return range;
		}
	}
	return null;
}

/**
 * Deterministic vertical & boundary-horizontal navigation in Live mode so
 * `ArrowDown`, `ArrowUp`, `ArrowRight`, and `ArrowLeft` NEVER skip blocks,
 * NEVER teleport across multiple blocks, and NEVER trap the cursor invisibly
 * inside replaced GFM table pipes.
 */
function createLiveNavigationKeymap(
	blockField: StateField<BlockPreviewState>,
): Extension {
	const stepVertical = (view: EditorView, forward: boolean): boolean => {
		if (view.composing) {
			return false;
		}
		const { state } = view;
		if (state.selection.ranges.length !== 1) {
			return false;
		}
		const range = state.selection.main;
		if (!range.empty) {
			return false;
		}

		const doc = state.doc;
		const currentLine = doc.lineAt(range.head);

		// If cursor somehow landed inside an interactive table range, enter/exit cleanly.
		const insideTable = findTableRangeContainingPos(
			state,
			blockField,
			range.head,
		);
		if (insideTable) {
			if (focusTableWidgetAt(view, insideTable, forward ? -1 : "last", 0)) {
				return true;
			}
		}

		// Preserve native visual-line stepping inside soft-wrapped paragraphs.
		if (typeof view.moveVertically === "function") {
			try {
				const moved = view.moveVertically(range, forward);
				if (
					moved.head !== range.head &&
					doc.lineAt(moved.head).number === currentLine.number
				) {
					return false;
				}
			} catch {
				// Fall through to deterministic line stepping in headless environments.
			}
		}

		const targetLineNum = currentLine.number + (forward ? 1 : -1);
		if (targetLineNum < 1 || targetLineNum > doc.lines) {
			return false;
		}

		// Seamless entry into interactive GFM Table (User Decision A3).
		const targetTable = findTableRangeForLine(state, blockField, targetLineNum);
		if (targetTable) {
			if (focusTableWidgetAt(view, targetTable, forward ? -1 : "last", 0)) {
				return true;
			}
		}

		const targetLine = doc.line(targetLineNum);
		const blockState = state.field(blockField, false);
		const targetIsReplaced = Boolean(
			blockState &&
				isRangeInsideAny(
					targetLine.from,
					targetLine.to,
					blockState.replacedRanges,
				),
		);

		const col = range.head - currentLine.from;
		const nextPos = targetIsReplaced
			? targetLine.from
			: targetLine.from + Math.min(col, targetLine.length);

		view.dispatch({
			selection: EditorSelection.cursor(nextPos),
			scrollIntoView: true,
			userEvent: "select.move",
		});
		return true;
	};

	const stepHorizontal = (view: EditorView, forward: boolean): boolean => {
		if (view.composing) {
			return false;
		}
		const { state } = view;
		if (state.selection.ranges.length !== 1) {
			return false;
		}
		const range = state.selection.main;
		if (!range.empty) {
			return false;
		}

		const doc = state.doc;
		const currentLine = doc.lineAt(range.head);

		// Escape any accidental cursor position inside a replaced interactive table.
		const insideTable = findTableRangeContainingPos(
			state,
			blockField,
			range.head,
		);
		if (insideTable) {
			if (
				focusTableWidgetAt(
					view,
					insideTable,
					forward ? -1 : "last",
					forward ? 0 : "last",
				)
			) {
				return true;
			}
		}

		if (forward) {
			if (range.head !== currentLine.to || currentLine.number >= doc.lines) {
				return false;
			}
			const nextLineNum = currentLine.number + 1;
			const nextTable = findTableRangeForLine(state, blockField, nextLineNum);
			if (nextTable) {
				if (focusTableWidgetAt(view, nextTable, -1, 0)) {
					return true;
				}
			}
			const nextLine = doc.line(nextLineNum);
			const blockState = state.field(blockField, false);
			if (
				blockState &&
				isRangeInsideAny(nextLine.from, nextLine.to, blockState.replacedRanges)
			) {
				view.dispatch({
					selection: EditorSelection.cursor(nextLine.from),
					scrollIntoView: true,
					userEvent: "select.move",
				});
				return true;
			}
			return false;
		}

		if (range.head !== currentLine.from || currentLine.number <= 1) {
			return false;
		}
		const prevLineNum = currentLine.number - 1;
		const prevTable = findTableRangeForLine(state, blockField, prevLineNum);
		if (prevTable) {
			if (focusTableWidgetAt(view, prevTable, "last", "last")) {
				return true;
			}
		}
		const prevLine = doc.line(prevLineNum);
		const blockState = state.field(blockField, false);
		if (
			blockState &&
			isRangeInsideAny(prevLine.from, prevLine.to, blockState.replacedRanges)
		) {
			view.dispatch({
				selection: EditorSelection.cursor(prevLine.to),
				scrollIntoView: true,
				userEvent: "select.move",
			});
			return true;
		}
		return false;
	};

	return Prec.high(
		keymap.of([
			{ key: "ArrowDown", run: (view) => stepVertical(view, true) },
			{ key: "ArrowUp", run: (view) => stepVertical(view, false) },
			{ key: "ArrowRight", run: (view) => stepHorizontal(view, true) },
			{ key: "ArrowLeft", run: (view) => stepHorizontal(view, false) },
		]),
	);
}

function parseCodeFenceInfo(rawInfo: string): { lang: string; meta: string } {
	const trimmed = rawInfo.trim();
	if (!trimmed) {
		return { lang: "", meta: "" };
	}
	const spaceIdx = trimmed.search(/\s/);
	if (spaceIdx === -1) {
		return { lang: trimmed, meta: "" };
	}
	return {
		lang: trimmed.slice(0, spaceIdx),
		meta: trimmed.slice(spaceIdx + 1).trim(),
	};
}

function getDirectChildren(node: SyntaxNode): SyntaxNode[] {
	const children: SyntaxNode[] = [];
	let child = node.firstChild;
	while (child) {
		children.push(child);
		child = child.nextSibling;
	}
	return children;
}

/**
 * Scan single-line inline patterns (`:spoiler[text]`, `$inline math$`, `[^id]`)
 * and decorate empty lines as standalone blocks in Live mode.
 */
function collectLineAndRegexDecorations(
	state: EditorState,
	visibleRanges: readonly DocRange[],
	excludedRanges: readonly DocRange[],
	candidates: CandidateDecoration[],
): void {
	const doc = state.doc;
	const seenLines = new Set<number>();

	for (const visible of visibleRanges) {
		const startLineNum = doc.lineAt(visible.from).number;
		const endLineNum = doc.lineAt(visible.to).number;

		for (let lineNum = startLineNum; lineNum <= endLineNum; lineNum++) {
			if (seenLines.has(lineNum)) {
				continue;
			}
			seenLines.add(lineNum);

			const line = doc.line(lineNum);
			if (isRangeContainedInAny(line.from, line.to, excludedRanges)) {
				continue;
			}

			if (line.length === 0) {
				candidates.push({
					from: line.from,
					to: line.from,
					deco: Decoration.line({ class: "cm-lp-empty-line" }),
					isReplace: false,
					priority: 15,
				});
				continue;
			}

			const text = line.text;

			// 1. Footnote definition label `[^1]:` at line start
			const fnDefMatch = FOOTNOTE_DEF_START_RE.exec(text);
			if (fnDefMatch) {
				const defFrom = line.from;
				const defTo = line.from + fnDefMatch[1].length;
				if (!isRangeInsideAny(defFrom, defTo, excludedRanges)) {
					candidates.push({
						from: defFrom,
						to: defTo,
						deco: Decoration.mark({ class: "cm-lp-footnote-def-label" }),
						isReplace: false,
						priority: 20,
					});
				}
			}

			// 2. Arkiri `:spoiler[text]` directive
			SPOILER_RE.lastIndex = 0;
			let spoilerMatch: RegExpExecArray | null = SPOILER_RE.exec(text);
			while (spoilerMatch !== null) {
				const matchFrom = line.from + spoilerMatch.index;
				const matchTo = matchFrom + spoilerMatch[0].length;
				const contentFrom = matchFrom + ":spoiler[".length;
				const contentTo = matchTo - 1;

				if (
					!isRangeInsideAny(matchFrom, matchTo, excludedRanges) &&
					!selectionOverlapsRange(state, matchFrom, matchTo)
				) {
					candidates.push({
						from: matchFrom,
						to: contentFrom,
						deco: Decoration.replace({}),
						isReplace: true,
						priority: 60,
					});
					candidates.push({
						from: contentFrom,
						to: contentTo,
						deco: Decoration.mark({
							class: "cm-lp-spoiler",
							attributes: { title: "Hover to reveal spoiler" },
						}),
						isReplace: false,
						priority: 60,
					});
					candidates.push({
						from: contentTo,
						to: matchTo,
						deco: Decoration.replace({}),
						isReplace: true,
						priority: 60,
					});
				}
				spoilerMatch = SPOILER_RE.exec(text);
			}

			// 3. Footnote reference `[^id]` (excluding definitions `[^id]:`)
			FOOTNOTE_REF_RE.lastIndex = 0;
			let fnMatch: RegExpExecArray | null = FOOTNOTE_REF_RE.exec(text);
			while (fnMatch !== null) {
				const matchFrom = line.from + fnMatch.index;
				const matchTo = matchFrom + fnMatch[0].length;
				const fnId = fnMatch[1];

				if (
					!isRangeInsideAny(matchFrom, matchTo, excludedRanges) &&
					!selectionOverlapsRange(state, matchFrom, matchTo)
				) {
					candidates.push({
						from: matchFrom,
						to: matchTo,
						deco: Decoration.replace({
							widget: new FootnoteRefWidget(fnId),
						}),
						isReplace: true,
						priority: 55,
					});
				}
				fnMatch = FOOTNOTE_REF_RE.exec(text);
			}

			// 4. Inline math `$...$` (single-line, avoiding `$$` and escaped `\$`)
			let i = 0;
			while (i < text.length) {
				if (text[i] === "\\") {
					i += 2;
					continue;
				}
				if (text[i] !== "$") {
					i++;
					continue;
				}
				if (text[i + 1] === "$") {
					while (i < text.length && text[i] === "$") {
						i++;
					}
					continue;
				}

				const openAbs = line.from + i;
				if (isRangeInsideAny(openAbs, openAbs + 1, excludedRanges)) {
					i++;
					continue;
				}

				let closeRel = -1;
				for (let j = i + 1; j < text.length; j++) {
					if (text[j] === "\\") {
						j++;
						continue;
					}
					if (text[j] === "$") {
						if (text[j + 1] === "$") {
							break;
						}
						closeRel = j;
						break;
					}
				}

				if (closeRel > i + 1) {
					const latex = text.slice(i + 1, closeRel);
					const matchFrom = line.from + i;
					const matchTo = line.from + closeRel + 1;
					const trimmedLatex = latex.trim();

					if (
						trimmedLatex.length > 0 &&
						!isRangeInsideAny(matchFrom, matchTo, excludedRanges) &&
						!selectionOverlapsRange(state, matchFrom, matchTo)
					) {
						candidates.push({
							from: matchFrom,
							to: matchTo,
							deco: Decoration.replace({
								widget: new InlineMathWidget(trimmedLatex),
							}),
							isReplace: true,
							priority: 65,
						});
					}
					i = closeRel + 1;
					continue;
				}

				i++;
			}
		}
	}
}

function buildInlinePreviewDecorations(
	view: EditorView,
	blockField: StateField<BlockPreviewState>,
	options: LivePreviewOptions,
): DecorationSet {
	const { state } = view;
	const doc = state.doc;
	const blockState = state.field(blockField, false);
	const replacedBlocks = blockState?.replacedRanges ?? [];

	const candidates: CandidateDecoration[] = [];
	const regexExcluded: DocRange[] = [...replacedBlocks];
	const calloutHeaderRanges: DocRange[] = [];
	const handledTaskMarkLines = new Set<number>();

	const tree = syntaxTree(state);
	const visitedNodes = new Set<string>();
	const resolveImage = options.resolveImageUrl ?? defaultResolveImageUrl;

	for (const { from: rangeFrom, to: rangeTo } of view.visibleRanges) {
		tree.iterate({
			from: rangeFrom,
			to: rangeTo,
			enter(nodeRef) {
				const { name, from, to } = nodeRef;
				if (isRangeContainedInAny(from, to, replacedBlocks)) {
					return false;
				}

				const key = `${name}:${from}:${to}`;

				// 1. Fenced Code Blocks — keep container active while editing code lines,
				// revealing raw backtick fences only when cursor sits on a fence line.
				if (name === "FencedCode") {
					if (visitedNodes.has(key)) {
						return false;
					}
					visitedNodes.add(key);
					regexExcluded.push({ from, to });
					const blockActive = selectionOverlapsLines(state, from, to);
					const openLine = doc.lineAt(from);
					const closeLine = doc.lineAt(to);
					const hasCloseFence =
						closeLine.number > openLine.number &&
						FENCE_CLOSE_RE.test(closeLine.text);

					const openLineActive = selectionOverlapsRange(
						state,
						openLine.from,
						openLine.to,
					);
					const closeLineActive =
						hasCloseFence &&
						selectionOverlapsRange(state, closeLine.from, closeLine.to);

					const children = getDirectChildren(nodeRef.node);
					const infoNode = children.find((c) => c.name === "CodeInfo");
					const rawInfo = infoNode
						? doc.sliceString(infoNode.from, infoNode.to)
						: "";
					const { lang, meta } = parseCodeFenceInfo(rawInfo);

					for (
						let lineNum = openLine.number;
						lineNum <= closeLine.number;
						lineNum++
					) {
						const line = doc.line(lineNum);
						const classes = ["cm-lp-code-line"];
						if (lineNum === openLine.number) {
							classes.push("cm-lp-code-open");
						}
						if (lineNum === closeLine.number) {
							classes.push("cm-lp-code-close");
						}
						if (
							lineNum > openLine.number &&
							(!hasCloseFence || lineNum < closeLine.number)
						) {
							classes.push("cm-lp-code-body");
						}
						if (blockActive) {
							classes.push("is-editing");
						}
						candidates.push({
							from: line.from,
							to: line.from,
							deco: Decoration.line({ class: classes.join(" ") }),
							isReplace: false,
							priority: 40,
						});
					}

					if (!openLineActive) {
						candidates.push({
							from: openLine.from,
							to: openLine.to,
							deco: Decoration.replace({
								widget: new CodeFenceHeaderWidget(lang, meta),
							}),
							isReplace: true,
							priority: 90,
						});
					}
					if (hasCloseFence && !closeLineActive) {
						candidates.push({
							from: closeLine.from,
							to: closeLine.to,
							deco: Decoration.replace({
								widget: new CodeFenceFooterWidget(),
							}),
							isReplace: true,
							priority: 90,
						});
					}
					return false;
				}

				// 2. Headings (ATXHeading1..ATXHeading6)
				if (name.startsWith("ATXHeading")) {
					if (!visitedNodes.has(key)) {
						visitedNodes.add(key);
						const level = Number.parseInt(name.slice("ATXHeading".length), 10);
						if (level >= 1 && level <= 6) {
							const line = doc.lineAt(from);
							candidates.push({
								from: line.from,
								to: line.from,
								deco: Decoration.line({
									class: `cm-lp-heading cm-lp-h${level}`,
								}),
								isReplace: false,
								priority: 30,
							});

							if (!selectionOverlapsLines(state, from, to)) {
								const children = getDirectChildren(nodeRef.node);
								const marks = children.filter((c) => c.name === "HeaderMark");
								const openMark = marks[0];
								if (openMark && openMark.from === line.from) {
									const hideTo =
										openMark.to < line.to &&
										doc.sliceString(openMark.to, openMark.to + 1) === " "
											? openMark.to + 1
											: openMark.to;
									candidates.push({
										from: openMark.from,
										to: hideTo,
										deco: Decoration.replace({}),
										isReplace: true,
										priority: 80,
									});
								}
								const closeMark =
									marks.length > 1 ? marks[marks.length - 1] : null;
								if (closeMark && closeMark.to === line.to) {
									const hideFrom =
										closeMark.from > line.from &&
										doc.sliceString(closeMark.from - 1, closeMark.from) === " "
											? closeMark.from - 1
											: closeMark.from;
									candidates.push({
										from: hideFrom,
										to: closeMark.to,
										deco: Decoration.replace({}),
										isReplace: true,
										priority: 80,
									});
								}
							}
						}
					}
					return;
				}

				// 3. Horizontal Rules (`---`, `***`, `___`)
				if (name === "HorizontalRule") {
					if (visitedNodes.has(key)) {
						return false;
					}
					visitedNodes.add(key);
					regexExcluded.push({ from, to });
					if (!selectionOverlapsLines(state, from, to)) {
						candidates.push({
							from,
							to,
							deco: Decoration.replace({
								widget: new HorizontalRuleWidget(),
							}),
							isReplace: true,
							priority: 85,
						});
					}
					return false;
				}

				// 4. Blockquotes & Arkiri GitHub Callouts — only handle TOP-LEVEL
				// Blockquote nodes so nested `> > ` / `> > > ` never duplicate classes!
				if (name === "Blockquote") {
					if (hasAncestor(nodeRef.node, "Blockquote")) {
						return;
					}
					if (!visitedNodes.has(key)) {
						visitedNodes.add(key);
						const blockActive = selectionOverlapsLines(state, from, to);
						const firstLine = doc.lineAt(from);
						const lastLine = doc.lineAt(to);
						const calloutMatch = CALLOUT_HEADER_RE.exec(firstLine.text);

						if (calloutMatch) {
							const kind = calloutMatch[2].toLowerCase() as CalloutKind;
							const customTitle = calloutMatch[3]?.trim() ?? "";
							const displayTitle =
								customTitle.length > 0 ? customTitle : CALLOUT_LABELS[kind];
							const headerLineActive = selectionOverlapsRange(
								state,
								firstLine.from,
								firstLine.to,
							);

							for (
								let lineNum = firstLine.number;
								lineNum <= lastLine.number;
								lineNum++
							) {
								const line = doc.line(lineNum);
								const classes = ["cm-lp-callout", `cm-lp-callout-${kind}`];
								if (lineNum === firstLine.number) classes.push("is-first");
								if (lineNum === lastLine.number) classes.push("is-last");
								if (blockActive) classes.push("is-editing");
								candidates.push({
									from: line.from,
									to: line.from,
									deco: Decoration.line({ class: classes.join(" ") }),
									isReplace: false,
									priority: 35,
								});
							}

							if (!headerLineActive) {
								calloutHeaderRanges.push({
									from: firstLine.from,
									to: firstLine.to,
								});
								regexExcluded.push({
									from: firstLine.from,
									to: firstLine.to,
								});
								candidates.push({
									from: firstLine.from,
									to: firstLine.to,
									deco: Decoration.replace({
										widget: new CalloutHeaderWidget(kind, displayTitle),
									}),
									isReplace: true,
									priority: 88,
								});
							}

							for (
								let lineNum = firstLine.number + 1;
								lineNum <= lastLine.number;
								lineNum++
							) {
								const line = doc.line(lineNum);
								if (selectionOverlapsRange(state, line.from, line.to)) {
									continue;
								}
								const prefixMatch = QUOTE_PREFIX_RE.exec(line.text);
								if (prefixMatch && prefixMatch[0].length > 0) {
									if (prefixMatch[0].length === line.length) {
										candidates.push({
											from: line.from,
											to: line.to,
											deco: Decoration.replace({
												widget: new EmptyQuoteLineWidget(),
											}),
											isReplace: true,
											priority: 75,
										});
									} else {
										candidates.push({
											from: line.from,
											to: line.from + prefixMatch[0].length,
											deco: Decoration.replace({}),
											isReplace: true,
											priority: 75,
										});
									}
								}
							}
						} else {
							// Standard & Nested Blockquotes (`> `, `> > `, `> > > `)
							for (
								let lineNum = firstLine.number;
								lineNum <= lastLine.number;
								lineNum++
							) {
								const line = doc.line(lineNum);
								const lineActive = selectionOverlapsRange(
									state,
									line.from,
									line.to,
								);
								const multiMatch = MULTI_QUOTE_PREFIX_RE.exec(line.text);
								const prefixLen = multiMatch ? multiMatch[1].length : 0;
								const depth = multiMatch ? countQuoteDepth(multiMatch[1]) : 1;

								const classes = ["cm-lp-quote", `cm-lp-quote-d${depth}`];
								if (lineNum === firstLine.number) classes.push("is-first");
								if (lineNum === lastLine.number) classes.push("is-last");
								if (blockActive) classes.push("is-editing");
								candidates.push({
									from: line.from,
									to: line.from,
									deco: Decoration.line({ class: classes.join(" ") }),
									isReplace: false,
									priority: 35,
								});

								if (!lineActive && prefixLen > 0) {
									if (prefixLen === line.length) {
										candidates.push({
											from: line.from,
											to: line.to,
											deco: Decoration.replace({
												widget: new EmptyQuoteLineWidget(),
											}),
											isReplace: true,
											priority: 76,
										});
									} else {
										candidates.push({
											from: line.from,
											to: line.from + prefixLen,
											deco: Decoration.replace({}),
											isReplace: true,
											priority: 76,
										});
									}
								}
							}
						}
					}
					return;
				}

				// Skip inner inline nodes on replaced callout header lines (e.g. `[!NOTE]`).
				if (isRangeContainedInAny(from, to, calloutHeaderRanges)) {
					return false;
				}

				// 5. Lists (Unordered `-`/`*`/`+`, Ordered `1.`, Task `- [ ]`/`- [x]`, Nested 1–4+ levels)
				if (name === "ListItem") {
					if (!visitedNodes.has(key)) {
						visitedNodes.add(key);
						const children = getDirectChildren(nodeRef.node);
						const listMark = children.find((c) => c.name === "ListMark");
						if (listMark) {
							const line = doc.lineAt(listMark.from);
							const inQuote = hasAncestor(nodeRef.node, "Blockquote");
							const listDepth = Math.max(1, countListAncestors(nodeRef.node));
							const indentLevel = Math.min(4, listDepth - 1);
							const beforeMark = doc.sliceString(line.from, listMark.from);
							const pureWhitespaceIndent = /^[ \t]*$/.test(beforeMark);
							const replaceStart =
								!inQuote && pureWhitespaceIndent ? line.from : listMark.from;

							const taskChild = children.find((c) => c.name === "Task");
							const taskMarker = taskChild
								? (getDirectChildren(taskChild).find(
										(c) => c.name === "TaskMarker",
									) ?? null)
								: null;
							const isTaskOnSameLine =
								taskMarker !== null &&
								doc.lineAt(taskMarker.from).number === line.number;

							const markText = doc.sliceString(listMark.from, listMark.to);
							const isOrdered = /^\d+[.)]$/.test(markText);

							if (!inQuote) {
								const listKindClass = isTaskOnSameLine
									? "cm-lp-list-task"
									: isOrdered
										? "cm-lp-list-ordered"
										: "cm-lp-list-bullet";
								candidates.push({
									from: line.from,
									to: line.from,
									deco: Decoration.line({
										class: `cm-lp-list-line cm-lp-list-d${indentLevel} ${listKindClass}`,
									}),
									isReplace: false,
									priority: 32,
								});
							}

							if (isTaskOnSameLine && taskMarker) {
								handledTaskMarkLines.add(line.number);
								const rawTask = doc.sliceString(taskMarker.from, taskMarker.to);
								const checked = rawTask === "[x]" || rawTask === "[X]";
								const markerEnd =
									taskMarker.to < line.to &&
									doc.sliceString(taskMarker.to, taskMarker.to + 1) === " "
										? taskMarker.to + 1
										: taskMarker.to;

								if (!selectionOverlapsRange(state, replaceStart, markerEnd)) {
									candidates.push({
										from: replaceStart,
										to: markerEnd,
										deco: Decoration.replace({
											widget: new TaskCheckboxWidget(checked),
										}),
										isReplace: true,
										priority: 84,
									});
								}

								if (checked && markerEnd < line.to) {
									candidates.push({
										from: markerEnd,
										to: line.to,
										deco: Decoration.mark({ class: "cm-lp-task-done" }),
										isReplace: false,
										priority: 25,
									});
								}
							} else {
								const markerEnd =
									listMark.to < line.to &&
									doc.sliceString(listMark.to, listMark.to + 1) === " "
										? listMark.to + 1
										: listMark.to;

								if (!selectionOverlapsRange(state, replaceStart, markerEnd)) {
									candidates.push({
										from: replaceStart,
										to: markerEnd,
										deco: Decoration.replace({
											widget: isOrdered
												? new OrderedMarkerWidget(markText)
												: new BulletMarkerWidget(indentLevel),
										}),
										isReplace: true,
										priority: 78,
									});
								}
							}
						}
					}
					return;
				}

				// Fallback TaskMarker handler (only if not already handled via parent ListItem)
				if (name === "TaskMarker") {
					if (visitedNodes.has(key)) {
						return false;
					}
					visitedNodes.add(key);
					const line = doc.lineAt(from);
					if (handledTaskMarkLines.has(line.number)) {
						return false;
					}
					const rawMarker = doc.sliceString(from, to);
					if (
						rawMarker === "[ ]" ||
						rawMarker === "[x]" ||
						rawMarker === "[X]"
					) {
						const checked = rawMarker !== "[ ]";
						if (!selectionOverlapsRange(state, from, to)) {
							candidates.push({
								from,
								to,
								deco: Decoration.replace({
									widget: new TaskCheckboxWidget(checked),
								}),
								isReplace: true,
								priority: 82,
							});
						}
						if (checked) {
							const textFrom = Math.min(to + 1, line.to);
							if (textFrom < line.to) {
								candidates.push({
									from: textFrom,
									to: line.to,
									deco: Decoration.mark({ class: "cm-lp-task-done" }),
									isReplace: false,
									priority: 25,
								});
							}
						}
					}
					return false;
				}

				// 6. Inline Code (`` `code` ``)
				if (name === "InlineCode") {
					if (visitedNodes.has(key)) {
						return false;
					}
					visitedNodes.add(key);
					regexExcluded.push({ from, to });
					const children = getDirectChildren(nodeRef.node);
					const codeMarks = children.filter((c) => c.name === "CodeMark");
					const active = selectionOverlapsRange(state, from, to);

					if (codeMarks.length >= 2) {
						const openMark = codeMarks[0];
						const closeMark = codeMarks[codeMarks.length - 1];
						const innerFrom = openMark.to;
						const innerTo = closeMark.from;

						if (active) {
							candidates.push({
								from,
								to,
								deco: Decoration.mark({
									class: "cm-lp-inline-code is-editing",
								}),
								isReplace: false,
								priority: 50,
							});
						} else {
							candidates.push({
								from: openMark.from,
								to: openMark.to,
								deco: Decoration.replace({}),
								isReplace: true,
								priority: 72,
							});
							if (innerFrom < innerTo) {
								candidates.push({
									from: innerFrom,
									to: innerTo,
									deco: Decoration.mark({ class: "cm-lp-inline-code" }),
									isReplace: false,
									priority: 50,
								});
							}
							candidates.push({
								from: closeMark.from,
								to: closeMark.to,
								deco: Decoration.replace({}),
								isReplace: true,
								priority: 72,
							});
						}
					}
					return false;
				}

				// 7. StrongEmphasis (`**bold**` / `__bold__`) & Emphasis (`*italic*` / `_italic_`)
				if (name === "StrongEmphasis" || name === "Emphasis") {
					if (!visitedNodes.has(key)) {
						visitedNodes.add(key);
						if (!selectionOverlapsRange(state, from, to)) {
							const children = getDirectChildren(nodeRef.node);
							for (const child of children) {
								if (child.name === "EmphasisMark") {
									candidates.push({
										from: child.from,
										to: child.to,
										deco: Decoration.replace({}),
										isReplace: true,
										priority: 70,
									});
								}
							}
						}
					}
					return;
				}

				// 8. Strikethrough (`~~text~~`)
				if (name === "Strikethrough") {
					if (!visitedNodes.has(key)) {
						visitedNodes.add(key);
						if (!selectionOverlapsRange(state, from, to)) {
							const children = getDirectChildren(nodeRef.node);
							for (const child of children) {
								if (child.name === "StrikethroughMark") {
									candidates.push({
										from: child.from,
										to: child.to,
										deco: Decoration.replace({}),
										isReplace: true,
										priority: 70,
									});
								}
							}
						}
					}
					return;
				}

				// 9. Inline Images (`![alt](src)` inside paragraphs; standalone image
				// lines are handled as `block: true` inside `blockField`).
				if (name === "Image") {
					if (visitedNodes.has(key)) {
						return false;
					}
					visitedNodes.add(key);
					regexExcluded.push({ from, to });
					const line = doc.lineAt(from);
					if (STANDALONE_IMAGE_LINE_RE.test(line.text)) {
						return false;
					}
					if (!selectionOverlapsRange(state, from, to)) {
						const children = getDirectChildren(nodeRef.node);
						const urlNode = children.find((c) => c.name === "URL");
						const linkMarks = children.filter((c) => c.name === "LinkMark");
						const openMark = linkMarks[0];
						const closeBracket = linkMarks.find(
							(m) => doc.sliceString(m.from, m.to) === "]",
						);

						if (urlNode && openMark && closeBracket) {
							const alt = doc
								.sliceString(openMark.to, closeBracket.from)
								.trim();
							const rawSrc = doc.sliceString(urlNode.from, urlNode.to).trim();
							const resolvedUrl = resolveImage(rawSrc);

							candidates.push({
								from,
								to,
								deco: Decoration.replace({
									widget: new ImageWidget(alt, rawSrc, resolvedUrl, false),
								}),
								isReplace: true,
								priority: 86,
							});
						}
					}
					return false;
				}

				// 10. Inline Links (`[label](url)`) — strictly require a `URL` child so
				// `[!NOTE]`, `:spoiler[text]`, and `[^1]` are never mistreated as links.
				if (name === "Link") {
					if (!visitedNodes.has(key)) {
						visitedNodes.add(key);
						const children = getDirectChildren(nodeRef.node);
						const urlNode = children.find((c) => c.name === "URL");
						if (!urlNode) {
							return;
						}
						regexExcluded.push({ from: urlNode.from, to: urlNode.to });

						const linkMarks = children.filter((c) => c.name === "LinkMark");
						const openBracket = linkMarks[0];
						const closeBracket = linkMarks.find(
							(m) => doc.sliceString(m.from, m.to) === "]",
						);
						if (!openBracket || !closeBracket) {
							return;
						}

						if (!selectionOverlapsRange(state, from, to)) {
							const rawUrl = doc.sliceString(urlNode.from, urlNode.to).trim();
							candidates.push({
								from: openBracket.from,
								to: openBracket.to,
								deco: Decoration.replace({}),
								isReplace: true,
								priority: 74,
							});
							if (openBracket.to < closeBracket.from) {
								const attrs: Record<string, string> = {};
								if (isSafeExternalUrl(rawUrl)) {
									attrs["data-lp-href"] = rawUrl;
									attrs.title = `${rawUrl} (⌘/Ctrl+Click to open)`;
								} else {
									attrs.title = rawUrl;
								}
								candidates.push({
									from: openBracket.to,
									to: closeBracket.from,
									deco: Decoration.mark({
										class: "cm-lp-link",
										attributes: attrs,
									}),
									isReplace: false,
									priority: 52,
								});
							}
							candidates.push({
								from: closeBracket.from,
								to,
								deco: Decoration.replace({}),
								isReplace: true,
								priority: 74,
							});
						}
					}
					return;
				}
			},
		});
	}

	collectLineAndRegexDecorations(
		state,
		view.visibleRanges,
		regexExcluded,
		candidates,
	);

	const replaceCandidates = candidates
		.filter((c) => c.isReplace)
		.sort((a, b) => b.priority - a.priority || a.from - b.from || b.to - a.to);

	const acceptedReplaces: CandidateDecoration[] = [];
	const acceptedReplaceRanges: DocRange[] = [];

	for (const item of replaceCandidates) {
		if (
			item.from >= item.to ||
			acceptedReplaceRanges.some((r) => rangesOverlap(r, item))
		) {
			continue;
		}
		acceptedReplaces.push(item);
		acceptedReplaceRanges.push({ from: item.from, to: item.to });
	}

	const nonReplaceCandidates = candidates.filter((c) => !c.isReplace);
	const allAccepted = [...acceptedReplaces, ...nonReplaceCandidates];

	allAccepted.sort(
		(a, b) =>
			a.from - b.from || a.deco.startSide - b.deco.startSide || a.to - b.to,
	);

	const builder = new RangeSetBuilder<Decoration>();
	for (const entry of allAccepted) {
		builder.add(entry.from, entry.to, entry.deco);
	}
	return builder.finish();
}

function createInlinePreviewPlugin(
	blockField: StateField<BlockPreviewState>,
	options: LivePreviewOptions,
) {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;

			constructor(view: EditorView) {
				this.decorations = buildInlinePreviewDecorations(
					view,
					blockField,
					options,
				);
			}

			update(update: ViewUpdate) {
				if (
					update.docChanged ||
					update.selectionSet ||
					update.viewportChanged ||
					syntaxTree(update.startState) !== syntaxTree(update.state)
				) {
					this.decorations = buildInlinePreviewDecorations(
						update.view,
						blockField,
						options,
					);
				}
			}
		},
		{
			decorations: (instance) => instance.decorations,
			eventHandlers: {
				mousedown(event) {
					if (!event.metaKey && !event.ctrlKey) {
						return false;
					}
					const target = event.target as HTMLElement | null;
					const linkEl = target?.closest<HTMLElement>(
						".cm-lp-link[data-lp-href]",
					);
					const href = linkEl?.getAttribute("data-lp-href");
					if (!href || !isSafeExternalUrl(href)) {
						return false;
					}
					event.preventDefault();
					window.open(href, "_blank", "noopener,noreferrer");
					return true;
				},
			},
		},
	);
}

const livePreviewBaseTheme = EditorView.baseTheme({
	// Empty lines as distinct standalone blocks
	".cm-lp-empty-line": {
		minHeight: "28px",
		borderRadius: "var(--st-radius-sm, 4px)",
	},
	".cm-activeLine.cm-lp-empty-line": {
		boxShadow: "inset 2px 0 0 var(--st-border-strong)",
	},

	// Headings
	".cm-lp-heading": {
		paddingTop: "4px",
		paddingBottom: "2px",
	},
	".cm-lp-h1": {
		paddingTop: "10px",
		paddingBottom: "4px",
	},
	".cm-lp-h2": {
		paddingTop: "8px",
		paddingBottom: "3px",
	},

	// Inline code pill
	".cm-lp-inline-code": {
		fontFamily: "var(--st-font-mono)",
		fontSize: "0.88em",
		padding: "1px 5px",
		borderRadius: "var(--st-radius-sm, 4px)",
		backgroundColor: "var(--st-bg-hover)",
		color: "var(--st-text)",
	},
	".cm-lp-inline-code.is-editing": {
		backgroundColor: "var(--st-bg-subtle)",
		boxShadow: "inset 0 0 0 1px var(--st-border)",
	},

	// Links
	".cm-lp-link": {
		color: "var(--st-accent)",
		textDecoration: "underline",
		textDecorationColor: "var(--st-accent-soft)",
		textUnderlineOffset: "3px",
		cursor: "pointer",
	},
	".cm-lp-link:hover": {
		textDecorationColor: "var(--st-accent)",
	},

	// Arkiri `:spoiler[text]`
	".cm-lp-spoiler": {
		padding: "1px 5px",
		borderRadius: "var(--st-radius-sm, 4px)",
		backgroundColor: "var(--st-text)",
		color: "transparent",
		transition: "color 140ms ease, background-color 140ms ease",
		cursor: "help",
	},
	".cm-lp-spoiler:hover": {
		backgroundColor: "var(--st-bg-active)",
		color: "var(--st-text)",
	},

	// Footnotes
	".cm-lp-footnote-ref": {
		display: "inline-flex",
		alignItems: "center",
		justifyContent: "center",
		minWidth: "15px",
		height: "15px",
		padding: "0 4px",
		marginLeft: "1px",
		borderRadius: "999px",
		backgroundColor: "var(--st-accent-soft)",
		color: "var(--st-accent)",
		fontFamily: "var(--st-font-mono)",
		fontSize: "10px",
		fontWeight: "600",
		lineHeight: "1",
		verticalAlign: "super",
		cursor: "pointer",
	},
	".cm-lp-footnote-def-label": {
		fontFamily: "var(--st-font-mono)",
		fontSize: "0.86em",
		color: "var(--st-accent)",
		fontWeight: "600",
	},

	// Lists (Bullet, Ordered, Task — hanging indent + per-level stepping + indent guides)
	".cm-lp-list-line": {
		paddingLeft: "calc(var(--lp-list-indent, 0px) + 24px) !important",
		textIndent: "-22px",
	},
	".cm-lp-list-d0": {
		"--lp-list-indent": "0px",
	},
	".cm-lp-list-d1": {
		"--lp-list-indent": "22px",
		backgroundImage:
			"linear-gradient(to right, transparent 10px, var(--st-border) 10px, var(--st-border) 11px, transparent 11px)",
	},
	".cm-lp-list-d2": {
		"--lp-list-indent": "44px",
		backgroundImage:
			"linear-gradient(to right, transparent 10px, var(--st-border) 10px, var(--st-border) 11px, transparent 11px, transparent 32px, var(--st-border) 32px, var(--st-border) 33px, transparent 33px)",
	},
	".cm-lp-list-d3": {
		"--lp-list-indent": "66px",
		backgroundImage:
			"linear-gradient(to right, transparent 10px, var(--st-border) 10px, var(--st-border) 11px, transparent 11px, transparent 32px, var(--st-border) 32px, var(--st-border) 33px, transparent 33px, transparent 54px, var(--st-border) 54px, var(--st-border) 55px, transparent 55px)",
	},
	".cm-lp-list-d4": {
		"--lp-list-indent": "88px",
		backgroundImage:
			"linear-gradient(to right, transparent 10px, var(--st-border) 10px, var(--st-border) 11px, transparent 11px, transparent 32px, var(--st-border) 32px, var(--st-border) 33px, transparent 33px, transparent 54px, var(--st-border) 54px, var(--st-border) 55px, transparent 55px, transparent 76px, var(--st-border) 76px, var(--st-border) 77px, transparent 77px)",
	},
	".cm-lp-bullet-marker": {
		display: "inline-flex",
		alignItems: "center",
		justifyContent: "center",
		width: "22px",
		textIndent: "0",
		color: "var(--st-text-muted)",
		fontWeight: "600",
		fontSize: "1em",
		cursor: "pointer",
		userSelect: "none",
	},
	".cm-lp-bullet-marker.is-d1": {
		fontSize: "0.95em",
		color: "var(--st-text-faint)",
	},
	".cm-lp-bullet-marker.is-d2": {
		fontSize: "0.78em",
		color: "var(--st-text-faint)",
	},
	".cm-lp-ordered-marker": {
		display: "inline-block",
		minWidth: "22px",
		paddingRight: "4px",
		textIndent: "0",
		textAlign: "right",
		fontVariantNumeric: "tabular-nums",
		fontSize: "0.92em",
		fontWeight: "550",
		color: "var(--st-text-muted)",
		cursor: "pointer",
		userSelect: "none",
	},

	// Task list checkboxes
	".cm-lp-task-box-wrap": {
		display: "inline-flex",
		alignItems: "center",
		justifyContent: "center",
		width: "22px",
		textIndent: "0",
		verticalAlign: "middle",
	},
	".cm-lp-task-checkbox": {
		width: "14px",
		height: "14px",
		margin: "0",
		accentColor: "var(--st-accent)",
		cursor: "pointer",
	},
	".cm-lp-task-done": {
		textDecoration: "line-through",
		color: "var(--st-text-faint)",
	},

	// Horizontal rule
	".cm-lp-hr-wrap": {
		display: "inline-flex",
		alignItems: "center",
		width: "100%",
		padding: "6px 0",
		cursor: "pointer",
		verticalAlign: "middle",
	},
	".cm-lp-hr-line": {
		display: "block",
		width: "100%",
		height: "1px",
		backgroundColor: "var(--st-border-strong)",
	},

	// Blockquotes (clean subtle card tint, rounded right corners, multi-level nested bars)
	".cm-lp-quote": {
		paddingLeft: "14px !important",
		paddingRight: "12px !important",
		borderLeft: "3px solid var(--st-border-strong)",
		backgroundColor: "var(--st-bg-subtle)",
		color: "var(--st-text-muted)",
	},
	".cm-lp-quote.is-first": {
		paddingTop: "6px !important",
		borderTopRightRadius: "var(--st-radius-md, 6px)",
	},
	".cm-lp-quote.is-last": {
		paddingBottom: "6px !important",
		borderBottomRightRadius: "var(--st-radius-md, 6px)",
	},
	".cm-lp-quote-d2": {
		paddingLeft: "30px !important",
		boxShadow:
			"inset 13px 0 0 var(--st-bg-subtle), inset 16px 0 0 var(--st-border-strong)",
	},
	".cm-lp-quote-d3": {
		paddingLeft: "46px !important",
		boxShadow:
			"inset 13px 0 0 var(--st-bg-subtle), inset 16px 0 0 var(--st-border-strong), inset 29px 0 0 var(--st-bg-subtle), inset 32px 0 0 var(--st-border-strong)",
	},
	".cm-lp-quote-d4": {
		paddingLeft: "62px !important",
		boxShadow:
			"inset 13px 0 0 var(--st-bg-subtle), inset 16px 0 0 var(--st-border-strong), inset 29px 0 0 var(--st-bg-subtle), inset 32px 0 0 var(--st-border-strong), inset 45px 0 0 var(--st-bg-subtle), inset 48px 0 0 var(--st-border-strong)",
	},
	".cm-lp-quote-empty": {
		display: "inline-block",
		minHeight: "1.4em",
		cursor: "text",
	},

	// Arkiri GitHub Callouts
	".cm-lp-callout": {
		paddingLeft: "14px !important",
		paddingRight: "12px !important",
		borderLeft: "3px solid var(--st-callout-color, var(--st-accent))",
		backgroundColor: "var(--st-callout-bg, var(--st-bg-subtle))",
	},
	".cm-lp-callout.is-first": {
		paddingTop: "8px !important",
		borderTopRightRadius: "var(--st-radius-md, 6px)",
	},
	".cm-lp-callout.is-last": {
		paddingBottom: "8px !important",
		borderBottomRightRadius: "var(--st-radius-md, 6px)",
	},
	".cm-lp-callout-note": {
		"--st-callout-color": "var(--st-callout-note, #2383e2)",
		"--st-callout-bg": "var(--st-callout-note-soft, var(--st-bg-subtle))",
	},
	".cm-lp-callout-tip": {
		"--st-callout-color": "var(--st-callout-tip, #0f7b6c)",
		"--st-callout-bg": "var(--st-callout-tip-soft, var(--st-bg-subtle))",
	},
	".cm-lp-callout-important": {
		"--st-callout-color": "var(--st-callout-important, #7c3aed)",
		"--st-callout-bg": "var(--st-callout-important-soft, var(--st-bg-subtle))",
	},
	".cm-lp-callout-warning": {
		"--st-callout-color": "var(--st-callout-warning, #d9730d)",
		"--st-callout-bg": "var(--st-callout-warning-soft, var(--st-bg-subtle))",
	},
	".cm-lp-callout-caution": {
		"--st-callout-color": "var(--st-callout-caution, #eb5757)",
		"--st-callout-bg": "var(--st-callout-caution-soft, var(--st-bg-subtle))",
	},
	".cm-lp-callout-header": {
		display: "inline-flex",
		alignItems: "center",
		gap: "6px",
		fontSize: "13px",
		fontWeight: "650",
		color: "var(--st-callout-color, var(--st-accent))",
		letterSpacing: "0.01em",
		cursor: "pointer",
	},
	".cm-lp-callout-icon": {
		display: "inline-flex",
		alignItems: "center",
		justifyContent: "center",
		width: "17px",
		height: "17px",
		borderRadius: "999px",
		backgroundColor: "var(--st-callout-color, var(--st-accent))",
		color: "#ffffff",
		fontSize: "10px",
		fontWeight: "700",
		lineHeight: "1",
		flexShrink: "0",
	},

	// Fenced Code Blocks
	".cm-lp-code-line": {
		fontFamily: "var(--st-font-mono)",
		fontSize: "13.5px",
		lineHeight: "1.65",
		backgroundColor: "var(--st-bg-subtle)",
		paddingLeft: "14px !important",
		paddingRight: "14px !important",
		borderLeft: "1px solid var(--st-border)",
		borderRight: "1px solid var(--st-border)",
	},
	".cm-lp-code-open": {
		borderTop: "1px solid var(--st-border)",
		borderTopLeftRadius: "var(--st-radius-md, 6px)",
		borderTopRightRadius: "var(--st-radius-md, 6px)",
		paddingTop: "6px !important",
		paddingBottom: "4px !important",
	},
	".cm-lp-code-close": {
		borderBottom: "1px solid var(--st-border)",
		borderBottomLeftRadius: "var(--st-radius-md, 6px)",
		borderBottomRightRadius: "var(--st-radius-md, 6px)",
		paddingBottom: "6px !important",
	},
	".cm-lp-code-header": {
		display: "inline-flex",
		alignItems: "center",
		gap: "8px",
		fontFamily: "var(--st-font-mono)",
		fontSize: "11px",
		color: "var(--st-text-muted)",
		cursor: "pointer",
		userSelect: "none",
	},
	".cm-lp-code-lang": {
		padding: "1px 6px",
		borderRadius: "var(--st-radius-sm, 4px)",
		backgroundColor: "var(--st-bg-hover)",
		color: "var(--st-text-muted)",
		fontWeight: "600",
		textTransform: "lowercase",
	},
	".cm-lp-code-meta": {
		color: "var(--st-text-faint)",
	},
	".cm-lp-code-footer": {
		display: "inline-block",
		width: "100%",
		height: "4px",
		cursor: "pointer",
	},

	// Math (compact margins so adjacent blank lines remain unmistakable)
	".cm-lp-math-inline": {
		display: "inline-block",
		padding: "0 2px",
		cursor: "pointer",
		verticalAlign: "baseline",
	},
	".cm-lp-math-block": {
		display: "block",
		margin: "4px 0",
		padding: "12px 16px",
		borderRadius: "var(--st-radius-md, 6px)",
		backgroundColor: "var(--st-bg-subtle)",
		border: "1px solid var(--st-border)",
		textAlign: "center",
		overflowX: "auto",
		cursor: "pointer",
	},
	".cm-lp-math-block:hover": {
		borderColor: "var(--st-border-strong)",
	},
	".cm-lp-math-source-line": {
		fontFamily: "var(--st-font-mono)",
		fontSize: "13.5px",
		lineHeight: "1.65",
		backgroundColor: "var(--st-bg-subtle)",
		paddingLeft: "14px !important",
		paddingRight: "14px !important",
		borderLeft: "2px solid var(--st-accent)",
		borderRight: "1px solid var(--st-border)",
	},
	".cm-lp-math-source-line.is-first": {
		borderTop: "1px solid var(--st-border)",
		borderTopLeftRadius: "var(--st-radius-md, 6px)",
		borderTopRightRadius: "var(--st-radius-md, 6px)",
		paddingTop: "6px !important",
	},
	".cm-lp-math-source-line.is-last": {
		borderBottom: "1px solid var(--st-border)",
		paddingBottom: "6px !important",
	},
	".cm-lp-math-live-preview": {
		display: "block",
		margin: "0 0 6px",
		padding: "10px 16px 12px",
		borderLeft: "2px solid var(--st-accent)",
		borderRight: "1px solid var(--st-border)",
		borderBottom: "1px solid var(--st-border)",
		borderBottomLeftRadius: "var(--st-radius-md, 6px)",
		borderBottomRightRadius: "var(--st-radius-md, 6px)",
		backgroundColor: "var(--st-surface, var(--st-bg))",
		textAlign: "center",
		overflowX: "auto",
	},
	".cm-lp-math-live-badge": {
		display: "block",
		textAlign: "left",
		fontFamily: "var(--st-font-sans)",
		fontSize: "10.5px",
		fontWeight: "600",
		letterSpacing: "0.03em",
		textTransform: "uppercase",
		color: "var(--st-text-faint)",
		marginBottom: "4px",
		userSelect: "none",
	},
	".cm-lp-math-live-empty": {
		fontSize: "12.5px",
		color: "var(--st-text-faint)",
		fontStyle: "italic",
	},

	// Images (compact margins, block geometry in blockField)
	".cm-lp-image-block": {
		display: "flex",
		flexDirection: "column",
		alignItems: "flex-start",
		gap: "6px",
		margin: "4px 0",
		cursor: "pointer",
	},
	".cm-lp-image-below": {
		margin: "4px 0 6px",
		padding: "8px 10px",
		borderRadius: "var(--st-radius-md, 6px)",
		border: "1px solid var(--st-border)",
		backgroundColor: "var(--st-bg-subtle)",
		cursor: "default",
	},
	".cm-lp-image-inline": {
		display: "inline-flex",
		alignItems: "center",
		verticalAlign: "middle",
		cursor: "pointer",
	},
	".cm-lp-image-el": {
		display: "block",
		maxWidth: "100%",
		maxHeight: "420px",
		objectFit: "contain",
		borderRadius: "var(--st-radius-md, 6px)",
		border: "1px solid var(--st-border)",
		backgroundColor: "var(--st-bg-subtle)",
	},
	".cm-lp-image-inline .cm-lp-image-el": {
		maxHeight: "28px",
		borderRadius: "var(--st-radius-sm, 4px)",
	},
	".cm-lp-image-caption": {
		fontSize: "12px",
		color: "var(--st-text-muted)",
		lineHeight: "1.4",
	},
	".cm-lp-image-fallback": {
		display: "inline-flex",
		alignItems: "center",
		padding: "6px 10px",
		borderRadius: "var(--st-radius-md, 6px)",
		border: "1px dashed var(--st-border-strong)",
		backgroundColor: "var(--st-bg-subtle)",
		color: "var(--st-text-muted)",
		fontFamily: "var(--st-font-mono)",
		fontSize: "12px",
	},
});

/**
 * Create the Obsidian-style Live Preview extension for CodeMirror 6.
 * Renders headings, inline formatting, links, spoilers, KaTeX math, footnotes,
 * nested bullet/ordered/task lists, single & nested blockquotes, Arkiri callouts,
 * horizontal rules, fenced code blocks, interactive GFM tables, and block images,
 * with deterministic keyboard navigation and empty-line block presence.
 */
export function createLivePreviewExtension(
	options: LivePreviewOptions = {},
): Extension {
	const blockField = createBlockPreviewField(options);
	return [
		blockField,
		createInlinePreviewPlugin(blockField, options),
		createLiveNavigationKeymap(blockField),
		livePreviewBaseTheme,
		liveTableBaseTheme,
	];
}
