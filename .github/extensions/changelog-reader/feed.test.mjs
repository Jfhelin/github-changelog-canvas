import test from "node:test";
import assert from "node:assert/strict";
import { fetchEntries, getFeedErrors } from "./feed.mjs";
import { scopeCandidates } from "./summary.mjs";

const item = (id, date) => `<item><title>${id}</title><link>https://github.blog/changelog/${id}</link><pubDate>${date}</pubDate><description>Article</description></item>`;
const rss = (items = "") => `<rss><channel>${items}</channel></rss>`;
const learnIndexUrl = "https://learn.microsoft.com/en-us/azure/devops/release-notes/toc.json";
const learnBase = "https://learn.microsoft.com/en-us/azure/devops/release-notes/";
const learnIndex = (sprints) => JSON.stringify({
    items: [{ children: sprints.map((sprint) => ({ href: `2026/sprint-${sprint}-update` })) }],
});
const learnArticle = (sprint, date = "2026-10-01") => `<html><head>
    <meta name="ms.date" content="${date}"><meta name="updated_at" content="2026-11-20">
    </head><body><nav>Navigation noise</nav>
    <div class="content"><h1>Release ${sprint} &amp; improvements</h1></div>
    <div>Page controls</div><div class="content"><p>Full release ${sprint}.</p>
    <div class="NOTE"><p>Nested details.</p></div><h2>Final section</h2>
    <img src="media/screenshot.png"><a href="../features-timeline">Roadmap</a><p>Last detail.</p></div>
    <footer>Feedback noise</footer></body></html>`;
const otherFeed = (url) => new Response(url === learnIndexUrl ? learnIndex([280])
    : url.startsWith(learnBase) ? learnArticle(280) : rss());
const githubEntries = (entries) => entries.filter((entry) => entry.source === "github");
const archiveBase = "https://blog.github.com/changelog/";
const archive = (articles) => `<ul>${articles.map(([id, day = id.slice(0, 10)]) =>
    `<li data-entry><time datetime="${day}">${day}</time>
    <a href="/changelog/${id}/">Archive title</a><ul>
    <li><a href="/changelog/2026/?label=copilot">Copilot</a></li>
    <li><a href="/changelog/2026/?label=security">Security</a></li></ul></li>`).join("")}</ul>`;
const changelogArticle = (date) => `<html><head>
    <meta content="${date}" property="article:published_time"></head><body>
    <nav>Navigation noise</nav><h1><span>Recovered &amp; readable</span></h1>
    <div class="markdown-body markdown-body--changelog"><p>Full article.</p>
    <div><p>Nested details.</p></div><h2>Final section</h2><p>Last detail.</p>
    <img src="/images/recovery.png"><a href="../2026-11-01-related/">Related</a>
    <script>unsafe()</script></div><aside>Related posts noise</aside></body></html>`;

test("one unavailable feed does not prevent reading available feeds", async (t) => {
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.ok(options.signal instanceof AbortSignal);
        if (url.endsWith("/release-notes/toc.json")) return new Response("", { status: 404 });
        return new Response(rss(url === "https://github.blog/changelog/feed/"
            ? item("available", "Thu, 29 Oct 2026 10:00:00 +0000") : ""));
    });
    const entries = await fetchEntries({ minPages: 1, force: true });
    assert.deepEqual(entries.map((entry) => entry.id), ["available"]);
    assert.equal(getFeedErrors().length, 1);
    assert.equal(getFeedErrors()[0].source, "Azure DevOps Release Notes");
    assert.match(getFeedErrors()[0].message, /404/);
});

test("all failed feeds produce an explicit error", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
    await assert.rejects(fetchEntries({ force: true }), /All news feeds failed.*503/);
});

