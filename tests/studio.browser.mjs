// End-to-end regression test for Arkiri Studio (/_studio/).
// Run standalone (auto-spawns Astro dev server on a free port):
//   node tests/studio.browser.mjs
// Or against an already-running dev server:
//   STUDIO_TEST_URL=http://127.0.0.1:4321 node tests/studio.browser.mjs

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

function getFreePort() {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.unref();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (!address || typeof address === "string") {
				server.close();
				reject(new Error("Failed to allocate an ephemeral TCP port."));
				return;
			}
			const { port } = address;
			server.close(() => resolve(port));
		});
	});
}

async function waitForStudioApi(baseUrl, timeoutMs = 30_000) {
	const deadline = Date.now() + timeoutMs;
	let lastError = "Server did not respond.";
	while (Date.now() < deadline) {
		try {
			const res = await fetch(`${baseUrl}/_studio/api/config`, {
				cache: "no-store",
			});
			if (res.ok) {
				const data = await res.json();
				if (Array.isArray(data?.collections) && data.collections.length > 0) {
					return data;
				}
			}
			lastError = `HTTP ${res.status}`;
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error(
		`Timed out waiting for Studio API at ${baseUrl}/_studio/api/config (${lastError})`,
	);
}

function startDevServer(port) {
	const astroBin = path.join(REPO_ROOT, "node_modules", ".bin", "astro");
	const logs = [];
	const child = spawn(
		astroBin,
		["dev", "--host", "127.0.0.1", "--port", String(port)],
		{
			cwd: REPO_ROOT,
			env: {
				...process.env,
				ASTRO_TELEMETRY_DISABLED: "1",
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);

	const appendLog = (chunk) => {
		logs.push(chunk.toString("utf8"));
		if (logs.length > 100) {
			logs.shift();
		}
	};
	child.stdout?.on("data", appendLog);
	child.stderr?.on("data", appendLog);

	return {
		child,
		getLogs: () => logs.join(""),
	};
}

async function stopProcess(child) {
	if (!child || child.exitCode !== null || child.killed) {
		return;
	}
	child.kill("SIGTERM");
	await new Promise((resolve) => {
		const timer = setTimeout(() => {
			if (child.exitCode === null) {
				child.kill("SIGKILL");
			}
			resolve();
		}, 5_000);
		child.once("exit", () => {
			clearTimeout(timer);
			resolve();
		});
	});
}

function runEgoBrowserScript(scriptSource) {
	return new Promise((resolve, reject) => {
		const child = spawn("ego-browser", ["nodejs"], {
			stdio: ["pipe", "pipe", "pipe"],
		});

		let stdout = "";
		let stderr = "";

		child.stdout?.on("data", (chunk) => {
			const text = chunk.toString("utf8");
			stdout += text;
			process.stdout.write(text);
		});
		child.stderr?.on("data", (chunk) => {
			const text = chunk.toString("utf8");
			stderr += text;
			process.stderr.write(text);
		});

		child.on("error", (error) => {
			reject(
				new Error(
					`Failed to launch ego-browser CLI: ${error.message}. Ensure ego-browser is installed and running.`,
				),
			);
		});

		child.on("close", (code) => {
			if (code === 0) {
				resolve({ stdout, stderr });
			} else {
				reject(
					new Error(
						`ego-browser test script exited with code ${code}.\n${stderr || stdout}`,
					),
				);
			}
		});

		child.stdin?.end(scriptSource, "utf8");
	});
}

function buildBrowserScript({ baseUrl, repoRoot, testSlug, tempPngPath }) {
	const configJson = JSON.stringify({
		baseUrl,
		repoRoot,
		testSlug,
		tempPngPath,
	});

	return `
const CONFIG = ${configJson};
const fs = await import("node:fs/promises");
const path = await import("node:path");

const task = await taskSpace("Arkiri Studio E2E " + CONFIG.testSlug);
const page = task.page("p1");

function assert(condition, message) {
	if (!condition) {
		throw new Error("ASSERTION FAILED: " + message);
	}
	console.log("PASS: " + message);
}

try {
	await page.cdp("Emulation.setDeviceMetricsOverride", {
		width: 1440,
		height: 900,
		deviceScaleFactor: 1,
		mobile: false,
	});

	// Capture uncaught page errors and console.error calls from first paint.
	await page.cdp("Page.addScriptToEvaluateOnNewDocument", {
		source: \`
			window.__studioE2eErrors = [];
			window.addEventListener("error", (event) => {
				window.__studioE2eErrors.push("error: " + (event.message || String(event.error)));
			});
			window.addEventListener("unhandledrejection", (event) => {
				window.__studioE2eErrors.push("rejection: " + String(event.reason));
			});
			const origError = console.error.bind(console);
			console.error = (...args) => {
				window.__studioE2eErrors.push("console.error: " + args.map(String).join(" "));
				origError(...args);
			};
		\`,
	});

	// 1. Load /_studio/ and verify Notion UI + style isolation.
	await page.goto(CONFIG.baseUrl + "/_studio/");
	await page.waitForSelector('[data-testid="studio-editor"]', { timeout: 15_000 });
	await page.waitForSelector('[data-testid="studio-col-posts"]', { timeout: 10_000 });

	const loadCheck = await page.evaluate(() => {
		const stylesheets = [...document.styleSheets].map((sheet) => sheet.href || "");
		const hasEndfieldCss = stylesheets.some((href) => href.includes("endfield"));
		const rootStyle = getComputedStyle(document.documentElement);
		const stBg = rootStyle.getPropertyValue("--st-bg").trim();
		const overflow = document.documentElement.scrollWidth - window.innerWidth;
		return {
			hasEndfieldCss,
			stBg,
			overflow,
			errors: window.__studioE2eErrors || [],
		};
	});
	assert(!loadCheck.hasEndfieldCss, "Studio page loads zero endfield.css stylesheets");
	assert(loadCheck.stBg.length > 0, "Studio Notion CSS tokens (--st-bg) are loaded");
	assert(loadCheck.overflow <= 1, "Studio desktop layout has zero horizontal overflow (" + loadCheck.overflow + "px)");
	assert(loadCheck.errors.length === 0, "Zero console/page errors on initial Studio load");

	// 2. Switch across all 4 collections and verify items + dynamic properties.
	const collectionChecks = [
		{ name: "notes", prop: "studio-prop-tags" },
		{ name: "projects", prop: "studio-prop-status" },
		{ name: "links", prop: "studio-prop-url" },
		{ name: "posts", prop: "studio-prop-category" },
	];
	for (const col of collectionChecks) {
		await page.click('[data-testid="studio-col-' + col.name + '"]');
		await page.waitForSelector('[data-testid="' + col.prop + '"]', { timeout: 10_000 });
		const itemCount = await page.evaluate(
			() => document.querySelectorAll('[data-testid^="studio-item-"]').length,
		);
		assert(itemCount > 0, 'Collection "' + col.name + '" loaded items (' + itemCount + ') and dynamic field ' + col.prop);
	}

	// 3. Toggle Studio Light/Dark theme and Mobile/Desktop preview viewport.
	const initialTheme = await page.evaluate(() => document.documentElement.dataset.theme);
	const expectedToggled = initialTheme === "dark" ? "light" : "dark";
	await page.click('[data-testid="studio-theme-toggle"]');
	await page.waitForFunction(
		(expected) =>
			document.documentElement.dataset.theme === expected &&
			window.localStorage.getItem("arkiri-studio-theme") === expected,
		expectedToggled,
		{ timeout: 5_000 },
	);
	assert(true, 'Theme toggle switched to "' + expectedToggled + '" and persisted in localStorage');

	// Restore light theme for consistent subsequent checks.
	if (expectedToggled === "dark") {
		await page.click('[data-testid="studio-theme-toggle"]');
		await page.waitForFunction(
			() => document.documentElement.dataset.theme === "light",
			undefined,
			{ timeout: 5_000 },
		);
	}

	await page.click('[data-testid="studio-preview-mobile"]');
	await page.waitForFunction(
		() => {
			const iframe = document.querySelector('[data-testid="studio-preview-iframe"]');
			return !!iframe && iframe.getBoundingClientRect().width <= 400;
		},
		undefined,
		{ timeout: 5_000 },
	);
	const mobileWidth = await page.evaluate(() => {
		const iframe = document.querySelector('[data-testid="studio-preview-iframe"]');
		return Math.round(iframe ? iframe.getBoundingClientRect().width : 0);
	});
	assert(mobileWidth > 300 && mobileWidth <= 400, "Mobile preview switches iframe to ~390px (" + mobileWidth + "px)");

	await page.click('[data-testid="studio-preview-desktop"]');
	await page.waitForFunction(
		() => {
			const iframe = document.querySelector('[data-testid="studio-preview-iframe"]');
			return !!iframe && iframe.getBoundingClientRect().width > 420;
		},
		undefined,
		{ timeout: 5_000 },
	);
	assert(true, "Desktop preview restores full-width iframe");

	// 3b. Sidebar resize drag, 210px minimum width enforcement, reload persistence, and dblclick reset.
	await page.waitForSelector('[data-testid="studio-sidebar-resizer"]', { timeout: 5_000 });
	const resizerMeta = await page.evaluate(() => {
		const el = document.querySelector('[data-testid="studio-sidebar-resizer"]');
		const sidebar = document.querySelector(".st-sidebar");
		const rect = el ? el.getBoundingClientRect() : null;
		return {
			minAttr: el?.getAttribute("aria-valuemin"),
			initialWidth: Math.round(sidebar ? sidebar.getBoundingClientRect().width : 0),
			x: rect ? rect.left + rect.width / 2 : 0,
			y: rect ? rect.top + rect.height / 2 : 0,
		};
	});
	assert(
		resizerMeta.minAttr === "210" && resizerMeta.initialWidth >= 210,
		"Sidebar resizer renders with aria-valuemin=210 (initial " + resizerMeta.initialWidth + "px)",
	);

	// Drag far left to verify 210px minimum clamp and zero horizontal overflow at 210px.
	await page.cdp("Input.dispatchMouseEvent", {
		type: "mousePressed",
		x: resizerMeta.x,
		y: resizerMeta.y,
		button: "left",
		clickCount: 1,
	});
	await page.cdp("Input.dispatchMouseEvent", {
		type: "mouseMoved",
		x: 40,
		y: resizerMeta.y,
		buttons: 1,
	});
	await page.cdp("Input.dispatchMouseEvent", {
		type: "mouseReleased",
		x: 40,
		y: resizerMeta.y,
		button: "left",
		clickCount: 1,
	});
	await page.waitForFunction(
		() => {
			const sidebar = document.querySelector(".st-sidebar");
			return !!sidebar && Math.round(sidebar.getBoundingClientRect().width) === 210;
		},
		undefined,
		{ timeout: 5_000 },
	);
	const minWidthCheck = await page.evaluate(() => {
		const sidebar = document.querySelector(".st-sidebar");
		const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
		const sidebarOverflow = sidebar ? sidebar.scrollWidth - sidebar.clientWidth : 999;
		return {
			width: Math.round(sidebar ? sidebar.getBoundingClientRect().width : 0),
			stored: window.localStorage.getItem("arkiri-studio-sidebar-width"),
			docOverflow,
			sidebarOverflow,
		};
	});
	assert(
		minWidthCheck.width === 210 &&
			minWidthCheck.stored === "210" &&
			minWidthCheck.sidebarOverflow <= 1 &&
			minWidthCheck.docOverflow <= 1,
		"Sidebar clamps cleanly to 210px minimum width with zero overflow (" + JSON.stringify(minWidthCheck) + ")",
	);

	// Drag right to ~340px and verify persistence across reload.
	const minResizerPos = await page.evaluate(() => {
		const rect = document.querySelector('[data-testid="studio-sidebar-resizer"]').getBoundingClientRect();
		return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
	});
	await page.cdp("Input.dispatchMouseEvent", {
		type: "mousePressed",
		x: minResizerPos.x,
		y: minResizerPos.y,
		button: "left",
		clickCount: 1,
	});
	await page.cdp("Input.dispatchMouseEvent", {
		type: "mouseMoved",
		x: minResizerPos.x + 130,
		y: minResizerPos.y,
		buttons: 1,
	});
	await page.cdp("Input.dispatchMouseEvent", {
		type: "mouseReleased",
		x: minResizerPos.x + 130,
		y: minResizerPos.y,
		button: "left",
		clickCount: 1,
	});
	await page.waitForFunction(
		() => {
			const sidebar = document.querySelector(".st-sidebar");
			return !!sidebar && Math.round(sidebar.getBoundingClientRect().width) >= 320;
		},
		undefined,
		{ timeout: 5_000 },
	);
	const widenedWidth = await page.evaluate(() =>
		Math.round(document.querySelector(".st-sidebar").getBoundingClientRect().width),
	);
	await page.reload();
	await page.waitForSelector('[data-testid="studio-editor"]', { timeout: 15_000 });
	const persistedWidth = await page.evaluate(() =>
		Math.round(document.querySelector(".st-sidebar").getBoundingClientRect().width),
	);
	assert(
		Math.abs(persistedWidth - widenedWidth) <= 2,
		"Resized sidebar width (" + persistedWidth + "px) persisted across page reload",
	);

	// Double-click resizer to reset back to default 260px.
	await page.evaluate(() => {
		const resizer = document.querySelector('[data-testid="studio-sidebar-resizer"]');
		resizer?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
	});
	await page.waitForFunction(
		() => {
			const sidebar = document.querySelector(".st-sidebar");
			return !!sidebar && Math.round(sidebar.getBoundingClientRect().width) === 260;
		},
		undefined,
		{ timeout: 5_000 },
	);
	assert(true, "Double-clicking sidebar resizer resets width to default 260px");

	// 4. Create temporary post via + New modal and verify slug auto-suggestion.
	await page.click('[data-testid="studio-new-btn"]');
	await page.waitForSelector('[data-testid="studio-create-modal"]', { timeout: 5_000 });
	await page.fill('[data-testid="studio-create-title"]', "E2E Studio Smoke Post");
	await page.waitForFunction(
		() => {
			const slugInput = document.querySelector('[data-testid="studio-create-slug"]');
			return slugInput && slugInput.value === "e2e-studio-smoke-post";
		},
		undefined,
		{ timeout: 5_000 },
	);
	assert(true, 'Create modal auto-suggested slug "e2e-studio-smoke-post" from title');

	await page.fill('[data-testid="studio-create-slug"]', CONFIG.testSlug);
	await page.click('[data-testid="studio-create-submit"]');
	await page.waitForFunction(
		(slug) => {
			const titleInput = document.querySelector('[data-testid="studio-prop-title"]');
			const itemRow = document.querySelector('[data-testid="studio-item-' + slug + '"]');
			return !!itemRow && titleInput && titleInput.value === "E2E Studio Smoke Post";
		},
		CONFIG.testSlug,
		{ timeout: 10_000 },
	);
	assert(true, 'Created new page-bundle post "' + CONFIG.testSlug + '" via modal');

	// 5. Edit Properties (description, tag via Enter, toggle draft off) -> dirty state.
	await page.fill('[data-testid="studio-prop-description"]', "Automated E2E verification post");
	await page.fill('[data-testid="studio-prop-tags"]', "e2e-studio");
	await page.press('[data-testid="studio-prop-tags"]', "Enter");
	await page.waitForFunction(
		() => [...document.querySelectorAll(".st-tag-pill")].some((el) => el.textContent?.includes("e2e-studio")),
		undefined,
		{ timeout: 5_000 },
	);

	// Newly created posts default to draft: true; toggle draft off so production/preview badge updates.
	const isDraftBefore = await page.evaluate(() => {
		const btn = document.querySelector('[data-testid="studio-prop-draft"]');
		return btn?.getAttribute("aria-checked") === "true";
	});
	if (isDraftBefore) {
		await page.click('[data-testid="studio-prop-draft"]');
		await page.waitForFunction(
			() => document.querySelector('[data-testid="studio-prop-draft"]')?.getAttribute("aria-checked") === "false",
			undefined,
			{ timeout: 5_000 },
		);
	}

	await page.waitForFunction(
		() => {
			const indicator = document.querySelector('[data-testid="studio-dirty-indicator"]');
			return !!indicator && indicator.classList.contains("is-dirty");
		},
		undefined,
		{ timeout: 5_000 },
	);
	assert(true, "Properties edits (description, tag via Enter, draft toggle) trigger Unsaved dirty state");

	// 6. Edit CodeMirror 6 body, invoke /note slash menu, and upload PNG image.
	const isMac = await page.evaluate(() =>
		/Mac|iPhone|iPad|iPod/i.test(navigator.userAgent),
	);
	const modKey = isMac ? "Meta" : "Control";
	const getEditorDoc = () =>
		page.evaluate(() =>
			[...document.querySelectorAll('[data-testid="studio-editor"] .cm-line')]
				.map((line) => line.textContent ?? "")
				.join("\\n"),
		);

	// Ensure Pure Source mode before raw-Markdown assertions (persisted
	// localStorage["arkiri-studio-view-mode"] may otherwise reopen in Live mode).
	await page.waitForSelector('[data-testid="studio-mode-source"]', { timeout: 5_000 });
	const isSourceInitial = await page.evaluate(
		() =>
			document
				.querySelector('[data-testid="studio-mode-source"]')
				?.getAttribute("aria-pressed") === "true",
	);
	if (!isSourceInitial) {
		await page.click('[data-testid="studio-mode-source"]');
		await page.waitForFunction(
			() =>
				document
					.querySelector('[data-testid="studio-mode-source"]')
					?.getAttribute("aria-pressed") === "true",
			undefined,
			{ timeout: 5_000 },
		);
	}

	await page.click('[data-testid="studio-editor"] .cm-content');
	await page.keyboard.type("/note");
	await page.waitForSelector('[data-testid="studio-slash-menu"]', { timeout: 5_000 });
	await page.click('[data-testid="studio-slash-menu"] [data-slash-id="note"]');
	await page.waitForFunction(
		() => {
			const content = document.querySelector('[data-testid="studio-editor"] .cm-content');
			return !!content && content.textContent.includes("> [!NOTE]");
		},
		undefined,
		{ timeout: 5_000 },
	);
	await page.keyboard.type("E2E slash callout body.");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	assert(true, "Slash command palette (/note) inserted standard > [!NOTE] callout in CodeMirror 6");

	// Verify Live mode visually replaces the inactive callout header, then switch
	// back to Source mode for subsequent raw-Markdown assertions.
	await page.click('[data-testid="studio-mode-live"]');
	await page.waitForFunction(
		() => {
			const liveBtn = document.querySelector('[data-testid="studio-mode-live"]');
			const content = document.querySelector('[data-testid="studio-editor"] .cm-content');
			const calloutHeader = content?.querySelector(
				'[data-lp-widget="callout-header"][data-callout-kind="note"]',
			);
			return (
				liveBtn?.getAttribute("aria-pressed") === "true" &&
				Boolean(calloutHeader) &&
				!content.textContent.includes("> [!NOTE]")
			);
		},
		undefined,
		{ timeout: 5_000 },
	);
	assert(true, "Live preview mode renders callout header widget and hides raw > [!NOTE] marker");

	await page.click('[data-testid="studio-mode-source"]');
	await page.waitForFunction(
		() => {
			const sourceBtn = document.querySelector('[data-testid="studio-mode-source"]');
			const content = document.querySelector('[data-testid="studio-editor"] .cm-content');
			return (
				sourceBtn?.getAttribute("aria-pressed") === "true" &&
				Boolean(content?.textContent?.includes("> [!NOTE]"))
			);
		},
		undefined,
		{ timeout: 5_000 },
	);
	assert(true, "Switching back to Source mode reveals raw > [!NOTE] Markdown syntax");

	await page.setInputFiles('[data-testid="studio-image-input"]', [CONFIG.tempPngPath]);
	await page.waitForFunction(
		() => {
			const content = document.querySelector('[data-testid="studio-editor"] .cm-content');
			return (
				!!content &&
				content.textContent.includes(".webp)") &&
				content.textContent.includes("> [!NOTE]") &&
				content.textContent.includes("E2E slash callout body.")
			);
		},
		undefined,
		{ timeout: 15_000 },
	);
	assert(true, "Image upload processed PNG to WebP and inserted Markdown without losing unsaved edits");

	// 6b. Shortcuts & Auto-Pair Help popover + Callout dropdown picker.
	await page.click('[data-testid="studio-shortcuts-btn"]');
	await page.waitForSelector('[data-testid="studio-shortcuts-popover"]', { timeout: 5_000 });
	const helpPopoverText = await page.evaluate(
		() =>
			document.querySelector('[data-testid="studio-shortcuts-popover"]')
				?.textContent ?? "",
	);
	assert(
		helpPopoverText.includes("Strikethrough") &&
			helpPopoverText.includes("Toggle Task Checkbox") &&
			helpPopoverText.includes("Smart Auto-Pair") &&
			helpPopoverText.includes("CJK"),
		"Shortcuts & Auto-Pair help popover opens and displays shortcuts and auto-pair hints",
	);
	await page.keyboard.press("Escape");
	await page.waitForFunction(
		() => !document.querySelector('[data-testid="studio-shortcuts-popover"]'),
		undefined,
		{ timeout: 5_000 },
	);

	await page.click('[data-testid="studio-callout-btn"]');
	await page.waitForSelector('[data-testid="studio-callout-menu"]', { timeout: 5_000 });
	const calloutTypes = await page.evaluate(() =>
		[
			...document.querySelectorAll(
				'[data-testid="studio-callout-menu"] [data-callout-type]',
			),
		].map((el) => el.getAttribute("data-callout-type")),
	);
	assert(
		["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"].every((t) =>
			calloutTypes.includes(t),
		),
		"Callout dropdown picker lists all 5 GitHub alerts",
	);
	await page.keyboard.press("Escape");

	// 6c. Auto-closing symbols, paired backspace, skip-over, and CJK pairing.
	await page.click('[data-testid="studio-editor"] .cm-content');
	await page.keyboard.press(isMac ? "Meta+ArrowDown" : "Control+End");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");

	await page.keyboard.type("(");
	let docNow = await getEditorDoc();
	assert(docNow.endsWith("()"), "Auto-closes '(' into '()'");
	await page.keyboard.press("Backspace");
	docNow = await getEditorDoc();
	assert(!docNow.endsWith("()"), "Paired Backspace deletes empty '()' pair in one keystroke");

	await page.keyboard.type("[");
	await page.keyboard.type("ref");
	await page.keyboard.type("]");
	await page.keyboard.type(" ");
	await page.keyboard.type("**");
	await page.keyboard.type("bold");
	await page.keyboard.type("**");
	await page.keyboard.type(" ");
	await page.keyboard.type("~~");
	await page.keyboard.type("auto");
	await page.keyboard.type("~~");
	await page.keyboard.type(" ");
	await page.keyboard.type("$$");
	docNow = await getEditorDoc();
	assert(docNow.endsWith("$$$$"), "Upgrades '$' -> '$$' display math pair");
	await page.keyboard.press("Backspace");
	await page.keyboard.press("Backspace");
	await page.keyboard.type("「");
	await page.keyboard.type("中文");
	await page.keyboard.type("」");

	docNow = await getEditorDoc();
	assert(
		docNow.includes("[ref] **bold** ~~auto~~ 「中文」") &&
			!docNow.includes("[ref]]") &&
			!docNow.includes("「中文」」"),
		"Auto-pair, ** / ~~ upgrades, CJK 「」 pairing, and closing delimiter skip-over all work cleanly",
	);

	// 6d. Smart list Enter continuation and empty-line exit.
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await page.keyboard.type("- First smart item");
	await page.keyboard.press("Enter");
	await page.keyboard.type("Second smart item");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");

	docNow = await getEditorDoc();
	assert(
		docNow.includes("- First smart item\\n- Second smart item\\n") &&
			!docNow.endsWith("- "),
		"Smart Enter continues bullet list items and exits cleanly on empty prefix",
	);

	// 6e. Keyboard shortcuts: Mod-Enter (task checkbox toggle) & Mod-Shift-x (strikethrough).
	await page.keyboard.type("- [ ] Checkable E2E task");
	await page.keyboard.press(modKey + "+Enter");
	docNow = await getEditorDoc();
	assert(
		docNow.includes("- [x] Checkable E2E task"),
		"Mod-Enter toggles task list checkbox from [ ] to [x]",
	);
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");

	await page.keyboard.press(modKey + "+Shift+KeyX");
	await page.keyboard.type("E2E struck text");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	docNow = await getEditorDoc();
	assert(
		docNow.includes("~~E2E struck text~~"),
		"Mod-Shift-X inserts/wraps strikethrough syntax (~~...~~)",
	);

	// 6f. Expanded slash commands: Chinese /表格 -> Table, /details, and /footnote.
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await page.keyboard.type("/表格");
	await page.waitForSelector('[data-testid="studio-slash-menu"] [data-slash-id="table"]', { timeout: 5_000 });
	await page.click('[data-testid="studio-slash-menu"] [data-slash-id="table"]');
	await page.waitForFunction(
		() => {
			const content = document.querySelector('[data-testid="studio-editor"] .cm-content');
			return !!content && content.textContent.includes("| Column 1 | Column 2 | Column 3 |");
		},
		undefined,
		{ timeout: 5_000 },
	);
	assert(true, "Chinese slash query (/表格) matches and inserts GFM table");

	await page.keyboard.press(isMac ? "Meta+ArrowDown" : "Control+End");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await page.keyboard.type("/details");
	await page.waitForSelector('[data-testid="studio-slash-menu"] [data-slash-id="details"]', { timeout: 5_000 });
	await page.click('[data-testid="studio-slash-menu"] [data-slash-id="details"]');
	await page.keyboard.type("E2E Toggle Summary");
	docNow = await getEditorDoc();
	assert(
		docNow.includes("<details>") &&
			docNow.includes("<summary>E2E Toggle Summary</summary>"),
		"Slash command (/details) inserts <details> toggle with selected summary placeholder",
	);

	await page.keyboard.press(isMac ? "Meta+ArrowDown" : "Control+End");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await page.keyboard.type("/footnote");
	await page.waitForSelector('[data-testid="studio-slash-menu"] [data-slash-id="footnote"]', { timeout: 5_000 });
	await page.click('[data-testid="studio-slash-menu"] [data-slash-id="footnote"]');
	await page.keyboard.type("E2E footnote explanation");
	docNow = await getEditorDoc();
	assert(
		docNow.includes("[^1]") &&
			docNow.includes("[^1]: E2E footnote explanation"),
		"Slash command (/footnote) inserts [^1] reference and appends editable definition",
	);

	// 7. Save, verify clean standard Markdown on disk, and verify real Astro preview iframe.
	await page.click('[data-testid="studio-save-btn"]');
	await page.waitForFunction(
		() => {
			const indicator = document.querySelector('[data-testid="studio-dirty-indicator"]');
			return !!indicator && !indicator.classList.contains("is-dirty") && indicator.textContent?.includes("Saved");
		},
		undefined,
		{ timeout: 10_000 },
	);

	const postFilePath = path.join(CONFIG.repoRoot, "src", "content", "posts", CONFIG.testSlug, "index.md");
	const diskMarkdown = await fs.readFile(postFilePath, "utf8");
	assert(/^published:\\s*\\d{4}-\\d{2}-\\d{2}$/m.test(diskMarkdown), "Disk frontmatter stores unquoted YYYY-MM-DD published date");
	assert(diskMarkdown.includes("Automated E2E verification post"), "Disk frontmatter contains edited description");
	assert(diskMarkdown.includes("e2e-studio"), "Disk frontmatter contains added tag");
	assert(/^draft:\\s*false$/m.test(diskMarkdown), "Disk frontmatter contains draft: false");
	assert(diskMarkdown.includes("> [!NOTE]") && diskMarkdown.includes("E2E slash callout body."), "Disk body contains standard GitHub Note admonition");
	assert(/!\\[[^\\]]*\\]\\(\\.\\/\\d+-[a-z0-9-]+\\.webp\\)/.test(diskMarkdown), "Disk body contains relative WebP image reference");
	assert(!diskMarkdown.includes("_studio") && !diskMarkdown.includes("studio-meta"), "Disk Markdown contains zero private Studio markers");
	assert(
		diskMarkdown.includes("<summary>E2E Toggle Summary</summary>") &&
			diskMarkdown.includes("~~E2E struck text~~") &&
			diskMarkdown.includes("[^1]: E2E footnote explanation"),
		"Disk Markdown stores clean <details>, strikethrough, and footnote syntax",
	);

	await page.waitForFunction(
		(slug) => {
			const iframe = document.querySelector('[data-testid="studio-preview-iframe"]');
			if (!iframe || !iframe.contentDocument || !iframe.contentWindow) return false;
			if (iframe.contentWindow.location.pathname !== "/posts/" + slug + "/") return false;
			const doc = iframe.contentDocument;
			const titleOk = doc.body?.textContent?.includes("E2E Studio Smoke Post");
			const noteBlock = doc.querySelector("blockquote.admonition.bdm-note");
			const noteOk = !!noteBlock && noteBlock.textContent?.includes("E2E slash callout body.");
			const img = [...doc.querySelectorAll("article img, .custom-md img, main img")].find(
				(el) => el.currentSrc?.includes(".webp") || el.getAttribute("src")?.includes(".webp") || el.alt?.toLowerCase().includes("e2e"),
			);
			const imgOk = !!img && img.complete && img.naturalWidth > 0;
			const detailsSummary = doc.querySelector("details summary");
			const detailsOk = !!detailsSummary && detailsSummary.textContent?.includes("E2E Toggle Summary");
			const delEl = [...doc.querySelectorAll("del")].find((el) =>
				el.textContent?.includes("E2E struck text"),
			);
			const delOk = !!delEl;
			const footnoteOk = doc.body?.textContent?.includes("E2E footnote explanation");
			return Boolean(titleOk && noteOk && imgOk && detailsOk && delOk && footnoteOk);
		},
		CONFIG.testSlug,
		{ timeout: 20_000 },
	);
	assert(true, "Right preview iframe rendered real Astro /posts/" + CONFIG.testSlug + "/ with title, NOTE admonition, and loaded WebP image");
	assert(true, "Right preview iframe rendered saved <details> toggle, strikethrough <del>, and footnote cleanly");

	// 8. Verify Notion sidebar row actions (no direct delete button), sub-page tree creation, and live nested preview.
	const rowActionsCheck = await page.evaluate((slug) => ({
		hasDirectDelete: !!document.querySelector('[data-testid="studio-delete-' + slug + '"]'),
		hasMoreBtn: !!document.querySelector('[data-testid="studio-more-' + slug + '"]'),
		hasAddSubpageBtn: !!document.querySelector('[data-testid="studio-add-subpage-' + slug + '"]'),
	}), CONFIG.testSlug);
	assert(
		!rowActionsCheck.hasDirectDelete && rowActionsCheck.hasMoreBtn && rowActionsCheck.hasAddSubpageBtn,
		"Sidebar row replaces direct delete with Notion '...' and '+' quick action buttons",
	);

	// Create a nested sub-page via the row '+' button.
	const subSlug = CONFIG.testSlug + "/sub-note";
	await page.click('[data-testid="studio-add-subpage-' + CONFIG.testSlug + '"]');
	await page.waitForSelector('[data-testid="studio-create-modal"]', { timeout: 5_000 });
	const subModalHeader = await page.evaluate(() => ({
		title: document.querySelector("#st-create-modal-title")?.textContent?.trim() || "",
		subtitle: document.querySelector(".st-modal-subtitle")?.textContent?.trim() || "",
	}));
	assert(
		subModalHeader.title === "New sub-page" && subModalHeader.subtitle.includes(CONFIG.testSlug),
		"Clicking row '+' opens New sub-page modal scoped to parent slug",
	);

	await page.fill('[data-testid="studio-create-title"]', "E2E Nested Subpage");
	await page.fill('[data-testid="studio-create-slug"]', "sub-note");
	await page.click('[data-testid="studio-create-submit"]');
	await page.waitForFunction(
		(childId) => !!document.querySelector('[data-testid="studio-item-' + childId + '"]'),
		subSlug,
		{ timeout: 10_000 },
	);

	const treeDepthCheck = await page.evaluate(
		({ parentId, childId }) => {
			const childBtn = document.querySelector('[data-testid="studio-item-' + childId + '"]');
			const childRow = childBtn?.closest(".st-doc-row");
			const toggleBtn = document.querySelector('[data-testid="studio-tree-toggle-' + parentId + '"]');
			return {
				childDepth: childRow?.getAttribute("data-depth"),
				hasToggle: !!toggleBtn,
				expanded: toggleBtn?.getAttribute("aria-expanded"),
			};
		},
		{ parentId: CONFIG.testSlug, childId: subSlug },
	);
	assert(
		treeDepthCheck.childDepth === "1" && treeDepthCheck.hasToggle && treeDepthCheck.expanded === "true",
		"Nested sub-page renders indented under parent with expanded chevron toggle",
	);

	const subFilePath = path.join(
		CONFIG.repoRoot,
		"src",
		"content",
		"posts",
		CONFIG.testSlug,
		"sub-note",
		"index.md",
	);
	const subDiskMarkdown = await fs.readFile(subFilePath, "utf8");
	assert(
		subDiskMarkdown.includes("E2E Nested Subpage"),
		"Nested sub-page file exists on disk at src/content/posts/" + subSlug + "/index.md",
	);

	// Verify real Astro live preview renders nested /posts/<parent>/<child>/ with HTTP 200.
	const subPreviewRes = await fetch(CONFIG.baseUrl + "/posts/" + subSlug + "/");
	assert(
		subPreviewRes.status === 200,
		"Astro dev server serves nested sub-page /posts/" + subSlug + "/ with HTTP 200",
	);
	await page.waitForFunction(
		(childId) => {
			const iframe = document.querySelector('[data-testid="studio-preview-iframe"]');
			if (!iframe || !iframe.contentDocument || !iframe.contentWindow) return false;
			return (
				iframe.contentWindow.location.pathname === "/posts/" + childId + "/" &&
				Boolean(iframe.contentDocument.body?.textContent?.includes("E2E Nested Subpage"))
			);
		},
		subSlug,
		{ timeout: 20_000 },
	);
	assert(true, "Live preview iframe renders nested sub-page /posts/" + subSlug + "/");

	// Test chevron collapse & expand on parent tree node.
	await page.click('[data-testid="studio-tree-toggle-' + CONFIG.testSlug + '"]');
	await page.waitForFunction(
		(childId) => !document.querySelector('[data-testid="studio-item-' + childId + '"]'),
		subSlug,
		{ timeout: 5_000 },
	);
	await page.click('[data-testid="studio-tree-toggle-' + CONFIG.testSlug + '"]');
	await page.waitForFunction(
		(childId) => !!document.querySelector('[data-testid="studio-item-' + childId + '"]'),
		subSlug,
		{ timeout: 5_000 },
	);
	assert(true, "Tree chevron toggle collapses and expands nested sub-page cleanly");

	// 8b. Open Notion '...' secondary menu and test Copy link, Rename, Toggle Draft/Publish, and Duplicate.
	await page.click('[data-testid="studio-more-' + CONFIG.testSlug + '"]');
	await page.waitForSelector('[data-testid="studio-item-menu"]', { timeout: 5_000 });
	const menuBoundsCheck = await page.evaluate(() => {
		const menu = document.querySelector('[data-testid="studio-item-menu"]');
		if (!menu) return null;
		const rect = menu.getBoundingClientRect();
		return {
			inViewport:
				rect.left >= 0 &&
				rect.top >= 0 &&
				rect.right <= window.innerWidth &&
				rect.bottom <= window.innerHeight,
			hasDelete: !!menu.querySelector('[data-testid="studio-menu-delete"]'),
			hasRename: !!menu.querySelector('[data-testid="studio-menu-rename"]'),
			hasDuplicate: !!menu.querySelector('[data-testid="studio-menu-duplicate"]'),
			hasToggleDraft: !!menu.querySelector('[data-testid="studio-menu-toggle-draft"]'),
			hasCopyLink: !!menu.querySelector('[data-testid="studio-menu-copy-link"]'),
			hasCopyPath: !!menu.querySelector('[data-testid="studio-menu-copy-path"]'),
			hasOpenTab: !!menu.querySelector('[data-testid="studio-menu-open-tab"]'),
		};
	});
	assert(
		Boolean(
			menuBoundsCheck?.inViewport &&
				menuBoundsCheck.hasDelete &&
				menuBoundsCheck.hasRename &&
				menuBoundsCheck.hasDuplicate &&
				menuBoundsCheck.hasToggleDraft &&
				menuBoundsCheck.hasCopyLink &&
				menuBoundsCheck.hasCopyPath &&
				menuBoundsCheck.hasOpenTab,
		),
		"Notion '...' secondary menu renders unclipped inside viewport with all expected actions",
	);

	// Copy link.
	await page.click('[data-testid="studio-menu-copy-link"]');
	await page.waitForFunction(
		() =>
			!document.querySelector('[data-testid="studio-item-menu"]') &&
			[...document.querySelectorAll('[data-testid="studio-toast"]')].some((el) =>
				el.textContent?.includes("Copied link"),
			),
		undefined,
		{ timeout: 5_000 },
	);
	assert(true, "Secondary menu 'Copy link' copies preview URL and shows toast");

	// Rename via inline Notion rename popover.
	await page.click('[data-testid="studio-more-' + CONFIG.testSlug + '"]');
	await page.waitForSelector('[data-testid="studio-menu-rename"]', { timeout: 5_000 });
	await page.click('[data-testid="studio-menu-rename"]');
	await page.waitForSelector('[data-testid="studio-rename-input"]', { timeout: 5_000 });
	await page.fill('[data-testid="studio-rename-input"]', "E2E Renamed Parent Post");
	await page.press('[data-testid="studio-rename-input"]', "Enter");
	await page.waitForFunction(
		(slug) => {
			const row = document.querySelector('[data-testid="studio-item-' + slug + '"]');
			return !!row && row.textContent?.includes("E2E Renamed Parent Post");
		},
		CONFIG.testSlug,
		{ timeout: 10_000 },
	);
	const renamedDisk = await fs.readFile(postFilePath, "utf8");
	assert(
		renamedDisk.includes("E2E Renamed Parent Post"),
		"Secondary menu 'Rename' updates sidebar title and Markdown frontmatter on disk",
	);

	// Toggle Draft / Publish via secondary menu.
	await page.click('[data-testid="studio-more-' + CONFIG.testSlug + '"]');
	await page.waitForSelector('[data-testid="studio-menu-toggle-draft"]', { timeout: 5_000 });
	await page.click('[data-testid="studio-menu-toggle-draft"]');
	await page.waitForFunction(
		(slug) => {
			const row = document.querySelector('[data-testid="studio-item-' + slug + '"]');
			return !!row?.querySelector(".st-doc-draft-label") && !row.querySelector(".st-draft-dot");
		},
		CONFIG.testSlug,
		{ timeout: 10_000 },
	);
	const draftToggledDisk = await fs.readFile(postFilePath, "utf8");
	assert(
		/^draft:\\s*true$/m.test(draftToggledDisk),
		"Secondary menu 'Move to Draft' flips draft: true on disk and updates sidebar badge",
	);

	// Toggle back to Published.
	await page.click('[data-testid="studio-more-' + CONFIG.testSlug + '"]');
	await page.waitForSelector('[data-testid="studio-menu-toggle-draft"]', { timeout: 5_000 });
	const publishBtnLabel = await page.evaluate(
		() => document.querySelector('[data-testid="studio-menu-toggle-draft"]')?.textContent?.trim() || "",
	);
	assert(publishBtnLabel === "Publish", "Secondary menu switches label to 'Publish' for draft items");
	await page.click('[data-testid="studio-menu-toggle-draft"]');
	await page.waitForFunction(
		(slug) => {
			const row = document.querySelector('[data-testid="studio-item-' + slug + '"]');
			return !!row && !row.querySelector(".st-doc-draft-label");
		},
		CONFIG.testSlug,
		{ timeout: 10_000 },
	);

	// Duplicate via secondary menu.
	const duplicateSlug = CONFIG.testSlug + "-copy";
	await page.click('[data-testid="studio-more-' + CONFIG.testSlug + '"]');
	await page.waitForSelector('[data-testid="studio-menu-duplicate"]', { timeout: 5_000 });
	await page.click('[data-testid="studio-menu-duplicate"]');
	await page.waitForFunction(
		(dupSlug) => {
			const row = document.querySelector('[data-testid="studio-item-' + dupSlug + '"]');
			const titleInput = document.querySelector('[data-testid="studio-prop-title"]');
			return !!row && Boolean(titleInput?.value?.includes("(Copy)"));
		},
		duplicateSlug,
		{ timeout: 10_000 },
	);
	const dupFilePath = path.join(CONFIG.repoRoot, "src", "content", "posts", duplicateSlug, "index.md");
	const dupDiskMarkdown = await fs.readFile(dupFilePath, "utf8");
	assert(
		dupDiskMarkdown.includes("E2E Renamed Parent Post (Copy)") && /^draft:\\s*true$/m.test(dupDiskMarkdown),
		"Secondary menu 'Duplicate' creates draft sibling copy on disk and selects it",
	);

	// 9. Delete duplicate and cascade-delete parent (+ sub-page) via '...' -> Delete and verify clean removal.
	await page.click('[data-testid="studio-more-' + duplicateSlug + '"]');
	await page.waitForSelector('[data-testid="studio-menu-delete"]', { timeout: 5_000 });
	await page.click('[data-testid="studio-menu-delete"]');
	await page.waitForSelector('[data-testid="studio-delete-modal"]', { timeout: 5_000 });
	await page.click('[data-testid="studio-confirm-delete"]');
	await page.waitForFunction(
		(dupSlug) => !document.querySelector('[data-testid="studio-item-' + dupSlug + '"]'),
		duplicateSlug,
		{ timeout: 10_000 },
	);

	// Now delete the parent via '...' -> Delete and verify descendant warning + cascade removal.
	await page.click('[data-testid="studio-item-' + CONFIG.testSlug + '"]');
	await page.waitForFunction(
		(slug) => document.querySelector('[data-testid="studio-item-' + slug + '"]')?.getAttribute("aria-current") === "true",
		CONFIG.testSlug,
		{ timeout: 5_000 },
	);
	await page.click('[data-testid="studio-more-' + CONFIG.testSlug + '"]');
	await page.waitForSelector('[data-testid="studio-menu-delete"]', { timeout: 5_000 });
	await page.click('[data-testid="studio-menu-delete"]');
	await page.waitForSelector('[data-testid="studio-delete-modal"]', { timeout: 5_000 });
	const descendantWarningText = await page.evaluate(
		() => document.querySelector('[data-testid="studio-delete-descendants-warning"]')?.textContent?.trim() || "",
	);
	assert(
		descendantWarningText.includes("1") && descendantWarningText.includes("sub-page"),
		"Delete modal warns about cascade-deleting nested sub-page (" + descendantWarningText + ")",
	);
	await page.click('[data-testid="studio-confirm-delete"]');
	await page.waitForFunction(
		({ parentId, childId }) =>
			!document.querySelector('[data-testid="studio-item-' + parentId + '"]') &&
			!document.querySelector('[data-testid="studio-item-' + childId + '"]'),
		{ parentId: CONFIG.testSlug, childId: subSlug },
		{ timeout: 10_000 },
	);

	let parentExistsAfterDelete = true;
	try {
		await fs.access(postFilePath);
	} catch {
		parentExistsAfterDelete = false;
	}
	let subExistsAfterDelete = true;
	try {
		await fs.access(subFilePath);
	} catch {
		subExistsAfterDelete = false;
	}
	let dupExistsAfterDelete = true;
	try {
		await fs.access(dupFilePath);
	} catch {
		dupExistsAfterDelete = false;
	}
	assert(
		!parentExistsAfterDelete && !subExistsAfterDelete && !dupExistsAfterDelete,
		"Cascade delete removed parent, sub-page, and duplicate completely from sidebar and disk",
	);

	await page.waitForFunction(
		(deletedSlug) => {
			const iframe = document.querySelector('[data-testid="studio-preview-iframe"]');
			if (!iframe || !iframe.contentDocument || !iframe.contentWindow) return false;
			const pathname = iframe.contentWindow.location.pathname;
			if (!pathname.startsWith("/posts/") || pathname.startsWith("/posts/" + deletedSlug)) return false;
			const bodyText = iframe.contentDocument.body?.textContent || "";
			return (
				iframe.contentDocument.readyState === "complete" &&
				bodyText.trim().length > 40 &&
				!bodyText.includes("ImageNotFound") &&
				!bodyText.includes("Could not find requested image")
			);
		},
		CONFIG.testSlug,
		{ timeout: 15_000 },
	);
	assert(true, "Preview iframe loaded next post after bundle deletion with zero ImageNotFound errors");

	const finalErrors = await page.evaluate(() => window.__studioE2eErrors || []);
	assert(finalErrors.length === 0, "Zero console/page errors throughout full E2E run (" + JSON.stringify(finalErrors) + ")");

	console.log("ALL STUDIO E2E REGRESSION CHECKS PASSED");
} finally {
	await task.finish({ keep: [] });
}
`;
}

async function main() {
	const testSlug = `e2e-studio-smoke-${Date.now()}`;
	const tempPngPath = path.join(
		os.tmpdir(),
		`${testSlug}-e2e-studio-image.png`,
	);
	const envUrl = process.env.STUDIO_TEST_URL || process.env.BASE_URL;

	let baseUrl = envUrl ? envUrl.replace(/\/+$/, "") : "";
	let devServer = null;

	try {
		// Generate a real 800x450 PNG fixture for the media upload test.
		await sharp({
			create: {
				width: 800,
				height: 450,
				channels: 3,
				background: { r: 35, g: 131, b: 226 },
			},
		})
			.png()
			.toFile(tempPngPath);

		if (!baseUrl) {
			const port = await getFreePort();
			baseUrl = `http://127.0.0.1:${port}`;
			console.log(`Starting Astro dev server on ${baseUrl} ...`);
			devServer = startDevServer(port);
		} else {
			console.log(`Using existing Studio server at ${baseUrl}`);
		}

		try {
			await waitForStudioApi(baseUrl);
		} catch (error) {
			if (devServer) {
				throw new Error(
					`${error instanceof Error ? error.message : String(error)}\nDev server logs:\n${devServer.getLogs()}`,
				);
			}
			throw error;
		}

		const script = buildBrowserScript({
			baseUrl,
			repoRoot: REPO_ROOT,
			testSlug,
			tempPngPath,
		});
		await runEgoBrowserScript(script);
	} finally {
		// Defensive cleanup so no temporary test post/media or server is ever left behind.
		for (const cleanupSlug of [testSlug, `${testSlug}-copy`]) {
			if (baseUrl) {
				await fetch(
					`${baseUrl}/_studio/api/item?collection=posts&id=${encodeURIComponent(cleanupSlug)}&deleteMedia=true`,
					{ method: "DELETE" },
				).catch(() => {});
			}
			await fs
				.rm(path.join(REPO_ROOT, "src", "content", "posts", cleanupSlug), {
					recursive: true,
					force: true,
				})
				.catch(() => {});
			await fs
				.rm(path.join(REPO_ROOT, "public", "media", "posts", cleanupSlug), {
					recursive: true,
					force: true,
				})
				.catch(() => {});
		}
		await fs.rm(tempPngPath, { force: true }).catch(() => {});
		if (devServer) {
			await stopProcess(devServer.child);
		}
	}
}

await main();
