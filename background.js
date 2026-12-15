importScripts("shared.js");

const S = self.SmartSearchShared;

let writeQueue = Promise.resolve();
let builtinDbCache = null;

async function getBuiltinTagDb() {
  if (builtinDbCache) return builtinDbCache;
  try {
    const url = chrome.runtime.getURL("data/tags_db.json");
    const resp = await fetch(url);
    builtinDbCache = await resp.json();
  } catch (e) {
    builtinDbCache = { nyaa: [], booru: [], hentai: [] };
  }
  return builtinDbCache;
}

function enqueueWrite(task) {
  const next = writeQueue.then(task, task);
  writeQueue = next.catch(() => {});
  return next;
}

function makeUniqueId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

async function readProfile(profileKey, { createIfMissing = false } = {}) {
  const storageKey = S.getProfileStorageKey(profileKey);
  const res = await chrome.storage.local.get([storageKey, "siteProfiles"]);
  if (res[storageKey] && typeof res[storageKey] === "object") {
    return S.sanitizeProfile(profileKey, res[storageKey]);
  }
  if (res.siteProfiles && typeof res.siteProfiles === "object" && res.siteProfiles[profileKey]) {
    const migrated = S.sanitizeProfile(profileKey, res.siteProfiles[profileKey]);
    await chrome.storage.local.set({ [storageKey]: migrated });
    return migrated;
  }
  if (createIfMissing) {
    const defProf = S.getDefaultProfileForKey(profileKey);
    await chrome.storage.local.set({ [storageKey]: defProf });
    return defProf;
  }
  return null;
}

async function writeProfile(profileKey, profile) {
  const storageKey = S.getProfileStorageKey(profileKey);
  const clean = S.sanitizeProfile(profileKey, profile);
  await chrome.storage.local.set({ [storageKey]: clean });
  return clean;
}

function applyLearnedTags(profile, tags, weight = 1) {
  if (!Array.isArray(tags) || !tags.length) return false;
  const ignoredSet = new Set((profile.ignoredTags || []).map(t => t.toLowerCase()));
  const stats = { ...(profile.tagStats || {}) };
  let changed = false;

  for (const raw of tags) {
    const clean = String(raw || "").trim();
    if (!clean || clean.length < 2) continue;
    if (ignoredSet.has(clean.toLowerCase())) continue;
    const existingKey = Object.keys(stats).find(k => k.toLowerCase() === clean.toLowerCase());
    const keyToUse = existingKey || clean;
    stats[keyToUse] = (stats[keyToUse] || 0) + (Number(weight) || 1);
    changed = true;
  }
  if (changed) {
    profile.tagStats = stats;
  }
  return changed;
}

async function collectAllProfilesFromStorage() {
  const all = await chrome.storage.local.get(null);
  const profiles = {};
  if (all.siteProfiles && typeof all.siteProfiles === "object" && !Array.isArray(all.siteProfiles)) {
    for (const [k, v] of Object.entries(all.siteProfiles)) {
      const pKey = S.getProfileKey(k);
      if (pKey && v && typeof v === "object") {
        profiles[pKey] = S.sanitizeProfile(pKey, v);
      }
    }
  }
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith(S.PROFILE_STORAGE_PREFIX) && v && typeof v === "object") {
      const pKey = k.slice(S.PROFILE_STORAGE_PREFIX.length);
      if (pKey) {
        profiles[pKey] = S.sanitizeProfile(pKey, v);
      }
    }
  }
  return { all, profiles };
}

async function buildExportSnapshot() {
  const { all, profiles } = await collectAllProfilesFromStorage();
  return {
    version: "3.6.0",
    enabledDomains: Array.isArray(all.enabledDomains) ? all.enabledDomains : S.clone(S.DEFAULT_ENABLED_DOMAINS),
    disabledDomains: Array.isArray(all.disabledDomains) ? all.disabledDomains : [],
    siteProfiles: profiles,
    customSelectors: all.customSelectors && typeof all.customSelectors === "object" ? all.customSelectors : {},
    settings: { ...S.DEFAULT_SETTINGS, ...(all.settings && typeof all.settings === "object" ? all.settings : {}) },
    blockLayout: S.normalizeBlockLayout(all.blockLayout)
  };
}

