import { visit } from "unist-util-visit";

// Wrap at build time so wide Markdown tables also work without JavaScript.
export function rehypeScrollableTables() {
	return (tree) => {
		visit(tree, "element", (node, index, parent) => {
			if (node.tagName !== "table" || !parent || typeof index !== "number")
				return;
			parent.children[index] = {
				type: "element",
				tagName: "div",
				properties: {
					className: ["table-scroll"],
					tabIndex: 0,
					role: "region",
					ariaLabel: "Scrollable table / 可横向滚动的表格",
				},
				children: [node],
			};
			return index + 1;
		});
	};
}
