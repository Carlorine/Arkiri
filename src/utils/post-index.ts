import type { CollectionEntry } from "astro:content";

/**
 * No.001, No.002, ... — a real, stable number for every published post.
 *
 * Numbers are always assigned by `published` date descending (independent of
 * `pin` ordering), so the oldest post is No.001 and pinning a post never
 * shifts any post's number across the home list, archive, article header, or
 * previous/next navigation.
 */
export function makePostNumbers(
	posts: CollectionEntry<"posts">[],
): Map<string, string> {
	const numbers = new Map<string, string>();
	const byPublished = [...posts].sort((a, b) => {
		const diff = b.data.published.getTime() - a.data.published.getTime();
		if (diff !== 0) return diff;
		return a.slug.localeCompare(b.slug);
	});
	const total = byPublished.length;
	byPublished.forEach((post, index) => {
		numbers.set(post.slug, `No.${String(total - index).padStart(3, "0")}`);
	});
	return numbers;
}

/** 2026.10.12 — the date style the kit uses in fields. */
export function efDate(date: Date): string {
	return date.toISOString().substring(0, 10).replace(/-/g, ".");
}
