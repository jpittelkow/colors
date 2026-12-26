// The parents' page of colors (the project folder and container are still called kidtube). Plain JavaScript modules, no build step (ADR 0025). Looks: the kidtube design system.
// Text from YouTube or Plex is always set with textContent, never as HTML.

const app = document.getElementById("app");
const nav = document.getElementById("nav");
let profiles = [];
let timer = null;
let dlLoop = 0;  // which Downloads page owns the poll, so a quick leave and return never runs two

// ---- helpers ------------------------------------------------------------------------------------------------------

function h(tag, props = {}, ...kids) {
  const el = document.createElementNS(tag === "svg" || tag === "path" || tag === "circle" ? "http://www.w3.org/2000/svg" : "http://www.w3.org/1999/xhtml", tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.setAttribute("class", v);
    else if (k === "style") el.setAttribute("style", v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}

// replaceChildren, but flattening arrays and dropping null/false (so they never show as text).
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false && k !== ""));
  return el;
}

const ICONS = {
  back: "M15 5l-7 7 7 7",
  check: "M5 12.5l4.5 4.5L19 7.5",
  plus: "M12 5v14M5 12h14",
  x: "M6 6l12 12M18 6L6 18",
  retry: "M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4",
  play: "M8 5.5v13l10-6.5z",
  minus: "M5 12h14",
  // Where a download leaves by (ADR 0048): the pool, or the home line.
  pool: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5s1.2-6.1 3.8-8.5",
  home: "M4 11l8-6.5 8 6.5M6.5 9.5V19h11V9.5",
};
const icon = (name) => h("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, h("path", { d: ICONS[name] }));
const iconBtn = (name, label, onclick, primary) =>
  h("button", { class: "kt-iconbtn" + (primary ? " kt-iconbtn--primary" : ""), type: "button", "aria-label": label, title: label, onclick }, icon(name));

// `bad` paints it red: something did not happen.
function toast(text, bad = false) {
  document.querySelector(".toast")?.remove();
  const t = h("div", { class: bad ? "toast toast--bad" : "toast", role: bad ? "alert" : "status" }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

// The page sits at <base>/admin/, so the API is one level up. Relative, so it also works under a path prefix
// such as a Home Assistant ingress panel. Server-made URLs like "/avatars/x.svg" go through rel() for the same reason.
const rel = (u) => (typeof u === "string" && u.startsWith("/") && !u.startsWith("//") ? ".." + u : u);

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch("../api/admin" + path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !path.startsWith("/auth")) {
    signIn();
    throw new Error("Please sign in.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const d = data.detail;
    throw new Error(typeof d === "string" ? d : (d && d.message) || (Array.isArray(d) ? "Check the values you entered." : "Something went wrong."));
  }
  return data;
}

async function run(fn) {
  try { return await fn(); } catch (e) { toast(e.message); }
}

const mins = (s) => {
  if (!s) return "";
  s = Math.round(s);
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${mm}:${String(ss).padStart(2, "0")}`;
};
const minutesText = (s) => {
  const m = Math.round((s || 0) / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};
const ago = (t) => {
  if (!t) return "";
  const d = (Date.now() / 1000 - t) / 86400;
  if (d < 1) return "today";
  if (d < 2) return "yesterday";
  if (d < 30) return `${Math.floor(d)} days ago`;
  return new Date(t * 1000).toLocaleDateString();
};
const go = (hash) => { location.hash = hash; };

// The name, one colour per letter (ADR 0038). The colours come from app.css.
const wordmark = () => h("span", { class: "kt-wordmark", role: "img", "aria-label": "colors" }, [..."colors"].map((c) => h("span", { "aria-hidden": "true" }, c)));

// ---- theme (ADR 0033): System, Light or Dark, kept per device ----------------------------------------------------
function getTheme() { try { return localStorage.getItem("kt-theme") || "system"; } catch { return "system"; } }
function setTheme(t) {
  try { t === "system" ? localStorage.removeItem("kt-theme") : localStorage.setItem("kt-theme", t); } catch {}
  if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
  else document.documentElement.removeAttribute("data-theme");
}
const isDark = () => document.documentElement.getAttribute("data-theme") === "dark" ||
  (!document.documentElement.hasAttribute("data-theme") && matchMedia("(prefers-color-scheme: dark)").matches);

// ---- loading (ADR 0031): placeholders in the shape of what is coming, one line saying what is happening ---------
const skel = (cls, style) => h("div", { class: "kt-skel " + cls, style, "aria-hidden": "true" });
function skelRows(n = 4) {
  return Array.from({ length: n }, () => h("div", { class: "skel-row" }, skel("kt-skel--thumb"),
    h("div", {}, skel("kt-skel--title"), skel("kt-skel--line", "width:50%"))));
}
function skelChannel() {
  return h("div", { class: "kt-stack center", style: "gap:10px" }, skel("kt-skel--round", "width:96px;height:96px"),
    skel("kt-skel--title", "width:50%"), skel("kt-skel--line", "width:35%"));
}
function skelGrid(n = 4) {
  return h("div", { class: "kt-grid" }, Array.from({ length: n }, () => h("div", { class: "kt-stack", style: "gap:8px" },
    skel("kt-skel--big"), skel("kt-skel--title"))));
}
const loadingLine = (text) => h("div", { class: "loading-line", role: "status" }, h("span", { class: "kt-spinner" }), text);
function busy(btn, on = true) { if (btn) on ? btn.setAttribute("aria-busy", "true") : btn.removeAttribute("aria-busy"); }

// ---- pictures: channels (ADR 0030) and profiles (ADR 0036) -----------------------------------------------------
const isChannelId = (x) => /^[A-Za-z0-9_-]{3,64}$/.test(x || "");
function chanAvatar(channelId, fallbackUrl, title, cls = "") {
  const el = h("span", { class: `kt-avatar kt-avatar--plain ${cls}`, "aria-hidden": "true" });
  const tries = [isChannelId(channelId) ? `../api/admin/channel-pictures/${encodeURIComponent(channelId)}` : null, fallbackUrl].filter(Boolean);
  const next = () => {
    const src = tries.shift();
    if (!src) return fill(el, (title || "?").slice(0, 1).toUpperCase());
    const img = h("img", { src, alt: "", loading: "lazy" });
    img.onerror = next;
    fill(el, img);
  };
  next();
  return el;
}
// A letter now; the picture once the server has found it (search answers before pictures are looked up).
function laterAvatar(channelId, title, cls = "") {
  const el = avatar("", title, `kt-avatar--plain ${cls}`);
  if (isChannelId(channelId)) el.dataset.cid = channelId;
  return el;
}
function watchPictures(root) {
  let left = [...new Set([...root.querySelectorAll("[data-cid]")].map((e) => e.dataset.cid))];
  if (!left.length) return;
  [1500, 4000, 8000, 15000].forEach((ms) => setTimeout(async () => {
    if (!left.length || !root.isConnected) return;
    const r = await api("/channel-pictures?ids=" + left.join(",")).catch(() => ({ ready: [] }));
    for (const id of r.ready) {
      for (const el of root.querySelectorAll(`[data-cid="${id}"]`)) {
        const img = h("img", { src: `../api/admin/channel-pictures/${id}`, alt: "" });
        img.onload = () => fill(el, img);
        delete el.dataset.cid;
      }
    }
    left = left.filter((x) => !r.ready.includes(x));
  }, ms));
}

// ---- a channel is a place you can go (ADR 0047) --------------------------------------------------------------------
// One link, drawn one way wherever a channel is named: a small round picture and the name. A channel the library has
// opens its page; a YouTube channel it does not have opens a look at it. `ch` is {id, ext, title, thumb, source,
// later}: `id` is the library's channel, `ext` the channel's own id on YouTube (or in Plex), `later` a picture that
// the server may still be finding.
const chanHints = new Map();  // YouTube channel id -> name, so the look page has its head before YouTube answers
function chanHref(ch) {
  if (ch.id) return `#channel/${ch.id}`;
  return ch.source !== "plex" && isChannelId(ch.ext) ? `#channel/yt/${ch.ext}` : null;
}
function chanPic(ch, cls = "") {
  if (ch.source === "plex") return plexPoster(ch.ext, ch.title, "poster--round " + cls);
  return ch.later ? laterAvatar(ch.ext, ch.title, cls) : chanAvatar(ch.ext, ch.thumb, ch.title, cls);
}
function chanLink(ch) {
  if (!ch.title) return null;
  const href = chanHref(ch);
  if (!href) return h("span", { class: "kt-muted" }, ch.title);  // nowhere to go: plain words, as before
  if (!ch.id) chanHints.set(ch.ext, ch.title);
  return h("a", { class: "chan-link", href }, chanPic(ch, "chan-link__pic"), h("span", {}, ch.title));
}
// The channel in one line with other small facts: "9:14 · [channel] · Living room".
function chanLine(ch, before = [], after = []) {
  const b = before.filter(Boolean).join(" · "), a = after.filter(Boolean).join(" · ");
  if (!ch.title || !chanHref(ch)) {
    const words = [b, ch.title, a].filter(Boolean).join(" · ");
    return words ? h("span", { class: "kt-muted" }, words) : null;
  }
  return h("span", { class: "chan-line" }, b ? h("span", { class: "kt-muted" }, b + " ·") : null, chanLink(ch), a ? h("span", { class: "kt-muted" }, "· " + a) : null);
}
// A video's channel, from a YouTube result (`channel_*`) or from the library (`container_*`).
const chanOf = (v) => ("channel_title" in v
  ? { id: v.container_id, ext: v.channel_id, title: v.channel_title, later: v.channel_pic === false }
  : { id: v.container_id, ext: v.container_external_id, title: v.container_title, thumb: v.container_thumb, source: v.container_source });

function profileAvatar(p, cls = "") {
  const color = p.avatar_color ? ` av--${p.avatar_color}` : "";
  if (p.avatar_url) return h("span", { class: `kt-avatar av${color} ${cls}`, "aria-hidden": "true" }, h("img", { src: rel(p.avatar_url), alt: "" }));
  return h("span", { class: `kt-avatar${color} ${cls}`, "aria-hidden": "true" }, (p.name || "?").slice(0, 1).toUpperCase());
}

function itemThumb(it) {
  return it.has_thumb ? `../api/admin/items/${it.id}/thumb` : (it.thumb_url || "");
}

function thumb(src, opts = {}) {
  return h("div", { class: "kt-thumb", style: opts.style, onclick: opts.onclick },
    src ? h("img", { src: rel(src), alt: "", loading: "lazy" }) : null,
    opts.time ? h("span", { class: "kt-thumb__time" }, mins(opts.time)) : null,
    opts.seen ? h("span", { class: "kt-thumb__seen" }, h("i", { style: `width:${Math.round(opts.seen * 100)}%` })) : null);
}

function avatar(src, letter, cls = "") {
  return h("span", { class: `kt-avatar ${cls}`, "aria-hidden": "true" }, src ? h("img", { src, alt: "", loading: "lazy" }) : (letter || "?").slice(0, 1).toUpperCase());
}


// `search` puts a search box in the bar, in one row with the action (the Library: search, then Add).
function topBar(title, { back, action, search } = {}) {
  return h("div", { class: search ? "kt-top kt-top--search" : "kt-top" },
    back ? h("button", { class: "kt-iconbtn", type: "button", "aria-label": "Back", onclick: () => (history.length > 1 ? history.back() : go(back)) }, icon("back")) : null,
    h("h1", { class: "kt-top__title" }, title),
    search || null,
    action || null);
}

let screensDrawn = 0;  // the router's "slow screen" placeholder only shows while nothing has been drawn yet
function screen(title, opts, ...body) {
  screensDrawn++;
  document.body.classList.remove("selecting");  // the Library's select mode ends with its screen
  if (lastActivity) drawStall(lastActivity);  // its link to Downloads depends on the screen
  fill(app, topBar(title, opts), h("div", { class: "content" }, STALL_ON.has(viewName) ? stallBox : null, ...body));
  window.scrollTo(0, 0);
}

function switchBtn(on, label, onchange) {
  const b = h("button", { class: "kt-switch", type: "button", "aria-pressed": on ? "true" : "false", "aria-label": label });
  b.addEventListener("click", () => {
    const next = b.getAttribute("aria-pressed") !== "true";
    b.setAttribute("aria-pressed", String(next));
    onchange(next);
  });
  return b;
}

function row(label, right, sub) {
  return h("div", { class: "kt-list__row" }, h("span", { class: "kt-list__text" }, label, sub ? h("span", { class: "kt-muted" }, sub) : null), right ?? null);
}
const linkRow = (label, value, hash) =>
  h("a", { class: "kt-list__row", href: "#" + hash }, h("span", { class: "kt-list__text" }, label), value != null ? h("span", { class: "kt-list__value" }, value) : null);

function profileChips(selected, onchange) {
  const set = new Set(selected);
  return h("div", { class: "kt-row" }, profiles.map((p) =>
    h("button", { class: "kt-chip", type: "button", "aria-pressed": set.has(p.id) ? "true" : "false", onclick: (e) => {
      set.has(p.id) ? set.delete(p.id) : set.add(p.id);
      e.currentTarget.setAttribute("aria-pressed", String(set.has(p.id)));
      onchange([...set], p.id, set.has(p.id));
    } }, p.name)));
}

function preview(externalId) {
  return h("iframe", { class: "preview", allowfullscreen: true, title: "Preview", src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(externalId)}?autoplay=1` });
}

// ---- sign in ------------------------------------------------------------------------------------------------------

async function signIn() {
  nav.hidden = true;
  clearInterval(timer);
  activityEl.hidden = true;
  const st = await api("/auth");
  if (st.authed) return start();
  const first = !st.password_set;
  const pw = h("input", { id: "pw", class: "kt-input", type: "password", autocomplete: first ? "new-password" : "current-password", required: true, minlength: 6 });
  fill(app, h("div", { class: "content", style: "padding-top:48px; gap:24px" },
    h("h1", { class: "h-display" }, wordmark()),
    h("p", { style: "margin:0" }, first ? "Only what you approved, for as long as you allow. First, set a password for this page." : "Sign in to the parents' page."),
    h("form", { class: "kt-stack", onsubmit: (e) => { e.preventDefault(); run(async () => {
      await api(first ? "/auth/setup" : "/auth/login", { method: "POST", body: { password: pw.value } });
      start();
    }); } },
      h("div", { class: "kt-field" }, h("label", { for: "pw" }, "Parents' password"), pw),
      h("button", { class: "kt-btn kt-btn--primary kt-btn--wide" }, first ? "Set password" : "Sign in"))));
  pw.focus();
}

// ---- Library: what the boys can watch, the one search box, and Add (ADR 0037) -------------------------------------

const isWide = () => matchMedia("(min-width: 900px)").matches;
const namesOf = (ids) => profiles.filter((p) => ids.includes(p.id)).map((p) => p.name).join(" and ") || "nobody";

// Who newly added videos are for. Remembered on this device; both boys until a parent changes it.
function forIds() {
  const kids = profiles.filter((p) => p.kind === "child").map((p) => p.id);
  try {
    const saved = JSON.parse(localStorage.getItem("kt-add-for") || "null");
    if (Array.isArray(saved)) return saved.filter((id) => profiles.some((p) => p.id === id));
  } catch {}
  return kids;
}
function forRow() {
  return h("div", { class: "kt-row for-row" }, h("span", { class: "kt-muted" }, "Add for"),
    profileChips(forIds(), (ids) => { try { localStorage.setItem("kt-add-for", JSON.stringify(ids)); } catch {} }));
}

function videoRow(v, { onOpen, right } = {}) {
  const prev = h("div");
  const open = onOpen || (() => fill(prev, preview(v.external_id)));
  const body = h("div", { class: "kt-video__body" },
    h("div", { class: "kt-video__title clickable", onclick: open }, v.title),
    chanLine(chanOf(v), [], [v.upload_date]),
    right ? h("div", { class: "kt-row", style: "margin-top:4px" }, right) : null);
  const r = h("div", { class: "kt-video" }, thumb(v.thumb_url || itemThumb(v), { time: v.duration_s, onclick: open }), body);
  return h("div", { class: "kt-stack", style: "gap:8px" }, r, prev);
}

function addButtons(v) {
  if (v.in_library) return h("span", { class: "kt-tag kt-tag--ok" }, "In your library");
  const holder = h("span");
  holder.append(h("button", { class: "kt-btn kt-btn--primary kt-btn--sm", type: "button", onclick: (e) => run(async () => {
    const ids = forIds();
    if (!ids.length) throw new Error("Choose who it's for first, at the top.");
    busy(e.currentTarget);
    const r = await api("/add", { method: "POST", body: { urls: [v.url], approve: true, profile_ids: ids } });
    if (r.failed.length) { busy(e.target, false); throw new Error(r.failed[0].error); }
    fill(holder, h("span", { class: "kt-tag kt-tag--ok" }, `Added for ${namesOf(ids)}`));
    v.in_library = true;
    toast(`Added for ${namesOf(ids)}. It's downloading now.`);
    kickActivity();
  }) }, icon("plus"), "Add"));
  return holder;
}

// The one search box (ADR 0037). Enter searches your library, Plex and YouTube together. In the Library, `onType`
// also narrows what is on the page while you type (ADR 0046).
function searchForm(value = "", { onType } = {}) {
  const q = h("input", { id: "q", class: "kt-input kt-input--search", type: "search", value, enterkeyhint: "search",
    placeholder: "Search or paste a YouTube link", autocomplete: "off" });
  if (onType) q.addEventListener("input", () => onType(q.value));
  return h("form", { class: "search-form", onsubmit: (e) => { e.preventDefault(); const t = q.value.trim(); if (t) go("find/" + encodeURIComponent(t)); } },
    h("label", { for: "q", class: "sr" }, "Search your library, YouTube and Plex, or paste a YouTube link"), q);
}

// `who` is 0 (everyone), a profile's id, or "none" (what nobody can see yet). `q` is what is typed in the search box.
const libState = { who: 0, view: "channels", page: 1, q: "" };
const PAGE = 24;
// Select mode (ADR 0046): pick many videos or channels, then say who can see them. `sees` keeps each picked id with
// the profiles that can see it now; `allKey` names the list (view, who, words) that "Select all" last took whole.
const libSel = { on: false, kind: "videos", sees: new Map(), allKey: "" };

const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
const isLink = (q) => /^https?:\/\//i.test(q.trim());
// The words a search must all find. A pasted link is not a search of the library.
const searchWords = (q) => (isLink(q) ? [] : q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8));
function nameList(ids) {
  const l = profiles.filter((p) => ids.includes(p.id)).map((p) => p.name);
  return l.length > 1 ? `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}` : l[0] || "";
}
const forText = (ids) => (ids.length ? `For ${nameList(ids)}` : "For nobody yet");

