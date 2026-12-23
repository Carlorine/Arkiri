import {
	EditorSelection,
	type EditorState,
	type Extension,
	Prec,
	type Text,
	type TransactionSpec,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";

export interface MarkdownSmartEditingOptions {
	isSlashMenuOpen?: () => boolean;
}

export interface AutoPairHint {
	trigger: string;
	result: string;
	description: string;
}

export interface TableCellInfo {
	/** Offset of the first character after the cell's opening `|`. */
	rawFrom: number;
	/** Offset of the cell's closing `|`. */
	rawTo: number;
	/** Trimmed content start offset (or preferred cursor offset if blank). */
	contentFrom: number;
	/** Trimmed content end offset (equal to `contentFrom` if blank). */
	contentTo: number;
	/** Raw cell substring between pipes. */
	rawText: string;
	/** Trimmed cell text. */
	text: string;
}

export interface ParsedTableRow {
	indent: string;
	pipeOffsets: number[];
	cells: TableCellInfo[];
	isSeparator: boolean;
	isEmpty: boolean;
}

/**
 * Static reference list for the Shortcuts & Editing Help popover.
 */
export const AUTO_PAIR_HINTS: readonly AutoPairHint[] = [
	{
		trigger: "* / ** / ***",
		result: "*text* / **text** / ***text***",
		description:
			"Auto-pair italic, bold, and bold-italic (Space after * at line start starts a bullet list)",
	},
	{
		trigger: "~~",
		result: "~~text~~",
		description: "Auto-pair strikethrough markers (single ~ inserts normally)",
	},
	{
		trigger: "$ / $$",
		result: "$x$ / $$...$$",
		description:
			"Auto-pair inline and display math (Enter inside $$|$$ expands a math block)",
	},
	{
		trigger: "` / ```",
		result: "`code` / fenced block",
		description:
			"Auto-pair inline code; third ` at line start expands a fenced code block",
	},
	{
		trigger: "( [ { \" '",
		result: "() [] {} \"\" ''",
		description:
			"Auto-close standard brackets and quotes (select text to wrap)",
	},
	{
		trigger: "（ 【 「 『 《 “",
		result: "（） 【】 「」 『』 《》 “”",
		description: "Auto-close CJK punctuation pairs (select text to wrap)",
	},
	{
		trigger: "Closing char",
		result: "Skip over",
		description:
			"Type a matching closing delimiter to jump past it without duplicating",
	},
	{
		trigger: "Backspace",
		result: "Delete pair",
		description: "Deletes both sides when cursor sits inside an empty pair",
	},
	{
		trigger: "Enter",
		result: "Continue block",
		description:
			"Continues lists, tasks, numbered lists, blockquotes, callouts, and table rows; Enter on empty prefix exits",
	},
	{
		trigger: "Tab / Shift-Tab",
		result: "Next / Prev cell",
		description:
			"Navigate GFM table cells (Tab on the last cell appends a new row)",
	},
	{
		trigger: "Paste URL",
		result: "[selected](url)",
		description:
			"Paste an http(s) URL over selected text to create a Markdown link",
	},
];

const STANDARD_AND_CJK_PAIRS: Readonly<Record<string, string>> = {
	"(": ")",
	"[": "]",
	"{": "}",
	'"': '"',
	"'": "'",
	"`": "`",
	"（": "）",
	"【": "】",
	"「": "」",
	"『": "』",
	"《": "》",
	"“": "”",
};

const MARKDOWN_INLINE_PAIRS: Readonly<Record<string, string>> = {
	"*": "*",
	"~": "~",
	$: "$",
};

const STANDARD_CLOSERS = new Set<string>(Object.values(STANDARD_AND_CJK_PAIRS));
const MARKDOWN_CLOSERS = new Set<string>(Object.values(MARKDOWN_INLINE_PAIRS));
const SUPPRESS_BEFORE_WORD_CHARS = new Set<string>(['"', "'", "*", "~", "$"]);
const CODE_BLOCK_ENTER_PAIRS: Readonly<Record<string, string>> = {
	"{": "}",
	"(": ")",
	"[": "]",
};

const ASCII_WORD_CHAR_RE = /^[A-Za-z0-9_]$/;
const WORD_CHAR_RE = /^[\p{L}\p{N}_]$/u;
const URL_RE = /^https?:\/\/\S+$/;

const FENCE_OPEN_RE = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^\s*(?:>\s*)*(`{3,}|~{3,})\s*$/;
const LINE_START_SINGLE_STAR_RE = /^\s*(?:>\s*)*\*$/;
const LINE_START_ONE_BACKTICK_RE = /^(\s*)`$/;
const LINE_START_TWO_BACKTICKS_RE = /^(\s*)``$/;
const INLINE_FENCE_OPEN_RE = /^(\s*)```([^`]*)$/;
const INLINE_FENCE_CLOSE_RE = /^```\s*$/;

const TASK_LINE_RE = /^(\s*)([-*+])\s+\[([ xX])\](?:\s+(.*))?$/;
const BULLET_LINE_RE = /^(\s*)([-*+])(\s+)(.*)$/;
const ORDERED_LINE_RE = /^(\s*)(\d+)([.)])(\s+)(.*)$/;
const BLOCKQUOTE_LINE_RE = /^(\s*(?:>\s*)+)(.*)$/;
const THEMATIC_BREAK_RE = /^\s*([*-])(?:\s*\1){2,}\s*$/;
const SEPARATOR_CELL_RE = /^\s*:?-{1,}:?\s*$/;

/**
 * Determine whether `pos` falls inside an open fenced code block (` ``` ` or `~~~`).
 */
