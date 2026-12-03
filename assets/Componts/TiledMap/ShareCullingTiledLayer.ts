import { director } from 'cc';
import { _decorator, SpriteFrame, TiledLayer, TiledMap } from 'cc';
const { ccclass, property } = _decorator;

@ccclass('ShareCullingTiledLayer')
export class ShareCullingTiledLayer extends TiledLayer {

    private time: number = 0;

    _firstTmxLayer: any = null;
    _cacheCullingDirty: boolean = false;
    private _useFullLayerBounds: boolean = false;

    public _init(layerInfo: any, mapInfo: any, tilesets: any[], textures: SpriteFrame[], texGrids: any, firstTmxLayer: any, useFullLayerBounds: boolean = false) {
        this._firstTmxLayer = firstTmxLayer;
        this._useFullLayerBounds = useFullLayerBounds;
        this._viewPort.width = -1;
        // 解除旧地图的共享引用，重建后再由 updateCulling 绑定。
        this._cullingRect = { leftDown: { row: 0, col: 0 }, rightTop: { row: -1, col: -1 } };
        super.init(layerInfo, mapInfo, tilesets, textures, texGrids);
    }

    public setUseFullLayerBounds(value: boolean): void {
        if (this._useFullLayerBounds === value) return;
        this._useFullLayerBounds = value;
        // 引擎会跳过相同视口，切换边界时必须使缓存失效。
        this._viewPort.width = -1;
        this.setCullingDirty(true);
        this.markForUpdateRenderData(true);
    }

    public updateViewPort(x: number, y: number, width: number, height: number): void {
        if (!this._useFullLayerBounds || !this._layerSize) {
            super.updateViewPort(x, y, width, height);
            return;
        }

        const rightTop = this._rightTop;
        const effectiveRow = rightTop.row;
        const effectiveCol = rightTop.col;
        const size = this._layerSize;
        // 仅在计算视口时使用完整边界，不改瓦片、顶点或寻路数据。
        if (size.width <= 0 || size.height <= 0) {
            rightTop.row = rightTop.col = -1;
        } else if (this._layerOrientation === TiledMap.Orientation.ISO) {
            // 等距图的渲染行列由宽高共同决定；包含引擎预留的一行/列。
            rightTop.row = rightTop.col = size.width + size.height - 1;
        } else {
            rightTop.row = size.height - 1;
            rightTop.col = size.width - 1;
        }
        try {
            super.updateViewPort(x, y, width, height);
        } finally {
            // 保留引擎的有效瓦片边界供网格分配、非剔除渲染等逻辑使用。
            rightTop.row = effectiveRow;
            rightTop.col = effectiveCol;
        }
    }

    public updateCulling() {
        // console.time("[layer] time:" + this.node.name);
        let firstTmxLayer = this._firstTmxLayer;
        if (!!firstTmxLayer) {
            this._cullingRect = firstTmxLayer._cullingRect;
            this._cullingDirty = firstTmxLayer._cacheCullingDirty;
            // console.timeEnd("[layer] time:" + this.node.name);
            return;
        }
        super.updateCulling();
        const camera = director.root!.batcher2D.getFirstRenderCamera(this.node);
        if (camera && !firstTmxLayer) {
            this._cacheCullingDirty = this._cullingDirty;
        }

        // console.timeEnd("[layer] time:" + this.node.name);


        // if (this.node.name === this._firstTmxLayer?.node.name) {
        //     console.log(`基础[Layer:${this.node.name}] Rect:`, this.cullingRect.leftDown, this.cullingRect.rightTop)
        // } else
        //     console.log(`[Layer:${this.node.name}] Rect:`, this.cullingRect.leftDown, this.cullingRect.rightTop);
    }
}

