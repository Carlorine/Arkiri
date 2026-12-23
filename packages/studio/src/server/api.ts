import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { MAX_MEDIA_SIZE_BYTES, preprocessMedia } from "../storage/media.ts";
import {
	type CreateStyle,
	type MediaAdapter,
	type ResolvedStudioOptions,
	type StorageAdapter,
	StudioError,
	type StudioFieldDef,
} from "../types.ts";
import type { StudioPreviewRenderer } from "./preview-renderer.ts";

export const STUDIO_API_PREFIX = "/_studio/api";

const MAX_JSON_BODY_BYTES = 5 * 1024 * 1024;
const MULTIPART_OVERHEAD_BYTES = 2 * 1024 * 1024;
const MAX_MULTIPART_BODY_BYTES =
	MAX_MEDIA_SIZE_BYTES + MULTIPART_OVERHEAD_BYTES;

const READABLE_MEDIA_MIME_TYPES: Readonly<Record<string, string>> = {
	".webp": "image/webp",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".svg": "image/svg+xml; charset=utf-8",
	".avif": "image/avif",
	".tif": "image/tiff",
	".tiff": "image/tiff",
};

export interface SerializedCollectionConfig {
	name: string;
	label: string;
	dir: string;
	defaultCreateStyle: CreateStyle;
	fields: readonly StudioFieldDef[];
}

export interface StudioApiDependencies {
	options: ResolvedStudioOptions;
	storage: StorageAdapter;
	mediaAdapter: MediaAdapter;
	previewRenderer?: StudioPreviewRenderer;
	onContentChange?: () => Promise<void>;
}

export type StudioConnectMiddleware = (
	req: IncomingMessage,
	res: ServerResponse,
	next: () => void,
) => void;

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
	if (res.writableEnded) {
		return;
	}
	res.statusCode = statusCode;
	res.setHeader("Cache-Control", "no-store");
	res.setHeader("Content-Type", "application/json; charset=utf-8");
	res.end(JSON.stringify(payload));
}

function sendError(res: ServerResponse, error: unknown) {
	if (error instanceof StudioError) {
		sendJson(res, error.status, {
			error: {
				code: error.code,
				message: error.message,
			},
		});
		return;
	}

	const message =
		error instanceof Error ? error.message : "Internal server error.";
	sendJson(res, 500, {
		error: {
			code: "INTERNAL_ERROR",
			message,
		},
	});
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getHeaderString(
	req: IncomingMessage,
	name: string,
): string | undefined {
	const value = req.headers[name.toLowerCase()];
	if (typeof value === "string") {
		return value;
	}
	if (Array.isArray(value)) {
		return value[0];
	}
	return undefined;
}

function requireNonEmptyString(value: unknown, fieldName: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new StudioError(
			400,
			"INVALID_INPUT",
			`Missing or invalid required parameter "${fieldName}".`,
		);
	}
	return value.trim();
}

function parseBooleanFlag(value: unknown): boolean {
	if (typeof value === "boolean") {
		return value;
	}
	if (typeof value === "string") {
		const normalized = value.trim().toLowerCase();
		return normalized === "true" || normalized === "1";
	}
	return false;
}

function readRequestBuffer(
	req: IncomingMessage,
	maxBytes: number,
): Promise<Buffer> {
	const contentLengthHeader = getHeaderString(req, "content-length");
	if (contentLengthHeader) {
		const declaredLength = Number.parseInt(contentLengthHeader, 10);
		if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
			req.resume();
			return Promise.reject(
				new StudioError(
					413,
					"PAYLOAD_TOO_LARGE",
					`Request body exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
				),
			);
		}
	}

	return new Promise((resolve, reject) => {
		const chunks: Uint8Array[] = [];
		let totalBytes = 0;
		let settled = false;

		const fail = (err: Error) => {
			if (settled) return;
			settled = true;
			reject(err);
		};

		req.on("data", (chunk: Buffer | string) => {
			if (settled) return;
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			totalBytes += buf.byteLength;
			if (totalBytes > maxBytes) {
				req.resume();
				fail(
					new StudioError(
						413,
						"PAYLOAD_TOO_LARGE",
						`Request body exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
					),
				);
				return;
			}
			chunks.push(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
		});

		req.on("end", () => {
			if (settled) return;
			settled = true;
			resolve(Buffer.concat(chunks, totalBytes));
		});

		req.on("error", (err) => {
			fail(err);
		});

		req.on("aborted", () => {
			fail(
				new StudioError(400, "INVALID_INPUT", "Request stream was aborted."),
			);
		});
	});
}

