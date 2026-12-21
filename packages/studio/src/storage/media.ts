import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {
	type MediaAdapter,
	type MediaSaveContext,
	type MediaUploadResult,
	type ProcessedMediaFile,
	StudioError,
} from "../types.ts";

export const MAX_MEDIA_SIZE_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_WIDTH = 1920;
const DEFAULT_WEBP_QUALITY = 82;
const MAX_BASENAME_LENGTH = 64;

const RASTER_MIME_TYPES = new Set([
	"image/png",
	"image/jpeg",
	"image/jpg",
	"image/webp",
	"image/avif",
	"image/tiff",
]);

const RASTER_EXTENSIONS = new Set([
	".png",
	".jpg",
	".jpeg",
	".webp",
	".avif",
	".tif",
	".tiff",
]);

type MediaKind = "raster" | "gif" | "svg";

export interface PreprocessMediaInput {
	buffer: Buffer;
	filename: string;
	mimeType: string;
	maxWidth?: number;
	webpQuality?: number;
}

function normalizeMimeType(mimeType: string): string {
	return mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
}

function classifyMedia(filename: string, mimeType: string): MediaKind {
	const mime = normalizeMimeType(mimeType);
	const ext = path.posix.extname(filename.replace(/\\/g, "/")).toLowerCase();

	if (mime && mime !== "application/octet-stream") {
		if (mime === "image/gif") {
			return "gif";
		}
		if (mime === "image/svg+xml") {
			return "svg";
		}
		if (RASTER_MIME_TYPES.has(mime)) {
			return "raster";
		}
		throw new StudioError(
			415,
			"UNSUPPORTED_MEDIA_TYPE",
			`Unsupported media MIME type: "${mimeType}".`,
		);
	}

	if (ext === ".gif") {
		return "gif";
	}
	if (ext === ".svg") {
		return "svg";
	}
	if (RASTER_EXTENSIONS.has(ext)) {
		return "raster";
	}

	throw new StudioError(
		415,
		"UNSUPPORTED_MEDIA_TYPE",
		`Unsupported media file type: "${filename}" (${mimeType || "unknown MIME"}).`,
	);
}

export function sanitizeMediaFilename(
	originalFilename: string,
	outputExt: string,
): string {
	const normalizedPath = originalFilename.replace(/\\/g, "/");
	const base = path.posix.basename(normalizedPath);
	const ext = path.posix.extname(base);
	const rawName = ext ? base.slice(0, -ext.length) : base;

	const sanitized = rawName
		.normalize("NFKD")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, MAX_BASENAME_LENGTH)
		.replace(/-+$/g, "");

	const safeBase = sanitized.length > 0 ? sanitized : "image";
	const cleanExt = outputExt.replace(/^\.+/, "").toLowerCase();
	return `${Date.now()}-${safeBase}.${cleanExt}`;
}

