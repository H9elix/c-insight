/** Self-contained: the webview uses the same geometry function as the unit tests. */
export function layoutCallBranches(
  rows: readonly { id: string; parent?: string }[],
  widths: readonly number[],
) {
  const gap = 32, pitch = 30, padding = 9;
  const nodes = rows.map((row, index) => ({
    id: row.id, index, width: widths[index], x: 0, y: 0,
    first: 0, last: 0, children: [] as number[], hasParent: false,
  }));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const roots: number[] = [];
  rows.forEach((row, index) => {
    const parent = row.parent ? byId.get(row.parent) : undefined;
    if (parent) { parent.children.push(index); nodes[index].hasParent = true; }
    else roots.push(index);
  });

  // A subtree owns consecutive leaf slots. Even two occurrences of the same
  // symbol get separate slots; the semantic provider decides expandability.
  const columns: { x: number; width: number; nodes: typeof nodes }[] = [];
  let next = padding + pitch / 2;
  function visit(index: number, level: number): void {
    const column = columns[level] ??= { x: 0, width: 0, nodes: [] };
    const node = nodes[index];
    column.nodes.push(node);
    column.width = Math.max(column.width, node.width);
    node.first = next;
    if (!node.children.length) next += pitch;
    else for (const child of node.children) visit(child, level + 1);
    node.last = next - pitch;
    node.y = (node.first + node.last) / 2;
  }
  for (const root of roots) visit(root, 0);
  let x = padding;
  for (const column of columns) {
    column.x = x;
    for (const node of column.nodes) node.x = x;
    x += column.width + gap;
  }

  // Subtree intervals within a column are sorted and disjoint. Inspect only
  // intervals crossing the viewport, including trunks whose endpoints are offscreen.
  function viewport(left: number, top: number, right: number, bottom: number) {
    const indices: number[] = [];
    const path: string[] = [];
    for (const column of columns) {
      if (column.x - gap > right || column.x + column.width + gap < left) continue;
      let start = 0, end = column.nodes.length;
      while (start < end) {
        const mid = (start + end) >>> 1;
        if (column.nodes[mid].last + pitch / 2 < top) start = mid + 1;
        else end = mid;
      }
      for (let i = start; i < column.nodes.length; ++i) {
        const node = column.nodes[i];
        if (node.first - pitch / 2 > bottom) break;
        const {x, y, width, children} = node;
        if (y + pitch / 2 >= top && y - pitch / 2 <= bottom) {
          if (x + width >= left && x <= right) indices.push(node.index);
          if (node.hasParent) path.push("M", String(x - gap / 2), String(y), "H", String(x));
          if (children.length) path.push("M", String(x + width), String(y), "H", String(x + column.width + gap / 2));
        }
        if (children.length > 1) {
          const from = Math.max(top, nodes[children[0]].y);
          const to = Math.min(bottom, nodes[children[children.length - 1]].y);
          if (to > from) path.push("M", String(x + column.width + gap / 2), String(from), "V", String(to));
        }
      }
    }
    indices.sort((a, b) => a - b); // Keep the tree's keyboard/DOM order.
    return {indices, path: path.join(" ")};
  }
  return { nodes, byId, viewport, width: Math.max(0, x - gap + padding), height: next - pitch / 2 + padding };
}
