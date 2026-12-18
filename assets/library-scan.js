// These functions also run in the offline worker, without DOM or storage access.
function libraryScanFunctions() {
  function needsImportRuntimes(entry) {
    // Older imports also have a negative show ID until TVmaze supplies the episodes.
    return entry && !entry.tvmazeMatchMissing && (entry.show.id < 0 || entry.needsRuntimeUpdate === true);
  }

  function episodeWatchDate(entry, id) {
    return Math.max(entry.watchedAt?.[id] || 0, ...Object.values(entry.rewatches?.[id] || {}));
  }

  function episodeNumberKey(ep) {
    return `${ep[1]}/${ep[2]}`;
  }

  function statsDateKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  function airTime(ep) {
    const timestamp = Date.parse(ep[6]);
    if (Number.isFinite(timestamp)) return timestamp;
    const localMidnight = Date.parse(`${ep[4]}T00:00:00`);
    return Number.isFinite(localMidnight) ? localMidnight : Infinity;
  }

  function hasPlannedSeason(show, now = Date.now()) {
    let lastAiredSeason = 0, lastUndatedSeason = 0;
    for (const ep of show.episodes || []) {
      if (ep[0] < 0) continue;
      const time = airTime(ep);
      if (!Number.isFinite(time)) lastUndatedSeason = Math.max(lastUndatedSeason, ep[1]);
      else if (time > now) return true;
      else lastAiredSeason = Math.max(lastAiredSeason, ep[1]);
    }
    const season = show.latestSeason;
    if (Date.parse(`${season?.premiereDate}T00:00:00`) > now ||
        Date.parse(`${season?.endDate}T23:59:59.999`) >= now) return true;
    if (show.status === "Ended" || season?.endDate) return false;
    // TVmaze can announce a season before it has either a premiere date or episodes.
    return lastUndatedSeason > lastAiredSeason || (!!season && !season.premiereDate && season.number > lastAiredSeason);
  }

  function latestWatch(entry) {
    let latest = { id: null, time: 0 };
    for (const id of entry.watched) {
      const time = episodeWatchDate(entry, id);
      if (time >= latest.time) latest = { id, time };
    }
    return latest;
  }

  function progressAt(show, watchedIds, entry, missing, now, latest) {
    let total = 0, watched = 0, nextEpisode, hasGuide = false, newestUnwatched = 0;
    const confirmation = entry?.completion;
    const through = confirmation?.finished ? confirmation.at : 0;
    const regular = new Set();
    for (const ep of show.episodes || []) {
      if (ep[0] >= 0 && airTime(ep) > now) continue;
      total++;
      if (ep[0] > 0) hasGuide = true;
      if (watchedIds.has(ep[0])) {
        watched++;
        if (show.traktAired && ep[1] > 0 && ep[2] > 0) regular.add(episodeNumberKey(ep));
      } else {
        const aired = ep[0] < 0 ? 0 : airTime(ep);
        if (!through || aired > through) nextEpisode ??= ep;
        newestUnwatched = Math.max(newestUnwatched, aired);
      }
    }
    const started = watchedIds.size > 0 || missing > 0 || !!through;
    // A watch export lists what was watched. It only proves completion if it
    // also gives us the aired total, or the user has confirmed the show.
    let status;
    if (through) status = nextEpisode ? "In progress" : "Finished";
    else if (hasGuide && total === watched) status = "Finished";
    else if (!nextEpisode && show.traktAired > 0 && regular.size === show.traktAired) status = "Finished";
    else if (!hasGuide && !nextEpisode && (!show.traktAired || missing)) status = "Unconfirmed";
    else if (missing && total - watched <= missing && (!entry?.watched.length || newestUnwatched <= latest.time)) status = "Unconfirmed";
    else status = "In progress";
    return { total, watched, started, status, nextEpisode: status === "Unconfirmed" ? null : nextEpisode, caughtUp: status === "Finished" };
  }

  function watchTotals(entries) {
    const periods = new Map();
    let undated = 0;
    function add(key, runtime) {
      const total = periods.get(key) || { episodes: 0, minutes: 0, missingRuntime: 0 };
      total.episodes++;
      if (Number.isFinite(runtime) && runtime > 0) total.minutes += runtime;
      else total.missingRuntime++;
      periods.set(key, total);
    }
    for (const { show, watched, watchedAt, rewatches } of entries) {
      if (!watched.length) continue;
      const runtimes = new Map(show.episodes?.map(ep => [ep[0], ep[5]]));
      for (const id of new Set(watched)) {
        const runtime = runtimes.get(id);
        for (const timestamp of [watchedAt?.[id], ...Object.values(rewatches?.[id] || {})]) {
          add("all", runtime);
          if (!Number.isFinite(timestamp) || timestamp <= 0) {
            undated++;
            continue;
          }
          const day = statsDateKey(new Date(timestamp));
          add(day, runtime);
          add(day.slice(0, -3), runtime);
          add(day.split("-")[0], runtime);
        }
      }
    }
    return { periods, undated };
  }

  function scanLibrary(json, now) {
    const { tvTimeImport, ...records } = JSON.parse(json);
    const entries = Object.entries(records).filter(([id, entry]) =>
      Number(id) === entry?.show?.id && Array.isArray(entry.watched)).map(([, entry]) => entry);
    const missing = new Map(tvTimeImport?.missing || []);
    const midnight = new Date(now).setHours(24, 0, 0, 0);
    let expires = midnight;
    const upcoming = [], planned = new Set(), pending = [], rows = new Map();
    for (const entry of entries) {
      const { show } = entry;
      const watched = new Set(entry.watched);
      const latest = latestWatch(entry);
      const progress = progressAt(show, watched, entry, missing.get(show.name) || 0, now, latest);
      rows.set(show.id, { latest, progress });
      if (needsImportRuntimes(entry)) pending.push(show.id);
      if (show.id > 0 && hasPlannedSeason(show, now)) planned.add(show.id);
      let next;
      for (const ep of show.episodes || []) {
        if (ep[0] < 0) continue;
        const time = airTime(ep);
        if (time <= now) continue;
        expires = Math.min(expires, time);
        if (!watched.has(ep[0]) && (!next || time < next.time)) next = { id: show.id, ep, time };
      }
      if (next) upcoming.push(next);
    }
    upcoming.sort((a, b) => a.time - b.time || rows.get(b.id).latest.time - rows.get(a.id).latest.time ||
      records[a.id].show.name.localeCompare(records[b.id].show.name));
    pending.sort((a, b) => rows.get(b).latest.time - rows.get(a).latest.time);
    return { checked: now, midnight, expires, upcoming, planned, pending, rows, totals: watchTotals(entries) };
  }

  return { needsImportRuntimes, episodeWatchDate, episodeNumberKey, statsDateKey, airTime, hasPlannedSeason, latestWatch, progressAt, scanLibrary };
}

const { needsImportRuntimes, episodeWatchDate, episodeNumberKey, statsDateKey, airTime, hasPlannedSeason, latestWatch, progressAt, scanLibrary } = libraryScanFunctions();
