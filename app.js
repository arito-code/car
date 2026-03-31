(() => {
  const config = window.APP_CONFIG || {};

  const el = {
    btnRefresh: document.getElementById("btnRefresh"),
    loading: document.getElementById("loading"),
    toast: document.getElementById("toast"),
    statusMeta: document.getElementById("statusMeta"),
    statusList: document.getElementById("statusList"),
    statusEmpty: document.getElementById("statusEmpty"),

    checkoutForm: document.getElementById("checkoutForm"),
    coUserName: document.getElementById("coUserName"),
    coCarId: document.getElementById("coCarId"),
    coCarHint: document.getElementById("coCarHint"),
    coStartAt: document.getElementById("coStartAt"),
    coPlannedReturnAt: document.getElementById("coPlannedReturnAt"),
    coFromPreset: document.getElementById("coFromPreset"),
    coFromOther: document.getElementById("coFromOther"),
    coDestPreset: document.getElementById("coDestPreset"),
    coDestOther: document.getElementById("coDestOther"),
    coNote: document.getElementById("coNote"),
    btnCheckout: document.getElementById("btnCheckout"),

    reRecordId: document.getElementById("reRecordId"),
    reRecordHint: document.getElementById("reRecordHint"),
    btnReloadActive: document.getElementById("btnReloadActive"),
    returnForm: document.getElementById("returnForm"),
    reReturnAt: document.getElementById("reReturnAt"),
    reReturnPreset: document.getElementById("reReturnPreset"),
    reReturnOther: document.getElementById("reReturnOther"),
    reNote: document.getElementById("reNote"),
    btnReturn: document.getElementById("btnReturn"),
  };

  const state = {
    cars: [],
    carsById: new Map(),
    activeRecords: [],
    activeById: new Map(),
  };

  let toastTimer = null;

  function getGasUrl() {
    const raw = String(config.gasUrl || "").trim();
    if (!raw) return "";
    if (/paste|ここに|example/i.test(raw)) return "";
    return raw;
  }

  function requireGasUrl() {
    const url = getGasUrl();
    if (!url) {
      showToast("まずは js/config.js の gasUrl に、GAS WebアプリURL（/exec）を設定してください。");
      throw new Error("GAS URL is not set");
    }
    return url;
  }

  function setHidden(node, hidden) {
    if (!node) return;
    node.classList.toggle("is-hidden", Boolean(hidden));
  }

  function showLoading(show, text) {
    if (!el.loading) return;
    if (text) {
      const t = el.loading.querySelector(".loading-text");
      if (t) t.textContent = text;
    }
    setHidden(el.loading, !show);
    el.loading.setAttribute("aria-hidden", show ? "false" : "true");
  }

  function showToast(message) {
    if (!el.toast) return;
    const msg = String(message || "").trim();
    if (!msg) return;
    el.toast.textContent = msg;
    setHidden(el.toast, false);
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => setHidden(el.toast, true), 4200);
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toDatetimeLocalValue(date) {
    const d = date instanceof Date ? date : new Date(date);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(
      d.getMinutes()
    )}`;
  }

  function datetimeLocalToMs(value) {
    const s = String(value || "").trim();
    const ms = new Date(s).getTime();
    return Number.isFinite(ms) ? ms : NaN;
  }

  function resolvePresetOther(preset, other, { required }) {
    const p = String(preset || "").trim();
    const o = String(other || "").trim();
    if (p === "その他") {
      if (required && !o) throw new Error("「その他」を選んだ場合は入力してください");
      return o;
    }
    if (p) return p;
    if (required) throw new Error("選択してください");
    return "";
  }

  function setupOtherToggle(presetEl, otherEl, { requiredWhenOther }) {
    const sync = () => {
      const isOther = String(presetEl.value || "") === "その他";
      setHidden(otherEl, !isOther);
      if (requiredWhenOther) otherEl.required = isOther;
      if (!isOther) otherEl.value = "";
    };
    presetEl.addEventListener("change", sync);
    sync();
  }

  function fillSelect(selectEl, { placeholder, options, required }) {
    selectEl.innerHTML = "";

    if (placeholder != null) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = placeholder;
      opt.disabled = required;
      opt.selected = true;
      selectEl.appendChild(opt);
    }

    options.forEach((o) => {
      const opt = document.createElement("option");
      opt.value = o.value;
      opt.textContent = o.label;
      if (o.disabled) opt.disabled = true;
      selectEl.appendChild(opt);
    });
  }

  async function apiGet(action) {
    const base = requireGasUrl();
    const u = new URL(base);
    u.searchParams.set("action", action);
    u.searchParams.set("_", String(Date.now()));
    const res = await fetch(u.toString(), { method: "GET" });
    const text = await res.text();
    const data = safeJsonParse_(text);
    if (!data || data.ok !== true) throw new Error((data && data.error) || "APIエラー");
    return data;
  }

  async function apiPost(action, payload) {
    const base = requireGasUrl();
    const u = new URL(base);
    u.searchParams.set("_", String(Date.now()));
    const body = JSON.stringify({ action, payload });
    const res = await fetch(u.toString(), { method: "POST", body });
    const text = await res.text();
    const data = safeJsonParse_(text);
    if (!data || data.ok !== true) throw new Error((data && data.error) || "APIエラー");
    return data;
  }

  function safeJsonParse_(text) {
    try {
      return JSON.parse(text);
    } catch (_) {
      const head = String(text || "").slice(0, 180);
      throw new Error(`JSON解析に失敗しました。応答: ${head}`);
    }
  }

  function statusChipClass(status) {
    if (status === "使用中") return "chip inuse";
    if (status === "空き") return "chip available";
    return "chip other";
  }

  function isOverdue(s) {
    if (!s) return false;
    if (String(s.status || "") !== "使用中") return false;
    const ms = Number(s.plannedReturnAtMs);
    if (!Number.isFinite(ms)) return false;
    return ms < Date.now();
  }

  function sortStatuses(a, b) {
    const aInUse = a.status === "使用中";
    const bInUse = b.status === "使用中";
    if (aInUse !== bInUse) return aInUse ? -1 : 1;

    const aOver = isOverdue(a);
    const bOver = isOverdue(b);
    if (aOver !== bOver) return aOver ? -1 : 1;

    const ap = Number.isFinite(Number(a.plannedReturnAtMs)) ? Number(a.plannedReturnAtMs) : Infinity;
    const bp = Number.isFinite(Number(b.plannedReturnAtMs)) ? Number(b.plannedReturnAtMs) : Infinity;
    if (ap !== bp) return ap - bp;

    return String(a.carName || "").localeCompare(String(b.carName || ""), "ja");
  }

  function renderStatusList(statuses) {
    el.statusList.innerHTML = "";

    const list = Array.isArray(statuses) ? [...statuses] : [];
    list.sort(sortStatuses);

    const total = list.length;
    const inUse = list.filter((s) => s.status === "使用中").length;
    const overdue = list.filter((s) => isOverdue(s)).length;
    el.statusMeta.textContent = `全${total}台 / 使用中${inUse}台 / 期限超過${overdue}台`;

    setHidden(el.statusEmpty, total !== 0);

    list.forEach((s) => {
      const card = document.createElement("div");
      card.className = `card${isOverdue(s) ? " overdue" : ""}`;
      card.setAttribute("role", "listitem");

      const head = document.createElement("div");
      head.className = "card-head";

      const title = document.createElement("div");
      title.className = "card-title";
      title.textContent = s.carName ? `${s.carName}（${s.carId}）` : String(s.carId || "");

      const chips = document.createElement("div");
      const chip = document.createElement("span");
      chip.className = statusChipClass(s.status);
      chip.textContent = s.status || "-";
      chips.appendChild(chip);
      if (s.enabled === false) {
        const chip2 = document.createElement("span");
        chip2.className = "chip other";
        chip2.textContent = "使用不可";
        chip2.style.marginLeft = "6px";
        chips.appendChild(chip2);
      }

      head.appendChild(title);
      head.appendChild(chips);

      const grid = document.createElement("div");
      grid.className = "card-grid";

      addKv_(grid, "現在利用者", s.userName || "-");
      addKv_(grid, "返却予定日時", s.plannedReturnAt || "-");
      addKv_(grid, "現在場所", s.currentLocation || "-");
      addKv_(grid, "行先", s.destination || "-");
      addKv_(grid, "最終更新日時", s.updatedAt || "-");

      card.appendChild(head);
      card.appendChild(grid);
      el.statusList.appendChild(card);
    });
  }

  function addKv_(parent, key, value) {
    const row = document.createElement("div");
    row.className = "kv";
    const k = document.createElement("div");
    k.className = "k";
    k.textContent = key;
    const v = document.createElement("div");
    v.className = "v";
    v.textContent = value;
    row.appendChild(k);
    row.appendChild(v);
    parent.appendChild(row);
  }

  function populateLocationPresets() {
    const opts = Array.isArray(config.locationOptions) ? config.locationOptions : [];
    const requiredOptions = opts.map((x) => ({ value: x, label: x }));

    fillSelect(el.coFromPreset, { placeholder: "選択してください", required: true, options: requiredOptions });
    fillSelect(el.reReturnPreset, { placeholder: "選択してください", required: true, options: requiredOptions });
    fillSelect(el.coDestPreset, {
      placeholder: null,
      required: false,
      options: [{ value: "", label: "（任意）" }, ...requiredOptions],
    });

    setupOtherToggle(el.coFromPreset, el.coFromOther, { requiredWhenOther: true });
    setupOtherToggle(el.reReturnPreset, el.reReturnOther, { requiredWhenOther: true });
    setupOtherToggle(el.coDestPreset, el.coDestOther, { requiredWhenOther: false });
  }

  function initTabs() {
    const buttons = Array.from(document.querySelectorAll(".tabbar-item"));
    const panels = Array.from(document.querySelectorAll(".panel"));

    function switchTo(targetId) {
      panels.forEach((p) => p.classList.toggle("is-active", p.id === targetId));
      buttons.forEach((b) => b.classList.toggle("is-active", b.dataset.target === targetId));
    }

    buttons.forEach((b) => {
      b.addEventListener("click", () => switchTo(String(b.dataset.target || "")));
    });
  }

  function initDefaultDateTimes() {
    const now = new Date();
    el.coStartAt.value = toDatetimeLocalValue(now);
    el.coPlannedReturnAt.value = toDatetimeLocalValue(new Date(now.getTime() + 2 * 60 * 60 * 1000));
    el.reReturnAt.value = toDatetimeLocalValue(now);
  }

  async function loadCars() {
    const data = await apiGet("getCarList");
    const cars = Array.isArray(data.cars) ? data.cars : [];
    state.cars = cars;
    state.carsById = new Map(cars.map((c) => [String(c.carId), c]));

    const options = cars.map((c) => ({
      value: String(c.carId || ""),
      label: `${c.carName}（${c.carId}）`,
      disabled: c.enabled === false,
    }));

    fillSelect(el.coCarId, { placeholder: "選択してください", required: true, options });
    updateCheckoutCarHint();
  }

  function updateCheckoutCarHint() {
    const carId = String(el.coCarId.value || "");
    const c = state.carsById.get(carId);
    if (!c) {
      el.coCarHint.textContent = "";
      return;
    }
    const parts = [];
    if (c.number) parts.push(`ナンバー: ${c.number}`);
    if (c.base) parts.push(`所属拠点: ${c.base}`);
    if (c.enabled === false) parts.push("使用可否: 不可");
    el.coCarHint.textContent = parts.join(" / ");
  }

  async function refreshStatuses() {
    const data = await apiGet("getCurrentStatus");
    const statuses = Array.isArray(data.statuses) ? data.statuses : [];
    renderStatusList(statuses);
  }

  async function refreshActiveRecords() {
    const data = await apiGet("getActiveRecords");
    const records = Array.isArray(data.activeRecords) ? data.activeRecords : [];
    state.activeRecords = records;
    state.activeById = new Map(records.map((r) => [String(r.recordId), r]));

    const options = records.map((r) => {
      const car = state.carsById.get(String(r.carId || ""));
      const carName = car && car.carName ? car.carName : String(r.carId || "");
      const label = `${carName}（${r.carId}） / ${r.userName || "-"} / 返却予定: ${r.plannedReturnAt || "-"}`;
      return { value: String(r.recordId || ""), label };
    });

    if (options.length === 0) {
      fillSelect(el.reRecordId, {
        placeholder: "使用中の車がありません",
        required: false,
        options: [],
      });
      el.btnReturn.disabled = true;
      el.reRecordHint.textContent = "";
      return;
    }

    fillSelect(el.reRecordId, { placeholder: "選択してください", required: false, options });
    el.btnReturn.disabled = false;
    updateReturnRecordHint();
  }

  function updateReturnRecordHint() {
    const rid = String(el.reRecordId.value || "");
    const r = state.activeById.get(rid);
    if (!r) {
      el.reRecordHint.textContent = "";
      return;
    }
    const parts = [];
    if (r.userName) parts.push(`利用者: ${r.userName}`);
    if (r.startAt) parts.push(`開始: ${r.startAt}`);
    if (r.plannedReturnAt) parts.push(`返却予定: ${r.plannedReturnAt}`);
    if (r.fromLocation) parts.push(`出発: ${r.fromLocation}`);
    if (r.destination) parts.push(`行先: ${r.destination}`);
    el.reRecordHint.textContent = parts.join(" / ");
  }

  async function reloadAll() {
    showLoading(true, "読み込み中…");
    try {
      await loadCars();
      await refreshStatuses();
      await refreshActiveRecords();
    } finally {
      showLoading(false);
    }
  }

  async function onCheckoutSubmit(ev) {
    ev.preventDefault();
    try {
      el.btnCheckout.disabled = true;
      showLoading(true, "送信中…");

      const userName = String(el.coUserName.value || "").trim();
      if (!userName) throw new Error("利用者名を入力してください");

      const carId = String(el.coCarId.value || "").trim();
      if (!carId) throw new Error("車両を選択してください");

      const startAtMs = datetimeLocalToMs(el.coStartAt.value);
      const plannedReturnAtMs = datetimeLocalToMs(el.coPlannedReturnAt.value);
      if (!Number.isFinite(startAtMs)) throw new Error("利用開始日時が不正です");
      if (!Number.isFinite(plannedReturnAtMs)) throw new Error("返却予定日時が不正です");

      const fromLocation = resolvePresetOther(el.coFromPreset.value, el.coFromOther.value, { required: true });
      const destPreset = String(el.coDestPreset.value || "");
      const destination = destPreset ? resolvePresetOther(destPreset, el.coDestOther.value, { required: false }) : "";
      const note = String(el.coNote.value || "").trim();

      await apiPost("checkout", {
        carId,
        userName,
        startAtMs,
        plannedReturnAtMs,
        fromLocation,
        destination,
        note,
      });

      showToast("貸出登録しました");
      el.coNote.value = "";
      initDefaultDateTimes();
      await refreshStatuses();
      await refreshActiveRecords();
    } catch (err) {
      showToast(String(err && err.message ? err.message : err));
    } finally {
      showLoading(false);
      el.btnCheckout.disabled = false;
    }
  }

  async function onReturnSubmit(ev) {
    ev.preventDefault();
    try {
      el.btnReturn.disabled = true;
      showLoading(true, "送信中…");

      const recordId = String(el.reRecordId.value || "").trim();
      if (!recordId) throw new Error("使用中の車両（利用記録）を選択してください");

      const returnAtMs = datetimeLocalToMs(el.reReturnAt.value);
      if (!Number.isFinite(returnAtMs)) throw new Error("返却日時が不正です");

      const returnLocation = resolvePresetOther(el.reReturnPreset.value, el.reReturnOther.value, { required: true });
      const note = String(el.reNote.value || "").trim();

      await apiPost("return", { recordId, returnAtMs, returnLocation, note });
      showToast("返却登録しました");
      el.reNote.value = "";
      el.reReturnAt.value = toDatetimeLocalValue(new Date());
      await refreshStatuses();
      await refreshActiveRecords();
    } catch (err) {
      showToast(String(err && err.message ? err.message : err));
    } finally {
      showLoading(false);
      el.btnReturn.disabled = false;
    }
  }

  function bindEvents() {
    el.btnRefresh.addEventListener("click", () => reloadAll().catch((err) => showToast(String(err && err.message ? err.message : err))));
    el.btnReloadActive.addEventListener("click", () => refreshActiveRecords().catch((err) => showToast(String(err && err.message ? err.message : err))));

    el.coCarId.addEventListener("change", updateCheckoutCarHint);
    el.reRecordId.addEventListener("change", updateReturnRecordHint);

    el.checkoutForm.addEventListener("submit", onCheckoutSubmit);
    el.returnForm.addEventListener("submit", onReturnSubmit);
  }

  async function init() {
    initTabs();
    populateLocationPresets();
    initDefaultDateTimes();
    bindEvents();

    if (!getGasUrl()) {
      el.statusMeta.textContent = "GAS URL 未設定（js/config.js を編集してください）";
      renderStatusList([]);
      return;
    }

    await reloadAll();
  }

  init().catch((err) => showToast(String(err && err.message ? err.message : err)));
})();

