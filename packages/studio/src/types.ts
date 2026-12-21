export type FieldType =
	| "string"
	| "text"
	| "date"
	| "boolean"
	| "string[]"
	| "enum"
	| "image"
	| "url";

export type CreateStyle = "bundle" | "file";

export type StudioErrorCode =
	| "INVALID_INPUT"
	| "INVALID_SLUG"
	| "NOT_FOUND"
	| "CONFLICT"
	| "PAYLOAD_TOO_LARGE"
	| "UNSUPPORTED_MEDIA_TYPE"
	| "INTERNAL_ERROR";

export class StudioError extends Error {
	readonly status: number;
	readonly code: StudioErrorCode;

	constructor(status: number, code: StudioErrorCode, message: string) {
		super(message);
		this.name = "StudioError";
		this.status = status;
		this.code = code;
	}
}

export interface StudioFieldDef {
	name: string;
	label: string;
	type: FieldType;
	required?: boolean;
	default?: string | boolean | readonly string[];
	options?: readonly string[];
	description?: string;
}

export interface StudioCollectionConfig {
	name: string;
	label: string;
	dir: string;
	defaultCreateStyle: CreateStyle;
	previewUrl: (slug: string) => string;
	fields: readonly StudioFieldDef[];
}

export type FrontmatterValue =
	| string
	| number
	| boolean
	| Date
	| null
	| readonly string[];

export type FrontmatterData = Record<string, unknown>;

export interface StudioItemSummary {
	id: string;
	slug: string;
	parentId?: string;
	collection: string;
	title: string;
	published: string;
	updated?: string;
	draft: boolean;
	category?: string;
	tags?: string[];
	status?: string;
	featured?: boolean;
	group?: string;
	isBundle: boolean;
	filePath: string;
	previewUrl: string;
}

export interface StudioItemDetail extends StudioItemSummary {
	frontmatter: Record<string, unknown>;
	body: string;
	media: string[];
}

export interface CreateItemInput {
	slug: string;
	parentId?: string;
	copyMediaFromId?: string;
	title?: string;
	frontmatter?: Record<string, unknown>;
	body?: string;
	createStyle?: CreateStyle;
}

export interface UpdateItemInput {
	frontmatter: Record<string, unknown>;
	body: string;
}

export interface DeleteItemOptions {
	deleteMedia?: boolean;
}

export interface LocalFsStorageOptions {
	contentRoot: string;
	publicDir: string;
	collections: readonly StudioCollectionConfig[];
}

export interface MediaProcessingOptions {
	maxWidth?: number;
	webpQuality?: number;
}

export interface MediaUploadRequest {
	collection: string;
	id: string;
	filename: string;
	mimeType: string;
	buffer: Buffer;
}

export interface ProcessedMediaFile {
	buffer: Buffer;
	filename: string;
	ext: string;
	mimeType: string;
	size: number;
	width?: number;
	height?: number;
}

export interface MediaSaveContext {
	collection: string;
	slug: string;
	isBundle: boolean;
	itemDir: string;
	publicDir: string;
}

export interface MediaUploadResult {
	url: string;
	filename: string;
	mimeType: string;
	size: number;
	width?: number;
	height?: number;
}

export interface MediaAdapter {
	upload(
		file: ProcessedMediaFile,
		ctx: MediaSaveContext,
	): Promise<MediaUploadResult>;
}

export interface StorageAdapter {
	listItems(collection: string): Promise<StudioItemSummary[]>;
	getItem(collection: string, id: string): Promise<StudioItemDetail>;
	createItem(
		collection: string,
		input: CreateItemInput,
	): Promise<StudioItemDetail>;
	updateItem(
		collection: string,
		id: string,
		input: UpdateItemInput,
	): Promise<StudioItemDetail>;
	deleteItem(
		collection: string,
		id: string,
		options?: DeleteItemOptions,
	): Promise<void>;
	resolveMediaContext(
		collection: string,
		id: string,
	): Promise<MediaSaveContext>;
}

export interface StudioMediaOptions extends MediaProcessingOptions {
	adapter?: "local" | MediaAdapter;
}

export interface StudioOptions {
	contentRoot?: string;
	publicDir?: string;
	collections: readonly StudioCollectionConfig[];
	media?: StudioMediaOptions;
}

export interface ResolvedStudioOptions {
	contentRoot: string;
	publicDir: string;
	collections: readonly StudioCollectionConfig[];
	media: {
		adapter: "local" | MediaAdapter;
		maxWidth: number;
		webpQuality: number;
	};
}
