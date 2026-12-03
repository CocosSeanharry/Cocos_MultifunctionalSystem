import { _decorator, Component, Node } from 'cc';
const { ccclass, property } = _decorator;

@ccclass('LabelSpliceItem')
export class LabelSpliceItem extends Component {

    @property({ serializable: true, visible: false })
    private _ignore: boolean = false;

    @property({ serializable: true, visible: false })
    private _cosplay_AND_SkipChild: boolean = false;

    /**将子节点中分离出的 Label 放到以当前节点命名的公共父节点下。 */
    @property({tooltip: "将子节点中分离出的Label放到同名公共父节点下；Ignore和cos_skip优先。请在分离前设置，不会重新分组已分离的Label", displayName: "分离后共用父节点"})
    GroupLabels: boolean = false;

    /**忽略自己和自己子节点下面的Label */
    @property({tooltip: "忽略自己和自己子节点下面的Label"})
    get Ignore(): boolean {
        return this._ignore;
    }
    set Ignore(val: boolean) {
        this._ignore = val;
        if (val) this._cosplay_AND_SkipChild = false;
    }

    /**伪装成Label,子节点不查询了 */
    @property({tooltip: "伪装成Label,子节点不查询了",displayName: "cos_skip"})
    get cosplay_AND_SkipChild(): boolean {
        return this._cosplay_AND_SkipChild;
    }
    set cosplay_AND_SkipChild(val: boolean) {
        this._cosplay_AND_SkipChild = val;
        if (val) this._ignore = false;
    }
}

