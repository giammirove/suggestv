const backupFileName = "suggestv-backup.json";
let backupStatus = "";

function createBackup() {
  const { entries, report } = loadLibrary({ strict: true });
  const exportedAt = new Date().toISOString();
  const snapshot = {
    format: "suggestv", version: 1, exportedAt,
    episodeFields: ["id", "season", "number", "title", "airDate", "runtimeMinutes", "airTimestamp", "tvdbId", "traktId"],
    watchTimestampUnit: "milliseconds since Unix epoch",
    entries, tvTimeImport: report,
  };
  // Keep the poster references so they can display again on another device.
  for (const { show } of Object.values(entries)) {
    if (show.image?.startsWith("data:") || show.image?.startsWith("blob:")) delete show.image;
  }
  if (!Object.entries(entries).every(validBackupEntry) || !validBackupReport(report))
    throw Error("Couldn’t create a restorable backup of the full library.");
  const bytes = fflate.zipSync({ [backupFileName]: fflate.strToU8(JSON.stringify(snapshot)) }, { level: 1 });
  return { blob: new Blob([bytes], { type: "application/zip" }), entries, exportedAt, count: Object.keys(entries).length };
}

async function exportBackup() {
  try {
    const { blob, exportedAt, count } = createBackup();
    if (location.hostname === "appassets.androidplatform.net") {
      if (!window.suggestvZip) throw Error("ZIP export unavailable");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const result = await new Promise(resolve => {
        window.suggestvZip.onmessage = event => resolve(event.data);
        window.suggestvZip.postMessage(btoa(fflate.strFromU8(bytes, true)));
      });
      if (result === "error") throw Error("ZIP export failed");
      if (result === "canceled") return;
    } else {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `suggestv-${exportedAt.slice(0, 10)}.zip`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    }
    backupStatus = `Exported ${showCount(count)}.`;
  } catch {
    backupStatus = "Couldn’t create the backup on this device.";
  }
  if ($("#backup-status")) $("#backup-status").textContent = backupStatus;
}

const isRecord = value => value != null && typeof value === "object" && !Array.isArray(value);
const isId = value => Number.isSafeInteger(value) && value !== 0;
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const isTimestamp = value => Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
const optionalText = value => value == null || typeof value === "string";