test("pagination follows the requested start beyond the minimum page count", async (t) => {
    let pages = 0;
    t.mock.method(globalThis, "fetch", async (url) => {
        if (!url.startsWith("https://github.blog/changelog/feed/")) return otherFeed(url);
        const page = Number(new URL(url).searchParams.get("paged") || 1);
        pages++;
        const date = page < 5 ? "Wed, 28 Oct 2026 10:00:00 +0000" : "Thu, 22 Oct 2026 10:00:00 +0000";
        return new Response(rss(item(`page-${page}`, date)));
    });
    const entries = await fetchEntries({ minPages: 3, sinceISO: "2026-10-23T07:31:12.652Z", force: true });
    assert.equal(pages, 5);
    assert.equal(githubEntries(entries).length, 5);
    assert.deepEqual(getFeedErrors(), []);
});

test("the canonical GitHub Blog feed reaches older articles without category redirects", async (t) => {
    const root = "https://blog.github.com/feed/";
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url) => {
        if (url !== root && !url.startsWith(`${root}?`)) return otherFeed(url);
        requests.push(url);
        const second = url.endsWith("paged=2");
        const link = `https://blog.github.com/${second ? "security/older" : "ai-and-ml/newer"}/`;
        const date = second ? "Wed, 21 Oct 2026 10:00:00 +0000" : "Thu, 29 Oct 2026 10:00:00 +0000";
        return new Response(rss(`<item><title>Article</title><link>${link}</link><pubDate>${date}</pubDate></item>`));
    });
    const entries = await fetchEntries({ minPages: 1, sinceISO: "2026-10-23T00:00:00Z", force: true });
    assert.deepEqual(requests, [root, `${root}?paged=2`]);
    assert.deepEqual(entries.filter((entry) => entry.sourceName === "GitHub Blog").map((entry) => entry.id), [
        "github-ai-ml:/ai-and-ml/newer", "github-ai-ml:/security/older",
    ]);
    assert.deepEqual(getFeedErrors(), []);
});

test("later-page errors retain available articles and disclose incomplete coverage", async (t) => {
    t.mock.method(globalThis, "fetch", async (url) => {
        if (url === "https://github.blog/changelog/feed/") {
            return new Response(rss(item("available", "Thu, 29 Oct 2026 10:00:00 +0000")));
        }
        if (url.startsWith("https://github.blog/changelog/feed/")) return new Response("", { status: 503 });
        return otherFeed(url);
    });
    const entries = await fetchEntries({ minPages: 3, force: true });
    assert.equal(githubEntries(entries).length, 1);
    assert.match(getFeedErrors()[0].message, /Page 2.*503/);
    const cached = await fetchEntries({ minPages: 3 });
    assert.deepEqual(cached, entries);
    assert.match(getFeedErrors()[0].message, /Page 2.*503/);
});

test("pagination limits and repeated pages disclose incomplete coverage", async (t) => {
    for (const repeated of [false, true]) {
        const mock = t.mock.method(globalThis, "fetch", async (url) => {
            if (!url.startsWith("https://github.blog/changelog/feed/")) return otherFeed(url);
            const page = Number(new URL(url).searchParams.get("paged") || 1);
            return new Response(rss(item(repeated ? "same" : `page-${page}`, "Thu, 29 Oct 2026 10:00:00 +0000")));
        });
        await fetchEntries({ minPages: 3, sinceISO: "2026-10-23T07:31:12.652Z", force: true });
        assert.match(getFeedErrors()[0].message, repeated ? /repeated articles/ : /50-page limit/);
        mock.mock.restore();
    }
});

