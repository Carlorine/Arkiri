import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroConfig, AstroIntegration } from "astro";
import { createStudioApiMiddleware } from "./server/api.ts";
import { createStudioPreviewRenderer } from "./server/preview-renderer.ts";
import { LocalFsStorageAdapter } from "./storage/local-fs.ts";
import { LocalMediaAdapter } from "./storage/media.ts";
import type { ResolvedStudioOptions, StudioOptions } from "./types.ts";

const DEFAULT_CONTENT_ROOT = ".";
const DEFAULT_PUBLIC_DIR = "public";
const DEFAULT_MEDIA_MAX_WIDTH = 1920;
const DEFAULT_MEDIA_WEBP_QUALITY = 82;

export function resolveStudioOptions(
	options: StudioOptions,
): ResolvedStudioOptions {
	return {
		contentRoot: options.contentRoot ?? DEFAULT_CONTENT_ROOT,
		publicDir: options.publicDir ?? DEFAULT_PUBLIC_DIR,
		collections: options.collections,
		media: {
			adapter: options.media?.adapter ?? "local",
			maxWidth: options.media?.maxWidth ?? DEFAULT_MEDIA_MAX_WIDTH,
			webpQuality: options.media?.webpQuality ?? DEFAULT_MEDIA_WEBP_QUALITY,
		},
	};
}

