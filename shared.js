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
    panelPos: null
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

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function cleanHostname(hostname) {
    return String(hostname || "").replace(/^www\./i, "").trim().toLowerCase();
  }

  function getProfileKey(hostname) {
    const host = cleanHostname(hostname);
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
    if (key === "nyaa.si" || key.includes("sukebei")) return "nyaa";
    if (key.includes("exhentai") || key.includes("e-hentai")) return "exhentai";
    if (key.includes("nhentai") || key.includes("hitomi") || key.includes("pururin")) return "nhentai";
    if (key.includes("booru") || key.includes("rule34") || key.includes("yande") || key.includes("konachan")) return "booru";
    return "all";
  }

  function getDefaultProfileForKey(key) {
    const normKey = String(key || "").toLowerCase();
    if (DEFAULT_SITE_PROFILES[normKey]) {
      return clone(DEFAULT_SITE_PROFILES[normKey]);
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
      cleaned.settings = {
        ...DEFAULT_SETTINGS,
        pageTagHover: s.pageTagHover !== false,
        maxFrequentTags: Number.isFinite(Number(s.maxFrequentTags)) && Number(s.maxFrequentTags) > 0 ? Number(s.maxFrequentTags) : DEFAULT_SETTINGS.maxFrequentTags,
        showRuTranslations: Boolean(s.showRuTranslations),
        panelMode: s.panelMode === "side" ? "side" : "below",
        panelPos: s.panelPos && typeof s.panelPos === "object" && Number.isFinite(Number(s.panelPos.x)) && Number.isFinite(Number(s.panelPos.y))
          ? { x: Number(s.panelPos.x), y: Number(s.panelPos.y) }
          : null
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

  root.SmartSearchShared = {
    DEFAULT_ENABLED_DOMAINS,
    DEFAULT_BLOCK_LAYOUT,
    DEFAULT_SETTINGS,
    DEFAULT_SITE_PROFILES,
    PROFILE_STORAGE_PREFIX,
    clone,
    cleanHostname,
    getProfileKey,
    getProfileStorageKey,
    getSiteCategory,
    getDefaultProfileForKey,
    normalizeQueryText,
    normalizeQueryKey,
    isDomainEnabled,
    normalizeBlockLayout,
    isBrokenNamespaceChip,
    sanitizeProfile,
    validateBackupPayload,
    parseCsvLine,
    parseExternalTagFile
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
