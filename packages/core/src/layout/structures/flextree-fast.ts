/**
 * Zero-overhead monomorphic implementation of van der Ploeg's linear-time
 * tidy variable-size tree layout algorithm (exact coordinate parity with d3-flextree).
 */

export class FastFlexNode<T, M = undefined> {
  data: T;
  meta: M;
  xSize: number;
  ySize: number;
  children: FastFlexNode<T, M>[] | null = null;
  parent: FastFlexNode<T, M> | null = null;
  x = 0;
  y = 0;
  relX = 0;
  prelim = 0;
  shift = 0;
  change = 0;
  lExt: FastFlexNode<T, M>;
  lExtRelX = 0;
  lThr: FastFlexNode<T, M> | null = null;
  rExt: FastFlexNode<T, M>;
  rExtRelX = 0;
  rThr: FastFlexNode<T, M> | null = null;

  constructor(data: T, xSize: number, ySize: number, meta: M) {
    this.data = data;
    this.xSize = xSize;
    this.ySize = ySize;
    this.meta = meta;
    this.lExt = this;
    this.rExt = this;
  }
}

interface LowNode {
  lowY: number;
  index: number;
  next: LowNode | null;
}

type SpacingFn<T> = (a: T, b: T) => number;

function moveSubtree<T, M>(subtree: FastFlexNode<T, M>, distance: number): void {
  subtree.relX += distance;
  subtree.lExtRelX += distance;
  subtree.rExtRelX += distance;
}

function distributeExtra<T, M>(
  kids: FastFlexNode<T, M>[],
  curSubtreeI: number,
  leftSibI: number,
  dist: number,
): void {
  const n = curSubtreeI - leftSibI;
  if (n > 1) {
    const delta = dist / n;
    kids[leftSibI + 1].shift += delta;
    const curSubtree = kids[curSubtreeI];
    curSubtree.shift -= delta;
    curSubtree.change -= dist - delta;
  }
}

function nextLContour<T, M>(w: FastFlexNode<T, M>): FastFlexNode<T, M> | null {
  return w.children !== null ? w.children[0] : w.lThr;
}

function nextRContour<T, M>(w: FastFlexNode<T, M>): FastFlexNode<T, M> | null {
  return w.children !== null ? w.children[w.children.length - 1] : w.rThr;
}

function setLThr<T, M>(
  kids: FastFlexNode<T, M>[],
  i: number,
  lContour: FastFlexNode<T, M>,
  lSumMods: number,
): void {
  const firstChild = kids[0];
  const lExt = firstChild.lExt;
  const curSubtree = kids[i];
  lExt.lThr = lContour;
  const diff = lSumMods - lContour.relX - firstChild.lExtRelX;
  lExt.relX += diff;
  lExt.prelim -= diff;
  firstChild.lExt = curSubtree.lExt;
  firstChild.lExtRelX = curSubtree.lExtRelX;
}

function setRThr<T, M>(
  kids: FastFlexNode<T, M>[],
  i: number,
  rContour: FastFlexNode<T, M>,
  rSumMods: number,
): void {
  const curSubtree = kids[i];
  const rExt = curSubtree.rExt;
  const lSib = kids[i - 1];
  rExt.rThr = rContour;
  const diff = rSumMods - rContour.relX - curSubtree.rExtRelX;
  rExt.relX += diff;
  rExt.prelim -= diff;
  curSubtree.rExt = lSib.rExt;
  curSubtree.rExtRelX = lSib.rExtRelX;
}