/** Numbered pages: Previous, 1 … 4 5 6 … 12, Next. Nothing when it all fits on one page. */
function pager(page, pages, onGo) {
  if (pages <= 1) return null;
  const nums = [...new Set([1, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const out = [];
  nums.forEach((n, i) => {
    if (i && n - nums[i - 1] > 1) out.push(h("span", { class: "kt-muted pager__gap" }, "…"));
    out.push(h("button", { class: "kt-chip", type: "button", "aria-pressed": n === page ? "true" : "false", "aria-label": `Page ${n}`, onclick: () => onGo(n) }, String(n)));
  });
  return h("nav", { class: "pager", "aria-label": "Pages" },
    h("button", { class: "kt-btn", type: "button", disabled: page <= 1, onclick: () => onGo(page - 1) }, "Previous"),
    h("div", { class: "pager__nums" }, out),
    h("button", { class: "kt-btn", type: "button", disabled: page >= pages, onclick: () => onGo(page + 1) }, "Next"));
}

function channelCard(c) {
  const pic = c.source === "plex" ? plexPoster(c.external_id, c.title, "poster--round")
    : chanAvatar(c.external_id, c.thumb_url, c.title, "chan-card__pic");
  const marks = [c.source === "plex" ? "Plex" : null, c.sub_id ? "Subscribed" : null, c.waiting ? `${c.waiting} to approve` : null].filter(Boolean);
  return h("a", { class: "chan-card", href: `#channel/${c.id}` }, pic,
    h("div", { class: "chan-card__title" }, c.title),
    h("div", { class: "kt-muted chan-card__meta" }, `${c.approved} video${c.approved === 1 ? "" : "s"}`),
    marks.length ? h("div", { class: "kt-muted chan-card__meta" }, marks.join(" · ")) : null);
}

function videoCard(it) {
  return h("div", { class: "kt-video kt-video--big" },
    h("a", { href: `#video/${it.id}`, "aria-label": it.title }, thumb(itemThumb(it), { time: it.duration_s })),
    h("div", { class: "kt-video__body" }, h("a", { class: "kt-video__title linkish", href: `#video/${it.id}` }, it.title), chanLink(chanOf(it))));
}

// The same cards in select mode: a tap picks instead of opening, and each says who it is for.
const pickMark = () => h("span", { class: "pick", "aria-hidden": "true" }, icon("check"));
function pickVideoCard(it, picked, onPick) {
  const src = itemThumb(it);
  return h("button", { class: "kt-video kt-video--big pickable" + (picked ? " is-picked" : ""), type: "button", "aria-pressed": picked ? "true" : "false",
    onclick: (e) => onPick(e.currentTarget) },
    h("span", { class: "kt-thumb" }, src ? h("img", { src: rel(src), alt: "", loading: "lazy" }) : null, pickMark(),
      it.duration_s ? h("span", { class: "kt-thumb__time" }, mins(it.duration_s)) : null),
    h("span", { class: "kt-video__body" }, h("span", { class: "kt-video__title" }, it.title), h("span", { class: "kt-muted" }, it.container_title),
      h("span", { class: "kt-muted" }, forText(it.profile_ids))));
}
function pickChannelCard(c, picked, onPick) {
  const pic = c.source === "plex" ? plexPoster(c.external_id, c.title, "poster--round chan-card__pic")
    : chanAvatar(c.external_id, c.thumb_url, c.title, "chan-card__pic");
  // The channel is "for" the boys who have all of it. A boy with only some of its videos by name is said apart.
  const some = c.seen_by.filter((id) => !c.profile_ids.includes(id));
  return h("button", { class: "chan-card pickable" + (picked ? " is-picked" : ""), type: "button", "aria-pressed": picked ? "true" : "false",
    onclick: (e) => onPick(e.currentTarget) },
    pickMark(), pic,
    h("span", { class: "chan-card__title" }, c.title),
    h("span", { class: "kt-muted chan-card__meta" }, plural(c.approved, "video")),
    c.profile_ids.length || !some.length ? h("span", { class: "kt-muted chan-card__meta" }, forText(c.profile_ids)) : null,
    some.length ? h("span", { class: "kt-muted chan-card__meta" }, `Some videos for ${nameList(some)}`) : null);
}

// ---- Not watched lately (ADR 0042): channels a boy can watch but hasn't started in a while. Suggests; never acts. --

const gbText = (b) => b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`;
const kidName = (id) => (profiles.find((p) => p.id === id) || { name: "?" }).name;
const unwatchedFor = (nw, who) => nw.channels.filter((ch) => ch.kids.some((k) => k.stale && (!who || k.profile_id === who)));
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// A toast with Undo, for the actions on this list that can be taken back.
function undoToast(text, undo) {
  document.querySelector(".toast")?.remove();
  const t = h("div", { class: "toast toast--undo", role: "status" }, h("span", {}, text),
    undo ? h("button", { type: "button", onclick: () => { t.remove(); run(undo); } }, "Undo") : null);
  document.body.append(t);
  setTimeout(() => t.remove(), 6000);
}

function reasonText(r, name) {
  if (!r) return null;
  if (r.kind === "finished") return `${name} has finished all ${r.videos} video${r.videos === 1 ? "" : "s"}.`;
  if (r.kind === "too_long") return `Every video is over ${r.shortest_min} min. ${name}'s daily limit is ${r.limit_min} min.`;
  return null;
}

// `match` keeps only the channels the Library's search box asks for.
function unwatchedView(nw, chans, who, redraw, match = () => true) {
  const list = unwatchedFor(nw, who).filter(match);
  const byId = new Map(chans.map((c) => [c.id, c]));
  const drop = (ch) => { nw.channels = nw.channels.filter((x) => x !== ch); redraw(); };
  const putBack = (ch) => {
    if (!nw.channels.includes(ch)) nw.channels.push(ch);
    nw.channels.sort((a, b) => b.days - a.days || a.title.localeCompare(b.title));
    redraw();
  };

  const card = (ch) => {
    const kids = ch.kids.filter((k) => !who || k.profile_id === who);
    const stale = ch.kids.filter((k) => k.stale);
    const fresh = ch.kids.filter((k) => !k.stale);
    const pids = (byId.get(ch.id) || { profile_ids: [] }).profile_ids;
    const local = ch.source === "local";
    const pic = local ? chanAvatar(ch.external_id, ch.thumb_url, ch.title, "nw__pic") : plexPoster(ch.external_id, ch.title, "poster--round nw__pic");
    const meta = [local ? null : "Plex", ch.sub_id ? (ch.sub_active ? "Subscribed" : "Downloads paused") : null,
      `${ch.videos} video${ch.videos === 1 ? "" : "s"}`, local && ch.bytes ? gbText(ch.bytes) : null].filter(Boolean).join(" · ");
    const acts = h("div", { class: "nw__actions" });
    const btn = (label, cls, fn) => acts.append(h("button", { class: "kt-btn kt-btn--sm " + cls, type: "button", onclick: (e) => run(() => fn(e.currentTarget)) }, label));

    if (ch.sub_id && ch.sub_active) btn("Pause downloads", "kt-btn--primary", async (b) => {
      busy(b);
      await api(`/subscriptions/${ch.sub_id}`, { method: "PATCH", body: { active: false } });
      ch.sub_active = false;
      redraw();
      undoToast(`Downloads paused for ${ch.title}. Its videos stay.`, async () => {
        await api(`/subscriptions/${ch.sub_id}`, { method: "PATCH", body: { active: true } });
        ch.sub_active = true;
        redraw();
      });
    });
    // One boy still watches it: take it away from the other instead of deleting it.
    if (fresh.length) for (const k of stale.filter((k) => pids.includes(k.profile_id))) btn(`Take away from ${kidName(k.profile_id)}`, "", async (b) => {
      busy(b);
      await api(`/channels/${ch.id}`, { method: "PATCH", body: { profile_ids: pids.filter((p) => p !== k.profile_id) } });
      drop(ch);
      undoToast(`${kidName(k.profile_id)} no longer sees ${ch.title}.`, async () => {
        await api(`/channels/${ch.id}`, { method: "PATCH", body: { profile_ids: pids } });
        putBack(ch);
      });
    });
    btn("Rest 30 days", "", async (b) => {
      busy(b);
      const until = new Date();
      until.setDate(until.getDate() + 30);
      await api(`/channels/${ch.id}`, { method: "PATCH", body: { rested_until: localDay(until) } });
      drop(ch);
      undoToast(`${ch.title} is resting until ${until.toLocaleDateString()}.`, async () => {
        await api(`/channels/${ch.id}`, { method: "PATCH", body: { rested_until: "" } });
        putBack(ch);
      });
    });
    if (local) btn(ch.bytes ? `Delete · frees ${gbText(ch.bytes)}` : "Delete", "kt-btn--danger", async (b) => {
      // Two taps, the second says exactly what goes. This one can't be undone.
      if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = `Tap again: delete ${ch.title} and its videos`; return; }
      busy(b);
      const r = await api(`/channels/${ch.id}`, { method: "DELETE" });
      drop(ch);
      toast(`${ch.title} is gone: ${r.videos} video${r.videos === 1 ? "" : "s"} deleted.`);
      kickActivity();
    });
    else btn("Stop allowing", "kt-btn--danger", async (b) => {
      busy(b);
      await api(`/plex/containers/${ch.id}`, { method: "DELETE" });
      drop(ch);
      toast(`${ch.title} removed. Plex keeps the files.`);
    });
    btn("Keep it", "kt-btn--quiet nw__keep", async (b) => {
      busy(b);
      await api(`/unwatched/${ch.id}/keep`, { method: "POST" });
      drop(ch);
      undoToast(`Keeping ${ch.title}. Off this list for 90 days.`, async () => {
        await api(`/unwatched/${ch.id}/keep`, { method: "DELETE" });
        putBack(ch);
      });
    });

    const shownStale = kids.filter((k) => k.stale);
    const top = Math.max(...shownStale.map((k) => k.days));
    const onlyNever = shownStale.every((k) => k.never);
    return h("article", { class: "nw" },
      h("div", { class: "nw__head" },
        h("a", { href: `#channel/${ch.id}`, class: "linkish", "aria-label": `Open ${ch.title}` }, pic),
        h("div", { class: "nw__text" }, h("a", { class: "nw__title linkish", href: `#channel/${ch.id}` }, ch.title), h("div", { class: "kt-muted" }, meta)),
        h("div", { class: "nw__since" }, `${top} d`, h("small", {}, onlyNever ? "since added" : "unwatched"))),
      h("div", { class: "nw__who" }, kids.map((k) => {
        const p = profiles.find((x) => x.id === k.profile_id) || { name: "?" };
        const why = reasonText(k.reason, p.name);
        return [
          h("div", { class: "nw__kid" }, profileAvatar(p, "kt-avatar--xs"), h("span", { class: "nw__name" }, p.name),
            h("span", { class: k.stale ? "nw__last nw__last--stale" : "nw__last" },
              k.never ? ["Never watched", h("span", { class: "kt-muted" }, ` · in colors ${k.days} day${k.days === 1 ? "" : "s"}`)] : `Last watched ${ago(k.last_played)}`),
            k.stale ? null : h("span", { class: "kt-tag kt-tag--ok nw__tag" }, "Still watching")),
          why ? h("div", { class: "nw__why" }, h("span", { class: "kt-tag kt-tag--warn" }, `Why, maybe: ${why}`)) : null,
        ];
      })),
      ch.sub_id && ch.sub_active && ch.new_since
        ? h("div", { class: "kt-muted" }, `Still downloading: ${ch.new_since} new video${ch.new_since === 1 ? "" : "s"} since anyone last watched.`) : null,
      acts);
  };

  const empty = nw.empty.filter((ch) => (!who || ch.profile_ids.includes(who)) && match(ch));
  return [
    h("p", { class: "nw-lead" }, `Channels ${who ? kidName(who) : "a boy"} can watch but hasn't started in ${nw.days} day${nw.days === 1 ? "" : "s"}, longest first. `,
      h("a", { href: "#settings" }, "Change the days")),
    list.length ? h("div", { class: "nw-list" }, list.map(card))
      : h("div", { class: "empty" }, who ? `Every channel ${kidName(who)} can watch has been started in the last ${nw.days} days.`
        : `Every channel has been watched in the last ${nw.days} days.`),
    empty.length ? [
      h("h2", { class: "kt-label" }, "Nothing to play"),
      h("p", { class: "nw-lead" }, "Assigned, but no video is ready to watch. This is about downloads or approval, not the boys."),
      h("div", { class: "kt-list" }, empty.map((ch) => h("a", { class: "kt-list__row", href: `#channel/${ch.id}` },
        ch.source === "local" ? chanAvatar(ch.external_id, ch.thumb_url, ch.title) : plexPoster(ch.external_id, ch.title, "poster--sm"),
        h("span", { class: "kt-list__text" }, h("strong", {}, ch.title),
          h("span", { class: "kt-muted" }, [`For ${namesOf(ch.profile_ids)}`, ch.failed ? `${ch.failed} failed` : null,
            ch.pending ? `${ch.pending} downloading` : null, ch.waiting ? `${ch.waiting} waiting for your yes` : null, "0 ready"].filter(Boolean).join(" · "))),
        h("span", { class: "kt-list__value" }, "›"))))] : null,
  ];
}

async function viewLibrary() {
  const [chans, nw] = await Promise.all([api("/channels"), api("/unwatched").catch(() => null)]);
  Object.assign(libSel, { on: false, allKey: "" });
  libSel.sees.clear();
  if (libState.view === "unwatched" && !nw) libState.view = "channels";
  if (libState.who && libState.who !== "none" && !profiles.some((p) => p.id === libState.who)) libState.who = 0;
  const kids = profiles.filter((p) => p.kind === "child");
  const box = h("div", { class: "kt-stack", style: "gap:16px" });
  const head = h("div", { class: "lib-head", hidden: true });
  const who = h("div", { class: "kt-row" });
  const view = h("div", { class: "seg", role: "group", "aria-label": "Show" });
  const bar = h("div", { class: "selbar", role: "region", "aria-label": "Selected", hidden: true });
  // A to Z, ignoring case and a leading "The" (2026-11-24).
  const sortName = (t) => t.replace(/^the\s+/i, "");
  const inLibrary = chans.filter((c) => c.approved > 0 || c.sub_id || c.profile_ids.length)
    .sort((a, b) => sortName(a.title).localeCompare(sortName(b.title), undefined, { sensitivity: "base", numeric: true }));
  const onlyWaiting = chans.filter((c) => !inLibrary.includes(c) && c.waiting).length;
  // `total`: how many videos the filters match. `everyone`: how many match with nobody's name on, asked for only
  // when a boy's own list comes back empty. `pending`: words were typed and the server has not answered for them.
  let videos = [], total = null, everyone = null, failed = false, pending = false, seq = 0, typing = null, applying = false;

  // ---- what the filters ask for (ADR 0046) ----------------------------------------------------------------------
  const qText = () => libState.q.trim();
  const words = () => searchWords(libState.q);
  const searching = () => words().length > 0;
  const matchTitle = (t) => { const l = t.toLowerCase(); return words().every((w) => l.includes(w)); };
  const whoName = () => (libState.who && libState.who !== "none" ? kidName(libState.who) : "");
  const whoHas = (c) => (libState.who === "none" ? !c.seen_by.length : !libState.who || c.seen_by.includes(libState.who));
  const shownChans = () => inLibrary.filter((c) => whoHas(c) && matchTitle(c.title));
  const nwWho = () => (libState.who === "none" ? 0 : libState.who);
  const nwMatch = (ch) => matchTitle(ch.title);
  const listKey = () => [libState.view, libState.who, words().join(" ")].join("|");
  const itemsUrl = (extra, w = libState.who) => "/items?approval=approved&order=title" + (searching() ? `&q=${encodeURIComponent(words().join(" "))}` : "")
    + (w === "none" ? "&nobody=true" : w ? `&profile_id=${w}` : "") + extra;

  // Asks the server for what the filters now need: this page of videos, or only how many match while channels are
  // on show. One page at a time, numbered (the owner: pages, not "Show more"). An answer that comes back after a
  // newer question is dropped.
  const refresh = async ({ reset = true, quiet = false, drawn = false } = {}) => {
    const my = ++seq;
    clearTimeout(typing);
    if (reset) libState.page = 1;
    const inVideos = libState.view === "videos";
    if (!inVideos) {  // channels are all here already: show them at once, the video count follows
      pending = searching();
      if (!pending) { total = everyone = null; failed = false; }
      if (!drawn) draw();
      if (!pending) return;
    }
    const slow = quiet || !inVideos ? null : setTimeout(() => { if (my === seq) drawLoading(); }, 150);
    try {
      const r = await api(itemsUrl(inVideos ? `&total=true&limit=${PAGE}&offset=${(libState.page - 1) * PAGE}` : "&total=true&limit=1"));
      const all = searching() && libState.who && !r.total && !shownChans().length ? (await api(itemsUrl("&total=true&limit=1", 0))).total : null;
      if (my !== seq) return;
      if (inVideos && !r.items.length && r.total && libState.page > 1) {  // the page asked for is past the end now
        libState.page = Math.ceil(r.total / PAGE);
        return refresh({ reset: false, quiet });
      }
      if (inVideos) videos = r.items;
      total = r.total; everyone = all; failed = false;
    } catch (e) {
      if (my !== seq) return;
      failed = inVideos;
      if (!inVideos) total = everyone = null;
    } finally { clearTimeout(slow); }
    pending = false;
    if (inVideos || !shownChans().length) draw(); else drawFilters();  // a full channel grid is not drawn twice
  };
  const onType = (text) => {
    libState.q = text;
    seq++;  // an answer on its way is for the old words
    pending = searching();
    if (libState.view !== "videos") { total = everyone = null; draw(); }  // channels narrow at once; they are all here
    clearTimeout(typing);
    typing = setTimeout(() => run(() => refresh({ drawn: libState.view !== "videos" })), 250);
  };
  const setView = (v) => {
    if (v === "unwatched" && libState.who === "none") libState.who = 0;
    if (libSel.on && v !== libState.view) {  // a selection is of videos or of channels, never both
      libSel.sees.clear();
      libSel.allKey = "";
      if (v === "unwatched") libSel.on = false; else libSel.kind = v;
    }
    libState.view = v;
    drawFilters();
    if (v === "videos") drawLoading();
    run(refresh);
  };
  const setWho = (id) => { libState.who = id; drawFilters(); run(refresh); };

  // ---- select mode: pick, then say who can see them --------------------------------------------------------------
  const startSelect = () => { Object.assign(libSel, { on: true, kind: libState.view === "videos" ? "videos" : "channels", allKey: "" }); libSel.sees.clear(); drawBody(); };
  const stopSelect = () => { Object.assign(libSel, { on: false, allKey: "" }); libSel.sees.clear(); drawBody(); run(() => refresh({ reset: false, quiet: true })); };
  const clearPicked = () => { libSel.sees.clear(); libSel.allKey = ""; drawBody(); };
  const pick = (id, seesNow, el) => {
    const on = !libSel.sees.has(id);
    if (on) libSel.sees.set(id, seesNow); else { libSel.sees.delete(id); libSel.allKey = ""; }
    el.classList.toggle("is-picked", on);
    el.setAttribute("aria-pressed", String(on));
    libSel.kind === "videos" ? drawHead(total, "video") : drawHead(shownChans().length, "channel");
    drawBar();
  };
  // Every video or channel the filters match, not just the ones on this page.
  const selectAll = (btn) => run(async () => {
    const key = listKey();
    if (libSel.kind === "channels") for (const c of shownChans()) libSel.sees.set(c.id, c.profile_ids);
    else {
      busy(btn);
      let r;
      try { r = await api(itemsUrl("&light=true")); } finally { busy(btn, false); }
      if (key !== listKey() || !libSel.on) return;
      for (const x of r.items) libSel.sees.set(x.id, x.profile_ids);
      if (r.items.length < r.total) toast(`Selected the first ${r.items.length}. That is the most at one time.`);
    }
    libSel.allKey = key;
    drawBody();
  });
  // One tap on a name gives everything picked to that boy, or takes it all away. The server does it in one go, so
  // it is all or nothing, and hands back what was there for Undo.
  const apply = async (p, give) => {
    const ids = [...libSel.sees.keys()], kind = libSel.kind, noun = kind === "videos" ? "video" : "channel";
    if (applying) return;
    if (!ids.length) return toast(`Pick some ${noun}s first.`);
    const named = kind === "videos" ? { item_ids: ids, container_ids: [] } : { item_ids: [], container_ids: ids };
    const things = ids.length === 1 ? `this ${noun}` : libSel.allKey === listKey() ? `all ${ids.length}${kind === "channels" ? " channels" : ""}` : `these ${ids.length} ${noun}s`;
    applying = true;
    drawBar();
    let res;
    try {
      res = await api("/assign/bulk", { method: "POST", body: { profile_id: p.id, on: give, ...named } });
    } catch (e) {
      return toast("Couldn't change them. Nothing was changed.", true);
    } finally { applying = false; drawBar(); }
    // The copies on this page, brought in step without asking again; the cards stay where they are.
    const flip = (l) => (give ? [...new Set([...l, p.id])] : l.filter((x) => x !== p.id));
    const picked = new Set(ids);
    const old = { sees: new Map(libSel.sees), chans: kind === "channels" ? chans.filter((c) => picked.has(c.id)).map((c) => [c, c.profile_ids, c.seen_by]) : [] };
    for (const id of ids) libSel.sees.set(id, flip(libSel.sees.get(id)));
    for (const v of videos) if (kind === "videos" && picked.has(v.id)) v.profile_ids = flip(v.profile_ids);
    for (const [c] of old.chans) { c.profile_ids = flip(c.profile_ids); c.seen_by = flip(c.seen_by); }
    drawBody();
    undoToast(give ? `${p.name} can now see ${things}.` : `${p.name} can't see ${things} now.`, async () => {
      await api("/assign/restore", { method: "POST", body: { profile_id: p.id, ...named, before: res.before } });
      if (libSel.on && libSel.kind === kind) for (const [id, was] of old.sees) if (libSel.sees.has(id)) libSel.sees.set(id, was);
      for (const [c, mine, seen] of old.chans) { c.profile_ids = mine; c.seen_by = seen; }
      toast("Put back as it was.");
      await refresh({ reset: false, quiet: true });
    });
  };

  // ---- drawing ---------------------------------------------------------------------------------------------------
  const also = (too = true) => h("a", { class: "lib-also", href: "#find/" + encodeURIComponent(qText()) },
    isLink(libState.q) ? "Read this link on YouTube →" : `Search YouTube and Plex for “${qText()}”${too ? " too" : ""} →`);
  const emptyState = (title, line, ...acts) => h("div", { class: "empty-state" }, h("h2", { class: "h-display" }, title),
    line ? h("p", { style: "margin:0" }, line) : null, acts);

  // Nothing to show. While searching it says where the words do match: the other view, or under Everyone.
  const empty = (kind, shown) => {
    const q = qText(), w = libState.who, none = w === "none", name = whoName();
    if (!searching()) return h("div", { class: "empty" }, kind === "videos"
      ? (none ? "Every approved video is for someone." : w ? `No approved videos for ${name} yet.` : "No approved videos yet.")
      : (none ? "Every channel is for someone." : w ? `Nothing for ${name} yet. Open a channel and choose who can see it.` : "No channels yet."));
    const elsewhere = () => h("a", { class: "kt-btn kt-btn--primary", href: "#find/" + encodeURIComponent(q) }, "Search YouTube and Plex");
    const other = kind === "videos" ? shown.length : total || 0;
    if (other) {
      const [noun, to] = kind === "videos" ? ["channel", "channels"] : ["video", "videos"];
      const tail = none ? " nobody can see yet" : w ? ` for ${name}` : " in your library";
      return emptyState(kind === "videos" ? "No video matches" : "No channel is called that",
        `${plural(other, noun)}${tail} ${other === 1 ? "matches" : "match"} “${q}”.`,
        h("button", { class: "kt-btn kt-btn--primary", type: "button", onclick: () => setView(to) }, other === 1 ? `Show the ${noun}` : `Show the ${other} ${noun}s`),
        also(false));
    }
    const allChans = inLibrary.filter((c) => matchTitle(c.title)).length, allVideos = everyone || 0;
    if (w && allChans + allVideos) {
      const found = [allVideos ? plural(allVideos, "video") : null, allChans ? plural(allChans, "channel") : null].filter(Boolean).join(" and ");
      return emptyState(none ? `Everything that matches “${q}” is for someone` : `Nothing for ${name} matches “${q}”`,
        `${found} ${allChans + allVideos === 1 ? "matches" : "match"} under Everyone.`,
        h("div", { class: "kt-row", style: "justify-content:center" },
          h("button", { class: "kt-btn", type: "button", onclick: () => setWho(0) }, "Look under Everyone"), elsewhere()));
    }
    return emptyState(`Nothing in your library matches “${q}”`, "It may be on YouTube or in Plex.", elsewhere());
  };

  // The line above the list: how many, and the one action on them (Select, Select all, Clear).
  const drawHead = (count, noun) => {
    head.hidden = !count;
    if (!count) return;
    const q = qText(), btn = (label, onclick) => h("button", { class: "kt-btn kt-btn--sm", type: "button", onclick }, label);
    let text, act;
    if (!libSel.on) {
      const tail = libState.who === "none" ? " nobody can see yet" : libState.who ? ` for ${whoName()}` : "";
      text = h("span", {}, h("strong", {}, plural(count, noun)), tail, searching() ? ` ${count === 1 ? "matches" : "match"} “${q}”` : "");
      act = btn("Select", startSelect);
    } else if (libSel.allKey === listKey()) {
      text = h("strong", {}, count === 1 ? "1 selected" : `All ${count} selected`);
      act = btn("Clear", clearPicked);
    } else {
      text = h("strong", {}, `Tap ${noun}s to pick them`);
      act = btn(count === 1 ? "Select it" : `Select all ${count}`, (e) => selectAll(e.currentTarget));
    }
    fill(head, h("div", { class: "lib-sum" }, text, act), q ? also() : null);
  };

  // The bar that stands in for the bottom bar while selecting: how many, Done, and a chip for each profile.
  const drawBar = () => {
    const on = libSel.on && box.isConnected;
    document.body.classList.toggle("selecting", on);
    bar.hidden = !on;
    if (!on) return;
    const n = libSel.sees.size, ofChans = libSel.kind === "channels";
    fill(bar,
      h("span", { class: "selbar__count", "aria-live": "polite" }, !n ? "Nothing selected yet" : ofChans ? `${plural(n, "channel")} selected` : `${n} selected`),
      h("button", { class: "kt-btn kt-btn--sm selbar__done", type: "button", onclick: stopSelect }, "Done"),
      h("div", { class: "selbar__who" }, h("span", { class: "kt-muted" }, n === 1 ? "Who can see it" : "Who can see them"), profiles.map((p) => {
        let have = 0;
        for (const s of libSel.sees.values()) if (s.includes(p.id)) have++;
        const pressed = n && have === n ? "true" : have ? "mixed" : "false";
        return h("button", { class: "kt-chip", type: "button", "aria-pressed": pressed, disabled: applying,
          onclick: () => run(() => apply(p, pressed !== "true")) }, pressed === "mixed" ? `${p.name} · ${have} of ${n}` : p.name);
      })));
    document.body.style.setProperty("--selbar-h", `${bar.offsetHeight}px`);  // the page and the toast keep clear of it
  };

  const drawFilters = () => {
    const chip = (id, name) => h("button", { class: "kt-chip", type: "button", "aria-pressed": libState.who === id ? "true" : "false", onclick: () => setWho(id) }, name);
    fill(who, chip(0, "Everyone"), kids.map((p) => chip(p.id, p.name)), libState.view === "unwatched" ? null : chip("none", "Nobody yet"));
    const s = searching();
    const nwCount = nw ? unwatchedFor(nw, nwWho()).filter(nwMatch).length : 0;
    // While searching, the two views say how many they hold, so the other one is never a blind tap.
    const seg = (v, label, count, extra) => h("button", { type: "button", "aria-pressed": libState.view === v ? "true" : "false", onclick: () => setView(v) },
      count == null ? label : `${label} ${count}`, extra);
    fill(view, seg("channels", "Channels", s ? shownChans().length : null), seg("videos", "Videos", s && !pending ? total : null),
      nw ? seg("unwatched", "Not watched lately", null, nwCount ? h("span", { class: "nw-count", "aria-label": `${nwCount} channels` }, String(nwCount)) : null) : null);
  };

  const drawLoading = () => {
    if (!box.isConnected) return;
    head.hidden = true;
    fill(box, loadingLine(searching() ? `Looking in your library for “${qText()}”…` : "Getting your videos…"), skelGrid(4));
  };

  const drawBody = () => {
    if (!box.isConnected) return;
    const shown = shownChans(), sel = libSel.on;
    if (failed) {
      head.hidden = true;
      fill(box, h("div", { class: "kt-banner kt-banner--warn" }, h("span", {}, "Couldn't read your library just now."),
        h("button", { class: "kt-btn kt-btn--sm", type: "button", onclick: () => run(refresh) }, "Try again")));
    } else if (libState.view === "unwatched") {
      head.hidden = true;
      const any = unwatchedFor(nw, nwWho()).some(nwMatch) || nw.empty.some(nwMatch);
      fill(box, searching() && !any ? h("div", { class: "empty" }, `No channel on this list is called “${qText()}”.`)
        : unwatchedView(nw, chans, nwWho(), draw, nwMatch));
    } else if (libState.view === "videos") {
      drawHead(videos.length ? total : 0, "video");
      for (const it of videos) if (libSel.sees.has(it.id)) libSel.sees.set(it.id, it.profile_ids);  // the newest answer wins
      fill(box, videos.length ? h("div", { class: "kt-grid" }, videos.map((it) => (sel
        ? pickVideoCard(it, libSel.sees.has(it.id), (el) => pick(it.id, it.profile_ids, el)) : videoCard(it)))) : empty("videos", shown),
        videos.length ? pager(libState.page, Math.ceil(total / PAGE), (n) => run(async () => { libState.page = n; await refresh({ reset: false }); box.scrollIntoView({ block: "start" }); })) : null);
    } else if (!shown.length && pending) {
      head.hidden = true;
      fill(box, loadingLine(`Looking in your library for “${qText()}”…`));
    } else {
      drawHead(shown.length, "channel");
      fill(box, shown.length ? h("div", { class: "chan-grid" }, shown.map((c) => (sel
        ? pickChannelCard(c, libSel.sees.has(c.id), (el) => pick(c.id, c.profile_ids, el)) : channelCard(c)))) : empty("channels", shown));
    }
    drawBar();
  };
  const draw = () => { drawFilters(); drawBody(); };

  const addBtn = moreWays();
  if (!chans.length) {
    return screen(wordmark(), { action: addBtn, search: searchForm() },
      h("div", { class: "empty-state" },
        h("h2", { class: "h-display" }, "Nothing here yet"),
        h("p", { style: "margin:0" }, "Search for a channel or video above, or bring in what the boys already watch."),
        h("div", { class: "kt-row", style: "justify-content:center" },
          h("a", { class: "kt-btn kt-btn--primary", href: "#import" }, "Import from YouTube Kids"),
          h("a", { class: "kt-btn", href: "#plex" }, "Browse Plex"))));
  }
  screen(wordmark(), { action: addBtn, search: searchForm(libState.q, { onType }) },
    h("div", { class: "kt-row lib-filters" }, who, view),
    head,
    box,
    onlyWaiting ? h("a", { class: "kt-banner linkish", href: "#approve" }, h("span", {}, h("strong", {}, `${onlyWaiting} more channel${onlyWaiting > 1 ? "s have" : " has"} videos waiting for your yes. `), "Open Approve →")) : null,
    bar);
  drawFilters();
  await refresh({ reset: false });
}

// ---- Search results: your library, Plex and YouTube together ------------------------------------------------------

const findCache = { q: "", yt: null };

function plexCard(m, allowed, after) {
  const isOn = allowed.has(m.rating_key);
  return h("div", { class: "poster-card" },
    plexPoster(m.rating_key, m.title),
    h("div", { class: "poster-card__title", title: m.title }, m.title),
    h("div", { class: "kt-muted poster-card__meta" }, [m.type === "collection" ? "Collection" : m.year, m.rating,
      m.count ? `${m.count} ${m.type === "show" ? "episodes" : "items"}` : null].filter(Boolean).join(" · ")),
    isOn ? h("span", { class: "kt-tag kt-tag--ok", style: "align-self:flex-start" }, "Allowed")
      : h("button", { class: "kt-btn kt-btn--quiet poster-card__btn", type: "button", onclick: (e) => run(async () => {
          const ids = forIds();
          busy(e.currentTarget);
          await api("/plex/allow", { method: "POST", body: { rating_key: m.rating_key, profile_ids: ids } });
          allowed.add(m.rating_key);
          toast(`Allowed ${m.title} for ${namesOf(ids)}.`);
          after();
        }) }, "Allow"));
}

async function viewFind(q) {
  const link = /^https?:\/\//i.test(q);
  const lib = h("div", { class: "kt-stack", style: "gap:12px" });
  const plx = h("div", { class: "kt-stack", style: "gap:12px" });
  const yt = h("div", { class: "kt-stack", style: "gap:16px" });
  screen("Search", { back: "library" }, searchForm(q), forRow(), lib, plx, yt);

  if (link) {
    fill(yt, loadingLine("Reading that link on YouTube…"), skelChannel());
    return run(async () => drawListing(yt, await api("/look", { method: "POST", body: { url: q } }))).finally(() => { if (yt.querySelector(".loading-line")) fill(yt); });
  }

  // 1. Your library: straight away.
  run(async () => {
    const [chans, found, all] = await Promise.all([api("/channels"), api("/items?limit=12&total=true&q=" + encodeURIComponent(q)),
      api("/items?approval=approved&limit=1&total=true&q=" + encodeURIComponent(q))]);
    const items = found.items;
    const words = searchWords(q);
    const hits = chans.filter((c) => { const t = c.title.toLowerCase(); return words.every((w) => t.includes(w)); });
    // More than fit here: the Library shows them all, narrowed to the same words, where they can be selected.
    const more = all.total > items.filter((it) => it.approval === "approved").length
      ? h("a", { class: "lib-also", href: "#library", onclick: () => Object.assign(libState, { q, view: "videos", who: 0, page: 1 }) },
        `All ${all.total} approved videos that match, in the Library →`) : null;
    const state = (it) => (it.approval === "waiting" ? h("span", { class: "kt-tag kt-tag--warn" }, "Waiting in Approve")
      : it.approval === "hidden" ? h("span", { class: "kt-tag" }, "Hidden") : it.status !== "ready" ? h("span", { class: "kt-tag" }, "Downloading") : null);
    fill(lib, h("h2", { class: "kt-label" }, "In your library"),
      hits.length || items.length ? [
        hits.length ? h("div", { class: "chan-grid" }, hits.map(channelCard)) : null,
        items.length ? h("div", { class: "vgrid" }, items.map((it) => videoRow(it, { onOpen: () => go(`video/${it.id}`), right: state(it) }))) : null,
        more]
        : h("div", { class: "kt-muted" }, "Nothing you already have matches."));
  });
  // 2. Plex: quick, and only if it is connected.
  run(async () => {
    const st = await api("/plex").catch(() => ({ connected: false }));
    if (!st.connected) return;
    const allowed = new Set((st.allowed || []).map((a) => a.external_id));
    const found = await api("/plex/search?q=" + encodeURIComponent(q));
    const draw = () => fill(plx, h("h2", { class: "kt-label" }, "In Plex"),
      found.length ? h("div", { class: "poster-grid" }, found.slice(0, 18).map((m) => plexCard(m, allowed, draw))) : h("div", { class: "kt-muted" }, "Nothing in Plex matches."));
    draw();
  });
  // 3. YouTube: a few seconds. Kept, so coming back from a video does not search again.
  // "Show more" asks for the top 15 more than last time and keeps the videos not shown yet: YouTube reshuffles
  // between two searches, so "results 16 to 30" repeated about half of the first 15. Whether there are more is
  // judged by YouTube filling the whole top, not by how many were new.
  const PAGE = 15;
  const drawYt = () => {
    const c = findCache;
    fill(yt, h("h2", { class: "kt-label" }, "On YouTube"));
    const box = h("div", { class: "kt-stack", style: "gap:16px" });
    yt.append(box);
    drawResults(box, c.yt);
    if (c.more && c.yt.length) yt.append(h("button", { class: "kt-btn", type: "button", style: "align-self:center", onclick: (e) => run(async () => {
      const btn = e.currentTarget;
      busy(btn);
      btn.textContent = "Looking for more…";
      try {
        const want = c.asked + PAGE;
        const top = await api(`/search?q=${encodeURIComponent(q)}&limit=${want}`);
        const have = new Set(c.yt.map((v) => v.external_id));
        c.yt = c.yt.concat(top.filter((v) => !have.has(v.external_id)));
        c.asked = want;
        c.more = top.length === want && want < 300;
      } finally { busy(btn, false); }
      if (location.hash === "#find/" + encodeURIComponent(q)) { const y = window.scrollY; drawYt(); window.scrollTo(0, y); }
    }) }, "Show more from YouTube"));
    else if (c.yt.length >= PAGE) yt.append(h("div", { class: "kt-muted", style: "text-align:center" }, "That's all YouTube shows for this search."));
  };
  if (findCache.q === q && findCache.yt) return drawYt();
  fill(yt, h("h2", { class: "kt-label" }, "On YouTube"), loadingLine(`Searching YouTube for “${q}”…`), h("div", { class: "vgrid" }, skelRows(4)));
  run(async () => {
    const videos = await api("/search?q=" + encodeURIComponent(q));
    Object.assign(findCache, { q, yt: videos, asked: PAGE, more: videos.length === PAGE });
    if (location.hash === "#find/" + encodeURIComponent(q)) drawYt();
  }).finally(() => { if (yt.querySelector(".loading-line")) fill(yt, h("h2", { class: "kt-label" }, "On YouTube"), h("div", { class: "kt-muted" }, "YouTube didn't answer. Try again.")); });
}

function drawResults(el, videos) {
  if (!videos.length) return fill(el, h("div", { class: "kt-muted" }, "Nothing found on YouTube."));
  const chans = [];
  const seen = new Set();
  for (const v of videos) if (v.channel_id && !seen.has(v.channel_id)) { seen.add(v.channel_id); chans.push(v); }
  fill(el,
    chans.length ? h("nav", { class: "kt-strip", "aria-label": "Channels in these results" }, chans.slice(0, 8).map((v) => {
      const ch = chanOf(v);
      if (!ch.id) chanHints.set(ch.ext, ch.title);
      return h("a", { href: chanHref(ch) }, chanPic(ch, "kt-avatar--lg"), v.channel_title, ch.id ? h("span", { class: "strip-mark" }, "In library") : null);
    })) : null,
    chans.length ? h("div", { class: "kt-muted", style: "margin-top:-8px" }, "Tap a channel to see its videos.") : null,
    h("div", { class: "vgrid" }, videos.map((v) => videoRow(v, { right: addButtons(v) }))));
  watchPictures(el);
}

function drawListing(el, l) {
  const head = l.is_channel
    ? h("div", { class: "panel" },
        h("div", { class: "kt-channel" }, chanAvatar(l.channel_pic ? l.channel_id : "", l.avatar_url, l.title, "kt-avatar--lg"),
          h("div", { class: "kt-video__body" }, h("div", { class: "kt-video__title" }, l.title), h("div", { class: "kt-muted" }, `${l.videos.length} recent videos`))),
        h("a", { class: "kt-btn kt-btn--primary", href: "#subscribe/" + encodeURIComponent(l.url), style: "align-self:flex-start" }, "Subscribe to this channel"))
    : l.kind === "list" ? h("h2", { class: "kt-label" }, l.title || "Playlist") : null;
  const left = l.videos.filter((v) => !v.in_library);
  const addAll = l.kind === "list" && left.length
    ? h("button", { class: "kt-btn", type: "button", style: "align-self:flex-start", onclick: (e) => run(async () => {
        const ids = forIds();
        if (!ids.length) throw new Error("Choose who it's for first, at the top.");
        busy(e.currentTarget);
        const r = await api("/add", { method: "POST", body: { urls: left.map((v) => v.url), approve: true, profile_ids: ids } });
        toast(`Added ${r.added.length} videos for ${namesOf(ids)}. They download one at a time.`);
        kickActivity();
        l.videos.forEach((v) => (v.in_library = true));
        drawListing(el, l);
      }) }, `Add all ${left.length}`)
    : null;
  fill(el, head, addAll, h("div", { class: "vgrid" }, l.videos.map((v) => videoRow(v, { right: addButtons(v) }))));
}

// ---- Add: every way to bring something in, in one list --------------------------------------------------------------

// "More ways" (2026-11-24): the Library's search bar is the one way to search and add; the other ways to bring
// things in sit in this small menu instead of an Add page that repeated the search bar.
function moreWays() {
  const menu = h("div", { class: "more-ways__menu", role: "menu" });
  const d = h("details", { class: "more-ways" }, h("summary", { class: "kt-btn kt-btn--primary" }, icon("plus"), "More ways"), menu);
  const item = (title, sub, hash) => h("a", { class: "more-ways__item", role: "menuitem", href: "#" + hash, onclick: () => d.removeAttribute("open") },
    h("span", {}, title), sub ? h("span", { class: "kt-muted" }, sub) : null);
  const draw = (plex = {}, ai = {}, open = {}) => fill(menu,
    item("Import from YouTube Kids", open.state === "review" ? "Ready to review" : open.id ? "In progress" : "Links, a Takeout file or a playlist",
      open.state === "review" ? `import/${open.id}` : "import"),
    item("Browse Plex", plex.connected ? `${(plex.allowed || []).length} allowed` : "Connect Plex first, in Settings", plex.connected ? "plex" : "plex-connect"),
    item("Ideas from the AI", ai.enabled ? (ai.new_suggestions ? `${ai.new_suggestions} new` : "None yet") : "Off. Turn it on in Settings › AI", ai.enabled ? "ideas" : "ai"));
  draw();
  d.addEventListener("toggle", () => {
    if (d.open) Promise.all([api("/plex").catch(() => ({})), api("/ai").catch(() => ({})), api("/imports/open").catch(() => ({}))])
      .then(([plex, ai, open]) => draw(plex, ai, open));
  });
  return d;
}
// A click anywhere else closes an open "More ways" menu.
document.addEventListener("click", (e) => {
  for (const d of document.querySelectorAll("details.more-ways[open]")) if (!d.contains(e.target)) d.removeAttribute("open");
});

async function viewSubscribe(url, subId) {
  let sub = null, info = null;
  if (subId) {
    const ch = await api(`/channels/${subId}`);
    sub = ch.subscription;
    info = { title: ch.channel.title, avatar_url: ch.channel.thumb_url, channel_id: ch.channel.source === "local" ? ch.channel.external_id : "", url: ch.channel.url, profile_ids: ch.profile_ids, trusted: !!ch.channel.trusted };
  } else {
    screen("Subscribe", { back: "library" }, skelChannel(), loadingLine("Reading the channel on YouTube…"), skelRows(3));
    const l = await api("/look", { method: "POST", body: { url } });
    info = { title: l.title, avatar_url: l.avatar_url, channel_id: l.channel_id, url: l.url || url, videos: l.videos, profile_ids: profiles.filter((p) => p.kind === "child").map((p) => p.id), trusted: false };
  }
  const r = sub || { mode: "new", last_n: 10, min_s: 0, max_s: 0, skip_shorts: 1, skip_live: 1, title_must: "", title_not: "", check_hours: 6, daily_cap: 10, keep_mode: "all", keep_n: 30, keep_days: 60, active: 1 };
  let pids = info.profile_ids, trusted = info.trusted;
  const sel = (id, value, options) => h("select", { id, class: "kt-input" }, options.map(([v, t]) => h("option", { value: v, selected: String(v) === String(value) }, t)));
  const num = (id, value) => h("input", { id, class: "kt-input num", type: "number", min: 0, value });
  const f = {
    mode: sel("mode", r.mode, [["new", "New uploads only"], ["last", "The latest few"], ["all", "Everything"]]),
    last_n: num("last_n", r.last_n),
    min: num("min", Math.round(r.min_s / 60)),
    max: num("max", Math.round(r.max_s / 60)),
    title_not: h("input", { id: "title_not", class: "kt-input", value: r.title_not, placeholder: "unboxing, toy" }),
    title_must: h("input", { id: "title_must", class: "kt-input", value: r.title_must, placeholder: "" }),
    keep_mode: sel("keep_mode", r.keep_mode, [["all", "Everything"], ["last", "Only the latest"], ["watched", "Delete once both watched"]]),
    keep_n: num("keep_n", r.keep_n),
    keep_days: num("keep_days", r.keep_days),
    check_hours: num("check_hours", r.check_hours),
    daily_cap: num("daily_cap", r.daily_cap),
  };
  let shorts = !!r.skip_shorts, live = !!r.skip_live, active = r.active !== 0 && r.active !== false;
  const rules = () => ({
    mode: f.mode.value, last_n: +f.last_n.value || 10, min_s: (+f.min.value || 0) * 60, max_s: (+f.max.value || 0) * 60,
    skip_shorts: shorts, skip_live: live, title_must: f.title_must.value, title_not: f.title_not.value,
    check_hours: +f.check_hours.value || 6, daily_cap: +f.daily_cap.value || 10,
    keep_mode: f.keep_mode.value, keep_n: +f.keep_n.value || 30, keep_days: +f.keep_days.value || 60, active,
  });
  const strip = (info.videos || []).slice(0, 3);
  // Tap a thumbnail to watch it here before subscribing; tap it again to close (2026-11-24: they did nothing).
  const player = h("div", { class: "kt-stack sub-player", style: "gap:8px" });
  player.hidden = true;
  let playing = null;
  const playHere = (v) => {
    if (playing === v.external_id) { playing = null; player.hidden = true; fill(player); return; }
    playing = v.external_id;
    player.hidden = false;
    fill(player, preview(v.external_id),
      h("div", { class: "kt-row", style: "justify-content:space-between; flex-wrap:nowrap" },
        h("strong", { style: "min-width:0; overflow-wrap:anywhere" }, v.title),
        v.url ? h("a", { class: "kt-btn kt-btn--quiet", href: v.url, target: "_blank", rel: "noopener noreferrer" }, "YouTube ↗") : null));
  };
  const save = h("button", { class: "kt-btn kt-btn--primary kt-btn--wide", type: "button", onclick: (e) => run(async () => {
    busy(e.target);
    if (subId) {
      if (sub) await api(`/subscriptions/${sub.id}`, { method: "PUT", body: rules() });
      await api(`/channels/${subId}`, { method: "PATCH", body: { trusted, profile_ids: pids } });
      if (!sub) await api("/subscribe", { method: "POST", body: { url: info.url || "", container_id: +subId, rules: rules(), profile_ids: pids, trusted } });
      toast("Saved");
      go(`channel/${subId}`);
    } else {
      const res = await api("/subscribe", { method: "POST", body: { url: info.url, rules: rules(), profile_ids: pids, trusted } });
      toast(`Subscribed for ${namesOf(pids)}. New videos ${trusted ? "are approved on arrival" : "will wait in Approve"}.`);
      kickActivity();
      go(`channel/${res.container_id}`);
    }
  }).finally(() => busy(e.target, false)) }, subId && sub ? "Save" : "Subscribe");
  screen(subId && sub ? "Subscription" : "Subscribe", { back: subId ? `channel/${subId}` : "library" },
    h("div", { class: "kt-channel" }, chanAvatar(info.channel_id, info.avatar_url, info.title, "kt-avatar--lg"),
      h("div", { class: "kt-video__body" }, h("div", { class: "kt-video__title" }, info.title),
        info.url ? h("a", { class: "sub-url", href: info.url, target: "_blank", rel: "noopener noreferrer" }, info.url, " ↗") : null)),
    // At the top, where it is found (it used to sit under all the rules).
    subId && sub ? h("button", { class: "kt-btn kt-btn--danger", type: "button", style: "align-self:flex-start", onclick: () => run(async () => {
      const r = await api(`/subscriptions/${sub.id}`, { method: "DELETE" });
      toast(r.stopped ? `Unsubscribed. ${r.stopped} waiting download${r.stopped === 1 ? "" : "s"} stopped; downloaded videos stay.` : "Unsubscribed. Downloaded videos stay.");
      go(`channel/${subId}`);
    }) }, "Unsubscribe") : null,
    strip.length ? h("div", { class: "kt-row", style: "flex-wrap:nowrap; gap:6px" }, strip.map((v) =>
      h("button", { class: "sub-thumb", type: "button", "aria-label": `Watch ${v.title}`, title: v.title, onclick: () => playHere(v) },
        thumb(v.thumb_url || `https://i.ytimg.com/vi/${encodeURIComponent(v.external_id)}/mqdefault.jpg`, { time: v.duration_s })))) : null,
    strip.length ? player : null,
    h("h2", { class: "kt-label" }, "Who can see this channel"),
    profileChips(pids, (next) => (pids = next)),
    h("div", { class: "kt-list" },
      row("Approve new videos without asking", switchBtn(trusted, "Approve without asking", (v) => (trusted = v)), "Off: each new video waits in Approve. Blocked words always wait.")),
    subId && sub ? null : [h("p", { class: "kt-muted", style: "margin:0" }, "As it stands: new uploads only, no Shorts or live streams, checked every 6 hours, everything kept."), save],
    h("details", { class: "more-opts", open: subId && sub ? true : null }, h("summary", {}, "More options"),
      h("div", { class: "kt-stack", style: "padding-top:12px" },
        h("h2", { class: "kt-label" }, "What to download"),
        h("div", { class: "kt-list" },
          row(h("label", { for: "mode" }, "Which videos"), f.mode),
          row(h("label", { for: "last_n" }, "How many of the latest"), f.last_n, "Only for “The latest few”"),
          row(h("label", { for: "min" }, "Shortest, in minutes"), f.min),
          row(h("label", { for: "max" }, "Longest, in minutes"), f.max, "0 means no limit"),
          row("Skip Shorts", switchBtn(shorts, "Skip Shorts", (v) => (shorts = v))),
          row("Skip live streams", switchBtn(live, "Skip live streams", (v) => (live = v))),
          row(h("label", { for: "title_not" }, "Leave out titles with"), f.title_not),
          row(h("label", { for: "title_must" }, "Only titles with"), f.title_must, "Optional. Commas between words")),
        h("h2", { class: "kt-label" }, "Keeping"),
        h("div", { class: "kt-list" },
          row(h("label", { for: "keep_mode" }, "Keep"), f.keep_mode),
          row(h("label", { for: "keep_n" }, "How many to keep"), f.keep_n, "For “Only the latest”"),
          row(h("label", { for: "keep_days" }, "Days after watching"), f.keep_days, "For “Delete once both watched”")),
        h("h2", { class: "kt-label" }, "Checking"),
        h("div", { class: "kt-list" },
          subId && sub ? row("Download new videos", switchBtn(active, "Download new videos", (v) => (active = v)), "Off: paused. Videos already here stay") : null,
          row(h("label", { for: "check_hours" }, "Check every (hours)"), f.check_hours),
          row(h("label", { for: "daily_cap" }, "Most downloads a day"), f.daily_cap, "Keeps big first imports gentle")))),
    subId && sub ? save : null);
}

// ---- Approve: videos waiting for a parent's yes (ADR 0037; was "Inbox") --------------------------------------------

// Who can see one video (ADR 0046). A name is on through the channel or for this video alone, and every name can be
// tapped: taking a video from a boy who has its whole channel holds back just that one, and says so underneath.
function itemWhoChips(it, onChange) {
  const viaChannel = new Set(it.channel_profile_ids), byName = new Set(it.item_profile_ids), held = new Set(it.held_back_ids || []);
  const sees = (id) => (byName.has(id) || viaChannel.has(id)) && !held.has(id);
  const chips = h("div", { class: "kt-row" });
  const notes = h("div", { class: "kt-stack", style: "gap:4px", hidden: true });
  const draw = () => {
    fill(chips, profiles.map((p) => h("button", { class: "kt-chip", type: "button", "aria-pressed": sees(p.id) ? "true" : "false", onclick: () => run(async () => {
      const on = !sees(p.id);
      await api("/assign/bulk", { method: "POST", body: { profile_id: p.id, item_ids: [it.id], container_ids: [], on } });
      if (on) { held.delete(p.id); if (!viaChannel.has(p.id)) byName.add(p.id); }
      else { byName.delete(p.id); if (viaChannel.has(p.id)) held.add(p.id); }
      draw();
      chips.children[profiles.indexOf(p)]?.focus();
      if (onChange) onChange();
    }) }, p.name)));
    const back = profiles.filter((p) => held.has(p.id) && viaChannel.has(p.id));
    notes.hidden = !back.length;
    fill(notes, back.map((p) => h("p", { class: "kt-muted", style: "margin:0" },
      `${p.name} has the rest of ${it.container_title}. This video is held back. Tap ${p.name} to give it back.`)));
  };
  draw();
  return h("div", { class: "kt-stack", style: "gap:8px" }, chips, notes);
}

let approveKeys = null;

async function viewApprove() {
  let items = await api("/items?approval=waiting&hide_failed=1&limit=500");
  let selected = null;
  setApproveDot(items.length);
  const list = h("div", { class: "approve__list" });
  const detail = h("div", { class: "approve__detail" });

  const remove = (ids) => {
    const at = items.findIndex((x) => x.id === selected);
    items = items.filter((x) => !ids.includes(x.id));
    setApproveDot(items.length);
    if (ids.includes(selected)) selected = items.length ? items[Math.min(at, items.length - 1)].id : null;
    draw();
  };
  const decide = (its, approval, msg) => run(async () => {
    const ids = its.map((x) => x.id);
    if (!ids.length) return;
    await api("/items/decide", { method: "POST", body: { ids, approval } });
    toast(msg);
    remove(ids);
  });
  const approve = (it) => decide([it], "approved", "Approved. The boys can watch it" + (it.status === "ready" ? " now." : " once it has downloaded."));
  const refuse = (it) => decide([it], "hidden", "Not for them. It's hidden; you can find it again by searching.");

  const select = (it) => {
    if (!isWide()) return go(`video/${it.id}`);
    selected = it.id;
    draw();
  };

  const rowOf = (it) => h("div", { class: "approve-row" + (it.id === selected ? " approve-row--on" : ""), "data-id": it.id },
    thumb(itemThumb(it), { time: it.duration_s, onclick: () => select(it) }),
    h("div", { class: "kt-video__body" },
      h("div", { class: "kt-video__title clickable", onclick: () => select(it) }, it.title),
      h("div", { class: "kt-muted" }, [ago(it.added_at), it.status !== "ready" ? "still downloading" : null].filter(Boolean).join(" · ")),
      it.blocked_reason ? h("span", { class: "kt-tag kt-tag--bad", style: "align-self:flex-start" }, it.blocked_reason) : null,
      h("div", { class: "kt-row approve-row__btns" },
        h("button", { class: "kt-btn kt-btn--sm" + (it.blocked_reason ? "" : " kt-btn--primary"), type: "button", onclick: () => approve(it) }, it.blocked_reason ? "Approve anyway" : "Approve"),
        h("button", { class: "kt-btn kt-btn--sm", type: "button", onclick: () => refuse(it) }, "Not for them"))));

  const drawDetail = () => {
    const it = items.find((x) => x.id === selected);
    if (!it) return fill(detail, h("div", { class: "empty" }, items.length ? "Choose a video on the left to watch it here." : ""));
    const player = h("div", { class: "approve-player" }, itemThumb(it) ? h("img", { src: itemThumb(it), alt: "" }) : null,
      it.source === "local" && it.external_id ? h("button", { class: "approve-player__play", type: "button", "aria-label": "Play a preview",
        onclick: () => fill(player, preview(it.external_id)) }, icon("play")) : null);
    const who = h("div", {}, loadingLine("…"));
    fill(detail,
      player,
      h("div", { class: "kt-video__title", style: "font-size:18px; line-height:24px; -webkit-line-clamp:3" }, it.title),
      h("a", { class: "kt-muted linkish", href: `#channel/${it.container_id}` }, [it.container_title, it.upload_date, mins(it.duration_s)].filter(Boolean).join(" · ")),
      it.blocked_reason ? h("div", { class: "kt-banner kt-banner--bad" }, h("span", {}, h("strong", {}, it.blocked_reason), ". Look before you approve it.")) : null,
      h("div", { class: "kt-row", style: "flex-wrap:nowrap" },
        h("button", { class: "kt-btn kt-btn--primary", type: "button", style: "flex:1", onclick: () => approve(it) }, "Approve", h("kbd", {}, "A")),
        h("button", { class: "kt-btn", type: "button", style: "flex:1", onclick: () => refuse(it) }, "Not for them", h("kbd", {}, "X"))),
      h("h2", { class: "kt-label" }, "Who can see it"), who,
      h("a", { class: "kt-btn kt-btn--quiet", href: `#video/${it.id}`, style: "align-self:flex-start" }, "Everything about this video"));
    api(`/items/${it.id}/detail`).then((d) => { if (selected === it.id) fill(who, itemWhoChips(d)); }).catch(() => fill(who));
  };

  const draw = () => {
    if (isWide() && selected == null && items.length) selected = items[0].id;
    const groups = new Map();
    for (const it of items) (groups.get(it.container_id) || groups.set(it.container_id, []).get(it.container_id)).push(it);
    fill(list, items.length ? [...groups.values()].map((its) => {
      const first = its[0], clean = its.filter((x) => !x.blocked_reason);
      const local = first.container_source === "local";
      return h("section", { class: "approve-group" },
        h("div", { class: "approve-group__head" },
          h("a", { class: "kt-channel linkish", href: `#channel/${first.container_id}` },
            local ? chanAvatar(first.container_external_id, first.container_thumb, first.container_title) : avatar(first.container_thumb, first.container_title, "kt-avatar--plain"),
            h("div", { class: "kt-video__body" }, h("div", { class: "kt-video__title" }, first.container_title),
              h("div", { class: "kt-muted" }, `${its.length} waiting`))),
          its.length > 1 ? h("div", { class: "kt-row", style: "gap:8px; flex-wrap:wrap; justify-content:flex-end" },
            clean.length > 1 ? h("button", { class: "kt-btn kt-btn--sm", type: "button", onclick: () => decide(clean, "approved", `Approved ${clean.length} from ${first.container_title}`) }, `Approve all ${clean.length}`) : null,
            // The other answer for the whole channel. Two taps: it also stops their downloads.
            h("button", { class: "kt-btn kt-btn--sm kt-btn--quiet", type: "button", onclick: (e) => {
              const b = e.currentTarget;
              if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = `Tap again: none of these ${its.length}`; return; }
              decide(its, "hidden", `${its.length} from ${first.container_title}: not for them`);
            } }, `Not for them, all ${its.length}`)) : null),
        its.map(rowOf),
        local && !first.container_trusted ? h("button", { class: "kt-btn kt-btn--quiet approve-group__always", type: "button", onclick: (e) => {
          const b = e.currentTarget;
          if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = `Tap again: new ${first.container_title} videos will skip this list`; return; }
          run(async () => {
            await api(`/channels/${first.container_id}`, { method: "PATCH", body: { trusted: true } });
            if (clean.length) await api("/items/decide", { method: "POST", body: { ids: clean.map((x) => x.id), approval: "approved" } });
            toast(`${first.container_title} is always approved from now on.`);
            remove(clean.map((x) => x.id));
          });
        } }, "Always approve this channel") : null);
    }) : h("div", { class: "empty-state" }, h("h2", { class: "h-display" }, "Nothing is waiting"),
      h("p", { style: "margin:0" }, "When a channel you follow posts something new, it shows up here first, unless you set that channel to always approve.")));
    drawDetail();
  };

  screen("Approve", {},
    h("p", { style: "margin:0" }, "New videos wait here until you say yes. The boys can't see them until then."),
    h("div", { class: "approve" }, list, detail));
  draw();

  // Keys, on a computer: up and down move, A approves, X says no.
  document.removeEventListener("keydown", approveKeys);
  approveKeys = (e) => {
    if (!location.hash.startsWith("#approve") || !isWide() || e.target.closest("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey) return;
    const i = items.findIndex((x) => x.id === selected);
    const it = items[i];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const next = items[i + (e.key === "ArrowDown" ? 1 : -1)];
      if (next) { e.preventDefault(); selected = next.id; draw(); list.querySelector(`[data-id="${next.id}"]`)?.scrollIntoView({ block: "nearest" }); }
    } else if (it && e.key.toLowerCase() === "a") approve(it);
    else if (it && e.key.toLowerCase() === "x") refuse(it);
  };
  document.addEventListener("keydown", approveKeys);
}