async function migrateAndInitializeStorage() {
  return enqueueWrite(async () => {
    const stored = await chrome.storage.local.get(null);
    const toSet = {};

    if (!Array.isArray(stored.enabledDomains)) {
      toSet.enabledDomains = S.clone(S.DEFAULT_ENABLED_DOMAINS);
    }
    if (!Array.isArray(stored.disabledDomains)) {
      toSet.disabledDomains = [];
    }
    if (!stored.customSelectors || typeof stored.customSelectors !== "object" || Array.isArray(stored.customSelectors)) {
      toSet.customSelectors = {};
    }
    const existingSettings = stored.settings && typeof stored.settings === "object" && !Array.isArray(stored.settings)
      ? stored.settings
      : {};
    toSet.settings = { ...S.DEFAULT_SETTINGS, ...existingSettings };

    const legacyProfiles = stored.siteProfiles && typeof stored.siteProfiles === "object" && !Array.isArray(stored.siteProfiles)
      ? stored.siteProfiles
      : {};

    // Migrate any existing legacy siteProfiles into per-profile keys (sanitizing only broken ':' chips, NEVER refilling intentionally empty lists!)
    for (const [rawKey, rawProf] of Object.entries(legacyProfiles)) {
      const pKey = S.getProfileKey(rawKey);
      if (!pKey || !rawProf || typeof rawProf !== "object") continue;
      const storageKey = S.getProfileStorageKey(pKey);
      if (!stored[storageKey]) {
        toSet[storageKey] = S.sanitizeProfile(pKey, rawProf);
      }
    }

    // Ensure the 5 built-in default profiles exist ONLY when missing (never overwrite existing profiles on update!)
    for (const [key, defProfile] of Object.entries(S.DEFAULT_SITE_PROFILES)) {
      const storageKey = S.getProfileStorageKey(key);
      const alreadyExists = Boolean(stored[storageKey] || toSet[storageKey]);
      if (!alreadyExists) {
        if (key === "nyaa.si" && (Array.isArray(stored.chips) || Array.isArray(stored.favorites))) {
          toSet[storageKey] = S.sanitizeProfile(key, {
            chips: Array.isArray(stored.chips) ? stored.chips : defProfile.chips,
            favorites: Array.isArray(stored.favorites) ? stored.favorites : defProfile.favorites,
            history: Array.isArray(stored.history) ? stored.history : defProfile.history
          });
        } else {
          toSet[storageKey] = S.clone(defProfile);
        }
      } else if (stored[storageKey]) {
        // Safely remove only broken namespace-only chips (ending with ':') while preserving all other user chips & empty lists
        const cur = stored[storageKey];
        if (Array.isArray(cur.chips) && cur.chips.some(c => typeof c !== "string" || S.isBrokenNamespaceChip(c))) {
          toSet[storageKey] = S.sanitizeProfile(key, cur);
        }
      }
    }

    await chrome.storage.local.set(toSet);

    if ("siteProfiles" in stored) {
      await chrome.storage.local.remove("siteProfiles");
    }
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  await migrateAndInitializeStorage();

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "add-selection-to-favorites",
      title: "★ Добавить «%s» в фавориты этого сайта",
      contexts: ["selection"]
    });
    chrome.contextMenus.create({
      id: "add-selection-to-chips",
      title: "🏷 Добавить «%s» в быстрые чипсы этого сайта",
      contexts: ["selection"]
    });
  });

  await updateAllTabBadges();
});

