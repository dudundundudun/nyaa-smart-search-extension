const S = window.SmartSearchShared;

let currentHost = "";
let currentProfileKey = "";
let activeTabId = null;
let currentLayout = S.clone(S.DEFAULT_BLOCK_LAYOUT);
let statusTimer = null;

function showStatus(text, isError = false) {
  const el = document.getElementById("status-msg");
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("error", Boolean(isError));
  el.style.display = "block";
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    el.style.display = "none";
  }, isError ? 5000 : 2800);
}

function renderBlockList() {
  const container = document.getElementById("block-list");
  if (!container) return;
  container.innerHTML = currentLayout.map((b, idx) => `
    <div class="block-item">
      <label>
        <input type="checkbox" data-id="${b.id}" ${b.enabled ? "checked" : ""}>
        <span style="color:${b.enabled ? "#fff" : "#777"};">${idx + 1}. ${b.label}</span>
      </label>
      <div>
        <button type="button" class="arr-btn" data-idx="${idx}" data-dir="-1" ${idx === 0 ? "disabled" : ""}>▲</button>
        <button type="button" class="arr-btn" data-idx="${idx}" data-dir="1" ${idx === currentLayout.length - 1 ? "disabled" : ""}>▼</button>
      </div>
    </div>
  `).join("");

  container.querySelectorAll("input[type='checkbox']").forEach(cb => {
    cb.addEventListener("change", async () => {
      const item = currentLayout.find(x => x.id === cb.dataset.id);
      if (item) {
        item.enabled = cb.checked;
        await chrome.storage.local.set({ blockLayout: currentLayout });
        renderBlockList();
        showStatus("Блоки обновлены!");
      }
    });
  });

  container.querySelectorAll(".arr-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.idx);
      const dir = Number(btn.dataset.dir);
      const nextIdx = idx + dir;
      if (nextIdx >= 0 && nextIdx < currentLayout.length) {
        const tmp = currentLayout[idx];
        currentLayout[idx] = currentLayout[nextIdx];
        currentLayout[nextIdx] = tmp;
        await chrome.storage.local.set({ blockLayout: currentLayout });
        renderBlockList();
        showStatus("Порядок строк сохранён!");
      }
    });
  });
}

async function initPopup() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (tab && tab.url && tab.url.startsWith("http")) {
    activeTabId = tab.id;
    currentHost = S.cleanHostname(new URL(tab.url).hostname);
    currentProfileKey = S.getProfileKey(currentHost);
    document.getElementById("current-domain").textContent = `Включить на ${currentHost}`;
    document.getElementById("site-toggle").disabled = false;
    document.getElementById("pick-input-btn").disabled = false;
  } else {
    activeTabId = null;
    currentHost = "";
    currentProfileKey = "";
    document.getElementById("current-domain").textContent = "Системная вкладка";
    document.getElementById("domain-status").textContent = "Откройте сайт для настройки";
    document.getElementById("site-toggle").disabled = true;
    document.getElementById("pick-input-btn").disabled = true;
  }

  const data = await chrome.storage.local.get([
    "enabledDomains",
    "disabledDomains",
    "settings",
    "customTagDatabase",
    "blockLayout",
    "lastAutoBackup"
  ]);

  const enabledDomains = Array.isArray(data.enabledDomains) ? data.enabledDomains : S.DEFAULT_ENABLED_DOMAINS;
  const disabledDomains = Array.isArray(data.disabledDomains) ? data.disabledDomains : [];
  const settings = { ...S.DEFAULT_SETTINGS, ...(data.settings && typeof data.settings === "object" ? data.settings : {}) };
  currentLayout = S.normalizeBlockLayout(data.blockLayout);
  renderBlockList();

  document.getElementById("hover-collect-toggle").checked = settings.pageTagHover !== false;
  document.getElementById("ru-translate-toggle").checked = Boolean(settings.showRuTranslations);
  document.getElementById("side-mode-toggle").checked = settings.panelMode === "side";

  const customTags = Array.isArray(data.customTagDatabase) ? data.customTagDatabase : [];
  document.getElementById("custom-db-count").textContent = `${customTags.length.toLocaleString("ru-RU")} тегов`;

  const rollbackBtn = document.getElementById("rollback-btn");
  if (rollbackBtn) {
    rollbackBtn.style.display = data.lastAutoBackup && data.lastAutoBackup.snapshot ? "block" : "none";
  }

  if (currentHost) {
    const isEnabled = S.isDomainEnabled(currentHost, enabledDomains, disabledDomains);
    document.getElementById("site-toggle").checked = isEnabled;
    document.getElementById("domain-status").textContent = isEnabled
      ? `Отдельная память поиска (${currentProfileKey})`
      : "Выключено на этом сайте";
  }
}

document.getElementById("reset-layout-btn").addEventListener("click", async () => {
  currentLayout = S.clone(S.DEFAULT_BLOCK_LAYOUT);
  await chrome.storage.local.set({ blockLayout: currentLayout });
  renderBlockList();
  showStatus("Конструктор сброшен по умолчанию!");
});

