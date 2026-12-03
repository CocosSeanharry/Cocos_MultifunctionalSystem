import {_decorator, Component, Node, EventTouch} from 'cc';
import {CustomToggleContainer} from './CustomToggleContainer'; // 稍后会创建这个脚本

const {ccclass, property} = _decorator;

@ccclass('CustomToggle')
export class CustomToggle extends Component {
    
    @property({
        type: Node,
        tooltip: "代表“正常”状态的节点"
    })
    public normalStateNode: Node | null = null;

    @property({
        type: Node,
        tooltip: "代表“选中”状态的节点"
    })
    public checkedStateNode: Node | null = null;

    // -- 私有属性 --
    private _index: number = -1;
    private _container: CustomToggleContainer | null = null;

    onLoad() {
        this.node.on(Node.EventType.TOUCH_END, this.onClick, this);
    }

    /**
     * 由父容器在初始化时调用，传入索引和容器实例
     */
    public init(index: number, container: CustomToggleContainer) {
        this._index = index;
        this._container = container;
    }

    private onClick(event: EventTouch) {
        if (this._container) {
            this._container.onToggleClicked(this._index);
        }
    }

    /**
     * 【核心】由父容器调用的方法，用于更新自身的显示状态
     * @param isChecked 是否为选中状态
     */
    public setVisualState(isChecked: boolean) {
        if (this.normalStateNode) {
            this.normalStateNode.active = !isChecked;
        }
        if (this.checkedStateNode) {
            this.checkedStateNode.active = isChecked;
        }
    }

    onDestroy() {
        this.node.off(Node.EventType.TOUCH_END, this.onClick, this);
    }
}