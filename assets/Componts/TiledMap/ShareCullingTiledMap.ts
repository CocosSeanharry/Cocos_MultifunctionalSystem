import { _decorator, CCBoolean, Color, Node, Rect, Sprite, SpriteFrame, Texture2D, TiledLayer, TiledMap, TiledObjectGroup, Vec2 } from 'cc';
import { ShareCullingTiledLayer } from './ShareCullingTiledLayer';
const { ccclass, property } = _decorator;

// These classes exist in cocos/tiledmap/tiled-types, but Creator 3.5.2 does not
// export them from `cc`. Use their stable data shapes instead of importing engine
// private modules, which are unavailable in a project script/build.
type TiledChildInfo = {
    name: string;
    visible: boolean;
    opacity: number;
    offset: Vec2;
    [key: string]: any;
};

type ImageLayerNode = Node & {
    layerInfo: TiledChildInfo;
    _offset: Vec2;
};

function isTileLayerInfo(info: TiledChildInfo): boolean {
    return 'tiles' in info && 'layerSize' in info;
}

function isObjectGroupInfo(info: TiledChildInfo): boolean {
    return 'objects' in info && 'draworder' in info;
}

function isImageLayerInfo(info: TiledChildInfo): boolean {
    return 'width' in info && 'height' in info && !isTileLayerInfo(info) && !isObjectGroupInfo(info);
}

@ccclass('ShareCullingTiledMap')
export class ShareCullingTiledMap extends TiledMap {

    private firstTmxLayer: TiledLayer = null;

    @property({ visible: false })
    private _useFullLayerBounds: boolean = false;

    @property({
        type: CCBoolean,
        displayName: '按完整图层尺寸剔除',
        tooltip: '关闭：按首层实际有效瓦片的边界计算；开启：按首层完整宽高计算，避免首层外圈留空时裁掉其他层。仍保留相机视口剔除，各共享层需保持尺寸、偏移和变换一致。',
    })
    public get useFullLayerBounds(): boolean {
        return this._useFullLayerBounds;
    }

    public set useFullLayerBounds(value: boolean) {
        if (this._useFullLayerBounds === value) return;
        this._useFullLayerBounds = value;
        for (const layer of this.getLayers()) {
            (layer as ShareCullingTiledLayer).setUseFullLayerBounds(value);
        }
    }

    updateViewPort(): void {
        this.getLayers().forEach(childlayer => {
            childlayer.setCullingDirty(true)
            childlayer.markForUpdateRenderData(true)

        });

        // if (!this.firstTmxLayer) return;
        // this.firstTmxLayer.updateViewPort(x, y, width, height);
        // this.firstTmxLayer.setCullingDirty(true);
        // this.firstTmxLayer.markForUpdateRenderData(true);
    }

    _buildLayerAndGroup() {
        console.log("初始化构建！map")
        const tilesets = this._tilesets;
        const texGrids = this._texGrids;
        const animations = this._animations;
        texGrids.clear();

        for (let i = 0, l = tilesets.length; i < l; ++i) {
            const tilesetInfo = tilesets[i];
            if (!tilesetInfo) continue;
            if (!tilesetInfo.sourceImage) {
                console.warn(`Can't find the spriteFrame of tilesets ${i}`);
                continue;
            }
            fillTextureGrids(tilesetInfo, texGrids, tilesetInfo.sourceImage);
        }
        this._fillAniGrids(texGrids, animations);

        let layers = this._layers;
        let groups = this._groups;
        let images = this._images;
        const oldNodeNames: { [key: string]: boolean } = {};
        for (let i = 0, n = layers.length; i < n; i++) {
            oldNodeNames[layers[i].node.name] = true;
        }
        for (let i = 0, n = groups.length; i < n; i++) {
            oldNodeNames[groups[i].node.name] = true;
        }
        for (let i = 0, n = images.length; i < n; i++) {
            oldNodeNames[images[i].name] = true;
        }

        layers = this._layers = [];
        groups = this._groups = [];
        images = this._images = [];
        // 重建时重新选取共享源，避免首层引用自己而跳过剔除计算。
        this.firstTmxLayer = null;

        const mapInfo = this._mapInfo!;
        const node = this.node;
        const layerInfos = mapInfo.getAllChildren();
        const textures = this._textures;
        let maxWidth = 0;
        let maxHeight = 0;
        if (layerInfos && layerInfos.length > 0) {
            for (let i = 0, len = layerInfos.length; i < len; i++) {
                const layerInfo = layerInfos[i] as TiledChildInfo;
                const name = layerInfo.name;

                let child = this.node.getChildByName(name) as ImageLayerNode | null;
                oldNodeNames[name] = false;

                if (!child) {
                    child = new Node() as ImageLayerNode;
                    child.name = name;
                    child.layer = node.layer;
                    node.addChild(child);
                }

                child.setSiblingIndex(i);
                child.active = layerInfo.visible;

                if (isTileLayerInfo(layerInfo)) {
                    let layer: ShareCullingTiledLayer = child.getComponent(ShareCullingTiledLayer);
                    if (!layer) {
                        layer = child.addComponent(ShareCullingTiledLayer);
                    }

                    layer._init(layerInfo, mapInfo, tilesets, textures, texGrids, this.firstTmxLayer, this._useFullLayerBounds);
                    this.firstTmxLayer = this.firstTmxLayer || layer;
                    layer.enableCulling = this._enableCulling;

                    // tell the layerinfo to release the ownership of the tiles map.
                    layerInfo.ownTiles = false;
                    layers.push(layer);
                } else if (isObjectGroupInfo(layerInfo)) {
                    let group = child.getComponent(TiledObjectGroup);
                    if (!group) {
                        group = child.addComponent(TiledObjectGroup);
                    }
                    group._init(layerInfo as any, mapInfo, texGrids);
                    groups.push(group);
                } else if (isImageLayerInfo(layerInfo)) {
                    const spriteFrame = layerInfo.sourceImage;

                    child.layerInfo = layerInfo;
                    child._offset = new Vec2(layerInfo.offset.x, -layerInfo.offset.y);

                    let image = child.getComponent(Sprite);
                    if (!image) {
                        image = child.addComponent(Sprite);
                    }

                    const color = image.color as Color;
                    color.a *= layerInfo.opacity;

                    image.spriteFrame = spriteFrame!;
                    let width = spriteFrame!.width;
                    let height = spriteFrame!.height;
                    if (spriteFrame!.original) {
                        width = spriteFrame!.originalSize.width;
                        height = spriteFrame!.originalSize.height;
                    }

                    child._uiProps.uiTransformComp!.setContentSize(width, height);
                    //@ts-ignore
                    images.push(child);
                }

                maxWidth = Math.max(maxWidth, child._uiProps.uiTransformComp!.width);
                maxHeight = Math.max(maxHeight, child._uiProps.uiTransformComp!.height);
            }
        }

        const children = node.children;
        for (let i = 0, n = children.length; i < n; i++) {
            const c = children[i];
            if (oldNodeNames[c.name]) {
                c.destroy();
            }
        }

        this.node._uiProps.uiTransformComp!.setContentSize(maxWidth, maxHeight);
        this._syncAnchorPoint();
    }
}