async function setApproveDot(n) {
  if (n === undefined) n = (await api("/items?approval=waiting&hide_failed=1&limit=1000").catch(() => [])).length;
  const dot = document.getElementById("approve-dot");
  dot.textContent = n;
  dot.hidden = !n;
}

// ---- Library and channels ----------------------------------------------------------------------------------------

const chanPage = { key: "", page: 1 };

async function viewChannel(id, tab = "library") {
  const d = await api(`/channels/${id}`);
  if (chanPage.key !== `${id}/${tab}`) Object.assign(chanPage, { key: `${id}/${tab}`, page: 1 });
  const c = d.channel;
  const waiting = d.items.filter((it) => it.approval === "waiting" && it.status !== "failed");
  const approved = d.items.filter((it) => it.approval === "approved");
  const shown = tab === "waiting" ? waiting : approved;
  const sub = d.subscription, local = c.source === "local";
  let pids = d.profile_ids;
  // Videos held back from a boy who has the rest of the channel (ADR 0046): said here, with the way to end it.
  let heldBack = d.held_back || [];
  const heldBox = h("div", { class: "kt-stack", style: "gap:4px", hidden: true });
  const drawHeld = () => {
    const rows = heldBack.filter((x) => pids.includes(x.profile_id) && x.item_ids.length);
    heldBox.hidden = !rows.length;
    fill(heldBox, rows.map((x) => {
      const n = x.item_ids.length, name = kidName(x.profile_id);
      return h("div", { class: "kt-row", style: "gap:4px 8px" },
        h("span", { class: "kt-muted" }, `${plural(n, "video")} here ${n === 1 ? "is" : "are"} held back from ${name}.`),
        h("button", { class: "kt-btn kt-btn--quiet kt-btn--sm", type: "button", onclick: (e) => run(async () => {
          busy(e.currentTarget);
          const body = { profile_id: x.profile_id, item_ids: x.item_ids, container_ids: [] };
          const res = await api("/assign/bulk", { method: "POST", body: { ...body, on: true } });
          heldBack = heldBack.filter((y) => y !== x);
          drawHeld();
          undoToast(`${name} can see all of ${c.title} again.`, async () => {
            await api("/assign/restore", { method: "POST", body: { ...body, before: res.before } });
            heldBack = [...heldBack, x];
            drawHeld();
          });
        }) }, n === 1 ? "Give it back" : "Give them back"));
    }));
  };
  drawHeld();
  const tags = [
    !local ? h("span", { class: "kt-tag" }, "From Plex") : null,
    sub ? h("span", { class: "kt-tag kt-tag--ok" }, sub.mode === "new" ? "Subscribed: new videos come in" : "Subscribed") : null,
    local && c.trusted ? h("span", { class: "kt-tag kt-tag--ok" }, "Always approved") : local && sub ? h("span", { class: "kt-tag" }, "New videos wait for your yes") : null,
    sub && sub.last_error ? h("span", { class: "kt-tag kt-tag--warn", title: sub.last_error }, "Last check failed") : null,
    sub && !sub.active ? h("span", { class: "kt-tag kt-tag--warn" }, "Downloads paused") : null,
  ];
  screen(c.title, { back: "library" },
    h("div", { class: "chan-head" },
      local ? chanAvatar(c.external_id, c.thumb_url, c.title, "big-avatar") : plexPoster(c.external_id, c.title, "poster--round big-avatar"),
      h("div", { class: "kt-stack", style: "gap:8px; flex:1; min-width:0" },
        h("div", { class: "kt-muted" }, `${approved.length} approved${waiting.length ? ` · ${waiting.length} waiting` : ""}`),
        h("div", { class: "kt-row" }, tags),
        h("div", { class: "kt-row" },
          local ? h("a", { class: "kt-btn" + (sub ? "" : " kt-btn--primary"), href: `#channel-settings/${id}` }, sub ? "Subscription settings" : "Subscribe") : null,
          local && c.url ? h("a", { class: "kt-btn", href: c.url, target: "_blank", rel: "noopener noreferrer" }, "Open on YouTube ↗") : null,
          sub && !sub.active ? h("button", { class: "kt-btn kt-btn--primary", type: "button", onclick: (e) => run(async () => {
            busy(e.currentTarget);
            await api(`/subscriptions/${sub.id}`, { method: "PATCH", body: { active: true } });
            toast("Downloads resumed");
            viewChannel(id, tab);
          }) }, "Resume downloads") : null,
          sub ? h("button", { class: "kt-btn", type: "button", onclick: (e) => run(async () => {
            busy(e.currentTarget);
            const r = await api(`/subscriptions/${sub.id}/check`, { method: "POST" });
            toast(r.error ? r.error : r.queued ? `Found ${r.queued} new. Downloading.` : "Nothing new.");
            kickActivity();
            viewChannel(id, tab);
          }) }, "Check for new videos") : null,
          sub ? h("button", { class: "kt-btn", type: "button", onclick: (e) => run(async () => {
            busy(e.currentTarget);
            const r = await api(`/subscriptions/${sub.id}`, { method: "DELETE" });
            toast(r.stopped ? `Unsubscribed. ${r.stopped} waiting download${r.stopped === 1 ? "" : "s"} stopped; downloaded videos stay.` : "Unsubscribed. Downloaded videos stay.");
            kickActivity();
            viewChannel(id, tab);
          }) }, "Unsubscribe") : null,
          // Everything from this channel goes: two taps, and the second says how much.
          local ? h("button", { class: "kt-btn kt-btn--danger", type: "button", onclick: (e) => {
            const b = e.currentTarget, n = d.items.length;
            if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = `Tap again: delete ${c.title} and its ${n} video${n === 1 ? "" : "s"}`; return; }
            run(async () => {
              busy(b);
              const r = await api(`/channels/${id}`, { method: "DELETE" });
              toast(`${c.title} is gone: ${r.videos} video${r.videos === 1 ? "" : "s"} deleted${r.stopped ? `, ${r.stopped} download${r.stopped === 1 ? "" : "s"} stopped` : ""}.`);
              kickActivity();
              go("library");
            });
          } }, sub ? "Unsubscribe and delete all" : "Delete channel and its videos") : null))),
    h("h2", { class: "kt-label" }, "Who can see this channel"),
    profileChips(pids, (next) => run(async () => {
      pids = next;
      await api(`/channels/${id}`, { method: "PATCH", body: { profile_ids: next } });
      heldBack = heldBack.filter((x) => next.includes(x.profile_id));  // taking the channel away ends his holds
      drawHeld();
      toast(`${c.title}: ${next.length ? "for " + namesOf(next) : "nobody for now"}`);
    })),
    heldBox,
    h("nav", { class: "kt-tabs", "aria-label": "Videos" },
      h("a", { href: `#channel/${id}`, "aria-current": tab === "library" ? "page" : null }, `Approved ${approved.length || ""}`.trim()),
      h("a", { href: `#channel/${id}/waiting`, "aria-current": tab === "waiting" ? "page" : null }, `Waiting ${waiting.length || ""}`.trim()),
      local ? h("a", { href: `#channel/${id}/youtube`, "aria-current": tab === "youtube" ? "page" : null }, "Not in library") : null),
    tab === "youtube" ? youtubeList(`/channels/${id}/youtube`, () => pids) : shown.length ? h("div", { class: "kt-grid" }, shown.slice((chanPage.page - 1) * PAGE, chanPage.page * PAGE).map((it) =>
      h("a", { class: "kt-video kt-video--big linkish", href: `#video/${it.id}` },
        thumb(it.has_thumb ? `../api/admin/items/${it.id}/thumb` : it.thumb_url, { time: it.duration_s }),
        h("div", { class: "kt-video__title" }, it.title),
        it.status !== "ready" ? h("span", { class: "kt-tag" + (it.status === "failed" ? " kt-tag--bad" : ""), style: "align-self:flex-start" }, it.play_note || (it.status === "failed" ? "Download failed" : "Downloading")) : null)))
      : h("div", { class: "empty" }, tab === "waiting" ? "Nothing waiting." : sub ? "No approved videos yet. New ones will show up here." : "No approved videos yet."),
    tab === "youtube" ? null : pager(chanPage.page, Math.ceil(shown.length / PAGE), (n) => { chanPage.page = n; viewChannel(id, tab).then(() => window.scrollTo(0, 0)); }),
    tab === "waiting" && waiting.length ? h("a", { class: "kt-btn", href: "#approve", style: "align-self:flex-start" }, "Go through them in Approve") : null);
}

