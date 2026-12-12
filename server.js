"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const db = require("./db");

const ROOT = __dirname;
db.loadEnv(path.join(ROOT, ".env"));
db.loadEnv(path.join(process.cwd(), ".env"));
const PORT = Number(process.env.PORT || 8787);
const DATA = process.env.DATA_DIR || path.join(ROOT, "data");
db.loadEnv(path.join(DATA, ".env"));
const UPLOADS = path.join(DATA, "uploads");
const CONTENT_FILE = path.join(DATA, "content.json");
const CONFIG_FILE = path.join(DATA, "admin.config.json");
const SESSION_FILE = path.join(DATA, "sessions.json");
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
let database;
const MAX_JSON = 6 * 1024 * 1024;
const MAX_IMAGE = 4 * 1024 * 1024;
const MAX_ITEMS = 60;

const EMPTY_CONTENT = { address: "", testimonials: [], news: [], gallery: [] };
const DEFAULT_CONFIG = {
  googleClientId: "",
  allowedEmails: ["info@merkuur.eu"],
  allowFirstGoogleLogin: true
};

async function ensureData() {
  fs.mkdirSync(UPLOADS, { recursive: true });
  const hadConfig = fs.existsSync(CONFIG_FILE);
  if (!hadConfig) writeJson(CONFIG_FILE, DEFAULT_CONFIG);
  if (!fs.existsSync(CONTENT_FILE)) writeJson(CONTENT_FILE, EMPTY_CONTENT);
  if (!fs.existsSync(SESSION_FILE)) writeJson(SESSION_FILE, {});
  database = await db.openDatabase(DATA);
  await database.importJsonOnce(CONTENT_FILE);
  await database.seedCatalogOnce();
  await adoptAdmins(hadConfig);
  await database.importPosts(staticPosts());
  dropRemovedAdmins();
}

function staticPosts() {
  const dir = path.join(ROOT, "pages", "post");
  let names = [];
  try { names = fs.readdirSync(dir); } catch (err) { return []; }
  return names.filter((name) => name.endsWith(".html") && !name.startsWith("_")).map((name) => {
    const slug = name.slice(0, -".html".length);
    const parsed = db.parseStaticPost(fs.readFileSync(path.join(dir, name), "utf8"), slug);
    if (!parsed) return null;
    parsed.id = crypto.createHash("sha256").update("merkuur-post:" + slug).digest("hex").slice(0, 16);
    return parsed;
  }).filter(Boolean);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return fallback;
  }
}

function writeJson(file, data) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

function cleanEmails(list) {
  return (Array.isArray(list) ? list : []).map((s) => String(s).trim().toLowerCase()).filter((email) => email && REMOVED_ADMINS.indexOf(email) === -1);
}

async function adoptAdmins(hadConfig) {
  const existing = await database.adminConfig();
  if (!existing) {
    const file = hadConfig ? readJson(CONFIG_FILE, DEFAULT_CONFIG) : DEFAULT_CONFIG;
    await saveConfig(Object.assign({}, DEFAULT_CONFIG, file));
  }
  await dropRemovedAdmins();
}

async function dropRemovedAdmins() {
  const stored = await database.adminConfig();
  const raw = stored && Array.isArray(stored.allowedEmails) ? stored.allowedEmails : [];
  const kept = cleanEmails(raw);
  const unchanged = kept.length === raw.length && raw.every((email, index) => email === kept[index]);
  if (unchanged) return;
  const cfg = await loadConfig();
  cfg.allowedEmails = kept.length ? kept : ["info@merkuur.eu"];
  await saveConfig(cfg);
}

async function loadConfig() {
  const file = readJson(CONFIG_FILE, {});
  const stored = await database.adminConfig();
  const cfg = Object.assign({}, DEFAULT_CONFIG, file, stored || {});
  if (stored && Array.isArray(stored.allowedEmails)) cfg.allowedEmails = stored.allowedEmails;
  if (file.googleClientId) cfg.googleClientId = file.googleClientId;
  if (process.env.GOOGLE_CLIENT_ID) cfg.googleClientId = process.env.GOOGLE_CLIENT_ID;
  if (process.env.GOOGLE_ALLOWED_EMAILS) {
    cfg.allowedEmails = process.env.GOOGLE_ALLOWED_EMAILS.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  }
  cfg.allowedEmails = cleanEmails(cfg.allowedEmails);
  if (!cfg.allowedEmails.length) cfg.allowedEmails = ["info@merkuur.eu"];
  cfg.allowFirstGoogleLogin = cfg.allowFirstGoogleLogin !== false;
  return cfg;
}

async function saveConfig(cfg) {
  const stored = {
    googleClientId: cfg.googleClientId || "",
    allowedEmails: cleanEmails(cfg.allowedEmails),
    allowFirstGoogleLogin: cfg.allowFirstGoogleLogin !== false
  };
  if (!stored.allowedEmails.length) stored.allowedEmails = ["info@merkuur.eu"];
  await database.saveAdminConfig(stored);
  try { writeJson(CONFIG_FILE, stored); } catch (err) { /* the database copy is the one HSL keeps */ }
}

function loadContent() {
  return database.readContent();
}

function loadSessions() {
  const raw = readJson(SESSION_FILE, {});
  const now = Date.now();
  const live = {};
  Object.keys(raw).forEach((id) => {
    if (raw[id] && raw[id].exp > now) live[id] = raw[id];
  });
  return live;
}

function saveSessions(sessions) {
  writeJson(SESSION_FILE, sessions);
}

function clip(value, max) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
}

function safeUrl(value) {
  const v = String(value || "").trim();
  if (!v) return "";
  if (v.startsWith("/uploads/")) {
    return /^\/uploads\/[a-zA-Z0-9._-]+$/.test(v) ? v : null;
  }
  try {
    const url = new URL(v);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.href;
  } catch (err) {
    return null;
  }
}