export function fillTextureGrids(tileset: any, texGrids: any, spFrame?: SpriteFrame) {
    const spf: SpriteFrame = spFrame || tileset.sourceImage!;
    const tex: Texture2D = spf.texture as Texture2D;

    const collection = tileset.collection;

    if (!tileset.imageSize.width || !tileset.imageSize.height) {
        const sourceImage = tileset.sourceImage!;
        tileset.imageSize.width = sourceImage.width;
        tileset.imageSize.height = sourceImage.height;
    }

    const imageWidth = tileset.imageSize.width;
    const imageHeight = tileset.imageSize.height;

    const tw = tileset._tileSize.width;
    const th = tileset._tileSize.height;
    const texWidth = tex.width;
    const texHeight = tex.height;
    const spacing = tileset.spacing;
    const margin = tileset.margin;

    let count = 1;
    if (!collection) {
        const cols = Math.floor((imageWidth - margin * 2 + spacing) / (tw + spacing));
        const rows = Math.floor((imageHeight - margin * 2 + spacing) / (th + spacing));
        count = Math.max(1, rows * cols);
    }

    const firstGid = tileset.firstGid;
    let grid: any = null;
    let override = !!texGrids.get(firstGid);

    // Tiledmap may not be partitioned into blocks, resulting in a count value of 0

    const maxGid = (tileset.firstGid as unknown as number) + count;
    let gid = firstGid as unknown as number;
    for (; gid < maxGid; ++gid) {
        // Avoid overlapping
        if (override && !texGrids.get(gid)) {
            override = false;
        }
        if (!override && texGrids.get(gid)) {
            break;
        }

        grid = {
            tileset,
            x: 0,
            y: 0,
            width: tw,
            height: th,
            t: 0,
            l: 0,
            r: 0,
            b: 0,
            cx: 0,
            cy: 0,
            offsetX: 0,
            offsetY: 0,
            rotated: false,
            gid,
            spriteFrame: spf,
            texture: tex,
        };

        tileset.rectForGID(gid, grid);

        if (!spFrame || count > 1) {
            if (spFrame) {
                grid._name = spFrame.name;
                const lm = spFrame.unbiasUV[0];
                const bm = spFrame.rotated ? spFrame.unbiasUV[1] : spFrame.unbiasUV[5];
                grid.l = lm + (grid.x + 0.5) / texWidth;
                grid.t = bm + (grid.y + 0.5) / texHeight;
                grid.r = lm + (grid.x + grid.width - 0.5) / texWidth;
                grid.b = bm + (grid.y + grid.height - 0.5) / texHeight;
                grid._rect = new Rect(grid.x, grid.y, grid.width, grid.height);
            } else {
                grid.l = grid.x / texWidth;
                grid.t = grid.y / texHeight;
                grid.r = (grid.x + grid.width) / texWidth;
                grid.b = (grid.y + grid.height) / texHeight;
                grid._rect = new Rect(grid.x, grid.y, grid.width, grid.height);
            }
        } else if (spFrame.rotated) {
            grid._rotated = true;
            grid._name = spFrame.name;
            grid._rect = spFrame.getRect();
            grid.l = spFrame.unbiasUV[0];
            grid.t = spFrame.unbiasUV[1];
            grid.r = spFrame.unbiasUV[4];
            grid.b = spFrame.unbiasUV[3];
        } else {
            grid._name = spFrame.name;
            grid._rect = spFrame.getRect();
            grid.l = spFrame.unbiasUV[0];
            grid.t = spFrame.unbiasUV[5];
            grid.r = spFrame.unbiasUV[2];
            grid.b = spFrame.unbiasUV[1];
        }
        grid.cx = (grid.l + grid.r) / 2;
        grid.cy = (grid.t + grid.b) / 2;

        texGrids.set(gid, grid);
    }
}
