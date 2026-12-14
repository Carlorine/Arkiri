import { Document, parse as parseYaml, Scalar, YAMLMap } from "yaml";
import { type StudioCollectionConfig, StudioError } from "../types.ts";

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const EMPTY_FRONTMATTER_REGEX = /^---[ \t]*\n---[ \t]*(?:\n|$)/;
const FRONTMATTER_REGEX = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;

export interface ParsedMarkdownDocument {
	frontmatter: Record<string, unknown>;
	body: string;
}

export function getTodayDateString(): string {
	const now = new Date();
	const year = String(now.getFullYear());
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

export function isValidDateString(value: string): boolean {
	const match = DATE_ONLY_REGEX.exec(value);
	if (!match) {
		return false;
	}
	const year = Number.parseInt(match[1], 10);
	const month = Number.parseInt(match[2], 10);
	const day = Number.parseInt(match[3], 10);
	if (month < 1 || month > 12 || day < 1 || day > 31) {
		return false;
	}
	const date = new Date(Date.UTC(year, month - 1, day));
	return (
		date.getUTCFullYear() === year &&
		date.getUTCMonth() === month - 1 &&
		date.getUTCDate() === day
	);
}

export function isValidHttpUrl(value: string): boolean {
	try {
		const parsed = new URL(value);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

export function formatDateToYmd(value: unknown): string | undefined {
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) {
			return undefined;
		}
		return value.toISOString().slice(0, 10);
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed.length === 0) {
			return undefined;
		}
		if (isValidDateString(trimmed)) {
			return trimmed;
		}
		const isoPrefix = trimmed.slice(0, 10);
		if (
			trimmed.length > 10 &&
			trimmed[10] === "T" &&
			isValidDateString(isoPrefix)
		) {
			return isoPrefix;
		}
	}
	return undefined;
}

