import { defineCollection, z } from "astro:content";
import { createCollectionSchemas } from "./schema";

const schemas = createCollectionSchemas(z);

const postsCollection = defineCollection({
	type: "content",
	schema: schemas.posts,
});

const notesCollection = defineCollection({
	type: "content",
	schema: schemas.notes,
});

const projectsCollection = defineCollection({
	type: "content",
	schema: schemas.projects,
});

const linksCollection = defineCollection({
	type: "content",
	schema: schemas.links,
});

const specCollection = defineCollection({
	type: "content",
	schema: z.object({}),
});

export const collections = {
	posts: postsCollection,
	notes: notesCollection,
	projects: projectsCollection,
	links: linksCollection,
	spec: specCollection,
};
