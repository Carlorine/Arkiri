import type { EditorState } from "@codemirror/state";

export type SlashCommandGroup =
	| "Basic"
	| "Lists"
	| "Callout"
	| "Code & Math"
	| "Blocks"
	| "Media"
	| "View";

export const SLASH_GROUP_ORDER: readonly SlashCommandGroup[] = [
	"Basic",
	"Lists",
	"Callout",
	"Code & Math",
	"Blocks",
	"Media",
	"View",
];

export type SlashDynamicCommandId =
	| "footnote"
	| "today"
	| "link"
	| "inline-math"
	| "image-url"
	| "details"
	| "table-2x2"
	| "table-3x2"
	| "view-live"
	| "view-source";

export interface SlashCommandItem {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly badge: string;
	readonly group: SlashCommandGroup;
	readonly aliases: readonly string[];
	readonly shortcut?: string;
	readonly action: "insert" | "upload-image" | "command";
	readonly commandId?: SlashDynamicCommandId;
	readonly template?: string;
	readonly cursorOffset?: number;
}

export interface SlashQueryMatch {
	readonly from: number;
	readonly to: number;
	readonly query: string;
}

export type EditorShortcutGroup = "Inline" | "Structure" | "Blocks & Editing";

export interface EditorShortcutItem {
	readonly keys: string;
	readonly label: string;
	readonly group: EditorShortcutGroup;
}

const CODE_BLOCK_HEADER = '```ts title="filename.ts"';
const DIFF_BLOCK_HEADER = "```diff";
const COLLAPSE_BLOCK_HEADER = "```ts collapse={1-5}";
const TERMINAL_BLOCK_HEADER = "```bash";

