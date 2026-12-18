let statsMode = "month";
let statsDate = null;
const previousCounters = new Map();
const emptyWatchTotal = { episodes: 0, minutes: 0, missingRuntime: 0 };
const dailyHeat = [60, 120, 240];
const monthlyHeat = [6 * 60, 24 * 60, 72 * 60];
const statsMonthName = new Intl.DateTimeFormat(undefined, { month: "long", calendar: "gregory" });
const statsShortMonth = new Intl.DateTimeFormat(undefined, { month: "short", calendar: "gregory" });
const statsMonthYear = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", calendar: "gregory" });
const statsDayName = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", calendar: "gregory" });

function hoursAndMinutes(runtime) {
  const hours = Math.floor(runtime / 60);
  const minutes = runtime % 60;
  if (!minutes) return `${hours}h`;
  return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}
function durationParts(minutes) {
  const day = 24 * 60;
  const units = [[365 * day, "year"], [30 * day, "month"], [day, "day"], [60, "hour"], [1, "minute"]];
  const first = units.findIndex(([size, unit]) => minutes >= size || unit === "day");
  let remaining = minutes;
  return units.slice(first).map(([size, unit]) => {
    const count = Math.floor(remaining / size);
    remaining %= size;
    return [unit, count];
  });
}
function durationText(minutes) {
  if (minutes < 1440) return hoursAndMinutes(minutes);
  return durationParts(minutes).filter(([, count]) => count > 0)
    .map(([unit, count]) => `${count} ${unit}${count === 1 ? "" : "s"}`).join(" ");
}
function statsDuration(total) {
  if (total.episodes && total.missingRuntime === total.episodes) return "—";
  return durationText(total.minutes);
}

function counterDurationParts(minutes) {
  const parts = durationParts(minutes);
  const nonzero = parts.filter(([, count]) => count > 0).slice(0, 3);
  const padding = parts.filter(([, count]) => count === 0).slice(0, 3 - nonzero.length);
  return parts.filter(part => nonzero.includes(part) || padding.includes(part));
}

function watchCounter(label, total) {
  const unknown = total.episodes > 0 && total.missingRuntime === total.episodes;
  const parts = unknown ? [] : counterDurationParts(total.minutes);
  const previous = previousCounters.get(label);
  const current = new Map();
  const fields = parts.map(([unit, count]) => {
    const digits = String(count).padStart(2, "0");
    current.set(unit, digits);
    const old = (previous?.get(unit) || "").padStart(digits.length, "0").slice(-digits.length);
    const reels = Array.from(digits, (digit, i) => {
      const changed = previous && digit !== old[i];
      return `<span class="counter-reel${changed ? " counter-turn" : ""}"${changed ? ` data-from="${old[i]}"` : ""}><b>${digit}</b></span>`;
    }).join("");
    return `<span class="counter-field"><span class="counter-digits">${reels}</span><small>${unit}${count === 1 ? "" : "s"}</small></span>`;
  });
  previousCounters.set(label, current);
  const spoken = unknown ? "Runtime unknown" : parts.map(([unit, count]) => `${count} ${unit}${count === 1 ? "" : "s"}`).join(" ");
  return `<div><dt>${label}</dt><dd${total.minutes >= 1440 ? ` title="${hoursAndMinutes(total.minutes)}"` : ""}>
    <span class="sr-only">${spoken}</span><span class="counter" style="--fields:${fields.length || 1}" aria-hidden="true">${unknown ? "—" : fields.join("")}</span></dd></div>`;
}
function episodeCount(n) {
  return `${n} episode${n === 1 ? "" : "s"}`;
}
function statsSummary(total) {
  const duration = statsDuration(total);
  return `${duration === "—" ? "Runtime unknown" : duration} · ${episodeCount(total.episodes)}`;
}
function heatLevel(total, [medium, high, peak] = dailyHeat) {
  if (!total.episodes) return "none";
  if (!total.minutes) return "unknown";
  if (total.minutes < medium) return "low";
  if (total.minutes < high) return "medium";
  if (total.minutes < peak) return "high";
  return "peak";
}

