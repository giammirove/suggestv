const $ = (selector) => document.querySelector(selector);
const main = $("#main");
const details = $("#details");
const search = $("#search");
const statsShowsDialog = $("#stats-shows");
const storeKey = "suggestv.library.v1";
const discoverKey = "suggestv.discover.v1";
const discoverPageSize = 50;
const shows = new Map();
const librarySources = new WeakMap();
let { entries: library, report: lastImport } = loadLibrary();
let featureIndex = 0;
let genre = "";
const discoverFeeds = new Map();
let discoverDay = "";
let discoverController;
let discoverSelection;
let discoverStatus = "";
let discoverMoreStatus = "";
let currentId = null;
const expandedSeasons = new Set();
const watchFeedback = new Map();
const latestWatches = new WeakMap();
const lastLoggedDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const releaseDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const releaseDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
let libraryLists, libraryScanJob, libraryWorkerUrl;
let retryImportAfterScan = false;
let revealImport = false;
let searchController;
let timer;
let toastTimer;
let pageTimer;
const refreshes = new Map();
const fetchErrors = new Set();
const refreshedAt = new Map();
const episodeRefreshInterval = 24 * 60 * 60 * 1000;
const episodeBatchSize = 3;
const episodeBatchInterval = 60_000;
const pendingRefresh = new Set();
let refreshingQueue = false;
let nextEpisodeBatchAt = 0;
let episodeBatchTimer;

// Local previews should pick up edits on reload. Android already bundles these files.
if (location.protocol === "https:" && location.hostname !== "appassets.androidplatform.net" && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(error => {
    console.warn("Could not cache Suggestv for offline use", error);
  });
}

function loadLibrary({ strict = false } = {}) {
  try {
    const raw = localStorage.getItem(storeKey) || "{}";
    const json = raw.startsWith("z:") ? fflate.strFromU8(fflate.unzlibSync(fflate.strToU8(atob(raw.slice(2)), true))) : raw;
    const snapshot = JSON.parse(json);
    if (!isRecord(snapshot)) throw Error("Couldn’t read the saved library.");
    const { tvTimeImport, ...data } = snapshot;
    const records = Object.entries(data);
    const entries = Object.fromEntries(records.filter(
      ([id, entry]) => Number(id) === entry?.show?.id && Array.isArray(entry.watched),
    ));
    if (strict && Object.keys(entries).length !== records.length) throw Error("Some saved shows could not be read. The library could not be saved in full.");
    let report = tvTimeImport || null;
    // Strict reads are used for backup and write transactions, including legacy imports.
    if (strict && report?.lookupTotal == null) {
      const remaining = Object.values(entries).filter(needsImportRuntimes).length;
      if (remaining) report = { ...report, lookupTotal: remaining };
    }
    librarySources.set(entries, json);
    return { entries, report };
  } catch (error) {
    if (strict) throw error;
    return { entries: {}, report: null };
  }
}

function updateLibrary(change, importReport) {
  let saved;
  try { saved = loadLibrary({ strict: true }); }
  catch {
    window.alert("Couldn’t read the full library from this device. The change was canceled.");
    return false;
  }
  const { entries: next, report } = saved;
  if (change(next, report) === false) {
    library = next;
    lastImport = report;
    return true;
  }
  return saveLibrary(next, importReport ?? report);
}

function saveLibrary(entries, report) {
  try {
    const json = JSON.stringify(report ? { ...entries, tvTimeImport: report } : entries);
    try {
      localStorage.setItem(storeKey, json);
    } catch (error) {
      if (error.name !== "QuotaExceededError") throw error;
      const packed = fflate.zlibSync(fflate.strToU8(json), { level: 1 });
      localStorage.setItem(storeKey, "z:" + btoa(fflate.strFromU8(packed, true)));
    }
    librarySources.set(entries, json);
    library = entries;
    lastImport = report;
  } catch {
    window.alert(
      "Your browser could not save this change. Check browser storage and try again.",
    );
    return false;
  }
  driveLibraryChanged();
  return true;
}

function esc(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ],
  );
}

function notify(message, undo) {
  const toast = $("#toast");
  const parent = details.open ? details : statsShowsDialog.open ? statsShowsDialog : document.body;
  if (toast.parentNode !== parent) parent.append(toast);
  toast.textContent = message;
  if (undo) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Undo";
    button.addEventListener("click", undo, { once: true });
    toast.append(button);
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.replaceChildren();
  }, undo ? 8000 : 2200);
}

