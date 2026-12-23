import fs from "node:fs/promises";
import path from "node:path";
import {
	type CreateItemInput,
	type DeleteItemOptions,
	type LocalFsStorageOptions,
	type MediaSaveContext,
	type StorageAdapter,
	type StudioCollectionConfig,
	StudioError,
	type StudioItemDetail,
	type StudioItemSummary,
	type UpdateItemInput,
} from "../types.ts";
import {
	applyCollectionDefaults,
	formatDateToYmd,
	parseMarkdownDocument,
	serializeMarkdownDocument,
	validateFrontmatter,
} from "./frontmatter.ts";

const STRICT_SLUG_SEGMENT_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const MEDIA_EXTENSIONS = new Set([
	".webp",
	".png",
	".jpg",
	".jpeg",
	".gif",
	".svg",
	".avif",
	".tif",
	".tiff",
]);

interface ResolvedItemLocation {
	slug: string;
	absPath: string;
	itemDir: string;
	isBundle: boolean;
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
	return typeof error === "object" && error !== null && "code" in error;
}

async function pathExists(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

async function isFile(targetPath: string): Promise<boolean> {
	try {
		const stat = await fs.stat(targetPath);
		return stat.isFile();
	} catch {
		return false;
	}
}

function assertStrictLeafSlug(slug: unknown): string {
	if (typeof slug !== "string" || !STRICT_SLUG_SEGMENT_REGEX.test(slug)) {
		throw new StudioError(
			400,
			"INVALID_SLUG",
			`Invalid slug "${String(slug)}". Leaf slugs must match ^[a-z0-9]+(?:-[a-z0-9]+)*$.`,
		);
	}
	return slug;
}

function parseStrictNestedSlug(
	value: unknown,
	label = "slug",
): { slug: string; segments: string[] } {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.includes("\\") ||
		value.includes("\0") ||
		value.startsWith("/") ||
		value.endsWith("/")
	) {
		throw new StudioError(
			400,
			"INVALID_SLUG",
			`Invalid ${label} "${String(value)}". Segments must be POSIX "/"-separated and match ^[a-z0-9]+(?:-[a-z0-9]+)*$.`,
		);
	}

	const segments = value.split("/");
	for (const segment of segments) {
		if (!STRICT_SLUG_SEGMENT_REGEX.test(segment)) {
			throw new StudioError(
				400,
				"INVALID_SLUG",
				`Invalid ${label} "${value}". Each segment must match ^[a-z0-9]+(?:-[a-z0-9]+)*$.`,
			);
		}
	}

	return { slug: value, segments };
}

function findNearestParentIdInSet(
	slug: string,
	existingSlugs: ReadonlySet<string>,
): string | undefined {
	const segments = slug.split("/");
	for (let i = segments.length - 1; i >= 1; i--) {
		const candidate = segments.slice(0, i).join("/");
		if (existingSlugs.has(candidate)) {
			return candidate;
		}
	}
	return undefined;
}

async function dirContainsMarkdownFile(dirPath: string): Promise<boolean> {
	let entries: import("node:fs").Dirent[];
	try {
		entries = await fs.readdir(dirPath, { withFileTypes: true });
	} catch {
		return false;
	}

	for (const entry of entries) {
		if (entry.name.startsWith(".")) {
			continue;
		}
		const fullPath = path.join(dirPath, entry.name);
		if (entry.isFile() && entry.name.endsWith(".md")) {
			return true;
		}
		if (entry.isDirectory() && (await dirContainsMarkdownFile(fullPath))) {
			return true;
		}
	}
	return false;
}

async function unlinkMarkdownFilesRecursively(dirPath: string): Promise<void> {
	let entries: import("node:fs").Dirent[];
	try {
		entries = await fs.readdir(dirPath, { withFileTypes: true });
	} catch {
		return;
	}

	for (const entry of entries) {
		const fullPath = path.join(dirPath, entry.name);
		if (entry.isDirectory()) {
			await unlinkMarkdownFilesRecursively(fullPath);
		} else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
			await fs.unlink(fullPath).catch(() => {});
		}
	}
}

function assertWithinDir(parentDir: string, candidatePath: string): string {
	const resolvedParent = path.resolve(parentDir);
	const resolvedTarget = path.resolve(candidatePath);
	if (!resolvedTarget.startsWith(`${resolvedParent}${path.sep}`)) {
		throw new StudioError(
			400,
			"INVALID_SLUG",
			"Resolved path escapes allowed directory.",
		);
	}
	return resolvedTarget;
}

