(function () {
  if (window.__nyaaSmartSearchLoaded) return;
  window.__nyaaSmartSearchLoaded = true;

  const S = window.SmartSearchShared;
  if (!S) return;

  let state = {
    enabledDomains: S.clone(S.DEFAULT_ENABLED_DOMAINS),
    disabledDomains: [],
    chips: [],
    favorites: [],
    history: [],
    tagStats: {},
    ignoredTags: [],
    nhLocalStorageSynced: false,
    blockLayout: S.clone(S.DEFAULT_BLOCK_LAYOUT),
    customSelectors: {},
    settings: { ...S.DEFAULT_SETTINGS },
    customTagDatabase: [],
    customDbLoaded: false,
    builtinTagDb: null,
    showAllSaved: false,
    showAllRecent: false,
    showAllFrequent: false,
    showLayoutModal: false,
    editingId: null,
    draftNewFav: null,
    addingChipInline: false,
    activeTabGroup: "top",
    pickingElement: false
  };

  let activeInput = null;
  let hostEl = null;
  let shadow = null;
  let dropdownEl = null;
  let headerZone = null;
  let resultsContainer = null;
  let inbarHost = null;
  let inbarShadow = null;
  let hoverPillHost = null;
  let hoverPillShadow = null;
  let toastEl = null;
  let hoveredTagText = "";
  let hoverHideTimer = null;
  let isDropdownOpen = false;
  let isPanelSuppressed = false;
  let globalListenersAttached = false;
  let dragSrcFavId = null;
  let searchDebounceTimer = null;
  let lastAutoRecordedUrlQuery = "";
  let cachedTagDescMap = null;
  let cachedTagPool = null;
  let contextInvalidated = false;

  const SESSION_REC_KEY = "__ss_last_recorded_v35";
  const SESSION_URL_KEY = "__ss_last_url_v35";

  function getCleanHostname() {
    return S.cleanHostname(location.hostname);
  }

  function getProfileKey() {
    return S.getProfileKey(location.hostname);
  }

  function getSiteCategory() {
    return S.getSiteCategory(getProfileKey());
  }

  function isNyaaSite() {
    return getProfileKey() === "nyaa.si";
  }

  function isSiteEnabled() {
    return S.isDomainEnabled(location.hostname, state.enabledDomains, state.disabledDomains);
  }

  function invalidateTagCaches() {
    cachedTagDescMap = null;
    cachedTagPool = null;
  }

  function isContextInvalidatedError(err) {
    const msg = String(err?.message || err || "");
    return msg.includes("Extension context invalidated") || msg.includes("Receiving end does not exist");
  }

  async function safeStorageGet(keys) {
    try {
      return await chrome.storage.local.get(keys);
    } catch (err) {
      if (isContextInvalidatedError(err)) {
        contextInvalidated = true;
      }
      return null;
    }
  }

  async function safeStorageSet(obj) {
    try {
      await chrome.storage.local.set(obj);
      return true;
    } catch (err) {
      if (isContextInvalidatedError(err)) {
        contextInvalidated = true;
        showToast("Расширение обновлено — нажмите F5");
      }
      return false;
    }
  }

  async function safeSendMessage(msg) {
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (err) {
      if (isContextInvalidatedError(err)) {
        contextInvalidated = true;
        showToast("Расширение обновлено — нажмите F5");
      }
      return { ok: false, invalidated: contextInvalidated, error: err?.message || String(err) };
    }
  }

  function applyProfileToState(profile) {
    if (!profile || typeof profile !== "object") return;
    state.chips = Array.isArray(profile.chips) ? [...profile.chips] : [];
    state.favorites = Array.isArray(profile.favorites) ? profile.favorites.map(f => ({ ...f })) : [];
    state.history = Array.isArray(profile.history) ? profile.history.map(h => ({ ...h })) : [];
    state.tagStats = profile.tagStats && typeof profile.tagStats === "object" ? { ...profile.tagStats } : {};
    state.ignoredTags = Array.isArray(profile.ignoredTags) ? [...profile.ignoredTags] : [];
    state.nhLocalStorageSynced = Boolean(profile.nhLocalStorageSynced);
  }

  async function sendProfileOp(op, payload = {}) {
    const res = await safeSendMessage({
      type: "PROFILE_OP",
      profileKey: getProfileKey(),
      op,
      payload
    });
    if (res && res.profile) {
      applyProfileToState(res.profile);
    }
    return res;
  }

  async function updateSettingsPatch(patch) {
    state.settings = { ...state.settings, ...patch };
    const res = await safeSendMessage({ type: "UPDATE_SETTINGS", patch });
    if (res && res.settings) {
      state.settings = { ...S.DEFAULT_SETTINGS, ...res.settings };
    }
  }

  // Quote-aware & bracket-aware query tokenizer
  function tokenizeSearchQuery(str) {
    const tokens = [];
    const s = String(str || "").trim();
    if (!s) return tokens;
    const re = /-?(?:[a-z0-9_]+:"[^"]*"|"[^"]*"|\[[^\]]*\]|\([^)]*\)|\S+)/gi;
    let m;
    while ((m = re.exec(s)) !== null) {
      if (m[0]) tokens.push(m[0]);
    }
    return tokens;
  }

  function normalizeBaseToken(tok) {
    return String(tok || "").trim().replace(/^-/, "").toLowerCase();
  }

  function formatTagForSite(rawTag) {
    const tag = String(rawTag || "").trim();
    if (!tag || S.isBrokenNamespaceChip(tag)) return tag;
    const isNeg = tag.startsWith("-");
    const clean = isNeg ? tag.slice(1) : tag;
    const cat = getSiteCategory();

    let res = clean;
    if (cat === "nhentai") {
      // Preserve explicit namespaces like parody:/artist:/character:/group: with proper quoting
      const nsMatch = clean.match(/^(parody|artist|character|group):(.+)$/i);
      if (nsMatch) {
        const ns = nsMatch[1].toLowerCase();
        const body = nsMatch[2].replace(/\$$/, "").replace(/^"|"$/g, "").trim();
        res = body.includes(" ") ? `${ns}:"${body}"` : `${ns}:${body}`;
      } else {
        const stripped = clean.replace(/^(female|male|other|language):/i, "").replace(/\$$/, "").replace(/^"|"$/g, "").trim();
        res = stripped.includes(" ") ? `"${stripped}"` : stripped;
      }
    } else if (cat === "exhentai") {
      if (clean.includes('"') || clean.endsWith("$") || clean.startsWith("rating:") || clean.startsWith("pages:")) {
        res = clean;
      } else {
        const colonIdx = clean.indexOf(":");
        if (colonIdx > 0) {
          const ns = clean.slice(0, colonIdx);
          const rest = clean.slice(colonIdx + 1);
          res = rest.includes(" ") ? `${ns}:"${rest}$"` : `${ns}:${rest}$`;
        } else {
          res = clean.includes(" ") ? `"${clean}$"` : clean;
        }
      }
    } else if (cat === "booru") {
      if (clean.includes(" ") && !clean.startsWith("[") && !clean.startsWith("(") && !clean.startsWith('"')) {
        res = clean.replace(/\s+/g, "_");
      } else {
        res = clean;
      }
    } else {
      if (clean.includes(" ") && !clean.startsWith("[") && !clean.startsWith("(") && !clean.startsWith('"')) {
        res = `"${clean}"`;
      }
    }
    return isNeg ? `-${res}` : res;
  }

  async function ensureBuiltinTagDb() {
    if (!state.builtinTagDb) {
      try {
        const url = chrome.runtime.getURL("data/tags_db.json");
        const resp = await fetch(url);
        state.builtinTagDb = await resp.json();
      } catch (e) {
        state.builtinTagDb = { nyaa: [], booru: [], hentai: [] };
      }
      invalidateTagCaches();
    }
    if (!state.customDbLoaded) {
      state.customDbLoaded = true;
      const data = await safeStorageGet(["customTagDatabase"]);
      if (data && Array.isArray(data.customTagDatabase)) {
        state.customTagDatabase = data.customTagDatabase;
        invalidateTagCaches();
      }
    }
    return state.builtinTagDb;
  }

  function getActiveTagPool() {
    if (cachedTagPool) return cachedTagPool;
    const db = state.builtinTagDb || { nyaa: [], booru: [], hentai: [] };
    const cat = getSiteCategory();
    let pool = [];
    if (cat === "nyaa") {
      pool = [...(db.nyaa || [])];
    } else if (cat === "exhentai") {
      pool = [...(db.hentai || [])];
    } else if (cat === "nhentai") {
      const rawHentai = [...(db.hentai || [])];
      const seenNh = new Set();
      for (const item of rawHentai) {
        if (!item.t || S.isBrokenNamespaceChip(item.t)) continue;
        const cleanT = item.t.replace(/^(female|male|other|language):/i, "");
        if (seenNh.has(cleanT.toLowerCase())) continue;
        seenNh.add(cleanT.toLowerCase());
        pool.push({
          t: cleanT,
          c: item.c,
          g: item.g,
          d: item.d || "",
          p: item.p
        });
      }
    } else if (cat === "booru") {
      pool = [...(db.booru || [])];
    } else {
      pool = [...(db.nyaa || []), ...(db.hentai || []), ...(db.booru || [])];
    }

    if (Array.isArray(state.customTagDatabase) && state.customTagDatabase.length > 0) {
      pool = [...state.customTagDatabase, ...pool];
    }
    cachedTagPool = pool;
    return pool;
  }

  function getTagDescription(tagText) {
    if (!cachedTagDescMap) {
      cachedTagDescMap = new Map();
      const pool = getActiveTagPool();
      for (let i = 0; i < pool.length; i++) {
        const item = pool[i];
        if (!item || !item.d || !item.t) continue;
        const itemNorm = normalizeBaseToken(formatTagForSite(item.t)).replace(/\$$/, "").replace(/"/g, "");
        const rawNorm = normalizeBaseToken(item.t).replace(/^(female|male|other|language):/i, "");
        if (itemNorm && !cachedTagDescMap.has(itemNorm)) cachedTagDescMap.set(itemNorm, item.d);
        if (rawNorm && !cachedTagDescMap.has(rawNorm)) cachedTagDescMap.set(rawNorm, item.d);
      }
    }
    const norm = normalizeBaseToken(tagText).replace(/\$$/, "").replace(/"/g, "");
    return cachedTagDescMap.get(norm) || "";
  }

  function getKnownSingleTagsSet() {
    const cat = getSiteCategory();
    const set = new Set();
    if (cat === "nyaa" || cat === "all") {
      ["1080p", "720p", "2160p", "4k", "hevc", "x265", "x264", "av1", "10bit", "batch", "complete", "bd", "bdrip", "web-dl", "webrip", "flac", "ost", "uncensored", "censored", "-chinese"].forEach(t => set.add(t));
    }
    if (cat === "nhentai" || cat === "exhentai" || cat === "all") {
      ["uncensored", "censored", "russian", "english", "translated", "japanese", "chinese", "-yaoi", "-futanari", "stockings", "nakadashi", "defloration", "milf", "ahegao", "anal", "blowjob", "paizuri", "femdom", "netorare", "yuri", "yaoi"].forEach(t => set.add(t));
    }
    if (cat === "booru" || cat === "all") {
      ["1girl", "solo", "highres", "absurdres", "long_hair", "short_hair", "breasts", "blush", "smile", "thighhighs", "-animated"].forEach(t => set.add(t));
    }
    for (const c of state.chips) set.add(c.toLowerCase());
    if (state.builtinTagDb) {
      const sections = cat === "nyaa" ? [state.builtinTagDb.nyaa]
        : cat === "booru" ? [state.builtinTagDb.booru]
        : (cat === "nhentai" || cat === "exhentai") ? [state.builtinTagDb.hentai]
        : Object.values(state.builtinTagDb);
      for (const arr of sections) {
        for (const item of arr || []) {
          if (item.t) set.add(item.t.toLowerCase());
        }
      }
    }
    return set;
  }

  function extractMeaningfulTagsFromQuery(queryText) {
    const rawTokens = tokenizeSearchQuery(queryText);
    if (!rawTokens.length) return [];
    const cat = getSiteCategory();

    if (cat === "booru") {
      return rawTokens.filter(t => t.toUpperCase() !== "OR" && t.length >= 2);
    }

    const knownSet = getKnownSingleTagsSet();
    const extracted = [];
    let freeWordsBuffer = [];

    const flushBuffer = () => {
      if (!freeWordsBuffer.length) return;
      const joined = freeWordsBuffer.join(" ");
      if (joined.length >= 2) extracted.push(joined);
      freeWordsBuffer = [];
    };

    for (const tok of rawTokens) {
      if (tok.toUpperCase() === "OR") {
        flushBuffer();
        continue;
      }
      const lower = tok.toLowerCase();
      const isStructured =
        tok.startsWith("[") ||
        tok.startsWith("(") ||
        tok.startsWith('"') ||
        tok.startsWith("-") ||
        tok.includes(":") ||
        tok.endsWith("$") ||
        knownSet.has(lower);

      if (isStructured) {
        flushBuffer();
        extracted.push(tok);
      } else {
        freeWordsBuffer.push(tok);
      }
    }
    flushBuffer();
    return extracted;
  }

  function getFrequentUserTagsForSite(limit = 12) {
    const ignoredSet = new Set((state.ignoredTags || []).map(t => t.toLowerCase()));
    const chipNormSet = new Set(state.chips.map(c => normalizeBaseToken(formatTagForSite(c))));
    const chipRawSet = new Set(state.chips.map(c => c.toLowerCase()));
    const chipsBlockEnabled = state.blockLayout.some(b => b.id === "chips" && b.enabled);

    const entries = Object.entries(state.tagStats || {})
      .filter(([tag, count]) => {
        if (!tag || count <= 0) return false;
        const lower = tag.toLowerCase();
        if (ignoredSet.has(lower)) return false;
        if (chipsBlockEnabled && (chipRawSet.has(lower) || chipNormSet.has(normalizeBaseToken(tag)))) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b[1] - a[1]);

    return entries.slice(0, limit).map(([tag, count]) => ({ tag, count }));
  }

  async function loadEnabledStatusOnly() {
    const data = await safeStorageGet(["enabledDomains", "disabledDomains"]);
    if (!data) return false;
    state.enabledDomains = Array.isArray(data.enabledDomains) ? data.enabledDomains : S.clone(S.DEFAULT_ENABLED_DOMAINS);
    state.disabledDomains = Array.isArray(data.disabledDomains) ? data.disabledDomains : [];
    return isSiteEnabled();
  }

  async function loadState(includeCustomDb = false) {
    // STRICT ISOLATION: Check enabled status FIRST before reading/creating any site profile!
    const enabled = await loadEnabledStatusOnly();
    if (!enabled) {
      return false;
    }

    const key = getProfileKey();
    const profileStorageKey = S.getProfileStorageKey(key);
    const keysToFetch = [profileStorageKey, "siteProfiles", "customSelectors", "settings", "blockLayout"];
    if (includeCustomDb) keysToFetch.push("customTagDatabase");

    const data = await safeStorageGet(keysToFetch);
    if (!data) return false;

    if (data.customSelectors && typeof data.customSelectors === "object") {
      state.customSelectors = data.customSelectors;
    }
    state.settings = {
      ...S.DEFAULT_SETTINGS,
      ...(data.settings && typeof data.settings === "object" ? data.settings : {})
    };
    state.blockLayout = S.normalizeBlockLayout(data.blockLayout);

    if (includeCustomDb) {
      state.customTagDatabase = Array.isArray(data.customTagDatabase) ? data.customTagDatabase : [];
      state.customDbLoaded = true;
      invalidateTagCaches();
    }

    if (data[profileStorageKey] && typeof data[profileStorageKey] === "object") {
      applyProfileToState(S.sanitizeProfile(key, data[profileStorageKey]));
    } else if (data.siteProfiles && data.siteProfiles[key]) {
      applyProfileToState(S.sanitizeProfile(key, data.siteProfiles[key]));
    } else {
      // Ensure profile ONLY for enabled site via background queue
      await sendProfileOp("ENSURE_PROFILE");
    }

    // Seed tagStats once if empty and user has history/favorites
    if (Object.keys(state.tagStats).length === 0 && (state.history.length > 0 || state.favorites.length > 0)) {
      const entries = [];
      for (const fav of state.favorites) {
        entries.push({ tags: extractMeaningfulTagsFromQuery(fav.text), weight: 2 });
      }
      for (const h of state.history) {
        entries.push({ tags: extractMeaningfulTagsFromQuery(h.text), weight: Math.max(1, h.count || 1) });
      }
      if (entries.length) {
        await sendProfileOp("SEED_TAG_STATS_ONCE", { entries });
      }
    }

    // One-time sync of native nhentai.net localStorage (never resurrects deleted items!)
    if (key === "nhentai.net" && !state.nhLocalStorageSynced) {
      try {
        const saved = [];
        const rawSaved = localStorage.getItem("nh-saved-searches");
        if (rawSaved) {
          const parsedSaved = JSON.parse(rawSaved);
          if (Array.isArray(parsedSaved)) {
            for (const item of parsedSaved) {
              const q = S.normalizeQueryText(item && item.query);
              if (q) saved.push({ query: q, savedAt: item.savedAt, learnedTags: extractMeaningfulTagsFromQuery(q) });
            }
          }
        }
        const recent = [];
        const rawRecent = localStorage.getItem("nh-recent-searches");
        if (rawRecent) {
          const parsedRecent = JSON.parse(rawRecent);
          if (Array.isArray(parsedRecent)) {
            for (const item of parsedRecent) {
              const q = S.normalizeQueryText(item && item.query);
              if (q) recent.push({ query: q, visitedAt: item.visitedAt, learnedTags: extractMeaningfulTagsFromQuery(q) });
            }
          }
        }
        if (saved.length > 0 || recent.length > 0) {
          await sendProfileOp("SYNC_NHENTAI_ONCE", { saved, recent });
        }
      } catch (e) {}
    }

    return true;
  }

  async function saveBlockLayout() {
    await safeStorageSet({ blockLayout: state.blockLayout });
  }

  function isDuplicateRecordWindow(cleanQuery, fromUrl = false) {
    const normKey = S.normalizeQueryKey(cleanQuery);
    if (!normKey) return true;
    try {
      if (fromUrl) {
        const prevUrl = sessionStorage.getItem(SESSION_URL_KEY);
        if (prevUrl === location.href) return true;
      }
      const raw = sessionStorage.getItem(SESSION_REC_KEY);
      if (raw) {
        const prev = JSON.parse(raw);
        if (prev && prev.key === normKey && Date.now() - prev.ts < 5000) {
          if (fromUrl) sessionStorage.setItem(SESSION_URL_KEY, location.href);
          return true;
        }
      }
    } catch (e) {}
    return false;
  }

  function markRecordedQuery(cleanQuery, fromUrl = false) {
    const normKey = S.normalizeQueryKey(cleanQuery);
    lastAutoRecordedUrlQuery = cleanQuery;
    try {
      sessionStorage.setItem(SESSION_REC_KEY, JSON.stringify({ key: normKey, ts: Date.now() }));
      if (fromUrl) sessionStorage.setItem(SESSION_URL_KEY, location.href);
    } catch (e) {}
  }

  async function captureSearchQueryFromPageUrl() {
    try {
      const params = new URLSearchParams(location.search);
      const qVal = params.get("q") || params.get("f_search") || params.get("tags") || params.get("search") || params.get("query") || "";
      const clean = S.normalizeQueryText(qVal);
      if (clean.length >= 2 && clean !== lastAutoRecordedUrlQuery) {
        if (isDuplicateRecordWindow(clean, true)) {
          lastAutoRecordedUrlQuery = clean;
          return;
        }
        await recordQueryToHistory(clean, { fromUrl: true });
      }
    } catch (e) {}
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function findSearchInput() {
    const host = getCleanHostname();
    if (state.customSelectors && state.customSelectors[host]) {
      try {
        const custom = document.querySelector(state.customSelectors[host]);
        if (custom && isElementVisible(custom)) return custom;
      } catch (e) {
        // Invalid saved selector must never crash extension initialization
      }
    }
    const selectors = [
      'input.search-bar[name="q"]',
      'input[name="q"]',
      'input[name="f_search"]',
      'input[name="tags"]',
      'input[type="search"]',
      'input[name="search"]',
      'input[name="query"]',
      'input[role="searchbox"]',
      'input[placeholder*="Search" i]',
      'input[placeholder*="Поиск" i]'
    ];
    for (const sel of selectors) {
      let candidates;
      try {
        candidates = document.querySelectorAll(sel);
      } catch (e) {
        continue;
      }
      for (const el of candidates) {
        if (isElementVisible(el)) return el;
      }
    }
    return null;
  }

  function syncNativeAutocompleteAttr() {
    if (!activeInput) return;
    if (!activeInput.dataset.origAutocompleteSaved) {
      activeInput.dataset.origAutocompleteSaved = "1";
      activeInput.dataset.origAutocomplete = activeInput.hasAttribute("autocomplete")
        ? activeInput.getAttribute("autocomplete")
        : "__NONE__";
    }
    // Only suppress native browser autocomplete while our panel is actively open right under the field
    const shouldSuppressNative = isDropdownOpen && !isPanelSuppressed && state.settings.panelMode !== "side";
    if (shouldSuppressNative) {
      activeInput.setAttribute("autocomplete", "off");
    } else {
      restoreNativeAutocompleteAttr();
    }
  }

  function restoreNativeAutocompleteAttr() {
    if (!activeInput || !activeInput.dataset.origAutocompleteSaved) return;
    const orig = activeInput.dataset.origAutocomplete;
    if (orig === "__NONE__") {
      activeInput.removeAttribute("autocomplete");
    } else {
      activeInput.setAttribute("autocomplete", orig);
    }
  }

  function setInputValue(input, val, focus = true) {
    if (!input) return;
    const proto = input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (nativeSetter) {
      nativeSetter.call(input, val);
    } else {
      input.value = val;
    }
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    if (focus) {
      input.focus();
      const len = val.length;
      try { input.setSelectionRange(len, len); } catch (e) {}
    }
    updateInbarButtons();
    if (isDropdownOpen) renderDropdownContent();
  }

  function getCurrentTokenInfo(val) {
    const str = String(val || "");
    const lastSpace = str.lastIndexOf(" ");
    const prefix = lastSpace >= 0 ? str.slice(0, lastSpace + 1) : "";
    const token = lastSpace >= 0 ? str.slice(lastSpace + 1) : str;
    return { prefix, token };
  }

  function replaceLastTokenWith(rawTagText, forceExclude = false) {
    if (!activeInput) return;
    const val = activeInput.value || "";
    const { prefix, token } = getCurrentTokenInfo(val);
    const shouldNegate = forceExclude || token.startsWith("-");
    const formattedBase = formatTagForSite(rawTagText).replace(/^-/, "");
    const finalTok = shouldNegate ? `-${formattedBase}` : formattedBase;
    const nextVal = (prefix + finalTok).trimEnd() + " ";
    sendProfileOp("LEARN_TAGS", { tags: extractMeaningfulTagsFromQuery(finalTok), weight: 1 });
    setInputValue(activeInput, nextVal, true);
    if (!isPanelSuppressed) openDropdown();
  }

  function removeTokenAtIndex(idx) {
    if (!activeInput) return;
    const tokens = tokenizeSearchQuery(activeInput.value);
    if (idx < 0 || idx >= tokens.length) return;
    tokens.splice(idx, 1);
    setInputValue(activeInput, tokens.length ? tokens.join(" ") + " " : "", true);
    if (!isPanelSuppressed) openDropdown();
  }

  function toggleNegateTokenAtIndex(idx) {
    if (!activeInput) return;
    const tokens = tokenizeSearchQuery(activeInput.value);
    if (idx < 0 || idx >= tokens.length) return;
    const t = tokens[idx];
    tokens[idx] = t.startsWith("-") ? t.slice(1) : `-${t}`;
    setInputValue(activeInput, tokens.join(" ") + " ", true);
    if (!isPanelSuppressed) openDropdown();
  }

  function toggleQuoteTokenAtIndex(idx) {
    if (!activeInput) return;
    const tokens = tokenizeSearchQuery(activeInput.value);
    if (idx < 0 || idx >= tokens.length) return;
    const t = tokens[idx];
    const isNeg = t.startsWith("-");
    const body = isNeg ? t.slice(1) : t;
    const colonIdx = body.indexOf(":");
    let nextBody;
    if (colonIdx > 0 && !body.startsWith('"')) {
      const ns = body.slice(0, colonIdx);
      const val = body.slice(colonIdx + 1);
      const unwrapped = val.startsWith('"') && val.endsWith('"') ? val.slice(1, -1) : `"${val}"`;
      nextBody = `${ns}:${unwrapped}`;
    } else {
      nextBody = body.startsWith('"') && body.endsWith('"') ? body.slice(1, -1) : `"${body}"`;
    }
    tokens[idx] = isNeg ? `-${nextBody}` : nextBody;
    setInputValue(activeInput, tokens.join(" ") + " ", true);
    if (!isPanelSuppressed) openDropdown();
  }

  function wrapLastTokenWithQuotes() {
    if (!activeInput) return;
    const tokens = tokenizeSearchQuery(activeInput.value);
    if (!tokens.length) return;
    toggleQuoteTokenAtIndex(tokens.length - 1);
  }

  function negateLastToken() {
    if (!activeInput) return;
    const tokens = tokenizeSearchQuery(activeInput.value);
    if (!tokens.length) {
      setInputValue(activeInput, "-", true);
      return;
    }
    toggleNegateTokenAtIndex(tokens.length - 1);
  }

  function getNyaaSelects() {
    if (!isNyaaSite()) return { category: "0_0", filter: "0" };
    const catSelect = document.querySelector('select[name="c"]');
    const filterSelect = document.querySelector('select[name="f"]');
    return {
      category: catSelect ? catSelect.value : "0_0",
      filter: filterSelect ? filterSelect.value : "0"
    };
  }

  function applyNyaaSelects(item) {
    if (!item || !isNyaaSite()) return;
    if (item.category !== undefined && item.category !== "") {
      const catSelect = document.querySelector('select[name="c"]');
      if (catSelect) {
        catSelect.value = item.category;
        catSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    if (item.filter !== undefined && item.filter !== "") {
      const filterSelect = document.querySelector('select[name="f"]');
      if (filterSelect) {
        filterSelect.value = item.filter;
        filterSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
  }

  async function recordQueryToHistory(queryText, { fromUrl = false } = {}) {
    const clean = S.normalizeQueryText(queryText);
    if (clean.length < 2) return;
    if (isDuplicateRecordWindow(clean, fromUrl)) return;
    markRecordedQuery(clean, fromUrl);
    await sendProfileOp("RECORD_HISTORY", {
      text: clean,
      learnedTags: extractMeaningfulTagsFromQuery(clean)
    });
  }

  function buildNewTabUrl(form, queryText, itemMeta) {
    const action = form.getAttribute("action") || form.action || location.href;
    const url = new URL(action, location.href);
    const fd = new FormData(form);

    // Clear stale pagination params when starting a fresh search unless form itself explicitly carries a hidden field
    const hiddenNames = new Set(
      Array.from(form.querySelectorAll('input[type="hidden"][name]')).map(el => el.name)
    );
    for (const key of Array.from(url.searchParams.keys())) {
      if ((key === "p" || key === "page") && !hiddenNames.has(key)) {
        url.searchParams.delete(key);
      }
    }

    for (const [k, v] of fd.entries()) {
      if (typeof v === "string") {
        url.searchParams.set(k, v);
      }
    }
    if (activeInput && activeInput.name) {
      url.searchParams.set(activeInput.name, queryText.trim());
    }
    if (isNyaaSite()) {
      const currentSel = getNyaaSelects();
      const cat = itemMeta && itemMeta.category !== undefined && itemMeta.category !== "" ? itemMeta.category : currentSel.category;
      const filt = itemMeta && itemMeta.filter !== undefined && itemMeta.filter !== "" ? itemMeta.filter : currentSel.filter;
      if (cat) url.searchParams.set("c", cat);
      if (filt) url.searchParams.set("f", filt);
    }
    return url.toString();
  }

  async function submitSearch(queryText, itemMeta = null, newTab = false) {
    if (!activeInput) return;
    const form = activeInput.closest("form");

    if (newTab && form && activeInput.name) {
      try {
        const targetUrl = buildNewTabUrl(form, queryText, itemMeta);
        // Record history without mutating the current tab's draft input or selects
        recordQueryToHistory(queryText).catch(() => {});
        closeDropdown();
        window.open(targetUrl, "_blank");
        return;
      } catch (e) {}
    }

    setInputValue(activeInput, queryText, false);
    if (itemMeta) applyNyaaSelects(itemMeta);
    try {
      await recordQueryToHistory(queryText);
    } catch (e) {
      // Never block form submission if extension storage/context fails
    }
    closeDropdown();

    if (form) {
      if (typeof form.requestSubmit === "function") {
        try {
          form.requestSubmit();
          return;
        } catch (e) {}
      }
      const submitBtn = form.querySelector('button[type="submit"], button:not([type]), input[type="submit"]');
      if (submitBtn) {
        submitBtn.click();
        return;
      }
      form.submit();
    } else {
      activeInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
    }
  }

  async function addFavorite(queryText) {
    const clean = S.normalizeQueryText(queryText);
    if (!clean) return;
    const selects = getNyaaSelects();
    const res = await sendProfileOp("ADD_FAVORITE", {
      text: clean,
      category: selects.category,
      filter: selects.filter,
      learnedTags: extractMeaningfulTagsFromQuery(clean)
    });
    updateInbarButtons();
    if (isDropdownOpen) renderDropdownContent();
    if (res && res.ok) {
      showToast(res.added ? "Добавлено в избранное ★" : "Уже в избранном ★");
    }
  }

  async function removeFavoriteByText(queryText) {
    const clean = S.normalizeQueryText(queryText);
    if (!clean) return;
    await sendProfileOp("REMOVE_FAVORITE", { text: clean });
    updateInbarButtons();
    if (isDropdownOpen) renderDropdownContent();
    showToast("Удалено из избранного");
  }

  function isFavorited(queryText) {
    const normKey = S.normalizeQueryKey(queryText);
    if (!normKey) return false;
    return state.favorites.some(f => S.normalizeQueryKey(f.text) === normKey);
  }

  function deleteLastWord() {
    if (!activeInput) return;
    const tokens = tokenizeSearchQuery(activeInput.value);
    if (!tokens.length) {
      setInputValue(activeInput, "", true);
      return;
    }
    tokens.pop();
    setInputValue(activeInput, tokens.length ? tokens.join(" ") + " " : "", true);
    if (!isPanelSuppressed) openDropdown();
  }

  function getChipStateInInput(chip, inputVal) {
    const tokens = tokenizeSearchQuery(inputVal);
    if (!tokens.length) return "off";
    const formatted = formatTagForSite(chip);
    const chipTokens = tokenizeSearchQuery(formatted);

    // Multi-token chip (e.g. "[SubsPlease] 1080p")
    if (chipTokens.length > 1) {
      const inputNorms = new Set(tokens.map(t => t.toLowerCase()));
      const allPresent = chipTokens.every(ct => inputNorms.has(ct.toLowerCase()));
      return allPresent ? "included" : "off";
    }

    const normChip = normalizeBaseToken(formatted);
    const normRaw = normalizeBaseToken(chip);

    for (const tok of tokens) {
      const isNeg = tok.startsWith("-");
      const normTok = normalizeBaseToken(tok);
      if (normTok === normChip || normTok === normRaw) {
        return isNeg ? "excluded" : "included";
      }
    }
    return "off";
  }

  function toggleChipInInput(chip, mode = "include") {
    if (!activeInput) return;
    const rawStr = String(chip || "").trim();
    const isNegativeChip = rawStr.startsWith("-");
    const effectiveMode = isNegativeChip
      ? (mode === "include" ? "exclude" : "include")
      : mode;

    const tokens = tokenizeSearchQuery(activeInput.value);
    const formatted = formatTagForSite(chip);
    const chipTokens = tokenizeSearchQuery(formatted);

    // Handle multi-token chips (e.g. "[SubsPlease] 1080p")
    if (chipTokens.length > 1) {
      const curState = getChipStateInInput(chip, activeInput.value);
      const chipTokenLowers = new Set(chipTokens.map(t => t.toLowerCase()));
      const filtered = tokens.filter(tok => !chipTokenLowers.has(tok.toLowerCase()));
      if (curState !== "included") {
        for (const ct of chipTokens) {
          filtered.push(effectiveMode === "exclude" ? (ct.startsWith("-") ? ct : `-${ct}`) : ct);
        }
      }
      setInputValue(activeInput, filtered.length ? filtered.join(" ") + " " : "", true);
      if (!isPanelSuppressed) openDropdown();
      return;
    }

    const formattedBase = formatted.replace(/^-/, "");
    const normChip = normalizeBaseToken(formattedBase);
    const normRaw = normalizeBaseToken(chip);
    const curState = getChipStateInInput(chip, activeInput.value);

    const filtered = tokens.filter(tok => {
      const n = normalizeBaseToken(tok);
      return n !== normChip && n !== normRaw;
    });

    const targetToken = effectiveMode === "exclude" ? `-${formattedBase}` : formattedBase;
    if (!((effectiveMode === "include" && curState === "included") || (effectiveMode === "exclude" && curState === "excluded"))) {
      filtered.push(targetToken);
    }

    setInputValue(activeInput, filtered.length ? filtered.join(" ") + " " : "", true);
    if (!isPanelSuppressed) openDropdown();
  }

  function addChipToInputIdempotent(chip) {
    if (!activeInput) return false;
    const formatted = formatTagForSite(chip);
    const curState = getChipStateInInput(formatted, activeInput.value);
    const isNeg = formatted.startsWith("-");
    if ((isNeg && curState === "excluded") || (!isNeg && curState === "included")) {
      return false;
    }
    toggleChipInInput(chip, "include");
    return true;
  }

  function appendTokenToInput(tokenStr) {
    if (!activeInput) return;
    const currentTokens = tokenizeSearchQuery(activeInput.value);
    const newTokens = tokenizeSearchQuery(tokenStr);
    const existingNorms = new Set(currentTokens.map(t => t.toLowerCase()));
    for (const nt of newTokens) {
      if (!existingNorms.has(nt.toLowerCase())) {
        currentTokens.push(nt);
        existingNorms.add(nt.toLowerCase());
      }
    }
    setInputValue(activeInput, currentTokens.length ? currentTokens.join(" ") + " " : "", true);
    if (!isPanelSuppressed) openDropdown();
  }

  function queryTagDatabase(query, limit = 30, groupFilter = "") {
    const q = (query || "").trim().toLowerCase();
    const pool = getActiveTagPool();
    const chipNorms = new Set(state.chips.map(c => normalizeBaseToken(formatTagForSite(c))));
    const strictGroup = Boolean(groupFilter && groupFilter !== "top");

    const userMatches = [];
    const seen = new Set();

    // Only include user's learned tags when searching or on "top" tab (never bleed into specific category tabs!)
    if (!strictGroup) {
      const sortedStats = Object.entries(state.tagStats || {}).sort((a, b) => b[1] - a[1]);
      for (const [uTag, cnt] of sortedStats) {
        if (!uTag || cnt <= 0) continue;
        const l = uTag.toLowerCase();
        if (q && !l.includes(q)) continue;
        if (!q && !state.addingChipInline && chipNorms.has(normalizeBaseToken(uTag))) continue;
        seen.add(l);
        userMatches.push({ t: uTag, c: "nyaa", d: `Использовано вами ${cnt}×`, p: 1000000 + cnt });
      }
    }

    const prefixMatches = [];
    const subMatches = [];

    for (let i = 0; i < pool.length; i++) {
      const item = pool[i];
      const tag = item.t;
      if (!tag || S.isBrokenNamespaceChip(tag)) continue;
      // Strict category filtering: custom tags without .g stay in "top" and search, never bleed into specific category tabs
      if (strictGroup && item.g !== groupFilter) continue;

      const lowerTag = tag.toLowerCase();
      if (seen.has(lowerTag)) continue;

      if (!q && !state.addingChipInline) {
        const formattedNorm = normalizeBaseToken(formatTagForSite(tag));
        if (chipNorms.has(formattedNorm) || chipNorms.has(lowerTag)) continue;
      }

      if (!q) {
        seen.add(lowerTag);
        prefixMatches.push(item);
        if (userMatches.length + prefixMatches.length >= limit) break;
        continue;
      }

      const lowerDesc = (item.d || "").toLowerCase();
      if (lowerTag.startsWith(q)) {
        seen.add(lowerTag);
        prefixMatches.push(item);
      } else if (lowerTag.includes(q) || lowerDesc.includes(q)) {
        seen.add(lowerTag);
        subMatches.push(item);
      }
      if (userMatches.length + prefixMatches.length + subMatches.length >= limit) break;
    }
    return [...userMatches, ...prefixMatches, ...subMatches].slice(0, limit);
  }

  function showToast(msg) {
    if (!document.body) return;
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.style.cssText = "position:fixed;bottom:18px;right:18px;background:#18181b;color:#4ade80;border:1px solid #2ea043;padding:8px 14px;border-radius:6px;font-family:-apple-system,sans-serif;font-size:13px;font-weight:600;z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,0.6);transition:opacity 0.2s;pointer-events:none;opacity:0;";
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.opacity = "1";
    clearTimeout(toastEl._timer);
    toastEl._timer = setTimeout(() => {
      if (toastEl) toastEl.style.opacity = "0";
    }, 1800);
  }

  function suppressPanel() {
    isPanelSuppressed = true;
    closeDropdown();
    updateInbarButtons();
    syncNativeAutocompleteAttr();
    showToast("Панель скрыта (Alt+S или ★ в строке чтобы вернуть)");
  }

  function unsuppressAndOpenPanel() {
    isPanelSuppressed = false;
    updateInbarButtons();
    openDropdown();
  }

  function togglePanelSuppression() {
    if (isPanelSuppressed || !isDropdownOpen) {
      unsuppressAndOpenPanel();
    } else {
      suppressPanel();
    }
  }

  function createInbarControls(input) {
    if (inbarHost) {
      inbarHost.remove();
      inbarHost = null;
    }
    inbarHost = document.createElement("div");
    inbarHost.id = "nyaa-smart-inbar-host";
    inbarHost.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;";
    document.body.appendChild(inbarHost);

    inbarShadow = inbarHost.attachShadow({ mode: "open" });
    inbarShadow.innerHTML = `
      <style>
        .inbar-wrap {
          display: flex; align-items: center; justify-content: flex-end;
          gap: 4px; pointer-events: auto; height: 100%; padding-right: 5px;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .ib-btn {
          display: inline-flex; align-items: center; justify-content: center;
          width: 22px; height: 22px; border-radius: 50%; border: none;
          background: rgba(82, 82, 91, 0.85); color: #e4e4e7;
          font-size: 13px; line-height: 1; cursor: pointer; padding: 0;
          transition: background 0.12s, color 0.12s; user-select: none;
        }
        .ib-btn:hover { background: #71717a; color: #fff; }
        .ib-btn.clear-btn { font-size: 15px; font-weight: 600; }
        .ib-btn.clear-btn:hover { background: #ed2553; color: #fff; }
        .ib-btn.word-btn { border-radius: 4px; width: 24px; font-size: 12px; background: rgba(63, 63, 70, 0.85); }
        .ib-btn.toggle-btn { background: rgba(39, 39, 42, 0.85); color: #f5b942; font-size: 12px; border: 1px solid rgba(245, 185, 66, 0.45); }
        .ib-btn.toggle-btn.suppressed { background: rgba(237, 37, 83, 0.9); color: #fff; border-color: #ff6b8b; }
        .ib-btn.toggle-btn:hover { background: #ed2553; color: #fff; border-color: #ff6b8b; }
        .hidden { display: none !important; }
      </style>
      <div class="inbar-wrap">
        <button type="button" class="ib-btn word-btn hidden" id="ib-del-word" title="Стереть последнее слово / тег (⌫)">⌫</button>
        <button type="button" class="ib-btn clear-btn hidden" id="ib-clear" title="Очистить всю строку (×)">×</button>
        <button type="button" class="ib-btn toggle-btn hidden" id="ib-toggle-panel" title="Показать / скрыть панель Smart Search (Alt+S)">★</button>
      </div>
    `;

    inbarShadow.getElementById("ib-clear").addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      setInputValue(activeInput, "", true);
      if (!isPanelSuppressed) openDropdown();
    });
    inbarShadow.getElementById("ib-del-word").addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      deleteLastWord();
    });
    inbarShadow.getElementById("ib-toggle-panel").addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePanelSuppression();
    });

    positionInbarControls();
    updateInbarButtons();
  }

  function positionInbarControls() {
    if (!activeInput || !inbarHost) return;
    if (!isElementVisible(activeInput)) {
      inbarHost.style.display = "none";
      return;
    }
    const rect = activeInput.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      inbarHost.style.display = "none";
      return;
    }
    inbarHost.style.display = "block";
    const wrapHeight = Math.min(rect.height, 34);
    const neededWidth = isPanelSuppressed ? ((activeInput.value || "").length > 0 ? 84 : 30) : 60;
    inbarHost.style.top = `${rect.top + (rect.height - wrapHeight) / 2}px`;
    inbarHost.style.left = `${Math.max(4, rect.right - neededWidth - 2)}px`;
    inbarHost.style.width = `${neededWidth}px`;
    inbarHost.style.height = `${wrapHeight}px`;
  }

  function updateInbarButtons() {
    if (!activeInput || !inbarShadow) return;
    const hasText = (activeInput.value || "").length > 0;
    const clearBtn = inbarShadow.getElementById("ib-clear");
    const wordBtn = inbarShadow.getElementById("ib-del-word");
    const toggleBtn = inbarShadow.getElementById("ib-toggle-panel");

    // Preserve exact original inline paddingRight (including empty string "") so site CSS is never clobbered!
    if (!activeInput.dataset.origPaddingRightSaved) {
      activeInput.dataset.origPaddingRightSaved = "1";
      activeInput.dataset.origPaddingRight = activeInput.style.paddingRight || "";
    }

    if (isPanelSuppressed) {
      toggleBtn.classList.remove("hidden");
      toggleBtn.classList.add("suppressed");
      toggleBtn.title = "Панель скрыта — нажмите, чтобы вернуть Smart Search (Alt+S)";
    } else {
      toggleBtn.classList.add("hidden");
      toggleBtn.classList.remove("suppressed");
    }

    if (hasText) {
      clearBtn.classList.remove("hidden");
      wordBtn.classList.remove("hidden");
      activeInput.style.paddingRight = isPanelSuppressed ? "86px" : "60px";
    } else {
      clearBtn.classList.add("hidden");
      wordBtn.classList.add("hidden");
      activeInput.style.paddingRight = isPanelSuppressed ? "34px" : activeInput.dataset.origPaddingRight;
    }
    positionInbarControls();
  }

  function createDropdownHost() {
    if (hostEl) return;
    hostEl = document.createElement("div");
    hostEl.id = "nyaa-smart-dropdown-host";
    hostEl.style.cssText = "position:fixed;z-index:2147483647;display:none;";
    document.body.appendChild(hostEl);

    shadow = hostEl.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        * { box-sizing: border-box; }
        .nh-dropdown {
          background: #1f1f1f;
          color: #d9d9d9;
          border: 1px solid #2b2b2b;
          border-top: 1px solid #262626;
          box-shadow: 0 12px 28px rgba(0, 0, 0, 0.72);
          font-family: "Noto Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
          font-size: 14px;
          line-height: 1.4;
          max-height: 560px;
          display: flex;
          flex-direction: column;
          user-select: none;
        }
        .nh-dropdown.side-mode {
          border: 1px solid #444;
          border-radius: 6px;
          overflow: hidden;
        }
        .nh-results {
          overflow-y: auto;
          flex: 1;
        }
        .nh-results::-webkit-scrollbar { width: 10px; }
        .nh-results::-webkit-scrollbar-track { background: #1a1a1a; }
        .nh-results::-webkit-scrollbar-thumb { background: #4a4a4a; }

        .top-mini-bar {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding: 6px 12px; background: #191919; border-bottom: 1px solid #2b2b2b;
          font-size: 12px; color: #8c8c8c; flex-wrap: wrap;
        }
        .top-mini-bar.draggable {
          cursor: move;
        }
        .mini-btn {
          background: #262626; color: #cfcfcf; border: 1px solid #363636;
          border-radius: 3px; padding: 3px 8px; font-size: 12px; cursor: pointer;
          display: inline-flex; align-items: center; gap: 4px;
          font-family: inherit; transition: background 0.12s, color 0.12s;
        }
        .mini-btn:hover { background: #333333; color: #fff; }
        .mini-btn.active { background: #2b4c7e; color: #fff; border-color: #4a76b8; }
        .mini-btn.run-btn {
          background: #ed2553; color: #fff; border-color: #ed2553; font-weight: 600;
        }
        .mini-btn.run-btn:hover { background: #d41c47; }

        .builder-panel {
          padding: 12px 14px; background: #1a1a1a; border-bottom: 1px solid #2b2b2b;
        }
        .builder-title {
          font-size: 12.5px; font-weight: 700; color: #d9d9d9; margin-bottom: 8px;
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
        }
        .builder-row {
          display: flex; align-items: center; justify-content: space-between;
          padding: 7px 10px; background: #242424; border: 1px solid #2e2e2e;
          border-radius: 3px; margin-bottom: 5px; font-size: 13px;
        }
        .builder-left {
          display: flex; align-items: center; gap: 9px; cursor: pointer; flex: 1;
        }
        .builder-arrows { display: inline-flex; gap: 4px; }
        .arr-btn {
          background: #2e2e2e; color: #ccc; border: 1px solid #3d3d3d;
          border-radius: 3px; width: 26px; height: 24px; cursor: pointer;
          font-size: 11px; line-height: 1;
        }
        .arr-btn:hover { background: #3d3d3d; color: #fff; }

        .chips-bar {
          display: flex; align-items: center; flex-wrap: wrap; gap: 7px;
          padding: 10px 14px; background: #1b1b1b; border-bottom: 1px solid #2b2b2b;
        }
        .chips-label {
          font-size: 12px; color: #8c8c8c; margin-right: 4px; font-weight: 500;
        }
        .chip-wrap { display: inline-flex; align-items: center; position: relative; }
        .chip-btn {
          background: #262626; color: #d9d9d9; border: 1px solid #363636;
          border-radius: 4px; padding: 4px 10px; font-size: 13px; cursor: pointer;
          transition: background 0.12s, color 0.12s, border-color 0.12s;
          font-family: "JetBrains Mono", Consolas, Monaco, "Courier New", monospace;
          letter-spacing: 0.1px;
          display: inline-flex; align-items: center; gap: 6px;
        }
        .chip-btn:hover { background: #323232; color: #fff; border-color: #555; }
        .chip-btn.included { background: #6b4c1b; color: #fff3d1; border-color: #b8862d; }
        .chip-btn.excluded { background: #521824; color: #ffd4dd; border-color: #b8324f; text-decoration: line-through; }
        .chip-btn.freq-btn { background: #22262e; border-color: #323946; color: #d9d9d9; }
        .chip-btn.freq-btn:hover { background: #2c323d; border-color: #4f5b6e; color: #fff; }
        .chip-btn.freq-btn.included { background: #6b4c1b; color: #fff3d1; border-color: #b8862d; }
        .chip-btn.freq-btn.excluded { background: #521824; color: #ffd4dd; border-color: #b8324f; }
        .freq-cnt { font-size: 11px; color: #8c8c8c; font-family: "Noto Sans", sans-serif; }
        .chip-ru { font-size: 11px; color: #9ca3af; font-family: "Noto Sans", sans-serif; font-weight: 400; }

        .chip-del {
          position: absolute; top: -6px; right: -6px;
          width: 16px; height: 16px; border-radius: 50%;
          background: #333; color: #ccc; border: 1px solid #555;
          font-size: 11px; font-weight: 700; line-height: 14px; text-align: center;
          padding: 0; cursor: pointer; z-index: 5;
          opacity: 0; pointer-events: none; transition: opacity 0.12s;
        }
        .chip-wrap:hover .chip-del { opacity: 1; pointer-events: auto; }
        .chip-del:hover { background: #ed2553; color: #fff; border-color: #ff6b8b; }

        .chip-add-btn {
          background: transparent; color: #8c8c8c; border: 1px dashed #444;
          border-radius: 4px; padding: 4px 10px; font-size: 12.5px; cursor: pointer;
        }
        .chip-add-btn:hover { color: #d9d9d9; border-color: #777; }
        .inline-chip-box { display: inline-flex; align-items: center; gap: 5px; }
        .inline-chip-input {
          background: #141414; color: #fff; border: 1px solid #ed2553;
          border-radius: 4px; padding: 4px 9px; font-size: 13px; width: 190px; outline: none;
        }

        .capsules-bar {
          display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
          padding: 8px 14px; background: #181c24; border-bottom: 1px solid #2b2b2b;
        }
        .capsule-label { font-size: 12px; color: #8c8c8c; margin-right: 4px; }
        .q-capsule {
          display: inline-flex; align-items: center; gap: 5px;
          background: #263859; color: #e6f0ff; border: 1px solid #3d5a80;
          border-radius: 4px; padding: 3px 9px; font-size: 12.5px; cursor: pointer;
          font-family: "JetBrains Mono", Consolas, monospace;
        }
        .q-capsule:hover { background: #a82039; border-color: #ed2553; color: #fff; }
        .q-capsule.negated {
          background: #4c111b; color: #fecdd3; border-color: #9e2a3b; text-decoration: line-through;
        }

        .ops-bar {
          display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
          padding: 8px 14px; background: #1b1b1b; border-bottom: 1px solid #2b2b2b;
        }
        .op-btn {
          background: #262626; color: #d9d9d9; border: 1px solid #363636;
          border-radius: 3px; padding: 4px 9px; font-size: 12.5px; cursor: pointer;
        }
        .op-btn:hover { background: #333; color: #fff; }
        .op-btn.active { background: #2b4c7e; color: #fff; border-color: #4a76b8; }

        .catalog-drawer { background: #1b1b1b; border-bottom: 1px solid #2b2b2b; }
        .cat-tabs {
          display: flex; align-items: center; gap: 6px; overflow-x: auto;
          padding: 8px 14px; background: #171717; border-bottom: 1px solid #2b2b2b;
        }
        .cat-tab {
          background: #242424; color: #9e9e9e; border: 1px solid #333;
          border-radius: 3px; padding: 4px 10px; font-size: 12px;
          cursor: pointer; white-space: nowrap;
        }
        .cat-tab.active { background: #ed2553; color: #fff; border-color: #ed2553; }

        .nh-section-hdr {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding: 7px 14px; font-size: 12px; font-weight: 500;
          color: #8c8c8c; background: #1a1a1a; border-bottom: 1px solid #2b2b2b;
        }
        .nh-row {
          display: flex; align-items: stretch; background: #1f1f1f;
          border-bottom: 1px solid #2b2b2b; min-height: 41px; transition: background 0.08s;
        }
        .nh-row:hover { background: #282828; }
        .nh-row.dragging { opacity: 0.45; background: #333; }
        .nh-cell-main {
          flex: 1; display: flex; align-items: center; padding: 9px 14px;
          gap: 10px; cursor: pointer; overflow: hidden;
        }
        .nh-star-icon { color: #f5b942; font-size: 15px; flex-shrink: 0; width: 18px; text-align: center; }
        .nh-clock-icon { color: #9e9e9e; font-size: 14px; flex-shrink: 0; width: 18px; text-align: center; }
        .nh-tag-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
        .cat-artist { color: #f87171; }
        .dot-artist { background: #f87171; }
        .cat-character { color: #4ade80; }
        .dot-character { background: #4ade80; }
        .cat-copyright, .cat-parody { color: #c084fc; }
        .dot-copyright, .dot-parody { background: #c084fc; }
        .cat-female { color: #f472b6; }
        .dot-female { background: #f472b6; }
        .cat-male { color: #60a5fa; }
        .dot-male { background: #60a5fa; }
        .cat-language, .cat-meta { color: #fbbf24; }
        .dot-language, .dot-meta { background: #fbbf24; }
        .cat-nyaa { color: #38bdf8; }
        .dot-nyaa { background: #38bdf8; }
        .cat-general, .cat-group { color: #d9d9d9; }
        .dot-general, .dot-group { background: #94a3b8; }

        .nh-text {
          color: #d9d9d9; font-size: 14.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .nh-text.mono {
          font-family: "JetBrains Mono", Consolas, Monaco, "Courier New", monospace;
          font-size: 13.5px; letter-spacing: 0.15px; color: #d9d9d9;
        }
        .nh-desc {
          color: #8c8c8c; font-size: 13.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-left: auto; padding-left: 12px;
        }
        .nh-count {
          color: #8c8c8c; font-size: 13px; margin-left: auto; padding-left: 10px; flex-shrink: 0;
        }

        .nh-cell-action {
          width: 40px; display: flex; align-items: center; justify-content: center;
          border-left: 1px solid #2b2b2b; color: #9e9e9e; cursor: pointer;
          font-size: 16px; flex-shrink: 0; background: transparent; transition: background 0.1s, color 0.1s;
        }
        .nh-cell-action:hover { background: #323232; color: #fff; }
        .nh-cell-action.star-cell.active, .nh-cell-action.star-cell:hover { color: #f5b942; }
        .nh-cell-action.del-cell:hover { background: #3a2026; color: #ff6b8b; }
        .nh-cell-action.sec-action { width: 34px; font-size: 13px; color: #707070; }
        .nh-more-row {
          display: flex; align-items: center; justify-content: space-between;
          padding: 9px 14px; background: #1f1f1f; border-bottom: 1px solid #2b2b2b;
          color: #9e9e9e; font-size: 13.5px; cursor: pointer; min-height: 39px;
        }
        .nh-more-row:hover { background: #282828; color: #d9d9d9; }
        .nh-add-fav-btn { color: #9e9e9e; font-size: 13px; cursor: pointer; padding: 2px 6px; border-radius: 3px; }
        .nh-add-fav-btn:hover { color: #f5b942; background: rgba(245, 185, 66, 0.1); }
        .nh-edit-wrap { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 12px; background: #262626; }
        .nh-edit-input { flex: 1; background: #141414; color: #fff; border: 1px solid #555; border-radius: 3px; padding: 6px 10px; font-size: 14px; outline: none; }
        .nh-edit-input:focus { border-color: #ed2553; }
        .nh-edit-save { background: #2ea043; color: #fff; border: none; border-radius: 3px; padding: 6px 12px; cursor: pointer; font-size: 13px; font-weight: 600; }
        .nh-edit-cancel { background: #444; color: #ddd; border: none; border-radius: 3px; padding: 6px 10px; cursor: pointer; font-size: 13px; }
      </style>
      <div class="nh-dropdown" id="nh-dropdown">
        <div id="nh-header-zone"></div>
        <div class="nh-results" id="nh-results"></div>
      </div>
    `;
    dropdownEl = shadow.getElementById("nh-dropdown");
    headerZone = shadow.getElementById("nh-header-zone");
    resultsContainer = shadow.getElementById("nh-results");
  }

  function positionDropdown() {
    if (!activeInput || !hostEl || !dropdownEl) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = activeInput.getBoundingClientRect();
    const isSide = state.settings.panelMode === "side";

    dropdownEl.classList.toggle("side-mode", isSide);

    if (isSide) {
      const width = Math.min(460, Math.max(300, vw - 24));
      let left;
      let top;
      if (state.settings.panelPos && Number.isFinite(state.settings.panelPos.x) && Number.isFinite(state.settings.panelPos.y)) {
        left = Math.max(8, Math.min(state.settings.panelPos.x, vw - width - 8));
        top = Math.max(8, Math.min(state.settings.panelPos.y, vh - 140));
      } else {
        const spaceRight = vw - rect.right - 20;
        if (spaceRight >= 340) {
          left = rect.right + 12;
          top = Math.max(12, Math.min(rect.top, vh - 460));
        } else {
          // Dock to right edge below or above without covering the area directly beneath input when possible
          left = Math.max(8, vw - width - 12);
          top = Math.max(12, Math.min(rect.bottom + 10, vh - 460));
          if (rect.left + rect.width > left && rect.left >= 340) {
            left = Math.max(8, rect.left - width - 12);
            top = Math.max(12, Math.min(rect.top, vh - 460));
          }
        }
      }
      const maxH = Math.max(180, Math.min(560, vh - top - 12));
      hostEl.style.bottom = "";
      hostEl.style.top = `${top}px`;
      hostEl.style.left = `${left}px`;
      hostEl.style.width = `${width}px`;
      dropdownEl.style.maxHeight = `${maxH}px`;
      return;
    }

    // Standard "below" mode with full viewport width & vertical clamping (opens above if near bottom!)
    const group = activeInput.closest(".input-group, form.search, form");
    let width = rect.width;
    let left = rect.left;
    if (group) {
      const gRect = group.getBoundingClientRect();
      width = Math.max(rect.width, gRect.right - rect.left);
    }
    width = Math.min(Math.max(width, 470), Math.max(260, vw - 16));
    left = Math.max(8, Math.min(left, vw - width - 8));

    const spaceBelow = vh - rect.bottom - 10;
    const spaceAbove = rect.top - 10;

    hostEl.style.left = `${left}px`;
    hostEl.style.width = `${width}px`;

    if (spaceBelow < 220 && spaceAbove > spaceBelow) {
      const maxH = Math.max(160, Math.min(560, spaceAbove));
      hostEl.style.top = "";
      hostEl.style.bottom = `${Math.max(8, vh - rect.top)}px`;
      dropdownEl.style.maxHeight = `${maxH}px`;
    } else {
      const maxH = Math.max(160, Math.min(560, Math.max(160, spaceBelow)));
      hostEl.style.bottom = "";
      hostEl.style.top = `${Math.max(8, Math.min(rect.bottom, vh - maxH - 8))}px`;
      dropdownEl.style.maxHeight = `${maxH}px`;
    }
  }

  async function openDropdown() {
    if (!activeInput || !isSiteEnabled() || isPanelSuppressed) return;
    await ensureBuiltinTagDb();
    createDropdownHost();
    isDropdownOpen = true;
    positionDropdown();
    renderDropdownContent();
    hostEl.style.display = "block";
    syncNativeAutocompleteAttr();
  }

  function closeDropdown() {
    isDropdownOpen = false;
    state.editingId = null;
    state.draftNewFav = null;
    state.addingChipInline = false;
    state.showLayoutModal = false;
    if (hostEl) hostEl.style.display = "none";
    syncNativeAutocompleteAttr();
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getCategoryTabsForSite() {
    const cat = getSiteCategory();
    if (cat === "nyaa") {
      return [
        { id: "top", label: "🔥 Все" },
        { id: "groups", label: "🎬 Группы" },
        { id: "video", label: "📺 Видео" },
        { id: "batch", label: "📦 Батчи / Аудио" }
      ];
    }
    if (cat === "exhentai" || cat === "nhentai") {
      return [
        { id: "top", label: "🔥 Топ" },
        { id: "lang", label: "🌐 Язык / Цвет" },
        { id: "female", label: "♀ Девушки" },
        { id: "fetish", label: "💗 Жанры" },
        { id: "male", label: "♂ Мужчины" },
        { id: "parody", label: "🎨 Пародии" }
      ];
    }
    if (cat === "booru") {
      return [
        { id: "top", label: "🔥 Топ" },
        { id: "char", label: "👧 Внешность" },
        { id: "attire", label: "👗 Одежда" },
        { id: "copy", label: "🎬 Тайтлы" },
        { id: "meta", label: "⭐ Качество" }
      ];
    }
    return [{ id: "top", label: "🔥 Популярные" }];
  }

  function getQuickSiteFilters() {
    const cat = getSiteCategory();
    const key = getProfileKey();
    if (cat === "exhentai") {
      return [
        { label: "★ 4+", tag: "rating:4" },
        { label: "★ 5", tag: "rating:5" },
        { label: "📖 20+ стр.", tag: "pages:>20" },
        { label: "📖 50+ стр.", tag: "pages:>50" },
        { label: "📚 100+ стр.", tag: "pages:>100" },
        { label: "🚫 Без AI", tag: '-other:"ai generated$"' },
        { label: "🚫 Без Яоя", tag: "-male:yaoi$" }
      ];
    }
    if (cat === "nhentai") {
      return [
        { label: "📖 20+ стр.", tag: "pages:>20" },
        { label: "📖 50+ стр.", tag: "pages:>50" },
        { label: "📚 100+ стр.", tag: "pages:>100" },
        { label: "🚫 Без AI", tag: '-"ai generated"' },
        { label: "🚫 Без Яоя", tag: "-yaoi" }
      ];
    }
    if (cat === "booru") {
      const scoreTag = key.includes("gelbooru") ? "sort:score:desc" : "order:score";
      return [
        { label: "🔥 По рейтингу", tag: scoreTag },
        { label: "🟢 SFW", tag: "rating:general" },
        { label: "🔞 NSFW", tag: "rating:explicit" },
        { label: "🚫 Без видео", tag: "-animated" }
      ];
    }
    return [];
  }

  function renderChipButtonHtml(chipText, cls, ruDesc, extraClass = "", extraHtml = "", titleOverride = "") {
    const showRu = Boolean(state.settings.showRuTranslations && ruDesc);
    const shortRu = showRu ? (ruDesc.length > 22 ? ruDesc.slice(0, 21) + "…" : ruDesc) : "";
    const tip = titleOverride || (ruDesc ? `${ruDesc} | ЛКМ: +тег | ПКМ: -тег` : "ЛКМ: +тег | ПКМ: -тег (исключить)");
    return `<button type="button" class="chip-btn ${extraClass} ${cls}" data-chip="${escapeHtml(chipText)}" title="${escapeHtml(tip)}">
      <span>${escapeHtml(chipText)}</span>${shortRu ? `<span class="chip-ru">(${escapeHtml(shortRu)})</span>` : ""}${extraHtml}
    </button>`;
  }

  function renderSingleBlock(blockId, trimmedVal, tokens) {
    if (blockId === "chips") {
      let h = `<div class="chips-bar">
        <span class="chips-label" title="ЛКМ: добавить/убрать | ПКМ: исключить (-тег)">Теги (${escapeHtml(getProfileKey())}):</span>`;
      for (const chip of state.chips) {
        const chipState = getChipStateInInput(chip, trimmedVal);
        const cls = chipState === "included" ? "included" : chipState === "excluded" ? "excluded" : "";
        const ruDesc = getTagDescription(chip);
        h += `<span class="chip-wrap">
          ${renderChipButtonHtml(chip, cls, ruDesc)}
          <button type="button" class="chip-del" data-del-chip="${escapeHtml(chip)}" title="Убрать из любимых тегов">×</button>
        </span>`;
      }
      if (state.addingChipInline) {
        h += `<span class="inline-chip-box">
          <input type="text" class="inline-chip-input" id="nh-inline-chip-input" placeholder="Введите тег или кликните ниже..." autocomplete="off" />
          <button type="button" class="chip-add-btn" id="nh-cancel-inline-chip" title="Закрыть">✕</button>
        </span>`;
      } else {
        h += `<button type="button" class="chip-add-btn" id="nh-add-chip" title="Закрепить новый тег в этой строке">+ тег</button>`;
      }
      h += `</div>`;
      return h;
    }

    if (blockId === "frequent") {
      const limit = state.showAllFrequent ? 30 : (state.settings.maxFrequentTags || 12);
      const freqList = getFrequentUserTagsForSite(limit);
      const hasIgnored = state.ignoredTags.length > 0;
      if (!freqList.length && !hasIgnored) return "";
      let h = `<div class="nh-section-hdr">
        <span>🔥 Частые теги из вашего поиска на ${escapeHtml(getProfileKey())} (ЛКМ: + | ПКМ: -)</span>
        <div style="display:flex;gap:10px;align-items:center;">
          ${hasIgnored ? `<span style="cursor:pointer;color:#93c5fd;text-transform:none;" data-action="restore-ignored-tags" title="Вернуть ранее скрытые теги">↺ Скрытые (${state.ignoredTags.length})</span>` : ""}
          ${freqList.length ? `<span style="cursor:pointer;color:#f5b942;text-transform:none;" data-action="toggle-more-freq">${state.showAllFrequent ? "▴ Компактно" : "▾ Ещё"}</span>` : ""}
        </div>
      </div>`;
      if (freqList.length) {
        h += `<div class="chips-bar" style="background:#191c22;">`;
        for (const item of freqList) {
          const chipState = getChipStateInInput(item.tag, trimmedVal);
          const cls = chipState === "included" ? "included" : chipState === "excluded" ? "excluded" : "";
          h += `<span class="chip-wrap">
            ${renderChipButtonHtml(item.tag, cls, "", "freq-btn", `<span class="freq-cnt">${item.count}×</span>`, `Вы искали это ${item.count} раз(а) | ЛКМ: +в поиск | ПКМ: -исключить`)}
            <button type="button" class="chip-del" data-del-freq="${escapeHtml(item.tag)}" title="Скрыть этот тег на этом сайте">×</button>
          </span>`;
        }
        h += `</div>`;
      }
      return h;
    }

    if (blockId === "favorites") {
      const filteredFavs = state.favorites;
      const favLimit = state.showAllSaved ? filteredFavs.length : Math.min(4, filteredFavs.length);
      const visibleFavs = filteredFavs.slice(0, favLimit);
      let h = "";

      // In-memory draft row for "+ Добавить" — NEVER persists empty record on Cancel!
      if (state.draftNewFav) {
        h += `
          <div class="nh-row" data-draft="1">
            <div class="nh-edit-wrap">
              <input type="text" class="nh-edit-input" id="draft-fav-input" value="${escapeHtml(state.draftNewFav.text)}" placeholder="Введите новый запрос для избранного..." />
              <button type="button" class="nh-edit-save" data-action="save-draft-fav">OK</button>
              <button type="button" class="nh-edit-cancel" data-action="cancel-draft-fav">Отмена</button>
            </div>
          </div>`;
      }

      visibleFavs.forEach((fav) => {
        if (state.editingId === fav.id) {
          h += `
            <div class="nh-row" data-id="${escapeHtml(fav.id)}">
              <div class="nh-edit-wrap">
                <input type="text" class="nh-edit-input" id="edit-text-${escapeHtml(fav.id)}" data-edit-id="${escapeHtml(fav.id)}" value="${escapeHtml(fav.text)}" placeholder="Текст запроса..." />
                <button type="button" class="nh-edit-save" data-action="save-edit" data-id="${escapeHtml(fav.id)}">OK</button>
                <button type="button" class="nh-edit-cancel" data-action="cancel-edit">Отмена</button>
              </div>
            </div>`;
          return;
        }
        const isCodeLike = /[\[\]":$]/.test(fav.text);
        h += `
          <div class="nh-row" draggable="true" data-id="${escapeHtml(fav.id)}">
            <div class="nh-cell-main" data-action="run-query" data-query="${escapeHtml(fav.text)}" data-id="${escapeHtml(fav.id)}" title="ЛКМ: искать сразу | СКМ: в новой вкладке | Перетащите строку мышкой для сортировки">
              <span class="nh-star-icon">★</span>
              <span class="nh-text ${isCodeLike ? "mono" : ""}">${escapeHtml(fav.text)}</span>
            </div>
            <div class="nh-cell-action sec-action" data-action="append-query" data-query="${escapeHtml(fav.text)}" title="Добавить к текущему запросу">→</div>
            <div class="nh-cell-action sec-action" data-action="edit-fav" data-id="${escapeHtml(fav.id)}" title="Редактировать">✎</div>
            <div class="nh-cell-action del-cell" data-action="delete-fav" data-id="${escapeHtml(fav.id)}" title="Удалить">×</div>
          </div>`;
      });

      const hiddenFavCount = Math.max(0, filteredFavs.length - 4);
      h += `
        <div class="nh-more-row" data-action="toggle-more-saved">
          <span>${hiddenFavCount > 0
            ? (state.showAllSaved ? "▴ Свернуть сохранённые" : `▾ ${hiddenFavCount} ещё сохранённых`)
            : `▾ Сохранённые (${filteredFavs.length})`}</span>
          <span class="nh-add-fav-btn" data-action="add-new-fav">+ Добавить</span>
        </div>`;
      return h;
    }

    if (blockId === "history") {
      const favSet = new Set(state.favorites.map(f => S.normalizeQueryKey(f.text)));
      const filteredHist = state.history;
      if (!filteredHist.length) return "";
      const histLimit = state.showAllRecent ? filteredHist.length : Math.min(4, filteredHist.length);
      const visibleHist = filteredHist.slice(0, histLimit);
      let h = "";
      visibleHist.forEach(item => {
        const isFav = favSet.has(S.normalizeQueryKey(item.text));
        h += `
          <div class="nh-row">
            <div class="nh-cell-main" data-action="run-query" data-query="${escapeHtml(item.text)}" title="ЛКМ: искать сразу | СКМ: в новой вкладке">
              <span class="nh-clock-icon">🕒</span>
              <span class="nh-text mono">${escapeHtml(item.text)}</span>
              ${(item.count || 1) > 1 ? `<span class="nh-count">${item.count}×</span>` : ""}
            </div>
            <div class="nh-cell-action sec-action" data-action="append-query" data-query="${escapeHtml(item.text)}" title="Добавить к текущему запросу">→</div>
            <div class="nh-cell-action star-cell ${isFav ? "active" : ""}" data-action="${isFav ? "remove-hist-fav" : "add-hist-fav"}" data-query="${escapeHtml(item.text)}" title="${isFav ? "Убрать из избранного" : "Добавить в избранное"}">${isFav ? "★" : "☆"}</div>
            <div class="nh-cell-action del-cell" data-action="delete-hist" data-id="${escapeHtml(item.id)}" title="Удалить">×</div>
          </div>`;
      });
      const hiddenHistCount = Math.max(0, filteredHist.length - 4);
      h += `
        <div class="nh-more-row" data-action="toggle-more-recent">
          <span>${hiddenHistCount > 0
            ? (state.showAllRecent ? "▴ Свернуть недавние" : `▾ ${hiddenHistCount} ещё недавних`)
            : `▾ Недавние (${filteredHist.length})`}</span>
          <span data-action="clear-all-hist" style="font-size:12px;color:#777;">Очистить</span>
        </div>`;
      return h;
    }

    if (blockId === "capsules") {
      if (tokens.length < 1) return "";
      let h = `<div class="capsules-bar">
        <span class="capsule-label">Сейчас в поиске:</span>`;
      tokens.forEach((tok, idx) => {
        const isNeg = tok.startsWith("-");
        h += `<button type="button" class="q-capsule ${isNeg ? "negated" : ""}" data-cap-idx="${idx}" title="ЛКМ: убрать «${escapeHtml(tok)}» | ПКМ: минус (-) | СКМ: кавычки &quot;&quot;">
          <span>${escapeHtml(tok)}</span>
          <span style="opacity:0.75;font-size:10px;">×</span>
        </button>`;
      });
      h += `</div>`;
      return h;
    }

    if (blockId === "operators") {
      const nyaaSel = isNyaaSite() ? getNyaaSelects() : null;
      let h = `<div class="ops-bar">
        <button type="button" class="op-btn" id="op-negate">− Исключить</button>
        <button type="button" class="op-btn" id="op-quote">&quot;&quot; Точно</button>
        <button type="button" class="op-btn" id="op-or">OR</button>`;
      if (isNyaaSite() && nyaaSel) {
        h += `<button type="button" class="op-btn ${nyaaSel.category === "1_2" ? "active" : ""}" data-nyaa-cat="${nyaaSel.category === "1_2" ? "0_0" : "1_2"}">🎬 Anime Eng</button>
        <button type="button" class="op-btn ${nyaaSel.category === "1_4" ? "active" : ""}" data-nyaa-cat="${nyaaSel.category === "1_4" ? "0_0" : "1_4"}">📺 Anime Raw</button>
        <button type="button" class="op-btn ${nyaaSel.category === "3_1" ? "active" : ""}" data-nyaa-cat="${nyaaSel.category === "3_1" ? "0_0" : "3_1"}">📖 Manga</button>
        <button type="button" class="op-btn ${nyaaSel.filter === "1" ? "active" : ""}" data-nyaa-filt="${nyaaSel.filter === "1" ? "0" : "1"}">🚫 No Remakes</button>
        <button type="button" class="op-btn ${nyaaSel.filter === "2" ? "active" : ""}" data-nyaa-filt="${nyaaSel.filter === "2" ? "0" : "2"}">✅ Trusted</button>`;
      } else {
        const quickFilters = getQuickSiteFilters();
        for (const qf of quickFilters) {
          const st = getChipStateInInput(qf.tag, trimmedVal);
          const active = qf.tag.startsWith("-") ? st === "excluded" : st === "included";
          h += `<button type="button" class="op-btn ${active ? "active" : ""}" data-quick-filter="${escapeHtml(qf.tag)}">${escapeHtml(qf.label)}</button>`;
        }
      }
      h += `</div>`;
      return h;
    }

    if (blockId === "catalog") {
      const tabs = getCategoryTabsForSite();
      if (!tabs.some(t => t.id === state.activeTabGroup)) state.activeTabGroup = "top";
      let h = `<div class="catalog-drawer">
        <div class="cat-tabs">`;
      for (const tab of tabs) {
        h += `<button type="button" class="cat-tab ${state.activeTabGroup === tab.id ? "active" : ""}" data-tab-group="${escapeHtml(tab.id)}">${escapeHtml(tab.label)}</button>`;
      }
      h += `</div><div class="chips-bar">`;
      const catItems = queryTagDatabase("", 25, state.activeTabGroup);
      catItems.forEach(item => {
        const formatted = formatTagForSite(item.t);
        const chipState = getChipStateInInput(formatted, trimmedVal);
        const cls = chipState === "included" ? "included" : chipState === "excluded" ? "excluded" : "";
        const tip = item.d ? `${item.d} — ЛКМ: +в поиск | ПКМ: -исключить` : "ЛКМ: +в поиск | ПКМ: -исключить";
        h += renderChipButtonHtml(formatted, cls, item.d || "", "", "", tip);
      });
      h += `</div></div>`;
      return h;
    }

    if (blockId === "autocomplete") {
      const rawVal = activeInput ? (activeInput.value || "") : "";
      const { token } = getCurrentTokenInfo(rawVal);
      const tokenClean = token.replace(/^[-+"]/, "");
      if (tokenClean.length < 1) return "";
      const dbMatches = queryTagDatabase(tokenClean, 8);
      if (!dbMatches.length) return "";
      let h = `<div class="nh-section-hdr">
        <span>💡 Подсказки по вводу (ЛКМ: вставить | ПКМ: исключить)</span>
      </div>`;
      dbMatches.forEach(item => {
        const catCls = escapeHtml(item.c || "general");
        const formatted = formatTagForSite(item.t);
        h += `
          <div class="nh-row">
            <div class="nh-cell-main" data-action="insert-token" data-tag="${escapeHtml(item.t)}">
              <span class="nh-tag-dot dot-${catCls}"></span>
              <span class="nh-text mono cat-${catCls}">${escapeHtml(formatted)}</span>
              ${item.d ? `<span class="nh-desc">— ${escapeHtml(item.d)}</span>` : ""}
            </div>
            <div class="nh-cell-action star-cell" data-action="add-chip-direct" data-tag="${escapeHtml(formatted)}" title="Закрепить в любимых тегах">+</div>
          </div>
        `;
      });
      return h;
    }

    return "";
  }

  function renderInlinePickerListHtml(qStr) {
    const cleanQ = String(qStr || "").trim();
    const matches = queryTagDatabase(cleanQ, 35);
    const chipLowerSet = new Set(state.chips.map(c => c.toLowerCase()));
    let listHtml = `<div class="nh-section-hdr">
      <span>Кликните мышкой по тегу или нажмите Enter, чтобы закрепить его:</span>
    </div>`;
    if (cleanQ && !S.isBrokenNamespaceChip(cleanQ) && !chipLowerSet.has(cleanQ.toLowerCase())) {
      listHtml += `<div class="nh-row" data-action="pick-inline-chip" data-tag="${escapeHtml(cleanQ)}">
        <div class="nh-cell-main">
          <span class="nh-star-icon">+</span>
          <span class="nh-text mono">Закрепить свой тег: «${escapeHtml(cleanQ)}»</span>
        </div>
      </div>`;
    } else if (cleanQ && S.isBrokenNamespaceChip(cleanQ)) {
      listHtml += `<div class="nh-row">
        <div class="nh-cell-main" style="cursor:default;color:#f87171;">
          <span class="nh-text">Допишите значение тега после «:» (неполный префикс не сохраняется)</span>
        </div>
      </div>`;
    }
    matches.forEach(item => {
      const formatted = formatTagForSite(item.t);
      const alreadyPinned = chipLowerSet.has(formatted.toLowerCase()) || chipLowerSet.has(item.t.toLowerCase());
      listHtml += `
        <div class="nh-row" data-action="pick-inline-chip" data-tag="${escapeHtml(formatted)}">
          <div class="nh-cell-main">
            <span class="nh-tag-dot dot-${escapeHtml(item.c || "general")}"></span>
            <span class="nh-text mono cat-${escapeHtml(item.c || "general")}">${escapeHtml(formatted)}</span>
            ${item.d ? `<span class="nh-desc">— ${escapeHtml(item.d)}</span>` : ""}
            ${alreadyPinned ? `<span class="nh-count" style="color:#4ade80;">✓ закреплён</span>` : `<span class="nh-count">+ закрепить</span>`}
          </div>
        </div>`;
    });
    return listHtml;
  }

  function bindInlinePickerListEvents(listContainer) {
    if (!listContainer) return;
    listContainer.querySelectorAll('[data-action="pick-inline-chip"]').forEach(el => {
      el.addEventListener("click", async (e) => {
        e.stopPropagation();
        const tag = el.dataset.tag;
        if (!tag || S.isBrokenNamespaceChip(tag)) {
          showToast("Допишите тег после двоеточия («:»)");
          return;
        }
        const res = await sendProfileOp("ADD_CHIP", { tag });
        if (res && res.ok) {
          showToast(res.added ? `Тег «${tag}» закреплён!` : `Тег «${tag}» уже закреплён`);
        } else if (res && res.error) {
          showToast(res.error);
        }
        const inpVal = shadow.getElementById("nh-inline-chip-input")?.value || "";
        renderDropdownContent(inpVal, { preserveInlineFocus: true });
      });
    });
  }

  function renderDropdownContent(inlineChipQuery = null, { preserveInlineFocus = false } = {}) {
    if (!headerZone || !resultsContainer || !activeInput) return;
    const rawVal = activeInput.value || "";
    const trimmedVal = rawVal.trim();
    const tokens = tokenizeSearchQuery(trimmedVal);
    const isSide = state.settings.panelMode === "side";

    const favActive = trimmedVal.length > 0 && isFavorited(trimmedVal);
    let headerHtml = `<div class="top-mini-bar ${isSide ? "draggable" : ""}" id="ss-top-bar" title="${isSide ? "Потяните за шапку, чтобы переместить панель" : ""}">
      <span>${isSide ? "⋮⋮ " : ""}Сайт: <strong style="color:#d4d4d4;">${escapeHtml(getProfileKey())}</strong></span>
      <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
        ${trimmedVal.length > 0 ? `<button type="button" class="mini-btn" data-action="${favActive ? "remove-current-fav" : "add-current-fav"}" style="color:${favActive ? "#f5b942" : "#d4d4d4"};" title="${favActive ? "Убрать текущий запрос из Избранного" : "Сохранить текущий запрос в Избранное"}">${favActive ? "★ В избранном" : "☆ В избранное"}</button>` : ""}
        <button type="button" class="mini-btn ${isSide ? "active" : ""}" id="toggle-side-btn" title="${isSide ? "Вернуть панель под строку поиска" : "Сдвинуть панель в сторону, чтобы открыть встроенное меню сайта"}">${isSide ? "⇤ Под строку" : "⇥ В сторону"}</button>
        <button type="button" class="mini-btn" id="hide-panel-btn" title="Свернуть панель и не открывать при вводе (Esc / Alt+S)">− Скрыть</button>
        <button type="button" class="mini-btn ${state.showLayoutModal ? "active" : ""}" id="toggle-builder-btn" title="Настроить отображаемые блоки и их порядок">⚙️</button>
        <button type="button" class="mini-btn run-btn" id="op-submit" title="Запустить поиск мышкой">🔍 Найти</button>
      </div>
    </div>`;

    if (state.showLayoutModal) {
      headerHtml += `<div class="builder-panel">
        <div class="builder-title">
          <span>⚙️ КОНСТРУКТОР БЛОКОВ (галочка — вкл/выкл, ▲/▼ — порядок):</span>
          <div style="display:flex;gap:5px;">
            ${state.ignoredTags.length > 0 ? `<button type="button" class="mini-btn" data-action="restore-ignored-tags">↺ Скрытые (${state.ignoredTags.length})</button>` : ""}
            <button type="button" class="mini-btn" id="reset-layout-btn" title="Вернуть стандартный порядок">↺ Сброс</button>
          </div>
        </div>`;
      state.blockLayout.forEach((b, idx) => {
        headerHtml += `<div class="builder-row">
          <label class="builder-left">
            <input type="checkbox" data-toggle-block="${escapeHtml(b.id)}" ${b.enabled ? "checked" : ""} />
            <span style="color:${b.enabled ? "#fff" : "#71717a"};font-weight:${b.enabled ? "600" : "400"};">${idx + 1}. ${escapeHtml(b.label)}</span>
          </label>
          <div class="builder-arrows">
            <button type="button" class="arr-btn" data-move-block="${idx}" data-dir="-1" ${idx === 0 ? "disabled" : ""} title="Поднять выше">▲</button>
            <button type="button" class="arr-btn" data-move-block="${idx}" data-dir="1" ${idx === state.blockLayout.length - 1 ? "disabled" : ""} title="Опустить ниже">▼</button>
          </div>
        </div>`;
      });
      headerHtml += `</div>`;
    }

    headerZone.innerHTML = headerHtml;

    // Inline "+ тег" picker mode — preserve input DOM/value/focus across typing!
    if (state.addingChipInline) {
      const qStr = inlineChipQuery !== null ? inlineChipQuery : "";
      let pickerHtml = renderSingleBlock("chips", trimmedVal, tokens);
      pickerHtml += `<div id="nh-inline-picker-list">${renderInlinePickerListHtml(qStr)}</div>`;
      resultsContainer.innerHTML = pickerHtml;
      const inp = shadow.getElementById("nh-inline-chip-input");
      if (inp && qStr) {
        inp.value = qStr;
      }
      bindAllDropdownEvents();
      if (preserveInlineFocus && inp) {
        inp.focus();
        try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {}
      }
      return;
    }

    let bodyHtml = "";
    for (const block of state.blockLayout) {
      if (!block.enabled) continue;
      bodyHtml += renderSingleBlock(block.id, trimmedVal, tokens);
    }

    resultsContainer.innerHTML = bodyHtml;
    bindAllDropdownEvents();
  }

  function setupSideDrag(topBarEl) {
    if (!topBarEl || state.settings.panelMode !== "side") return;
    topBarEl.addEventListener("mousedown", (e) => {
      if (e.target.closest("button, input")) return;
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const rect = hostEl.getBoundingClientRect();
      const origLeft = rect.left;
      const origTop = rect.top;
      let latestPos = { x: origLeft, y: origTop };

      const onMove = (ev) => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const w = hostEl.offsetWidth || 420;
        const nextX = Math.max(8, Math.min(origLeft + (ev.clientX - startX), vw - w - 8));
        const nextY = Math.max(8, Math.min(origTop + (ev.clientY - startY), vh - 120));
        latestPos = { x: Math.round(nextX), y: Math.round(nextY) };
        hostEl.style.left = `${latestPos.x}px`;
        hostEl.style.top = `${latestPos.y}px`;
        hostEl.style.bottom = "";
        dropdownEl.style.maxHeight = `${Math.max(160, Math.min(560, vh - latestPos.y - 12))}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        updateSettingsPatch({ panelMode: "side", panelPos: latestPos });
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  function bindAllDropdownEvents() {
    if (!dropdownEl) return;

    dropdownEl.onmousedown = (e) => {
      if (e.target.tagName !== "INPUT") e.preventDefault();
    };

    setupSideDrag(shadow.getElementById("ss-top-bar"));

    shadow.getElementById("hide-panel-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      suppressPanel();
    });

    shadow.getElementById("toggle-side-btn")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const nextMode = state.settings.panelMode === "side" ? "below" : "side";
      await updateSettingsPatch({ panelMode: nextMode, panelPos: null });
      positionDropdown();
      renderDropdownContent();
      syncNativeAutocompleteAttr();
      showToast(nextMode === "side" ? "Панель сдвинута в сторону (можно перетащить)" : "Панель возвращена под строку поиска");
    });

    shadow.getElementById("toggle-builder-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      state.showLayoutModal = !state.showLayoutModal;
      renderDropdownContent();
    });

    shadow.getElementById("reset-layout-btn")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      state.blockLayout = S.clone(S.DEFAULT_BLOCK_LAYOUT);
      await saveBlockLayout();
      renderDropdownContent();
      showToast("Стандартные блоки восстановлены!");
    });

    shadow.querySelectorAll("[data-toggle-block]").forEach(cb => {
      cb.addEventListener("change", async (e) => {
        e.stopPropagation();
        const id = cb.dataset.toggleBlock;
        const item = state.blockLayout.find(b => b.id === id);
        if (item) {
          item.enabled = cb.checked;
          await saveBlockLayout();
          renderDropdownContent();
        }
      });
    });

    shadow.querySelectorAll("[data-move-block]").forEach(btn => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.moveBlock);
        const dir = Number(btn.dataset.dir);
        const targetIdx = idx + dir;
        if (targetIdx >= 0 && targetIdx < state.blockLayout.length) {
          const temp = state.blockLayout[idx];
          state.blockLayout[idx] = state.blockLayout[targetIdx];
          state.blockLayout[targetIdx] = temp;
          await saveBlockLayout();
          renderDropdownContent();
        }
      });
    });

    // Capsules (LMB: remove, RMB: negate, MMB: quotes)
    shadow.querySelectorAll("[data-cap-idx]").forEach(cap => {
      const idx = Number(cap.dataset.capIdx);
      cap.addEventListener("click", (e) => {
        e.stopPropagation();
        removeTokenAtIndex(idx);
      });
      cap.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleNegateTokenAtIndex(idx);
      });
      cap.addEventListener("auxclick", (e) => {
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
          toggleQuoteTokenAtIndex(idx);
        }
      });
    });

    // Chips & Frequent Tags (LMB: +tag / toggle negative chip, RMB: invert)
    shadow.querySelectorAll(".chip-btn[data-chip]").forEach(btn => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleChipInInput(btn.dataset.chip, "include");
      });
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleChipInInput(btn.dataset.chip, "exclude");
      });
    });

    // Delete pinned chip (never refills defaults!)
    shadow.querySelectorAll("[data-del-chip]").forEach(delBtn => {
      delBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const chip = delBtn.dataset.delChip;
        await sendProfileOp("DELETE_CHIP", { tag: chip });
        renderDropdownContent();
      });
    });

    // Ignore frequent tag
    shadow.querySelectorAll("[data-del-freq]").forEach(delBtn => {
      delBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const fTag = delBtn.dataset.delFreq;
        await sendProfileOp("IGNORE_TAG", { tag: fTag });
        renderDropdownContent();
      });
    });

    shadow.getElementById("nh-add-chip")?.addEventListener("click", (e) => {
      e.stopPropagation();
      state.addingChipInline = true;
      renderDropdownContent("", { preserveInlineFocus: true });
    });

    shadow.getElementById("nh-cancel-inline-chip")?.addEventListener("click", (e) => {
      e.stopPropagation();
      state.addingChipInline = false;
      renderDropdownContent();
    });

    const inlineInp = shadow.getElementById("nh-inline-chip-input");
    if (inlineInp) {
      // ONLY re-render the list container below — NEVER recreate the input element while typing!
      inlineInp.addEventListener("input", () => {
        const listEl = shadow.getElementById("nh-inline-picker-list");
        if (listEl) {
          listEl.innerHTML = renderInlinePickerListHtml(inlineInp.value);
          bindInlinePickerListEvents(listEl);
        }
      });
      inlineInp.addEventListener("keydown", async (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const val = inlineInp.value.trim();
          if (val) {
            if (S.isBrokenNamespaceChip(val)) {
              showToast("Допишите тег после двоеточия («:»)");
              return;
            }
            const res = await sendProfileOp("ADD_CHIP", { tag: val });
            if (res && res.ok) {
              showToast(res.added ? `Тег «${val}» закреплён!` : `Тег «${val}» уже закреплён`);
            }
          }
          state.addingChipInline = false;
          renderDropdownContent();
          if (activeInput) activeInput.focus();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          state.addingChipInline = false;
          renderDropdownContent();
          if (activeInput) activeInput.focus();
        }
      });
      bindInlinePickerListEvents(shadow.getElementById("nh-inline-picker-list"));
    }

    // Keyboard shortcuts (Enter / Escape) for favorite edit & draft inputs
    const draftInp = shadow.getElementById("draft-fav-input");
    if (draftInp) {
      draftInp.addEventListener("keydown", async (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const text = S.normalizeQueryText(draftInp.value);
          if (text) {
            state.draftNewFav = null;
            await addFavorite(text);
          }
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          state.draftNewFav = null;
          renderDropdownContent();
        }
      });
    }

    shadow.querySelectorAll(".nh-edit-input[data-edit-id]").forEach(editInp => {
      editInp.addEventListener("keydown", async (e) => {
        const id = editInp.dataset.editId;
        if (e.key === "Enter") {
          e.preventDefault();
          const text = S.normalizeQueryText(editInp.value);
          if (text) {
            await sendProfileOp("EDIT_FAVORITE", {
              id,
              text,
              learnedTags: extractMeaningfulTagsFromQuery(text)
            });
          }
          state.editingId = null;
          renderDropdownContent();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          state.editingId = null;
          renderDropdownContent();
        }
      });
    });

    shadow.getElementById("op-negate")?.addEventListener("click", (e) => { e.stopPropagation(); negateLastToken(); });
    shadow.getElementById("op-quote")?.addEventListener("click", (e) => { e.stopPropagation(); wrapLastTokenWithQuotes(); });
    shadow.getElementById("op-or")?.addEventListener("click", (e) => { e.stopPropagation(); appendTokenToInput("OR"); });
    shadow.getElementById("op-submit")?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (activeInput) submitSearch(activeInput.value);
    });

    shadow.querySelectorAll("[data-nyaa-cat]").forEach(btn => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        applyNyaaSelects({ category: btn.dataset.nyaaCat });
        renderDropdownContent();
      });
    });
    shadow.querySelectorAll("[data-nyaa-filt]").forEach(btn => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        applyNyaaSelects({ filter: btn.dataset.nyaaFilt });
        renderDropdownContent();
      });
    });
    shadow.querySelectorAll("[data-quick-filter]").forEach(btn => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleChipInInput(btn.dataset.quickFilter, "include");
      });
    });

    shadow.querySelectorAll("[data-tab-group]").forEach(tabBtn => {
      tabBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.activeTabGroup = tabBtn.dataset.tabGroup;
        renderDropdownContent();
      });
    });

    shadow.querySelectorAll("[data-action]").forEach(el => {
      if (el.dataset.action === "pick-inline-chip") return; // already bound by bindInlinePickerListEvents

      el.addEventListener("auxclick", (e) => {
        if (e.button === 1 && el.dataset.action === "run-query") {
          e.preventDefault();
          e.stopPropagation();
          const favItem = el.dataset.id ? state.favorites.find(f => f.id === el.dataset.id) : null;
          submitSearch(el.dataset.query, favItem || null, true);
        }
      });

      if (el.dataset.action === "insert-token") {
        el.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          replaceLastTokenWith(el.dataset.tag, true);
        });
      }

      el.addEventListener("click", async (e) => {
        e.stopPropagation();
        const action = el.dataset.action;

        if (action === "insert-token") {
          replaceLastTokenWith(el.dataset.tag, false);
        } else if (action === "add-chip-direct") {
          const tag = el.dataset.tag;
          if (!tag || S.isBrokenNamespaceChip(tag)) {
            showToast("Неполный тег нельзя закрепить");
            return;
          }
          const res = await sendProfileOp("ADD_CHIP", { tag });
          renderDropdownContent();
          if (res && res.ok) {
            showToast(res.added ? `Тег «${tag}» закреплён!` : `Тег «${tag}» уже закреплён`);
          }
        } else if (action === "toggle-more-freq") {
          state.showAllFrequent = !state.showAllFrequent;
          renderDropdownContent();
        } else if (action === "restore-ignored-tags") {
          await sendProfileOp("RESTORE_IGNORED_TAGS");
          renderDropdownContent();
          showToast("Скрытые частые теги восстановлены!");
        } else if (action === "submit-current") {
          if (activeInput) submitSearch(activeInput.value);
        } else if (action === "add-current-fav") {
          if (activeInput) await addFavorite(activeInput.value);
        } else if (action === "remove-current-fav") {
          if (activeInput) await removeFavoriteByText(activeInput.value);
        } else if (action === "run-query") {
          const favItem = el.dataset.id ? state.favorites.find(f => f.id === el.dataset.id) : null;
          submitSearch(el.dataset.query, favItem || null, false);
        } else if (action === "append-query") {
          appendTokenToInput(el.dataset.query);
        } else if (action === "edit-fav") {
          state.draftNewFav = null;
          state.editingId = el.dataset.id;
          renderDropdownContent();
          shadow.getElementById(`edit-text-${state.editingId}`)?.focus();
        } else if (action === "cancel-edit") {
          state.editingId = null;
          renderDropdownContent();
        } else if (action === "save-edit") {
          const id = el.dataset.id;
          const textInp = shadow.getElementById(`edit-text-${id}`);
          const text = textInp ? S.normalizeQueryText(textInp.value) : "";
          if (text) {
            await sendProfileOp("EDIT_FAVORITE", {
              id,
              text,
              learnedTags: extractMeaningfulTagsFromQuery(text)
            });
          }
          state.editingId = null;
          renderDropdownContent();
        } else if (action === "delete-fav") {
          await sendProfileOp("REMOVE_FAVORITE", { id: el.dataset.id });
          updateInbarButtons();
          renderDropdownContent();
        } else if (action === "toggle-more-saved") {
          state.showAllSaved = !state.showAllSaved;
          renderDropdownContent();
        } else if (action === "add-new-fav") {
          const initialText = (activeInput && activeInput.value.trim()) || "";
          state.editingId = null;
          state.draftNewFav = { text: initialText };
          state.showAllSaved = true;
          renderDropdownContent();
          shadow.getElementById("draft-fav-input")?.focus();
        } else if (action === "save-draft-fav") {
          const inp = shadow.getElementById("draft-fav-input");
          const text = inp ? S.normalizeQueryText(inp.value) : "";
          state.draftNewFav = null;
          if (text) {
            await addFavorite(text);
          } else {
            renderDropdownContent();
          }
        } else if (action === "cancel-draft-fav") {
          state.draftNewFav = null;
          renderDropdownContent();
        } else if (action === "add-hist-fav") {
          await addFavorite(el.dataset.query);
        } else if (action === "remove-hist-fav") {
          await removeFavoriteByText(el.dataset.query);
        } else if (action === "delete-hist") {
          await sendProfileOp("DELETE_HISTORY", { id: el.dataset.id });
          renderDropdownContent();
        } else if (action === "toggle-more-recent") {
          state.showAllRecent = !state.showAllRecent;
          renderDropdownContent();
        } else if (action === "clear-all-hist") {
          await sendProfileOp("CLEAR_HISTORY");
          renderDropdownContent();
        }
      });
    });

    shadow.querySelectorAll(".nh-row[draggable='true']").forEach(row => {
      row.addEventListener("dragstart", (e) => {
        dragSrcFavId = row.dataset.id || null;
        row.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
      });
      row.addEventListener("dragover", (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; });
      row.addEventListener("drop", async (e) => {
        e.preventDefault();
        const targetId = row.dataset.id || null;
        if (dragSrcFavId && targetId && dragSrcFavId !== targetId) {
          await sendProfileOp("REORDER_FAVORITES", { fromId: dragSrcFavId, toId: targetId });
          renderDropdownContent();
        }
      });
      row.addEventListener("dragend", () => { row.classList.remove("dragging"); dragSrcFavId = null; });
    });
  }

  function extractPageTagName(target) {
    if (!target) return "";
    if (target.id && target.id.startsWith("ta_")) {
      return target.id.slice(3).replace(/_/g, " ");
    }
    const cat = getSiteCategory();
    if (cat === "booru" && target.href) {
      try {
        const u = new URL(target.href, location.href);
        const tagsParam = u.searchParams.get("tags");
        if (tagsParam) {
          const decoded = tagsParam.trim();
          if (decoded && !decoded.includes(" ") && decoded.length <= 60) {
            return decoded;
          }
        }
      } catch (e) {}
    }
    let rawName = (target.querySelector(".name")?.textContent || target.textContent || "").trim();
    if (!rawName || rawName.length > 55) return "";
    rawName = rawName.replace(/\s*\(\d+\)$/, "").replace(/\s+\d+[kKmM]?$/, "").trim();
    if (cat === "booru") {
      rawName = rawName.replace(/\s+/g, "_");
    }
    return rawName;
  }

  function initPageTagCollector() {
    if (hoverPillHost) return;
    hoverPillHost = document.createElement("div");
    hoverPillHost.id = "nyaa-smart-hover-tag-pill";
    hoverPillHost.style.cssText = "position:fixed;z-index:2147483645;display:none;";
    document.body.appendChild(hoverPillHost);
    hoverPillShadow = hoverPillHost.attachShadow({ mode: "open" });
    hoverPillShadow.innerHTML = `
      <style>
        .pill-wrap { display: inline-flex; gap: 3px; padding-bottom: 4px; }
        .pill-btn {
          background: #18181b; color: #f4f4f5; border: 1px solid #ed2553;
          border-radius: 4px; padding: 2px 6px; font-size: 11px; font-weight: 700;
          cursor: pointer; box-shadow: 0 3px 10px rgba(0,0,0,0.55);
          font-family: -apple-system, sans-serif;
        }
        .pill-btn:hover { background: #2ea043; border-color: #4ade80; color: #fff; }
        .pill-btn.add-search { background: #1e3a8a; border-color: #3b82f6; }
      </style>
      <div class="pill-wrap">
        <button type="button" class="pill-btn add-search" id="search-add-btn" title="Клик: добавить этот тег в строку поиска">🔍+в поиск</button>
        <button type="button" class="pill-btn" id="collect-btn" title="Клик: закрепить этот тег в любимых чипсах">📌+чипс</button>
      </div>
    `;

    hoverPillHost.addEventListener("mouseenter", () => {
      clearTimeout(hoverHideTimer);
    });
    hoverPillHost.addEventListener("mouseleave", () => {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = setTimeout(() => {
        if (hoverPillHost) hoverPillHost.style.display = "none";
      }, 200);
    });

    const collectBtn = hoverPillShadow.getElementById("collect-btn");
    const searchAddBtn = hoverPillShadow.getElementById("search-add-btn");

    searchAddBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!hoveredTagText) return;
      if (!activeInput || !activeInput.isConnected) {
        const found = findSearchInput();
        if (found) attachToInput(found);
      }
      if (!activeInput) {
        showToast("Поле поиска не найдено на этой странице");
        return;
      }
      const formatted = formatTagForSite(hoveredTagText);
      const added = addChipToInputIdempotent(hoveredTagText);
      if (added) {
        await sendProfileOp("LEARN_TAGS", { tags: extractMeaningfulTagsFromQuery(formatted), weight: 1 });
        showToast(`Добавлено в поиск: ${formatted}`);
      } else {
        showToast(`Уже в поиске: ${formatted}`);
      }
    });

    collectBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!hoveredTagText) return;
      const formatted = formatTagForSite(hoveredTagText);
      if (S.isBrokenNamespaceChip(formatted)) {
        showToast("Неполный тег нельзя закрепить");
        return;
      }
      const res = await sendProfileOp("ADD_CHIP", { tag: formatted });
      if (isDropdownOpen) renderDropdownContent();
      showToast(res && res.added ? `Закреплено в чипсах: ${formatted}` : `Уже в чипсах: ${formatted}`);
    });
  }

  function onGlobalMouseDown(e) {
    if (state.pickingElement) return;
    // In side-docked mode, keep the panel open while interacting with the site's native dropdown!
    if (state.settings.panelMode === "side") return;
    const path = e.composedPath ? e.composedPath() : [];
    if (
      (activeInput && path.includes(activeInput)) ||
      (hostEl && path.includes(hostEl)) ||
      (inbarHost && path.includes(inbarHost)) ||
      (hoverPillHost && path.includes(hoverPillHost))
    ) {
      return;
    }
    closeDropdown();
  }

  function onGlobalKeyDown(e) {
    if (!isSiteEnabled()) return;
    // Alt+S toggles panel visibility/suppression anytime
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === "KeyS" || (e.key && e.key.toLowerCase() === "s"))) {
      e.preventDefault();
      if (!activeInput || !activeInput.isConnected) {
        const found = findSearchInput();
        if (found) attachToInput(found);
      }
      if (activeInput) {
        togglePanelSuppression();
      }
    }
  }

  function onGlobalFocusIn(e) {
    if (!isSiteEnabled() || state.pickingElement) return;
    const target = e.target;
    if (!target || (target.tagName !== "INPUT" && target.tagName !== "TEXTAREA")) return;
    // Re-attach cleanly when an SPA replaces the search input in DOM!
    if (!activeInput || !activeInput.isConnected) {
      const found = findSearchInput();
      if (found) {
        attachToInput(found);
        if (found === target && !isPanelSuppressed) {
          openDropdown();
        }
      }
    }
  }

  function onGlobalResizeOrScroll() {
    if (activeInput) {
      positionInbarControls();
      if (isDropdownOpen) positionDropdown();
    }
  }

  function onGlobalMouseOver(e) {
    if (!isSiteEnabled() || state.settings?.pageTagHover === false || !hoverPillHost) {
      if (hoverPillHost) hoverPillHost.style.display = "none";
      return;
    }
    const target = e.target && typeof e.target.closest === "function"
      ? e.target.closest("a.tag, .tag a, #taglist a, .search-tag, a[href*='/tag/'], a[href*='tags=']")
      : null;
    if (!target) {
      if (hoverPillHost.contains(e.target)) {
        clearTimeout(hoverHideTimer);
        return;
      }
      clearTimeout(hoverHideTimer);
      hoverHideTimer = setTimeout(() => {
        if (hoverPillHost) hoverPillHost.style.display = "none";
      }, 220);
      return;
    }
    clearTimeout(hoverHideTimer);
    const rawName = extractPageTagName(target);
    if (!rawName) return;
    hoveredTagText = rawName;
    const rect = target.getBoundingClientRect();
    // Position flush with top of tag (no dead gap!) so cursor moves cleanly onto the pill
    hoverPillHost.style.top = `${Math.max(4, rect.top - 22)}px`;
    hoverPillHost.style.left = `${Math.min(window.innerWidth - 140, Math.max(4, rect.left))}px`;
    hoverPillHost.style.display = "block";
  }

  function onGlobalPageTagClick(e) {
    if (!isSiteEnabled() || !activeInput || !e.altKey) return;
    const target = e.target && typeof e.target.closest === "function"
      ? e.target.closest("a.tag, .tag a, #taglist a, .search-tag, a[href*='/tag/'], a[href*='tags=']")
      : null;
    if (!target) return;
    const rawName = extractPageTagName(target);
    if (!rawName) return;
    e.preventDefault();
    e.stopPropagation();
    const formatted = formatTagForSite(rawName);
    const added = addChipToInputIdempotent(rawName);
    if (added) {
      sendProfileOp("LEARN_TAGS", { tags: extractMeaningfulTagsFromQuery(formatted), weight: 1 });
      showToast(`Добавлено в поиск: ${formatted}`);
    } else {
      showToast(`Уже в поиске: ${formatted}`);
    }
  }

  function attachGlobalListeners() {
    if (globalListenersAttached) return;
    globalListenersAttached = true;
    document.addEventListener("mousedown", onGlobalMouseDown);
    document.addEventListener("keydown", onGlobalKeyDown, true);
    document.addEventListener("focusin", onGlobalFocusIn, true);
    window.addEventListener("resize", onGlobalResizeOrScroll);
    window.addEventListener("scroll", onGlobalResizeOrScroll, true);
    document.addEventListener("mouseover", onGlobalMouseOver);
    document.addEventListener("click", onGlobalPageTagClick, true);
  }

  function detachGlobalListeners() {
    if (!globalListenersAttached) return;
    globalListenersAttached = false;
    document.removeEventListener("mousedown", onGlobalMouseDown);
    document.removeEventListener("keydown", onGlobalKeyDown, true);
    document.removeEventListener("focusin", onGlobalFocusIn, true);
    window.removeEventListener("resize", onGlobalResizeOrScroll);
    window.removeEventListener("scroll", onGlobalResizeOrScroll, true);
    document.removeEventListener("mouseover", onGlobalMouseOver);
    document.removeEventListener("click", onGlobalPageTagClick, true);
  }

  function attachToInput(input) {
    if (!input || activeInput === input) return;
    if (activeInput) {
      restoreNativeAutocompleteAttr();
    }
    activeInput = input;
    createInbarControls(activeInput);

    if (!activeInput.dataset.smartSearchInputBound) {
      activeInput.dataset.smartSearchInputBound = "1";
      activeInput.addEventListener("focus", () => {
        if (isSiteEnabled()) {
          updateInbarButtons();
          if (!isPanelSuppressed) openDropdown();
        }
      });
      activeInput.addEventListener("click", () => {
        if (isSiteEnabled() && !isPanelSuppressed) openDropdown();
      });
      activeInput.addEventListener("input", () => {
        if (!isSiteEnabled()) return;
        updateInbarButtons();
        if (isPanelSuppressed) return;
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
          if (isPanelSuppressed) return;
          if (!isDropdownOpen) openDropdown();
          else renderDropdownContent();
        }, 60);
      });
      activeInput.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          if (isDropdownOpen) {
            suppressPanel();
          }
        } else if (e.key === "Enter" && activeInput.value.trim()) {
          recordQueryToHistory(activeInput.value);
        }
      });
    }

    const form = activeInput.closest("form");
    if (form && !form.dataset.smartSearchBound) {
      form.dataset.smartSearchBound = "1";
      form.addEventListener("submit", () => {
        if (activeInput && activeInput.value.trim()) {
          recordQueryToHistory(activeInput.value);
        }
      });
    }
  }

  function detachUI() {
    closeDropdown();
    detachGlobalListeners();
    clearTimeout(hoverHideTimer);
    if (inbarHost) { inbarHost.remove(); inbarHost = null; }
    if (hoverPillHost) { hoverPillHost.remove(); hoverPillHost = null; }
    if (activeInput) {
      restoreNativeAutocompleteAttr();
      if (activeInput.dataset.origPaddingRightSaved) {
        activeInput.style.paddingRight = activeInput.dataset.origPaddingRight;
      }
    }
    activeInput = null;
  }

  async function initOrRefresh() {
    const enabled = await loadState(false);
    if (!enabled) {
      detachUI();
      return;
    }
    attachGlobalListeners();
    await captureSearchQueryFromPageUrl();
    const input = findSearchInput();
    if (input) {
      attachToInput(input);
      positionInbarControls();
      updateInbarButtons();
    }
    initPageTagCollector();
  }

  chrome.storage.onChanged.addListener(async (changes) => {
    const reloadCustomDb = Boolean(changes.customTagDatabase);
    const enabled = await loadState(reloadCustomDb);
    if (!enabled) {
      detachUI();
      return;
    }
    attachGlobalListeners();
    initPageTagCollector();
    if (hoverPillHost && state.settings.pageTagHover === false) {
      hoverPillHost.style.display = "none";
    }
    if (!activeInput || !activeInput.isConnected) {
      const input = findSearchInput();
      if (input) attachToInput(input);
    }
    updateInbarButtons();
    if (isDropdownOpen) {
      positionDropdown();
      // Do not clobber user's live typing inside inline chip / favorite edit / draft input!
      const isEditingInline = Boolean(state.addingChipInline || state.editingId || state.draftNewFav);
      if (!isEditingInline) {
        renderDropdownContent();
      }
      syncNativeAutocompleteAttr();
    }
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "START_PICKER") {
      startElementPicker();
      sendResponse({ ok: true });
    } else if (msg.type === "FAVORITES_UPDATED") {
      loadState(false).then((enabled) => {
        if (!enabled) return;
        updateInbarButtons();
        if (isDropdownOpen && !state.addingChipInline && !state.editingId && !state.draftNewFav) {
          renderDropdownContent();
        }
      });
    }
  });

  function buildSafeSelectorForElement(target) {
    const tag = target.tagName.toLowerCase();
    const candidates = [];

    if (target.id) {
      candidates.push(`#${CSS.escape(target.id)}`);
    }
    if (target.name) {
      candidates.push(`${tag}[name="${CSS.escape(target.name)}"]`);
    }
    if (target.classList && target.classList.length > 0) {
      const escapedClasses = Array.from(target.classList)
        .filter(Boolean)
        .map(c => `.${CSS.escape(c)}`)
        .join("");
      if (escapedClasses) {
        candidates.push(`${tag}${escapedClasses}`);
      }
    }
    const placeholder = target.getAttribute("placeholder");
    if (placeholder) {
      candidates.push(`${tag}[placeholder="${CSS.escape(placeholder)}"]`);
    }
    candidates.push(tag);

    for (const sel of candidates) {
      try {
        if (document.querySelector(sel) === target) {
          return sel;
        }
      } catch (e) {}
    }
    return candidates[0] || tag;
  }

  function startElementPicker() {
    state.pickingElement = true;
    const banner = document.createElement("div");
    banner.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);background:#ed2553;color:#fff;padding:8px 16px;border-radius:6px;z-index:2147483647;font-family:sans-serif;font-size:13px;box-shadow:0 4px 12px rgba(0,0,0,0.4);";
    banner.textContent = "Кликните на нужное поле поиска на странице (или нажмите Esc для отмены)";
    document.body.appendChild(banner);

    const onClick = async (e) => {
      const target = e.target && typeof e.target.closest === "function"
        ? e.target.closest("input, textarea")
        : null;
      if (target) {
        e.preventDefault();
        e.stopPropagation();
        cleanup();
        const selector = buildSafeSelectorForElement(target);
        const host = getCleanHostname();
        state.customSelectors[host] = selector;
        await safeSendMessage({
          type: "SAVE_CUSTOM_SELECTOR",
          hostname: host,
          selector,
          autoEnable: true
        });
        await loadState(false);
        detachUI();
        isPanelSuppressed = false;
        attachGlobalListeners();
        initPageTagCollector();
        attachToInput(target);
        openDropdown();
        showToast("Поле поиска сохранено!");
      }
    };
    const onKey = (e) => { if (e.key === "Escape") cleanup(); };
    function cleanup() {
      state.pickingElement = false;
      banner.remove();
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
    }
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
  }

  initOrRefresh();
})();