async function handleProfileOp(profileKey, op, payload = {}) {
  const key = S.getProfileKey(profileKey);
  if (!key) return { ok: false, error: "Invalid profile key" };

  return enqueueWrite(async () => {
    const profile = await readProfile(key, { createIfMissing: true });

    if (op === "ENSURE_PROFILE") {
      return { ok: true, profile };
    }

    if (op === "ADD_FAVORITE") {
      const text = S.normalizeQueryText(payload.text);
      if (!text) return { ok: false, error: "Empty query", profile };
      const normKey = S.normalizeQueryKey(text);
      const exists = profile.favorites.some(f => S.normalizeQueryKey(f.text) === normKey);
      if (exists) {
        return { ok: true, added: false, alreadyExists: true, profile };
      }
      profile.favorites.unshift({
        id: makeUniqueId("fav"),
        text,
        category: typeof payload.category === "string" ? payload.category : "",
        filter: typeof payload.filter === "string" ? payload.filter : "",
        addedAt: Date.now()
      });
      applyLearnedTags(profile, payload.learnedTags, 2);
      const saved = await writeProfile(key, profile);
      return { ok: true, added: true, profile: saved };
    }

    if (op === "REMOVE_FAVORITE") {
      const targetId = payload.id;
      const targetKey = payload.text ? S.normalizeQueryKey(payload.text) : "";
      let removedItem = null;
      let removedIndex = -1;
      const nextFavs = [];
      for (let i = 0; i < profile.favorites.length; i++) {
        const f = profile.favorites[i];
        const match = (targetId && f.id === targetId) || (!targetId && targetKey && S.normalizeQueryKey(f.text) === targetKey);
        if (match && !removedItem) {
          removedItem = { ...f };
          removedIndex = i;
        } else {
          nextFavs.push(f);
        }
      }
      if (!removedItem) {
        return { ok: true, removed: false, profile };
      }
      profile.favorites = nextFavs;
      const saved = await writeProfile(key, profile);
      return { ok: true, removed: true, removedItem, removedIndex, profile: saved };
    }

    if (op === "RESTORE_FAVORITE") {
      const item = payload.item;
      if (!item || typeof item.text !== "string") return { ok: false, error: "Invalid restore item", profile };
      const normKey = S.normalizeQueryKey(item.text);
      if (profile.favorites.some(f => S.normalizeQueryKey(f.text) === normKey)) {
        return { ok: true, restored: false, profile };
      }
      const idx = Number.isInteger(payload.index) && payload.index >= 0
        ? Math.min(payload.index, profile.favorites.length)
        : 0;
      profile.favorites.splice(idx, 0, {
        id: typeof item.id === "string" && item.id ? item.id : makeUniqueId("fav"),
        text: S.normalizeQueryText(item.text),
        category: typeof item.category === "string" ? item.category : "",
        filter: typeof item.filter === "string" ? item.filter : "",
        addedAt: Number.isFinite(Number(item.addedAt)) ? Number(item.addedAt) : Date.now()
      });
      const saved = await writeProfile(key, profile);
      return { ok: true, restored: true, profile: saved };
    }

    if (op === "EDIT_FAVORITE") {
      const id = payload.id;
      const text = S.normalizeQueryText(payload.text);
      if (!id || !text) return { ok: false, error: "Invalid edit payload", profile };
      const idx = profile.favorites.findIndex(f => f.id === id);
      if (idx < 0) return { ok: false, error: "Favorite not found", profile };
      profile.favorites[idx].text = text;
      applyLearnedTags(profile, payload.learnedTags, 2);
      const saved = await writeProfile(key, profile);
      return { ok: true, profile: saved };
    }

    if (op === "REORDER_FAVORITES") {
      const { fromId, toId } = payload;
      const fromIdx = profile.favorites.findIndex(f => f.id === fromId);
      const toIdx = profile.favorites.findIndex(f => f.id === toId);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) {
        return { ok: true, profile };
      }
      const [moved] = profile.favorites.splice(fromIdx, 1);
      profile.favorites.splice(toIdx, 0, moved);
      const saved = await writeProfile(key, profile);
      return { ok: true, profile: saved };
    }

    if (op === "ADD_CHIP") {
      const tag = String(payload.tag || "").trim();
      if (!tag || S.isBrokenNamespaceChip(tag)) {
        return { ok: false, error: "Неполный тег (оканчивается на «:») нельзя закрепить.", profile };
      }
      if (profile.chips.some(c => c.toLowerCase() === tag.toLowerCase())) {
        return { ok: true, added: false, alreadyExists: true, profile };
      }
      profile.chips.push(tag);
      const saved = await writeProfile(key, profile);
      return { ok: true, added: true, profile: saved };
    }

    if (op === "DELETE_CHIP") {
      const tag = String(payload.tag || "").trim();
      if (!tag) return { ok: true, profile };
      const low = tag.toLowerCase();
      profile.chips = profile.chips.filter(c => c.toLowerCase() !== low);
      const saved = await writeProfile(key, profile);
      return { ok: true, profile: saved };
    }

    if (op === "RECORD_HISTORY") {
      const clean = S.normalizeQueryText(payload.text);
      if (clean.length < 2) return { ok: true, profile };
      const normKey = S.normalizeQueryKey(clean);
      const idx = profile.history.findIndex(h => S.normalizeQueryKey(h.text) === normKey);
      if (idx >= 0) {
        profile.history[idx].count = (profile.history[idx].count || 1) + 1;
        profile.history[idx].lastUsed = Date.now();
        profile.history[idx].text = clean;
      } else {
        profile.history.unshift({
          id: makeUniqueId("hist"),
          text: clean,
          count: 1,
          lastUsed: Date.now()
        });
      }
      profile.history.sort((a, b) => (b.count || 1) - (a.count || 1) || (b.lastUsed || 0) - (a.lastUsed || 0));
      profile.history = profile.history.slice(0, 50);
      applyLearnedTags(profile, payload.learnedTags, 1);
      const saved = await writeProfile(key, profile);
      return { ok: true, profile: saved };
    }

    if (op === "DELETE_HISTORY") {
      profile.history = profile.history.filter(h => h.id !== payload.id);
      const saved = await writeProfile(key, profile);
      return { ok: true, profile: saved };
    }

    if (op === "CLEAR_HISTORY") {
      profile.history = [];
      const saved = await writeProfile(key, profile);
      return { ok: true, profile: saved };
    }

    if (op === "LEARN_TAGS") {
      const changed = applyLearnedTags(profile, payload.tags, payload.weight || 1);
      if (!changed) return { ok: true, profile };
      const saved = await writeProfile(key, profile);
      return { ok: true, profile: saved };
    }

    if (op === "IGNORE_TAG") {
      const tag = String(payload.tag || "").trim();
      if (!tag) return { ok: true, profile };
      const low = tag.toLowerCase();
      for (const k of Object.keys(profile.tagStats)) {
        if (k.toLowerCase() === low) delete profile.tagStats[k];
      }
      if (!profile.ignoredTags.some(t => t.toLowerCase() === low)) {
        profile.ignoredTags.push(tag);
      }
      const saved = await writeProfile(key, profile);
      return { ok: true, profile: saved };
    }

    if (op === "RESTORE_IGNORED_TAGS") {
      profile.ignoredTags = [];
      const saved = await writeProfile(key, profile);
      return { ok: true, profile: saved };
    }

    if (op === "SEED_TAG_STATS_ONCE") {
      if (Object.keys(profile.tagStats || {}).length > 0) {
        return { ok: true, profile };
      }
      const entries = Array.isArray(payload.entries) ? payload.entries : [];
      for (const item of entries) {
        applyLearnedTags(profile, item.tags, item.weight || 1);
      }
      const saved = await writeProfile(key, profile);
      return { ok: true, profile: saved };
    }

    if (op === "SYNC_NHENTAI_ONCE") {
      if (profile.nhLocalStorageSynced) {
        return { ok: true, synced: false, profile };
      }
      const existingFavs = new Set(profile.favorites.map(f => S.normalizeQueryKey(f.text)));
      for (const item of (payload.saved || [])) {
        const q = S.normalizeQueryText(item.query);
        const normKey = S.normalizeQueryKey(q);
        if (q && !existingFavs.has(normKey)) {
          profile.favorites.push({
            id: makeUniqueId("fav_nh"),
            text: q,
            category: "",
            filter: "",
            addedAt: Number(item.savedAt) || Date.now()
          });
          existingFavs.add(normKey);
          applyLearnedTags(profile, item.learnedTags, 2);
        }
      }
      const existingHist = new Set(profile.history.map(h => S.normalizeQueryKey(h.text)));
      for (const item of (payload.recent || [])) {
        const q = S.normalizeQueryText(item.query);
        const normKey = S.normalizeQueryKey(q);
        if (q && !existingHist.has(normKey)) {
          profile.history.push({
            id: makeUniqueId("hist_nh"),
            text: q,
            count: 1,
            lastUsed: Number(item.visitedAt) || Date.now()
          });
          existingHist.add(normKey);
          applyLearnedTags(profile, item.learnedTags, 1);
        }
      }
      profile.nhLocalStorageSynced = true;
      const saved = await writeProfile(key, profile);
      return { ok: true, synced: true, profile: saved };
    }

    return { ok: false, error: `Unknown op: ${op}` };
  });
}

