import { horizontalCallClient, horizontalCallStyles } from "./horizontalCallClient";

export type ResultTreeMessage =
  | { type: "ready" | "collapseAll" | "focus" }
  | { type: "treeState"; filtered: boolean; expanded: boolean; branches: boolean }
  | { type: "filterVisibility"; visible: boolean }
  | { type: "filter"; query: string }
  | { type: "interaction"; focused: boolean; inputRevision: number }
  | { type: "viewportClipped"; id: string; inputRevision: number }
  | { type: "activate"; id: string; intent: "preview" | "open"; inputRevision?: number }
  | { type: "expand"; id: string; expanded: boolean }
  | { type: "resolve"; ids: string[] }
  | { type: "action"; id: string; command: string; inputRevision?: number };

export function parseResultTreeMessage(value: unknown): ResultTreeMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  if (item.type === "ready" || item.type === "collapseAll" || item.type === "focus") {
    return { type: item.type };
  }
  if (item.type === "treeState" && typeof item.filtered === "boolean" && typeof item.expanded === "boolean" && typeof item.branches === "boolean") {
    return {type:item.type,filtered:item.filtered,expanded:item.expanded,branches:item.branches};
  }
  if (item.type === "filterVisibility" && typeof item.visible === "boolean") return {type:item.type,visible:item.visible};
  if (item.type === "filter" && typeof item.query === "string" && item.query.length <= 16384) return {type:item.type,query:item.query};
  const revision = typeof item.inputRevision === "number" && Number.isSafeInteger(item.inputRevision) && item.inputRevision >= 0
    ? item.inputRevision : undefined;
  if (item.type === "interaction" && typeof item.focused === "boolean" && revision !== undefined) {
    return { type: "interaction", focused: item.focused, inputRevision: revision };
  }
  if (item.type === "resolve" && Array.isArray(item.ids) && item.ids.length <= 400 &&
    item.ids.every((id) => typeof id === "string" && id.length <= 16_384)) {
    return { type: "resolve", ids: item.ids as string[] };
  }
  if (typeof item.id !== "string" || item.id.length > 16_384) return undefined;
  if (item.type === "viewportClipped" && revision !== undefined) return {type:"viewportClipped",id:item.id,inputRevision:revision};
  if (item.type === "activate" && (item.intent === "preview" || item.intent === "open")) {
    return { type: "activate", id: item.id, intent: item.intent, ...(revision === undefined ? {} : { inputRevision: revision }) };
  }
  if (item.type === "expand" && typeof item.expanded === "boolean") {
    return { type: "expand", id: item.id, expanded: item.expanded };
  }
  if (item.type === "action" && typeof item.command === "string" && item.command.length < 128) {
    return { type: "action", id: item.id, command: item.command, ...(revision === undefined ? {} : { inputRevision: revision }) };
  }
  return undefined;
}

interface ResultTreeWebviewOptions {
  nonce: string;
  cspSource: string;
  iconsUri: string;
  label: string;
  collapseTitle: string;
  filterTitle: string;
  expandTitle: string;
  collapseNodeTitle: string;
  persistentFilter?: boolean;
  selectFirstMatchOnFilter?: boolean;
  hideCollapseAll?: boolean;
  clearTitle?: string;
  noMatchesTitle?: string;
  trackInteraction?: boolean;
  callTree?: boolean;
  diagnosticActions?: boolean;
  treeControls?: boolean;
}

const diagnosticActionStyles = `
    .row.action .label { border-color: var(--vscode-contrastBorder, currentColor); }
    #tree:focus-visible .row.action.selected { outline-color: var(--vscode-list-focusOutline, var(--vscode-focusBorder)); }
    @media (forced-colors: none) {
      body:is(.vscode-dark, .vscode-light) .row.action .label {
        border-color: transparent;
        box-shadow: inset 0 1px rgba(255,255,255,.16), inset 0 -1px rgba(0,0,0,.16), 0 1px 1px rgba(0,0,0,.14);
      }
      body:is(.vscode-dark, .vscode-light) .row.action:hover .label {
        background: color-mix(in srgb, var(--vscode-button-secondaryBackground), white 8%);
      }
      body:is(.vscode-dark, .vscode-light) .row.action:active .label {
        box-shadow: inset 0 1px 2px rgba(0,0,0,.28), inset 0 -1px rgba(255,255,255,.1);
      }
    }
`;

