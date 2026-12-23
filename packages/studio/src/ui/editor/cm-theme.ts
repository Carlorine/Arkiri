import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

export type StudioThemeMode = "light" | "dark";
export type StudioEditorViewMode = "source" | "live";

interface CodePalette {
	readonly keyword: string;
	readonly string: string;
	readonly number: string;
	readonly comment: string;
	readonly fn: string;
	readonly type: string;
	readonly property: string;
	readonly operator: string;
	readonly tag: string;
	readonly mdHeading: string;
	readonly mdStrong: string;
	readonly mdEmphasis: string;
	readonly mdCode: string;
	readonly mdLink: string;
}

const LIGHT_CODE_PALETTE: CodePalette = {
	keyword: "#9a3412",
	string: "#15803d",
	number: "#1d4ed8",
	comment: "#9b9a97",
	fn: "#6d28d9",
	type: "#0f766e",
	property: "#0369a1",
	operator: "#57534e",
	tag: "#be123c",
	mdHeading: "#1d4ed8",
	mdStrong: "#9a3412",
	mdEmphasis: "#6d28d9",
	mdCode: "#0f766e",
	mdLink: "#0369a1",
};

const DARK_CODE_PALETTE: CodePalette = {
	keyword: "#f28b66",
	string: "#7ec699",
	number: "#7cb7ff",
	comment: "#73726f",
	fn: "#c4a7ff",
	type: "#67d5c6",
	property: "#79c0ff",
	operator: "#a8a29e",
	tag: "#f472b6",
	mdHeading: "#7cb7ff",
	mdStrong: "#f28b66",
	mdEmphasis: "#c4a7ff",
	mdCode: "#67d5c6",
	mdLink: "#79c0ff",
};

function createSharedCodeHighlightSpecs(palette: CodePalette) {
	return [
		{
			tag: [tags.keyword, tags.modifier, tags.controlKeyword],
			color: palette.keyword,
		},
		{
			tag: [tags.string, tags.special(tags.string), tags.regexp],
			color: palette.string,
		},
		{
			tag: [tags.number, tags.bool, tags.null, tags.atom],
			color: palette.number,
		},
		{
			tag: [tags.comment, tags.lineComment, tags.blockComment],
			color: palette.comment,
			fontStyle: "italic",
		},
		{
			tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
			color: palette.fn,
		},
		{
			tag: [tags.typeName, tags.className, tags.namespace],
			color: palette.type,
		},
		{
			tag: [tags.propertyName, tags.attributeName],
			color: palette.property,
		},
		{
			tag: [tags.operator, tags.punctuation],
			color: palette.operator,
		},
		{
			tag: tags.tagName,
			color: palette.tag,
		},
	];
}

/**
 * Pure Source Mode highlight style:
 * Strictly color-based syntax highlighting on a uniform monospace grid.
 * No enlarged headings, no strikethrough decorations, no code pills, no link underlines.
 */
function createSourceHighlightStyle(mode: StudioThemeMode): HighlightStyle {
	const palette = mode === "dark" ? DARK_CODE_PALETTE : LIGHT_CODE_PALETTE;

	return HighlightStyle.define([
		{
			tag: [
				tags.heading1,
				tags.heading2,
				tags.heading3,
				tags.heading4,
				tags.heading5,
				tags.heading6,
			],
			color: palette.mdHeading,
		},
		{
			tag: [tags.processingInstruction, tags.meta, tags.contentSeparator],
			color: "var(--st-text-faint)",
			fontWeight: "400",
		},
		{
			tag: tags.strong,
			color: palette.mdStrong,
		},
		{
			tag: tags.emphasis,
			color: palette.mdEmphasis,
		},
		{
			tag: tags.strikethrough,
			color: "var(--st-text-muted)",
		},
		{
			tag: tags.quote,
			color: "var(--st-text-muted)",
		},
		{
			tag: [tags.link, tags.url],
			color: palette.mdLink,
		},
		{
			tag: tags.monospace,
			color: palette.mdCode,
		},
		{
			tag: tags.labelName,
			color: "var(--st-text-muted)",
		},
		...createSharedCodeHighlightSpecs(palette),
	]);
}

/**
 * Live Preview Mode highlight style:
 * Editorial prose typography for Markdown paired with full code syntax coloring.
 * Inline code pill backgrounds are handled specifically on InlineCode spans in
 * `live-preview.ts` so fenced code blocks stay clean without per-token boxes.
 */
