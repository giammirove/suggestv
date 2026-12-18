const driveClientId = "448192334789-96f03ajrbj90c1gs8moop5qfpb3ksclf.apps.googleusercontent.com";
const driveScope = "https://www.googleapis.com/auth/drive.appdata";
const driveBackupName = "suggestv-backup.zip";
const driveFilesUrl = "https://www.googleapis.com/drive/v3/files";
const driveUploadsUrl = "https://www.googleapis.com/upload/drive/v3/files";
const androidDriveOrigin = location.origin === "https://appassets.androidplatform.net";
const androidDrive = androidDriveOrigin && window.suggestvDrive;
const driveWebOrigin = (location.protocol === "https:" && !androidDriveOrigin) ||
  (location.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname));
const driveAvailable = !!androidDrive || driveWebOrigin;
let driveSignInState = androidDrive ? "ready" : "idle";
let driveBusy = false;
let driveStatus = "";
let driveFailed = false;
const driveLastSaveKey = "suggestv.drive.lastSave";
const driveRestoreKey = "suggestv.drive.lastRestore";
let driveLastSave = "";
try { driveLastSave = localStorage.getItem(driveLastSaveKey) || ""; } catch { /* Storage may be unavailable. */ }

function rememberDriveSave(modifiedTime) {
  driveLastSave = modifiedTime || "";
  try {
    if (driveLastSave) localStorage.setItem(driveLastSaveKey, driveLastSave);
    else localStorage.removeItem(driveLastSaveKey);
  } catch { /* Keep the date available for this session. */ }
}

window.addEventListener("storage", event => {
  if (event.key !== driveLastSaveKey && event.key !== null) return;
  driveLastSave = event.newValue || "";
  updateDriveControls();
});

function loadDriveSignIn() {
  if (driveSignInState === "loading" || driveSignInState === "ready") return;
  driveSignInState = "loading";
  const script = document.createElement("script");
  script.src = "https://accounts.google.com/gsi/client";
  script.async = true;
  const finish = () => {
    clearTimeout(timeout);
    script.onload = script.onerror = null;
    driveSignInState = window.google?.accounts?.oauth2 ? "ready" : "failed";
    if (driveSignInState === "failed") script.remove();
    updateDriveControls();
  };
  const timeout = setTimeout(finish, 15000);
  script.onload = script.onerror = finish;
  document.head.append(script);
}

function updateDriveControls() {
  updateAutoControls();
  const status = document.querySelector("#drive-status");
  if (!status) return;
  if (driveWebOrigin && driveSignInState === "idle") loadDriveSignIn();
  const ready = driveSignInState === "ready" && !driveBusy;
  const check = $("#drive-check");
  const savedAt = Date.parse(driveLastSave);
  check.hidden = !driveAvailable;
  check.disabled = !ready;
  check.textContent = Number.isFinite(savedAt)
    ? `Last saved ${new Date(savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}`
    : "Check last save";
  $("#drive-save").disabled = !ready;
  $("#drive-restore").disabled = !ready || importInProgress();
  $("#drive-retry").hidden = driveSignInState !== "failed";
  status.className = driveFailed || driveSignInState === "failed" ? "drive-error" : "";
  status.role = status.className ? "alert" : "status";
  if (!driveAvailable) status.textContent = androidDriveOrigin
    ? "Update Suggestv and Android System WebView to use Google Drive."
    : "Open the hosted Suggestv website to use Google Drive.";
  else if (driveSignInState === "loading") status.textContent = "Loading Google sign-in…";
  else if (driveSignInState === "failed") status.textContent = "Couldn’t load Google sign-in. Check your connection and retry.";
  else status.textContent = driveStatus;
}

