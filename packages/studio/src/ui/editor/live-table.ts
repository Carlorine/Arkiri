import { redo, undo } from "@codemirror/commands";
import {
	Annotation,
	EditorSelection,
	type EditorState,
	StateEffect,
} from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import katex from "katex";

export type TableAlign = "left" | "center" | "right";

export interface TableBlockRange {
	readonly from: number;
	readonly to: number;
}

export interface ParsedGfmTable {
	readonly rawText: string;
	readonly headers: readonly string[];
	readonly alignments: readonly TableAlign[];
	readonly rows: readonly (readonly string[])[];
}

/**
 * Marks transactions originating from the in-place interactive table widget so
 * `blockPreviewField` keeps the grid mounted instead of collapsing into raw pipes.
 */
export const tableEditAnnotation = Annotation.define<boolean>();

/**
 * Toggles a specific GFM table range into raw Markdown pipe source mode (or clears it).
 */
export const setRawTableRangeEffect =
	StateEffect.define<TableBlockRange | null>();

const TABLE_SEPARATOR_CELL_RE = /^\s*(:?)-{1,}(:?)\s*$/;

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function isSafeExternalUrl(url: string): boolean {
	try {
		const parsed = new URL(url);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

function isSafeInlineHref(url: string): boolean {
	const trimmed = url.trim();
	if (
		trimmed.startsWith("/") ||
		trimmed.startsWith("#") ||
		trimmed.startsWith("./") ||
		trimmed.startsWith("../")
	) {
		return true;
	}
	return isSafeExternalUrl(trimmed);
}

function renderKatexInline(latex: string): string {
	try {
		return katex.renderToString(latex.trim(), {
			displayMode: false,
			throwOnError: false,
			strict: "ignore",
		});
	} catch {
		return `<code>${escapeHtml(latex)}</code>`;
	}
}

/**
 * Split a GFM table row into cell strings, respecting escaped pipes `\|`
 * and inline backtick code spans. Unescapes `\|` -> `|` for clean editing.
 */
export function splitTableCells(lineText: string): string[] | null {
	const trimmed = lineText.trim();
	if (!trimmed.includes("|")) {
		return null;
	}

	const pipes: number[] = [];
	let inCode = false;
	let codeTicks = 0;

	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i];
		if (ch === "\\" && !inCode) {
			i++;
			continue;
		}
		if (ch === "`") {
			let run = 1;
			while (i + run < trimmed.length && trimmed[i + run] === "`") {
				run++;
			}
			if (!inCode) {
				inCode = true;
				codeTicks = run;
			} else if (run === codeTicks) {
				inCode = false;
				codeTicks = 0;
			}
			i += run - 1;
			continue;
		}
		if (!inCode && ch === "|") {
			pipes.push(i);
		}
	}

	if (pipes.length === 0) {
		return null;
	}

	let start = 0;
	let end = trimmed.length;
	if (pipes[0] === 0) {
		start = 1;
		pipes.shift();
	}
	if (pipes.length > 0 && pipes[pipes.length - 1] === trimmed.length - 1) {
		end = trimmed.length - 1;
		pipes.pop();
	}

	const cells: string[] = [];
	let cursor = start;
	for (const pipeIdx of pipes) {
		cells.push(trimmed.slice(cursor, pipeIdx).trim().replaceAll("\\|", "|"));
		cursor = pipeIdx + 1;
	}
	cells.push(trimmed.slice(cursor, end).trim().replaceAll("\\|", "|"));
	return cells;
}

export function parseTableSeparator(lineText: string): TableAlign[] | null {
	const cells = splitTableCells(lineText);
	if (!cells || cells.length === 0) {
		return null;
	}
	const alignments: TableAlign[] = [];
	for (const cell of cells) {
		const match = TABLE_SEPARATOR_CELL_RE.exec(cell);
		if (!match) {
			return null;
		}
		const leftColon = match[1] === ":";
		const rightColon = match[2] === ":";
		if (leftColon && rightColon) {
			alignments.push("center");
		} else if (rightColon) {
			alignments.push("right");
		} else {
			alignments.push("left");
		}
	}
	return alignments;
}

/**
 * Compute monospace display width with CJK/fullwidth characters counted as 2,
 * so serialized GFM tables align cleanly in Pure Source mode for mixed EN/ZH text.
 */
function displayWidth(text: string): number {
	let width = 0;
	for (const ch of text) {
		const code = ch.codePointAt(0) ?? 0;
		const isWide =
			(code >= 0x1100 && code <= 0x115f) ||
			(code >= 0x2e80 && code <= 0x9fff) ||
			(code >= 0xac00 && code <= 0xd7a3) ||
			(code >= 0xf900 && code <= 0xfaff) ||
			(code >= 0xfe10 && code <= 0xfe6f) ||
			(code >= 0xff00 && code <= 0xff60) ||
			(code >= 0xffe0 && code <= 0xffe6) ||
			(code >= 0x20000 && code <= 0x2fffd);
		width += isWide ? 2 : 1;
	}
	return width;
}

function escapeTableCellForMarkdown(raw: string): string {
	return raw
		.replace(/\r?\n/g, " ")
		.trim()
		.replace(/(?<!\\)\|/g, "\\|");
}

function padDisplayEnd(text: string, targetWidth: number): string {
	const pad = Math.max(0, targetWidth - displayWidth(text));
	return `${text}${" ".repeat(pad)}`;
}

function formatSeparatorCell(align: TableAlign, colWidth: number): string {
	const w = Math.max(3, colWidth);
	if (align === "center") {
		return `:${"-".repeat(Math.max(1, w - 2))}:`;
	}
	if (align === "right") {
		return `${"-".repeat(Math.max(1, w - 1))}:`;
	}
	return "-".repeat(w);
}