// The channel's videos on YouTube that aren't in the library (2026-11-24): missing ones can be added, and ones a
// parent turned down are marked. The newest 60 first; more, or the whole channel, on request (YouTube gives ~30 per
// request, so a big channel is about a minute; the server keeps the list for an hour).
// `look` is the page for a channel the library does not have yet (ADR 0047): the same list, with its own words, and
// `look.onAnswer` / `look.onAdded` to keep that page's head in step.
function youtubeList(path, pidsNow, look = null) {
  const box = h("div", { class: "kt-stack", style: "gap:12px" });
  const forEl = look ? forRow() : null;
  let limit = 60;
  const card = (v) => {
    const actions = h("div", { class: "kt-row" });
    if (v.state === "missing") actions.append(h("button", { class: "kt-btn kt-btn--primary", type: "button", onclick: (e) => run(async () => {
      const ids = pidsNow();
      if (look && !ids.length) throw new Error("Choose who it's for first, at the top.");
      const btn = e.currentTarget;
      busy(btn);
      let r;
      try { r = await api("/add", { method: "POST", body: { urls: [v.url], approve: true, profile_ids: ids } }); } finally { busy(btn, false); }
      if (r.failed && r.failed.length) throw new Error(r.failed[0].error);
      fill(actions, h("span", { class: "kt-tag kt-tag--ok" }, look ? `Added for ${namesOf(ids)}` : "Added: downloading"));
      kickActivity();
      if (look) look.onAdded();
    }) }, "Add"));
    else actions.append(h("a", { class: "kt-tag" + (v.state === "rejected" || v.state === "failed" ? " kt-tag--bad" : ""), href: `#video/${v.item_id}` },
      { rejected: "Rejected", waiting: "Waiting in Approve", failed: "Download failed" }[v.state]));
    return h("div", { class: "kt-video kt-video--big" },
      h("a", { href: v.url, target: "_blank", rel: "noopener noreferrer", "aria-label": v.title }, thumb(v.thumb_url, { time: v.duration_s })),
      h("a", { class: "kt-video__title linkish", href: v.url, target: "_blank", rel: "noopener noreferrer" }, v.title),
      v.upload_date ? h("div", { class: "kt-muted" }, `${v.upload_date.slice(0, 4)}-${v.upload_date.slice(4, 6)}-${v.upload_date.slice(6, 8)}`) : null,
      actions);
  };
  const load = async () => {
    fill(box, loadingLine(limit > 300 ? "Reading the whole channel on YouTube. A big channel takes about a minute." : "Reading the channel on YouTube…"), skelGrid(4));
    let r;
    try {
      r = await api(`${path}?limit=${limit}`);
    } catch (e) {
      if (!box.isConnected) return;
      return fill(box, h("div", { class: "kt-banner kt-banner--warn", role: "alert" },
        look ? h("span", { title: e.message }, h("strong", {}, "YouTube didn't answer. "), "The channel's videos couldn't be read just now. Nothing was changed.") : h("span", {}, e.message),
        h("button", { class: "kt-btn kt-btn--sm", type: "button", onclick: load }, "Try again")));
    }
    if (!box.isConnected) return;
    if (look) look.onAnswer(r);
    const none = look
      ? h("div", { class: "empty-state" }, h("h2", { class: "h-display" }, r.checked ? "Nothing left to add" : "No videos to show"),
          h("p", { class: "kt-muted", style: "margin:0" }, r.checked ? `The newest ${r.checked} on YouTube are all in your library.`
            : "YouTube lists no videos for this channel right now. You can still subscribe, and new videos will come in."))
      : h("div", { class: "empty" }, "Everything checked is in the library.");
    fill(box,
      look && r.videos.length ? forEl : null,
      !look ? h("p", { class: "kt-muted", style: "margin:0" }, `The newest ${r.checked} on YouTube: ${r.in_library} in the library, ${r.videos.length} not.`)
        : r.videos.length ? h("p", { class: "kt-muted", style: "margin:0" }, `The newest ${r.checked} on YouTube${r.in_library ? `, without the ${r.in_library} you already have` : ""}. Tap a picture to watch it there first.`) : null,
      r.videos.length ? h("div", { class: "kt-grid" }, r.videos.map(card)) : none,
      r.more ? h("div", { class: "kt-row", style: "justify-content:center" },
        h("button", { class: "kt-btn", type: "button", onclick: () => { limit += 60; load(); } }, "Show 60 more"),
        h("button", { class: "kt-btn", type: "button", onclick: () => { limit = 5000; load(); } }, "Load everything")) : null);
  };
  load();
  return box;
}

// ---- A look at a YouTube channel the library does not have yet (ADR 0047) -----------------------------------------
// Its picture, name and what it says about itself, Subscribe (the form as built), and its newest videos with Add.
// The head shows at once, from what the link that was tapped already knew; only the list waits for YouTube.
async function viewChannelLook(ycid) {
  if (!isChannelId(ycid)) return go("library");
  const known = await api(`/youtube-channel/${encodeURIComponent(ycid)}`);
  // The library has it: its own page is the place, and "Not in library" there is this same list.
  if (known.container_id) { history.replaceState(null, "", `#channel/${known.container_id}`); return viewChannel(known.container_id); }
  const ch = { title: known.title || chanHints.get(ycid) || "", url: known.url, avatar: "", cid: null, listed: false };
  const head = h("div", { class: "chan-head" });
  const about = h("p", { class: "kt-muted look-about", hidden: true });
  const banner = h("div", { hidden: true });
  const drawHead = () => {
    fill(head, chanAvatar(ycid, ch.avatar, ch.title, "big-avatar"),
      h("div", { class: "kt-stack", style: "gap:8px; flex:1; min-width:0" },
        h("div", { class: "kt-muted" }, ch.cid ? "On YouTube · in your library now" : ch.listed ? "On YouTube · not in your library yet" : "On YouTube"),
        h("div", { class: "kt-row" },
          h("a", { class: "kt-btn kt-btn--primary", href: "#subscribe/" + encodeURIComponent(ch.url) }, "Subscribe"),
          h("a", { class: "kt-btn", href: ch.url, target: "_blank", rel: "noopener noreferrer" }, "Open on YouTube ↗"))));
    const top = app.querySelector(".kt-top__title");
    if (top && ch.title) top.textContent = ch.title;
  };
  const list = youtubeList(`/youtube-channel/${encodeURIComponent(ycid)}/videos`, forIds, {
    onAnswer: (r) => {
      Object.assign(ch, { title: r.title || ch.title, url: r.url || ch.url, avatar: r.channel_pic ? "" : r.avatar_url || "", cid: r.container_id, listed: true });
      if (ch.title) chanHints.set(ycid, ch.title);
      about.hidden = !r.description;
      about.textContent = r.description || "";
      drawHead();
    },
    // The first video added puts the channel in the library: say so, with the way to its page.
    onAdded: () => api(`/youtube-channel/${encodeURIComponent(ycid)}`).then((k) => {
      if (!k.container_id || !head.isConnected) return;
      ch.cid = k.container_id;
      drawHead();
      banner.hidden = false;
      fill(banner, h("div", { class: "kt-banner kt-banner--ok", role: "status" },
        h("span", {}, h("strong", {}, `${ch.title || "This channel"} is in your library now.`), " The video is downloading."),
        h("a", { class: "kt-btn kt-btn--sm", href: `#channel/${k.container_id}` }, "Open its page")));
    }).catch(() => {}),
  });
  screen(ch.title || "Channel", { back: "library" }, head, banner, about, list);
  drawHead();
}

// ---- One video ----------------------------------------------------------------------------------------------------

async function viewVideo(id) {
  const it = await api(`/items/${id}/detail`);
  const prev = h("div");
  // "Why some can't see it" is asked again after a name is tapped, so it never argues with the chips above it.
  const whyBox = h("div", { class: "kt-stack", hidden: true });
  const drawWhy = (why) => {
    const blocked = Object.entries(why).filter(([, steps]) => steps.some((s) => !s.ok));
    whyBox.hidden = !blocked.length;
    fill(whyBox, blocked.length ? [h("h2", { class: "kt-label" }, "Why some can't see it"),
      h("div", { class: "kt-list" }, blocked.map(([name, steps]) => row(name, null, steps.filter((s) => !s.ok).map((s) => s.reason).join(" "))))] : null);
  };
  drawWhy(it.why);
  const whoChips = itemWhoChips(it, () => api(`/items/${id}/detail`).then((d) => drawWhy(d.why)).catch(() => {}));
  const tagInput = h("input", { class: "kt-input inline-input", placeholder: "add a tag", "aria-label": "Add a tag" });
  const segRows = it.segments.map((s) => row(`${mins(s.start_s) || "0:00"} to ${mins(s.end_s)}`, h("button", { class: "kt-btn kt-btn--danger", type: "button", onclick: () => run(async () => {
    await api(`/segments/${s.id}`, { method: "DELETE" });
    viewVideo(id);
  }) }, "Remove"), s.category === "parent" ? "Added by you" : s.category));
  const segFrom = h("input", { class: "kt-input inline-input", placeholder: "from 1:20", "aria-label": "Skip from" });
  const segTo = h("input", { class: "kt-input inline-input", placeholder: "to 2:05", "aria-label": "Skip to" });
  const toSec = (t) => t.split(":").reduce((a, b) => a * 60 + (+b || 0), 0);
  const skipped = it.segments.reduce((a, s) => a + (s.end_s - s.start_s), 0);
  screen("Video", { back: "library", action: it.source === "local" && it.external_id ? h("button", { class: "kt-btn kt-btn--quiet", type: "button", onclick: () => fill(prev, preview(it.external_id)) }, "Preview") : null },
    prev,
    h("div", { class: "kt-video kt-video--big" },
      h("div", { class: "kt-thumb" }, (it.has_thumb || it.thumb_url) ? h("img", { src: it.has_thumb ? `../api/admin/items/${it.id}/thumb` : it.thumb_url, alt: "" }) : null, h("span", { class: "kt-thumb__time" }, mins(it.duration_s))),
      h("div", { class: "kt-video__meta" },
        h("a", { class: "chan-pic-link", href: `#channel/${it.container_id}`, "aria-label": it.container_title }, chanPic(chanOf(it), "chan-pic")),
        h("div", { class: "kt-video__body" },
          h("div", { class: "kt-video__title", style: "font-size:17px; line-height:23px; -webkit-line-clamp:3" }, it.title),
          h("a", { class: "kt-muted linkish", href: `#channel/${it.container_id}` }, [it.container_title, it.upload_date].filter(Boolean).join(" · "))))),
    it.blocked_reason ? h("div", { class: "kt-banner kt-banner--bad" }, h("span", {}, h("strong", {}, it.blocked_reason), ". It waits in Approve until you decide.")) : null,
    it.play_note ? h("div", { class: "kt-banner kt-banner--warn" }, h("span", {}, h("strong", {}, "Won't play on the TVs: "), it.play_note)) : null,
    it.job && it.job.state === "failed" ? h("div", { class: "kt-banner kt-banner--bad" }, h("span", {}, h("strong", {}, "Download failed. "), it.job.error.slice(0, 200))) : null,
    h("div", { class: "kt-row", style: "flex-wrap:nowrap" },
      h("button", { class: "kt-btn" + (it.approval === "approved" ? "" : " kt-btn--primary"), type: "button", style: "flex:1", disabled: it.approval === "approved",
        onclick: () => run(async () => { await api(`/items/${id}`, { method: "PATCH", body: { approval: "approved" } }); toast("Approved"); setApproveDot(); viewVideo(id); }) },
        it.approval === "approved" ? "Approved" : "Approve"),
      h("button", { class: "kt-btn", type: "button", style: "flex:1", disabled: it.approval === "hidden",
        onclick: () => run(async () => { await api(`/items/${id}`, { method: "PATCH", body: { approval: "hidden" } }); toast("Hidden from the boys"); setApproveDot(); viewVideo(id); }) },
        it.approval === "hidden" ? "Hidden from the boys" : "Hide from the boys")),
    h("h2", { class: "kt-label" }, "Who can see it"),
    whoChips,
    h("h2", { class: "kt-label" }, "Tags"),
    h("div", { class: "kt-row" },
      it.tags.map((t) => h("button", { class: "kt-chip", type: "button", title: "Remove", onclick: () => run(async () => {
        await api("/tag", { method: "POST", body: { target_type: "item", target_id: it.id, tag: t, on: false } });
        viewVideo(id);
      }) }, `${t} ×`)),
      h("form", { onsubmit: (e) => { e.preventDefault(); if (!tagInput.value.trim()) return; run(async () => {
        await api("/tag", { method: "POST", body: { target_type: "item", target_id: it.id, tag: tagInput.value } });
        viewVideo(id);
      }); } }, tagInput)),
    h("h2", { class: "kt-label" }, "Parts to skip"),
    h("div", { class: "kt-list" },
      segRows.length ? segRows : row("Nothing skipped", null),
      row(h("span", { class: "kt-row", style: "flex-wrap:nowrap" }, segFrom, segTo), h("button", { class: "kt-btn kt-btn--quiet", type: "button", onclick: () => run(async () => {
        await api(`/items/${id}/segments`, { method: "POST", body: { start_s: toSec(segFrom.value), end_s: toSec(segTo.value) } });
        viewVideo(id);
      }) }, "Skip"))),
    skipped ? h("p", { class: "kt-muted", style: "margin:0" }, `Plays as ${mins(it.duration_s - skipped)}.`) : null,
    whyBox,
    h("div", { class: "kt-row" },
      h("button", { class: "kt-btn kt-btn--danger", type: "button", onclick: (e) => {
        const b = e.currentTarget;
        if (b.dataset.sure) return run(async () => { await api(`/items/${id}`, { method: "DELETE" }); toast("Deleted"); go("library"); });
        b.dataset.sure = "1";
        b.textContent = it.source === "plex" ? "Tap again to forget it (Plex keeps the file)" : "Tap again to delete the file";
      } }, it.source === "plex" ? "Forget" : "Delete")));
}

// ---- Kids: now playing, time left, actions ------------------------------------------------------------------------

// Everything a parent does for one boy right now: what he is watching, his time, and the quick actions.
function kidCard({ profile: p, time: t, reason, playing }, redraw, { link = true } = {}) {
  const act = (action, minutes) => run(async () => {
    await api(`/kids/${p.id}/${action}`, { method: "POST", body: { minutes: minutes || 0 } });
    toast({ extra: `+${minutes} min for ${p.name}`, limit: `${minutes} min timer started for ${p.name}`, lastone: "Last one, then it stops", lock: `Stopped for ${p.name}`,
      unlock: `Unlocked for ${p.name} until tomorrow`, "clear-limit": "Timer cancelled", "cancel-lastone": "Last one cancelled",
      resume: `${p.name}'s usual limits apply again`, "end-unlock": `${p.name}'s usual limits apply again` }[action] || "Done");
    redraw();
  });
  // What is in force right now, each in its own colour with the button that undoes it (2026-11-26: the state and
  // the way out weren't obvious). Red: he can't watch. Amber: a timer or "last one" is counting down. Green: unlocked.
  const exit = (label, action, cls = "") => h("button", { class: "kt-btn kt-btn--sm " + cls, type: "button", onclick: () => act(action, action === "extra" ? 10 : 0) }, label);
  const states = [];
  if (t.stopped) states.push(["bad", "Stopped", "Ended with End now. Nothing plays until tomorrow.",
    [exit("Undo End now", "resume"), exit("Unlock", "unlock", "kt-btn--go")]]);
  else if (!t.open) states.push(["bad", reason || "Closed",
    t.opens_at ? `Opens at ${t.opens_at}.` : `${minutesText(t.used_today_s)} watched today.`,
    [t.timer_left_s != null ? exit("Cancel timer", "clear-limit") : exit("+10 min", "extra"), exit("Unlock", "unlock", "kt-btn--go")]]);
  if (t.unlocked) states.push(["ok", "Unlocked", "No limits until tomorrow.", [exit("Back to usual limits", "end-unlock")]]);
  if (t.open && t.timer_left_s != null) states.push(["warn", `Timer: ${minutesText(t.timer_left_s)} left`, "Then it stops, even mid-video.", [exit("Cancel timer", "clear-limit")]]);
  if (t.lastone) states.push(["warn", "Last one", playing ? "Stops when this video ends." : "The next video he starts is his last.", [exit("Cancel last one", "cancel-lastone")]]);
  const stateBox = states.length ? h("div", { class: "kt-stack", style: "gap:8px" }, states.map(([tone, title, sub, exits]) =>
    h("div", { class: `kid-state kid-state--${tone}`, role: "status" },
      h("span", { class: "kid-state__text" }, h("strong", {}, title), h("span", {}, sub)),
      h("span", { class: "kid-state__exits" }, exits)))) : null;

  const leftLine = t.open && t.limited
    ? h("div", { class: "kt-stack", style: "gap:6px" },
        h("div", { class: "kt-row", style: "justify-content:space-between" }, h("strong", {}, `${minutesText(t.left_s)} left`), h("span", { class: "kt-muted" }, reason)),
        h("div", { class: "kt-bar kt-bar--time" + (t.left_s < 300 ? " kt-bar--low" : ""), role: "progressbar", "aria-label": "Time left", "aria-valuenow": Math.round(t.left_s / 60), "aria-valuemin": 0 },
          h("i", { style: `width:${Math.min(100, t.daily_s ? (t.left_s / t.daily_s) * 100 : 50)}%` })))
    : t.open ? h("div", { class: "kt-muted" }, `${minutesText(t.used_today_s)} watched today${t.unlocked ? "" : " · no limit running"}`) : null;
  const head = [profileAvatar(p, "kt-avatar--lg"),
    h("div", { class: "kt-video__body" }, h("div", { class: "kt-video__title", style: "font-size:18px" }, p.name), h("div", { class: "kt-muted" }, playing ? `Watching on ${playing.tv}` : "Not watching")),
    link ? h("span", { class: "kt-list__value", "aria-hidden": "true" }, "›") : null];
  return h("div", { class: "panel kid-card" },
    link ? h("a", { class: "kt-channel linkish", href: `#kid/${p.id}` }, head) : h("div", { class: "kt-channel" }, head),
    playing ? h("div", { class: "kt-video" },
      h("a", { class: "thumb-link", href: `#video/${playing.item_id}`, "aria-label": playing.title },
        thumb(playing.has_thumb ? `../api/admin/items/${playing.item_id}/thumb` : playing.thumb_url, { style: "width:120px", seen: playing.duration_s ? playing.last_position_s / playing.duration_s : 0 })),
      h("div", { class: "kt-video__body" }, h("a", { class: "kt-video__title linkish", href: `#video/${playing.item_id}` }, playing.title), chanLink(chanOf(playing)),
        h("div", { class: "kt-muted" }, `${mins(playing.last_position_s)} of ${mins(playing.duration_s)}${playing.last_state === "paused" ? " · paused" : ""}`))) : null,
    stateBox,
    leftLine,
    t.open ? h("div", { class: "kt-row" },
      t.lastone ? null : h("button", { class: "kt-btn kt-btn--timer", type: "button", onclick: () => act("lastone") }, "Last one"),
      h("button", { class: "kt-btn", type: "button", onclick: () => act("extra", 10) }, "+10 min"),
      t.limited && !t.unlocked ? h("button", { class: "kt-btn kt-btn--go", type: "button", onclick: () => act("unlock") }, "Unlock") : null,
      h("button", { class: "kt-btn kt-btn--stop", type: "button", onclick: () => act("lock") }, "End now")) : null,
    h("div", { class: "kt-row" }, h("span", { class: "kt-muted" }, t.timer_left_s != null ? "New timer instead:" : "Start a timer:"),
      [5, 10, 15, 30, 45, 60].map((m) => h("button", { class: "kt-chip kt-chip--timer", type: "button", onclick: () => act("limit", m) }, `${m} min`))),
    // His own page, said plainly: the small "›" on the name was easy to miss (the owner, 2026-11-23).
    link ? h("a", { class: "kt-btn kt-btn--wide", href: `#kid/${p.id}` }, `${p.name}'s history, week and limits →`) : null);
}

async function viewKids() {
  const kids = await api("/kids");
  const cards = h("div", { class: "kids-grid" });
  const redraw = () => api("/kids").then((fresh) => fill(cards, fresh.map((k) => kidCard(k, redraw)))).catch(() => {});
  fill(cards, kids.length ? kids.map((k) => kidCard(k, redraw)) : h("div", { class: "empty-state" }, h("h2", { class: "h-display" }, "No profiles yet"), h("a", { class: "kt-btn kt-btn--primary", href: "#profiles" }, "Add the boys")));
  screen("Kids", {}, cards,
    h("p", { class: "kt-muted", style: "margin:0" }, "Time only counts while a video plays. A video that fits when it starts may finish."));
  timer = setInterval(() => { if (location.hash === "#kids" && kids.length) redraw(); }, 15000);
}

async function viewKid(id) {
  const [kids, limits, report, hist] = await Promise.all([api("/kids"), api(`/limits/${id}`).catch(() => ({})),
    api(`/reports?profile_id=${id}`).catch(() => ({ days: [], channels: [], again: [] })), api(`/history?profile_id=${id}`).catch(() => ({ plays: [], more: false, total: 0 }))]);
  const k = kids.find((x) => x.profile.id === +id);
  if (!k) return go("kids");
  const p = k.profile;
  const holder = h("div");
  const redraw = () => api("/kids").then((fresh) => { const f = fresh.find((x) => x.profile.id === +id); if (f) fill(holder, kidCard(f, redraw, { link: false })); }).catch(() => {});
  fill(holder, kidCard(k, redraw, { link: false }));
  const lim = [limits.weekday_min != null ? `${limits.weekday_min} min weekdays` : null, limits.weekend_min != null ? `${limits.weekend_min} min weekends` : null].filter(Boolean).join(", ") || "No daily limit";
  const histBox = h("div", { class: "kt-stack", style: "gap:12px" });
  let plays = hist.plays, more = hist.more;
  const drawHistory = () => fill(histBox, historyList(plays),
    more ? h("button", { class: "kt-btn", type: "button", style: "align-self:center", onclick: (e) => run(async () => {
      busy(e.currentTarget);
      const r = await api(`/history?profile_id=${id}&before=${plays[plays.length - 1].id}`);
      plays = plays.concat(r.plays);
      more = r.more;
      drawHistory();
    }) }, "Show older") : null);
  drawHistory();
  const clear = h("button", { class: "kt-btn kt-btn--danger", type: "button", style: "align-self:flex-start", onclick: () => {
    if (!clear.dataset.sure) { clear.dataset.sure = "1"; clear.textContent = `Tap again to clear ${p.name}'s history`; return; }
    run(async () => {
      busy(clear);
      await api(`/history?profile_id=${id}`, { method: "DELETE" });
      toast(`${p.name}'s history is cleared`);
      viewKid(id);
    });
  } }, `Clear ${p.name}'s history`);
  screen(p.name, { back: "kids", narrow: true },
    holder,
    h("div", { class: "kt-list" },
      linkRow("Limits and rules", lim, `limits/${id}`),
      linkRow("Picture and name", null, `profile/${id}`)),
    h("h2", { class: "kt-label" }, "This week"), weekBlock(report),
    h("h2", { class: "kt-label" }, hist.total ? `History · ${hist.total} play${hist.total === 1 ? "" : "s"}` : "History"), histBox,
    hist.total ? [clear, h("p", { class: "kt-muted", style: "margin:0" },
      "Clearing removes his plays and which videos he has finished, and the AI's picture of what he likes. His minutes for each day stay, so today's limit still counts.")] : null,
    h("p", { class: "kt-muted", style: "margin:0" }, "Watch history stays on your server. With AI on, video titles from it go to OpenRouter to make suggestions, never his name."));
  timer = setInterval(() => { if (location.hash === `#kid/${id}`) redraw(); }, 15000);
}

// His week: minutes per day, most-watched channels, videos on repeat (was its own screen; on his page since 2026-11-23).
function weekBlock(r) {
  const total = r.days.reduce((a, d) => a + d.seconds, 0);
  const max = Math.max(60, ...r.days.map((d) => d.seconds));
  return [
    h("div", { class: "panel" },
      h("div", { class: "kt-row", style: "justify-content:space-between" }, h("strong", { style: "font-size:22px" }, minutesText(total)), h("span", { class: "kt-muted" }, `${minutesText(total / 7)} a day`)),
      h("div", { class: "bars" }, r.days.map((d) => h("div", { style: `height:${Math.round((d.seconds / max) * 100)}%`, title: `${d.day}: ${minutesText(d.seconds)}` }))),
      h("div", { class: "bar-labels kt-muted" }, r.days.map((d) => h("span", {}, new Date(d.day + "T12:00").toLocaleDateString(undefined, { weekday: "narrow" }))))),
    r.channels.length ? [h("h3", { class: "kt-label" }, "Most watched"), r.channels.map((c) => h("a", { class: "kt-channel linkish", href: `#channel/${c.id}` }, chanPic({ ext: c.external_id, thumb: c.thumb_url, title: c.title, source: c.source }, "chan-pic"),
      h("div", { class: "kt-video__body" }, h("div", { class: "kt-video__title" }, c.title), h("div", { class: "kt-muted" }, `${c.plays} plays`))))] : null,
    r.again.length ? [h("h3", { class: "kt-label" }, "Watched again and again"), h("div", { class: "kt-list" }, r.again.map((v) =>
      playRow({ ...v, item_id: v.id },
        [`${v.plays} times`, `last ${dayLabel(v.last_ts).toLowerCase()} ${clockTime(v.last_ts)}`])))] : null];
}

const clockTime = (ts) => new Date(ts * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
function dayLabel(ts) {
  const d = new Date(ts * 1000), today = new Date();
  const yest = new Date(today); yest.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yest.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

// One play (or one video on repeat): picture, title, a line of when / channel / TV, and "Watched to the end".
// The picture and the title open the video; the channel opens the channel (ADR 0047).
function playRow(pl, lead) {
  const pic = thumb(pl.title ? itemThumb({ id: pl.item_id, has_thumb: pl.has_thumb, thumb_url: pl.thumb_url }) : "", { time: pl.duration_s, style: "width:72px; flex:none" });
  const ch = { id: pl.channel_id, ext: pl.container_external_id, title: pl.channel, thumb: pl.container_thumb, source: pl.container_source };
  return h("div", { class: "kt-list__row dl-queue" },
    pl.title ? h("a", { class: "thumb-link", href: `#video/${pl.item_id}`, "aria-label": pl.title }, pic) : pic,
    h("span", { class: "kt-list__text" }, pl.title ? h("a", { class: "linkish", href: `#video/${pl.item_id}` }, pl.title) : "A video no longer in the library",
      chanLine(ch, lead, [pl.tv]),
      pl.finished ? h("span", { class: "kt-tag kt-tag--ok", style: "align-self:flex-start; margin-top:4px" }, "Watched to the end") : null));
}

// His plays, newest first, under a heading per day.
function historyList(plays) {
  if (!plays.length) return h("div", { class: "kt-muted" }, "Nothing watched yet. Plays show up here once he watches on a TV.");
  const out = [];
  let day = null, list = null;
  for (const pl of plays) {
    const d = dayLabel(pl.ts);
    if (d !== day) { day = d; list = h("div", { class: "kt-list" }); out.push(h("h3", { class: "kt-label" }, d), list); }
    list.append(playRow(pl, [clockTime(pl.ts)]));
  }
  return out;
}

async function viewLimits(pid) {
  const l = await api(`/limits/${pid}`);
  const p = profiles.find((x) => x.id === +pid) || { name: "" };
  const num = (id, v, ph) => h("input", { id, class: "kt-input num", type: "number", min: 0, value: v ?? "", placeholder: ph || "none" });
  const time = (id, v) => h("input", { id, class: "kt-input", type: "time", value: v || "" });
  const f = {
    weekday_min: num("weekday", l.weekday_min), weekend_min: num("weekend", l.weekend_min), session_min: num("session", l.session_min),
    break_min: num("break", l.break_min, "60"), closed_from: time("cfrom", l.closed_from), closed_to: time("cto", l.closed_to),
    grace_min: num("grace", l.grace_min, "2"), autoplay_n: num("autoplay", l.autoplay_n > 1 ? l.autoplay_n : 2, "2"),
  };
  f.autoplay_n.min = 2;
  let timefit = !!l.timefit, show_timer = !!l.show_timer;
  // Autoplay is a switch; the count shows only when it's on. Off is stored as 0 (the TV plays the next video only
  // while chain + 1 < autoplay_n, so 0 and 1 both mean off; 2026-11-25: the bare number hid that).
  // Off, on with the screen between videos (ADR 0044), or fast: straight on to the next one, no screen (2026-11-27).
  let autoplay = (l.autoplay_n ?? 2) <= 1 ? "off" : l.autoplay_screen === 0 ? "fast" : "screen";
  const autoplaySub = { off: "Back to the home screen after every video", screen: "A 5-second countdown, with Watch again and more to watch",
    fast: "Straight into the next one, no screen in between" };
  const autoplayRow = row(h("label", { for: "autoplay" }, "Stop after, videos in a row"), f.autoplay_n, "Counting the one he picked");
  const autoplayHelp = h("span", { class: "kt-muted" });
  const autoplaySeg = h("div", { class: "seg", role: "group", "aria-label": "Play the next video by itself" });
  const drawAutoplay = () => {
    fill(autoplaySeg, [["off", "Off"], ["screen", "With countdown"], ["fast", "Fast"]].map(([v, t]) =>
      h("button", { type: "button", "aria-pressed": autoplay === v ? "true" : "false", onclick: () => { autoplay = v; drawAutoplay(); } }, t)));
    autoplayHelp.textContent = autoplaySub[autoplay];
    autoplayRow.style.display = autoplay === "off" ? "none" : "";
  };
  drawAutoplay();
  const val = (x) => (x.value === "" ? null : +x.value);
  screen(`${p.name}'s limits`, { back: `kid/${pid}` },
    h("h2", { class: "kt-label" }, "Time a day"),
    h("div", { class: "kt-list" },
      row(h("label", { for: "weekday" }, "Weekdays, minutes"), f.weekday_min),
      row(h("label", { for: "weekend" }, "Weekends, minutes"), f.weekend_min, "Empty means no daily limit")),
    h("h2", { class: "kt-label" }, "One sitting"),
    h("div", { class: "kt-list" },
      row(h("label", { for: "session" }, "Longest sitting, minutes"), f.session_min),
      row(h("label", { for: "break" }, "Then a break of, minutes"), f.break_min)),
    h("h2", { class: "kt-label" }, "Closed hours"),
    h("div", { class: "kt-list" },
      row(h("label", { for: "cfrom" }, "Closed from"), f.closed_from),
      row(h("label", { for: "cto" }, "Until"), f.closed_to, "Leave both empty to never close")),
    h("h2", { class: "kt-label" }, "When time runs low"),
    h("div", { class: "kt-list" },
      row("Only show videos that finish in time", switchBtn(timefit, "Only show videos that finish in time", (v) => (timefit = v)), "The choice shrinks as time runs down"),
      row(h("label", { for: "grace" }, "May run over by, minutes"), f.grace_min),
      row("Timer on the TV", switchBtn(show_timer, "Timer on the TV", (v) => (show_timer = v)))),
    h("h2", { class: "kt-label" }, "After a video"),
    h("div", { class: "kt-list" },
      h("div", { class: "kt-list__row autoplay-row" }, h("span", { class: "kt-list__text" }, "Play the next video by itself", autoplayHelp), autoplaySeg),
      autoplayRow),
    h("button", { class: "kt-btn kt-btn--primary kt-btn--wide", type: "button", onclick: () => run(async () => {
      await api(`/limits/${pid}`, { method: "PUT", body: {
        weekday_min: val(f.weekday_min), weekend_min: val(f.weekend_min), session_min: val(f.session_min),
        break_min: val(f.break_min) ?? 60, closed_from: f.closed_from.value || null, closed_to: f.closed_to.value || null,
        timefit, grace_min: val(f.grace_min) ?? 2, show_timer, autoplay_n: autoplay === "off" ? 0 : Math.max(2, val(f.autoplay_n) ?? 2), autoplay_screen: autoplay !== "fast",
      } });
      toast("Saved");
      go(`kid/${pid}`);
    }) }, "Save"));
}

// ---- More ---------------------------------------------------------------------------------------------------------

function themeButton() {
  const b = h("button", { class: "kt-iconbtn", type: "button", "aria-label": "Switch light or dark", title: "Switch light or dark" });
  const draw = () => fill(b, h("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, h("path", { d: isDark()
    ? "M12 4v2M12 18v2M4 12h2M18 12h2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M6.3 17.7l1.4-1.4M16.3 7.7l1.4-1.4M12 8.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7z"
    : "M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z" })));
  b.addEventListener("click", () => { setTheme(isDark() ? "light" : "dark"); draw(); });
  draw();
  return b;
}

