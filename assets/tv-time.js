// TV Time exports TheTVDB IDs. Negative IDs keep imported records distinct from
// TVmaze IDs until a lookup confirms which series they belong to.
const tvTimeFiles = new Map([
  ["followed_tv_show.csv", ["tv_show_id", "tv_show_name"]],
  ["user_tv_show_data.csv", ["tv_show_id", "is_followed"]],
  ["tracking-prod-records.csv", ["type", "entity_type"]],
  ["tracking-prod-records-v2.csv", ["key", "s_id"]],
]);
let importBusy = false;
let importFailure = null;
let importNotice = "";


function importInProgress() {
  return importBusy || (libraryLists?.entries === library ? libraryLists.pending.length > 0 :
    Object.values(library).some(needsImportRuntimes));
}

function importFeedback() {
  if (importBusy) return { busy: true, text: "Reading your ZIP… Keep the app open until your history is saved." };
  const message = importFailure?.message;
  const summary = !importFailure && lastImport?.summary;
  const pending = libraryLists?.entries === library ? libraryLists.pending.map(id => library[id]) :
    Object.values(library).filter(needsImportRuntimes);
  const total = Math.max(lastImport?.lookupTotal || 0, pending.length);
  if (!pending.length) {
    const complete = !importFailure && lastImport ? "Import complete." : "";
    return { text: importNotice || [message, complete, summary].filter(Boolean).join(" "), total: message || importNotice ? 0 : total, done: total };
  }
  const remaining = showCount(pending.length);
  const active = pending.filter(({show}) => refreshes.has(show.id)).map(({show}) => show.name);
  const retry = navigator.onLine && !active.length && pending.every(({show}) => fetchErrors.has(show.id) && !pendingRefresh.has(show.id));
  let text;
  if (!navigator.onLine) text = `Offline · ${remaining} left. Updates resume when the app is open and online.`;
  else if (retry) text = `Couldn’t update watch time for ${remaining}. Retry now or reopen the app later.`;
  else text = `Updating watch time · ${remaining} left. Keep the app open to finish. If you close it, updates resume when you reopen it.`;
  const nextId = pendingRefresh.values().next().value;
  const activity = !navigator.onLine || retry ? "" : active.length ? `Updating ${active.join(", ")}` :
    library[nextId] ? `Up next · ${library[nextId].show.name}` : "";
  return { text: [`Watch history saved. ${text}`, lastImport?.note].filter(Boolean).join(" "), total, done: total - pending.length, activity, retry, busy: true };
}

function showCount(n) {
  return `${n.toLocaleString()} show${n === 1 ? "" : "s"}`;
}

function importMissingList() {
  if (importBusy) return "";
  const missing = importFailure?.missing ?? lastImport?.missing ?? [];
  const unmatched = Object.values(library).filter(entry => entry.tvmazeMatchMissing)
    .map(entry => [entry.show.name, entry.watched.length]).sort(([a], [b]) => a.localeCompare(b));
  const trakt = !importFailure && lastImport?.source === "Trakt";
  return [[trakt ? "Missing Trakt history" : "Couldn’t import", missing], ["Saved without a TVmaze match", unmatched]]
    .filter(([, rows]) => rows.length)
    .map(([label, rows]) => `<div class="import-missing"><strong>${label}</strong><ul>${rows.map(([name, count]) => {
      const amount = trakt && rows === missing ? `${count.toLocaleString()} ${count === 1 ? "play" : "plays"}` : episodeCount(count);
      return `<li><span>${esc(name)}</span><span>${amount}</span></li>`;
    }).join("")}</ul></div>`).join("");
}

function readCsv(text, required, visit) {
  let header;
  let row = [], field = "", quoted = false;
  function endRow() {
    row.push(field);
    if (row.length > 1 || field) {
      if (!header) {
        header = row;
        if (!required.every(key => header.includes(key))) throw Error("Unexpected TV Time column names.");
      } else {
        if (row.length !== header.length) throw Error("A TV Time table contains an incomplete row.");
        visit(Object.fromEntries(header.map((key, i) => [key, row[i]])));
      }
    }
    row = [];
    field = "";
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && char === ",") {
      row.push(field);
      field = "";
    } else if (!quoted && (char === "\n" || char === "\r")) {
      if (char === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else field += char;
  }
  if (quoted) throw Error("A TV Time table contains an incomplete quoted field.");
  endRow();
  if (!header) throw Error("A TV Time table is empty.");
}

function exportDate(value) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) {
    const n = Number(value);
    return n >= 1e14 ? Math.floor(n / 1000) : n >= 1e11 ? n : n * 1000;
  }
  const utc = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value);
  return Date.parse(utc ? value.replace(" ", "T") + "Z" : value) || 0;
}