test("Changelog recovers repeated, failed, or empty later pages with exact dates and full readable content", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T08:03:57Z") });
    const known = "2026-12-03-known";
    const missing = "2026-11-25-missing";
    const boundary = "2026-11-26-before";
    const older = "2026-11-25-old";
    for (const failure of ["repeated", "failed", "empty"]) {
        const requested = [];
        const mock = t.mock.method(globalThis, "fetch", async (url) => {
            requested.push(url);
            if (url.startsWith("https://github.blog/changelog/feed/")) {
                if (url.includes("paged=") && failure !== "repeated") {
                    return failure === "empty" ? new Response(rss()) : new Response("", { status: 503 });
                }
                return new Response(rss(item(known, "2026-12-04T01:29:34Z")));
            }
            if (url === `${archiveBase}2026/`) return new Response(archive([
                [known, "2026-12-04"], [missing, "2026-11-26"], [boundary], [older],
            ]));
            if (url === `${archiveBase}${missing}/`) return new Response(changelogArticle("2026-11-26T10:00:00Z"));
            if (url === `${archiveBase}${boundary}/`) return new Response(changelogArticle("2026-11-26T07:00:00Z"));
            return otherFeed(url);
        });
        const scope = { after: "2026-11-26T08:03:57.665Z", before: "2026-12-04T08:03:57.665Z" };
        const entries = githubEntries(await fetchEntries({ minPages: 2, sinceISO: scope.after, force: true }));
        assert.deepEqual(scopeCandidates(entries, scope).map((entry) => entry.id), [known, missing]);
        const recovered = entries.find((entry) => entry.id === missing);
        assert.equal(recovered.date, "2026-11-26T10:00:00.000Z", "metadata, not the slug, determines publication");
        assert.equal(recovered.title, "Recovered & readable");
        assert.deepEqual(recovered.categories, ["Copilot", "Security"]);
        assert.match(recovered.contentText, /Full article\.[\s\S]*Nested details\.[\s\S]*Last detail\./);
        assert.doesNotMatch(recovered.contentText, /Navigation noise|Related posts noise|unsafe/);
        assert.ok(recovered.contentHtml.includes('src="https://blog.github.com/images/recovery.png"'));
        assert.ok(recovered.contentHtml.includes(`href="${archiveBase}2026-11-01-related/"`));
        assert.equal(entries.filter((entry) => entry.id === known).length, 1);
        assert.equal(entries[0].link, `https://github.blog/changelog/${known}`, "RSS entries retain their original identity");
        assert.ok(!requested.includes(`${archiveBase}${known}/`), "do not refetch feed articles");
        assert.ok(!requested.includes(`${archiveBase}${older}/`), "skip days wholly before the cutoff");
        assert.deepEqual(getFeedErrors(), [], "successful archive recovery restores coverage");
        mock.mock.restore();
    }
});

test("Changelog archive recovery crosses calendar years", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-03T08:00:00Z") });
    const requested = [];
    t.mock.method(globalThis, "fetch", async (url) => {
        requested.push(url);
        if (url.startsWith("https://github.blog/changelog/feed/")) {
            return new Response(rss(item("2026-01-02-known", "2026-01-02T10:00:00Z")));
        }
        if (url === `${archiveBase}2026/`) return new Response(archive([["2026-01-02-known"], ["2026-01-01-new"]]));
        if (url === `${archiveBase}2025/`) return new Response(archive([["2025-12-31-old"], ["2025-12-30-skip"]]));
        if (url === `${archiveBase}2026-01-01-new/`) return new Response(changelogArticle("2026-01-01T10:00:00Z"));
        if (url === `${archiveBase}2025-12-31-old/`) return new Response(changelogArticle("2025-12-31T23:00:00Z"));
        return otherFeed(url);
    });
    const entries = githubEntries(await fetchEntries({ sinceISO: "2025-12-31T12:00:00Z", force: true }));
    assert.deepEqual(entries.map((entry) => entry.id), ["2026-01-02-known", "2026-01-01-new", "2025-12-31-old"]);
    assert.equal(requested.filter((url) => /^https:\/\/blog.github.com\/changelog\/\d{4}\/$/.test(url)).length, 2);
    assert.deepEqual(getFeedErrors(), []);
});