function linkValue(value) {
  const v = clip(value, 500);
  if (!v) return "";
  if (/^#[A-Za-z0-9-]+$/.test(v)) return v;
  if (/^mailto:[^\s]+$/i.test(v)) return v;
  if (/^tel:\+?[0-9]{5,20}$/.test(v)) return v;
  return pageOrUrl(v) || null;
}

function pageOrUrl(value) {
  const v = String(value || "").trim();
  if (!v) return "";
  if (v.startsWith("/") && !v.startsWith("//") && !v.includes("..") && !v.includes("\\")) return v;
  return safeUrl(v);
}

function serviceHref(value) {
  const v = String(value || "").trim();
  if (!v) return "";
  if (/^#[A-Za-z0-9-]+$/.test(v)) return v;
  if (v.startsWith("/") && !v.startsWith("//") && !v.includes("..") && /^\/[\p{L}\p{N}._/-]*$/u.test(v)) return v;
  return safeUrl(v);
}

async function slugify(title, id) {
  const base = clip(title, 80).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  let slug = base || id;
  if (await database.slugTaken(slug)) slug = (base || "postitus") + "-" + id;
  return slug;
}

function newId() {
  return crypto.randomBytes(8).toString("hex");
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || "").split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function sessionUser(req) {
  const id = parseCookies(req).merkuur_admin;
  if (!id) return null;
  const sessions = loadSessions();
  const row = sessions[id];
  if (!row || row.exp < Date.now()) return null;
  return { id: id, email: row.email };
}

function requestHttps(req) {
  const proto = req.headers["x-forwarded-proto"];
  if (proto) return String(proto).split(",")[0].trim() === "https";
  return false;
}

function cookieSecure(req) {
  if (process.env.COOKIE_SECURE === "0") return false;
  return requestHttps(req);
}

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: https:",
  "connect-src 'self'",
  "frame-src 'self' https://www.youtube-nocookie.com",
  "frame-ancestors 'self'"
].join("; ");

function applySecurityHeaders(req, res) {
  res.setHeader("Content-Security-Policy", PAGE_CSP);
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  if (requestHttps(req)) res.setHeader("Strict-Transport-Security", "max-age=15552000");
}

function setSessionCookie(req, res, value, maxAge) {
  const secure = cookieSecure(req) ? "; Secure" : "";
  res.setHeader("Set-Cookie", "merkuur_admin=" + value + "; HttpOnly; SameSite=Lax; Path=/; Max-Age=" + maxAge + secure);
}

function isLocal(req) {
  const host = String(req.headers.host || "").split(":")[0];
  return host === "localhost" || host === "127.0.0.1";
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch (err) {
    return false;
  }
}

function send(res, status, body, type) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": type || "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "X-Frame-Options": "DENY"
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_JSON) {
        reject(Object.assign(new Error("Liiga suur päring."), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(Object.assign(new Error("Vigane JSON."), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

const STAFF_EMAILS = ["laurisoosaar@gmail.com", "lauri.soosaar@gmail.com"];
const REMOVED_ADMINS = ["lauri.soosaar@venten.ee"];
const LOGIN_API = process.env.LOGIN_API_URL || "https://metalhub.ee/api/exec";
const authHits = new Map();
function rateLimit(req) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "");
  const now = Date.now();
  const recent = (authHits.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (recent.length >= 30) return false;
  recent.push(now);
  authHits.set(ip, recent);
  return true;
}

async function verifyGoogle(idToken, clientId) {
  let res;
  try {
    res = await fetch("https://oauth2.googleapis.com/tokeninfo", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "id_token=" + encodeURIComponent(idToken)
    });
  } catch (err) {
    throw Object.assign(new Error("Google'i sisselogimine ebaõnnestus."), { status: 401 });
  }
  if (!res.ok) throw Object.assign(new Error("Google'i sisselogimine ebaõnnestus."), { status: 401 });
  const info = await res.json();
  const iss = info.iss;
  if (iss !== "accounts.google.com" && iss !== "https://accounts.google.com") {
    throw Object.assign(new Error("Google'i sisselogimine ebaõnnestus."), { status: 401 });
  }
  if (info.aud !== clientId) throw Object.assign(new Error("Google'i sisselogimine ebaõnnestus."), { status: 401 });
  if (String(info.email_verified) !== "true") throw Object.assign(new Error("Google'i e-post ei ole kinnitatud."), { status: 401 });
  if (Number(info.exp) * 1000 < Date.now()) throw Object.assign(new Error("Google'i sisselogimine ebaõnnestus."), { status: 401 });
  return String(info.email || "").toLowerCase();
}

function withStaff(cfg) {
  const emails = cfg.allowedEmails.slice();
  STAFF_EMAILS.forEach((email) => {
    if (emails.indexOf(email) === -1) emails.push(email);
  });
  return Object.assign({}, cfg, { allowedEmails: emails });
}

async function postLogin(action, fields) {
  let res;
  try {
    res = await fetch(LOGIN_API, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(Object.assign({ action: action }, fields)),
      redirect: "follow",
      signal: AbortSignal.timeout(15000)
    });
  } catch (err) {
    throw Object.assign(new Error("Sisselogimisteenus ei vasta."), { status: 502 });
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch (err) {
    throw Object.assign(new Error("Sisselogimisteenus ei vastanud."), { status: 502 });
  }
  if (!data || data.ok !== true) {
    const message = String(data && data.error || "Sisselogimine ebaõnnestus.").slice(0, 200);
    throw Object.assign(new Error(message), { status: 401 });
  }
  return data;
}

function adminPassword() {
  const value = String(process.env.ADMIN_PASSWORD || "");
  if (value.length < 8) return "";
  return value;
}

function passwordMatches(given) {
  const expected = adminPassword();
  if (!expected) return false;
  const actual = crypto.createHash("sha256").update(String(given || ""), "utf8").digest();
  const wanted = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(actual, wanted);
}

async function passwordSessionEmail() {
  const emails = withStaff(await loadConfig()).allowedEmails;
  if (emails.indexOf("info@merkuur.eu") !== -1) return "info@merkuur.eu";
  return emails[0];
}

async function acceptEmail(email, opts) {
  opts = opts || {};
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw Object.assign(new Error("E-post ei sobi."), { status: 400 });
  }
  const cfg = withStaff(await loadConfig());
  if (cfg.allowedEmails.indexOf(email) !== -1) return cfg;
  if (opts.enroll !== false && cfg.allowFirstGoogleLogin) {
    cfg.allowedEmails.push(email);
    cfg.allowFirstGoogleLogin = false;
    await saveConfig(cfg);
    return cfg;
  }
  throw Object.assign(new Error("See Google'i konto ei ole haldurite nimekirjas."), { status: 403 });
}

function createSession(email) {
  const sessions = loadSessions();
  const id = crypto.randomBytes(24).toString("hex");
  sessions[id] = { email: email, exp: Date.now() + SESSION_MS };
  saveSessions(sessions);
  return id;
}

function requireUser(req, res) {
  const user = sessionUser(req);
  if (!user) {
    send(res, 401, { error: "Logi sisse." });
    return null;
  }
  return user;
}

async function imageFromDataUrl(dataUrl) {
  const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,([a-z0-9+/=\s]+)$/i.exec(String(dataUrl || ""));
  if (!match) throw Object.assign(new Error("Luba ainult JPG, PNG, WEBP või GIF."), { status: 400 });
  const buf = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (!buf.length || buf.length > MAX_IMAGE) throw Object.assign(new Error("Pilt on liiga suur (max 4 MB)."), { status: 400 });
  const mime = match[1].toLowerCase();
  const sig = buf.subarray(0, 12).toString("hex");
  const ok =
    (mime === "image/jpeg" && sig.startsWith("ffd8ff")) ||
    (mime === "image/png" && sig.startsWith("89504e47")) ||
    (mime === "image/gif" && (sig.startsWith("47494638"))) ||
    (mime === "image/webp" && buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP");
  if (!ok) throw Object.assign(new Error("Pildifail ei vasta tüübile."), { status: 400 });
  const ext = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif" }[mime];
  const name = crypto.randomBytes(16).toString("hex") + ext;
  fs.writeFileSync(path.join(UPLOADS, name), buf);
  await database.saveMedia(name, mime, buf);
  return "/uploads/" + name;
}

function milestoneFields(body, existing) {
  const title = clip(body.title, 180);
  const detail = clip(body.detail, 2000);
  if (!title || !detail) throw Object.assign(new Error("Lisa pealkiri ja kirjeldus."), { status: 400 });
  const href = pageOrUrl(body.href);
  if (clip(body.href, 500) && href == null) throw Object.assign(new Error("Lingi aadress ei sobi."), { status: 400 });
  let image = existing && existing.image ? existing.image : "";
  if (body.image) {
    const next = safeUrl(body.image);
    if (next == null) throw Object.assign(new Error("Pildi aadress ei sobi."), { status: 400 });
    image = next;
  }
  return { period: clip(body.period, 40), title: title, detail: detail, href: href || "", image: image };
}

function roadmapFields(body) {
  const title = clip(body.title, 80);
  const detail = clip(body.detail, 400);
  if (!title || !detail) throw Object.assign(new Error("Lisa etapi nimi ja kirjeldus."), { status: 400 });
  return { title: title, detail: detail, tag: clip(body.tag, 40) };
}

function personFields(body, existing) {
  const name = clip(body.name, 120);
  if (!name) throw Object.assign(new Error("Lisa nimi."), { status: 400 });
  const phone = clip(body.phone, 40);
  if (phone && !/^[0-9+().\s-]{5,40}$/.test(phone)) {
    throw Object.assign(new Error("Telefoninumber ei sobi."), { status: 400 });
  }
  const email = clip(body.email, 160);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw Object.assign(new Error("E-post ei sobi."), { status: 400 });
  }
  let image = existing && existing.image ? existing.image : "";
  if (body.image) {
    const next = safeUrl(body.image);
    if (next == null) throw Object.assign(new Error("Pildi aadress ei sobi."), { status: 400 });
    image = next;
  }
  return { name: name, role: clip(body.role, 160), phone: phone, email: email, image: image };
}

function inquiryFields(body) {
  const name = clip(body.nimi || body.name, 120);
  const phone = clip(body.tel || body.phone, 40);
  const email = clip(body.email, 160).toLowerCase();
  const service = clip(body.teenus || body.service, 80);
  if (!name || !service) throw Object.assign(new Error("Lisa nimi ja vali, mis huvitab."), { status: 400 });
  if (!phone || phone.replace(/\D/g, "").length < 5 || !/^[0-9+().\s-]{5,40}$/.test(phone)) {
    throw Object.assign(new Error("Telefoninumber ei sobi."), { status: 400 });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw Object.assign(new Error("E-post ei sobi."), { status: 400 });
  }
  let topics = "";
  if (Array.isArray(body.topics)) {
    topics = body.topics.map((item) => clip(item, 40)).filter(Boolean).slice(0, 12).join(", ");
  } else {
    topics = clip(body.topics, 400);
  }
  return {
    name: name,
    phone: phone,
    email: email,
    service: service,
    topics: topics,
    participants: clip(body.osalejad || body.participants, 20),
    when: clip(body.aeg || body.when, 80),
    place: clip(body.asukoht || body.place, 120),
    message: clip(body.sonum || body.message, 2000)
  };
}

async function addInquiry(body) {
  if (await database.countOf("inquiries") >= 500) {
    throw Object.assign(new Error("Päringuid on juba palju. Kirjuta info@merkuur.eu."), { status: 400 });
  }
  const fields = inquiryFields(body);
  const item = Object.assign({ id: newId(), createdAt: new Date().toISOString() }, fields);
  await database.insertInquiry(item);
  return { id: item.id };
}

async function moveItem(kind, id, direction) {
  const spec = {
    testimonials: { table: "feedback", key: "testimonials" },
    news: { table: "posts", key: "news" },
    gallery: { table: "photos", key: "gallery" },
    services: { table: "services", key: "services" },
    roadmap: { table: "steps", key: "roadmap" },
    people: { table: "people", key: "people" },
    milestones: { table: "milestones", key: "milestones" }
  }[kind];
  if (!spec) throw Object.assign(new Error("Tundmatu liik."), { status: 400 });
  if (direction !== "up" && direction !== "down") throw Object.assign(new Error("Suund ei sobi."), { status: 400 });
  const content = await database.readContent();
  const items = content[spec.key] || [];
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) throw Object.assign(new Error("Kirjet ei leitud."), { status: 404 });
  const swapWith = direction === "up" ? index - 1 : index + 1;
  if (swapWith < 0 || swapWith >= items.length) return;
  const current = items[index];
  const neighbor = items[swapWith];
  let currentAt = neighbor.createdAt;
  let neighborAt = current.createdAt;
  if (currentAt === neighborAt) {
    const shift = direction === "up" ? -1000 : 1000;
    currentAt = new Date(new Date(currentAt).getTime() + shift).toISOString();
  }
  await database.setCreatedAt(spec.table, current.id, currentAt);
  await database.setCreatedAt(spec.table, neighbor.id, neighborAt);
}

async function updateRoadmap(id, body) {
  const existing = await database.findStep(id);
  if (!existing) throw Object.assign(new Error("Kirjet ei leitud."), { status: 404 });
  const fields = roadmapFields(body);
  const item = { id: id, title: fields.title, detail: fields.detail, tag: fields.tag, createdAt: existing.createdAt };
  await database.updateStep(item);
  return item;
}

async function addItem(kind, body) {
  const tables = { testimonials: "feedback", news: "posts", gallery: "photos", services: "services", roadmap: "steps", people: "people", milestones: "milestones" };
  if (!tables[kind]) throw Object.assign(new Error("Tundmatu liik."), { status: 400 });
  if (await database.countOf(tables[kind]) >= MAX_ITEMS) throw Object.assign(new Error("Kirjeid on juba maksimaalselt."), { status: 400 });
  const createdAt = new Date().toISOString();
  const id = newId();
  if (kind === "testimonials") {
    const quote = clip(body.quote, 800);
    const name = clip(body.name, 120);
    if (!quote || !name) throw Object.assign(new Error("Lisa tagasiside tekst ja nimi."), { status: 400 });
    const item = { id: id, quote: quote, name: name, role: clip(body.role, 120), org: clip(body.org, 160), createdAt: createdAt };
    await database.insertFeedback(item);
    return item;
  }
  if (kind === "news") {
    const title = clip(body.title, 180);
    if (!title) throw Object.assign(new Error("Lisa pealkiri."), { status: 400 });
    const url = pageOrUrl(body.url);
    const image = safeUrl(body.image);
    if (body.url && url == null) throw Object.assign(new Error("Lingi aadress ei sobi."), { status: 400 });
    if (body.image && image == null) throw Object.assign(new Error("Pildi aadress ei sobi."), { status: 400 });
    const item = {
      id: id,
      slug: await slugify(title, id),
      title: title,
      excerpt: clip(body.excerpt, 400),
      body: clip(body.body, 8000),
      url: url || "",
      image: image || "",
      createdAt: createdAt
    };
    await database.insertPost(item);
    return Object.assign({}, item, { url: item.url || (item.body ? "/post/" + item.slug : "") });
  }
  if (kind === "gallery") {
    const image = safeUrl(body.image);
    const caption = clip(body.caption, 120);
    if (!image || !caption) throw Object.assign(new Error("Lisa pilt ja allkiri."), { status: 400 });
    const item = { id: id, image: image, caption: caption, createdAt: createdAt };
    await database.insertPhoto(item);
    return item;
  }
  if (kind === "roadmap") {
    const fields = roadmapFields(body);
    const item = { id: id, title: fields.title, detail: fields.detail, tag: fields.tag, createdAt: createdAt };
    await database.insertStep(item);
    return item;
  }
  if (kind === "people") {
    const fields = personFields(body, null);
    const item = { id: id, name: fields.name, role: fields.role, phone: fields.phone, email: fields.email, image: fields.image, createdAt: createdAt };
    await database.insertPerson(item);
    return item;
  }
  if (kind === "milestones") {
    const fields = milestoneFields(body, null);
    const item = { id: id, period: fields.period, title: fields.title, detail: fields.detail, href: fields.href, image: fields.image, createdAt: createdAt };
    await database.insertMilestone(item);
    return item;
  }
  const title = clip(body.title, 160);
  if (!title) throw Object.assign(new Error("Lisa teenuse nimi."), { status: 400 });
  const href = serviceHref(body.href);
  const image = safeUrl(body.image);
  if (body.href && href == null) throw Object.assign(new Error("Lingi aadress ei sobi."), { status: 400 });
  if (body.image && image == null) throw Object.assign(new Error("Pildi aadress ei sobi."), { status: 400 });
  const item = { id: id, title: title, summary: clip(body.summary, 400), href: href || "", image: image || "", createdAt: createdAt };
  await database.insertService(item);
  return item;
}

function keptImage(body, existing) {
  if (!body.image) return existing || "";
  const image = safeUrl(body.image);
  if (image == null) throw Object.assign(new Error("Pildi aadress ei sobi."), { status: 400 });
  return image;
}

async function updateItem(kind, id, body) {
  const existing = await database.findItem(kind, id);
  if (!existing) throw Object.assign(new Error("Kirjet ei leitud."), { status: 404 });
  if (kind === "people") {
    const fields = personFields(body, existing);
    const item = { id: id, name: fields.name, role: fields.role, phone: fields.phone, email: fields.email, image: fields.image, createdAt: existing.createdAt };
    await database.updatePerson(item);
    return item;
  }
  if (kind === "milestones") {
    const fields = milestoneFields(body, existing);
    const item = { id: id, period: fields.period, title: fields.title, detail: fields.detail, href: fields.href, image: fields.image, createdAt: existing.createdAt };
    await database.updateMilestone(item);
    return item;
  }
  if (kind === "testimonials") {
    const quote = clip(body.quote, 800);
    const name = clip(body.name, 120);
    if (!quote || !name) throw Object.assign(new Error("Lisa tagasiside tekst ja nimi."), { status: 400 });
    const item = { id: id, quote: quote, name: name, role: clip(body.role, 120), org: clip(body.org, 160), createdAt: existing.createdAt };
    await database.updateFeedback(item);
    return item;
  }
  if (kind === "news") {
    const title = clip(body.title, 180);
    if (!title) throw Object.assign(new Error("Lisa pealkiri."), { status: 400 });
    const url = pageOrUrl(body.url);
    if (body.url && url == null) throw Object.assign(new Error("Lingi aadress ei sobi."), { status: 400 });
    const item = {
      id: id,
      slug: existing.slug,
      title: title,
      excerpt: clip(body.excerpt, 400),
      body: clip(body.body, 8000),
      url: url || "",
      image: keptImage(body, existing.image),
      createdAt: existing.createdAt
    };
    await database.updatePost(item);
    return Object.assign({}, item, { url: item.url || (item.body ? "/post/" + item.slug : "") });
  }
  if (kind === "gallery") {
    const caption = clip(body.caption, 120);
    if (!caption) throw Object.assign(new Error("Lisa allkiri."), { status: 400 });
    const image = keptImage(body, existing.image);
    if (!image) throw Object.assign(new Error("Lisa pilt ja allkiri."), { status: 400 });
    const item = { id: id, image: image, caption: caption, createdAt: existing.createdAt };
    await database.updatePhoto(item);
    return item;
  }
  const title = clip(body.title, 160);
  if (!title) throw Object.assign(new Error("Lisa teenuse nimi."), { status: 400 });
  const href = serviceHref(body.href);
  if (body.href && href == null) throw Object.assign(new Error("Lingi aadress ei sobi."), { status: 400 });
  const item = {
    id: id,
    title: title,
    summary: clip(body.summary, 400),
    href: href || "",
    image: keptImage(body, existing.image),
    createdAt: existing.createdAt
  };
  await database.updateService(item);
  return item;
}

function publicContent(content) {
  return {
    address: content.address,
    stats: content.stats,
    testimonials: content.testimonials,
    news: content.news,
    gallery: content.gallery,
    services: content.services,
    roadmap: content.roadmap,
    people: content.people,
    milestones: content.milestones || [],
    copy: content.copy || {},
    supportUrl: content.supportUrl || ""
  };
}

async function moveItem(kind, id, direction) {
  const spec = {
    testimonials: { table: "feedback", key: "testimonials" },
    news: { table: "posts", key: "news" },
    gallery: { table: "photos", key: "gallery" },
    services: { table: "services", key: "services" },
    roadmap: { table: "steps", key: "roadmap" },
    people: { table: "people", key: "people" },
    milestones: { table: "milestones", key: "milestones" }
  }[kind];
  if (!spec) throw Object.assign(new Error("Tundmatu liik."), { status: 400 });
  if (direction !== "up" && direction !== "down") throw Object.assign(new Error("Suund ei sobi."), { status: 400 });
  const content = await database.readContent();
  const items = content[spec.key] || [];
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) throw Object.assign(new Error("Kirjet ei leitud."), { status: 404 });
  const swapWith = direction === "up" ? index - 1 : index + 1;
  if (swapWith < 0 || swapWith >= items.length) return;
  const current = items[index];
  const neighbor = items[swapWith];
  let currentAt = neighbor.createdAt;
  let neighborAt = current.createdAt;
  if (currentAt === neighborAt) {
    const shift = direction === "up" ? -1000 : 1000;
    currentAt = new Date(new Date(currentAt).getTime() + shift).toISOString();
  }
  await database.setCreatedAt(spec.table, current.id, currentAt);
  await database.setCreatedAt(spec.table, neighbor.id, neighborAt);
}

