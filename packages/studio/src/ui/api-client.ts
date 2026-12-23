import type {
	CreateStyle,
	FrontmatterData,
	MediaUploadResult,
	StudioFieldDef,
	StudioItemDetail,
	StudioItemSummary,
} from "../types.ts";

const API_BASE = "/_studio/api";

export interface StudioConfigCollection {
	name: string;
	label: string;
	dir: string;
	defaultCreateStyle: CreateStyle;
	fields: readonly StudioFieldDef[];
}

export interface StudioConfigResponse {
	collections: StudioConfigCollection[];
	media: {
		maxWidth: number;
		webpQuality: number;
	};
}

export interface CreateItemPayload {
	collection: string;
	slug: string;
	parentId?: string;
	copyMediaFromId?: string;
	title?: string;
	frontmatter?: FrontmatterData;
	body?: string;
	createStyle?: CreateStyle;
}

export interface UpdateItemPayload {
	collection: string;
	id: string;
	frontmatter: FrontmatterData;
	body: string;
}

export interface DeleteItemResponse {
	ok: true;
	collection: string;
	id: string;
}

export interface RenderPreviewPayload {
	collection: string;
	id: string;
	isBundle: boolean;
	frontmatter: FrontmatterData;
	body: string;
}

export interface RenderPreviewResponse {
	html: string;
	coverUrl: string | null;
	readingTime: {
		minutes: number;
		words: number;
	};
	renderMs: number;
}

export class StudioApiClientError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.name = "StudioApiClientError";
		this.status = status;
		this.code = code;
	}
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
	let response: Response;
	try {
		response = await fetch(url, {
			cache: "no-store",
			...init,
		});
	} catch (error) {
		throw new StudioApiClientError(
			0,
			"NETWORK_ERROR",
			error instanceof Error
				? error.message
				: "Failed to connect to Studio API.",
		);
	}

	let payload: unknown = null;
	const text = await response.text();
	if (text.length > 0) {
		try {
			payload = JSON.parse(text);
		} catch {
			payload = null;
		}
	}

	if (!response.ok) {
		const errorObj =
			typeof payload === "object" &&
			payload !== null &&
			"error" in payload &&
			typeof (payload as { error?: unknown }).error === "object" &&
			(payload as { error?: unknown }).error !== null
				? (payload as { error: { code?: unknown; message?: unknown } }).error
				: undefined;
		const code =
			typeof errorObj?.code === "string" ? errorObj.code : "REQUEST_FAILED";
		const message =
			typeof errorObj?.message === "string"
				? errorObj.message
				: `Request failed with status ${response.status}.`;
		throw new StudioApiClientError(response.status, code, message);
	}

	return payload as T;
}

export function fetchConfig(): Promise<StudioConfigResponse> {
	return requestJson<StudioConfigResponse>(`${API_BASE}/config`);
}

export async function fetchItems(
	collection: string,
): Promise<StudioItemSummary[]> {
	const params = new URLSearchParams({ collection });
	const data = await requestJson<{
		collection: string;
		items: StudioItemSummary[];
	}>(`${API_BASE}/items?${params.toString()}`);
	return data.items;
}

export function fetchItem(
	collection: string,
	id: string,
): Promise<StudioItemDetail> {
	const params = new URLSearchParams({ collection, id });
	return requestJson<StudioItemDetail>(`${API_BASE}/item?${params.toString()}`);
}

export function createItem(
	payload: CreateItemPayload,
): Promise<StudioItemDetail> {
	return requestJson<StudioItemDetail>(`${API_BASE}/item`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
		},
		body: JSON.stringify(payload),
	});
}

export function updateItem(
	payload: UpdateItemPayload,
): Promise<StudioItemDetail> {
	return requestJson<StudioItemDetail>(`${API_BASE}/item`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
		},
		body: JSON.stringify(payload),
	});
}

export function deleteItem(
	collection: string,
	id: string,
	deleteMedia = false,
): Promise<DeleteItemResponse> {
	const params = new URLSearchParams({ collection, id });
	if (deleteMedia) {
		params.set("deleteMedia", "true");
	}
	return requestJson<DeleteItemResponse>(
		`${API_BASE}/item?${params.toString()}`,
		{
			method: "DELETE",
		},
	);
}

export function uploadMedia(
	collection: string,
	id: string,
	file: File,
): Promise<MediaUploadResult> {
	const formData = new FormData();
	formData.append("collection", collection);
	formData.append("id", id);
	formData.append("file", file);

	return requestJson<MediaUploadResult>(`${API_BASE}/media`, {
		method: "POST",
		body: formData,
	});
}

export function renderPreview(
	payload: RenderPreviewPayload,
	signal?: AbortSignal,
): Promise<RenderPreviewResponse> {
	return requestJson<RenderPreviewResponse>(`${API_BASE}/preview`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
		},
		body: JSON.stringify(payload),
		signal,
	});
}

export function suggestSlug(title: string): string {
	const ascii = title
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64)
		.replace(/-+$/g, "");

	if (ascii.length > 0) {
		return ascii;
	}

	const now = new Date();
	const y = String(now.getFullYear());
	const m = String(now.getMonth() + 1).padStart(2, "0");
	const d = String(now.getDate()).padStart(2, "0");
	return `untitled-${y}${m}${d}`;
}
