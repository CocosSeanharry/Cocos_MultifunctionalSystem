// SortingScope2D.ts（挂在游戏世界/战斗层/列表内容等容器节点上，基于 Cocos Creator 3.5.2）
import { _decorator, Component } from 'cc';
const { ccclass } = _decorator;

@ccclass('SortingScope2D')
export class SortingScope2D extends Component {
    protected onEnable(): void {
        (this.node as any).__sortingScope2d = this;
    }

    protected onDisable(): void {
        if ((this.node as any).__sortingScope2d === this) {
            (this.node as any).__sortingScope2d = null;
        }
    }

    protected onDestroy(): void {
        if ((this.node as any).__sortingScope2d === this) {
            (this.node as any).__sortingScope2d = null;
        }
    }
}
