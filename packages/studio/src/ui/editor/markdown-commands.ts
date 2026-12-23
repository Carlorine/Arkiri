import {
	EditorSelection,
	type EditorState,
	type Line,
	type Text,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

const HEADING_PREFIX_RE = /^(#{1,6})(?:\s+|$)/;
const CLEAR_HEADING_RE = /^(#{1,6})(?:\s+|$)/;
const LIST_LINE_RE = /^\s*(?:[-*+]\s+(?:\[[ xX]\](?:\s+|$))?|\d+\.\s+)/;
const TASK_LINE_RE = /^\s*[-*+]\s+\[[ xX]\]\s*/;
const TASK_PREFIX_RE = /^(\s*)([-*+]\s+\[[ xX]\](?:\s+|$))/;
const ORDERED_PREFIX_RE = /^(\s*)(\d+\.\s+)/;
const BULLET_PREFIX_RE = /^(\s*)([-*+]\s+)/;
const BLOCKQUOTE_PREFIX_RE = /^(\s*)> ?/;
const BLOCKQUOTE_ONLY_RE = /^\s*(?:>\s*)+$/;
const TASK_CHECKBOX_RE = /^(\s*(?:>\s*)*[-*+]\s+\[)([ xX])(\])(?=\s|$)/;
const FOOTNOTE_REF_RE = /\[\^(\d+)\]/g;
const URL_RE = /^https?:\/\/\S+$/;
const FENCE_OPEN_RE = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^\s*(?:>\s*)*(`{3,}|~{3,})\s*$/;
const MATH_FENCE_LINE_RE = /^\s*\$\$\s*$/;
const SINGLE_LINE_MATH_BLOCK_RE = /^\s*\$\$.+\$\$\s*$/;
const CALLOUT_HEADER_RE =
	/^(\s*)>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](.*)$/i;
const DIVIDER_LINE_RE =
	/^\s*(?:-\s*-\s*-(?:\s*-)*|\*\s*\*\s*\*(?:\s*\*)*|_\s*_\s*_(?:\s*_)*)\s*$/;
const TABLE_SEPARATOR_CELL_RE = /^\s*:?-{1,}:?\s*$/;
const DEFAULT_TABLE_HEADER_RE = /^Column\s+\d+$/;
const WORD_CHAR_RE = /^[\p{L}\p{N}_]$/u;
const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

export interface ReplaceRange {
	from: number;
	to: number;
}

export type CalloutType = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

export interface ActiveMarkdownFormats {
	bold: boolean;
	italic: boolean;
	strikethrough: boolean;
	inlineCode: boolean;
	inlineMath: boolean;
	link: boolean;
	heading: 0 | 1 | 2 | 3 | 4 | 5 | 6;
	blockquote: boolean;
	bulletList: boolean;
	orderedList: boolean;
	taskList: boolean;
	codeBlock: boolean;
	mathBlock: boolean;
	callout: CalloutType | null;
	table: boolean;
	divider: boolean;
}

export const EMPTY_ACTIVE_FORMATS: ActiveMarkdownFormats = {
	bold: false,
	italic: false,
	strikethrough: false,
	inlineCode: false,
	inlineMath: false,
	link: false,
	heading: 0,
	blockquote: false,
	bulletList: false,
	orderedList: false,
	taskList: false,
	codeBlock: false,
	mathBlock: false,
	callout: null,
	table: false,
	divider: false,
};

interface InlineSpanMatch {
	openFrom: number;
	openTo: number;
	contentFrom: number;
	contentTo: number;
	closeFrom: number;
	closeTo: number;
	removeOpenFrom: number;
	removeOpenTo: number;
	removeCloseFrom: number;
	removeCloseTo: number;
}

interface LinkMatch {
	from: number;
	to: number;
	label: string;
	url: string;
	labelFrom: number;
	labelTo: number;
	urlFrom: number;
	urlTo: number;
}

interface EnclosingBlockRange {
	startLine: number;
	endLine: number;
	openLine: Line;
	closeLine: Line;
}

interface EnclosingCalloutRange extends EnclosingBlockRange {
	type: CalloutType;
	indent: string;
	titleSuffix: string;
}

interface EnclosingTableRange extends EnclosingBlockRange {
	isUntouchedTemplate: boolean;
}

let cachedWordSegmenter: Intl.Segmenter | null | undefined;

function getWordSegmenter(): Intl.Segmenter | null {
	if (cachedWordSegmenter !== undefined) {
		return cachedWordSegmenter;
	}
	if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
		try {
			cachedWordSegmenter = new Intl.Segmenter(undefined, {
				granularity: "word",
			});
			return cachedWordSegmenter;
		} catch {
			cachedWordSegmenter = null;
			return null;
		}
	}
	cachedWordSegmenter = null;
	return null;
}

/**
 * Collect unique lines touched by the active selection ranges, in document order.
 */
function collectSelectedLines(view: EditorView): Line[] {
	const { state } = view;
	const seen = new Set<number>();
	const lines: Line[] = [];

	for (const range of state.selection.ranges) {
		const startLine = state.doc.lineAt(range.from);
		const endLine = state.doc.lineAt(range.to);
		for (let lineNum = startLine.number; lineNum <= endLine.number; lineNum++) {
			if (!seen.has(lineNum)) {
				seen.add(lineNum);
				lines.push(state.doc.line(lineNum));
			}
		}
	}

	lines.sort((a, b) => a.number - b.number);
	return lines;
}

/**
 * Dispatch line-level changes while mapping selection cursors past inserted prefixes.
 */
function dispatchLineChanges(
	view: EditorView,
	changes: Array<{ from: number; to: number; insert: string }>,
): void {
	if (changes.length === 0) {
		return;
	}
	const { state } = view;
	const changeSet = state.changes(changes);
	const nextSelection = EditorSelection.create(
		state.selection.ranges.map((range) =>
			EditorSelection.range(
				changeSet.mapPos(range.anchor, 1),
				changeSet.mapPos(range.head, 1),
			),
		),
		state.selection.mainIndex,
	);
	view.dispatch({
		changes: changeSet,
		selection: nextSelection,
	});
}

function isEscapedInString(text: string, index: number): boolean {
	let backslashes = 0;
	let i = index - 1;
	while (i >= 0 && text[i] === "\\") {
		backslashes++;
		i--;
	}
	return backslashes % 2 === 1;
}

/**
 * Find inline code spans on a single line so other inline scanners ignore markers inside code.
 */
function findInlineCodeRangesOnLine(
	lineText: string,
): Array<{ from: number; to: number }> {
	const ranges: Array<{ from: number; to: number }> = [];
	let i = 0;
	while (i < lineText.length) {
		if (lineText[i] === "\\" && i + 1 < lineText.length) {
			i += 2;
			continue;
		}
		if (lineText[i] !== "`") {
			i++;
			continue;
		}
		const openStart = i;
		while (i < lineText.length && lineText[i] === "`") {
			i++;
		}
		const tickLen = i - openStart;
		let j = i;
		let matched = false;
		while (j < lineText.length) {
			if (lineText[j] === "`") {
				const closeStart = j;
				while (j < lineText.length && lineText[j] === "`") {
					j++;
				}
				if (j - closeStart === tickLen) {
					ranges.push({ from: openStart, to: j });
					i = j;
					matched = true;
					break;
				}
				continue;
			}
			j++;
		}
		if (!matched) {
			// Unclosed backtick run; continue scanning after opening run.
		}
	}
	return ranges;
}

function isOffsetInsideRanges(
	offset: number,
	ranges: ReadonlyArray<{ from: number; to: number }>,
): boolean {
	for (const r of ranges) {
		if (offset >= r.from && offset < r.to) {
			return true;
		}
	}
	return false;
}

/**
 * Prevent toggling single `*` (italic) or `$` (inline math) from mistakenly
 * unwrapping `**bold**` or `$$math$$`, while still allowing triple markers
 * (e.g. `***bold italic***`) to unwrap cleanly.
 */
function isDoubleMarkerConflict(
	doc: Text,
	from: number,
	to: number,
	marker: string,
): boolean {
	if (marker !== "*" && marker !== "$") {
		return false;
	}
	const doubled = marker + marker;
	const tripled = doubled + marker;
	const prev2 = from >= 2 ? doc.sliceString(from - 2, from) : "";
	const next2 = to + 2 <= doc.length ? doc.sliceString(to, to + 2) : "";
	const prev3 = from >= 3 ? doc.sliceString(from - 3, from) : "";
	const next3 = to + 3 <= doc.length ? doc.sliceString(to, to + 3) : "";
	return (
		prev2 === doubled &&
		next2 === doubled &&
		!(prev3 === tripled && next3 === tripled)
	);
}

/**
 * Find an enclosing balanced inline span for `marker` on `line` covering `[relFrom, relTo]`.
 */
function findEnclosingInlineSpan(
	doc: Text,
	line: Line,
	relFrom: number,
	relTo: number,
	marker: string,
): InlineSpanMatch | null {
	const lineText = line.text;
	const markerLen = marker.length;
	const absFrom = line.from + relFrom;
	const absTo = line.from + relTo;

	// Fast path: cursor sits directly inside an empty delimiter pair (e.g. `**|**`, `*|*`, `` `|` ``).
	if (relFrom === relTo) {
		const before =
			absFrom >= markerLen ? doc.sliceString(absFrom - markerLen, absFrom) : "";
		const after =
			absTo + markerLen <= doc.length
				? doc.sliceString(absTo, absTo + markerLen)
				: "";
		if (
			before === marker &&
			after === marker &&
			!isEscapedInString(lineText, relFrom - markerLen) &&
			!isDoubleMarkerConflict(doc, absFrom, absTo, marker)
		) {
			return {
				openFrom: relFrom - markerLen,
				openTo: relFrom,
				contentFrom: relFrom,
				contentTo: relTo,
				closeFrom: relTo,
				closeTo: relTo + markerLen,
				removeOpenFrom: relFrom - markerLen,
				removeOpenTo: relFrom,
				removeCloseFrom: relTo,
				removeCloseTo: relTo + markerLen,
			};
		}
	}

	const codeRanges = marker === "`" ? [] : findInlineCodeRangesOnLine(lineText);
	const markerChar = marker[0];
	const spans: InlineSpanMatch[] = [];

	if (marker === "`") {
		let i = 0;
		while (i < lineText.length) {
			if (lineText[i] === "\\" && i + 1 < lineText.length) {
				i += 2;
				continue;
			}
			if (lineText[i] !== "`") {
				i++;
				continue;
			}
			const openStart = i;
			while (i < lineText.length && lineText[i] === "`") {
				i++;
			}
			const tickLen = i - openStart;
			if (tickLen !== 1) {
				continue;
			}
			let j = i;
			while (j < lineText.length) {
				if (lineText[j] === "`") {
					const closeStart = j;
					while (j < lineText.length && lineText[j] === "`") {
						j++;
					}
					if (j - closeStart === 1) {
						spans.push({
							openFrom: openStart,
							openTo: openStart + 1,
							contentFrom: openStart + 1,
							contentTo: closeStart,
							closeFrom: closeStart,
							closeTo: j,
							removeOpenFrom: openStart,
							removeOpenTo: openStart + 1,
							removeCloseFrom: closeStart,
							removeCloseTo: j,
						});
						i = j;
						break;
					}
					continue;
				}
				j++;
			}
		}
	} else {
		interface MarkerRun {
			from: number;
			to: number;
			len: number;
		}
		const runs: MarkerRun[] = [];
		let i = 0;
		while (i < lineText.length) {
			if (lineText[i] === "\\" && i + 1 < lineText.length) {
				i += 2;
				continue;
			}
			if (lineText[i] === markerChar && !isOffsetInsideRanges(i, codeRanges)) {
				const start = i;
				while (i < lineText.length && lineText[i] === markerChar) {
					i++;
				}
				const len = i - start;
				const eligible =
					marker === "**"
						? len === 2 || len === 3
						: marker === "*"
							? len === 1 || len === 3
							: marker === "~~"
								? len === 2
								: marker === "$"
									? len === 1
									: len === markerLen;
				if (eligible) {
					runs.push({ from: start, to: i, len });
				}
				continue;
			}
			i++;
		}

		let pendingOpen: MarkerRun | null = null;
		for (const run of runs) {
			if (!pendingOpen) {
				pendingOpen = run;
			} else {
				const openRun = pendingOpen;
				const closeRun = run;
				// For triple `***`, bold removes the outer 2 `*` and italic removes the inner 1 `*`.
				const removeOpenFrom =
					marker === "*" && openRun.len === 3 ? openRun.to - 1 : openRun.from;
				const removeOpenTo = removeOpenFrom + markerLen;
				const removeCloseFrom =
					marker === "*" && closeRun.len === 3
						? closeRun.from
						: closeRun.to - markerLen;
				const removeCloseTo = removeCloseFrom + markerLen;
				spans.push({
					openFrom: openRun.from,
					openTo: openRun.to,
					contentFrom: openRun.to,
					contentTo: closeRun.from,
					closeFrom: closeRun.from,
					closeTo: closeRun.to,
					removeOpenFrom,
					removeOpenTo,
					removeCloseFrom,
					removeCloseTo,
				});
				pendingOpen = null;
			}
		}
	}

	for (const span of spans) {
		const insideContent =
			relFrom >= span.contentFrom && relTo <= span.contentTo;
		const exactWithDelimiters =
			relFrom === span.openFrom && relTo === span.closeTo;
		if (insideContent || exactWithDelimiters) {
			return span;
		}
	}
	return null;
}

/**
 * Find word boundaries around `relPos` on a single line (supporting ASCII/Latin and CJK words).
 * Returns `null` when caret sits on an empty line or surrounded by whitespace/punctuation.
 */
function findWordBoundsAt(
	lineText: string,
	relPos: number,
): { from: number; to: number } | null {
	const leftChar = relPos > 0 ? lineText[relPos - 1] : "";
	const rightChar = relPos < lineText.length ? lineText[relPos] : "";
	const leftIsWord = leftChar.length > 0 && WORD_CHAR_RE.test(leftChar);
	const rightIsWord = rightChar.length > 0 && WORD_CHAR_RE.test(rightChar);

	if (!leftIsWord && !rightIsWord) {
		return null;
	}

	const probeChar = leftIsWord ? leftChar : rightChar;
	if (CJK_CHAR_RE.test(probeChar)) {
		const segmenter = getWordSegmenter();
		if (segmenter) {
			const probeIndex = leftIsWord ? relPos - 1 : relPos;
			for (const seg of segmenter.segment(lineText)) {
				const segStart = seg.index;
				const segEnd = seg.index + seg.segment.length;
				if (probeIndex >= segStart && probeIndex < segEnd) {
					if (seg.isWordLike) {
						return { from: segStart, to: segEnd };
					}
					break;
				}
			}
		}
	}

	let from = relPos;
	while (
		from > 0 &&
		WORD_CHAR_RE.test(lineText[from - 1]) &&
		!CJK_CHAR_RE.test(lineText[from - 1])
	) {
		from--;
	}
	let to = relPos;
	while (
		to < lineText.length &&
		WORD_CHAR_RE.test(lineText[to]) &&
		!CJK_CHAR_RE.test(lineText[to])
	) {
		to++;
	}

	if (from < to) {
		return { from, to };
	}

	// Fallback for single CJK char when Intl.Segmenter is unavailable.
	if (leftIsWord) {
		return { from: relPos - 1, to: relPos };
	}
	if (rightIsWord) {
		return { from: relPos, to: relPos + 1 };
	}
	return null;
}

/**
 * Find an enclosing Markdown link `[label](url)` (excluding images `![alt](src)`) on `line`.
 */
function findEnclosingLink(
	line: Line,
	relFrom: number,
	relTo: number,
): LinkMatch | null {
	const lineText = line.text;
	const codeRanges = findInlineCodeRangesOnLine(lineText);
	const linkRe = /\[([^\]\n]*)\]\(([^)\n]*)\)/g;

	for (const match of lineText.matchAll(linkRe)) {
		const matchStart = match.index;
		if (matchStart === undefined) {
			continue;
		}
		if (matchStart > 0 && lineText[matchStart - 1] === "!") {
			continue;
		}
		if (isEscapedInString(lineText, matchStart)) {
			continue;
		}
		if (isOffsetInsideRanges(matchStart, codeRanges)) {
			continue;
		}
		const matchEnd = matchStart + match[0].length;
		const label = match[1];
		const url = match[2];
		const insideLink =
			(relFrom > matchStart && relTo < matchEnd) ||
			(relFrom === matchStart && relTo === matchEnd) ||
			(relFrom === relTo && relFrom > matchStart && relFrom < matchEnd);
		if (insideLink) {
			return {
				from: line.from + matchStart,
				to: line.from + matchEnd,
				label,
				url,
				labelFrom: line.from + matchStart + 1,
				labelTo: line.from + matchStart + 1 + label.length,
				urlFrom: line.from + matchStart + 1 + label.length + 2,
				urlTo: line.from + matchEnd - 1,
			};
		}
	}
	return null;
}