async function saveCopy(body) {
  const incoming = body && body.copy;
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
    throw Object.assign(new Error("Tekst ei sobi."), { status: 400 });
  }
  const next = Object.assign({}, await database.readCopy());
  const keys = Object.keys(incoming);
  if (keys.length > 200) throw Object.assign(new Error("Liiga palju välju."), { status: 400 });
  keys.forEach((key) => {
    if (!/^[a-z0-9:-]{1,80}$/.test(key)) return;
    if (key === "home:order" || key.endsWith(":order")) {
      const ids = clip(incoming[key], 500).split(",").map((part) => part.trim()).filter((part) => /^[a-z0-9-]{1,40}$/.test(part));
      if (!ids.length) delete next[key];
      else next[key] = ids.join(",");
      return;
    }
    if (key.endsWith(":href")) {
      const href = linkValue(incoming[key]);
      if (href == null) return;
      if (!href) delete next[key];
      else next[key] = href;
      return;
    }
    const value = clip(incoming[key], 4000);
    if (!value) delete next[key];
    else next[key] = value;
  });
  if (Object.keys(next).length > 400) throw Object.assign(new Error("Liiga palju tekste."), { status: 400 });
  await database.saveCopy(next);
  return next;
}

function paymentUrl(value) {
  const raw = clip(value, 500);
  if (!raw) return "";
  const url = safeUrl(raw);
  if (!url || !url.startsWith("https://")) {
    throw Object.assign(new Error("Makselink peab olema https-aadress."), { status: 400 });
  }
  return url;
}