function authorizeDrive() {
  if (androidDrive) return new Promise((resolve, reject) => {
    androidDrive.onmessage = event => {
      androidDrive.onmessage = null;
      try {
        const result = JSON.parse(event.data);
        if (result.access_token) resolve(result);
        else reject(Error(result.error || "Google didn’t grant Drive access."));
      } catch {
        reject(Error("Couldn’t read the Google sign-in response. Try again."));
      }
    };
    androidDrive.postMessage("authorize");
  });
  // Google requires a user gesture to open the account chooser.
  let timer;
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(Error("Google sign-in didn’t finish. Try again and complete the account prompt.")), 120000);
    const oauth = window.google.accounts.oauth2;
    const client = oauth.initTokenClient({
      client_id: driveClientId, scope: driveScope, include_granted_scopes: false,
      callback: response => {
        if (response.access_token && oauth.hasGrantedAllScopes(response, driveScope)) resolve(response);
        else reject(Error(response.error === "access_denied" ? "Drive access was declined." : "Google didn’t grant access to the Suggestv backup folder."));
      },
      error_callback: error => reject(Error(error.type === "popup_closed" ? "Google sign-in was canceled." : "Couldn’t open Google sign-in. Allow pop-ups for Suggestv and try again.")),
    });
    client.requestAccessToken({ prompt: "select_account" });
  }).finally(() => clearTimeout(timer));
}

function reportDriveError(error, action) {
  driveFailed = true;
  const label = ["drive-save", "drive-flush"].includes(action) ? "Drive save" : action === "drive-restore" ? "Drive restore" : "Google Drive";
  const reason = error.name === "QuotaExceededError" ? "This device has too little storage for the backup and its sync history."
    : error instanceof TypeError || error.name === "TimeoutError" ? "Check your internet connection and try again."
    : error.message || "The request could not be completed. Try again.";
  driveStatus = `${label} · ${reason}`;
  notify(driveStatus);
}

async function driveRequest(token, url, options = {}) {
  const response = await fetch(url, {
    ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers },
    cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(120000),
  });
  if (response.ok) return response;
  if (response.status === 401 || response.status === 412) {
    const message = response.status === 401 ? "Google sign-in expired. Try again to reconnect." : "The Drive backup changed. Merge the latest changes before saving.";
    throw Object.assign(Error(message), { status: response.status });
  }
  const { error } = await response.json().catch(() => ({}));
  if (error?.errors?.some(item => item.reason === "storageQuotaExceeded")) throw Error("Your Google Drive is full. Free some space and try again.");
  if (response.status === 403) throw Error("Google Drive denied access. Check that the Drive API is enabled and this account has access to Suggestv.");
  if (response.status === 404) throw Error("This Drive backup is no longer available. Try again.");
  throw Error(`Google Drive returned ${response.status}. Try again.`);
}

async function findDriveBackup(token) {
  const query = new URLSearchParams({
    spaces: "appDataFolder", q: `name = '${driveBackupName}' and trashed = false`,
    fields: "nextPageToken,files(id,modifiedTime)", orderBy: "modifiedTime desc", pageSize: "10",
  });
  do {
    const response = await driveRequest(token, `${driveFilesUrl}?${query}`);
    const { files, nextPageToken } = await response.json();
    if (files.length) return files[0];
    if (!nextPageToken) return null;
    query.set("pageToken", nextPageToken);
  } while (true);
}

async function createDriveBackupFile(token, blob) {
  // Create metadata and content together so an interrupted upload never leaves an empty backup.
  const boundary = `suggestv-${crypto.randomUUID()}`;
  const metadata = { name: driveBackupName, parents: ["appDataFolder"], mimeType: blob.type };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    `--${boundary}\r\nContent-Type: ${blob.type}\r\n\r\n`, blob, `\r\n--${boundary}--\r\n`,
  ], { type: `multipart/related; boundary=${boundary}` });
  const response = await driveRequest(token, `${driveUploadsUrl}?uploadType=multipart&fields=id,version,md5Checksum,modifiedTime`, { method: "POST", body });
  return response.json().catch(() => null);
}

