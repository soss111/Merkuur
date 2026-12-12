import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.resolve(import.meta.dirname, "..");
const PORT = 8791;
const BASE = "http://127.0.0.1:" + PORT;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function startServer(dataDir, opts) {
  opts = opts || {};
  const port = opts.port || PORT;
  const env = Object.assign({}, process.env, {
    PORT: String(port),
    DATA_DIR: dataDir,
    ADMIN_DEV_LOGIN: "1",
    DATABASE_URL: ""
  });
  delete env.LOGIN_API_URL;
  delete env.ADMIN_PASSWORD;
  if (opts.loginApi) env.LOGIN_API_URL = opts.loginApi;
  if (opts.password) env.ADMIN_PASSWORD = opts.password;
  const child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server did not start")), 8000);
    child.stdout.on("data", (buf) => {
      if (String(buf).includes("kuulab")) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on("data", (buf) => process.stderr.write(buf));
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("server exited " + code));
    });
  });
}

function client(base) {
  base = base || BASE;
  let cookie = "";
  return async function request(pathname, opts) {
    opts = opts || {};
    const headers = { Origin: base, "Content-Type": "application/json" };
    if (opts.origin === null) delete headers.Origin;
    else if (opts.origin) headers.Origin = opts.origin;
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(base + pathname, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const raw = res.headers.get("set-cookie") || "";
    const match = /merkuur_admin=([^;]*)/.exec(raw);
    if (match) cookie = match[1] ? "merkuur_admin=" + match[1] : "";
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (err) { json = null; }
    return { status: res.status, json: json, text: text, headers: res.headers };
  };
}

test("admin auth and published content", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "merkuur-"));
  const child = await startServer(dataDir);
  const call = client();
  try {
    const home = await call("/");
    assert.equal(home.status, 200);
    assert.match(home.text, /Päring salvestatakse Merkuurile/);
    assert.doesNotMatch(home.text, /http:\/\//);
    assert.match(home.text, /https:\/\/www\.toostusuudised\.ee\/uudised\/2018\/04\/09\//);
    assert.match(home.headers.get("content-security-policy") || "", /default-src 'self'/);
    assert.match(home.headers.get("content-security-policy") || "", /frame-src 'self' https:\/\/www\.youtube-nocookie\.com/);
    assert.match(home.headers.get("permissions-policy") || "", /camera=\(\), microphone=\(\), geolocation=\(\)/);
    assert.equal(home.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(home.headers.get("strict-transport-security"), null);
    const secure = await fetch(BASE + "/", { headers: { "x-forwarded-proto": "https" } });
    assert.equal(secure.headers.get("strict-transport-security"), "max-age=15552000");
    assert.match(secure.headers.get("content-security-policy") || "", /default-src 'self'/);
    await secure.text();
    assert.match(home.text, /\/api\/inquiries/);
    const editor = await call("/haldus.js");
    assert.equal(editor.status, 200);
    assert.match(editor.text, /Päringud/);
    assert.match(home.text, /src="files\/merkuur-logo\.png"/);
    assert.match(home.text, /href="admin"/);
    assert.doesNotMatch(home.text, /(?:href|src)="\/files\//);
    assert.doesNotMatch(home.text, /M28 68V34/);
    assert.match(home.text, /\/api\/content/);
    assert.match(home.text, /id="toeta"/);
    assert.match(home.text, /Soovin toetada teie ägedaid tegevusi/);
    assert.match(home.text, /id="qform"/);
    assert.match(home.text, /Jäta tagasiside/);
    assert.match(home.text, /<select name="role"><option value="">Vali…<\/option><option>õpetaja<\/option><option>õpilane<\/option><option>lapsevanem<\/option><option value="uus">Lisa uus<\/option><\/select>/);
    assert.match(home.text, /id="role-new"/);
    assert.doesNotMatch(home.text, /Lisa siia kliendi tagasiside tekst/);
    assert.equal((home.text.match(/fetch\("\/api\/content"\)/g) || []).length, 1);
    const scripts = [...home.text.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.ok(scripts.length >= 2);
    for (const match of scripts) new Function(match[1]);
    assert.match(home.text, /frantsiisipartnereid/);
    assert.match(home.text, /Franchise partners worldwide/);
    assert.match(home.text, /Aasta ringijuht 2018\/2019 Võsu kool/);
    assert.match(home.text, /Ajujahi 10\. hooaeg/);
    assert.equal((home.text.match(/class="mile-photo/g) || []).length, 11);
    assert.match(home.text, /Vaata rohkem/);
    assert.match(home.text, /id="tunnustused"/);
    assert.doesNotMatch(home.text, /class="honors"/);
    assert.match(home.text, /name="tel"/);
    assert.match(home.text, /alt="Liis Proos"/);
    assert.match(home.text, /tel:\+37253039287/);
    assert.doesNotMatch(home.text, /Lauri Soosaar/);
    assert.doesNotMatch(home.text, /5185404/);
    assert.match(home.text, /Palun täida nimi, telefon, e-post ja nõusolek/);
    assert.match(home.text, /Töö, mis on jätnud jälje/);
    assert.match(home.text, /data\.milestones/);
    assert.match(home.text, /data-stat="workshops"/);
    assert.match(home.text, /data-stat="asOf"/);
    assert.match(home.text, /data-stat="solutions"/);
    assert.match(home.text, /haldus\.js/);
    assert.match(home.text, /data-copy/);
    assert.match(home.text, /mountHaldus/);
    assert.doesNotMatch(home.text, /class="stats"/);
    assert.doesNotMatch(home.text, /iseehitatud mobiilset töökoda/);
    assert.doesNotMatch(home.text, /Meie töö märkamine/);
    assert.equal((home.text.match(/id="projektid"/g) || []).length, 1);
    assert.match(home.text, /xEdu/);
    assert.match(home.text, /831 osalejat/);
    assert.match(home.text, /354 noort/);
    assert.match(home.text, /Eesti Masinatööstuse Liidu/);
    assert.match(home.text, /Eesti Teadushuvihariduse Liidu/);
    assert.match(home.text, /https:\/\/emliit\.ee\/et\/liige\/merkuur-ou\//);
    assert.match(home.text, /https:\/\/teadushuvi\.ee\/liikmed\//);
    assert.doesNotMatch(home.text, /https:\/\/www\.merkuur\.eu\/tootoad/);
    assert.match(home.text, /href="\/tootoad"/);
    assert.match(home.text, /href="\/post\/ida-viru-projektis-osales-kokku-354-osalejat"/);
    assert.match(home.text, /Teemad, mida saab kokku panna/);
    assert.match(home.text, /data-topic="Pneumaatika"/);
    assert.match(home.text, /data-topic="Noorteinfo"/);
    assert.doesNotMatch(home.text, /kalender-1/);
    const oldCalendar = await fetch(BASE + "/kalender-1", { redirect: "manual" });
    assert.equal(oldCalendar.status, 302);
    assert.equal(oldCalendar.headers.get("location"), "/#teemad");

    const team = await call("/meeskond");
    assert.equal(team.status, 200);
    assert.match(team.text, /src="\/leht\.js"/);
    assert.ok(team.text.indexOf("Liis Proos") < team.text.indexOf("Lauri Soosaar"));
    assert.match(team.text, /Kaasasutaja</);
    assert.doesNotMatch(team.text, /5185404/);
    const workshop = await call("/tootoad");
    assert.equal(workshop.status, 200);
    assert.match(workshop.text, /käed-külge/);
    assert.match(workshop.text, /\/files\/merkuur-logo\.png/);
    assert.doesNotMatch(workshop.text, /M28 68V34/);
    const post = await call("/post/" + encodeURIComponent("ida-viru-projektis-osales-kokku-354-osalejat"));
    assert.equal(post.status, 200);
    assert.match(post.text, /354le noorele|354/);
    assert.match(post.text, /\/files\/merkuur-logo\.png/);
    const textbook = await call("/" + encodeURIComponent("õpik-arvjuhitavad-seadmed-cnc"));
    assert.equal(textbook.status, 200);
    assert.match(textbook.text, /e-koolikott\.ee/);
    const hiddenPage = await call("/tootoad/../../server.js");
    assert.equal(hiddenPage.status, 404);
    const css = await call("/site.css");
    assert.equal(css.status, 200);
    assert.match(css.text, /\.logo img\{[^}]*min-width:52px/);
    assert.match(team.text, /class="foot-brand"/);
    const icon = await call("/favicon.ico");
    assert.equal(icon.status, 200);
    const logo = await call("/files/merkuur-logo.png");
    assert.equal(logo.status, 200);

    const admin = await call("/admin");
    assert.equal(admin.status, 200);
    assert.match(admin.text, /Logi sisse Gmailiga/);
    assert.match(admin.text, /id="form-password"/);
    assert.match(admin.text, /Saada kood/);
    assert.match(admin.text, /\/api\/auth\/code/);
    assert.match(admin.text, /src="files\/merkuur-logo\.png"/);
    assert.match(admin.text, /GitHubi eelvaade ei võta sisselogimist vastu/);
    assert.match(admin.text, /id="form-stats"/);
    assert.match(admin.text, /id="section-links"/);
    assert.match(admin.text, /<option value="\/tootoad">Töötoad<\/option>/);
    assert.match(admin.text, /<option value="external">Muu aadress<\/option>/);
    assert.match(admin.text, /select class="section"/);
    assert.match(admin.text, /data-tab="roadmap"/);
    assert.match(admin.text, /id="form-roadmap"/);
    assert.match(admin.text, /data-tab="home"/);
    assert.match(admin.text, /Üles/);
    assert.match(admin.text, /id="form-support"/);
    assert.match(admin.text, /\/api\/support/);
    assert.match(admin.text, /\/api\/stats/);
    assert.match(admin.text, /Muuda/);
    assert.match(admin.text, /Katkesta/);
    assert.match(admin.text, /\/\?haldus=1/);

    const hidden = await call("/data/admin.config.json");
    assert.equal(hidden.status, 404);
    const escape = await call("/uploads/../server.js");
    assert.equal(escape.status, 404);

    const closed = await call("/api/auth/password", { method: "POST", body: { password: "merkuur-ajutine" } });
    assert.equal(closed.status, 404);
    const config = await call("/api/auth/config");
    assert.equal(config.json.passwordLogin, false);

    const open = await call("/api/content");
    assert.deepEqual(open.json.testimonials, []);
    assert.equal(open.json.services.length, 6);
    assert.equal(open.json.services[0].title, "Töötoad");
    assert.equal(open.json.news.length, 20);
    assert.equal(open.json.news[0].url, "/post/tule-töötuppa-või-muidu-tuleb-töötuba-sinu-juurde-1");
    assert.match(open.json.news.find((item) => item.slug === "ida-viru-projektis-osales-kokku-354-osalejat").body, /354le noorele/);
    assert.ok(open.json.news.some((item) => item.slug === "tehnoloogiatund-30-tule-torni" && item.body));
    assert.equal(open.json.gallery.length, 4);
    assert.equal(open.json.gallery[0].caption, "Neeme küla");
    assert.equal(open.json.roadmap.length, 5);
    assert.equal(open.json.roadmap[0].title, "Tutvumine");
    assert.equal(open.json.roadmap[4].title, "Tugi ja areng");
    assert.equal(open.json.people.length, 8);
    assert.equal(open.json.people[0].name, "Liis Proos");
    assert.equal(open.json.people[7].name, "Lauri Soosaar");
    assert.deepEqual(open.json.copy, {});
    const copyDenied = await call("/api/copy", { method: "PUT", body: { copy: { "hero:span:1": "X" } } });
    assert.equal(copyDenied.status, 401);
    const moveDenied = await call("/api/content/services/5eed5e4700000002/move", { method: "POST", body: { direction: "up" } });
    assert.equal(moveDenied.status, 401);
    assert.equal(open.json.supportUrl, "");
    assert.deepEqual(open.json.stats, {
      since: "2016",
      workshops: "3500+",
      youth: "30 000",
      mobiles: "4",
      solutions: "100+",
      asOf: "detsember 2023"
    });
    const supportDenied = await call("/api/support", { method: "PUT", body: { supportUrl: "https://pay.example/merkuur" } });
    assert.equal(supportDenied.status, 401);
    const statsDenied = await call("/api/stats", { method: "PUT", body: { since: "2015", workshops: "1", youth: "1", mobiles: "1", solutions: "1", asOf: "nüüd" } });
    assert.equal(statsDenied.status, 401);

    const denied = await call("/api/content/testimonials", { method: "POST", body: { quote: "Tere", name: "Mari" } });
    assert.equal(denied.status, 401);
    const roadmapDenied = await call("/api/content/roadmap", { method: "POST", body: { title: "Uus etapp", detail: "Kirjeldus" } });
    assert.equal(roadmapDenied.status, 401);
    const editDenied = await call("/api/content/news/0123456789abcdef", { method: "PUT", body: { title: "Ei" } });
    assert.equal(editDenied.status, 401);
    const noConsent = await call("/api/feedback", { method: "POST", body: { quote: "Tere", name: "Mari" } });
    assert.equal(noConsent.status, 400);
    const guest = await call("/api/feedback", { method: "POST", body: { quote: "Väga hea töötuba", name: "Kati Kask", role: "õpetaja", org: "Neeme Kool", ok: true } });
    assert.equal(guest.status, 201);
    assert.equal(guest.json.testimonial.name, "Kati Kask");
    const honey = await call("/api/feedback", { method: "POST", body: { quote: "Rämps", name: "Bot", ok: true, website: "http://spam.test" } });
    assert.equal(honey.status, 200);
    assert.equal(honey.json.testimonial, undefined);
    const listed = await call("/api/content");
    assert.equal(listed.json.testimonials.length, 1);
    assert.equal(listed.json.testimonials[0].quote, "Väga hea töötuba");
    const foreign = await call("/api/feedback", { method: "POST", origin: "https://evil.example", body: { quote: "Tere", name: "Mari", ok: true } });
    assert.equal(foreign.status, 403);
    const inquiryDenied = await call("/api/inquiries");
    assert.equal(inquiryDenied.status, 401);
    const inquiryBad = await call("/api/inquiries", { method: "POST", body: { nimi: "Mari", tel: "55555", email: "mari@kool.ee", teenus: "Töötuba" } });
    assert.equal(inquiryBad.status, 400);
    const inquiry = await call("/api/inquiries", {
      method: "POST",
      body: { nimi: "Mari Mets", tel: "+372 5555 0000", email: "Mari@Kool.ee", teenus: "Töötuba", topics: ["Metall", "Puit"], osalejad: "20", aeg: "märts", asukoht: "Tartu", sonum: "Tuleme kooli", ok: true }
    });
    assert.equal(inquiry.status, 201);
    assert.match(inquiry.json.id, /^[a-f0-9]{16}$/);
    const inquiryHoney = await call("/api/inquiries", { method: "POST", body: { nimi: "Bot", tel: "55555", email: "bot@spam.test", teenus: "Töötuba", ok: true, website: "http://spam.test" } });
    assert.equal(inquiryHoney.status, 200);
    assert.equal(inquiryHoney.json.id, undefined);
    const inquiryForeign = await call("/api/inquiries", { method: "POST", origin: "https://evil.example", body: { nimi: "Mari", tel: "55555", email: "mari@kool.ee", teenus: "Töötuba", ok: true } });
    assert.equal(inquiryForeign.status, 403);
    const leaked = await call("/api/content");
    assert.equal(leaked.json.inquiries, undefined);

    const unconfigured = await call("/api/auth/google", { method: "POST", body: { credential: "aaa.bbb.ccc" } });
    assert.equal(unconfigured.status, 503);
    fs.writeFileSync(path.join(dataDir, "admin.config.json"), JSON.stringify({
      googleClientId: "test-client.apps.googleusercontent.com",
      allowedEmails: ["info@merkuur.eu"],
      allowFirstGoogleLogin: true
    }));
    const forged = await call("/api/auth/google", { method: "POST", body: { credential: "aaa.bbb.ccc" } });
    assert.equal(forged.status, 401);

    const cross = await call("/api/auth/dev", { method: "POST", origin: "https://evil.example", body: { email: "info@merkuur.eu" } });
    assert.equal(cross.status, 403);

    const first = await call("/api/auth/dev", { method: "POST", body: { email: "owner@gmail.com" } });
    assert.equal(first.status, 200);
    assert.equal(first.json.email, "owner@gmail.com");
    const inbox = await call("/api/inquiries");
    assert.equal(inbox.status, 200);
    assert.equal(inbox.json.total, 1);
    assert.equal(inbox.json.inquiries[0].name, "Mari Mets");
    assert.equal(inbox.json.inquiries[0].email, "mari@kool.ee");
    assert.equal(inbox.json.inquiries[0].topics, "Metall, Puit");
    assert.equal(inbox.json.inquiries[0].place, "Tartu");
    const removedInquiry = await call("/api/inquiries/" + inbox.json.inquiries[0].id, { method: "DELETE" });
    assert.equal(removedInquiry.status, 200);
    const emptyInbox = await call("/api/inquiries");
    assert.equal(emptyInbox.json.total, 0);
    const seeded = await call("/api/content");
    const secondService = seeded.json.services[1];
    const moved = await call("/api/content/services/" + secondService.id + "/move", { method: "POST", body: { direction: "up" } });
    assert.equal(moved.status, 200);
    const reordered = await call("/api/content");
    assert.equal(reordered.json.services[0].title, "Tehnoloogiatunnid");
    assert.equal(reordered.json.services[1].title, "Töötoad");
    const stuck = await call("/api/content/services/" + reordered.json.services[0].id + "/move", { method: "POST", body: { direction: "up" } });
    assert.equal(stuck.status, 200);
    const stillFirst = await call("/api/content");
    assert.equal(stillFirst.json.services[0].title, "Tehnoloogiatunnid");
    const badDir = await call("/api/content/services/" + secondService.id + "/move", { method: "POST", body: { direction: "kõrvale" } });
    assert.equal(badDir.status, 400);
    const back = await call("/api/content/services/" + stillFirst.json.services[0].id + "/move", { method: "POST", body: { direction: "down" } });
    assert.equal(back.status, 200);
    const restored = await call("/api/content");
    assert.equal(restored.json.services[0].title, "Töötoad");
    assert.equal(restored.json.services[1].title, "Tehnoloogiatunnid");

    const outsider = client();
    const blocked = await outsider("/api/auth/dev", { method: "POST", body: { email: "other@gmail.com" } });
    assert.equal(blocked.status, 403);

    const badLink = await call("/api/content/news", { method: "POST", body: { title: "X", url: "javascript:alert(1)" } });
    assert.equal(badLink.status, 400);

    const quote = await call("/api/content/testimonials", {
      method: "POST",
      body: { quote: "<script>alert(1)</script> Väga hea töötuba", name: "Mari Tamm", role: "õpetaja", org: "Näidiskool" }
    });
    assert.equal(quote.status, 201);
    assert.equal(quote.json.quote.includes("<script>"), true);

    const uploaded = await call("/api/upload", { method: "POST", body: { dataUrl: PNG } });
    assert.equal(uploaded.status, 200);
    assert.match(uploaded.json.url, /^\/uploads\/[a-f0-9]+\.png$/);
    const file = await call(uploaded.json.url);
    assert.equal(file.status, 200);
    fs.unlinkSync(path.join(dataDir, "uploads", path.basename(uploaded.json.url)));
    const fromDb = await fetch(BASE + uploaded.json.url);
    const bytes = Buffer.from(await fromDb.arrayBuffer());
    assert.equal(fromDb.status, 200);
    assert.equal(bytes[0], 0x89);
    assert.equal(bytes[1], 0x50);

    const news = await call("/api/content/news", {
      method: "POST",
      body: { title: "Uus töötuba", excerpt: "Tule kohale", url: "https://www.merkuur.eu/blog", image: uploaded.json.url }
    });
    assert.equal(news.status, 201);

    const photo = await call("/api/content/gallery", { method: "POST", body: { caption: "Töökojas", image: uploaded.json.url } });
    assert.equal(photo.status, 201);

    const address = await call("/api/address", { method: "PUT", body: { address: "Näidistänav 1, Rakvere" } });
    assert.equal(address.status, 200);
    const badPay = await call("/api/support", { method: "PUT", body: { supportUrl: "javascript:alert(1)" } });
    assert.equal(badPay.status, 400);
    const httpPay = await call("/api/support", { method: "PUT", body: { supportUrl: "http://pay.example/merkuur" } });
    assert.equal(httpPay.status, 400);
    const pay = await call("/api/support", { method: "PUT", body: { supportUrl: "https://pay.example/merkuur" } });
    assert.equal(pay.status, 200);
    assert.equal(pay.json.supportUrl, "https://pay.example/merkuur");
    const emptyStats = await call("/api/stats", {
      method: "PUT",
      body: { since: "2016", workshops: " ", youth: "1", mobiles: "1", solutions: "1", asOf: "nüüd" }
    });
    assert.equal(emptyStats.status, 400);
    const savedStats = await call("/api/stats", {
      method: "PUT",
      body: { since: "2016", workshops: "3600+", youth: "31 000", mobiles: "5", solutions: "110+", asOf: "oktoober 2026" }
    });
    assert.equal(savedStats.status, 200);
    assert.equal(savedStats.json.stats.workshops, "3600+");

    const published = await call("/api/content");
    assert.equal(published.json.testimonials.length, 2);
    assert.equal(published.json.news[0].title, "Uus töötuba");
    assert.equal(published.json.gallery[0].caption, "Töökojas");
    assert.equal(published.json.address, "Näidistänav 1, Rakvere");
    assert.equal(published.json.supportUrl, "https://pay.example/merkuur");
    assert.equal(published.json.stats.workshops, "3600+");
    assert.equal(published.json.stats.youth, "31 000");
    assert.equal(published.json.stats.mobiles, "5");
    assert.equal(published.json.stats.solutions, "110+");
    assert.equal(published.json.stats.asOf, "oktoober 2026");
    assert.ok(fs.existsSync(path.join(dataDir, "content.sqlite")));
    const dbFile = await call("/data/content.sqlite");
    assert.equal(dbFile.status, 404);

    const service = await call("/api/content/services", {
      method: "POST",
      body: { title: "Koolitund ratastel", summary: "Tuleme kohale", href: "/tootoad", image: uploaded.json.url }
    });
    assert.equal(service.status, 201);
    const badService = await call("/api/content/services", { method: "POST", body: { title: "X", href: "javascript:alert(1)" } });
    assert.equal(badService.status, 400);

    const story = await call("/api/content/news", {
      method: "POST",
      body: { title: "Andmebaasi postitus", excerpt: "Lühike", body: "Esimene lõik\n<script>alert(1)</script>" }
    });
    assert.equal(story.status, 201);
    assert.equal(story.json.slug, "andmebaasi-postitus");
    const storyPage = await call("/post/andmebaasi-postitus");
    assert.equal(storyPage.status, 200);
    assert.match(storyPage.text, /Andmebaasi postitus/);
    assert.match(storyPage.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(storyPage.text, /<script>alert\(1\)<\/script>/);

    const emptyStep = await call("/api/content/roadmap", { method: "POST", body: { title: " ", detail: "" } });
    assert.equal(emptyStep.status, 400);
    const step = await call("/api/content/roadmap", {
      method: "POST",
      body: { title: "Järgmine samm", detail: "Uus etapp teekonna lõppu.", tag: "Koostöö" }
    });
    assert.equal(step.status, 201);
    const edited = await call("/api/content/roadmap/" + step.json.id, {
      method: "PUT",
      body: { title: "Järgmine samm, muudetud", detail: "Kirjeldus on uus.", tag: "Partnerlus" }
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.json.id, step.json.id);
    assert.equal(edited.json.createdAt, step.json.createdAt);
    const missingStep = await call("/api/content/roadmap/0123456789abcdef", {
      method: "PUT",
      body: { title: "Puudub", detail: "Ei ole." }
    });
    assert.equal(missingStep.status, 404);
    const newsEdit = await call("/api/content/news/" + news.json.id, {
      method: "PUT",
      body: { title: "Muudetud töötuba", excerpt: "Uus tekst", body: "Esimene lõik", url: "/tootoad" }
    });
    assert.equal(newsEdit.status, 200);
    assert.equal(newsEdit.json.id, news.json.id);
    assert.equal(newsEdit.json.title, "Muudetud töötuba");
    assert.equal(newsEdit.json.slug, news.json.slug);
    assert.equal(newsEdit.json.url, "/tootoad");
    assert.equal(newsEdit.json.image, uploaded.json.url);
    const photoEdit = await call("/api/content/gallery/" + photo.json.id, {
      method: "PUT",
      body: { caption: "Töökojas täna" }
    });
    assert.equal(photoEdit.status, 200);
    assert.equal(photoEdit.json.caption, "Töökojas täna");
    assert.equal(photoEdit.json.image, uploaded.json.url);
    const missingNews = await call("/api/content/news/0123456789abcdef", { method: "PUT", body: { title: "Puudub" } });
    assert.equal(missingNews.status, 404);

    const stored = await call("/api/content");
    assert.equal(stored.json.services.length, 7);
    assert.equal(stored.json.roadmap.length, 6);
    assert.equal(stored.json.roadmap[0].title, "Tutvumine");
    assert.equal(stored.json.roadmap[5].title, "Järgmine samm, muudetud");
    assert.equal(stored.json.roadmap[5].detail, "Kirjeldus on uus.");
    assert.equal(stored.json.roadmap[5].tag, "Partnerlus");
    const dropped = await call("/api/content/roadmap/" + step.json.id, { method: "DELETE" });
    assert.equal(dropped.status, 200);
    const afterStep = await call("/api/content");
    assert.equal(afterStep.json.roadmap.length, 5);
    const emptyMile = await call("/api/content/milestones", { method: "POST", body: { title: " ", detail: "" } });
    assert.equal(emptyMile.status, 400);
    const badMile = await call("/api/content/milestones", { method: "POST", body: { title: "X", detail: "Y", href: "javascript:alert(1)" } });
    assert.equal(badMile.status, 400);
    const mile = await call("/api/content/milestones", {
      method: "POST",
      body: { period: "2026", title: "Uus töötuba", detail: "Tuli kooli õuele.", href: "/tootoad", image: uploaded.json.url }
    });
    assert.equal(mile.status, 201);
    assert.equal(mile.json.period, "2026");
    const mileEdit = await call("/api/content/milestones/" + mile.json.id, {
      method: "PUT",
      body: { period: "2025–2026", title: "Uus töötuba, muudetud", detail: "Kirjeldus on pikem.", href: "https://merkuur.eu/tootoad" }
    });
    assert.equal(mileEdit.status, 200);
    assert.equal(mileEdit.json.title, "Uus töötuba, muudetud");
    assert.equal(mileEdit.json.image, uploaded.json.url);
    assert.equal(mileEdit.json.createdAt, mile.json.createdAt);
    const mileList = await call("/api/content");
    assert.equal(mileList.json.milestones.length, 1);
    assert.equal(mileList.json.milestones[0].href, "https://merkuur.eu/tootoad");
    assert.ok(stored.json.news.some((item) => item.id === news.json.id && item.title === "Muudetud töötuba" && item.image === uploaded.json.url));
    assert.ok(stored.json.gallery.some((item) => item.id === photo.json.id && item.caption === "Töökojas täna"));
    assert.ok(stored.json.services.some((item) => item.title === "Koolitund ratastel" && item.href === "/tootoad"));
    assert.equal(stored.json.services[0].title, "Töötoad");
    const savedCopy = await call("/api/copy", { method: "PUT", body: { copy: { "hero:span:1": "Tule kohale!", "<bad>": "ei" } } });
    assert.equal(savedCopy.status, 200);
    assert.equal(savedCopy.json.copy["hero:span:1"], "Tule kohale!");
    assert.equal(savedCopy.json.copy["<bad>"], undefined);
    const clearedCopy = await call("/api/copy", { method: "PUT", body: { copy: { "hero:span:1": "" } } });
    assert.equal(clearedCopy.status, 200);
    assert.equal(clearedCopy.json.copy["hero:span:1"], undefined);
    const pageCopy = await call("/api/copy", { method: "PUT", body: { copy: { "meeskond:h1:1": "Meie inimesed" } } });
    assert.equal(pageCopy.status, 200);
    assert.equal(pageCopy.json.copy["meeskond:h1:1"], "Meie inimesed");
    const layout = await call("/api/copy", { method: "PUT", body: { copy: { "home:order": "pood,teenused", "pood:a:1:href": "https://mw.yrgel.com", "pood:a:2:href": "javascript:alert(1)" } } });
    assert.equal(layout.status, 200);
    assert.equal(layout.json.copy["home:order"], "pood,teenused");
    assert.equal(layout.json.copy["pood:a:1:href"], "https://mw.yrgel.com/");
    assert.equal(layout.json.copy["pood:a:2:href"], undefined);
    const badPerson = await call("/api/content/people", { method: "POST", body: { name: " ", phone: "abc" } });
    assert.equal(badPerson.status, 400);
    const person = await call("/api/content/people", {
      method: "POST",
      body: { name: "Uus juhendaja", role: "Töötuba", phone: "+372 5555 0000", email: "uus@merkuur.eu" }
    });
    assert.equal(person.status, 201);
    const personEdit = await call("/api/content/people/" + person.json.id, {
      method: "PUT",
      body: { name: "Uus juhendaja", role: "Metallitöökoda", phone: "+372 5555 0000", email: "uus@merkuur.eu" }
    });
    assert.equal(personEdit.status, 200);
    assert.equal(personEdit.json.role, "Metallitöökoda");
    assert.equal(personEdit.json.createdAt, person.json.createdAt);
    const peopleNow = await call("/api/content");
    assert.equal(peopleNow.json.people.length, 9);
    assert.equal(peopleNow.json.people[8].name, "Uus juhendaja");
    const personGone = await call("/api/content/people/" + person.json.id, { method: "DELETE" });
    assert.equal(personGone.status, 200);

    const removed = await call("/api/content/testimonials/" + quote.json.id, { method: "DELETE" });
    assert.equal(removed.status, 200);
    const after = await call("/api/content");
    assert.equal(after.json.testimonials.length, 1);
    assert.equal(after.json.testimonials[0].name, "Kati Kask");

    const bye = await call("/api/auth/logout", { method: "POST", body: {} });
    assert.equal(bye.status, 200);
    const again = await call("/api/content/news", { method: "POST", body: { title: "Ei tohi" } });
    assert.equal(again.status, 401);
  } finally {
    child.kill("SIGTERM");
  }
});

test("gmail code login uses the metalhub login service", async () => {
  const hits = [];
  const login = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const body = JSON.parse(raw);
      hits.push(body);
      res.setHeader("Content-Type", "application/json");
      if (body.action === "request_login_code") {
        res.end(JSON.stringify({ ok: true, email: body.email, message: "Login code sent. Check your email." }));
        return;
      }
      if (body.action === "verify_login_code" && body.code === "123456") {
        res.end(JSON.stringify({ ok: true, sessionToken: "session-token", loginId: body.email, expiresAt: new Date(Date.now() + 3600000).toISOString() }));
        return;
      }
      res.end(JSON.stringify({ ok: false, error: "Vale kood." }));
    });
  });
  await new Promise((resolve) => login.listen(0, "127.0.0.1", resolve));
  const loginApi = "http://127.0.0.1:" + login.address().port + "/api/exec";
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "merkuur-login-"));
  fs.writeFileSync(path.join(dataDir, "admin.config.json"), JSON.stringify({
    googleClientId: "",
    allowedEmails: ["info@merkuur.eu", "lauri.soosaar@venten.ee"],
    allowFirstGoogleLogin: true
  }));
  const port = 8792;
  const base = "http://127.0.0.1:" + port;
  const child = await startServer(dataDir, { port: port, loginApi: loginApi });
  const call = client(base);
  try {
    const stranger = await call("/api/auth/code", { method: "POST", body: { email: "other@gmail.com" } });
    assert.equal(stranger.status, 403);
    assert.equal(hits.length, 0);
    const removed = await call("/api/auth/code", { method: "POST", body: { email: "lauri.soosaar@venten.ee" } });
    assert.equal(removed.status, 403);
    assert.equal(hits.length, 0);
    const stored = JSON.parse(fs.readFileSync(path.join(dataDir, "admin.config.json"), "utf8"));
    assert.equal(stored.allowedEmails.includes("lauri.soosaar@venten.ee"), false);

    const sent = await call("/api/auth/code", { method: "POST", body: { email: "LauriSoosaar@gmail.com" } });
    assert.equal(sent.status, 200);
    assert.match(sent.json.message, /Login code sent/);
    assert.equal(hits[0].action, "request_login_code");
    assert.equal(hits[0].email, "laurisoosaar@gmail.com");

    const bad = await call("/api/auth/verify", { method: "POST", body: { email: "laurisoosaar@gmail.com", code: "000000" } });
    assert.equal(bad.status, 401);

    const ok = await call("/api/auth/verify", { method: "POST", body: { email: "laurisoosaar@gmail.com", code: "123456" } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.email, "laurisoosaar@gmail.com");
    const me = await call("/api/auth/me");
    assert.equal(me.status, 200);
    assert.equal(me.json.email, "laurisoosaar@gmail.com");
    assert.equal(me.json.allowedEmails.includes("lauri.soosaar@venten.ee"), false);
    assert.equal(me.json.allowedEmails.includes("laurisoosaar@gmail.com"), true);
    assert.match(me.json.database, /sqlite/);
  } finally {
    child.kill("SIGTERM");
    login.close();
  }
});

test("temporary admin password opens a session when configured", async () => {
  const shortDir = fs.mkdtempSync(path.join(os.tmpdir(), "merkuur-pass-short-"));
  const short = await startServer(shortDir, { port: 8793, password: "luhike" });
  const shortCall = client("http://127.0.0.1:8793");
  try {
    const off = await shortCall("/api/auth/config");
    assert.equal(off.json.passwordLogin, false);
    const hidden = await shortCall("/api/auth/password", { method: "POST", body: { password: "luhike" } });
    assert.equal(hidden.status, 404);
  } finally {
    short.kill("SIGTERM");
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "merkuur-pass-"));
  const child = await startServer(dataDir, { port: 8794, password: "merkuur-ajutine" });
  const call = client("http://127.0.0.1:8794");
  try {
    const config = await call("/api/auth/config");
    assert.equal(config.json.passwordLogin, true);
    assert.equal(JSON.stringify(config.json).includes("merkuur-ajutine"), false);

    const foreign = await call("/api/auth/password", { method: "POST", origin: "https://evil.example", body: { password: "merkuur-ajutine" } });
    assert.equal(foreign.status, 403);

    const wrong = await call("/api/auth/password", { method: "POST", body: { password: "vale-parool" } });
    assert.equal(wrong.status, 401);
    const stillOut = await call("/api/auth/me");
    assert.equal(stillOut.status, 401);

    const ok = await call("/api/auth/password", { method: "POST", body: { password: "merkuur-ajutine" } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.email, "info@merkuur.eu");
    const me = await call("/api/auth/me");
    assert.equal(me.status, 200);
    assert.equal(me.json.email, "info@merkuur.eu");
  } finally {
    child.kill("SIGTERM");
  }
});

function stopServer(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill("SIGTERM");
  });
}

function storedAdmins(dataDir) {
  const sqlite = new DatabaseSync(path.join(dataDir, "content.sqlite"));
  try {
    const row = sqlite.prepare("SELECT value FROM settings WHERE key = ?").get("admin_config");
    return row ? JSON.parse(row.value) : null;
  } finally {
    sqlite.close();
  }
}

test("added admins stay in the database after the config file is replaced", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "merkuur-admins-"));
  const port = 8871;
  const base = "http://127.0.0.1:" + port;
  const child = await startServer(dataDir, { port: port });
  const call = client(base);
  try {
    const login = await call("/api/auth/dev", { method: "POST", body: { email: "info@merkuur.eu" } });
    assert.equal(login.status, 200);
    const added = await call("/api/admins", { method: "POST", body: { email: "Uus.Haldur@gmail.com" } });
    assert.equal(added.status, 200);
    assert.equal(added.json.allowedEmails.includes("uus.haldur@gmail.com"), true);
  } finally {
    await stopServer(child);
  }

  const row = storedAdmins(dataDir);
  assert.equal(row.allowedEmails.includes("uus.haldur@gmail.com"), true);
  fs.writeFileSync(path.join(dataDir, "admin.config.json"), JSON.stringify({
    googleClientId: "",
    allowedEmails: ["info@merkuur.eu"],
    allowFirstGoogleLogin: false
  }));

  const restarted = await startServer(dataDir, { port: 8872 });
  const again = client("http://127.0.0.1:8872");
  try {
    const file = JSON.parse(fs.readFileSync(path.join(dataDir, "admin.config.json"), "utf8"));
    assert.equal(file.allowedEmails.includes("uus.haldur@gmail.com"), false);
    const config = await again("/api/auth/config");
    assert.equal(config.json.allowFirstGoogleLogin, false);
    const login = await again("/api/auth/dev", { method: "POST", body: { email: "uus.haldur@gmail.com" } });
    assert.equal(login.status, 200);
    const me = await again("/api/auth/me");
    assert.equal(me.json.allowedEmails.includes("uus.haldur@gmail.com"), true);
  } finally {
    await stopServer(restarted);
  }

  fs.rmSync(path.join(dataDir, "admin.config.json"));
  const wiped = await startServer(dataDir, { port: 8873 });
  const afterWipe = client("http://127.0.0.1:8873");
  try {
    const config = await afterWipe("/api/auth/config");
    assert.equal(config.json.allowFirstGoogleLogin, false);
    const login = await afterWipe("/api/auth/dev", { method: "POST", body: { email: "uus.haldur@gmail.com" } });
    assert.equal(login.status, 200);
    const me = await afterWipe("/api/auth/me");
    assert.equal(me.json.allowedEmails.includes("uus.haldur@gmail.com"), true);
    assert.equal(me.json.allowedEmails.includes("info@merkuur.eu"), true);
  } finally {
    await stopServer(wiped);
  }
});