export function isInsideFencedCodeBlock(doc: Text, pos: number): boolean {
	const currentLineNum = doc.lineAt(
		Math.max(0, Math.min(pos, doc.length)),
	).number;
	let fenceChar: "`" | "~" | null = null;
	let fenceLen = 0;

	for (let lineNum = 1; lineNum < currentLineNum; lineNum++) {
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
		}
	}

	return fenceChar !== null;
}

/**
 * Return true if the character immediately at `pos` is preceded by an odd number of backslashes.
 */
function isEscaped(doc: Text, pos: number): boolean {
	let backslashes = 0;
	let cursor = pos - 1;
	while (cursor >= 0 && doc.sliceString(cursor, cursor + 1) === "\\") {
		backslashes++;
		cursor--;
	}
	return backslashes % 2 === 1;
}

/**
 * Count consecutive occurrences of `ch` directly before `pos`.
 */
function countConsecutiveBefore(doc: Text, pos: number, ch: string): number {
	let count = 0;
	let cursor = pos - 1;
	while (cursor >= 0 && doc.sliceString(cursor, cursor + 1) === ch) {
		count++;
		cursor--;
	}
	return count;
}

/**
 * Count consecutive occurrences of `ch` directly at and after `pos`.
 */
function countConsecutiveAfter(doc: Text, pos: number, ch: string): number {
	let count = 0;
	let cursor = pos;
	while (cursor < doc.length && doc.sliceString(cursor, cursor + 1) === ch) {
		count++;
		cursor++;
	}
	return count;
}

/**
 * Detect whether `linePrefix` contains an odd number of exact double-delimiter runs
 * (e.g. `**` in `**bold`), so exiting `**bold*|*` skips over rather than upgrading to `**|**`.
 */
function hasUnclosedDoubleDelimiter(linePrefix: string, ch: string): boolean {
	let doubleRuns = 0;
	let i = 0;
	while (i < linePrefix.length) {
		if (linePrefix[i] === "\\") {
			i += 2;
			continue;
		}
		if (linePrefix[i] === ch) {
			let runLen = 0;
			while (i < linePrefix.length && linePrefix[i] === ch) {
				runLen++;
				i++;
			}
			if (runLen === 2) {
				doubleRuns++;
			}
			continue;
		}
		i++;
	}
	return doubleRuns % 2 === 1;
}

function getPairCloser(openChar: string, inCodeBlock: boolean): string | null {
	if (openChar in STANDARD_AND_CJK_PAIRS) {
		return STANDARD_AND_CJK_PAIRS[openChar];
	}
	if (!inCodeBlock && openChar in MARKDOWN_INLINE_PAIRS) {
		return MARKDOWN_INLINE_PAIRS[openChar];
	}
	return null;
}

function isClosingDelimiter(ch: string, inCodeBlock: boolean): boolean {
	if (STANDARD_CLOSERS.has(ch)) {
		return true;
	}
	return !inCodeBlock && MARKDOWN_CLOSERS.has(ch);
}

/**
 * Parse a single line as a GFM pipe table row (`| a | b |`).
 * Returns `null` if the line is not a valid pipe-delimited table row.
 */
