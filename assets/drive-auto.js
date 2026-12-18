// A shared watch-history snapshot lets a three-way merge distinguish a removal from
// an episode that the other device simply hasn't seen yet.
function driveWatches(entry) {
  const guides = new Map((entry.show.episodes || []).map(ep => [ep[0], ep]));
  return entry.watched.map(id => {
    const ep = guides.get(id), tvdb = ep && tvdbEpisode(ep);
    return { id, tvdb: tvdb ? -tvdb : id, trakt: ep?.[8] ? -(traktIdOffset + ep[8]) : undefined,
      dates: [entry.watchedAt?.[id] || 0, ...Object.values(entry.rewatches?.[id] || {})] };
  });
}

function driveHistory(entries) {
  return Object.values(entries).map(entry => ({
    id: entry.show.id, tvdbId: entry.show.tvdbId, traktId: entry.show.traktId, imdbId: entry.show.imdbId,
    completionAt: entry.completion?.at, watched: driveWatches(entry),
  }));
}

function watchIndex(watches) {
  const index = new Map();
  for (const watch of watches) {
    index.set(watch.id, watch);
    index.set(watch.tvdb, watch);
    if (watch.trakt) index.set(watch.trakt, watch);
  }
  return index;
}

function sameWatchDates(left, right) {
  return left.length === right.length && left.every((stamp, i) => stamp === right[i]);
}

function applyDriveRemovals(history, local, remote) {
  for (const previousShow of history) {
    const { watched } = previousShow;
    const a = importedShowMatch(local, previousShow), b = importedShowMatch(remote, previousShow);
    if (!a || !b) {
      const survivor = a || b;
      if (!survivor) continue;
      const previous = watchIndex(watched);
      const hasNewActivity = driveWatches(survivor).some(watch => {
        const old = previous.get(watch.id) || previous.get(watch.tvdb) || previous.get(watch.trakt);
        return !old || !sameWatchDates(old.dates, watch.dates);
      });
      if (!hasNewActivity && !(survivor.completion?.at > (previousShow.completionAt || 0))) delete (a ? local : remote)[survivor.show.id];
      continue;
    }
    const sides = [a, b];
    const indices = sides.map(entry => watchIndex(driveWatches(entry)));
    const removals = sides.map(() => new Set());
    for (const old of watched) {
      const current = indices.map(index => index.get(old.id) || index.get(old.tvdb) || index.get(old.trakt));
      if (current.every(Boolean)) continue;
      // Someone unwatched this episode. Preserve a concurrent new watch or rewatch.
      current.forEach((watch, side) => {
        if (watch && sameWatchDates(old.dates, watch.dates)) removals[side].add(watch.id);
      });
    }
    sides.forEach((entry, side) => {
      const removed = removals[side];
      entry.watched = entry.watched.filter(ep => !removed.has(ep));
      for (const ep of removed) {
        delete entry.watchedAt?.[ep];
        delete entry.rewatches?.[ep];
        delete entry.traktPlays?.[ep];
      }
    });
  }
}

const autoKey = "suggestv.drive.auto.v1";
const autoChangeKey = "suggestv.drive.localChange";
const autoDelay = 3500;
const autoFileUrl = "https://www.googleapis.com/drive/v2/files/";
const autoUploadUrl = "https://www.googleapis.com/upload/drive/v2/files/";
let autoBase = readAutoBase(), autoGrant, autoExpiryTimer, autoSaveTimer;
let autoDirty = !!autoBase && autoBase.savedChange !== lastAutoChange(), autoPause = "";
let autoStarting = false;

function lastAutoChange() {
  return localStorage.getItem(autoChangeKey) || "";
}

function readAutoBase() {
  try {
    const raw = localStorage.getItem(autoKey);
    if (!raw) return null;
    const bytes = fflate.strToU8(atob(raw), true);
    const state = JSON.parse(fflate.strFromU8(fflate.unzlibSync(bytes)));
    return state?.id && typeof state.etag === "string" && Array.isArray(state.history) ? state : null;
  } catch { return null; }
}

