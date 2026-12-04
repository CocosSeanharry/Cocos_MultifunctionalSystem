import {
    dynamicAtlasManager,
    gfx,
    IAssembler,
    RenderData,
    Sprite,
} from 'cc';

/**
 * Cocos Creator 3.5.2 的 UI 顶点位置是 vec3，因此无颜色顶点格式为：
 * position(x, y, z) + uv(u, v)，每个顶点共 5 个 float。
 */
export const vfmtNoColor = [
    new gfx.Attribute(gfx.AttributeName.ATTR_POSITION, gfx.Format.RGB32F),
    new gfx.Attribute(gfx.AttributeName.ATTR_TEX_COORD, gfx.Format.RG32F),
];

const POSITION_OFFSET = 0;
const UV_OFFSET = 3;
const FLOATS_PER_VERTEX = 5;
const VERTEX_COUNT = 4;
const INDEX_COUNT = 6;

/**
 * 仅支持 Sprite.Type.SIMPLE。
 *
 * 3.x 已不再使用 2.4 的 cc.Assembler 基类。Assembler 是一组无状态方法，
 * 顶点格式通过 RenderData.add(vfmtNoColor) 绑定到对应的缓冲区。
 */
export const NoColorAssembler: IAssembler = {
    createData () {
        const renderData = RenderData.add(vfmtNoColor);
        renderData.dataLength = 2;
        renderData.resize(VERTEX_COUNT, INDEX_COUNT);
        return renderData;
    },

    updateRenderData (sprite: Sprite) {
        const frame = sprite.spriteFrame;

        dynamicAtlasManager.packToDynamicAtlas(sprite, frame);
        this.updateUVs(sprite);

        const renderData = sprite.renderData;
        if (renderData && frame) {
            if (renderData.vertDirty) {
                this.updateVertexData(sprite);
            }
            renderData.updateRenderData(sprite, frame);
        }
    },

    updateVertexData (sprite: Sprite) {
        const renderData = sprite.renderData;
        const frame = sprite.spriteFrame;
        if (!renderData || !frame) {
            return;
        }

        const uiTransform = sprite.node._uiProps.uiTransformComp!;
        const data = renderData.data;
        const width = uiTransform.width;
        const height = uiTransform.height;
        const anchorOffsetX = uiTransform.anchorX * width;
        const anchorOffsetY = uiTransform.anchorY * height;

        let left: number;
        let bottom: number;
        let right: number;
        let top: number;

        if (sprite.trim) {
            left = -anchorOffsetX;
            bottom = -anchorOffsetY;
            right = width - anchorOffsetX;
            top = height - anchorOffsetY;
        } else {
            const originalSize = frame.getOriginalSize();
            const rect = frame.getRect();
            const offset = frame.getOffset();
            const scaleX = width / originalSize.width;
            const scaleY = height / originalSize.height;
            const trimLeft = offset.x + (originalSize.width - rect.width) / 2;
            const trimRight = offset.x - (originalSize.width - rect.width) / 2;
            const trimBottom = offset.y + (originalSize.height - rect.height) / 2;
            const trimTop = offset.y - (originalSize.height - rect.height) / 2;

            left = trimLeft * scaleX - anchorOffsetX;
            bottom = trimBottom * scaleY - anchorOffsetY;
            right = width + trimRight * scaleX - anchorOffsetX;
            top = height + trimTop * scaleY - anchorOffsetY;
        }

        data[0].x = left;
        data[0].y = bottom;
        data[1].x = right;
        data[1].y = top;
        renderData.vertDirty = true;
    },

    updateWorldVerts (sprite: Sprite) {
        const renderData = sprite.renderData!;
        const vertexData = renderData.chunk.vb;
        const data = renderData.data;
        const matrix = sprite.node.worldMatrix;

        const a = matrix.m00;
        const b = matrix.m01;
        const c = matrix.m04;
        const d = matrix.m05;
        const tx = matrix.m12;
        const ty = matrix.m13;

        const left = data[0].x;
        const right = data[1].x;
        const bottom = data[0].y;
        const top = data[1].y;
        const justTranslate = a === 1 && b === 0 && c === 0 && d === 1;

        if (justTranslate) {
            vertexData[POSITION_OFFSET] = left + tx;
            vertexData[POSITION_OFFSET + 1] = bottom + ty;
            vertexData[POSITION_OFFSET + 2] = 0;

            vertexData[FLOATS_PER_VERTEX + POSITION_OFFSET] = right + tx;
            vertexData[FLOATS_PER_VERTEX + POSITION_OFFSET + 1] = bottom + ty;
            vertexData[FLOATS_PER_VERTEX + POSITION_OFFSET + 2] = 0;

            vertexData[FLOATS_PER_VERTEX * 2 + POSITION_OFFSET] = left + tx;
            vertexData[FLOATS_PER_VERTEX * 2 + POSITION_OFFSET + 1] = top + ty;
            vertexData[FLOATS_PER_VERTEX * 2 + POSITION_OFFSET + 2] = 0;

            vertexData[FLOATS_PER_VERTEX * 3 + POSITION_OFFSET] = right + tx;
            vertexData[FLOATS_PER_VERTEX * 3 + POSITION_OFFSET + 1] = top + ty;
            vertexData[FLOATS_PER_VERTEX * 3 + POSITION_OFFSET + 2] = 0;
            return;
        }

        const aLeft = a * left;
        const aRight = a * right;
        const bLeft = b * left;
        const bRight = b * right;
        const cBottom = c * bottom;
        const cTop = c * top;
        const dBottom = d * bottom;
        const dTop = d * top;

        vertexData[POSITION_OFFSET] = aLeft + cBottom + tx;
        vertexData[POSITION_OFFSET + 1] = bLeft + dBottom + ty;
        vertexData[POSITION_OFFSET + 2] = 0;

        vertexData[FLOATS_PER_VERTEX + POSITION_OFFSET] = aRight + cBottom + tx;
        vertexData[FLOATS_PER_VERTEX + POSITION_OFFSET + 1] = bRight + dBottom + ty;
        vertexData[FLOATS_PER_VERTEX + POSITION_OFFSET + 2] = 0;

        vertexData[FLOATS_PER_VERTEX * 2 + POSITION_OFFSET] = aLeft + cTop + tx;
        vertexData[FLOATS_PER_VERTEX * 2 + POSITION_OFFSET + 1] = bLeft + dTop + ty;
        vertexData[FLOATS_PER_VERTEX * 2 + POSITION_OFFSET + 2] = 0;

        vertexData[FLOATS_PER_VERTEX * 3 + POSITION_OFFSET] = aRight + cTop + tx;
        vertexData[FLOATS_PER_VERTEX * 3 + POSITION_OFFSET + 1] = bRight + dTop + ty;
        vertexData[FLOATS_PER_VERTEX * 3 + POSITION_OFFSET + 2] = 0;
    },

    updateUVs (sprite: Sprite) {
        const frame = sprite.spriteFrame;
        const renderData = sprite.renderData;
        if (!frame || !renderData) {
            return;
        }

        const vertexData = renderData.chunk.vb;
        const uv = frame.uv;

        for (let i = 0; i < VERTEX_COUNT; i++) {
            const vertexOffset = i * FLOATS_PER_VERTEX + UV_OFFSET;
            const uvOffset = i * 2;
            vertexData[vertexOffset] = uv[uvOffset];
            vertexData[vertexOffset + 1] = uv[uvOffset + 1];
        }
    },

    /** 已从顶点格式中移除颜色，不再向顶点缓冲写入 Sprite.color。 */
    updateColor () {},

    fillBuffers (sprite: Sprite) {
        if (!sprite) {
            return;
        }

        const renderData = sprite.renderData!;
        const chunk = renderData.chunk;
        if (sprite.node.hasChangedFlags || renderData.vertDirty) {
            this.updateWorldVerts(sprite);
            renderData.vertDirty = false;
        }

        const meshBuffer = chunk.vertexAccessor.getMeshBuffer(chunk.bufferId);
        const indexBuffer = chunk.vertexAccessor.getIndexBuffer(chunk.bufferId);
        const vertexId = chunk.vertexOffset;
        let indexOffset = meshBuffer.indexOffset;

        indexBuffer[indexOffset++] = vertexId;
        indexBuffer[indexOffset++] = vertexId + 1;
        indexBuffer[indexOffset++] = vertexId + 2;
        indexBuffer[indexOffset++] = vertexId + 2;
        indexBuffer[indexOffset++] = vertexId + 1;
        indexBuffer[indexOffset++] = vertexId + 3;
        meshBuffer.indexOffset += INDEX_COUNT;
    },
};

export default NoColorAssembler;
