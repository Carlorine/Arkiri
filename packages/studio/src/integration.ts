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

export function arkiriStudio(options: StudioOptions): AstroIntegration {
	let isDev = false;
	let devOptions: ResolvedStudioOptions | undefined;

	return {
		name: "@arkiri/studio",
		hooks: {
			"astro:config:setup": ({ command, config, logger }) => {
				if (command !== "dev") {
					return;
				}
				isDev = true;

				const projectRoot = fileURLToPath(config.root);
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

				logger.info(
					`Studio enabled in dev mode (${devOptions.collections.length} collections registered).`,
				);
			},
			"astro:server:setup": ({ server }) => {
				if (!isDev || !devOptions) {
					return;
				}

				const storage = new LocalFsStorageAdapter({
					contentRoot: devOptions.contentRoot,
					publicDir: devOptions.publicDir,
					collections: devOptions.collections,
				});
				const mediaAdapter =
					devOptions.media.adapter === "local"
						? new LocalMediaAdapter()
						: devOptions.media.adapter;

				server.middlewares.use(
					createStudioApiMiddleware({
						options: devOptions,
						storage,
						mediaAdapter,
					}),
				);
			},
		},
	};
}
