import { Enum, Label, LabelAtlas, Overflow, UITransform } from 'cc';
import { _decorator, Component, Node } from 'cc';
import { CCInteger } from 'cc';

const { ccclass, property, requireComponent } = _decorator;

/**设置位图字体 */
@ccclass('Core_BitmapFont')
@requireComponent(Label)
export class Core_BitmapFont extends Component {

    @property(LabelAtlas)
    font: LabelAtlas = null;
    @property(CCInteger)
    fontSize: number = 40;

    @property(CCInteger)
    spaceX: number = 0;

    @property({ type: Enum(Label.Overflow) })
    overflow: Overflow = Label.Overflow.NONE;

    @property({
        type: CCInteger,
        visible: function (this: Core_BitmapFont) {
            return this.overflow == Label.Overflow.SHRINK;
        }
    })
    lineHeight: number = 0;

    lab: Label = null;

    protected onLoad(): void {
        this.lab = this.getComponent(Label);
    }

    protected start(): void {
        this.lab.font = this.font;
        if (this.fontSize && this.fontSize != 0) {
            this.lab.fontSize = this.fontSize;
        }
        this.lab.overflow = this.overflow;
        this.lab.spacingX = this.spaceX;
        this.lab.getComponent(UITransform).setContentSize(this.lab.getComponent(UITransform).width, this.lineHeight);
        this.lab.updateRenderData(true);
    }
}