export function parseTableRow(
	lineText: string,
	lineFrom = 0,
): ParsedTableRow | null {
	const pipeOffsets: number[] = [];
	for (let i = 0; i < lineText.length; i++) {
		if (lineText[i] === "\\") {
			i++;
			continue;
		}
		if (lineText[i] === "|") {
			pipeOffsets.push(i);
		}
	}

	if (pipeOffsets.length < 2) {
		return null;
	}

	const firstPipe = pipeOffsets[0];
	const lastPipe = pipeOffsets[pipeOffsets.length - 1];
	const indent = lineText.slice(0, firstPipe);
	const trailing = lineText.slice(lastPipe + 1);
	if (indent.trim().length > 0 || trailing.trim().length > 0) {
		return null;
	}

	const cells: TableCellInfo[] = [];
	let allSeparator = true;
	let allEmpty = true;

	for (let k = 0; k < pipeOffsets.length - 1; k++) {
		const rawStartRel = pipeOffsets[k] + 1;
		const rawEndRel = pipeOffsets[k + 1];
		const rawText = lineText.slice(rawStartRel, rawEndRel);
		const text = rawText.trim();

		if (!SEPARATOR_CELL_RE.test(rawText)) {
			allSeparator = false;
		}
		if (text.length > 0) {
			allEmpty = false;
		}

		const rawFrom = lineFrom + rawStartRel;
		const rawTo = lineFrom + rawEndRel;
		let contentFrom: number;
		let contentTo: number;

		if (text.length > 0) {
			const leadingSpaces = rawText.length - rawText.trimStart().length;
			contentFrom = rawFrom + leadingSpaces;
			contentTo = contentFrom + text.length;
		} else {
			contentFrom = rawText.length >= 2 ? rawFrom + 1 : rawFrom;
			contentTo = contentFrom;
		}

		cells.push({
			rawFrom,
			rawTo,
			contentFrom,
			contentTo,
			rawText,
			text,
		});
	}

	return {
		indent,
		pipeOffsets,
		cells,
		isSeparator: allSeparator,
		isEmpty: allEmpty,
	};
}

/**
 * Create a blank GFM table body row with `colCount` columns (e.g. `|  |  |  |`).
 */
export function makeBlankTableRow(colCount: number, indent = ""): string {
	const count = Math.max(1, colCount);
	return `${indent}|${"  |".repeat(count)}`;
}

function selectionForCell(cell: TableCellInfo): EditorSelection {
	return EditorSelection.single(cell.contentFrom, cell.contentTo);
}

/**
 * Pure handler for `EditorView.inputHandler` (auto-pairing, selection wrapping,
 * Markdown inline upgrades, bullet space edge case, fenced code block expansion,
 * and closing-delimiter skip-over).
 */