/**
 * Find the fenced code block enclosing `pos`, if any.
 */
function findEnclosingCodeBlock(
	doc: Text,
	pos: number,
): EnclosingBlockRange | null {
	const targetLineNum = doc.lineAt(
		Math.max(0, Math.min(pos, doc.length)),
	).number;
	let openLineNum: number | null = null;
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
			openLineNum = lineNum;
			fenceChar = ch;
			fenceLen = fence.length;
		} else {
			const closeMatch = text.match(FENCE_CLOSE_RE);
			if (
				closeMatch &&
				closeMatch[1][0] === fenceChar &&
				closeMatch[1].length >= fenceLen
			) {
				if (
					openLineNum !== null &&
					targetLineNum >= openLineNum &&
					targetLineNum <= lineNum
				) {
					return {
						startLine: openLineNum,
						endLine: lineNum,
						openLine: doc.line(openLineNum),
						closeLine: doc.line(lineNum),
					};
				}
				openLineNum = null;
				fenceChar = null;
				fenceLen = 0;
			}
		}
	}

	// Unclosed fence extending to EOF (ignore a lone `~~~~` empty strikethrough pair).
	if (openLineNum !== null && targetLineNum >= openLineNum) {
		const openText = doc.line(openLineNum).text.trim();
		if (openText !== "~~~~") {
			return {
				startLine: openLineNum,
				endLine: doc.lines,
				openLine: doc.line(openLineNum),
				closeLine: doc.line(doc.lines),
			};
		}
	}

	return null;
}

/**
 * Find the display math block (`$$ ... $$`) enclosing `pos` (ignoring fenced code blocks).
 */