function separate<T, M>(
  kids: FastFlexNode<T, M>[],
  i: number,
  lows: LowNode,
  spacingFn?: SpacingFn<T>,
  extraRootGap = 0,
): void {
  const lSib = kids[i - 1];
  const curSubtree = kids[i];
  let rContour: FastFlexNode<T, M> | null = lSib;
  let rSumMods = lSib.relX;
  let lContour: FastFlexNode<T, M> | null = curSubtree;
  let lSumMods = curSubtree.relX;
  let isFirst = true;
  let curLows = lows;

  while (rContour !== null && lContour !== null) {
    const rightBottom = rContour.y + rContour.ySize;
    if (rightBottom > curLows.lowY) curLows = curLows.next!;
    let dist =
      rSumMods +
      rContour.prelim -
      (lSumMods + lContour.prelim) +
      (rContour.xSize + lContour.xSize) * 0.5 +
      extraRootGap;
    if (spacingFn !== undefined) {
      dist += spacingFn(rContour.data, lContour.data);
    }
    if (dist > 0 || (dist < 0 && isFirst)) {
      lSumMods += dist;
      moveSubtree(curSubtree, dist);
      distributeExtra(kids, i, curLows.index, dist);
    }
    isFirst = false;
    const leftBottom = lContour.y + lContour.ySize;
    if (rightBottom <= leftBottom) {
      rContour = nextRContour(rContour);
      if (rContour !== null) rSumMods += rContour.relX;
    }
    if (rightBottom >= leftBottom) {
      lContour = nextLContour(lContour);
      if (lContour !== null) lSumMods += lContour.relX;
    }
  }

  if (rContour === null && lContour !== null) {
    setLThr(kids, i, lContour, lSumMods);
  } else if (rContour !== null && lContour === null) {
    setRThr(kids, i, rContour, rSumMods);
  }
}

function updateLows(lowY: number, index: number, lastLows: LowNode | null): LowNode {
  let cur = lastLows;
  while (cur !== null && lowY >= cur.lowY) {
    cur = cur.next;
  }
  return { lowY, index, next: cur };
}

function layoutChildren<T, M>(
  w: FastFlexNode<T, M>,
  y: number,
  spacingFn?: SpacingFn<T>,
  rootChildGap = 0,
): void {
  w.y = y;
  const kids = w.children;
  if (kids === null) return;
  const len = kids.length;
  const childY = y + w.ySize;
  let lastLows: LowNode | null = null;

  for (let i = 0; i < len; i++) {
    const kid = kids[i];
    layoutChildren(kid, childY, spacingFn, 0);
    const ext = i === 0 ? kid.lExt : kid.rExt;
    const lowY = ext.y + ext.ySize;
    if (i !== 0) separate(kids, i, lastLows!, spacingFn, rootChildGap);
    lastLows = updateLows(lowY, i, lastLows);
  }

  // shiftChange
  let shiftSum = 0;
  let changeSum = 0;
  for (let i = 0; i < len; i++) {
    const child = kids[i];
    shiftSum += child.shift;
    changeSum += shiftSum + child.change;
    child.relX += changeSum;
  }

  // positionRoot
  const k0 = kids[0];
  const kf = kids[len - 1];
  w.prelim = (k0.prelim + k0.relX - k0.xSize * 0.5 + kf.relX + kf.prelim + kf.xSize * 0.5) * 0.5;
  w.lExt = k0.lExt;
  w.lExtRelX = k0.lExtRelX;
  w.rExt = kf.rExt;
  w.rExtRelX = kf.rExtRelX;
}

function resolveX<T, M>(w: FastFlexNode<T, M>, prevSum: number, parentX: number): void {
  const sum = prevSum + w.relX;
  w.relX = sum + w.prelim - parentX;
  w.prelim = 0;
  const wx = parentX + w.relX;
  w.x = wx;
  const kids = w.children;
  if (kids !== null) {
    for (let i = 0; i < kids.length; i++) {
      resolveX(kids[i], sum, wx);
    }
  }
}

export function runFastFlextree<T, M>(
  root: FastFlexNode<T, M>,
  spacingFn?: SpacingFn<T>,
  rootChildGap = 0,
): void {
  layoutChildren(root, 0, spacingFn, rootChildGap);
  resolveX(root, -root.relX - root.prelim, 0);
}
