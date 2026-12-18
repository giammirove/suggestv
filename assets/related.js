const relatedFeeds = new Map();
const relatedItems = new Map();
const relatedHistory = [];
const lastRelatedPicks = new Map();
const relatedPickLimit = 20;
const relatedSkeleton = '<div class="related-skeleton" aria-hidden="true"><span class="poster"></span><span class="skeleton-line"></span><span class="skeleton-line"></span></div>';
const relatedPageLimit = 10;
const relatedCacheLifetime = 24 * 60 * 60 * 1000;
const genreIndexKey = "suggestv.cinemeta.seriesGenres";
let relatedGenreIndex;
let genreIndexRequest;
let relatedDatabase;
let relatedObserver;
let relatedExpiryTimer;
let relatedMarkup;
let relatedTaste;
let relatedVisit;

const plotStopWords = new Set(`about after again against along already also another around back because become becomes
  been before begins being between both called come comes could days does during each even events every everyone
  everything face faces follows following finds first forced former from gets goes have having help herself himself
  into just journey know last leads learn life lives living made make many more most much must named never only other
  others over past people place real returns sees series sets show since some something soon starts story take takes
  than that their them themselves then there these they things this those through time together tries trying turns under
  unexpected upon very wants ways well were what when where which while whose will with within without world would
  years young group different local woman women stories comedy drama characters season
  return working works find struggle struggles center centers family best`.split(/\s+/));

// Infer tone from cues in English synopses and genre labels.
const toneCues = [
  /\b(tense|tension|suspense\w*|thriller|mystery|paranoi\w*|conspirac\w*|high[- ]stakes|race against time)\b/i,
  /\b(eerie|unsettling|sinister|creepy|chilling|haunt\w*|nightmar\w*|horror)\b/i,
  /\b(bleak|grim|gritty|brutal|dystopi\w*|desolate|ruthless|harrowing)\b/i,
  /\b(playful|witty|offbeat|quirky|absurd\w*|satir\w*|irreverent|comedy|comedic|hilarious)\b/i,
  /\b(warm|heartwarm\w*|heartfelt|uplifting|hopeful|feel[- ]good|light[- ]hearted|whimsical)\b/i,
  /\b(poignant|melanchol\w*|bittersweet|tender|grie[fv]\w*|moving portrait)\b/i,
];

// TVmaze often labels a subject that Cinemeta mentions only in the synopsis.
const subjectCues = [
  /\b(food|chefs?|culinary|kitchens?|restaurants?|cooking)\b/i,
  /\b(medical|medicine|hospitals?|nurses?|surgeons?|paramedics?|emergency room)\b/i,
  /\b(legal|lawyers?|attorneys?|courtrooms?|law firms?|lawsuits?)\b/i,
  /\b(schools?|teachers?|classrooms?|principals?|educators?)\b/i,
  /\b(espionage|spies|spy|intelligence agenc\w*|counterintelligence)\b/i,
  /\b(spacecraft|spaceships?|starships?|astronauts?|interstellar|space station)\b/i,
  /\b(politics|political|election campaigns?|politicians?|parliament|senators?)\b/i,
  /\b(athletes?|sports?|championships?|football|basketball|hockey|baseball)\b/i,
  /\b(pirates?|piracy|buccaneers?|privateers?|seafaring|treasure hunters?)\b/i,
  /\b((quest|journey) to become|(dreams?|dreaming) of becoming|(aspires?|vows?) to become)\b/i,
  /\b(supernatural|ghostly|ghosts|ghost hunters?|haunting of|hauntings|haunted (?:house|home|mansion)|witchcraft|witches|paranormal|poltergeists?|demonic possessions?|unexplained (?:phenomena|disturbances))\b/i,
];

function plotTerms(summary) {
  const words = (summary || "").toLowerCase().match(/\p{L}{4,}/gu) || [];
  const terms = new Set();
  for (let word of words) {
    if (plotStopWords.has(word)) continue;
    // Match common plurals, e.g. memories/memory and detectives/detective.
    if (word.endsWith("ies") && word.length > 4) word = word.slice(0, -3) + "y";
    else if (word.endsWith("s") && !/(ss|us|is)$/.test(word)) word = word.slice(0, -1);
    terms.add(word);
  }
  return terms;
}

function relatedGenreTaste(entries, now) {
  const weights = new Map();
  let total = 0;
  for (const { genres, latest, views } of recentWatchInterests(entries, now)) {
    const daysAgo = (now.getTime() - latest) / 86400000;
    const weight = Math.pow(0.5, daysAgo / 45) * (1 + Math.min(views - 1, 4) / 4);
    total += weight;
    for (const genre of genres) weights.set(genre, (weights.get(genre) || 0) + weight);
  }
  for (const [genre, weight] of weights) weights.set(genre, weight / total);
  return weights;
}