function statsMonthGrid(year, month, periods, today, selectedDay) {
  const days = new Date(year, month + 1, 0).getDate();
  const monthDate = new Date(year, month, 1);
  const startColumn = (monthDate.getDay() + 6) % 7 + 1;
  const prefix = statsDateKey(monthDate).slice(0, -2);
  const cells = [];
  for (let day = 1; day <= days; day++) {
    const key = prefix + String(day).padStart(2, "0");
    const total = periods.get(key) || emptyWatchTotal;
    const style = `class="heat-cell" data-heat="${key > today ? "future" : heatLevel(total)}"${day === 1 ? ` style="grid-column-start:${startColumn}"` : ""}`;
    const label = `${statsDayName.format(new Date(year, month, day))} · ${statsSummary(total)}`;
    cells.push(`<button type="button" ${style} data-action="stats-period" data-day="${day}" aria-label="${esc(label)}" title="${esc(label)}" aria-pressed="${day === selectedDay}" ${key > today ? "disabled" : ""}>${day}</button>`);
  }
  return `<div class="heat-grid">${cells.join("")}</div>`;
}

function statsYearGrid(year, periods, today) {
  const months = Array.from({ length: 12 }, (_, month) => {
    const first = new Date(year, month, 1);
    const monthKey = statsDateKey(first).slice(0, -3);
    const total = periods.get(monthKey) || emptyWatchTotal;
    const label = `${statsMonthName.format(first)} · ${statsSummary(total)}`;
    const future = monthKey > today.slice(0, -3);
    return `<button type="button" class="heat-cell heat-month" data-action="stats-period" data-month="${month}" data-heat="${future ? "future" : heatLevel(total, monthlyHeat)}" aria-label="${esc(label)}" title="${esc(label)}" ${future ? "disabled" : ""}>${statsShortMonth.format(first)}</button>`;
  });
  return `<div class="heat-year">${months.join("")}</div>`;
}

function changeStatsPeriod({ mode, month, day, step }) {
  const now = new Date();
  const date = statsDate || now;
  if (mode) {
    statsMode = mode;
    return;
  }
  let y = date.getFullYear();
  let m = date.getMonth();
  let d = 1;
  if (month !== undefined) {
    m = Number(month);
    if (y === now.getFullYear() && m === now.getMonth()) d = now.getDate();
    statsMode = "month";
  } else if (day !== undefined) d = Number(day);
  else if (statsMode === "year") y += Number(step);
  else m += Number(step);
  const target = new Date(y, m, d);
  statsDate = target > now ? now : target;
}

function groupShowsByGenre(entries) {
  const groups = new Map();
  for (const entry of Object.values(entries)) {
    const genres = new Set((entry.show.genres || []).map(g => genreName(g.trim())).filter(Boolean));
    if (!genres.size) genres.add("Uncategorized");
    for (const name of genres) {
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(entry);
    }
  }
  return groups;
}

function groupShowsByStatus(entries) {
  const groups = new Map([["Finished", []], ["In progress", []]]);
  for (const entry of Object.values(entries)) {
    const { started, status } = libraryLists.rows.get(entry.show.id).progress;
    if (!started) continue;
    if (!groups.has(status)) groups.set(status, []);
    groups.get(status).push(entry);
  }
  return groups;
}

function statsGenreList(groups) {
  if (!groups.size) return '<p class="stats-note">Add a show to see its genres here.</p>';
  const ranked = [...groups].sort(([a, titlesA], [b, titlesB]) => titlesB.length - titlesA.length || a.localeCompare(b));
  const rows = ranked.map(([name, titles]) => {
    const genre = esc(name);
    return `<button type="button" data-action="stats-shows" data-group="genre" data-name="${genre}" aria-haspopup="dialog" aria-controls="stats-shows">
      <span>${genre}</span><b>${titles.length.toLocaleString()}</b></button>`;
  });
  return `<p class="stats-note">Each show in My shows counts once per genre.</p>
    <div class="genre-counts">${rows.join("")}</div>`;
}

