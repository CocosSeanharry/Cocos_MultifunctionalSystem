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

let isPatched = false;

/**
 * 运行时 Hook Batcher2D.prototype.walk（幂等，自动防重复安装）
 */
export function installSorting2DPatch(): void {
    if (isPatched || EDITOR) return;

    const root = director.root as any;
    const batcher = root && root.batcher2D;
    if (!batcher) return;

    const proto = Object.getPrototypeOf(batcher);
    if (!proto || !proto.walk || proto.__sorting2dPatched) {
        isPatched = true;
        return;
    }

    const origWalk: (node: Node, level?: number) => void = proto.walk;

    const scopeStack: SortItem[][] = [];
    const itemPool: SortItem[] = [];
    let poolIdx = 0;

    let walkDepth = 0;
    let visitCounter = 0;
    let activeSortedNode: Node | null = null;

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

        bucket.sort((a, b) => {
            if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
            return a.orderIndex - b.orderIndex; // 同层级保持稳定顺序，不闪烁
        });

        const savedOpacity = batcherInst._pOpacity;
        const prevActive = activeSortedNode;

        for (let i = 0, len = bucket.length; i < len; i++) {
            const item = bucket[i];
            const targetNode = item.node;
            item.node = null; // 及时释放引用，防止切场景内存泄漏
            if (!targetNode || !targetNode.isValid || !targetNode.activeInHierarchy) continue;

            batcherInst._pOpacity = item.opacity;
            activeSortedNode = targetNode;
            origWalk.call(batcherInst, targetNode, 0);
        }

        activeSortedNode = prevActive;
        batcherInst._pOpacity = savedOpacity;
        bucket.length = 0;
    }

    proto.walk = function (this: any, node: Node, level = 0) {
        if (!node.activeInHierarchy) return;

        // 1. 正在渲染某个已排序节点及其普通子节点时，跳过嵌套的 Sorting2D（它已单独参与排序）
        if (activeSortedNode !== null && node !== activeSortedNode) {
            const sorting: Sorting2D | undefined = (node as any).__sorting2d;
            if (sorting && sorting.enabledInHierarchy) {
                return;
            }
            origWalk.call(this, node, level);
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

        let bucket: SortItem[] | null = null;
        if (needNewBucket) {
            bucket = [];
            scopeStack.push(bucket);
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

        walkDepth++;
        origWalk.call(this, node, level);
        walkDepth--;

        // 作用域或 Canvas 遍历结束，统一排序并提交渲染
        if (needNewBucket && bucket) {
            scopeStack.pop();
            flushBucket(this, bucket);
        }
    };

    proto.__sorting2dPatched = true;
    isPatched = true;
}

// 引擎初始化后自动安装补丁
if (!EDITOR) {
    game.on(Game.EVENT_ENGINE_INITED, installSorting2DPatch);
}

@ccclass('Sorting2D')
export class Sorting2D extends Component {
    @property({ tooltip: '大层级（权重高，例如：0=地面, 1=角色, 2=特效, 3=血条）' })
    sortingLayer = 0;

    @property({ tooltip: '同层级内的排序值（越大越靠前显示）' })
    sortingOrder = 0;

    /** 综合排序权重 */
    public get sortKey(): number {
        return this.sortingLayer * 100000 + this.sortingOrder;
    }

    protected onEnable(): void {
        installSorting2DPatch();
        (this.node as any).__sorting2d = this;
    }

    protected onDisable(): void {
        if ((this.node as any).__sorting2d === this) {
            (this.node as any).__sorting2d = null;
        }
    }

    protected onDestroy(): void {
        if ((this.node as any).__sorting2d === this) {
            (this.node as any).__sorting2d = null;
        }
    }
}