function relatedGenres(show) {
  const genres = recommendationGenres(show);
  if (show.showType === "Animation" || genres.has("anime")) genres.add("animation");
  if (genres.has("animation") && typeof show.country === "string" && /(?:^|,)\s*Japan\s*(?:,|$)/i.test(show.country)) genres.add("anime");
  return genres;
}

function relatedFeatures(show) {
  const genres = relatedGenres(show);
  const text = [show.summary || "", ...genres].join(" ");
  return { genres, terms: plotTerms(show.summary), tones: toneCues.filter(pattern => pattern.test(text)),
    subjects: subjectCues.filter(pattern => pattern.test(`${show.name || ""} ${text}`)) };
}

function rankRelatedShows(source, candidates, taste, chartSummary = "", chartGenres = new Set()) {
  const anime = relatedGenres(source).has("anime");
  // Some anime guides describe the broadcast history. The chart synopsis supplies the premise.
  const summary = anime && chartSummary ? chartSummary : [source.summary, chartSummary].filter(Boolean).join(" ");
  const origin = relatedFeatures({ ...source, summary });
  const mazeTerms = plotTerms(source.summary);
  const corroborated = new Set([...plotTerms(chartSummary)].filter(term => mazeTerms.has(term)));
  const rows = candidates.map(show => ({ show, ...relatedFeatures(show) })).filter(row => !anime || row.genres.has("animation"));
  // Give distinctive premise words more weight than words common across this chart.
  const frequencies = new Map();
  const genreCounts = new Map();
  for (const { terms, genres } of rows) {
    for (const term of terms) frequencies.set(term, (frequencies.get(term) || 0) + 1);
    for (const genre of genres) genreCounts.set(genre, (genreCounts.get(genre) || 0) + 1);
  }
  const termWeight = term => 1 + Math.log((rows.length + 1) / ((frequencies.get(term) || 0) + 1));
  let sourceWeight = 0;
  for (const term of origin.terms) sourceWeight += termWeight(term);

  const ranked = [];
  for (const { show, genres, terms, tones, subjects } of rows) {
    const shared = [...genres].filter(genre => origin.genres.has(genre));
    let distinctiveTerms = 0, coreMatch = false, sharedWeight = 0, candidateWeight = 0;
    for (const term of terms) {
      const weight = termWeight(term);
      candidateWeight += weight;
      if (origin.terms.has(term)) {
        sharedWeight += weight;
        if (frequencies.get(term) <= Math.max(2, rows.length * 0.15)) {
          distinctiveTerms++;
          if (corroborated.has(term)) coreMatch = true;
        }
      }
    }
    const plotMatch = Math.min(1, 3 * sharedWeight / (Math.sqrt(sourceWeight * candidateWeight) || 1));
    // Membership in a Comedy or Drama chart says little about the individual show.
    const storyGenres = anime ? shared.filter(g => g !== "anime" && g !== "animation") : shared;
    const specificGenre = storyGenres.some(g => (!chartGenres.has(g) || shared.length > 1) && g !== "comedy" && g !== "drama" &&
      genreCounts.get(g) <= Math.max(2, rows.length * 0.45));
    const premiseMatch = distinctiveTerms >= 2 || (coreMatch && plotMatch >= 0.12);
    const subjectMatch = subjects.some(subject => origin.subjects.includes(subject));
    const sameAnime = anime && genres.has("anime");
    if (!specificGenre && !premiseMatch && !subjectMatch && !(sameAnime && storyGenres.length)) continue;
    const genreMatch = shared.length / (genres.size + origin.genres.size - shared.length || 1);
    const sharedTones = tones.filter(tone => origin.tones.includes(tone)).length;
    const toneMatch = sharedTones / (tones.length + origin.tones.length - sharedTones || 1);
    let personal = 0;
    for (const genre of genres) personal += taste.get(genre) || 0;
    personal /= genres.size || 1;
    const rating = imdbScore(show.imdbRating);
    const quality = rating ? (rating - 6.5) / 3.5 : 0;
    const storyMatch = Math.min(1, plotMatch + (subjectMatch ? 0.5 : 0));
    const score = 0.22 * genreMatch + 0.49 * storyMatch + 0.12 * toneMatch + 0.11 * personal + 0.06 * quality;
    // Shared anime origin weighs more than genre overlap (0.22) and less than plot (0.49).
    ranked.push({ show, score: score + (sameAnime ? 0.30 : 0) });
  }
  const byTitle = new Map();
  for (const pick of ranked.sort((a, b) => b.score - a.score)) {
    const title = pick.show.name.trim().toLowerCase();
    if (!byTitle.has(title)) byTitle.set(title, pick);
    if (byTitle.size === relatedPickLimit * 2) break;
  }
  return [...byTitle.values()];
}