function findEnclosingMathBlock(
	doc: Text,
	pos: number,
): EnclosingBlockRange | null {
	const targetLineNum = doc.lineAt(
		Math.max(0, Math.min(pos, doc.length)),
	).number;
	let fenceChar: "`" | "~" | null = null;
	let fenceLen = 0;
	let mathOpenLine: number | null = null;

	for (let lineNum = 1; lineNum <= doc.lines; lineNum++) {
		const text = doc.line(lineNum).text;

		// Skip fenced code blocks
		if (fenceChar === null) {
			const openMatch = text.match(FENCE_OPEN_RE);
			if (openMatch) {
				const fence = openMatch[1];
				const info = openMatch[2] ?? "";
				const ch = fence[0] as "`" | "~";
				if (!(ch === "`" && info.includes("`"))) {
					fenceChar = ch;
					fenceLen = fence.length;
					continue;
				}
			}
		} else {
			const closeMatch = text.match(FENCE_CLOSE_RE);
			if (
				closeMatch &&
				closeMatch[1][0] === fenceChar &&
				closeMatch[1].length >= fenceLen
			) {
				fenceChar = null;
				fenceLen = 0;
			}
			continue;
		}

		if (mathOpenLine === null) {
			if (SINGLE_LINE_MATH_BLOCK_RE.test(text)) {
				if (targetLineNum === lineNum) {
					const line = doc.line(lineNum);
					return {
						startLine: lineNum,
						endLine: lineNum,
						openLine: line,
						closeLine: line,
					};
				}
				continue;
			}
			if (MATH_FENCE_LINE_RE.test(text)) {
				mathOpenLine = lineNum;
			}
		} else if (MATH_FENCE_LINE_RE.test(text)) {
			if (targetLineNum >= mathOpenLine && targetLineNum <= lineNum) {
				return {
					startLine: mathOpenLine,
					endLine: lineNum,
					openLine: doc.line(mathOpenLine),
					closeLine: doc.line(lineNum),
				};
			}
			mathOpenLine = null;
		}
	}

	return null;
}

/**
 * Find the GitHub-style alert callout block (`> [!TYPE]\n> ...`) enclosing `pos`.
 */
function findEnclosingCallout(
	doc: Text,
	pos: number,
): EnclosingCalloutRange | null {
	const targetLineNum = doc.lineAt(
		Math.max(0, Math.min(pos, doc.length)),
	).number;
	const targetText = doc.line(targetLineNum).text;
	if (!BLOCKQUOTE_PREFIX_RE.test(targetText)) {
		return null;
	}

	let startLine = targetLineNum;
	while (startLine > 1) {
		const currentText = doc.line(startLine).text;
		if (CALLOUT_HEADER_RE.test(currentText)) {
			break;
		}
		const prevText = doc.line(startLine - 1).text;
		if (!BLOCKQUOTE_PREFIX_RE.test(prevText)) {
			break;
		}
		startLine--;
	}

	const headerLine = doc.line(startLine);
	const headerMatch = headerLine.text.match(CALLOUT_HEADER_RE);
	if (!headerMatch) {
		return null;
	}

	let endLine = startLine;
	while (endLine < doc.lines) {
		const nextText = doc.line(endLine + 1).text;
		if (
			!BLOCKQUOTE_PREFIX_RE.test(nextText) ||
			CALLOUT_HEADER_RE.test(nextText)
		) {
			break;
		}
		endLine++;
	}

	if (targetLineNum < startLine || targetLineNum > endLine) {
		return null;
	}

	return {
		startLine,
		endLine,
		openLine: headerLine,
		closeLine: doc.line(endLine),
		type: headerMatch[2].toUpperCase() as CalloutType,
		indent: headerMatch[1],
		titleSuffix: headerMatch[3] ?? "",
	};
}

function splitTableCells(lineText: string): string[] | null {
	const pipes: number[] = [];
	for (let i = 0; i < lineText.length; i++) {
		if (lineText[i] === "\\") {
			i++;
			continue;
		}
		if (lineText[i] === "|") {
			pipes.push(i);
		}
	}
	if (pipes.length < 2) {
		return null;
	}
	const leading = lineText.slice(0, pipes[0]);
	const trailing = lineText.slice(pipes[pipes.length - 1] + 1);
	if (leading.trim().length > 0 || trailing.trim().length > 0) {
		return null;
	}
	const cells: string[] = [];
	for (let k = 0; k < pipes.length - 1; k++) {
		cells.push(lineText.slice(pipes[k] + 1, pipes[k + 1]).trim());
	}
	return cells;
}

function isTableSeparatorCells(cells: readonly string[]): boolean {
	return (
		cells.length > 0 &&
		cells.every((cell) => TABLE_SEPARATOR_CELL_RE.test(cell))
	);
}

/**
 * Find the GFM pipe table enclosing `pos`, if any.
 */
function findEnclosingTable(
	doc: Text,
	pos: number,
): EnclosingTableRange | null {
	const targetLineNum = doc.lineAt(
		Math.max(0, Math.min(pos, doc.length)),
	).number;
	if (!splitTableCells(doc.line(targetLineNum).text)) {
		return null;
	}

	let startLine = targetLineNum;
	while (startLine > 1 && splitTableCells(doc.line(startLine - 1).text)) {
		startLine--;
	}
	let endLine = targetLineNum;
	while (endLine < doc.lines && splitTableCells(doc.line(endLine + 1).text)) {
		endLine++;
	}

	if (endLine - startLine < 1) {
		return null;
	}
	const headerCells = splitTableCells(doc.line(startLine).text);
	const sepCells = splitTableCells(doc.line(startLine + 1).text);
	if (!headerCells || !sepCells || !isTableSeparatorCells(sepCells)) {
		return null;
	}

	const headersUntouched = headerCells.every(
		(cell) => cell === "" || DEFAULT_TABLE_HEADER_RE.test(cell),
	);
	let bodyEmpty = true;
	for (let ln = startLine + 2; ln <= endLine; ln++) {
		const rowCells = splitTableCells(doc.line(ln).text);
		if (rowCells?.some((cell) => cell.length > 0)) {
			bodyEmpty = false;
			break;
		}
	}

	return {
		startLine,
		endLine,
		openLine: doc.line(startLine),
		closeLine: doc.line(endLine),
		isUntouchedTemplate: headersUntouched && bodyEmpty,
	};
}

/**
 * Compute active Markdown formats at the primary cursor/selection for toolbar highlighting.
 */
export function getActiveFormats(state: EditorState): ActiveMarkdownFormats {
	const { doc, selection } = state;
	const range = selection.main;
	const headLine = doc.lineAt(range.head);
	const fromLine = doc.lineAt(range.from);
	const toLine = doc.lineAt(range.to);

	const codeBlock = findEnclosingCodeBlock(doc, range.head) !== null;
	const mathBlock =
		!codeBlock && findEnclosingMathBlock(doc, range.head) !== null;

	if (codeBlock || mathBlock) {
		return {
			...EMPTY_ACTIVE_FORMATS,
			codeBlock,
			mathBlock,
		};
	}

	const calloutMatch = findEnclosingCallout(doc, range.head);
	const callout = calloutMatch ? calloutMatch.type : null;
	const table = findEnclosingTable(doc, range.head) !== null;
	const divider = DIVIDER_LINE_RE.test(headLine.text);

	const headingMatch = headLine.text.match(HEADING_PREFIX_RE);
	const heading = (
		headingMatch ? Math.min(6, headingMatch[1].length) : 0
	) as ActiveMarkdownFormats["heading"];

	const blockquote = !callout && BLOCKQUOTE_PREFIX_RE.test(headLine.text);
	const taskList = TASK_PREFIX_RE.test(headLine.text);
	const orderedList = !taskList && ORDERED_PREFIX_RE.test(headLine.text);
	const bulletList = !taskList && BULLET_PREFIX_RE.test(headLine.text);

	let bold = false;
	let italic = false;
	let strikethrough = false;
	let inlineCode = false;
	let inlineMath = false;
	let link = false;

	if (fromLine.number === toLine.number) {
		const relFrom = range.from - fromLine.from;
		const relTo = range.to - fromLine.from;
		bold =
			findEnclosingInlineSpan(doc, fromLine, relFrom, relTo, "**") !== null;
		italic =
			findEnclosingInlineSpan(doc, fromLine, relFrom, relTo, "*") !== null;
		strikethrough =
			findEnclosingInlineSpan(doc, fromLine, relFrom, relTo, "~~") !== null;
		inlineCode =
			findEnclosingInlineSpan(doc, fromLine, relFrom, relTo, "`") !== null;
		inlineMath =
			findEnclosingInlineSpan(doc, fromLine, relFrom, relTo, "$") !== null;
		link = findEnclosingLink(fromLine, relFrom, relTo) !== null;
	}

	return {
		bold,
		italic,
		strikethrough,
		inlineCode,
		inlineMath,
		link,
		heading,
		blockquote,
		bulletList,
		orderedList,
		taskList,
		codeBlock: false,
		mathBlock: false,
		callout,
		table,
		divider,
	};
}

/**
 * Remap an offset inside `template` after every line after the first is prefixed
 * with `linePrefix` (e.g. when inserting a block template inside `> `).
 */
function remapOffsetWithLinePrefix(
	template: string,
	linePrefix: string,
	offset: number,
): number {
	if (!linePrefix) {
		return offset;
	}
	const clamped = Math.max(0, Math.min(offset, template.length));
	let newlinesBefore = 0;
	for (let i = 0; i < clamped; i++) {
		if (template.charCodeAt(i) === 10) {
			newlinesBefore += 1;
		}
	}
	return clamped + newlinesBefore * linePrefix.length;
}

interface PreparedBlockInsert {
	readonly target: ReplaceRange;
	readonly insert: string;
	readonly prefixLen: number;
	readonly linePrefix: string;
	readonly rawTemplate: string;
}

