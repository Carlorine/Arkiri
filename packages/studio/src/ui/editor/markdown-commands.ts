import { EditorSelection, type Line } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

const HEADING_PREFIX_RE = /^(#{1,6})\s+/;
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

export interface ReplaceRange {
	from: number;
	to: number;
}

export type CalloutType = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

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
 * Toggle symmetric inline Markdown markers (e.g. `**`, `*`, `~~`, `` ` ``, `$`)
 * around the active selection, or insert a placeholder when the selection is empty.
 */
export function toggleWrap(
	view: EditorView,
	marker: string,
	placeholder: string,
): boolean {
	const { state } = view;
	const markerLen = marker.length;

	const transaction = state.changeByRange((range) => {
		const doc = state.doc;
		const selected = doc.sliceString(range.from, range.to);

		if (range.empty) {
			const before =
				range.from >= markerLen
					? doc.sliceString(range.from - markerLen, range.from)
					: "";
			const after =
				range.to + markerLen <= doc.length
					? doc.sliceString(range.to, range.to + markerLen)
					: "";

			if (
				before === marker &&
				after === marker &&
				!isDoubleMarkerConflict(doc, range.from, range.to, marker)
			) {
				return {
					changes: {
						from: range.from - markerLen,
						to: range.to + markerLen,
						insert: "",
					},
					range: EditorSelection.cursor(range.from - markerLen),
				};
			}

			const insert = `${marker}${placeholder}${marker}`;
			const anchor = range.from + markerLen;
			return {
				changes: { from: range.from, to: range.to, insert },
				range: EditorSelection.range(anchor, anchor + placeholder.length),
			};
		}

		// Case 1: markers wrap immediately outside the selection.
		const hasBefore =
			range.from >= markerLen &&
			doc.sliceString(range.from - markerLen, range.from) === marker;
		const hasAfter =
			range.to + markerLen <= doc.length &&
			doc.sliceString(range.to, range.to + markerLen) === marker;

		if (
			hasBefore &&
			hasAfter &&
			!isDoubleMarkerConflict(doc, range.from, range.to, marker)
		) {
			return {
				changes: [
					{ from: range.from - markerLen, to: range.from, insert: "" },
					{ from: range.to, to: range.to + markerLen, insert: "" },
				],
				range: EditorSelection.range(
					range.from - markerLen,
					range.to - markerLen,
				),
			};
		}

		// Case 2: markers are included inside the selection.
		if (
			selected.length >= markerLen * 2 &&
			selected.startsWith(marker) &&
			selected.endsWith(marker) &&
			!(
				(marker === "*" || marker === "$") &&
				selected.startsWith(marker + marker) &&
				selected.endsWith(marker + marker) &&
				!(
					selected.startsWith(marker + marker + marker) &&
					selected.endsWith(marker + marker + marker)
				)
			)
		) {
			const inner = selected.slice(markerLen, selected.length - markerLen);
			return {
				changes: { from: range.from, to: range.to, insert: inner },
				range: EditorSelection.range(range.from, range.from + inner.length),
			};
		}

		// Case 3: wrap the selected text.
		const wrapped = `${marker}${selected}${marker}`;
		return {
			changes: { from: range.from, to: range.to, insert: wrapped },
			range: EditorSelection.range(
				range.from + markerLen,
				range.from + markerLen + selected.length,
			),
		};
	});

	view.dispatch(transaction);
	return true;
}

/**
 * Prevent toggling single `*` (italic) or `$` (inline math) from mistakenly
 * unwrapping `**bold**` or `$$math$$`, while still allowing triple markers
 * (e.g. `***bold italic***`) to unwrap cleanly.
 */
function isDoubleMarkerConflict(
	doc: EditorView["state"]["doc"],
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
 * Toggle GFM strikethrough (`~~...~~`) on the active selection.
 */
export function toggleStrikethrough(view: EditorView): boolean {
	return toggleWrap(view, "~~", "strikethrough");
}

/**
 * Toggle KaTeX inline math (`$...$`) on the active selection, or insert `$x$`
 * at `replaceRange` when triggered from the slash menu.
 */
export function toggleInlineMath(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	if (replaceRange) {
		const placeholder = "x";
		const insert = `$${placeholder}$`;
		const anchor = replaceRange.from + 1;
		view.dispatch({
			changes: { from: replaceRange.from, to: replaceRange.to, insert },
			selection: EditorSelection.range(anchor, anchor + placeholder.length),
			scrollIntoView: true,
		});
		return true;
	}
	return toggleWrap(view, "$", "x");
}

/**
 * Insert or wrap a standard Markdown link `[text](https://)`.
 * - Selected text -> `[selected](https://)` with `https://` selected.
 * - Selected URL -> `[link text](<url>)` with `link text` selected.
 * - Empty selection or `replaceRange` -> `[link text](https://)` with `link text` selected.
 */
export function insertLink(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	const defaultUrl = "https://";
	const defaultText = "link text";

	if (replaceRange) {
		const insert = `[${defaultText}](${defaultUrl})`;
		view.dispatch({
			changes: { from: replaceRange.from, to: replaceRange.to, insert },
			selection: EditorSelection.range(
				replaceRange.from + 1,
				replaceRange.from + 1 + defaultText.length,
			),
			scrollIntoView: true,
		});
		return true;
	}

	const { state } = view;
	const transaction = state.changeByRange((range) => {
		const selected = state.doc.sliceString(range.from, range.to);

		if (range.empty) {
			const insert = `[${defaultText}](${defaultUrl})`;
			return {
				changes: { from: range.from, to: range.to, insert },
				range: EditorSelection.range(
					range.from + 1,
					range.from + 1 + defaultText.length,
				),
			};
		}

		if (URL_RE.test(selected.trim())) {
			const url = selected.trim();
			const insert = `[${defaultText}](${url})`;
			return {
				changes: { from: range.from, to: range.to, insert },
				range: EditorSelection.range(
					range.from + 1,
					range.from + 1 + defaultText.length,
				),
			};
		}

		const insert = `[${selected}](${defaultUrl})`;
		const urlStart = range.from + 1 + selected.length + 2;
		return {
			changes: { from: range.from, to: range.to, insert },
			range: EditorSelection.range(urlStart, urlStart + defaultUrl.length),
		};
	});

	view.dispatch(transaction);
	return true;
}

/**
 * Set or toggle a Markdown ATX heading (`#`..`####`) on the selected line(s).
 */
export function setHeadingLevel(
	view: EditorView,
	level: 1 | 2 | 3 | 4,
): boolean {
	const { state } = view;
	const targetPrefix = `${"#".repeat(level)} `;
	const seenLines = new Set<number>();
	const changes: Array<{ from: number; to: number; insert: string }> = [];

	for (const range of state.selection.ranges) {
		const startLine = state.doc.lineAt(range.from);
		const endLine = state.doc.lineAt(range.to);

		for (let lineNum = startLine.number; lineNum <= endLine.number; lineNum++) {
			if (seenLines.has(lineNum)) {
				continue;
			}
			seenLines.add(lineNum);

			const line = state.doc.line(lineNum);
			const match = line.text.match(HEADING_PREFIX_RE);
			if (match) {
				const existingLevel = match[1].length;
				const matchLen = match[0].length;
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
			} else {
				changes.push({
					from: line.from,
					to: line.from,
					insert: targetPrefix,
				});
			}
		}
	}

	if (changes.length > 0) {
		view.dispatch({ changes });
	}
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
 */
export function toggleBlockquote(view: EditorView): boolean {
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
 * converting bullet or task list items when present.
 */
export function toggleOrderedList(view: EditorView): boolean {
	const lines = collectSelectedLines(view);
	const allOrdered = lines.every((line) => ORDERED_PREFIX_RE.test(line.text));
	const changes: Array<{ from: number; to: number; insert: string }> = [];

	let itemNumber = 1;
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

		const nextPrefix = `${itemNumber}. `;
		itemNumber += 1;

		const taskMatch = line.text.match(TASK_PREFIX_RE);
		if (taskMatch) {
			const indentLen = taskMatch[1].length;
			changes.push({
				from: line.from + indentLen,
				to: line.from + taskMatch[0].length,
				insert: nextPrefix,
			});
			continue;
		}

		const orderedMatch = line.text.match(ORDERED_PREFIX_RE);
		if (orderedMatch) {
			const indentLen = orderedMatch[1].length;
			changes.push({
				from: line.from + indentLen,
				to: line.from + orderedMatch[0].length,
				insert: nextPrefix,
			});
			continue;
		}

		const bulletMatch = line.text.match(BULLET_PREFIX_RE);
		if (bulletMatch) {
			const indentLen = bulletMatch[1].length;
			changes.push({
				from: line.from + indentLen,
				to: line.from + bulletMatch[0].length,
				insert: nextPrefix,
			});
			continue;
		}

		const indentLen = line.text.match(/^\s*/)?.[0].length ?? 0;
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

/**
 * Insert a fenced code block (with optional language and Expressive Code `title`)
 * and place the cursor inside the block body.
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
	const template = `${fenceHeader}\n\n\`\`\``;
	return insertBlockTemplate(
		view,
		template,
		fenceHeader.length + 1,
		replaceRange,
	);
}

/**
 * Insert a KaTeX display math block (`$$\n\n$$`) with the cursor inside.
 */
export function insertMathBlock(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	return insertBlockTemplate(view, "$$\n\n$$", 3, replaceRange);
}

/**
 * Insert a horizontal rule divider (`---`).
 */
export function insertDivider(
	view: EditorView,
	replaceRange?: ReplaceRange,
): boolean {
	return insertBlockTemplate(view, "---", 3, replaceRange);
}

/**
 * Insert a clean GFM Markdown table (default 3×2) and place the cursor in cell 1.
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

	return insertBlockTemplate(view, tableLines.join("\n"), 2, replaceRange);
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
 * Insert a standard GitHub-style alert/callout block (`> [!TYPE]\n> `).
 */
export function insertCallout(
	view: EditorView,
	type: CalloutType,
	replaceRange?: ReplaceRange,
): boolean {
	const template = `> [!${type}]\n> `;
	return insertBlockTemplate(view, template, template.length, replaceRange);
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
