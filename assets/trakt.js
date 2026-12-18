// Use a separate local ID range when Trakt has no TVDB ID. These IDs are never
// sent to TVmaze. The original Trakt IDs survive matching and backup restores.
const traktIdOffset = 2 ** 40;
const traktHistoryFile = /^watched-history(?:-\d+)?\.json$/;
function isTraktTable(name) {
  return traktHistoryFile.test(name) || name === "watched-shows.json" || name === "lists-watchlist.json";
}
function providerId(value) {
  return Number.isSafeInteger(value) && value > 0 && value < traktIdOffset ? value : null;
}

// Attach a Trakt history ID to each matched play. The same export, overlapping
// pages, and later exports with older plays can then be merged in any order.
function mergeTraktPlays(target, id, date, repeats, playIds) {
  const savedIds = (target.traktPlays ??= {})[id] ??= {};
  const dates = { 0: target.watchedAt?.[id] || 0, ...target.rewatches?.[id] };
  const slots = Object.keys(dates);
  const available = new Set(slots);
  const byEvent = new Map(Object.entries(savedIds).map(([slot, event]) => [event, slot]));
  const plays = Object.entries({ 0: date || 0, ...repeats }).map(([ordinal, stamp]) =>
    ({ ordinal, stamp, event: playIds[ordinal], slot: byEvent.get(playIds[ordinal]) }));
  for (const play of plays) if (play.slot != null) available.delete(play.slot);
  function eligible(slot, play) {
    return available.has(slot) && (!play.event || !savedIds[slot]);
  }
  // Claim exact dates before pairing the remaining plays by ordinal. Two apps
  // can record the same first watch or rewatch with different timestamps.
  for (const play of plays) {
    if (play.slot != null || !play.stamp) continue;
    play.slot = slots.find(s => eligible(s, play) && dates[s] === play.stamp);
    if (play.slot != null) available.delete(play.slot);
  }
  let last = Math.max(...slots.map(Number)), newRepeats = 0, dated = false;
  for (const play of plays) {
    let slot = play.slot;
    if (slot == null) {
      slot = eligible(play.ordinal, play) ? play.ordinal : slots.find(s => eligible(s, play));
      if (slot == null) { slot = String(++last); newRepeats++; }
      available.delete(slot);
    }
    if (play.event) savedIds[slot] = play.event;
    if (!dates[slot] && (play.stamp || dates[slot] == null)) {
      if (slot === "0") (target.watchedAt ??= {})[id] = play.stamp;
      else ((target.rewatches ??= {})[id] ??= {})[slot] = play.stamp;
      dates[slot] = play.stamp;
      dated = true;
    }
  }
  // A more complete export can supply an earlier first watch.
  if (newRepeats) {
    const order = Object.keys(dates);
    if (order.every((slot, i) => Number(slot) === i && dates[slot] && savedIds[slot])) {
      order.sort((a, b) => dates[a] - dates[b] || savedIds[a] - savedIds[b]);
      target.watchedAt[id] = dates[order[0]];
      target.rewatches[id] = Object.fromEntries(order.slice(1).map((slot, i) => [i + 1, dates[slot]]));
      target.traktPlays[id] = Object.fromEntries(order.map((slot, i) => [i, savedIds[slot]]));
    }
  }
  return { dated, newRepeats };
}
function readTraktCollection(tables, files) {
  const series = new Map(), expected = new Map(), imported = new Map(), skipped = new Map();
  const showIds = new Map();
  const events = new Set();
  let movieWatches = 0, watchlistMovies = 0;
  function rows(name) {
    if (!tables.has(name)) return [];
    const value = JSON.parse(fflate.strFromU8(files[tables.get(name)]));
    if (!Array.isArray(value)) throw Error(`Unexpected Trakt data in ${name}.`);
    return value;
  }
  function seriesFor(raw) {
    const tvdbId = providerId(raw?.ids?.tvdb), traktId = providerId(raw?.ids?.trakt);
    if (!tvdbId && !traktId) return;
    const id = tvdbId || traktIdOffset + traktId;
    let s = showIds.get(tvdbId) || showIds.get(traktId && traktIdOffset + traktId);
    if (!s) {
      s = { name: typeof raw.title === "string" ? raw.title : `Series ${id}`,
        year: Number.isInteger(raw.year) ? String(raw.year) : "", added: 0, episodes: new Map() };
      series.set(id, s);
    }
    if (tvdbId) { s.tvdbId = tvdbId; showIds.set(tvdbId, s); }
    if (traktId) { s.traktId = traktId; showIds.set(traktIdOffset + traktId, s); }
    if (/^tt\d+$/.test(raw.ids.imdb)) s.imdbId = raw.ids.imdb;
    if (isCount(raw.aired_episodes)) s.traktAired = Math.max(s.traktAired || 0, raw.aired_episodes);
    s.id = s.tvdbId || traktIdOffset + s.traktId;
    return s;
  }
  function skip(raw) {
    const name = typeof raw?.title === "string" ? raw.title : "Unknown show";
    skipped.set(name, (skipped.get(name) || 0) + 1);
  }
  for (const row of rows("watched-shows.json")) {
    const s = seriesFor(row.show);
    if (s && isCount(row.plays)) expected.set(s, row.plays);
    else if (!s) skip(row.show);
  }
  for (const row of rows("lists-watchlist.json")) {
    if (row.type === "movie") watchlistMovies++;
    if (!["show", "season", "episode"].includes(row.type)) continue;
    const s = seriesFor(row.show);
    if (s) s.added ||= exportDate(row.listed_at);
    else skip(row.show);
  }
  for (const name of tables.keys()) {
    if (!traktHistoryFile.test(name)) continue;
    for (const row of rows(name)) {
      if (events.has(row.id)) continue;
      if (row.type === "movie") { movieWatches++; events.add(row.id); }
      if (row.type !== "episode") continue;
      const s = seriesFor(row.show), raw = row.episode;
      const tvdbId = providerId(raw?.ids?.tvdb), traktId = providerId(raw?.ids?.trakt);
      const date = exportDate(row.watched_at);
      if (!s || (!tvdbId && !traktId) || !isCount(raw?.season) || !isCount(raw?.number) ||
          !Number.isSafeInteger(row.id) || row.id <= 0 || !date) {
        skip(row.show);
        continue;
      }
      events.add(row.id);
      const id = tvdbId || traktIdOffset + traktId;
      const key = traktId ? traktIdOffset + traktId : id;
      if (!s.episodes.has(key)) s.episodes.set(key, { id, traktId, season: raw.season, number: raw.number,
        title: typeof raw.title === "string" ? raw.title : "", plays: [], repeats: {}, playIds: {} });
      const ep = s.episodes.get(key);
      if (tvdbId) ep.id = tvdbId;
      ep.plays.push({ date, id: row.id });
      imported.set(s, (imported.get(s) || 0) + 1);
    }
  }
  const missingCounts = new Map(skipped);
  let missingPlays = 0;
  for (const s of series.values()) {
    const deficit = (expected.get(s) || 0) - (imported.get(s) || 0);
    if (deficit > 0) {
      missingCounts.set(s.name, Math.max(missingCounts.get(s.name) || 0, deficit));
      missingPlays += deficit;
    }
    let firstWatch = Infinity;
    for (const ep of s.episodes.values()) {
      ep.plays.sort((a, b) => a.date - b.date || a.id - b.id);
      ep.plays.forEach(({date, id}, index) => {
        ep.playIds[index] = id;
        if (index) ep.repeats[index] = date;
        else ep.date = date;
      });
      firstWatch = Math.min(firstWatch, ep.date);
    }
    if (!s.added && Number.isFinite(firstWatch)) s.added = firstWatch;
  }
  const historyError = rows("_errors.json").find(error => /\/history(?:\?|$)/.test(error?.endpoint));
  const notes = [];
  if (historyError && isCount(historyError.fetchedPages) && isCount(historyError.totalPages))
    notes.push(`Trakt exported ${historyError.fetchedPages} of ${historyError.totalPages} history pages.`);
  if (missingPlays) notes.push(`${missingPlays.toLocaleString()} episode plays have no usable history record in this ZIP.`);
  if (movieWatches || watchlistMovies) notes.push(`Skipped movie watches (${movieWatches}) and movie watchlist entries (${watchlistMovies}).`);
  return { series, missingCounts, note: notes.join(" "), source: "Trakt" };
}