function prepareBlockTemplateInsert(
	view: EditorView,
	template: string,
	replaceRange?: ReplaceRange,
): PreparedBlockInsert {
	const { state } = view;
	const doc = state.doc;
	const target = replaceRange ?? state.selection.main;
	const startLine = doc.lineAt(target.from);
	const endLine = doc.lineAt(target.to);

	const beforeOnLine = doc.sliceString(startLine.from, target.from);
	const afterOnLine = doc.sliceString(target.to, endLine.to);

	const isAfterBlockquotePrefix = BLOCKQUOTE_ONLY_RE.test(beforeOnLine);
	const isListTemplate =
		TASK_LINE_RE.test(template) || LIST_LINE_RE.test(template);
	const isSingleLineQuote = /^\s*>/.test(template) && !template.includes("\n");

	let prefix = "";
	let linePrefix = "";
	let body = template;

	if (isAfterBlockquotePrefix) {
		linePrefix = beforeOnLine;
		body = template.replaceAll("\n", `\n${linePrefix}`);
	} else if (beforeOnLine.trim().length > 0) {
		prefix = isListTemplate ? "\n" : "\n\n";
	} else if (startLine.number > 1) {
		const prevLine = doc.line(startLine.number - 1);
		if (prevLine.text.trim().length > 0) {
			const compactList = isListTemplate && LIST_LINE_RE.test(prevLine.text);
			const compactQuote = isSingleLineQuote && /^\s*>/.test(prevLine.text);
			if (!compactList && !compactQuote) {
				prefix = "\n";
			}
		}
	}

	let suffix = "";
	if (afterOnLine.trim().length > 0) {
		suffix = "\n\n";
	} else if (endLine.number < doc.lines) {
		const nextLine = doc.line(endLine.number + 1);
		if (nextLine.text.trim().length > 0) {
			const compactList = isListTemplate && LIST_LINE_RE.test(nextLine.text);
			const compactQuote = isSingleLineQuote && /^\s*>/.test(nextLine.text);
			if (!compactList && !compactQuote && !isAfterBlockquotePrefix) {
				suffix = "\n";
			}
		}
	}

	return {
		target,
		insert: `${prefix}${body}${suffix}`,
		prefixLen: prefix.length,
		linePrefix,
		rawTemplate: template,
	};
}

/**
 * Helper to append a block cleanly after `anchorLine` without splitting or deleting text.
 */
function insertBlockBelowLine(
	view: EditorView,
	anchorLine: Line,
	blockText: string,
	cursorOffsetInBlock: number,
): boolean {
	const { doc } = view.state;
	const prefix = anchorLine.text.trim().length > 0 ? "\n\n" : "\n";
	const nextLineHasText =
		anchorLine.number < doc.lines &&
		doc.line(anchorLine.number + 1).text.trim().length > 0;
	const suffix = nextLineHasText ? "\n" : "";
	const insert = `${prefix}${blockText}${suffix}`;
	const cursorPos = anchorLine.to + prefix.length + cursorOffsetInBlock;

	view.dispatch({
		changes: { from: anchorLine.to, to: anchorLine.to, insert },
		selection: EditorSelection.cursor(cursorPos),
		scrollIntoView: true,
	});
	return true;
}

/**
 * Toggle symmetric inline Markdown markers (e.g. `**`, `*`, `~~`, `` ` ``, `$`)
 * with Obsidian/Typora placeholder-free semantics:
 * - Empty selection on empty line/whitespace -> inserts empty pair `**|**` (2nd click deletes it).
 * - Empty selection inside/touching a plain word -> wraps that word preserving relative caret.
 * - Caret/selection inside an existing formatted span -> unwraps the enclosing delimiters.
 * - Non-empty selection -> trims surrounding spaces outside delimiters and wraps/unwraps cleanly.
 */
export function toggleWrap(
	view: EditorView,
	marker: string,
	_placeholder = "",
): boolean {
	const { state } = view;
	const markerLen = marker.length;

	const transaction = state.changeByRange((range) => {
		const doc = state.doc;
		const startLine = doc.lineAt(range.from);
		const endLine = doc.lineAt(range.to);

		if (startLine.number === endLine.number) {
			const relFrom = range.from - startLine.from;
			const relTo = range.to - startLine.from;
			const enclosing = findEnclosingInlineSpan(
				doc,
				startLine,
				relFrom,
				relTo,
				marker,
			);

			if (enclosing) {
				const openFromAbs = startLine.from + enclosing.removeOpenFrom;
				const openToAbs = startLine.from + enclosing.removeOpenTo;
				const closeFromAbs = startLine.from + enclosing.removeCloseFrom;
				const closeToAbs = startLine.from + enclosing.removeCloseTo;

				// Empty pair (e.g. `**|**` -> `""`)
				if (openToAbs === closeFromAbs) {
					return {
						changes: { from: openFromAbs, to: closeToAbs, insert: "" },
						range: EditorSelection.cursor(openFromAbs),
					};
				}

				const changes = [
					{ from: openFromAbs, to: openToAbs, insert: "" },
					{ from: closeFromAbs, to: closeToAbs, insert: "" },
				];
				const removedOpenLen = openToAbs - openFromAbs;
				if (range.empty) {
					const nextCursor = Math.max(openFromAbs, range.from - removedOpenLen);
					return {
						changes,
						range: EditorSelection.cursor(nextCursor),
					};
				}
				const exactWithDelimiters =
					relFrom === enclosing.openFrom && relTo === enclosing.closeTo;
				if (exactWithDelimiters) {
					const nextFrom = startLine.from + enclosing.openFrom;
					const nextTo =
						startLine.from +
						enclosing.closeTo -
						removedOpenLen -
						(closeToAbs - closeFromAbs);
					return {
						changes,
						range: EditorSelection.range(nextFrom, nextTo),
					};
				}
				const nextFrom = Math.max(openFromAbs, range.from - removedOpenLen);
				const nextTo = Math.max(nextFrom, range.to - removedOpenLen);
				return {
					changes,
					range: EditorSelection.range(nextFrom, nextTo),
				};
			}

			// Empty selection: wrap word under caret, or insert empty pair on blank/whitespace.
			if (range.empty) {
				const word = findWordBoundsAt(startLine.text, relFrom);
				if (word) {
					const wordFromAbs = startLine.from + word.from;
					const wordToAbs = startLine.from + word.to;
					const wordText = doc.sliceString(wordFromAbs, wordToAbs);
					const relInWord = relFrom - word.from;
					return {
						changes: {
							from: wordFromAbs,
							to: wordToAbs,
							insert: `${marker}${wordText}${marker}`,
						},
						range: EditorSelection.cursor(wordFromAbs + markerLen + relInWord),
					};
				}

				return {
					changes: {
						from: range.from,
						to: range.to,
						insert: `${marker}${marker}`,
					},
					range: EditorSelection.cursor(range.from + markerLen),
				};
			}
		}

		// Non-empty selection: trim leading/trailing whitespace outside markers (valid CommonMark).
		const selected = doc.sliceString(range.from, range.to);
		const leadingWsLen = selected.length - selected.trimStart().length;
		const trailingWsLen = selected.length - selected.trimEnd().length;
		const innerFrom = range.from + leadingWsLen;
		const innerTo = range.to - trailingWsLen;

		if (innerFrom >= innerTo) {
			// Selection is whitespace only: insert empty pair at start without wrapping spaces.
			return {
				changes: {
					from: range.from,
					to: range.from,
					insert: `${marker}${marker}`,
				},
				range: EditorSelection.cursor(range.from + markerLen),
			};
		}

		const innerText = doc.sliceString(innerFrom, innerTo);

		// Fallback unwrap for multi-line / exact outer markers.
		const hasBefore =
			innerFrom >= markerLen &&
			doc.sliceString(innerFrom - markerLen, innerFrom) === marker;
		const hasAfter =
			innerTo + markerLen <= doc.length &&
			doc.sliceString(innerTo, innerTo + markerLen) === marker;
		if (
			hasBefore &&
			hasAfter &&
			!isDoubleMarkerConflict(doc, innerFrom, innerTo, marker)
		) {
			return {
				changes: [
					{ from: innerFrom - markerLen, to: innerFrom, insert: "" },
					{ from: innerTo, to: innerTo + markerLen, insert: "" },
				],
				range: EditorSelection.range(
					innerFrom - markerLen,
					innerTo - markerLen,
				),
			};
		}

		if (
			innerText.length >= markerLen * 2 &&
			innerText.startsWith(marker) &&
			innerText.endsWith(marker) &&
			!(
				(marker === "*" || marker === "$") &&
				innerText.startsWith(marker + marker) &&
				innerText.endsWith(marker + marker) &&
				!(
					innerText.startsWith(marker + marker + marker) &&
					innerText.endsWith(marker + marker + marker)
				)
			)
		) {
			const unwrapped = innerText.slice(
				markerLen,
				innerText.length - markerLen,
			);
			return {
				changes: { from: innerFrom, to: innerTo, insert: unwrapped },
				range: EditorSelection.range(innerFrom, innerFrom + unwrapped.length),
			};
		}

		return {
			changes: {
				from: innerFrom,
				to: innerTo,
				insert: `${marker}${innerText}${marker}`,
			},
			range: EditorSelection.range(
				innerFrom + markerLen,
				innerFrom + markerLen + innerText.length,
			),
		};
	});

	view.dispatch(transaction);
	return true;
}

/**
 * Toggle GFM strikethrough (`~~...~~`) on the active selection or word.
 */
export function toggleStrikethrough(view: EditorView): boolean {
	return toggleWrap(view, "~~");
}

/**
 * Toggle KaTeX inline math (`$...$`) on the active selection/word, or insert `$|$`
 * at `replaceRange` when triggered from the slash menu.
 */