export const SLASH_COMMANDS: readonly SlashCommandItem[] = [
	// Basic
	{
		id: "h1",
		label: "Heading 1",
		description: "Large section heading (# )",
		badge: "H1",
		group: "Basic",
		shortcut: "Mod+1",
		aliases: [
			"h1",
			"heading",
			"heading1",
			"title",
			"标题",
			"标题1",
			"一级标题",
		],
		action: "insert",
		template: "# ",
		cursorOffset: 2,
	},
	{
		id: "h2",
		label: "Heading 2",
		description: "Medium section heading (## )",
		badge: "H2",
		group: "Basic",
		shortcut: "Mod+2",
		aliases: [
			"h2",
			"heading",
			"heading2",
			"subtitle",
			"标题",
			"标题2",
			"二级标题",
		],
		action: "insert",
		template: "## ",
		cursorOffset: 3,
	},
	{
		id: "h3",
		label: "Heading 3",
		description: "Small subsection heading (### )",
		badge: "H3",
		group: "Basic",
		shortcut: "Mod+3",
		aliases: ["h3", "heading", "heading3", "标题", "标题3", "三级标题"],
		action: "insert",
		template: "### ",
		cursorOffset: 4,
	},
	{
		id: "h4",
		label: "Heading 4",
		description: "Minor heading (#### )",
		badge: "H4",
		group: "Basic",
		shortcut: "Mod+4",
		aliases: ["h4", "heading", "heading4", "标题", "标题4", "四级标题"],
		action: "insert",
		template: "#### ",
		cursorOffset: 5,
	},
	{
		id: "quote",
		label: "Quote",
		description: "Insert a blockquote (> )",
		badge: ">",
		group: "Basic",
		shortcut: "Mod+Shift+Q",
		aliases: ["quote", "blockquote", "cite", "引用", "引文"],
		action: "insert",
		template: "> ",
		cursorOffset: 2,
	},
	{
		id: "divider",
		label: "Divider",
		description: "Insert a horizontal section divider (---)",
		badge: "---",
		group: "Basic",
		shortcut: "Mod+Shift+H",
		aliases: ["divider", "hr", "rule", "line", "separator", "分割线", "分隔线"],
		action: "insert",
		template: "---",
		cursorOffset: 3,
	},
	{
		id: "link",
		label: "Link",
		description: "Insert a Markdown link [text](https://)",
		badge: "[]()",
		group: "Basic",
		shortcut: "Mod+K",
		aliases: ["link", "url", "href", "anchor", "链接", "超链接"],
		action: "command",
		commandId: "link",
	},
	{
		id: "footnote",
		label: "Footnote",
		description: "Insert [^n] reference and append definition",
		badge: "[^1]",
		group: "Basic",
		aliases: ["footnote", "fn", "ref", "reference", "脚注", "注释"],
		action: "command",
		commandId: "footnote",
	},
	{
		id: "today",
		label: "Today's Date",
		description: "Insert current local date (YYYY-MM-DD)",
		badge: "DATE",
		group: "Basic",
		aliases: ["today", "date", "now", "ymd", "今天", "日期", "今日"],
		action: "command",
		commandId: "today",
	},

	// Lists
	{
		id: "bullet",
		label: "Bulleted List",
		description: "Start an unordered list (- )",
		badge: "•",
		group: "Lists",
		shortcut: "Mod+Shift+8",
		aliases: [
			"bullet",
			"ul",
			"unordered",
			"bullets",
			"list",
			"无序列表",
			"列表",
		],
		action: "insert",
		template: "- ",
		cursorOffset: 2,
	},
	{
		id: "ordered",
		label: "Numbered List",
		description: "Start an ordered list (1. )",
		badge: "1.",
		group: "Lists",
		shortcut: "Mod+Shift+7",
		aliases: [
			"ordered",
			"ol",
			"numbered",
			"number",
			"list",
			"有序列表",
			"编号列表",
		],
		action: "insert",
		template: "1. ",
		cursorOffset: 3,
	},
	{
		id: "task",
		label: "Task List",
		description: "Insert a checkbox task item (- [ ] )",
		badge: "[x]",
		group: "Lists",
		shortcut: "Mod+Shift+9",
		aliases: [
			"task",
			"todo",
			"checkbox",
			"checklist",
			"list",
			"待办",
			"任务",
			"任务列表",
		],
		action: "insert",
		template: "- [ ] ",
		cursorOffset: 6,
	},

	// Callout
	{
		id: "note",
		label: "Note",
		description: "Insert a GitHub-style note callout",
		badge: "i",
		group: "Callout",
		aliases: [
			"note",
			"callout",
			"admonition",
			"info",
			"notice",
			"提示",
			"备注",
		],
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
		aliases: ["tip", "hint", "callout", "admonition", "技巧", "建议", "小贴士"],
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
		aliases: ["important", "key", "callout", "admonition", "重要", "关键"],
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
		aliases: [
			"warning",
			"warn",
			"alert",
			"callout",
			"admonition",
			"警告",
			"警示",
		],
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
		aliases: ["caution", "danger", "callout", "admonition", "危险", "谨慎"],
		action: "insert",
		template: "> [!CAUTION]\n> ",
		cursorOffset: "> [!CAUTION]\n> ".length,
	},

	// Code & Math
	{
		id: "code",
		label: "Code Block",
		description: 'Expressive Code fence with title="filename.ts"',
		badge: "</>",
		group: "Code & Math",
		shortcut: "Mod+Shift+C",
		aliases: [
			"code",
			"codeblock",
			"fence",
			"snippet",
			"pre",
			"ts",
			"代码",
			"代码块",
		],
		action: "insert",
		template: `${CODE_BLOCK_HEADER}\n\n\`\`\``,
		cursorOffset: CODE_BLOCK_HEADER.length + 1,
	},
	{
		id: "code-diff",
		label: "Diff Code Block",
		description: "Highlight added and removed lines (```diff)",
		badge: "±",
		group: "Code & Math",
		aliases: ["diff", "code-diff", "patch", "changes", "差异", "代码差异"],
		action: "insert",
		template: `${DIFF_BLOCK_HEADER}\n- removed\n+ added\n\`\`\``,
		cursorOffset: DIFF_BLOCK_HEADER.length + 1,
	},
	{
		id: "code-collapse",
		label: "Collapsible Code",
		description: "Expressive Code collapsible lines (collapse={1-5})",
		badge: "{..}",
		group: "Code & Math",
		aliases: [
			"collapse",
			"code-collapse",
			"fold",
			"folding",
			"折叠代码",
			"可折叠代码",
		],
		action: "insert",
		template: `${COLLAPSE_BLOCK_HEADER}\n\n\`\`\``,
		cursorOffset: COLLAPSE_BLOCK_HEADER.length + 1,
	},
	{
		id: "terminal",
		label: "Terminal / Shell",
		description: "Shell command code block (```bash)",
		badge: "$_",
		group: "Code & Math",
		aliases: [
			"terminal",
			"bash",
			"sh",
			"shell",
			"cli",
			"zsh",
			"终端",
			"命令行",
		],
		action: "insert",
		template: `${TERMINAL_BLOCK_HEADER}\n\n\`\`\``,
		cursorOffset: TERMINAL_BLOCK_HEADER.length + 1,
	},
	{
		id: "math",
		label: "Math Block",
		description: "KaTeX display math block ($$ ... $$)",
		badge: "$$",
		group: "Code & Math",
		shortcut: "Mod+Alt+M",
		aliases: [
			"math",
			"katex",
			"latex",
			"formula",
			"equation",
			"tex",
			"公式",
			"公式块",
			"数学公式",
		],
		action: "insert",
		template: "$$\n\n$$",
		cursorOffset: 3,
	},
	{
		id: "inline-math",
		label: "Inline Math",
		description: "KaTeX inline expression ($x$)",
		badge: "$x$",
		group: "Code & Math",
		shortcut: "Mod+Shift+M",
		aliases: [
			"inline-math",
			"inlinemath",
			"math",
			"formula",
			"katex",
			"行内公式",
		],
		action: "command",
		commandId: "inline-math",
	},

	// Blocks
	{
		id: "table",
		label: "Table (3×2)",
		description: "Insert a 3-column × 2-row GFM Markdown table",
		badge: "3×2",
		group: "Blocks",
		aliases: ["table", "grid", "gfm", "columns", "matrix", "表格", "三列表格"],
		action: "command",
		commandId: "table-3x2",
	},
	{
		id: "table-2x2",
		label: "Table (2×2)",
		description: "Insert a compact 2-column × 2-row GFM table",
		badge: "2×2",
		group: "Blocks",
		aliases: ["table-2x2", "table2", "small-table", "小表格", "双列表格"],
		action: "command",
		commandId: "table-2x2",
	},
	{
		id: "details",
		label: "Toggle / Details",
		description: "Collapsible <details><summary> disclosure block",
		badge: "▸",
		group: "Blocks",
		aliases: [
			"details",
			"toggle",
			"summary",
			"collapse",
			"accordion",
			"折叠",
			"折叠块",
		],
		action: "command",
		commandId: "details",
	},

	// Media
	{
		id: "image",
		label: "Upload Image",
		description: "Upload & compress an image to WebP ![alt](url)",
		badge: "IMG",
		group: "Media",
		aliases: [
			"image",
			"img",
			"photo",
			"picture",
			"upload",
			"media",
			"图片",
			"上传图片",
		],
		action: "upload-image",
	},
	{
		id: "image-url",
		label: "Image from URL",
		description: "Insert external image syntax ![alt](https://)",
		badge: "URL",
		group: "Media",
		aliases: [
			"image-url",
			"imgurl",
			"external-image",
			"外链图片",
			"网络图片",
			"图片链接",
		],
		action: "command",
		commandId: "image-url",
	},

	// View
	{
		id: "live",
		label: "Live Preview Mode",
		description:
			"Obsidian-style inline & block rendering (cursor reveals raw syntax)",
		badge: "LIVE",
		group: "View",
		shortcut: "Mod+Shift+E",
		aliases: [
			"live",
			"live-preview",
			"preview-mode",
			"obsidian",
			"实时预览",
			"预览模式",
		],
		action: "command",
		commandId: "view-live",
	},
	{
		id: "source",
		label: "Pure Source Mode",
		description:
			"Uniform monospace Markdown source without rendered formatting",
		badge: "SRC",
		group: "View",
		shortcut: "Mod+Shift+E",
		aliases: ["source", "raw", "plain", "mono", "源码", "纯源码", "源码模式"],
		action: "command",
		commandId: "view-source",
	},
];

