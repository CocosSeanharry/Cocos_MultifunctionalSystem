// Sorting2D.ts（基于 Cocos Creator 3.5.2，适用于 Web / 小游戏）
import { _decorator, Component, Node, director, game, Game } from 'cc';
import { EDITOR } from 'cc/env';
const { ccclass, property } = _decorator;

interface SortItem {
    node: Node | null;
    sortKey: number;
    orderIndex: number;
    opacity: number;
}

type WalkFn = (node: Node, level?: number) => void;

let activePatchUsers = 0;
let isPatchActive = false;
let waitingForEngineInit = false;
let patchedProto: any = null;
let origWalkFn: WalkFn | null = null;

const scopeStack: SortItem[][] = [];
const bucketPool: SortItem[][] = [];
const itemPool: SortItem[] = [];
let poolIdx = 0;

let walkDepth = 0;
let flushDepth = 0;
let visitCounter = 0;
let activeSortedNode: Node | null = null;

function compareSortItems(a: SortItem, b: SortItem): number {
    if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
    return a.orderIndex - b.orderIndex; // 同层级保持稳定顺序，不闪烁
}

function allocItem(node: Node, sortKey: number, orderIndex: number, opacity: number): SortItem {
    let item: SortItem;
    if (poolIdx < itemPool.length) {
        item = itemPool[poolIdx++];
        item.node = node;
        item.sortKey = sortKey;
        item.orderIndex = orderIndex;
        item.opacity = opacity;
    } else {
        item = { node, sortKey, orderIndex, opacity };
        itemPool.push(item);
        poolIdx++;
    }
    return item;
}

function allocBucket(): SortItem[] {
    return bucketPool.length > 0 ? bucketPool.pop()! : [];
}

function releaseBucket(bucket: SortItem[]): void {
    for (let i = 0, len = bucket.length; i < len; i++) {
        bucket[i].node = null;
    }
    bucket.length = 0;
    bucketPool.push(bucket);
}

// 扫描子树，提前收集嵌套的 Sorting2D 后代节点（支持角色下的阴影/血条脱离父节点单独排序）
function collectNestedSorting(node: Node, parentOpacity: number, bucket: SortItem[]): void {
    const children = node.children;
    for (let i = 0, len = children.length; i < len; i++) {
        const child = children[i];
        if (!child.activeInHierarchy) continue;

        const uiProps = (child as any)._uiProps;
        const localOp = uiProps ? uiProps.localOpacity : 1;
        const curOp = parentOpacity * localOp;
        if (curOp <= 0.0001) continue;

        const sorting: Sorting2D | undefined = (child as any).__sorting2d;
        if (sorting && sorting.enabledInHierarchy) {
            bucket.push(allocItem(child, sorting.sortKey, visitCounter++, parentOpacity));
        }
        if (child.children.length > 0) {
            collectNestedSorting(child, curOp, bucket);
        }
    }
}

function flushBucket(batcherInst: any, bucket: SortItem[]): void {
    if (bucket.length === 0) return;

    bucket.sort(compareSortItems);

    const savedOpacity = batcherInst._pOpacity;
    const prevActive = activeSortedNode;

    flushDepth++;
    try {
        for (let i = 0, len = bucket.length; i < len; i++) {
            const item = bucket[i];
            const targetNode = item.node;
            item.node = null; // 及时释放引用，防止切场景内存泄漏
            if (!targetNode || !targetNode.isValid || !targetNode.activeInHierarchy) continue;

            batcherInst._pOpacity = item.opacity;
            activeSortedNode = targetNode;
            origWalkFn!.call(batcherInst, targetNode, 0);
        }
    } finally {
        flushDepth--;
        activeSortedNode = prevActive;
        batcherInst._pOpacity = savedOpacity;
        bucket.length = 0;
    }
}