export function handleSmartInput(
	state: EditorState,
	from: number,
	to: number,
	text: string,
): TransactionSpec | null {
	if (text.length !== 1 || state.selection.ranges.length > 1) {
		return null;
	}

	const { doc } = state;
	const inCodeBlock = isInsideFencedCodeBlock(doc, from);

	// 1. Wrap non-empty selection on pair open char.
	if (from < to) {
		const closer = getPairCloser(text, inCodeBlock);
		if (!closer) {
			return null;
		}
		const selected = doc.sliceString(from, to);
		return {
			changes: { from, to, insert: `${text}${selected}${closer}` },
			selection: EditorSelection.range(from + 1, to + 1),
			userEvent: "input.type",
			scrollIntoView: true,
		};
	}

	const line = doc.lineAt(from);
	const beforeOnLine = doc.sliceString(line.from, from);
	const afterOnLine = doc.sliceString(to, line.to);
	const prevChar = from > 0 ? doc.sliceString(from - 1, from) : "";
	const nextChar = to < doc.length ? doc.sliceString(to, to + 1) : "";

	// 2. CRITICAL edge case: Space after auto-closed `*|*` at line start -> `* |`
	if (
		!inCodeBlock &&
		text === " " &&
		LINE_START_SINGLE_STAR_RE.test(beforeOnLine) &&
		nextChar === "*" &&
		doc.sliceString(to, Math.min(to + 2, doc.length)) !== "**"
	) {
		return {
			changes: { from, to: to + 1, insert: " " },
			selection: EditorSelection.cursor(from + 1),
			userEvent: "input.type",
			scrollIntoView: true,
		};
	}

	// 3. Markdown inline pair upgrades & fenced code block expansion (outside code blocks).
	if (!inCodeBlock && !isEscaped(doc, from)) {
		if (text === "*") {
			const leftStars = countConsecutiveBefore(doc, from, "*");
			const rightStars = countConsecutiveAfter(doc, to, "*");
			if (leftStars === 1 && rightStars === 1) {
				const prefixBeforeStar = doc.sliceString(line.from, from - 1);
				if (!hasUnclosedDoubleDelimiter(prefixBeforeStar, "*")) {
					return {
						changes: { from, to, insert: "**" },
						selection: EditorSelection.cursor(from + 1),
						userEvent: "input.type",
						scrollIntoView: true,
					};
				}
			} else if (leftStars === 2 && rightStars === 2) {
				return {
					changes: { from, to, insert: "**" },
					selection: EditorSelection.cursor(from + 1),
					userEvent: "input.type",
					scrollIntoView: true,
				};
			}
		} else if (text === "~") {
			const leftCount = countConsecutiveBefore(doc, from, "~");
			const rightCount = countConsecutiveAfter(doc, to, "~");
			if (leftCount === 1) {
				const prefixBeforeMarker = doc.sliceString(line.from, from - 1);
				if (!hasUnclosedDoubleDelimiter(prefixBeforeMarker, "~")) {
					if (rightCount === 1) {
						return {
							changes: { from, to, insert: "~~" },
							selection: EditorSelection.cursor(from + 1),
							userEvent: "input.type",
							scrollIntoView: true,
						};
					}
					if (rightCount === 0 && !WORD_CHAR_RE.test(nextChar)) {
						return {
							changes: { from, to, insert: "~~~" },
							selection: EditorSelection.cursor(from + 1),
							userEvent: "input.type",
							scrollIntoView: true,
						};
					}
				}
			}
		} else if (text === "$") {
			const leftCount = countConsecutiveBefore(doc, from, "$");
			const rightCount = countConsecutiveAfter(doc, to, "$");
			if (leftCount === 1 && rightCount === 1) {
				const prefixBeforeMarker = doc.sliceString(line.from, from - 1);
				if (!hasUnclosedDoubleDelimiter(prefixBeforeMarker, "$")) {
					return {
						changes: { from, to, insert: "$$" },
						selection: EditorSelection.cursor(from + 1),
						userEvent: "input.type",
						scrollIntoView: true,
					};
				}
			}
		} else if (text === "`") {
			// Line start ``|` (or ``| or ``|``) + third ` -> fenced code block ```|\n```
			const twoTicksMatch = beforeOnLine.match(LINE_START_TWO_BACKTICKS_RE);
			if (
				twoTicksMatch &&
				(afterOnLine === "`" || afterOnLine === "" || afterOnLine === "``")
			) {
				const indent = twoTicksMatch[1];
				const insert = `${indent}\`\`\`\n${indent}\`\`\``;
				return {
					changes: { from: line.from, to: line.to, insert },
					selection: EditorSelection.cursor(line.from + indent.length + 3),
					userEvent: "input.type",
					scrollIntoView: true,
				};
			}

			// Line start `|` + second ` -> ``|` (ready for 3rd ` to expand fenced code block)
			if (
				LINE_START_ONE_BACKTICK_RE.test(beforeOnLine) &&
				afterOnLine === "`"
			) {
				return {
					changes: { from, to, insert: "`" },
					selection: EditorSelection.cursor(from + 1),
					userEvent: "input.type",
					scrollIntoView: true,
				};
			}
		}
	}

	// 4. Skip-over closing delimiter when directly before the exact same closing char.
	if (
		isClosingDelimiter(text, inCodeBlock) &&
		nextChar === text &&
		!isEscaped(doc, from)
	) {
		return {
			selection: EditorSelection.cursor(from + 1),
			scrollIntoView: true,
		};
	}

	// 5. Auto-close opening/symmetric pair char with smart suppression rules.
	const closer = getPairCloser(text, inCodeBlock);
	if (!closer) {
		return null;
	}
	if (isEscaped(doc, from)) {
		return null;
	}
	if (text === "~") {
		return null;
	}
	if (text === "'" && ASCII_WORD_CHAR_RE.test(prevChar)) {
		return null;
	}
	if (SUPPRESS_BEFORE_WORD_CHARS.has(text) && WORD_CHAR_RE.test(nextChar)) {
		return null;
	}
	if (text === "`" && inCodeBlock && prevChar === "`") {
		return null;
	}

	return {
		changes: { from, to, insert: `${text}${closer}` },
		selection: EditorSelection.cursor(from + 1),
		userEvent: "input.type",
		scrollIntoView: true,
	};
}

/**
 * Pure handler for paired `Backspace` deletion when cursor sits between an empty pair.
 */