async function viewSettingsMenu() {
  const [auto, devices, plex, ai, st, ck] = await Promise.all([api("/automation").catch(() => ({})), api("/devices").catch(() => []),
    api("/plex").catch(() => ({ connected: false })), api("/ai").catch(() => ({})), api("/settings").catch(() => ({})),
    api("/youtube-cookies").catch(() => ({ state: "off" }))]);
  const dpool = await api("/download-pool").catch(() => ({ configured: false }));
  const nWords = (st.blocked_words || []).length, nSkips = (st.skip_categories || []).length;
  const theme = { system: "Same as this device", light: "Light", dark: "Dark" }[getTheme()];
  const group = (title, ...rows) => h("section", { class: "settings-group" }, h("h2", { class: "kt-label" }, title), h("div", { class: "kt-list" }, rows));
  const sub = (title, text, right, hash) => h("a", { class: "kt-list__row", href: "#" + hash }, h("span", { class: "kt-list__text" }, title, text ? h("span", { class: "kt-muted" }, text) : null), right);
  const val = (t) => h("span", { class: "kt-list__value" }, t);
  screen("Settings", { action: themeButton() },
    h("div", { class: "settings-groups" },
      group("Household",
        row("Vacation mode", switchBtn(!!auto.vacation_mode, "Vacation mode", (v) => run(async () => {
          await api("/automation/vacation", { method: "POST", body: { on: v } });
          toast(v ? "Vacation mode on: weekend time every day" : "Vacation mode off");
        })), "Weekend time every day"),
        sub("TVs", "Pair a TV, remove one", val(`${devices.filter((d) => !d.revoked).length} paired`), "tvs"),
        sub("Profiles", "Add or remove a boy, a guest or a grown-up", val(`${profiles.length}`), "profiles"),
        row("Even out the volume", switchBtn(st.level_volume !== false, "Even out the volume", (v) => run(async () => {
          await api("/settings", { method: "PUT", body: { level_volume: v } });
          toast(v ? "Volume evened out on the TVs from the next video" : "Videos play at their own volume again");
        })), st.loudness ? `Quiet videos up, loud ones down, loud moments softened. ${st.loudness.measured} of ${st.loudness.videos} videos measured` : "Quiet videos up, loud ones down, loud moments softened"),
        row(h("label", { for: "unwatched_days" }, "“Not watched lately” after"),
          h("span", { class: "kt-row", style: "margin-left:auto; flex-wrap:nowrap" },
            h("input", { id: "unwatched_days", class: "kt-input num", type: "number", min: 1, max: 365, value: st.unwatched_days || 30,
              onchange: (e) => run(async () => {
                const n = Math.max(1, Math.min(365, Math.round(+e.target.value || 30)));
                e.target.value = n;
                await api("/settings", { method: "PUT", body: { unwatched_days: n } });
                toast(`Library › Not watched lately now lists channels not started in ${n} days`);
              }) }), h("span", { class: "kt-muted" }, "days")),
          "Library lists channels a boy hasn't started in this long")),
      group("Safety",
        sub("Blocked words and parts to skip", "Words that always wait for you; sponsor reads, intros to skip",
          val(`${nWords} word${nWords === 1 ? "" : "s"} · ${nSkips} skipped`), "safety")),
      group("Connections",
        sub("Plex", null, val(plex.connected ? `Connected to ${plex.name}` : "Not connected"), "plex-connect"),
        sub("AI", "Ideas for you, a “Picked for you” row for the boys", val(ai.enabled ? "On" : "Off"), "ai"),
        sub("Home Assistant", "Buttons and sensors for the house", val("›"), "home-assistant"),
        sub("YouTube sign-in", "A cookies file from a spare account, for when YouTube asks to sign in", cookieValue(ck.state), "youtube-cookies"),
        sub("Download pool", "A pool of VPN exits that takes turns with the other download routes", poolValue(dpool), "download-pool"),
        row(h("label", { for: "download_wait" }, "Wait between downloads"),
          h("span", { class: "kt-row", style: "margin-left:auto; flex-wrap:nowrap" },
            h("input", { id: "download_wait", class: "kt-input num", type: "number", min: 0, max: 3600, step: 5, value: st.download_wait_s ?? 180,
              onchange: (e) => run(async () => {
                const n = Math.max(0, Math.min(3600, Math.round(+e.target.value || 0)));
                e.target.value = n;
                await api("/settings", { method: "PUT", body: { download_wait_s: n } });
                toast(n ? `About ${n} seconds between downloads, from the next one` : "No wait between downloads, from the next one");
              }) }), h("span", { class: "kt-muted" }, "seconds")),
          "Varies a third either way. Lower with the pool on; raise it if YouTube starts refusing")),
      group("This page",
        sub("Appearance", null, val(theme), "appearance"),
        sub("Change password", null, val("›"), "password"))),
    h("button", { class: "kt-btn kt-btn--quiet", type: "button", style: "align-self:flex-start", onclick: () => run(async () => {
      await api("/auth/logout", { method: "POST" });
      signIn();
    }) }, "Sign out"));
}

// How much room videos may take (was Settings › Library size): lives at the foot of Downloads (nav audit N5).
async function drawLibrarySize(box) {
  const st = await api("/settings");
  const cap = h("input", { id: "cap", class: "kt-input num", type: "number", min: 1, value: st.storage_cap_gb });
  const pct = Math.min(100, (st.library_gb / st.storage_cap_gb) * 100);
  fill(box,
    h("div", { class: "panel" },
      h("div", { class: "kt-row", style: "justify-content:space-between" }, h("strong", {}, `${st.library_gb} GB of ${st.storage_cap_gb} GB`), h("span", { class: "kt-muted" }, `${st.library_videos} videos`)),
      h("div", { class: "kt-bar kt-bar--time" + (pct > 90 ? " kt-bar--low" : "") }, h("i", { style: `width:${pct}%` })),
      st.disk ? h("div", { class: "kt-muted" }, `${st.disk.free_gb} GB free on the server's disk`) : null),
    h("form", { class: "kt-list", onsubmit: (e) => { e.preventDefault(); run(async () => {
      const btn = e.currentTarget.querySelector("button");
      busy(btn);
      try { await api("/settings", { method: "PUT", body: { storage_cap_gb: +cap.value || 500 } }); } finally { busy(btn, false); }
      toast(`Most room for videos: ${+cap.value || 500} GB`);
      kickActivity();
      await drawLibrarySize(box);
    }); } }, row(h("label", { for: "cap" }, "Most room for videos, GB"), h("span", { class: "kt-row", style: "gap:8px; flex-wrap:nowrap" }, cap, h("button", { class: "kt-btn kt-btn--quiet" }, "Save")))),
    h("p", { class: "kt-muted", style: "margin:0" }, "When the library reaches this size, downloads pause until you raise it or delete videos. Channel keeping rules (on each subscription) free up room."));
}

function viewAppearance() {
  const choices = [["system", "Same as this device"], ["light", "Light"], ["dark", "Dark"]];
  const list = h("div", { class: "kt-list" });
  const draw = () => fill(list, choices.map(([v, label]) => h("button", { class: "kt-list__row", type: "button", style: "width:100%; background:none; border:0; font:inherit; color:inherit; text-align:left; cursor:pointer",
    "aria-pressed": getTheme() === v ? "true" : "false", onclick: () => { setTheme(v); draw(); } },
    h("span", { class: "kt-list__text" }, label), getTheme() === v ? icon("check") : null)));
  draw();
  screen("Appearance", { back: "settings" }, list,
    h("p", { class: "kt-muted", style: "margin:0" }, "Kept on this device only, so a phone and a computer can differ."));
}

// ---- shared by Downloads, Jobs and the activity pill ---------------------------------------------------------------

const when = (t) => {
  if (!t) return "";
  const d = t - Date.now() / 1000, a = Math.abs(d);
  const txt = a < 90 ? "a minute" : a < 3600 ? `${Math.round(a / 60)} min` : a < 86400 ? `${Math.round(a / 3600)} h` : `${Math.round(a / 86400)} days`;
  return d > 0 ? (a < 60 ? "any moment" : `in ${txt}`) : a < 60 ? "just now" : `${txt} ago`;
};
const clock = (s) => {
  s = Math.max(0, Math.round(s || 0));
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${mm}:${String(ss).padStart(2, "0")}`;
};
const took = (s) => (s < 60 ? `${Math.max(1, Math.round(s))}s` : s < 3600 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`);
const bytesText = (n) => (!n ? "" : n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} GB` : `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB`);
// "42% · 120.3 MB / 286 MB · 4.2 MB/s · ETA 0:39"
const progressLine = (d) => [`${Math.round(d.percent)}%`, d.total ? `${bytesText(d.downloaded)} / ${bytesText(d.total)}` : null,
  d.speed ? `${bytesText(d.speed)}/s` : null, d.eta != null ? `ETA ${clock(d.eta)}` : null].filter(Boolean).join(" · ");

// Update a list in place, by key, so buttons and bars are not replaced under a finger every few seconds.
function sync(container, items, keyOf, create, update) {
  const have = new Map([...container.children].filter((el) => el.dataset.key).map((el) => [el.dataset.key, el]));
  const kept = new Set();
  let prev = null;
  for (const it of items) {
    const k = String(keyOf(it));
    let el = have.get(k);
    if (!el) { el = create(it); el.dataset.key = k; }
    kept.add(el);
    update(el, it);
    const want = prev ? prev.nextSibling : container.firstChild;
    if (el !== want) container.insertBefore(el, want);
    prev = el;
  }
  for (const el of [...container.children]) if (!kept.has(el)) el.remove();
}
// Only redraw a block when what it shows has changed.
function fillIfChanged(el, sig, build) {
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  fill(el, build());
}

// ---- Downloads: live progress, what's waiting, history (ADR 0032, revised; after an earlier download manager) ----------------------

const dlState = { status: "all", q: "", page: 1 };

async function viewDownloads(toSize = false) {
  const head = h("div", { class: "kt-row" });
  const banners = h("div", { class: "kt-stack", style: "gap:8px" });
  const activeBox = h("div", { class: "kt-stack dl-active", style: "gap:12px" });
  const activeHead = h("h2", { class: "kt-label" }, "Downloading now");
  const activeEmpty = h("div", { class: "kt-muted" });
  const queueWrap = h("div", { class: "kt-stack", style: "gap:8px" });
  const histBox = h("div", { class: "kt-stack", style: "gap:0" }, skelRows(3));
  const pager = h("div", { class: "kt-row", style: "justify-content:space-between" });
  const storage = h("div", { class: "kt-stack", style: "gap:8px" }, skelRows(1));
  const sizeHead = h("h2", { class: "kt-label", id: "library-size" }, "Library size");
  const toSizeBox = () => sizeHead.scrollIntoView({ behavior: "smooth", block: "start" });
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Show" });
  const search = h("input", { class: "kt-input kt-input--search", type: "search", value: dlState.q, placeholder: "Search downloads", "aria-label": "Search downloads" });
  let counts = null, lastCounts = "";

  const act = (path, msg) => run(async () => { await api(path, { method: "POST" }); if (msg) toast(msg); kickActivity(); await tick(); loadHistory(); });

  const chOf = (r) => ({ id: r.container_id, ext: r.container_external_id, title: r.channel, thumb: r.container_thumb, source: r.container_source });
  // The route a running download leaves by (ADR 0048): the pool's exit, the home line, or a tunnel by its name.
  const routeText = (d) => d.route === "pool" ? (d.exit ? `Pool, exit ${d.exit}` : "Pool")
    : d.route === "ipv4" ? "Home line" : d.route === "ipv6" ? "Home line, IPv6" : d.route ? `Tunnel ${d.route}` : "";
  const card = (d) => {
    const stop = h("button", { class: "kt-btn dl-stop", type: "button", onclick: () => { busy(stop); stop.textContent = "Stopping…"; act(`/downloads/${d.job_id}/stop`); } }, "Stop");
    return h("div", { class: "dl-card" },
      h("a", { class: "dl-card__thumb", href: `#video/${d.item_id}`, "aria-label": d.title }, thumb(d.thumb)),
      h("div", { class: "dl-card__body" },
        h("a", { class: "kt-video__title linkish", href: `#video/${d.item_id}` }, d.title),
        chanLink(chOf(d)),
        h("div", { class: "kt-bar dl-bar", role: "progressbar", "aria-label": "Download", "aria-valuemin": 0, "aria-valuemax": 100 }, h("i")),
        h("div", { class: "dl-line" }),
        h("span", { class: "kt-tag dl-phase" }),
        h("div", { class: "dl-route", hidden: true })),
      stop);
  };
  const updateCard = (el, d) => {
    const has = d.percent != null;
    const bar = el.querySelector(".dl-bar"), line = el.querySelector(".dl-line"), phase = el.querySelector(".dl-phase"), stop = el.querySelector(".dl-stop");
    bar.hidden = !has;
    line.hidden = !has;
    phase.hidden = has;
    if (has) {
      bar.setAttribute("aria-valuenow", Math.round(d.percent));
      bar.firstChild.style.width = `${d.percent}%`;
      line.textContent = progressLine(d) + (d.phase && d.phase !== "Downloading" ? ` · ${d.phase.toLowerCase()}` : "");
    } else phase.textContent = d.stopping ? "Stopping…" : d.phase;
    if (d.stopping && !stop.hasAttribute("aria-busy")) { busy(stop); stop.textContent = "Stopping…"; }
    const where = routeText(d), route = el.querySelector(".dl-route");
    route.hidden = !where;
    fillIfChanged(route, where, () => (where ? [icon(d.route === "pool" ? "pool" : "home"), where] : []));
  };

  const drawActive = (a) => {
    counts = a.counts;
    // Keep the pill in step with this page instead of waiting for its own slower poll.
    if (lastActivity && (lastActivity.downloads.length !== a.active.length || lastActivity.queued !== counts.waiting)) kickActivity();
    fillIfChanged(head, `${a.paused}|${counts.failed}`, () => [
      h("button", { class: "kt-btn" + (a.paused ? " kt-btn--primary" : ""), type: "button", onclick: (e) => run(async () => {
        busy(e.currentTarget);
        await api("/settings", { method: "PUT", body: { downloads_paused: !a.paused } });
        toast(a.paused ? "Downloads resumed" : a.active.length > 1 ? "Paused. The ones in progress finish." : "Paused. The one in progress finishes.");
        kickActivity();
        await tick();
      }) }, a.paused ? "Resume downloads" : "Pause downloads"),
      counts.failed ? h("button", { class: "kt-btn", type: "button", onclick: (e) => {
        const b = e.currentTarget;
        if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = `Tap again to retry ${counts.failed}`; return; }
        act("/downloads/retry-failed", `Trying ${counts.failed} again`);
      } }, `Retry all failed (${counts.failed})`) : null]);
    // Fewer exits free in the pool than downloads at once (ADR 0048): the rest wait, and this says until when.
    const held = !a.paused && !a.storage_full && a.pool_wait && a.queued.some((q) => !q.retry_at || q.retry_at * 1000 <= Date.now()) ? a.pool_wait : null;
    const heldAt = held && held.until ? new Date(held.until * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
    fillIfChanged(banners, `${a.paused}|${a.storage_full}|${counts.waiting}|${held ? `${a.active.length}/${a.at_once}/${heldAt}` : ""}`, () => [
      held ? h("div", { class: "kt-banner kt-banner--warn", role: "status" }, h("span", {},
        h("strong", {}, `${a.active.length} of ${a.at_once} downloading. `),
        `The pool has no ${a.active.length ? "other " : ""}exit free for YouTube ${heldAt ? `until ${heldAt}` : "just now"}. The rest wait; nothing is lost.`)) : null,
      a.paused ? h("div", { class: "kt-banner kt-banner--warn" }, h("span", {}, h("strong", {}, "Downloads are paused. "), counts.waiting ? `${counts.waiting} waiting.` : "Nothing is waiting.")) : null,
      a.storage_full ? h("div", { class: "kt-banner kt-banner--bad" }, h("span", {}, h("strong", {}, "The library is full. "), "Downloads wait until you raise the size limit or delete videos. ",
        h("a", { href: "#downloads", onclick: (e) => { e.preventDefault(); toSizeBox(); } }, "Library size ↓"))) : null]);
    sync(activeBox, a.active, (d) => d.job_id, card, updateCard);
    activeBox.classList.toggle("dl-active--many", a.active.length > 1);
    fillIfChanged(activeHead, String(a.active.length), () => (a.active.length > 1 ? `Downloading now (${a.active.length})` : "Downloading now"));
    activeEmpty.hidden = a.active.length > 0;
    const ready = a.queued.some((q) => !q.retry_at || q.retry_at * 1000 <= Date.now());
    activeEmpty.textContent = a.paused ? "Nothing downloading while paused." : ready ? "Starting the next one…" : "Nothing downloading.";
    fillIfChanged(queueWrap, a.queued.map((q) => `${q.job_id}:${q.retry_at ? when(q.retry_at) : ""}`).join(",") + "|" + counts.waiting, () => (a.queued.length ? [
      h("h2", { class: "kt-label" }, `Up next (${counts.waiting})`),
      h("div", { class: "kt-list" }, a.queued.slice(0, 10).map((q) => h("div", { class: "kt-list__row dl-queue" },
        thumb(q.thumb, { style: "width:72px; flex:none" }),
        h("span", { class: "kt-list__text" }, q.title, chanLink(chOf(q)),
          q.retry_at ? h("span", { class: "kt-muted dl-retry", title: q.error }, `YouTube refused it (try ${q.attempts}). Trying again ${q.retry_at * 1000 > Date.now() ? when(q.retry_at) : "next"}.`) : null),
        iconBtn("x", "Take out of the queue", () => act(`/downloads/${q.job_id}/stop`, "Taken out of the queue"))))),
      counts.waiting > 10 ? h("div", { class: "kt-muted" }, `and ${counts.waiting - 10} more`) : null] : []));
    const sig = `${counts.done}|${counts.failed}|${counts.stopped}`;
    if (lastCounts && sig !== lastCounts) loadHistory();
    lastCounts = sig;
  };

  const drawSeg = () => fill(seg, [["all", "All"], ["done", "Done"], ["failed", "Failed"], ["stopped", "Stopped"]].map(([v, label]) =>
    h("button", { type: "button", "aria-pressed": dlState.status === v ? "true" : "false", onclick: () => { dlState.status = v; dlState.page = 1; drawSeg(); loadHistory(); } },
      label + (counts && v !== "all" && counts[v] ? ` ${counts[v]}` : ""))));

  const histRow = (r) => {
    const tag = r.status === "done" ? h("span", { class: "kt-tag kt-tag--ok" }, "Done") : r.status === "failed" ? h("span", { class: "kt-tag kt-tag--bad" }, "Failed") : h("span", { class: "kt-tag" }, "Stopped");
    const meta = [r.finished_at ? when(r.finished_at) : null, bytesText(r.bytes),
      r.status === "done" && r.started_at && r.finished_at ? `took ${took(r.finished_at - r.started_at)}` : null];
    return h("div", { class: "dl-hist" },
      h("a", { href: `#video/${r.item_id}`, "aria-label": r.title }, thumb(r.thumb, { time: r.duration_s, style: "width:104px" })),
      h("div", { class: "dl-card__body" },
        h("a", { class: "kt-video__title linkish", href: `#video/${r.item_id}` }, r.title),
        h("div", { class: "dl-meta" }, chanLine(chOf(r), [], meta)),
        h("div", { class: "dl-cell" }, chanLink(chOf(r))),
        h("div", { class: "kt-row", style: "gap:6px" }, tag, r.status === "done" && r.approval === "waiting" ? h("span", { class: "kt-tag kt-tag--warn" }, "Waiting in Approve") : null),
        r.status === "failed" && r.error ? h("div", { class: "err dl-error", title: r.error }, r.error.replace(/^ERROR:\s*/, "").slice(0, 180)) : null),
      h("span", { class: "kt-muted dl-cell" }, bytesText(r.bytes)),
      h("span", { class: "kt-muted dl-cell" }, r.status === "done" && r.started_at && r.finished_at ? took(r.finished_at - r.started_at) : ""),
      h("span", { class: "kt-muted dl-cell" }, r.finished_at ? when(r.finished_at) : ""),
      h("span", { class: "dl-act" }, r.status !== "done" ? iconBtn("retry", "Try again", () => act(`/downloads/${r.job_id}/retry`, "Back in the queue")) : null));
  };
  const loadHistory = () => run(async () => {
    const p = new URLSearchParams({ status: dlState.status, q: dlState.q, page: dlState.page });
    const hst = await api("/downloads/history?" + p);
    if (hst.page > hst.pages) { dlState.page = hst.pages; return loadHistory(); }
    drawSeg();
    fill(histBox, hst.rows.length ? [h("div", { class: "dl-hist dl-hist--head kt-muted" }, h("span", {}), h("span", {}, "Video"), h("span", {}, "Size"), h("span", {}, "Took"), h("span", {}, "When"), h("span", {})), hst.rows.map(histRow)] : h("div", { class: "empty" }, dlState.q || dlState.status !== "all" ? "Nothing matches." : "No downloads yet. Search in the Library to add videos or subscribe to a channel."));
    fill(pager, hst.pages > 1 ? [
      h("button", { class: "kt-btn kt-btn--quiet", type: "button", disabled: hst.page <= 1, onclick: () => { dlState.page--; loadHistory(); } }, "Newer"),
      h("span", { class: "kt-muted" }, `Page ${hst.page} of ${hst.pages} · ${hst.total} downloads`),
      h("button", { class: "kt-btn kt-btn--quiet", type: "button", disabled: hst.page >= hst.pages, onclick: () => { dlState.page++; loadHistory(); } }, "Older")] : []);
  });
  let typing = null;
  search.addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(() => { dlState.q = search.value.trim(); dlState.page = 1; loadHistory(); }, 300); });

  let inflight = false, downloading = 0;
  const tick = async () => {
    if (inflight) return;
    inflight = true;
    try { const a = await api("/downloads/active"); downloading = a.active.length; drawActive(a); } finally { inflight = false; }
  };

  screen("Downloads", {},
    head, banners,
    activeHead, activeBox, activeEmpty,
    queueWrap,
    h("h2", { class: "kt-label" }, "History"), seg, search, histBox, pager,
    sizeHead, storage);
  drawSeg();
  await tick();
  loadHistory();
  const sized = drawLibrarySize(storage).catch(() => fill(storage));
  if (toSize) sized.then(toSizeBox);
  // Every 2 s while a video downloads, every 10 s between downloads, and no asking at all while the page is out of
  // sight. It was every 2 s whatever happened: three pages left open (in the Home Assistant app and on tablets) asked
  // around the clock (2026-12-20). A hidden page looks again every 2 s, without asking, so it is current on return.
  const me = ++dlLoop;
  const loop = async () => {
    if (me !== dlLoop || location.hash !== "#downloads") return;
    if (!document.hidden) await tick().catch(() => {});
    if (me === dlLoop && location.hash === "#downloads") timer = setTimeout(loop, document.hidden ? 2000 : downloading ? 2000 : 10000);
  };
  timer = setTimeout(loop, downloading ? 2000 : 10000);
}

// ---- Jobs: what the server does on its own schedule (ADR 0032) ---------------------------------------------------