export function toggleInlineMath(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	if (replaceRange) {
		view.dispatch({
			changes: { from: replaceRange.from, to: replaceRange.to, insert: "$$" },
			selection: EditorSelection.cursor(replaceRange.from + 1),
			scrollIntoView: true,
		});
		return true;
	}
	return toggleWrap(view, "$");
}

/**
 * Toggle or insert a standard Markdown link `[label](url)`:
 * - Caret/selection inside an existing `[label](url)` -> unwraps cleanly (never nests).
 * - Selected URL -> `[|](url)` with caret in label.
 * - Selected text -> `[text](https://)` with `https://` selected (2nd click unwraps to `text`).
 * - Empty selection on a word -> `[word](https://)` (2nd click unwraps to `word`).
 * - Empty selection on empty line/whitespace -> `[|](https://)` (2nd click deletes to `""`).
 */
export function insertLink(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	const defaultUrl = "https://";

	if (replaceRange) {
		const insert = `[](${defaultUrl})`;
		view.dispatch({
			changes: { from: replaceRange.from, to: replaceRange.to, insert },
			selection: EditorSelection.cursor(replaceRange.from + 1),
			scrollIntoView: true,
		});
		return true;
	}

	const { state } = view;
	const transaction = state.changeByRange((range) => {
		const doc = state.doc;
		const startLine = doc.lineAt(range.from);
		const endLine = doc.lineAt(range.to);

		// Toggle off / unwrap when inside an existing Markdown link on the same line.
		if (startLine.number === endLine.number) {
			const relFrom = range.from - startLine.from;
			const relTo = range.to - startLine.from;
			const existing = findEnclosingLink(startLine, relFrom, relTo);
			if (existing) {
				if (existing.label.length === 0) {
					const hasRealUrl =
						existing.url.length > 0 && existing.url !== defaultUrl;
					const replacement = hasRealUrl ? existing.url : "";
					return {
						changes: {
							from: existing.from,
							to: existing.to,
							insert: replacement,
						},
						range: hasRealUrl
							? EditorSelection.range(
									existing.from,
									existing.from + replacement.length,
								)
							: EditorSelection.cursor(existing.from),
					};
				}
				return {
					changes: {
						from: existing.from,
						to: existing.to,
						insert: existing.label,
					},
					range: EditorSelection.range(
						existing.from,
						existing.from + existing.label.length,
					),
				};
			}
		}

		if (range.empty) {
			const relPos = range.from - startLine.from;
			const word = findWordBoundsAt(startLine.text, relPos);
			if (word) {
				const wordFromAbs = startLine.from + word.from;
				const wordToAbs = startLine.from + word.to;
				const wordText = doc.sliceString(wordFromAbs, wordToAbs);
				const insert = `[${wordText}](${defaultUrl})`;
				const urlStart = wordFromAbs + 1 + wordText.length + 2;
				return {
					changes: { from: wordFromAbs, to: wordToAbs, insert },
					range: EditorSelection.range(urlStart, urlStart + defaultUrl.length),
				};
			}
			const insert = `[](${defaultUrl})`;
			return {
				changes: { from: range.from, to: range.to, insert },
				range: EditorSelection.cursor(range.from + 1),
			};
		}

		const selected = doc.sliceString(range.from, range.to);
		const leadingWsLen = selected.length - selected.trimStart().length;
		const trailingWsLen = selected.length - selected.trimEnd().length;
		const innerFrom = range.from + leadingWsLen;
		const innerTo = range.to - trailingWsLen;

		if (innerFrom >= innerTo) {
			const insert = `[](${defaultUrl})`;
			return {
				changes: { from: range.from, to: range.from, insert },
				range: EditorSelection.cursor(range.from + 1),
			};
		}

		const trimmed = doc.sliceString(innerFrom, innerTo);
		if (URL_RE.test(trimmed)) {
			const insert = `[](${trimmed})`;
			return {
				changes: { from: innerFrom, to: innerTo, insert },
				range: EditorSelection.cursor(innerFrom + 1),
			};
		}

		const insert = `[${trimmed}](${defaultUrl})`;
		const urlStart = innerFrom + 1 + trimmed.length + 2;
		return {
			changes: { from: innerFrom, to: innerTo, insert },
			range: EditorSelection.range(urlStart, urlStart + defaultUrl.length),
		};
	});

	view.dispatch(transaction);
	return true;
}

/**
 * Set or toggle a Markdown ATX heading (`#`..`####`) on the selected line(s).
 * Strips list prefixes cleanly when converting a list item into a heading.
 */
export function setHeadingLevel(
	view: EditorView,
	level: 1 | 2 | 3 | 4,
): boolean {
	const lines = collectSelectedLines(view);
	const targetPrefix = `${"#".repeat(level)} `;
	const changes: Array<{ from: number; to: number; insert: string }> = [];

	for (const line of lines) {
		const headingMatch = line.text.match(HEADING_PREFIX_RE);
		if (headingMatch) {
			const existingLevel = headingMatch[1].length;
			const matchLen = headingMatch[0].length;
			if (existingLevel === level) {
				changes.push({
					from: line.from,
					to: line.from + matchLen,
					insert: "",
				});
			} else {
				changes.push({
					from: line.from,
					to: line.from + matchLen,
					insert: targetPrefix,
				});
			}
			continue;
		}

		const listMatch =
			line.text.match(TASK_PREFIX_RE) ??
			line.text.match(ORDERED_PREFIX_RE) ??
			line.text.match(BULLET_PREFIX_RE);
		if (listMatch) {
			changes.push({
				from: line.from,
				to: line.from + listMatch[0].length,
				insert: targetPrefix,
			});
			continue;
		}

		changes.push({
			from: line.from,
			to: line.from,
			insert: targetPrefix,
		});
	}

	dispatchLineChanges(view, changes);
	return true;
}

/**
 * Strip leading Markdown ATX heading markers (`#{1,6}\s+`) from the selected line(s).
 */
export function clearHeading(view: EditorView): boolean {
	const lines = collectSelectedLines(view);
	const changes: Array<{ from: number; to: number; insert: string }> = [];

	for (const line of lines) {
		const match = line.text.match(CLEAR_HEADING_RE);
		if (match) {
			changes.push({
				from: line.from,
				to: line.from + match[0].length,
				insert: "",
			});
		}
	}

	dispatchLineChanges(view, changes);
	return true;
}

/**
 * Toggle Markdown blockquote prefix (`> `) on the selected line(s).
 * Inside a GitHub Callout block, unwraps the callout cleanly instead of leaving an orphan header.
 */
export function toggleBlockquote(view: EditorView): boolean {
	const { state } = view;
	const { doc, selection } = state;

	if (selection.ranges.length === 1) {
		const callout = findEnclosingCallout(doc, selection.main.head);
		if (callout) {
			return unwrapCalloutBlock(view, callout);
		}
	}

	const lines = collectSelectedLines(view);
	const allQuoted = lines.every((line) => BLOCKQUOTE_PREFIX_RE.test(line.text));
	const changes: Array<{ from: number; to: number; insert: string }> = [];

	for (const line of lines) {
		const match = line.text.match(BLOCKQUOTE_PREFIX_RE);
		if (allQuoted) {
			if (match) {
				const indentLen = match[1].length;
				changes.push({
					from: line.from + indentLen,
					to: line.from + match[0].length,
					insert: "",
				});
			}
		} else if (!match) {
			const indentLen = line.text.match(/^\s*/)?.[0].length ?? 0;
			changes.push({
				from: line.from + indentLen,
				to: line.from + indentLen,
				insert: "> ",
			});
		}
	}

	dispatchLineChanges(view, changes);
	return true;
}

/**
 * Toggle bulleted list (`- `) on the selected line(s), cleanly converting
 * ordered or task list items when present.
 */
export function toggleBulletList(view: EditorView): boolean {
	const lines = collectSelectedLines(view);
	const allPlainBullet = lines.every(
		(line) =>
			BULLET_PREFIX_RE.test(line.text) && !TASK_PREFIX_RE.test(line.text),
	);
	const changes: Array<{ from: number; to: number; insert: string }> = [];

	for (const line of lines) {
		if (allPlainBullet) {
			const match = line.text.match(BULLET_PREFIX_RE);
			if (match) {
				const indentLen = match[1].length;
				changes.push({
					from: line.from + indentLen,
					to: line.from + match[0].length,
					insert: "",
				});
			}
			continue;
		}

		const taskMatch = line.text.match(TASK_PREFIX_RE);
		if (taskMatch) {
			const indentLen = taskMatch[1].length;
			changes.push({
				from: line.from + indentLen,
				to: line.from + taskMatch[0].length,
				insert: "- ",
			});
			continue;
		}

		const orderedMatch = line.text.match(ORDERED_PREFIX_RE);
		if (orderedMatch) {
			const indentLen = orderedMatch[1].length;
			changes.push({
				from: line.from + indentLen,
				to: line.from + orderedMatch[0].length,
				insert: "- ",
			});
			continue;
		}

		if (BULLET_PREFIX_RE.test(line.text)) {
			continue;
		}

		const indentLen = line.text.match(/^\s*/)?.[0].length ?? 0;
		changes.push({
			from: line.from + indentLen,
			to: line.from + indentLen,
			insert: "- ",
		});
	}

	dispatchLineChanges(view, changes);
	return true;
}

/**
 * Toggle numbered list (`1. `, `2. `, ...) on the selected line(s), cleanly
 * converting bullet or task list items and respecting per-indentation-level counters.
 */