async function saveStats(body) {
  const stats = {};
  const labels = {
    since: "algusaasta",
    workshops: "töötubade arv",
    youth: "noorte arv",
    mobiles: "mobiilsete töökodade arv",
    solutions: "õppelahenduste arv",
    asOf: "seis"
  };
  Object.keys(labels).forEach((key) => {
    const value = clip(body[key], 40);
    if (!value) throw Object.assign(new Error("Täida " + labels[key] + "."), { status: 400 });
    stats[key] = value;
  });
  await database.saveStats(stats);
  return stats;
}

function escapeHtml(value) {
  return String(value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function lookupPost(pathname) {
  let clean = pathname;
  if (clean.length > 1 && clean.endsWith("/")) clean = clean.slice(0, -1);
  if (!clean.startsWith("/post/")) return null;
  const slug = clean.slice("/post/".length);
  if (!slug || slug.includes("/") || !/^[\p{L}\p{N}-]+$/u.test(slug)) return null;
  const post = await database.postBySlug(slug);
  return post && post.body ? post : null;
}

function renderPost(post) {
  const paragraphs = String(post.body).split(/\n+/).map((line) => line.trim()).filter(Boolean)
    .map((line) => "<p>" + escapeHtml(line) + "</p>").join("\n");
  const image = post.image ? "<figure class=\"shots\"><img src=\"" + escapeHtml(post.image) + "\" alt=\"\"></figure>" : "";
  const title = escapeHtml(post.title);
  return "<!DOCTYPE html>\n<html lang=\"et\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>" + title + " · Merkuur</title>\n<link rel=\"canonical\" href=\"https://www.merkuur.eu/post/" + escapeHtml(post.slug) + "\">\n<link rel=\"icon\" type=\"image/png\" href=\"../../files/merkuur-logo.png\"><link rel=\"apple-touch-icon\" href=\"../../files/merkuur-logo.png\">\n<link rel=\"stylesheet\" href=\"../../site.css\">\n</head>\n<body>\n<header><div class=\"wrap bar\"><a class=\"logo\" href=\"../../index.html\"><img alt=\"Merkuur\" src=\"../../files/merkuur-logo.png\" width=\"52\" height=\"52\">Merkuur</a><button class=\"burger\" id=\"burger\" type=\"button\" aria-expanded=\"false\" aria-controls=\"mnav\" aria-label=\"Menüü\"><span></span><span></span><span></span></button><nav id=\"mnav\" aria-label=\"Põhimenüü\"><a href=\"../../index.html\">Pealeht</a><a href=\"../../index.html#teenused\">Teenused</a><a href=\"/blog\">Blogi</a><a class=\"btn\" href=\"../../index.html#kontakt\">Küsi pakkumist</a></nav></div></header>\n<main id=\"sisu\"><div class=\"wrap sheet wide\"><p class=\"kicker\">Blogi</p><h1>" + title + "</h1><div class=\"prose\">" + paragraphs + "</div>" + image + "<div class=\"cta\"><a class=\"btn\" href=\"../../index.html#kontakt\">Küsi pakkumist</a><a class=\"btn ghost\" href=\"../../index.html\">Tagasi avalehele</a></div></div></main>\n<footer><div class=\"wrap legal\">© Merkuur OÜ · reg 11544602</div></footer>\n<script src=\"../../site.js\"></script>\n<script src=\"/leht.js\"></script>\n</body>\n</html>\n";
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf"
};

function resolvePublic(pathname) {
  const fixed = {
    "/": path.join(ROOT, "index.html"),
    "/index.html": path.join(ROOT, "index.html"),
    "/admin": path.join(ROOT, "admin.html"),
    "/admin/": path.join(ROOT, "admin.html"),
    "/admin.html": path.join(ROOT, "admin.html"),
    "/site.css": path.join(ROOT, "site.css"),
    "/site.js": path.join(ROOT, "site.js"),
    "/haldus.js": path.join(ROOT, "haldus.js"),
    "/leht.js": path.join(ROOT, "leht.js"),
    "/favicon.ico": path.join(ROOT, "favicon.ico")
  };
  if (fixed[pathname]) return fixed[pathname];
  let clean = pathname;
  if (clean.length > 1 && clean.endsWith("/")) clean = clean.slice(0, -1);
  if (clean.startsWith("/files/")) {
    const name = clean.slice("/files/".length);
    if (!/^[a-zA-Z0-9._-]+$/.test(name)) return null;
    const file = path.resolve(ROOT, "files", name);
    const root = path.resolve(ROOT, "files") + path.sep;
    if (!file.startsWith(root) || !fs.existsSync(file)) return null;
    return file;
  }
  const rel = clean.replace(/^\/+/, "");
  if (!rel || rel.split("/").some((part) => part === "." || part === "..")) return null;
  if (!/^[\p{L}\p{N}._-]+(?:\/[\p{L}\p{N}._-]+)*$/u.test(rel)) return null;
  const file = path.resolve(ROOT, "pages", rel + ".html");
  const root = path.resolve(ROOT, "pages") + path.sep;
  if (!file.startsWith(root) || !fs.existsSync(file)) return null;
  return file;
}

function serveFile(res, file) {
  const ext = path.extname(file).toLowerCase();
  const pagesRoot = path.resolve(ROOT, "pages") + path.sep;
  if (ext === ".html" && file.startsWith(pagesRoot)) {
    let html = fs.readFileSync(file, "utf8");
    if (!html.includes("/leht.js")) html = html.replace("</body>", "<script src=\"/leht.js\"></script>\n</body>");
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "Cache-Control": "no-cache"
    });
    res.end(html);
    return;
  }
  const type = MIME[ext] || "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": type,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Cache-Control": ext === ".html" || ext === ".js" ? "no-cache" : "public, max-age=86400"
  });
  fs.createReadStream(file).pipe(res);
}