function setAutoBase(file, history, savedChange) {
  const state = { id: file.id, etag: file.etag, contentId: driveContentId(file), history, savedChange };
  const bytes = fflate.zlibSync(fflate.strToU8(JSON.stringify(state)), { level: 1 });
  localStorage.setItem(autoKey, btoa(fflate.strFromU8(bytes, true)));
  autoBase = state;
  autoDirty = savedChange !== lastAutoChange();
}

function forgetAutoGrant() {
  autoGrant = null;
  clearTimeout(autoExpiryTimer);
  clearTimeout(autoSaveTimer);
  updateDriveControls();
}

function useAutoGrant(grant) {
  clearTimeout(autoExpiryTimer);
  autoGrant = grant;
  autoExpiryTimer = setTimeout(forgetAutoGrant, Math.max(0, (Number(grant.expires_in) || 3600) * 1000 - 5000));
}

function updateAutoControls() {
  const attention = document.getElementById("drive-attention");
  if (attention) attention.hidden = !autoBase || (!!autoGrant && !autoPause);
  const toggle = document.getElementById("drive-auto");
  if (!toggle) return;
  toggle.hidden = !driveAvailable;
  toggle.textContent = autoBase ? "Turn off auto-save" : "Turn on auto-save";
  toggle.disabled = driveBusy || (!autoBase && (driveSignInState !== "ready" || importInProgress()));
  const fix = $("#drive-auto-fix");
  fix.hidden = !autoBase || (!!autoGrant && !autoPause);
  fix.disabled = driveBusy || driveSignInState !== "ready" || importInProgress();
  fix.textContent = !autoGrant ? "Reconnect Google Drive" : autoPause === "conflict" ? "Merge Drive changes" : "Retry auto-save";
  const state = $("#drive-auto-state");
  state.textContent = !autoBase ? "" : !autoGrant ? "Auto-save paused. Reconnect Google Drive to continue." :
    autoPause === "conflict" ? "Auto-save paused. Another device changed the backup." :
    autoPause ? "Auto-save paused." : autoDirty ? "Auto-save on · Changes to save" : "Auto-save on";
}

function scheduleDriveAuto() {
  clearTimeout(autoSaveTimer);
  if (autoBase && autoGrant && autoDirty && !driveBusy && !autoPause) {
    autoSaveTimer = setTimeout(() => runDriveAuto("drive-flush"), autoDelay);
  }
}

function driveLibraryChanged() {
  if (!autoBase && !autoStarting) return;
  try { localStorage.setItem(autoChangeKey, crypto.randomUUID()); } catch { /* Keep this session dirty. */ }
  autoDirty = true;
  scheduleDriveAuto();
  updateAutoControls();
}

window.addEventListener("storage", event => {
  if (event.key === autoKey || event.key === null) {
    const base = readAutoBase();
    if (!base || base.id !== autoBase?.id) {
      forgetAutoGrant();
      autoDirty = false;
    }
    autoBase = base;
    autoDirty = !!base && base.savedChange !== lastAutoChange();
    autoPause = "";
    scheduleDriveAuto();
    updateDriveControls();
  } else if (event.key === autoChangeKey && autoBase) {
    autoDirty = autoBase.savedChange !== lastAutoChange();
    scheduleDriveAuto();
    updateAutoControls();
  }
});

function driveConflict() {
  return Object.assign(Error("The backup changed. Merge the Drive changes to continue."), { status: 412 });
}

function driveContentId(file) {
  if (file.md5Checksum) return "md5:" + file.md5Checksum;
  if (file.headRevisionId) return "revision:" + file.headRevisionId;
  return file.version ? "version:" + file.version : null;
}

function sameDriveBackup(base, file) {
  return base.contentId ? base.contentId === driveContentId(file) : base.etag === file.etag;
}

function sameBackupValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameBackupValue(a[key], b[key]));
}

function matchesLocalBackup(backup) {
  const { entries, report } = loadLibrary({ strict: true });
  return sameBackupValue(entries, backup.entries) && sameBackupValue(report, backup.tvTimeImport ?? null);
}