function newRelatedVisit(id) {
  return { previous: lastRelatedPicks.get(id) || new Set(), priorities: new Map() };
}

function selectRelatedPicks(ranked, visit) {
  if (ranked.length <= relatedPickLimit) return ranked;
  const pool = ranked.slice();
  for (const { show } of pool) {
    if (!visit.priorities.has(show.id)) {
      const fresh = visit.previous.has(show.id) ? 0 : 1;
      visit.priorities.set(show.id, fresh + Math.random());
    }
  }

  const picks = [];
  for (let slot = 1; slot <= relatedPickLimit; slot++) {
    let pick = pool[0];
    // Three slots can rotate among close matches. Keep the same draw through redraws and Back.
    if (slot === 3 || slot === 6 || slot === relatedPickLimit) {
      const close = pool.filter(candidate => candidate.score >= pool[0].score - 0.06);
      pick = close.reduce((best, candidate) =>
        visit.priorities.get(candidate.show.id) > visit.priorities.get(best.show.id) ? candidate : best);
    }
    picks.push(pick);
    pool.splice(pool.indexOf(pick), 1);
  }
  return picks;
}

function currentGenreIndex() {
  if (relatedGenreIndex === undefined) {
    try { relatedGenreIndex = JSON.parse(localStorage.getItem(genreIndexKey)); } catch { relatedGenreIndex = null; }
  }
  if (relatedGenreIndex?.expires > Date.now() && Array.isArray(relatedGenreIndex.names) && relatedGenreIndex.names.every(name => typeof name === "string")) return relatedGenreIndex;
}