function createLiveHighlightStyle(mode: StudioThemeMode): HighlightStyle {
	const palette = mode === "dark" ? DARK_CODE_PALETTE : LIGHT_CODE_PALETTE;

	return HighlightStyle.define([
		{
			tag: tags.heading1,
			fontSize: "1.65em",
			fontWeight: "700",
			lineHeight: "1.35",
			letterSpacing: "-0.02em",
			color: "var(--st-text)",
		},
		{
			tag: tags.heading2,
			fontSize: "1.35em",
			fontWeight: "650",
			lineHeight: "1.4",
			letterSpacing: "-0.015em",
			color: "var(--st-text)",
		},
		{
			tag: tags.heading3,
			fontSize: "1.16em",
			fontWeight: "600",
			lineHeight: "1.45",
			color: "var(--st-text)",
		},
		{
			tag: [tags.heading4, tags.heading5, tags.heading6],
			fontSize: "1.04em",
			fontWeight: "600",
			color: "var(--st-text)",
		},
		{
			tag: [tags.processingInstruction, tags.meta, tags.contentSeparator],
			color: "var(--st-text-faint)",
			fontWeight: "400",
		},
		{
			tag: tags.strong,
			fontWeight: "650",
			color: "var(--st-text)",
		},
		{
			tag: tags.emphasis,
			fontStyle: "italic",
		},
		{
			tag: tags.strikethrough,
			textDecoration: "line-through",
			color: "var(--st-text-muted)",
		},
		{
			tag: tags.quote,
			color: "var(--st-text-muted)",
		},
		{
			tag: [tags.link, tags.url],
			color: "var(--st-accent)",
		},
		{
			tag: tags.monospace,
			fontFamily: "var(--st-font-mono)",
			fontSize: "0.9em",
		},
		{
			tag: tags.labelName,
			fontFamily: "var(--st-font-mono)",
			fontSize: "0.86em",
			color: "var(--st-text-muted)",
		},
		...createSharedCodeHighlightSpecs(palette),
	]);
}

function createStudioEditorChrome(
	mode: StudioThemeMode,
	viewMode: StudioEditorViewMode,
): Extension {
	const isSource = viewMode === "source";

	return EditorView.theme(
		{
			"&": {
				backgroundColor: "transparent",
				color: "var(--st-text)",
				fontFamily: isSource ? "var(--st-font-mono)" : "var(--st-font-sans)",
				fontSize: isSource ? "14px" : "15px",
				lineHeight: isSource ? "1.7" : "1.75",
			},
			"&.cm-focused": {
				outline: "none",
			},
			".cm-scroller": {
				fontFamily: "inherit",
				lineHeight: "inherit",
				overflowX: "hidden",
			},
			".cm-content": {
				padding: "16px 0 180px",
				caretColor: "var(--st-text)",
				minHeight: "420px",
			},
			".cm-line": {
				padding: isSource ? "1px 2px" : "2px 4px",
				minHeight: isSource ? "auto" : "28px",
			},
			".cm-activeLine": {
				backgroundColor: isSource
					? mode === "dark"
						? "rgba(255, 255, 255, 0.025)"
						: "rgba(55, 53, 47, 0.025)"
					: mode === "dark"
						? "rgba(255, 255, 255, 0.045)"
						: "rgba(55, 53, 47, 0.045)",
				borderRadius: "var(--st-radius-sm)",
			},
			".cm-cursor, .cm-dropCursor": {
				borderLeftColor: "var(--st-text)",
				borderLeftWidth: "1.5px",
			},
			"&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
				{
					backgroundColor: "var(--st-accent-soft)",
				},
			".cm-selectionMatch": {
				backgroundColor: "var(--st-bg-active)",
				borderRadius: "2px",
			},
			".cm-matchingBracket": {
				backgroundColor: "var(--st-bg-active)",
				outline: "1px solid var(--st-border-strong)",
				borderRadius: "2px",
			},
			".cm-placeholder": {
				color: "var(--st-text-faint)",
				fontStyle: "normal",
				fontFamily: "var(--st-font-sans)",
			},
			".cm-gutters": {
				backgroundColor: "transparent",
				border: "none",
				color: "var(--st-text-faint)",
			},
		},
		{ dark: mode === "dark" },
	);
}

/**
 * Build the CodeMirror 6 theme + Markdown/code highlight extension for either:
 * - `"source"`: strictly uniform monospace raw Markdown source view
 * - `"live"`: editorial typography paired with Obsidian-style Live Preview
 */
export function createStudioEditorTheme(
	mode: StudioThemeMode,
	viewMode: StudioEditorViewMode = "source",
): Extension {
	const highlight =
		viewMode === "live"
			? createLiveHighlightStyle(mode)
			: createSourceHighlightStyle(mode);

	return [
		createStudioEditorChrome(mode, viewMode),
		syntaxHighlighting(highlight),
		EditorView.lineWrapping,
	];
}
