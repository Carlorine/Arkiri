import { defineCollection, z } from "astro:content";
import type { CollectionConfig } from "astro/content/config";
import { type CollectionSchemas, createCollectionSchemas } from "./schema";

const schemas: CollectionSchemas = createCollectionSchemas(z);
const specSchema: ReturnType<typeof z.object> = z.object({});

const postsCollection: CollectionConfig<typeof schemas.posts> =
	defineCollection({
		type: "content",
		schema: schemas.posts,
	});

const notesCollection: CollectionConfig<typeof schemas.notes> =
	defineCollection({
		type: "content",
		schema: schemas.notes,
	});

const projectsCollection: CollectionConfig<typeof schemas.projects> =
	defineCollection({
		type: "content",
		schema: schemas.projects,
	});

const linksCollection: CollectionConfig<typeof schemas.links> =
	defineCollection({
		type: "content",
		schema: schemas.links,
	});

const specCollection: CollectionConfig<typeof specSchema> = defineCollection({
	type: "content",
	schema: specSchema,
});

export const collections: {
	posts: typeof postsCollection;
	notes: typeof notesCollection;
	projects: typeof projectsCollection;
	links: typeof linksCollection;
	spec: typeof specCollection;
} = {
	posts: postsCollection,
	notes: notesCollection,
	projects: projectsCollection,
	links: linksCollection,
	spec: specCollection,
};