export function toggleOrderedList(view: EditorView): boolean {
	const lines = collectSelectedLines(view);
	const allOrdered = lines.every((line) => ORDERED_PREFIX_RE.test(line.text));
	const changes: Array<{ from: number; to: number; insert: string }> = [];

	const levelCounters = new Map<number, number>();
	for (const line of lines) {
		if (allOrdered) {
			const match = line.text.match(ORDERED_PREFIX_RE);
			if (match) {
				const indentLen = match[1].length;
				changes.push({
					from: line.from + indentLen,
					to: line.from + match[0].length,
					insert: "",
				});
			}
			continue;
		}

		const indentLen = line.text.match(/^\s*/)?.[0].length ?? 0;
		for (const depth of levelCounters.keys()) {
			if (depth > indentLen) {
				levelCounters.delete(depth);
			}
		}
		const itemNumber = (levelCounters.get(indentLen) ?? 0) + 1;
		levelCounters.set(indentLen, itemNumber);
		const nextPrefix = `${itemNumber}. `;

		const taskMatch = line.text.match(TASK_PREFIX_RE);
		if (taskMatch) {
			changes.push({
				from: line.from + indentLen,
				to: line.from + taskMatch[0].length,
				insert: nextPrefix,
			});
			continue;
		}

		const orderedMatch = line.text.match(ORDERED_PREFIX_RE);
		if (orderedMatch) {
			changes.push({
				from: line.from + indentLen,
				to: line.from + orderedMatch[0].length,
				insert: nextPrefix,
			});
			continue;
		}

		const bulletMatch = line.text.match(BULLET_PREFIX_RE);
		if (bulletMatch) {
			changes.push({
				from: line.from + indentLen,
				to: line.from + bulletMatch[0].length,
				insert: nextPrefix,
			});
			continue;
		}

		changes.push({
			from: line.from + indentLen,
			to: line.from + indentLen,
			insert: nextPrefix,
		});
	}

	dispatchLineChanges(view, changes);
	return true;
}

/**
 * Toggle task list (`- [ ] `) on the selected line(s), cleanly converting
 * bullet or ordered list items when present.
 */
export function toggleTaskList(view: EditorView): boolean {
	const lines = collectSelectedLines(view);
	const allTask = lines.every((line) => TASK_PREFIX_RE.test(line.text));
	const changes: Array<{ from: number; to: number; insert: string }> = [];

	for (const line of lines) {
		if (allTask) {
			const match = line.text.match(TASK_PREFIX_RE);
			if (match) {
				const indentLen = match[1].length;
				changes.push({
					from: line.from + indentLen,
					to: line.from + match[0].length,
					insert: "",
				});
			}
			continue;
		}

		if (TASK_PREFIX_RE.test(line.text)) {
			continue;
		}

		const orderedMatch = line.text.match(ORDERED_PREFIX_RE);
		if (orderedMatch) {
			const indentLen = orderedMatch[1].length;
			changes.push({
				from: line.from + indentLen,
				to: line.from + orderedMatch[0].length,
				insert: "- [ ] ",
			});
			continue;
		}

		const bulletMatch = line.text.match(BULLET_PREFIX_RE);
		if (bulletMatch) {
			const indentLen = bulletMatch[1].length;
			changes.push({
				from: line.from + indentLen,
				to: line.from + bulletMatch[0].length,
				insert: "- [ ] ",
			});
			continue;
		}

		const indentLen = line.text.match(/^\s*/)?.[0].length ?? 0;
		changes.push({
			from: line.from + indentLen,
			to: line.from + indentLen,
			insert: "- [ ] ",
		});
	}

	dispatchLineChanges(view, changes);
	return true;
}

/**
 * Flip `- [ ]` <-> `- [x]` on the current/selected task line(s).
 * Returns `false` if no selected line is a task item.
 */
export function toggleTaskCheckbox(view: EditorView): boolean {
	const lines = collectSelectedLines(view);
	const changes: Array<{ from: number; to: number; insert: string }> = [];

	for (const line of lines) {
		const match = line.text.match(TASK_CHECKBOX_RE);
		if (!match) {
			continue;
		}
		const statePos = line.from + match[1].length;
		const nextMark = match[2] === " " ? "x" : " ";
		changes.push({
			from: statePos,
			to: statePos + 1,
			insert: nextMark,
		});
	}

	if (changes.length === 0) {
		return false;
	}

	view.dispatch({ changes });
	return true;
}

function unwrapCalloutBlock(
	view: EditorView,
	callout: EnclosingCalloutRange,
): boolean {
	const { doc } = view.state;
	const bodyLines: string[] = [];
	for (let ln = callout.startLine + 1; ln <= callout.endLine; ln++) {
		bodyLines.push(doc.line(ln).text.replace(BLOCKQUOTE_PREFIX_RE, "$1"));
	}
	const isEmptyBody = bodyLines.every((text) => text.trim().length === 0);
	const insert = isEmptyBody ? "" : bodyLines.join("\n");
	const cursorPos = isEmptyBody
		? callout.openLine.from
		: callout.openLine.from + insert.length;

	view.dispatch({
		changes: {
			from: callout.openLine.from,
			to: callout.closeLine.to,
			insert,
		},
		selection: EditorSelection.cursor(cursorPos),
		scrollIntoView: true,
	});
	return true;
}

/**
 * Toggle or insert a fenced code block:
 * - Inside an existing fenced code block -> unwraps fences (or deletes empty block to `""`).
 * - With selected text -> wraps selected text inside ```` ```ts\n...\n``` ```` (never deletes selection).
 * - On empty/normal line -> inserts cleanly without splitting words.
 */
export function insertCodeBlock(
	view: EditorView,
	lang = "ts",
	title?: string,
	replaceRange?: ReplaceRange,
): boolean {
	const fenceHeader = title
		? `\`\`\`${lang} title="${title}"`
		: `\`\`\`${lang}`;

	if (replaceRange) {
		const template = `${fenceHeader}\n\n\`\`\``;
		return insertBlockTemplate(
			view,
			template,
			fenceHeader.length + 1,
			replaceRange,
		);
	}

	const { state } = view;
	const { doc, selection } = state;
	const range = selection.main;

	const existing = findEnclosingCodeBlock(doc, range.from);
	if (existing) {
		const innerLines: string[] = [];
		for (let ln = existing.startLine + 1; ln < existing.endLine; ln++) {
			innerLines.push(doc.line(ln).text);
		}
		const isEmpty = innerLines.every((line) => line.trim().length === 0);
		const insert = isEmpty ? "" : innerLines.join("\n");
		const cursorPos = isEmpty
			? existing.openLine.from
			: existing.openLine.from + insert.length;
		view.dispatch({
			changes: {
				from: existing.openLine.from,
				to: existing.closeLine.to,
				insert,
			},
			selection: EditorSelection.cursor(cursorPos),
			scrollIntoView: true,
		});
		return true;
	}

	if (!range.empty) {
		const selected = doc.sliceString(range.from, range.to);
		const template = `${fenceHeader}\n${selected}\n\`\`\``;
		const prepared = prepareBlockTemplateInsert(view, template);
		const innerStart =
			prepared.target.from + prepared.prefixLen + fenceHeader.length + 1;
		const innerEnd = innerStart + selected.length;
		view.dispatch({
			changes: {
				from: prepared.target.from,
				to: prepared.target.to,
				insert: prepared.insert,
			},
			selection: EditorSelection.range(innerStart, innerEnd),
			scrollIntoView: true,
		});
		return true;
	}

	const line = doc.lineAt(range.from);
	const template = `${fenceHeader}\n\n\`\`\``;
	if (line.text.trim().length > 0) {
		return insertBlockBelowLine(view, line, template, fenceHeader.length + 1);
	}

	return insertBlockTemplate(view, template, fenceHeader.length + 1);
}

/**
 * Toggle or insert a KaTeX display math block (`$$\n...\n$$`):
 * - Inside existing `$$...$$` -> unwraps (or deletes empty block to `""`).
 * - With selected text -> wraps selected text inside `$$\n...\n$$` (never deletes selection).
 * - On empty/normal line -> inserts cleanly without splitting words.
 */
export function insertMathBlock(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	if (replaceRange) {
		return insertBlockTemplate(view, "$$\n\n$$", 3, replaceRange);
	}

	const { state } = view;
	const { doc, selection } = state;
	const range = selection.main;

	const existing = findEnclosingMathBlock(doc, range.from);
	if (existing) {
		let insert = "";
		if (existing.startLine === existing.endLine) {
			const trimmed = existing.openLine.text.trim();
			insert = trimmed.slice(2, -2).trim();
		} else {
			const innerLines: string[] = [];
			for (let ln = existing.startLine + 1; ln < existing.endLine; ln++) {
				innerLines.push(doc.line(ln).text);
			}
			const isEmpty = innerLines.every((line) => line.trim().length === 0);
			insert = isEmpty ? "" : innerLines.join("\n");
		}
		const cursorPos =
			insert.length === 0
				? existing.openLine.from
				: existing.openLine.from + insert.length;
		view.dispatch({
			changes: {
				from: existing.openLine.from,
				to: existing.closeLine.to,
				insert,
			},
			selection: EditorSelection.cursor(cursorPos),
			scrollIntoView: true,
		});
		return true;
	}

	if (!range.empty) {
		const selected = doc.sliceString(range.from, range.to);
		const template = `$$\n${selected}\n$$`;
		const prepared = prepareBlockTemplateInsert(view, template);
		const innerStart = prepared.target.from + prepared.prefixLen + 3;
		const innerEnd = innerStart + selected.length;
		view.dispatch({
			changes: {
				from: prepared.target.from,
				to: prepared.target.to,
				insert: prepared.insert,
			},
			selection: EditorSelection.range(innerStart, innerEnd),
			scrollIntoView: true,
		});
		return true;
	}

	const line = doc.lineAt(range.from);
	if (line.text.trim().length > 0) {
		return insertBlockBelowLine(view, line, "$$\n\n$$", 3);
	}

	return insertBlockTemplate(view, "$$\n\n$$", 3);
}