function loadGenreIndex() {
  if (genreIndexRequest) return genreIndexRequest;
  genreIndexRequest = (async () => {
    const response = await fetch("https://v3-cinemeta.strem.io/manifest.json", { signal: AbortSignal.timeout(10000), cache: "no-cache" });
    if (!response.ok) throw Error("Genre list unavailable");
    const { catalogs } = await response.json();
    const catalog = catalogs.find(item => item.type === "series" && item.id === "top");
    const names = catalog?.extra?.find(filter => filter.name === "genre")?.options || catalog?.genres;
    if (!Array.isArray(names) || !names.length || !names.every(name => typeof name === "string")) throw Error("Invalid genre list");
    relatedGenreIndex = { names, expires: Date.now() + relatedCacheLifetime };
    try { localStorage.setItem(genreIndexKey, JSON.stringify(relatedGenreIndex)); } catch { /* Available for this session. */ }
  })().catch(async () => {
    // A temporary outage should still allow already-downloaded genre charts to open.
    const names = new Set(relatedFeeds.keys());
    if (Array.isArray(relatedGenreIndex?.names)) for (const name of relatedGenreIndex.names) if (typeof name === "string") names.add(name);
    try {
      const db = await openRelatedDatabase();
      if (db) {
        const keys = await new Promise((resolve, reject) => {
          const request = db.transaction("charts").objectStore("charts").getAllKeys();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        for (const key of keys) names.add(key);
      }
    } catch { /* Use the charts already available in memory. */ }
    relatedGenreIndex = { names: [...names], expires: Date.now() + 60000, unavailable: true };
  }).finally(() => { genreIndexRequest = undefined; });
  return genreIndexRequest;
}

function picksFromGenreCharts(show, feeds, genres) {
  const entries = Object.values(library);
  const tracked = entries.map(entry => entry.show);
  const now = new Date();
  const day = statsDateKey(now);
  if (relatedTaste?.library !== library || relatedTaste.day !== day) {
    relatedTaste = { library, day, genres: relatedGenreTaste(entries, now) };
  }
  let chartSummary = "";
  const combined = new Map();
  for (const feed of feeds) {
    for (const item of feed.shows) {
      const known = combined.get(item.id);
      if (!known || (!known.country && item.country)) combined.set(item.id, item);
    }
  }
  const candidates = [];
  for (const item of combined.values()) {
    if (sameDiscoverShow(item, show)) {
      if (item.summary && item.summary !== show.summary) chartSummary = item.summary;
    } else if (!tracked.some(other => sameDiscoverShow(item, other))) candidates.push(item);
  }
  return selectRelatedPicks(rankRelatedShows(show, candidates, relatedTaste.genres, chartSummary, genres), relatedVisit);
}

function renderRelatedShows(show) {
  relatedObserver?.disconnect();
  clearTimeout(relatedExpiryTimer);
  relatedItems.clear();
  const section = document.getElementById("similar-shows");
  const now = Date.now();
  const tags = relatedGenres(show);
  const index = currentGenreIndex();
  const genres = (index?.names || []).filter(name => tags.has(name.toLowerCase()));
  const needsIndex = tags.size > 0 && !index;
  const ready = [], queued = [];
  let pending = 0, failed = false;
  let nextChange = tags.size && index ? index.expires : Infinity;
  for (const genre of genres) {
    const feed = relatedFeeds.get(genre);
    if (feed?.expires > now && feed.nextPage === null) {
      ready.push(feed);
      nextChange = Math.min(nextChange, feed.expires);
    } else if (feed?.retryAt > now) {
      failed = true;
      nextChange = Math.min(nextChange, feed.retryAt);
    } else if (feed?.pending) pending++;
    else queued.push(genre);
  }
  if (Number.isFinite(nextChange)) relatedExpiryTimer = setTimeout(() => {
    const active = shows.get(currentId);
    if (details.open && active) preserveFocus(() => renderRelatedShows(active));
  }, Math.max(1, nextChange - Date.now()));
  const loading = Boolean(needsIndex || pending || queued.length);
  const picks = !loading && ready.length ? picksFromGenreCharts(show, ready, new Set(genres.map(g => g.toLowerCase()))) : [];
  for (const { show: item } of picks) relatedItems.set(item.id, item);
  if (picks.length) lastRelatedPicks.set(show.id, new Set(relatedItems.keys()));
  const results = document.getElementById("similar-results");
  let content;
  if (loading || picks.length) {
    const cards = loading ? relatedSkeleton.repeat(relatedPickLimit) : picks.map(({ show }) => card(show, "", "similar")).join("");
    content = `<div id="similar-list" class="recommendation-list" ${loading ? "" : 'tabindex="0"'} role="region" aria-labelledby="similar-title">${cards}</div>`;
  } else {
    let message = "No close matches right now.";
    if (failed || (tags.size && index?.unavailable && !genres.length)) message = "Couldn’t load recommendations. We’ll retry shortly.";
    else if (!genres.length) message = "No genre chart is available for this show.";
    content = `<p class="load-msg" role="status">${message}</p>`;
  }
  const sameShow = section.dataset.id === String(show.id);
  if (!sameShow || content !== relatedMarkup) {
    const left = sameShow && document.getElementById("similar-list")?.scrollLeft;
    results.innerHTML = content;
    section.dataset.id = String(show.id);
    relatedMarkup = content;
    if (left && picks.length) document.getElementById("similar-list").scrollLeft = left;
  }
  results.setAttribute("aria-busy", String(loading));
  if (!needsIndex && (!queued.length || pending >= 2)) return;

  // A long episode guide can be used without ever requesting the recommendations below it.
  relatedObserver = new IntersectionObserver(async entries => {
    if (!entries.some(entry => entry.isIntersecting) || !section.isConnected || currentId !== show.id || !details.open) return;
    relatedObserver.disconnect();
    if (needsIndex) {
      await loadGenreIndex();
      const active = shows.get(currentId);
      if (details.open && active?.id === show.id) preserveFocus(() => renderRelatedShows(active));
    } else {
      for (const genre of queued.slice(0, 2 - pending)) loadRelatedFeed(genre);
    }
  }, { root: details, rootMargin: "200px 0px" });
  relatedObserver.observe(section);
}

function openRelatedDatabase() {
  if (!relatedDatabase) relatedDatabase = new Promise((resolve, reject) => {
    const request = indexedDB.open("suggestv.genreCharts", 2);
    request.onupgradeneeded = () => {
      for (const name of ["charts", "discover"]) {
        if (!request.result.objectStoreNames.contains(name)) {
          request.result.createObjectStore(name, { keyPath: "genre" }).createIndex("expires", "expires");
        }
      }
    };
    request.onerror = request.onblocked = () => reject(Error("Chart cache unavailable"));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); relatedDatabase = undefined; };
      const cleanup = db.transaction(["charts", "discover"], "readwrite");
      for (const name of cleanup.objectStoreNames) {
        const expired = cleanup.objectStore(name).index("expires").openCursor(IDBKeyRange.upperBound(Date.now()));
        expired.onsuccess = () => {
          const cursor = expired.result;
          if (cursor) { cursor.delete(); cursor.continue(); }
        };
      }
      resolve(db);
    };
  }).catch(() => null);
  return relatedDatabase;
}

