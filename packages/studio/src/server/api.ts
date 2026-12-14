import type { IncomingMessage, ServerResponse } from "node:http";
import type { ResolvedStudioOptions, StudioFieldDef } from "../types.ts";

export const STUDIO_API_PREFIX = "/_studio/api";

export interface SerializedCollectionConfig {
	name: string;
	label: string;
	dir: string;
	defaultCreateStyle: "bundle" | "file";
	fields: readonly StudioFieldDef[];
}

export type StudioConnectMiddleware = (
	req: IncomingMessage,
	res: ServerResponse,
	next: () => void,
) => void;

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
	res.statusCode = statusCode;
	res.setHeader("Content-Type", "application/json; charset=utf-8");
	res.end(JSON.stringify(payload));
}

export function serializeCollections(
	options: ResolvedStudioOptions,
): SerializedCollectionConfig[] {
	return options.collections.map((collection) => ({
		name: collection.name,
		label: collection.label,
		dir: collection.dir,
		defaultCreateStyle: collection.defaultCreateStyle,
		fields: collection.fields,
	}));
}

export function createStudioApiMiddleware(
	options: ResolvedStudioOptions,
): StudioConnectMiddleware {
	return (req, res, next) => {
		const rawUrl = req.url ?? "";
		if (
			rawUrl !== STUDIO_API_PREFIX &&
			!rawUrl.startsWith(`${STUDIO_API_PREFIX}/`) &&
			!rawUrl.startsWith(`${STUDIO_API_PREFIX}?`)
		) {
			next();
			return;
		}

		const pathname = new URL(rawUrl, "http://localhost").pathname;
		const method = (req.method ?? "GET").toUpperCase();

		if (method === "GET" && pathname === `${STUDIO_API_PREFIX}/config`) {
			sendJson(res, 200, {
				collections: serializeCollections(options),
				media: {
					maxWidth: options.media.maxWidth,
					webpQuality: options.media.webpQuality,
				},
			});
			return;
		}

		sendJson(res, 501, {
			error: "Not implemented",
			message: `Studio API endpoint ${method} ${pathname} is scheduled for Milestone 2.`,
		});
	};
}
