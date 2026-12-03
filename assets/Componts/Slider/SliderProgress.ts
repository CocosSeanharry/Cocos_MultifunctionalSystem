
const { ccclass, property, type, executeInEditMode } = _decorator;

// 1. 导入 EDITOR
import { _decorator, CCInteger, Component, Enum, EventTouch, math, Node, UITransform } from 'cc';
import { EDITOR } from 'cc/env';
import { VecoUtils } from '../../Utils/FrameWorkUtils';

export enum SliderDirection {
    Horizontal = 0,
    Vertical = 1,
}

@ccclass('SliderProgress')
@executeInEditMode(true) // 2. 添加 executeInEditMode
export class SliderProgress extends Component {

    @property(Node)
    public background: Node | null = null;   // 背景条

    @property(Node)
    public fill: Node | null = null;         // 填充条

    @property(Node)
    public handle: Node | null = null;       // 滑块

    @property
    public minValue: number = 0;

    @property
    public maxValue: number = 1;

    @property({ displayName: "步长", tooltip: "（0 表示无限制）" })
    public step: number = 0;   // 步长（0 表示无限制）

    /**小数点后保留几位 */
    @property({ type: CCInteger, displayName: "回调函数返回值精度", tooltip: "小数点后保留几位" })
    public precision: number = -1;

    @property({ type: Enum(SliderDirection) })
    public direction: SliderDirection = SliderDirection.Horizontal; // 滑动方向

    // 4.1. 隐藏私有 _value 属性，但保留 @property 以便序列化
    @property({ visible: false })
    private _value: number = 0;


    /** 存储 onValueChanged 的回调函数 */
    private _onValueChangedCallbacks: Array<(val: number) => void> = [];
    /**单一的回调函数 */
    private _onValueCahngeOnly: (val: number) => void;

    /** 数值变化回调 支持多个回调 */
    public get onValueChanged(): (val: number) => void {
        return (val: number) => {
            this._onValueChangedCallbacks.forEach(callback => {
                callback(val); // 调用每个绑定的回调
            });
        };
    }

    public set onValueChanged(callback: (val: number) => void) {
        // 允许直接加多个回调
        this._onValueChangedCallbacks.push(callback);
    }

    public get onValueChangedOnly(): (val: number) => void {
        return (val: number) => {
            this._onValueChangedCallbacks.forEach(callback => {
                callback(val); // 调用每个绑定的回调
            });
        };
    }

    /**设置单一的数值变化回调 */
    public set onValueChangedOnly(callback: (val: number) => void) {
        if (this._onValueChangedCallbacks.length == 0) {
            this._onValueChangedCallbacks.push(callback);
        }
    }

    private invokeValueChanged() {
        this._onValueChangedCallbacks.forEach(callback => {
            callback(this.value);
        });
    }

    /** * 当前值
     * 4.2. 在 get/set 上添加 @property，用于编辑器预览
     */
    @property({
        displayName: "Value (编辑器预览)",
        slide: true,
        min: 0,       // 这里的 min/max 只是给编辑器滑块一个参考范围
        max: 1,       // 实际值仍会被下面的 minValue/maxValue 属性限制
        step: 0.01,
        tooltip: "滑动此条可在编辑器中预览，实际范围受 minValue/maxValue 限制"
    })
    get value() {
        let v = this._value;
        if (this.precision == 0) {
            v = Math.floor(v);
        } else if (this.precision > 0) {
            v = parseFloat(v.toFixed(this.precision));
        }
        return v;
    }

    set value(v: number) {
        v = math.clamp(v, this.minValue, this.maxValue);

        // 步长限制
        if (this.step > 0) {
            let steps = Math.round((v - this.minValue) / this.step);
            v = this.minValue + steps * this.step;
            v = parseFloat(v.toFixed(6)); // 避免浮点误差
        }

        // 值未改变时，尤其是在编辑器中，提前返回
        if (this._value === v) {
            // 在编辑器中，拖动滑块可能会高频触发set，但值可能被step逻辑卡住没变
            // 如果值没变，也强制更新一下UI，确保编辑器滑块和UI表现一致
            if (EDITOR) {
                this.updateUI();
            }
            return;
        }

        this._value = v;
        this.updateUI(); // updateUI 会在编辑器和运行时都被调用

        // 5. 仅在运行时（非编辑器模式）调用回调
        if (!EDITOR) {
            this.invokeValueChanged();
        }
    }

    onLoad() {
        // 3. 阻止在编辑器模式下注册事件
        if (EDITOR) {
            // 在编辑器模式下，也调用一次 updateUI() 来确保初始状态正确显示
            this.updateUI();
            return;
        }

        if (this.background) {
            this.background.on(Node.EventType.TOUCH_START, this.onTouch, this);
        }
        if (this.handle) {
            this.handle.on(Node.EventType.TOUCH_MOVE, this.onDrag, this);
        }
        this.updateUI();

    }

    private onTouch(event: EventTouch) {
        this.setValueFromTouch(event);
    }

    private onDrag(event: EventTouch) {
        this.setValueFromTouch(event);
    }

    private setValueFromTouch(event: EventTouch) {
        if (!this.background) return;

        const uiTrans = this.background.getComponent(UITransform);
        if (!uiTrans) return;

        const localPos = uiTrans.convertToNodeSpaceAR(VecoUtils.v2ToV3(event.getUILocation()));

        if (this.direction === SliderDirection.Horizontal) {
            const width = uiTrans.width;
            const ratio = (localPos.x + width / 2) / width;
            this.value = this.minValue + ratio * (this.maxValue - this.minValue);
        } else {
            const height = uiTrans.height;
            const ratio = (localPos.y + height / 2) / height;
            this.value = this.minValue + ratio * (this.maxValue - this.minValue);
        }
    }

    private updateUI() {
        if (!this.background) return;

        const bgTrans = this.background.getComponent(UITransform);
        if (!bgTrans) return;

        // 确保 value 在 min/max 范围内，即使 _value 被外部错误修改
        let value = math.clamp(this._value, this.minValue, this.maxValue);

        // 处理 maxValue 小于 minValue 的情况
        if (this.maxValue <= this.minValue) {
            // 此时 ratio 应为 0 或 1，取决于你希望的表现
            // 这里我们默认为 0
            if (this.fill) {
                if (this.direction === SliderDirection.Horizontal) this.fill.getComponent(UITransform).width = 0;
                else this.fill.getComponent(UITransform).height = 0;
            }
            if (this.handle) {
                if (this.direction === SliderDirection.Horizontal) this.handle.setPosition(-bgTrans.width / 2, this.handle.position.y, 0);
                else this.handle.setPosition(this.handle.position.x, -bgTrans.height / 2, 0);
            }
            return;
        }

        const ratio = (value - this.minValue) / (this.maxValue - this.minValue);

        if (this.direction === SliderDirection.Horizontal) {
            const width = bgTrans.width;

            // 填充条
            if (this.fill) {
                const fillTrans = this.fill.getComponent(UITransform);
                if (fillTrans) {
                    fillTrans.width = width * ratio;
                }
            }

            // 滑块
            if (this.handle) {
                const x = -width / 2 + width * ratio;
                this.handle.setPosition(x, this.handle.position.y, 0);
            }
        } else {
            const height = bgTrans.height;

            // 填充条
            if (this.fill) {
                const fillTrans = this.fill.getComponent(UITransform);
                if (fillTrans) {
                    fillTrans.height = height * ratio;
                }
            }

            // 滑块
            if (this.handle) {
                const y = -height / 2 + height * ratio;
                this.handle.setPosition(this.handle.position.x, y, 0);
            }
        }
    }
}