async function readGenreChart(genre, storeName = "charts") {
  try {
    const db = await openRelatedDatabase();
    if (!db) return;
    const chart = await new Promise((resolve, reject) => {
      const request = db.transaction(storeName).objectStore(storeName).get(genre);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (chart?.expires > Date.now() && Array.isArray(chart.shows) &&
        (chart.nextPage === null || (Number.isInteger(chart.nextPage) && chart.nextPage > 0 &&
          (storeName === "discover" || chart.nextPage < relatedPageLimit)))) return chart;
  } catch { /* Continue with the network if browser storage is unavailable. */ }
}

async function saveGenreChart(genre, feed, storeName = "charts") {
  try {
    const db = await openRelatedDatabase();
    if (!db) return;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore(storeName);
      const request = store.get(genre);
      request.onsuccess = () => {
        const previous = request.result;
        // A slower tab must not replace a newer chart or roll back its page cursor.
        if (previous?.expires > feed.expires || (previous?.expires === feed.expires &&
            (previous.nextPage === null || (feed.nextPage !== null && previous.nextPage >= feed.nextPage)))) return;
        store.put({ genre, day: feed.day, expires: feed.expires, shows: feed.shows, nextPage: feed.nextPage });
      };
    });
  } catch { /* The current session can still use all the pages it fetched. */ }
}

function activeRelatedShow(genre) {
  const show = shows.get(currentId);
  if (details.open && show && relatedGenres(show).has(genre.toLowerCase())) return show;
}

function cinemetaChartUrl(genre, page) {
  const filters = [];
  if (genre) filters.push("genre=" + encodeURIComponent(genre));
  if (page) filters.push("skip=" + page * discoverPageSize);
  return "https://v3-cinemeta.strem.io/catalog/series/top" + (filters.length ? "/" + filters.join("&") : "") + ".json";
}

async function loadRelatedFeed(genre) {
  const feed = relatedFeeds.get(genre) || {};
  if (feed.pending || feed.retryAt > Date.now() || (feed.expires > Date.now() && feed.nextPage === null)) return;
  feed.pending = true;
  relatedFeeds.set(genre, feed);
  try {
    if (!(feed.expires > Date.now())) {
      const cached = await readGenreChart(genre);
      Object.assign(feed, cached || { shows: [], expires: 0, nextPage: 0 });
    }
    const seen = new Set(feed.shows.map(item => item.id));
    while (feed.nextPage !== null && activeRelatedShow(genre)) {
      const page = feed.nextPage;
      const response = await fetch(cinemetaChartUrl(genre, page), {
        cache: "no-cache", signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw Error("Genre chart unavailable");
      const { metas } = await response.json();
      if (!Array.isArray(metas)) throw Error("Invalid genre chart");
      if (page === 0) feed.expires = Date.now() + relatedCacheLifetime;
      if (feed.expires <= Date.now()) break;
      for (const raw of metas) {
        if (!/^tt\d+$/.test(raw?.id) || typeof raw.name !== "string" || seen.has(raw.id)) continue;
        seen.add(raw.id);
        feed.shows.push(cinemetaSeries(raw, imdbScore(raw.imdbRating)));
      }
      // Some chart windows are short even when more titles exist at the next offset.
      feed.nextPage = metas.length && page + 1 < relatedPageLimit ? page + 1 : null;
      await saveGenreChart(genre, feed);
    }
  } catch {
    feed.retryAt = Date.now() + 60000;
  } finally {
    feed.pending = false;
    const active = activeRelatedShow(genre);
    if (active) preserveFocus(() => renderRelatedShows(active));
  }
}

function openRelatedDetail(id) {
  if (!shows.has(id) || id === currentId) return;
  relatedHistory.push({ id: currentId, top: details.scrollTop, left: document.getElementById("similar-list")?.scrollLeft,
    focused: document.activeElement?.id, seasons: [...expandedSeasons], visit: relatedVisit });
  openDetail(id);
}

function returnToRelatedParent() {
  const parent = relatedHistory.pop();
  if (!parent || !shows.has(parent.id)) return;
  openDetail(parent.id, undefined, parent.seasons, parent.visit);
  const rail = document.getElementById("similar-list");
  if (rail && parent.left) rail.scrollLeft = parent.left;
  details.scrollTop = parent.top;
  document.getElementById(parent.focused)?.focus({ preventScroll: true });
}
