(function () {
  if (window.__nyaaSmartSearchLoaded) return;
  window.__nyaaSmartSearchLoaded = true;

  const S = window.SmartSearchShared;
  if (!S) return;
  const I = S.ICONS;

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
    isLoadingDb: false,
    showAllSaved: false,
    showAllRecent: false,
    showAllFrequent: false,
    showLayoutModal: false,
    editingId: null,
    draftNewFav: null,
    addingChipInline: false,
    activeTabGroup: "top",
    pickingElement: false,
    confirmClearHistUntil: 0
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
  let confirmClearHistTimer = null;
  let isDropdownOpen = false;
  let isPanelSuppressed = false;
  let globalListenersAttached = false;
  let dragSrcFavId = null;
  let searchDebounceTimer = null;
  let lastAutoRecordedUrlQuery = "";
  let cachedTagDescMap = null;
  let cachedTagPool = null;
  let contextInvalidated = false;

  const SESSION_REC_KEY = "__ss_last_recorded_v36";
  const SESSION_URL_KEY = "__ss_last_url_v36";

  function getCleanHostname() {
    return S.cleanHostname(location.hostname);
  }

  function getProfileKey() {
    return S.getProfileKey(location.hostname);
  }

  function getSiteCategory() {
    return S.getSiteCategory(getProfileKey());
  }

  function isNyaaFamilySite() {
    return S.hasNyaaSelects(getProfileKey());
  }

  function isSukebeiSite() {
    return getProfileKey() === "sukebei.nyaa.si";
  }

  function isSiteEnabled() {
    return S.isDomainEnabled(location.hostname, state.enabledDomains, state.disabledDomains);
  }

  function resolveEffectiveTheme() {
    const t = state.settings?.theme || "dark";
    if (t === "light" || t === "dark") return t;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }

  function applyThemeToOverlays() {
    const theme = resolveEffectiveTheme();
    if (dropdownEl) dropdownEl.setAttribute("data-theme", theme);
    if (inbarShadow) {
      const wrap = inbarShadow.querySelector(".inbar-wrap");
      if (wrap) wrap.setAttribute("data-theme", theme);
    }
    if (hoverPillShadow) {
      const wrap = hoverPillShadow.querySelector(".pill-wrap");
      if (wrap) wrap.setAttribute("data-theme", theme);
    }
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
      if (isContextInvalidatedError(err)) contextInvalidated = true;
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
    applyThemeToOverlays();
  }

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
      const res = await safeSendMessage({ type: "GET_BUILTIN_TAG_DB" });
      if (res && res.ok && res.db) {
        state.builtinTagDb = res.db;
      } else {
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
    } else if (cat === "sukebei") {
      const seenSk = new Set();
      for (const item of [...(db.nyaa || []), ...(db.hentai || [])]) {
        if (!item.t || S.isBrokenNamespaceChip(item.t)) continue;
        const cleanT = item.t.replace(/^(female|male|other|language|parody):/i, "");
        if (seenSk.has(cleanT.toLowerCase())) continue;
        seenSk.add(cleanT.toLowerCase());
        pool.push({ t: cleanT, c: item.c, g: item.g, d: item.d || "", p: item.p });
      }
    } else if (cat === "exhentai") {
      pool = [...(db.hentai || [])];
    } else if (cat === "nhentai") {
      const seenNh = new Set();
      for (const item of (db.hentai || [])) {
        if (!item.t || S.isBrokenNamespaceChip(item.t)) continue;
        const cleanT = item.t.replace(/^(female|male|other|language):/i, "");
        if (seenNh.has(cleanT.toLowerCase())) continue;
        seenNh.add(cleanT.toLowerCase());
        pool.push({ t: cleanT, c: item.c, g: item.g, d: item.d || "", p: item.p });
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
    if (cat === "nyaa" || cat === "sukebei" || cat === "all") {
      ["1080p", "720p", "2160p", "4k", "hevc", "x265", "x264", "av1", "10bit", "batch", "complete", "bd", "bdrip", "web-dl", "webrip", "flac", "ost", "uncensored", "censored", "-chinese"].forEach(t => set.add(t));
    }
    if (cat === "nhentai" || cat === "exhentai" || cat === "sukebei" || cat === "all") {
      ["uncensored", "censored", "russian", "english", "translated", "japanese", "chinese", "-yaoi", "-futanari", "stockings", "nakadashi", "defloration", "milf", "ahegao", "anal", "blowjob", "paizuri", "femdom", "netorare", "yuri", "yaoi"].forEach(t => set.add(t));
    }
    if (cat === "booru" || cat === "all") {
      ["1girl", "solo", "highres", "absurdres", "long_hair", "short_hair", "breasts", "blush", "smile", "thighhighs", "-animated"].forEach(t => set.add(t));
    }
    for (const c of state.chips) set.add(c.toLowerCase());
    if (state.builtinTagDb) {
      const sections = cat === "nyaa" ? [state.builtinTagDb.nyaa]
        : cat === "sukebei" ? [state.builtinTagDb.nyaa, state.builtinTagDb.hentai]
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
    const enabled = await loadEnabledStatusOnly();
    if (!enabled) return false;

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
    applyThemeToOverlays();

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
      await sendProfileOp("ENSURE_PROFILE");
    }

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
      } catch (e) {}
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
    if (!isNyaaFamilySite()) return { category: "0_0", filter: "0" };
    const catSelect = document.querySelector('select[name="c"]');
    const filterSelect = document.querySelector('select[name="f"]');
    return {
      category: catSelect ? catSelect.value : "0_0",
      filter: filterSelect ? filterSelect.value : "0"
    };
  }

  function applyNyaaSelects(item) {
    if (!item || !isNyaaFamilySite()) return;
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

    const hiddenNames = new Set(
      Array.from(form.querySelectorAll('input[type="hidden"][name]')).map(el => el.name)
    );
    for (const key of Array.from(url.searchParams.keys())) {
      if ((key === "p" || key === "page") && !hiddenNames.has(key)) {
        url.searchParams.delete(key);
      }
    }

    for (const [k, v] of fd.entries()) {
      if (typeof v === "string") url.searchParams.set(k, v);
    }
    if (activeInput && activeInput.name) {
      url.searchParams.set(activeInput.name, queryText.trim());
    }
    if (isNyaaFamilySite()) {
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
    } catch (e) {}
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
      showToast(res.added ? "Добавлено в избранное" : "Уже в избранном");
    }
  }

  async function removeFavoriteWithUndo(payload) {
    const res = await sendProfileOp("REMOVE_FAVORITE", payload);
    updateInbarButtons();
    if (isDropdownOpen) renderDropdownContent();
    if (res && res.removed && res.removedItem) {
      const savedItem = res.removedItem;
      const savedIndex = res.removedIndex;
      showToast("Удалено из избранного", {
        duration: 5000,
        actionLabel: "Отменить",
        onAction: async () => {
          await sendProfileOp("RESTORE_FAVORITE", { item: savedItem, index: savedIndex });
          updateInbarButtons();
          if (isDropdownOpen) renderDropdownContent();
          showToast("Избранное восстановлено");
        }
      });
    }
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

  function showToast(msg, opts = {}) {
    if (!document.body) return;
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const isLight = resolveEffectiveTheme() === "light";
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.setAttribute("role", "status");
      toastEl.setAttribute("aria-live", "polite");
      document.body.appendChild(toastEl);
    }
    const { vw, vx } = getVisibleViewport();
    const maxToastW = Math.max(200, Math.round(vw - 24));
    const isNarrowVV = window.visualViewport && window.visualViewport.width < window.innerWidth - 2;
    const horizPos = isNarrowVV ? `left:${Math.round(vx + 12)}px;right:auto;` : `right:12px;left:auto;`;
    const bg = isLight ? "#ffffff" : "#18181b";
    const fg = isLight ? "#15803d" : "#4ade80";
    const border = isLight ? "#166534" : "#1f7a34";
    const hasAction = Boolean(opts.actionLabel && typeof opts.onAction === "function");
    toastEl.style.cssText = `position:fixed;bottom:16px;${horizPos}max-width:${maxToastW}px;background:${bg};color:${fg};border:1px solid ${border};padding:8px 12px;border-radius:6px;font-family:-apple-system,sans-serif;font-size:13px;font-weight:600;z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,0.45);transition:${reduced ? "none" : "opacity 0.18s"};pointer-events:${hasAction ? "auto" : "none"};opacity:1;display:flex;align-items:center;gap:10px;flex-wrap:wrap;box-sizing:border-box;`;
    toastEl.textContent = "";

    const msgSpan = document.createElement("span");
    msgSpan.textContent = msg;
    toastEl.appendChild(msgSpan);

    if (hasAction) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = opts.actionLabel;
      btn.style.cssText = `background:${isLight ? "#166534" : "#1f7a34"};color:#ffffff;border:none;border-radius:4px;padding:4px 10px;min-height:24px;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;`;
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        clearTimeout(toastEl._timer);
        toastEl.style.opacity = "0";
        toastEl.style.pointerEvents = "none";
        await opts.onAction();
      });
      toastEl.appendChild(btn);
    }

    clearTimeout(toastEl._timer);
    toastEl._timer = setTimeout(() => {
      if (toastEl) {
        toastEl.style.opacity = "0";
        toastEl.style.pointerEvents = "none";
      }
    }, opts.duration || 2000);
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
          gap: 4px; pointer-events: auto; height: 100%; padding-right: 4px;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .ib-btn {
          display: inline-flex; align-items: center; justify-content: center;
          width: 24px; height: 24px; border-radius: 50%; border: none;
          background: rgba(63, 63, 70, 0.9); color: #f4f4f5;
          font-size: 12px; line-height: 1; cursor: pointer; padding: 0;
          transition: background 0.12s, color 0.12s; user-select: none;
        }
        .ib-btn:hover { background: #52525b; color: #ffffff; }
        .ib-btn:focus-visible { outline: 2px solid #60a5fa; outline-offset: 1px; }
        .ib-btn.clear-btn:hover { background: #d11a46; color: #ffffff; }
        .ib-btn.word-btn { border-radius: 4px; width: 24px; }
        .ib-btn.toggle-btn { background: #27272a; color: #fcd34d; border: 1px solid #8a6423; }
        .ib-btn.toggle-btn.suppressed { background: #d11a46; color: #ffffff; border-color: #ff809b; }
        .ib-btn.toggle-btn:hover { background: #b8143b; color: #ffffff; border-color: #ff809b; }
        .inbar-wrap[data-theme="light"] .ib-btn {
          background: rgba(226, 232, 240, 0.95); color: #1e293b; border: 1px solid #cbd5e1;
        }
        .inbar-wrap[data-theme="light"] .ib-btn:hover { background: #cbd5e1; color: #0f172a; }
        .inbar-wrap[data-theme="light"] .ib-btn.clear-btn:hover { background: #c81440; color: #ffffff; border-color: #c81440; }
        .inbar-wrap[data-theme="light"] .ib-btn.toggle-btn { background: #fef3c7; color: #92400e; border-color: #d97706; }
        .inbar-wrap[data-theme="light"] .ib-btn.toggle-btn.suppressed { background: #c81440; color: #ffffff; border-color: #a60f35; }
        .hidden { display: none !important; }
        @media (prefers-reduced-motion: reduce) {
          .ib-btn { transition: none !important; }
        }
      </style>
      <div class="inbar-wrap" data-theme="${resolveEffectiveTheme()}">
        <button type="button" class="ib-btn word-btn hidden" id="ib-del-word" aria-label="Стереть последнее слово или тег" title="Стереть последнее слово / тег (⌫)">${I.backspace(13)}</button>
        <button type="button" class="ib-btn clear-btn hidden" id="ib-clear" aria-label="Очистить всю строку поиска" title="Очистить всю строку (×)">${I.close(13)}</button>
        <button type="button" class="ib-btn toggle-btn hidden" id="ib-toggle-panel" aria-label="Показать или скрыть панель Smart Search (Alt+S)" title="Показать / скрыть панель Smart Search (Alt+S)">${I.starFilled(12)}</button>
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

  function isInputCoveredByModal(input, rect) {
    try {
      const cx = Math.min(window.innerWidth - 2, Math.max(2, rect.left + Math.min(rect.width * 0.35, 60)));
      const cy = Math.min(window.innerHeight - 2, Math.max(2, rect.top + rect.height / 2));
      const topEl = document.elementFromPoint(cx, cy);
      if (!topEl) return false;
      if (topEl === input || input.contains(topEl)) return false;
      if (topEl === inbarHost || topEl === hostEl || topEl === hoverPillHost || topEl === toastEl) return false;
      if (topEl.closest && topEl.closest("label") && input.id && topEl.closest("label").htmlFor === input.id) return false;
      return true;
    } catch (e) {
      return false;
    }
  }

  function positionInbarControls() {
    if (!activeInput || !inbarHost) return;
    if (!isElementVisible(activeInput)) {
      inbarHost.style.display = "none";
      return;
    }
    const rect = activeInput.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight || isInputCoveredByModal(activeInput, rect)) {
      inbarHost.style.display = "none";
      return;
    }
    inbarHost.style.display = "block";
    const wrapHeight = Math.min(rect.height, 34);
    const hasText = (activeInput.value || "").length > 0;
    const neededWidth = isPanelSuppressed ? (hasText ? 88 : 32) : 60;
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
      activeInput.style.paddingRight = isPanelSuppressed ? "90px" : "62px";
    } else {
      clearBtn.classList.add("hidden");
      wordBtn.classList.add("hidden");
      activeInput.style.paddingRight = isPanelSuppressed ? "36px" : activeInput.dataset.origPaddingRight;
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
          --bg: #1f1f1f;
          --bg-alt: #1b1b1b;
          --bg-bar: #191919;
          --bg-freq: #191c22;
          --bg-cap: #181c24;
          --bg-hover: #282828;
          --bg-btn: #262626;
          --bg-btn-hover: #353535;
          --bg-input: #141414;
          --border: #363636;
          --divider: #2b2b2b;
          --text: #ececec;
          --text-strong: #ffffff;
          --muted: #a3a3a3;
          --sec-action: #a3a3a3;
          --disabled-label: #a1a1aa;
          --accent: #d11a46;
          --accent-hover: #b8143b;
          --accent-text: #ffffff;
          --active-bg: #25487a;
          --active-border: #4a76b8;
          --active-text: #ffffff;
          --save-bg: #1f7a34;
          --save-text: #ffffff;
          --cancel-bg: #3f3f46;
          --cancel-text: #f4f4f5;
          --star: #f5b942;
          --link-warn: #fcd34d;
          --link-blue: #93c5fd;
          --err: #f87171;
          --ok: #4ade80;
          --inc-bg: #6b4c1b;
          --inc-border: #b8862d;
          --inc-text: #fff3d1;
          --inc-sub: #f5deb3;
          --exc-bg: #521824;
          --exc-border: #b8324f;
          --exc-text: #ffd4dd;
          --exc-sub: #fbcfe8;
          --freq-bg: #22262e;
          --freq-border: #3a4354;
          --cap-bg: #263859;
          --cap-border: #4a6b96;
          --cap-text: #e6f0ff;
          --del-hover-bg: #4a1c26;
          --del-hover-text: #ff99af;
          --focus: #60a5fa;
          --scroll-track: #1a1a1a;
          --scroll-thumb: #525252;
          --cat-artist: #f87171;
          --cat-character: #4ade80;
          --cat-copyright: #c084fc;
          --cat-female: #f472b6;
          --cat-male: #60a5fa;
          --cat-language: #fbbf24;
          --cat-nyaa: #38bdf8;
          --cat-general: #ececec;

          background: var(--bg);
          color: var(--text);
          border: 1px solid var(--border);
          box-shadow: 0 12px 28px rgba(0, 0, 0, 0.58);
          font-family: "Noto Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
          font-size: 14px;
          line-height: 1.4;
          max-height: 560px;
          display: flex;
          flex-direction: column;
          user-select: none;
        }
        .nh-dropdown[data-theme="light"] {
          --bg: #ffffff;
          --bg-alt: #f8fafc;
          --bg-bar: #f1f5f9;
          --bg-freq: #f1f5f9;
          --bg-cap: #eff6ff;
          --bg-hover: #e2e8f0;
          --bg-btn: #f1f5f9;
          --bg-btn-hover: #e2e8f0;
          --bg-input: #ffffff;
          --border: #cbd5e1;
          --divider: #e2e8f0;
          --text: #1e293b;
          --text-strong: #0f172a;
          --muted: #475569;
          --sec-action: #475569;
          --disabled-label: #475569;
          --accent: #c81440;
          --accent-hover: #a60f35;
          --accent-text: #ffffff;
          --active-bg: #1d4ed8;
          --active-border: #1e40af;
          --active-text: #ffffff;
          --save-bg: #166534;
          --save-text: #ffffff;
          --cancel-bg: #e2e8f0;
          --cancel-text: #1e293b;
          --star: #b45309;
          --link-warn: #92400e;
          --link-blue: #1d4ed8;
          --err: #b91c1c;
          --ok: #15803d;
          --inc-bg: #fef3c7;
          --inc-border: #d97706;
          --inc-text: #78350f;
          --inc-sub: #92400e;
          --exc-bg: #fee2e2;
          --exc-border: #dc2626;
          --exc-text: #7f1d1d;
          --exc-sub: #991b1b;
          --freq-bg: #e2e8f0;
          --freq-border: #94a3b8;
          --cap-bg: #dbeafe;
          --cap-border: #3b82f6;
          --cap-text: #1e3a8a;
          --del-hover-bg: #fee2e2;
          --del-hover-text: #991b1b;
          --focus: #2563eb;
          --scroll-track: #f1f5f9;
          --scroll-thumb: #94a3b8;
          --cat-artist: #b91c1c;
          --cat-character: #15803d;
          --cat-copyright: #7e22ce;
          --cat-female: #be185d;
          --cat-male: #1d4ed8;
          --cat-language: #a16207;
          --cat-nyaa: #0369a1;
          --cat-general: #1e293b;
          box-shadow: 0 12px 28px rgba(15, 23, 42, 0.22);
        }

        .nh-dropdown.side-mode {
          border-radius: 6px;
          overflow: hidden;
        }
        .nh-results {
          overflow-y: auto;
          overflow-x: hidden;
          flex: 1;
        }
        .nh-results::-webkit-scrollbar { width: 10px; }
        .nh-results::-webkit-scrollbar-track { background: var(--scroll-track); }
        .nh-results::-webkit-scrollbar-thumb { background: var(--scroll-thumb); }

        button:focus-visible,
        input:focus-visible {
          outline: 2px solid var(--focus);
          outline-offset: -2px;
        }

        .top-mini-bar {
          display: flex; align-items: center; justify-content: space-between; gap: 6px;
          padding: 6px 10px; background: var(--bg-bar); border-bottom: 1px solid var(--divider);
          font-size: 12px; color: var(--muted); flex-wrap: wrap;
        }
        .top-mini-bar.draggable { cursor: move; }
        .site-badge {
          display: inline-flex; align-items: center; gap: 4px;
          max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        .site-badge strong { color: var(--text-strong); }
        .nh-dropdown.compact .site-prefix { display: none; }
        .nh-dropdown.compact .kbd-hint { display: none; }
        .nh-dropdown.compact .builder-btn-text { display: none; }
        .top-actions { display: flex; gap: 5px; align-items: center; flex-wrap: wrap; }

        .mini-btn {
          background: var(--bg-btn); color: var(--text); border: 1px solid var(--border);
          border-radius: 4px; padding: 3px 8px; min-height: 26px; font-size: 12px; cursor: pointer;
          display: inline-flex; align-items: center; gap: 4px;
          font-family: inherit; transition: background 0.12s, color 0.12s;
        }
        .mini-btn:hover { background: var(--bg-btn-hover); color: var(--text-strong); }
        .mini-btn.active { background: var(--active-bg); color: var(--active-text); border-color: var(--active-border); }
        .mini-btn.run-btn {
          background: var(--accent); color: var(--accent-text); border-color: var(--accent); font-weight: 600;
        }
        .mini-btn.run-btn:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
        .mini-btn.fav-active { color: var(--star); }
        .kbd-hint {
          font-size: 12px; font-family: ui-monospace, Consolas, monospace;
          padding: 0 4px; border-radius: 3px;
          border: 1px solid var(--border); color: var(--muted); line-height: 1.35;
        }

        .builder-panel {
          padding: 10px 12px; background: var(--bg-alt); border-bottom: 1px solid var(--divider);
        }
        .builder-title {
          font-size: 12.5px; font-weight: 700; color: var(--text-strong); margin-bottom: 8px;
          display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
        }
        .builder-row {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding: 5px 8px; background: var(--bg-btn); border: 1px solid var(--border);
          border-radius: 4px; margin-bottom: 4px; font-size: 13px;
        }
        .builder-left {
          display: flex; align-items: center; gap: 8px; cursor: pointer; flex: 1; min-width: 0;
        }
        .builder-left span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .builder-arrows { display: inline-flex; gap: 4px; flex-shrink: 0; }
        .arr-btn {
          background: var(--bg-alt); color: var(--text); border: 1px solid var(--border);
          border-radius: 3px; width: 26px; height: 24px; cursor: pointer; padding: 0;
          display: inline-flex; align-items: center; justify-content: center;
        }
        .arr-btn:hover:not(:disabled) { background: var(--bg-btn-hover); color: var(--text-strong); }
        .arr-btn:disabled { opacity: 0.35; cursor: not-allowed; }

        .chips-bar {
          display: flex; align-items: center; flex-wrap: wrap; gap: 7px;
          padding: 10px 12px; background: var(--bg-alt); border-bottom: 1px solid var(--divider);
          max-width: 100%;
        }
        .chips-bar.freq-bar { background: var(--bg-freq); }
        .chips-label { font-size: 12px; color: var(--muted); margin-right: 4px; font-weight: 500; }
        .chip-wrap { display: inline-flex; align-items: center; position: relative; max-width: 100%; }
        .chip-btn {
          background: var(--bg-btn); color: var(--text); border: 1px solid var(--border);
          border-radius: 4px; padding: 4px 10px; min-height: 28px; font-size: 13px; cursor: pointer;
          transition: background 0.12s, color 0.12s, border-color 0.12s;
          font-family: "JetBrains Mono", Consolas, Monaco, "Courier New", monospace;
          letter-spacing: 0.1px;
          display: inline-flex; align-items: center; gap: 6px;
          max-width: 100%; min-width: 0;
        }
        .chip-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
        .chip-btn:hover { background: var(--bg-btn-hover); color: var(--text-strong); border-color: var(--muted); }
        .chip-btn.included { background: var(--inc-bg); color: var(--inc-text); border-color: var(--inc-border); }
        .chip-btn.excluded { background: var(--exc-bg); color: var(--exc-text); border-color: var(--exc-border); text-decoration: line-through; }
        .chip-btn.freq-btn { background: var(--freq-bg); border-color: var(--freq-border); color: var(--text); }
        .chip-btn.freq-btn:hover { background: var(--bg-btn-hover); color: var(--text-strong); }
        .chip-btn.freq-btn.included { background: var(--inc-bg); color: var(--inc-text); border-color: var(--inc-border); }
        .chip-btn.freq-btn.excluded { background: var(--exc-bg); color: var(--exc-text); border-color: var(--exc-border); }

        .freq-cnt { font-size: 12px; color: var(--muted); font-family: "Noto Sans", sans-serif; flex-shrink: 0; }
        .chip-ru { font-size: 12px; color: var(--muted); font-family: "Noto Sans", sans-serif; font-weight: 400; flex-shrink: 0; }
        .chip-btn.included .chip-ru,
        .chip-btn.included .freq-cnt { color: var(--inc-sub); }
        .chip-btn.excluded .chip-ru,
        .chip-btn.excluded .freq-cnt { color: var(--exc-sub); }

        /* Hitbox expanded via ::after, visible on hover AND keyboard focus-within / focus-visible! (T-02, T-12) */
        .chip-del {
          position: absolute; top: -7px; right: -7px;
          width: 18px; height: 18px; border-radius: 50%;
          background: var(--bg-btn-hover); color: var(--text-strong); border: 1px solid var(--muted);
          display: inline-flex; align-items: center; justify-content: center;
          padding: 0; cursor: pointer; z-index: 5;
          opacity: 0; pointer-events: none; transition: opacity 0.12s;
        }
        .chip-del::after { content: ""; position: absolute; inset: -4px; }
        .chip-wrap:hover .chip-del,
        .chip-wrap:focus-within .chip-del,
        .chip-del:focus-visible { opacity: 1; pointer-events: auto; }
        .chip-del:hover { background: var(--accent); color: var(--accent-text); border-color: var(--accent); }

        .chip-add-btn {
          background: transparent; color: var(--muted); border: 1px dashed var(--border);
          border-radius: 4px; padding: 4px 10px; min-height: 28px; font-size: 12.5px; cursor: pointer;
          display: inline-flex; align-items: center; gap: 4px; font-family: inherit;
        }
        .chip-add-btn:hover { color: var(--text-strong); border-color: var(--muted); }
        .inline-chip-box { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; }
        .inline-chip-input {
          background: var(--bg-input); color: var(--text-strong); border: 1px solid var(--accent);
          border-radius: 4px; padding: 4px 9px; font-size: 13px; width: 190px; max-width: 100%;
        }

        .capsules-bar {
          display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
          padding: 8px 12px; background: var(--bg-cap); border-bottom: 1px solid var(--divider);
        }
        .capsule-label { font-size: 12px; color: var(--muted); margin-right: 4px; }
        .q-capsule {
          display: inline-flex; align-items: center; gap: 5px;
          background: var(--cap-bg); color: var(--cap-text); border: 1px solid var(--cap-border);
          border-radius: 4px; padding: 3px 9px; min-height: 26px; font-size: 12.5px; cursor: pointer;
          font-family: "JetBrains Mono", Consolas, monospace; max-width: 100%;
        }
        .q-capsule:hover { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
        .q-capsule.negated {
          background: var(--exc-bg); color: var(--exc-text); border-color: var(--exc-border); text-decoration: line-through;
        }

        .ops-bar {
          display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
          padding: 8px 12px; background: var(--bg-alt); border-bottom: 1px solid var(--divider);
        }
        .op-btn {
          background: var(--bg-btn); color: var(--text); border: 1px solid var(--border);
          border-radius: 4px; padding: 4px 9px; min-height: 28px; font-size: 12.5px; cursor: pointer;
          font-family: inherit;
        }
        .op-btn:hover { background: var(--bg-btn-hover); color: var(--text-strong); }
        .op-btn.active { background: var(--active-bg); color: var(--active-text); border-color: var(--active-border); }

        .catalog-drawer { background: var(--bg-alt); border-bottom: 1px solid var(--divider); }
        .cat-tabs {
          display: flex; align-items: center; gap: 6px; overflow-x: auto;
          padding: 8px 12px; background: var(--bg-bar); border-bottom: 1px solid var(--divider);
        }
        .cat-tab {
          background: var(--bg-btn); color: var(--muted); border: 1px solid var(--border);
          border-radius: 4px; padding: 4px 10px; min-height: 28px; font-size: 12px;
          cursor: pointer; white-space: nowrap; font-family: inherit;
        }
        .cat-tab:hover { color: var(--text-strong); }
        .cat-tab.active { background: var(--accent); color: var(--accent-text); border-color: var(--accent); font-weight: 600; }

        .nh-section-hdr {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding: 7px 12px; font-size: 12px; font-weight: 500;
          color: var(--muted); background: var(--bg-bar); border-bottom: 1px solid var(--divider);
        }
        .hdr-actions { display: inline-flex; gap: 8px; align-items: center; flex-shrink: 0; }
        .hdr-link-btn {
          appearance: none; background: transparent; border: none; padding: 2px 4px; min-height: 24px;
          cursor: pointer; font-size: 12px; font-family: inherit; color: var(--link-warn);
          white-space: nowrap; flex-shrink: 0; display: inline-flex; align-items: center; gap: 3px;
          border-radius: 3px;
        }
        .hdr-link-btn.blue { color: var(--link-blue); }
        .hdr-link-btn.muted { color: var(--muted); }
        .hdr-link-btn.danger { color: var(--err); font-weight: 600; }
        .hdr-link-btn:hover { background: var(--bg-hover); }

        .nh-row {
          display: flex; align-items: stretch; background: var(--bg);
          border-bottom: 1px solid var(--divider); min-height: 41px; transition: background 0.08s;
        }
        .nh-row:hover { background: var(--bg-hover); }
        .nh-row.dragging { opacity: 0.45; }

        /* Accessible button for main row action (T-01) */
        .nh-cell-main {
          appearance: none; background: transparent; border: none; text-align: left; font-family: inherit;
          flex: 1; display: flex; align-items: center; padding: 8px 12px; min-width: 0;
          gap: 9px; cursor: pointer; overflow: hidden; color: var(--text);
        }
        .nh-star-icon { color: var(--star); flex-shrink: 0; display: inline-flex; align-items: center; }
        .nh-clock-icon { color: var(--muted); flex-shrink: 0; display: inline-flex; align-items: center; }
        .nh-tag-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
        .cat-artist { color: var(--cat-artist); }
        .dot-artist { background: var(--cat-artist); }
        .cat-character { color: var(--cat-character); }
        .dot-character { background: var(--cat-character); }
        .cat-copyright, .cat-parody { color: var(--cat-copyright); }
        .dot-copyright, .dot-parody { background: var(--cat-copyright); }
        .cat-female { color: var(--cat-female); }
        .dot-female { background: var(--cat-female); }
        .cat-male { color: var(--cat-male); }
        .dot-male { background: var(--cat-male); }
        .cat-language, .cat-meta { color: var(--cat-language); }
        .dot-language, .dot-meta { background: var(--cat-language); }
        .cat-nyaa { color: var(--cat-nyaa); }
        .dot-nyaa { background: var(--cat-nyaa); }
        .cat-general, .cat-group { color: var(--cat-general); }
        .dot-general, .dot-group { background: var(--muted); }

        .nh-text {
          color: var(--text); font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .nh-text.mono {
          font-family: "JetBrains Mono", Consolas, Monaco, "Courier New", monospace;
          font-size: 13.5px; letter-spacing: 0.1px;
        }
        .nh-desc {
          color: var(--muted); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-left: auto; padding-left: 10px;
        }
        .nh-count {
          color: var(--muted); font-size: 12.5px; margin-left: auto; padding-left: 8px; flex-shrink: 0;
        }

        /* Accessible button for square row actions (T-01, T-07) */
        .nh-cell-action {
          appearance: none; background: transparent; border: none; border-left: 1px solid var(--divider);
          width: 38px; min-height: 38px; display: inline-flex; align-items: center; justify-content: center;
          color: var(--sec-action); cursor: pointer; flex-shrink: 0; padding: 0;
          transition: background 0.1s, color 0.1s;
        }
        .nh-cell-action:hover { background: var(--bg-btn-hover); color: var(--text-strong); }
        .nh-cell-action.star-cell.active, .nh-cell-action.star-cell:hover { color: var(--star); }
        .nh-cell-action.del-cell:hover { background: var(--del-hover-bg); color: var(--del-hover-text); }
        .nh-cell-action.sec-action { width: 34px; }

        .nh-more-row {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding: 6px 12px; background: var(--bg); border-bottom: 1px solid var(--divider);
          color: var(--muted); font-size: 13px; min-height: 38px;
        }
        .nh-more-toggle {
          appearance: none; background: transparent; border: none; color: var(--muted);
          font-size: 13px; font-family: inherit; cursor: pointer; padding: 4px 6px; min-height: 28px;
          display: inline-flex; align-items: center; gap: 5px; border-radius: 4px;
        }
        .nh-more-toggle:hover { background: var(--bg-hover); color: var(--text-strong); }
        .nh-more-static { font-size: 13px; color: var(--muted); padding: 4px 6px; }

        .nh-add-fav-btn {
          appearance: none; background: transparent; border: none; font-family: inherit;
          color: var(--muted); font-size: 13px; cursor: pointer; padding: 4px 8px; min-height: 28px;
          border-radius: 4px; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
        }
        .nh-add-fav-btn:hover { color: var(--star); background: var(--bg-hover); }

        .nh-edit-wrap { display: flex; align-items: center; gap: 6px; width: 100%; padding: 6px 10px; background: var(--bg-btn); }
        .nh-edit-input { flex: 1; min-width: 0; background: var(--bg-input); color: var(--text-strong); border: 1px solid var(--border); border-radius: 4px; padding: 6px 9px; font-size: 13.5px; }
        .nh-edit-input:focus { border-color: var(--accent); }
        .nh-edit-save { background: var(--save-bg); color: var(--save-text); border: none; border-radius: 4px; padding: 6px 12px; min-height: 30px; cursor: pointer; font-size: 13px; font-weight: 600; font-family: inherit; }
        .nh-edit-cancel { background: var(--cancel-bg); color: var(--cancel-text); border: none; border-radius: 4px; padding: 6px 10px; min-height: 30px; cursor: pointer; font-size: 13px; font-family: inherit; }

        .empty-panel-box {
          padding: 18px 14px; text-align: center; background: var(--bg); color: var(--muted); font-size: 13px;
          display: flex; flex-direction: column; align-items: center; gap: 10px;
        }

        @media (prefers-reduced-motion: reduce) {
          *, *::before, *::after {
            transition-duration: 0.01ms !important;
            animation-duration: 0.01ms !important;
          }
        }

        @media (forced-colors: active) {
          .chip-btn.included { border: 2px solid Highlight; }
          .chip-btn.excluded { border: 2px dashed Highlight; }
          .mini-btn.run-btn, .cat-tab.active { border: 2px solid Highlight; }
        }
      </style>
      <div class="nh-dropdown" id="nh-dropdown" role="region" aria-label="Умная панель поиска Smart Search" data-theme="${resolveEffectiveTheme()}">
        <div id="nh-header-zone"></div>
        <div class="nh-results" id="nh-results"></div>
      </div>
    `;
    dropdownEl = shadow.getElementById("nh-dropdown");
    headerZone = shadow.getElementById("nh-header-zone");
    resultsContainer = shadow.getElementById("nh-results");

    // Keyboard row navigation inside dropdown (ArrowUp / ArrowDown / Escape) (T-01)
    dropdownEl.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (state.addingChipInline || state.editingId || state.draftNewFav) return;
        e.preventDefault();
        suppressPanel();
        if (activeInput) activeInput.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const active = shadow.activeElement;
        if (active && active.tagName === "INPUT") return;
        const rows = Array.from(shadow.querySelectorAll(".nh-cell-main"));
        if (!rows.length) return;
        const curIdx = rows.indexOf(active);
        if (curIdx >= 0) {
          e.preventDefault();
          const nextIdx = e.key === "ArrowDown" ? Math.min(rows.length - 1, curIdx + 1) : Math.max(0, curIdx - 1);
          rows[nextIdx].focus();
        }
      }
    });
  }

  function getVisibleViewport() {
    const vv = window.visualViewport;
    const vw = vv ? Math.min(window.innerWidth, vv.width) : window.innerWidth;
    const vh = vv ? Math.min(window.innerHeight, vv.height) : window.innerHeight;
    const vx = vv ? vv.offsetLeft : 0;
    const vy = vv ? vv.offsetTop : 0;
    return { vw, vh, vx, vy };
  }

  function getAdjacentSubmitRight(input, rect) {
    const form = input.closest("form");
    if (!form) return rect.right;
    const btn = form.querySelector('button[type="submit"], button:not([type]), input[type="submit"]');
    if (!btn || !isElementVisible(btn)) return rect.right;
    const br = btn.getBoundingClientRect();
    // Only extend anchor if the submit button sits right next to the input on the same horizontal row
    if (br.left >= rect.right - 6 && br.left <= rect.right + 24 && Math.abs(br.top - rect.top) < 36) {
      return br.right;
    }
    return rect.right;
  }

  function positionDropdown() {
    if (!activeInput || !hostEl || !dropdownEl) return;
    const { vw, vh, vx, vy } = getVisibleViewport();
    const rect = activeInput.getBoundingClientRect();
    const isSide = state.settings.panelMode === "side";
    let sidePlacement = "right";

    dropdownEl.classList.toggle("side-mode", isSide);

    if (isSide) {
      let width = Math.min(460, Math.max(260, vw - 24));
      let left;
      let top;
      if (state.settings.panelPos && Number.isFinite(state.settings.panelPos.x) && Number.isFinite(state.settings.panelPos.y)) {
        left = Math.max(vx + 8, Math.min(state.settings.panelPos.x, vx + vw - width - 8));
        top = Math.max(vy + 8, Math.min(state.settings.panelPos.y, vy + vh - 140));
        sidePlacement = "custom";
      } else {
        const rightAnchor = getAdjacentSubmitRight(activeInput, rect);
        const canDockSide = vw >= 560;
        const spaceRight = canDockSide ? ((vx + vw) - rightAnchor - 20) : 0;
        const clampedRectLeft = Math.min(rect.left, vx + vw);
        const spaceLeft = canDockSide ? (clampedRectLeft - vx - 20) : 0;
        if (spaceRight >= 280) {
          width = Math.min(460, spaceRight, vw - 16);
          left = rightAnchor + 12;
          top = Math.max(vy + 12, Math.min(rect.top, vy + vh - 460));
          sidePlacement = "right";
        } else if (spaceLeft >= 280) {
          // Clamp width strictly to available spaceLeft & viewport so panel NEVER covers activeInput or overflows! (T-04)
          width = Math.min(460, spaceLeft, vw - 16);
          left = Math.max(vx + 8, clampedRectLeft - width - 12);
          top = Math.max(vy + 12, Math.min(rect.top, vy + vh - 460));
          sidePlacement = "left";
        } else {
          // Narrow screen (e.g. 360px): park in lower half leaving ~190px below input open for native dropdown! (T-04)
          width = Math.max(240, vw - 16);
          left = vx + 8;
          const nativeClearBottom = rect.bottom + 190;
          top = Math.min(Math.max(nativeClearBottom, Math.round(vy + vh * 0.48)), vy + vh - 210);
          sidePlacement = "bottom";
        }
      }
      const maxH = Math.max(160, Math.min(560, (vy + vh) - top - 12));
      hostEl.style.bottom = "";
      hostEl.style.top = `${Math.round(top)}px`;
      hostEl.style.left = `${Math.round(left)}px`;
      hostEl.style.width = `${Math.round(width)}px`;
      dropdownEl.style.maxHeight = `${Math.round(maxH)}px`;
      dropdownEl.classList.toggle("compact", width < 410);
      return sidePlacement;
    }

    // Standard "below" mode strictly clamped to visible visualViewport! (T-05)
    const group = activeInput.closest(".input-group, form.search, form");
    let width = rect.width;
    let left = rect.left;
    if (group) {
      const gRect = group.getBoundingClientRect();
      width = Math.max(rect.width, gRect.right - rect.left);
    }
    const maxAllowedW = Math.max(240, vw - 16);
    width = Math.min(Math.max(width, 470), maxAllowedW);
    left = Math.max(vx + 8, Math.min(left, vx + vw - width - 8));

    const spaceBelow = (vy + vh) - rect.bottom - 10;
    const spaceAbove = rect.top - vy - 10;

    hostEl.style.left = `${Math.round(left)}px`;
    hostEl.style.width = `${Math.round(width)}px`;
    dropdownEl.classList.toggle("compact", width < 410);

    if (spaceBelow < 220 && spaceAbove > spaceBelow) {
      const maxH = Math.max(160, Math.min(560, spaceAbove));
      hostEl.style.top = "";
      hostEl.style.bottom = `${Math.max(8, window.innerHeight - rect.top)}px`;
      dropdownEl.style.maxHeight = `${Math.round(maxH)}px`;
    } else {
      const maxH = Math.max(160, Math.min(560, Math.max(160, spaceBelow)));
      hostEl.style.bottom = "";
      hostEl.style.top = `${Math.round(Math.max(vy + 8, Math.min(rect.bottom, vy + vh - maxH - 8)))}px`;
      dropdownEl.style.maxHeight = `${Math.round(maxH)}px`;
    }
    return "below";
  }

  async function openDropdown() {
    if (!activeInput || !isSiteEnabled() || isPanelSuppressed) return;
    createDropdownHost();
    applyThemeToOverlays();
    isDropdownOpen = true;
    positionDropdown();

    let loaderTimer = null;
    if (!state.builtinTagDb || !state.customDbLoaded) {
      loaderTimer = setTimeout(() => {
        if (!state.builtinTagDb && isDropdownOpen) {
          state.isLoadingDb = true;
          renderDropdownContent();
          hostEl.style.display = "block";
        }
      }, 80);
    }
    await ensureBuiltinTagDb();
    clearTimeout(loaderTimer);
    state.isLoadingDb = false;

    if (!isDropdownOpen || isPanelSuppressed) return;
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
    state.confirmClearHistUntil = 0;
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
    if (cat === "sukebei") {
      return [
        { id: "top", label: "🔥 Все" },
        { id: "video", label: "📺 Видео" },
        { id: "lang", label: "🌐 Язык / Цвет" },
        { id: "female", label: "♀ Девушки" },
        { id: "fetish", label: "💗 Жанры" }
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
    const shortRu = showRu ? S.truncateByWord(ruDesc, 22) : "";
    const tip = titleOverride || (ruDesc ? `${chipText} — ${ruDesc} | ЛКМ: +тег | ПКМ: -тег` : `${chipText} | ЛКМ: +тег | ПКМ: -тег (исключить)`);
    return `<button type="button" class="chip-btn ${extraClass} ${cls}" data-chip="${escapeHtml(chipText)}" title="${escapeHtml(tip)}">
      <span class="chip-label">${escapeHtml(chipText)}</span>${shortRu ? `<span class="chip-ru">(${escapeHtml(shortRu)})</span>` : ""}${extraHtml}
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
          <button type="button" class="chip-del" data-del-chip="${escapeHtml(chip)}" aria-label="Убрать тег «${escapeHtml(chip)}» из любимых" title="Убрать из любимых тегов">${I.close(11)}</button>
        </span>`;
      }
      if (state.addingChipInline) {
        h += `<span class="inline-chip-box">
          <input type="text" class="inline-chip-input" id="nh-inline-chip-input" placeholder="Введите тег или кликните ниже..." autocomplete="off" />
          <button type="button" class="chip-add-btn" id="nh-cancel-inline-chip" aria-label="Закрыть добавление тега" title="Закрыть">${I.close(12)}</button>
        </span>`;
      } else {
        h += `<button type="button" class="chip-add-btn" id="nh-add-chip" title="Закрепить новый тег в этой строке">${I.plus(12)}<span>тег</span></button>`;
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
        <span>🔥 Частые теги на ${escapeHtml(getProfileKey())} (ЛКМ: + | ПКМ: -)</span>
        <div class="hdr-actions">
          ${hasIgnored ? `<button type="button" class="hdr-link-btn blue" data-action="restore-ignored-tags" title="Вернуть ранее скрытые теги">${I.reset(12)}<span>Скрытые (${state.ignoredTags.length})</span></button>` : ""}
          ${freqList.length ? `<button type="button" class="hdr-link-btn" data-action="toggle-more-freq">${state.showAllFrequent ? `${I.chevronUp(12)}<span>Компактно</span>` : `${I.chevronDown(12)}<span>Ещё</span>`}</button>` : ""}
        </div>
      </div>`;
      if (freqList.length) {
        h += `<div class="chips-bar freq-bar">`;
        for (const item of freqList) {
          const chipState = getChipStateInInput(item.tag, trimmedVal);
          const cls = chipState === "included" ? "included" : chipState === "excluded" ? "excluded" : "";
          h += `<span class="chip-wrap">
            ${renderChipButtonHtml(item.tag, cls, "", "freq-btn", `<span class="freq-cnt">${item.count}×</span>`, `${item.tag} — искали ${item.count} раз(а) | ЛКМ: +в поиск | ПКМ: -исключить`)}
            <button type="button" class="chip-del" data-del-freq="${escapeHtml(item.tag)}" aria-label="Скрыть частый тег «${escapeHtml(item.tag)}»" title="Скрыть этот тег на этом сайте">${I.close(11)}</button>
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
            <button type="button" class="nh-cell-main" data-action="run-query" data-query="${escapeHtml(fav.text)}" data-id="${escapeHtml(fav.id)}" title="${escapeHtml(fav.text)}&#10;ЛКМ: искать сразу | СКМ: в новой вкладке | Перетащите для сортировки">
              <span class="nh-star-icon">${I.starFilled(14)}</span>
              <span class="nh-text ${isCodeLike ? "mono" : ""}">${escapeHtml(fav.text)}</span>
            </button>
            <button type="button" class="nh-cell-action sec-action" data-action="append-query" data-query="${escapeHtml(fav.text)}" aria-label="Добавить «${escapeHtml(fav.text)}» к текущему запросу" title="Добавить к текущему запросу">${I.append(13)}</button>
            <button type="button" class="nh-cell-action sec-action" data-action="edit-fav" data-id="${escapeHtml(fav.id)}" aria-label="Редактировать избранное «${escapeHtml(fav.text)}»" title="Редактировать">${I.edit(13)}</button>
            <button type="button" class="nh-cell-action del-cell" data-action="delete-fav" data-id="${escapeHtml(fav.id)}" aria-label="Удалить избранное «${escapeHtml(fav.text)}»" title="Удалить">${I.close(14)}</button>
          </div>`;
      });

      const hiddenFavCount = Math.max(0, filteredFavs.length - 4);
      h += `<div class="nh-more-row">`;
      if (hiddenFavCount > 0) {
        h += `<button type="button" class="nh-more-toggle" data-action="toggle-more-saved" aria-expanded="${state.showAllSaved}">${state.showAllSaved ? `${I.chevronUp(12)}<span>Свернуть сохранённые</span>` : `${I.chevronDown(12)}<span>${hiddenFavCount} ещё сохранённых</span>`}</button>`;
      } else {
        h += `<span class="nh-more-static">Сохранённые (${filteredFavs.length})</span>`;
      }
      h += `<button type="button" class="nh-add-fav-btn" data-action="add-new-fav">${I.plus(12)}<span>Добавить</span></button></div>`;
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
            <button type="button" class="nh-cell-main" data-action="run-query" data-query="${escapeHtml(item.text)}" title="${escapeHtml(item.text)}&#10;ЛКМ: искать сразу | СКМ: в новой вкладке">
              <span class="nh-clock-icon">${I.clock(13)}</span>
              <span class="nh-text mono">${escapeHtml(item.text)}</span>
              ${(item.count || 1) > 1 ? `<span class="nh-count">${item.count}×</span>` : ""}
            </button>
            <button type="button" class="nh-cell-action sec-action" data-action="append-query" data-query="${escapeHtml(item.text)}" aria-label="Добавить «${escapeHtml(item.text)}» к текущему запросу" title="Добавить к текущему запросу">${I.append(13)}</button>
            <button type="button" class="nh-cell-action star-cell ${isFav ? "active" : ""}" data-action="${isFav ? "remove-hist-fav" : "add-hist-fav"}" data-query="${escapeHtml(item.text)}" aria-label="${isFav ? "Убрать из избранного" : "Добавить в избранное"}" title="${isFav ? "Убрать из избранного" : "Добавить в избранное"}">${isFav ? I.starFilled(14) : I.star(14)}</button>
            <button type="button" class="nh-cell-action del-cell" data-action="delete-hist" data-id="${escapeHtml(item.id)}" aria-label="Удалить из истории" title="Удалить">${I.close(14)}</button>
          </div>`;
      });
      const hiddenHistCount = Math.max(0, filteredHist.length - 4);
      const isConfirmingClear = Date.now() < state.confirmClearHistUntil;
      h += `<div class="nh-more-row">`;
      if (hiddenHistCount > 0) {
        h += `<button type="button" class="nh-more-toggle" data-action="toggle-more-recent" aria-expanded="${state.showAllRecent}">${state.showAllRecent ? `${I.chevronUp(12)}<span>Свернуть недавние</span>` : `${I.chevronDown(12)}<span>${hiddenHistCount} ещё недавних</span>`}</button>`;
      } else {
        h += `<span class="nh-more-static">Недавние (${filteredHist.length})</span>`;
      }
      h += `<button type="button" class="hdr-link-btn ${isConfirmingClear ? "danger" : "muted"}" data-action="clear-all-hist">${isConfirmingClear ? "Точно очистить?" : "Очистить"}</button></div>`;
      return h;
    }

    if (blockId === "capsules") {
      if (tokens.length < 1) return "";
      let h = `<div class="capsules-bar">
        <span class="capsule-label">Сейчас в поиске:</span>`;
      tokens.forEach((tok, idx) => {
        const isNeg = tok.startsWith("-");
        h += `<button type="button" class="q-capsule ${isNeg ? "negated" : ""}" data-cap-idx="${idx}" title="ЛКМ: убрать «${escapeHtml(tok)}» | ПКМ: минус (-) | СКМ: кавычки &quot;&quot;">
          <span class="chip-label">${escapeHtml(tok)}</span>
          ${I.close(11)}
        </button>`;
      });
      h += `</div>`;
      return h;
    }

    if (blockId === "operators") {
      const nyaaSel = isNyaaFamilySite() ? getNyaaSelects() : null;
      let h = `<div class="ops-bar">
        <button type="button" class="op-btn" id="op-negate">− Исключить</button>
        <button type="button" class="op-btn" id="op-quote">&quot;&quot; Точно</button>
        <button type="button" class="op-btn" id="op-or">OR</button>`;
      if (isSukebeiSite() && nyaaSel) {
        // Verified sukebei.nyaa.si category codes (H-02 / T-14)
        h += `<button type="button" class="op-btn ${nyaaSel.category === "1_1" ? "active" : ""}" data-nyaa-cat="${nyaaSel.category === "1_1" ? "0_0" : "1_1"}">🎬 Art Anime</button>
        <button type="button" class="op-btn ${nyaaSel.category === "1_2" ? "active" : ""}" data-nyaa-cat="${nyaaSel.category === "1_2" ? "0_0" : "1_2"}">📘 Doujinshi</button>
        <button type="button" class="op-btn ${nyaaSel.category === "1_3" ? "active" : ""}" data-nyaa-cat="${nyaaSel.category === "1_3" ? "0_0" : "1_3"}">🎮 Games</button>
        <button type="button" class="op-btn ${nyaaSel.category === "1_4" ? "active" : ""}" data-nyaa-cat="${nyaaSel.category === "1_4" ? "0_0" : "1_4"}">📖 Manga</button>
        <button type="button" class="op-btn ${nyaaSel.filter === "1" ? "active" : ""}" data-nyaa-filt="${nyaaSel.filter === "1" ? "0" : "1"}">🚫 No Remakes</button>
        <button type="button" class="op-btn ${nyaaSel.filter === "2" ? "active" : ""}" data-nyaa-filt="${nyaaSel.filter === "2" ? "0" : "2"}">✅ Trusted</button>`;
      } else if (isNyaaFamilySite() && nyaaSel) {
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
        <div class="cat-tabs" role="tablist">`;
      for (const tab of tabs) {
        h += `<button type="button" role="tab" aria-selected="${state.activeTabGroup === tab.id}" class="cat-tab ${state.activeTabGroup === tab.id ? "active" : ""}" data-tab-group="${escapeHtml(tab.id)}">${escapeHtml(tab.label)}</button>`;
      }
      h += `</div><div class="chips-bar">`;
      const catItems = queryTagDatabase("", 25, state.activeTabGroup);
      catItems.forEach(item => {
        const formatted = formatTagForSite(item.t);
        const chipState = getChipStateInInput(formatted, trimmedVal);
        const cls = chipState === "included" ? "included" : chipState === "excluded" ? "excluded" : "";
        const tip = item.d ? `${formatted} — ${item.d} | ЛКМ: +в поиск | ПКМ: -исключить` : `${formatted} | ЛКМ: +в поиск | ПКМ: -исключить`;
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
            <button type="button" class="nh-cell-main" data-action="insert-token" data-tag="${escapeHtml(item.t)}" title="${escapeHtml(formatted)}${item.d ? " — " + escapeHtml(item.d) : ""}">
              <span class="nh-tag-dot dot-${catCls}"></span>
              <span class="nh-text mono cat-${catCls}">${escapeHtml(formatted)}</span>
              ${item.d ? `<span class="nh-desc">— ${escapeHtml(item.d)}</span>` : ""}
            </button>
            <button type="button" class="nh-cell-action star-cell" data-action="add-chip-direct" data-tag="${escapeHtml(formatted)}" aria-label="Закрепить тег «${escapeHtml(formatted)}» в любимых" title="Закрепить в любимых тегах">${I.plus(14)}</button>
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
      listHtml += `<div class="nh-row">
        <button type="button" class="nh-cell-main" data-action="pick-inline-chip" data-tag="${escapeHtml(cleanQ)}">
          <span class="nh-star-icon">${I.plus(14)}</span>
          <span class="nh-text mono">Закрепить свой тег: «${escapeHtml(cleanQ)}»</span>
        </button>
      </div>`;
    } else if (cleanQ && S.isBrokenNamespaceChip(cleanQ)) {
      listHtml += `<div class="nh-row">
        <div class="nh-cell-main" style="cursor:default;color:var(--err);">
          <span class="nh-text" style="color:var(--err);">Допишите значение тега после «:» (неполный префикс не сохраняется)</span>
        </div>
      </div>`;
    }
    matches.forEach(item => {
      const formatted = formatTagForSite(item.t);
      const alreadyPinned = chipLowerSet.has(formatted.toLowerCase()) || chipLowerSet.has(item.t.toLowerCase());
      listHtml += `
        <div class="nh-row">
          <button type="button" class="nh-cell-main" data-action="pick-inline-chip" data-tag="${escapeHtml(formatted)}">
            <span class="nh-tag-dot dot-${escapeHtml(item.c || "general")}"></span>
            <span class="nh-text mono cat-${escapeHtml(item.c || "general")}">${escapeHtml(formatted)}</span>
            ${item.d ? `<span class="nh-desc">— ${escapeHtml(item.d)}</span>` : ""}
            ${alreadyPinned ? `<span class="nh-count" style="color:var(--ok);">✓ закреплён</span>` : `<span class="nh-count">+ закрепить</span>`}
          </button>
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
      <span class="site-badge">${isSide ? I.drag(13) : ""}<span class="site-prefix">Сайт: </span><strong>${escapeHtml(getProfileKey())}</strong></span>
      <div class="top-actions">
        ${trimmedVal.length > 0 ? `<button type="button" class="mini-btn ${favActive ? "fav-active" : ""}" data-action="${favActive ? "remove-current-fav" : "add-current-fav"}" title="${favActive ? "Убрать текущий запрос из Избранного" : "Сохранить текущий запрос в Избранное"}">${favActive ? I.starFilled(13) : I.star(13)}<span>${favActive ? "В избранном" : "В избранное"}</span></button>` : ""}
        <button type="button" class="mini-btn ${isSide ? "active" : ""}" id="toggle-side-btn" title="${isSide ? "Вернуть панель под строку поиска" : "Сдвинуть панель в сторону, чтобы открыть встроенное меню сайта"}">${isSide ? I.dockBelow(13) : I.sideDock(13)}<span>${isSide ? "Под строку" : "В сторону"}</span></button>
        <button type="button" class="mini-btn" id="hide-panel-btn" title="Свернуть панель и не открывать при вводе (Esc / Alt+S)">${I.hide(12)}<span>Скрыть</span><kbd class="kbd-hint">Alt+S</kbd></button>
        <button type="button" class="mini-btn ${state.showLayoutModal ? "active" : ""}" id="toggle-builder-btn" aria-expanded="${state.showLayoutModal}" aria-label="Конструктор блоков" title="Настроить отображаемые блоки и их порядок">${I.settings(13)}<span class="builder-btn-text">Блоки</span></button>
        <button type="button" class="mini-btn run-btn" id="op-submit" title="Запустить поиск мышкой">${I.search(13)}<span>Найти</span></button>
      </div>
    </div>`;

    if (state.showLayoutModal) {
      headerHtml += `<div class="builder-panel">
        <div class="builder-title">
          <span>Конструктор блоков (вкл/выкл и порядок):</span>
          <div style="display:flex;gap:5px;">
            ${state.ignoredTags.length > 0 ? `<button type="button" class="mini-btn" data-action="restore-ignored-tags">${I.reset(12)}<span>Скрытые (${state.ignoredTags.length})</span></button>` : ""}
            <button type="button" class="mini-btn" id="reset-layout-btn" title="Вернуть стандартный порядок">${I.reset(12)}<span>Сброс</span></button>
          </div>
        </div>`;
      state.blockLayout.forEach((b, idx) => {
        headerHtml += `<div class="builder-row">
          <label class="builder-left">
            <input type="checkbox" data-toggle-block="${escapeHtml(b.id)}" ${b.enabled ? "checked" : ""} />
            <span style="color:${b.enabled ? "var(--text-strong)" : "var(--disabled-label)"};font-weight:${b.enabled ? "600" : "400"};">${idx + 1}. ${escapeHtml(b.label)}</span>
          </label>
          <div class="builder-arrows">
            <button type="button" class="arr-btn" data-move-block="${idx}" data-dir="-1" aria-label="Поднять блок выше" ${idx === 0 ? "disabled" : ""} title="Поднять выше">${I.chevronUp(12)}</button>
            <button type="button" class="arr-btn" data-move-block="${idx}" data-dir="1" aria-label="Опустить блок ниже" ${idx === state.blockLayout.length - 1 ? "disabled" : ""} title="Опустить ниже">${I.chevronDown(12)}</button>
          </div>
        </div>`;
      });
      headerHtml += `</div>`;
    }

    headerZone.innerHTML = headerHtml;

    if (state.isLoadingDb) {
      resultsContainer.innerHTML = `<div class="empty-panel-box"><span>Загрузка базы тегов…</span></div>`;
      bindAllDropdownEvents();
      return;
    }

    if (state.addingChipInline) {
      const qStr = inlineChipQuery !== null ? inlineChipQuery : "";
      let pickerHtml = renderSingleBlock("chips", trimmedVal, tokens);
      pickerHtml += `<div id="nh-inline-picker-list">${renderInlinePickerListHtml(qStr)}</div>`;
      resultsContainer.innerHTML = pickerHtml;
      const inp = shadow.getElementById("nh-inline-chip-input");
      if (inp && qStr) inp.value = qStr;
      bindAllDropdownEvents();
      if (preserveInlineFocus && inp) {
        inp.focus();
        try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {}
      }
      return;
    }

    let bodyHtml = "";
    const anyEnabled = state.blockLayout.some(b => b.enabled);
    for (const block of state.blockLayout) {
      if (!block.enabled) continue;
      bodyHtml += renderSingleBlock(block.id, trimmedVal, tokens);
    }

    // Friendly empty state when all blocks are disabled (T-09)
    if (!anyEnabled) {
      bodyHtml = `<div class="empty-panel-box">
        <span>Все блоки панели сейчас выключены.</span>
        <button type="button" class="mini-btn active" id="empty-open-builder-btn">${I.settings(13)}<span>Открыть Конструктор блоков</span></button>
      </div>`;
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
        const { vw, vh, vx, vy } = getVisibleViewport();
        const w = hostEl.offsetWidth || 420;
        const nextX = Math.max(vx + 8, Math.min(origLeft + (ev.clientX - startX), vx + vw - w - 8));
        const nextY = Math.max(vy + 8, Math.min(origTop + (ev.clientY - startY), vy + vh - 120));
        latestPos = { x: Math.round(nextX), y: Math.round(nextY) };
        hostEl.style.left = `${latestPos.x}px`;
        hostEl.style.top = `${latestPos.y}px`;
        hostEl.style.bottom = "";
        dropdownEl.style.maxHeight = `${Math.max(160, Math.min(560, (vy + vh) - latestPos.y - 12))}px`;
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
      const placement = positionDropdown();
      renderDropdownContent();
      syncNativeAutocompleteAttr();
      if (nextMode === "below") {
        showToast("Панель возвращена под строку поиска");
      } else if (placement === "bottom") {
        showToast("Сбоку тесно — панель сдвинута вниз (можно перетащить)");
      } else {
        showToast("Панель сдвинута в сторону (можно перетащить)");
      }
    });

    const toggleBuilder = (e) => {
      e.stopPropagation();
      state.showLayoutModal = !state.showLayoutModal;
      renderDropdownContent();
    };
    shadow.getElementById("toggle-builder-btn")?.addEventListener("click", toggleBuilder);
    shadow.getElementById("empty-open-builder-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      state.showLayoutModal = true;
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

    shadow.querySelectorAll("[data-del-chip]").forEach(delBtn => {
      delBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const chip = delBtn.dataset.delChip;
        await sendProfileOp("DELETE_CHIP", { tag: chip });
        renderDropdownContent();
      });
    });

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
      if (el.dataset.action === "pick-inline-chip") return;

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
          if (activeInput) await removeFavoriteWithUndo({ text: activeInput.value });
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
          await removeFavoriteWithUndo({ id: el.dataset.id });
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
          await removeFavoriteWithUndo({ text: el.dataset.query });
        } else if (action === "delete-hist") {
          await sendProfileOp("DELETE_HISTORY", { id: el.dataset.id });
          renderDropdownContent();
        } else if (action === "toggle-more-recent") {
          state.showAllRecent = !state.showAllRecent;
          renderDropdownContent();
        } else if (action === "clear-all-hist") {
          // Two-step confirmation for clearing history (T-08)
          if (Date.now() >= state.confirmClearHistUntil) {
            state.confirmClearHistUntil = Date.now() + 4000;
            clearTimeout(confirmClearHistTimer);
            confirmClearHistTimer = setTimeout(() => {
              state.confirmClearHistUntil = 0;
              if (isDropdownOpen) renderDropdownContent();
            }, 4100);
            renderDropdownContent();
            showToast("Нажмите «Точно очистить?» ещё раз, чтобы удалить историю");
            return;
          }
          clearTimeout(confirmClearHistTimer);
          state.confirmClearHistUntil = 0;
          await sendProfileOp("CLEAR_HISTORY");
          renderDropdownContent();
          showToast("История очищена");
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
          if (decoded && !decoded.includes(" ") && decoded.length <= 60) return decoded;
        }
      } catch (e) {}
    }
    let rawName = (target.querySelector(".name")?.textContent || target.textContent || "").trim();
    if (!rawName || rawName.length > 55) return "";
    rawName = rawName.replace(/\s*\(\d+\)$/, "").replace(/\s+\d+[kKmM]?$/, "").trim();
    if (cat === "booru") rawName = rawName.replace(/\s+/g, "_");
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
        .pill-wrap { display: inline-flex; gap: 4px; padding-bottom: 4px; }
        .pill-btn {
          background: #18181b; color: #f4f4f5; border: 1px solid #d11a46;
          border-radius: 4px; padding: 3px 8px; min-height: 24px; font-size: 12px; font-weight: 600;
          cursor: pointer; box-shadow: 0 3px 10px rgba(0,0,0,0.45);
          font-family: -apple-system, sans-serif; display: inline-flex; align-items: center; gap: 4px;
        }
        .pill-btn:hover { background: #1f7a34; border-color: #4ade80; color: #ffffff; }
        .pill-btn:focus-visible { outline: 2px solid #60a5fa; outline-offset: 1px; }
        .pill-btn.add-search { background: #1e3a8a; border-color: #3b82f6; }
        @media (prefers-reduced-motion: reduce) {
          .pill-btn { transition: none !important; }
        }
      </style>
      <div class="pill-wrap" data-theme="${resolveEffectiveTheme()}">
        <button type="button" class="pill-btn add-search" id="search-add-btn" title="Клик: добавить этот тег в строку поиска">${I.search(12)}<span>+в поиск</span></button>
        <button type="button" class="pill-btn" id="collect-btn" title="Клик: закрепить этот тег в любимых чипсах">${I.plus(12)}<span>в чипсы</span></button>
      </div>
    `;

    hoverPillHost.addEventListener("mouseenter", () => clearTimeout(hoverHideTimer));
    hoverPillHost.addEventListener("mouseleave", () => {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = setTimeout(() => {
        if (hoverPillHost) hoverPillHost.style.display = "none";
      }, 200);
    });

    hoverPillShadow.getElementById("search-add-btn").addEventListener("click", async (e) => {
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

    hoverPillShadow.getElementById("collect-btn").addEventListener("click", async (e) => {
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
    if (state.settings.panelMode === "side") return;
    const path = e.composedPath ? e.composedPath() : [];
    if (
      (activeInput && path.includes(activeInput)) ||
      (hostEl && path.includes(hostEl)) ||
      (inbarHost && path.includes(inbarHost)) ||
      (hoverPillHost && path.includes(hoverPillHost)) ||
      (toastEl && path.includes(toastEl))
    ) {
      return;
    }
    closeDropdown();
  }

  function onGlobalKeyDown(e) {
    if (!isSiteEnabled()) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === "KeyS" || (e.key && e.key.toLowerCase() === "s"))) {
      e.preventDefault();
      if (!activeInput || !activeInput.isConnected) {
        const found = findSearchInput();
        if (found) attachToInput(found);
      }
      if (activeInput) togglePanelSuppression();
    }
  }

  function onGlobalFocusIn(e) {
    if (!isSiteEnabled() || state.pickingElement) return;
    const target = e.target;
    if (!target || (target.tagName !== "INPUT" && target.tagName !== "TEXTAREA")) return;
    if (!activeInput || !activeInput.isConnected) {
      const found = findSearchInput();
      if (found) {
        attachToInput(found);
        if (found === target && !isPanelSuppressed) openDropdown();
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
    hoverPillHost.style.top = `${Math.max(4, rect.top - 24)}px`;
    hoverPillHost.style.left = `${Math.min(window.innerWidth - 155, Math.max(4, rect.left))}px`;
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
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", onGlobalResizeOrScroll);
      window.visualViewport.addEventListener("scroll", onGlobalResizeOrScroll);
    }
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
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", onGlobalResizeOrScroll);
      window.visualViewport.removeEventListener("scroll", onGlobalResizeOrScroll);
    }
    document.removeEventListener("mouseover", onGlobalMouseOver);
    document.removeEventListener("click", onGlobalPageTagClick, true);
  }

  function attachToInput(input) {
    if (!input || activeInput === input) return;
    if (activeInput) restoreNativeAutocompleteAttr();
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
          if (isDropdownOpen) suppressPanel();
        } else if (e.key === "ArrowDown" && isDropdownOpen && shadow) {
          // Direct keyboard entry from search box into dropdown rows (T-01)
          const firstRow = shadow.querySelector(".nh-cell-main")
            || shadow.querySelector(".chip-btn")
            || shadow.querySelector(".mini-btn");
          if (firstRow) {
            e.preventDefault();
            firstRow.focus();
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
    clearTimeout(confirmClearHistTimer);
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
    applyThemeToOverlays();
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
      const isEditingInline = Boolean(state.addingChipInline || state.editingId || state.draftNewFav);
      if (!isEditingInline) renderDropdownContent();
      syncNativeAutocompleteAttr();
    }
  });

  if (window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", () => {
        if (state.settings.theme === "auto") applyThemeToOverlays();
      });
    }
  }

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

    if (target.id) candidates.push(`#${CSS.escape(target.id)}`);
    if (target.name) candidates.push(`${tag}[name="${CSS.escape(target.name)}"]`);
    if (target.classList && target.classList.length > 0) {
      const escapedClasses = Array.from(target.classList).filter(Boolean).map(c => `.${CSS.escape(c)}`).join("");
      if (escapedClasses) candidates.push(`${tag}${escapedClasses}`);
    }
    const placeholder = target.getAttribute("placeholder");
    if (placeholder) candidates.push(`${tag}[placeholder="${CSS.escape(placeholder)}"]`);
    candidates.push(tag);

    for (const sel of candidates) {
      try {
        if (document.querySelector(sel) === target) return sel;
      } catch (e) {}
    }
    return candidates[0] || tag;
  }

  function startElementPicker() {
    state.pickingElement = true;
    const banner = document.createElement("div");
    banner.setAttribute("role", "alert");
    banner.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);max-width:calc(100vw - 24px);background:#d11a46;color:#ffffff;padding:8px 16px;border-radius:6px;z-index:2147483647;font-family:sans-serif;font-size:13px;font-weight:600;box-shadow:0 4px 12px rgba(0,0,0,0.4);text-align:center;";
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
