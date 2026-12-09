// The page's own menu, automatic messages and broadcasts (bot.js keeps the settings and the
// save bar). The menu and the automatic messages are drafts saved with «Сохранить»; a
// broadcast starts with its own button.
"use strict";

window.X = (() => {
  const { $, el, rpc, failText, showError, toast, ago } = K;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const styleNames = { "": "Обычный", primary: "Синий", success: "Зелёный", danger: "Красный" };
  const newID = () => Math.random().toString(36).slice(2, 10).replace(/[^a-z0-9]/g, "x");

  let view = null;
  let menuSaved = null, menu = null;
  let autoSaved = null, auto = null;
  let bc = null; // the broadcasts' last status
  let onChange = () => {};
  let msg = { text: "", photo: "", rows: [] }; // the broadcast being written
  let audience = "all";
  const openPanels = new Set(), openHooks = new Set();
  let openScreens = new Set(), openRules = new Set();

  const doing = (k) => (view.doings || []).find((d) => d.key === k);

  // ask turns btn into a question with «Да» and «Отмена» in its place: the admin panel's frame
  // is sandboxed without dialogs, so confirm() would answer no by itself.
  function ask(btn, question, yes, yesLabel = "Да") {
    const box = el("span", { class: "ask" }, el("span", { class: "ask-q", text: question }),
      el("button", { type: "button", class: "small-btn danger", text: yesLabel, onclick: () => { box.replaceWith(btn); yes(); } }),
      el("button", { type: "button", class: "small-btn", text: "Отмена", onclick: () => box.replaceWith(btn) }));
    btn.replaceWith(box);
  }

  // ---- the buttons' editor, shared by the menu's sections and the messages ----

  // rowsEditor edits rows of buttons in place; screens are the menu's sections to point at.
  function rowsEditor(rows, changed, opts = {}) {
    const box = el("div", { class: "rows" });
    const draw = () => {
      box.replaceChildren();
      if (!rows.length) box.append(el("p", { class: "empty small", text: "Кнопок нет." }));
      rows.forEach((row, ri) => {
        const line = el("div", { class: "btn-row" });
        row.forEach((b, bi) => line.append(buttonEditor(b, () => { changed(); }, () => {
          row.splice(bi, 1);
          if (!row.length) rows.splice(ri, 1);
          draw(); changed();
        })));
        const tools = el("div", { class: "row-tools" },
          row.length < 3 ? el("button", { type: "button", class: "small-btn", text: "+ в ряд", onclick: () => { row.push(blank()); draw(); changed(); } }) : null,
          ri > 0 ? el("button", { type: "button", class: "small-btn", title: "Ряд выше", text: "↑", onclick: () => { rows.splice(ri - 1, 0, rows.splice(ri, 1)[0]); draw(); changed(); } }) : null,
          ri < rows.length - 1 ? el("button", { type: "button", class: "small-btn", title: "Ряд ниже", text: "↓", onclick: () => { rows.splice(ri + 1, 0, rows.splice(ri, 1)[0]); draw(); changed(); } }) : null);
        box.append(el("div", { class: "btn-line" }, line, tools));
      });
      if (rows.length < 10) box.append(el("button", { type: "button", class: "small-btn add", text: "+ Ряд кнопок", onclick: () => { rows.push([blank()]); draw(); changed(); } }));
    };
    const blank = () => ({ label: "", do: opts.firstDo || "menu" });
    draw();
    return box;
  }

  function buttonEditor(b, changed, remove) {
    const label = el("input", { type: "text", maxlength: "40", placeholder: "Надпись", value: b.label || "", "aria-label": "Надпись кнопки" });
    const what = el("select", { "aria-label": "Что делает кнопка" });
    for (const d of view.doings) what.append(el("option", { value: d.key, text: d.name }));
    what.value = b.do || "menu";
    const to = el("select", { "aria-label": "Какой раздел открыть" });
    const fillTo = () => {
      to.replaceChildren(el("option", { value: "", text: "— раздел —" }));
      for (const s of (menu && menu.screens) || []) to.append(el("option", { value: s.id, text: s.name || s.id }));
      to.value = b.to || "";
    };
    fillTo();
    const url = el("input", { type: "text", spellcheck: "false", placeholder: "https://…", value: b.url || "", "aria-label": "Адрес ссылки" });
    const style = el("select", { "aria-label": "Цвет кнопки" });
    for (const s of view.styles) style.append(el("option", { value: s, text: styleNames[s] || s }));
    style.value = b.style || "";
    const icon = el("input", { type: "text", inputmode: "numeric", spellcheck: "false", placeholder: "ID эмодзи", value: b.icon || "", "aria-label": "Иконка: ID своего эмодзи" });
    const status = el("select", { "aria-label": "Условие по статусу" });
    for (const [value, text] of [
      ["", "Любой статус"],
      ["none", "Без подписки"],
      ["active", "Действующая"],
      ["expired", "Истёкшая"],
      ["disabled", "Отключена"],
    ])
      status.append(el("option", { value, text }));
    status.value = b.status || "";
    const tariff = el("select", { multiple: true, "aria-label": "Условие по тарифу" });
    for (const name of new Set([...(view.tariffs || []), ...(b.tariffs || [])])) {
      const o = el("option", { value: name, text: name });
      o.selected = (b.tariffs || []).includes(name);
      tariff.append(o);
    }

    const hint = el("small", { class: "muted" });
    const sync = (notify=true) => {
      b.label = label.value; b.do = what.value;
      const set = (k, v) => { if (v) b[k] = v; else delete b[k]; };
      set("status", status.value);
      const tariffs=[...tariff.selectedOptions].map(o=>o.value);
      if (tariffs.length) b.tariffs=tariffs; else delete b.tariffs;
      set("style", style.value);
      set("icon", icon.value.trim());
      set("to", b.do === "screen" ? to.value : "");
      set("url", b.do === "url" ? url.value.trim() : "");
      to.hidden = b.do !== "screen";
      url.hidden = b.do !== "url";
      const d = doing(b.do);
      hint.textContent = d ? d.hint + (d.sub ? " · только с подпиской" : "") : "";
      label.classList.toggle("invalid", !b.label.trim());
      to.classList.toggle("invalid", b.do === "screen" && !b.to);
      url.classList.toggle("invalid", b.do === "url" && b.url !== "{link}" && !/^(https|tg):\/\/\S+$/.test(b.url || ""));
      icon.classList.toggle("invalid", !!b.icon && !/^\d{5,32}$/.test(b.icon));
      if(notify) changed();
    };
    for (const n of [label, url, icon]) n.addEventListener("input", sync);
    for (const n of [what, to, style, status, tariff]) n.addEventListener("change", sync);
    to.addEventListener("focus", () => { const v = to.value; fillTo(); to.value = v; });
    const card = el("div", { class: "btn-edit" },
      el("div", { class: "btn-main" }, label, el("button", { type: "button", class: "small-btn x", title: "Убрать кнопку", text: "×", onclick: remove })),
      what, to, url, status, tariff.length ? el("label", {}, "Тарифы (пусто — все)", tariff) : null,
      el("div", { class: "btn-look" }, style, icon),
      hint);
    // Set the visibility without counting it as an edit.
    sync(false);
    return card;
  }

  // ---- the preview: the message as Telegram shows it, roughly ----

  function mdPreview(text) {
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return esc(text)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/__(.+?)__/g, "<i>$1</i>")
      .replace(/`(.+?)`/g, "<code>$1</code>")
      .replace(/\{([a-z_]+)\}/g, '<span class="var">{$1}</span>');
  }

  function preview(text, rows, photo, extra) {
    const bubble = el("div", { class: "tg-bubble" });
    if (photo) bubble.append(el("div", { class: "tg-photo", text: mediaNames[photo.kind] || "Фото" }));
    const body = el("div", { class: "tg-text" });
    body.innerHTML = mdPreview(text || "") || '<span class="muted">Текст не задан</span>';
    bubble.append(body);
    const kb = el("div", { class: "tg-kb" });
    for (const r of [...rows, ...(extra || [])]) {
      const line = el("div", { class: "tg-kb-row" });
      for (const b of r) {
        const d = doing(b.do);
        line.append(el("span", { class: "tg-btn " + (b.style || ""), title: d ? d.name : "" },
          b.icon ? el("span", { class: "tg-icon", text: "◆" }) : null, b.label || "…"));
      }
      if (line.childElementCount) kb.append(line);
    }
    return el("div", { class: "tg" }, bubble, kb.childElementCount ? kb : null);
  }

  // varsHint lists the variables; own is a message's own list ("{name} {tariff} …").
  function varsHint(own) {
    const hints = Object.fromEntries((view.vars || []).map((v) => [v.key, v.hint]));
    Object.assign(hints, { amount: "сумма оплаты", link: "ссылка подписки", traffic: "трафик", left: "осталось трафика", package: "пакет" });
    const list = own ? own.split(/\s+/).filter(Boolean).map((x) => x.replace(/[{}]/g, "")) : (view.vars || []).map((v) => v.key);
    return el("small", { class: "muted" }, "Разметка: **жирный**, __курсив__, `код`. Переменные: ",
      ...list.flatMap((k, i) => [i ? ", " : "", el("span", { class: "code", text: "{" + k + "}" }), hints[k] ? " " + hints[k] : ""]));
  }

  const mediaNames={photo:"Фото",video:"Видео",animation:"GIF",document:"Документ"};
  function attachment(m) {
    return m.media || (m.photo ? { kind: "photo", source: m.photo } : null);
  }
  function mediaEditor(m, changed) {
    const current = attachment(m);
    const kind = el("select", { "aria-label": "Тип вложения" }, el("option", { value: "", text: "Без вложения" }));
    for (const [value, text] of Object.entries(mediaNames)) kind.append(el("option", { value, text }));
    kind.value = current?.kind || "";
    const source = el("input", {
      type: "text",
      "aria-label": "Источник вложения",
      value: current?.source || "",
      placeholder: "https://… или file_id Telegram",
    });
    source.hidden = !kind.value;
    const sync = () => {
      source.hidden = !kind.value;
      delete m.photo;
      if (kind.value) m.media = { kind: kind.value, source: source.value.trim() };
      else delete m.media;
      changed();
    };
    kind.onchange = sync;
    source.oninput = sync;
    return el(
      "div",
      { class: "field" },
      el("label", { text: "Вложение" }),
      kind,
      source,
      el("small", {
        text: "Подпись до 1000 символов. Для документов любого формата используйте file_id этого бота.",
      }),
    );
  }

  // messageEditor edits m (text, picture, buttons) with a preview and «Отправить себе».
  function messageEditor(m, changed, vars) {
    const text = el("textarea", { rows: "5", spellcheck: "false", placeholder: "Текст сообщения" });
    text.value = m.text || "";
    const pv = el("div", { class: "pv" });
    const count = el("small", { class: "muted" });
    const redraw = () => {
      pv.replaceChildren(preview(m.text, m.rows || [], attachment(m)));
      const n = (m.text || "").length, max = attachment(m) ? 1000 : 4000;
      count.textContent = n + " / " + max;
      count.classList.toggle("bad-text", n > max);
    };
    const edit = () => { redraw(); changed(); };
    text.addEventListener("input", () => { m.text = text.value; edit(); });
    m.rows = m.rows || [];
    const test = el("button", { type: "button", class: "small-btn", text: "Отправить себе" });
    const testState = el("small", { class: "muted" });
    test.addEventListener("click", async () => {
      const chat = Number(K.testChat());
      if (!chat) { testState.textContent = "Укажите свой Telegram ID во вкладке «Рассылка»."; return; }
      test.disabled = true; testState.textContent = "Отправляю…";
      const r = await rpc("POST", "/test", { chat, message: m }, 40000);
      test.disabled = false;
      testState.textContent = r.status === 200 ? "Отправлено, проверьте Telegram." : failText(r);
    });
    redraw();
    return el("div", { class: "msg-edit" },
      el("div", { class: "msg-fields" },
        el("div", { class: "field" }, el("label", { text: "Текст" }), text, el("div", { class: "row between wrap" }, varsHint(vars), count)),
        mediaEditor(m,edit),
        el("div", { class: "field" }, el("label", { text: "Кнопки" }), rowsEditor(m.rows, edit)),
        el("div", { class: "row wrap" }, test, testState)),
      el("div", { class: "msg-pv" }, el("div", { class: "muted small", text: "Как увидит подписчик" }), pv));
  }

  // ---- the counts ----

  function countText(key) {
    const c = (view.stats || {})[key];
    if (!c || (!c.sent && !c.presses)) return "";
    return "отправлено " + c.sent + (c.presses ? " · нажали кнопки " + c.presses : "");
  }

  // ---- the menu ----

  function screenName(id) {
    const s = menu.screens.find((x) => x.id === id);
    return s ? s.name || s.id : id;
  }

  const screenTemplates = {
    connect: "connect.screen",
    sub: "sub.screen",
    devices: "devices.screen",
    renew: "shop.list",
  };
  let draftSettings;
  const panelField = (label, input) =>
    el("label", { class: "field" }, el("span", { class: "muted small", text: label }), input);

  function switchField(label, checked, onChange) {
    const input = el("input", { type: "checkbox" });
    input.checked = !!checked;
    input.onchange = () => onChange(input.checked);
    return el("label", { class: "switch" }, input, el("span", { text: label }));
  }

  function panelPatch(id, key, value) {
    const patch = { ...menu.panel?.[id] };
    if (value === undefined) delete patch[key];
    else patch[key] = value;
    menu.panel ||= {};
    if (Object.keys(patch).length) menu.panel[id] = patch;
    else delete menu.panel[id];
    if (!Object.keys(menu.panel).length) delete menu.panel;
  }

  function previewColumn(content) {
    return el(
      "div",
      { class: "msg-pv panel-preview" },
      el("small", { class: "muted", text: "Предпросмотр · пример" }),
      content,
    );
  }

  function renderPanelMenu() {
    const box = $("panel-menu"),
      home = $("panel-home");
    box.replaceChildren();
    home.replaceChildren();
    const layout = view.panel_layout;
    if (!view.panel_menu || !layout) {
      home.append(
        el("p", {
          class: "empty",
          text: view.sdk_ready
            ? "Панель не вернула меню. Проверьте подключение в настройках."
            : "Меню панели появится после подключения API.",
        }),
      );
      return;
    }
    if (layout.offline) {
      home.append(
        el("p", {
          class: "hint",
          text: "Сейчас показано исходное меню mikan. Подключите API, чтобы увидеть страницы и кнопки вашей панели.",
        }),
      );
    }
    const homePreview = el("div", { class: "pv" });
    const originals = view.panel_menu;
    const rank = new Map((menu.panel_order || []).map((id, i) => [id, i]));
    const buttons = [...originals].sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
    const examplePlan = view.tariffs?.[0] || "Стандарт";
    const example = {
      brand: "Мой сервис",
      name: "Моя подписка",
      state: "Действует",
      term: "ещё 14 дней",
      days: "14",
      until: "15 июня",
      traffic: "12 ГБ из 100 ГБ",
      used: "12 ГБ",
      limit: "100 ГБ",
      left: "88 ГБ",
      devices: "1 из 3",
      pools: "",
      reset: "1 июля",
      link: "https://sub.example/demo",
      tg_id: "123456789",
      first_name: "Алексей",
      list: "1. Смартфон · Android",
      note: "Вы можете отвязать устройство.",
      wait: "",
      tariffs: examplePlan + " · 30 дней",
      устройство: "Смартфон",
      тариф: examplePlan,
      цена: "199 ₽",
    };
    const sample = (value, title) =>
      (value || "")
        .split("\n")
        .filter((line) => !/\{(?:pools|wait)\}/.test(line))
        .join("\n")
        .replace(/\{([^{}]+)\}/g, (match, key) => (key === "title" ? title : (example[key] ?? match)));
    const cards = new Map();
    const open = (id) => {
      const card = cards.get(id);
      if (!card) return;
      card.open = true;
      card.querySelector("summary").focus();
      card.scrollIntoView({ block: "start" });
    };
    const homeText = el("textarea", { rows: 5, "aria-label": "Текст главного меню" });
    homeText.value = menu.home_text || layout.home;
    const redrawHome = () => {
      const rows = [];
      const about = draftSettings().about;
      const moved = new Set(about?.on ? (about.items || []).map((x) => x.id) : []);
      let placed = false;
      const placeAbout = () => {
        rows.push([{ id: "@about", label: about.label || "ℹ️ О сервисе" }]);
        placed = true;
      };
      for (const original of buttons) {
        const b = { ...original, ...menu.panel?.[original.id] };
        if (moved.has(b.id)) {
          if (!placed && !about.with_support) placeAbout();
          continue;
        }
        if (!b.on || (b.action === "support" && !(b.url || layout.support)) || (b.action === "app" && !layout.app))
          continue;
        let sameRow = b.row;
        if (about?.on && about.with_support && !placed && b.action === "support") {
          placeAbout();
          sameRow = true;
        }
        if (!sameRow || !rows.length || rows.at(-1).length >= 3) rows.push([]);
        rows.at(-1).push(b);
      }
      if (about?.on && !placed) placeAbout();
      if (layout.promo) rows.push([{ label: layout.promo_label }]);
      const fragment = preview(sample(menu.home_text || layout.home, ""), rows);
      const targets = fragment.querySelectorAll(".tg-btn");
      rows.flat().forEach((item, index) => {
        if (!item.id) return;
        const btn = el("button", {
          type: "button",
          class: "tg-btn",
          text: item.label,
          onclick: () => {
            if (item.id === "@about") document.querySelector('[data-tab="about"]').click();
            else open(item.id);
          },
        });
        targets[index].replaceWith(btn);
      });
      homePreview.replaceChildren(fragment);
    };
    homeText.oninput = () => {
      if (!homeText.value.trim() || homeText.value === layout.home) delete menu.home_text;
      else menu.home_text = homeText.value;
      redrawHome();
      changed();
    };
    home.append(
      el(
        "div",
        { class: "msg-edit" },
        el(
          "div",
          { class: "msg-fields" },
          panelField("Текст главного меню", homeText),
          el("button", {
            type: "button",
            class: "small-btn align-start",
            text: "Вернуть текст панели",
            onclick: () => {
              homeText.value = layout.home;
              homeText.oninput();
            },
          }),
          el("small", {
            class: "muted",
            text: "Кнопки выбора подписки и бесплатного тарифа появляются по условиям аккаунта.",
          }),
        ),
        previewColumn(homePreview),
      ),
    );
    for (const [position, original] of buttons.entries()) {
      const id = original.id,
        action = original.action;
      const patch = () => menu.panel?.[id] || {};
      const current = () => ({ ...original, ...patch() });
      const card = el("details", { class: "card" });
      cards.set(id, card);
      card.open = openPanels.has(id);
      card.ontoggle = () => (card.open ? openPanels.add(id) : openPanels.delete(id));
      const title = el("h3", { text: current().label });
      card.append(el("summary", {}, title));
      const fields = el("div", { class: "msg-fields" });
      const pv = el("div", { class: "pv" });
      const native = layout.native?.[action] || [];
      const template = (view.texts || []).find((t) => t.key === screenTemplates[action]);
      const isLink = ["url", "app", "support"].includes(action);
      const url = () => current().url || (action === "support" ? layout.support : "");
      const screenText = () =>
        template ? draftSettings().texts?.[template.key] || template.base : current().text || "";
      const rows = clone(patch().rows || []);
      let noOffers = false;
      const redraw = () => {
        title.textContent = current().label;
        if (isLink) {
          pv.replaceChildren(
            preview(action === "app" ? "Открывается Mini App панели" : url() || "Адрес не задан", [
              [{ label: current().label }],
            ]),
          );
        } else {
          const nativeRows = [],
            back = [];
          for (const control of native) {
            const edit = patch().native?.[control.key] || {};
            if (
              edit.hidden ||
              (noOffers && control.key === "tariff") ||
              (control.key === "app" && !layout.app) ||
              (control.key === "support" &&
                !layout.support &&
                !buttons.some((b) => b.action === "support" && menu.panel?.[b.id]?.url))
            )
              continue;
            const label = sample(edit.label ? edit.label.replaceAll("{label}", control.label) : control.label, "");
            (control.key === "back" ? back : nativeRows).push([{ label, style: edit.style, icon: edit.icon }]);
          }
          const text = noOffers ? current().text || layout.renew : screenText();
          pv.replaceChildren(
            preview(sample(text, action === "renew" ? "Продление подписки «Моя подписка»" : current().label), [
              ...nativeRows,
              ...rows,
              ...back,
            ]),
          );
        }
      };
      const save = (key, value, baseline = original[key]) => {
        panelPatch(id, key, value === baseline ? undefined : value);
        redraw();
        redrawHome();
        changed();
      };
      const labelInput = el("input", { type: "text", maxlength: 40, value: current().label });
      labelInput.oninput = () => save("label", labelInput.value);
      fields.append(
        panelField("Надпись в главном меню", labelInput),
        el(
          "div",
          { class: "row wrap" },
          switchField("Показывать кнопку", current().on, (v) => save("on", v)),
          switchField("В ряду с предыдущей", current().row, (v) => save("row", v, !!original.row)),
        ),
      );
      const move = (delta) => {
        const ids = buttons.map((b) => b.id);
        ids.splice(position + delta, 0, ids.splice(position, 1)[0]);
        if (ids.every((key, index) => originals[index].id === key)) delete menu.panel_order;
        else menu.panel_order = ids;
        openPanels.add(id);
        renderPanelMenu();
        changed();
      };
      fields.append(
        el(
          "div",
          { class: "row wrap" },
          el("small", { class: "muted", text: "Порядок в меню" }),
          el("button", {
            type: "button",
            class: "small-btn",
            text: "Выше",
            disabled: position === 0,
            onclick: () => move(-1),
          }),
          el("button", {
            type: "button",
            class: "small-btn",
            text: "Ниже",
            disabled: position === buttons.length - 1,
            onclick: () => move(1),
          }),
        ),
      );
      if (isLink) {
        if (action !== "app") {
          const base = original.url || (action === "support" ? layout.support : "");
          const input = el("input", { type: "text", spellcheck: "false", value: url() });
          input.oninput = () => save("url", input.value.trim() || base, base);
          fields.append(panelField("Адрес ссылки", input));
        }
      } else {
        const text = el("textarea", { rows: 6, "aria-label": "Текст экрана" });
        text.value = screenText();
        if (action === "renew") {
          const variant = el(
            "select",
            {},
            el("option", { value: "sale", text: "Тарифы доступны" }),
            el("option", { value: "empty", text: "Нет тарифов для продажи" }),
          );
          variant.onchange = () => {
            noOffers = variant.value === "empty";
            text.value = noOffers ? current().text || layout.renew : screenText();
            redraw();
          };
          fields.append(panelField("Вариант экрана", variant));
        }
        text.oninput = () => {
          if (template && !noOffers) {
            draftSettings().texts ||= {};
            if (!text.value.trim() || text.value === template.base) delete draftSettings().texts[template.key];
            else draftSettings().texts[template.key] = text.value;
            redraw();
            changed();
          } else {
            const base = noOffers ? layout.renew : original.text || "";
            save("text", noOffers && !text.value.trim() ? base : text.value, base);
          }
        };
        fields.append(panelField("Текст экрана", text));
        if (native.length) {
          fields.append(el("h3", { text: "Кнопки экрана" }));
          const controls = el("div", { class: "panel-fields" });
          for (const control of native) {
            const key = control.key,
              edit = patch().native?.[key] || {};
            const update = (property, value) => {
              const all = { ...patch().native },
                item = { ...all[key] };
              if (value) item[property] = value;
              else delete item[property];
              if (Object.keys(item).length) all[key] = item;
              else delete all[key];
              save("native", Object.keys(all).length ? all : undefined);
            };
            const input = el("input", {
              type: "text",
              maxlength: 40,
              value: edit.label || "",
              placeholder: control.label,
            });
            input.oninput = () => update("label", input.value === control.label ? "" : input.value);
            const style = el("select", { "aria-label": "Цвет кнопки" });
            for (const [value, name] of Object.entries(styleNames))
              style.append(el("option", { value, text: name }));
            style.value = edit.style || "";
            style.onchange = () => update("style", style.value);
            const icon = el("input", {
              type: "text",
              inputmode: "numeric",
              placeholder: "ID эмодзи",
              value: edit.icon || "",
              "aria-label": "ID эмодзи кнопки",
            });
            icon.oninput = () => update("icon", icon.value.trim());
            controls.append(
              el(
                "div",
                { class: "native-button" },
                switchField(control.label, !edit.hidden, (v) => update("hidden", !v)),
                panelField("Надпись кнопки", input),
                el("div", { class: "btn-look" }, style, icon),
              ),
            );
          }
          fields.append(
            controls,
            el("small", {
              class: "muted",
              text: "Доступность действий зависит от подписки. Для динамической надписи используйте {label}.",
            }),
          );
        }
        fields.append(
          el("h3", { text: "Дополнительные кнопки" }),
          rowsEditor(rows, () => save("rows", rows.length ? rows : undefined)),
        );
      }
      fields.append(
        el("button", {
          type: "button",
          class: "small-btn align-start",
          text: "Сбросить изменения экрана",
          onclick: () => {
            if (menu.panel) {
              delete menu.panel[id];
              if (!Object.keys(menu.panel).length) delete menu.panel;
            }
            if (template && draftSettings().texts) delete draftSettings().texts[template.key];
            renderPanelMenu();
            changed();
          },
        }),
      );
      card.append(el("div", { class: "msg-edit" }, fields, previewColumn(pv)));
      box.append(card);
      redraw();
    }
    redrawHome();
  }

  function renderMenu() {
    $("menu-on").checked = !!menu.on;
    const fill = (sel, val, none) => {
      sel.replaceChildren();
      if (none) sel.append(el("option", { value: "", text: none }));
      for (const s of menu.screens) sel.append(el("option", { value: s.id, text: s.name || s.id }));
      sel.value = val || "";
    };
    renderPanelMenu();
    fill($("menu-expired"),menu.expired,"Использовать главное меню");
    fill($("menu-main"), menu.main, "— выберите раздел —");
    fill($("menu-welcome"), menu.welcome, "Стандартный экран mikan");
    $("menu-starter").hidden = menu.screens.length > 0;
    const box = $("screens");
    box.replaceChildren();
    for (const s of menu.screens) box.append(screenCard(s));
    if (!menu.screens.length) box.append(el("p", { class: "empty", text: "Разделов пока нет. Начните с готового меню или добавьте раздел." }));
    for (const id of ["menu-on", "menu-main", "menu-welcome", "menu-expired", "screen-add", "menu-starter"]) $(id).disabled = false;
  }

  function screenCard(s) {
    const roles = [];
    if (s.id === menu.expired) roles.push("Истёкшая подписка");
    if (s.id === menu.main) roles.push("Главное меню");
    if (s.id === menu.welcome) roles.push("Первый экран");
    const det = el("details", { class: "card" });
    det.open = openScreens.has(s.id);
    det.addEventListener("toggle", () => { if (det.open) openScreens.add(s.id); else openScreens.delete(s.id); });
    const title = el("h3", { text: s.name || "Без названия" });
    det.append(el("summary", {}, title, ...roles.map((r) => el("span", { class: "pill good", text: r })), el("span", { class: "tag", text: s.id })));
    const name = el("input", { type: "text", maxlength: "60", placeholder: "Название раздела (видно только вам)", value: s.name || "" });
    const text = el("textarea", { rows: "4", spellcheck: "false" });
    text.value = s.text || "";
    text.placeholder = s.id === menu.main ? "Пусто — шапка главного меню из панели" : s.id === menu.welcome ? "Пусто — приветствие из панели" : "Текст раздела";
    const back = el("input", { type: "checkbox" });
    back.checked = !!s.back;
    const pv = el("div", { class: "pv" });
    const redraw = () => {
      const extra = s.back && s.id !== menu.main && s.id !== menu.welcome && s.id!==menu.expired ? [[{ label: "⬅️ Назад", do: "menu" }]] : [];
      pv.replaceChildren(preview(s.text || (s.id === menu.main ? "(шапка главного меню из панели)" : s.id === menu.welcome ? "(приветствие из панели)" : ""), s.rows, attachment(s), extra));
    };
    const edit = () => { redraw(); changed(); };
    name.addEventListener("input", () => { s.name = name.value; title.textContent = s.name || "Без названия"; changed(); });
    text.addEventListener("input", () => { s.text = text.value; edit(); });
    back.addEventListener("change", () => { s.back = back.checked; edit(); });
    s.rows = s.rows || [];
    redraw();
    const del = el("button", { type: "button", class: "small-btn danger", text: "Удалить раздел" });
    del.addEventListener("click", () => {
      const linksHere = (button) => button.do === "screen" && button.to === s.id;
      const panelEdits = Object.entries(menu.panel || {});
      const used = [...menu.screens, ...panelEdits.map(([, edit]) => edit)].some(
        (screen) => screen.rows?.some((row) => row.some(linksHere)),
      );
      const removeLinks = (rows) => rows.map((row) => row.filter((b) => !linksHere(b))).filter((row) => row.length);
      ask(del, "Удалить раздел?" + (used ? " На него ведут кнопки — они пропадут." : ""), () => {
        menu.screens = menu.screens.filter((x) => x !== s);
        for (const screen of menu.screens) screen.rows = removeLinks(screen.rows || []);
        for (const [id, edit] of panelEdits) {
          if (!edit.rows) continue;
          const rows = removeLinks(edit.rows);
          panelPatch(id, "rows", rows.length ? rows : undefined);
        }
        if(menu.expired===s.id) delete menu.expired;
        if (menu.main === s.id) menu.main = "";
        if (menu.welcome === s.id) menu.welcome = "";
        renderMenu(); changed();
      }, "Удалить");
    });
    det.append(el("div", { class: "msg-edit" },
      el("div", { class: "msg-fields" },
        el("div", { class: "field" }, el("label", { text: "Название" }), name),
        el("div", { class: "field" }, el("label", { text: "Текст" }), text, varsHint()),
        mediaEditor(s,edit),
        el("label", { class: "switch" }, back, el("span", { text: "Кнопка «Назад» внизу раздела (кроме стартовых экранов)" })),
        el("div", { class: "field" }, el("label", { text: "Кнопки" }), rowsEditor(s.rows, edit, { firstDo: "screen" })),
        el("div", { class: "row wrap" }, del)),
      el("div", { class: "msg-pv" }, el("div", { class: "muted small", text: "Как увидит подписчик" }), pv)));
    return det;
  }

  // starter is a menu to begin with: mikan's main menu, a first screen and a help section.
  function starter() {
    const B = (label, d, extra) => Object.assign({ label, do: d }, extra || {});
    return {
      on: false, main: "main", welcome: "hello", saved: 0,
      screens: [
        { id: "main", name: "Главное меню", text: "", back: false, rows: [
          [B("📊 Подписка", "sub"), B("📱 Устройства", "devices")],
          [B("🔌 Подключить устройство", "connect")],
          [B("💳 Продлить", "renew"), B("💬 Поддержка", "support")],
          [B("📚 Инструкции", "screen", { to: "help" })],
          [B("🌐 Страница подписки", "app")]] },
        { id: "hello", name: "Первый экран", text: "", back: false, rows: [
          [B("🎁 Пробный период", "trial")],
          [B("💳 Купить подписку", "buy")],
          [B("📚 Инструкции", "screen", { to: "help" }), B("💬 Поддержка", "support")]] },
        { id: "help", name: "Инструкции", text: "**Как подключиться**\n\nВыберите своё устройство:", back: true, rows: [
          [B("📱 iPhone", "url", { url: "https://example.com/ios" }), B("🤖 Android", "url", { url: "https://example.com/android" })],
          [B("💻 Компьютер", "url", { url: "https://example.com/pc" })]] },
      ],
    };
  }

  // ---- the automatic messages ----

  const units = [["1", "минут"], ["60", "часов"], ["1440", "дней"]];
  function delayParts(min) {
    if (!min) return [0, "60"];
    for (const [k] of [...units].reverse()) if (min % Number(k) === 0) return [min / Number(k), k];
    return [min, "1"];
  }
  function delayText(min, trigger) {
    if (!min) return trigger === "before_end" ? "в момент окончания" : trigger === "after_end" ? "сразу после конца" : "сразу";
    const [n, u] = delayParts(min);
    const t = n + " " + units.find((x) => x[0] === u)[1].replace("минут", "мин").replace("часов", "ч").replace("дней", "дн");
    return trigger === "before_end" ? "за " + t + " до конца" : trigger === "after_end" ? "через " + t + " после конца" : "через " + t;
  }

  const hookNames = {
    "payment.paid": "Оплата прошла",
    "payment.refunded": "Возврат оплаты",
    "user.created": "Создана подписка",
    "user.granted": "Начислены дни или трафик",
    "user.expiring": "Скоро закончится подписка",
    "user.expired": "Подписка истекла",
    "user.started": "Начался срок подписки",
    "user.switched": "Вступил в силу следующий тариф",
    "user.removed": "Удалена неактивная подписка",
    "traffic.90": "Израсходовано 90% трафика",
    "traffic.100": "Трафик исчерпан",
    "trial.started": "Начался пробный период",
    "trial.not_given": "Пробный период не выдан",
    "device.bound": "Привязано устройство",
    "device.unbound": "Отвязано устройство",
    "node.down": "Узел недоступен",
    "node.up": "Узел снова доступен",
    "balance.topup": "Рассмотрена заявка на пополнение баланса",
  };

  function renderHooks() {
    const box = $("hooks");
    box.replaceChildren();
    for (const type of view.hook_types || []) {
      const rule = auto.hooks?.[type];
      const card = el("details", { class: "card" });
      const title = el("h3", {}, hookNames[type] || type, " ", el("small", {class: "muted", text: type}));
      const summary = el("summary", {}, title, rule?.on ? "Включено" : "Выключено");
      card.append(summary);
      const enabled = el("input", { type: "checkbox" });
      enabled.checked = !!rule?.on;
      const chat = el("input", {
        type: "text",
        inputmode: "text",
        placeholder: "ID чата или пусто для подписчика",
        value: rule?.chat || "",
      });
      const draft = rule || { on: false, message: { text: "", rows: [] } };
      const sync = () => {
        draft.on = enabled.checked;
        const id = chat.value.trim();
        const valid = /^-?[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
        if (id) draft.chat = valid ? Number(id) : id;
        else delete draft.chat;
        chat.classList.toggle("invalid", !!id && !valid);
        (auto.hooks ||= {})[type] = draft;
        summary.lastChild.textContent = enabled.checked ? "Включено" : "Выключено";
        changed();
      };
      enabled.onchange = sync;
      chat.oninput = sync;
      card.append(
        el("label", { class: "switch" }, enabled, "Отправлять сообщение"),
        el("label", { class: "field" }, "Получатель", chat),
      );
      // Create the editor lazily so merely visiting the tab never creates a rule.
      let mounted = false;
      card.open = openHooks.has(type);
      card.addEventListener("toggle", () => {
        if (card.open) openHooks.add(type);
        else openHooks.delete(type);
        if (card.open && !mounted) {
          mounted = true;
          card.append(
            messageEditor(draft.message, sync, "{event} {event_id} {user_id} {tg_id} {brand} {first_name}"),
          );
          card.append(
            el("p", {
              class: "hint",
              text: "Поля события доступны как {data_имя}, например {data_tariff_name} и {data_currency}.",
            }),
          );
          card.append(
            el("button", {
              type: "button",
              text: "Удалить реакцию",
              onclick: () => {
                if (auto.hooks) {
                  delete auto.hooks[type];
                  if (!Object.keys(auto.hooks).length) delete auto.hooks;
                }
                renderHooks();
                changed();
              },
            }),
          );
        }
      });
      box.append(card);
    }
  }

  function renderAuto() {
    renderHooks();
    const bx = $("builtins");
    bx.replaceChildren();
    let group = "";
    for (const m of view.builtins || []) {
      if (m.group !== group) {
        group = m.group;
        bx.append(el("div", { class: "icon-group", text: group }));
      }
      bx.append(builtinCard(m));
    }
    const box = $("rules");
    box.replaceChildren();
    for (const r of auto.rules) box.append(ruleCard(r));
    if (!auto.rules.length) box.append(el("p", { class: "empty", text: "Своих автосообщений нет." }));
    $("rule-add").disabled = false;
  }

  // builtinCard is one of the bot's own messages: the standard one, the admin's, or none.
  function builtinCard(m) {
    const cur = () => (auto.builtin || {})[m.key] || { mode: "" };
    const det = el("details", { class: "card" });
    det.open = openRules.has("m." + m.key);
    det.addEventListener("toggle", () => { if (det.open) openRules.add("m." + m.key); else openRules.delete("m." + m.key); });
    const modeName = { "": "стандартное", own: "своё", off: "не отправляется" };
    const badge = el("span", { class: "pill" });
    const drawBadge = () => {
      const mode = cur().mode || "";
      badge.textContent = modeName[mode];
      badge.className = "pill" + (mode === "own" ? " good" : mode === "off" ? " warn" : "");
    };
    drawBadge();
    det.append(el("summary", {}, el("h3", { text: m.name }), badge, el("span", { class: "muted small", text: countText("m." + m.key) })));
    const sel = el("select", { "aria-label": "Какое сообщение" });
    for (const [k, n] of [["", "Стандартное"], ["own", "Своё"], ["off", "Не отправлять"]]) sel.append(el("option", { value: k, text: n }));
    sel.value = cur().mode || "";
    const body = el("div", { class: "rule-body" });
    const draw = () => {
      body.replaceChildren();
      const mode = cur().mode || "";
      if (m.panel) {
        const on = (view.panel_notify || {})[m.key];
        body.append(el("div", { class: "check " + (on ? "good" : "warn") + " small", text: on
          ? "Панель присылает это событие: оно включено в «Настроить → Напоминания клиентам»."
          : "В «Настроить → Напоминания клиентам» это напоминание выключено: панель о нём не сообщает, сообщение не придёт ни стандартное, ни своё." +
            ({ expire_3d: " Свой срок можно задать ниже, в своих автосообщениях («До конца подписки»).", expire_1d: " Свой срок можно задать ниже, в своих автосообщениях («До конца подписки»).", expired: " Своё можно задать ниже, в своих автосообщениях («После конца подписки»)." }[m.key] || "") }));
      }
      if (mode === "") {
        body.append(el("div", { class: "field" }, el("label", { text: "Стандартный текст" }),
          el("div", { class: "std-text", text: ((view.builtin_defaults || {})[m.key] || "").replace(/\*\*/g, "") })));
      } else if (mode === "off") {
        body.append(el("p", { class: "muted small", text: "Это сообщение не отправляется вовсе." }));
      } else {
        const b = auto.builtin[m.key];
        b.message = b.message || { text: "", rows: [] };
        body.append(messageEditor(b.message, changed, m.vars));
      }
    };
    sel.addEventListener("change", () => {
      if (sel.value) {
        auto.builtin = auto.builtin || {};
        const was = auto.builtin[m.key];
        auto.builtin[m.key] = { mode: sel.value, message: (was && was.message) || { text: "", rows: [] } };
      } else if (auto.builtin) {
        delete auto.builtin[m.key];
        if (!Object.keys(auto.builtin).length) delete auto.builtin;
      }
      drawBadge(); draw(); changed();
    });
    draw();
    det.append(el("div", { class: "rule-body" },
      el("div", { class: "field narrow" }, el("label", { text: m.hint }), sel), body));
    return det;
  }

  function ruleCard(r) {
    const trig = (k) => (view.triggers || []).find((t) => t.key === k);
    const det = el("details", { class: "card" });
    det.open = openRules.has(r.id);
    det.addEventListener("toggle", () => { if (det.open) openRules.add(r.id); else openRules.delete(r.id); });
    const on = el("input", { type: "checkbox", "aria-label": "Включено" });
    on.checked = !!r.on;
    on.addEventListener("click", (e) => e.stopPropagation());
    on.addEventListener("change", () => { r.on = on.checked; changed(); });
    const title = el("h3", { text: r.name || "Без названия" });
    const when = el("span", { class: "muted small" });
    const sum = () => { const t = trig(r.trigger); when.textContent = (t ? t.name : "?") + " · " + delayText(r.delay, r.trigger) + ((r.tariffs || []).length && t && t.sub ? " · " + r.tariffs.join(", ") : ""); };
    sum();
    det.append(el("summary", {}, el("label", { class: "switch" }, on), title, when, el("span", { class: "muted small", text: countText("r." + r.id) })));
    const name = el("input", { type: "text", maxlength: "60", placeholder: "Название (видно только вам)", value: r.name || "" });
    name.addEventListener("input", () => { r.name = name.value; title.textContent = r.name || "Без названия"; changed(); });
    const tsel = el("select");
    for (const t of view.triggers) tsel.append(el("option", { value: t.key, text: t.name }));
    tsel.value = r.trigger || "start";
    const thint = el("small", { class: "muted" });
    const [dn, du] = delayParts(r.delay || 0);
    const dnum = el("input", { type: "text", inputmode: "numeric", class: "num", value: String(dn) });
    const dunit = el("select");
    for (const [k, n] of units) dunit.append(el("option", { value: k, text: n }));
    dunit.value = du;
    const days = el("select");
    for (const [k, n] of [["0", "за 3 дня и за 1 день"], ["3", "только за 3 дня"], ["1", "только за 1 день"]]) days.append(el("option", { value: k, text: n }));
    days.value = String(r.days || 0);
    const first = el("input", { type: "checkbox" });
    first.checked = !!r.first;
    const replace = el("input", { type: "checkbox" });
    replace.checked = !!r.replace;
    const daysF = el("div", { class: "field" }, el("label", { text: "Когда напоминает панель" }), days);
    const delayLabel = el("label", { text: "Задержка" });
    const delayHint = el("small", { class: "muted", text: "0 — сразу. До 60 дней." });
    // The condition: only subscriptions of these tariffs.
    const tariffBox = el("div", { class: "tariffs" });
    for (const name of new Set([...(view.tariffs || []), ...(r.tariffs || [])])) {
      const c = el("input", { type: "checkbox" });
      c.checked = (r.tariffs || []).includes(name);
      c.addEventListener("change", () => {
        const set = new Set(r.tariffs || []);
        if (c.checked) set.add(name); else set.delete(name);
        r.tariffs = [...set];
        if (!r.tariffs.length) delete r.tariffs;
        sum();
        changed();
      });
      tariffBox.append(el("label", { class: "switch" }, c, el("span", { text: name })));
    }
    const tariffF = el("div", { class: "field" }, el("label", { text: "Только для тарифов (ничего не отмечено — для всех)" }),
      tariffBox.childElementCount ? tariffBox : el("small", { class: "muted", text: "Тарифы появятся после загрузки из панели." }));
    const panelWarn = el("div", { class: "check warn small" });
    const firstF = el("label", { class: "switch" }, first, el("span", { text: "Только после первой покупки подписки" }));
    const replF = el("label", { class: "switch" }, replace, el("span", { text: "Вместо уведомления панели (стандартное не придёт)" }));
    const needs = el("div", { class: "check warn small" });
    const sync = () => {
      r.trigger = tsel.value;
      const n = Math.max(0, Math.round(Number(dnum.value) || 0));
      r.delay = n * Number(dunit.value);
      dnum.classList.toggle("invalid", !/^\d+$/.test(dnum.value.trim()) || r.delay > 86400);
      const t = trig(r.trigger) || {};
      // Only what the trigger has: the addon keeps no empty fields, and a draft must look the same.
      const put = (k, v) => { if (v) r[k] = v; else delete r[k]; };
      put("days", r.trigger === "expiring" ? Number(days.value) : 0);
      put("first", r.trigger === "paid" && first.checked);
      put("replace", !!t.notice && replace.checked);
      thint.textContent = t.hint || "";
      delayLabel.textContent = r.trigger === "before_end" ? "За сколько до конца" : r.trigger === "after_end" ? "Через сколько после конца" : "Задержка";
      delayHint.textContent = r.trigger === "before_end" || r.trigger === "after_end" ? "До 60 дней. Бот проверяет срок по списку подписчиков панели." : "0 — сразу. До 60 дней.";
      tariffF.hidden = !t.sub;
      const pn = view.panel_notify || {};
      panelWarn.hidden = !((r.trigger === "before_end" && (pn.expire_3d || pn.expire_1d)) || (r.trigger === "after_end" && pn.expired));
      panelWarn.textContent = "В «Настроить → Напоминания клиентам» панель тоже присылает напоминание о конце подписки — выключите его там или выберите «Не отправлять» в «Сообщениях бота» выше, чтобы не приходило два сообщения.";
      daysF.hidden = r.trigger !== "expiring";
      firstF.hidden = r.trigger !== "paid";
      replF.hidden = !t.notice;
      const missing = !view.subscribers_ready;
      needs.hidden = !(missing && (r.trigger === "no_sub" || r.trigger === "before_end" || r.trigger === "after_end" || (r.delay > 0 && (r.trigger === "expired" || r.trigger === "expiring"))));
      needs.textContent = "Бот ещё загружает подписчиков. Если это сообщение остаётся, проверьте подключение SDK во вкладке «Настройки».";
      sum();
      changed();
    };
    dnum.addEventListener("input", sync);
    for (const n of [tsel, dunit, days, first, replace]) n.addEventListener("change", sync);
    sync(false);
    r.message = r.message || { text: "", rows: [] };
    const del = el("button", { type: "button", class: "small-btn danger", text: "Удалить" });
    del.addEventListener("click", () => ask(del, "Удалить автосообщение?", () => {
      auto.rules = auto.rules.filter((x) => x !== r); renderAuto(); changed();
    }, "Удалить"));
    det.append(el("div", { class: "rule-body" },
      el("div", { class: "rule-when" },
        el("div", { class: "field" }, el("label", { text: "Название" }), name),
        el("div", { class: "field" }, el("label", { text: "После чего" }), tsel, thint),
        el("div", { class: "field" }, delayLabel, el("div", { class: "row" }, dnum, dunit), delayHint),
        daysF, firstF, replF, tariffF, needs, panelWarn),
      messageEditor(r.message, changed),
      el("div", { class: "row wrap" }, del)));
    return det;
  }

  // ---- the broadcasts ----

  function renderBroadcast() {
    if (!bc) return;
    const box = $("audiences");
    box.replaceChildren();
    for (const a of view.audiences) {
      const n = bc.counts[a.key];
      const r = el("input", { type: "radio", name: "aud", value: a.key });
      r.checked = audience === a.key;
      const off = a.users && !bc.users_ok;
      r.disabled = off;
      r.addEventListener("change", () => { audience = a.key; drawStart(); });
      box.append(el("label", { class: "aud" + (off ? " off" : "") }, r,
        el("span", {}, el("b", { text: a.name }), " ", el("span", { class: "muted", text: n == null ? "" : "· " + n })),
        el("small", { class: "muted", text: off ? "идёт загрузка подписчиков, проверьте подключение SDK" : a.hint })));
    }
    const j = bc.job;
    const run = $("job");
    run.replaceChildren();
    if (j && (j.state === "running" || j.state === "scheduled")) {
      const done = j.sent + j.failed + j.blocked;
      const pct = j.total ? Math.round((done / j.total) * 100) : 0;
      run.append(el("div", { class: "card job" },
        el("div", { class: "row between wrap" },
          el("b", { text: j.state === "scheduled" ? "Запланирована на " + new Date(j.at * 1000).toLocaleString("ru-RU") : "Идёт рассылка" }),
          stopButton(j)),
        j.state === "running" ? el("div", { class: "bar" }, el("span", { style: "width:" + pct + "%" })) : null,
        el("div", { class: "muted small", text: j.state === "running" ? `Отправлено ${j.sent} из ${j.total} · заблокировали бота ${j.blocked} · не дошло ${j.failed}` : audienceName(j.audience) }),
        el("div", { class: "muted small job-text", text: (j.message.text || "").slice(0, 300) })));
    }
    const hist = $("history");
    hist.replaceChildren();
    const h = (bc.history || []).filter((x) => !j || x.id !== j.id || !(j.state === "running" || j.state === "scheduled"));
    if (!h.length) hist.append(el("p", { class: "empty small", text: "Рассылок ещё не было." }));
    for (const x of h) {
      hist.append(el("div", { class: "hist" },
        el("div", { class: "row between wrap" },
          el("b", { text: (x.state === "done" ? "✓ " : "✕ ") + audienceName(x.audience) }),
          el("span", { class: "muted small", text: ago(x.finished || x.created) })),
        el("div", { class: "muted small", text: x.state === "cancelled" && !x.started ? "отменена до начала" + (x.error ? ": " + x.error : "") :
          `отправлено ${x.sent} из ${x.total} · заблокировали ${x.blocked} · не дошло ${x.failed}` + (x.state === "cancelled" ? " · остановлена" : "") +
          (((view.stats || {})["b." + x.id] || {}).presses ? " · нажали кнопки " + view.stats["b." + x.id].presses : "") }),
        el("div", { class: "small job-text", text: x.message.text })));
    }
    drawStart();
  }

  function audienceName(k) { const a = view.audiences.find((x) => x.key === k); return a ? a.name : k; }

  function drawStart() {
    if (!$("bc-start")) return; // asked to confirm right now
    const busy = bc && bc.job && (bc.job.state === "running" || bc.job.state === "scheduled");
    const n = bc ? bc.counts[audience] : null;
    $("bc-start").disabled = busy || !n;
    $("bc-start").textContent = $("bc-when").value === "at" ? "Запланировать" : "Начать рассылку" + (n ? " (" + n + ")" : "");
    $("bc-busy").hidden = !busy;
  }

  async function loadBroadcast() {
    const r = await rpc("GET", "/broadcast", undefined, 20000);
    if (r.status !== 200) { $("bc-error").textContent = failText(r); $("bc-error").hidden = false; return; }
    $("bc-error").hidden = true;
    bc = r.body;
    renderBroadcast();
  }

  function startBroadcast() {
    const body = { audience, message: msg };
    if ($("bc-when").value === "at") {
      const t = Date.parse($("bc-at").value);
      if (!t || t < Date.now() + 60000) { $("bc-error").textContent = "Укажите время в будущем."; $("bc-error").hidden = false; return; }
      body.at = Math.round(t / 1000);
    }
    const n = bc.counts[audience];
    const what = body.at ? "Запланировать для «" + audienceName(audience) + "» (сейчас " + n + ")?" : "Отправить " + n + " получателям? Отправленное не отменить.";
    ask($("bc-start"), what, () => sendBroadcast(body), body.at ? "Да, запланировать" : "Да, отправить");
  }

  async function sendBroadcast(body) {
    $("bc-start").disabled = true;
    const r = await rpc("POST", "/broadcast", body, 60000);
    if (r.status !== 200) { $("bc-error").textContent = failText(r); $("bc-error").hidden = false; drawStart(); return; }
    $("bc-error").hidden = true;
    bc = r.body;
    renderBroadcast();
    toast();
    $("job").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function stopButton(j) {
    const btn = el("button", { type: "button", class: "small-btn danger", text: j.state === "scheduled" ? "Отменить" : "Остановить" });
    btn.addEventListener("click", () => ask(btn, j.state === "scheduled" ? "Отменить рассылку?" : "Остановить? Отправленное останется.", cancel, "Да"));
    return btn;
  }

  async function cancel() {
    const r = await rpc("POST", "/broadcast/cancel", {}, 30000);
    if (r.status !== 200) { $("bc-error").textContent = failText(r); $("bc-error").hidden = false; return; }
    bc = r.body;
    renderBroadcast();
  }

  // ---- the page's side: drafts, dirty, save ----

  const changed = () => onChange();
  // norm is a draft as the addon keeps it: an empty, zero or false field is no field (the addon
  // leaves those out), and the times of saving and of making a rule are the addon's.
  const norm = (v) => JSON.stringify(v, (key, value) => {
    // False and empty field overrides are meaningful for an existing panel button.
    if (key === "panel") return JSON.stringify(value);
    if (value === "" || value === null || value === false || value === 0 || key === "saved" || key === "created") return undefined;
    return value;
  });

  function dirty() {
    return !!menu && (norm(menu) !== norm(menuSaved) || norm(auto) !== norm(autoSaved));
  }

  function take(v, first) {
    view = v;
    $("hook-url").value = v.webhook_url || "";
    connectionState(v);
    const editingPanel = document.activeElement?.closest("#panel-home, #panel-menu");
    if (first || (!dirty() && !editingPanel)) {
      menuSaved = clone(v.menu || { on: false, main: "", welcome: "", screens: [] });
      menu = clone(menuSaved);
      autoSaved = clone(v.auto || { rules: [] });
      auto = clone(autoSaved);
      renderMenu();
      renderAuto();
    }
    const miss = (v.missing || []).map((p) => ({ "users:all": "«Все пользователи»", kv: "«Хранилище»", events: "«События»", ui: "«Страницы»" })[p] || p);
    $("perms").hidden = !miss.length;
    $("perms").textContent = miss.length ? "Аддону не хватает прав: " + miss.join(", ") + ". Проверьте раздел «Аддоны» → «Права»." : "";
    $("holder").hidden = v.holder !== false;
    const c = v.chats || {};
    $("chats-count").textContent = c.loaded ? "Бот знает " + c.total + " чатов" + (c.blocked ? ", из них " + c.blocked + " заблокировали бота" : "") + "." : "Список чатов загружается…";
    if (first) {
      $("bc-msg").replaceChildren(messageEditor(msg, () => drawStart()));
      loadBroadcast();
    }
  }

  async function save() {
    const out = [];
    if (norm(menu) !== norm(menuSaved)) {
      const r = await rpc("PUT", "/menu", menu, 20000, 2);
      if (r.status !== 200) return { ok: false, r, where: "menu" };
      out.push(r.body);
    }
    if (norm(auto) !== norm(autoSaved)) {
      const r = await rpc("PUT", "/auto", auto, 20000, 2);
      if (r.status !== 200) return { ok: false, r, where: "auto" };
      out.push(r.body);
    }
    const last = out[out.length - 1];
    if (last) {
      menuSaved = clone(last.menu); menu = clone(menuSaved);
      autoSaved = clone(last.auto); auto = clone(autoSaved);
      view = last;
      renderMenu(); renderAuto();
    }
    return { ok: true, view: last };
  }

  function revert() {
    if (!menuSaved) return;
    menu = clone(menuSaved); auto = clone(autoSaved);
    renderMenu(); renderAuto();
  }

  // ---- the controls ----

  $("menu-on").addEventListener("change", () => { menu.on = $("menu-on").checked; changed(); });
  $("menu-main").addEventListener("change", () => { menu.main = $("menu-main").value; renderMenu(); changed(); });
  $("menu-expired").addEventListener("change",()=>{menu.expired=$("menu-expired").value;renderMenu();changed()});
  $("menu-welcome").addEventListener("change", () => { menu.welcome = $("menu-welcome").value; renderMenu(); changed(); });
  $("screen-add").addEventListener("click", () => {
    const s = { id: newID(), name: "Новый раздел", text: "", back: true, rows: [] };
    menu.screens.push(s); openScreens.add(s.id); renderMenu(); changed();
  });
  $("menu-starter").addEventListener("click", () => {
    const st = starter();
    menu.screens = st.screens; menu.main = st.main; menu.welcome = st.welcome;
    delete menu.expired;
    openScreens = new Set(["main"]);
    renderMenu(); changed();
  });
  function connectionState(v) {
    $("setup-warning").hidden = !!v.sdk_ready;
    $("hooks-warning").hidden = !!v.hook_ready;
    for (const [id, ready, yes, no] of [
      ["sdk-state", v.sdk_ready, "Ключ сохранён", "Требуется ключ"],
      ["secret-state", v.hook_ready, "Секрет сохранён", "Ожидает настройки"],
    ]) {
      $(id).textContent = ready ? yes : no;
      $(id).className = "pill " + (ready ? "good" : "warn");
    }
  }

  for (const [formID, resultID, fields] of [
    ["sdk-form", "connect-result", { base: "sdk-base", key: "sdk-key" }],
    ["hook-form", "secret-result", { secret: "hook-secret" }],
  ]) {
    const form = $(formID);
    const button = form.querySelector("button");
    const submit = async () => {
      if (button.disabled || !form.reportValidity()) return;
      button.disabled = true;
      const result = $(resultID);
      result.textContent = "Проверка…";
      const body = Object.fromEntries(Object.entries(fields).map(([field, id]) => [field, $(id).value.trim()]));
      const r = await rpc("PUT", "/integration", body);
      button.disabled = false;
      result.textContent = r.status === 200 ? "Сохранено" : failText(r);
      result.classList.toggle("bad-text", r.status !== 200);
      if (r.status === 200) {
        form.reset();
        Object.assign(view, r.body);
        connectionState(view);
        window.dispatchEvent(new Event("connection-saved"));
      }
    };
    button.onclick = submit;
    form.onsubmit = (event) => {
      event.preventDefault();
      submit();
    };
    form.onkeydown = (event) => {
      if (event.key === "Enter" && event.target.tagName === "INPUT") {
        event.preventDefault();
        submit();
      }
    };
  }

  $("rule-add").addEventListener("click", () => {
    const r = { id: newID(), name: "Новое автосообщение", on: false, trigger: "start", delay: 60, message: { text: "", rows: [] } };
    auto.rules.push(r); openRules.add(r.id); renderAuto(); changed();
  });
  // The chats the panel has but does not hand to addons, pasted as Telegram ids: sent in parts.
  $("ids-text").addEventListener("input", () => {
    const n = new Set($("ids-text").value.match(/\d{5,15}/g) || []).size;
    $("ids-state").textContent = n ? "Найдено номеров: " + n : "";
  });
  $("ids-add").addEventListener("click", async () => {
    const ids = [...new Set($("ids-text").value.match(/\d{5,15}/g) || [])].map(Number).filter((x) => x > 0);
    if (!ids.length) { $("ids-state").textContent = "Номеров не нашлось."; return; }
    $("ids-add").disabled = true;
    let added = 0, last = null;
    for (let i = 0; i < ids.length; i += 5000) {
      $("ids-state").textContent = "Добавляю… " + Math.min(i + 5000, ids.length) + " из " + ids.length;
      const r = await rpc("POST", "/chats/import", { ids: ids.slice(i, i + 5000) }, 60000, 2);
      if (r.status !== 200) { $("ids-state").textContent = "Не добавилось: " + failText(r); $("ids-add").disabled = false; return; }
      added += r.body.added; last = r.body;
    }
    $("ids-add").disabled = false;
    $("ids-text").value = "";
    $("ids-state").textContent = "Готово: новых " + added + ", всего бот знает " + last.total + " чатов.";
    $("chats-count").textContent = "Бот знает " + last.total + " чатов" + (last.blocked ? ", из них " + last.blocked + " заблокировали бота" : "") + ".";
    loadBroadcast();
  });
  $("bc-when").addEventListener("change", () => { $("bc-at").hidden = $("bc-when").value !== "at"; drawStart(); });
  $("bc-start").addEventListener("click", startBroadcast);
  $("bc-refresh").addEventListener("click", loadBroadcast);
  // While a broadcast runs its progress is read every few seconds.
  setInterval(() => {
    if (!document.hidden && bc && bc.job && bc.job.state === "running") loadBroadcast();
  }, 3000);

  return { take, dirty, save, revert, renderPanel: () => { if (menu) renderPanelMenu(); }, bindSettings: (get) => { draftSettings = get; }, setOnChange: (f) => { onChange = f; }, showError };
})();