/**
 * Toggle or insert a horizontal rule divider (`---`):
 * - On a `---` line OR an empty line immediately following `---` -> removes the divider cleanly.
 * - With selected text -> inserts `---` below the selection (never deletes selection).
 * - Otherwise inserts `---\n\n` and advances cursor to the fresh empty line below so Live mode renders `<hr>` immediately.
 */
export function insertDivider(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	if (replaceRange) {
		const template = "---\n\n";
		const prepared = prepareBlockTemplateInsert(view, template, replaceRange);
		const cursorPos =
			prepared.target.from + prepared.prefixLen + template.length;
		view.dispatch({
			changes: {
				from: prepared.target.from,
				to: prepared.target.to,
				insert: prepared.insert,
			},
			selection: EditorSelection.cursor(cursorPos),
			scrollIntoView: true,
		});
		return true;
	}

	const { state } = view;
	const { doc, selection } = state;
	const range = selection.main;
	const startLine = doc.lineAt(range.from);
	const endLine = doc.lineAt(range.to);

	if (range.empty) {
		// Case 1: Cursor is directly on a divider line.
		if (DIVIDER_LINE_RE.test(startLine.text)) {
			const removeFrom = startLine.from;
			let removeTo = startLine.to;
			if (startLine.number < doc.lines) {
				const next = doc.line(startLine.number + 1);
				if (next.text.trim().length === 0) {
					removeTo = next.to;
				}
			}
			if (
				removeFrom === 0 &&
				removeTo < doc.length &&
				doc.sliceString(removeTo, removeTo + 1) === "\n"
			) {
				removeTo += 1;
			}
			view.dispatch({
				changes: { from: removeFrom, to: removeTo, insert: "" },
				selection: EditorSelection.cursor(removeFrom),
				scrollIntoView: true,
			});
			return true;
		}

		// Case 2: Cursor is on an empty line immediately following a divider (immediate 2nd click).
		if (startLine.text.trim().length === 0 && startLine.number > 1) {
			let dividerLineNum: number | null = null;
			const prev1 = doc.line(startLine.number - 1);
			if (DIVIDER_LINE_RE.test(prev1.text)) {
				dividerLineNum = prev1.number;
			} else if (prev1.text.trim().length === 0 && startLine.number > 2) {
				const prev2 = doc.line(startLine.number - 2);
				if (DIVIDER_LINE_RE.test(prev2.text)) {
					dividerLineNum = prev2.number;
				}
			}
			if (dividerLineNum !== null) {
				const divLine = doc.line(dividerLineNum);
				const removeFrom = divLine.from;
				const removeTo = startLine.to;
				view.dispatch({
					changes: { from: removeFrom, to: removeTo, insert: "" },
					selection: EditorSelection.cursor(removeFrom),
					scrollIntoView: true,
				});
				return true;
			}
		}
	}

	// Non-empty selection or non-empty line: insert divider cleanly below without deleting/splitting text.
	if (!range.empty || endLine.text.trim().length > 0) {
		const prefix = endLine.text.trim().length > 0 ? "\n\n" : "\n";
		const insert = `${prefix}---\n\n`;
		const cursorPos = endLine.to + insert.length;
		view.dispatch({
			changes: { from: endLine.to, to: endLine.to, insert },
			selection: EditorSelection.cursor(cursorPos),
			scrollIntoView: true,
		});
		return true;
	}

	// Empty line: insert `---\n\n` with cursor on the fresh blank line below.
	const needsLeadingNewline =
		startLine.number > 1 &&
		doc.line(startLine.number - 1).text.trim().length > 0;
	const prefix = needsLeadingNewline ? "\n" : "";
	const insert = `${prefix}---\n\n`;
	const cursorPos = startLine.from + insert.length;
	view.dispatch({
		changes: { from: startLine.from, to: startLine.to, insert },
		selection: EditorSelection.cursor(cursorPos),
		scrollIntoView: true,
	});
	return true;
}

/**
 * Insert or toggle a GFM Markdown table (default 3×2):
 * - Inside an untouched empty template table -> removes it cleanly back to `""`.
 * - Inside a populated table -> safe no-op (never splits row 1 or nests a second table).
 * - With selected text or mid-line caret -> inserts cleanly below the current line (never deletes/splits text).
 */
export function insertTable(
	view: EditorView,
	cols = 3,
	rows = 2,
	replaceRange?: ReplaceRange,
): boolean {
	const safeCols = Math.max(1, Math.min(12, Math.floor(cols)));
	const safeRows = Math.max(1, Math.min(20, Math.floor(rows)));

	const headers = Array.from({ length: safeCols }, (_, i) => `Column ${i + 1}`);
	const dividers = Array.from({ length: safeCols }, () => "---");
	const emptyCells = Array.from({ length: safeCols }, () => "");

	const tableLines = [
		`| ${headers.join(" | ")} |`,
		`| ${dividers.join(" | ")} |`,
		...Array.from({ length: safeRows }, () => `| ${emptyCells.join(" | ")} |`),
	];
	const tableText = tableLines.join("\n");

	if (replaceRange) {
		return insertBlockTemplate(view, tableText, 2, replaceRange);
	}

	const { state } = view;
	const { doc, selection } = state;
	const range = selection.main;

	const existing = findEnclosingTable(doc, range.from);
	if (existing) {
		if (existing.isUntouchedTemplate) {
			view.dispatch({
				changes: {
					from: existing.openLine.from,
					to: existing.closeLine.to,
					insert: "",
				},
				selection: EditorSelection.cursor(existing.openLine.from),
				scrollIntoView: true,
			});
			return true;
		}
		return false;
	}

	const endLine = doc.lineAt(range.to);
	if (!range.empty || endLine.text.trim().length > 0) {
		return insertBlockBelowLine(view, endLine, tableText, 2);
	}

	return insertBlockTemplate(view, tableText, 2);
}

/**
 * Insert a collapsible HTML `<details>` block and select `Toggle title`.
 */
export function insertDetailsToggle(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	const openPrefix = "<details>\n<summary>";
	const titlePlaceholder = "Toggle title";
	const template = `${openPrefix}${titlePlaceholder}</summary>\n\nContent\n\n</details>`;

	const prepared = prepareBlockTemplateInsert(view, template, replaceRange);
	const rawStart = openPrefix.length;
	const rawEnd = rawStart + titlePlaceholder.length;
	const remappedStart = remapOffsetWithLinePrefix(
		prepared.rawTemplate,
		prepared.linePrefix,
		rawStart,
	);
	const remappedEnd = remapOffsetWithLinePrefix(
		prepared.rawTemplate,
		prepared.linePrefix,
		rawEnd,
	);
	const base = prepared.target.from + prepared.prefixLen;

	view.dispatch({
		changes: {
			from: prepared.target.from,
			to: prepared.target.to,
			insert: prepared.insert,
		},
		selection: EditorSelection.range(base + remappedStart, base + remappedEnd),
		scrollIntoView: true,
	});
	return true;
}

/**
 * Scan the document for the highest `[^N]` footnote number, insert `[^next]`
 * at the cursor/replaceRange, append `\n\n[^next]: Footnote text` at the end
 * of the document, and select `Footnote text`.
 */
export function insertFootnote(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	const { state } = view;
	const doc = state.doc;
	const docText = doc.toString();
	const target = replaceRange ?? state.selection.main;

	let maxNum = 0;
	for (const match of docText.matchAll(FOOTNOTE_REF_RE)) {
		const parsed = Number.parseInt(match[1], 10);
		if (!Number.isNaN(parsed) && parsed > maxNum) {
			maxNum = parsed;
		}
	}

	const nextNum = maxNum + 1;
	const ref = `[^${nextNum}]`;
	const defLabel = `[^${nextNum}]: `;
	const defPlaceholder = "Footnote text";

	if (target.to === doc.length) {
		const defPrefix = "\n\n";
		const combinedInsert = `${ref}${defPrefix}${defLabel}${defPlaceholder}`;
		const selStart =
			target.from + ref.length + defPrefix.length + defLabel.length;
		view.dispatch({
			changes: { from: target.from, to: target.to, insert: combinedInsert },
			selection: EditorSelection.range(
				selStart,
				selStart + defPlaceholder.length,
			),
			scrollIntoView: true,
		});
		return true;
	}

	const defPrefix = docText.endsWith("\n\n")
		? ""
		: docText.endsWith("\n")
			? "\n"
			: "\n\n";
	const defInsert = `${defPrefix}${defLabel}${defPlaceholder}`;
	const deltaAtTarget = ref.length - (target.to - target.from);
	const selStart =
		doc.length + deltaAtTarget + defPrefix.length + defLabel.length;

	view.dispatch({
		changes: [
			{ from: target.from, to: target.to, insert: ref },
			{ from: doc.length, to: doc.length, insert: defInsert },
		],
		selection: EditorSelection.range(
			selStart,
			selStart + defPlaceholder.length,
		),
		scrollIntoView: true,
	});
	return true;
}

/**
 * Insert the current local date in `YYYY-MM-DD` format.
 */