async function readCollectionZip(file) {
  if (file.size > 128 * 1024 * 1024) throw Error("This ZIP is too large to open on this device.");
  const tables = new Map();
  let size = 0;
  const files = fflate.unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter({ name, originalSize }) {
      const base = name.split("/").pop();
      if (name.startsWith("__MACOSX/") ||
          (name !== backupFileName && !tvTimeFiles.has(base) && !isTraktTable(base) && base !== "_errors.json")) return false;
      if (tables.has(base)) throw Error("The ZIP contains duplicate library files.");
      size += originalSize;
      if (size > 96 * 1024 * 1024) throw Error("The watch history is too large to read on this device.");
      tables.set(base, name);
      return true;
    },
  });
  if (tables.has(backupFileName)) return { backup: readBackup(files[backupFileName]) };
  if ([...tables.keys()].some(isTraktTable)) return readTraktCollection(tables, files);
  if (![...tables.keys()].some(name => tvTimeFiles.has(name))) throw Error("Choose a TV Time export, a Trakt export, or a Suggestv backup ZIP.");
  const series = new Map();
  const incomplete = new Map();
  const expected = new Map();
  function missing(name, episode) {
    const label = name || "Unknown show";
    if (!incomplete.has(label)) incomplete.set(label, new Set());
    if (episode != null) incomplete.get(label).add(episode);
  }
  const decoder = new TextDecoder();
  function table(name, visit) {
    if (tables.has(name)) readCsv(decoder.decode(files[tables.get(name)]), tvTimeFiles.get(name), visit);
  }
  function seriesFor(id, name) {
    const tvdbId = Number(id);
    if (!Number.isSafeInteger(tvdbId) || tvdbId <= 0) return;
    if (!series.has(tvdbId)) series.set(tvdbId, { tvdbId, name: "", added: 0, episodes: new Map() });
    const show = series.get(tvdbId);
    if (name) show.name = name;
    return show;
  }
  function watch(row, repeat, modern) {
    const id = Number(row.ep_id || row.episode_id);
    const show = seriesFor(row.s_id || row.series_id, row.series_name);
    const valid = Number.isSafeInteger(id) && id > 0;
    if (!show || !valid) {
      missing(row.series_name, valid ? id : `${row.season_number}/${row.episode_number}`);
      return;
    }
    const ep = show.episodes.get(id) || { id, repeats: {} };
    // Prefer the export's displayed numbering, falling back to its index fields.
    if (modern || ep.season == null) {
      const season = row.season_number || row.s_no;
      const number = row.episode_number || row.ep_no;
      if (!/^\d+$/.test(season) || !/^\d+$/.test(number) ||
          !Number.isSafeInteger(Number(season)) || !Number.isSafeInteger(Number(number))) {
        if (!show.episodes.has(id)) missing(show.name, id);
        return;
      }
      ep.season = Number(season);
      ep.number = Number(number);
    }
    if (Number(row.runtime) > 0) ep.minutes = Math.round(Number(row.runtime) / 60);
    const explicit = exportDate(row.watch_date || row.gsi?.match(/^watch-episode-(\d+)$/)?.[1]);
    const date = explicit || exportDate(row.created_at);
    if (repeat) ep.repeats[repeat] = date;
    else if (explicit || !ep.date) ep.date = date;
    show.episodes.set(id, ep);
  }
  table("user_tv_show_data.csv", r => {
    if (r.is_followed !== "1" && !(Number(r.nb_episodes_seen) > 0)) return;
    const show = seriesFor(r.tv_show_id, r.tv_show_name);
    if (show) expected.set(show.tvdbId, Number(r.nb_episodes_seen) || 0);
    else missing(r.tv_show_name);
  });
  table("followed_tv_show.csv", r => {
    if (r.active === "0") return;
    const show = seriesFor(r.tv_show_id, r.tv_show_name);
    if (show) show.added = exportDate(r.created_at);
    else missing(r.tv_show_name);
  });
  table("tracking-prod-records.csv", r => {
    if (r.type === "watch" && r.entity_type === "episode") watch(r, 0, false);
  });
  table("tracking-prod-records-v2.csv", r => {
    if (r.key.startsWith("watch-episode-")) watch(r, 0, true);
    else if (r.key.startsWith("rewatch-episode-")) {
      const repeat = Number(r.key.split("-").pop());
      if (Number.isSafeInteger(repeat) && repeat > 0) watch(r, repeat, true);
    } else if (r.key.startsWith("user-series-") && (r.is_followed === "true" || Number(r.ep_watch_count) > 0)) {
      const show = seriesFor(r.s_id, r.series_name);
      if (show) {
        show.added = exportDate(r.followed_at) || show.added || exportDate(r.created_at);
        if (r.ep_watch_count) expected.set(show.tvdbId, Number(r.ep_watch_count));
      } else missing(r.series_name);
    }
  });
  const missingCounts = new Map();
  for (const show of series.values()) {
    const invalid = incomplete.get(show.name);
    if (invalid) for (const id of show.episodes.keys()) invalid.delete(id);
    const deficit = (expected.get(show.tvdbId) || 0) - show.episodes.size;
    if (deficit > 0) missingCounts.set(show.name, (missingCounts.get(show.name) || 0) + deficit);
  }
  for (const [name, ids] of incomplete) {
    if (ids.size || ![...series.values()].some(s => s.name === name)) {
      missingCounts.set(name, Math.max(ids.size, missingCounts.get(name) || 0));
    }
  }
  return {series, missingCounts};
}

