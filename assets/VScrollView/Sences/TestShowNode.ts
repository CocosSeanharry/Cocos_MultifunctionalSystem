import { _decorator, Size, Label, size, Node, UITransform, NodeEventType } from "cc";
import LoopListCell, { ShowNode } from "../Scripts/LoopList";
const { ccclass, property } = _decorator;
export interface IData {
    size?: Size,
    index: number,
    text: string
}

@ccclass
export class TestShowNode extends ShowNode<IData> {
    /** */
    @property(Label)
    public nameLb: Label = null;
    /** */
    @property(Label)
    public contentLb: Label = null;
    /** */
    @property(Node)
    public Button: Node = null;
    /** */
    @property(Label)
    public ButtonLb: Label = null;

    /**
     * 初始化显示
     * @param data 
     */
    initShow() {
        this.node.getComponent(UITransform).width = this.data.size.width;
        this.node.getComponent(UITransform).height = this.data.size.height;
        this.nameLb.string = "我是第" + this.data.index + "个";
        this.contentLb.string = "我是内容" + this.data.text;
        //这个是改变控件大小的事例
        if (this.data.index == 5 || this.data.index == 11) {
            //this.changeSize(cell);
        }

        this.Button.on(NodeEventType.TOUCH_START,  ()=>{
            console.log("触摸开始");
        }, this);
    }

    /**
     * 改变大小
     * @param cell 
     */
    changeSize(cell: LoopListCell<IData>) {
        this.resize(size(this.cell.size.width, 100 + (Math.random() * 400)))
        this.scheduleOnce(() => {
            this.changeSize(cell)
        }, 3 + Math.random() * 3)
    }


    onRecircle() {
        //做释放操作
    }
}


