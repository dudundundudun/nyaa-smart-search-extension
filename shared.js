(function (root) {
  const DEFAULT_ENABLED_DOMAINS = [
    "nyaa.si",
    "nyaa.land",
    "sukebei.nyaa.si",
    "nhentai.net",
    "exhentai.org",
    "e-hentai.org",
    "danbooru.donmai.us",
    "gelbooru.com"
  ];

  const DEFAULT_BLOCK_LAYOUT = [
    { id: "chips", label: "📌 Любимые теги (верхняя панель)", enabled: true },
    { id: "favorites", label: "★ Избранные запросы", enabled: true },
    { id: "frequent", label: "🔥 Частые теги (из вашего поиска)", enabled: true },
    { id: "history", label: "🕒 История поиска", enabled: true },
    { id: "autocomplete", label: "💡 Подсказки по вводу (автодополнение)", enabled: false },
    { id: "capsules", label: "💊 Капсулы слов текущего запроса", enabled: false },
    { id: "operators", label: "🛠 Кнопки операторов и рубрик сайта", enabled: false },
    { id: "catalog", label: "📚 Вкладки категорий и база тегов", enabled: false }
  ];

  const DEFAULT_SETTINGS = {
    pageTagHover: true,
    maxFrequentTags: 12,
    showRuTranslations: false,
    panelMode: "below",
    panelPos: null,
    theme: "dark"
  };

  const DEFAULT_SITE_PROFILES = {
    "nyaa.si": {
      initialized: true,
      chips: ["[SubsPlease]", "1080p", "HEVC", "Batch", "10bit", "[Erai-raws]", "Dual Audio", "-chinese"],
      favorites: [
        { id: "fav_default_1", text: "[SubsPlease] 1080p", category: "1_2", filter: "0", addedAt: 1700000000000 },
        { id: "fav_default_2", text: "(Uncensored)", category: "", filter: "", addedAt: 1700000000001 },
        { id: "fav_default_3", text: "[Erai-raws] 1080p HEVC", category: "", filter: "", addedAt: 1700000000002 },
        { id: "fav_default_4", text: "1080p Batch", category: "", filter: "", addedAt: 1700000000003 }
      ],
      history: [
        { id: "hist_default_1", text: "[SubsPlease] Solo Leveling 1080p", count: 8, lastUsed: 1700000005000 },
        { id: "hist_default_2", text: "[SubsPlease] Frieren 1080p", count: 5, lastUsed: 1700000004000 }
      ],
      tagStats: {},
      ignoredTags: []
    },
    "sukebei.nyaa.si": {
      initialized: true,
      chips: ["Uncensored", "1080p", "HEVC", "English", "Russian", "Batch", "Full Color", "-chinese"],
      favorites: [
        { id: "fav_sk_1", text: "Uncensored 1080p", category: "1_1", filter: "0", addedAt: 1700000000006 },
        { id: "fav_sk_2", text: "English", category: "1_2", filter: "0", addedAt: 1700000000007 }
      ],
      history: [],
      tagStats: {},
      ignoredTags: []
    },
    "nhentai.net": {
      initialized: true,
      chips: [
        "russian", "english", "translated", "\"full color\"", "uncensored",
        "\"sole female\"", "\"sole male\"", "\"big breasts\"", "stockings",
        "nakadashi", "defloration", "milf", "-yaoi"
      ],
      favorites: [
        { id: "fav_nh_1", text: "russian translated", category: "", filter: "", addedAt: 1700000000010 },
        { id: "fav_nh_2", text: "english \"full color\" uncensored", category: "", filter: "", addedAt: 1700000000011 }
      ],
      history: [],
      tagStats: {},
      ignoredTags: [],
      nhLocalStorageSynced: false
    },
    "exhentai.org": {
      initialized: true,
      chips: [
        "language:russian$", "language:english$", "language:translated$",
        "other:uncensored$", "other:\"full color$\"", "female:\"sole female$\"",
        "male:\"sole male$\"", "female:\"big breasts$\"", "female:stockings$",
        "female:nakadashi$", "female:defloration$", "female:milf$", "-male:yaoi$"
      ],
      favorites: [
        { id: "fav_eh_1", text: "language:russian$", category: "", filter: "", addedAt: 1700000000020 },
        { id: "fav_eh_2", text: "language:english$ language:translated$ other:uncensored$", category: "", filter: "", addedAt: 1700000000021 }
      ],
      history: [],
      tagStats: {},
      ignoredTags: []
    },
    "danbooru.donmai.us": {
      initialized: true,
      chips: [
        "1girl", "solo", "highres", "absurdres", "long_hair", "breasts",
        "looking_at_viewer", "blush", "thighhighs", "order:score", "rating:general", "-animated"
      ],
      favorites: [
        { id: "fav_db_1", text: "1girl solo highres order:score", category: "", filter: "", addedAt: 1700000000030 }
      ],
      history: [],
      tagStats: {},
      ignoredTags: []
    },
    "gelbooru.com": {
      initialized: true,
      chips: [
        "1girl", "solo", "highres", "absurdres", "long_hair", "breasts",
        "looking_at_viewer", "thighhighs", "uncensored", "sort:score:desc", "-animated"
      ],
      favorites: [
        { id: "fav_gb_1", text: "1girl solo highres sort:score:desc", category: "", filter: "", addedAt: 1700000000040 }
      ],
      history: [],
      tagStats: {},
      ignoredTags: []
    }
  };

  const PROFILE_STORAGE_PREFIX = "profile:";

  // Unified inline SVG icon set (OPT-03) — inherits currentColor, pointer-events:none, crisp at 100%-200%
  function makeSvg(pathHtml, size = 14, filled = false) {
    const fillAttr = filled ? 'fill="currentColor" stroke="none"' : 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
    return `<svg class="ss-ico" width="${size}" height="${size}" viewBox="0 0 24 24" ${fillAttr} aria-hidden="true" style="display:inline-block;vertical-align:middle;flex-shrink:0;pointer-events:none;">${pathHtml}</svg>`;
  }

  const ICONS = {
    search: (s = 13) => makeSvg('<circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/>', s),
    star: (s = 14) => makeSvg('<polygon points="12 2.5 15 8.6 21.7 9.6 16.8 14.3 18 21 12 17.8 6 21 7.2 14.3 2.3 9.6 9 8.6 12 2.5"/>', s),
    starFilled: (s = 14) => makeSvg('<polygon points="12 2.5 15 8.6 21.7 9.6 16.8 14.3 18 21 12 17.8 6 21 7.2 14.3 2.3 9.6 9 8.6 12 2.5"/>', s, true),
    close: (s = 13) => makeSvg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>', s),
    edit: (s = 13) => makeSvg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>', s),
    append: (s = 13) => makeSvg('<line x1="5" y1="12" x2="19" y2="12"/><polyline points="13 6 19 12 13 18"/>', s),
    settings: (s = 13) => makeSvg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>', s),
    chevronUp: (s = 12) => makeSvg('<polyline points="18 15 12 9 6 15"/>', s),
    chevronDown: (s = 12) => makeSvg('<polyline points="6 9 12 15 18 9"/>', s),
    sideDock: (s = 13) => makeSvg('<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="14" y1="4" x2="14" y2="20"/>', s),
    dockBelow: (s = 13) => makeSvg('<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="3" y1="12" x2="21" y2="12"/>', s),
    hide: (s = 13) => makeSvg('<line x1="5" y1="12" x2="19" y2="12"/>', s),
    backspace: (s = 13) => makeSvg('<path d="M21 6H9l-6 6 6 6h12a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1Z"/><line x1="17" y1="9.5" x2="12" y2="14.5"/><line x1="12" y1="9.5" x2="17" y2="14.5"/>', s),
    clock: (s = 13) => makeSvg('<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/>', s),
    plus: (s = 13) => makeSvg('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>', s),
    trash: (s = 13) => makeSvg('<polyline points="3 6 5 6 21 6"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6"/>', s),
    undo: (s = 13) => makeSvg('<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>', s),
    download: (s = 13) => makeSvg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>', s),
    upload: (s = 13) => makeSvg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>', s),
    target: (s = 13) => makeSvg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/>', s),
    drag: (s = 13) => makeSvg('<circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/>', s, true),
    reset: (s = 12) => makeSvg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/>', s)
  };

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function cleanHostname(hostname) {
    return String(hostname || "").replace(/^www\./i, "").trim().toLowerCase();
  }

  function getProfileKey(hostname) {
    const host = cleanHostname(hostname);
    // Dedicated profile for sukebei.nyaa.si (T-14 / Q-2), checked BEFORE general *.nyaa.si!
    if (host === "sukebei.nyaa.si" || host.endsWith(".sukebei.nyaa.si") || host === "sukebei.nyaa.land" || host.endsWith(".sukebei.nyaa.land")) {
      return "sukebei.nyaa.si";
    }
    if (host === "nyaa.si" || host === "nyaa.land" || host.endsWith(".nyaa.si") || host.endsWith(".nyaa.land")) {
      return "nyaa.si";
    }
    if (host === "e-hentai.org" || host === "exhentai.org" || host.endsWith(".e-hentai.org") || host.endsWith(".exhentai.org")) {
      return "exhentai.org";
    }
    return host;
  }

  function getProfileStorageKey(profileKey) {
    return PROFILE_STORAGE_PREFIX + String(profileKey || "").toLowerCase();
  }

  function getSiteCategory(profileKey) {
    const key = String(profileKey || "").toLowerCase();
    if (key === "sukebei.nyaa.si" || key.includes("sukebei")) return "sukebei";
    if (key === "nyaa.si") return "nyaa";
    if (key.includes("exhentai") || key.includes("e-hentai")) return "exhentai";
    if (key.includes("nhentai") || key.includes("hitomi") || key.includes("pururin")) return "nhentai";
    if (key.includes("booru") || key.includes("rule34") || key.includes("yande") || key.includes("konachan")) return "booru";
    return "all";
  }

  function hasNyaaSelects(profileKey) {
    const key = String(profileKey || "").toLowerCase();
    return key === "nyaa.si" || key === "sukebei.nyaa.si";
  }

  function getDefaultProfileForKey(key) {
    const normKey = String(key || "").toLowerCase();
    if (DEFAULT_SITE_PROFILES[normKey]) {
      return clone(DEFAULT_SITE_PROFILES[normKey]);
    }
    if (normKey.includes("sukebei")) {
      return clone(DEFAULT_SITE_PROFILES["sukebei.nyaa.si"]);
    }
    if (normKey.includes("gelbooru")) {
      return clone(DEFAULT_SITE_PROFILES["gelbooru.com"]);
    }
    if (normKey.includes("booru") || normKey.includes("rule34") || normKey.includes("yande") || normKey.includes("konachan")) {
      return clone(DEFAULT_SITE_PROFILES["danbooru.donmai.us"]);
    }
    if (normKey.includes("exhentai") || normKey.includes("e-hentai")) {
      return clone(DEFAULT_SITE_PROFILES["exhentai.org"]);
    }
    if (normKey.includes("hentai") || normKey.includes("hitomi") || normKey.includes("pururin")) {
      return clone(DEFAULT_SITE_PROFILES["nhentai.net"]);
    }
    return {
      initialized: true,
      chips: ["1080p", "Russian", "English", "Uncensored", "Full Color"],
      favorites: [],
      history: [],
      tagStats: {},
      ignoredTags: []
    };
  }

  function normalizeQueryText(str) {
    return String(str || "").trim().replace(/\s+/g, " ");
  }

  function normalizeQueryKey(str) {
    return normalizeQueryText(str).toLowerCase();
  }

  // Clean word-boundary truncation without dangling "(" before "…" (T-12)
  function truncateByWord(str, maxLen = 22) {
    const s = String(str || "").trim();
    if (!s || s.length <= maxLen) return s;
    // Prefer stripping trailing parenthetical explanation first if it makes string fit cleanly
    const withoutParen = s.replace(/\s*\([^)]*\)\s*$/, "").trim();
    if (withoutParen && withoutParen.length <= maxLen) return withoutParen;
    let cut = s.slice(0, maxLen);
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace >= Math.floor(maxLen * 0.55)) {
      cut = cut.slice(0, lastSpace);
    }
    // Strip dangling punctuation or unclosed opening parenthesis
    cut = cut.replace(/[\s(/,\-–—:]+$/, "");
    const openCount = (cut.match(/\(/g) || []).length;
    const closeCount = (cut.match(/\)/g) || []).length;
    if (openCount > closeCount) {
      cut = cut.replace(/\([^)]*$/, "").replace(/[\s/,\-–—:]+$/, "");
    }
    return cut ? `${cut}…` : `${s.slice(0, maxLen - 1)}…`;
  }

  function isDomainEnabled(hostname, enabledDomains, disabledDomains) {
    const host = cleanHostname(hostname);
    if (!host || !Array.isArray(enabledDomains)) return false;
    const disabled = Array.isArray(disabledDomains) ? disabledDomains : [];
    if (disabled.some(d => typeof d === "string" && cleanHostname(d) === host)) {
      return false;
    }
    return enabledDomains.some(d => {
      if (typeof d !== "string") return false;
      const dom = cleanHostname(d);
      return Boolean(dom) && (host === dom || host.endsWith("." + dom));
    });
  }

  function normalizeBlockLayout(savedLayout) {
    if (!Array.isArray(savedLayout) || !savedLayout.length) {
      return clone(DEFAULT_BLOCK_LAYOUT);
    }
    const map = new Map(DEFAULT_BLOCK_LAYOUT.map(b => [b.id, { ...b }]));
    const result = [];
    for (const item of savedLayout) {
      if (item && typeof item === "object" && map.has(item.id)) {
        const def = map.get(item.id);
        result.push({ id: item.id, label: def.label, enabled: Boolean(item.enabled) });
        map.delete(item.id);
      }
    }
    for (const rem of map.values()) {
      result.push(rem);
    }
    return result;
  }

  function isBrokenNamespaceChip(chip) {
    const s = String(chip || "").trim();
    return !s || s.endsWith(":");
  }

  function sanitizeProfile(profileKey, rawProfile) {
    const src = rawProfile && typeof rawProfile === "object" && !Array.isArray(rawProfile) ? rawProfile : {};
    const seenChips = new Set();
    const chips = [];
    if (Array.isArray(src.chips)) {
      for (const c of src.chips) {
        if (typeof c !== "string") continue;
        const clean = c.trim();
        if (!clean || isBrokenNamespaceChip(clean)) continue;
        const low = clean.toLowerCase();
        if (seenChips.has(low)) continue;
        seenChips.add(low);
        chips.push(clean);
      }
    }

    const favorites = [];
    const seenFavIds = new Set();
    if (Array.isArray(src.favorites)) {
      for (let i = 0; i < src.favorites.length; i++) {
        const f = src.favorites[i];
        if (!f || typeof f !== "object" || typeof f.text !== "string") continue;
        const text = normalizeQueryText(f.text);
        if (!text) continue;
        let id = typeof f.id === "string" && f.id.trim() ? f.id.trim() : `fav_${Date.now()}_${i}`;
        if (seenFavIds.has(id)) id = `${id}_${i}`;
        seenFavIds.add(id);
        favorites.push({
          id,
          text,
          category: typeof f.category === "string" ? f.category : "",
          filter: typeof f.filter === "string" ? f.filter : "",
          addedAt: Number.isFinite(Number(f.addedAt)) ? Number(f.addedAt) : Date.now()
        });
      }
    }

    const history = [];
    const seenHistIds = new Set();
    if (Array.isArray(src.history)) {
      for (let i = 0; i < src.history.length; i++) {
        const h = src.history[i];
        if (!h || typeof h !== "object" || typeof h.text !== "string") continue;
        const text = normalizeQueryText(h.text);
        if (!text) continue;
        let id = typeof h.id === "string" && h.id.trim() ? h.id.trim() : `hist_${Date.now()}_${i}`;
        if (seenHistIds.has(id)) id = `${id}_${i}`;
        seenHistIds.add(id);
        history.push({
          id,
          text,
          count: Math.max(1, Number(h.count) || 1),
          lastUsed: Number.isFinite(Number(h.lastUsed)) ? Number(h.lastUsed) : Date.now()
        });
      }
    }

    const tagStats = {};
    if (src.tagStats && typeof src.tagStats === "object" && !Array.isArray(src.tagStats)) {
      for (const [k, v] of Object.entries(src.tagStats)) {
        const cleanK = String(k || "").trim();
        const numV = Number(v);
        if (cleanK && Number.isFinite(numV) && numV > 0) {
          tagStats[cleanK] = numV;
        }
      }
    }

    const ignoredTags = [];
    const seenIgn = new Set();
    if (Array.isArray(src.ignoredTags)) {
      for (const t of src.ignoredTags) {
        if (typeof t !== "string") continue;
        const clean = t.trim();
        if (!clean || seenIgn.has(clean.toLowerCase())) continue;
        seenIgn.add(clean.toLowerCase());
        ignoredTags.push(clean);
      }
    }

    const res = {
      initialized: true,
      chips,
      favorites,
      history: history.slice(0, 50),
      tagStats,
      ignoredTags
    };
    if (profileKey === "nhentai.net" || src.nhLocalStorageSynced !== undefined) {
      res.nhLocalStorageSynced = Boolean(src.nhLocalStorageSynced);
    }
    return res;
  }

  function validateBackupPayload(parsed) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "Файл должен содержать JSON-объект резервной копии." };
    }

    const allowedKeys = new Set([
      "version",
      "enabledDomains",
      "disabledDomains",
      "siteProfiles",
      "customSelectors",
      "settings",
      "blockLayout"
    ]);
    const presentRecognized = Object.keys(parsed).filter(k => allowedKeys.has(k) && k !== "version");
    if (presentRecognized.length === 0) {
      return { ok: false, error: "В файле нет поддерживаемых разделов настроек или профилей." };
    }

    const cleaned = {};

    if ("enabledDomains" in parsed) {
      if (!Array.isArray(parsed.enabledDomains) || !parsed.enabledDomains.every(d => typeof d === "string" && cleanHostname(d).length > 0)) {
        return { ok: false, error: "Поле enabledDomains должно быть списком строк-доменов." };
      }
      cleaned.enabledDomains = Array.from(new Set(parsed.enabledDomains.map(cleanHostname)));
    }

    if ("disabledDomains" in parsed) {
      if (!Array.isArray(parsed.disabledDomains) || !parsed.disabledDomains.every(d => typeof d === "string" && cleanHostname(d).length > 0)) {
        return { ok: false, error: "Поле disabledDomains должно быть списком строк-доменов." };
      }
      cleaned.disabledDomains = Array.from(new Set(parsed.disabledDomains.map(cleanHostname)));
    }

    if ("siteProfiles" in parsed) {
      if (!parsed.siteProfiles || typeof parsed.siteProfiles !== "object" || Array.isArray(parsed.siteProfiles)) {
        return { ok: false, error: "Поле siteProfiles должно быть объектом профилей сайтов." };
      }
      const entries = Object.entries(parsed.siteProfiles);
      if (entries.length === 0) {
        return { ok: false, error: "Раздел siteProfiles пуст — импорт отклонён, чтобы не стереть ваши профили." };
      }
      const sanitizedProfiles = {};
      for (const [rawKey, rawProf] of entries) {
        const pKey = getProfileKey(rawKey);
        if (!pKey || !rawProf || typeof rawProf !== "object" || Array.isArray(rawProf)) {
          return { ok: false, error: `Некорректная структура профиля «${rawKey}».` };
        }
        if ("chips" in rawProf && !Array.isArray(rawProf.chips)) {
          return { ok: false, error: `Поле chips в профиле «${rawKey}» должно быть списком.` };
        }
        if ("favorites" in rawProf && !Array.isArray(rawProf.favorites)) {
          return { ok: false, error: `Поле favorites в профиле «${rawKey}» должно быть списком.` };
        }
        if ("history" in rawProf && !Array.isArray(rawProf.history)) {
          return { ok: false, error: `Поле history в профиле «${rawKey}» должно быть списком.` };
        }
        sanitizedProfiles[pKey] = sanitizeProfile(pKey, rawProf);
      }
      cleaned.siteProfiles = sanitizedProfiles;
    }

    if ("customSelectors" in parsed) {
      if (!parsed.customSelectors || typeof parsed.customSelectors !== "object" || Array.isArray(parsed.customSelectors)) {
        return { ok: false, error: "Поле customSelectors должно быть объектом." };
      }
      const sels = {};
      for (const [k, v] of Object.entries(parsed.customSelectors)) {
        if (typeof k === "string" && typeof v === "string" && k.trim() && v.trim()) {
          sels[cleanHostname(k)] = v.trim();
        }
      }
      cleaned.customSelectors = sels;
    }

    if ("settings" in parsed) {
      if (!parsed.settings || typeof parsed.settings !== "object" || Array.isArray(parsed.settings)) {
        return { ok: false, error: "Поле settings должно быть объектом." };
      }
      const s = parsed.settings;
      const validTheme = s.theme === "light" || s.theme === "auto" || s.theme === "dark" ? s.theme : DEFAULT_SETTINGS.theme;
      cleaned.settings = {
        ...DEFAULT_SETTINGS,
        pageTagHover: s.pageTagHover !== false,
        maxFrequentTags: Number.isFinite(Number(s.maxFrequentTags)) && Number(s.maxFrequentTags) > 0 ? Number(s.maxFrequentTags) : DEFAULT_SETTINGS.maxFrequentTags,
        showRuTranslations: Boolean(s.showRuTranslations),
        panelMode: s.panelMode === "side" ? "side" : "below",
        panelPos: s.panelPos && typeof s.panelPos === "object" && Number.isFinite(Number(s.panelPos.x)) && Number.isFinite(Number(s.panelPos.y))
          ? { x: Number(s.panelPos.x), y: Number(s.panelPos.y) }
          : null,
        theme: validTheme
      };
    }

    if ("blockLayout" in parsed) {
      if (!Array.isArray(parsed.blockLayout) || parsed.blockLayout.length === 0) {
        return { ok: false, error: "Поле blockLayout должно быть непустым списком блоков." };
      }
      cleaned.blockLayout = normalizeBlockLayout(parsed.blockLayout);
    }

    return {
      ok: true,
      data: cleaned,
      summary: {
        profileCount: cleaned.siteProfiles ? Object.keys(cleaned.siteProfiles).length : 0,
        domainCount: cleaned.enabledDomains ? cleaned.enabledDomains.length : 0
      }
    };
  }

  function parseCsvLine(line) {
    const fields = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"') {
          if (line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cur += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ",") {
          fields.push(cur);
          cur = "";
        } else {
          cur += ch;
        }
      }
    }
    fields.push(cur);
    return fields;
  }

  function parseExternalTagFile(filename, rawText) {
    const parsedTags = [];
    const lowerName = String(filename || "").toLowerCase();
    const catMap = {
      "0": "general",
      "1": "artist",
      "3": "copyright",
      "4": "character",
      "5": "meta",
      "general": "general",
      "artist": "artist",
      "copyright": "copyright",
      "parody": "parody",
      "character": "character",
      "meta": "meta",
      "female": "female",
      "male": "male",
      "language": "language",
      "group": "group"
    };

    if (lowerName.endsWith(".json")) {
      const json = JSON.parse(rawText);
      if (Array.isArray(json)) {
        for (const item of json) {
          if (typeof item === "string") {
            const t = item.trim();
            if (t) parsedTags.push({ t, c: "general", p: 100 });
          } else if (item && (item.t || item.tag || item.name)) {
            const t = String(item.t || item.tag || item.name).trim();
            if (!t) continue;
            const rawCat = String(item.c || item.category || item.type || "general").trim().toLowerCase();
            const entry = {
              t,
              c: catMap[rawCat] || rawCat || "general",
              p: Number(item.p || item.count || 100) || 100
            };
            if (item.d || item.desc || item.description) {
              entry.d = String(item.d || item.desc || item.description).trim();
            }
            parsedTags.push(entry);
          }
        }
      } else if (json && Array.isArray(json.data)) {
        for (const nsObj of json.data) {
          const ns = nsObj && nsObj.namespace ? String(nsObj.namespace) : "general";
          if (ns === "rows") continue;
          const dataMap = (nsObj && nsObj.data) || {};
          for (const tagKey of Object.keys(dataMap)) {
            const fullTag = ns === "misc" || ns === "reclass" ? tagKey : `${ns}:${tagKey}`;
            const meta = dataMap[tagKey];
            const desc = meta && typeof meta === "object" && typeof meta.name === "string"
              ? meta.name.replace(/!\[.*?\]\(.*?\)/g, "").trim()
              : "";
            const entry = { t: fullTag, c: ns, p: 500 };
            if (desc) entry.d = desc;
            parsedTags.push(entry);
          }
        }
      }
    } else {
      const lines = String(rawText || "").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith("#")) continue;
        const parts = parseCsvLine(line);
        const tag = String(parts[0] || "").trim();
        if (!tag || tag.toLowerCase() === "tag" || tag.toLowerCase() === "name") continue;
        const catCode = String(parts[1] || "").trim().toLowerCase();
        const count = parseInt(parts[2] || "100", 10) || 100;
        const entry = {
          t: tag,
          c: catMap[catCode] || "general",
          p: count
        };
        if (parts[3] && parts[3].trim()) {
          entry.d = parts[3].trim();
        }
        parsedTags.push(entry);
      }
    }

    parsedTags.sort((a, b) => (b.p || 0) - (a.p || 0));
    return parsedTags.slice(0, 100000);
  }

  const exported = {
    DEFAULT_ENABLED_DOMAINS,
    DEFAULT_BLOCK_LAYOUT,
    DEFAULT_SETTINGS,
    DEFAULT_SITE_PROFILES,
    PROFILE_STORAGE_PREFIX,
    ICONS,
    clone,
    cleanHostname,
    getProfileKey,
    getProfileStorageKey,
    getSiteCategory,
    hasNyaaSelects,
    getDefaultProfileForKey,
    normalizeQueryText,
    normalizeQueryKey,
    truncateByWord,
    isDomainEnabled,
    normalizeBlockLayout,
    isBrokenNamespaceChip,
    sanitizeProfile,
    validateBackupPayload,
    parseCsvLine,
    parseExternalTagFile
  };

  root.SmartSearchShared = exported;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