async function viewJobs() {
  const list = h("div", { class: "kt-stack", style: "gap:12px" });
  const notes = h("div", { class: "kt-stack", style: "gap:8px" });
  const units = [["min", 60], ["hours", 3600], ["days", 86400]];
  const split = (s) => (s % 86400 === 0 ? [s / 86400, 86400] : s % 3600 === 0 ? [s / 3600, 3600] : [Math.round(s / 60), 60]);

  const card = (j) => {
    const btn = h("button", { class: "kt-btn job-go", type: "button" });
    const el = h("div", { class: "job-card" },
      h("div", { class: "job-card__head" },
        h("div", {}, h("div", { class: "job-card__title" }, j.label), h("div", { class: "kt-muted" }, j.about)), btn),
      h("div", { class: "kt-row job-status", style: "gap:8px" }),
      h("div", { class: "err job-error", style: "font-size:14px" }));
    btn.addEventListener("click", () => run(async () => {
      const now = el._job;
      busy(btn);
      try {
        await api(`/background-jobs/${now.name}/${now.running ? "stop" : "run"}`, { method: "POST" });
        kickActivity();
        await tick();
      } finally { busy(btn, false); }
    }));
    if (j.every_s) {
      const [n, unit] = split(j.every_s);
      const num = h("input", { class: "kt-input num", type: "number", min: 1, value: n, "aria-label": `${j.label}: how often` });
      const sel = h("select", { class: "kt-input", "aria-label": "Unit" }, units.map(([name, secs]) => h("option", { value: secs, selected: secs === unit }, name)));
      el.append(h("form", { class: "kt-row job-sched", onsubmit: (e) => { e.preventDefault(); run(async () => {
        const minutes = Math.round(((+num.value || 0) * +sel.value) / 60);
        if (minutes < 5) throw new Error("Five minutes is the shortest.");
        await api(`/background-jobs/${j.name}/schedule`, { method: "PUT", body: { minutes } });
        toast(`${j.label}: every ${num.value} ${sel.selectedOptions[0].textContent}`);
        await tick();
      }); } }, h("span", { class: "kt-muted" }, "Every"), num, sel, h("button", { class: "kt-btn kt-btn--quiet" }, "Save"), h("span", { class: "kt-muted job-next" })));
    }
    return el;
  };
  const update = (el, j) => {
    el._job = j;
    const btn = el.querySelector(".job-go"), last = j.last;
    btn.textContent = j.running ? "Stop" : "Run now";
    btn.hidden = j.running && !j.stoppable;
    btn.disabled = !j.running && !j.enabled;
    const badge = j.running ? h("span", { class: "kt-tag kt-tag--busy" }, h("span", { class: "kt-spinner" }), "Running")
      : !j.enabled ? h("span", { class: "kt-tag" }, "Off")
      : last && last.state === "failed" ? h("span", { class: "kt-tag kt-tag--bad" }, "Error") : h("span", { class: "kt-tag" }, "Idle");
    const text = j.running ? (j.note || "Working…")
      : !j.enabled ? j.disabled_note
      : last ? [`Last run ${when(last.finished_at || last.started_at)}`, last.finished_at ? `took ${took(last.finished_at - last.started_at)}` : null, last.state === "stopped" ? "stopped" : last.result].filter(Boolean).join(" · ")
      : "Not run yet";
    fillIfChanged(el.querySelector(".job-status"), `${j.running}|${j.enabled}|${last && last.id}|${text}`, () => [badge, h("span", { class: "kt-muted" }, text)]);
    const err = el.querySelector(".job-error");
    err.hidden = !(last && last.state === "failed" && last.error && !j.running);
    err.textContent = last && last.error ? last.error.slice(0, 120) : "";
    const next = el.querySelector(".job-next");
    if (next) next.textContent = j.running ? "" : j.next_at ? `· next ${when(j.next_at)}` : "· paused";
  };

  let first = true;
  const pauseRow = h("div", { class: "kt-list" });
  const tick = async () => {
    const bg = await api("/background-jobs");
    const yt = bg.ytdlp || {};
    if (first) {
      first = false;
      fill(pauseRow, row("Pause scheduled jobs", switchBtn(bg.checks_paused, "Pause scheduled jobs", (v) => run(async () => {
        await api("/background-jobs/pause", { method: "PUT", body: { checks_paused: v } });
        kickActivity();
        await tick();
      })), "Run now still works while paused"));
    }
    fillIfChanged(notes, `${bg.checks_paused}|${yt.have}|${yt.newest}`, () => [
      bg.checks_paused ? h("div", { class: "kt-banner kt-banner--warn" }, h("span", {}, "Scheduled jobs are paused.")) : null,
      yt.have && yt.newest && yt.have !== yt.newest ? h("div", { class: "kt-banner kt-banner--warn" }, h("span", {}, h("strong", {}, `yt-dlp ${yt.newest} is out. `), `This server has ${yt.have}. `),
        h("button", { class: "kt-btn kt-btn--primary", type: "button", onclick: (e) => run(async () => {
          busy(e.currentTarget);
          const r = await api("/ytdlp/update", { method: "POST" });
          toast(r.updated ? `yt-dlp ${r.version} is in use now.` : `yt-dlp ${r.version} is already the newest.`);
          first = true;
          await tick();
        }) }, "Update yt-dlp")) : null]);
    drawLive(bg);
    // Leave the cards alone while a schedule box is being typed in. Only a box or a dropdown counts: a pressed
    // Run now / Save button keeps focus too, and treating that as typing froze the page after any click.
    if (!list.querySelector("input:focus, select:focus") || !list.children.length) sync(list, bg.jobs, (j) => j.name, card, update);
  };

  // Running now: every job at work, imports included (they have no card). Up next: the schedule, soonest first.
  // Jobs never wait in a line: a job runs, or waits for its time.
  const runBox = h("div", { class: "kt-list" }), runEmpty = h("div", { class: "kt-muted" }, "Nothing running.");
  const nextBox = h("div", { class: "kt-list" });
  const liveRow = (r) => h("div", { class: "kt-list__row" }, h("span", { class: "kt-spinner" }),
    h("span", { class: "kt-list__text" }, h("span", { class: "live-label" }), h("span", { class: "kt-muted live-note" })),
    h("button", { class: "kt-btn kt-btn--quiet live-stop", type: "button", onclick: (e) => run(async () => {
      busy(e.currentTarget);
      e.currentTarget.textContent = "Stopping…";
      await api(`/background-jobs/${r.name}/stop`, { method: "POST" });
      kickActivity();
    }) }, "Stop"));
  const liveUpdate = (el, r, now) => {
    el.querySelector(".live-label").textContent = r.label;
    el.querySelector(".live-note").textContent = [r.note, `for ${took(now - r.started_at)}`].filter(Boolean).join(" · ");
    el.querySelector(".live-stop").hidden = !r.stoppable;
  };
  const drawLive = (bg) => {
    sync(runBox, bg.running, (r) => r.name, liveRow, (el, r) => liveUpdate(el, r, bg.now));
    runBox.hidden = !bg.running.length;
    runEmpty.hidden = bg.running.length > 0;
    const every = (s) => (s % 86400 === 0 ? `every ${s / 86400 === 1 ? "day" : `${s / 86400} days`}` : s % 3600 === 0 ? `every ${s / 3600 === 1 ? "hour" : `${s / 3600} hours`}` : `every ${Math.round(s / 60)} min`);
    const next = bg.jobs.filter((j) => j.next_at && !j.running).sort((a, b) => a.next_at - b.next_at).slice(0, 5);
    const rows = next.map((j) => [j.label, when(j.next_at), j.every_s ? every(j.every_s) : ""]);
    fillIfChanged(nextBox, `${bg.checks_paused}|${JSON.stringify(rows)}`, () => bg.checks_paused
      ? row("Paused", null, "Nothing starts on its own until you turn the pause off. Run now still works.")
      : rows.length ? rows.map(([label, at, often]) => row(label, h("span", { class: "kt-list__value" }, at), often))
      : row("Nothing scheduled", null));
  };

  screen("Jobs", {},
    h("p", { class: "kt-muted", style: "margin:0" }, "What the server does on its own. Video downloads have their own page."),
    pauseRow, notes,
    h("h2", { class: "kt-label" }, "Running now"), runBox, runEmpty,
    h("h2", { class: "kt-label" }, "Up next"), nextBox,
    h("h2", { class: "kt-label" }, "All jobs"), list);
  fill(list, skelRows(3));
  await tick().catch((e) => { fill(list); throw e; });
  timer = setInterval(() => { if (location.hash === "#jobs") tick().catch(() => {}); }, 3000);
}

// ---- the activity pill, on every screen (ADR 0032, revised; after an earlier download manager's "scrobbler") -----------------------
// One small pill that is always there: a dot, a label, a count. Tap it for the panel. Both are built once and
// updated in place, so the panel stays open and steady while the numbers change.

const activityEl = document.getElementById("activity");
activityEl.className = "scrob";
let activityTimer = null, lastActivity = null;

// Downloads have stalled: videos wait and nothing has come down for a day (ADR 0023, revised 2026-12-05). The pill
// alone went unseen for nine days, so the pages a parent opens first say it in a banner, with since when and why.
const STALL_ON = new Set(["kids", "library", "downloads"]);
let viewName = "";  // the screen on show, set by the router
const stallBox = h("div", { class: "kt-banner kt-banner--bad", role: "status", hidden: true });

function drawStall(a) {
  const s = a.stalled;
  stallBox.hidden = !s;
  if (!s) return;
  const onBreak = s.break_until && s.break_until * 1000 > Date.now();
  const at = (t, opts) => new Date(t * 1000).toLocaleString(undefined, opts);
  const breaks = s.breaks ? `${s.breaks} break${s.breaks > 1 ? "s" : ""} in a row` : "";
  const why = s.reason === "youtube"
    ? `YouTube keeps answering “confirm you’re not a bot”${breaks ? `: ${breaks}` : ""}.${onBreak ? ` The next try is at ${at(s.break_until, { hour: "numeric", minute: "2-digit" })}.` : ""}`
    : s.last_error ? `The last error: ${s.last_error}` : "";
  fillIfChanged(stallBox, `${s.since}|${when(s.since)}|${s.waiting}|${why}|${onBreak}|${viewName}`, () => [
    h("span", {},
      h("strong", {}, `Nothing has downloaded since ${at(s.since, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" })} (${when(s.since)}). `),
      `${s.waiting} video${s.waiting > 1 ? "s are" : " is"} waiting. `, why),
    onBreak ? h("button", { class: "kt-btn kt-btn--sm", type: "button", onclick: (e) => run(async () => {
      busy(e.currentTarget);
      await api("/youtube-break/end", { method: "POST" });
      toast("Downloads carry on now. If YouTube says no again, they take another break.");
      kickActivity();
    }) }, "Resume now") : null,
    viewName !== "downloads" ? h("a", { class: "kt-btn kt-btn--sm kt-btn--quiet", href: "#downloads" }, "Downloads →") : null]);
}
const scrob = {
  dot: h("span", { class: "scrob-dot" }), label: h("strong", { class: "scrob-label" }), suffix: h("span", { class: "scrob-suffix" }),
  chips: h("span", { class: "kt-row", style: "gap:4px" }), jobs: h("div", { class: "scrob-sec" }), errors: h("div", { class: "scrob-sec" }),
  dlTitle: h("div", { class: "scrob-title" }), dls: h("div", { class: "scrob-dls" }), dlMore: h("div", { class: "kt-muted scrob-more" }),
  empty: h("div", { class: "kt-muted" }),
};
scrob.panel = h("div", { class: "scrob-panel", role: "dialog", "aria-label": "Background activity", hidden: true },
  h("div", { class: "scrob-head" }, h("strong", {}, "Background activity"), scrob.chips),
  scrob.jobs, scrob.errors, scrob.dlTitle, scrob.dls, scrob.dlMore, scrob.empty,
  h("div", { class: "scrob-foot" }, h("a", { href: "#downloads" }, "Downloads →"), h("a", { href: "#jobs" }, "Jobs →")));
scrob.pill = h("button", { class: "scrob-pill", type: "button", "aria-expanded": "false", onclick: () => setScrob(scrob.panel.hidden) },
  scrob.dot, scrob.label, scrob.suffix,
  h("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", class: "scrob-chev" }, h("path", { d: "M6 15l6-6 6 6" })));
activityEl.append(scrob.panel, scrob.pill);