async function handleSetDomainEnabled(hostname, enabled) {
  const host = S.cleanHostname(hostname);
  if (!host) return { ok: false, error: "Empty hostname" };

  return enqueueWrite(async () => {
    const data = await chrome.storage.local.get(["enabledDomains", "disabledDomains"]);
    let enabledDomains = Array.isArray(data.enabledDomains) ? [...data.enabledDomains] : S.clone(S.DEFAULT_ENABLED_DOMAINS);
    let disabledDomains = Array.isArray(data.disabledDomains) ? [...data.disabledDomains] : [];

    if (enabled) {
      disabledDomains = disabledDomains.filter(d => S.cleanHostname(d) !== host);
      if (!S.isDomainEnabled(host, enabledDomains, disabledDomains)) {
        enabledDomains.push(host);
      }
      const pKey = S.getProfileKey(host);
      await readProfile(pKey, { createIfMissing: true });
    } else {
      enabledDomains = enabledDomains.filter(d => S.cleanHostname(d) !== host);
      // If a parent domain (like nyaa.si) still covers this subdomain (like sukebei.nyaa.si), add exact subdomain to disabledDomains instead of removing parent!
      if (S.isDomainEnabled(host, enabledDomains, disabledDomains)) {
        if (!disabledDomains.some(d => S.cleanHostname(d) === host)) {
          disabledDomains.push(host);
        }
      }
    }

    await chrome.storage.local.set({ enabledDomains, disabledDomains });
    return { ok: true, enabledDomains, disabledDomains };
  });
}