async function autoFile(token, id) {
  // Use the full file representation for the ETag sent with conditional writes.
  const r = await driveRequest(token, autoFileUrl + encodeURIComponent(id));
  const file = await r.json();
  if (file.id !== id || !file.etag || !driveContentId(file)) throw Error("Couldn’t verify the Drive backup version. Try again.");
  return file;
}

async function autoRemoteArchive(token, file) {
  // A metadata ETag belongs to a different representation than the downloaded ZIP.
  const response = await driveRequest(token, driveFilesUrl + "/" + encodeURIComponent(file.id) + "?alt=media");
  const backup = await readDriveArchive(response);
  const latest = await autoFile(token, file.id);
  if (driveContentId(latest) !== driveContentId(file)) throw driveConflict();
  return backup;
}

function acceptDriveArchive(file, backup, base, { sharedHistory, alreadyRestored = false } = {}) {
  if (importInProgress()) throw Error("Finish the current import before merging the Drive backup.");
  if (autoBase !== base) throw driveConflict();
  const ancestor = driveHistory(backup.entries);
  let identical = matchesLocalBackup(backup);
  if (!identical && !alreadyRestored) {
    importBackup(structuredClone(backup), sharedHistory);
    identical = matchesLocalBackup(backup);
  }
  setAutoBase(file, ancestor, identical ? lastAutoChange() : null);
  rememberDriveSave(file.modifiedDate);
  autoPause = "";
  updateViews();
}

async function startDriveAuto(token) {
  const existing = await findDriveBackup(token);
  if (existing) {
    const file = await autoFile(token, existing.id);
    const backup = await autoRemoteArchive(token, file);
    const restored = localStorage.getItem(driveRestoreKey) === JSON.stringify([file.id, backup.archiveHash]);
    if (!restored && !matchesLocalBackup(backup) &&
        !window.confirm("Start auto-save by combining this device’s library with the existing Google Drive backup?")) return false;
    acceptDriveArchive(file, backup, null, { alreadyRestored: restored });
  } else {
    const savedChange = lastAutoChange();
    const backup = createBackup();
    let created = await createDriveBackupFile(token, backup.blob);
    if (!created?.id) {
      created = await findDriveBackup(token);
      if (!created?.id) throw Error("Drive didn’t confirm that the backup was created. Check last save before retrying.");
    }
    const file = await autoFile(token, created.id);
    if (autoBase) throw driveConflict();
    if (!driveContentId(created) || driveContentId(created) !== driveContentId(file)) {
      await verifyDriveBytes(token, file.id, backup.blob);
    }
    if (!Number.isFinite(Date.parse(file.modifiedDate))) throw Error("Drive didn’t provide the backup’s save time. Check last save before retrying.");
    if (autoBase) throw driveConflict();
    rememberDriveSave(file.modifiedDate);
    setAutoBase(file, driveHistory(backup.entries), savedChange);
  }
  return true;
}

async function flushDriveAuto(token, base, file) {
  if (!sameDriveBackup(base, file) || autoBase !== base) throw driveConflict();
  const savedChange = lastAutoChange();
  const backup = createBackup();
  autoDirty = false;
  // The server checks the same ETag at write time. A save racing the GET cannot
  // overwrite another device's change, even if both saw the same starting file.
  let updated;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await driveRequest(token, autoUploadUrl + encodeURIComponent(file.id) + "?uploadType=media&modifiedDateBehavior=now", {
        method: "PUT", headers: { "If-Match": file.etag }, body: backup.blob,
      });
      updated = await response.json().catch(() => null);
      break;
    } catch (error) {
      if (error.status !== 412) throw error;
      file = await autoFile(token, file.id);
      if (!sameDriveBackup(base, file) || autoBase !== base) throw driveConflict();
      if (attempt === 2) throw Error("Drive couldn’t confirm this save. Your changes are on this device. Retry auto-save.");
    }
  }
  if (!updated?.etag || !driveContentId(updated) || updated.id !== file.id ||
      !Number.isFinite(Date.parse(updated.modifiedDate)) || updated.modifiedDate === file.modifiedDate) {
    updated = await autoFile(token, file.id);
    await verifyDriveBytes(token, file.id, backup.blob);
    if (!Number.isFinite(Date.parse(updated.modifiedDate))) throw Error("Drive didn’t confirm the save time. Check last save before retrying.");
  }
  if (autoBase !== base) throw driveConflict();
  rememberDriveSave(updated.modifiedDate);
  setAutoBase(updated, driveHistory(backup.entries), savedChange);
  driveStatus = "Saved to Google Drive.";
}

