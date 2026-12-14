import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

export type StudioThemeMode = "light" | "dark";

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
};

function createStudioHighlightStyle(mode: StudioThemeMode): HighlightStyle {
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
			textDecoration: "underline",
			textUnderlineOffset: "2px",
		},
		{
			tag: tags.monospace,
			fontFamily: "var(--st-font-mono)",
			fontSize: "0.89em",
			backgroundColor: "var(--st-bg-subtle)",
			borderRadius: "var(--st-radius-sm)",
		},
		{
			tag: tags.labelName,
			fontFamily: "var(--st-font-mono)",
			fontSize: "0.86em",
			color: "var(--st-text-muted)",
		},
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
	]);
}

function createStudioEditorChrome(mode: StudioThemeMode): Extension {
	return EditorView.theme(
		{
			"&": {
				backgroundColor: "transparent",
				color: "var(--st-text)",
				fontFamily: "var(--st-font-sans)",
				fontSize: "15px",
				lineHeight: "1.75",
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
				padding: "1px 2px",
			},
			".cm-activeLine": {
				backgroundColor:
					mode === "dark"
						? "rgba(255, 255, 255, 0.025)"
						: "rgba(55, 53, 47, 0.025)",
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
 * Build the complete Notion-minimalist CodeMirror 6 theme + Markdown/code highlight extension.
 */
export function createStudioEditorTheme(mode: StudioThemeMode): Extension {
	return [
		createStudioEditorChrome(mode),
		syntaxHighlighting(createStudioHighlightStyle(mode)),
		EditorView.lineWrapping,
	];
}
