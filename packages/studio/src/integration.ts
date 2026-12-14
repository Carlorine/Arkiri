import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import { createStudioApiMiddleware } from "./server/api.ts";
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
	/^import\s+([A-Za-z0-9_$]+)\s+from\s+["']([^"']*astroContentImageFlag[^"']*)["'];?/gm;

function isDeletedPostAsset(projectRoot: string, specifier: string): boolean {
	const queryIndex = specifier.indexOf("?");
	if (queryIndex === -1) {
		return false;
	}
	const rawPath = specifier.slice(0, queryIndex);
	const params = new URLSearchParams(specifier.slice(queryIndex + 1));
	const importer = params.get("importer");
	if (!importer) {
		return false;
	}

	let decodedPath = rawPath;
	try {
		decodedPath = decodeURIComponent(rawPath);
	} catch {
		// Keep rawPath if percent-decoding fails.
	}

	const absImporter = path.resolve(projectRoot, importer);
	const absAsset = path.resolve(path.dirname(absImporter), decodedPath);
	return !existsSync(absAsset) && !existsSync(absImporter);
}

function createDeletedAssetGuardPlugin(projectRoot: string) {
	const contentAssetsPath = path.resolve(
		projectRoot,
		".astro",
		"content-assets.mjs",
	);

	return {
		name: "arkiri-studio-deleted-asset-guard",
		enforce: "pre" as const,
		transform(code: string, id: string) {
			const cleanId = id.split("?")[0] ?? id;
			const isContentAssetsModule =
				path.resolve(cleanId) === contentAssetsPath ||
				cleanId.endsWith("/.astro/content-assets.mjs") ||
				cleanId.includes("astro:asset-imports");

			if (!isContentAssetsModule || !code.includes("astroContentImageFlag")) {
				return null;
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

			if (!mutated) {
				return null;
			}
			return { code: transformed, map: null };
		},
	};
}

export function arkiriStudio(options: StudioOptions): AstroIntegration {
	let isDev = false;
	let devProjectRoot: string | undefined;
	let devOptions: ResolvedStudioOptions | undefined;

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

				injectRoute({
					pattern: "/_studio",
					entrypoint: fileURLToPath(
						new URL("./ui/StudioPage.astro", import.meta.url),
					),
				});

				updateConfig({
					vite: {
						plugins: [createDeletedAssetGuardPlugin(projectRoot)],
						ssr: {
							noExternal: ["@arkiri/studio"],
						},
					},
				});

				logger.info(
					`Studio enabled in dev mode (${devOptions.collections.length} collections registered).`,
				);
			},
			"astro:server:setup": ({ server, refreshContent, logger }) => {
				if (!isDev || !devOptions || !devProjectRoot) {
					return;
				}

				const projectRoot = devProjectRoot;
				const storage = new LocalFsStorageAdapter({
					contentRoot: devOptions.contentRoot,
					publicDir: devOptions.publicDir,
					collections: devOptions.collections,
				});
				const mediaAdapter =
					devOptions.media.adapter === "local"
						? new LocalMediaAdapter()
						: devOptions.media.adapter;

				const onContentChange = async () => {
					try {
						await refreshContent?.({});
						const dotAstroDir = path.join(projectRoot, ".astro");
						for (const file of [
							path.join(dotAstroDir, "content-assets.mjs"),
							path.join(dotAstroDir, "content-modules.mjs"),
						]) {
							const mods = server.moduleGraph.getModulesByFile(file);
							if (mods) {
								for (const mod of mods) {
									server.moduleGraph.invalidateModule(mod);
								}
							}
						}
						for (const virtualId of [
							"astro:content-asset-propagation",
							"astro:asset-imports",
							"astro:content-module-imports",
							"astro:data-layer-content",
						]) {
							const mod = server.moduleGraph.getModuleById(virtualId);
							if (mod) {
								server.moduleGraph.invalidateModule(mod);
							}
						}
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
						onContentChange,
					}),
				);
			},
		},
	};
}