function importedEntry({id, tvdbId, traktId, traktAired, imdbId, year, name, added, episodes}) {
  const show = { id: -(id || tvdbId), tvdbId, name: name || `Series ${tvdbId}`, genres: [],
    url: tvdbId ? `https://thetvdb.com/dereferrer/series/${tvdbId}` : `https://trakt.tv/shows/${traktId}`, episodes: [] };
  if (traktId) show.traktId = traktId;
  if (traktAired) show.traktAired = traktAired;
  if (imdbId) show.imdbId = imdbId;
  if (year) show.year = year;
  const entry = { show, added, watched: [], watchedAt: {}, rewatches: {} };
  for (const ep of episodes.values()) {
    const id = -ep.id;
    const row = [id, ep.season, ep.number, ep.title || "", "", ep.minutes || null];
    if (ep.traktId) row[8] = ep.traktId;
    show.episodes.push(row);
    entry.watched.push(id);
    if (ep.date) entry.watchedAt[id] = ep.date;
    if (Object.keys(ep.repeats).length) entry.rewatches[id] = ep.repeats;
    if (ep.playIds) (entry.traktPlays ??= {})[id] = ep.playIds;
  }
  show.episodes.sort((a, b) => a[1] - b[1] || a[2] - b[2]);
  sortWatchHistory(entry);
  return entry;
}

