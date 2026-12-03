import { _decorator, Sprite, UITransform } from 'cc';

const { ccclass, property } = _decorator;
type SpriteBatcher = Parameters<Sprite['_render']>[0];

const QUAD_VERTEX_COUNT = 4;
const TOP_ROW_START = 2;
const Y_OFFSET = 1;
const U_OFFSET = 3;
const V_OFFSET = 4;

/** Web 2D 矩形裁剪。视口与图片的世界坐标轴须对齐，XY 缩放须为正。 */
@ccclass('RectClippedSprite_V2')
export class RectClippedSprite_V2 extends Sprite {
    /** ScrollView 中固定的 View 节点所挂的 UITransform。 */
    @property(UITransform)
    public viewport: UITransform | null = null;

    /** 无交集时跳过提交，有交集时复用 Simple 组装器的索引。 */
    protected _render(batcher: SpriteBatcher): void {
        const viewTransform = this.viewport;
        const spriteRenderData = this.renderData;
        const sourceFrame = this.spriteFrame;

        if (!viewTransform || !sourceFrame || this.type !== Sprite.Type.SIMPLE) {
            return;
        }

        if (!spriteRenderData?.chunk || !spriteRenderData.isValid()) {
            return;
        }

        // 从局部数据重新算边界，避免在上一帧裁过的缓冲区上反复裁剪。
        const localVertices = spriteRenderData.data;
        const bottomLeft = localVertices[0];
        const topRight = localVertices[localVertices.length - 1];
        const spriteWorld = this.node.worldMatrix;

        const left = spriteWorld.m12 + bottomLeft.x * spriteWorld.m00;
        const right = spriteWorld.m12 + topRight.x * spriteWorld.m00;
        const bottom = spriteWorld.m13 + bottomLeft.y * spriteWorld.m05;
        const top = spriteWorld.m13 + topRight.y * spriteWorld.m05;

        // 世界矩阵的平移量对应 View 的锚点，须换算到左下角。
        const viewWorld = viewTransform.node.worldMatrix;
        const viewWidth = viewTransform.width * viewWorld.m00;
        const viewHeight = viewTransform.height * viewWorld.m05;
        const viewLeft = viewWorld.m12 - viewTransform.anchorX * viewWidth;
        const viewBottom = viewWorld.m13 - viewTransform.anchorY * viewHeight;

        const x0 = Math.max(left, viewLeft);
        const x1 = Math.min(right, viewLeft + viewWidth);
        const y0 = Math.max(bottom, viewBottom);
        const y1 = Math.min(top, viewBottom + viewHeight);

        if (x0 >= x1 || y0 >= y1) {
            return;
        }

        // 让内置组装器先完成坐标更新，防止它覆盖裁剪结果。
        super._render(batcher);

        const { vb } = spriteRenderData.chunk;
        const stride = spriteRenderData.floatStride;
        const uv = sourceFrame.uv;

        for (let i = 0; i < QUAD_VERTEX_COUNT; i++) {
            const x = i % 2 === 0 ? x0 : x1;
            const y = i < TOP_ROW_START ? y0 : y1;
            const sx = (x - left) / (right - left);
            const sy = (y - bottom) / (top - bottom);

            const offset = i * stride;
            vb[offset] = x;
            vb[offset + Y_OFFSET] = y;
            vb[offset + U_OFFSET] = uv[0] + sx * (uv[2] - uv[0]) + sy * (uv[4] - uv[0]);
            vb[offset + V_OFFSET] = uv[1] + sx * (uv[3] - uv[1]) + sy * (uv[5] - uv[1]);
        }

        spriteRenderData.getMeshBuffer()?.setDirty();
    }
}