export function handlePairedBackspace(
	state: EditorState,
): TransactionSpec | null {
	if (state.selection.ranges.length !== 1) {
		return null;
	}
	const range = state.selection.main;
	if (!range.empty || range.from === 0 || range.to >= state.doc.length) {
		return null;
	}

	const { doc } = state;
	const before = doc.sliceString(range.from - 1, range.from);
	const after = doc.sliceString(range.to, range.to + 1);
	const inCodeBlock = isInsideFencedCodeBlock(doc, range.from);

	const expectedCloser = getPairCloser(before, inCodeBlock);
	if (expectedCloser !== after) {
		return null;
	}
	if (isEscaped(doc, range.from - 1)) {
		return null;
	}

	return {
		changes: { from: range.from - 1, to: range.to + 1, insert: "" },
		selection: EditorSelection.cursor(range.from - 1),
		userEvent: "delete.backward",
		scrollIntoView: true,
	};
}

function handleBlockContinuation(
	lineText: string,
	lineFrom: number,
	lineTo: number,
	from: number,
	to: number,
	quotePrefix: string,
): TransactionSpec | null {
	const relFrom = from - lineFrom;

	// Task list: `  - [ ] foo` or `  - [x] foo`
	const taskMatch = lineText.match(TASK_LINE_RE);
	if (taskMatch) {
		const indent = taskMatch[1];
		const marker = taskMatch[2];
		const content = taskMatch[4] ?? "";
		const prefixEnd =
			taskMatch[0].length - (taskMatch[4] ? taskMatch[4].length : 0);
		if (relFrom < prefixEnd) {
			return null;
		}
		if (content.trim().length === 0) {
			return {
				changes: { from: lineFrom, to: lineTo, insert: "" },
				selection: EditorSelection.cursor(lineFrom),
				userEvent: "input",
				scrollIntoView: true,
			};
		}
		const nextPrefix = `${quotePrefix}${indent}${marker} [ ] `;
		return {
			changes: { from, to, insert: `\n${nextPrefix}` },
			selection: EditorSelection.cursor(from + 1 + nextPrefix.length),
			userEvent: "input",
			scrollIntoView: true,
		};
	}

	// Bullet list: `  - foo`, `  * foo`, `  + foo`
	if (!THEMATIC_BREAK_RE.test(lineText)) {
		const bulletMatch = lineText.match(BULLET_LINE_RE);
		if (bulletMatch) {
			const indent = bulletMatch[1];
			const marker = bulletMatch[2];
			const spacing = bulletMatch[3];
			const content = bulletMatch[4];
			const prefixEnd = indent.length + marker.length + spacing.length;
			if (relFrom < prefixEnd) {
				return null;
			}
			if (content.trim().length === 0) {
				return {
					changes: { from: lineFrom, to: lineTo, insert: "" },
					selection: EditorSelection.cursor(lineFrom),
					userEvent: "input",
					scrollIntoView: true,
				};
			}
			const nextPrefix = `${quotePrefix}${indent}${marker} `;
			return {
				changes: { from, to, insert: `\n${nextPrefix}` },
				selection: EditorSelection.cursor(from + 1 + nextPrefix.length),
				userEvent: "input",
				scrollIntoView: true,
			};
		}
	}

	// Ordered list: `  1. foo` -> `  2. `
	const orderedMatch = lineText.match(ORDERED_LINE_RE);
	if (orderedMatch) {
		const indent = orderedMatch[1];
		const numStr = orderedMatch[2];
		const delim = orderedMatch[3];
		const spacing = orderedMatch[4];
		const content = orderedMatch[5];
		const prefixEnd =
			indent.length + numStr.length + delim.length + spacing.length;
		if (relFrom < prefixEnd) {
			return null;
		}
		if (content.trim().length === 0) {
			return {
				changes: { from: lineFrom, to: lineTo, insert: "" },
				selection: EditorSelection.cursor(lineFrom),
				userEvent: "input",
				scrollIntoView: true,
			};
		}
		const nextNum = Number.parseInt(numStr, 10) + 1;
		const nextPrefix = `${quotePrefix}${indent}${nextNum}${delim} `;
		return {
			changes: { from, to, insert: `\n${nextPrefix}` },
			selection: EditorSelection.cursor(from + 1 + nextPrefix.length),
			userEvent: "input",
			scrollIntoView: true,
		};
	}

	return null;
}

/**
 * Pure handler for Smart `Enter`:
 * - Expands `$$|$$` and ```` ```lang|``` ````
 * - Expands `{|}` / `(|)` / `[|]` inside fenced code blocks
 * - Continues/exits lists, tasks, ordered lists, blockquotes, and callouts
 * - Adds/exits GFM table body rows
 */
