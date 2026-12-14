import type { AstroIntegration } from "astro";
import { createStudioApiMiddleware } from "./server/api.ts";
import type { ResolvedStudioOptions, StudioOptions } from "./types.ts";

const DEFAULT_CONTENT_ROOT = "src/content";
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
	const resolved = resolveStudioOptions(options);
	let isDev = false;

	return {
		name: "@arkiri/studio",
		hooks: {
			"astro:config:setup": ({ command, logger }) => {
				if (command !== "dev") {
					return;
				}
				isDev = true;
				logger.info(
					`Studio enabled in dev mode (${resolved.collections.length} collections registered).`,
				);
			},
			"astro:server:setup": ({ server }) => {
				if (!isDev) {
					return;
				}
				server.middlewares.use(createStudioApiMiddleware(resolved));
			},
		},
	};
}
