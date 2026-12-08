/* ==========================================================================
   PQB X Tracker — Client Application (Vanilla JS, no dependencies)
   Reads only same-origin relative data/feed.json.
   All feed strings are treated as untrusted: DOM is built solely with
   createElement / textContent (never innerHTML), and links are restricted
   to http:// and https:// URLs.
   ========================================================================== */

(function () {
  "use strict";

  var THEME_STORAGE_KEY = "pqb-x-tracker-theme";
  var MIN_ENGAGEMENT_STORAGE_KEY = "pqb-x-tracker-min-engagement";
  var MIN_ENGAGEMENT_PRESETS = [0, 5, 25, 100];
  var DEFAULT_MIN_ENGAGEMENT = 5;
  var STALE_THRESHOLD_MS = 3 * 60 * 60 * 1000; // 3 hours
  var RELATIVE_REFRESH_MS = 60 * 1000; // 1 minute

  var numberFormatter =
    typeof Intl !== "undefined" && Intl.NumberFormat
      ? new Intl.NumberFormat()
      : null;

  var dateTimeFormatter = null;
  if (typeof Intl !== "undefined" && Intl.DateTimeFormat) {
    try {
      dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
    } catch (e) {
      dateTimeFormatter = null;
    }
  }

  // Application state
  var state = {
    sample: false,
    updatedAtRaw: "",
    updatedAtMs: NaN,
    queryNotes: "",
    posts: [],
    news: [],
    allTags: [], // Array of { tag: string, count: number }
    selectedTags: new Set(),
    searchQuery: "",
    sortMode: "newest", // "newest" | "engaged"
    minEngagement: DEFAULT_MIN_ENGAGEMENT, // 0 | 5 | 25 | 100
  };

  // Cached DOM references (matching IDs in site/index.html)
  var dom = {
    mainContent: document.getElementById("main-content"),
    lastUpdatedValue: document.getElementById("last-updated-value"),
    staleBadge: document.getElementById("stale-badge"),
    themeToggle: document.getElementById("theme-toggle"),
    sampleBanner: document.getElementById("sample-banner"),
    errorPanel: document.getElementById("error-panel"),
    errorHeading: document.getElementById("error-heading"),
    errorMessage: document.getElementById("error-message"),
    errorDetail: document.getElementById("error-detail"),
    retryButton: document.getElementById("retry-button"),
    loadingPanel: document.getElementById("loading-panel"),
    feedApp: document.getElementById("feed-app"),
    queryNotesBox: document.getElementById("query-notes-box"),
    queryNotesText: document.getElementById("query-notes-text"),
    searchInput: document.getElementById("search-input"),
    clearSearchButton: document.getElementById("clear-search-button"),
    sortNewest: document.getElementById("sort-newest"),
    sortEngaged: document.getElementById("sort-engaged"),
    minEngagementButtons: document.querySelectorAll(
      "#min-engagement-group [data-min-engagement]"
    ),
    tagFilterWrap: document.getElementById("tag-filter-wrap"),
    clearTagsButton: document.getElementById("clear-tags-button"),
    tagChips: document.getElementById("tag-chips"),
    resultCount: document.getElementById("result-count"),
    resetAllButton: document.getElementById("reset-all-button"),
    postsCountBadge: document.getElementById("posts-count-badge"),
    postsList: document.getElementById("posts-list"),
    postsEmpty: document.getElementById("posts-empty"),
    postsEmptyMessage: document.getElementById("posts-empty-message"),
    postsEmptyReset: document.getElementById("posts-empty-reset"),
    newsCountBadge: document.getElementById("news-count-badge"),
    newsList: document.getElementById("news-list"),
    newsEmpty: document.getElementById("news-empty"),
    newsEmptyMessage: document.getElementById("news-empty-message"),
  };

  /* ------------------------------------------------------------------------
     Utility helpers
     ------------------------------------------------------------------------ */

  function clearElement(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function formatNumber(n) {
    return numberFormatter ? numberFormatter.format(n) : String(n);
  }

  function toNonNegativeInt(value) {
    if (typeof value !== "number" || !isFinite(value) || value < 0) {
      return 0;
    }
    return Math.floor(value);
  }

  function parseIsoTime(value) {
    if (typeof value !== "string" || value.trim() === "") {
      return NaN;
    }
    return Date.parse(value);
  }

  function formatAbsoluteTime(ms) {
    var date = new Date(ms);
    if (dateTimeFormatter) {
      return dateTimeFormatter.format(date);
    }
    return date.toLocaleString();
  }

  function formatRelativeTime(ms, nowMs) {
    var diffSec = Math.round((nowMs - ms) / 1000);
    var isFuture = diffSec < 0;
    var absSec = Math.abs(diffSec);

    if (absSec < 45) {
      return "just now";
    }

    var value;
    var unit;
    if (absSec < 3600) {
      value = Math.max(1, Math.round(absSec / 60));
      unit = "min";
    } else if (absSec < 86400) {
      value = Math.round(absSec / 3600);
      unit = value === 1 ? "hour" : "hours";
    } else if (absSec < 30 * 86400) {
      value = Math.round(absSec / 86400);
      unit = value === 1 ? "day" : "days";
    } else if (absSec < 365 * 86400) {
      value = Math.max(1, Math.round(absSec / (30 * 86400)));
      unit = value === 1 ? "month" : "months";
    } else {
      value = Math.max(1, Math.round(absSec / (365 * 86400)));
      unit = value === 1 ? "year" : "years";
    }

    return isFuture ? "in " + value + " " + unit : value + " " + unit + " ago";
  }

  function formatPostTimeText(ms, nowMs) {
    return formatRelativeTime(ms, nowMs) + " \u00b7 " + formatAbsoluteTime(ms);
  }

  function formatNewsTimeText(ms, nowMs) {
    return formatAbsoluteTime(ms) + " (" + formatRelativeTime(ms, nowMs) + ")";
  }

  /**
   * Allow only explicit http:// or https:// URLs so javascript:, data:, or
   * malformed URLs from untrusted feed data can never become active links.
   */
  function isSafeHttpUrl(rawUrl) {
    if (typeof rawUrl !== "string") {
      return false;
    }
    var trimmed = rawUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      return false;
    }
    try {
      var parsed = new URL(trimmed);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch (e) {
      return false;
    }
  }

  function pluralize(count, singular, plural) {
    return count === 1 ? singular : plural;
  }

  /* ------------------------------------------------------------------------
     Theme management (prefers-color-scheme default + localStorage override)
     ------------------------------------------------------------------------ */

  function getSavedTheme() {
    try {
      var saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === "dark" || saved === "light") {
        return saved;
      }
    } catch (e) {
      // Ignore storage access errors.
    }
    return null;
  }

  function saveTheme(theme) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch (e) {
      // Ignore storage access errors.
    }
  }

  function getSystemTheme() {
    return window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    if (dom.themeToggle) {
      dom.themeToggle.setAttribute(
        "aria-pressed",
        theme === "dark" ? "true" : "false"
      );
    }
  }

  function initTheme() {
    var initial = getSavedTheme() || getSystemTheme();
    applyTheme(initial);

    if (dom.themeToggle) {
      dom.themeToggle.addEventListener("click", function () {
        var current =
          document.documentElement.getAttribute("data-theme") === "dark"
            ? "dark"
            : "light";
        var next = current === "dark" ? "light" : "dark";
        saveTheme(next);
        applyTheme(next);
      });
    }

    // Follow OS theme changes if the user has not chosen an explicit override.
    if (window.matchMedia) {
      var mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
      var handleSystemChange = function (event) {
        if (!getSavedTheme()) {
          applyTheme(event.matches ? "dark" : "light");
        }
      };
      if (typeof mediaQuery.addEventListener === "function") {
        mediaQuery.addEventListener("change", handleSystemChange);
      } else if (typeof mediaQuery.addListener === "function") {
        mediaQuery.addListener(handleSystemChange);
      }
    }
  }

  /* ------------------------------------------------------------------------
     Minimum engagement threshold (URL ?min= > localStorage > default 5)
     ------------------------------------------------------------------------ */

  function parseMinEngagement(raw) {
    if (typeof raw !== "string") {
      return null;
    }
    var trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }
    // Reject leading zeros such as "05" while still accepting "0".
    if (trimmed.length > 1 && trimmed.charAt(0) === "0") {
      return null;
    }
    var num = Number(trimmed);
    for (var i = 0; i < MIN_ENGAGEMENT_PRESETS.length; i++) {
      if (MIN_ENGAGEMENT_PRESETS[i] === num) {
        return num;
      }
    }
    return null;
  }

  function getUrlMinEngagement() {
    try {
      var params = new URLSearchParams(window.location.search);
      if (!params.has("min")) {
        return null;
      }
      return parseMinEngagement(params.get("min"));
    } catch (e) {
      return null;
    }
  }

  function getSavedMinEngagement() {
    try {
      var saved = window.localStorage.getItem(MIN_ENGAGEMENT_STORAGE_KEY);
      return parseMinEngagement(saved);
    } catch (e) {
      // Ignore storage access errors (e.g. private browsing restrictions).
      return null;
    }
  }

  function saveMinEngagement(threshold) {
    try {
      window.localStorage.setItem(MIN_ENGAGEMENT_STORAGE_KEY, String(threshold));
    } catch (e) {
      // Ignore storage access errors.
    }
  }

  function resolveInitialMinEngagement() {
    var fromUrl = getUrlMinEngagement();
    if (fromUrl !== null) {
      return fromUrl;
    }
    var fromStorage = getSavedMinEngagement();
    if (fromStorage !== null) {
      return fromStorage;
    }
    return DEFAULT_MIN_ENGAGEMENT;
  }

  /**
   * Reflect the chosen minimum engagement threshold in the URL without
   * adding a history entry, preserving other query parameters and the hash.
   * Removes ?min when set to the default threshold (5) to keep URLs clean.
   */
  function updateUrlMinEngagement(threshold) {
    if (
      !window.history ||
      typeof window.history.replaceState !== "function"
    ) {
      return;
    }
    try {
      var url = new URL(window.location.href);
      if (threshold === DEFAULT_MIN_ENGAGEMENT) {
        url.searchParams.delete("min");
      } else {
        url.searchParams.set("min", String(threshold));
      }
      var nextUrl = url.pathname + url.search + url.hash;
      var currentUrl =
        window.location.pathname +
        window.location.search +
        window.location.hash;
      if (nextUrl !== currentUrl) {
        window.history.replaceState(window.history.state, "", nextUrl);
      }
    } catch (e) {
      // Ignore History API errors (e.g. opaque origins).
    }
  }

  function syncMinEngagementButtons() {
    for (var i = 0; i < dom.minEngagementButtons.length; i++) {
      var btn = dom.minEngagementButtons[i];
      var value = parseMinEngagement(btn.getAttribute("data-min-engagement"));
      btn.setAttribute(
        "aria-pressed",
        value === state.minEngagement ? "true" : "false"
      );
    }
  }

  function setMinEngagement(threshold) {
    var changed = state.minEngagement !== threshold;
    state.minEngagement = threshold;
    saveMinEngagement(threshold);
    updateUrlMinEngagement(threshold);
    if (changed) {
      renderAll();
    } else {
      syncMinEngagementButtons();
    }
  }

  function initMinEngagement() {
    state.minEngagement = resolveInitialMinEngagement();
    syncMinEngagementButtons();

    window.addEventListener("popstate", function () {
      var nextMin = resolveInitialMinEngagement();
      if (nextMin !== state.minEngagement) {
        state.minEngagement = nextMin;
        if (!dom.feedApp.hidden) {
          renderAll();
        } else {
          syncMinEngagementButtons();
        }
      }
    });
  }

  /* ------------------------------------------------------------------------
     Feed normalization & validation
     ------------------------------------------------------------------------ */

  function normalizePost(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return null;
    }

    var id =
      typeof raw.id === "string"
        ? raw.id
        : typeof raw.id === "number" && isFinite(raw.id)
          ? String(raw.id)
          : "";

    var authorHandle =
      typeof raw.author_handle === "string"
        ? raw.author_handle.trim().replace(/^@+/, "")
        : "";
    var authorName =
      typeof raw.author_name === "string" ? raw.author_name.trim() : "";

    var createdAt = typeof raw.created_at === "string" ? raw.created_at : "";
    var createdMs = parseIsoTime(createdAt);

    var likes = toNonNegativeInt(raw.likes);
    var reposts = toNonNegativeInt(raw.reposts);
    var replies = toNonNegativeInt(raw.replies);
    var quotes = toNonNegativeInt(raw.quotes);

    // Engagement score formula from DATA.md
    var score = likes + 2 * reposts + 2 * quotes + replies;

    var tags = [];
    var seenTags = new Set();
    if (Array.isArray(raw.topic_tags)) {
      for (var i = 0; i < raw.topic_tags.length; i++) {
        var t = raw.topic_tags[i];
        if (typeof t === "string") {
          var trimmedTag = t.trim();
          if (trimmedTag && !seenTags.has(trimmedTag)) {
            seenTags.add(trimmedTag);
            tags.push(trimmedTag);
          }
        }
      }
    }

    return {
      id: id,
      url: typeof raw.url === "string" ? raw.url.trim() : "",
      author_handle: authorHandle,
      author_name: authorName,
      created_at: createdAt,
      createdMs: createdMs,
      text: typeof raw.text === "string" ? raw.text : "",
      likes: likes,
      reposts: reposts,
      replies: replies,
      quotes: quotes,
      score: score,
      topic_tags: tags,
    };
  }

  function normalizeNewsItem(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return null;
    }

    var title =
      typeof raw.title === "string" && raw.title.trim()
        ? raw.title.trim()
        : "Untitled article";
    var publishedAt =
      typeof raw.published_at === "string" ? raw.published_at : "";

    return {
      title: title,
      url: typeof raw.url === "string" ? raw.url.trim() : "",
      source: typeof raw.source === "string" ? raw.source.trim() : "",
      published_at: publishedAt,
      publishedMs: parseIsoTime(publishedAt),
      summary: typeof raw.summary === "string" ? raw.summary.trim() : "",
    };
  }

  function buildTagSummary(posts) {
    var counts = new Map();
    for (var i = 0; i < posts.length; i++) {
      var tags = posts[i].topic_tags;
      for (var j = 0; j < tags.length; j++) {
        var tag = tags[j];
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }

    var list = [];
    counts.forEach(function (count, tag) {
      list.push({ tag: tag, count: count });
    });

    list.sort(function (a, b) {
      if (b.count !== a.count) {
        return b.count - a.count;
      }
      return a.tag.localeCompare(b.tag, undefined, { sensitivity: "base" });
    });

    return list;
  }

  /* ------------------------------------------------------------------------
     Filtering & sorting
     ------------------------------------------------------------------------ */

  function compareTimestampsDesc(aMs, bMs) {
    var aValid = !isNaN(aMs);
    var bValid = !isNaN(bMs);
    if (aValid && bValid && aMs !== bMs) {
      return bMs - aMs;
    }
    if (aValid !== bValid) {
      return aValid ? -1 : 1;
    }
    return 0;
  }

  function compareIdsDesc(aId, bId) {
    if (
      typeof BigInt === "function" &&
      /^\d+$/.test(aId) &&
      /^\d+$/.test(bId)
    ) {
      try {
        var aBig = BigInt(aId);
        var bBig = BigInt(bId);
        if (bBig > aBig) {
          return 1;
        }
        if (bBig < aBig) {
          return -1;
        }
        return 0;
      } catch (e) {
        // Fall through to string comparison.
      }
    }
    return bId.localeCompare(aId);
  }

  function postMatchesSearch(post, query) {
    if (!query) {
      return true;
    }
    if (post.text.toLowerCase().indexOf(query) !== -1) {
      return true;
    }
    if (post.author_name.toLowerCase().indexOf(query) !== -1) {
      return true;
    }
    if (post.author_handle.toLowerCase().indexOf(query) !== -1) {
      return true;
    }
    if (("@" + post.author_handle).toLowerCase().indexOf(query) !== -1) {
      return true;
    }
    for (var i = 0; i < post.topic_tags.length; i++) {
      if (post.topic_tags[i].toLowerCase().indexOf(query) !== -1) {
        return true;
      }
    }
    return false;
  }

  function postMatchesTags(post) {
    if (state.selectedTags.size === 0) {
      return true;
    }
    // Multi-select behaves as OR across selected topic tags.
    for (var i = 0; i < post.topic_tags.length; i++) {
      if (state.selectedTags.has(post.topic_tags[i])) {
        return true;
      }
    }
    return false;
  }

  function newsMatchesSearch(item, query) {
    if (!query) {
      return true;
    }
    return (
      item.title.toLowerCase().indexOf(query) !== -1 ||
      item.source.toLowerCase().indexOf(query) !== -1 ||
      item.summary.toLowerCase().indexOf(query) !== -1
    );
  }

  function getFilteredSortedPosts() {
    var query = state.searchQuery.trim().toLowerCase();
    var filtered = state.posts.filter(function (post) {
      return (
        post.score >= state.minEngagement &&
        postMatchesTags(post) &&
        postMatchesSearch(post, query)
      );
    });

    filtered.sort(function (a, b) {
      if (state.sortMode === "engaged") {
        if (b.score !== a.score) {
          return b.score - a.score;
        }
        var timeCmp = compareTimestampsDesc(a.createdMs, b.createdMs);
        if (timeCmp !== 0) {
          return timeCmp;
        }
      } else {
        var newestCmp = compareTimestampsDesc(a.createdMs, b.createdMs);
        if (newestCmp !== 0) {
          return newestCmp;
        }
        if (b.score !== a.score) {
          return b.score - a.score;
        }
      }
      return compareIdsDesc(a.id, b.id);
    });

    return filtered;
  }

  function getFilteredSortedNews() {
    var query = state.searchQuery.trim().toLowerCase();
    var filtered = state.news.filter(function (item) {
      return newsMatchesSearch(item, query);
    });

    filtered.sort(function (a, b) {
      var timeCmp = compareTimestampsDesc(a.publishedMs, b.publishedMs);
      if (timeCmp !== 0) {
        return timeCmp;
      }
      return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
    });

    return filtered;
  }

  /* ------------------------------------------------------------------------
     Rendering (createElement + textContent only)
     ------------------------------------------------------------------------ */

  function renderLastUpdated(nowMs) {
    var currentMs = typeof nowMs === "number" ? nowMs : Date.now();

    if (isNaN(state.updatedAtMs)) {
      clearElement(dom.lastUpdatedValue);
      dom.lastUpdatedValue.textContent = "Unknown";
      dom.staleBadge.hidden = true;
      return;
    }

    var nextText =
      formatAbsoluteTime(state.updatedAtMs) +
      " (" +
      formatRelativeTime(state.updatedAtMs, currentMs) +
      ")";

    var existingTime = dom.lastUpdatedValue.querySelector("time");
    if (existingTime) {
      existingTime.setAttribute("datetime", state.updatedAtRaw);
      if (existingTime.textContent !== nextText) {
        existingTime.textContent = nextText;
      }
    } else {
      clearElement(dom.lastUpdatedValue);
      var timeEl = document.createElement("time");
      timeEl.setAttribute("datetime", state.updatedAtRaw);
      timeEl.textContent = nextText;
      dom.lastUpdatedValue.appendChild(timeEl);
    }

    var isStale = currentMs - state.updatedAtMs > STALE_THRESHOLD_MS;
    dom.staleBadge.hidden = !isStale;
  }

  /**
   * Update relative timestamps across the header, post cards, and news cards
   * in place so focus, selection, and scroll position are preserved.
   */
  function refreshRelativeTimes() {
    var nowMs = Date.now();

    if (!isNaN(state.updatedAtMs)) {
      renderLastUpdated(nowMs);
    }

    var timeNodes = dom.feedApp.querySelectorAll("time[data-timestamp-ms]");
    for (var i = 0; i < timeNodes.length; i++) {
      var el = timeNodes[i];
      var ms = Number(el.getAttribute("data-timestamp-ms"));
      if (isNaN(ms)) {
        continue;
      }
      var nextText =
        el.getAttribute("data-time-format") === "relative-first"
          ? formatPostTimeText(ms, nowMs)
          : formatNewsTimeText(ms, nowMs);
      if (el.textContent !== nextText) {
        el.textContent = nextText;
      }
    }
  }

  function renderTagChips() {
    clearElement(dom.tagChips);

    if (state.allTags.length === 0) {
      dom.tagFilterWrap.hidden = true;
      return;
    }

    dom.tagFilterWrap.hidden = false;
    var frag = document.createDocumentFragment();

    for (var i = 0; i < state.allTags.length; i++) {
      (function (entry) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tag-chip";
        btn.setAttribute("data-tag", entry.tag);
        var isSelected = state.selectedTags.has(entry.tag);
        btn.setAttribute("aria-pressed", isSelected ? "true" : "false");

        var labelSpan = document.createElement("span");
        labelSpan.textContent = entry.tag;
        btn.appendChild(labelSpan);

        var countSpan = document.createElement("span");
        countSpan.className = "tag-chip-count";
        countSpan.setAttribute("aria-hidden", "true");
        countSpan.textContent = "(" + formatNumber(entry.count) + ")";
        btn.appendChild(countSpan);

        var srCount = document.createElement("span");
        srCount.className = "sr-only";
        srCount.textContent =
          ", " +
          formatNumber(entry.count) +
          " " +
          pluralize(entry.count, "post", "posts");
        btn.appendChild(srCount);

        btn.addEventListener("click", function () {
          if (state.selectedTags.has(entry.tag)) {
            state.selectedTags.delete(entry.tag);
          } else {
            state.selectedTags.add(entry.tag);
          }
          renderAll();
        });

        frag.appendChild(btn);
      })(state.allTags[i]);
    }

    dom.tagChips.appendChild(frag);
    dom.clearTagsButton.disabled = state.selectedTags.size === 0;
  }

  /**
   * Update tag chip aria-pressed states in place so keyboard focus is
   * preserved when toggling chips with Enter or Space.
   */
  function syncTagChipStates() {
    var buttons = dom.tagChips.querySelectorAll(".tag-chip");
    for (var i = 0; i < buttons.length; i++) {
      var tag = buttons[i].getAttribute("data-tag");
      buttons[i].setAttribute(
        "aria-pressed",
        state.selectedTags.has(tag) ? "true" : "false"
      );
    }
    dom.clearTagsButton.disabled = state.selectedTags.size === 0;
  }

  function createMetricItem(value, singular, plural) {
    var li = document.createElement("li");
    li.className = "post-metric";
    var unit = pluralize(value, singular, plural);
    var formatted = formatNumber(value);

    var valSpan = document.createElement("span");
    valSpan.className = "post-metric-value";
    valSpan.textContent = formatted;
    li.appendChild(valSpan);

    li.appendChild(document.createTextNode(" "));

    var labelSpan = document.createElement("span");
    labelSpan.textContent = unit;
    li.appendChild(labelSpan);

    return li;
  }

  function createPostCard(post, nowMs) {
    var article = document.createElement("article");
    article.className = "post-card";

    // Header: author + timestamp
    var header = document.createElement("div");
    header.className = "post-header";

    var authorDiv = document.createElement("div");
    authorDiv.className = "post-author";

    var displayName =
      post.author_name || (post.author_handle ? "@" + post.author_handle : "Unknown author");
    var nameSpan = document.createElement("span");
    nameSpan.className = "post-author-name";
    nameSpan.textContent = displayName;
    authorDiv.appendChild(nameSpan);

    if (post.author_handle) {
      var handleSpan = document.createElement("span");
      handleSpan.className = "post-author-handle";
      handleSpan.textContent = "@" + post.author_handle;
      authorDiv.appendChild(handleSpan);
    }
    header.appendChild(authorDiv);

    if (!isNaN(post.createdMs)) {
      var timeEl = document.createElement("time");
      timeEl.className = "post-time";
      timeEl.setAttribute("datetime", post.created_at);
      timeEl.setAttribute("data-timestamp-ms", String(post.createdMs));
      timeEl.setAttribute("data-time-format", "relative-first");
      timeEl.textContent = formatPostTimeText(post.createdMs, nowMs);
      header.appendChild(timeEl);
    }

    article.appendChild(header);

    // Body text
    if (post.text) {
      var textP = document.createElement("p");
      textP.className = "post-text";
      textP.textContent = post.text;
      article.appendChild(textP);
    }

    // Topic tag badges
    if (post.topic_tags.length > 0) {
      var tagsUl = document.createElement("ul");
      tagsUl.className = "post-tags";
      tagsUl.setAttribute("aria-label", "Topic tags");

      for (var i = 0; i < post.topic_tags.length; i++) {
        var tagLi = document.createElement("li");
        var badge = document.createElement("span");
        badge.className = "post-tag-badge";
        badge.textContent = post.topic_tags[i];
        tagLi.appendChild(badge);
        tagsUl.appendChild(tagLi);
      }

      article.appendChild(tagsUl);
    }

    // Footer: engagement counts, engagement score badge, and View on X link
    var footer = document.createElement("div");
    footer.className = "post-footer";

    var engagementWrap = document.createElement("div");
    engagementWrap.className = "post-engagement";

    var metricsUl = document.createElement("ul");
    metricsUl.className = "post-metrics";
    metricsUl.setAttribute("aria-label", "Engagement counts");
    metricsUl.appendChild(createMetricItem(post.likes, "like", "likes"));
    metricsUl.appendChild(createMetricItem(post.reposts, "repost", "reposts"));
    metricsUl.appendChild(createMetricItem(post.replies, "reply", "replies"));
    metricsUl.appendChild(createMetricItem(post.quotes, "quote", "quotes"));
    engagementWrap.appendChild(metricsUl);

    var formattedScore = formatNumber(post.score);
    var scoreBadge = document.createElement("span");
    scoreBadge.className = "post-score-badge";

    var scoreVisual = document.createElement("span");
    scoreVisual.setAttribute("aria-hidden", "true");
    scoreVisual.textContent = "Score " + formattedScore;
    scoreBadge.appendChild(scoreVisual);

    var scoreSr = document.createElement("span");
    scoreSr.className = "sr-only";
    scoreSr.textContent = "Engagement score: " + formattedScore;
    scoreBadge.appendChild(scoreSr);

    engagementWrap.appendChild(scoreBadge);
    footer.appendChild(engagementWrap);

    if (isSafeHttpUrl(post.url)) {
      var link = document.createElement("a");
      link.className = "post-x-link";
      link.href = post.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.appendChild(document.createTextNode("View on X"));

      var srContext = document.createElement("span");
      srContext.className = "sr-only";
      srContext.textContent =
        ": post by " + displayName + " (opens in a new tab)";
      link.appendChild(srContext);

      var arrow = document.createElement("span");
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "\u2197";
      link.appendChild(arrow);

      footer.appendChild(link);
    }

    article.appendChild(footer);
    return article;
  }

  function createNewsCard(item, nowMs) {
    var article = document.createElement("article");
    article.className = "news-card";

    var heading = document.createElement("h3");
    heading.className = "news-title";

    if (isSafeHttpUrl(item.url)) {
      var link = document.createElement("a");
      link.className = "news-title-link";
      link.href = item.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = item.title;
      heading.appendChild(link);
    } else {
      var span = document.createElement("span");
      span.textContent = item.title;
      heading.appendChild(span);
    }

    article.appendChild(heading);

    if (item.source || !isNaN(item.publishedMs)) {
      var meta = document.createElement("div");
      meta.className = "news-meta";

      if (item.source) {
        var sourceSpan = document.createElement("span");
        sourceSpan.className = "news-source";
        sourceSpan.textContent = item.source;
        meta.appendChild(sourceSpan);
      }

      if (item.source && !isNaN(item.publishedMs)) {
        var sep = document.createElement("span");
        sep.setAttribute("aria-hidden", "true");
        sep.textContent = "·";
        meta.appendChild(sep);
      }

      if (!isNaN(item.publishedMs)) {
        var timeEl = document.createElement("time");
        timeEl.className = "news-time";
        timeEl.setAttribute("datetime", item.published_at);
        timeEl.setAttribute("data-timestamp-ms", String(item.publishedMs));
        timeEl.setAttribute("data-time-format", "absolute-first");
        timeEl.textContent = formatNewsTimeText(item.publishedMs, nowMs);
        meta.appendChild(timeEl);
      }

      article.appendChild(meta);
    }

    if (item.summary) {
      var summaryP = document.createElement("p");
      summaryP.className = "news-summary";
      summaryP.textContent = item.summary;
      article.appendChild(summaryP);
    }

    return article;
  }

  function renderAll() {
    var nowMs = Date.now();
    var hasActiveTags = state.selectedTags.size > 0;
    var hasActiveSearch = state.searchQuery.trim().length > 0;
    var hasCustomMinEngagement =
      state.minEngagement !== DEFAULT_MIN_ENGAGEMENT;
    var hasAnyFilter =
      hasActiveTags || hasActiveSearch || hasCustomMinEngagement;

    // Sync sort and min-engagement button pressed states
    dom.sortNewest.setAttribute(
      "aria-pressed",
      state.sortMode === "newest" ? "true" : "false"
    );
    dom.sortEngaged.setAttribute(
      "aria-pressed",
      state.sortMode === "engaged" ? "true" : "false"
    );
    syncMinEngagementButtons();

    // Sync clear / reset button visibility
    dom.clearSearchButton.hidden = state.searchQuery.length === 0;
    dom.resetAllButton.hidden = !hasAnyFilter;

    // Update tag chip pressed states in place without breaking keyboard focus
    syncTagChipStates();

    // Filter & sort posts and news
    var visiblePosts = getFilteredSortedPosts();
    var visibleNews = getFilteredSortedNews();

    // Accessible result count
    var postsSummary =
      formatNumber(visiblePosts.length) +
      " of " +
      formatNumber(state.posts.length) +
      " " +
      pluralize(state.posts.length, "post", "posts");
    var newsSummary =
      formatNumber(visibleNews.length) +
      " of " +
      formatNumber(state.news.length) +
      " " +
      pluralize(state.news.length, "news item", "news items");

    dom.resultCount.textContent =
      "Showing " + postsSummary + " and " + newsSummary + ".";
    dom.postsCountBadge.textContent =
      formatNumber(visiblePosts.length) + "/" + formatNumber(state.posts.length);
    dom.newsCountBadge.textContent =
      formatNumber(visibleNews.length) + "/" + formatNumber(state.news.length);

    // Render posts list or empty state
    clearElement(dom.postsList);
    if (visiblePosts.length === 0) {
      dom.postsEmpty.hidden = false;
      if (state.posts.length === 0) {
        dom.postsEmptyMessage.textContent = "No posts are in the feed yet.";
        dom.postsEmptyReset.hidden = true;
      } else {
        if (state.minEngagement > 0) {
          dom.postsEmptyMessage.textContent =
            "No posts match your current filters with a minimum engagement of " +
            formatNumber(state.minEngagement) +
            ".";
        } else {
          dom.postsEmptyMessage.textContent =
            "No posts match your current topic tags or search query.";
        }
        dom.postsEmptyReset.hidden = !hasAnyFilter;
      }
    } else {
      dom.postsEmpty.hidden = true;
      var postsFrag = document.createDocumentFragment();
      for (var i = 0; i < visiblePosts.length; i++) {
        postsFrag.appendChild(createPostCard(visiblePosts[i], nowMs));
      }
      dom.postsList.appendChild(postsFrag);
    }

    // Render news list or empty state
    clearElement(dom.newsList);
    if (visibleNews.length === 0) {
      dom.newsEmpty.hidden = false;
      if (state.news.length === 0) {
        dom.newsEmptyMessage.textContent = "No news items are in the feed yet.";
      } else {
        dom.newsEmptyMessage.textContent =
          "No news items match your search query.";
      }
    } else {
      dom.newsEmpty.hidden = true;
      var newsFrag = document.createDocumentFragment();
      for (var j = 0; j < visibleNews.length; j++) {
        newsFrag.appendChild(createNewsCard(visibleNews[j], nowMs));
      }
      dom.newsList.appendChild(newsFrag);
    }
  }

  /* ------------------------------------------------------------------------
     Feed fetching & error states
     ------------------------------------------------------------------------ */

  var isLoadingFeed = false;

  function createFeedError(message, detail) {
    var error = new Error(message);
    error.isFeedError = true;
    error.detail = detail || "";
    return error;
  }

  function showError(message, detail) {
    dom.loadingPanel.hidden = true;
    dom.feedApp.hidden = true;
    dom.sampleBanner.hidden = true;
    dom.errorMessage.textContent = message;
    if (detail) {
      dom.errorDetail.textContent = "Technical detail: " + detail;
      dom.errorDetail.hidden = false;
    } else {
      dom.errorDetail.textContent = "";
      dom.errorDetail.hidden = true;
    }
    dom.errorPanel.hidden = false;
    dom.lastUpdatedValue.textContent = "Unavailable";
    dom.staleBadge.hidden = true;
  }

  function applyFeedData(data) {
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      !Array.isArray(data.posts) ||
      !Array.isArray(data.news)
    ) {
      throw createFeedError(
        "The feed file is malformed and could not be displayed.",
        "Expected a JSON object with posts and news arrays."
      );
    }

    state.sample = data.sample === true;
    state.updatedAtRaw =
      typeof data.updated_at === "string" ? data.updated_at : "";
    state.updatedAtMs = parseIsoTime(state.updatedAtRaw);
    state.queryNotes =
      typeof data.query_notes === "string" ? data.query_notes.trim() : "";

    var posts = [];
    for (var i = 0; i < data.posts.length; i++) {
      var normalizedPost = normalizePost(data.posts[i]);
      if (normalizedPost) {
        posts.push(normalizedPost);
      }
    }
    state.posts = posts;

    var news = [];
    for (var j = 0; j < data.news.length; j++) {
      var normalizedNews = normalizeNewsItem(data.news[j]);
      if (normalizedNews) {
        news.push(normalizedNews);
      }
    }
    state.news = news;

    state.allTags = buildTagSummary(state.posts);

    // Prune any previously selected tags that no longer exist after a reload.
    var validTagSet = new Set(
      state.allTags.map(function (entry) {
        return entry.tag;
      })
    );
    state.selectedTags.forEach(function (tag) {
      if (!validTagSet.has(tag)) {
        state.selectedTags.delete(tag);
      }
    });

    // Update top-level banners and metadata
    dom.sampleBanner.hidden = !state.sample;

    if (state.queryNotes) {
      dom.queryNotesText.textContent = state.queryNotes;
      dom.queryNotesBox.hidden = false;
    } else {
      dom.queryNotesText.textContent = "";
      dom.queryNotesBox.hidden = true;
    }

    renderLastUpdated();
    renderTagChips();
    renderAll();

    dom.loadingPanel.hidden = true;
    dom.errorPanel.hidden = true;
    dom.feedApp.hidden = false;
  }

  function finishLoad(retrying, succeeded) {
    isLoadingFeed = false;
    dom.errorPanel.removeAttribute("aria-busy");
    dom.retryButton.removeAttribute("aria-disabled");
    dom.retryButton.textContent = "Retry";

    if (retrying) {
      if (succeeded && dom.mainContent) {
        dom.mainContent.focus();
      } else if (!succeeded && dom.errorHeading) {
        dom.errorHeading.focus();
      }
    }
  }

  function loadFeed(isRetry) {
    if (isLoadingFeed) {
      return;
    }
    isLoadingFeed = true;

    var retrying = Boolean(isRetry) || !dom.errorPanel.hidden;
    // Use aria-disabled instead of the disabled attribute so Chromium does
    // not drop focus from the Retry button onto <body> while retrying.
    if (retrying) {
      dom.errorPanel.hidden = false;
      dom.loadingPanel.hidden = true;
      dom.errorPanel.setAttribute("aria-busy", "true");
      dom.retryButton.setAttribute("aria-disabled", "true");
      dom.retryButton.textContent = "Retrying\u2026";
    } else {
      dom.errorPanel.hidden = true;
      dom.loadingPanel.hidden = false;
      dom.retryButton.setAttribute("aria-disabled", "true");
      dom.retryButton.textContent = "Retry";
    }

    var feedUrl = "data/feed.json?t=" + Date.now();

    fetch(feedUrl, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    })
      .catch(function (err) {
        // Only network failures from fetch() itself reject with a TypeError.
        if (err instanceof TypeError) {
          throw createFeedError(
            "Could not load the feed. Check your connection and try again.",
            err.message || ""
          );
        }
        throw err;
      })
      .then(function (response) {
        if (!response.ok) {
          throw createFeedError(
            "Could not load the feed. Please try again.",
            "HTTP " + response.status + " fetching data/feed.json"
          );
        }
        return response.text().catch(function (err) {
          throw createFeedError(
            "Could not load the feed. Check your connection and try again.",
            err && err.message ? err.message : ""
          );
        });
      })
      .then(function (rawText) {
        var parsed;
        try {
          parsed = JSON.parse(rawText);
        } catch (e) {
          throw createFeedError(
            "The feed file contains invalid JSON and could not be displayed.",
            e && e.message ? e.message : ""
          );
        }
        applyFeedData(parsed);
        finishLoad(retrying, true);
      })
      .catch(function (err) {
        var friendlyMessage;
        var technicalDetail = "";

        if (err && err.isFeedError) {
          friendlyMessage = err.message;
          technicalDetail = err.detail || "";
        } else {
          friendlyMessage =
            "Something went wrong while displaying the feed.";
          if (err && err.message) {
            technicalDetail = err.message;
          }
        }

        showError(friendlyMessage, technicalDetail);
        finishLoad(retrying, false);
      });
  }

  /* ------------------------------------------------------------------------
     Event wiring & startup
     ------------------------------------------------------------------------ */

  function resetAllFilters() {
    state.selectedTags.clear();
    state.searchQuery = "";
    dom.searchInput.value = "";
    state.minEngagement = DEFAULT_MIN_ENGAGEMENT;
    saveMinEngagement(DEFAULT_MIN_ENGAGEMENT);
    updateUrlMinEngagement(DEFAULT_MIN_ENGAGEMENT);
    renderAll();
    dom.searchInput.focus();
  }

  function initControls() {
    dom.searchInput.addEventListener("input", function () {
      state.searchQuery = dom.searchInput.value;
      renderAll();
    });

    dom.clearSearchButton.addEventListener("click", function () {
      state.searchQuery = "";
      dom.searchInput.value = "";
      renderAll();
      dom.searchInput.focus();
    });

    dom.sortNewest.addEventListener("click", function () {
      if (state.sortMode !== "newest") {
        state.sortMode = "newest";
        renderAll();
      }
    });

    dom.sortEngaged.addEventListener("click", function () {
      if (state.sortMode !== "engaged") {
        state.sortMode = "engaged";
        renderAll();
      }
    });

    for (var i = 0; i < dom.minEngagementButtons.length; i++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var threshold = parseMinEngagement(
            btn.getAttribute("data-min-engagement")
          );
          if (threshold !== null) {
            setMinEngagement(threshold);
          }
        });
      })(dom.minEngagementButtons[i]);
    }

    dom.clearTagsButton.addEventListener("click", function () {
      if (state.selectedTags.size > 0) {
        state.selectedTags.clear();
        renderAll();
        var firstChip = dom.tagChips.querySelector(".tag-chip");
        if (firstChip) {
          firstChip.focus();
        }
      }
    });

    dom.resetAllButton.addEventListener("click", resetAllFilters);
    dom.postsEmptyReset.addEventListener("click", resetAllFilters);
    dom.retryButton.addEventListener("click", function () {
      if (isLoadingFeed) {
        return;
      }
      loadFeed(true);
    });
  }

  function init() {
    initTheme();
    initMinEngagement();
    initControls();
    loadFeed(false);

    // Keep relative timestamps (header, post cards, news cards) and stale hint current.
    window.setInterval(function () {
      if (!dom.feedApp.hidden) {
        refreshRelativeTimes();
      }
    }, RELATIVE_REFRESH_MS);
  }

  init();
})();