function setScrob(open) {
  scrob.panel.hidden = !open;
  scrob.pill.setAttribute("aria-expanded", String(open));
  activityEl.classList.toggle("open", open);
  if (open) { drawActivity(); kickActivity(); }
}
document.addEventListener("click", (e) => { if (!scrob.panel.hidden && !activityEl.contains(e.target)) setScrob(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") setScrob(false); });
window.addEventListener("hashchange", () => setScrob(false));

function kickActivity() { clearTimeout(activityTimer); pollActivity(); }

async function pollActivity() {
  clearTimeout(activityTimer);
  try { lastActivity = await api("/activity"); } catch { /* keep showing the last answer */ }
  drawActivity();
  const a = lastActivity;
  // Quick only while something is actually running; a queue waiting out the gap between downloads changes slowly.
  const busyNow = a && (a.running.length || a.downloads.length);
  const waiting = a && a.queued && !a.downloads_paused;
  activityTimer = setTimeout(pollActivity, document.hidden ? 30000 : busyNow ? 2500 : !scrob.panel.hidden || waiting ? 5000 : 8000);
}

function drawActivity() {
  const a = lastActivity;
  if (!a || nav.hidden) return (activityEl.hidden = true);
  activityEl.hidden = false;
  drawStall(a);
  const dl = a.downloads, known = dl.filter((d) => d.percent != null);
  const avg = known.length ? Math.round(known.reduce((x, d) => x + d.percent, 0) / known.length) : null;
  let state = "idle", label = "All quiet", suffix = "";
  // YouTube asked for a break ("confirm you're not a bot"): downloads wait until it is over.
  const brk = a.youtube_break && a.youtube_break.until * 1000 > Date.now() ? a.youtube_break : null;
  const brkAt = brk ? new Date(brk.until * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "";
  if (!dl.length && a.stalled) {
    state = "error";
    label = "Downloads have stalled";
    suffix = brk ? `next try at ${brkAt}` : `${a.stalled.waiting} waiting`;
  } else if (!dl.length && brk) {
    state = "warn";
    label = "YouTube asked for a break";
    suffix = `downloads resume at ${brkAt}`;
  } else if (dl.length || (a.queued && !a.downloads_paused && !a.storage_full)) {
    state = "run";  // between two downloads there is a short gap with nothing active: still downloading
    label = dl.length > 1 ? `${dl.length} downloading` : "Downloading";
    suffix = [avg != null ? `${avg}%` : dl.length ? dl[0].phase : null, a.queued ? `${a.queued} waiting` : null, a.running.length ? `+${a.running.length} job${a.running.length > 1 ? "s" : ""}` : null].filter(Boolean).join(" · ");
  } else if (a.running.length) {
    state = "run";
    label = a.running[0].label;
    suffix = a.running.length > 1 ? `+${a.running.length - 1}` : "";
  } else if (a.failed || a.errors.length) {
    state = "error";
    label = a.failed ? `${a.failed} download${a.failed > 1 ? "s" : ""} failed` : `${a.errors[0].label}: error`;
    suffix = a.failed && a.errors.length ? `+${a.errors.length}` : !a.failed && a.errors.length > 1 ? `+${a.errors.length - 1}` : "";
  } else if (a.imports && a.imports.length) {
    // An import that is ready to review, stopped, or finished, until the parent opens it.
    const im = a.imports[0];
    state = "news";
    label = im.state === "done" ? "Import finished" : im.stopped ? "Import stopped" : "Import ready to review";
    suffix = im.state === "done" && im.added ? `${im.added} added` : "";
  } else if (a.downloads_paused || a.checks_paused) {
    state = "warn";
    label = a.downloads_paused && a.checks_paused ? "Paused" : a.downloads_paused ? "Downloads paused" : "Jobs paused";
    suffix = a.downloads_paused && a.queued ? `${a.queued} waiting` : "";
  }
  activityEl.dataset.state = state;
  // The nav's Downloads and Jobs places carry a count when something needs a look, like Approve does.
  for (const [id, n] of [["downloads-dot", a.failed], ["jobs-dot", a.errors.length]]) {
    const dot = document.getElementById(id);
    dot.textContent = n || "";
    dot.hidden = !n;
  }
  scrob.dot.className = `scrob-dot scrob-dot--${state}`;
  scrob.label.textContent = label;
  scrob.suffix.textContent = suffix ? `· ${suffix}` : "";
  if (scrob.panel.hidden) return;

  fillIfChanged(scrob.chips, `${a.downloads_paused}|${a.checks_paused}`, () => [
    a.downloads_paused ? h("span", { class: "kt-tag kt-tag--warn" }, "downloads paused") : null,
    a.checks_paused ? h("span", { class: "kt-tag kt-tag--warn" }, "jobs paused") : null]);
  fill(scrob.jobs, a.running.length ? [h("div", { class: "scrob-title" }, "Jobs"), a.running.map((r) => h("div", { class: "scrob-row" },
    h("span", { class: "kt-spinner" }), h("span", { class: "scrob-name" }, r.label, r.note ? h("span", { class: "kt-muted" }, ` ${r.note}`) : null),
    h("span", { class: "kt-muted" }, took(a.now - r.started_at))))] : []);
  const ims = a.imports || [];
  fillIfChanged(scrob.errors, `${a.failed}|${a.errors.map((e) => e.id).join(",")}|${ims.map((i) => `${i.id}${i.state}${i.stopped}`).join(",")}|${brkAt}`, () => (a.failed || a.errors.length || ims.length || brk ? [h("div", { class: "scrob-title" }, "Needs a look"),
    brk ? h("div", { class: "scrob-row" }, h("span", { class: "scrob-dot scrob-dot--warn" }),
      h("span", { class: "scrob-name" }, `YouTube asked for a break. Downloads wait until ${brkAt}${a.queued ? ` (${a.queued} waiting)` : ""}.`),
      h("button", { class: "kt-btn kt-btn--sm kt-btn--quiet", type: "button", onclick: (e) => run(async () => {
        busy(e.currentTarget);
        await api("/youtube-break/end", { method: "POST" });
        toast("Downloads carry on now. If YouTube says no again, they take another break.");
        kickActivity();
      }) }, "Resume now")) : null,
    ims.map((i) => h("a", { class: "scrob-row", href: `#import/${i.id}` }, h("span", { class: "scrob-dot scrob-dot--news" }),
      h("span", { class: "scrob-name" }, i.state === "done" ? `Import finished${i.added ? `: ${i.added} added` : ""}` : i.stopped ? "Import stopped: the rest wait for you" : "Import ready to review"),
      h("span", {}, "Open →"))),
    a.failed ? h("a", { class: "scrob-row scrob-err", href: "#downloads", onclick: () => { dlState.status = "failed"; dlState.page = 1; } },
      h("span", { class: "scrob-dot scrob-dot--error" }), h("span", { class: "scrob-name" }, `${a.failed} download${a.failed > 1 ? "s" : ""} failed`), h("span", {}, "Open →")) : null,
    a.errors.map((e) => h("a", { class: "scrob-row scrob-err", href: "#jobs", title: e.error },
      h("span", { class: "scrob-dot scrob-dot--error" }), h("span", { class: "scrob-name" }, `${e.label}: ${e.error.slice(0, 44)}`)))] : []));
  scrob.dlTitle.hidden = !dl.length;
  scrob.dlTitle.textContent = `Downloads · ${dl.length} active${a.queued ? ` · ${a.queued} waiting` : ""}`;
  sync(scrob.dls, dl.slice(0, 4), (d) => d.job_id,
    (d) => h("div", { class: "scrob-dl" },
      h("div", { class: "scrob-row" }, h("a", { class: "scrob-name", href: `#video/${d.item_id}` }, d.title), h("span", { class: "kt-muted scrob-num" })),
      h("div", { class: "scrob-bar" }, h("i"))),
    (el, d) => {
      const has = d.percent != null;
      el.querySelector(".scrob-num").textContent = has ? [`${Math.round(d.percent)}%`, d.speed ? `${bytesText(d.speed)}/s` : null].filter(Boolean).join(" · ") : d.phase;
      const bar = el.querySelector(".scrob-bar");
      bar.classList.toggle("scrob-bar--phase", !has);
      bar.firstChild.style.width = has ? `${d.percent}%` : "100%";
    });
  scrob.dlMore.hidden = dl.length <= 4;
  scrob.dlMore.textContent = `+ ${dl.length - 4} more`;
  const quiet = !dl.length && !a.running.length;
  scrob.empty.hidden = !quiet;
  scrob.empty.textContent = quiet ? `Nothing running.${a.queued && a.downloads_paused ? ` ${a.queued} downloads wait while paused.` : ""}${a.next ? ` Next: ${a.next.label} ${when(a.next.at)}.` : ""}` : "";
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && !nav.hidden) kickActivity(); });

// Kept while the page is open, so allowing a title does not lose the section or search you were in.
const plexState = { title: "", items: null, filter: "", pick: null };

const plexPoster = (rk, title, cls = "") => {
  const el = h("div", { class: "poster " + cls });
  if (/^\d+$/.test(String(rk || ""))) {
    const img = h("img", { src: `../api/admin/plex/poster/${rk}`, alt: "", loading: "lazy" });
    img.onerror = () => fill(el, h("span", { class: "poster__letter" }, (title || "?").slice(0, 1)));
    fill(el, img);
  } else fill(el, h("span", { class: "poster__letter" }, (title || "?").slice(0, 1)));
  return el;
};

async function viewPlex() {
  const st = await api("/plex");
  if (!st.connected) {
    return screen("Plex", { back: "library" }, h("div", { class: "empty-state" }, h("h2", { class: "h-display" }, "Plex isn't connected"),
      h("p", { style: "margin:0" }, st.error || "Connect it once, then allow the shows and movies the boys may watch."),
      h("a", { class: "kt-btn kt-btn--primary", href: "#plex-connect" }, "Connect Plex")));
  }
  const allowed = new Set((st.allowed || []).map((a) => a.external_id));
  const results = h("div", { class: "kt-stack" });
  const allowedBox = h("div", { class: "kt-stack", style: "gap:8px" });
  const search = h("input", { id: "psearch", class: "kt-input kt-input--search", type: "search", value: plexState.filter,
    placeholder: "Search Plex, or filter what's shown", enterkeyhint: "search" });

  const drawAllowed = (list) => fill(allowedBox, list.length ? [h("h2", { class: "kt-label" }, `Already allowed (${list.length})`),
    h("div", { class: "kt-list" }, list.map((a) => h("a", { class: "kt-list__row", href: `#channel/${a.id}` },
      plexPoster(a.external_id, a.title, "poster--sm"),
      h("span", { class: "kt-list__text" }, a.title, h("span", { class: "kt-muted" }, `${a.ready} ready${a.unplayable ? ` · ${a.unplayable} won't play` : ""} · ${a.profile_ids.length ? "for " + namesOf(a.profile_ids) : "nobody yet"}`)),
      h("button", { class: "kt-btn kt-btn--danger", type: "button", onclick: (e) => { e.preventDefault(); run(async () => { await api(`/plex/containers/${a.id}`, { method: "DELETE" }); toast(`${a.title} removed. Plex keeps the files.`); refresh(); }); } }, "Remove"))))] : []);
  const refresh = () => api("/plex").then((fresh) => { allowed.clear(); (fresh.allowed || []).forEach((a) => allowed.add(a.external_id)); drawAllowed(fresh.allowed || []); drawResults(); }).catch(() => {});

  const drawResults = () => {
    if (!plexState.items) return fill(results, h("p", { class: "kt-muted", style: "margin:0" }, "Search, or open a library above."));
    const q = plexState.filter.toLowerCase();
    const shown = plexState.items.filter((m) => !q || m.title.toLowerCase().includes(q));
    fill(results,
      h("div", { class: "kt-row", style: "justify-content:space-between" }, h("h2", { class: "kt-label", style: "margin:0" }, plexState.title),
        h("span", { class: "kt-muted" }, `${shown.length} of ${plexState.items.length}`)),
      shown.length ? h("div", { class: "poster-grid" }, shown.slice(0, 300).map((m) => plexCard(m, allowed, refresh))) : h("div", { class: "empty" }, "Nothing matches."),
      shown.length > 300 ? h("p", { class: "kt-muted", style: "margin:0" }, "Showing the first 300. Type to narrow it down.") : null);
  };
  const load = (title, path) => run(async () => {
    plexState.title = title;
    plexState.items = [];
    fill(results, loadingLine(`Loading ${title}…`), h("div", { class: "poster-grid" }, Array.from({ length: 8 }, () =>
      h("div", { class: "poster-card" }, skel("poster"), skel("kt-skel--title")))));
    try { plexState.items = await api(path); } catch (e) { plexState.items = null; drawResults(); throw e; }
    drawResults();
  });
  search.addEventListener("input", () => { plexState.filter = search.value.trim(); drawResults(); });

  const sections = await api("/plex/sections").catch(() => []);
  screen("Browse Plex", { back: "library" },
    h("p", { class: "kt-muted", style: "margin:0" }, "Nothing from Plex shows on the TVs until you allow it. Videos play straight from Plex; nothing is copied."),
    (st.unplayable || []).length ? h("div", { class: "kt-banner kt-banner--warn" }, h("span", {}, h("strong", {}, `${st.unplayable.length} allowed titles won't play on the TVs`), " as they are (for example 4K or DTS sound), so they are hidden. An optimized version in Plex fixes that.")) : null,
    h("form", { onsubmit: (e) => {
      e.preventDefault();
      const q = search.value.trim();
      if (q.length < 2) return toast("Type at least two letters.");
      plexState.filter = "";
      search.value = "";
      load(`Search: “${q}”`, "/plex/search?q=" + encodeURIComponent(q));
    } }, h("label", { for: "psearch", class: "sr" }, "Search Plex"), search),
    h("div", { class: "kt-row" }, sections.map((s) => [
      h("button", { class: "kt-chip", type: "button", onclick: () => load(s.title, `/plex/sections/${s.key}?kind=all`) }, s.title),
      h("button", { class: "kt-chip", type: "button", onclick: () => load(`${s.title}: collections`, `/plex/sections/${s.key}?kind=collections`) }, `${s.title}: collections`)])),
    forRow(),
    results,
    allowedBox);
  drawResults();
  drawAllowed(st.allowed || []);
}

async function viewPlexConnect() {
  const st = await api("/plex");
  const url = h("input", { id: "purl", class: "kt-input", value: st.url || "", placeholder: "http://192.168.1.10:32400" });
  const token = h("input", { id: "ptoken", class: "kt-input", type: "password", autocomplete: "off", placeholder: st.connected ? "Saved. Needed again only if the address changes" : "Plex token" });
  const form = [
    h("div", { class: "kt-field" }, h("label", { for: "purl" }, "Plex address"), url),
    h("div", { class: "kt-field" }, h("label", { for: "ptoken" }, "Plex token"), token),
    h("button", { class: "kt-btn kt-btn--primary", type: "button", style: "align-self:flex-start", onclick: (e) => run(async () => {
      busy(e.currentTarget);
      try { await api("/plex", { method: "PUT", body: { url: url.value, token: token.value } }); } finally { busy(e.target, false); }
      toast("Connected");
      viewPlexConnect();
    }) }, st.connected ? "Save" : "Connect")];
  const disconnect = h("button", { class: "kt-btn kt-btn--danger", type: "button", style: "align-self:flex-start", onclick: () => {
    if (!disconnect.dataset.sure) { disconnect.dataset.sure = "1"; disconnect.textContent = "Tap again: Plex videos stop playing"; return; }
    run(async () => { await api("/plex", { method: "DELETE" }); toast("Plex disconnected. The saved token is gone."); viewPlexConnect(); });
  } }, "Disconnect Plex");
  screen("Plex", { back: "settings", narrow: true },
    st.connected ? h("div", { class: "kt-list" }, row(`Connected to ${st.name}`, h("span", { class: "kt-tag kt-tag--ok" }, "On"), `${(st.allowed || []).length} shows and movies allowed`))
      : h("p", { style: "margin:0" }, st.error ? h("span", { class: "err" }, st.error) : "Connect Plex to bring shows and movies you already own into the boys' app. Nothing in Plex changes."),
    st.connected ? h("a", { class: "kt-btn kt-btn--primary", href: "#plex", style: "align-self:flex-start" }, "Browse and allow") : null,
    st.connected ? h("details", { class: "more-opts" }, h("summary", {}, "Change the connection"), h("div", { class: "kt-stack", style: "padding-top:12px" }, form, disconnect)) : h("div", { class: "panel" }, form));
}

// #tvs/<code> comes from the QR code on the TV's pairing screen (ADR 0039): the code arrives filled in.
async function viewTvs(prefill = "") {
  const devices = await api("/devices");
  const code = h("input", { id: "code", class: "kt-input", inputmode: "numeric", maxlength: 7, placeholder: "123456", style: "font-size:22px; letter-spacing:.12em; text-align:center" });
  const name = h("input", { id: "tvname", class: "kt-input", placeholder: "Playroom TV" });
  code.value = prefill.replace(/\D/g, "").slice(0, 6);
  screen("TVs", { back: "settings" },
    devices.length ? h("div", { class: "kt-list" }, devices.map((d) => row(d.name, d.revoked ? h("span", { class: "kt-tag" }, "Removed")
      : h("button", { class: "kt-btn kt-btn--danger", type: "button", onclick: () => run(async () => { await api(`/devices/${d.id}`, { method: "DELETE" }); viewTvs(); }) }, "Remove"),
      d.last_seen ? `Seen ${ago(d.last_seen)}` : "Not seen yet"))) : h("div", { class: "kt-muted" }, "No TVs yet."),
    h("h2", { class: "kt-label" }, "Pair a new TV"),
    h("p", { class: "kt-muted", style: "margin:0" }, "Open the app on the TV. It shows a 6-digit code for 15 minutes."),
    h("div", { class: "kt-field" }, h("label", { for: "code" }, "Code on the TV"), code),
    h("div", { class: "kt-field" }, h("label", { for: "tvname" }, "Name"), name),
    h("button", { class: "kt-btn kt-btn--primary kt-btn--wide", type: "button", onclick: () => run(async () => {
      await api("/devices/pair", { method: "POST", body: { code: code.value.replace(/\D/g, ""), name: name.value.trim() || "TV" } });
      toast("TV paired");
      history.replaceState(null, "", "#tvs");  // a reload must not offer the used code again
      viewTvs();
    }) }, "Pair"));
  if (code.value) name.focus();
}

async function viewProfiles() {
  profiles = await api("/profiles");
  const name = h("input", { id: "pname", class: "kt-input", placeholder: "Name" });
  const kind = h("select", { id: "pkind", class: "kt-input" }, h("option", { value: "child" }, "Child"), h("option", { value: "guest" }, "Guest"), h("option", { value: "grownup" }, "Grown-up"));
  screen("Profiles", { back: "settings" },
    profiles.length ? h("div", { class: "kt-list" }, profiles.map((p) => h("a", { class: "kt-list__row", href: `#profile/${p.id}` }, profileAvatar(p),
      h("span", { class: "kt-list__text" }, p.name, h("span", { class: "kt-muted" }, { child: "Child", guest: "Guest", grownup: "Grown-up" }[p.kind])),
      h("span", { class: "kt-list__value" }, "Edit")))) : h("div", { class: "kt-muted" }, "Add a profile for each boy."),
    h("h2", { class: "kt-label" }, "Add a profile"),
    h("div", { class: "kt-field" }, h("label", { for: "pname" }, "Name"), name),
    h("div", { class: "kt-field" }, h("label", { for: "pkind" }, "Kind"), kind),
    h("button", { class: "kt-btn kt-btn--primary kt-btn--wide", type: "button", onclick: () => run(async () => {
      if (!name.value.trim()) throw new Error("Type a name first.");
      const r = await api("/profiles", { method: "POST", body: { name: name.value.trim(), kind: kind.value } });
      go(`profile/${r.id}`);
    }) }, "Add"));
}

async function viewProfile(id) {
  const [all, av, ai] = await Promise.all([api("/profiles"), api("/avatars"), api("/ai").catch(() => ({}))]);
  profiles = all;
  const p = all.find((x) => x.id === +id);
  if (!p) return go("profiles");
  let pick = p.avatar, color = p.avatar_color || av.colors[0], picksOn = !!p.picks_on;
  const custom = (pick || "").startsWith("custom:");
  const big = h("div", { class: "kt-stack center" });
  const drawBig = () => fill(big, profileAvatar({ ...p, avatar_color: color, avatar_url: pick === p.avatar ? p.avatar_url : pick ? `/avatars/${pick}.svg` : "" }, "huge-avatar"));
  const grid = h("div", { class: "av-grid" });
  const drawGrid = () => fill(grid, av.characters.map((c) => h("button", { type: "button", "aria-label": c, title: c, "aria-pressed": pick === c ? "true" : "false",
    onclick: () => { pick = c; drawGrid(); drawBig(); } }, profileAvatar({ avatar_url: `/avatars/${c}.svg`, avatar_color: color }, "kt-avatar--lg"))));
  const swatches = h("div", { class: "swatches" });
  const drawSw = () => fill(swatches, av.colors.map((c) => h("button", { type: "button", class: `av--${c}`, "aria-label": c, title: c, "aria-pressed": color === c ? "true" : "false",
    onclick: () => { color = c; drawSw(); drawGrid(); drawBig(); } })));
  drawBig(); drawGrid(); drawSw();
  const name = h("input", { id: "pname", class: "kt-input", value: p.name });
  const bday = h("input", { id: "pbday", class: "kt-input", type: "date", value: p.birthday || "" });
  const file = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif", class: "sr", id: "pfile" });
  file.addEventListener("change", () => run(async () => {
    const f = file.files[0];
    if (!f) return;
    const res = await fetch(`../api/admin/profiles/${p.id}/avatar-image`, { method: "POST", headers: { "Content-Type": f.type }, body: f });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || "Upload failed.");
    await api(`/profiles/${p.id}`, { method: "PATCH", body: { avatar_color: color } });
    toast("Picture saved");
    viewProfile(id);
  }));
  screen(p.name, { back: `kid/${p.id}` },
    big,
    h("h2", { class: "kt-label" }, "Character"),
    grid,
    h("div", { class: "kt-row" },
      h("label", { class: "kt-btn", for: "pfile", style: "cursor:pointer" }, custom ? "Change own picture" : "Use your own picture"), file,
      custom ? h("span", { class: "kt-tag kt-tag--ok" }, "Own picture in use") : null),
    h("p", { class: "kt-muted", style: "margin:0" }, "Your own picture: for example the character he already knows. Pick a character above to go back to one of ours."),
    h("h2", { class: "kt-label" }, "Colour"),
    swatches,
    h("h2", { class: "kt-label" }, "About"),
    h("div", { class: "kt-field" }, h("label", { for: "pname" }, "Name"), name),
    p.kind === "child" ? h("div", { class: "kt-field" }, h("label", { for: "pbday" }, "Birthday (optional)"), bday) : null,
    p.kind === "child" ? h("p", { class: "kt-muted", style: "margin:0" }, "Stays on this server. The AI only ever gets an age band like “3 to 5”, never a name or date.") : null,
    p.kind === "child" && ai.enabled ? h("div", { class: "kt-list" }, row("“Picked for you” row", switchBtn(picksOn, "Picked for you row", (v) => (picksOn = v)), "AI orders his approved videos")) : null,
    h("button", { class: "kt-btn kt-btn--primary kt-btn--wide", type: "button", onclick: (e) => run(async () => {
      busy(e.target);
      const body = { name: name.value.trim() || p.name, avatar_color: color, picks_on: picksOn };
      if (pick !== p.avatar) body.avatar = pick;
      if (p.kind === "child") body.birthday = bday.value || "";
      await api(`/profiles/${p.id}`, { method: "PATCH", body });
      toast("Saved");
      go(`kid/${p.id}`);
    }).finally(() => busy(e.target, false)) }, "Save"),
    h("button", { class: "kt-btn kt-btn--danger", type: "button", style: "align-self:flex-start", onclick: (e) => {
      const b = e.currentTarget;
      if (b.dataset.sure) return run(async () => { await api(`/profiles/${p.id}`, { method: "DELETE" }); go("profiles"); });
      b.dataset.sure = "1";
      b.textContent = "Tap again: deletes history too";
    } }, "Delete profile"));
}

// ---- YouTube sign-in: a spare account's cookies file (ADR 0004) ----------------------------------------------------
// The file is never shown: the page only sees counts and dates. A new file is checked with YouTube before it is used.

const COOKIE_STATE = { off: "Off", in_use: "In use", not_accepted: "Not accepted" };
const cookieValue = (state) => state === "not_accepted"
  ? h("span", { class: "kt-tag kt-tag--warn" }, COOKIE_STATE[state])
  : h("span", { class: "kt-list__value" }, COOKIE_STATE[state] || "Off");

async function viewYoutubeCookies(problem = "") {
  const c = await api("/youtube-cookies");
  const on = c.state !== "off";
  const day = (t) => (t ? new Date(t * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

  const file = h("input", { id: "ckfile", class: "kt-input", type: "file", accept: ".txt,text/plain", "aria-describedby": "ckfile-hint", style: "padding-top:10px" });
  const hint = h("span", { id: "ckfile-hint", class: "kt-muted" }, "It stays on this server and is never shown here. colors checks it with YouTube before using it.");
  const msg = h("div", { "aria-live": "polite" });
  const say = (kind, strong, text) => fill(msg, h("div", { class: `kt-banner kt-banner--${kind}`, role: kind === "bad" ? "alert" : null },
    h("span", {}, strong ? h("strong", {}, strong + " ") : null, text)));
  if (problem) say("bad", null, problem);

  const send = h("button", { class: "kt-btn kt-btn--primary kt-btn--wide", type: "submit" }, on ? "Check and use this file" : "Check and use it");
  const form = h("form", { class: "kt-stack", style: "gap:12px", hidden: on ? true : null },
    h("div", { class: "kt-field" }, h("label", { for: "ckfile" }, "cookies.txt"), file, hint), send);
  file.addEventListener("change", () => { file.removeAttribute("aria-invalid"); file.style.borderColor = ""; });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = file.files[0];
    if (!f) { file.setAttribute("aria-invalid", "true"); file.style.borderColor = "var(--bad)"; return say("bad", null, "Pick a cookies.txt file first."); }
    busy(send); send.disabled = true;
    const label = send.textContent;
    send.textContent = "Checking…";
    try {
      const res = await fetch("../api/admin/youtube-cookies", { method: "PUT", headers: { "Content-Type": "text/plain" }, body: f });
      if (res.status === 401) return signIn();
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "The upload failed. Nothing was changed.");
      toast("YouTube accepted it");
      viewYoutubeCookies();
    } catch (err) {
      file.setAttribute("aria-invalid", "true"); file.style.borderColor = "var(--bad)";
      say("bad", null, err.message);
      busy(send, false); send.disabled = false; send.textContent = label;
    }
  });

  const intro = h("p", { class: "kt-muted", style: "margin:0" }, "Downloads work without this. Add a cookies file only if YouTube keeps stopping downloads and asks to sign in.");
  const warn = h("div", { class: "kt-banner kt-banner--warn" }, h("span", {}, h("strong", {}, "Use a spare Google account only. "),
    "Never yours or a family account: YouTube can flag an account used this way."));
  const how = h("details", { class: "panel", open: on ? null : true },
    h("summary", { style: "font-weight:700; cursor:pointer" }, "How to make one"),
    h("ol", { style: "margin:8px 0 0; padding-left:20px; display:grid; gap:6px" },
      h("li", {}, "Open a private window and sign in to youtube.com with the spare account."),
      h("li", {}, "Export the cookies for youtube.com as cookies.txt with any cookies.txt export add-on."),
      h("li", {}, "Close the private window without signing out, so the cookies stay good.")));

  if (!on) {
    screen("YouTube sign-in", { back: "settings" }, msg, intro,
      h("div", { class: "kt-list" }, row("Cookies file", h("span", { class: "kt-list__value" }, "Not added"))),
      warn, how, form);
    return;
  }

  const ok = c.state === "in_use";
  if (!problem) {
    if (ok) say("ok", null, "YouTube accepted it. Downloads use the spare account from now on.");
    else say("bad", "YouTube stopped accepting this file.", `${c.check_error ? "Reason: " + c.check_error + " " : ""}Downloads go on without it. Add a fresh file, or check again later.`);
  }
  const check = h("button", { class: "kt-btn", type: "button" }, "Check now");
  check.addEventListener("click", async () => {
    busy(check); check.disabled = true; check.textContent = "Checking…";
    const st = await run(() => api("/youtube-cookies/check", { method: "POST" }));
    if (st) toast(st.state === "in_use" ? "YouTube accepted it" : "YouTube didn't accept it");
    viewYoutubeCookies();
  });
  const replace = h("button", { class: "kt-btn", type: "button", onclick: () => { form.hidden = false; replace.hidden = true; file.focus(); } }, "Replace file");
  const remove = h("button", { class: "kt-btn kt-btn--danger", type: "button", onclick: () => {
    if (!remove.dataset.sure) { remove.dataset.sure = "1"; remove.textContent = "Tap again to delete the file"; return; }
    run(async () => { await api("/youtube-cookies", { method: "DELETE" }); toast("Cookies file deleted"); viewYoutubeCookies(); });
  } }, "Remove");
  if (!ok) { form.hidden = false; replace.hidden = true; }

  screen("YouTube sign-in", { back: "settings" }, msg, intro,
    h("div", { class: "kt-list" },
      row("Cookies file", h("span", { class: `kt-tag kt-tag--${ok ? "ok" : "warn"}` }, COOKIE_STATE[c.state])),
      c.added ? row("Added", h("span", { class: "kt-list__value" }, day(c.added))) : null,
      c.youtube_cookies != null ? row("Cookies for YouTube", h("span", { class: "kt-list__value" }, String(c.youtube_cookies))) : null,
      c.first_expiry ? row("First one runs out", h("span", { class: "kt-list__value" }, day(c.first_expiry))) : null,
      row("Last check", h("span", { class: "kt-list__value" }, c.checked ? `${ago(c.checked)}, ${c.check_ok ? "accepted" : "not accepted"}` : "Not yet"),
        "colors asks YouTube once a day")),
    h("div", { class: "kt-row" }, check, replace, remove),
    h("p", { class: "kt-muted", style: "margin:0" }, "Remove deletes the file from the server. Downloads go back to working without an account."),
    form, warn, how);
}

// ---- Download pool: a shared pool of VPN exits as one more download route (ADR 0004, revision 2026-12-07) --------
// The app's key is checked with the pool before it is saved, and only its last four characters ever come back.

const poolValue = (p) => h("span", { class: "kt-list__value" }, !p.configured ? "Not set up" : !p.on ? "Off" : p.in_use ? "In use now" : "On");

async function viewDownloadPool(problem = "") {
  const p = await api("/download-pool");
  const msg = h("div", { "aria-live": "polite" });
  const say = (kind, strong, text) => fill(msg, h("div", { class: `kt-banner kt-banner--${kind}`, role: kind === "bad" ? "alert" : null },
    h("span", {}, strong ? h("strong", {}, strong + " ") : null, text)));
  if (problem) say("bad", null, problem);

  const field = (id, label, input, hint) => h("div", { class: "kt-field" }, h("label", { for: id }, label), input,
    hint ? h("span", { id: id + "-hint", class: "kt-muted" }, hint) : null);
  const proxy = h("input", { id: "plproxy", class: "kt-input", autocomplete: "off", spellcheck: "false", value: p.proxy, placeholder: "192.168.1.10:3128", "aria-describedby": "plproxy-hint" });
  const page = h("input", { id: "plapi", class: "kt-input", autocomplete: "off", spellcheck: "false", value: p.api, placeholder: "http://192.168.1.10:8480", "aria-describedby": "plapi-hint" });
  const app = h("input", { id: "plapp", class: "kt-input", autocomplete: "off", spellcheck: "false", value: p.app || "colors", "aria-describedby": "plapp-hint" });
  const key = h("input", { id: "plkey", class: "kt-input", type: "password", autocomplete: "off", spellcheck: "false", "aria-describedby": "plkey-hint",
    placeholder: p.configured ? `Saved, ends in ${p.key_last4}. Paste a new one to replace it` : "The key the pool showed when the app was made" });
  const send = h("button", { class: "kt-btn kt-btn--primary kt-btn--wide", type: "submit" }, p.configured ? "Check and save changes" : "Check and use the pool");
  const form = h("form", { class: "kt-stack", style: "gap:12px", hidden: p.configured ? true : null },
    field("plproxy", "Proxy address", proxy, "Where downloads go: the pool's proxy, host and port."),
    field("plapi", "Pool's page address", page, "Where colors tells the pool how each download went."),
    field("plapp", "App name", app, "The name the app was made with in the pool."),
    field("plkey", "App key", key, "Stays on this server; this page only ever shows its last four characters."),
    send);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!p.configured && !key.value.trim()) { key.setAttribute("aria-invalid", "true"); return say("bad", null, "Paste the app's key first."); }
    busy(send); send.disabled = true;
    const label = send.textContent;
    send.textContent = "Checking…";
    try {
      await api("/download-pool", { method: "PUT", body: { proxy: proxy.value, api: page.value, app: app.value, key: key.value.trim() } });
      toast("The pool answered. Downloads take turns with it from now on.");
      viewDownloadPool();
    } catch (err) {
      say("bad", null, err.message);
      busy(send, false); send.disabled = false; send.textContent = label;
    }
  });

  const intro = h("p", { class: "kt-muted", style: "margin:0" },
    "Downloads work without this. A pool of VPN exits gives colors many more addresses to download from: it takes its turn with the other routes, and when YouTube refuses one of its addresses, the pool rests that one and goes on with the others.");

  if (!p.configured) {
    screen("Download pool", { back: "settings" }, msg, intro,
      h("div", { class: "kt-list" }, row("Pool", h("span", { class: "kt-list__value" }, "Not set up"))), form);
    return;
  }

  const live = h("div", { class: "kt-list" }, row("YouTube", h("span", { class: "kt-list__value" }, "Asking the pool…")));
  const ask = async () => {
    try {
      const st = await api("/download-pool/check", { method: "POST" });
      const free = st.youtube_free;
      fill(live,
        row("Exits in service", h("span", { class: "kt-list__value" }, String(st.exits_in_service))),
        row("Free for YouTube now", free === 0
          ? h("span", { class: "kt-tag kt-tag--warn" }, st.youtube_next_free ? `None until ${new Date(st.youtube_next_free).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "None")
          : h("span", { class: "kt-list__value" }, free == null ? "No YouTube site in the pool" : String(free))));
      if (free == null) say("warn", null, "The pool has no site called youtube, so it can't rest an address for YouTube alone. Add one on the pool's Sites page.");
    } catch (err) {
      fill(live, row("YouTube", h("span", { class: "kt-tag kt-tag--warn" }, "Not answering")));
      if (!problem) say("bad", "The pool didn't answer.", `${err.message} Downloads go on over the other routes.`);
    }
  };
  if (p.on) ask(); else fill(live);

  // Downloads at once (ADR 0048): one number. Each download over the pool leaves by its own exit.
  let atOnce = p.at_once, saving = null;
  const count = h("output", { "aria-live": "polite" }, String(atOnce));
  const hint = h("span", { class: "kt-muted" });
  const fewer = iconBtn("minus", "One fewer", () => setAtOnce(atOnce - 1));
  const more = iconBtn("plus", "One more", () => setAtOnce(atOnce + 1));
  const drawAtOnce = () => {
    count.textContent = String(atOnce);
    hint.textContent = !p.on ? "Used while the pool is on" : atOnce === 1 ? "One after another, as before" : `Up to ${atOnce} videos download together`;
    fewer.disabled = atOnce <= 1;
    more.disabled = atOnce >= p.at_once_max;
  };
  const setAtOnce = (n) => {
    atOnce = Math.max(1, Math.min(p.at_once_max, n));
    drawAtOnce();
    clearTimeout(saving);  // a few taps in a row are one change
    saving = setTimeout(() => run(async () => {
      const got = await api("/download-pool/at-once", { method: "POST", body: { at_once: atOnce } });
      toast(got.at_once === 1 ? "Downloads run one at a time" : `Up to ${got.at_once} downloads at once`);
      kickActivity();
    }), 600);
  };
  drawAtOnce();
  const atOnceBox = h("div", { class: "kt-list" },
    h("div", { class: "kt-list__row" },
      h("div", { class: "kt-list__text" }, h("span", {}, "Downloads at once"), hint),
      h("div", { class: "stepper", role: "group", "aria-label": "Downloads at once" }, fewer, count, more)),
    row("Downloading now", h("span", { class: "kt-list__value" }, String(p.downloading_now))));
  const atOnceHint = h("p", { class: "kt-muted", style: "margin:0" },
    `Each download over the pool leaves by its own exit. One of them takes turns over the other routes too, the home line among them. The wait between downloads counts for each one. From 1 to ${p.at_once_max}; the pool decides how many exits it has free.`);

  const check = h("button", { class: "kt-btn", type: "button", onclick: () => { toast("Asking the pool"); ask(); } }, "Check now");
  const change = h("button", { class: "kt-btn", type: "button", onclick: () => { form.hidden = false; change.hidden = true; key.focus(); } }, "Change");
  const remove = h("button", { class: "kt-btn kt-btn--danger", type: "button", onclick: () => {
    if (!remove.dataset.sure) { remove.dataset.sure = "1"; remove.textContent = "Tap again to forget the pool"; return; }
    run(async () => { await api("/download-pool", { method: "DELETE" }); toast("Pool forgotten. Downloads use the other routes."); viewDownloadPool(); });
  } }, "Remove");

  screen("Download pool", { back: "settings" }, msg, intro,
    h("div", { class: "kt-list" },
      row("Use the pool", switchBtn(p.on, "Use the pool", (v) => run(async () => {
        await api("/download-pool/on", { method: "POST", body: { on: v } });
        toast(v ? "Downloads take turns with the pool again" : "The pool is off. Downloads use the other routes.");
        viewDownloadPool();
      })), p.in_use ? "The next download goes over it" : "It takes its turn with the other routes"),
      row("Proxy address", h("span", { class: "kt-list__value" }, p.proxy)),
      row("App", h("span", { class: "kt-list__value" }, p.app)),
      row("App key", h("span", { class: "kt-list__value" }, `ends in ${p.key_last4}`))),
    atOnceBox, atOnceHint,
    live,
    h("div", { class: "kt-row" }, check, change, remove),
    h("p", { class: "kt-muted", style: "margin:0" }, "Remove forgets the address and the key. Downloads go back to the other routes."),
    form);
}

// ---- AI through OpenRouter (ADR 0034) ------------------------------------------------------------------------------

async function viewAI() {
  const a = await api("/ai");
  const save = async (body, btn) => {
    busy(btn);
    try { await api("/ai", { method: "PUT", body }); } finally { busy(btn, false); }
  };
  const step = (n, title, done, ...body) => h("div", { class: "panel" },
    h("div", { class: "kt-row", style: "gap:10px; flex-wrap:nowrap" },
      h("span", { class: "step-num" + (done ? " step-num--done" : "") }, done ? icon("check") : String(n)),
      h("strong", { style: "font-size:17px" }, title)),
    ...body);

  // ---- step 1: the key ---------------------------------------------------------------------------------------------
  const key = h("input", { id: "aikey", class: "kt-input", type: "password", autocomplete: "off", spellcheck: "false",
    placeholder: a.key_saved ? "Saved. Paste a new one to replace it" : "sk-or-v1-…" });
  const step1 = step(1, "Your OpenRouter key", a.key_saved,
    a.key_saved ? h("div", { class: "kt-row" }, h("span", { class: "kt-tag kt-tag--ok" }, "Key saved"), h("span", { class: "kt-muted" }, "Stays on the server; this page never shows it again.")) :
      h("p", { class: "kt-muted", style: "margin:0" }, "Make one at openrouter.ai › Keys. It is checked with OpenRouter before it is saved."),
    h("div", { class: "kt-field" }, h("label", { for: "aikey", class: a.key_saved ? "sr" : null }, "Key"), key),
    h("div", { class: "kt-row" },
      h("button", { class: "kt-btn" + (a.key_saved ? "" : " kt-btn--primary"), type: "button", onclick: (e) => run(async () => {
        if (!key.value.trim()) throw new Error("Paste a key first.");
        await save({ key: key.value.trim() }, e.target);
        toast("Key checked and saved. Now pick a model.");
        viewAI();
      }) }, a.key_saved ? "Replace key" : "Check and save"),
      a.key_saved ? h("button", { class: "kt-btn kt-btn--quiet", type: "button", onclick: (e) => run(async () => {
        const b = e.target;
        if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Tap again: AI turns off"; return; }
        await save({ clear_key: true }, b);
        toast("Key removed. AI is off.");
        viewAI();
      }) }, "Remove key") : null));

  // ---- step 2: the model, from OpenRouter's list ---------------------------------------------------------------------
  let models = null, chosen = a.model, filter = "", freeOnly = false;
  const search = h("input", { class: "kt-input kt-input--search", type: "search", placeholder: "Search models, e.g. gemini, claude, llama", "aria-label": "Search models" });
  const list = h("div", { class: "kt-list model-list" });
  const current = h("div", { class: "kt-muted" });
  const price = (m) => (m.free ? "Free" : `$${m.in_per_m} in · $${m.out_per_m} out`);
  const drawCurrent = () => {
    const m = models && models.find((x) => x.id === chosen);
    fill(current, models && !m ? h("span", { class: "err" }, `“${chosen}” isn't on OpenRouter any more. Pick another.`)
      : [h("strong", { style: "color:var(--ink)" }, m ? m.name : chosen), m ? ` · ${price(m)} per million tokens` : ""]);
  };
  const drawList = () => {
    if (!models) return;
    const q = filter.toLowerCase();
    const hits = models.filter((m) => (!freeOnly || m.free) && (!q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)));
    const shown = hits.slice(0, 60);
    fill(list, shown.length ? shown.map((m) => h("button", { class: "kt-list__row model-row", type: "button", "aria-pressed": m.id === chosen ? "true" : "false",
      onclick: (e) => run(async () => {
        await save({ model: m.id }, e.currentTarget);
        chosen = m.id;
        drawCurrent(); drawList();
        toast(`Using ${m.name}`);
      }) },
      h("span", { class: "kt-list__text" }, m.name, h("span", { class: "kt-muted" }, `${m.id}${m.context ? ` · ${Math.round(m.context / 1000)}k context` : ""}`)),
      h("span", { class: "kt-list__value" }, price(m)),
      m.id === chosen ? icon("check") : null))
      : h("div", { class: "empty" }, "No model matches."),
      hits.length > shown.length ? h("div", { class: "kt-muted", style: "padding:12px 16px" }, `${hits.length - shown.length} more. Search to narrow the list.`) : null);
  };
  search.addEventListener("input", () => { filter = search.value.trim(); drawList(); });
  const freeBtn = h("button", { class: "kt-chip", type: "button", "aria-pressed": "false", onclick: () => { freeOnly = !freeOnly; freeBtn.setAttribute("aria-pressed", String(freeOnly)); drawList(); } }, "Free only");
  const loadModels = (refresh, btn) => run(async () => {
    busy(btn);
    fill(list, loadingLine("Loading models from OpenRouter…"), skel("kt-skel--line", "margin:12px 16px"), skel("kt-skel--line", "margin:12px 16px; width:70%"));
    try {
      models = await api("/ai/models" + (refresh ? "?refresh=1" : ""));
      drawCurrent(); drawList();
    } catch (err) {
      fill(list, h("div", { class: "err", style: "padding:12px 16px" }, err.message));
      throw err;
    } finally { busy(btn, false); }
  });
  const step2 = a.key_saved
    ? step(2, "Pick a model", !!a.model,
        current,
        h("p", { class: "kt-muted", style: "margin:0" }, "Cheapest first. A small, cheap model is plenty: it only arranges rows and suggests channels."),
        search,
        h("div", { class: "kt-row" }, freeBtn, h("button", { class: "kt-btn kt-btn--quiet", type: "button", onclick: (e) => loadModels(true, e.currentTarget) }, "Reload list")),
        list)
    : step(2, "Pick a model", false, h("p", { class: "kt-muted", style: "margin:0" }, "Save a key first. Then the models on your OpenRouter account load here."));

  // ---- step 3: cap and switch on -----------------------------------------------------------------------------------
  const cap = h("input", { id: "aicap", class: "kt-input num", type: "number", min: 0, step: "0.5", value: a.cap_usd });
  const pct = a.cap_usd ? Math.min(100, (a.spent_usd / a.cap_usd) * 100) : 100;
  const step3 = step(3, "Spending cap, then switch on", a.enabled,
    h("div", { class: "kt-list" },
      row(h("label", { for: "aicap" }, "Most to spend a month, $"), cap),
      row("Use AI", switchBtn(a.enabled, "Use AI", (v) => run(async () => {
        await save({ enabled: v, cap_usd: +cap.value || 0 });
        toast(v ? "AI is on" : "AI is off");
        viewAI();
      })), a.key_saved ? "Suggestions for you, a “Picked for you” row for the boys" : "Save a key first")),
    h("div", { class: "kt-row" },
      h("button", { class: "kt-btn", type: "button", onclick: (e) => run(async () => { await save({ cap_usd: +cap.value || 0 }, e.target); toast("Cap saved"); viewAI(); }) }, "Save cap"),
      a.key_saved ? h("button", { class: "kt-btn kt-btn--quiet", type: "button", onclick: (e) => run(async () => { busy(e.target); try { await api("/ai/try", { method: "POST" }); toast("The model answered. It works."); viewAI(); } finally { busy(e.target, false); } }) }, "Try it") : null),
    h("div", { class: "kt-row", style: "justify-content:space-between" }, h("span", {}, `$${a.spent_usd.toFixed(2)} of $${a.cap_usd.toFixed(2)} this month`), h("span", { class: "kt-muted" }, `${a.calls_this_month} calls${a.failed_this_month ? `, ${a.failed_this_month} failed` : ""}`)),
    h("div", { class: "kt-bar" + (a.over_cap ? " kt-bar--low" : "") }, h("i", { style: `width:${pct}%` })),
    a.over_cap ? h("div", { class: "err" }, "The cap is reached. AI jobs wait for next month; the boys' rows fall back to the usual order.") : null,
    a.last_call && !a.last_call.ok ? h("div", { class: "err" }, `Last call failed: ${a.last_call.error}`) : null);

  screen("AI", { back: "settings" }, step1, step2, step3,
    a.enabled ? [h("h2", { class: "kt-label" }, "Run now"),
      h("div", { class: "kt-row" },
        h("button", { class: "kt-btn", type: "button", onclick: (e) => run(async () => { busy(e.target); await api("/background-jobs/ai-suggest/run", { method: "POST" }); kickActivity(); toast("Looking for suggestions. They land in Add › Ideas."); }).finally(() => busy(e.target, false)) }, "Find suggestions"),
        h("button", { class: "kt-btn", type: "button", onclick: (e) => run(async () => { busy(e.target); await api("/background-jobs/ai-picks/run", { method: "POST" }); kickActivity(); toast("Rebuilding the boys' rows"); }).finally(() => busy(e.target, false)) }, "Rebuild “Picked for you”"))] : null,
    h("h2", { class: "kt-label" }, "What is sent"),
    h("p", { class: "kt-muted", style: "margin:0" }, "Video titles, channel names and play counts. The boys are “Child A” and “Child B”, with an age band at most: never names or birthdays. The AI can only reorder videos you already approved; it can't add or unhide anything."),
    h("p", { class: "kt-muted", style: "margin:0" }, "Switch the row off per boy in Kids › Picture and name."));
  if (a.key_saved) loadModels(false);
}

async function viewIdeas() {
  const list = await api("/suggestions");
  const who = (ids) => (ids.length ? "For " + namesOf(ids) : "");
  const dismiss = (sg) => run(async () => { await api(`/suggestions/${sg.id}/dismiss`, { method: "POST" }); viewIdeas(); });
  const cards = list.map((sg) => {
    const meta = [sg.kind === "channel" ? "Channel" : sg.channel_title, who(sg.for_profiles)].filter(Boolean).join(" · ");
    if (sg.kind === "channel") {
      const ch = { ext: sg.external_id, title: sg.title, later: !sg.has_pic };
      const href = chanHref(ch);
      if (href) chanHints.set(ch.ext, ch.title);
      return h("div", { class: "kt-video" },
        h(href ? "a" : "span", { class: "chan-pic-link", href, "aria-label": href ? sg.title : null }, chanPic(ch, "kt-avatar--lg")),
        h("div", { class: "kt-video__body" }, h(href ? "a" : "div", { class: "kt-video__title linkish", href }, sg.title), h("div", { class: "kt-muted" }, meta),
          sg.reason ? h("div", { class: "kt-muted suggest-why" }, sg.reason) : null,
          h("div", { class: "kt-row" }, h("a", { class: "kt-btn kt-btn--primary kt-btn--sm", href: "#subscribe/" + encodeURIComponent(sg.url) }, "Look and subscribe"),
            h("button", { class: "kt-btn kt-btn--sm", type: "button", onclick: () => dismiss(sg) }, "No thanks"))));
    }
    const v = { external_id: sg.external_id, url: sg.url, title: sg.title, thumb_url: sg.thumb_url, duration_s: sg.duration_s, channel_title: sg.channel_title };
    return h("div", { class: "kt-stack", style: "gap:6px" }, videoRow(v, { right: [addButtons(v), h("button", { class: "kt-btn kt-btn--sm", type: "button", onclick: () => dismiss(sg) }, "No thanks")] }),
      sg.reason ? h("div", { class: "kt-muted suggest-why" }, sg.reason) : null);
  });
  screen("Ideas", { back: "library" },
    list.length ? [h("p", { class: "kt-muted", style: "margin:0" }, "Suggested by the AI and checked on YouTube. Nothing is added until you add it."), forRow(), cards]
      : h("div", { class: "empty-state" }, h("h2", { class: "h-display" }, "No ideas right now"),
          h("p", { style: "margin:0" }, "With AI on, new ideas arrive once a week. You can also ask for some now."),
          h("a", { class: "kt-btn", href: "#ai" }, "Open AI settings")));
  watchPictures(app);
}

// ---- Import from YouTube Kids (ADR 0035) ---------------------------------------------------------------------------

async function viewImport() {
  const open = await api("/imports/open");
  if (open.id) return go(`import/${open.id}`);
  let mode = "paste";
  const box = h("div", { class: "kt-stack" });
  const text = h("textarea", { id: "imptext", class: "kt-input", placeholder: "https://www.youtube.com/@SuperSimpleSongs\nhttps://www.youtube.com/watch?v=…" });
  const plist = h("input", { id: "impplist", class: "kt-input", placeholder: "https://www.youtube.com/playlist?list=…" });
  // One file box per kid, so what comes out of his account is offered for him; the last one is for everybody.
  const kidsHere = profiles.filter((p) => p.kind === "child");
  const fileBox = (key, label, ids) => ({ label, ids, id: `impfile${key}`,
    input: h("input", { id: `impfile${key}`, type: "file", multiple: true, accept: ".csv,.html,.json,text/csv,text/html,application/json", class: "kt-input", style: "padding-top:8px" }) });
  const fileBoxes = [...kidsHere.map((p) => fileBox(p.id, `From ${p.name}'s account`, [p.id])),
    fileBox("all", kidsHere.length ? "From a shared account (for everyone)" : "Takeout files", [])];
  const minWatches = h("select", { id: "impmin", class: "kt-input" }, [2, 3, 5, 10].map((n) => h("option", { value: n, selected: n === 3 }, `${n} times or more`)));
  const seg = h("div", { class: "seg", role: "group", "aria-label": "How" });
  const drawSeg = () => fill(seg, [["paste", "Paste links"], ["takeout", "Takeout file"], ["playlist", "A playlist"]].map(([v, t]) =>
    h("button", { type: "button", "aria-pressed": mode === v ? "true" : "false", onclick: () => { mode = v; drawSeg(); drawBox(); } }, t)));
  const drawBox = () => fill(box,
    mode === "paste" ? [h("div", { class: "kt-field" }, h("label", { for: "imptext" }, "Channel and video links, any mix"), text),
      h("p", { class: "kt-muted", style: "margin:0" }, "On a computer, open YouTube Kids › Settings › the boy › Approved content, then copy the channels and videos. Links, @handles, anything with links in it works.")]
    : mode === "takeout" ? [
      h("p", { class: "kt-muted", style: "margin:0" }, "From takeout.google.com › YouTube, for the account the boys watched on: subscriptions.csv, a playlist CSV and watch-history.html. Choose several files at once if you like."),
      fileBoxes.map((b) => h("div", { class: "kt-field" }, h("label", { for: b.id }, b.label), b.input)),
      h("div", { class: "kt-field" }, h("label", { for: "impmin" }, "From a watch history, bring in videos watched"), minWatches),
      h("p", { class: "kt-muted", style: "margin:0" }, "A watch history only lists links, so each video is looked up, slowly: about a thousand videos take two to three hours. They come back grouped by channel. The search history isn't used.")]
    : [h("div", { class: "kt-field" }, h("label", { for: "impplist" }, "Playlist link"), plist),
      h("p", { class: "kt-muted", style: "margin:0" }, "Build one playlist of everything approved on your phone, then paste its link. Every video in it comes in.")]);
  drawSeg(); drawBox();
  screen("Import", { back: "library" },
    h("p", { style: "margin:0" }, "Bring in what the boys already have approved. You check everything before it's added."),
    seg, box,
    h("button", { class: "kt-btn kt-btn--primary kt-btn--wide", type: "button", onclick: (e) => run(async () => {
      busy(e.target);
      try {
        let body;
        if (mode === "takeout") {
          const files = [];
          for (const b of fileBoxes) for (const f of b.input.files) files.push({ text: await f.text(), profile_ids: b.ids });
          if (!files.length) throw new Error("Choose the Takeout files first.");
          body = { source: "takeout", files: files.filter((f) => f.text.trim()), min_watches: Number(minWatches.value) };
        } else {
          body = { source: mode, text: mode === "paste" ? text.value : plist.value };
          if (!body.text.trim()) throw new Error("Nothing to import yet.");
        }
        const r = await api("/import", { method: "POST", body });
        kickActivity();
        go(`import/${r.id}`);
      } finally { busy(e.target, false); }
    }) }, "Read the links"));
}

const importChoice = {};

// The finish message: what is downloading now and what is not, so "nothing came in" is never a surprise.
function importFinished(res, counts) {
  const n = (k) => (res && res[k]) || 0, s = (x, one, many) => `${x} ${x === 1 ? one : many}`;
  const lines = res ? [
    n("videos") ? [`${s(n("videos"), "video", "videos")} added. `, h("a", { href: "#downloads" }, "Downloading now"), "."] : null,
    n("channels_now") ? `${s(n("channels_now"), "channel", "channels")} subscribed: their latest videos are downloading now, new ones come in later.` : null,
    n("channels_new") ? `${s(n("channels_new"), "channel", "channels")} subscribed for new uploads only: nothing from ${n("channels_new") === 1 ? "it" : "them"} downloads until ${n("channels_new") === 1 ? "it posts" : "they post"} something new.` : null,
    n("channels_allowed") ? `${s(n("channels_allowed"), "channel", "channels")} allowed for the boys you chose: nothing downloads from ${n("channels_allowed") === 1 ? "it" : "them"} until you add videos.` : null,
    n("waiting") ? [`${s(n("waiting"), "video waits", "videos wait")} in `, h("a", { href: "#approve" }, "Approve"), " because of a blocked word."] : null,
    n("skipped") ? `${n("skipped")} skipped.` : null,
    n("failed") ? `${n("failed")} couldn't be added (below).` : null,
  ].filter(Boolean) : [`${counts.done} added, ${counts.skipped} skipped${counts.failed ? `, ${counts.failed} failed` : ""}.`];
  return h("div", { class: "kt-banner kt-banner--ok" }, h("div", { class: "kt-stack", style: "gap:4px" },
    h("strong", {}, "Import finished."), lines.length ? lines.map((l) => h("span", {}, l)) : h("span", {}, "Nothing was added.")));
}

// Rows that couldn't be read: the ones YouTube refused for a moment can be read again; the gone ones are listed apart.
function importFailures(id, failed) {
  if (!failed.length) return null;
  const again = failed.filter((r) => !r.gone), gone = failed.filter((r) => r.gone);
  return [
    again.length ? [h("h2", { class: "kt-label" }, `Couldn't read (${again.length})`),
      h("p", { class: "kt-muted", style: "margin:0" }, "YouTube sometimes refuses a link for a moment when many are read in a row. Most of these work when read again."),
      h("button", { class: "kt-btn kt-btn--primary", type: "button", style: "align-self:flex-start", onclick: (e) => run(async () => {
        busy(e.currentTarget);
        const r = await api(`/import/${id}/retry`, { method: "POST" });
        toast(`Reading ${r.retrying} again. They come back here to choose from.`);
        kickActivity();
        viewImportRun(id);
      }) }, again.length === 1 ? "Try it again" : `Try these ${again.length} again`),
      h("div", { class: "kt-list" }, again.map((r) => row(r.title || r.url, null, r.error)))] : null,
    gone.length ? [h("h2", { class: "kt-label" }, `Gone from YouTube (${gone.length})`),
      h("div", { class: "kt-list" }, gone.map((r) => row(r.title || r.url, null, r.error)))] : null,
  ];
}

async function viewImportRun(id) {
  const children = profiles.filter((p) => p.kind === "child").map((p) => p.id);
  let opts = { mode: "new", last_n: 10, trusted: false };
  const body = h("div", { class: "kt-stack", style: "gap:16px" }, loadingLine("Loading the import…"), skelRows(3));
  screen("Import", { back: "library", action: h("button", { class: "kt-btn kt-btn--quiet", type: "button", onclick: (e) => {
    const b = e.currentTarget;
    if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Tap again to cancel"; return; }
    run(async () => { await api(`/import/${id}`, { method: "DELETE" }); go("import"); });
  } }, "Cancel") }, body);
  let floor = 0; // leave out channels found in the watch history that were watched fewer times than this
  const openGroups = new Set();
  const seenStates = new Set();
  let last = null;
  const draw = async () => paint(await api(`/import/${id}`));
  // Choices are kept in the page, so a tap in review paints again from what was fetched: a watch history is
  // over a thousand rows.
  const paint = (d) => {
    last = d;
    const imp = d.import, rows = d.rows;
    // Looked at: the activity pill stops pointing here (once per state, so a finish after review counts again).
    if ((imp.state === "review" || imp.state === "done") && !seenStates.has(imp.state)) {
      seenStates.add(imp.state);
      api(`/import/${id}/seen`, { method: "POST" }).then(kickActivity).catch(() => {});
    }
    const read = rows.filter((r) => r.state === "read");
    if (imp.state === "reading") {
      const { done, total } = d.progress;
      fill(body, loadingLine(d.note || "Reading the links…"),
        h("div", { class: "kt-bar" }, h("i", { style: `width:${total ? Math.round((done / total) * 100) : 5}%` })),
        h("p", { class: "kt-muted", style: "margin:0" }, `${done} of ${total} read. Slowly on purpose, so YouTube doesn't mind. You can leave this page; it carries on.`),
        rows.map((r) => row(r.title, null, r.kind === "channel" ? "Channel" : r.channel_title)));
      return true;
    }
    if (imp.state === "applying" || imp.state === "done") {
      const counts = { done: 0, skipped: 0, failed: 0 };
      rows.forEach((r) => { if (counts[r.state] !== undefined) counts[r.state]++; });
      fill(body, imp.state === "applying" ? loadingLine(d.note || "Adding…") : importFinished(d.result, counts),
        imp.state === "done" ? importFailures(id, rows.filter((r) => r.state === "failed")) : null,
        imp.state === "done" ? h("div", { class: "kt-row" }, h("a", { class: "kt-btn kt-btn--primary", href: "#library" }, "Open the library"), h("a", { class: "kt-btn", href: "#import" }, "Import more")) : null);
      return imp.state === "applying";
    }
    // review
    const failed = rows.filter((r) => r.state === "failed");
    // Videos from a watch history sit under their channel (the most watched channel first); the rest are loose.
    const chans = read.filter((r) => r.kind === "channel").sort((a, b) => b.watches - a.watches);
    const byChan = new Map(chans.map((c) => [c.external_id, []]));
    const loose = [];
    for (const r of read) if (r.kind === "video") ((r.watches > 0 && byChan.get(r.channel_id)) || loose).push(r);
    const watched = (c) => byChan.get(c.external_id) || [];
    const nVideos = read.length - chans.length;
    // A channel the parent named (subscriptions.csv, a pasted link) was looked up and has a video count; one that
    // only turned up in the watch history was not.
    const named = (c) => c.video_count > 0 || !watched(c).length;
    // A channel is: subscribe, "videos" (only its watched videos; the channel itself is left alone), approve (the
    // channel, nothing downloaded) or skip. A video is approve or skip.
    const choiceFor = (r) => (importChoice[r.id] ||= {
      profile_ids: [...(r.profile_ids.length ? r.profile_ids : children)],
      action: r.kind !== "channel" ? (r.in_library ? "skip" : "approve")
        : named(r) && !r.in_library ? "subscribe"
        : watched(r).some((v) => !v.in_library) ? "videos" : "skip" });
    const act = (c) => {
      const ch = choiceFor(c);
      return floor && !ch.byHand && !named(c) && c.watches < floor ? "skip" : ch.action;
    };
    const vidAct = (v, c) => (c && act(c) === "skip" ? "skip" : choiceFor(v).action);
    const press = (on, label, onclick) => h("button", { type: "button", "aria-pressed": on ? "true" : "false", onclick }, label);
    const pick = (r, val, label, on) => press(on ?? choiceFor(r).action === val, label, () => { Object.assign(choiceFor(r), { action: val, byHand: true }); paint(last); });
    const who = (r, also = []) => profileChips(choiceFor(r).profile_ids, (ids) => [r, ...also].forEach((x) => (choiceFor(x).profile_ids = [...ids])));
    const times = (n) => `watched ${n} ${n === 1 ? "time" : "times"}`;
    const vidEl = (v, c) => h("div", { class: c ? "import-row import-row--sub" : "import-row" },
      thumb(v.thumb_url, { time: v.duration_s }),
      h("div", { class: "kt-video__body" },
        h("div", { class: "kt-video__title" }, v.title),
        h("div", { class: "kt-muted" }, [c ? null : v.channel_title, v.watches ? times(v.watches) : null, v.in_library ? "already in the library" : null].filter(Boolean).join(" · ")),
        c && act(c) === "skip" ? null : h("div", { class: "seg" }, pick(v, "approve", "Approve"), pick(v, "skip", "Skip")),
        !c && choiceFor(v).action !== "skip" ? who(v) : null));
    const chanEl = (c) => {
      const vids = watched(c), a = act(c), open = openGroups.has(c.id);
      return h("div", { class: "import-row" },
        c.has_pic ? chanAvatar(c.channel_id, c.thumb_url, c.title, "kt-avatar--lg") : chanAvatar("", c.thumb_url, c.title, "kt-avatar--lg"),
        h("div", { class: "kt-video__body" },
          h("div", { class: "kt-video__title" }, c.title),
          h("div", { class: "kt-muted" }, [c.video_count ? `Channel · ${c.video_count >= 50 ? "50+" : c.video_count} videos` : vids.length ? null : "Channel",
            vids.length ? `${vids.length} ${vids.length === 1 ? "video" : "videos"} ${times(c.watches)}` : null, c.in_library ? "already in the library" : null].filter(Boolean).join(" · ")),
          h("div", { class: "seg" }, pick(c, "subscribe", "Subscribe", a === "subscribe"),
            vids.length ? pick(c, "videos", "Just the videos", a === "videos") : pick(c, "approve", "Approve only", a === "approve"), pick(c, "skip", "Skip", a === "skip")),
          a !== "skip" ? who(c, vids) : null,
          vids.length ? h("button", { class: "kt-btn kt-btn--quiet kt-btn--sm", type: "button", style: "align-self:flex-start", "aria-expanded": String(open),
            onclick: () => { open ? openGroups.delete(c.id) : openGroups.add(c.id); paint(last); } }, open ? "Hide the videos" : `Show the ${vids.length === 1 ? "video" : `${vids.length} videos`}`) : null,
          open ? h("div", { class: "import-vids" }, vids.map((v) => vidEl(v, c))) : null));
    };
    const subs = chans.filter((c) => act(c) === "subscribe").length, only = chans.filter((c) => act(c) === "approve").length;
    const takes = loose.filter((v) => vidAct(v) !== "skip").length + chans.reduce((sum, c) => sum + watched(c).filter((v) => vidAct(v, c) !== "skip").length, 0);
    const n = subs + only + takes;
    const fromHistory = chans.some((c) => !named(c));
    const modeSel = h("select", { id: "impmode", class: "kt-input", onchange: (e) => (opts.mode = e.target.value) },
      h("option", { value: "new", selected: opts.mode === "new" }, "New uploads only"), h("option", { value: "last", selected: opts.mode === "last" }, "The latest 10 too"));
    const floorSel = h("select", { id: "impfloor", class: "kt-input", onchange: (e) => { floor = Number(e.target.value); paint(last); } },
      [[0, "Keep them all"], [10, "Under 10 watches"], [25, "Under 25 watches"], [50, "Under 50 watches"], [100, "Under 100 watches"]].map(([v, t]) => h("option", { value: v, selected: floor === v }, t)));
    const res = d.result;
    fill(body,
      res && res.stopped_after != null ? h("div", { class: "kt-banner kt-banner--warn" }, h("span", {},
        h("strong", {}, `Stopped after adding ${res.stopped_after} of ${res.of}. `),
        "Those are in. The rest are below: choose again and add them, or cancel.")) : null,
      h("p", { style: "margin:0" }, `${chans.length} ${chans.length === 1 ? "channel" : "channels"} and ${nVideos} ${nVideos === 1 ? "video" : "videos"} found${failed.length ? `, ${failed.length} couldn't be read` : ""}. Choose what to bring in and who it's for. Everything added counts as approved.`),
      imp.note ? h("p", { class: "kt-muted", style: "margin:0" }, imp.note) : null,
      chans.length ? [h("h2", { class: "kt-label" }, `Channels (${chans.length})`),
        h("div", { class: "kt-list" },
          row(h("label", { for: "impmode" }, "Subscribed channels download"), modeSel),
          row("Approve their new videos without asking", switchBtn(opts.trusted, "Trusted", (v) => (opts.trusted = v)), "Off: new videos wait in Approve"),
          fromHistory ? row(h("label", { for: "impfloor" }, "Leave out channels from the watch history"), floorSel, "Counts every watch of the channel's videos here. A channel you chose by hand stays as you set it") : null),
        h("p", { class: "kt-muted", style: "margin:0" }, fromHistory
          ? "“Just the videos” downloads the watched videos and leaves the channel alone. “Subscribe” brings those in and follows the channel too."
          : "“Approve only” adds the channel for the boys without downloading anything yet."),
        h("div", { class: "panel", style: "padding-top:0; padding-bottom:0" }, chans.map(chanEl))] : null,
      loose.length ? [h("h2", { class: "kt-label" }, `Videos (${loose.length})`), h("div", { class: "panel", style: "padding-top:0; padding-bottom:0" }, loose.map((v) => vidEl(v)))] : null,
      importFailures(id, failed),
      n ? h("p", { style: "margin:0" }, [takes ? `${takes} ${takes === 1 ? "video" : "videos"} to download` : null, subs ? `${subs} ${subs === 1 ? "channel" : "channels"} to subscribe to` : null, only ? `${only} approved without downloading` : null].filter(Boolean).join(", ") + ".") : null,
      h("button", { class: "kt-btn kt-btn--primary kt-btn--wide", type: "button", disabled: !n, onclick: (e) => run(async () => {
        busy(e.target);
        const choices = [];
        const send = (r, action) => choices.push({ row_id: r.id, action, profile_ids: choiceFor(r).profile_ids, trusted: opts.trusted, mode: opts.mode, last_n: 10 });
        for (const c of chans) {
          send(c, act(c) === "videos" ? "skip" : act(c));
          for (const v of watched(c)) send(v, vidAct(v, c));
        }
        for (const v of loose) send(v, vidAct(v));
        await api(`/import/${id}/apply`, { method: "POST", body: { choices } });
        kickActivity();
        draw();
        timer = setInterval(() => { if (location.hash === `#import/${id}`) draw().then((again) => { if (!again) clearInterval(timer); }).catch(() => {}); }, 3000);
      }) }, n ? `Add ${n}` : "Nothing chosen"),
      h("p", { class: "kt-muted", style: "margin:0" }, "Subscribing to many channels is paced: a few downloads a day per channel."));
    watchPictures(body);
    return false;
  };
  const again = await draw();
  if (again) timer = setInterval(() => { if (location.hash === `#import/${id}`) draw().then((more) => { if (!more) clearInterval(timer); }).catch(() => {}); }, 2500);
}

