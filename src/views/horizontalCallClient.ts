import { layoutCallBranches } from "./horizontalCallLayout";

export const horizontalCallStyles = `
  #tree.horizontal { overflow-anchor: none; cursor: grab; }
  #tree.horizontal.panning, #tree.horizontal.panning * { cursor: grabbing; }
  .horizontal svg { position: absolute; pointer-events: none; fill: none; stroke: var(--vscode-tree-indentGuidesStroke, var(--vscode-descriptionForeground)); stroke-width: 1.25; }
  .horizontal .row { min-width: 0; height: 24px; padding: 0 6px; gap: 3px; border-radius: 3px;
    border: 1px solid var(--vscode-contrastBorder, var(--vscode-tree-indentGuidesStroke, var(--vscode-descriptionForeground))); }
  .horizontal .row[data-navigable=true] { cursor: pointer; }
  .horizontal .row.root { border-color: var(--vscode-focusBorder); }
  .horizontal .row.note { border-style: dashed; }
  .horizontal .row.recursive .icon { color: var(--vscode-errorForeground); }
  .horizontal .row:hover, .horizontal .row.selected { border-color: var(--vscode-focusBorder); }
  .horizontal .row .label { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .horizontal .row .icon { flex: 0 0 16px; }
  .horizontal .row .description { flex: none; margin-left: auto; }
  .horizontal .row.selected .description { color: inherit; }
  .horizontal .row .twistie { order: 1; height: 18px; padding: 0; font-size: 12px; border-radius: 50%;
    border: 1px solid currentColor; color: inherit; }
  .horizontal .row .twistie:disabled, .horizontal .row .description:empty { display: none; }
`;

// All interactions still go through the ordinary result tree. No semantic requests here.
export const horizontalCallClient = String.raw`
function createHorizontalTree(tree, canvas) {
  const layout = ${layoutCallBranches.toString()};
  let geometry, currentRows, font, dragging;
  const measure = document.createElement('canvas').getContext('2d');
  const lineLabel = row => row.callLine ? ':' + row.callLine : '';

  function reveal(id, center) {
    const node = geometry?.byId.get(id);
    if (!node) return;
    if (center) tree.scrollTop = node.y - tree.clientHeight / 2;
    else if (node.y - 15 < tree.scrollTop) tree.scrollTop = node.y - 15;
    else if (node.y + 15 > tree.scrollTop + tree.clientHeight) tree.scrollTop = node.y + 15 - tree.clientHeight;
    if (node.x < tree.scrollLeft || node.width >= tree.clientWidth) tree.scrollLeft = node.x - 8;
    else if (node.x + node.width + 8 > tree.scrollLeft + tree.clientWidth)
      tree.scrollLeft = node.x + node.width + 8 - tree.clientWidth;
  }

  function update(rows, selected) {
    const style = getComputedStyle(tree);
    const nextFont = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    if (rows === currentRows && font === nextFont) return;
    font = nextFont;
    if (measure) measure.font = font;
    const width = text => measure ? measure.measureText(text).width : text.length * 8;
    const previous = geometry;
    const anchor = previous?.byId.get(selected);
    const left = tree.scrollLeft, top = tree.scrollTop;
    const root = rows.find(row => !row.parent && row.navigable);
    const oldRoot = currentRows?.find(row => !row.parent && row.navigable);
    currentRows = rows;
    geometry = layout(rows, rows.map(row => Math.ceil(
      Math.min(235, width(row.label)) + width(lineLabel(row)) + 40 + (row.expandable ? 21 : 0))));
    canvas.style.width = geometry.width + 'px';
    canvas.style.height = geometry.height + 'px';
    const target = geometry.byId.get(selected);
    if (target && anchor && anchor.y >= top && anchor.y <= top + tree.clientHeight) {
      // Keep the clicked control under the pointer while children arrive.
      tree.scrollTop = top + target.y - anchor.y;
      tree.scrollLeft = left + target.x + target.width - anchor.x - anchor.width;
    } else if (!previous && target) {
      reveal(selected, true);
    } else if (root && (root.id !== oldRoot?.id || (!previous.byId.get(root.id)?.children.length && geometry.byId.get(root.id)?.children.length))) {
      tree.scrollLeft = 0;
      reveal(root.id, true);
    }
  }

  function draw(rows, selected, fragment) {
    update(rows, selected);
    const left = Math.max(0, tree.scrollLeft - 48), top = Math.max(0, tree.scrollTop - 60);
    const w = tree.clientWidth + 96, h = tree.clientHeight + 120;
    const {indices, path} = geometry.viewport(left, top, left + w, top + h);
    if (path) {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('aria-hidden', 'true');
      svg.style.left = left + 'px'; svg.style.top = top + 'px';
      // Clip to the canvas as well as the viewport so connectors never enlarge scroll extents.
      const width = Math.min(w, geometry.width - left), height = Math.min(h, geometry.height - top);
      svg.setAttribute('width', width); svg.setAttribute('height', height);
      svg.setAttribute('viewBox', [left, top, width, height].join(' '));
      const lines = document.createElementNS(ns, 'path');
      lines.setAttribute('d', path); svg.append(lines); fragment.append(svg);
    }
    return indices;
  }

  function decorate(index, data, row, twistie, description) {
    const node = geometry.nodes[index];
    row.style.left = node.x + 'px'; row.style.top = (node.y - 12) + 'px';
    row.style.width = node.width + 'px';
    row.classList.toggle('root', !data.parent && data.navigable);
    row.classList.toggle('note', !data.navigable);
    row.classList.toggle('recursive', data.icon === 'debug-restart');
    const hints = [data.label, data.callHint, data.tooltip, data.description, data.error]
      .filter(Boolean).flatMap(text => text.split('\n'));
    row.title = [...new Set(hints)].join('\n');
    description.textContent = lineLabel(data);
    if (!data.loading) twistie.className = 'twistie codicon codicon-' + (data.expanded ? 'remove' : 'add');
    twistie.title = data.expanded ? tree.dataset.collapseLabel : tree.dataset.expandLabel;
  }

  function endPan() {
    if (!dragging) return;
    const {pointerId} = dragging;
    dragging = undefined;
    tree.classList.remove('panning');
    if (tree.hasPointerCapture(pointerId)) tree.releasePointerCapture(pointerId);
  }
  tree.addEventListener('pointerdown', event => {
    if (!geometry || event.button !== 0 || event.target.closest('.row') || event.pointerType === 'touch') return;
    const rect = tree.getBoundingClientRect();
    if (event.clientX >= rect.left + tree.clientWidth || event.clientY >= rect.top + tree.clientHeight) return;
    event.preventDefault();
    tree.focus({preventScroll:true});
    tree.setPointerCapture(event.pointerId);
    dragging = {pointerId:event.pointerId, x:event.clientX + tree.scrollLeft, y:event.clientY + tree.scrollTop};
    tree.classList.add('panning');
  });
  tree.addEventListener('pointermove', event => {
    if (dragging && event.pointerId === dragging.pointerId) {
      tree.scrollLeft = dragging.x - event.clientX;
      tree.scrollTop = dragging.y - event.clientY;
    }
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture']) tree.addEventListener(type, endPan);
  window.addEventListener('blur', endPan);
  // Chromium handles Shift+wheel natively; leave scrolling and trackpad input to the browser.
  function reset() {
    endPan();
    currentRows = geometry = undefined;
    canvas.style.width = '';
    tree.scrollLeft = 0;
  }
  return { draw, decorate, reveal, reset };
}
`;