async function archiveDigest(blob) {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyDriveBytes(token, id, uploaded) {
  const response = await driveRequest(token, `${driveFilesUrl}/${encodeURIComponent(id)}?alt=media`);
  const [local, remote] = await Promise.all([archiveDigest(uploaded), archiveDigest(await response.blob())]);
  if (local !== remote) throw Error("Drive has a different backup. Check the last save before retrying.");
}

async function confirmedDriveTime(token, blob, uploaded, existing) {
  if (Number.isFinite(Date.parse(uploaded?.modifiedTime)) && uploaded.modifiedTime !== existing?.modifiedTime)
    return uploaded.modifiedTime;
  const id = existing?.id || uploaded?.id;
  const file = id ? await (await driveRequest(token, `${driveFilesUrl}/${encodeURIComponent(id)}?fields=id,modifiedTime`)).json()
    : await findDriveBackup(token);
  if (!file?.id || !Number.isFinite(Date.parse(file.modifiedTime)))
    throw Error("Drive didn’t confirm the save time. Check last save before retrying.");
  await verifyDriveBytes(token, file.id, blob);
  return file.modifiedTime;
}

async function saveToDrive(token, existing) {
  const { blob, count } = createBackup();
  let uploaded;
  if (existing) {
    const date = new Date(existing.modifiedTime).toLocaleString();
    if (!window.confirm(`Replace the Google Drive backup from ${date} with ${showCount(count)} from this device?`)) return "Save canceled.";
    const response = await driveRequest(token, `${driveUploadsUrl}/${encodeURIComponent(existing.id)}?uploadType=media&fields=modifiedTime`, { method: "PATCH", body: blob });
    uploaded = await response.json().catch(() => null);
  } else uploaded = await createDriveBackupFile(token, blob);
  const modified = await confirmedDriveTime(token, blob, uploaded, existing);
  rememberDriveSave(modified);
  return `Saved ${showCount(count)} to Google Drive.`;
}

async function readDriveArchive(response) {
  const archive = await response.blob();
  let backup;
  try {
    ({ backup } = await readCollectionZip(archive));
  } catch {
    throw Error("Couldn’t read the Drive backup. Try saving a fresh backup from the original device.");
  }
  if (!backup) throw Error("This Drive file isn’t a Suggestv backup.");
  backup.archiveHash = await archiveDigest(archive);
  return backup;
}

async function restoreFromDrive(token, existing) {
  if (!existing) return "No Suggestv backup in this Google account yet.";
  const response = await driveRequest(token, `${driveFilesUrl}/${encodeURIComponent(existing.id)}?alt=media`);
  const backup = await readDriveArchive(response);
  if (importInProgress()) throw Error("Finish the current import before restoring a Drive backup.");
  importBackup(backup);
  // Recognize the exact ZIP that was successfully restored, even after a reload.
  try { localStorage.setItem(driveRestoreKey, JSON.stringify([existing.id, backup.archiveHash])); } catch { /* The restore still succeeded. */ }
  updateViews();
  return driveRestoreSummary(backup);
}

function driveRestoreSummary(backup) {
  return `Restored ${showCount(Object.keys(backup.entries).length)} from Google Drive. My shows now contains ${showCount(Object.keys(library).length)}.`;
}

async function runDriveBackup(action) {
  if (autoBase || action === "drive-auto") return runDriveAuto(action);
  if (driveBusy || driveSignInState !== "ready" || (action === "drive-restore" && importInProgress())) return;
  driveBusy = true;
  driveFailed = false;
  driveStatus = "Choose your Google account…";
  updateDriveControls();
  try {
    const { access_token: token } = await authorizeDrive();
    driveStatus = { "drive-save": "Saving to Google Drive…", "drive-restore": "Restoring from Google Drive…", "drive-check": "Checking last save…" }[action];
    updateDriveControls();
    const existing = await findDriveBackup(token);
    if (action !== "drive-save") rememberDriveSave(existing?.modifiedTime);
    if (action === "drive-save") driveStatus = await saveToDrive(token, existing);
    else if (action === "drive-restore") driveStatus = await restoreFromDrive(token, existing);
    else driveStatus = existing ? "" : "No Suggestv backup in this Google account yet.";
  } catch (error) {
    reportDriveError(error, action);
  } finally {
    driveBusy = false;
    updateDriveControls();
    scheduleDriveAuto();
  }
}
