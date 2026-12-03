import { _decorator, Sprite, UITransform } from 'cc';

const { ccclass, property } = _decorator;
type SpriteBatcher = Parameters<Sprite['_render']>[0];

/** Web 2D 渲染示例。View 和 Sprite 的世界坐标轴对齐，XY 缩放为正。 */
@ccclass('RectClippedSprite')
export class RectClippedSprite extends Sprite {
    @property(UITransform)
    viewport: UITransform | null = null;

    m_isLog = false;

    protected _render(batcher: SpriteBatcher): void {
        const view = this.viewport;
        const rd = this.renderData;
        const frame = this.spriteFrame;
        if (!view || !frame || this.type !== Sprite.Type.SIMPLE || !rd?.chunk || !rd.isValid()) return;

        // 取原始局部顶点，避免下一帧在已裁过的 VB 上继续裁。
        const bottomLeft = rd.data[0];
        const topRight = rd.data[3];
        const spriteWorld = this.node.worldMatrix;
        if (this.m_isLog) {
            console.log('spriteWorld', spriteWorld);
        }
        const left = spriteWorld.m12 + bottomLeft.x * spriteWorld.m00;
        const right = spriteWorld.m12 + topRight.x * spriteWorld.m00;
        const bottom = spriteWorld.m13 + bottomLeft.y * spriteWorld.m05;
        const top = spriteWorld.m13 + topRight.y * spriteWorld.m05;

        // View 的本地原点在锚点。把视口边界换算到同一个世界坐标系。
        const viewWorld = view.node.worldMatrix;
        const viewWidth = view.width * viewWorld.m00;
        const viewHeight = view.height * viewWorld.m05;
        const viewLeft = viewWorld.m12 - view.anchorX * viewWidth;
        const viewBottom = viewWorld.m13 - view.anchorY * viewHeight;

        const x0 = Math.max(left, viewLeft);
        const x1 = Math.min(right, viewLeft + viewWidth);
        const y0 = Math.max(bottom, viewBottom);
        const y1 = Math.min(top, viewBottom + viewHeight);
        if (x0 >= x1 || y0 >= y1) return; // 无交集，跳过本 Sprite 的提交。
        // console.log('x0', x0, 'x1', x1, 'y0', y0, 'y1', y1);
        // 原组装器先写世界坐标和索引。此时缓冲区仍在 CPU 侧。
        super._render(batcher);

        const { vb } = rd.chunk;
        if (this.m_isLog)
            console.log('vb', vb);
        const stride = rd.floatStride;
        if (this.m_isLog)
            console.log('stride', stride);
        const uv = frame.uv;
        if (this.m_isLog)
            console.log('uv', uv);
        for (let i = 0; i < 4; i++) {
            // Simple Sprite 的顺序是左下、右下、左上、右上。
            const x = i % 2 === 0 ? x0 : x1;
            const y = i < 2 ? y0 : y1;
            const sx = (x - left) / (right - left);
            const sy = (y - bottom) / (top - bottom);
            const offset = i * stride;

            vb[offset] = x;
            vb[offset + 1] = y;
            // 沿原图的水平和垂直方向分别插值，兼容图集内旋转的 SpriteFrame。
            // frame.uv = [0, 1,  1, 1,  0, 0,  1, 0];
            //              左下   右下   左上   右上
            vb[offset + 3] = uv[0] + sx * (uv[2] - uv[0]) + sy * (uv[4] - uv[0]);
            vb[offset + 4] = uv[1] + sx * (uv[3] - uv[1]) + sy * (uv[5] - uv[1]);

            /**
             * const 左下UV = [uv[0], uv[1]];
             * const 右下UV = [uv[2], uv[3]];
             * const 左上UV = [uv[4], uv[5]];
             * const 向右UV变化 = 右下UV - 左下UV;
             * const 向上UV变化 = 左上UV - 左下UV;
             * 当前UV = 左下UV + sx * 向右UV变化 + sy * 向上UV变化;
             */
        }
        rd.getMeshBuffer()?.setDirty();


        this.m_isLog = false;
    }
}
/**
 * i=0 顶点1
 * x = x0 有效的图片左边界 
 * y = y0 有效的图片下边界
 * sx = (x - left) / (right - left) 
 * 
 */