function sortWatchHistory(entry) {
  const dates = new Map(entry.watched.map(id => [id, episodeWatchDate(entry, id)]));
  entry.watched.sort((a, b) => dates.get(a) - dates.get(b));
}
function tvdbEpisode(ep) {
  return ep[7] || (ep[0] < 0 && -ep[0] < traktIdOffset ? -ep[0] : null);
}
function mergeWatchDates(target, id, date, repeats, playIds) {
  if (playIds) return mergeTraktPlays(target, id, date, repeats, playIds);
  const dated = !!date && !target.watchedAt?.[id];
  if (dated) (target.watchedAt ??= {})[id] = date;
  let newRepeats = 0;
  if (repeats) {
    const saved = (target.rewatches ??= {})[id] ??= {};
    for (const [ordinal, stamp] of Object.entries(repeats)) {
      if (Object.hasOwn(saved, ordinal)) continue;
      saved[ordinal] = stamp;
      newRepeats++;
    }
  }
  return { dated, newRepeats };
}
function uniqueEpisodeNumbers(episodes) {
  const numbered = new Map();
  for (const ep of episodes) {
    const key = episodeNumberKey(ep);
    numbered.set(key, numbered.has(key) ? null : ep);
  }
  return numbered;
}
function matchImportedEpisodes(local, incoming) {
  const byId = new Map(local.map(ep => [ep[0], ep]));
  const byTvdb = new Map(local.filter(tvdbEpisode).map(ep => [tvdbEpisode(ep), ep]));
  const byTrakt = new Map(local.filter(ep => ep[8]).map(ep => [ep[8], ep]));
  const localNumbers = uniqueEpisodeNumbers(local), importNumbers = uniqueEpisodeNumbers(incoming);
  return ep => {
    const exact = byId.get(ep[0]) || byTvdb.get(tvdbEpisode(ep)) || byTrakt.get(ep[8]);
    if (exact) return exact;
    const key = episodeNumberKey(ep);
    const numbered = importNumbers.get(key) && localNumbers.get(key);
    if (numbered && !(tvdbEpisode(ep) && tvdbEpisode(numbered) && tvdbEpisode(ep) !== tvdbEpisode(numbered)) &&
        !(ep[8] && numbered[8] && ep[8] !== numbered[8])) return numbered;
  };
}
function fillEpisodeDetails(target, source) {
  let changed = false;
  for (const [index, value] of [[3, source[3]], [5, source[5]], [7, tvdbEpisode(source)], [8, source[8]]]) {
    if (index === 7 && tvdbEpisode(target)) continue;
    if (!target[index] && value) { target[index] = value; changed = true; }
  }
  return changed;
}
function importedShowMatch(entries, show) {
  if (entries[show.id]) return entries[show.id];
  const candidates = Object.values(entries);
  const exact = candidates.find(({show: other}) =>
    (show.tvdbId && other.tvdbId === show.tvdbId) || (show.traktId && other.traktId === show.traktId) ||
    (show.imdbId && other.imdbId === show.imdbId));
  if (exact || !show.episodes?.length) return exact;
  // Some Trakt shows omit the TVDB series ID but carry TVDB episode IDs.
  const ids = new Set(show.episodes.map(tvdbEpisode).filter(Boolean));
  if (!ids.size) return;
  const matches = candidates.filter(({show: other}) =>
    !(show.tvdbId && other.tvdbId) && !(show.imdbId && other.imdbId) && !(show.traktId && other.traktId) &&
    other.episodes?.some(ep => ids.has(tvdbEpisode(ep))));
  if (matches.length === 1) return matches[0];
}
async function lookupImportedShow(show, options) {
  const tvdb = show.tvdbId || (show.id > -traktIdOffset ? -show.id : null);
  if (tvdb) {
    try { return fromTvmaze(await requestJson(`/lookup/shows?thetvdb=${tvdb}`, options)); }
    catch (error) { if (error.status !== 404 || !show.imdbId) throw error; }
  }
  if (show.imdbId) return fromTvmaze(await requestJson(`/lookup/shows?imdb=${encodeURIComponent(show.imdbId)}`, options));
  throw Object.assign(Error("No external ID for TVmaze lookup."), {status: 404});
}
function mergeImport(target, source) {
  const episodes = target.show.episodes ??= [];
  const incoming = source.show.episodes || [];
  const match = matchImportedEpisodes(episodes, incoming);
  const watched = new Set(target.watched);
  const seen = new Set(source.watched);
  let newEpisodes = 0, newRewatches = 0, historyChanged = false, detailsChanged = false, needsLookup = false;
  if (source.show.traktAired > (target.show.traktAired || 0)) {
    target.show.traktAired = source.show.traktAired;
    detailsChanged = true;
  }
  if (source.completion?.at > (target.completion?.at || 0)) target.completion = source.completion;
  function mergeWatch(id, sourceId, runtime) {
    if (!watched.has(id)) {
      watched.add(id);
      target.watched.push(id);
      newEpisodes++;
      if (!runtime) needsLookup = true;
    }
    const {dated, newRepeats} = mergeWatchDates(target, id, source.watchedAt?.[sourceId], source.rewatches?.[sourceId], source.traktPlays?.[sourceId]);
    newRewatches += newRepeats;
    if (dated) historyChanged = true;
  }
  for (const field of ["traktId", "tvdbId", "imdbId"]) {
    if (!target.show[field] && source.show[field]) {
      target.show[field] = source.show[field];
      if (field === "tvdbId" && target.show.id < 0) target.show.url = `https://thetvdb.com/dereferrer/series/${source.show.tvdbId}`;
      if (field !== "traktId") delete target.tvmazeMatchMissing;
      detailsChanged = true;
    }
  }
  for (const ep of incoming) {
    const existing = match(ep);
    const id = existing?.[0] ?? ep[0];
    if (!existing) {
      episodes.push(ep);
      needsLookup = true;
    } else if (fillEpisodeDetails(existing, ep)) {
      detailsChanged = true;
    }
    if (seen.delete(ep[0])) mergeWatch(id, ep[0], existing?.[5]);
  }
  for (const id of seen) mergeWatch(id, id);
  if (newEpisodes || newRewatches || historyChanged) sortWatchHistory(target);
  return { newEpisodes, newRewatches, needsLookup, detailsChanged: detailsChanged || historyChanged };
}

