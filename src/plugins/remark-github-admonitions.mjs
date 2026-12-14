import { visit } from "unist-util-visit";

const GITHUB_ALERT_TYPES = new Set([
	"note",
	"tip",
	"important",
	"warning",
	"caution",
]);

const GITHUB_ALERT_DECLARATION_REGEX = /^\s*\[!(?<type>[a-zA-Z]+)\]\s*$/;

/**
 * Remark plugin that transforms GitHub-style alert blockquotes
 * (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`)
 * 1:1 into `containerDirective` nodes (`note`, `tip`, `important`, `warning`,
 * `caution`) for `rehype-components` / `AdmonitionComponent`.
 */
export function remarkGithubAdmonitions() {
	return (tree) => {
		visit(tree, "blockquote", (node, index, parent) => {
			if (parent === undefined || index === undefined) return;

			const [firstChild, ...restChildren] = node.children ?? [];
			if (firstChild?.type !== "paragraph") return;

			const [firstInline, ...restInlines] = firstChild.children ?? [];
			if (firstInline?.type !== "text") return;

			const [declarationLine, ...remainingLines] =
				firstInline.value.split(/\r?\n/);
			const match = declarationLine?.match(GITHUB_ALERT_DECLARATION_REGEX);
			const alertType = match?.groups?.type?.toLowerCase();
			if (!alertType || !GITHUB_ALERT_TYPES.has(alertType)) return;

			const remainingText = remainingLines.join("\n");
			const paragraphChildren = [];

			if (remainingText.length > 0) {
				paragraphChildren.push({ type: "text", value: remainingText });
				paragraphChildren.push(...restInlines);
			} else if (restInlines[0]?.type === "break") {
				paragraphChildren.push(...restInlines.slice(1));
			} else {
				paragraphChildren.push(...restInlines);
			}

			const children =
				paragraphChildren.length > 0
					? [
							{ type: "paragraph", children: paragraphChildren },
							...restChildren,
						]
					: restChildren;

			if (children.length === 0) return;

			parent.children[index] = {
				type: "containerDirective",
				name: alertType,
				children,
			};
		});
	};
}
