import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { AstroConfig } from "astro";

export interface PreviewRenderInput {
	collection: string;
	id: string;
	isBundle: boolean;
	frontmatter: Record<string, unknown>;
	body: string;
}

export interface PreviewReadingTime {
	minutes: number;
	words: number;
}

export interface PreviewRenderResult {
	html: string;
	coverUrl: string | null;
	readingTime: PreviewReadingTime;
	renderMs: number;
}

export interface StudioPreviewRenderer {
	render(input: PreviewRenderInput): Promise<PreviewRenderResult>;
}

interface AstroMarkdownProcessor {
	render(
		content: string,
		opts?: { frontmatter?: Record<string, unknown> },
	): Promise<{
		code: string;
		metadata: {
			frontmatter?: Record<string, unknown>;
		};
	}>;
}

type CreateMarkdownProcessorFn = (
	opts?: Partial<AstroConfig["markdown"]>,
) => Promise<AstroMarkdownProcessor>;

async function loadCreateMarkdownProcessor(): Promise<CreateMarkdownProcessorFn> {
	const localReq = createRequire(import.meta.url);
	const astroEntry = localReq.resolve("astro");
	const astroReq = createRequire(astroEntry);

	// Prefer Node's native require(esm) so Astro's closed Vite config-loading
	// ModuleRunner never intercepts dynamic `import()` with `__vite_ssr_dynamic_import__`.
	try {
		const mod = astroReq("@astrojs/markdown-remark") as {
			createMarkdownProcessor?: CreateMarkdownProcessorFn;
		};
		if (typeof mod?.createMarkdownProcessor === "function") {
			return mod.createMarkdownProcessor;
		}
	} catch {
		// Fall back to true Node-native dynamic import on older Node runtimes.
	}

	const modPath = astroReq.resolve("@astrojs/markdown-remark");
	const nativeImport = new Function(
		"specifier",
		"return import(specifier);",
	) as (specifier: string) => Promise<{
		createMarkdownProcessor: CreateMarkdownProcessorFn;
	}>;
	const mod = await nativeImport(pathToFileURL(modPath).href);
	return mod.createMarkdownProcessor;
}

function decodeBasicHtmlEntities(value: string): string {
	return value
		.replaceAll("&amp;", "&")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">");
}

function escapeHtmlAttr(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

export function resolvePreviewMediaUrl(
	rawSrc: string,
	collection: string,
	id: string,
): string | null {
	let src = rawSrc.trim();
	if (src.startsWith("<") && src.endsWith(">")) {
		src = src.slice(1, -1).trim();
	}
	if (src.length === 0) {
		return null;
	}
	if (
		src.startsWith("http://") ||
		src.startsWith("https://") ||
		src.startsWith("data:") ||
		src.startsWith("blob:") ||
		src.startsWith("/") ||
		src.startsWith("#") ||
		src.startsWith("mailto:") ||
		src.startsWith("tel:")
	) {
		return src;
	}
	if (!collection || !id) {
		return src;
	}

	const cleanPath = src.replace(/^(?:\.\/)+/, "");
	if (
		cleanPath.length === 0 ||
		cleanPath.includes("\\") ||
		cleanPath.includes("\0") ||
		cleanPath
			.split("/")
			.some((seg) => seg.length === 0 || seg === "." || seg === "..")
	) {
		return null;
	}

	const params = new URLSearchParams({
		collection,
		id,
		file: cleanPath,
	});
	return `/_studio/api/media?${params.toString()}`;
}

const IMG_OR_SOURCE_SRC_RE =
	/(<(?:img|source)\b[^>]*?\bsrc=)(?:"([^"]*)"|'([^']*)')/gi;

export function rewritePreviewHtmlMediaUrls(
	html: string,
	collection: string,
	id: string,
): string {
	if (!collection || !id) {
		return html;
	}
	return html.replace(
		IMG_OR_SOURCE_SRC_RE,
		(
			fullMatch: string,
			prefix: string,
			doubleQuoted: string | undefined,
			singleQuoted: string | undefined,
		) => {
			const rawAttr = doubleQuoted ?? singleQuoted ?? "";
			const decoded = decodeBasicHtmlEntities(rawAttr);
			const resolved = resolvePreviewMediaUrl(decoded, collection, id);
			if (!resolved || resolved === decoded) {
				return fullMatch;
			}
			const quote = doubleQuoted !== undefined ? '"' : "'";
			return `${prefix}${quote}${escapeHtmlAttr(resolved)}${quote}`;
		},
	);
}

function estimateFallbackReadingTime(markdownBody: string): PreviewReadingTime {
	const text = markdownBody
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/`[^`]*`/g, " ")
		.replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/[#>*_~\-|]+/g, " ")
		.trim();
	if (text.length === 0) {
		return { minutes: 1, words: 0 };
	}
	const cjk = text.match(
		/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g,
	);
	const cjkCount = cjk ? cjk.length : 0;
	const latin = text
		.replace(
			/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g,
			" ",
		)
		.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
	const words = cjkCount + (latin ? latin.length : 0);
	const minutes = Math.max(1, Math.round(words / 220));
	return { minutes, words };
}

export function createStudioPreviewRenderer(
	markdownConfig?: AstroConfig["markdown"],
	onWarn?: (message: string) => void,
): StudioPreviewRenderer {
	let processorPromise: Promise<AstroMarkdownProcessor> | null = null;

	const getProcessor = (): Promise<AstroMarkdownProcessor> => {
		if (!processorPromise) {
			processorPromise = (async () => {
				const createMarkdownProcessor = await loadCreateMarkdownProcessor();
				try {
					return await createMarkdownProcessor(markdownConfig);
				} catch (error) {
					onWarn?.(
						`Failed to initialize full Astro Markdown processor for Studio preview, falling back to GFM: ${
							error instanceof Error ? error.message : String(error)
						}`,
					);
					return await createMarkdownProcessor({
						gfm: true,
						smartypants: false,
					});
				}
			})().catch((error) => {
				processorPromise = null;
				throw error;
			});
		}
		return processorPromise;
	};

	return {
		async render(input: PreviewRenderInput): Promise<PreviewRenderResult> {
			const start = performance.now();
			const processor = await getProcessor();
			const fmCopy: Record<string, unknown> = { ...input.frontmatter };
			const rendered = await processor.render(input.body, {
				frontmatter: fmCopy,
			});

			const html = rewritePreviewHtmlMediaUrls(
				rendered.code,
				input.collection,
				input.id,
			);

			const rawCover =
				typeof input.frontmatter.image === "string"
					? input.frontmatter.image
					: "";
			const coverUrl = rawCover
				? resolvePreviewMediaUrl(rawCover, input.collection, input.id)
				: null;

			const metaFm = rendered.metadata?.frontmatter;
			let readingTime: PreviewReadingTime;
			if (
				metaFm &&
				typeof metaFm.minutes === "number" &&
				typeof metaFm.words === "number"
			) {
				readingTime = {
					minutes: Math.max(1, Math.round(metaFm.minutes)),
					words: Math.max(0, Math.round(metaFm.words)),
				};
			} else {
				readingTime = estimateFallbackReadingTime(input.body);
			}

			const renderMs = Math.round((performance.now() - start) * 10) / 10;
			return {
				html,
				coverUrl,
				readingTime,
				renderMs,
			};
		},
	};
}