async function viewSafety() {
  const st = await api("/settings");
  const words = h("input", { id: "words", class: "kt-input", value: st.blocked_words.join(", ") });
  const cats = [["sponsor", "Sponsor reads"], ["selfpromo", "Plugs for their own stuff"], ["interaction", "“Like and subscribe”"], ["intro", "Intros"], ["outro", "Outros and end cards"]];
  const on = new Set(st.skip_categories);
  screen("Safety", { back: "settings" },
    h("h2", { class: "kt-label" }, "Blocked words"),
    h("div", { class: "kt-field" }, h("label", { for: "words" }, "Commas between words or phrases"), words),
    h("p", { class: "kt-muted", style: "margin:0" }, "Checked against titles and descriptions. A match waits in Approve, even on a channel you always approve."),
    h("h2", { class: "kt-label" }, "Skip inside videos"),
    h("div", { class: "kt-list" }, cats.map(([k, label]) => row(label, switchBtn(on.has(k), label, (v) => (v ? on.add(k) : on.delete(k)))))),
    h("p", { class: "kt-muted", style: "margin:0" }, "From SponsorBlock. Applies to videos downloaded from now on."),
    h("button", { class: "kt-btn kt-btn--primary kt-btn--wide", type: "button", onclick: () => run(async () => {
      await api("/settings", { method: "PUT", body: { blocked_words: words.value.split(","), skip_categories: [...on] } });
      toast("Saved");
      go("settings");
    }) }, "Save"));
}

async function viewHomeAssistant() {
  const a = await api("/automation");
  // The key stays hidden (last four only) until "Show"; showing or copying fetches it on purpose (ADR 0020).
  const keyBox = h("code", { style: "word-break:break-all; user-select:all" }, a.has_key ? `Key ending ${a.hint}` : "No key: Home Assistant can't reach the app");
  let shown = "";
  const reveal = async () => shown || (shown = (await api("/automation/key/reveal", { method: "POST" })).key);
  const off = h("button", { class: "kt-btn kt-btn--danger", type: "button", onclick: () => {
    if (!off.dataset.sure) { off.dataset.sure = "1"; off.textContent = "Tap again: Home Assistant stops working"; return; }
    run(async () => { await api("/automation/key", { method: "DELETE" }); toast("Home Assistant access is off"); viewHomeAssistant(); });
  } }, "Turn off");
  const base = `${location.origin}/api/automation/v1`;
  screen("Home Assistant", { back: "settings" },
    h("h2", { class: "kt-label" }, "Vacation mode"),
    h("div", { class: "kt-list" }, row("Use weekend time every day", switchBtn(a.vacation_mode, "Vacation mode", (v) => run(async () => {
      await api("/automation/vacation", { method: "POST", body: { on: v } });
      toast(v ? "Vacation mode on" : "Vacation mode off");
    })), "Home Assistant can switch this too")),
    h("h2", { class: "kt-label" }, "Key for Home Assistant"),
    h("div", { class: "panel" },
      keyBox,
      h("div", { class: "kt-row" },
        a.has_key ? h("button", { class: "kt-btn", type: "button", onclick: () => run(async () => { keyBox.textContent = await reveal(); }) }, "Show") : null,
        a.has_key ? h("button", { class: "kt-btn", type: "button", onclick: () => run(async () => {
          const k = await reveal();
          await navigator.clipboard.writeText(k).then(() => toast("Copied"), () => { keyBox.textContent = k; toast("Select the key and copy it"); });
        }) }, "Copy") : null,
        h("button", { class: "kt-btn kt-btn--quiet", type: "button", onclick: () => run(async () => {
          const r = await api("/automation/key", { method: "POST" });
          shown = r.key;
          keyBox.textContent = r.key;
          toast(a.has_key ? "New key made. The old one no longer works." : "Key made");
          a.has_key = true;
        }) }, a.has_key ? "Make a new key" : "Make a key"),
        a.has_key ? off : null)),
    h("p", { class: "kt-muted", style: "margin:0" }, "Send it as “Authorization: Bearer <key>”. The example Home Assistant setup is in the project at docs/home-assistant/kidtube.yaml."),
    h("p", { class: "kt-muted", style: "margin:0" }, "The status also says when videos wait and nothing has downloaded for a day (downloads_stalled), with a message ready to send. The example setup sends it to your phone once per stall."),
    h("h2", { class: "kt-label" }, "Addresses"),
    h("div", { class: "kt-list" },
      row("Status (sensor)", null, `GET ${base}/status`),
      row("Add minutes, timer, last one, end now, unlock", null, `POST ${base}/profiles/<id>/extra|limit|lastone|lock|unlock`),
      row("Undo them", null, `POST ${base}/profiles/<id>/clear-limit|cancel-lastone|resume|end-unlock`),
      row("Everything off", null, `POST ${base}/all/lock`),
      row("Vacation mode", null, `POST ${base}/vacation  {"on": true}`)));
}

function viewPassword() {
  const cur = h("input", { id: "cur", class: "kt-input", type: "password", autocomplete: "current-password" });
  const nw = h("input", { id: "new", class: "kt-input", type: "password", autocomplete: "new-password", minlength: 6 });
  screen("Change password", { back: "settings" },
    h("div", { class: "kt-field" }, h("label", { for: "cur" }, "Current password"), cur),
    h("div", { class: "kt-field" }, h("label", { for: "new" }, "New password"), nw),
    h("button", { class: "kt-btn kt-btn--primary kt-btn--wide", type: "button", onclick: () => run(async () => {
      await api("/auth/change", { method: "POST", body: { current: cur.value, new: nw.value } });
      toast("Password changed");
      go("settings");
    }) }, "Change"));
}

// ---- router -------------------------------------------------------------------------------------------------------

const TAB_OF = {
  library: "library", find: "library", add: "library", subscribe: "library", import: "library", plex: "library", ideas: "library",
  channel: "library", "channel-settings": "library", video: "library",
  approve: "approve",
  kids: "kids", kid: "kids", limits: "kids", reports: "kids", profile: "kids",
  downloads: "downloads", storage: "downloads", jobs: "jobs",
};
// Screens that use the whole width on a computer; the rest are forms and stay a narrow column (ADR 0037).
const WIDE = new Set(["library", "find", "approve", "kids", "settings", "downloads", "jobs", "plex", "channel", "ideas"]);

async function route() {
  clearInterval(timer);
  let [name, a, b] = (location.hash.slice(1) || (profiles.length ? "kids" : "profiles")).split("/");
  name = { inbox: "approve", more: "settings" }[name] || name;
  viewName = name;
  for (const el of nav.querySelectorAll("a")) el.toggleAttribute("aria-current", el.dataset.tab === (TAB_OF[name] || "settings"));
  for (const el of nav.querySelectorAll("a[aria-current]")) el.setAttribute("aria-current", "page");
  const views = {
    library: viewLibrary, find: () => viewFind(decodeURIComponent(a || "")), add: () => { history.replaceState(null, "", "#library"); return viewLibrary(); },
    subscribe: () => viewSubscribe(decodeURIComponent(a || "")), import: () => (a ? viewImportRun(a) : viewImport()),
    plex: viewPlex, "plex-connect": viewPlexConnect, ideas: viewIdeas,
    channel: () => (a === "yt" ? viewChannelLook(b || "") : viewChannel(a, b || "library")), "channel-settings": () => viewSubscribe("", a), video: () => viewVideo(a),
    approve: viewApprove,
    kids: viewKids, kid: () => viewKid(a), limits: () => viewLimits(a), reports: () => { history.replaceState(null, "", `#kid/${a}`); return viewKid(a); },  // the old "This week" screen
    profiles: viewProfiles, profile: () => viewProfile(a), tvs: () => viewTvs(a || ""),
    settings: viewSettingsMenu, downloads: () => viewDownloads(), jobs: viewJobs, storage: () => { history.replaceState(null, "", "#downloads"); return viewDownloads(true); },  // the old Library size page
    safety: viewSafety,
    ai: viewAI, "home-assistant": viewHomeAssistant, "youtube-cookies": () => viewYoutubeCookies(), "download-pool": () => viewDownloadPool(),appearance: viewAppearance, password: viewPassword,
  };
  if (!views[name]) viewName = "library";  // an unknown address shows the Library
  app.toggleAttribute("data-wide", WIDE.has(name));
  // A slow screen shows placeholders instead of the old one (ADR 0031). Only until the screen draws itself: a
  // screen may draw at once and then keep waiting (a pasted link waits ~4 s for YouTube), and wiping it then left
  // the placeholders up for good, with the answer landing in a screen no longer on the page.
  const before = screensDrawn;
  const slow = setTimeout(() => { if (screensDrawn === before) fill(app, topBar(""), h("div", { class: "content" }, skelRows(4))); }, 250);
  await run(views[name] || viewLibrary);
  clearTimeout(slow);
}

async function start() {
  nav.hidden = false;
  profiles = (await run(() => api("/profiles"))) || [];
  setApproveDot();
  window.onhashchange = route;
  route();
  pollActivity();
}

nav.addEventListener("click", (e) => { const a = e.target.closest("a[data-tab]"); if (a) go(a.dataset.tab); });
signIn().catch((e) => toast(e.message));