function renderImportActivity() {
  const section = document.querySelector(".stats-import");
  if (!section) return;
  const {busy, text, total, done, activity, retry} = importFeedback();
  let progress = "";
  if (total) {
    progress = `<div class="import-progress">
      <div><span>${esc(activity || "Watch time")}</span><span>${done.toLocaleString()} / ${showCount(total)}</span></div>
      <progress aria-label="Watch time updates" value="${done}" max="${total}"></progress></div>`;
  } else if (busy) {
    progress = '<div class="import-progress"><progress aria-label="Reading ZIP"></progress></div>';
  }
  section.innerHTML = `<div class="backup-actions"><button type="button" class="btn light" id="import-tv-time" data-action="import-tv-time" aria-describedby="zip-formats" ${busy ? "disabled" : ""}>Import ZIP</button>
    <button type="button" class="btn light" data-action="export-backup">Export ZIP</button></div>
    <p id="zip-formats">Import a TV Time export, a Trakt export, or a Suggestv backup.</p>
    ${progress}<p role="status">${esc(text)}</p>${retry ? '<button type="button" class="btn light" data-action="retry-import-runtimes">Retry runtime lookup</button>' : ""}${importMissingList()}`;
  updateDriveControls();
}

function renderStats() {
  const lists = currentLibraryLists();
  if (!lists) return;
  const groups = groupShowsByGenre(library);
  const statuses = groupShowsByStatus(library);
  const now = new Date();
  const today = statsDateKey(now);
  const date = statsDate || now;
  const year = date.getFullYear();
  const month = date.getMonth();
  const monthly = statsMode === "month";
  const { periods, undated } = lists.totals;
  const total = key => periods.get(key) || emptyWatchTotal;
  const all = total("all");
  const selected = statsDateKey(date);
  const currentPeriod = year === now.getFullYear() && (!monthly || month === now.getMonth());
  const heading = monthly ? statsMonthYear.format(date) : year;
  const periodSummary = statsSummary(total(monthly ? selected.slice(0, -3) : String(year)));
  const period = monthly ? "month" : "year";
  const control = (step, direction, symbol) => `<button type="button" data-action="stats-period" data-step="${step}" aria-label="${direction} ${period}" ${step > 0 && currentPeriod ? "disabled" : ""}>${symbol}</button>`;
  let chart;
  if (monthly) {
    chart = `<div class="heat-weekdays" aria-hidden="true">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(d => `<span>${d}</span>`).join("")}</div>
      ${statsMonthGrid(year, month, periods, today, date.getDate())}
      <p class="heat-detail" aria-live="polite"><strong>${statsDayName.format(date)}</strong> ${statsSummary(total(selected))}</p>`;
  } else {
    chart = statsYearGrid(year, periods, today);
  }
  const notes = [];
  if (!all.episodes) notes.push("Mark an episode watched to start tracking your time.");
  if (undated) notes.push(`${episodeCount(undated)} ${undated === 1 ? "has" : "have"} no watch date and ${undated === 1 ? "appears" : "appear"} only in All time.`);
  if (all.missingRuntime) notes.push(`Watch time excludes ${episodeCount(all.missingRuntime)} with no listed runtime.`);
  const [medium, high, peak] = (monthly ? dailyHeat : monthlyHeat).map(durationText);
  const scale = [["none", "0h"], ["low", `<${medium}`], ["medium", `${medium}+`], ["high", `${high}+`], ["peak", `${peak}+`]];
  if (all.missingRuntime) scale.push(["unknown", "Unknown"]);
  main.innerHTML = `<section class="library stats"><div class="library-heading"><h1>Stats</h1></div>
    <dl class="stats-totals">${watchCounter("All time", all)}${watchCounter("This month", total(today.slice(0, -3)))}${watchCounter("This year", total(String(now.getFullYear())))}</dl>
    ${notes.length ? `<p class="stats-note">${notes.join(" ")}</p>` : ""}
    <dl class="stats-counts" aria-label="Library totals">
      <div><dt>Shows in library</dt><dd>${Object.keys(library).length.toLocaleString()}</dd></div>
      <div><dt>Episodes watched</dt><dd>${all.episodes.toLocaleString()}</dd></div>
    </dl>
    <dl class="stats-counts" aria-label="Shows by watch status">
      ${Array.from(statuses, ([name, entries]) => `<div><dt><button type="button" data-action="stats-shows" data-group="status" data-name="${name}" aria-label="${name}, ${showCount(entries.length)}" aria-haspopup="dialog" aria-controls="stats-shows">${name}</button></dt><dd>${entries.length.toLocaleString()}</dd></div>`).join("")}
    </dl>
    <section class="activity" aria-labelledby="activity-heading">
      <div class="activity-head"><h2 id="activity-heading">Watch activity</h2><div class="stats-modes" role="group" aria-label="Calendar view">${["month", "year"].map(mode => `<button type="button" id="stats-${mode}" data-action="stats-period" data-mode="${mode}" aria-pressed="${mode === statsMode}">${mode === "month" ? "Month" : "Year"}</button>`).join("")}</div></div>
      <div class="heat-panel"><div class="heat-period"><div><h3>${heading}</h3><p>${periodSummary}</p></div><div class="heat-pager">${control(-1, "Previous", "‹")}${control(1, "Next", "›")}</div></div>
      ${chart}<div class="heat-legend" role="group" aria-label="${monthly ? "Daily" : "Monthly"} watch time">${scale.map(([level, label]) => `<span><i data-heat="${level}"></i>${esc(label)}</span>`).join("")}</div></div>
    </section>
    <section class="stats-genres" aria-labelledby="genres-heading"><h2 id="genres-heading">Shows by genre</h2>${statsGenreList(groups)}</section>
    <div class="stats-import"></div><p id="backup-status" role="status">${esc(backupStatus)}</p>
    <section class="drive-backup" aria-labelledby="drive-heading"><h2 id="drive-heading">Google Drive</h2>
      <p>Save a private backup, or restore it to merge with this device’s watch history.</p>
      <button type="button" id="drive-check" data-action="drive-check" title="Check the last save in Google Drive" disabled>Check last save</button>
      <div class="backup-actions"><button type="button" class="btn light" id="drive-save" data-action="drive-save" disabled>Save to Google Drive</button>
        <button type="button" class="btn light" id="drive-restore" data-action="drive-restore" disabled>Restore from Google Drive</button></div>
      <p id="drive-auto-state" role="status"></p>
      <div class="backup-actions"><button type="button" class="btn light" id="drive-auto" data-action="drive-auto" hidden>Turn on auto-save</button>
        <button type="button" class="btn light" id="drive-auto-fix" data-action="drive-auto-fix" hidden>Reconnect Google Drive</button></div>
      ${androidDriveOrigin && !androidDrive ? '<a class="btn light" href="https://minegiammi.altervista.org/suggestv/#stats">Open Suggestv in browser</a>' : ""}
      <button type="button" class="btn light" id="drive-retry" data-action="drive-retry" hidden>Retry Google sign-in</button>
      <p id="drive-status" role="status"></p>
    </section></section>`;
  renderImportActivity();
  if (revealImport) {
    revealImport = false;
    $(".stats-import").scrollIntoView({ block: "center" });
  }
  if (statsShowsDialog.open) renderStatsShows(statsShowsDialog.dataset.group === "status" ? statuses : groups);
}