function validWatchDates(dates) {
  return dates == null || (isRecord(dates) && Object.entries(dates).every(([id, stamp]) =>
    isId(Number(id)) && isTimestamp(stamp)));
}
function validBackupEpisode(ep) {
  return Array.isArray(ep) && isId(ep[0]) && isCount(ep[1]) && isCount(ep[2]) &&
    optionalText(ep[3]) && optionalText(ep[4]) && (ep[5] == null || isCount(ep[5])) &&
    optionalText(ep[6]) && (ep[7] == null || isId(ep[7])) && (ep[8] == null || providerId(ep[8]));
}
function validBackupEntry([id, entry]) {
  const show = entry?.show;
  if (!isRecord(show) || !isId(show.id) || String(show.id) !== id || typeof show.name !== "string") return false;
  if (!Array.isArray(show.genres) || !show.genres.every(g => typeof g === "string")) return false;
  if (show.traktAired != null && !isCount(show.traktAired)) return false;
  if (entry.completion != null && !(typeof entry.completion.finished === "boolean" &&
      isTimestamp(entry.completion.at) && entry.completion.at > 0)) return false;
  if (![show.summary, show.year, show.network, show.status, show.url, show.image].every(optionalText)) return false;
  if (show.url && !/^https?:\/\//i.test(show.url)) return false;
  if (show.image && !/^(https?:\/\/|assets\/[\w.-]+$)/i.test(show.image)) return false;
  if (show.episodes != null && !(Array.isArray(show.episodes) && show.episodes.every(validBackupEpisode))) return false;
  const season = show.latestSeason;
  if (season != null && !(isCount(season.number) && optionalText(season.premiereDate) && optionalText(season.endDate))) return false;
  return Array.isArray(entry.watched) && entry.watched.every(isId) && validWatchDates(entry.watchedAt) &&
    (entry.traktPlays == null || (isRecord(entry.traktPlays) && Object.entries(entry.traktPlays).every(([id, slots]) =>
      isId(Number(id)) && isRecord(slots) && Object.entries(slots).every(([slot, event]) =>
        isCount(Number(slot)) && Number.isSafeInteger(event) && event > 0)))) &&
    (entry.added == null || isTimestamp(entry.added)) &&
    (entry.episodesUpdatedAt == null || isTimestamp(entry.episodesUpdatedAt)) &&
    (entry.rewatches == null || (isRecord(entry.rewatches) && Object.entries(entry.rewatches).every(
      ([ep, dates]) => isId(Number(ep)) && validWatchDates(dates))));
}
function validBackupReport(report) {
  return report == null || (isRecord(report) && optionalText(report.summary) &&
    (report.lookupTotal == null || isCount(report.lookupTotal)) &&
    (report.missing == null || (Array.isArray(report.missing) && report.missing.every(
      row => Array.isArray(row) && typeof row[0] === "string" && isCount(row[1])))));
}

function readBackup(bytes) {
  const data = JSON.parse(fflate.strFromU8(bytes));
  if (data?.format !== "suggestv") throw Error("This file is not a Suggestv backup.");
  if (data.version !== 1) throw Error("This backup version is unsupported.");
  if (!isRecord(data.entries) || !Object.entries(data.entries).every(validBackupEntry) ||
      !validBackupReport(data.tvTimeImport)) throw Error("The library data in this backup is invalid.");
  return data;
}

function mergeBackupEntry(local, incoming) {
  const newer = (local.show.id < 0 && incoming.show.id > 0) ||
    (local.show.id === incoming.show.id && (incoming.episodesUpdatedAt || 0) > (local.episodesUpdatedAt || 0));
  const [preferred, other] = newer ? [incoming, local] : [local, incoming];
  const show = { ...other.show, ...preferred.show };
  for (const key of ["tvdbId", "traktId", "imdbId"]) {
    if (!show[key] && other.show[key]) show[key] = other.show[key];
  }
  const merged = { ...other, ...preferred, show };
  if (other.show.traktAired > (show.traktAired || 0)) show.traktAired = other.show.traktAired;
  if (other.completion?.at > (merged.completion?.at || 0)) merged.completion = other.completion;
  if (show.id < 0) {
    merged.watchedAt = preferred.watchedAt;
    merged.rewatches = preferred.rewatches;
    merged.traktPlays = preferred.traktPlays;
    mergeImport(merged, other);
    return merged;
  }
  const episodes = new Map();
  for (const ep of [...(preferred.show.episodes || []), ...(other.show.episodes || [])]) {
    const known = episodes.get(ep[0]);
    if (!known) episodes.set(ep[0], ep);
    else {
      // Fill missing title, air date, runtime, precise air time and TVDB ID.
      for (let i = 3; i < ep.length; i++) {
        if (!known[i] && ep[i] != null) known[i] = ep[i];
      }
    }
  }
  if (preferred.show.episodes || other.show.episodes) {
    show.episodes = [...episodes.values()].sort((a, b) => a[1] - b[1] || a[2] - b[2]);
  }
  merged.watched = [...new Set([...local.watched, ...incoming.watched])];
  merged.watchedAt = local.watchedAt;
  merged.rewatches = local.rewatches;
  merged.traktPlays = local.traktPlays;
  for (const id of incoming.watched) mergeWatchDates(merged, id, incoming.watchedAt?.[id], incoming.rewatches?.[id], incoming.traktPlays?.[id]);
  if (show.id > 0 && show.episodes?.some(ep => ep[0] < 0)) {
    reconcileEpisodes(merged, show.episodes.filter(ep => ep[0] > 0));
  } else sortWatchHistory(merged);
  if (show.id > 0) delete merged.tvmazeMatchMissing;
  if (!preferred.needsRuntimeUpdate) delete merged.needsRuntimeUpdate;
  return merged;
}

function importBackup({ entries, tvTimeImport }, sharedHistory) {
  const { entries: next, report } = loadLibrary({ strict: true });
  if (Object.values(next).some(needsImportRuntimes)) throw Error("Finish the current import before adding a backup.");
  if (sharedHistory) applyDriveRemovals(sharedHistory, next, entries);
  const refreshedIds = new Set();
  const remapped = new Map();
  for (const incoming of Object.values(entries)) {
    const local = importedShowMatch(next, incoming.show);
    const merged = local ? mergeBackupEntry(local, incoming) : incoming;
    if (local && local.show.id !== merged.show.id) {
      delete next[local.show.id];
      remapped.set(local.show.id, merged.show.id);
    }
    next[merged.show.id] = merged;
    refreshedIds.add(incoming.show.id);
    refreshedIds.add(merged.show.id);
  }
  let mergedReport = report || tvTimeImport;
  if (report && tvTimeImport) {
    const missing = new Map(report.missing);
    for (const [name, count] of tvTimeImport.missing || []) missing.set(name, Math.max(missing.get(name) || 0, count));
    mergedReport = { ...report, missing: [...missing], lookupTotal: Math.max(report.lookupTotal || 0, tvTimeImport.lookupTotal || 0) };
  }
  if (!saveLibrary(next, mergedReport ?? null)) throw Error("Couldn’t save the backup to browser storage.");
  // Discard older requests for imported shows so they cannot overwrite the backup.
  for (const id of refreshedIds) {
    refreshes.delete(id);
    fetchErrors.delete(id);
    refreshedAt.delete(id);
  }
  for (const [oldId, newId] of remapped) {
    shows.delete(oldId);
    refreshes.delete(oldId);
    if (currentId === oldId) currentId = newId;
  }
  for (const { show } of Object.values(next)) shows.set(show.id, show);
  if (Object.values(next).some(needsImportRuntimes)) queueLibraryRefresh(true);
}
