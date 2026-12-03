

import { _decorator, Node, Component, ScrollView, Prefab, size, v2 } from 'cc';
import { IData } from './TestShowNode';
import LoopList from '../Scripts/LoopList';
const { ccclass, property } = _decorator;

@ccclass
export class TestLoop extends Component {
    /**分层渲染节点 */
    @property(Node)
    public rendeLayer: Node = null;
    /**显示节点预制件 */
    @property(ScrollView)
    public scrollView: ScrollView = null;
    /**显示节点预制件 */
    @property(Prefab)
    public showPrefab: Prefab = null;

    start() {
        //测试横向宽高数据
        let baseWidth = 80;
        let changeWidth = 20;
        let baseHeight = 600;
        let changeHeight = 150;
        let anchor = v2(0.5, 0.5)

        //测试纵向宽高数据
        /* let baseWidth = 600;
        let changeWidth = 150;
        let baseHeight = 80;
        let changeHeight = 20;
        let anchor = v2(0.5, 0.5); */

        let data: IData[] = [];
        for (let i = 0, len = 30; i < len; ++i) {
            data.push({
                index: i, text: "内容" + i, size: size(
                    baseWidth + (Math.random() * changeWidth),
                    baseHeight + (Math.random() * changeHeight))
            });
        }
        LoopList.ins<IData>("Test").init(this.scrollView, this.rendeLayer, 18);
        LoopList.ins<IData>("Test").initData(data, this.showPrefab, size(baseWidth, baseHeight), anchor);

        /* //测试插入数据
        this.scheduleOnce(() => {
            LoopList.ins<IData>("Test").insertData({ index: 1, text: "我是插入1", size: size(baseWidth, baseHeight) }, 1);
        }, 3)

        //测试压入数据
        this.scheduleOnce(() => {
            LoopList.ins<IData>("Test").pushDatas([
                { index: 1, text: "我是压入1", size: size(baseWidth, baseHeight) },
                { index: 2, text: "我是压入2", size: size(baseWidth, baseHeight) },
                { index: 3, text: "我是压入3", size: size(baseWidth, baseHeight) },
            ]);
        }, 4)

        //测试压入数据
        this.scheduleOnce(() => {
            LoopList.ins<IData>("Test").removeData(1);
        }, 5) */
    }
}