function normalizeLineEndings(input: string): string {
	const withoutBom = input.startsWith("\uFEFF") ? input.slice(1) : input;
	return withoutBom.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseMarkdownDocument(raw: string): ParsedMarkdownDocument {
	const normalized = normalizeLineEndings(raw);

	const emptyMatch = EMPTY_FRONTMATTER_REGEX.exec(normalized);
	if (emptyMatch) {
		const rest = normalized.slice(emptyMatch[0].length);
		const body = rest.startsWith("\n") ? rest.slice(1) : rest;
		return { frontmatter: {}, body };
	}

	const match = FRONTMATTER_REGEX.exec(normalized);
	if (!match) {
		return { frontmatter: {}, body: normalized };
	}

	const yamlSource = match[1];
	let parsed: unknown;
	try {
		parsed = parseYaml(yamlSource);
	} catch (error) {
		throw new StudioError(
			400,
			"INVALID_INPUT",
			`Invalid YAML frontmatter: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (parsed === null || parsed === undefined) {
		const rest = normalized.slice(match[0].length);
		const body = rest.startsWith("\n") ? rest.slice(1) : rest;
		return { frontmatter: {}, body };
	}

	if (!isPlainRecord(parsed)) {
		throw new StudioError(
			400,
			"INVALID_INPUT",
			"YAML frontmatter must be a key-value mapping.",
		);
	}

	const frontmatter: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(parsed)) {
		if (value instanceof Date && !Number.isNaN(value.getTime())) {
			frontmatter[key] = value.toISOString().slice(0, 10);
		} else {
			frontmatter[key] = value;
		}
	}

	const rest = normalized.slice(match[0].length);
	const body = rest.startsWith("\n") ? rest.slice(1) : rest;
	return { frontmatter, body };
}

export function applyCollectionDefaults(
	collection: StudioCollectionConfig,
	input: { title?: string; frontmatter?: Record<string, unknown> },
): Record<string, unknown> {
	const merged: Record<string, unknown> = input.frontmatter
		? { ...input.frontmatter }
		: {};

	if (
		typeof input.title === "string" &&
		(merged.title === undefined || merged.title === "")
	) {
		merged.title = input.title;
	}

	for (const field of collection.fields) {
		const current = merged[field.name];
		if (field.type === "date" && field.required) {
			if (
				current === undefined ||
				current === null ||
				(typeof current === "string" && current.trim() === "")
			) {
				merged[field.name] = getTodayDateString();
			}
			continue;
		}
		if (current === undefined && field.default !== undefined) {
			merged[field.name] = Array.isArray(field.default)
				? [...field.default]
				: field.default;
		}
	}

	return merged;
}

export function validateFrontmatter(
	collection: StudioCollectionConfig,
	frontmatter: Record<string, unknown>,
): Record<string, unknown> {
	if (!isPlainRecord(frontmatter)) {
		throw new StudioError(
			400,
			"INVALID_INPUT",
			"Frontmatter must be a JSON object.",
		);
	}

	const validated: Record<string, unknown> = {};
	const knownFields = new Set<string>();

	for (const field of collection.fields) {
		knownFields.add(field.name);
		const raw = frontmatter[field.name];

		switch (field.type) {
			case "date": {
				if (
					raw === undefined ||
					raw === null ||
					(typeof raw === "string" && raw.trim() === "")
				) {
					if (field.required) {
						throw new StudioError(
							400,
							"INVALID_INPUT",
							`Field "${field.name}" is required and must be a valid YYYY-MM-DD date.`,
						);
					}
					break;
				}
				if (raw instanceof Date) {
					if (Number.isNaN(raw.getTime())) {
						throw new StudioError(
							400,
							"INVALID_INPUT",
							`Field "${field.name}" must be a valid YYYY-MM-DD date.`,
						);
					}
					validated[field.name] = raw.toISOString().slice(0, 10);
					break;
				}
				if (typeof raw !== "string") {
					throw new StudioError(
						400,
						"INVALID_INPUT",
						`Field "${field.name}" must be a valid YYYY-MM-DD date string.`,
					);
				}
				const trimmed = raw.trim();
				if (!isValidDateString(trimmed)) {
					throw new StudioError(
						400,
						"INVALID_INPUT",
						`Field "${field.name}" must be a valid YYYY-MM-DD date.`,
					);
				}
				validated[field.name] = trimmed;
				break;
			}
			case "url": {
				if (raw === undefined || raw === null) {
					if (field.required) {
						throw new StudioError(
							400,
							"INVALID_INPUT",
							`Field "${field.name}" is required and must be a valid http(s):// URL.`,
						);
					}
					break;
				}
				if (typeof raw !== "string") {
					throw new StudioError(
						400,
						"INVALID_INPUT",
						`Field "${field.name}" must be a string URL.`,
					);
				}
				const trimmed = raw.trim();
				if (trimmed === "") {
					if (field.required) {
						throw new StudioError(
							400,
							"INVALID_INPUT",
							`Field "${field.name}" is required and must be a valid http(s):// URL.`,
						);
					}
					validated[field.name] = "";
					break;
				}
				if (!isValidHttpUrl(trimmed)) {
					throw new StudioError(
						400,
						"INVALID_INPUT",
						`Field "${field.name}" must be a valid http:// or https:// URL.`,
					);
				}
				validated[field.name] = trimmed;
				break;
			}
			case "enum": {
				if (
					raw === undefined ||
					raw === null ||
					(typeof raw === "string" && raw === "" && !field.required)
				) {
					if (field.required) {
						throw new StudioError(
							400,
							"INVALID_INPUT",
							`Field "${field.name}" is required.`,
						);
					}
					break;
				}
				if (
					typeof raw !== "string" ||
					!field.options ||
					!field.options.includes(raw)
				) {
					const allowed = field.options ? field.options.join(", ") : "";
					throw new StudioError(
						400,
						"INVALID_INPUT",
						`Field "${field.name}" must be one of: ${allowed}.`,
					);
				}
				validated[field.name] = raw;
				break;
			}
			case "boolean": {
				if (raw === undefined || raw === null) {
					if (field.required) {
						throw new StudioError(
							400,
							"INVALID_INPUT",
							`Field "${field.name}" is required and must be a boolean.`,
						);
					}
					break;
				}
				if (typeof raw !== "boolean") {
					throw new StudioError(
						400,
						"INVALID_INPUT",
						`Field "${field.name}" must be a boolean.`,
					);
				}
				validated[field.name] = raw;
				break;
			}
			case "string[]": {
				if (raw === undefined || raw === null) {
					if (field.required) {
						throw new StudioError(
							400,
							"INVALID_INPUT",
							`Field "${field.name}" is required and must be an array of strings.`,
						);
					}
					break;
				}
				if (
					!Array.isArray(raw) ||
					!raw.every((entry) => typeof entry === "string")
				) {
					throw new StudioError(
						400,
						"INVALID_INPUT",
						`Field "${field.name}" must be an array of strings.`,
					);
				}
				validated[field.name] = [...raw];
				break;
			}
			case "string":
			case "text":
			case "image": {
				if (raw === undefined || raw === null) {
					if (field.required) {
						throw new StudioError(
							400,
							"INVALID_INPUT",
							`Field "${field.name}" is required.`,
						);
					}
					break;
				}
				if (typeof raw !== "string") {
					throw new StudioError(
						400,
						"INVALID_INPUT",
						`Field "${field.name}" must be a string.`,
					);
				}
				if (field.required && raw.trim().length === 0) {
					throw new StudioError(
						400,
						"INVALID_INPUT",
						`Field "${field.name}" cannot be empty.`,
					);
				}
				validated[field.name] = raw;
				break;
			}
		}
	}

	for (const [key, value] of Object.entries(frontmatter)) {
		if (!knownFields.has(key) && value !== undefined) {
			validated[key] = value;
		}
	}

	return validated;
}