export function handleSmartEnter(state: EditorState): TransactionSpec | null {
	if (state.selection.ranges.length !== 1) {
		return null;
	}
	const range = state.selection.main;
	const { doc } = state;
	const startLine = doc.lineAt(range.from);
	const endLine = doc.lineAt(range.to);
	if (startLine.number !== endLine.number) {
		return null;
	}

	const line = startLine;
	const inCodeBlock = isInsideFencedCodeBlock(doc, range.from);
	const indentMatch = line.text.match(/^(\s*)/);
	const lineIndent = indentMatch ? indentMatch[1] : "";

	// Inside fenced code block: only expand `{|}` / `(|)` / `[|]`.
	if (inCodeBlock) {
		if (!range.empty || range.from === 0 || range.to >= doc.length) {
			return null;
		}
		const before = doc.sliceString(range.from - 1, range.from);
		const after = doc.sliceString(range.to, range.to + 1);
		if (CODE_BLOCK_ENTER_PAIRS[before] === after) {
			const innerIndent = `${lineIndent}  `;
			return {
				changes: {
					from: range.from,
					to: range.to,
					insert: `\n${innerIndent}\n${lineIndent}`,
				},
				selection: EditorSelection.cursor(range.from + 1 + innerIndent.length),
				userEvent: "input",
				scrollIntoView: true,
			};
		}
		return null;
	}

	const beforeOnLine = doc.sliceString(line.from, range.from);
	const afterOnLine = doc.sliceString(range.to, line.to);

	// 1. Inside `$$|$$` -> `$$\n|\n$$`
	if (
		range.empty &&
		beforeOnLine.endsWith("$$") &&
		afterOnLine.startsWith("$$")
	) {
		return {
			changes: {
				from: range.from,
				to: range.to,
				insert: `\n${lineIndent}\n${lineIndent}`,
			},
			selection: EditorSelection.cursor(range.from + 1 + lineIndent.length),
			userEvent: "input",
			scrollIntoView: true,
		};
	}

	// 2. Inside ```` ```lang|``` ```` -> ```` ```lang\n|\n``` ````
	if (range.empty) {
		const openFenceMatch = beforeOnLine.match(INLINE_FENCE_OPEN_RE);
		if (openFenceMatch && INLINE_FENCE_CLOSE_RE.test(afterOnLine)) {
			const fenceIndent = openFenceMatch[1];
			return {
				changes: {
					from: range.from,
					to: range.to,
					insert: `\n${fenceIndent}\n${fenceIndent}`,
				},
				selection: EditorSelection.cursor(range.from + 1 + fenceIndent.length),
				userEvent: "input",
				scrollIntoView: true,
			};
		}
	}

	// 3. GFM table body row: add new blank row or remove empty row to exit.
	const tableRow = parseTableRow(line.text, line.from);
	if (tableRow && !tableRow.isSeparator) {
		const nextLineIsSeparator =
			line.number < doc.lines &&
			(parseTableRow(doc.line(line.number + 1).text)?.isSeparator ?? false);

		if (!nextLineIsSeparator) {
			if (tableRow.isEmpty) {
				return {
					changes: { from: line.from, to: line.to, insert: "" },
					selection: EditorSelection.cursor(line.from),
					userEvent: "input",
					scrollIntoView: true,
				};
			}

			const blankRow = makeBlankTableRow(
				tableRow.cells.length,
				tableRow.indent,
			);
			const newRowStart = line.to + 1;
			const firstCellCursor = newRowStart + tableRow.indent.length + 2;
			return {
				changes: { from: line.to, to: line.to, insert: `\n${blankRow}` },
				selection: EditorSelection.cursor(firstCellCursor),
				userEvent: "input",
				scrollIntoView: true,
			};
		}
	}

	// 4. Blockquote / Callout (including lists inside blockquotes).
	const quoteMatch = line.text.match(BLOCKQUOTE_LINE_RE);
	if (quoteMatch) {
		const rawQuotePrefix = quoteMatch[1];
		const rest = quoteMatch[2];
		const normalizedQuotePrefix = rawQuotePrefix.endsWith(" ")
			? rawQuotePrefix
			: `${rawQuotePrefix} `;
		const relFrom = range.from - line.from;
		if (relFrom < rawQuotePrefix.trimEnd().length) {
			return null;
		}

		if (rest.trim().length === 0) {
			return {
				changes: { from: line.from, to: line.to, insert: "" },
				selection: EditorSelection.cursor(line.from),
				userEvent: "input",
				scrollIntoView: true,
			};
		}

		// If the blockquote contains a list/task item, continue/exit that list cleanly.
		const nestedListSpec = handleBlockContinuation(
			rest,
			line.from + rawQuotePrefix.length,
			line.to,
			range.from,
			range.to,
			normalizedQuotePrefix,
		);
		if (nestedListSpec) {
			return nestedListSpec;
		}

		return {
			changes: {
				from: range.from,
				to: range.to,
				insert: `\n${normalizedQuotePrefix}`,
			},
			selection: EditorSelection.cursor(
				range.from + 1 + normalizedQuotePrefix.length,
			),
			userEvent: "input",
			scrollIntoView: true,
		};
	}

	// 5. Top-level Task / Bullet / Ordered list.
	return handleBlockContinuation(
		line.text,
		line.from,
		line.to,
		range.from,
		range.to,
		"",
	);
}