async function readJsonBody(
	req: IncomingMessage,
	allowEmpty = false,
): Promise<Record<string, unknown>> {
	const raw = await readRequestBuffer(req, MAX_JSON_BODY_BYTES);
	const text = raw.toString("utf8").trim();
	if (text.length === 0) {
		if (allowEmpty) {
			return {};
		}
		throw new StudioError(400, "INVALID_INPUT", "Request body is required.");
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new StudioError(
			400,
			"INVALID_INPUT",
			"Request body contains malformed JSON.",
		);
	}

	if (!isPlainObject(parsed)) {
		throw new StudioError(
			400,
			"INVALID_INPUT",
			"Request JSON body must be an object.",
		);
	}

	return parsed;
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

async function handleMediaUpload(
	req: IncomingMessage,
	url: URL,
	deps: StudioApiDependencies,
) {
	const contentType = getHeaderString(req, "content-type") ?? "";
	let collection: string | undefined;
	let id: string | undefined;
	let filename: string | undefined;
	let mimeType: string | undefined;
	let buffer: Buffer;

	if (contentType.toLowerCase().includes("multipart/form-data")) {
		const rawBody = await readRequestBuffer(req, MAX_MULTIPART_BODY_BYTES);
		const bodyBuffer = new ArrayBuffer(rawBody.byteLength);
		new Uint8Array(bodyBuffer).set(rawBody);

		let formData: FormData;
		try {
			const webRequest = new Request("http://localhost/_studio/api/media", {
				method: "POST",
				headers: { "content-type": contentType },
				body: bodyBuffer,
			});
			formData = await webRequest.formData();
		} catch {
			throw new StudioError(
				400,
				"INVALID_INPUT",
				"Failed to parse multipart/form-data request.",
			);
		}

		const fileField = formData.get("file");
		if (!(fileField instanceof Blob)) {
			throw new StudioError(
				400,
				"INVALID_INPUT",
				'Missing uploaded file field "file" in multipart form data.',
			);
		}

		const formCollection = formData.get("collection");
		const formId = formData.get("id");
		collection =
			typeof formCollection === "string" && formCollection.trim().length > 0
				? formCollection
				: (url.searchParams.get("collection") ??
					getHeaderString(req, "x-studio-collection"));
		id =
			typeof formId === "string" && formId.trim().length > 0
				? formId
				: (url.searchParams.get("id") ?? getHeaderString(req, "x-studio-id"));

		const arrayBuffer = await fileField.arrayBuffer();
		buffer = Buffer.from(arrayBuffer);
		filename =
			"name" in fileField &&
			typeof fileField.name === "string" &&
			fileField.name.length > 0
				? fileField.name
				: (url.searchParams.get("filename") ??
					getHeaderString(req, "x-studio-filename") ??
					"image");
		mimeType = fileField.type || "application/octet-stream";
	} else {
		buffer = await readRequestBuffer(req, MAX_MEDIA_SIZE_BYTES);
		collection =
			url.searchParams.get("collection") ??
			getHeaderString(req, "x-studio-collection");
		id = url.searchParams.get("id") ?? getHeaderString(req, "x-studio-id");
		filename =
			url.searchParams.get("filename") ??
			getHeaderString(req, "x-studio-filename") ??
			"image";
		mimeType = contentType || "application/octet-stream";
	}

	const validCollection = requireNonEmptyString(collection, "collection");
	const validId = requireNonEmptyString(id, "id");

	const ctx = await deps.storage.resolveMediaContext(validCollection, validId);
	const processed = await preprocessMedia({
		buffer,
		filename,
		mimeType,
		maxWidth: deps.options.media.maxWidth,
		webpQuality: deps.options.media.webpQuality,
	});
	return deps.mediaAdapter.upload(processed, ctx);
}

async function readSafeImageFile(
	rootDir: string,
	relSegments: readonly string[],
): Promise<Buffer | null> {
	const resolvedRoot = path.resolve(rootDir);
	const candidate = path.resolve(resolvedRoot, ...relSegments);
	if (!candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
		return null;
	}

	let realRoot: string;
	let realCandidate: string;
	try {
		[realRoot, realCandidate] = await Promise.all([
			fs.realpath(resolvedRoot),
			fs.realpath(candidate),
		]);
	} catch {
		return null;
	}

	if (!realCandidate.startsWith(`${realRoot}${path.sep}`)) {
		return null;
	}

	try {
		const stat = await fs.stat(realCandidate);
		if (!stat.isFile()) {
			return null;
		}
		return await fs.readFile(realCandidate);
	} catch {
		return null;
	}
}

async function handleMediaRead(
	url: URL,
	res: ServerResponse,
	deps: StudioApiDependencies,
): Promise<void> {
	const validCollection = requireNonEmptyString(
		url.searchParams.get("collection"),
		"collection",
	);
	const validId = requireNonEmptyString(url.searchParams.get("id"), "id");
	const rawFile = requireNonEmptyString(url.searchParams.get("file"), "file");

	if (rawFile.includes("\\") || rawFile.includes("\0")) {
		throw new StudioError(
			400,
			"INVALID_INPUT",
			`Invalid media file path "${rawFile}".`,
		);
	}

	const cleaned = rawFile.replace(/^(?:\.\/)+/, "");
	if (cleaned.length === 0 || cleaned.startsWith("/")) {
		throw new StudioError(
			400,
			"INVALID_INPUT",
			`Invalid media file path "${rawFile}".`,
		);
	}

	const segments = cleaned.split("/");
	if (
		segments.some(
			(seg) =>
				seg.length === 0 || seg === "." || seg === ".." || seg.startsWith("."),
		)
	) {
		throw new StudioError(
			400,
			"INVALID_INPUT",
			`Invalid media file path "${rawFile}".`,
		);
	}

	const ext = path.posix.extname(cleaned).toLowerCase();
	const mimeType = READABLE_MEDIA_MIME_TYPES[ext];
	if (!mimeType) {
		throw new StudioError(
			415,
			"UNSUPPORTED_MEDIA_TYPE",
			`Unsupported media file extension for "${cleaned}".`,
		);
	}

	const ctx = await deps.storage.resolveMediaContext(validCollection, validId);

	let buffer: Buffer | null = null;
	if (ctx.isBundle) {
		buffer = await readSafeImageFile(ctx.itemDir, segments);
	}

	if (!buffer) {
		const slugSegments = ctx.slug.split("/");
		if (
			ctx.slug.length > 0 &&
			!ctx.slug.includes("\\") &&
			!ctx.slug.includes("\0") &&
			slugSegments.every((seg) => seg.length > 0 && seg !== "." && seg !== "..")
		) {
			const mediaRoot = path.resolve(ctx.publicDir, "media");
			const itemMediaDir = path.resolve(
				mediaRoot,
				ctx.collection,
				...slugSegments,
			);
			if (itemMediaDir.startsWith(`${mediaRoot}${path.sep}`)) {
				buffer = await readSafeImageFile(itemMediaDir, segments);
			}
		}
	}

	if (!buffer) {
		throw new StudioError(
			404,
			"NOT_FOUND",
			`Media file "${cleaned}" not found for "${validCollection}/${validId}".`,
		);
	}

	if (res.writableEnded) {
		return;
	}
	res.statusCode = 200;
	res.setHeader("Cache-Control", "no-store");
	res.setHeader("Content-Type", mimeType);
	res.setHeader("Content-Length", String(buffer.byteLength));
	res.setHeader("X-Content-Type-Options", "nosniff");
	if (ext === ".svg") {
		res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
	}
	res.end(buffer);
}

async function handleApiRequest(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	deps: StudioApiDependencies,
): Promise<void> {
	const pathname = url.pathname;
	const method = (req.method ?? "GET").toUpperCase();

	if (pathname === `${STUDIO_API_PREFIX}/config`) {
		if (method !== "GET") {
			throw new StudioError(
				405,
				"INVALID_INPUT",
				`Method ${method} not allowed for ${pathname}.`,
			);
		}
		sendJson(res, 200, {
			collections: serializeCollections(deps.options),
			media: {
				maxWidth: deps.options.media.maxWidth,
				webpQuality: deps.options.media.webpQuality,
			},
		});
		return;
	}

	if (pathname === `${STUDIO_API_PREFIX}/items`) {
		if (method !== "GET") {
			throw new StudioError(
				405,
				"INVALID_INPUT",
				`Method ${method} not allowed for ${pathname}.`,
			);
		}
		const collection = requireNonEmptyString(
			url.searchParams.get("collection"),
			"collection",
		);
		const items = await deps.storage.listItems(collection);
		sendJson(res, 200, { collection, items });
		return;
	}

	if (pathname === `${STUDIO_API_PREFIX}/item`) {
		if (method === "GET") {
			const collection = requireNonEmptyString(
				url.searchParams.get("collection"),
				"collection",
			);
			const id = requireNonEmptyString(url.searchParams.get("id"), "id");
			const item = await deps.storage.getItem(collection, id);
			sendJson(res, 200, item);
			return;
		}

		if (method === "POST") {
			const body = await readJsonBody(req);
			const collection = requireNonEmptyString(body.collection, "collection");
			const slug = requireNonEmptyString(body.slug, "slug");

			if (body.parentId !== undefined && typeof body.parentId !== "string") {
				throw new StudioError(
					400,
					"INVALID_INPUT",
					'Field "parentId" must be a string.',
				);
			}
			let parentId: string | undefined;
			if (typeof body.parentId === "string") {
				const trimmedParentId = body.parentId.trim();
				if (trimmedParentId.length === 0) {
					throw new StudioError(
						400,
						"INVALID_INPUT",
						'Field "parentId" must be a non-empty string when provided.',
					);
				}
				parentId = trimmedParentId;
			}
			if (
				body.copyMediaFromId !== undefined &&
				typeof body.copyMediaFromId !== "string"
			) {
				throw new StudioError(
					400,
					"INVALID_INPUT",
					'Field "copyMediaFromId" must be a string.',
				);
			}
			let copyMediaFromId: string | undefined;
			if (typeof body.copyMediaFromId === "string") {
				const trimmedCopyFrom = body.copyMediaFromId.trim();
				if (trimmedCopyFrom.length === 0) {
					throw new StudioError(
						400,
						"INVALID_INPUT",
						'Field "copyMediaFromId" must be a non-empty string when provided.',
					);
				}
				copyMediaFromId = trimmedCopyFrom;
			}
			if (body.title !== undefined && typeof body.title !== "string") {
				throw new StudioError(
					400,
					"INVALID_INPUT",
					'Field "title" must be a string.',
				);
			}
			if (body.frontmatter !== undefined && !isPlainObject(body.frontmatter)) {
				throw new StudioError(
					400,
					"INVALID_INPUT",
					'Field "frontmatter" must be an object.',
				);
			}
			if (body.body !== undefined && typeof body.body !== "string") {
				throw new StudioError(
					400,
					"INVALID_INPUT",
					'Field "body" must be a string.',
				);
			}
			if (
				body.createStyle !== undefined &&
				body.createStyle !== "bundle" &&
				body.createStyle !== "file"
			) {
				throw new StudioError(
					400,
					"INVALID_INPUT",
					'Field "createStyle" must be "bundle" or "file".',
				);
			}

			const created = await deps.storage.createItem(collection, {
				slug,
				parentId,
				copyMediaFromId,
				title: body.title,
				frontmatter: body.frontmatter,
				body: body.body,
				createStyle: body.createStyle,
			});
			await deps.onContentChange?.();
			sendJson(res, 201, created);
			return;
		}

		if (method === "PUT") {
			const body = await readJsonBody(req);
			const collection = requireNonEmptyString(body.collection, "collection");
			const id = requireNonEmptyString(body.id, "id");
			if (!isPlainObject(body.frontmatter)) {
				throw new StudioError(
					400,
					"INVALID_INPUT",
					'Field "frontmatter" must be an object.',
				);
			}
			if (typeof body.body !== "string") {
				throw new StudioError(
					400,
					"INVALID_INPUT",
					'Field "body" must be a string.',
				);
			}

			const updated = await deps.storage.updateItem(collection, id, {
				frontmatter: body.frontmatter,
				body: body.body,
			});
			await deps.onContentChange?.();
			sendJson(res, 200, updated);
			return;
		}

		if (method === "DELETE") {
			let collection = url.searchParams.get("collection") ?? undefined;
			let id = url.searchParams.get("id") ?? undefined;
			let deleteMedia = parseBooleanFlag(url.searchParams.get("deleteMedia"));

			if (!collection || !id) {
				const body = await readJsonBody(req, true);
				if (!collection && typeof body.collection === "string") {
					collection = body.collection;
				}
				if (!id && typeof body.id === "string") {
					id = body.id;
				}
				if (body.deleteMedia !== undefined) {
					deleteMedia = parseBooleanFlag(body.deleteMedia);
				}
			}

			const validCollection = requireNonEmptyString(collection, "collection");
			const validId = requireNonEmptyString(id, "id");
			await deps.storage.deleteItem(validCollection, validId, {
				deleteMedia,
			});
			await deps.onContentChange?.();
			sendJson(res, 200, {
				ok: true,
				collection: validCollection,
				id: validId,
			});
			return;
		}

		throw new StudioError(
			405,
			"INVALID_INPUT",
			`Method ${method} not allowed for ${pathname}.`,
		);
	}

	if (pathname === `${STUDIO_API_PREFIX}/media`) {
		if (method === "GET") {
			await handleMediaRead(url, res, deps);
			return;
		}
		if (method === "POST") {
			const result = await handleMediaUpload(req, url, deps);
			sendJson(res, 201, result);
			return;
		}
		throw new StudioError(
			405,
			"INVALID_INPUT",
			`Method ${method} not allowed for ${pathname}.`,
		);
	}

	if (pathname === `${STUDIO_API_PREFIX}/preview`) {
		if (method !== "POST") {
			throw new StudioError(
				405,
				"INVALID_INPUT",
				`Method ${method} not allowed for ${pathname}.`,
			);
		}
		if (!deps.previewRenderer) {
			throw new StudioError(
				503,
				"INTERNAL_ERROR",
				"Live preview renderer is not available.",
			);
		}

		const payload = await readJsonBody(req);
		if (typeof payload.body !== "string") {
			throw new StudioError(
				400,
				"INVALID_INPUT",
				'Field "body" must be a string.',
			);
		}
		if (
			payload.frontmatter !== undefined &&
			!isPlainObject(payload.frontmatter)
		) {
			throw new StudioError(
				400,
				"INVALID_INPUT",
				'Field "frontmatter" must be an object.',
			);
		}
		const collection =
			typeof payload.collection === "string" ? payload.collection.trim() : "";
		const id = typeof payload.id === "string" ? payload.id.trim() : "";
		const isBundle = Boolean(payload.isBundle);
		const frontmatter = isPlainObject(payload.frontmatter)
			? payload.frontmatter
			: {};

		const rendered = await deps.previewRenderer.render({
			collection,
			id,
			isBundle,
			frontmatter,
			body: payload.body,
		});
		sendJson(res, 200, rendered);
		return;
	}

	throw new StudioError(
		404,
		"NOT_FOUND",
		`Unknown Studio API endpoint: ${method} ${pathname}`,
	);
}

export function createStudioApiMiddleware(
	deps: StudioApiDependencies,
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

		let url: URL;
		try {
			url = new URL(rawUrl, "http://localhost");
		} catch {
			sendError(
				res,
				new StudioError(400, "INVALID_INPUT", "Invalid request URL."),
			);
			return;
		}

		void handleApiRequest(req, res, url, deps).catch((error) => {
			sendError(res, error);
		});
	};
}