async function handle(req, res) {
  applySecurityHeaders(req, res);
  const url = new URL(req.url, "http://localhost");
  const pathname = decodeURIComponent(url.pathname);

  if (pathname.startsWith("/api/")) {
    try {
      if (req.method === "GET" && pathname === "/api/content") {
        return send(res, 200, publicContent(await loadContent()));
      }
      if (req.method === "GET" && pathname === "/api/auth/config") {
        const cfg = await loadConfig();
        return send(res, 200, {
          configured: Boolean(cfg.googleClientId),
          clientId: cfg.googleClientId || "",
          allowFirstGoogleLogin: cfg.allowFirstGoogleLogin,
          passwordLogin: Boolean(adminPassword())
        });
      }
      if (req.method === "GET" && pathname === "/api/auth/me") {
        const user = sessionUser(req);
        if (!user) return send(res, 401, { error: "Logi sisse." });
        const cfg = await loadConfig();
        const where = database.driver === "postgres" ? "HSL " + database.label : "sqlite — HSL-i tabeleid ei uuendata";
        return send(res, 200, { email: user.email, allowedEmails: withStaff(cfg).allowedEmails, database: where });
      }
      if (req.method === "POST" && pathname === "/api/auth/dev") {
        if (process.env.ADMIN_DEV_LOGIN !== "1" || !isLocal(req)) return send(res, 404, { error: "Ei leitud." });
        if (!sameOrigin(req) && req.headers.origin) return send(res, 403, { error: "Vale päritolu." });
        const body = await readBody(req);
        const email = String(body.email || "").trim().toLowerCase();
        await acceptEmail(email);
        const id = createSession(email);
        setSessionCookie(req, res, id, Math.floor(SESSION_MS / 1000));
        return send(res, 200, { email: email });
      }
      if (!sameOrigin(req) && req.method !== "GET") return send(res, 403, { error: "Vale päritolu." });

      if (req.method === "POST" && pathname === "/api/feedback") {
        if (!rateLimit(req)) return send(res, 429, { error: "Liiga palju katseid. Proovi hiljem." });
        const body = await readBody(req);
        if (clip(body.website, 200)) return send(res, 200, { ok: true });
        if (body.ok !== true) return send(res, 400, { error: "Nõusolek on vajalik." });
        const item = await addItem("testimonials", body);
        return send(res, 201, { ok: true, testimonial: { quote: item.quote, name: item.name, role: item.role, org: item.org } });
      }
      if (req.method === "POST" && pathname === "/api/inquiries") {
        if (!rateLimit(req)) return send(res, 429, { error: "Liiga palju katseid. Proovi hiljem." });
        const body = await readBody(req);
        if (clip(body.website, 200)) return send(res, 200, { ok: true });
        if (body.ok !== true) return send(res, 400, { error: "Nõusolek on vajalik." });
        const saved = await addInquiry(body);
        return send(res, 201, { ok: true, id: saved.id });
      }
      if (req.method === "POST" && pathname === "/api/auth/password") {
        if (!adminPassword()) return send(res, 404, { error: "Ei leitud." });
        if (!rateLimit(req)) return send(res, 429, { error: "Liiga palju katseid. Proovi hiljem." });
        const body = await readBody(req);
        if (!passwordMatches(body.password)) return send(res, 401, { error: "Vale parool." });
        const email = await passwordSessionEmail();
        const id = createSession(email);
        setSessionCookie(req, res, id, Math.floor(SESSION_MS / 1000));
        return send(res, 200, { email: email });
      }
      if (req.method === "POST" && pathname === "/api/auth/code") {
        if (!rateLimit(req)) return send(res, 429, { error: "Liiga palju katseid. Proovi hiljem." });
        const body = await readBody(req);
        const email = String(body.email || "").trim().toLowerCase();
        await acceptEmail(email, { enroll: false });
        const data = await postLogin("request_login_code", { email: email });
        return send(res, 200, { ok: true, email: email, message: String(data.message || "Kood saadetud. Vaata oma e-posti.") });
      }
      if (req.method === "POST" && pathname === "/api/auth/verify") {
        if (!rateLimit(req)) return send(res, 429, { error: "Liiga palju katseid. Proovi hiljem." });
        const body = await readBody(req);
        const email = String(body.email || "").trim().toLowerCase();
        const code = String(body.code || "").replace(/\s+/g, "");
        if (!/^\d{4,8}$/.test(code)) return send(res, 400, { error: "Sisesta kood e-kirjast." });
        await acceptEmail(email, { enroll: false });
        const data = await postLogin("verify_login_code", { email: email, code: code, displayName: "Merkuur" });
        const loginId = String(data.loginId || email).trim().toLowerCase();
        if (!data.sessionToken || loginId !== email) {
          return send(res, 401, { error: "Sisselogimine ebaõnnestus." });
        }
        const id = createSession(email);
        setSessionCookie(req, res, id, Math.floor(SESSION_MS / 1000));
        return send(res, 200, { email: email });
      }
      if (req.method === "POST" && pathname === "/api/auth/google") {
        if (!rateLimit(req)) return send(res, 429, { error: "Liiga palju katseid. Proovi hiljem." });
        const cfg = await loadConfig();
        if (!cfg.googleClientId) return send(res, 503, { error: "Google'i kliendi ID puudub." });
        const body = await readBody(req);
        const credential = String(body.credential || "");
        if (credential.split(".").length !== 3 || credential.length > 5000) {
          return send(res, 401, { error: "Google'i sisselogimine ebaõnnestus." });
        }
        const email = await verifyGoogle(credential, cfg.googleClientId);
        await acceptEmail(email);
        const id = createSession(email);
        setSessionCookie(req, res, id, Math.floor(SESSION_MS / 1000));
        return send(res, 200, { email: email });
      }
      if (req.method === "POST" && pathname === "/api/auth/logout") {
        const user = sessionUser(req);
        if (user) {
          const sessions = loadSessions();
          delete sessions[user.id];
          saveSessions(sessions);
        }
        setSessionCookie(req, res, "", 0);
        return send(res, 200, { ok: true });
      }

      const user = requireUser(req, res);
      if (!user) return;

      if (req.method === "GET" && pathname === "/api/inquiries") {
        return send(res, 200, await database.listInquiries());
      }
      if (req.method === "DELETE" && pathname.indexOf("/api/inquiries/") === 0) {
        const id = pathname.slice("/api/inquiries/".length);
        if (!/^[a-f0-9]{16}$/.test(id)) return send(res, 400, { error: "Vigane id." });
        const removed = await database.deleteInquiry(id);
        if (!removed) return send(res, 404, { error: "Kirjet ei leitud." });
        return send(res, 200, { ok: true });
      }

      if (req.method === "POST" && pathname === "/api/upload") {
        const body = await readBody(req);
        const stored = await imageFromDataUrl(body.dataUrl);
        return send(res, 200, { url: stored });
      }
      if (req.method === "PUT" && pathname === "/api/address") {
        const body = await readBody(req);
        const address = clip(body.address, 240);
        await database.saveAddress(address);
        return send(res, 200, { address: address });
      }
      if (req.method === "PUT" && pathname === "/api/support") {
        const body = await readBody(req);
        const supportUrl = paymentUrl(body.supportUrl);
        await database.saveSupportUrl(supportUrl);
        return send(res, 200, { supportUrl: supportUrl });
      }
      if (req.method === "PUT" && pathname === "/api/stats") {
        const stats = await saveStats(await readBody(req));
        return send(res, 200, { stats: stats });
      }
      if (req.method === "PUT" && pathname === "/api/copy") {
        const copy = await saveCopy(await readBody(req));
        return send(res, 200, { copy: copy });
      }
      if (req.method === "POST" && pathname === "/api/admins") {
        const body = await readBody(req);
        const email = String(body.email || "").trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return send(res, 400, { error: "E-post ei sobi." });
        const cfg = await loadConfig();
        if (cfg.allowedEmails.indexOf(email) === -1) cfg.allowedEmails.push(email);
        cfg.allowFirstGoogleLogin = false;
        await saveConfig(cfg);
        return send(res, 200, { allowedEmails: withStaff(cfg).allowedEmails });
      }
      if (req.method === "DELETE" && pathname === "/api/admins") {
        const body = await readBody(req);
        const email = String(body.email || "").trim().toLowerCase();
        const cfg = await loadConfig();
        if (cfg.allowedEmails.length < 2) return send(res, 400, { error: "Viimast haldurit ei saa eemaldada." });
        cfg.allowedEmails = cfg.allowedEmails.filter((item) => item !== email);
        cfg.allowFirstGoogleLogin = false;
        await saveConfig(cfg);
        return send(res, 200, { allowedEmails: withStaff(cfg).allowedEmails });
      }

      const parts = pathname.split("/").filter(Boolean);
      if (parts[0] === "api" && parts[1] === "content" && parts[2] && ["testimonials", "news", "gallery", "services", "roadmap", "people", "milestones"].indexOf(parts[2]) !== -1) {
        if (req.method === "POST" && parts.length === 3) {
          const item = await addItem(parts[2], await readBody(req));
          return send(res, 201, item);
        }
        if (req.method === "POST" && parts[4] === "move" && parts.length === 5) {
          const id = parts[3];
          if (!/^[a-f0-9]{16}$/.test(id)) return send(res, 400, { error: "Vigane id." });
          const body = await readBody(req);
          await moveItem(parts[2], id, body.direction);
          return send(res, 200, { ok: true });
        }
        if (req.method === "PUT" && parts[2] === "roadmap" && parts.length === 4) {
          const id = parts[3];
          if (!/^[a-f0-9]{16}$/.test(id)) return send(res, 400, { error: "Vigane id." });
          const item = await updateRoadmap(id, await readBody(req));
          return send(res, 200, item);
        }
        if (req.method === "PUT" && parts.length === 4) {
          const id = parts[3];
          if (!/^[a-f0-9]{16}$/.test(id)) return send(res, 400, { error: "Vigane id." });
          const item = await updateItem(parts[2], id, await readBody(req));
          return send(res, 200, item);
        }
        if (req.method === "DELETE" && parts.length === 4) {
          const id = parts[3];
          if (!/^[a-f0-9]{16}$/.test(id)) return send(res, 400, { error: "Vigane id." });
          await database.deleteItem(parts[2], id);
          return send(res, 200, { ok: true });
        }
      }
      return send(res, 404, { error: "Ei leitud." });
    } catch (err) {
      return send(res, err.status || 500, { error: err.status ? err.message : "Serveri viga." });
    }
  }

  if (pathname.startsWith("/uploads/")) {
    const name = pathname.slice("/uploads/".length);
    if (!/^[a-zA-Z0-9._-]+$/.test(name)) return send(res, 404, { error: "Ei leitud." });
    const file = path.join(UPLOADS, name);
    if (fs.existsSync(file)) return serveFile(res, file);
    const media = await database.readMedia(name);
    if (!media) return send(res, 404, { error: "Ei leitud." });
    res.writeHead(200, {
      "Content-Type": media.mime,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "Cache-Control": "public, max-age=86400",
      "Content-Length": media.bytes.length
    });
    res.end(media.bytes);
    return;
  }

  if (pathname === "/kalender-1" || pathname === "/kalender-1/") {
    res.writeHead(302, {
      Location: "/#teemad",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin"
    });
    res.end();
    return;
  }

  const file = resolvePublic(pathname);
  if (file) return serveFile(res, file);
  if (req.method === "GET") {
    const post = await lookupPost(pathname);
    if (post) return send(res, 200, renderPost(post), "text/html; charset=utf-8");
  }
  send(res, 404, "Ei leitud.", "text/plain; charset=utf-8");
}

async function start() {
  await ensureData();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) send(res, 500, { error: "Serveri viga." });
      else res.end();
    });
  });
  server.listen(PORT, "0.0.0.0", () => {
    console.log("Merkuur kuulab pordil " + PORT + " — avalik leht / ja haldus /admin — " + database.label);
    if (database.driver !== "postgres") {
      console.warn("HSL-i Postgresi tabeleid ei uuendata, sest DATABASE_URL puudub. Uued read lähevad faili " + database.label.replace(/^sqlite /, "") + ".");
    } else if (database.importedRows) {
      console.log("Tõin kohalikust sqlite failist HSL-i andmebaasi " + database.importedRows + " uut rida.");
    }
  });
  return server;
}

if (require.main === module) {
  start().catch((err) => {
    console.error(err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = { start, loadConfig, acceptEmail };
