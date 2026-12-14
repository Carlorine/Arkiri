import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

const HEADING_PREFIX_RE = /^(#{1,6})\s+/;
const LIST_LINE_RE = /^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/;
const TASK_LINE_RE = /^\s*[-*+]\s+\[[ xX]\]\s*/;
const URL_RE = /^https?:\/\/\S+$/;

export interface ReplaceRange {
	from: number;
	to: number;
}

/**
 * Toggle symmetric inline Markdown markers (e.g. `**`, `*`, `` ` ``) around
 * the active selection, or insert a placeholder when the selection is empty.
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
				!isDoubleAsteriskConflict(doc, range.from, range.to, marker)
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
			!isDoubleAsteriskConflict(doc, range.from, range.to, marker)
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
				marker === "*" &&
				selected.startsWith("**") &&
				selected.endsWith("**") &&
				!(selected.startsWith("***") && selected.endsWith("***"))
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
 * Prevent toggling single `*` (italic) from mistakenly unwrapping `**bold**`
 * while still allowing `***bold italic***` to unwrap cleanly to `**bold**`.
 */
function isDoubleAsteriskConflict(
	doc: EditorView["state"]["doc"],
	from: number,
	to: number,
	marker: string,
): boolean {
	if (marker !== "*") {
		return false;
	}
	const prev2 = from >= 2 ? doc.sliceString(from - 2, from) : "";
	const next2 = to + 2 <= doc.length ? doc.sliceString(to, to + 2) : "";
	const prev3 = from >= 3 ? doc.sliceString(from - 3, from) : "";
	const next3 = to + 3 <= doc.length ? doc.sliceString(to, to + 3) : "";
	return (
		prev2 === "**" && next2 === "**" && !(prev3 === "***" && next3 === "***")
	);
}

/**
 * Insert or wrap a standard Markdown link `[text](https://)`.
 * - Selected text -> `[selected](https://)` with `https://` selected.
 * - Selected URL -> `[link text](<url>)` with `link text` selected.
 * - Empty selection -> `[link text](https://)` with `link text` selected.
 */
export function insertLink(view: EditorView): boolean {
	const { state } = view;
	const defaultUrl = "https://";
	const defaultText = "link text";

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
 * Insert a fenced code block (with optional language and Expressive Code `title`)
 * and place the cursor inside the block body.
 */
export function insertCodeBlock(
	view: EditorView,
	lang = "ts",
	title?: string,
): boolean {
	const fenceHeader = title
		? `\`\`\`${lang} title="${title}"`
		: `\`\`\`${lang}`;
	const template = `${fenceHeader}\n\n\`\`\``;
	return insertBlockTemplate(view, template, fenceHeader.length + 1);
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
	const { state } = view;
	const doc = state.doc;
	const target = replaceRange ?? state.selection.main;
	const startLine = doc.lineAt(target.from);
	const endLine = doc.lineAt(target.to);

	const beforeOnLine = doc.sliceString(startLine.from, target.from);
	const afterOnLine = doc.sliceString(target.to, endLine.to);

	const isTaskTemplate = TASK_LINE_RE.test(template);

	let prefix = "";
	if (beforeOnLine.trim().length > 0) {
		prefix = isTaskTemplate ? "\n" : "\n\n";
	} else if (startLine.number > 1) {
		const prevLine = doc.line(startLine.number - 1);
		if (prevLine.text.trim().length > 0) {
			if (!(isTaskTemplate && LIST_LINE_RE.test(prevLine.text))) {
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
			if (!(isTaskTemplate && LIST_LINE_RE.test(nextLine.text))) {
				suffix = "\n";
			}
		}
	}

	const insert = `${prefix}${template}${suffix}`;
	const clampedOffset =
		cursorOffset === undefined
			? template.length
			: Math.max(0, Math.min(cursorOffset, template.length));
	const cursorPos = target.from + prefix.length + clampedOffset;

	view.dispatch({
		changes: { from: target.from, to: target.to, insert },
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