export function renderResultTreeWebview(options: ResultTreeWebviewOptions): string {
  const escape = (text: string): string => text.replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src ${escape(options.cspSource)}; style-src ${escape(options.cspSource)} 'nonce-${escape(options.nonce)}'; script-src 'nonce-${escape(options.nonce)}';">
  <link href="${escape(options.iconsUri)}" rel="stylesheet">
  <style nonce="${escape(options.nonce)}">
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; overflow: hidden; }
    body { display: flex; flex-direction: column; color: var(--vscode-foreground); background: var(--vscode-sideBar-background); font: var(--vscode-font-size) var(--vscode-font-family); }
    button, input { font: inherit; }
    #toolbar { display: flex; flex: 0 0 26px; justify-content: flex-end; align-items: center; gap: 3px; padding: 1px 5px; }
    button { color: var(--vscode-icon-foreground); border: 0; background: transparent; cursor: pointer; padding: 2px; }
    button:hover { background: var(--vscode-toolbar-hoverBackground); }
    button:focus-visible, input:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
    #filter { width: 100%; min-width: 0; height: 23px; padding: 2px 5px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); }
    #toolbar[hidden], #filter[hidden] { display: none; }
    #filter-box { position: relative; display: flex; flex: 1; min-width: 0; }
    #filter-box #filter { padding-right: 27px; }
    #filter-box #filter::-webkit-search-cancel-button { -webkit-appearance: none; }
    #filter-clear { position: absolute; right: 2px; top: 1px; width: 23px; height: 21px; }
    #filter-clear[hidden] { display: none; }
    #empty, #status { flex: 0 0 auto; padding: 4px 8px; color: var(--vscode-descriptionForeground); font-size: .9em; }
    #empty[hidden], #status[hidden] { display: none; }
    #tree { flex: 1; min-height: 0; overflow: auto; position: relative; outline: none; scrollbar-gutter: stable; }
    #canvas { position: relative; min-width: 100%; }
    .row { position: absolute; height: 24px; display: flex; align-items: center; width: 100%; min-width: max-content; padding-right: 9px; user-select: none; cursor: default; }
    .row:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-list-hoverForeground); }
    .row.selected { background: var(--vscode-list-inactiveSelectionBackground); color: var(--vscode-list-inactiveSelectionForeground); }
    #tree:focus .row.selected { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); outline: 1px solid var(--vscode-list-focusOutline, transparent); outline-offset: -1px; }
    .row[data-navigable="true"] .label { cursor: pointer; }
    .row.action { cursor: pointer; }
    .row.action .label { padding: 1px 6px; border: 1px solid var(--vscode-button-border, var(--vscode-contrastBorder, var(--vscode-focusBorder))); border-radius: 3px; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
    .row.action:hover .label { background: var(--vscode-button-secondaryHoverBackground); }
    .twistie { flex: 0 0 18px; width: 18px; height: 22px; }
    .twistie:disabled { visibility: hidden; }
    .icon { width: 19px; flex: 0 0 19px; color: var(--vscode-icon-foreground); }
    .label { white-space: pre; }
    .description { white-space: pre; color: var(--vscode-descriptionForeground); opacity: .85; margin-left: 7px; font-size: .95em; }
    .error { color: var(--vscode-errorForeground); }
    .highlight { color: var(--vscode-list-highlightForeground); font-weight: bold; }
    #menu { position: fixed; z-index: 5; padding: 4px; min-width: 165px; max-width: 95vw; background: var(--vscode-menu-background, var(--vscode-editor-background)); color: var(--vscode-menu-foreground); border: 1px solid var(--vscode-menu-border, var(--vscode-contrastBorder, transparent)); box-shadow: 0 2px 8px var(--vscode-widget-shadow); }
    #menu[hidden] { display: none; }
    #menu button { display: block; width: 100%; padding: 5px 9px; text-align: left; color: inherit; }
    #menu button:hover, #menu button:focus { background: var(--vscode-menu-selectionBackground); color: var(--vscode-menu-selectionForeground); }
    @media (prefers-reduced-motion: reduce) { .codicon-modifier-spin { animation: none !important; } }
    ${options.diagnosticActions ? diagnosticActionStyles : ""}
    ${options.callTree ? horizontalCallStyles : ""}
  </style></head><body>
  <div id="toolbar" ${options.persistentFilter ? "" : "hidden"} data-ci-hover-pause data-tree-controls="${!!options.treeControls}" data-persistent-filter="${!!options.persistentFilter}" data-track-interaction="${!!options.trackInteraction}" data-select-first-match="${!!options.selectFirstMatchOnFilter}">
    <div id="filter-box" class="${options.persistentFilter ? "persistent" : ""}">
      <input id="filter" ${options.persistentFilter ? "" : "hidden"} type="search" maxlength="16384" spellcheck="false" autocomplete="off" aria-controls="tree" aria-label="${escape(options.filterTitle)}" placeholder="${escape(options.filterTitle)}">
      <button id="filter-clear" hidden type="button" title="${escape(options.clearTitle ?? "Clear")}" aria-label="${escape(options.clearTitle ?? "Clear")}">×</button>
    </div>
  </div>
  <div id="empty" hidden role="status">${escape(options.noMatchesTitle ?? "")}</div>
  <div id="status" hidden role="status"></div>
  <div id="tree" role="tree" tabindex="0" aria-label="${escape(options.label)}" data-expand-label="${escape(options.expandTitle)}" data-collapse-label="${escape(options.collapseNodeTitle)}"><div id="canvas"></div></div>
  <div id="menu" role="menu" hidden></div>
  <script nonce="${escape(options.nonce)}">${options.callTree ? horizontalCallClient : ""}${resultTreeClientScript}</script>
  </body></html>`;
}

// Kept as an independent script so interaction tests execute the actual browser handlers.
export const resultTreeClientScript = String.raw`
  const vscode = acquireVsCodeApi();
  const tree = document.getElementById('tree');
  const canvas = document.getElementById('canvas');
  const callTree = typeof createHorizontalTree === 'function';
  let branches, filteredBranches, horizontal = false, previousListTop = 0;
  const filter = document.getElementById('filter');
  const menu = document.getElementById('menu');
  const persistentFilter = document.getElementById('toolbar')?.dataset.persistentFilter === 'true';
  const selectFirstMatchOnFilter = document.getElementById('toolbar')?.dataset.selectFirstMatch === 'true';
  const trackInteraction = document.getElementById('toolbar')?.dataset.trackInteraction === 'true';
  let viewFocused = false, inputRevision = 0, autoFollowBlocked = true, rejectedOpenTarget, lastAutoFollowId;
  const clearFilter = document.getElementById('filter-clear');
  const empty = document.getElementById('empty');
  const status = document.getElementById('status');
  let rows = [], visibleRows = [], selected, pendingClick, interval = 500;
  let selectFilteredFirst = false, composing = false;
  let filterRows;
  const collapsedMatches = new Set();
  let rowHeight = 24, scheduled = false, menuRow;
  const resolved = new Set();
  const saved = vscode.getState() || {};
  selected = saved.selected;
  let restoreScroll = Number(saved.scrollTop) || 0;
  let resizeTarget, resizeTimer, resizeClipped = false, resizeHeight = tree.clientHeight, resizeMotion = false;
  function stopResizeMotion() {
    if (!resizeMotion) return;
    resizeMotion = false;
    tree.scrollTo({top:tree.scrollTop,behavior:'auto'});
  }
  function cancelResizeFollow(forget = true) {
    stopResizeMotion();
    clearTimeout(resizeTimer); resizeTimer = undefined; resizeClipped = false;
    if (forget) resizeTarget = undefined;
  }
  function resizeTargetVisible(height = tree.clientHeight) {
    const index = resizeTarget ? visibleRows.findIndex(row => row.id === resizeTarget.id) : -1;
    return index >= 0 && index * rowHeight >= tree.scrollTop && (index + 1) * rowHeight <= tree.scrollTop + height;
  }
  function rememberResizeTarget(id) {
    cancelResizeFollow(); resizeTarget = { id, inputRevision }; resizeHeight = tree.clientHeight;
  }
  function viewportChanged() {
    const previousHeight = resizeHeight; resizeHeight = tree.clientHeight;
    if (resizeHeight !== previousHeight) stopResizeMotion();
    scheduleDraw();
    if (!trackInteraction || !resizeTarget) return;
    if (autoFollowBlocked || viewFocused || document.hasFocus() ||
      resizeTarget.inputRevision !== inputRevision || !visibleRows.some(row => row.id === resizeTarget.id)) { cancelResizeFollow(); return; }
    // Wheel browsing can move the target out of view before the pane starts shrinking.
    if (resizeHeight < previousHeight && !resizeTargetVisible()) resizeClipped = true;
    if (resizeHeight < rowHeight) { clearTimeout(resizeTimer); resizeTimer = undefined; return; }
    if (!resizeClipped) return;
    clearTimeout(resizeTimer);
    const target = resizeTarget;
    resizeTimer = setTimeout(() => {
      resizeTimer = undefined;
      if (resizeTarget !== target || !resizeClipped) return;
      resizeClipped = false;
      if (!autoFollowBlocked && !viewFocused && !document.hasFocus() && tree.clientHeight >= rowHeight &&
        target.inputRevision === inputRevision && visibleRows.some(row => row.id === target.id) && !resizeTargetVisible()) {
        post({type:'viewportClipped',id:target.id,inputRevision:target.inputRevision});
      }
    }, 100);
  }
  function post(message) {
    if (trackInteraction && (message.type === 'activate' || message.type === 'action')) { cancelResizeFollow(); message.inputRevision = inputRevision; }
    vscode.postMessage(message);
  }
  function interaction(focused) {
    viewFocused = focused;
    if (focused) { cancelResizeFollow(); rejectedOpenTarget = undefined; lastAutoFollowId = undefined; }
    if (trackInteraction) post({ type: 'interaction', focused, inputRevision });
  }
  if (trackInteraction) {
    document.addEventListener('focusin', () => interaction(true));
    document.addEventListener('focusout', () => queueMicrotask(() => interaction(document.hasFocus())));
    document.addEventListener('pointerdown', () => interaction(true));
    window.addEventListener('focus', () => interaction(document.hasFocus()));
    window.addEventListener('blur', () => { cancelResizeFollow(); interaction(false); });
    tree.addEventListener('wheel', () => cancelResizeFollow(false), {passive:true});
    tree.addEventListener('scrollend', () => { resizeMotion = false; persist(); });
  }
  function persist() { vscode.setState({ selected, scrollTop: horizontal ? previousListTop : tree.scrollTop }); }
  function applyLayout(value) {
    if (!callTree || horizontal === value) return;
    pendingClick = undefined;
    hideMenu();
    horizontal = value;
    tree.classList.toggle('horizontal', horizontal);
    if (horizontal) {
      branches ??= createHorizontalTree(tree, canvas);
      previousListTop = restoreScroll || tree.scrollTop;
      restoreScroll = 0;
    } else {
      branches.reset();
      restoreScroll = previousListTop;
    }
    tree.scrollTop = 0;
  }
  function hideMenu() { menu.hidden = true; menu.replaceChildren(); menuRow = undefined; }
  function focusRow(row, preview = false) {
    if (!row) return;
    selected = row.id;
    const index = visibleRows.indexOf(row);
    if (horizontal) branches.reveal(row.id, false);
    else if (index * rowHeight < tree.scrollTop) tree.scrollTop = index * rowHeight;
    else if ((index + 1) * rowHeight > tree.scrollTop + tree.clientHeight) tree.scrollTop = (index + 1) * rowHeight - tree.clientHeight;
    tree.focus({ preventScroll: true });
    draw(); persist();
    if (preview && row.navigable) post({ type: 'activate', id: row.id, intent: 'preview' });
  }
  function labelContents(element, text, highlights) {
    let position = 0;
    for (const pair of highlights || []) {
      const start = Math.max(position, Math.min(text.length, pair[0]));
      const end = Math.max(start, Math.min(text.length, pair[1]));
      element.append(document.createTextNode(text.slice(position, start)));
      const mark = document.createElement('span');
      mark.className = 'highlight'; mark.textContent = text.slice(start, end); element.append(mark);
      position = end;
    }
    element.append(document.createTextNode(text.slice(position)));
  }
  function matchingHierarchy(needle, source) {
    const included = new Set(source.filter(row => row.searchText.includes(needle)).map(row => row.id));
    // Preorder data lets a reverse pass retain the full parent chain in O(n).
    for (let i = source.length - 1; i >= 0; i--) {
      const row = source[i];
      if (included.has(row.id) && row.parent) included.add(row.parent);
    }
    const matching = source.filter(row => included.has(row.id));
    const parents = new Set(matching.map(row => row.parent));
    const hidden = new Set(), counts = new Map(), positions = new Map();
    const visible = [];
    for (const row of matching) {
      if (hidden.has(row.parent)) { hidden.add(row.id); continue; }
      const expandable = parents.has(row.id);
      if (expandable && collapsedMatches.has(row.id)) hidden.add(row.id);
      counts.set(row.parent, (counts.get(row.parent) || 0) + 1);
      visible.push({ ...row, expandable, expanded: expandable && !collapsedMatches.has(row.id) });
    }
    return visible.map(row => {
      const position = (positions.get(row.parent) || 0) + 1;
      positions.set(row.parent, position);
      return { ...row, position, siblings: counts.get(row.parent) };
    });
  }
  function toggleExpansion(row, expanded) {
    if ((filterRows || horizontal) && filter.value) {
      if (expanded) collapsedMatches.delete(row.id); else collapsedMatches.add(row.id);
      filteredBranches = undefined;
      draw();
    } else post({ type: 'expand', id: row.id, expanded });
  }
  let lastReport, lastRows, lastQuery;
  function draw() {
    scheduled = false;
    const needle = sharedFilter ? '' : filter.value.toLocaleLowerCase();
    const source = filterRows || rows;
    if ((horizontal || filterRows) && needle) {
      // Scrolling must not rebuild and remeasure the complete filtered tree.
      if (filteredBranches?.source !== source || filteredBranches.revision !== inputRevision) {
        filteredBranches = { source, revision: inputRevision, matches: matchingHierarchy(needle, source) };
      }
      visibleRows = filteredBranches.matches;
    } else {
      filteredBranches = undefined;
      visibleRows = !needle ? rows : rows.filter(row => row.searchText.includes(needle));
    }
    if (toolbar.dataset.treeControls === 'true' && (lastRows !== visibleRows || lastQuery !== needle)) {
      lastRows = visibleRows; lastQuery = needle;
      const expanded = visibleRows.some(row => row.expanded);
      const branches = expanded || visibleRows.some(row => row.expandable && (needle || row.loadedBranch));
      const report = [!!needle,expanded,branches].join(':');
      if (report !== lastReport) {
        lastReport = report;
        post({type:'treeState',filtered:!!needle,expanded,branches});
      }
    }
    if (clearFilter) clearFilter.hidden = !filter.value;
    if (empty) empty.hidden = sharedFilter || !filter.value || visibleRows.length > 0;
    if (!horizontal) canvas.style.height = (visibleRows.length * rowHeight) + 'px';
    if (restoreScroll && rows.length && !waitingForClear) { tree.scrollTop = restoreScroll; restoreScroll = 0; }
    if (selectFirstMatchOnFilter && needle && (selectFilteredFirst ||
      (document.activeElement === filter && !visibleRows.some(row => row.id === selected && row.navigable && row.searchText.includes(needle))))) {
      // Parent-chain context is visible, but only direct navigable matches are candidates.
      const index = visibleRows.findIndex(row => row.navigable && row.searchText.includes(needle));
      selected = visibleRows[index]?.id;
      pendingClick = undefined;
      if (index >= 0) {
        if (index * rowHeight < tree.scrollTop) tree.scrollTop = index * rowHeight;
        else if ((index + 1) * rowHeight > tree.scrollTop + tree.clientHeight) tree.scrollTop = (index + 1) * rowHeight - tree.clientHeight;
      }
      persist();
    }
    selectFilteredFirst = false;
    const begin = Math.max(0, Math.floor(tree.scrollTop / rowHeight) - 10);
    const end = Math.min(visibleRows.length, begin + Math.ceil(tree.clientHeight / rowHeight) + 21);
    const fragment = document.createDocumentFragment();
    const resolveIds = [];
    const inView = horizontal ? branches.draw(visibleRows, selected, fragment) : undefined;
    let selectedIndex = -1;
    for (let slot = 0; slot < (inView ? inView.length : end - begin); slot++) {
      const index = inView ? inView[slot] : begin + slot;
      const data = visibleRows[index];
      if (data.id === selected) selectedIndex = index;
      if (data.resolutionToken && !resolved.has(data.resolutionToken)) {
        resolved.add(data.resolutionToken); resolveIds.push(data.id);
      }
      const row = document.createElement('div');
      row.className = 'row' + (selected === data.id ? ' selected' : '');
      row.dataset.id = data.id; row.dataset.navigable = String(data.navigable);
      row.id = 'row-' + index;
      if (!horizontal) {
        row.style.top = (index * rowHeight) + 'px';
        row.style.paddingLeft = (data.depth * 16 + 4) + 'px';
      }
      row.title = [data.tooltip || data.label, data.error].filter(Boolean).join('\n');
      row.setAttribute('role', 'treeitem');
      row.setAttribute('aria-level', String(data.depth + 1));
      row.setAttribute('aria-posinset', String(data.position));
      row.setAttribute('aria-setsize', String(data.siblings));
      row.setAttribute('aria-selected', String(selected === data.id));
      if (data.expandable) row.setAttribute('aria-expanded', String(data.expanded));
      if (data.loading) row.setAttribute('aria-busy', 'true');
      const twistie = document.createElement('button');
      twistie.className = 'twistie codicon codicon-' + (data.loading ? 'loading codicon-modifier-spin' : data.expanded ? 'chevron-down' : 'chevron-right');
      twistie.disabled = !data.expandable; twistie.tabIndex = -1;
      twistie.setAttribute('aria-label', data.expanded ? tree.dataset.collapseLabel : tree.dataset.expandLabel);
      const icon = document.createElement('span');
      const iconId = /^[a-z0-9-]+(~spin)?$/.test(data.icon || '') ? data.icon : 'blank';
      icon.className = 'icon codicon codicon-' + iconId.replace('~spin', ' codicon-modifier-spin');
      if (/^[a-zA-Z][a-zA-Z0-9.]*$/.test(data.iconColor || '')) icon.style.color = 'var(--vscode-' + data.iconColor.replaceAll('.', '-') + ')';
      else if (iconId.startsWith('symbol-')) {
        const symbol = iconId.slice(7).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
        icon.style.color = 'var(--vscode-symbolIcon-' + symbol + 'Foreground, var(--vscode-icon-foreground))';
      }
      const label = document.createElement('span'); label.className = 'label';
      if (data.actionable && !data.navigable) {
        row.classList.toggle('action',true);
        label.setAttribute('role','button');
        row.setAttribute('aria-keyshortcuts', 'Enter Space');
      }
      labelContents(label, data.label, data.highlights);
      const description = document.createElement('span'); description.className = 'description' + (data.error ? ' error' : '');
      description.textContent = data.error || data.description || '';
      if (horizontal) branches.decorate(index, data, row, twistie, description);
      row.append(twistie, icon, label, description); fragment.append(row);
    }
    canvas.replaceChildren(fragment);
    if (selectedIndex >= 0) tree.setAttribute('aria-activedescendant', 'row-' + selectedIndex);
    else tree.removeAttribute('aria-activedescendant');
    if (selectFirstMatchOnFilter) {
      if (selectedIndex >= 0) filter.setAttribute('aria-activedescendant', 'row-' + selectedIndex);
      else filter.removeAttribute('aria-activedescendant');
    }
    if (resolveIds.length) post({ type: 'resolve', ids: resolveIds.slice(0, 400) });
    if (resolved.size > 100000) resolved.clear();
  }
  function scheduleDraw() {
    if (!scheduled) { scheduled = true; requestAnimationFrame(draw); }
  }
  function rowForEvent(event) {
    const element = event.target instanceof Element ? event.target.closest('.row') : undefined;
    return element && visibleRows.find(row => row.id === element.dataset.id);
  }
  tree.addEventListener('click', event => {
    const row = rowForEvent(event); if (!row) return;
    hideMenu();
    if (event.target.closest('.twistie')) {
      pendingClick = undefined;
      selected = row.id; tree.focus({ preventScroll: true }); persist();
      if (event.detail <= 1) toggleExpansion(row, !row.expanded);
      event.stopPropagation(); return;
    }
    // Selection does not alter expansion, including on the second click.
    selected = row.id; tree.focus({ preventScroll: true }); persist();
    const now = Date.now();
    const open = pendingClick?.id === row.id && now - pendingClick.time <= interval;
    pendingClick = open ? undefined : { id: row.id, time: now };
    if (row.navigable || (row.actionable && event.detail <= 1)) post({ type: 'activate', id: row.id, intent: open ? 'open' : 'preview' });
    // Keep DOM under the pointer until the full click sequence has finished.
    for (const element of canvas.children) {
      if (!element.dataset.id) continue;
      element.classList.toggle('selected', element.dataset.id === selected);
      element.setAttribute('aria-selected', String(element.dataset.id === selected));
      if (element.dataset.id === selected) tree.setAttribute('aria-activedescendant', element.id);
    }
  });
  tree.addEventListener('dblclick', event => { event.preventDefault(); event.stopPropagation(); });
  tree.addEventListener('focus', () => post({ type: 'focus' }));
  tree.addEventListener('blur', () => { pendingClick = undefined; });
  tree.addEventListener('scroll', () => { persist(); scheduleDraw(); });
  tree.addEventListener('keydown', event => {
    let index = visibleRows.findIndex(row => row.id === selected);
    const row = visibleRows[index];
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault(); pendingClick = undefined;
      index = event.key === 'Home' ? 0 : event.key === 'End' ? visibleRows.length - 1 : Math.max(0, Math.min(visibleRows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
      focusRow(visibleRows[index], true);
    } else if (event.key === 'ArrowRight' && row) {
      event.preventDefault(); pendingClick = undefined;
      if (row.expandable && !row.expanded) toggleExpansion(row, true);
      else if (visibleRows[index + 1]?.parent === row.id) focusRow(visibleRows[index + 1], true);
    } else if (event.key === 'ArrowLeft' && row) {
      event.preventDefault(); pendingClick = undefined;
      if (row.expanded) toggleExpansion(row, false);
      else focusRow(visibleRows.find(candidate => candidate.id === row.parent), true);
    } else if ((event.key === 'Enter' || event.key === ' ') && row) {
      event.preventDefault(); pendingClick = undefined;
      if (row.navigable || row.actionable) post({ type: 'activate', id: row.id, intent: event.key === 'Enter' ? 'open' : 'preview' });
    } else if ((event.shiftKey && event.key === 'F10') && row) {
      event.preventDefault(); showMenu(row, 8, 30);
    }
  });
  function showMenu(row, x, y) {
    hideMenu(); if (!row.actions?.length) return;
    menuRow = row.id; selected = row.id; pendingClick = undefined;
    for (const action of row.actions) {
      const button = document.createElement('button');
      button.textContent = action.label; button.dataset.command = action.command; button.setAttribute('role', 'menuitem');
      menu.append(button);
    }
    menu.hidden = false;
    menu.style.left = Math.max(0, Math.min(x, window.innerWidth - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(0, Math.min(y, window.innerHeight - menu.offsetHeight)) + 'px';
    menu.firstElementChild?.focus();
  }
  tree.addEventListener('contextmenu', event => {
    const row = rowForEvent(event); if (!row) return;
    event.preventDefault(); showMenu(row, event.clientX, event.clientY);
  });
  menu.addEventListener('click', event => {
    const command = event.target.closest('button')?.dataset.command;
    if (command && menuRow) post({ type: 'action', id: menuRow, command });
    hideMenu(); tree.focus();
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') { hideMenu(); tree.focus(); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); const items = Array.from(menu.children);
      const index = items.indexOf(document.activeElement);
      items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
  });
  document.addEventListener('pointerdown', event => { if (!menu.contains(event.target)) hideMenu(); });
  const toolbar = document.getElementById('toolbar');
  let beforeFilter, sharedFilter = false, pendingQuery, sentQuery, waitingForClear = false;
  function showFilter() {
    if (!persistentFilter && toolbar.hidden) {
      beforeFilter = { selected, top: tree.scrollTop, left: tree.scrollLeft };
      toolbar.hidden = false;
      filter.hidden = false;
      if (!sharedFilter) post({type:'filterVisibility',visible:true});
    }
    pendingClick = undefined; hideMenu(); filter.focus(); filter.select?.();
  }
  function submitFilter() {
    if (!sharedFilter || composing) return;
    clearTimeout(pendingQuery);
    const submit = () => {
      pendingQuery = undefined;
      sentQuery = filter.value.trim();
      post({type:'filter',query:sentQuery});
    };
    if (filter.value) pendingQuery = setTimeout(submit, 140);
    else submit();
  }
  function closeFilter() {
    if (persistentFilter) { resetFilter(); return; }
    inputRevision++; collapsedMatches.clear(); pendingClick = undefined;
    filter.value = ''; filter.hidden = toolbar.hidden = true;
    waitingForClear = sharedFilter;
    if (sharedFilter) submitFilter(); else post({type:'filterVisibility',visible:false});
    if (beforeFilter) {
      selected = beforeFilter.selected;
      restoreScroll = beforeFilter.top;
      tree.scrollLeft = beforeFilter.left;
      beforeFilter = undefined;
    }
    draw(); tree.focus({preventScroll:true});
  }
  document.addEventListener('keydown', event => {
    if (event.isComposing || composing || event.keyCode === 229) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault(); event.stopPropagation(); showFilter();
    } else if (event.key === 'Escape' && !persistentFilter && !toolbar.hidden && menu.hidden) {
      event.preventDefault(); closeFilter();
    }
  });
  function resetFilter() {
    inputRevision++;
    collapsedMatches.clear();
    filter.value = ''; tree.scrollTop = 0; pendingClick = undefined; restoreScroll = 0; selectFilteredFirst = false; draw();
    submitFilter(); filter.focus();
    if (trackInteraction) interaction(true);
  }
  clearFilter?.addEventListener('click', resetFilter);
  filter.addEventListener('input', () => { inputRevision++; collapsedMatches.clear(); submitFilter(); if (trackInteraction) interaction(true); tree.scrollTop = 0; pendingClick = undefined; restoreScroll = 0; selectFilteredFirst = selectFirstMatchOnFilter && !!filter.value; if (persistentFilter) scheduleDraw(); else draw(); });
  filter.addEventListener('compositionstart', () => { composing = true; });
  filter.addEventListener('compositionend', () => { composing = false; submitFilter(); if (selectFirstMatchOnFilter) { selectFilteredFirst = !!filter.value; draw(); } });
  filter.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.stopPropagation?.(); closeFilter(); }
    else if (selectFirstMatchOnFilter && event.key === 'Enter') {
      event.preventDefault(); pendingClick = undefined;
      // Flush a pending animation-frame filter before choosing an open target.
      draw();
      const needle = filter.value.toLocaleLowerCase();
      const eligible = row => row.navigable && (!needle || row.searchText.includes(needle));
      const row = visibleRows.find(row => row.id === selected && eligible(row)) ?? visibleRows.find(eligible);
      if (row) { selected = row.id; draw(); persist(); post({type:'activate',id:row.id,intent:'open'}); }
    }
    else if (event.key === 'ArrowDown') { event.preventDefault(); if (selectFirstMatchOnFilter) draw(); focusRow(selectFirstMatchOnFilter ? visibleRows.find(row => row.id === selected) ?? visibleRows[0] : visibleRows[0]); }
  });
  window.addEventListener('message', event => {
    const message = event.data;
    if (message?.type === 'state') {
      sharedFilter = typeof message.sharedQuery === 'string';
      if (sharedFilter && !pendingQuery && (sentQuery === undefined || sentQuery === message.sharedQuery)) {
        sentQuery = undefined;
        waitingForClear = false;
        if (filter.value.trim() !== message.sharedQuery) filter.value = message.sharedQuery;
        if (filter.value) toolbar.hidden = filter.hidden = false;
      }
      applyLayout(!!message.horizontal);
      rows = message.rows.map(row => ({ ...row, searchText: (row.filterText ?? (row.label + ' ' + (row.description || ''))).toLocaleLowerCase() })); interval = message.doubleClickInterval || 500;
      filterRows = Array.isArray(message.filterRows) ? message.filterRows.map(row => ({ ...row, searchText: (row.filterText ?? row.label).toLocaleLowerCase() })) : undefined;
      if (collapsedMatches.size) {
        const validIds = new Set((filterRows || rows).map(row => row.id));
        for (const id of collapsedMatches) if (!validIds.has(id)) collapsedMatches.delete(id);
      }
      if (status) { status.textContent = message.status || ''; status.hidden = !message.status; }
      if (selected && !rows.some(row => row.id === selected) && !filterRows?.some(row => row.id === selected)) { selected = undefined; pendingClick = undefined; }
      draw();
    } else if (message?.type === 'filterExpansion' && filter.value && !sharedFilter) {
      collapsedMatches.clear();
      if (!message.expand) for (const row of filterRows || rows) collapsedMatches.add(row.id);
      filteredBranches = undefined; draw();
    } else if (message?.type === 'callLayout' && callTree) {
      applyLayout(!!message.horizontal);
      draw();
      if (!horizontal && selected) {
        const index = visibleRows.findIndex(row => row.id === selected);
        if (index >= 0 && (index * rowHeight < tree.scrollTop || (index+1)*rowHeight > tree.scrollTop + tree.clientHeight)) {
          tree.scrollTop = Math.max(0, index * rowHeight - tree.clientHeight / 2);
          draw();
        }
      }
      persist();
    } else if (message?.type === 'reveal') {
      cancelResizeFollow();
      if (filterRows && filter.value && !message.focus && !message.select) return;
      if (!persistentFilter && !sharedFilter) filter.value = '';
      draw();
      const row = visibleRows.find(row => row.id === message.id);
      if (!row) return;
      const index = visibleRows.indexOf(row);
      if (index < 0) return;
      if (message.select) selected = row.id;
      if (horizontal) branches.reveal(row.id, true);
      else tree.scrollTop = Math.max(0, index * rowHeight - tree.clientHeight / 2);
      if (message.focus) tree.focus({ preventScroll: true });
      draw(); persist();
    } else if (message?.type === 'autoFollowPolicy' && trackInteraction) {
      if (autoFollowBlocked && !message.blocked) { rejectedOpenTarget = undefined; lastAutoFollowId = undefined; }
      autoFollowBlocked = !!message.blocked;
      if (autoFollowBlocked) cancelResizeFollow();
    } else if (message?.type === 'autoFollow' && trackInteraction) {
      if (autoFollowBlocked || viewFocused || (typeof document.hasFocus === 'function' && document.hasFocus())) return;
      if (message.inputRevision !== inputRevision) {
        if (message.clear === 'always') rejectedOpenTarget = message.id;
        return;
      }
      if (message.clear === 'never' && (resizeTarget?.id !== message.id || resizeTarget.inputRevision !== inputRevision)) return;
      if (rejectedOpenTarget === message.id) return;
      if (rejectedOpenTarget && rejectedOpenTarget !== message.id) rejectedOpenTarget = undefined;
      const row = rows.find(candidate => candidate.id === message.id) ?? filterRows?.find(candidate => candidate.id === message.id);
      if (!row) return;
      draw();
      const clearQuery = message.clear === 'always' || (message.clear === 'ifHidden' && !!filter.value && !visibleRows.some(candidate => candidate.id === row.id));
      if (clearQuery) {
        filter.value = ''; collapsedMatches.clear(); pendingClick = undefined; restoreScroll = 0;
        draw();
      }
      if (message.reveal) {
        const index = visibleRows.findIndex(candidate => candidate.id === row.id);
        if (index < 0) return;
        const outside = index * rowHeight < tree.scrollTop || (index + 1) * rowHeight > tree.scrollTop + tree.clientHeight;
        rememberResizeTarget(message.id);
        // Center new follow actions, not repeated metadata for a file the user can still see.
        if (message.clear === 'never' ? outside : lastAutoFollowId !== message.id || clearQuery || outside) {
          const maximumScroll = Math.max(0, visibleRows.length * rowHeight - tree.clientHeight);
          const top = Math.max(0, Math.min(maximumScroll, (index + 0.5) * rowHeight - tree.clientHeight / 2));
          if (message.clear === 'never') {
            const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.body.classList.contains('vscode-reduce-motion');
            resizeMotion = !reduced;
            tree.scrollTo({top,behavior:reduced?'auto':'smooth'});
          } else tree.scrollTop = top;
        }
        lastAutoFollowId = message.id;
        draw(); persist();
      } else cancelResizeFollow();
    } else if (message?.type === 'patch') {
      filteredBranches = undefined;
      let resized = false;
      for (const patch of message.rows || []) {
        const index = rows.findIndex(row => row.id === patch.id);
        // Source-line tooltips arrive as rows scroll into view. They do not change geometry.
        if (horizontal && index >= 0 && (rows[index].label !== patch.label ||
            rows[index].callLine !== patch.callLine || rows[index].expandable !== patch.expandable)) resized = true;
        if (index >= 0) rows[index] = { ...patch, searchText: (patch.filterText ?? (patch.label + ' ' + (patch.description || ''))).toLocaleLowerCase() };
        const filterIndex = filterRows?.findIndex(row => row.id === patch.id) ?? -1;
        if (filterIndex >= 0) filterRows[filterIndex] = { ...patch, searchText: (patch.filterText ?? (patch.label + ' ' + (patch.description || ''))).toLocaleLowerCase() };
      }
      if (resized) rows = rows.slice();
      draw();
    } else if (message?.type === 'status' && status) {
      status.textContent = message.status || ''; status.hidden = !message.status;
    }
  });
  new ResizeObserver(viewportChanged).observe(tree);
  post({ type: 'ready' });
  if (trackInteraction) interaction(document.hasFocus());
`;
