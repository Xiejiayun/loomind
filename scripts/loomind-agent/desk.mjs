export function mountDesk() {
  const { document, location, history, parent, ResizeObserver } = globalThis;
  const find = (selector) => document.querySelector(selector);
  const payload = JSON.parse(find("#payload").textContent);
  const owner = payload.mode === "review";
  const canvas = find("#canvas");
  const graph = find("#graph");
  const outline = find("#outline");
  const panel = find("#panel");
  const picker = find("#document");
  const sheets = find("#sheet");
  const decision = find("#decision");
  const notice = find("#notice");
  const dialog = find("dialog");
  const statusText = { none: "无引用", unbound: "待绑定", bound: "已绑定", reviewed: "已核对", stale: "需复核", missing: "缺依据" };
  const stateText = { pending: "待审阅", prepared: "待恢复写入", applied: "已采纳", rejected: "已拒绝", stale: "版本已变化" };
  const reasons = { content: "节点内容", context: "所在分支或上下文", citations: "引用内容" };
  const origin = { source: "引用材料", ai: "AI 整理", human: "人工整理" };
  const taskStatus = { todo: "待办", in_progress: "进行中", done: "已完成", blocked: "受阻" };
  const taskText = (task) => [taskStatus[task.status ?? task], task.owner, task.dueDate && `截止 ${task.dueDate}`].filter(Boolean).join(" · ");
  let key, view, data, focused, dragging, choices, pitch;
  let entries = new Map();
  let tab = "evidence";
  let busy = false;
  let scale = 1, left = 0, top = 0;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function row(...items) {
    const group = element("div", null, "row");
    group.append(...items);
    return group;
  }

  function button(label, action, className, disabled = false) {
    const control = element("button", label, className);
    control.type = "button";
    control.disabled = disabled;
    control.onclick = action;
    return control;
  }

  function details(label, object) {
    const container = element("details");
    container.append(element("summary", label), element("pre", JSON.stringify(object, null, 2)));
    return container;
  }

  function badge(topic) {
    const status = !topic.citations.length && topic.required && topic.status === "none" ? "missing" : topic.status;
    return element("span", statusText[status], `tag ${status}`);
  }

  function tell(message, alert = false) {
    notice.hidden = !message;
    notice.classList.toggle("alert", alert);
    find("#notice span").textContent = message;
  }

  function empty(title, detail) {
    find("main").hidden = true;
    find("#empty").hidden = false;
    find("#empty h2").textContent = title;
    find("#empty p").textContent = detail;
  }

  function confirm(title, detail, label) {
    find("dialog h2").textContent = title;
    find("dialog p").textContent = detail;
    find("dialog .primary").textContent = label;
    dialog.returnValue = "cancel";
    dialog.showModal();
    return new Promise((resolve) => { dialog.onclose = () => resolve(dialog.returnValue === "ok"); });
  }

  async function request(action, params = {}) {
    const response = await fetch("/api", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ action, ...params }) });
    if (!response.ok) throw new Error((await response.json()).error);
    return action === "download" ? response.blob() : response.json();
  }

  async function perform(action) {
    if (busy) return;
    busy = true;
    find("main").inert = find("header").inert = true;
    tell("");
    try {
      await action();
    } catch (error) {
      if (view) {
        view.confirmation = null;
        renderPanel();
      } else empty("暂时无法打开决策图", "请检查本机审阅服务和链接，再刷新页面。");
      tell(`${error.message} 请刷新核对当前版本。`, true);
    } finally {
      find("main").inert = find("header").inert = false;
      busy = false;
    }
  }

  function transform() {
    graph.style.transform = `translate(${left}px,${top}px) scale(${scale})`;
    find("#fit").textContent = `${Math.round(scale * 100)}%`;
  }

  function fit() {
    if (!data || !canvas.clientWidth) return;
    const { width, height } = data.bounds;
    scale = Math.min(1.35, canvas.clientWidth / width, (canvas.clientHeight - 32) / height);
    left = (canvas.clientWidth - scale * width) / 2;
    top = (canvas.clientHeight - scale * height - 28) / 2;
    transform();
  }

  function zoom(factor, centerX = canvas.clientWidth / 2, centerY = canvas.clientHeight / 2) {
    const next = Math.min(5, Math.max(0.02, factor * scale));
    left = centerX - (centerX - left) * next / scale;
    top = centerY - (centerY - top) * next / scale;
    scale = next;
    transform();
  }

  find("#fitAll").onclick = fit;
  find("#fit").onclick = () => zoom(1 / scale);
  find("#in").onclick = () => zoom(1.25);
  find("#out").onclick = () => zoom(0.8);
  new ResizeObserver(fit).observe(canvas);
  canvas.onwheel = (event) => {
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoom(event.deltaY > 0 ? 0.9 : 1.1, event.clientX - rect.left, event.clientY - rect.top);
  };
  canvas.onpointerdown = (event) => {
    if (!event.isPrimary || event.button || event.target.closest("button")) return;
    canvas.setPointerCapture(event.pointerId);
    dragging = { left: event.clientX - left, top: event.clientY - top };
    canvas.classList.add("drag");
  };
  canvas.onpointermove = (event) => {
    if (!dragging || !event.isPrimary) return;
    left = event.clientX - dragging.left;
    top = event.clientY - dragging.top;
    transform();
  };
  canvas.onlostpointercapture = () => { dragging = null; canvas.classList.remove("drag"); };

  function focus(id, center = true) {
    focused = id;
    const topic = entries.get(id);
    tab = "evidence";
    if (!topic.box && !canvas.hidden) switchLayout(true);
    for (const node of document.querySelectorAll("[data-topic]")) node.classList.toggle("focused", node.dataset.topic === id);
    if (center && !canvas.hidden) {
      const { box } = topic;
      scale = Math.max(scale, Math.min(1, (canvas.clientWidth - 36) / box.width));
      left = canvas.clientWidth / 2 - (box.x - data.bounds.x + box.width / 2) * scale;
      top = canvas.clientHeight / 2 - (box.y - data.bounds.y + box.height / 2) * scale;
      transform();
    } else if (center) {
      drawOutline();
      find("#outline .focused")?.scrollIntoView({ block: "nearest" });
    }
    renderPanel();
    panel.scrollTop = 0;
  }

  function drawGraph() {
    const { bounds } = data;
    const image = element("img");
    image.alt = view.title;
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.svg)}`;
    image.onerror = () => { switchLayout(true); tell("导图无法显示，已切换到大纲。", true); };
    graph.replaceChildren(image);
    Object.assign(graph.style, { width: `${bounds.width}px`, height: `${bounds.height}px` });
    const touched = new Set(view.selected?.map((index) => view.changes[index].targetTopicId));
    const existing = new Set(view.current.nodes.map((topic) => topic.id));
    for (const { id, title, box, required, citations, status } of data.nodes) {
      if (!box) continue;
      const hit = button("", () => focus(id, false));
      hit.title = title;
      hit.setAttribute("aria-label", `查看依据：${title}`);
      hit.dataset.topic = id;
      hit.classList.toggle("focused", focused === id);
      hit.classList.toggle("affected", touched.has(id) || !existing.has(id));
      hit.classList.toggle("warning", status === "stale" || (required && !citations.length));
      Object.assign(hit.style, { left: `${box.x - bounds.x - 2}px`, top: `${box.y - bounds.y - 2}px`, width: `${box.width + 4}px`, height: `${box.height + 4}px` });
      graph.append(hit);
    }
    fit();
  }

  function drawOutline() {
    const search = element("input");
    search.type = "search";
    search.placeholder = "搜索节点、备注或来源";
    search.setAttribute("aria-label", search.placeholder);
    const list = element("div");
    outline.replaceChildren(search, list);
    const folded = new Set();
    const children = new Set(data.nodes.flatMap((topic) => topic.children));
    function render() {
      list.replaceChildren();
      const needle = search.value.trim().toLowerCase();
      function visit(topic, depth) {
        const { id, title } = topic;
        const entry = button(title || "无标题", () => focus(id, false), "entry");
        entry.dataset.topic = id;
        entry.classList.toggle("focused", focused === id);
        entry.append(badge(topic));
        const line = row(entry);
        if (!needle) {
          line.style.paddingLeft = `${Math.min(depth, 10) * 12}px`;
          if (topic.children.length) {
            const toggle = button(folded.has(id) ? "▸" : "▾", () => { if (folded.has(id)) folded.delete(id); else folded.add(id); render(); });
            toggle.setAttribute("aria-label", `展开或折叠：${title}`);
            toggle.setAttribute("aria-expanded", String(!folded.has(id)));
            line.prepend(toggle);
          }
        }
        list.append(line);
        if (!needle && !folded.has(id)) for (const child of topic.children) visit(entries.get(child), depth + 1);
      }
      for (const topic of data.nodes) {
        const matches = [topic.title, topic.note, ...topic.citations.map((item) => `${item.sourceName} ${item.quote ?? ""}`)].join(" ").toLowerCase().includes(needle);
        if (needle ? matches : !children.has(topic.id)) visit(topic, 0);
      }
      if (!list.childElementCount) list.append(element("small", "没有匹配的节点"));
    }
    search.oninput = render;
    render();
  }

  function switchLayout(list) {
    outline.hidden = !list;
    canvas.hidden = list;
    find("#tree").setAttribute("aria-pressed", String(!list));
    find("#list").setAttribute("aria-pressed", String(list));
    if (list) drawOutline();
    else drawGraph();
  }

  function renderCitation(citation, container, label = "") {
    const { sourceName, locator, page, paragraph, firstLine, lastLine, quote, url } = citation;
    const position = [locator, page && `第 ${page} 页`, paragraph && `第 ${paragraph} 段`, firstLine && `行 ${firstLine}–${lastLine ?? firstLine}`].filter(Boolean);
    const card = element("div", null, "stack change");
    card.append(element("strong", label + sourceName));
    if (position.length) card.append(element("small", position.join(" · ")));
    if (quote) card.append(element("blockquote", quote));
    if (url) card.append(element("small", url));
    container.append(card);
  }

  function renderEvidence() {
    const topic = entries.get(focused);
    const counts = row();
    for (const [label, count] of [["需依据", "required"], ["已核对", "reviewed"], ["需复核", "stale"], ["缺依据", "missing"]]) {
      const stat = element("div", null, "counter");
      stat.append(element("div", data.coverage[count], "count"), element("small", label));
      counts.append(stat);
    }
    panel.append(counts);
    const gaps = data.nodes.filter((item) => item.required && item.status !== "reviewed");
    if (gaps.length) panel.append(button(`下一个待核对节点 · ${gaps.length}`, () => focus(gaps[(gaps.indexOf(topic) + 1) % gaps.length].id)));
    panel.append(element("small", "统计仅覆盖需依据的节点，不代表内容属实。"));
    panel.append(element("hr"), row(badge(topic), element("small", origin[topic.origin] || "当前节点")), element("h2", topic.title));
    if (topic.subtitle) panel.append(element("p", topic.subtitle));
    if (topic.labels?.length) panel.append(element("small", topic.labels.join(" · ")));
    if (topic.note) panel.append(element("p", topic.note, "note"));
    for (const prop of topic.properties ?? []) panel.append(element("p", `${prop.key}：${prop.value}`));
    if (topic.task) panel.append(details(taskText(topic.task), topic.task));
    if (topic.image) panel.append(element("small", `图片：${topic.image.alt || "未命名"} · ${topic.image.url || "本地附件"}`));
    if (topic.status === "stale") panel.append(element("p", `上次核对后，${topic.reasons.map((reason) => reasons[reason]).join("、")}已变化。请重新对照原文。`, "callout"));
    panel.append(element("h3", `来源引用 · ${topic.citations.length}`));
    if (!topic.citations.length) panel.append(element("small", "没有引用。需要依据时，请让 Agent 补上来源、位置和原文。"));
    for (const citation of topic.citations) renderCitation(citation, panel);
    if (topic.sources?.length) panel.append(details("绑定的来源快照", topic.sources));
    if (topic.reviewedAt) panel.append(element("small", `上次人工核对：${new Date(topic.reviewedAt).toLocaleString("zh-CN")}`));
    if (topic.citations.length) {
      panel.append(element("small", "引用由文档提供，未自动核实。已绑定只代表内容未变化。"));
      if (owner && topic.status !== "reviewed" && !view.review) panel.append(button("标记为已核对", () => perform(async () => {
        if (!await confirm("确认已对照原文？", `将为「${topic.title}」的当前内容、来源和上下文记录人工核对结果，生成新版本。`, "确认核对")) return;
        await request("evidence", { ...target(), topicId: topic.id });
        await reload(view.id, view.sheetId, topic.id);
        tell("已记录人工核对。内容或来源变化后将提示复核。");
      }), "primary"));
      else if (view.review) panel.append(element("small", "请先处理提案，再打开已保存的导图核对来源。"));
    }
  }

  function changeCard(change, index) {
    const { op, targetTopicId, citationChanges } = change;
    const topic = view.current.nodes.find((item) => item.id === targetTopicId);
    const selected = view.selected.includes(index);
    const card = element("div", null, `change stack${selected ? " picked" : ""}`);
    const label = element("label", null, "row");
    if (owner) {
      const check = element("input");
      check.type = "checkbox";
      check.checked = selected;
      check.disabled = view.review.status !== "pending";
      check.onchange = () => select(view.changes.map((_, position) => position).filter((position) => position === index ? check.checked : view.selected.includes(position)));
      label.append(check);
    }
    label.append(element("strong", `${index + 1}. ${change.title}`));
    card.append(label, button(`定位：${change.targetTitle} ›`, () => focus(targetTopicId), "target"));
    let before = change.beforeText, after = change.afterText;
    const properties = (items) => items?.map((prop) => `${prop.key}：${prop.value}`).join("\n");
    if (op.kind === "setNote") { before = topic.note; after = op.markdown; }
    if (op.kind === "addChildren") {
      const describe = (item, indent) => {
        const extra = [item.subtitle, item.note, item.callout, properties(item.properties), item.task && taskText(item.task), item.image?.url].filter(Boolean);
        return [`${indent}+ ${item.title}`, ...extra.map((text) => `${indent}  ${text}`), ...(item.children ?? []).flatMap((child) => describe(child, `${indent}  `))];
      };
      after = op.items.flatMap((item) => describe(item, "")).join("\n");
    }
    if (op.kind === "setProperties") {
      before = properties(topic.properties?.filter((prop) => op.properties.some((next) => next.key.toLowerCase() === prop.key.toLowerCase())));
      after = properties(op.properties);
    }
    if (op.kind === "setSummary" && op.note) after = `${op.title}\n${op.note}`;
    if (op.kind === "setBranchStructure") before = topic.structure || "继承上级布局";
    if (op.kind === "setImage") {
      if (topic.image) before = topic.image.url || topic.image.alt || "本地附件";
      after = [op.image.alt, op.image.url, "离线预览不加载外部图片"].filter(Boolean).join("\n");
    }
    if (op.kind === "setProvenance") {
      before = origin[topic.origin];
      after = origin[op.origin];
    }
    if (op.kind === "arrangeRootBranches") after = ["left", "right"].map((side) => `${side === "left" ? "左" : "右"}：${op[side].map((id) => entries.get(id)?.title ?? id).join("、")}`).join("\n");
    if (before) card.append(element("del", before));
    if (after) card.append(element("ins", after));
    for (const citation of citationChanges?.removed ?? []) renderCitation(citation, card, "移除引用：");
    for (const citation of citationChanges?.added ?? []) renderCitation(citation, card, "新增引用：");
    card.append(details("完整变更参数", op));
    return card;
  }

  function renderChanges() {
    const { review, changes } = view;
    panel.append(row(element("span", stateText[review.status], "tag neutral"), element("small", `提案 ${review.reviewId.slice(0, 8)} · ${new Date(review.createdAt).toLocaleString("zh-CN")}`)));
    if (!changes) {
      panel.append(element("p", review.status === "stale" ? "文件已变化，不能采纳此提案。请让 Agent 重新读取当前版本再提交。" : "本提案已处理，画布显示已保存版本。", "callout"));
      return;
    }
    if (review.status === "prepared") panel.append(element("p", "上次写入中断。请核对已选内容，再继续写入或拒绝。", "callout"));
    if (owner && review.status === "pending") panel.append(row(element("strong", `已选 ${view.selected.length} / ${changes.length}`),
      button("全选", () => select(changes.map((_, index) => index)), "plain"), button("清空", () => select([]), "plain")));
    const coverage = view.proposed?.coverage;
    if (coverage && (coverage.missing || coverage.stale)) panel.append(element("p", `采纳后：${coverage.missing} 个节点缺少依据，${coverage.stale} 个需复核。`, "callout"));
    changes.forEach((change, index) => panel.append(changeCard(change, index)));
  }

  function renderPanel() {
    panel.replaceChildren();
    decision.replaceChildren();
    find("#changes").hidden = !view.review;
    find("#changes").textContent = `变更 · ${view.review?.total ?? 0}`;
    find("#changes").setAttribute("aria-pressed", String(tab === "changes"));
    find("#evidence").setAttribute("aria-pressed", String(tab === "evidence"));
    if (tab === "changes") renderChanges();
    else renderEvidence();
    decision.hidden = !view.review || ["rejected", "applied"].includes(view.review.status);
    if (!decision.hidden) {
      if (!owner) {
        decision.append(element("small", "只读快照 · 请在自己的终端运行 review，在私密审阅页决定是否写入。"));
        return;
      }
      const count = view.selected?.length ?? 0;
      if (view.changes) decision.append(element("p", "未勾选项将被拒绝。写入前会保留当前版本。"));
      const controls = row(button("全部拒绝", () => perform(() => decide(false))));
      if (view.changes) controls.append(button(`采纳 ${count} 项`, () => perform(() => decide(true)), "primary", !view.confirmation));
      decision.append(controls);
    }
  }

  function compare(proposed) {
    data = proposed ? view.proposed : view.current;
    entries = new Map(data.nodes.map((topic) => [topic.id, topic]));
    if (!entries.has(focused)) focused = data.rootId;
    find("#before").setAttribute("aria-pressed", String(!proposed));
    find("#after").setAttribute("aria-pressed", String(proposed));
    find("#summary").textContent = `${proposed ? "拟议 · 未写入" : "已保存"}  /  ${data.nodes.length} 个节点  /  ${data.structure}`;
    find("#hash").textContent = `当前快照 ${view.fingerprint.slice(0, 12)}`;
    find("#hash").title = view.fingerprint;
    switchLayout(!outline.hidden);
    renderPanel();
  }

  function display(next, keep = false) {
    view = next;
    find("#empty").hidden = true;
    find("main").hidden = false;
    const sheetTitle = view.sheets.find((sheet) => sheet.id === view.sheetId)?.title;
    const heading = sheetTitle && sheetTitle !== view.title ? `${view.title} · ${sheetTitle}` : view.title;
    find("h1").textContent = find("h1").title = heading;
    document.title = `${heading} · Loomind`;
    find("#revision").textContent = `v${view.revision}`;
    sheets.hidden = !owner || view.sheets.length < 2 || Boolean(view.review);
    sheets.replaceChildren(...view.sheets.map(({ id, title }) => new globalThis.Option(title, id, false, id === view.sheetId)));
    find("#compare").hidden = !view.proposed;
    if (!keep) {
      focused = view.focusTopicId;
      tab = view.review && !focused ? "changes" : "evidence";
      panel.scrollTop = 0;
    }
    compare(Boolean(view.proposed));
    if (!keep && view.focusTopicId) focus(view.focusTopicId);
    if (owner) find("#actions").replaceChildren(refresh, button("恢复上版", () => perform(restore), null, !view.canRestore || Boolean(view.review)),
      button("下载交付包", () => perform(download), "primary"));
  }

  const target = () => ({ mapId: view.id, sheetId: view.sheetId, reviewId: view.review?.reviewId, version: view.version });

  function select(selected) {
    perform(async () => {
      const scroll = panel.scrollTop;
      const next = await request("view", { ...target(), selected });
      display(next, true);
      panel.scrollTop = scroll;
    });
  }

  async function decide(accept) {
    const count = view.selected?.length ?? 0;
    const detail = accept ? `将所选 ${count} 项写入「${view.title}」v${view.revision}，其余 ${view.review.total - count} 项拒绝。` : `拒绝「${view.title}」的全部 ${view.review.total} 项变更。不会修改导图。`;
    if (!await confirm(accept ? "确认写入导图？" : "确认拒绝提案？", detail, accept ? "确认采纳" : "确认拒绝")) return;
    const result = await request(accept ? "accept" : "reject", { ...target(), confirmation: view.confirmation });
    await reload(view.id, view.sheetId);
    tell(accept ? `已采纳 ${result.selected.length} 项，保存为 v${result.revision}。可让 Agent 查询提案结果。` : "已拒绝全部变更，导图未改动。");
  }

  async function restore() {
    if (!await confirm("恢复上一版？", `将「${view.title}」整份文档（含所有工作表）恢复到最近一次本地写入前的内容。当前版本也会保留。`, "确认恢复")) return;
    const result = await request("restore", target());
    await reload(view.id);
    tell(`已恢复，保存为 v${result.revision}。`);
  }

  async function download() {
    if (!await confirm(`下载已保存的 v${view.revision}？`, `包含整份原生备份、本工作表的决策备忘录、依据报告${pitch ? "和 PPTX" : "（当前未构建 PPTX 模块）"}。不包含待审变更。`, "下载 ZIP")) return;
    const blob = await request("download", target());
    const link = element("a");
    link.href = URL.createObjectURL(blob);
    link.download = `Loomind-v${view.revision}.zip`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  async function openChoice(index, sheetId, focusTopicId) {
    const choice = choices[index];
    picker.selectedIndex = index;
    view = null;
    find("#actions").replaceChildren(refresh);
    if (choice.error) {
      if (choice.reviewId) find("#actions").append(button("拒绝失效提案", () => perform(async () => {
        if (!await confirm("关闭失效提案？", `无法读取原文件。将拒绝提案 ${choice.reviewId.slice(0, 8)}，不会写入任何导图。`, "确认拒绝")) return;
        await request("reject", { mapId: choice.mapId, reviewId: choice.reviewId });
        await reload();
        tell("已拒绝失效提案。");
      })));
      return empty("此导图无法打开", choice.error);
    }
    const next = await request("view", { mapId: choice.mapId, reviewId: choice.reviewId, sheetId });
    display({ ...next, focusTopicId });
  }

  async function reload(mapId, sheetId, topicId) {
    const inventory = await request("list");
    pitch = inventory.pitch;
    const maps = new Map(inventory.maps.map((map) => [map.id, map]));
    choices = inventory.queue.map(({ mapId, id, baseVersion }) => {
      const map = maps.get(mapId);
      return { mapId, reviewId: id, error: map ? map.error : "原文件已移走。请将文件放回原目录或拒绝此提案。",
        label: `${baseVersion === map?.version ? "待审" : "已过期"} · ${map?.title ?? mapId} · ${id.slice(0, 8)}` };
    });
    for (const map of maps.values()) choices.push({ mapId: map.id, error: map.error, label: `${map.error ? "读取失败" : `v${map.revision}`} · ${map.title} · ${map.id.slice(0, 8)}` });
    picker.hidden = !choices.length;
    picker.replaceChildren(...choices.map((item, index) => new globalThis.Option(item.label, index)));
    if (!choices.length) {
      view = null;
      find("#actions").replaceChildren(refresh);
      return empty("等待第一张决策图", "请让 Agent 调用 loomind_create_map 创建草稿，或将 .loomind.json 放入本机目录，然后点击刷新。");
    }
    const index = choices.findIndex((item) => !item.reviewId && item.mapId === mapId);
    await openChoice(Math.max(index, 0), sheetId, topicId);
  }

  function connectHost() {
    const send = (fields) => parent.postMessage({ jsonrpc: "2.0", ...fields }, "*");
    let ready = false;
    function receive(event) {
      const message = event.data;
      if (event.source !== parent || message?.jsonrpc !== "2.0") return;
      if (message.method === "ui/resource-teardown") {
        globalThis.removeEventListener("message", receive);
        send({ id: message.id, result: {} });
      } else if (!ready && message.id === 1 && !message.method) {
        if (message.result?.protocolVersion !== "2026-01-26") return empty("此宿主暂不支持当前界面协议", "请使用本机 review 页面。");
        ready = true;
        send({ method: "ui/notifications/initialized", params: {} });
        send({ method: "ui/notifications/size-changed", params: { height: 680 } });
      } else if (ready && message.method === "ui/notifications/tool-result") {
        const next = message.params?._meta?.["loomind/view"];
        if (next) display(next);
        else empty("未收到可显示的导图", message.params?.content?.[0]?.text || "请重新调用 loomind_show_map。");
      } else if (message.method === "ui/notifications/tool-cancelled") empty("已取消", "本次未生成预览。");
    }
    globalThis.addEventListener("message", receive);
    send({ id: 1, method: "ui/initialize", params: { protocolVersion: "2026-01-26", appCapabilities: {}, appInfo: { name: "Loomind", version: "0.2.0" } } });
  }

  const refresh = button("刷新", () => perform(() => reload()));
  find("#notice button").onclick = () => tell("");
  picker.onchange = () => perform(() => openChoice(picker.selectedIndex));
  sheets.onchange = () => perform(() => openChoice(picker.selectedIndex, sheets.value));
  find("#tree").onclick = () => switchLayout(false);
  find("#list").onclick = () => switchLayout(true);
  find("#before").onclick = () => compare(false);
  find("#after").onclick = () => compare(true);
  for (const id of ["changes", "evidence"]) find(`#${id}`).onclick = () => { tab = id; renderPanel(); panel.scrollTop = 0; };
  if (owner) {
    key = location.hash.slice(1);
    try {
      if (key) globalThis.sessionStorage.setItem("reviewKey", key);
      else key = globalThis.sessionStorage.getItem("reviewKey");
      history.replaceState(null, "", "/");
    } catch {
      tell("浏览器禁用了会话存储，刷新时请重新打开终端里的私密链接。", true);
    }
    find("#actions").replaceChildren(refresh);
    if (key) perform(() => reload());
    else empty("需要私密审阅链接", "请在自己的终端中启动 review 并打开显示的完整链接。不要向 Agent 分享链接。");
  } else if (payload.mode === "app") connectHost();
  else display(payload.view);
}