/**
 * Serialize a `ParsedGfmTable` back into clean, column-width-aligned GFM Markdown.
 */
export function serializeGfmTable(table: {
	headers: readonly string[];
	alignments: readonly TableAlign[];
	rows: readonly (readonly string[])[];
}): string {
	const colCount = Math.max(1, table.alignments.length, table.headers.length);
	const alignments: TableAlign[] = Array.from(
		{ length: colCount },
		(_, c) => table.alignments[c] ?? "left",
	);
	const headers = Array.from({ length: colCount }, (_, c) =>
		escapeTableCellForMarkdown(table.headers[c] ?? ""),
	);
	const bodyRows = table.rows.map((row) =>
		Array.from({ length: colCount }, (_, c) =>
			escapeTableCellForMarkdown(row[c] ?? ""),
		),
	);

	const colWidths = Array.from({ length: colCount }, (_, c) => {
		let maxW = Math.max(3, displayWidth(headers[c]));
		for (const row of bodyRows) {
			const w = displayWidth(row[c]);
			if (w > maxW) {
				maxW = w;
			}
		}
		return maxW;
	});

	const formatRow = (cells: readonly string[]): string =>
		`| ${cells.map((cell, c) => padDisplayEnd(cell, colWidths[c])).join(" | ")} |`;

	const sepRow = `| ${alignments
		.map((align, c) => formatSeparatorCell(align, colWidths[c]))
		.join(" | ")} |`;

	return [formatRow(headers), sepRow, ...bodyRows.map(formatRow)].join("\n");
}

/**
 * Safely render inline Markdown inside GFM table cells
 * (code, math, links, bold, italic, strikethrough) with strict HTML escaping.
 */