test("Changelog partial article recovery retains healthy articles and reports every failed article", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T08:00:00Z") });
    t.mock.method(globalThis, "fetch", async (url) => {
        if (url.startsWith("https://github.blog/changelog/feed/")) {
            return new Response(rss(item("2026-12-04-known", "2026-12-04T01:00:00Z")));
        }
        if (url === `${archiveBase}2026/`) return new Response(archive([
            ["2026-12-04-known"], ["2026-12-03-good"], ["2026-12-02-invalid"], ["2026-12-01-down"],
        ]));
        if (url === `${archiveBase}2026-12-03-good/`) return new Response(changelogArticle("2026-12-03T10:00:00Z"));
        if (url === `${archiveBase}2026-12-02-invalid/`) return new Response(changelogArticle("not a date"));
        if (url === `${archiveBase}2026-12-01-down/`) return new Response("", { status: 503 });
        return otherFeed(url);
    });
    const entries = githubEntries(await fetchEntries({ sinceISO: "2026-11-26T08:00:00Z", force: true }));
    assert.deepEqual(entries.map((entry) => entry.id), ["2026-12-04-known", "2026-12-03-good"]);
    assert.equal(getFeedErrors().length, 3);
    assert.match(getFeedErrors()[0].message, /repeated/);
    assert.match(getFeedErrors()[1].message, /Archive article:.*publication date/);
    assert.match(getFeedErrors()[2].message, /Archive article:.*503/);
});

test("Changelog malformed or unavailable archives preserve RSS articles and disclose incomplete coverage", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T08:00:00Z") });
    for (const body of [null, "<html>No archive entries</html>", archive([["2026-12-01-bad", "not a date"]])]) {
        const mock = t.mock.method(globalThis, "fetch", async (url) => {
            if (url.startsWith("https://github.blog/changelog/feed/")) {
                return new Response(rss(item("2026-12-04-known", "2026-12-04T01:00:00Z")));
            }
            if (url === `${archiveBase}2026/`) return new Response(body, { status: body === null ? 503 : 200 });
            return otherFeed(url);
        });
        const entries = githubEntries(await fetchEntries({ sinceISO: "2026-11-26T08:00:00Z", force: true }));
        assert.equal(entries.length, 1);
        assert.equal(getFeedErrors().length, 2);
        assert.match(getFeedErrors()[1].message, /Archive fallback:/);
        mock.mock.restore();
    }
});

test("Changelog archive recovery matches the default page depth and discloses historical request limits", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T08:00:00Z") });
    for (const sinceISO of [null, "2026-11-01T00:00:00Z"]) {
        let articles = 0;
        const mock = t.mock.method(globalThis, "fetch", async (url) => {
            if (url.startsWith("https://github.blog/changelog/feed/")) {
                return new Response(rss(item("2026-12-04-known", "2026-12-04T01:00:00Z")));
            }
            if (url === `${archiveBase}2026/`) return new Response(archive([
                ["2026-12-04-known"], ...Array.from({ length: 50 }, (_, i) => [`2026-11-30-extra-${i}`]),
            ]));
            if (url.startsWith(archiveBase)) {
                articles++;
                return new Response(changelogArticle("2026-11-30T10:00:00Z"));
            }
            return otherFeed(url);
        });
        const entries = githubEntries(await fetchEntries({ minPages: 3, sinceISO, force: true }));
        assert.equal(entries.length, sinceISO ? 50 : 3);
        assert.equal(articles, sinceISO ? 49 : 2);
        if (sinceISO) assert.match(getFeedErrors().at(-1).message, /50-article limit/);
        else assert.deepEqual(getFeedErrors(), []);
        mock.mock.restore();
    }
});