async function handleImportBackup(rawPayload) {
  const validation = S.validateBackupPayload(rawPayload);
  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }

  return enqueueWrite(async () => {
    const previousSnapshot = await buildExportSnapshot();
    const { all } = await collectAllProfilesFromStorage();
    const cleaned = validation.data;
    const toSet = {
      lastAutoBackup: {
        savedAt: Date.now(),
        snapshot: previousSnapshot
      }
    };
    const toRemove = [];

    if ("enabledDomains" in cleaned) toSet.enabledDomains = cleaned.enabledDomains;
    if ("disabledDomains" in cleaned) toSet.disabledDomains = cleaned.disabledDomains;
    if ("customSelectors" in cleaned) toSet.customSelectors = cleaned.customSelectors;
    if ("settings" in cleaned) toSet.settings = cleaned.settings;
    if ("blockLayout" in cleaned) toSet.blockLayout = cleaned.blockLayout;

    if ("siteProfiles" in cleaned) {
      const incomingKeys = new Set();
      for (const [pKey, prof] of Object.entries(cleaned.siteProfiles)) {
        const sKey = S.getProfileStorageKey(pKey);
        toSet[sKey] = prof;
        incomingKeys.add(sKey);
      }
      for (const existingKey of Object.keys(all)) {
        if (existingKey.startsWith(S.PROFILE_STORAGE_PREFIX) && !incomingKeys.has(existingKey)) {
          toRemove.push(existingKey);
        }
      }
      if ("siteProfiles" in all) toRemove.push("siteProfiles");
    }

    await chrome.storage.local.set(toSet);
    if (toRemove.length) {
      await chrome.storage.local.remove(toRemove);
    }

    return { ok: true, summary: validation.summary };
  });
}

