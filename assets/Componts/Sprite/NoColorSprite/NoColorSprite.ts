import { _decorator, Sprite } from 'cc';
import NoColorAssembler from './NoColorAssembler';

const { ccclass, executionOrder, menu } = _decorator;

/**
 * 不向 GPU 提交顶点颜色的 Sprite。
 *
 * 仅支持 Sprite.Type.SIMPLE，并且必须搭配 noColorMaterial 使用。
 * 节点的 Color/Opacity 不会影响最终显示结果。
 */
@ccclass('NoColorSprite')
@executionOrder(110)
@menu('2D/NoColorSprite')
export class NoColorSprite extends Sprite {
    protected _flushAssembler () {
        // NoColorAssembler 只实现了 SIMPLE 的四顶点结构。
        this._type = Sprite.Type.SIMPLE;

        if (this._assembler !== NoColorAssembler) {
            this.destroyRenderData();
            this._assembler = NoColorAssembler;
        }

        if (!this._renderData && this._assembler.createData) {
            this._renderData = this._assembler.createData(this);
            this._renderData!.material = this.getRenderMaterial(0);
            this.markForUpdateRenderData();

            if (this.spriteFrame) {
                this._assembler.updateUVs(this);
            }

            // 保持 Sprite 的渲染标记更新流程；Assembler.updateColor 是空实现。
            this._updateColor();
        }
    }
}

export default NoColorSprite;