async function runDriveAuto(action) {
  if (driveBusy) return;
  if (action === "drive-flush" && (!autoBase || !autoGrant || autoPause || !autoDirty)) return;
  if (action === "drive-auto" && autoBase) {
    driveFailed = false;
    localStorage.removeItem(autoKey);
    localStorage.removeItem(autoChangeKey);
    autoBase = null;
    autoDirty = false;
    autoPause = "";
    driveStatus = "Auto-save off.";
    forgetAutoGrant();
    scheduleDriveAuto();
    return;
  }
  if (driveSignInState !== "ready" && !autoGrant) return;
  if (importInProgress() && ["drive-auto", "drive-restore", "drive-auto-fix"].includes(action)) return;
  let base = autoBase;
  const connecting = !autoGrant;
  const hadPendingChanges = autoDirty;
  driveBusy = true;
  driveFailed = false;
  autoStarting = !base;
  clearTimeout(autoSaveTimer);
  driveStatus = connecting ? "Choose your Google account…" : action === "drive-restore" ? "Restoring from Google Drive…" : "Checking the Drive backup…";
  updateDriveControls();
  try {
    const grant = autoGrant || await authorizeDrive();
    const token = grant.access_token;
    if (!base) {
      autoPause = "";
      if (!await startDriveAuto(token)) { driveStatus = "Auto-save setup canceled."; return; }
      useAutoGrant(grant);
      driveStatus = autoPause ? "" : "Connected to Google Drive.";
      return;
    }
    const existing = await findDriveBackup(token);
    if (existing?.id !== base.id) throw Error("Choose the account containing the linked backup. If it was deleted, turn off auto-save and link a backup again.");
    if (!autoGrant) useAutoGrant(grant);
    const file = await autoFile(token, base.id);
    if (autoBase !== base) throw driveConflict();
    if (action !== "drive-save" && action !== "drive-flush") rememberDriveSave(file.modifiedDate);
    const merge = action === "drive-restore" || (action === "drive-auto-fix" && !connecting && autoPause === "conflict");
    if (merge || !sameDriveBackup(base, file)) {
      const backup = await autoRemoteArchive(token, file);
      if (!merge && !matchesLocalBackup(backup)) throw driveConflict();
      // Explicit restore brings back every archived watch. Only conflict
      // resolution should propagate deletions since the last shared snapshot.
      const reconcile = action === "drive-auto-fix" && merge;
      acceptDriveArchive(file, backup, base, { sharedHistory: reconcile ? base.history : undefined });
      if (action === "drive-save") {
        base = autoBase;
        driveStatus = "Saving to Google Drive…";
        updateDriveControls();
        await flushDriveAuto(token, base, file);
      } else if (action === "drive-restore") driveStatus = driveRestoreSummary(backup);
      else driveStatus = merge ? "Merged Drive changes." : "Up to date with Google Drive.";
    } else if (action === "drive-check") driveStatus = "";
    else if (action === "drive-auto-fix" && !autoDirty) {
      autoPause = "";
      driveStatus = "Connected to Google Drive.";
    } else {
      driveStatus = "Saving to Google Drive…";
      updateDriveControls();
      await flushDriveAuto(token, base, file);
      autoPause = "";
    }
  } catch (error) {
    // Another tab may have finished the same save or disabled auto-save while we waited.
    if (autoBase !== base) {
      if (action !== "drive-flush") reportDriveError(Error("Drive sync changed during this request. Check last save and try again."), action);
      return;
    }
    if (error.status === 401) forgetAutoGrant();
    else if (error.status === 412) autoPause = "conflict";
    else autoPause = "retry";
    if (hadPendingChanges || action === "drive-flush" || action === "drive-save") autoDirty = true;
    reportDriveError(error, action);
  } finally {
    autoStarting = false;
    driveBusy = false;
    updateDriveControls();
    scheduleDriveAuto();
  }
}
