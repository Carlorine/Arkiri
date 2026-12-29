import { getImage } from "astro:assets";
import path from "node:path";
import rss from "@astrojs/rss";
import { getSortedPosts } from "@utils/content-utils";
import { getDir, url } from "@utils/url-utils";
import type { APIContext, ImageMetadata } from "astro";
import MarkdownIt from "markdown-it";
import sanitizeHtml from "sanitize-html";
import { siteConfig } from "@/config";

const DEFAULT_SITE_URL = "https://arkiri.pages.dev/";
const ALERT_TYPES = new Set(["note", "tip", "important", "warning", "caution"]);

const parser = new MarkdownIt({
	html: true,
	linkify: true,
});

const localAssetFiles = import.meta.glob<ImageMetadata>(
	[
		"../content/posts/**/*.{png,jpg,jpeg,webp,avif,gif,svg,PNG,JPG,JPEG,WEBP,AVIF,GIF,SVG}",
		"../assets/**/*.{png,jpg,jpeg,webp,avif,gif,svg,PNG,JPG,JPEG,WEBP,AVIF,GIF,SVG}",
	],
	{ import: "default" },
);

const IMG_SRC_PATTERN =
	/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const FENCE_OPEN_PATTERN = /^ {0,3}(`{3,}|~{3,})/;
const DIRECTIVE_OPEN_PATTERN =
	/^ {0,3}(:{3,})(note|tip|important|warning|caution)(?:\[([^\]]*)\])?\s*$/i;
const GITHUB_ALERT_PATTERN =
	/^(\s*>\s*)\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;

function stripInvalidXmlChars(str: string): string {
	return str.replace(
		// biome-ignore lint/suspicious/noControlCharactersInRegex: https://www.w3.org/TR/xml/#charsets
		/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\uFDD0-\uFDEF\uFFFE\uFFFF]/g,
		"",
	);
}

/**
 * Convert Arkiri's directive and GitHub-style admonitions into plain
 * blockquotes outside fenced code blocks so RSS readers display them cleanly.
 */
function preprocessAdmonitions(markdown: string): string {
	const lines = markdown.split(/\r?\n/);
	const output: string[] = [];
	let fenceChar = "";
	let fenceLength = 0;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];

		if (fenceChar) {
			output.push(line);
			const closePattern = new RegExp(
				`^ {0,3}${fenceChar}{${fenceLength},}\\s*$`,
			);
			if (closePattern.test(line)) {
				fenceChar = "";
				fenceLength = 0;
			}
			continue;
		}

		const fenceMatch = line.match(FENCE_OPEN_PATTERN);
		if (fenceMatch) {
			fenceChar = fenceMatch[1][0];
			fenceLength = fenceMatch[1].length;
			output.push(line);
			continue;
		}

		const directiveMatch = line.match(DIRECTIVE_OPEN_PATTERN);
		if (directiveMatch) {
			const markerLength = directiveMatch[1].length;
			const alertType = directiveMatch[2].toLowerCase();
			if (ALERT_TYPES.has(alertType)) {
				const closePattern = new RegExp(`^ {0,3}:{${markerLength},}\\s*$`);
				let closeIndex = -1;
				for (let j = i + 1; j < lines.length; j++) {
					if (closePattern.test(lines[j])) {
						closeIndex = j;
						break;
					}
				}
				if (closeIndex !== -1) {
					const label = directiveMatch[3]?.trim() || alertType.toUpperCase();
					output.push(`> **${label}**`);
					const innerLines = lines.slice(i + 1, closeIndex);
					if (innerLines.length > 0) {
						output.push(">");
						for (const innerLine of innerLines) {
							output.push(innerLine ? `> ${innerLine}` : ">");
						}
					}
					i = closeIndex;
					continue;
				}
			}
		}

		const alertMatch = line.match(GITHUB_ALERT_PATTERN);
		if (alertMatch) {
			const prefix = alertMatch[1];
			const alertType = alertMatch[2].toUpperCase();
			output.push(`${prefix}**${alertType}**`);
			output.push(prefix.trimEnd());
			continue;
		}

		output.push(line);
	}

	return output.join("\n");
}

function splitUrlSuffix(rawUrl: string): {
	base: string;
	suffix: string;
} {
	const matchIndex = rawUrl.search(/[?#]/);
	if (matchIndex === -1) {
		return { base: rawUrl, suffix: "" };
	}
	return {
		base: rawUrl.slice(0, matchIndex),
		suffix: rawUrl.slice(matchIndex),
	};
}

function isSafeExternalScheme(rawUrl: string): boolean {
	return /^(https?:|mailto:|tel:)/i.test(rawUrl);
}

function resolveAbsoluteUrl(
	rawValue: string,
	postUrl: URL,
	siteUrl: URL,
	allowContactSchemes: boolean,
): string | null {
	const trimmed = rawValue.trim();
	if (!trimmed) return null;

	if (trimmed.startsWith("data:")) return null;

	if (trimmed.startsWith("//")) {
		return `https:${trimmed}`;
	}

	if (allowContactSchemes && /^(mailto:|tel:)/i.test(trimmed)) {
		return trimmed;
	}

	if (/^https?:\/\//i.test(trimmed)) {
		return trimmed;
	}

	if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
		return null;
	}

	try {
		if (trimmed.startsWith("/")) {
			return new URL(url(trimmed), siteUrl).href;
		}
		return new URL(trimmed, postUrl).href;
	} catch {
		return null;
	}
}

async function resolveLocalImageUrl(
	rawSrc: string,
	entryId: string,
	postUrl: URL,
	siteUrl: URL,
): Promise<string | null> {
	const trimmed = rawSrc.trim();
	if (!trimmed || trimmed.startsWith("data:")) return null;

	if (
		trimmed.startsWith("//") ||
		trimmed.startsWith("/") ||
		/^[a-z][a-z0-9+.-]*:/i.test(trimmed)
	) {
		return resolveAbsoluteUrl(trimmed, postUrl, siteUrl, false);
	}

	const { base, suffix } = splitUrlSuffix(trimmed);
	let decodedBase = base;
	try {
		decodedBase = decodeURIComponent(base);
	} catch {
		decodedBase = base;
	}

	const normalizedPath = path.posix.normalize(
		path.posix.join(
			"../content/posts",
			getDir(entryId).replace(/\\/g, "/"),
			decodedBase.replace(/\\/g, "/"),
		),
	);

	const loader =
		normalizedPath.startsWith("../content/posts/") ||
		normalizedPath.startsWith("../assets/")
			? localAssetFiles[normalizedPath]
			: undefined;

	if (loader) {
		const metadata = await loader();
		try {
			const optimized = await getImage({ src: metadata });
			return `${new URL(optimized.src, siteUrl).href}${suffix}`;
		} catch {
			return `${new URL(metadata.src, siteUrl).href}${suffix}`;
		}
	}

	return resolveAbsoluteUrl(trimmed, postUrl, siteUrl, false);
}

async function resolveImageMap(
	html: string,
	entryId: string,
	postUrl: URL,
	siteUrl: URL,
): Promise<Map<string, string>> {
	const candidates = new Set<string>();
	IMG_SRC_PATTERN.lastIndex = 0;
	for (
		let match = IMG_SRC_PATTERN.exec(html);
		match !== null;
		match = IMG_SRC_PATTERN.exec(html)
	) {
		const rawSrc = (match[1] ?? match[2] ?? match[3] ?? "")
			.replace(/&amp;/g, "&")
			.trim();
		if (rawSrc) {
			candidates.add(rawSrc);
		}
	}

	const resolved = new Map<string, string>();
	await Promise.all(
		Array.from(candidates, async (src) => {
			const target = await resolveLocalImageUrl(src, entryId, postUrl, siteUrl);
			if (target) {
				resolved.set(src, target);
			}
		}),
	);
	return resolved;
}

const RSS_ALLOWED_TAGS = sanitizeHtml.defaults.allowedTags.concat([
	"img",
	"details",
	"summary",
	"del",
	"s",
	"sub",
	"sup",
	"kbd",
	"abbr",
	"figure",
	"figcaption",
]);

export async function GET(context: APIContext): Promise<Response> {
	const blog = await getSortedPosts();
	const siteUrl = context.site ?? new URL(DEFAULT_SITE_URL);

	const items = await Promise.all(
		blog.map(async (post) => {
			const postPath = url(`/posts/${post.slug}/`);
			const postUrl = new URL(postPath, siteUrl);
			const content =
				typeof post.body === "string" ? post.body : String(post.body || "");
			const cleanedContent = stripInvalidXmlChars(content);
			const renderedHtml = parser.render(preprocessAdmonitions(cleanedContent));
			const imageMap = await resolveImageMap(
				renderedHtml,
				post.id,
				postUrl,
				siteUrl,
			);

			const sanitized = sanitizeHtml(renderedHtml, {
				allowedTags: RSS_ALLOWED_TAGS,
				allowedAttributes: {
					...sanitizeHtml.defaults.allowedAttributes,
					a: ["href", "name", "target", "rel", "title"],
					img: ["src", "alt", "title", "width", "height"],
					abbr: ["title"],
					details: ["open"],
					code: ["class"],
					ol: ["start", "type"],
					th: ["align", "colspan", "rowspan"],
					td: ["align", "colspan", "rowspan"],
				},
				allowedSchemesByTag: {
					img: ["http", "https"],
					a: ["http", "https", "mailto", "tel"],
				},
				transformTags: {
					img: (tagName, attribs) => {
						const rawSrc = (attribs.src ?? "").trim();
						const resolvedSrc = rawSrc
							? (imageMap.get(rawSrc) ??
								resolveAbsoluteUrl(rawSrc, postUrl, siteUrl, false))
							: null;
						const nextAttribs = { ...attribs };
						if (resolvedSrc) {
							nextAttribs.src = resolvedSrc;
						} else {
							delete nextAttribs.src;
						}
						return { tagName, attribs: nextAttribs };
					},
					a: (tagName, attribs) => {
						const rawHref = (attribs.href ?? "").trim();
						const resolvedHref = rawHref
							? resolveAbsoluteUrl(rawHref, postUrl, siteUrl, true)
							: null;
						const nextAttribs = { ...attribs };
						if (resolvedHref && isSafeExternalScheme(resolvedHref)) {
							nextAttribs.href = resolvedHref;
						} else {
							delete nextAttribs.href;
						}
						return { tagName, attribs: nextAttribs };
					},
				},
			});

			return {
				title: stripInvalidXmlChars(post.data.title),
				pubDate: post.data.published,
				description: stripInvalidXmlChars(post.data.description || ""),
				link: postPath,
				content: stripInvalidXmlChars(sanitized),
			};
		}),
	);

	return rss({
		title: stripInvalidXmlChars(siteConfig.title),
		description: stripInvalidXmlChars(siteConfig.subtitle || "No description"),
		site: siteUrl,
		items,
		customData: `<language>${stripInvalidXmlChars(siteConfig.lang)}</language>`,
	});
}
