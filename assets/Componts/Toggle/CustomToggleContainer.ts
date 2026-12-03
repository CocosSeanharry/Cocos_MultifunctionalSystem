import {_decorator, Component, Node, EventHandler, log, warn} from 'cc';
import {CustomToggle} from './CustomToggle'; // 导入我们刚刚创建的脚本

const {ccclass, property} = _decorator;

@ccclass('CustomToggleContainer')
export class CustomToggleContainer extends Component {

    @property({
        type: [Node],
        tooltip: "与每个Toggle对应的页面内容（Node），顺序必须一致。"
    })
    public pageContents: Node[] = [];

    @property({
        type: [EventHandler],
        tooltip: "【核心】切换前条件检查。参数：目标索引, ClickToggleContainer实例"
    })
    public beforeCheckEvents: EventHandler[] = [];

    @property({
        type: [EventHandler],
        tooltip: "切换成功时触发。参数：切换后的索引。"
    })
    public checkedEvents: EventHandler[] = [];

    @property({
        tooltip: "启动时默认选中的索引"
    })
    public defaultIndex: number = 0;

    // -- 私有属性 --
    private _toggles: CustomToggle[] = [];
    private _currentIndex: number = -1;
    private _isChangeAllowed: boolean = true; // 用于记录外部检查的结果

    private _isInited: boolean = false;

    onLoad() {
        if (!this._isInited) {
            this.init()
        }
    }

    private init() {
        this._isInited = true
        // 获取所有子节点上的 CustomToggle 组件
        this._toggles = this.node.getComponentsInChildren(CustomToggle);

        // 初始化每一个 Toggle
        this._toggles.forEach((toggle, index) => {
            toggle.init(index, this);
        });
        // 初始化UI，显示默认页
        if (this._toggles.length > 0 && this.defaultIndex < this._toggles.length) {
            this._currentIndex = this.defaultIndex;
            this.updateAllVisuals(this._currentIndex);
        }
    }

    /**
     * 【内部调用】由 CustomToggle 子组件触发
     * @param targetIndex 被点击的子组件的索引
     */
    public onToggleClicked(targetIndex: number) {
        // 如果点击的是当前已选中的，则不处理
        if (targetIndex === this._currentIndex) {
            return;
        }

        // 1. 触发外部条件检查事件
        this._isChangeAllowed = true; // 默认允许
        EventHandler.emitEvents(this.beforeCheckEvents, targetIndex, this);

        // 2. 根据检查结果决定是否继续
        if (this._isChangeAllowed) {
            // 【允许切换】
            // log(`[ClickToggleContainer] 条件满足，切换到索引: ${targetIndex}`);
            this._currentIndex = targetIndex;
            this.updateAllVisuals(this._currentIndex); // 更新所有UI
            EventHandler.emitEvents(this.checkedEvents, this._currentIndex); // 触发成功事件
        } else {
            // 【拒绝切换】
            // 因为我们是“先检查，后行动”，所以这里什么都不用做，状态根本没变过！
            // warn(`[ClickToggleContainer] 条件不满足，切换到索引 ${targetIndex} 被阻止。`);
        }
    }

    /**
     * 【供外部EventHandler调用】设置本次切换是否被允许
     */
    public setTogglePermission(isAllowed: boolean) {
        this._isChangeAllowed = isAllowed;
    }

    /**
     * 核心】根据当前激活的索引，更新所有子Toggle和页面的显示状态
     */
    private updateAllVisuals(activeIndex: number) {
        // 更新所有 Toggles 的视觉状态
        this._toggles.forEach((toggle, index) => {
            toggle.setVisualState(index === activeIndex);
        });

        // 更新所有 Page 的激活状态
        this.pageContents.forEach((page, index) => {
            if (page) {
                page.active = (index === activeIndex);
            }
        });
    }

    /**
     * 【公开API】通过代码强制选择一个标签页，会触发条件检查
     * @param index 要选择的索引
     * @param force 是否强制切换，true会跳过条件检查并直接更新UI，false会模拟用户点击（默认）
     */
    public selectToggle(index: number, force: boolean = false) {
        if (index < 0 || index >= this._toggles.length) {
            // warn(`[ClickToggleContainer] selectToggle 失败：索引 ${index} 超出范围。`);
            return;
        }
        if (!this._isInited)
            this.init()

        if (force) {
            // 【强制模式】直接设置状态，不检查条件
            this._currentIndex = index;
            this.updateAllVisuals(this._currentIndex);
            // 强制切换后，也可以选择性地发出成功事件
            EventHandler.emitEvents(this.checkedEvents, this._currentIndex);
        } else {
            // 【模拟点击模式】走完整的点击和检查逻辑
            this.onToggleClicked(index);
        }
    }

    public getCurrentIndex(): number {
        return this._currentIndex;
    }
}