async function writeFileAtomic(
	targetPath: string,
	content: string,
): Promise<void> {
	const dir = path.dirname(targetPath);
	await fs.mkdir(dir, { recursive: true });
	const tmpName = `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
	const tmpPath = path.join(dir, tmpName);
	try {
		await fs.writeFile(tmpPath, content, "utf8");
		await fs.rename(tmpPath, targetPath);
	} catch (error) {
		await fs.unlink(tmpPath).catch(() => {});
		throw error;
	}
}

function toPosixRelativePath(rootDir: string, absPath: string): string {
	return path.relative(rootDir, absPath).split(path.sep).join("/");
}

function buildItemSummary(
	config: StudioCollectionConfig,
	contentRoot: string,
	location: ResolvedItemLocation,
	frontmatter: Record<string, unknown>,
	parentId?: string,
): StudioItemSummary {
	const title =
		typeof frontmatter.title === "string" && frontmatter.title.length > 0
			? frontmatter.title
			: location.slug;
	const published = formatDateToYmd(frontmatter.published) ?? "";
	const updated = formatDateToYmd(frontmatter.updated);
	const draft =
		typeof frontmatter.draft === "boolean" ? frontmatter.draft : false;

	const summary: StudioItemSummary = {
		id: location.slug,
		slug: location.slug,
		collection: config.name,
		title,
		published,
		draft,
		isBundle: location.isBundle,
		filePath: toPosixRelativePath(contentRoot, location.absPath),
		previewUrl: config.previewUrl(location.slug),
	};

	if (parentId !== undefined) {
		summary.parentId = parentId;
	}

	if (updated !== undefined) {
		summary.updated = updated;
	}
	if (typeof frontmatter.category === "string") {
		summary.category = frontmatter.category;
	}
	if (Array.isArray(frontmatter.tags)) {
		summary.tags = frontmatter.tags.filter(
			(tag): tag is string => typeof tag === "string",
		);
	}
	if (typeof frontmatter.status === "string") {
		summary.status = frontmatter.status;
	}
	if (typeof frontmatter.featured === "boolean") {
		summary.featured = frontmatter.featured;
	}
	if (typeof frontmatter.group === "string") {
		summary.group = frontmatter.group;
	}

	return summary;
}

export class LocalFsStorageAdapter implements StorageAdapter {
	private readonly contentRoot: string;
	private readonly publicDir: string;
	private readonly collections: Map<string, StudioCollectionConfig>;

	constructor(options: LocalFsStorageOptions) {
		this.contentRoot = path.resolve(options.contentRoot);
		this.publicDir = path.resolve(options.publicDir);
		this.collections = new Map(
			options.collections.map((collection) => [collection.name, collection]),
		);
	}

	private getCollectionConfig(collectionName: string): StudioCollectionConfig {
		const config = this.collections.get(collectionName);
		if (!config) {
			throw new StudioError(
				404,
				"NOT_FOUND",
				`Unknown collection "${collectionName}".`,
			);
		}
		return config;
	}

	private getCollectionDir(config: StudioCollectionConfig): string {
		return path.resolve(this.contentRoot, config.dir);
	}

	private async resolveExistingItem(
		config: StudioCollectionConfig,
		id: string,
	): Promise<ResolvedItemLocation> {
		const { slug: safeId, segments } = parseStrictNestedSlug(id, "item id");
		const collectionDir = this.getCollectionDir(config);

		const bundleDir = assertWithinDir(
			collectionDir,
			path.join(collectionDir, ...segments),
		);
		const bundleFile = assertWithinDir(
			collectionDir,
			path.join(bundleDir, "index.md"),
		);
		if (await isFile(bundleFile)) {
			return {
				slug: safeId,
				absPath: bundleFile,
				itemDir: bundleDir,
				isBundle: true,
			};
		}

		const singleFile = assertWithinDir(collectionDir, `${bundleDir}.md`);
		if (await isFile(singleFile)) {
			return {
				slug: safeId,
				absPath: singleFile,
				itemDir: path.dirname(singleFile),
				isBundle: false,
			};
		}

		throw new StudioError(
			404,
			"NOT_FOUND",
			`Item "${safeId}" not found in collection "${config.name}".`,
		);
	}

	private async findNearestParentId(
		config: StudioCollectionConfig,
		slug: string,
	): Promise<string | undefined> {
		const segments = slug.split("/");
		if (segments.length <= 1) {
			return undefined;
		}
		const collectionDir = this.getCollectionDir(config);
		for (let i = segments.length - 1; i >= 1; i--) {
			const ancestorSegments = segments.slice(0, i);
			const ancestorBase = assertWithinDir(
				collectionDir,
				path.join(collectionDir, ...ancestorSegments),
			);
			const ancestorBundle = assertWithinDir(
				collectionDir,
				path.join(ancestorBase, "index.md"),
			);
			const ancestorSingle = assertWithinDir(
				collectionDir,
				`${ancestorBase}.md`,
			);
			if ((await isFile(ancestorBundle)) || (await isFile(ancestorSingle))) {
				return ancestorSegments.join("/");
			}
		}
		return undefined;
	}

	private async promoteSingleFileToBundle(
		config: StudioCollectionConfig,
		location: ResolvedItemLocation,
	): Promise<ResolvedItemLocation> {
		if (location.isBundle) {
			return location;
		}
		const collectionDir = this.getCollectionDir(config);
		const parentSegments = location.slug.split("/");
		const targetBundleDir = assertWithinDir(
			collectionDir,
			path.join(collectionDir, ...parentSegments),
		);
		const targetBundleFile = assertWithinDir(
			collectionDir,
			path.join(targetBundleDir, "index.md"),
		);
		if (await pathExists(targetBundleFile)) {
			throw new StudioError(
				409,
				"CONFLICT",
				`Cannot promote "${location.slug}" because "${location.slug}/index.md" already exists.`,
			);
		}
		await fs.mkdir(targetBundleDir, { recursive: true });
		try {
			await fs.rename(location.absPath, targetBundleFile);
		} catch (error) {
			await fs.rmdir(targetBundleDir).catch(() => {});
			throw error;
		}
		return {
			slug: location.slug,
			absPath: targetBundleFile,
			itemDir: targetBundleDir,
			isBundle: true,
		};
	}

	private async listMediaInDir(
		dirPath: string,
		urlPrefix: string,
	): Promise<string[]> {
		let entries: import("node:fs").Dirent[];
		try {
			entries = await fs.readdir(dirPath, { withFileTypes: true });
		} catch (error) {
			if (isErrnoException(error) && error.code === "ENOENT") {
				return [];
			}
			throw error;
		}

		const files: string[] = [];
		for (const entry of entries) {
			if (!entry.isFile() || entry.name.startsWith(".")) {
				continue;
			}
			const ext = path.extname(entry.name).toLowerCase();
			if (MEDIA_EXTENSIONS.has(ext)) {
				files.push(`${urlPrefix}${entry.name}`);
			}
		}
		files.sort((a, b) => a.localeCompare(b));
		return files;
	}

	private async listItemMedia(
		config: StudioCollectionConfig,
		location: ResolvedItemLocation,
	): Promise<string[]> {
		const media: string[] = [];
		if (location.isBundle) {
			const bundleMedia = await this.listMediaInDir(location.itemDir, "./");
			media.push(...bundleMedia);
		}
		const publicMediaRoot = path.resolve(this.publicDir, "media");
		const publicMediaDir = assertWithinDir(
			publicMediaRoot,
			path.join(publicMediaRoot, config.name, ...location.slug.split("/")),
		);
		const publicMedia = await this.listMediaInDir(
			publicMediaDir,
			`/media/${config.name}/${location.slug}/`,
		);
		media.push(...publicMedia);
		return media;
	}

	async listItems(collection: string): Promise<StudioItemSummary[]> {
		const config = this.getCollectionConfig(collection);
		const collectionDir = this.getCollectionDir(config);

		const locations: ResolvedItemLocation[] = [];
		const seenSlugs = new Set<string>();

		const walkDir = async (
			currentDir: string,
			relSegments: readonly string[],
		): Promise<void> => {
			let entries: import("node:fs").Dirent[];
			try {
				entries = await fs.readdir(currentDir, { withFileTypes: true });
			} catch (error) {
				if (isErrnoException(error) && error.code === "ENOENT") {
					return;
				}
				throw error;
			}

			const subdirs: { absDir: string; segments: string[] }[] = [];

			for (const entry of entries) {
				if (entry.name.startsWith(".") || !entry.isDirectory()) {
					continue;
				}
				const childDir = assertWithinDir(
					collectionDir,
					path.join(currentDir, entry.name),
				);
				const childSegments = [...relSegments, entry.name];
				const childSlug = childSegments.join("/");
				const bundleFile = assertWithinDir(
					collectionDir,
					path.join(childDir, "index.md"),
				);
				if (await isFile(bundleFile)) {
					seenSlugs.add(childSlug);
					locations.push({
						slug: childSlug,
						absPath: bundleFile,
						itemDir: childDir,
						isBundle: true,
					});
				}
				subdirs.push({
					absDir: childDir,
					segments: childSegments,
				});
			}

			for (const entry of entries) {
				if (entry.name.startsWith(".") || !entry.isFile()) {
					continue;
				}
				if (!entry.name.endsWith(".md") || entry.name === "index.md") {
					continue;
				}
				const leafName = entry.name.slice(0, -3);
				if (!leafName) {
					continue;
				}
				const slug = [...relSegments, leafName].join("/");
				if (seenSlugs.has(slug)) {
					continue;
				}
				const singleFile = assertWithinDir(
					collectionDir,
					path.join(currentDir, entry.name),
				);
				seenSlugs.add(slug);
				locations.push({
					slug,
					absPath: singleFile,
					itemDir: currentDir,
					isBundle: false,
				});
			}

			for (const subdir of subdirs) {
				await walkDir(subdir.absDir, subdir.segments);
			}
		};

		await walkDir(collectionDir, []);

		const parsedEntries = await Promise.all(
			locations.map(async (location) => {
				try {
					const raw = await fs.readFile(location.absPath, "utf8");
					const { frontmatter } = parseMarkdownDocument(raw);
					return { location, frontmatter };
				} catch (error) {
					const relPath = toPosixRelativePath(
						this.contentRoot,
						location.absPath,
					);
					const reason = error instanceof Error ? error.message : String(error);
					console.warn(
						`[@arkiri/studio] Skipping invalid document "${relPath}" in collection "${config.name}": ${reason}`,
					);
					return null;
				}
			}),
		);

		const validEntries = parsedEntries.filter(
			(entry): entry is NonNullable<typeof entry> => entry !== null,
		);
		const validSlugs = new Set(
			validEntries.map((entry) => entry.location.slug),
		);

		const items = validEntries.map(({ location, frontmatter }) => {
			const parentId = findNearestParentIdInSet(location.slug, validSlugs);
			return buildItemSummary(
				config,
				this.contentRoot,
				location,
				frontmatter,
				parentId,
			);
		});

		items.sort((a, b) => {
			if (a.published !== b.published) {
				return b.published.localeCompare(a.published);
			}
			return a.slug.localeCompare(b.slug);
		});

		return items;
	}

	async getItem(collection: string, id: string): Promise<StudioItemDetail> {
		const config = this.getCollectionConfig(collection);
		const location = await this.resolveExistingItem(config, id);
		const raw = await fs.readFile(location.absPath, "utf8");
		const { frontmatter, body } = parseMarkdownDocument(raw);
		const parentId = await this.findNearestParentId(config, location.slug);
		const summary = buildItemSummary(
			config,
			this.contentRoot,
			location,
			frontmatter,
			parentId,
		);
		const media = await this.listItemMedia(config, location);

		return {
			...summary,
			frontmatter,
			body,
			media,
		};
	}

	private async copyBundleColocatedFiles(
		collectionDir: string,
		sourceDir: string,
		targetDir: string,
	): Promise<void> {
		const safeSourceDir = assertWithinDir(collectionDir, sourceDir);
		const safeTargetDir = assertWithinDir(collectionDir, targetDir);

		let entries: import("node:fs").Dirent[];
		try {
			entries = await fs.readdir(safeSourceDir, { withFileTypes: true });
		} catch (error) {
			if (isErrnoException(error) && error.code === "ENOENT") {
				return;
			}
			throw error;
		}

		await fs.mkdir(safeTargetDir, { recursive: true });
		for (const entry of entries) {
			if (!entry.isFile() || entry.name.startsWith(".")) {
				continue;
			}
			if (entry.name.toLowerCase().endsWith(".md")) {
				continue;
			}
			const srcFile = assertWithinDir(
				collectionDir,
				path.join(safeSourceDir, entry.name),
			);
			const destFile = assertWithinDir(
				collectionDir,
				path.join(safeTargetDir, entry.name),
			);
			await fs.copyFile(srcFile, destFile);
		}
	}

	async createItem(
		collection: string,
		input: CreateItemInput,
	): Promise<StudioItemDetail> {
		const config = this.getCollectionConfig(collection);
		const collectionDir = this.getCollectionDir(config);

		const createStyle = input.createStyle ?? config.defaultCreateStyle;
		if (createStyle !== "bundle" && createStyle !== "file") {
			throw new StudioError(
				400,
				"INVALID_INPUT",
				`Invalid createStyle "${String(createStyle)}". Must be "bundle" or "file".`,
			);
		}

		const body = input.body ?? "";
		if (typeof body !== "string") {
			throw new StudioError(
				400,
				"INVALID_INPUT",
				"Item body must be a string.",
			);
		}

		let parentLocation: ResolvedItemLocation | undefined;
		let fullSlug: string;
		let fullSegments: string[];

		if (input.parentId !== undefined) {
			parentLocation = await this.resolveExistingItem(config, input.parentId);
			const leafSlug = assertStrictLeafSlug(input.slug);
			fullSlug = `${parentLocation.slug}/${leafSlug}`;
			fullSegments = fullSlug.split("/");
		} else {
			const parsed = parseStrictNestedSlug(input.slug, "slug");
			fullSlug = parsed.slug;
			fullSegments = parsed.segments;
		}

		let sourceMediaLocation: ResolvedItemLocation | undefined;
		if (input.copyMediaFromId !== undefined) {
			sourceMediaLocation = await this.resolveExistingItem(
				config,
				input.copyMediaFromId,
			);
		}

		const bundleDir = assertWithinDir(
			collectionDir,
			path.join(collectionDir, ...fullSegments),
		);
		const bundleFile = assertWithinDir(
			collectionDir,
			path.join(bundleDir, "index.md"),
		);
		const singleFile = assertWithinDir(collectionDir, `${bundleDir}.md`);

		if (
			(await pathExists(singleFile)) ||
			(await pathExists(bundleFile)) ||
			(await isFile(bundleDir)) ||
			(await dirContainsMarkdownFile(bundleDir))
		) {
			throw new StudioError(
				409,
				"CONFLICT",
				`Item "${fullSlug}" already exists in collection "${config.name}".`,
			);
		}

		const merged = applyCollectionDefaults(config, {
			title: input.title,
			frontmatter: input.frontmatter,
		});
		const validated = validateFrontmatter(config, merged);
		const serialized = serializeMarkdownDocument(config, validated, body);

		if (parentLocation && !parentLocation.isBundle) {
			await this.promoteSingleFileToBundle(config, parentLocation);
		}

		if (createStyle === "bundle" && sourceMediaLocation?.isBundle) {
			await this.copyBundleColocatedFiles(
				collectionDir,
				sourceMediaLocation.itemDir,
				bundleDir,
			);
		}

		const targetPath = createStyle === "bundle" ? bundleFile : singleFile;
		await writeFileAtomic(targetPath, serialized);

		return this.getItem(collection, fullSlug);
	}

	async updateItem(
		collection: string,
		id: string,
		input: UpdateItemInput,
	): Promise<StudioItemDetail> {
		const config = this.getCollectionConfig(collection);
		const location = await this.resolveExistingItem(config, id);

		if (typeof input.body !== "string") {
			throw new StudioError(
				400,
				"INVALID_INPUT",
				"Item body must be a string.",
			);
		}

		const validated = validateFrontmatter(config, input.frontmatter);
		const serialized = serializeMarkdownDocument(config, validated, input.body);

		await writeFileAtomic(location.absPath, serialized);

		return this.getItem(collection, location.slug);
	}

	async deleteItem(
		collection: string,
		id: string,
		options?: DeleteItemOptions,
	): Promise<void> {
		const config = this.getCollectionConfig(collection);
		const location = await this.resolveExistingItem(config, id);
		const collectionDir = this.getCollectionDir(config);

		if (location.isBundle) {
			const safeBundleDir = assertWithinDir(collectionDir, location.itemDir);
			// Remove Markdown importers before colocated images so Vite/Astro's
			// deleted-asset guard always sees the importer absent on asset unlink.
			await unlinkMarkdownFilesRecursively(safeBundleDir);
			await fs.rm(safeBundleDir, { recursive: true, force: false });
		} else {
			const safeFilePath = assertWithinDir(collectionDir, location.absPath);
			await fs.unlink(safeFilePath);
		}

		if (options?.deleteMedia) {
			const mediaRoot = path.resolve(this.publicDir, "media");
			const itemMediaDir = assertWithinDir(
				mediaRoot,
				path.join(mediaRoot, config.name, ...location.slug.split("/")),
			);
			await fs.rm(itemMediaDir, { recursive: true, force: true });
		}
	}

	async resolveMediaContext(
		collection: string,
		id: string,
	): Promise<MediaSaveContext> {
		const config = this.getCollectionConfig(collection);
		const location = await this.resolveExistingItem(config, id);
		return {
			collection: config.name,
			slug: location.slug,
			isBundle: location.isBundle,
			itemDir: location.itemDir,
			publicDir: this.publicDir,
		};
	}
}