export function serializeMarkdownDocument(
	collection: StudioCollectionConfig,
	frontmatter: Record<string, unknown>,
	body: string,
): string {
	const dateFields = new Set(
		collection.fields
			.filter((field) => field.type === "date")
			.map((field) => field.name),
	);
	const orderedKeys: string[] = [];
	const seen = new Set<string>();

	for (const field of collection.fields) {
		if (Object.hasOwn(frontmatter, field.name)) {
			orderedKeys.push(field.name);
			seen.add(field.name);
		}
	}
	for (const key of Object.keys(frontmatter)) {
		if (!seen.has(key)) {
			orderedKeys.push(key);
		}
	}

	const doc = new Document();
	const map = new YAMLMap();

	for (const key of orderedKeys) {
		const value = frontmatter[key];
		if (value === undefined) {
			continue;
		}
		if (dateFields.has(key)) {
			if (
				value === null ||
				(typeof value === "string" && value.trim() === "")
			) {
				continue;
			}
			const dateStr = formatDateToYmd(value);
			if (dateStr) {
				const scalar = new Scalar(dateStr);
				scalar.type = Scalar.PLAIN;
				map.add(doc.createPair(key, scalar));
				continue;
			}
		}
		map.add(doc.createPair(key, value));
	}

	doc.contents = map;
	const yamlBlock =
		map.items.length === 0 ? "" : doc.toString({ lineWidth: 0 });
	const normalizedYaml =
		yamlBlock.length > 0 && !yamlBlock.endsWith("\n")
			? `${yamlBlock}\n`
			: yamlBlock;

	const normalizedBody = normalizeLineEndings(body);
	if (normalizedBody.length === 0) {
		return `---\n${normalizedYaml}---\n`;
	}

	const trailingBody = normalizedBody.endsWith("\n")
		? normalizedBody
		: `${normalizedBody}\n`;
	return `---\n${normalizedYaml}---\n\n${trailingBody}`;
}