document.getElementById("site-toggle").addEventListener("change", async (e) => {
  if (!currentHost) return;
  const enabled = e.target.checked;
  const res = await chrome.runtime.sendMessage({
    type: "SET_DOMAIN_ENABLED",
    hostname: currentHost,
    enabled
  });
  if (res && res.ok) {
    document.getElementById("domain-status").textContent = enabled
      ? `Отдельная память поиска (${currentProfileKey})`
      : "Выключено на этом сайте";
    showStatus(enabled ? `Включено для ${currentHost}` : `Выключено для ${currentHost}`);
  } else {
    showStatus(res?.error || "Не удалось сохранить настройку домена", true);
    await initPopup();
  }
});

document.getElementById("hover-collect-toggle").addEventListener("change", async (e) => {
  await chrome.runtime.sendMessage({
    type: "UPDATE_SETTINGS",
    patch: { pageTagHover: e.target.checked }
  });
  showStatus(e.target.checked ? "Сбор тегов включён" : "Сбор тегов выключен");
});

document.getElementById("ru-translate-toggle").addEventListener("change", async (e) => {
  await chrome.runtime.sendMessage({
    type: "UPDATE_SETTINGS",
    patch: { showRuTranslations: e.target.checked }
  });
  showStatus(e.target.checked ? "Русский перевод на кнопках включён" : "Русский перевод только во всплывающей подсказке");
});

document.getElementById("side-mode-toggle").addEventListener("change", async (e) => {
  await chrome.runtime.sendMessage({
    type: "UPDATE_SETTINGS",
    patch: { panelMode: e.target.checked ? "side" : "below", panelPos: null }
  });
  showStatus(e.target.checked ? "Панель будет открываться сбоку" : "Панель вернётся под строку поиска");
});

document.getElementById("pick-input-btn").addEventListener("click", async () => {
  if (!activeTabId) return;
  try {
    await chrome.tabs.sendMessage(activeTabId, { type: "START_PICKER" });
    window.close();
  } catch (err) {
    showStatus("Обновите вкладку сайта (F5) и нажмите ещё раз", true);
  }
});

document.getElementById("import-tagdb-btn").addEventListener("click", () => {
  document.getElementById("import-tagdb-file").click();
});

document.getElementById("import-tagdb-file").addEventListener("change", (e) => {
  const input = e.target;
  const file = input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async (ev) => {
    try {
      const tags = S.parseExternalTagFile(file.name, ev.target.result);
      if (!tags.length) {
        showStatus("Не удалось распознать теги в файле", true);
        return;
      }
      await chrome.storage.local.set({ customTagDatabase: tags });
      document.getElementById("custom-db-count").textContent = `${tags.length.toLocaleString("ru-RU")} тегов`;
      showStatus(`Загружено ${tags.length.toLocaleString("ru-RU")} тегов!`);
    } catch (err) {
      showStatus("Ошибка разбора базы тегов: " + err.message, true);
    } finally {
      input.value = "";
    }
  };
  reader.onerror = () => {
    showStatus("Не удалось прочитать файл базы тегов", true);
    input.value = "";
  };
  reader.readAsText(file);
});

document.getElementById("clear-tagdb-btn").addEventListener("click", async () => {
  await chrome.storage.local.remove("customTagDatabase");
  document.getElementById("custom-db-count").textContent = "0 тегов";
  showStatus("Внешняя база тегов очищена");
});

document.getElementById("export-btn").addEventListener("click", async () => {
  try {
    const res = await chrome.runtime.sendMessage({ type: "EXPORT_BACKUP" });
    if (!res || !res.ok) {
      showStatus(res?.error || "Ошибка экспорта", true);
      return;
    }
    const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "nyaa-smart-search-backup.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showStatus("Профили экспортированы!");
  } catch (err) {
    showStatus("Ошибка экспорта: " + err.message, true);
  }
});

document.getElementById("import-btn").addEventListener("click", () => {
  document.getElementById("import-file").click();
});

document.getElementById("import-file").addEventListener("change", (e) => {
  const input = e.target;
  const file = input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async (ev) => {
    try {
      const parsed = JSON.parse(ev.target.result);
      const res = await chrome.runtime.sendMessage({ type: "IMPORT_BACKUP", payload: parsed });
      if (!res || !res.ok) {
        showStatus("Импорт отклонён: " + (res?.error || "неверный формат"), true);
        return;
      }
      await initPopup();
      showStatus(`Импортировано! Профилей: ${res.summary?.profileCount ?? 0} (доступен откат)`);
    } catch (err) {
      showStatus("Ошибка чтения файла JSON: неверный синтаксис", true);
    } finally {
      input.value = "";
    }
  };
  reader.onerror = () => {
    showStatus("Не удалось прочитать файл резервной копии", true);
    input.value = "";
  };
  reader.readAsText(file);
});

document.getElementById("rollback-btn").addEventListener("click", async () => {
  const res = await chrome.runtime.sendMessage({ type: "ROLLBACK_IMPORT" });
  if (res && res.ok) {
    await initPopup();
    showStatus("Прежние профили восстановлены!");
  } else {
    showStatus(res?.error || "Не удалось выполнить откат", true);
  }
});

initPopup();