export const EDITOR_SHORTCUTS: readonly EditorShortcutItem[] = [
	// Inline
	{ keys: "Mod+B", label: "Bold (**text**)", group: "Inline" },
	{ keys: "Mod+I", label: "Italic (*text*)", group: "Inline" },
	{ keys: "Mod+Shift+X", label: "Strikethrough (~~text~~)", group: "Inline" },
	{ keys: "Mod+E", label: "Inline Code (`code`)", group: "Inline" },
	{ keys: "Mod+Shift+M", label: "Inline Math ($x$)", group: "Inline" },
	{ keys: "Mod+K", label: "Insert Link", group: "Inline" },

	// Structure
	{ keys: "Mod+1–4", label: "Toggle Heading 1–4", group: "Structure" },
	{ keys: "Mod+0", label: "Clear Heading", group: "Structure" },
	{ keys: "Mod+Shift+Q", label: "Toggle Blockquote", group: "Structure" },
	{ keys: "Mod+Shift+8", label: "Toggle Bulleted List", group: "Structure" },
	{ keys: "Mod+Shift+7", label: "Toggle Numbered List", group: "Structure" },
	{ keys: "Mod+Shift+9", label: "Toggle Task List", group: "Structure" },
	{ keys: "Mod+Enter", label: "Toggle Task Checkbox", group: "Structure" },
	{
		keys: "Tab / Shift+Tab",
		label: "Indent / Outdent or Next / Prev Table Cell",
		group: "Structure",
	},

	// Blocks & Editing
	{
		keys: "/",
		label: "Slash Commands (English / 中文)",
		group: "Blocks & Editing",
	},
	{
		keys: "Mod+Shift+C",
		label: "Insert Code Block",
		group: "Blocks & Editing",
	},
	{ keys: "Mod+Alt+M", label: "Insert Math Block", group: "Blocks & Editing" },
	{ keys: "Mod+Shift+H", label: "Insert Divider", group: "Blocks & Editing" },
	{
		keys: "Alt+↑ / Alt+↓",
		label: "Move Line Up / Down",
		group: "Blocks & Editing",
	},
	{
		keys: "Mod+Shift+D",
		label: "Duplicate Line Down",
		group: "Blocks & Editing",
	},
	{
		keys: "Mod+Shift+E",
		label: "Toggle Source / Live Preview",
		group: "Blocks & Editing",
	},
	{ keys: "Mod+S", label: "Save & Refresh Preview", group: "Blocks & Editing" },
];

const SLASH_LINE_RE = /^(\s*(?:>\s*)?)\/([\p{L}\p{N}_-]*)$/u;

/**
 * Detect whether the primary cursor sits inside a line-start (or blockquote-start)
 * `/query` trigger, supporting both ASCII and Unicode/Chinese queries.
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

	const leadingPrefix = match[1];
	const query = match[2];

	return {
		from: line.from + leadingPrefix.length,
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
		} else if (
			item.aliases.some((alias) => alias.toLowerCase() === normalized)
		) {
			score = 75;
		} else if (
			item.aliases.some((alias) => alias.toLowerCase().startsWith(normalized))
		) {
			score = 60;
		} else if (
			id.includes(normalized) ||
			label.includes(normalized) ||
			item.aliases.some((alias) => alias.toLowerCase().includes(normalized))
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
