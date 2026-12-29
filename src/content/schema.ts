import type { z as AstroZod } from "astro/zod";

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

interface InternalFieldDef extends StudioFieldDef {
	/**
	 * Override default value used when parsing existing frontmatter with Zod.
	 * For example, Studio defaults `draft` to `true` for newly created entries,
	 * while existing Markdown files omitting `draft` parse as `false`.
	 */
	readonly zodDefault?: boolean;
	/** Preserve `null` compatibility in Zod parsing (e.g. legacy `category: null`). */
	readonly nullable?: boolean;
}

interface InternalCollectionDef {
	readonly name: string;
	readonly label: string;
	readonly dir: string;
	readonly defaultCreateStyle: CreateStyle;
	readonly previewUrl: (slug: string) => string;
	readonly fields: readonly InternalFieldDef[];
}

export const PROJECT_STATUSES = ["active", "wip", "archived"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

const POSTS_FIELDS = [
	{
		name: "title",
		label: "Title",
		type: "string",
		required: true,
		description: "Post title",
	},
	{
		name: "published",
		label: "Published",
		type: "date",
		required: true,
		description: "Publish date (YYYY-MM-DD)",
	},
	{
		name: "updated",
		label: "Updated",
		type: "date",
		description: "Last updated date",
	},
	{
		name: "draft",
		label: "Draft",
		type: "boolean",
		default: true,
		zodDefault: false,
		description: "Draft status, hidden in production builds",
	},
	{
		name: "pin",
		label: "Pinned",
		type: "boolean",
		default: false,
		zodDefault: false,
		description: "Pin post to top",
	},
	{
		name: "description",
		label: "Description",
		type: "string",
		default: "",
		description: "Summary and SEO description",
	},
	{
		name: "image",
		label: "Cover Image",
		type: "image",
		default: "",
		description: "Cover image path or URL",
	},
	{
		name: "category",
		label: "Category",
		type: "string",
		default: "",
		nullable: true,
		description: "Post category",
	},
	{
		name: "tags",
		label: "Tags",
		type: "string[]",
		default: [],
		description: "Tag list",
	},
	{
		name: "lang",
		label: "Language",
		type: "string",
		default: "",
		description: "Language tag (e.g. zh_CN, en)",
	},
] as const satisfies readonly InternalFieldDef[];

const NOTES_FIELDS = [
	{
		name: "title",
		label: "Title",
		type: "string",
		required: true,
		description: "Note title",
	},
	{
		name: "published",
		label: "Published",
		type: "date",
		required: true,
		description: "Record date (YYYY-MM-DD)",
	},
	{
		name: "updated",
		label: "Updated",
		type: "date",
		description: "Last updated date",
	},
	{
		name: "draft",
		label: "Draft",
		type: "boolean",
		default: true,
		zodDefault: false,
		description: "Draft status, hidden in production builds",
	},
	{
		name: "description",
		label: "Description",
		type: "string",
		default: "",
		description: "Short summary",
	},
	{
		name: "tags",
		label: "Tags",
		type: "string[]",
		default: [],
		description: "Tag list",
	},
] as const satisfies readonly InternalFieldDef[];

const PROJECTS_FIELDS = [
	{
		name: "title",
		label: "Title",
		type: "string",
		required: true,
		description: "Project name",
	},
	{
		name: "published",
		label: "Published",
		type: "date",
		required: true,
		description: "Publish or catalog date",
	},
	{
		name: "draft",
		label: "Draft",
		type: "boolean",
		default: true,
		zodDefault: false,
		description: "Draft status, hidden in production builds",
	},
	{
		name: "description",
		label: "Description",
		type: "string",
		default: "",
		description: "One-line summary",
	},
	{
		name: "image",
		label: "Image",
		type: "image",
		default: "",
		description: "Project cover or preview image",
	},
	{
		name: "repo",
		label: "Repository",
		type: "url",
		default: "",
		description: "Source repository URL",
	},
	{
		name: "demo",
		label: "Demo",
		type: "url",
		default: "",
		description: "Live demo or homepage URL",
	},
	{
		name: "status",
		label: "Status",
		type: "enum",
		options: PROJECT_STATUSES,
		default: "active",
		description: "Project status (active, wip, archived)",
	},
	{
		name: "featured",
		label: "Featured",
		type: "boolean",
		default: false,
		description: "Pin to featured projects",
	},
	{
		name: "tags",
		label: "Tags",
		type: "string[]",
		default: [],
		description: "Tech stack or tags",
	},
] as const satisfies readonly InternalFieldDef[];

const LINKS_FIELDS = [
	{
		name: "title",
		label: "Title",
		type: "string",
		required: true,
		description: "Site or author name",
	},
	{
		name: "url",
		label: "URL",
		type: "url",
		required: true,
		description: "Target URL (must start with http:// or https://)",
	},
	{
		name: "published",
		label: "Published",
		type: "date",
		required: true,
		description: "Date added",
	},
	{
		name: "draft",
		label: "Draft",
		type: "boolean",
		default: false,
		description: "Draft or hidden status",
	},
	{
		name: "description",
		label: "Description",
		type: "string",
		default: "",
		description: "Site summary",
	},
	{
		name: "avatar",
		label: "Avatar",
		type: "image",
		default: "",
		description: "Avatar or icon path/URL",
	},
	{
		name: "group",
		label: "Group",
		type: "string",
		default: "Friends",
		description: "Link group (e.g. Friends, Tools)",
	},
] as const satisfies readonly InternalFieldDef[];

const COLLECTION_DEFINITIONS = {
	posts: {
		name: "posts",
		label: "Posts",
		dir: "src/content/posts",
		defaultCreateStyle: "bundle",
		previewUrl: (slug: string) => `/posts/${slug}/`,
		fields: POSTS_FIELDS,
	},
	notes: {
		name: "notes",
		label: "Notes",
		dir: "src/content/notes",
		defaultCreateStyle: "file",
		previewUrl: (slug: string) => `/notes/${slug}/`,
		fields: NOTES_FIELDS,
	},
	projects: {
		name: "projects",
		label: "Projects",
		dir: "src/content/projects",
		defaultCreateStyle: "file",
		previewUrl: () => "/projects/",
		fields: PROJECTS_FIELDS,
	},
	links: {
		name: "links",
		label: "Links",
		dir: "src/content/links",
		defaultCreateStyle: "file",
		previewUrl: () => "/links/",
		fields: LINKS_FIELDS,
	},
} as const satisfies Record<string, InternalCollectionDef>;

function toStudioFieldDef(field: InternalFieldDef): StudioFieldDef {
	const def: StudioFieldDef = {
		name: field.name,
		label: field.label,
		type: field.type,
	};
	if (field.required !== undefined) def.required = field.required;
	if (field.default !== undefined) {
		def.default = Array.isArray(field.default)
			? [...field.default]
			: field.default;
	}
	if (field.options !== undefined) def.options = [...field.options];
	if (field.description !== undefined) def.description = field.description;
	return def;
}

function toStudioCollectionConfig(
	def: InternalCollectionDef,
): StudioCollectionConfig {
	return {
		name: def.name,
		label: def.label,
		dir: def.dir,
		defaultCreateStyle: def.defaultCreateStyle,
		previewUrl: def.previewUrl,
		fields: def.fields.map(toStudioFieldDef),
	};
}

/**
 * Single source of truth for Arkiri Studio collections.
 * Safe to import from `astro.config.mjs` (zero `astro:content` imports).
 */
export const studioCollections: StudioCollectionConfig[] = [
	toStudioCollectionConfig(COLLECTION_DEFINITIONS.posts),
	toStudioCollectionConfig(COLLECTION_DEFINITIONS.notes),
	toStudioCollectionConfig(COLLECTION_DEFINITIONS.projects),
	toStudioCollectionConfig(COLLECTION_DEFINITIONS.links),
];

function isValidHttpUrl(value: string): boolean {
	try {
		const parsed = new URL(value);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

type FieldZodOutput<F extends InternalFieldDef> = F["type"] extends
	| "string"
	| "text"
	| "image"
	| "url"
	? F["nullable"] extends true
		? string | null
		: F["required"] extends true
			? string
			: F["default"] extends string
				? string
				: string | undefined
	: F["type"] extends "date"
		? F["required"] extends true
			? Date
			: Date | undefined
		: F["type"] extends "boolean"
			? F["required"] extends true
				? boolean
				: F["default"] extends boolean
					? boolean
					: boolean | undefined
			: F["type"] extends "string[]"
				? F["required"] extends true
					? string[]
					: F["default"] extends readonly string[]
						? string[]
						: string[] | undefined
				: F["type"] extends "enum"
					? F["options"] extends readonly (infer O extends string)[]
						? F["required"] extends true
							? O
							: F["default"] extends O
								? O
								: O | undefined
						: string
					: never;

type FieldsZodShape<TFields extends readonly InternalFieldDef[]> = {
	[F in TFields[number] as F["name"]]: AstroZod.ZodType<
		FieldZodOutput<F>,
		AstroZod.ZodTypeDef,
		unknown
	>;
};

function fieldToZod(
	z: typeof AstroZod,
	field: InternalFieldDef,
): AstroZod.ZodTypeAny {
	switch (field.type) {
		case "date": {
			const base = z.date();
			return field.required ? base : base.optional();
		}
		case "boolean": {
			const base = z.boolean();
			if (field.required) return base;
			const fallback =
				field.zodDefault !== undefined
					? field.zodDefault
					: typeof field.default === "boolean"
						? field.default
						: undefined;
			return fallback !== undefined
				? base.optional().default(fallback)
				: base.optional();
		}
		case "string[]": {
			const base = z.array(z.string());
			if (field.required) return base;
			return Array.isArray(field.default)
				? base.optional().default([...field.default])
				: base.optional();
		}
		case "enum": {
			const options = field.options;
			if (!options || options.length === 0) {
				throw new Error(
					`Enum field "${field.name}" must define at least one option`,
				);
			}
			const base = z.enum([options[0], ...options.slice(1)]);
			if (field.required) return base;
			return typeof field.default === "string"
				? base.optional().default(field.default)
				: base.optional();
		}
		case "url": {
			if (field.required) {
				return z.string().refine(isValidHttpUrl, {
					message: `Field "${field.name}" must be a valid http:// or https:// URL`,
				});
			}
			const base = z
				.string()
				.refine((value) => value === "" || isValidHttpUrl(value), {
					message: `Field "${field.name}" must be empty or a valid http:// or https:// URL`,
				});
			return typeof field.default === "string"
				? base.optional().default(field.default)
				: base.optional();
		}
		case "string":
		case "text":
		case "image": {
			const base = z.string();
			if (field.required) return base;
			if (field.nullable) {
				return typeof field.default === "string"
					? base.optional().nullable().default(field.default)
					: base.optional().nullable();
			}
			return typeof field.default === "string"
				? base.optional().default(field.default)
				: base.optional();
		}
	}
}

function buildObjectSchema<const TFields extends readonly InternalFieldDef[]>(
	z: typeof AstroZod,
	fields: TFields,
): AstroZod.ZodObject<FieldsZodShape<TFields>> {
	const shape: Record<string, AstroZod.ZodTypeAny> = {};
	for (const field of fields) {
		shape[field.name] = fieldToZod(z, field);
	}
	return z.object(shape) as unknown as AstroZod.ZodObject<
		FieldsZodShape<TFields>
	>;
}

export type CollectionSchemas = {
	posts: AstroZod.ZodObject<{
		title: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		published: AstroZod.ZodType<Date, AstroZod.ZodTypeDef, unknown>;
		updated: AstroZod.ZodType<Date | undefined, AstroZod.ZodTypeDef, unknown>;
		draft: AstroZod.ZodType<boolean, AstroZod.ZodTypeDef, unknown>;
		pin: AstroZod.ZodType<boolean, AstroZod.ZodTypeDef, unknown>;
		description: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		image: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		category: AstroZod.ZodType<string | null, AstroZod.ZodTypeDef, unknown>;
		tags: AstroZod.ZodType<string[], AstroZod.ZodTypeDef, unknown>;
		lang: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		prevTitle: AstroZod.ZodDefault<AstroZod.ZodString>;
		prevSlug: AstroZod.ZodDefault<AstroZod.ZodString>;
		nextTitle: AstroZod.ZodDefault<AstroZod.ZodString>;
		nextSlug: AstroZod.ZodDefault<AstroZod.ZodString>;
	}>;
	notes: AstroZod.ZodObject<{
		title: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		published: AstroZod.ZodType<Date, AstroZod.ZodTypeDef, unknown>;
		updated: AstroZod.ZodType<Date | undefined, AstroZod.ZodTypeDef, unknown>;
		draft: AstroZod.ZodType<boolean, AstroZod.ZodTypeDef, unknown>;
		description: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		tags: AstroZod.ZodType<string[], AstroZod.ZodTypeDef, unknown>;
	}>;
	projects: AstroZod.ZodObject<{
		title: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		published: AstroZod.ZodType<Date, AstroZod.ZodTypeDef, unknown>;
		draft: AstroZod.ZodType<boolean, AstroZod.ZodTypeDef, unknown>;
		description: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		image: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		repo: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		demo: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		status: AstroZod.ZodType<ProjectStatus, AstroZod.ZodTypeDef, unknown>;
		featured: AstroZod.ZodType<boolean, AstroZod.ZodTypeDef, unknown>;
		tags: AstroZod.ZodType<string[], AstroZod.ZodTypeDef, unknown>;
	}>;
	links: AstroZod.ZodObject<{
		title: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		url: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		published: AstroZod.ZodType<Date, AstroZod.ZodTypeDef, unknown>;
		draft: AstroZod.ZodType<boolean, AstroZod.ZodTypeDef, unknown>;
		description: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		avatar: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
		group: AstroZod.ZodType<string, AstroZod.ZodTypeDef, unknown>;
	}>;
};

/**
 * Build Astro Content Collection Zod schemas directly from the single-source-of-truth
 * field definitions in `src/content/schema.ts`.
 */
export function createCollectionSchemas(z: typeof AstroZod): CollectionSchemas {
	const posts = buildObjectSchema(z, POSTS_FIELDS).extend({
		/* For internal navigation use */
		prevTitle: z.string().default(""),
		prevSlug: z.string().default(""),
		nextTitle: z.string().default(""),
		nextSlug: z.string().default(""),
	});

	const notes = buildObjectSchema(z, NOTES_FIELDS);
	const projects = buildObjectSchema(z, PROJECTS_FIELDS);
	const links = buildObjectSchema(z, LINKS_FIELDS);

	return {
		posts,
		notes,
		projects,
		links,
	};
}
