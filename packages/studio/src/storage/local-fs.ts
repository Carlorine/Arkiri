import type {
	CreateItemInput,
	DeleteItemOptions,
	MediaAdapter,
	MediaProcessingOptions,
	MediaUploadInput,
	MediaUploadResult,
	ResolvedStudioOptions,
	StorageAdapter,
	StudioItemDetail,
	StudioItemSummary,
	UpdateItemInput,
} from "../types.ts";

export class LocalFsStorageAdapter implements StorageAdapter {
	readonly options: ResolvedStudioOptions;

	constructor(options: ResolvedStudioOptions) {
		this.options = options;
	}

	async listItems(collection: string): Promise<StudioItemSummary[]> {
		throw new Error(
			`LocalFsStorageAdapter.listItems("${collection}") is scheduled for Milestone 2.`,
		);
	}

	async getItem(
		collection: string,
		id: string,
	): Promise<StudioItemDetail | null> {
		throw new Error(
			`LocalFsStorageAdapter.getItem("${collection}", "${id}") is scheduled for Milestone 2.`,
		);
	}

	async createItem(
		collection: string,
		input: CreateItemInput,
	): Promise<StudioItemDetail> {
		throw new Error(
			`LocalFsStorageAdapter.createItem("${collection}", "${input.slug}") is scheduled for Milestone 2.`,
		);
	}

	async updateItem(
		collection: string,
		id: string,
		_input: UpdateItemInput,
	): Promise<StudioItemDetail> {
		throw new Error(
			`LocalFsStorageAdapter.updateItem("${collection}", "${id}") is scheduled for Milestone 2.`,
		);
	}

	async deleteItem(
		collection: string,
		id: string,
		_options?: DeleteItemOptions,
	): Promise<void> {
		throw new Error(
			`LocalFsStorageAdapter.deleteItem("${collection}", "${id}") is scheduled for Milestone 2.`,
		);
	}
}

export class LocalFsMediaAdapter implements MediaAdapter {
	readonly options: ResolvedStudioOptions;

	constructor(options: ResolvedStudioOptions) {
		this.options = options;
	}

	async upload(
		input: MediaUploadInput,
		_options?: MediaProcessingOptions,
	): Promise<MediaUploadResult> {
		throw new Error(
			`LocalFsMediaAdapter.upload("${input.filename}") is scheduled for Milestone 2.`,
		);
	}
}