// Keep ambiguous numbering and specials as separate imported episodes. Once a
// match is known, retain the TVDB episode ID across live refreshes and imports.
function reconcileEpisodes(entry, live) {
  const imported = (entry.show.episodes || []).filter(ep => tvdbEpisode(ep) || ep[8]);
  const match = matchImportedEpisodes(live, imported);
  const watched = new Set(entry.watched);
  const unmatched = [];
  for (const old of imported) {
    const candidate = match(old);
    if (!candidate) {
      unmatched.push(old);
      continue;
    }
    fillEpisodeDetails(candidate, old);
    if (candidate[0] !== old[0] && watched.delete(old[0])) {
      watched.add(candidate[0]);
      mergeWatchDates(entry, candidate[0], entry.watchedAt?.[old[0]], entry.rewatches?.[old[0]], entry.traktPlays?.[old[0]]);
      delete entry.watchedAt?.[old[0]];
      delete entry.rewatches?.[old[0]];
      delete entry.traktPlays?.[old[0]];
    }
  }
  entry.watched = [...watched];
  sortWatchHistory(entry);
  entry.show.episodes = live.concat(unmatched);
}

async function importLibraryZip(file) {
  if (!file || importInProgress()) return;
  importBusy = true;
  importFailure = null;
  importNotice = "";
  backupStatus = "";
  let missingCounts = new Map();
  if (currentPage() === "stats") renderStats();
  try {
    const result = await readCollectionZip(file);
    if (result.backup) {
      importBackup(result.backup);
      importNotice = `Imported Suggestv backup · ${showCount(Object.keys(result.backup.entries).length)}.`;
      return;
    }
    const series = result.series;
    missingCounts = result.missingCounts;
    if (!series.size) throw Error("No TV shows or watched episodes were found in this export.");
    const report = {
      missing: [...missingCounts].sort(([a], [b]) => a.localeCompare(b)),
      lookupTotal: 0,
    };
    const saved = updateLibrary(next => {
      // Another tab can save an import while the file picker or ZIP is open.
      if (Object.values(next).some(needsImportRuntimes)) return false;
      let addedShows = 0, episodes = 0, rewatches = 0, detailsChanged = false;
      for (const show of series.values()) {
        const entry = importedEntry(show);
        const target = importedShowMatch(next, entry.show);
        if (!target) {
          next[entry.show.id] = entry;
          addedShows++;
          episodes += entry.watched.length;
          for (const repeats of Object.values(entry.rewatches)) rewatches += Object.keys(repeats).length;
        } else {
          const delta = mergeImport(target, entry);
          episodes += delta.newEpisodes;
          rewatches += delta.newRewatches;
          if (delta.detailsChanged) detailsChanged = true;
          if (delta.needsLookup && target.show.id > 0) target.needsRuntimeUpdate = true;
        }
      }
      const added = [];
      if (addedShows) added.push(showCount(addedShows));
      if (episodes) added.push(episodeCount(episodes));
      if (rewatches) added.push(`${rewatches.toLocaleString()} ${rewatches === 1 ? "rewatch" : "rewatches"}`);
      report.summary = added.length ? `Added ${added.join(" · ")}.` : detailsChanged ? "Filled in missing watch details." : "Already up to date.";
      if (result.note) {
        report.note = result.note;
        report.summary += " " + result.note;
      }
      if (result.source) report.source = result.source;
      report.lookupTotal = Object.values(next).filter(needsImportRuntimes).length;
    }, report);
    if (!saved) {
      for (const s of series.values()) missingCounts.set(s.name, (missingCounts.get(s.name) || 0) + s.episodes.size);
      throw Error("The collection could not be saved. Check available browser storage and try again.");
    }
    for (const {show} of Object.values(library)) shows.set(show.id, show);
    if (report.lookupTotal) queueLibraryRefresh(true);
  } catch (error) {
    importFailure = {
      message: error.code != null || error instanceof SyntaxError ? "Couldn’t read this ZIP. Choose a TV Time export, a Trakt export, or a Suggestv backup." : error.message,
      missing: [...missingCounts].sort(([a], [b]) => a.localeCompare(b)),
    };
  } finally {
    importBusy = false;
    updateViews();
  }
}