function patchedWalk(this: any, node: Node, level = 0): void {
    if (!node.activeInHierarchy) return;

    // 1. 正在渲染某个已排序节点及其普通子节点时，跳过嵌套的 Sorting2D（它已单独参与排序）
    if (activeSortedNode !== null && node !== activeSortedNode) {
        const sorting: Sorting2D | undefined = (node as any).__sorting2d;
        if (sorting && sorting.enabledInHierarchy) {
            return;
        }
        origWalkFn!.call(this, node, level);
        return;
    }

    // 2. 正常遍历与收集阶段
    const isRootWalk = walkDepth === 0;
    const scopeComp = (node as any).__sortingScope2d;
    const isScope = !!(scopeComp && scopeComp.enabledInHierarchy);
    const needNewBucket = isRootWalk || isScope;

    if (isRootWalk) {
        poolIdx = 0;
        visitCounter = 0;
    }

    // 遇到 Sorting2D 节点：暂缓渲染，加入当前作用域的排序桶
    const sorting: Sorting2D | undefined = (node as any).__sorting2d;
    if (!needNewBucket && sorting && sorting.enabledInHierarchy && scopeStack.length > 0) {
        const curBucket = scopeStack[scopeStack.length - 1];
        const pOpacity = this._pOpacity !== undefined ? this._pOpacity : 1;
        curBucket.push(allocItem(node, sorting.sortKey, visitCounter++, pOpacity));

        const uiProps = (node as any)._uiProps;
        const curOp = pOpacity * (uiProps ? uiProps.localOpacity : 1);
        if (curOp > 0.0001 && node.children.length > 0) {
            collectNestedSorting(node, curOp, curBucket);
        }
        return;
    }

    let bucket: SortItem[] | null = null;
    if (needNewBucket) {
        bucket = allocBucket();
        scopeStack.push(bucket);
    }

    let walkedOk = false;
    walkDepth++;
    try {
        origWalkFn!.call(this, node, level);
        walkedOk = true;
    } finally {
        walkDepth--;
        if (needNewBucket && bucket) {
            scopeStack.pop();
            if (!walkedOk) {
                releaseBucket(bucket);
            }
        }
    }

    // 作用域或 Canvas 遍历结束，统一排序并提交渲染
    if (needNewBucket && bucket) {
        try {
            flushBucket(this, bucket);
        } finally {
            releaseBucket(bucket);
        }
    }

    if (isRootWalk && activePatchUsers <= 0) {
        deactivatePatch();
    }
}

function activatePatch(): boolean {
    if (EDITOR) return false;
    if (isPatchActive) return true;

    if (!patchedProto) {
        const root = director.root as any;
        const batcher = root && root.batcher2D;
        if (!batcher) return false;

        const proto = Object.getPrototypeOf(batcher);
        if (!proto || !proto.walk) return false;

        patchedProto = proto;
        origWalkFn = proto.walk;
    }

    patchedProto.walk = patchedWalk;
    patchedProto.__sorting2dPatched = true;
    isPatchActive = true;
    return true;
}

function deactivatePatch(): void {
    if (!isPatchActive || walkDepth > 0 || flushDepth > 0) return;

    if (patchedProto && origWalkFn && patchedProto.walk === patchedWalk) {
        patchedProto.walk = origWalkFn;
        patchedProto.__sorting2dPatched = false;
    }
    isPatchActive = false;
    for (let i = 0, len = itemPool.length; i < len; i++) {
        itemPool[i].node = null;
    }
    poolIdx = 0;
}

function acquireSorting2DPatch(): void {
    if (EDITOR) return;
    activePatchUsers++;
    if (activePatchUsers === 1 && !activatePatch() && !waitingForEngineInit) {
        waitingForEngineInit = true;
        game.once(Game.EVENT_ENGINE_INITED, () => {
            waitingForEngineInit = false;
            if (activePatchUsers > 0) {
                activatePatch();
            }
        });
    }
}

function releaseSorting2DPatch(): void {
    if (EDITOR) return;
    if (activePatchUsers > 0) {
        activePatchUsers--;
    }
    if (activePatchUsers === 0) {
        deactivatePatch();
    }
}

/**
 * 运行时按需 Hook Batcher2D.prototype.walk（通常由 Sorting2D 生命周期自动管理）
 */
export function installSorting2DPatch(): void {
    activatePatch();
}

@ccclass('Sorting2D')
export class Sorting2D extends Component {
    @property({ tooltip: '大层级（权重高，例如：0=地面, 1=角色, 2=特效, 3=血条）' })
    sortingLayer = 0;

    @property({ tooltip: '同层级内的排序值（越大越靠前显示）' })
    sortingOrder = 0;

    private _patchAcquired = false;

    /** 综合排序权重 */
    public get sortKey(): number {
        return this.sortingLayer * 100000 + this.sortingOrder;
    }

    protected onEnable(): void {
        (this.node as any).__sorting2d = this;
        if (!this._patchAcquired) {
            this._patchAcquired = true;
            acquireSorting2DPatch();
        }
    }

    protected onDisable(): void {
        if ((this.node as any).__sorting2d === this) {
            (this.node as any).__sorting2d = null;
        }
        if (this._patchAcquired) {
            this._patchAcquired = false;
            releaseSorting2DPatch();
        }
    }

    protected onDestroy(): void {
        if ((this.node as any).__sorting2d === this) {
            (this.node as any).__sorting2d = null;
        }
        if (this._patchAcquired) {
            this._patchAcquired = false;
            releaseSorting2DPatch();
        }
    }
}