test("Microsoft Learn discovers sprint articles, preserves IDs, and reads publication dates and full content", async (t) => {
    const requested = [];
    t.mock.method(globalThis, "fetch", async (url) => {
        requested.push(url);
        if (url === learnIndexUrl) return new Response(JSON.stringify({ items: [
            { href: "2026/sprint-280-update" },
            { children: [
                { href: "2026/sprint-282-update" }, { href: "2026/sprint-281-update" },
                { href: "2026/sprint-282-update" }, { href: "2026/repos/sprint-282-update" },
                { href: "roadmap/2026/future" }, { href: "https://example.com/untrusted" },
            ] },
        ] }));
        const sprint = url.match(/\/sprint-(\d+)-update$/)?.[1];
        if (sprint) return new Response(learnArticle(sprint, sprint === "282" ? "2026-11-17" : "2026-10-27"));
        return new Response(rss());
    });
    const entries = await fetchEntries({ minPages: 1, sinceISO: "2026-11-13T00:00:00Z", force: true });
    assert.deepEqual(entries.map((entry) => entry.id), [
        "azure-devops-release-notes:sprint-282", "azure-devops-release-notes:sprint-281",
    ]);
    assert.equal(entries[0].date, "2026-11-17T00:00:00.000Z");
    assert.equal(entries[0].link, `${learnBase}2026/sprint-282-update`);
    assert.match(entries[0].title, /Sprint 282: Release 282 & improvements/);
    assert.match(entries[0].contentText, /Nested details\.[\s\S]*Last detail\./);
    assert.ok(entries[0].contentHtml.includes(`src="${learnBase}2026/media/screenshot.png"`));
    assert.ok(entries[0].contentHtml.includes(`href="${learnBase}features-timeline"`));
    assert.doesNotMatch(entries[0].contentText, /Navigation noise|Page controls|Feedback noise/);
    assert.equal(requested.filter((url) => url.endsWith("/sprint-282-update")).length, 1);
    assert.ok(!requested.some((url) => /sprint-280|\/repos\/|\/roadmap\/|example\.com|release-notes\.atom/.test(url)));
    assert.deepEqual(getFeedErrors(), []);
});

test("Microsoft Learn article failures retain healthy releases and disclose missing coverage", async (t) => {
    t.mock.method(globalThis, "fetch", async (url) => {
        if (url === learnIndexUrl) return new Response(learnIndex([282, 281, 280]));
        if (url.endsWith("/sprint-282-update")) return new Response("", { status: 503 });
        if (url.endsWith("/sprint-281-update")) return new Response(learnArticle(281, "not-a-date"));
        return otherFeed(url);
    });
    const entries = await fetchEntries({ minPages: 3, force: true });
    assert.deepEqual(entries.map((entry) => entry.id), ["azure-devops-release-notes:sprint-280"]);
    assert.equal(getFeedErrors().length, 2);
    assert.match(getFeedErrors()[0].url, /sprint-282/);
    assert.match(getFeedErrors()[0].message, /503/);
    assert.match(getFeedErrors()[1].message, /publication date/);
});

test("Microsoft Learn rejects empty or malformed indexes instead of claiming complete coverage", async (t) => {
    for (const index of ["not json", "{}", '{"items":[]}']) {
        const mock = t.mock.method(globalThis, "fetch", async (url) =>
            new Response(url === learnIndexUrl ? index : rss()));
        await fetchEntries({ minPages: 1, force: true });
        assert.equal(getFeedErrors().length, 1);
        assert.equal(getFeedErrors()[0].source, "Azure DevOps Release Notes");
        mock.mock.restore();
    }
});

test("Microsoft Learn discloses the historical release limit", async (t) => {
    let articles = 0;
    t.mock.method(globalThis, "fetch", async (url) => {
        if (url === learnIndexUrl) return new Response(learnIndex(Array.from({ length: 51 }, (_, i) => 282 - i)));
        if (url.startsWith(learnBase)) {
            articles++;
            return new Response(learnArticle(282));
        }
        return new Response(rss());
    });
    await fetchEntries({ minPages: 1, sinceISO: "2020-01-01T00:00:00Z", force: true });
    assert.equal(articles, 50);
    assert.match(getFeedErrors()[0].message, /50-release limit/);
});
