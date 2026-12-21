// pnpm dev --host 127.0.0.1, then ego-browser nodejs < tests/markdown-compatibility.browser.mjs
const task = await taskSpace("Arkiri Markdown compatibility");
const page = task.page("p1");
const failures = [];
const check = (ok, label, detail) => {
    console.log(`${ok ? "PASS" : "FAIL"}: ${label}`, detail ?? "");
    if (!ok) failures.push(label);
};
await page.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
await page.goto("http://127.0.0.1:4321/posts/content-format-guide/");
await page.waitForFunction(() => Boolean(window.swup));
for (const width of [390, 768, 1290]) {
    await page.cdp("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
    await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: width === 390 });
    for (const dark of [false, true]) {
        await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), dark);
        const state = await page.evaluate(() => {
            const md = document.querySelector(".custom-md");
            return {
                pageWidth: document.documentElement.scrollWidth,
                viewport: innerWidth,
                ink: getComputedStyle(md).color,
                numbers: md.querySelectorAll(".ec-line .gutter .ln").length,
                anchors: [...document.querySelectorAll(".toc-link")].every(a => document.getElementById(decodeURIComponent(a.hash.slice(1)))),
                duplicate: Boolean(document.getElementById("重复标题-1")),
                tables: [...md.querySelectorAll("table")].map(t => ({ width: t.getBoundingClientRect().width, parentWidth: t.parentElement.clientWidth, overflow: getComputedStyle(t.parentElement).overflowX, focus: t.parentElement.tabIndex })),
            };
        });
        check(state.pageWidth <= width + 1, `${width}/${dark ? "dark" : "light"}: no page overflow`, state);
        check(state.anchors && state.duplicate, "TOC and duplicate heading targets resolve");
        check(state.tables.every(t => t.width <= t.parentWidth + 1 || (t.overflow === "auto" && t.focus === 0)), "wide tables have a keyboard scroll region");
        check(state.numbers > 0, "requested line numbers render");
    }
}
// Capture the real clipboard call without changing the system clipboard.
await page.evaluate(() => {
    window.__copies = [];
    Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async text => { window.__copies.push(text); } });
});
const collapseSelector = '.expressive-code:has(details)';
await page.focus(`${collapseSelector} .copy-btn >> nth=0`);
await page.press(`${collapseSelector} .copy-btn >> nth=0`, "Space");
const copy = await page.evaluate(() => {
    const block = document.querySelector('.expressive-code:has(details)');
    const expected = [...block.querySelectorAll('.ec-line:not(summary *) .code')].map(el => el.textContent === "\n" ? "" : el.textContent).join("\n");
    return { expected, actual: window.__copies.at(-1), count: window.__copies.length };
});
check(copy.expected === copy.actual && copy.count === 1 && copy.actual.includes('const tags'), "copy includes collapsed code and preserves whitespace", copy);
await page.click('.custom-md a:has(img)');
await page.waitForFunction(() => location.pathname === '/posts/markdown-basics/' || Boolean(document.querySelector('.pswp--open')));
check(await page.evaluate(() => location.pathname === '/posts/markdown-basics/' && !document.querySelector('.pswp--open')), "linked image navigates instead of opening zoom");
if (failures.length) throw new Error(failures.join("\n"));
// The linked image above reaches a second article through Swup.
await page.click('.custom-md img');
await page.waitForSelector('.pswp--open');
check(true, "standalone image zoom initializes after Swup navigation");
await page.keyboard.press("Escape");
await page.waitForFunction(() => !document.querySelector('.pswp--open'));
check(true, "Escape closes image zoom");
await page.evaluate(() => window.scrollTo({top: 0, behavior: "instant"}));
await page.waitForFunction(() => scrollY === 0);
await page.click('a[aria-label="Arkiri"]');
await page.waitForURL('http://127.0.0.1:4321/');
await page.click('a.ef-record[href="/posts/content-format-guide/"]');
await page.waitForURL('http://127.0.0.1:4321/posts/content-format-guide/');
await page.waitForSelector('.toc-link[aria-current="true"]');
await page.click('.toc-link[href="#数学公式"]');
await page.waitForFunction(() => decodeURIComponent(location.hash) === '#数学公式');
const headingPosition = await page.evaluate(() => ({
    heading: document.getElementById('数学公式').getBoundingClientRect().top,
    nav: document.querySelector('.nav-shell').getBoundingClientRect().bottom,
}));
check(headingPosition.heading >= headingPosition.nav - 1, "TOC anchor clears floating navigation", headingPosition);
await page.click('a[data-footnote-ref] >> nth=0');
await page.waitForFunction(() => location.hash.includes('fn-'));
check(await page.evaluate(() => Boolean(document.getElementById(decodeURIComponent(location.hash.slice(1))))), "footnote target resolves");
await page.click('a[data-footnote-backref] >> nth=0');
await page.waitForFunction(() => location.hash.includes('fnref-'));
check(true, "footnote backlink returns to reference");
await page.evaluate(() => {
    window.__copies = [];
    Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async text => { window.__copies.push(text); } });
});
await page.focus('.copy-btn >> nth=0');
await page.press('.copy-btn >> nth=0', 'Space');
await page.waitForFunction(() => window.__copies.length > 0);
check(await page.evaluate(() => window.__copies.length === 1 && window.__copies[0].includes('pnpm new-post')), "copy works once after cached navigation");
await page.cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
await page.evaluate(() => {
    const table = [...document.querySelectorAll('.table-scroll')].find(el => el.scrollWidth > el.clientWidth);
    table.scrollIntoView({block:'center'});
    table.focus();
    table.scrollLeft = table.scrollWidth;
});
check(await page.evaluate(() => document.activeElement.classList.contains('table-scroll') && document.activeElement.scrollLeft > 0), "wide table is focusable and scrollable on mobile");
for (const dark of [false, true]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark);
    console.log(await page.screenshot({path: `/tmp/arkiri-markdown-${dark ? 'dark' : 'light'}.png`}));
}
await page.click('.custom-md img >> nth=0');
await page.waitForSelector('.pswp--open');
await page.keyboard.press('Escape');
await page.waitForFunction(() => !document.querySelector('.pswp--open'));
check(true, "mobile image zoom and close work after cached navigation");
if (failures.length) throw new Error(failures.join("\n"));
console.log("PASS: Markdown compatibility regression checks");
await task.finish({keep: []});