function findCurrentCellIndex(row: ParsedTableRow, relPos: number): number {
	const { pipeOffsets } = row;
	if (relPos <= pipeOffsets[0]) {
		return -1;
	}
	const lastPipe = pipeOffsets[pipeOffsets.length - 1];
	if (relPos > lastPipe) {
		return row.cells.length;
	}
	for (let k = 0; k < row.cells.length; k++) {
		if (relPos >= pipeOffsets[k] + 1 && relPos <= pipeOffsets[k + 1]) {
			return k;
		}
	}
	return 0;
}

/**
 * Pure handler for GFM table `Tab` (`"next"`) and `Shift-Tab` (`"prev"`).
 */
export function handleTableTab(
	state: EditorState,
	direction: "next" | "prev",
): TransactionSpec | null {
	if (state.selection.ranges.length !== 1) {
		return null;
	}
	const range = state.selection.main;
	const { doc } = state;
	const startLine = doc.lineAt(range.from);
	const endLine = doc.lineAt(range.to);
	if (startLine.number !== endLine.number) {
		return null;
	}
	if (isInsideFencedCodeBlock(doc, range.from)) {
		return null;
	}

	const row = parseTableRow(startLine.text, startLine.from);
	if (!row || row.isSeparator) {
		return null;
	}

	const relPos = range.head - startLine.from;
	const cellIndex = findCurrentCellIndex(row, relPos);

	if (direction === "next") {
		if (cellIndex < row.cells.length - 1) {
			const nextCell = row.cells[Math.max(0, cellIndex + 1)];
			return {
				selection: selectionForCell(nextCell),
				scrollIntoView: true,
			};
		}

		// Last cell on this row: jump to next non-separator table row, or append a new blank row.
		let nextLineNum = startLine.number + 1;
		let lastTableLineNum = startLine.number;
		while (nextLineNum <= doc.lines) {
			const nextLine = doc.line(nextLineNum);
			const nextRow = parseTableRow(nextLine.text, nextLine.from);
			if (!nextRow) {
				break;
			}
			if (nextRow.isSeparator) {
				lastTableLineNum = nextLineNum;
				nextLineNum++;
				continue;
			}
			return {
				selection: selectionForCell(nextRow.cells[0]),
				scrollIntoView: true,
			};
		}

		const anchorLine = doc.line(lastTableLineNum);
		const blankRow = makeBlankTableRow(row.cells.length, row.indent);
		const newRowStart = anchorLine.to + 1;
		const firstCellCursor = newRowStart + row.indent.length + 2;
		return {
			changes: {
				from: anchorLine.to,
				to: anchorLine.to,
				insert: `\n${blankRow}`,
			},
			selection: EditorSelection.cursor(firstCellCursor),
			userEvent: "input",
			scrollIntoView: true,
		};
	}

	// direction === "prev"
	if (cellIndex > 0) {
		const prevCell = row.cells[Math.min(row.cells.length - 1, cellIndex - 1)];
		return {
			selection: selectionForCell(prevCell),
			scrollIntoView: true,
		};
	}

	let prevLineNum = startLine.number - 1;
	while (prevLineNum >= 1) {
		const prevLine = doc.line(prevLineNum);
		const prevRow = parseTableRow(prevLine.text, prevLine.from);
		if (!prevRow) {
			break;
		}
		if (prevRow.isSeparator) {
			prevLineNum--;
			continue;
		}
		const lastCell = prevRow.cells[prevRow.cells.length - 1];
		return {
			selection: selectionForCell(lastCell),
			scrollIntoView: true,
		};
	}

	return {
		selection: selectionForCell(row.cells[0]),
		scrollIntoView: true,
	};
}