export function renderInlineTableCellHtml(rawCell: string): string {
	const tokens: string[] = [];
	const stash = (html: string): string => {
		const idx = tokens.push(html) - 1;
		return `\uE000LP${idx}\uE001`;
	};

	let text = rawCell;

	// 1. Inline code spans
	text = text.replace(/`([^`\n]+)`/g, (_m, code: string) =>
		stash(`<code class="cm-lp-inline-code">${escapeHtml(code)}</code>`),
	);

	// 2. Inline math spans ($...$, not $$)
	text = text.replace(
		/(?<!\\)(?<!\$)\$(?!\$)([^\n$]+?)(?<!\\)\$(?!\$)/g,
		(_m, expr: string) =>
			stash(
				`<span class="cm-lp-math-inline">${renderKatexInline(expr)}</span>`,
			),
	);

	// 3. Inline links [label](url)
	text = text.replace(
		/\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
		(_m, label: string, url: string) => {
			if (!isSafeInlineHref(url)) {
				return escapeHtml(label);
			}
			const safeUrl = escapeHtml(url.trim());
			const safeLabel = escapeHtml(label);
			return stash(
				`<a class="cm-lp-link" href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeLabel}</a>`,
			);
		},
	);

	// Escape remaining text before applying emphasis tags.
	text = escapeHtml(text);

	// 4. Bold + italic, bold, italic, strikethrough
	text = text.replace(
		/\*\*\*([^\n*]+?)\*\*\*/g,
		"<strong><em>$1</em></strong>",
	);
	text = text.replace(/\*\*([^\n*]+?)\*\*/g, "<strong>$1</strong>");
	text = text.replace(/__([^\n_]+?)__/g, "<strong>$1</strong>");
	text = text.replace(/\*([^\n*]+?)\*/g, "<em>$1</em>");
	text = text.replace(/(^|\s)_([^\n_]+?)_(?=\s|$)/g, "$1<em>$2</em>");
	text = text.replace(/~~([^\n~]+?)~~/g, "<del>$1</del>");

	// 5. Restore stashed HTML tokens.
	return text.replace(
		/\uE000LP(\d+)\uE001/g,
		(_m, idx: string) => tokens[Number.parseInt(idx, 10)] ?? "",
	);
}

// Pure immutable table transform helpers (exported for unit testing)
export function updateTableCell(
	table: ParsedGfmTable,
	row: number,
	col: number,
	value: string,
): ParsedGfmTable {
	const headers = [...table.headers];
	const rows = table.rows.map((r) => [...r]);
	if (row === -1) {
		headers[col] = value;
	} else if (row >= 0 && row < rows.length) {
		rows[row][col] = value;
	}
	const rawText = serializeGfmTable({
		headers,
		alignments: table.alignments,
		rows,
	});
	return { rawText, headers, alignments: table.alignments, rows };
}

export function insertTableRow(
	table: ParsedGfmTable,
	afterRow: number,
): ParsedGfmTable {
	const colCount = table.alignments.length;
	const blankRow = Array.from({ length: colCount }, () => "");
	const rows = table.rows.map((r) => [...r]);
	const insertIdx = Math.max(0, Math.min(rows.length, afterRow + 1));
	rows.splice(insertIdx, 0, blankRow);
	const rawText = serializeGfmTable({
		headers: table.headers,
		alignments: table.alignments,
		rows,
	});
	return {
		rawText,
		headers: table.headers,
		alignments: table.alignments,
		rows,
	};
}

export function deleteTableRow(
	table: ParsedGfmTable,
	rowIdx: number,
): ParsedGfmTable {
	if (table.rows.length <= 1 || rowIdx < 0 || rowIdx >= table.rows.length) {
		return table;
	}
	const rows = table.rows.filter((_, idx) => idx !== rowIdx);
	const rawText = serializeGfmTable({
		headers: table.headers,
		alignments: table.alignments,
		rows,
	});
	return {
		rawText,
		headers: table.headers,
		alignments: table.alignments,
		rows,
	};
}

export function insertTableColumn(
	table: ParsedGfmTable,
	afterCol: number,
): ParsedGfmTable {
	const colCount = table.alignments.length;
	const insertIdx = Math.max(0, Math.min(colCount, afterCol + 1));
	const headers = [...table.headers];
	headers.splice(insertIdx, 0, `Column ${colCount + 1}`);
	const alignments = [...table.alignments];
	alignments.splice(insertIdx, 0, "left");
	const rows = table.rows.map((r) => {
		const copy = [...r];
		copy.splice(insertIdx, 0, "");
		return copy;
	});
	const rawText = serializeGfmTable({ headers, alignments, rows });
	return { rawText, headers, alignments, rows };
}

export function deleteTableColumn(
	table: ParsedGfmTable,
	colIdx: number,
): ParsedGfmTable {
	if (
		table.alignments.length <= 1 ||
		colIdx < 0 ||
		colIdx >= table.alignments.length
	) {
		return table;
	}
	const headers = table.headers.filter((_, idx) => idx !== colIdx);
	const alignments = table.alignments.filter((_, idx) => idx !== colIdx);
	const rows = table.rows.map((r) => r.filter((_, idx) => idx !== colIdx));
	const rawText = serializeGfmTable({ headers, alignments, rows });
	return { rawText, headers, alignments, rows };
}

export function setTableColumnAlign(
	table: ParsedGfmTable,
	colIdx: number,
	align: TableAlign,
): ParsedGfmTable {
	if (colIdx < 0 || colIdx >= table.alignments.length) {
		return table;
	}
	const alignments = [...table.alignments];
	alignments[colIdx] = align;
	const rawText = serializeGfmTable({
		headers: table.headers,
		alignments,
		rows: table.rows,
	});
	return { rawText, headers: table.headers, alignments, rows: table.rows };
}

function getCellText(table: ParsedGfmTable, row: number, col: number): string {
	if (row === -1) {
		return table.headers[col] ?? "";
	}
	return table.rows[row]?.[col] ?? "";
}

function hasSameTableShape(a: ParsedGfmTable, b: ParsedGfmTable): boolean {
	if (
		a.alignments.length !== b.alignments.length ||
		a.rows.length !== b.rows.length
	) {
		return false;
	}
	for (let c = 0; c < a.alignments.length; c++) {
		if (a.alignments[c] !== b.alignments[c]) {
			return false;
		}
	}
	return true;
}

interface CellCoord {
	row: number; // -1 for header, 0..rows.length-1 for body
	col: number;
}

interface ToolbarButtons {
	addRow: HTMLButtonElement;
	delRow: HTMLButtonElement;
	addCol: HTMLButtonElement;
	delCol: HTMLButtonElement;
	alignLeft: HTMLButtonElement;
	alignCenter: HTMLButtonElement;
	alignRight: HTMLButtonElement;
	rawSource: HTMLButtonElement;
}

interface TableDomController {
	view: EditorView;
	wrap: HTMLElement;
	tableEl: HTMLTableElement;
	buttons: ToolbarButtons;
	table: ParsedGfmTable;
	renderedTable: ParsedGfmTable;
	getTableRange: (state: EditorState, domPos: number) => TableBlockRange | null;
	activeCell: CellCoord | null;
	lastCol: number;
	lastRow: number;
	activeInput: HTMLInputElement | null;
	isComposing: boolean;
	pendingFocus: CellCoord | null;
}

const tableControllers = new WeakMap<HTMLElement, TableDomController>();

function resolveLiveTableRange(
	ctrl: TableDomController,
): TableBlockRange | null {
	try {
		const pos = ctrl.view.posAtDOM(ctrl.wrap);
		return ctrl.getTableRange(ctrl.view.state, pos);
	} catch {
		return null;
	}
}

function dispatchTableUpdate(
	ctrl: TableDomController,
	nextTable: ParsedGfmTable,
	nextFocus?: CellCoord | null,
): void {
	if (ctrl.view.state.readOnly) {
		return;
	}
	const range = resolveLiveTableRange(ctrl);
	if (!range) {
		return;
	}
	if (nextFocus !== undefined) {
		ctrl.pendingFocus = nextFocus;
	}
	ctrl.table = nextTable;
	const currentSlice = ctrl.view.state.doc.sliceString(range.from, range.to);
	if (currentSlice === nextTable.rawText) {
		return;
	}
	ctrl.view.dispatch({
		changes: { from: range.from, to: range.to, insert: nextTable.rawText },
		annotations: tableEditAnnotation.of(true),
		userEvent: "input.table",
	});
}

function updateToolbarState(ctrl: TableDomController): void {
	const colCount = ctrl.table.alignments.length;
	const rowCount = ctrl.table.rows.length;
	const activeCol = Math.max(
		0,
		Math.min(colCount - 1, ctrl.activeCell?.col ?? ctrl.lastCol),
	);
	const activeRow = ctrl.activeCell?.row ?? ctrl.lastRow;
	const align = ctrl.table.alignments[activeCol] ?? "left";

	ctrl.buttons.delRow.disabled = rowCount <= 1 || activeRow < 0;
	ctrl.buttons.delCol.disabled = colCount <= 1;

	ctrl.buttons.alignLeft.classList.toggle("is-active", align === "left");
	ctrl.buttons.alignCenter.classList.toggle("is-active", align === "center");
	ctrl.buttons.alignRight.classList.toggle("is-active", align === "right");
	ctrl.buttons.alignLeft.setAttribute("aria-pressed", String(align === "left"));
	ctrl.buttons.alignCenter.setAttribute(
		"aria-pressed",
		String(align === "center"),
	);
	ctrl.buttons.alignRight.setAttribute(
		"aria-pressed",
		String(align === "right"),
	);
}

function findCellElement(
	tableEl: HTMLTableElement,
	row: number,
	col: number,
): HTMLTableCellElement | null {
	return tableEl.querySelector<HTMLTableCellElement>(
		`[data-lp-row="${row}"][data-lp-col="${col}"]`,
	);
}

function deactivateActiveCell(ctrl: TableDomController): void {
	if (!ctrl.activeCell) {
		return;
	}
	const { row, col } = ctrl.activeCell;
	const cellEl = findCellElement(ctrl.tableEl, row, col);
	if (cellEl) {
		cellEl.classList.remove("is-editing");
		const displayEl = cellEl.querySelector<HTMLElement>(".cm-lp-table-display");
		const text = getCellText(ctrl.table, row, col);
		if (displayEl) {
			displayEl.innerHTML =
				text.length > 0 ? renderInlineTableCellHtml(text) : "&nbsp;";
		}
		const inputEl =
			cellEl.querySelector<HTMLInputElement>(".cm-lp-table-input");
		inputEl?.remove();
	}
	ctrl.activeCell = null;
	ctrl.activeInput = null;
	ctrl.isComposing = false;
	updateToolbarState(ctrl);
}

function exitTableToEditor(
	ctrl: TableDomController,
	direction: "up" | "down" = "down",
): void {
	const range = resolveLiveTableRange(ctrl);
	deactivateActiveCell(ctrl);
	if (!range) {
		ctrl.view.focus();
		return;
	}
	const doc = ctrl.view.state.doc;
	let targetPos: number;
	if (direction === "up") {
		const startLine = doc.lineAt(Math.max(0, Math.min(range.from, doc.length)));
		targetPos =
			startLine.number > 1 ? doc.line(startLine.number - 1).to : startLine.from;
	} else {
		const endLine = doc.lineAt(Math.max(0, Math.min(range.to, doc.length)));
		targetPos =
			endLine.number < doc.lines
				? doc.line(endLine.number + 1).from
				: endLine.to;
	}
	ctrl.view.dispatch({
		selection: EditorSelection.cursor(targetPos),
		scrollIntoView: true,
	});
	ctrl.view.focus();
}

/**
 * Programmatically enter an interactive table widget from CodeMirror keyboard
 * navigation (`ArrowDown` / `ArrowUp` / `ArrowRight` / `ArrowLeft`).
 */
export function focusTableWidgetAt(
	view: EditorView,
	tableRange: TableBlockRange,
	row: number | "last",
	col: number | "last",
): boolean {
	const wraps = view.contentDOM.querySelectorAll<HTMLElement>(
		'[data-testid="studio-live-table"]',
	);
	for (const wrap of wraps) {
		try {
			const pos = view.posAtDOM(wrap);
			if (pos >= tableRange.from && pos <= tableRange.to) {
				const ctrl = tableControllers.get(wrap);
				if (!ctrl) {
					return false;
				}
				const resolvedRow =
					row === "last"
						? ctrl.table.rows.length > 0
							? ctrl.table.rows.length - 1
							: -1
						: row;
				const resolvedCol =
					col === "last" ? Math.max(0, ctrl.table.alignments.length - 1) : col;
				activateCell(ctrl, resolvedRow, resolvedCol, false);
				return true;
			}
		} catch {
			// Ignore stale/unmounted DOM elements.
		}
	}
	return false;
}

function switchTableToRawSource(ctrl: TableDomController): void {
	const range = resolveLiveTableRange(ctrl);
	const preferredRow = ctrl.activeCell?.row ?? -1;
	deactivateActiveCell(ctrl);
	if (!range) {
		return;
	}
	const doc = ctrl.view.state.doc;
	const startLineNum = doc.lineAt(range.from).number;
	const rowOffset = preferredRow === -1 ? 0 : preferredRow + 2;
	const targetLineNum = Math.min(doc.lines, startLineNum + rowOffset);
	const targetLine = doc.line(targetLineNum);
	const firstPipe = targetLine.text.indexOf("|");
	const cursorPos =
		targetLine.from +
		(firstPipe >= 0 ? Math.min(targetLine.length, firstPipe + 2) : 0);

	ctrl.view.dispatch({
		effects: setRawTableRangeEffect.of({ from: range.from, to: range.to }),
		selection: EditorSelection.cursor(cursorPos),
		scrollIntoView: true,
	});
	ctrl.view.focus();
}

function activateCell(
	ctrl: TableDomController,
	row: number,
	col: number,
	selectAll = false,
): void {
	const colCount = ctrl.table.alignments.length;
	const rowCount = ctrl.table.rows.length;
	const clampedRow = Math.max(-1, Math.min(rowCount - 1, row));
	const clampedCol = Math.max(0, Math.min(colCount - 1, col));

	if (
		ctrl.activeCell &&
		ctrl.activeCell.row === clampedRow &&
		ctrl.activeCell.col === clampedCol &&
		ctrl.activeInput
	) {
		ctrl.activeInput.focus();
		return;
	}

	deactivateActiveCell(ctrl);

	const cellEl = findCellElement(ctrl.tableEl, clampedRow, clampedCol);
	if (!cellEl) {
		return;
	}

	ctrl.activeCell = { row: clampedRow, col: clampedCol };
	ctrl.lastRow = clampedRow;
	ctrl.lastCol = clampedCol;
	ctrl.wrap.classList.add("is-focused");

	const input = document.createElement("input");
	input.type = "text";
	input.className = "cm-lp-table-input";
	input.value = getCellText(ctrl.table, clampedRow, clampedCol);
	input.style.textAlign = ctrl.table.alignments[clampedCol] ?? "left";
	input.setAttribute(
		"aria-label",
		clampedRow === -1
			? `Table header column ${clampedCol + 1}`
			: `Table row ${clampedRow + 1} column ${clampedCol + 1}`,
	);
	input.readOnly = ctrl.view.state.readOnly;

	const commitInputValue = () => {
		const nextTable = updateTableCell(
			ctrl.table,
			clampedRow,
			clampedCol,
			input.value,
		);
		dispatchTableUpdate(ctrl, nextTable);
	};

	input.addEventListener("compositionstart", () => {
		ctrl.isComposing = true;
	});

	input.addEventListener("compositionend", () => {
		ctrl.isComposing = false;
		commitInputValue();
	});

	input.addEventListener("input", () => {
		if (ctrl.isComposing) {
			return;
		}
		commitInputValue();
	});

	input.addEventListener("keydown", (event) => {
		if (ctrl.isComposing || event.isComposing) {
			return;
		}

		// Unified Undo / Redo through CodeMirror history
		const mod = event.metaKey || event.ctrlKey;
		if (mod && !event.altKey && event.key.toLowerCase() === "z") {
			event.preventDefault();
			event.stopPropagation();
			if (event.shiftKey) {
				redo(ctrl.view);
			} else {
				undo(ctrl.view);
			}
			return;
		}
		if (
			event.ctrlKey &&
			!event.metaKey &&
			!event.altKey &&
			event.key.toLowerCase() === "y"
		) {
			event.preventDefault();
			event.stopPropagation();
			redo(ctrl.view);
			return;
		}

		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			exitTableToEditor(ctrl);
			return;
		}

		if (event.key === "Tab") {
			event.preventDefault();
			event.stopPropagation();
			const totalCols = ctrl.table.alignments.length;
			const totalRows = ctrl.table.rows.length;

			if (event.shiftKey) {
				if (clampedCol > 0) {
					activateCell(ctrl, clampedRow, clampedCol - 1, true);
				} else if (clampedRow > -1) {
					activateCell(ctrl, clampedRow - 1, totalCols - 1, true);
				}
				return;
			}

			if (clampedCol < totalCols - 1) {
				activateCell(ctrl, clampedRow, clampedCol + 1, true);
			} else if (clampedRow < totalRows - 1) {
				activateCell(ctrl, clampedRow + 1, 0, true);
			} else {
				// Last cell: automatically append a new row and focus its first cell.
				const nextTable = insertTableRow(ctrl.table, totalRows - 1);
				dispatchTableUpdate(ctrl, nextTable, { row: totalRows, col: 0 });
			}
			return;
		}

		if (event.key === "Enter") {
			event.preventDefault();
			event.stopPropagation();
			const totalRows = ctrl.table.rows.length;
			if (clampedRow < totalRows - 1) {
				activateCell(ctrl, clampedRow + 1, clampedCol, false);
			} else {
				const nextTable = insertTableRow(ctrl.table, totalRows - 1);
				dispatchTableUpdate(ctrl, nextTable, {
					row: totalRows,
					col: clampedCol,
				});
			}
			return;
		}

		if (event.key === "ArrowDown") {
			event.preventDefault();
			event.stopPropagation();
			if (clampedRow < ctrl.table.rows.length - 1) {
				activateCell(ctrl, clampedRow + 1, clampedCol, false);
			} else {
				exitTableToEditor(ctrl, "down");
			}
			return;
		}

		if (event.key === "ArrowUp") {
			event.preventDefault();
			event.stopPropagation();
			if (clampedRow > -1) {
				activateCell(ctrl, clampedRow - 1, clampedCol, false);
			} else {
				exitTableToEditor(ctrl, "up");
			}
			return;
		}

		if (
			event.key === "ArrowLeft" &&
			clampedRow === -1 &&
			clampedCol === 0 &&
			input.selectionStart === 0 &&
			input.selectionEnd === 0
		) {
			event.preventDefault();
			event.stopPropagation();
			exitTableToEditor(ctrl, "up");
			return;
		}

		if (
			event.key === "ArrowRight" &&
			clampedRow === ctrl.table.rows.length - 1 &&
			clampedCol === ctrl.table.alignments.length - 1 &&
			input.selectionStart === input.value.length &&
			input.selectionEnd === input.value.length
		) {
			event.preventDefault();
			event.stopPropagation();
			exitTableToEditor(ctrl, "down");
		}
	});

	input.addEventListener("blur", () => {
		// Defer briefly so focus moves within the same table keep `is-focused`.
		window.requestAnimationFrame(() => {
			if (ctrl.activeInput !== input) {
				return;
			}
			if (
				document.activeElement &&
				ctrl.wrap.contains(document.activeElement)
			) {
				return;
			}
			ctrl.wrap.classList.remove("is-focused");
			deactivateActiveCell(ctrl);
		});
	});

	cellEl.classList.add("is-editing");
	cellEl.appendChild(input);
	ctrl.activeInput = input;
	updateToolbarState(ctrl);

	input.focus();
	if (selectAll) {
		input.select();
	} else {
		const len = input.value.length;
		input.setSelectionRange(len, len);
	}
}

function buildTableGridDom(ctrl: TableDomController): void {
	const { tableEl, table } = ctrl;
	tableEl.innerHTML = "";

	const thead = document.createElement("thead");
	const headerTr = document.createElement("tr");
	for (let c = 0; c < table.alignments.length; c++) {
		const th = document.createElement("th");
		th.dataset.lpRow = "-1";
		th.dataset.lpCol = String(c);
		th.style.textAlign = table.alignments[c];

		const display = document.createElement("div");
		display.className = "cm-lp-table-display";
		const cellText = table.headers[c] ?? "";
		display.innerHTML =
			cellText.length > 0 ? renderInlineTableCellHtml(cellText) : "&nbsp;";
		th.appendChild(display);
		headerTr.appendChild(th);
	}
	thead.appendChild(headerTr);
	tableEl.appendChild(thead);

	const tbody = document.createElement("tbody");
	for (let r = 0; r < table.rows.length; r++) {
		const tr = document.createElement("tr");
		const rowCells = table.rows[r];
		for (let c = 0; c < table.alignments.length; c++) {
			const td = document.createElement("td");
			td.dataset.lpRow = String(r);
			td.dataset.lpCol = String(c);
			td.style.textAlign = table.alignments[c];

			const display = document.createElement("div");
			display.className = "cm-lp-table-display";
			const cellText = rowCells[c] ?? "";
			display.innerHTML =
				cellText.length > 0 ? renderInlineTableCellHtml(cellText) : "&nbsp;";
			td.appendChild(display);
			tr.appendChild(td);
		}
		tbody.appendChild(tr);
	}
	tableEl.appendChild(tbody);
}

function createToolbarButton(
	label: string,
	title: string,
	testId: string,
	onClick: () => void,
): HTMLButtonElement {
	const btn = document.createElement("button");
	btn.type = "button";
	btn.className = "cm-lp-table-btn";
	btn.textContent = label;
	btn.title = title;
	btn.setAttribute("data-testid", testId);
	btn.addEventListener("mousedown", (event) => {
		event.preventDefault();
		event.stopPropagation();
	});
	btn.addEventListener("click", (event) => {
		event.preventDefault();
		event.stopPropagation();
		onClick();
	});
	return btn;
}

export class InteractiveTableWidget extends WidgetType {
	readonly table: ParsedGfmTable;
	private readonly getTableRange: (
		state: EditorState,
		domPos: number,
	) => TableBlockRange | null;

	constructor(
		table: ParsedGfmTable,
		getTableRange: (
			state: EditorState,
			domPos: number,
		) => TableBlockRange | null,
	) {
		super();
		this.table = table;
		this.getTableRange = getTableRange;
	}

	override eq(other: InteractiveTableWidget): boolean {
		return this.table.rawText === other.table.rawText;
	}

	override toDOM(view: EditorView): HTMLElement {
		const wrap = document.createElement("div");
		wrap.className = "cm-lp-table-wrap";
		wrap.setAttribute("data-lp-widget", "table");
		wrap.setAttribute("data-testid", "studio-live-table");

		const toolbar = document.createElement("div");
		toolbar.className = "cm-lp-table-toolbar";
		toolbar.setAttribute("role", "toolbar");
		toolbar.setAttribute("aria-label", "Table actions");

		const tableScroll = document.createElement("div");
		tableScroll.className = "cm-lp-table-scroll";

		const tableEl = document.createElement("table");
		tableEl.className = "cm-lp-table";
		tableScroll.appendChild(tableEl);

		const leftGroup = document.createElement("div");
		leftGroup.className = "cm-lp-table-tb-group";

		const rightGroup = document.createElement("div");
		rightGroup.className = "cm-lp-table-tb-group";

		let ctrl!: TableDomController;

		const addRow = createToolbarButton(
			"+ Row",
			"Insert row below current row",
			"studio-table-add-row",
			() => {
				const targetRow =
					ctrl.activeCell?.row ?? Math.max(0, ctrl.table.rows.length - 1);
				const insertAfter = targetRow < 0 ? -1 : targetRow;
				const nextTable = insertTableRow(ctrl.table, insertAfter);
				dispatchTableUpdate(ctrl, nextTable, {
					row: insertAfter + 1,
					col: ctrl.activeCell?.col ?? 0,
				});
			},
		);

		const delRow = createToolbarButton(
			"- Row",
			"Delete current body row",
			"studio-table-del-row",
			() => {
				const rowIdx = ctrl.activeCell?.row ?? ctrl.lastRow;
				if (rowIdx < 0 || ctrl.table.rows.length <= 1) {
					return;
				}
				const nextTable = deleteTableRow(ctrl.table, rowIdx);
				dispatchTableUpdate(ctrl, nextTable, {
					row: Math.min(rowIdx, nextTable.rows.length - 1),
					col: ctrl.activeCell?.col ?? ctrl.lastCol,
				});
			},
		);

		const addCol = createToolbarButton(
			"+ Col",
			"Insert column to the right",
			"studio-table-add-col",
			() => {
				const colIdx =
					ctrl.activeCell?.col ?? Math.max(0, ctrl.table.alignments.length - 1);
				const nextTable = insertTableColumn(ctrl.table, colIdx);
				dispatchTableUpdate(ctrl, nextTable, {
					row: -1,
					col: colIdx + 1,
				});
			},
		);

		const delCol = createToolbarButton(
			"- Col",
			"Delete active column",
			"studio-table-del-col",
			() => {
				const colIdx = ctrl.activeCell?.col ?? ctrl.lastCol;
				if (ctrl.table.alignments.length <= 1) {
					return;
				}
				const nextTable = deleteTableColumn(ctrl.table, colIdx);
				dispatchTableUpdate(ctrl, nextTable, {
					row: ctrl.activeCell?.row ?? -1,
					col: Math.min(colIdx, nextTable.alignments.length - 1),
				});
			},
		);

		const sep1 = document.createElement("span");
		sep1.className = "cm-lp-table-tb-sep";
		sep1.setAttribute("aria-hidden", "true");

		const alignLeft = createToolbarButton(
			"L",
			"Align active column left",
			"studio-table-align-left",
			() => {
				const colIdx = ctrl.activeCell?.col ?? ctrl.lastCol;
				const nextTable = setTableColumnAlign(ctrl.table, colIdx, "left");
				dispatchTableUpdate(ctrl, nextTable, ctrl.activeCell);
			},
		);

		const alignCenter = createToolbarButton(
			"C",
			"Align active column center",
			"studio-table-align-center",
			() => {
				const colIdx = ctrl.activeCell?.col ?? ctrl.lastCol;
				const nextTable = setTableColumnAlign(ctrl.table, colIdx, "center");
				dispatchTableUpdate(ctrl, nextTable, ctrl.activeCell);
			},
		);

		const alignRight = createToolbarButton(
			"R",
			"Align active column right",
			"studio-table-align-right",
			() => {
				const colIdx = ctrl.activeCell?.col ?? ctrl.lastCol;
				const nextTable = setTableColumnAlign(ctrl.table, colIdx, "right");
				dispatchTableUpdate(ctrl, nextTable, ctrl.activeCell);
			},
		);

		const rawSource = createToolbarButton(
			"</>",
			"Edit raw Markdown table source",
			"studio-table-source",
			() => {
				switchTableToRawSource(ctrl);
			},
		);
		rawSource.classList.add("cm-lp-table-btn-mono");

		leftGroup.append(
			addRow,
			delRow,
			addCol,
			delCol,
			sep1,
			alignLeft,
			alignCenter,
			alignRight,
		);
		rightGroup.append(rawSource);
		toolbar.append(leftGroup, rightGroup);

		wrap.append(toolbar, tableScroll);

		ctrl = {
			view,
			wrap,
			tableEl,
			buttons: {
				addRow,
				delRow,
				addCol,
				delCol,
				alignLeft,
				alignCenter,
				alignRight,
				rawSource,
			},
			table: this.table,
			renderedTable: this.table,
			getTableRange: this.getTableRange,
			activeCell: null,
			lastCol: 0,
			lastRow: 0,
			activeInput: null,
			isComposing: false,
			pendingFocus: null,
		};

		tableControllers.set(wrap, ctrl);
		buildTableGridDom(ctrl);
		updateToolbarState(ctrl);

		tableEl.addEventListener("mousedown", (event) => {
			const target = event.target as HTMLElement | null;
			if (!target) {
				return;
			}
			// Allow native cursor placement inside an already-open cell input.
			if (target.classList.contains("cm-lp-table-input")) {
				event.stopPropagation();
				return;
			}
			// Allow Mod+Click on rendered links inside cells.
			const linkEl = target.closest<HTMLAnchorElement>("a.cm-lp-link");
			if (linkEl && (event.metaKey || event.ctrlKey)) {
				event.stopPropagation();
				return;
			}
			const cellEl = target.closest<HTMLTableCellElement>("th, td");
			if (!cellEl) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			const row = Number.parseInt(cellEl.dataset.lpRow ?? "-1", 10);
			const col = Number.parseInt(cellEl.dataset.lpCol ?? "0", 10);
			activateCell(ctrl, row, col, false);
		});

		return wrap;
	}

	override updateDOM(dom: HTMLElement, view: EditorView): boolean {
		const ctrl = tableControllers.get(dom);
		if (!ctrl) {
			return false;
		}
		ctrl.view = view;
		ctrl.getTableRange = this.getTableRange;

		const prevRendered = ctrl.renderedTable;
		const nextTable = this.table;
		ctrl.table = nextTable;

		if (hasSameTableShape(prevRendered, nextTable)) {
			ctrl.renderedTable = nextTable;
			// Patch cells in place without tearing down DOM or disturbing active caret/IME.
			for (let c = 0; c < nextTable.alignments.length; c++) {
				const cellEl = findCellElement(ctrl.tableEl, -1, c);
				const text = nextTable.headers[c] ?? "";
				if (cellEl) {
					const displayEl = cellEl.querySelector<HTMLElement>(
						".cm-lp-table-display",
					);
					if (displayEl) {
						displayEl.innerHTML =
							text.length > 0 ? renderInlineTableCellHtml(text) : "&nbsp;";
					}
					if (
						ctrl.activeCell?.row === -1 &&
						ctrl.activeCell.col === c &&
						ctrl.activeInput &&
						!ctrl.isComposing &&
						ctrl.activeInput.value !== text
					) {
						ctrl.activeInput.value = text;
					}
				}
			}

			for (let r = 0; r < nextTable.rows.length; r++) {
				for (let c = 0; c < nextTable.alignments.length; c++) {
					const cellEl = findCellElement(ctrl.tableEl, r, c);
					const text = nextTable.rows[r]?.[c] ?? "";
					if (cellEl) {
						const displayEl = cellEl.querySelector<HTMLElement>(
							".cm-lp-table-display",
						);
						if (displayEl) {
							displayEl.innerHTML =
								text.length > 0 ? renderInlineTableCellHtml(text) : "&nbsp;";
						}
						if (
							ctrl.activeCell?.row === r &&
							ctrl.activeCell.col === c &&
							ctrl.activeInput &&
							!ctrl.isComposing &&
							ctrl.activeInput.value !== text
						) {
							ctrl.activeInput.value = text;
						}
					}
				}
			}

			if (ctrl.pendingFocus) {
				const target = ctrl.pendingFocus;
				ctrl.pendingFocus = null;
				activateCell(ctrl, target.row, target.col, false);
			}
			updateToolbarState(ctrl);
			return true;
		}

		// Shape changed (row/col/alignment mutation): rebuild grid inside existing wrapper
		// and restore cell focus cleanly.
		const targetFocus = ctrl.pendingFocus ?? ctrl.activeCell;
		ctrl.pendingFocus = null;
		ctrl.activeCell = null;
		ctrl.activeInput = null;
		ctrl.isComposing = false;

		buildTableGridDom(ctrl);
		ctrl.renderedTable = nextTable;
		if (targetFocus) {
			activateCell(ctrl, targetFocus.row, targetFocus.col, false);
		}
		updateToolbarState(ctrl);
		return true;
	}

	override ignoreEvent(): boolean {
		return true;
	}
}

export const liveTableBaseTheme = EditorView.baseTheme({
	".cm-lp-table-wrap": {
		margin: "4px 0",
		borderRadius: "var(--st-radius-md, 6px)",
		border: "1px solid var(--st-border)",
		backgroundColor: "var(--st-surface, var(--st-bg))",
		transition: "border-color 120ms ease, box-shadow 120ms ease",
	},
	".cm-lp-table-wrap:hover": {
		borderColor: "var(--st-border-strong)",
	},
	".cm-lp-table-wrap.is-focused, .cm-lp-table-wrap:focus-within": {
		borderColor: "var(--st-accent)",
		boxShadow: "0 0 0 1px var(--st-accent-soft)",
	},
	".cm-lp-table-toolbar": {
		display: "flex",
		alignItems: "center",
		justifyContent: "space-between",
		gap: "6px",
		flexWrap: "wrap",
		padding: "4px 6px",
		borderBottom: "1px solid var(--st-border)",
		backgroundColor: "var(--st-bg-subtle)",
		borderTopLeftRadius: "var(--st-radius-md, 6px)",
		borderTopRightRadius: "var(--st-radius-md, 6px)",
		opacity: "0.78",
		transition: "opacity 120ms ease",
		userSelect: "none",
	},
	".cm-lp-table-wrap:hover .cm-lp-table-toolbar, .cm-lp-table-wrap.is-focused .cm-lp-table-toolbar, .cm-lp-table-wrap:focus-within .cm-lp-table-toolbar":
		{
			opacity: "1",
		},
	".cm-lp-table-tb-group": {
		display: "inline-flex",
		alignItems: "center",
		gap: "2px",
	},
	".cm-lp-table-tb-sep": {
		width: "1px",
		height: "13px",
		margin: "0 4px",
		backgroundColor: "var(--st-border)",
	},
	".cm-lp-table-btn": {
		display: "inline-flex",
		alignItems: "center",
		justifyContent: "center",
		height: "22px",
		minWidth: "22px",
		padding: "0 6px",
		border: "none",
		borderRadius: "var(--st-radius-sm, 4px)",
		backgroundColor: "transparent",
		color: "var(--st-text-muted)",
		fontFamily: "var(--st-font-sans)",
		fontSize: "11px",
		fontWeight: "500",
		lineHeight: "1",
		cursor: "pointer",
		transition: "background-color 100ms ease, color 100ms ease",
	},
	".cm-lp-table-btn-mono": {
		fontFamily: "var(--st-font-mono)",
		fontSize: "10.5px",
	},
	".cm-lp-table-btn:hover:not(:disabled)": {
		backgroundColor: "var(--st-bg-hover)",
		color: "var(--st-text)",
	},
	".cm-lp-table-btn.is-active": {
		backgroundColor: "var(--st-accent-soft)",
		color: "var(--st-accent)",
		fontWeight: "600",
	},
	".cm-lp-table-btn:disabled": {
		opacity: "0.35",
		cursor: "not-allowed",
	},
	".cm-lp-table-scroll": {
		overflowX: "auto",
	},
	".cm-lp-table": {
		width: "100%",
		borderCollapse: "collapse",
		fontSize: "13.5px",
		lineHeight: "1.55",
		tableLayout: "auto",
	},
	".cm-lp-table th, .cm-lp-table td": {
		position: "relative",
		padding: "6px 10px",
		borderBottom: "1px solid var(--st-border)",
		borderRight: "1px solid var(--st-border)",
		verticalAlign: "middle",
		minWidth: "72px",
		cursor: "text",
		transition: "background-color 90ms ease",
	},
	".cm-lp-table th:last-child, .cm-lp-table td:last-child": {
		borderRight: "none",
	},
	".cm-lp-table tbody tr:last-child td": {
		borderBottom: "none",
	},
	".cm-lp-table th": {
		backgroundColor: "var(--st-bg-subtle)",
		fontWeight: "600",
		color: "var(--st-text)",
	},
	".cm-lp-table td:hover:not(.is-editing), .cm-lp-table th:hover:not(.is-editing)":
		{
			backgroundColor: "var(--st-bg-hover)",
		},
	".cm-lp-table th.is-editing, .cm-lp-table td.is-editing": {
		padding: "2px 4px",
		backgroundColor: "var(--st-surface, var(--st-bg))",
		boxShadow: "inset 0 0 0 1.5px var(--st-accent)",
	},
	".cm-lp-table th.is-editing .cm-lp-table-display, .cm-lp-table td.is-editing .cm-lp-table-display":
		{
			display: "none",
		},
	".cm-lp-table-display": {
		minHeight: "21px",
		wordBreak: "break-word",
	},
	".cm-lp-table-input": {
		display: "block",
		width: "100%",
		minWidth: "60px",
		padding: "4px 6px",
		border: "none",
		outline: "none",
		backgroundColor: "transparent",
		color: "var(--st-text)",
		fontFamily: "inherit",
		fontSize: "inherit",
		fontWeight: "inherit",
		lineHeight: "inherit",
	},
});