const CONTENT_ASSET_IMPORT_RE =
	/^[ \t]*import\s+([A-Za-z0-9_$]+)\s+from\s+["']([^"']*astroContentImageFlag[^"']*)["'];?/gm;

const CONTENT_VIRTUAL_IDS = [
	"astro:content-asset-propagation",
	"astro:asset-imports",
	"\0astro:asset-imports",
	"astro:content-module-imports",
	"\0astro:content-module-imports",
	"astro:data-layer-content",
	"\0astro:data-layer-content",
	"astro:content",
	"\0astro:content",
] as const;

interface MinimalModuleGraph {
	getModulesByFile(file: string): Set<unknown> | undefined;
	getModuleById(id: string): unknown | undefined;
	invalidateModule(
		mod: unknown,
		seen?: Set<unknown>,
		timestamp?: number,
		isHmr?: boolean,
		softInvalidate?: boolean,
	): void;
}

interface MinimalViteServer {
	moduleGraph: MinimalModuleGraph;
	environments?: Record<string, { moduleGraph?: MinimalModuleGraph }>;
}

function isDeletedPostAsset(projectRoot: string, specifier: string): boolean {
	const queryIndex = specifier.indexOf("?");
	if (queryIndex === -1) {
		return false;
	}
	const params = new URLSearchParams(specifier.slice(queryIndex + 1));
	const importer = params.get("importer");
	if (!importer) {
		return false;
	}

	const absImporter = path.resolve(projectRoot, importer);
	return !existsSync(absImporter);
}

function sanitizeContentAssetsCode(
	projectRoot: string,
	code: string,
): { code: string; mutated: boolean } {
	if (!code.includes("astroContentImageFlag")) {
		return { code, mutated: false };
	}

	let mutated = false;
	const transformed = code.replace(
		CONTENT_ASSET_IMPORT_RE,
		(fullMatch, symbol: string, specifier: string) => {
			if (isDeletedPostAsset(projectRoot, specifier)) {
				mutated = true;
				return `const ${symbol} = undefined;`;
			}
			return fullMatch;
		},
	);

	return { code: transformed, mutated };
}

async function sanitizeContentAssetsFile(
	projectRoot: string,
): Promise<boolean> {
	const contentAssetsPath = path.resolve(
		projectRoot,
		".astro",
		"content-assets.mjs",
	);
	if (!existsSync(contentAssetsPath)) {
		return false;
	}

	try {
		const current = await fs.readFile(contentAssetsPath, "utf8");
		const { code, mutated } = sanitizeContentAssetsCode(projectRoot, current);
		if (!mutated) {
			return false;
		}
		const tmpPath = `${contentAssetsPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
		try {
			await fs.writeFile(tmpPath, code, "utf8");
			await fs.rename(tmpPath, contentAssetsPath);
		} catch (error) {
			await fs.unlink(tmpPath).catch(() => {});
			throw error;
		}
		return true;
	} catch {
		return false;
	}
}

function collectModuleGraphs(server: MinimalViteServer): MinimalModuleGraph[] {
	const graphs = new Set<MinimalModuleGraph>();
	if (server.moduleGraph) {
		graphs.add(server.moduleGraph);
	}
	if (server.environments) {
		for (const env of Object.values(server.environments)) {
			if (env?.moduleGraph) {
				graphs.add(env.moduleGraph);
			}
		}
	}
	return [...graphs];
}

function hardInvalidateContentModules(
	server: MinimalViteServer,
	projectRoot: string,
): void {
	const dotAstroDir = path.resolve(projectRoot, ".astro");
	const targetFiles = [
		path.join(dotAstroDir, "content-assets.mjs"),
		path.join(dotAstroDir, "content-modules.mjs"),
	];
	const timestamp = Date.now();

	for (const graph of collectModuleGraphs(server)) {
		const seen = new Set<unknown>();
		for (const file of targetFiles) {
			const mods = graph.getModulesByFile(file);
			if (mods) {
				for (const mod of mods) {
					// Passing softInvalidate=false forces HARD_INVALIDATED so Vite 6
					// cannot reuse a cached SSR transformResult with deleted imports.
					graph.invalidateModule(mod, seen, timestamp, false, false);
				}
			}
			for (const candidateId of new Set([file, file.replaceAll("\\", "/")])) {
				const byId = graph.getModuleById(candidateId);
				if (byId) {
					graph.invalidateModule(byId, seen, timestamp, false, false);
				}
			}
		}
		for (const virtualId of CONTENT_VIRTUAL_IDS) {
			const mod = graph.getModuleById(virtualId);
			if (mod) {
				graph.invalidateModule(mod, seen, timestamp, false, false);
			}
		}
	}
}

function isPathWithinAnyDir(
	targetPath: string,
	dirs: readonly string[],
): boolean {
	const resolvedTarget = path.resolve(targetPath);
	for (const dir of dirs) {
		const resolvedDir = path.resolve(dir);
		if (
			resolvedTarget === resolvedDir ||
			resolvedTarget.startsWith(`${resolvedDir}${path.sep}`)
		) {
			return true;
		}
	}
	return false;
}

function createDeletedAssetGuardPlugin(
	projectRoot: string,
	watchedContentDirs: readonly string[],
) {
	const contentAssetsPath = path.resolve(
		projectRoot,
		".astro",
		"content-assets.mjs",
	);
	let viteServer: MinimalViteServer | undefined;

	return {
		name: "arkiri-studio-deleted-asset-guard",
		enforce: "pre" as const,
		configureServer(server: MinimalViteServer) {
			viteServer = server;
		},
		watchChange(id: string, change: { event: string }) {
			if (change.event !== "delete" || !viteServer) {
				return;
			}
			if (isPathWithinAnyDir(id, watchedContentDirs)) {
				// Runs before Vite's onHMRUpdate("delete") soft-invalidates importers,
				// ensuring content-assets.mjs stays HARD_INVALIDATED and re-runs transform().
				hardInvalidateContentModules(viteServer, projectRoot);
			}
		},
		transform(code: string, id: string) {
			const cleanId = id.split("?")[0] ?? id;
			const normalizedCleanId = cleanId.replaceAll("\\", "/");
			const isContentAssetsModule =
				path.resolve(cleanId) === contentAssetsPath ||
				normalizedCleanId.endsWith("/.astro/content-assets.mjs") ||
				normalizedCleanId.includes("astro:asset-imports");

			if (!isContentAssetsModule || !code.includes("astroContentImageFlag")) {
				return null;
			}

			const { code: transformed, mutated } = sanitizeContentAssetsCode(
				projectRoot,
				code,
			);
			if (!mutated) {
				return null;
			}
			return { code: transformed, map: null };
		},
	};
}

const PREVIEW_STYLES_VIRTUAL_ID = "virtual:arkiri-studio/preview-styles";
const PREVIEW_STYLES_RESOLVED_ID = `\0${PREVIEW_STYLES_VIRTUAL_ID}`;

const HOST_PREVIEW_STYLESHEETS = [
	"src/styles/fonts-harmonyos.css",
	"src/styles/endfield.css",
	"src/styles/endfield-project.css",
	"src/styles/variables.styl",
	"src/styles/main.css",
	"src/styles/markdown.css",
	"src/styles/markdown-extend.styl",
	"src/styles/expressive-code.css",
] as const;

const OPTIONAL_PACKAGE_STYLESHEETS = [
	"katex/dist/katex.min.css",
	"@fontsource-variable/outfit",
	"@fontsource-variable/jetbrains-mono",
	"@fontsource-variable/jetbrains-mono/wght-italic.css",
] as const;

function createPreviewStylesPlugin(projectRoot: string) {
	return {
		name: "arkiri-studio-preview-styles",
		resolveId(id: string) {
			if (id === PREVIEW_STYLES_VIRTUAL_ID) {
				return PREVIEW_STYLES_RESOLVED_ID;
			}
			return null;
		},
		load(id: string) {
			if (id !== PREVIEW_STYLES_RESOLVED_ID) {
				return null;
			}
			const imports: string[] = [];
			for (const pkgSpec of OPTIONAL_PACKAGE_STYLESHEETS) {
				const pkgName = pkgSpec.startsWith("@")
					? pkgSpec.split("/").slice(0, 2).join("/")
					: pkgSpec.split("/")[0];
				if (existsSync(path.join(projectRoot, "node_modules", pkgName))) {
					imports.push(`import ${JSON.stringify(pkgSpec)};`);
				}
			}
			for (const relPath of HOST_PREVIEW_STYLESHEETS) {
				const absPath = path.resolve(projectRoot, relPath);
				if (existsSync(absPath)) {
					imports.push(
						`import ${JSON.stringify(absPath.replaceAll("\\", "/"))};`,
					);
				}
			}
			return `${imports.join("\n")}\n`;
		},
	};
}

export function arkiriStudio(options: StudioOptions): AstroIntegration {
	let isDev = false;
	let devProjectRoot: string | undefined;
	let devOptions: ResolvedStudioOptions | undefined;
	let devMarkdownConfig: AstroConfig["markdown"] | undefined;

	return {
		name: "@arkiri/studio",
		hooks: {
			"astro:config:setup": ({
				command,
				config,
				injectRoute,
				updateConfig,
				logger,
			}) => {
				if (command !== "dev") {
					return;
				}
				isDev = true;

				const projectRoot = fileURLToPath(config.root);
				devProjectRoot = projectRoot;
				const defaultPublicDir = config.publicDir
					? fileURLToPath(config.publicDir)
					: path.resolve(projectRoot, DEFAULT_PUBLIC_DIR);

				devOptions = resolveStudioOptions({
					...options,
					contentRoot: options.contentRoot
						? path.resolve(projectRoot, options.contentRoot)
						: projectRoot,
					publicDir: options.publicDir
						? path.resolve(projectRoot, options.publicDir)
						: defaultPublicDir,
				});

				const watchedContentDirs = [
					path.resolve(projectRoot, "src", "content"),
					...devOptions.collections.map((collection) =>
						path.resolve(
							devOptions?.contentRoot ?? projectRoot,
							collection.dir,
						),
					),
				];

				injectRoute({
					pattern: "/_studio",
					entrypoint: fileURLToPath(
						new URL("./ui/StudioPage.astro", import.meta.url),
					),
				});

				injectRoute({
					pattern: "/_studio/preview",
					entrypoint: fileURLToPath(
						new URL("./ui/StudioPreviewPage.astro", import.meta.url),
					),
				});

				updateConfig({
					vite: {
						plugins: [
							createDeletedAssetGuardPlugin(projectRoot, watchedContentDirs),
							createPreviewStylesPlugin(projectRoot),
						],
						ssr: {
							noExternal: ["@arkiri/studio"],
						},
					},
				});

				logger.info(
					`Studio enabled in dev mode (${devOptions.collections.length} collections registered).`,
				);
			},
			"astro:config:done": ({ config }) => {
				if (!isDev) {
					return;
				}
				devMarkdownConfig = config.markdown;
			},
			"astro:server:setup": ({ server, refreshContent, logger }) => {
				if (!isDev || !devOptions || !devProjectRoot) {
					return;
				}

				const projectRoot = devProjectRoot;
				const viteServer = server as unknown as MinimalViteServer;
				const storage = new LocalFsStorageAdapter({
					contentRoot: devOptions.contentRoot,
					publicDir: devOptions.publicDir,
					collections: devOptions.collections,
				});
				const mediaAdapter =
					devOptions.media.adapter === "local"
						? new LocalMediaAdapter()
						: devOptions.media.adapter;
				const previewRenderer = createStudioPreviewRenderer(
					devMarkdownConfig,
					(message) => logger.warn(message),
				);

				const onContentChange = async () => {
					try {
						// Sanitize and hard-invalidate BEFORE refreshContent so Astro's
						// data-store full-reload cannot evaluate stale deleted asset imports.
						await sanitizeContentAssetsFile(projectRoot);
						hardInvalidateContentModules(viteServer, projectRoot);

						await refreshContent?.({});

						// Re-sanitize and hard-invalidate AFTER refreshContent because
						// Astro's MutableDataStore.#assetImports is append-only and may
						// rewrite deleted specifiers into .astro/content-assets.mjs.
						await sanitizeContentAssetsFile(projectRoot);
						hardInvalidateContentModules(viteServer, projectRoot);
					} catch (error) {
						logger.warn(
							`Failed to refresh Astro content layer after Studio mutation: ${
								error instanceof Error ? error.message : String(error)
							}`,
						);
					}
				};

				server.middlewares.use(
					createStudioApiMiddleware({
						options: devOptions,
						storage,
						mediaAdapter,
						previewRenderer,
						onContentChange,
					}),
				);
			},
		},
	};
}