async function handleRollbackImport() {
  return enqueueWrite(async () => {
    const { lastAutoBackup } = await chrome.storage.local.get(["lastAutoBackup"]);
    if (!lastAutoBackup || !lastAutoBackup.snapshot) {
      return { ok: false, error: "Нет сохранённого снимка для отката." };
    }
    const validation = S.validateBackupPayload(lastAutoBackup.snapshot);
    if (!validation.ok) {
      return { ok: false, error: "Снимок для отката повреждён." };
    }
    const { all } = await collectAllProfilesFromStorage();
    const cleaned = validation.data;
    const toSet = {};
    const toRemove = ["lastAutoBackup"];

    if ("enabledDomains" in cleaned) toSet.enabledDomains = cleaned.enabledDomains;
    if ("disabledDomains" in cleaned) toSet.disabledDomains = cleaned.disabledDomains;
    if ("customSelectors" in cleaned) toSet.customSelectors = cleaned.customSelectors;
    if ("settings" in cleaned) toSet.settings = cleaned.settings;
    if ("blockLayout" in cleaned) toSet.blockLayout = cleaned.blockLayout;
    if ("siteProfiles" in cleaned) {
      const incomingKeys = new Set();
      for (const [pKey, prof] of Object.entries(cleaned.siteProfiles)) {
        const sKey = S.getProfileStorageKey(pKey);
        toSet[sKey] = prof;
        incomingKeys.add(sKey);
      }
      for (const existingKey of Object.keys(all)) {
        if (existingKey.startsWith(S.PROFILE_STORAGE_PREFIX) && !incomingKeys.has(existingKey)) {
          toRemove.push(existingKey);
        }
      }
    }

    await chrome.storage.local.set(toSet);
    await chrome.storage.local.remove(toRemove);
    return { ok: true };
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;

  if (msg.type === "GET_BUILTIN_TAG_DB") {
    getBuiltinTagDb()
      .then(db => sendResponse({ ok: true, db }))
      .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === "PROFILE_OP") {
    handleProfileOp(msg.profileKey, msg.op, msg.payload)
      .then(sendResponse)
      .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === "SET_DOMAIN_ENABLED") {
    handleSetDomainEnabled(msg.hostname, Boolean(msg.enabled))
      .then(sendResponse)
      .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === "SAVE_CUSTOM_SELECTOR") {
    enqueueWrite(async () => {
      const host = S.cleanHostname(msg.hostname);
      const selector = String(msg.selector || "").trim();
      if (!host || !selector) return { ok: false, error: "Invalid selector" };
      const { customSelectors = {} } = await chrome.storage.local.get(["customSelectors"]);
      const updated = { ...(customSelectors && typeof customSelectors === "object" ? customSelectors : {}), [host]: selector };
      await chrome.storage.local.set({ customSelectors: updated });
      return { ok: true, customSelectors: updated };
    })
      .then(async (res) => {
        if (res.ok && msg.autoEnable) {
          await handleSetDomainEnabled(msg.hostname, true);
        }
        sendResponse(res);
      })
      .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === "UPDATE_SETTINGS") {
    enqueueWrite(async () => {
      const { settings = {} } = await chrome.storage.local.get(["settings"]);
      const merged = {
        ...S.DEFAULT_SETTINGS,
        ...(settings && typeof settings === "object" ? settings : {}),
        ...(msg.patch && typeof msg.patch === "object" ? msg.patch : {})
      };
      await chrome.storage.local.set({ settings: merged });
      return { ok: true, settings: merged };
    })
      .then(sendResponse)
      .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === "EXPORT_BACKUP") {
    enqueueWrite(() => buildExportSnapshot())
      .then(snapshot => sendResponse({ ok: true, data: snapshot }))
      .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === "IMPORT_BACKUP") {
    handleImportBackup(msg.payload)
      .then(sendResponse)
      .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === "ROLLBACK_IMPORT") {
    handleRollbackImport()
      .then(sendResponse)
      .catch(err => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  return false;
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!info.selectionText || !tab || !tab.url) return;
  const raw = S.normalizeQueryText(info.selectionText);
  if (!raw) return;

  try {
    const hostname = new URL(tab.url).hostname;
    const key = S.getProfileKey(hostname);

    if (info.menuItemId === "add-selection-to-favorites") {
      await handleProfileOp(key, "ADD_FAVORITE", { text: raw, category: "", filter: "" });
    } else if (info.menuItemId === "add-selection-to-chips") {
      if (S.isBrokenNamespaceChip(raw)) return;
      await handleProfileOp(key, "ADD_CHIP", { tag: raw });
    }
    chrome.tabs.sendMessage(tab.id, { type: "FAVORITES_UPDATED", query: raw }).catch(() => {});
  } catch (e) {}
});

async function updateBadgeForTab(tabId, url) {
  if (!url || !url.startsWith("http")) {
    chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
    return;
  }
  try {
    const hostname = new URL(url).hostname;
    const data = await chrome.storage.local.get(["enabledDomains", "disabledDomains"]);
    const enabledDomains = Array.isArray(data.enabledDomains) ? data.enabledDomains : S.DEFAULT_ENABLED_DOMAINS;
    const disabledDomains = Array.isArray(data.disabledDomains) ? data.disabledDomains : [];
    const isEnabled = S.isDomainEnabled(hostname, enabledDomains, disabledDomains);
    if (isEnabled) {
      chrome.action.setBadgeText({ tabId, text: "ON" }).catch(() => {});
      chrome.action.setBadgeBackgroundColor({ tabId, color: "#2ea043" }).catch(() => {});
    } else {
      chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
    }
  } catch (e) {
    chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
  }
}

async function updateAllTabBadges() {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab && tab.id) {
        updateBadgeForTab(tab.id, tab.url);
      }
    }
  } catch (e) {}
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab && tab.url) {
    updateBadgeForTab(tabId, tab.url);
  }
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    if (tab && tab.url) {
      updateBadgeForTab(tab.id, tab.url);
    }
  } catch (e) {}
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.enabledDomains || changes.disabledDomains) {
    updateAllTabBadges();
  }
});