function genreName(value) {
  return value === "Science-Fiction" ? "Sci-Fi" : value;
}
function genreList(show) {
  return [...new Set((show.genres || []).map(g => genreName(g.trim())).filter(Boolean))].join(", ");
}
function metadata(show) {
  return [show.year, genreList(show), show.network]
    .filter(Boolean)
    .map((s) => `<span>${esc(s)}</span>`)
    .join(" ") + " " + ratingLabel(show);
}
function poster(show, lazy = false) {
  return show.image
    ? `<img class="poster" src="${esc(show.image)}" alt="" ${lazy ? 'loading="lazy"' : ""}>`
    : `<span class="poster fallback" aria-hidden="true">${esc(show.name)}</span>`;
}
function saved(id) {
  return Boolean(library[id]);
}
function trackingButton(show) {
  const tracked = saved(show.id);
  return `<button class="btn ${tracked ? "light" : "primary"}" data-action="track" data-id="${show.id}" aria-pressed="${tracked}" aria-label="${tracked ? "Remove" : "Add"} ${esc(show.name)} ${tracked ? "from" : "to"} my shows"><span class="symbol" aria-hidden="true">${tracked ? "✓" : "+"}</span>${tracked ? "In my shows" : "Add to my shows"}</button>`;
}
function card(show, subtitle = "", section = subtitle ? "recommended" : "popular") {
  const tracked = saved(show.id);
  return `<article class="card"><button id="${section}-show-${show.id}" class="card-open" data-action="details" data-id="${show.id}">${poster(show, true)}<span class="card-title">${esc(show.name)}</span>${ratingLabel(show)}<span class="card-meta">${esc(subtitle || [show.year, genreList(show)].filter(Boolean).join(" · "))}</span></button>
    <button id="${section}-track-${show.id}" class="card-toggle ${tracked ? "saved" : ""}" data-action="track" data-id="${show.id}" aria-label="${tracked ? "Remove" : "Add"} ${esc(show.name)} ${tracked ? "from" : "to"} my shows" aria-pressed="${tracked}">${tracked ? "✓" : "+"}</button></article>`;
}
function hero(list) {
  const count = Math.min(list.length, 3);
  if (!count) return "";
  const show = list[featureIndex];
  const id = show.id;
  const image = show.backdrop || show.image;
  return `<section class="hero" aria-label="Featured series">${image ? `<img class="hero-img" src="${esc(image)}" alt="" fetchpriority="high">` : ""}
    <div class="hero-copy"><div class="kicker">Series spotlight</div><h1>${esc(show.name)}</h1><div class="meta">${metadata(show)}</div>
    <div class="actions">${trackingButton(show)}<button class="btn ghost" data-action="details" data-id="${id}">View episodes</button></div></div>
    ${count > 1 ? `<div class="pages"><span class="page-count">0${featureIndex + 1} <small>/ 0${count}</small></span><button class="arrow prev" data-action="prev" aria-label="Previous featured series"></button><button class="arrow" data-action="next" aria-label="Next featured series"></button></div>` : ""}</section>`;
}
function sameDiscoverShow(chartShow, tracked) {
  if (chartShow.id === tracked.id) return true;
  if (chartShow.imdbId && tracked.imdbId) return chartShow.imdbId === tracked.imdbId;
  if (chartShow.tvdbId && tracked.tvdbId) return chartShow.tvdbId === tracked.tvdbId;
  // Older local entries can predate external IDs. The year distinguishes remakes.
  return chartShow.year && chartShow.year === tracked.year && chartShow.name.toLowerCase() === tracked.name.toLowerCase();
}
function untrackedDiscoverShows(filter = "") {
  const entries = Object.values(library);
  return (discoverFeeds.get(filter)?.shows || []).filter(show => !entries.some(entry => sameDiscoverShow(show, entry.show)));
}
function recommendationGenres(show) {
  const aliases = { "science-fiction": "sci-fi", "science fiction": "sci-fi", sports: "sport" };
  const genres = (show.genres || []).map(g => g.trim().toLowerCase());
  return new Set(genres.filter(Boolean).map(g => aliases[g] || g));
}
function recentWatchInterests(entries, now) {
  const cutoff = new Date(now);
  const lastDay = new Date(now.getFullYear(), now.getMonth() - 2, 0).getDate();
  const start = cutoff.setMonth(now.getMonth() - 3, Math.min(now.getDate(), lastDay));
  const end = now.getTime();
  const interests = [];
  for (const { show, added, watched, watchedAt, rewatches } of entries) {
    const genres = recommendationGenres(show);
    if (!genres.size) continue;
    let views = 0, latest = 0;
    for (const id of new Set(watched)) {
      for (const time of [watchedAt?.[id], ...Object.values(rewatches?.[id] || {})]) {
        if (Number.isFinite(time) && time >= start && time <= end) {
          views++;
          latest = Math.max(latest, time);
        }
      }
    }
    if (views) interests.push({ show, genres, added: added ?? 0, views, latest });
  }
  return interests.sort((a, b) => b.added - a.added || b.views - a.views || b.latest - a.latest);
}
function recommendedShows(shows, interests) {
  const candidates = shows.map(show => ({ show, genres: [...recommendationGenres(show)] }));
  const picks = [];
  const used = new Set();
  // Give each watched series a turn before taking a second pick from any series.
  for (let round = 0; round < 2; round++) {
    for (const interest of interests) {
      let best, bestScore = 0;
      for (const { show, genres } of candidates) {
        if (used.has(show.id) || !genres.length) continue;
        const shared = genres.filter(g => interest.genres.has(g)).length;
        const score = shared / (genres.length + interest.genres.size - shared);
        if (score > bestScore) {
          best = show;
          bestScore = score;
        }
      }
      if (best) {
        used.add(best.id);
        picks.push({ show: best, source: interest.show.name });
        if (picks.length === 12) return picks;
      }
    }
  }
  return picks;
}
function recommendationRow(list) {
  if (!discoverFeeds.has("")) return "";
  const interests = recentWatchInterests(Object.values(library), new Date());
  const picks = interests.length ? recommendedShows(list, interests) : [];
  const content = picks.length ? `<div id="for-you-shows" class="recommendation-list" tabindex="0" role="region" aria-labelledby="for-you-title">${picks
    .map(({ show, source }) => card(show, `Because you watched ${source}`)).join("")}</div>` :
    `<p class="load-msg">${interests.length ? "No matching picks in the current selection." : "Picks appear here when you’ve watched a show with a listed genre in the past 3 months."}</p>`;
  return `<section class="recommendations"><div class="section-row"><h2 id="for-you-title">For you</h2>${picks.length ? "<small>Last 3 months</small>" : ""}</div>${content}</section>`;
}
function resetDiscoverDay(day) {
  if (discoverDay === day) return false;
  discoverFeeds.clear();
  discoverDay = day;
  genre = "";
  return true;
}
function renderDiscover() {
  clearTimeout(pageTimer);
  const now = new Date();
  if (resetDiscoverDay(statsDateKey(now))) {
    discoverStatus = "Refresh to see today’s chart.";
    discoverMoreStatus = "";
  }
  if (discoverFeeds.size) pageTimer = setTimeout(renderMain, new Date(now).setHours(24, 0, 0, 0) - now.getTime());
  const feed = discoverFeeds.get(genre);
  const popular = untrackedDiscoverShows();
  const list = genre ? untrackedDiscoverShows(genre) : popular;
  const railScroll = main.querySelector(".recommendation-list")?.scrollLeft;
  featureIndex = Math.min(featureIndex, Math.max(0, popular.length - 1));
  const index = currentGenreIndex();
  const options = index?.unavailable
    ? [...index.names, ...(discoverFeeds.get("")?.shows || []).flatMap(show => show.genres)]
    : index?.names || [];
  const genres = genre || discoverFeeds.has("") || !discoverController ? [...new Set([...options, genre].filter(Boolean))].sort() : [];
  const emptyMessage = feed?.shows.length ? "These shows are all in My shows." : "No titles in the chart right now.";
  const more = feed?.nextPage && !discoverStatus;
  const endOfChart = feed?.nextPage === null && list.length && !discoverStatus;
  main.innerHTML = `${hero(popular)}${recommendationRow(popular)}<section class="catalog"><div class="section-row"><h2>Popular on Cinemeta</h2>${genres.length ? `<select id="genre" aria-label="Filter series by genre"><option value="">All genres</option>${genres.map((g) => `<option ${g === genre ? "selected" : ""} value="${esc(g)}">${esc(genreName(g))}</option>`).join("")}</select>` : ""}</div>
    ${discoverStatus ? `<p class="load-msg" role="status">${esc(discoverStatus)}</p>` : ""}
    ${feed && !list.length && !discoverController ? `<p class="load-msg">${emptyMessage}</p>` : ""}
    <div class="grid">${list
      .map((show) => card(show))
      .join("")}</div>
    <div class="discover-more">
      ${!feed && !discoverController ? '<button type="button" class="btn light" data-action="refresh-discover">Refresh chart</button>' : ""}
      ${more ? `<button type="button" class="btn light" id="discover-more" data-action="discover-more" aria-disabled="${!!discoverController}">${discoverController ? "Loading…" : "Load more"}</button>` : ""}
      <p class="load-msg" role="status">${esc(discoverMoreStatus || (endOfChart ? "You’ve reached the end of the chart." : ""))}</p></div>
    ${feed ? '<p class="source">Popularity chart from <a href="https://www.stremio.com/" target="_blank" rel="noopener noreferrer">Stremio Cinemeta ↗</a></p>' : ""}</section>`;
  if (railScroll) main.querySelector(".recommendation-list")?.scrollTo({ left: railScroll });
}
function openDiscover() {
  const day = statsDateKey(new Date());
  discoverStatus = "";
  discoverMoreStatus = "";
  resetDiscoverDay(day);
  if (!currentGenreIndex()) loadGenreIndex().then(() => {
    if (currentPage() === "discover") preserveFocus(renderDiscover);
  });
  if (!genre && !discoverFeeds.has("")) {
    try {
      const cached = JSON.parse(localStorage.getItem(discoverKey));
      if (cached?.day === day && Array.isArray(cached.shows) && cached.shows.every(show =>
        /^tt\d+$/.test(show?.id) && typeof show.name === "string" && Array.isArray(show.genres) &&
        show.genres.every(value => typeof value === "string"))) {
        // Older releases stopped on a short page. Resume even if they cached a null offset.
        if (!("nextPage" in cached)) cached.nextPage = Math.ceil((cached.nextOffset || cached.shows.length) / discoverPageSize) || null;
        discoverFeeds.set("", cached);
      }
    } catch { /* The chart also works when browser storage is unavailable. */ }
  }
  if (discoverFeeds.get(genre)?.ratingsIncluded) return;
  discoverController = new AbortController();
  discoverStatus = genre ? `Loading ${genreName(genre)} shows…` : "Updating the popularity chart…";
  refreshDiscover(genre, day, discoverController.signal);
}
function loadMoreDiscover(button) {
  const feed = discoverFeeds.get(genre);
  if (feed?.day !== statsDateKey(new Date())) return openPage();
  if (discoverController || !feed.nextPage) return;
  discoverController = new AbortController();
  discoverMoreStatus = "";
  $(".discover-more [role=status]").textContent = "";
  button.setAttribute("aria-disabled", "true");
  button.textContent = "Loading…";
  refreshDiscover(genre, feed.day, discoverController.signal, feed.nextPage);
}
async function fetchDiscoverPage(filter, day, signal, page) {
  if (filter && page === 0) {
    const cached = await readGenreChart(filter, "discover");
    signal.throwIfAborted();
    if (cached?.day === day) return { ...cached, ratingsIncluded: true };
  }
  const response = await fetch(cinemetaChartUrl(filter, page), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), cache: "no-cache",
  });
  if (!response.ok) throw Error("Chart unavailable");
  const { metas } = await response.json();
  signal.throwIfAborted();
  if (!Array.isArray(metas)) throw Error("Invalid chart");
  const previous = discoverFeeds.get(filter);
  const upgrading = !page && previous && !previous.ratingsIncluded;
  const chart = new Map((previous?.shows || []).map(show => [show.id, show]));
  for (const raw of metas) {
    if (!/^tt\d+$/.test(raw?.id) || !raw.name) continue;
    const imdbRating = rememberImdbScore(raw.id, raw.imdbRating);
    if (chart.has(raw.id)) {
      if (imdbRating) chart.get(raw.id).imdbRating = imdbRating;
    } else chart.set(raw.id, cinemetaSeries(raw, imdbRating));
  }
  // Offsets count positions in the provider's chart, including duplicates and hidden library titles.
  const nextPage = upgrading && previous.shows.length ? previous.nextPage : (metas.length ? page + 1 : null);
  const feed = { day, shows: [...chart.values()], ratingsIncluded: true, nextPage };
  if (filter) {
    feed.expires = new Date().setHours(24, 0, 0, 0);
    if (day === statsDateKey(new Date())) await saveGenreChart(filter, feed, "discover");
  } else {
    try { localStorage.setItem(discoverKey, JSON.stringify(feed)); } catch { /* Available in memory. */ }
  }
  return feed;
}
async function refreshDiscover(filter, day, signal, page = 0) {
  let firstNewIndex;
  try {
    const feed = await fetchDiscoverPage(filter, day, signal, page);
    if (signal.aborted || currentPage() !== "discover" || filter !== genre) return;
    if (day !== statsDateKey(new Date())) return openPage();
    if (page) firstNewIndex = main.querySelectorAll(".catalog .card-open").length;
    discoverFeeds.set(filter, feed);
    if (!page && !filter) featureIndex = 0;
    discoverStatus = "";
  } catch {
    if (signal.aborted || currentPage() !== "discover" || filter !== genre) return;
    if (page) discoverMoreStatus = "Couldn’t load more shows. Tap Load more to retry.";
    else discoverStatus = discoverFeeds.has(filter) ? "Couldn’t refresh the chart. Showing today’s cached results." : "Couldn’t load today’s popularity chart.";
  }
  discoverController = null;
  const focusNew = document.activeElement?.id === "discover-more";
  preserveFocus(renderDiscover);
  if (firstNewIndex !== undefined) {
    const firstNew = main.querySelectorAll(".catalog .card-open")[firstNewIndex];
    if (firstNew && focusNew) firstNew.focus({ preventScroll: true });
    if (!firstNew && discoverFeeds.get(filter)?.nextPage) {
      discoverMoreStatus = "No new matches on this page.";
      $(".discover-more [role=status]").textContent = discoverMoreStatus;
    }
  }
}
function cinemetaSeries(raw, imdbRating) {
  return { id: raw.id, imdbId: raw.id, imdbRating, tvdbId: Number(raw.tvdb_id) || null, name: raw.name,
    year: String(raw.year || raw.releaseInfo || "").slice(0, 4), genres: Array.isArray(raw.genres) ? raw.genres.filter(g => typeof g === "string") : [],
    country: typeof raw.country === "string" ? raw.country : "",
    summary: typeof raw.description === "string" ? raw.description.trim() : "",
    image: raw.poster, backdrop: raw.background };
}
async function selectDiscoverShow(imdbId, action, related = false) {
  if (!related && discoverDay !== statsDateKey(new Date())) return openPage();
  const originId = currentId;
  const item = related ? relatedItems.get(imdbId) : discoverFeeds.get(genre)?.shows.find(show => show.id === imdbId) ||
    discoverFeeds.get("")?.shows.find(show => show.id === imdbId);
  if (!item || (discoverSelection?.imdbId === imdbId && discoverSelection.action === action)) return;
  discoverSelection?.controller.abort();
  const controller = new AbortController();
  const { signal } = controller;
  discoverSelection = { controller, imdbId, action };
  try {
    let show = [...shows.values()].find(show => show.id > 0 &&
      (show.imdbId ? show.imdbId === imdbId : item.tvdbId && show.tvdbId === item.tvdbId));
    if (!show) {
      let raw;
      try {
        raw = await requestJson(`/lookup/shows?imdb=${imdbId}`, { signal });
      } catch (error) {
        if (error.status !== 404 || !item.tvdbId || signal.aborted) throw error;
        raw = await requestJson(`/lookup/shows?thetvdb=${item.tvdbId}`, { signal });
      }
      if (signal.aborted || (related ? !details.open || currentId !== originId : currentPage() !== "discover")) return;
      show = { ...fromTvmaze(raw), ...shows.get(raw.id), imdbId: raw.externals?.imdb || imdbId, tvdbId: raw.externals?.thetvdb || item.tvdbId };
    }
    if (!show.imdbId) show = { ...show, imdbId };
    if (!show.summary && item.summary) show = { ...show, summary: item.summary };
    if (item.backdrop) show = { ...show, backdrop: item.backdrop };
    shows.set(show.id, show);
    if (action === "details" && related) openRelatedDetail(show.id);
    else if (action === "details") openDetail(show.id);
    else if (!saved(show.id)) track(show.id);
  } catch (error) {
    if (!signal.aborted) notify(error.status === 404 ? `TVmaze has no episode guide for ${item.name}.` : `Couldn’t load ${item.name}. Try again.`);
  } finally {
    if (discoverSelection?.controller === controller) discoverSelection = null;
  }
}
function released(ep) {
  return ep[0] < 0 || airTime(ep) <= Date.now();
}
function airDateLabel(ep, prefix = "") {
  if (ep[0] < 0) return "Release date unavailable";
  const time = airTime(ep);
  if (!Number.isFinite(time)) return "Air date pending";
  const precise = Number.isFinite(Date.parse(ep[6]));
  const date = new Date(time);
  const format = precise ? releaseDateTime : releaseDate;
  return `${prefix}<time datetime="${esc(precise ? date.toISOString() : ep[4])}">${esc(format.format(date))}</time>`;
}
function available(show) {
  return (show.episodes || []).filter(released);
}
function episodeProgress(show, watchedIds, entry = library[show.id]) {
  const missing = lastImport?.missing?.find(([name]) => name === show.name)?.[1] || 0;
  return progressAt(show, watchedIds, entry, missing, Date.now(), entry && lastLoggedWatch(entry));
}
function episodeCode(ep) {
  return `S${String(ep[1]).padStart(2, "0")} E${String(ep[2]).padStart(2, "0")}`;
}
function progressLabel(show, { total, watched, caughtUp, started, status }) {
  if (caughtUp) return "Caught up";
  if (started && status === "Unconfirmed") return "Progress unconfirmed";
  if (show.id < 0) return show.traktId ? "Imported collection" : "TV Time collection";
  if (!total)
    return show.episodes
      ? "No released episodes listed"
      : "Open to load episodes";
  return `${watched} of ${total} watched`;
}
function lastLoggedWatch(entry) {
  if (!latestWatches.has(entry)) latestWatches.set(entry, latestWatch(entry));
  return latestWatches.get(entry);
}
function displayedNext(show, nextEpisode) {
  const feedback = watchFeedback.get(show.id);
  if (feedback && library[show.id]?.watched.includes(feedback.episode[0])) return feedback;
  return { episode: nextEpisode, confirmed: false };
}
function nextWatchButton(show, { episode, confirmed }, id) {
  const title = `${esc(show.name)} ${episodeCode(episode)}`;
  const label = confirmed ? `${title} watched` : `Mark ${title} watched`;
  return `<button type="button" class="mark-next" id="${id}" data-action="watched" data-id="${show.id}" data-episode="${episode[0]}" data-value="true" aria-pressed="${confirmed}" aria-disabled="${confirmed}" aria-label="${label}" title="${label}">${watchCheck(confirmed)}</button>`;
}
function nextEpisodeLabel({ episode, confirmed }) {
  return `<span class="episode-code">${confirmed ? "Watched" : "Up next"} · ${episodeCode(episode)}</span><span class="next-title">${esc(episode[3] || `Episode ${episode[2]}`)}</span>`;
}
function showRow(show, index, copy, action = "", season) {
  const backdrop = index === 0 && show.backdrop;
  return `<li class="queue-item">
    ${backdrop ? `<img class="queue-backdrop" src="${esc(backdrop)}" alt="">` : ""}
    <button type="button" class="queue-info" data-action="details" data-id="${show.id}" ${season == null ? "" : `data-season="${Number(season)}"`}>
      ${poster(show, true)}
      <span class="queue-copy"><strong>${esc(show.name)}</strong>${copy}</span>
    </button>${action}
  </li>`;
}
function libraryRow({ entry, next, progress }, index) {
  const { show } = entry;
  const history = next.confirmed ? next.previousEntry : entry;
  const latest = history && lastLoggedWatch(history);
  const date = latest?.time ? new Date(latest.time) : null;
  const lastEpisode = date && show.episodes?.find((ep) => ep[0] === latest.id);
  const copy = next.episode ? nextEpisodeLabel(next) : `<span class="next-title">${esc(progressLabel(show, progress))}</span>`;
  const lastLogged = lastEpisode ? `<small>Last logged ${episodeCode(lastEpisode)} · <time datetime="${date.toISOString()}">${esc(lastLoggedDate.format(date))}</time></small>` : "";
  return showRow(show, index, copy + lastLogged, next.episode ? nextWatchButton(show, next, `watch-next-${show.id}`) : "");
}
function currentLibraryLists() {
  const entries = library;
  const now = Date.now();
  const midnight = new Date(now).setHours(24, 0, 0, 0);
  if (libraryLists?.entries === entries && now >= libraryLists.checked && now < libraryLists.expires &&
      libraryLists.midnight === midnight) return libraryLists;
  if (libraryScanJob?.entries === entries) return null;
  libraryScanJob?.worker?.terminate();
  const job = { entries };
  libraryScanJob = job;
  // The serialized snapshot avoids cloning thousands of episode objects on the UI thread.
  const json = librarySources.get(entries) || "{}";
  function finish(result) {
    job.worker?.terminate();
    if (libraryScanJob !== job) return;
    libraryScanJob = null;
    if (library === entries) {
      libraryLists = { ...result, entries, views: new Map() };
      if (lastImport?.lookupTotal == null && result.pending.length) {
        lastImport = { ...lastImport, lookupTotal: result.pending.length };
      }
      for (const [id, row] of result.rows) latestWatches.set(entries[id], row.latest);
    }
    if (currentPage() !== "discover") preserveFocus(renderMain);
    queueLibraryRefresh();
  }
  function fallback() {
    job.worker?.terminate();
    setTimeout(() => {
      if (libraryScanJob === job) finish(scanLibrary(json, Date.now()));
    }, 0);
  }
  try {
    // A blob worker also runs from file:// in Firefox and the APK's offline assets.
    if (!libraryWorkerUrl) {
      const source = `const { scanLibrary } = (${libraryScanFunctions})();
        onmessage = ({data}) => postMessage(scanLibrary(data, Date.now()));`;
      libraryWorkerUrl = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    }
    job.worker = new Worker(libraryWorkerUrl);
    job.worker.onmessage = event => finish(event.data);
    job.worker.onerror = event => { event.preventDefault(); fallback(); };
    job.worker.postMessage(json);
  } catch { fallback(); }
  return null;
}
function renderUpcoming(upcoming, tomorrow) {
  const dayAfter = new Date(tomorrow).setHours(24, 0, 0, 0);
  const rows = upcoming.map(({ id, ep, time }, index) => {
    const show = library[id].show;
    const badge = time >= tomorrow && time < dayAfter ? '<b class="air-tomorrow">Tomorrow</b> ' : "";
    const copy = `<span class="episode-code">${episodeCode(ep)}</span><span class="next-title">${esc(ep[3])}</span><small>${badge}${airDateLabel(ep)}</small>`;
    return showRow(show, index, copy, "", ep[1]);
  });
  const empty = Object.keys(library).length ? "No upcoming episodes listed for your shows." : "Add a show to see its upcoming episodes.";
  main.innerHTML = `<section class="library"><div class="library-heading"><h1>Upcoming</h1>${rows.length ? "<small>Soonest first</small>" : ""}</div>
    ${rows.length ? `<ol class="queue upcoming-list">${rows.join("")}</ol>` : `<p class="load-msg">${empty}</p>`}</section>`;
}
function watchList(entries, container) {
  // Hold the visible rows in place while a tap is being acknowledged.
  const positions = new Map();
  if (watchFeedback.size) {
    container.querySelectorAll(".watch-list .queue-info").forEach((row, index) => positions.set(Number(row.dataset.id), index));
  }
  const rows = entries.map(entry => {
    const { show } = entry;
    const { progress } = libraryLists.rows.get(show.id);
    const next = displayedNext(show, progress.nextEpisode);
    return { entry, next, progress };
  });
  rows.sort(({ entry: a, progress: aProgress }, { entry: b, progress: bProgress }) =>
    (positions.get(a.show.id) ?? positions.size) - (positions.get(b.show.id) ?? positions.size) ||
    Number(aProgress.caughtUp) - Number(bProgress.caughtUp) ||
    lastLoggedWatch(b).time - lastLoggedWatch(a).time ||
    Number(b.watched.length > 0) - Number(a.watched.length > 0) ||
    b.added - a.added
  );
  return rows.length ? `<ol class="queue watch-list">${rows.map(libraryRow).join("")}</ol>` : "";
}
function renderStatsShows(groups) {
  if (!currentLibraryLists()) return;
  groups ??= statsShowsDialog.dataset.group === "status" ? groupShowsByStatus(library) : groupShowsByGenre(library);
  const entries = groups.get($("#show-list-title").textContent) || [];
  $("#show-list-total").textContent = showCount(entries.length);
  const results = $("#show-list-results");
  results.innerHTML = watchList(entries, results) || '<p class="load-msg">No shows in this list.</p>';
}
function openStatsShows(group, name) {
  statsShowsDialog.dataset.group = group;
  $("#show-list-title").textContent = name;
  renderStatsShows();
  statsShowsDialog.showModal();
  statsShowsDialog.scrollTop = 0;
}
function renderLibrary() {
  const list = watchList(Object.values(library), main);
  const content = list || `<div class="library-empty">
         <p>No shows saved yet.</p>
         <button type="button" class="btn primary" data-action="search">Find a show</button>
         <p class="load-msg" id="library-import-formats">Have a TV Time export, a Trakt export, or a Suggestv backup?</p>
         <button type="button" class="btn light" data-action="import-tv-time" aria-describedby="library-import-formats" ${importInProgress() ? "disabled" : ""}>Import ZIP</button>
       </div>`;
  main.innerHTML = `<section class="library"><div class="library-heading"><h1>My shows</h1>${list ? "<small>Caught up last</small>" : ""}</div>${content}</section>`;
}
function currentPage() {
  if (location.hash === "#stats") return "stats";
  if (location.hash === "#discover") return "discover";
  if (location.hash === "#upcoming") return "upcoming";
  return "library";
}
function renderMain() {
  clearTimeout(pageTimer);
  const page = currentPage();
  for (const link of document.querySelectorAll(".main-nav a")) {
    if (link.hash === `#${page}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const changedPage = main.dataset.page !== page;
  main.dataset.page = page;
  if (page !== "stats") revealImport = false;
  if (page === "discover") return renderDiscover();
  const lists = currentLibraryLists();
  if (!lists) {
    if (changedPage) {
      const heading = { library: "My shows", upcoming: "Upcoming", stats: "Stats" }[page];
      main.innerHTML = `<section class="library"><div class="library-heading"><h1>${heading}</h1></div><p class="load-msg" role="status">Loading…</p></section>`;
    }
    return;
  }
  pageTimer = setTimeout(updateViews, lists.expires - Date.now());
  if (page === "stats") return renderStats();
  const reusable = page === "upcoming" || (!watchFeedback.size && Object.keys(library).length > 0);
  const view = reusable && lists.views.get(page);
  if (view) {
    if (view !== main.firstElementChild) main.replaceChildren(view);
  } else {
    if (page === "upcoming") renderUpcoming(lists.upcoming, lists.midnight);
    else renderLibrary();
    if (reusable) lists.views.set(page, main.firstElementChild);
  }
}
function openPage() {
  discoverSelection?.controller.abort();
  discoverSelection = null;
  discoverController?.abort();
  discoverController = null;
  if (currentPage() === "discover") openDiscover();
  renderMain();
  clearTimeout(episodeBatchTimer);
  episodeBatchTimer = setTimeout(queueLibraryRefresh, 0);
}
function lastEpisodeRefresh(id) {
  return Math.max(refreshedAt.get(id) || 0, library[id]?.episodesUpdatedAt || 0);
}
function recentlyRefreshed(id) {
  return Date.now() - lastEpisodeRefresh(id) < episodeRefreshInterval;
}
function canCheckSchedules() {
  return !document.hidden && ["library", "upcoming"].includes(currentPage());
}
async function queueLibraryRefresh(retryImport = false) {
  clearTimeout(episodeBatchTimer);
  const lists = currentLibraryLists();
  if (!lists) {
    retryImportAfterScan ||= retryImport;
    return;
  }
  retryImport ||= retryImportAfterScan;
  retryImportAfterScan = false;
  if (lists.pending.length) {
    // Restore pending TV Time lookups on any page, including after a restart.
    pendingRefresh.clear();
    for (const id of lists.pending) {
      if (!refreshes.has(id) && (retryImport || !fetchErrors.has(id))) pendingRefresh.add(id);
    }
  } else {
    if (!navigator.onLine || !canCheckSchedules()) {
      pendingRefresh.clear();
      return;
    }
    if (refreshingQueue) return;
    const planned = [...lists.planned].filter(id => !refreshes.has(id) && (retryImport || !fetchErrors.has(id))).map(id => library[id]);
    planned.sort((a, b) => lastEpisodeRefresh(a.show.id) - lastEpisodeRefresh(b.show.id) ||
      lastLoggedWatch(b).time - lastLoggedWatch(a).time);
    if (!planned.length) return;
    const due = Math.max(nextEpisodeBatchAt, lastEpisodeRefresh(planned[0].show.id) + episodeRefreshInterval);
    if (due > Date.now()) {
      episodeBatchTimer = setTimeout(queueLibraryRefresh, due - Date.now());
      return;
    }
    for (const {show} of planned.slice(0, episodeBatchSize)) {
      if (!recentlyRefreshed(show.id)) pendingRefresh.add(show.id);
    }
    nextEpisodeBatchAt = Date.now() + episodeBatchInterval;
  }
  if (refreshingQueue || !navigator.onLine || !pendingRefresh.size) return;
  refreshingQueue = true;
  try {
    while (pendingRefresh.size && navigator.onLine) {
      const current = currentLibraryLists();
      if (!current) return;
      const id = pendingRefresh.values().next().value;
      pendingRefresh.delete(id);
      const entry = library[id];
      if (!entry || (!needsImportRuntimes(entry) && (!canCheckSchedules() || !current.planned.has(id)))) continue;
      await refreshShow(id);
      if (pendingRefresh.size) await new Promise(resolve => setTimeout(resolve, 1200));
    }
  } finally {
    refreshingQueue = false;
    if (navigator.onLine && canCheckSchedules()) queueLibraryRefresh();
  }
}
function updateRuntimeConnection() {
  if (navigator.onLine) queueLibraryRefresh(true);
  if (currentPage() === "stats") preserveFocus(renderStats);
}
window.addEventListener("online", updateRuntimeConnection);
window.addEventListener("offline", updateRuntimeConnection);
document.addEventListener("visibilitychange", () => {
  queueLibraryRefresh();
  if (document.hidden) return;
  if (currentPage() === "discover" && discoverDay !== statsDateKey(new Date())) renderMain();
  const show = shows.get(currentId);
  if (details.open && show) preserveFocus(() => renderRelatedShows(show));
});
function watchCheck(watched) {
  return `<span class="check" aria-hidden="true">${watched ? "✓" : ""}</span>`;
}
function episodeRow(showId, ep, watchedIds) {
  const watched = watchedIds.has(ep[0]);
  const future = !released(ep);
  const action = future ? "upcoming" : watched ? "mark unwatched" : "mark watched";
  const dateId = `air-date-${showId}-${ep[0]}`;
  const title = ep[3] || `Episode ${ep[2]}`;
  return `<button class="episode${future ? " upcoming" : ""}" data-action="watched" data-id="${showId}" data-episode="${ep[0]}" data-value="${!watched}" aria-pressed="${watched}" aria-label="${esc(`${episodeCode(ep)} ${title}, ${action}`)}" aria-describedby="${dateId}" ${future ? "disabled" : ""}><span class="ep-num">${String(ep[2]).padStart(2, "0")}</span><span class="ep-label">${esc(title)}<small id="${dateId}">${airDateLabel(ep, future ? "Airs " : "Released ")}</small></span>${watchCheck(watched)}</button>`;
}
function seasonRow(showId, number, episodes, watchedIds, firstUnwatchedSeason) {
  const aired = episodes.filter(released);
  const watchedCount = aired.filter((ep) => watchedIds.has(ep[0])).length;
  const complete = number < firstUnwatchedSeason;
  const upcoming = aired.length < episodes.length;
  const count = aired.length ? `${watchedCount} of ${aired.length}${upcoming ? " aired" : ""} watched` : "No aired episodes";
  const open = expandedSeasons.has(number);
  const panelId = `episodes-${showId}-${number}`;
  const actionLabel = complete ? `Caught up through season ${number}` : `Mark all aired episodes through season ${number} watched`;
  return `<section class="season-group">
    <div class="season-header"><h4><button type="button" class="season-toggle" data-action="toggle-season" data-season="${number}" aria-expanded="${open}" aria-controls="${panelId}">
      <span class="season-name">Season ${number}</span><small>${count}</small></button></h4>
      ${aired.length ? `<button type="button" class="season-watch" data-action="watch-season" data-id="${showId}" data-season="${number}" aria-label="${actionLabel}" title="${actionLabel}" aria-pressed="${complete}" ${complete ? "disabled" : ""}>${watchCheck(complete)}</button>` : ""}
    </div>
    <div id="${panelId}" class="season-episodes" ${open ? "" : "hidden"}>${open ? episodes.map((ep) => episodeRow(showId, ep, watchedIds)).join("") : ""}</div>
  </section>`;
}
function renderDetail() {
  const show = shows.get(currentId);
  if (!show) return;
  const entry = library[show.id];
  const missingMatch = entry?.tvmazeMatchMissing;
  const seasons = new Map();
  const watchedIds = new Set(library[show.id]?.watched);
  let firstUnwatchedSeason = Infinity;
  for (const ep of show.episodes || []) {
    if (!seasons.has(ep[1])) seasons.set(ep[1], []);
    seasons.get(ep[1]).push(ep);
    if (ep[1] < firstUnwatchedSeason && !watchedIds.has(ep[0]) && released(ep)) firstUnwatchedSeason = ep[1];
  }
  const progress = episodeProgress(show, watchedIds);
  const next = displayedNext(show, progress.nextEpisode);
  const confirmed = entry?.completion?.finished;
  const canConfirm = entry && progress.started && (confirmed || (!progress.caughtUp &&
    (progress.status === "Unconfirmed" || show.traktId || show.episodes?.some(ep => ep[0] < 0 || ep[7]))));
  const aboutId = `about-${show.id}`;
  const aboutOpen = details.open && document.getElementById(aboutId)?.open;
  const seasonList = [...seasons].sort(([a], [b]) => a - b)
    .map(([number, episodes]) => seasonRow(show.id, number, episodes, watchedIds, firstUnwatchedSeason))
    .join("");
  const back = $("#related-back");
  back.hidden = !relatedHistory.length;
  if (!back.hidden) back.textContent = "‹ Back to " + (shows.get(relatedHistory.at(-1).id)?.name || "show");
  $("#detail-body").innerHTML =
    `<div class="detail-intro">${show.backdrop ? `<img class="detail-still" src="${esc(show.backdrop)}" alt="">` : ""}${poster(show)}<div class="detail-info"><h2 id="detail-title">${esc(show.name)}</h2><div class="meta">${metadata(show)}</div>${trackingButton(show)}</div></div>
    <div class="detail-content">
    ${next.episode ? `<div class="detail-next"><div>${nextEpisodeLabel(next)}</div>${nextWatchButton(show, next, "detail-watch-next")}</div>` : ""}
    <div class="episodes-head"><h3>Seasons</h3>${show.episodes ? `<p class="progress">${esc(progressLabel(show, progress))}</p>` : ""}</div>
    ${canConfirm ? `<div class="completion-action"><button class="btn light" type="button" data-action="confirm-finished" data-id="${show.id}" data-value="${!confirmed}">${confirmed ? "Undo finished status" : "Mark as finished"}</button><small>${confirmed ? "Finished through " + esc(new Date(entry.completion.at).toLocaleDateString()) + "." : "Updates the show’s status only."}</small></div>` : ""}
    ${seasonList || `<p class="load-msg">${show.episodes ? "No episodes listed yet." : fetchErrors.has(show.id) ? "Episode list unavailable." : "Loading episodes…"}</p>`}
    ${missingMatch || fetchErrors.has(show.id) ? `<p class="load-msg">${missingMatch ? "TVmaze has no match for this show." : "Couldn’t refresh from TVmaze."} <button class="btn light" data-action="retry">Try again</button></p>` : ""}
    ${show.summary?.trim() ? `<details class="show-about" id="${aboutId}" ${aboutOpen ? "open" : ""}><summary id="about-toggle-${show.id}">About this show</summary><p>${esc(show.summary)}</p></details>` : ""}
    <p class="source"><a href="${esc(show.url)}" target="_blank" rel="noopener noreferrer">Show information on ${show.id > 0 ? "TVmaze" : show.tvdbId ? "TheTVDB" : "Trakt"} ↗</a></p></div>`;
  renderRelatedShows(show);
}

function textSummary(html) {
  const plain = (html || "").replace(/<[^>]*>/g, "");
  const doc = new DOMParser().parseFromString(plain, "text/html");
  return doc.body.textContent || "";
}
function fromTvmaze(data) {
  return {
    id: data.id,
    imdbId: data.externals?.imdb || null,
    tvdbId: data.externals?.thetvdb || null,
    name: data.name,
    genres: data.genres || [],
    showType: data.type,
    year: data.premiered?.slice(0, 4) || "",
    network: (data.network || data.webChannel)?.name || "",
    image: data.image?.medium || "",
    summary: textSummary(data.summary),
    url: data.url,
  };
}
async function requestJson(path, { signal, cache = "default" } = {}) {
  const timeout = AbortSignal.timeout(10000);
  const response = await fetch(`https://api.tvmaze.com${path}`, {
    cache,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    const error = new Error(`TVmaze returned ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}
function refreshShow(id, { force = false } = {}) {
  if (refreshes.has(id)) return refreshes.get(id);
  if (!force) {
    const entry = library[id];
    if (entry?.tvmazeMatchMissing || (recentlyRefreshed(id) && !needsImportRuntimes(entry))) return;
  }
  fetchErrors.delete(id);
  let changed = false;
  let resolvedId = id;
  const refresh = (async () => {
    const options = force ? { cache: "no-cache" } : undefined;
    const show = id < 0 ? await lookupImportedShow(library[id].show, options) : shows.get(id);
    resolvedId = show.id;
    const data = await requestJson(`/shows/${show.id}?embed[]=episodes&embed[]=seasons`, options);
    if (refreshes.get(id) !== refresh) return;
    const {episodes: rows, seasons} = data._embedded;
    const latest = seasons.reduce((last, season) => season.number > (last?.number || 0) ? season : last, null);
    const schedule = {
      status: data.status,
      latestSeason: latest && { number: latest.number, premiereDate: latest.premiereDate, endDate: latest.endDate },
    };
    if (data.genres?.length) schedule.genres = data.genres;
    if (data.type) schedule.showType = data.type;
    if (data.image?.medium) schedule.image = data.image.medium;
    if (data.summary) schedule.summary = textSummary(data.summary);
    if (data.externals?.thetvdb) schedule.tvdbId = data.externals.thetvdb;
    const imdbId = data.externals?.imdb || show.imdbId;
    if (/^tt\d+$/.test(imdbId)) {
      schedule.imdbId = imdbId;
      const score = knownImdbScore({ imdbId, imdbRating: show.imdbId === imdbId ? show.imdbRating : null });
      if (score || show.imdbRating) schedule.imdbRating = score;
    }
    const episodes = rows.filter(ep => ep.number != null).map(ep =>
      [ep.id, ep.season, ep.number, ep.name, ep.airdate, ep.runtime, ep.airstamp || null]);
    if (!saved(id)) {
      if (id > 0) shows.set(id, {...show, ...schedule, episodes});
      refreshedAt.set(id, Date.now());
      return;
    }
    const ok = updateLibrary(next => {
      const source = next[id];
      if (!source) return;
      const entry = next[show.id] || source;
      if (entry !== source) mergeImport(entry, source);
      if (id < 0) {
        entry.show = {...entry.show, ...show, tvdbId: show.tvdbId || entry.show.tvdbId,
          imdbId: show.imdbId || entry.show.imdbId, episodes: entry.show.episodes};
        delete next[id];
        next[show.id] = entry;
      }
      Object.assign(entry.show, schedule);
      if (entry.show.tvdbId || entry.show.traktId) reconcileEpisodes(entry, episodes);
      else entry.show.episodes = episodes;
      entry.episodesUpdatedAt = Date.now();
      delete entry.needsRuntimeUpdate;
      delete entry.tvmazeMatchMissing;
    });
    if (!ok) { fetchErrors.add(id); return; }
    if (!library[show.id]) return;
    refreshedAt.set(id, Date.now());
    refreshedAt.set(show.id, Date.now());
    if (id < 0) {
      shows.delete(id);
      if (currentId === id) currentId = show.id;
      for (const parent of relatedHistory) if (parent.id === id) parent.id = show.id;
    }
    shows.set(show.id, library[show.id].show);
    changed = true;
  })()
    .catch(error => {
      if (refreshes.get(id) !== refresh) return;
      // Only a 404 from the external-ID lookup establishes a missing match.
      if (id < 0 && resolvedId === id && error.status === 404 && saved(id)) {
        changed = updateLibrary(next => {
          if (next[id]) next[id].tvmazeMatchMissing = true;
        });
        if (changed) return;
      }
      fetchErrors.add(id);
    })
    .finally(() => {
      if (refreshes.get(id) !== refresh) return;
      refreshes.delete(id);
      if ((currentId === id || currentId === resolvedId) && details.open) preserveFocus(renderDetail);
      if (changed && currentPage() !== "discover") preserveFocus(renderMain);
      else if (currentPage() === "stats" && needsImportRuntimes(library[id])) preserveFocus(renderStats);
      if (force && changed && canCheckSchedules()) queueLibraryRefresh();
    });
  refreshes.set(id, refresh);
  if (needsImportRuntimes(library[id]) && currentPage() === "stats") renderImportActivity();
  return refresh;
}
async function openDetail(id, season, seasons = [], visit = newRelatedVisit(id)) {
  currentId = id;
  relatedVisit = visit;
  expandedSeasons.clear();
  for (const number of seasons) expandedSeasons.add(number);
  if (season !== undefined) expandedSeasons.add(Number(season));
  renderDetail();
  details.showModal();
  details.scrollTop = 0;
  document.getElementById("similar-list")?.scrollTo(0, 0);
  details.querySelector(".close").focus({ preventScroll: true });
  const refresh = refreshShow(id, { force: true });
  // Older libraries and TV Time imports learn their IMDb ID from this existing refresh.
  let show = shows.get(id);
  if (!show?.imdbId) {
    await refresh;
    show = shows.get(id);
    if (!show && id < 0 && shows.get(currentId)?.tvdbId === -id) show = shows.get(currentId);
    if (show?.imdbId) updateRatingLabels(show.imdbId, id);
  }
  if (details.open && show?.id === currentId) loadDetailRating(show);
}
function openSearch() {
  discoverSelection?.controller.abort();
  discoverSelection = null;
  if (details.open) details.close();
  if (!search.open) {
    search.showModal();
    search.scrollTop = 0;
    $("#query").value = "";
    runSearch();
  }
  $("#query").focus();
}
function searchRows(list) {
  return list
    .map(
      (show) =>
        `<button class="result" data-action="details" data-id="${show.id}">${poster(show)}<span><strong>${esc(show.name)}</strong><small>${esc([show.year, genreList(show), show.network].filter(Boolean).join(" · "))}</small></span>${ratingLabel(show)}<span class="result-end" aria-hidden="true">›</span></button>`,
    )
    .join("");
}
function runSearch() {
  clearTimeout(timer);
  searchController?.abort();
  const q = $("#query").value.trim();
  const local = Object.values(library).map(entry => entry.show)
    .filter((s) => s.name.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 8);
  const results = $("#search-results");
  results.innerHTML = `${searchRows(local)}${q ? "<p>Searching TVmaze…</p>" : ""}`;
  if (!q) return;
  const controller = new AbortController();
  searchController = controller;
  timer = setTimeout(async () => {
    try {
      const hits = await requestJson(
        `/search/shows?q=${encodeURIComponent(q)}`,
        { signal: controller.signal, cache: "no-cache" },
      );
      if (controller.signal.aborted) return;
      const merged = new Map();
      for (const { show: raw } of hits) {
        const show = { ...shows.get(raw.id), ...fromTvmaze(raw) };
        shows.set(show.id, show);
        merged.set(show.id, show);
      }
      for (const show of local)
        if (!merged.has(show.id)) merged.set(show.id, show);
      results.innerHTML = merged.size
        ? searchRows([...merged.values()])
        : "<p>No shows found. Try another title.</p>";
    } catch {
      if (!controller.signal.aborted)
        results.innerHTML = `${searchRows(local)}<p>TVmaze search is unavailable. ${local.length ? "Showing matches stored on this device." : "No matches stored on this device."}</p>`;
    }
  }, 250);
}
function preserveFocus(render) {
  const element = document.activeElement;
  const scope = element?.closest("dialog, main");
  const selector = element?.id
    ? `#${CSS.escape(element.id)}`
    : Object.entries(element?.dataset || {})
        .filter(([key]) => key !== "value")
        .map(([key, value]) => `[data-${key}="${CSS.escape(value)}"]`)
        .join("");
  render();
  if (scope && selector && !element.isConnected)
    scope.querySelector(selector)?.focus({ preventScroll: true });
}
function updateViews() {
  preserveFocus(renderMain);
  if (details.open) preserveFocus(renderDetail);
}
function track(id) {
  const show = shows.get(id);
  const remove = saved(id);
  if (
    remove &&
    library[id].watched.length &&
    !window.confirm(
      `Remove ${show.name} and its watched history from My shows?`,
    )
  )
    return;
  if (
    !updateLibrary((next, report) => {
      if (remove) {
        if (needsImportRuntimes(next[id]) && report?.lookupTotal) report.lookupTotal--;
        delete next[id];
      } else {
        const score = knownImdbScore(show);
        next[id] ??= { show: score ? { ...show, imdbRating: score } : show, watched: [], added: Date.now(), episodesUpdatedAt: refreshedAt.get(id) };
      }
    })
  )
    return;
  if (!remove) refreshShow(id);
  updateViews();
  notify(`${show.name} ${remove ? "removed from" : "added to"} My shows`);
}
function unwatchEpisodes(showId, episodeIds, loggedAt) {
  const ids = new Set(episodeIds);
  const saved = updateLibrary((next) => {
    const entry = next[showId];
    if (!entry) return;
    entry.watched = entry.watched.filter((id) => {
      if (!ids.has(id) || (loggedAt !== undefined && entry.watchedAt?.[id] !== loggedAt)) return true;
      if (entry.completion?.finished && loggedAt === undefined) entry.completion = { finished: false, at: Date.now() };
      delete entry.watchedAt?.[id];
      delete entry.rewatches?.[id];
      delete entry.traktPlays?.[id];
      return false;
    });
  });
  if (saved) {
    const feedback = watchFeedback.get(showId);
    if (feedback && !library[showId]?.watched.includes(feedback.episode[0])) watchFeedback.delete(showId);
    updateViews();
  }
  return saved;
}
function logEpisodes(show, episodes) {
  if (!episodes.length) return;
  const added = [];
  const loggedAt = Date.now();
  const saved = updateLibrary((next) => {
    const entry = next[show.id] ??= { show, watched: [], added: loggedAt };
    const watched = new Set(entry.watched);
    for (const [id] of episodes) {
      if (watched.has(id)) continue;
      watched.add(id);
      added.push(id);
      entry.watched.push(id);
      entry.watchedAt ??= {};
      entry.watchedAt[id] = loggedAt;
    }
  });
  if (!saved) return;
  if (!added.length) return;
  return {
    count: added.length,
    undo() {
      if (unwatchEpisodes(show.id, added, loggedAt)) notify("Watch update undone");
    },
  };
}
function markEpisode(id, episodeId, watched, fromUpNext) {
  const show = shows.get(id);
  const episode = show?.episodes?.find((ep) => ep[0] === episodeId);
  if (!episode || !released(episode)) return;
  if (!watched) {
    if (unwatchEpisodes(id, [episodeId])) notify(`${episodeCode(episode)} marked unwatched`);
    return;
  }
  const previousEntry = library[id];
  const through = previousEntry?.completion?.finished ? previousEntry.completion.at : 0;
  const earlier = available(show).filter(ep =>
    (!through || (ep[0] > 0 && airTime(ep) > through)) &&
    (ep[1] < episode[1] || (ep[1] === episode[1] && ep[2] < episode[2])));
  const change = logEpisodes(show, [...earlier, episode]);
  if (change && fromUpNext) {
    const feedback = { episode, confirmed: true, previousEntry };
    watchFeedback.set(id, feedback);
    // Acknowledge this row even if a large import is still being counted.
    preserveFocus(() => {
      for (const button of document.querySelectorAll(`.queue-item .mark-next[data-id="${id}"]`)) {
        button.closest(".queue-item").querySelector(".episode-code").textContent = `Watched · ${episodeCode(episode)}`;
        button.outerHTML = nextWatchButton(show, feedback, button.id);
      }
    });
    setTimeout(() => {
      if (watchFeedback.get(id) !== feedback) return;
      watchFeedback.delete(id);
      if (currentPage() === "library") preserveFocus(renderMain);
      if (statsShowsDialog.open) preserveFocus(renderStatsShows);
      if (details.open && currentId === id) preserveFocus(renderDetail);
    }, 250);
  }
  updateViews();
  if (!change) return;
  const label = details.open ? episodeCode(episode) : `${show.name} · ${episodeCode(episode)}`;
  const message = change.count > 1
    ? `${label} and ${episodeCount(change.count - 1)} before it marked watched`
    : `${label} marked watched`;
  notify(message, change.undo);
}
function markSeason(id, seasonNumber) {
  const show = shows.get(id);
  if (!show) return;
  const confirmation = library[id]?.completion;
  const episodes = available(show).filter(ep => ep[1] === seasonNumber ||
    (ep[1] < seasonNumber && (!confirmation?.finished || (ep[0] > 0 && airTime(ep) > confirmation.at))));
  const change = logEpisodes(show, episodes);
  updateViews();
  if (change) notify(`Caught up through season ${seasonNumber} · ${episodeCount(change.count)} marked watched`, change.undo);
}

function pauseWatchButtonUnderPointer(event) {
  if (!event.detail && !event.pointerType) return;
  // The list can put a different episode under the finger after the first tap.
  const button = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-action="watched"]');
  if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") return;
  button.disabled = true;
  setTimeout(() => { button.disabled = false; }, 100);
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button || button.getAttribute("aria-disabled") === "true") return;
  if (/^tt\d+$/.test(button.dataset.id) && ["details", "track"].includes(button.dataset.action)) {
    selectDiscoverShow(button.dataset.id, button.dataset.action, !!button.closest("#similar-shows"));
    return;
  }
  const id = Number(button.dataset.id);
  switch (button.dataset.action) {
    case "import-tv-time":
      if (!importInProgress()) $("#tv-time-file").click();
      break;
    case "export-backup":
      exportBackup();
      break;
    case "drive-save":
    case "drive-auto":
    case "drive-auto-fix":
    case "drive-restore":
    case "drive-check":
      runDriveBackup(button.dataset.action);
      break;
    case "drive-retry":
      loadDriveSignIn();
      updateDriveControls();
      break;
    case "retry-import-runtimes":
      updateRuntimeConnection();
      break;
    case "stats-period":
      changeStatsPeriod(button.dataset);
      preserveFocus(renderStats);
      if (document.activeElement === document.body) {
        document.getElementById(`stats-${statsMode}`).focus({ preventScroll: true });
      }
      break;
    case "search":
      openSearch();
      break;
    case "stats-shows":
      openStatsShows(button.dataset.group, button.dataset.name);
      break;
    case "discover-more":
      loadMoreDiscover(button);
      break;
    case "refresh-discover":
      openPage();
      break;
    case "details":
      if (button.closest("#similar-shows")) openRelatedDetail(id);
      else openDetail(id, button.dataset.season);
      break;
    case "related-back":
      returnToRelatedParent();
      break;
    case "close":
      button.closest("dialog").close();
      break;
    case "track":
      track(id);
      break;
    case "confirm-finished":
      if (updateLibrary(entries => {
        if (!entries[id]) return false;
        entries[id].completion = { finished: button.dataset.value === "true", at: Date.now() };
      })) updateViews();
      break;
    case "watch-season":
      markSeason(id, Number(button.dataset.season));
      break;
    case "toggle-season": {
      const number = Number(button.dataset.season);
      if (expandedSeasons.has(number)) expandedSeasons.delete(number);
      else expandedSeasons.add(number);
      preserveFocus(renderDetail);
      break;
    }
    case "watched":
      markEpisode(
        id,
        Number(button.dataset.episode),
        button.dataset.value === "true",
        button.classList.contains("mark-next"),
      );
      pauseWatchButtonUnderPointer(event);
      break;
    case "retry":
      refreshShow(currentId, { force: true });
      renderDetail();
      break;
    case "prev":
    case "next": {
      const count = Math.min(untrackedDiscoverShows().length, 3);
      featureIndex = (featureIndex + (button.dataset.action === "prev" ? -1 : 1) + count) % count;
      preserveFocus(renderDiscover);
      break;
    }
  }
});
document.addEventListener("change", (event) => {
  if (event.target.id === "genre") {
    genre = event.target.value;
    preserveFocus(openPage);
  }
});
$("#open-search").addEventListener("click", openSearch);
$("#tv-time-file").addEventListener("change", event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  if (currentPage() === "library") {
    revealImport = true;
    location.hash = "#stats";
  }
  importLibraryZip(file);
});
$("#query").addEventListener("input", runSearch);
details.addEventListener("close", () => {
  const rootShow = relatedHistory[0]?.id ?? currentId;
  relatedHistory.length = 0;
  relatedTaste = undefined;
  clearTimeout(relatedExpiryTimer);
  relatedObserver?.disconnect();
  const toast = details.querySelector("#toast");
  if (toast) (statsShowsDialog.open ? statsShowsDialog : document.body).append(toast);
  if (statsShowsDialog.open && !search.open) {
    const row = statsShowsDialog.querySelector(`.queue-info[data-id="${rootShow}"]`);
    (row || statsShowsDialog.querySelector(".close")).focus({ preventScroll: true });
  }
});
statsShowsDialog.addEventListener("close", () => {
  const toast = statsShowsDialog.querySelector("#toast");
  if (toast) document.body.append(toast);
  $("#show-list-results").replaceChildren();
  const name = $("#show-list-title").textContent;
  main.querySelector(`[data-action="stats-shows"][data-group="${statsShowsDialog.dataset.group}"][data-name="${CSS.escape(name)}"]`)?.focus({ preventScroll: true });
});
search.addEventListener("close", () => {
  clearTimeout(timer);
  searchController?.abort();
});
document.addEventListener("keydown", (event) => {
  if (event.repeat && (event.key === "Enter" || event.key === " ") &&
      event.target.closest("[data-action=watched]")) {
    event.preventDefault();
    return;
  }
  if (
    event.key === "/" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.target.closest("input,select,textarea")
  ) {
    event.preventDefault();
    openSearch();
  }
});
function scrollPageToTop() {
  $("#page-scroll").scrollTop = 0;
  window.scrollTo(0, 0);
}
// A browser can consume its synthetic click to stop a fling. Handle a completed
// touch on the tab bar directly, while mouse and keyboard use the native links.
const tabBar = $(".main-nav");
let tabTouch = null;
function movedOffTab(tap, touch) {
  return Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) > 10;
}
tabBar.addEventListener("touchstart", event => {
  const link = event.target.closest("a");
  tabTouch = null;
  if (!link || event.touches.length !== 1 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const touch = event.touches[0];
  tabTouch = { link, id: touch.identifier, x: touch.clientX, y: touch.clientY };
}, { passive: false });
tabBar.addEventListener("touchmove", event => {
  if (tabTouch && (event.touches.length !== 1 || movedOffTab(tabTouch, event.touches[0]))) tabTouch = null;
}, { passive: true });
tabBar.addEventListener("touchend", event => {
  const touch = event.changedTouches[0];
  const tap = tabTouch;
  tabTouch = null;
  if (!tap || event.touches.length || touch.identifier !== tap.id || movedOffTab(tap, touch) ||
      !tap.link.contains(document.elementFromPoint(touch.clientX, touch.clientY))) return;
  event.preventDefault();
  tap.link.focus({ preventScroll: true });
  tap.link.click();
}, { passive: false });
tabBar.addEventListener("touchcancel", () => { tabTouch = null; });
tabBar.addEventListener("contextmenu", () => { tabTouch = null; });
window.addEventListener("hashchange", () => {
  if (statsShowsDialog.open) {
    if (details.open) details.close();
    statsShowsDialog.close();
  }
  scrollPageToTop();
  openPage();
});
window.addEventListener("pageshow", event => {
  if (!event.persisted && performance.getEntriesByType("navigation")[0]?.type === "reload") {
    scrollPageToTop();
  }
});
window.addEventListener("storage", (event) => {
  if (event.key !== storeKey && event.key !== null) return;
  ({ entries: library, report: lastImport } = loadLibrary());
  Object.values(library).forEach(({ show }) => shows.set(show.id, show));
  updateViews();
});
Object.values(library).forEach(({ show }) => shows.set(show.id, show));
openPage();
updateAutoControls();