export function insertTodayDate(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	const now = new Date();
	const year = String(now.getFullYear());
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	const formatted = `${year}-${month}-${day}`;

	const target = replaceRange ?? view.state.selection.main;
	const nextCursor = target.from + formatted.length;

	view.dispatch({
		changes: { from: target.from, to: target.to, insert: formatted },
		selection: EditorSelection.cursor(nextCursor),
		scrollIntoView: true,
	});
	return true;
}

/**
 * Insert a Markdown image URL template `![alt text](https://)` with `https://` selected.
 */
export function insertImageUrl(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	const defaultAlt = "alt text";
	const defaultUrl = "https://";

	if (replaceRange) {
		const markdown = `![${defaultAlt}](${defaultUrl})`;
		const urlStart = replaceRange.from + 2 + defaultAlt.length + 2;
		view.dispatch({
			changes: {
				from: replaceRange.from,
				to: replaceRange.to,
				insert: markdown,
			},
			selection: EditorSelection.range(urlStart, urlStart + defaultUrl.length),
			scrollIntoView: true,
		});
		return true;
	}

	const { state } = view;
	const target = state.selection.main;
	const selected = state.doc.sliceString(target.from, target.to);

	if (!target.empty && URL_RE.test(selected.trim())) {
		const url = selected.trim();
		const markdown = `![${defaultAlt}](${url})`;
		const altStart = target.from + 2;
		view.dispatch({
			changes: { from: target.from, to: target.to, insert: markdown },
			selection: EditorSelection.range(altStart, altStart + defaultAlt.length),
			scrollIntoView: true,
		});
		return true;
	}

	const altText = target.empty
		? defaultAlt
		: selected.replaceAll("[", "").replaceAll("]", "").trim() || defaultAlt;
	const markdown = `![${altText}](${defaultUrl})`;
	const urlStart = target.from + 2 + altText.length + 2;

	view.dispatch({
		changes: { from: target.from, to: target.to, insert: markdown },
		selection: EditorSelection.range(urlStart, urlStart + defaultUrl.length),
		scrollIntoView: true,
	});
	return true;
}

/**
 * Toggle, switch, wrap, or insert a standard GitHub-style alert/callout block (`> [!TYPE]\n> `):
 * - Inside existing callout of same type -> unwraps cleanly (or deletes empty callout to `""`).
 * - Inside existing callout of different type -> switches `[!OLD]` -> `[!NEW]` in place.
 * - With selected text -> wraps selected lines into `> [!TYPE]\n> ...` (never deletes selection).
 * - On empty/normal line -> inserts cleanly without nesting `> > [!TYPE]` or splitting words.
 */
export function insertCallout(
	view: EditorView,
	type: CalloutType,
	replaceRange?: ReplaceRange,
): boolean {
	const template = `> [!${type}]\n> `;
	if (replaceRange) {
		return insertBlockTemplate(view, template, template.length, replaceRange);
	}

	const { state } = view;
	const { doc, selection } = state;
	const range = selection.main;

	const existing = findEnclosingCallout(doc, range.from);
	if (existing) {
		if (existing.type === type) {
			return unwrapCalloutBlock(view, existing);
		}
		const nextHeader = `${existing.indent}> [!${type}]${existing.titleSuffix}`;
		const changeSet = state.changes({
			from: existing.openLine.from,
			to: existing.openLine.to,
			insert: nextHeader,
		});
		const nextSelection = EditorSelection.create(
			selection.ranges.map((r) =>
				EditorSelection.range(
					changeSet.mapPos(r.anchor, 1),
					changeSet.mapPos(r.head, 1),
				),
			),
			selection.mainIndex,
		);
		view.dispatch({
			changes: changeSet,
			selection: nextSelection,
			scrollIntoView: true,
		});
		return true;
	}

	if (!range.empty) {
		const selected = doc.sliceString(range.from, range.to);
		const quotedBody = selected
			.split("\n")
			.map((lineText) => `> ${lineText.replace(BLOCKQUOTE_PREFIX_RE, "$1")}`)
			.join("\n");
		const wrappedTemplate = `> [!${type}]\n${quotedBody}`;
		const prepared = prepareBlockTemplateInsert(view, wrappedTemplate);
		const cursorPos =
			prepared.target.from + prepared.prefixLen + wrappedTemplate.length;
		view.dispatch({
			changes: {
				from: prepared.target.from,
				to: prepared.target.to,
				insert: prepared.insert,
			},
			selection: EditorSelection.cursor(cursorPos),
			scrollIntoView: true,
		});
		return true;
	}

	const line = doc.lineAt(range.from);
	if (BLOCKQUOTE_ONLY_RE.test(line.text)) {
		view.dispatch({
			changes: { from: line.from, to: line.to, insert: template },
			selection: EditorSelection.cursor(line.from + template.length),
			scrollIntoView: true,
		});
		return true;
	}

	if (line.text.trim().length > 0) {
		return insertBlockBelowLine(view, line, template, template.length);
	}

	return insertBlockTemplate(view, template, template.length);
}

/**
 * Insert a block-level Markdown template with smart newline spacing and place
 * the cursor at `cursorOffset` inside the inserted template.
 */
export function insertBlockTemplate(
	view: EditorView,
	template: string,
	cursorOffset?: number,
	replaceRange?: ReplaceRange,
): boolean {
	const prepared = prepareBlockTemplateInsert(view, template, replaceRange);
	const clampedOffset =
		cursorOffset === undefined
			? template.length
			: Math.max(0, Math.min(cursorOffset, template.length));
	const remappedOffset = remapOffsetWithLinePrefix(
		prepared.rawTemplate,
		prepared.linePrefix,
		clampedOffset,
	);
	const cursorPos = prepared.target.from + prepared.prefixLen + remappedOffset;

	view.dispatch({
		changes: {
			from: prepared.target.from,
			to: prepared.target.to,
			insert: prepared.insert,
		},
		selection: EditorSelection.cursor(cursorPos),
		scrollIntoView: true,
	});
	return true;
}

/**
 * Indent Markdown list items (`- `, `* `, `1. `, `- [ ] `) or normal lines by 2 spaces.
 */
export function indentListOrLine(view: EditorView): boolean {
	const { state } = view;
	const doc = state.doc;
	const indent = "  ";

	const transaction = state.changeByRange((range) => {
		const startLine = doc.lineAt(range.from);
		const endLine = doc.lineAt(range.to);

		if (
			range.empty &&
			startLine.number === endLine.number &&
			!LIST_LINE_RE.test(startLine.text)
		) {
			return {
				changes: { from: startLine.from, to: startLine.from, insert: indent },
				range: EditorSelection.cursor(range.from + indent.length),
			};
		}

		const changes: Array<{ from: number; to: number; insert: string }> = [];
		let lineCount = 0;
		for (let lineNum = startLine.number; lineNum <= endLine.number; lineNum++) {
			const line = doc.line(lineNum);
			changes.push({ from: line.from, to: line.from, insert: indent });
			lineCount++;
		}

		const deltaFrom = indent.length;
		const deltaTo = lineCount * indent.length;
		return {
			changes,
			range: EditorSelection.range(
				range.anchor === range.from
					? range.from + deltaFrom
					: range.to + deltaTo,
				range.head === range.to ? range.to + deltaTo : range.from + deltaFrom,
			),
		};
	});

	view.dispatch(transaction);
	return true;
}

/**
 * Outdent Markdown list items or normal lines by up to 2 spaces (or 1 leading tab).
 */
export function outdentListOrLine(view: EditorView): boolean {
	const { state } = view;
	const doc = state.doc;

	const transaction = state.changeByRange((range) => {
		const startLine = doc.lineAt(range.from);
		const endLine = doc.lineAt(range.to);
		const changes: Array<{ from: number; to: number; insert: string }> = [];
		let firstLineRemoved = 0;
		let totalRemoved = 0;

		for (let lineNum = startLine.number; lineNum <= endLine.number; lineNum++) {
			const line = doc.line(lineNum);
			let removeCount = 0;
			if (line.text.startsWith("  ")) {
				removeCount = 2;
			} else if (line.text.startsWith("\t") || line.text.startsWith(" ")) {
				removeCount = 1;
			}

			if (removeCount > 0) {
				changes.push({
					from: line.from,
					to: line.from + removeCount,
					insert: "",
				});
				if (lineNum === startLine.number) {
					firstLineRemoved = removeCount;
				}
				totalRemoved += removeCount;
			}
		}

		if (changes.length === 0) {
			return { range };
		}

		const nextFrom = Math.max(startLine.from, range.from - firstLineRemoved);
		const nextTo = Math.max(nextFrom, range.to - totalRemoved);
		return {
			changes,
			range: EditorSelection.range(
				range.anchor <= range.head ? nextFrom : nextTo,
				range.anchor <= range.head ? nextTo : nextFrom,
			),
		};
	});

	view.dispatch(transaction);
	return true;
}

/**
 * Insert a standard Markdown image `![alt](url)` at the active cursor or replaceRange.
 */
export function insertImageMarkdown(
	view: EditorView,
	url: string,
	alt = "",
	replaceRange?: ReplaceRange,
): boolean {
	const target = replaceRange ?? view.state.selection.main;
	const sanitizedAlt = alt.replaceAll("[", "").replaceAll("]", "").trim();
	const markdown = `![${sanitizedAlt}](${url})`;
	const nextCursor = target.from + markdown.length;

	view.dispatch({
		changes: { from: target.from, to: target.to, insert: markdown },
		selection: EditorSelection.cursor(nextCursor),
		scrollIntoView: true,
	});
	return true;
}

/**
 * Derive a clean default alt text from an uploaded filename.
 */
export function filenameToAlt(filename: string): string {
	const withoutExt = filename.replace(/\.[^/.]+$/, "");
	return withoutExt.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}
