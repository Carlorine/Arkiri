import type { EditorState } from "@codemirror/state";

export type SlashCommandGroup = "Callout" | "Blocks" | "Lists" | "Media";

export interface SlashCommandItem {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly badge: string;
	readonly group: SlashCommandGroup;
	readonly aliases: readonly string[];
	readonly action: "insert" | "upload-image";
	readonly template?: string;
	readonly cursorOffset?: number;
}

export interface SlashQueryMatch {
	readonly from: number;
	readonly to: number;
	readonly query: string;
}

const CODE_BLOCK_HEADER = '```ts title="filename.ts"';
const TABLE_TEMPLATE = [
	"| Column 1 | Column 2 | Column 3 |",
	"| --- | --- | --- |",
	"|  |  |  |",
	"|  |  |  |",
].join("\n");

export const SLASH_COMMANDS: readonly SlashCommandItem[] = [
	{
		id: "note",
		label: "Note",
		description: "Insert a GitHub-style note callout",
		badge: "i",
		group: "Callout",
		aliases: ["note", "callout", "admonition", "info", "notice"],
		action: "insert",
		template: "> [!NOTE]\n> ",
		cursorOffset: "> [!NOTE]\n> ".length,
	},
	{
		id: "tip",
		label: "Tip",
		description: "Insert a helpful tip callout",
		badge: "T",
		group: "Callout",
		aliases: ["tip", "hint", "callout", "admonition"],
		action: "insert",
		template: "> [!TIP]\n> ",
		cursorOffset: "> [!TIP]\n> ".length,
	},
	{
		id: "important",
		label: "Important",
		description: "Highlight key information",
		badge: "!",
		group: "Callout",
		aliases: ["important", "key", "callout", "admonition"],
		action: "insert",
		template: "> [!IMPORTANT]\n> ",
		cursorOffset: "> [!IMPORTANT]\n> ".length,
	},
	{
		id: "warning",
		label: "Warning",
		description: "Insert a warning callout",
		badge: "W",
		group: "Callout",
		aliases: ["warning", "warn", "alert", "callout", "admonition"],
		action: "insert",
		template: "> [!WARNING]\n> ",
		cursorOffset: "> [!WARNING]\n> ".length,
	},
	{
		id: "caution",
		label: "Caution",
		description: "Insert a critical caution callout",
		badge: "C",
		group: "Callout",
		aliases: ["caution", "danger", "callout", "admonition"],
		action: "insert",
		template: "> [!CAUTION]\n> ",
		cursorOffset: "> [!CAUTION]\n> ".length,
	},
	{
		id: "code",
		label: "Code Block",
		description: 'Fenced block with language & title="filename.ts"',
		badge: "</>",
		group: "Blocks",
		aliases: ["code", "codeblock", "fence", "snippet", "pre", "ts"],
		action: "insert",
		template: `${CODE_BLOCK_HEADER}\n\n\`\`\``,
		cursorOffset: CODE_BLOCK_HEADER.length + 1,
	},
	{
		id: "math",
		label: "Math Block",
		description: "KaTeX display math block ($$ ... $$)",
		badge: "fx",
		group: "Blocks",
		aliases: ["math", "katex", "latex", "formula", "equation", "tex"],
		action: "insert",
		template: "$$\n\n$$",
		cursorOffset: 3,
	},
	{
		id: "table",
		label: "Table",
		description: "Insert a 3×2 GFM Markdown table",
		badge: "[]",
		group: "Blocks",
		aliases: ["table", "grid", "gfm", "columns", "matrix"],
		action: "insert",
		template: TABLE_TEMPLATE,
		cursorOffset: 2,
	},
	{
		id: "task",
		label: "Task List",
		description: "Insert a checkbox task item",
		badge: "[x]",
		group: "Lists",
		aliases: ["task", "todo", "checkbox", "checklist", "list"],
		action: "insert",
		template: "- [ ] ",
		cursorOffset: 6,
	},
	{
		id: "divider",
		label: "Divider",
		description: "Insert a horizontal section divider (---)",
		badge: "---",
		group: "Blocks",
		aliases: ["divider", "hr", "rule", "line", "separator"],
		action: "insert",
		template: "---",
		cursorOffset: 3,
	},
	{
		id: "image",
		label: "Image",
		description: "Upload an image and insert ![alt](url)",
		badge: "IMG",
		group: "Media",
		aliases: ["image", "img", "photo", "picture", "upload", "media"],
		action: "upload-image",
	},
];

const SLASH_LINE_RE = /^(\s*)\/([a-zA-Z0-9_-]*)$/;

/**
 * Detect whether the primary cursor sits inside a line-start `/query` trigger.
 */
export function detectSlashQuery(state: EditorState): SlashQueryMatch | null {
	const selection = state.selection.main;
	if (!selection.empty) {
		return null;
	}

	const line = state.doc.lineAt(selection.head);
	const beforeCursor = state.doc.sliceString(line.from, selection.head);
	const match = beforeCursor.match(SLASH_LINE_RE);
	if (!match) {
		return null;
	}

	const leadingWhitespace = match[1];
	const query = match[2];

	return {
		from: line.from + leadingWhitespace.length,
		to: selection.head,
		query,
	};
}

/**
 * Filter slash commands by keyword across id, label, aliases, and description,
 * prioritizing exact and prefix matches.
 */
export function filterSlashCommands(query: string): SlashCommandItem[] {
	const normalized = query.trim().toLowerCase();
	if (!normalized) {
		return [...SLASH_COMMANDS];
	}

	const scored: Array<{ item: SlashCommandItem; score: number }> = [];

	for (const item of SLASH_COMMANDS) {
		const id = item.id.toLowerCase();
		const label = item.label.toLowerCase();
		const desc = item.description.toLowerCase();

		let score = 0;
		if (id === normalized || label === normalized) {
			score = 100;
		} else if (id.startsWith(normalized) || label.startsWith(normalized)) {
			score = 80;
		} else if (item.aliases.some((alias) => alias === normalized)) {
			score = 75;
		} else if (item.aliases.some((alias) => alias.startsWith(normalized))) {
			score = 60;
		} else if (
			id.includes(normalized) ||
			label.includes(normalized) ||
			item.aliases.some((alias) => alias.includes(normalized))
		) {
			score = 40;
		} else if (desc.includes(normalized)) {
			score = 20;
		}

		if (score > 0) {
			scored.push({ item, score });
		}
	}

	scored.sort((a, b) => b.score - a.score);
	return scored.map((entry) => entry.item);
}
