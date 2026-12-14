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

export type FrontmatterData = Record<string, FrontmatterValue | undefined>;

export interface StudioItemSummary {
	id: string;
	slug: string;
	collection: string;
	filePath: string;
	isBundle: boolean;
	title: string;
	published?: string;
	updated?: string;
	draft: boolean;
	category?: string;
	tags?: readonly string[];
	frontmatter: FrontmatterData;
	previewUrl: string;
}

export interface StudioItemDetail extends StudioItemSummary {
	body: string;
	media?: readonly string[];
}

export interface CreateItemInput {
	slug: string;
	frontmatter: FrontmatterData;
	body?: string;
	style?: CreateStyle;
}

export interface UpdateItemInput {
	frontmatter: FrontmatterData;
	body: string;
}

export interface DeleteItemOptions {
	removeAssets?: boolean;
}

export interface StorageAdapter {
	listItems(collection: string): Promise<StudioItemSummary[]>;
	getItem(collection: string, id: string): Promise<StudioItemDetail | null>;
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
}

export interface MediaProcessingOptions {
	maxWidth?: number;
	webpQuality?: number;
}

export interface MediaUploadInput {
	data: Uint8Array;
	filename: string;
	mimeType: string;
	collection: string;
	slug: string;
	isBundle: boolean;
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
		input: MediaUploadInput,
		options?: MediaProcessingOptions,
	): Promise<MediaUploadResult>;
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