export async function preprocessMedia(
	input: PreprocessMediaInput,
): Promise<ProcessedMediaFile> {
	if (!Buffer.isBuffer(input.buffer) || input.buffer.byteLength === 0) {
		throw new StudioError(
			400,
			"INVALID_INPUT",
			"Uploaded media file is empty.",
		);
	}

	if (input.buffer.byteLength > MAX_MEDIA_SIZE_BYTES) {
		throw new StudioError(
			413,
			"PAYLOAD_TOO_LARGE",
			`Media file exceeds the maximum allowed size of ${MAX_MEDIA_SIZE_BYTES / (1024 * 1024)} MB.`,
		);
	}

	const kind = classifyMedia(input.filename, input.mimeType);

	if (kind === "gif") {
		let width: number | undefined;
		let height: number | undefined;
		try {
			const meta = await sharp(input.buffer).metadata();
			width = meta.width;
			height = meta.height;
		} catch {
			// Pass through GIF buffer untouched even if metadata probing fails.
		}
		const processed: ProcessedMediaFile = {
			buffer: input.buffer,
			filename: sanitizeMediaFilename(input.filename, "gif"),
			ext: "gif",
			mimeType: "image/gif",
			size: input.buffer.byteLength,
		};
		if (width !== undefined) processed.width = width;
		if (height !== undefined) processed.height = height;
		return processed;
	}

	if (kind === "svg") {
		return {
			buffer: input.buffer,
			filename: sanitizeMediaFilename(input.filename, "svg"),
			ext: "svg",
			mimeType: "image/svg+xml",
			size: input.buffer.byteLength,
		};
	}

	const maxWidth = input.maxWidth ?? DEFAULT_MAX_WIDTH;
	const webpQuality = input.webpQuality ?? DEFAULT_WEBP_QUALITY;

	try {
		const { data, info } = await sharp(input.buffer)
			.rotate()
			.resize({ width: maxWidth, withoutEnlargement: true })
			.webp({ quality: webpQuality })
			.toBuffer({ resolveWithObject: true });

		return {
			buffer: data,
			filename: sanitizeMediaFilename(input.filename, "webp"),
			ext: "webp",
			mimeType: "image/webp",
			size: info.size,
			width: info.width,
			height: info.height,
		};
	} catch (error) {
		throw new StudioError(
			415,
			"UNSUPPORTED_MEDIA_TYPE",
			`Failed to process image "${input.filename}": ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

export class LocalMediaAdapter implements MediaAdapter {
	async upload(
		file: ProcessedMediaFile,
		ctx: MediaSaveContext,
	): Promise<MediaUploadResult> {
		const safeFilename = path.basename(file.filename);
		if (
			safeFilename.length === 0 ||
			safeFilename !== file.filename ||
			safeFilename.includes("..") ||
			safeFilename.includes("/") ||
			safeFilename.includes("\\")
		) {
			throw new StudioError(
				400,
				"INVALID_INPUT",
				`Invalid media filename "${file.filename}".`,
			);
		}

		let targetDir: string;
		let url: string;

		if (ctx.isBundle) {
			targetDir = path.resolve(ctx.itemDir);
			url = `./${safeFilename}`;
		} else {
			const slugSegments = ctx.slug.split("/");
			if (
				ctx.slug.length === 0 ||
				ctx.slug.includes("\\") ||
				ctx.slug.includes("\0") ||
				slugSegments.some(
					(segment) =>
						segment.length === 0 || segment === "." || segment === "..",
				)
			) {
				throw new StudioError(
					400,
					"INVALID_SLUG",
					`Invalid media slug "${ctx.slug}".`,
				);
			}
			const mediaRoot = path.resolve(ctx.publicDir, "media");
			targetDir = path.resolve(
				path.join(ctx.publicDir, "media", ctx.collection, ...slugSegments),
			);
			if (!targetDir.startsWith(`${mediaRoot}${path.sep}`)) {
				throw new StudioError(
					400,
					"INVALID_SLUG",
					"Resolved media directory escapes public/media.",
				);
			}
			url = `/media/${ctx.collection}/${slugSegments.join("/")}/${safeFilename}`;
		}

		await fs.mkdir(targetDir, { recursive: true });
		const targetPath = path.resolve(targetDir, safeFilename);
		if (!targetPath.startsWith(`${targetDir}${path.sep}`)) {
			throw new StudioError(
				400,
				"INVALID_INPUT",
				"Resolved media file path escapes target directory.",
			);
		}

		const bytes = new Uint8Array(
			file.buffer.buffer,
			file.buffer.byteOffset,
			file.buffer.byteLength,
		);
		await fs.writeFile(targetPath, bytes);

		const result: MediaUploadResult = {
			url,
			filename: safeFilename,
			mimeType: file.mimeType,
			size: file.size,
		};
		if (file.width !== undefined) result.width = file.width;
		if (file.height !== undefined) result.height = file.height;
		return result;
	}
}