/**
 * Pure handler for Smart URL Paste over a non-empty text selection.
 */
export function handleSmartUrlPaste(
	state: EditorState,
	pastedText: string,
): TransactionSpec | null {
	const trimmedUrl = pastedText.trim();
	if (!URL_RE.test(trimmedUrl)) {
		return null;
	}

	const hasEligibleRange = state.selection.ranges.some((range) => {
		if (range.empty) {
			return false;
		}
		if (isInsideFencedCodeBlock(state.doc, range.from)) {
			return false;
		}
		return state.doc.sliceString(range.from, range.to).trim().length > 0;
	});

	if (!hasEligibleRange) {
		return null;
	}

	const transaction = state.changeByRange((range) => {
		if (range.empty || isInsideFencedCodeBlock(state.doc, range.from)) {
			return { range };
		}
		const selected = state.doc.sliceString(range.from, range.to);
		if (selected.trim().length === 0) {
			return { range };
		}
		const insert = `[${selected}](${trimmedUrl})`;
		return {
			changes: { from: range.from, to: range.to, insert },
			range: EditorSelection.cursor(range.from + insert.length),
		};
	});

	return {
		...transaction,
		userEvent: "input.paste",
		scrollIntoView: true,
	};
}

function hasClipboardImage(clipboardData: DataTransfer | null): boolean {
	if (!clipboardData) {
		return false;
	}
	if (clipboardData.items && clipboardData.items.length > 0) {
		for (const item of Array.from(clipboardData.items)) {
			if (item.kind === "file" && item.type.startsWith("image/")) {
				return true;
			}
		}
	}
	if (clipboardData.files && clipboardData.files.length > 0) {
		for (const file of Array.from(clipboardData.files)) {
			if (file.type.startsWith("image/")) {
				return true;
			}
		}
	}
	return false;
}

/**
 * Composable CodeMirror 6 extension providing Typora/Notion-grade Markdown
 * auto-closing, CJK & inline pairing, skip-over, paired Backspace, smart Enter,
 * GFM table Tab/Enter navigation, and smart URL paste.
 */
export function markdownSmartEditing(
	options?: MarkdownSmartEditingOptions,
): Extension {
	const inputHandler = EditorView.inputHandler.of((view, from, to, text) => {
		if (view.composing || view.state.readOnly) {
			return false;
		}
		const spec = handleSmartInput(view.state, from, to, text);
		if (!spec) {
			return false;
		}
		view.dispatch(spec);
		return true;
	});

	const smartKeymap = Prec.highest(
		keymap.of([
			{
				key: "Backspace",
				run: (view) => {
					if (view.composing || view.state.readOnly) {
						return false;
					}
					const spec = handlePairedBackspace(view.state);
					if (!spec) {
						return false;
					}
					view.dispatch(spec);
					return true;
				},
			},
			{
				key: "Enter",
				run: (view) => {
					if (
						view.composing ||
						view.state.readOnly ||
						options?.isSlashMenuOpen?.()
					) {
						return false;
					}
					const spec = handleSmartEnter(view.state);
					if (!spec) {
						return false;
					}
					view.dispatch(spec);
					return true;
				},
			},
			{
				key: "Tab",
				run: (view) => {
					if (
						view.composing ||
						view.state.readOnly ||
						options?.isSlashMenuOpen?.()
					) {
						return false;
					}
					const spec = handleTableTab(view.state, "next");
					if (!spec) {
						return false;
					}
					view.dispatch(spec);
					return true;
				},
			},
			{
				key: "Shift-Tab",
				run: (view) => {
					if (
						view.composing ||
						view.state.readOnly ||
						options?.isSlashMenuOpen?.()
					) {
						return false;
					}
					const spec = handleTableTab(view.state, "prev");
					if (!spec) {
						return false;
					}
					view.dispatch(spec);
					return true;
				},
			},
		]),
	);

	const pasteHandler = EditorView.domEventHandlers({
		paste(event, view) {
			if (view.composing || view.state.readOnly || event.defaultPrevented) {
				return false;
			}
			if (hasClipboardImage(event.clipboardData)) {
				return false;
			}
			const text = event.clipboardData?.getData("text/plain") ?? "";
			const spec = handleSmartUrlPaste(view.state, text);
			if (!spec) {
				return false;
			}
			event.preventDefault();
			view.dispatch(spec);
			return true;
		},
	});

	return [inputHandler, smartKeymap, pasteHandler];
}
