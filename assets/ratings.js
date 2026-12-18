const imdbCachePrefix = "suggestv.imdb.";
const imdbScores = new Map();
const pendingRatings = new Set();
const unratedToday = new Map();

function imdbScore(raw) {
  const score = typeof raw === "string" || typeof raw === "number" ? Number(raw) : NaN;
  return score >= 1 && score <= 10 ? score : null;
}

function knownImdbScore(show) {
  const id = show?.imdbId;
  if (!/^tt\d+$/.test(id)) return null;
  if (show.id === id) return imdbScore(show.imdbRating);
  if (!imdbScores.has(id)) {
    let score;
    try { score = imdbScore(localStorage.getItem(imdbCachePrefix + id)); } catch { /* Use the show record offline. */ }
    imdbScores.set(id, score || null);
  }
  return imdbScores.get(id) || rememberImdbScore(id, show.imdbRating);
}

function rememberImdbScore(id, raw) {
  const score = imdbScore(raw);
  if (score && imdbScores.get(id) !== score) {
    imdbScores.set(id, score);
    try { localStorage.setItem(imdbCachePrefix + id, String(score)); } catch { /* Keep the score for this session. */ }
  }
  return score;
}

function ratingText(show) {
  const score = knownImdbScore(show);
  return score ? `IMDb ${score.toFixed(1)}/10` : "";
}

function ratingLabel(show) {
  const key = /^tt\d+$/.test(show.imdbId) ? show.imdbId : show.id;
  return `<span class="imdb-rating" data-rating-for="${esc(key)}">${ratingText(show)}</span>`;
}

// Update the search result underneath the detail dialog as well as matching Discover cards.
function updateRatingLabels(imdbId, showId) {
  let selector = imdbId ? `[data-rating-for="${CSS.escape(imdbId)}"]` : "[data-rating-for]";
  if (showId != null) selector += `, [data-rating-for="${CSS.escape(String(showId))}"]`;
  for (const label of document.querySelectorAll(selector)) {
    const key = label.dataset.ratingFor;
    const show = imdbId ? { imdbId } : key.startsWith("tt") ? { imdbId: key } : shows.get(Number(key));
    if (show?.imdbId) label.dataset.ratingFor = show.imdbId;
    const text = ratingText(show);
    if (label.textContent !== text) label.textContent = text;
  }
}

async function loadDetailRating(show) {
  const id = show?.imdbId;
  const today = statsDateKey(new Date());
  if (!/^tt\d+$/.test(id) || knownImdbScore(show) || pendingRatings.has(id) || unratedToday.get(id) === today) return;
  pendingRatings.add(id);
  try {
    const response = await fetch(`https://v3-cinemeta.strem.io/meta/series/${id}.json`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return;
    const { meta } = await response.json();
    if (meta?.id !== id || meta.type !== "series") return;
    const score = rememberImdbScore(id, meta.imdbRating);
    if (!score) {
      unratedToday.set(id, today);
      return;
    }
    if (library[show.id]?.show.imdbId === id) {
      updateLibrary(next => {
        const tracked = next[show.id]?.show;
        if (tracked?.imdbId !== id || tracked.imdbRating === score) return false;
        tracked.imdbRating = score;
      });
    }
    updateRatingLabels(id, show.id);
  } catch { /* Episodes remain usable when a rating lookup is unavailable. */ }
  finally { pendingRatings.delete(id); }
}

window.addEventListener("storage", event => {
  if (event.key === null) {
    imdbScores.clear();
    updateRatingLabels();
  } else if (event.key.startsWith(imdbCachePrefix)) {
    const id = event.key.slice(imdbCachePrefix.length);
    imdbScores.delete(id);
    updateRatingLabels(id);
  }
});
