import { _decorator, sp, renderer, gfx, Material, builtinResMgr, Color, StencilManager } from 'cc';
const { ccclass, property, menu } = _decorator;

@ccclass('BatchedSpine')
@menu('Spine/BatchedSpine')
export class BatchedSpine extends sp.Skeleton {

    @property
    protected _enableBatchTest: boolean = true;

    /** 允许父节点上的 InstancedSpineBatch 接管；支持时使用 GPU Instancing，否则使用集中式 CPU 合批。仅支持缓存模式。 */
    @property({ tooltip: '允许父节点上的 InstancedSpineBatch 接管；支持时使用 GPU Instancing，否则使用集中式 CPU 合批。仅支持缓存模式。' })
    public enableGPUInstancing: boolean = true;

    /**允许父节点将本组件的显示帧与同类 Spine 同步。特殊动画可在播放前关闭。 */
    @property({ tooltip: '允许父节点将本组件的显示帧与同类 Spine 同步。特殊动画可在播放前关闭。' })
    public enableGPUAnimationSync: boolean = true;

    /** @internal InstancedSpineBatch 设置；非空时本组件只推进动画，不生成/提交独立网格。 */
    public _gpuInstancingOwner: object | null = null;

    /** @internal */
    public setGPUInstancingOwner(owner: object | null): void {
        if (this._gpuInstancingOwner === owner) return;
        this._gpuInstancingOwner = owner;
        if (owner) {
            this.destroyRenderData();
        } else if (this.isValid && this.enabledInHierarchy && (this as any)._skeleton) {
            (this as any)._flushAssembler();
        }
    }

    /** @internal 用缓存对象身份区分 SkeletonData + 动画名。 */
    public getGPUAnimationSyncKey (): object | null {
        return (this as any)._frameCache || null;
    }

    /** @internal _playTimes === 0 是 Cocos Spine 缓存模式中的循环动画。 */
    public isCurrentAnimationLooping (): boolean {
        return (this as any)._playTimes === 0;
    }

    /**
     * @internal 同步缓存动画的内部时间状态。
     * 仅在双方使用同一个 AnimationCache 时执行，避免 SkeletonData/动画切换时串帧。
     */
    public synchronizeGPUAnimationStateFrom (source: BatchedSpine): void {
        if (!source || this._frameCache !== source._frameCache) return;
        this._accTime = source._accTime;
        this._playCount = source._playCount;
        this._curFrame = source._curFrame;
    }

    @property({ tooltip: '开启后将会在 CPU 端将顶点转换到世界空间，并合并 DrawCall。' })
    get enableBatchTest() { return this._enableBatchTest; }
    set enableBatchTest(value) {
        if (value !== this._enableBatchTest) {
            this._enableBatchTest = value;
            (this as any)._cleanMaterialCache();
            this.markForUpdateRenderData();
        }
    }

    // 按基础材质对象分组；hash 相同的不同材质仍可能具有不同的 uniform 参数。
    // 同一基础材质的相同变体继续跨节点复用，保持合批能力。
    private static _globalMatCache = new Map<Material, Record<string, renderer.MaterialInstance>>();

    public static getDiagnostics() {
        let materials = 0;
        let invalid = 0;
        for (const variants of this._globalMatCache.values()) {
            for (const key in variants) {
                materials++;
                if (!variants[key].isValid) invalid++;
            }
        }
        return { materials, invalid };
    }

    /**
     * 1. 材质拦截
     */
    public getMaterialForBlendAndTint(src: gfx.BlendFactor, dst: gfx.BlendFactor, type: sp.SpineMaterialType): renderer.MaterialInstance {
        return this._getSharedMaterial(src, dst, type, !this._enableBatchTest);
    }

    /** @internal WebGL1 集中式 CPU 合批使用父节点矩阵，因此顶点保留在管理器局部空间。 */
    public getCPUManagedMaterial(src: gfx.BlendFactor, dst: gfx.BlendFactor, type: sp.SpineMaterialType): renderer.MaterialInstance {
        return this._getSharedMaterial(src, dst, type, true);
    }

    private _getSharedMaterial(
        src: gfx.BlendFactor,
        dst: gfx.BlendFactor,
        type: sp.SpineMaterialType,
        useLocal: boolean,
    ): renderer.MaterialInstance {
        let baseMat = this.customMaterial;
        if (!baseMat) {
            baseMat = builtinResMgr.get<Material>('default-spine-material');
        }

        const useTwoColor = (type === sp.SpineMaterialType.TWO_COLORED);

        let variants = BatchedSpine._globalMatCache.get(baseMat);
        if (!variants) {
            variants = {};
            BatchedSpine._globalMatCache.set(baseMat, variants);
        }
        // 基础材质的管线状态发生变化时，保留原有的 hash 变体区分。
        const matKey = `${baseMat.hash}_${type}_${src}_${dst}_${useLocal}`;

        let inst = variants[matKey];
        if (inst?.isValid) return inst;

        const matInfo = {
            parent: baseMat,
            subModelIdx: 0,
        };
        inst = new renderer.MaterialInstance(matInfo);

        inst.overridePipelineStates({
            blendState: {
                blendColor: Color.WHITE,
                targets: [{
                    blendEq: gfx.BlendOp.ADD,
                    blendAlphaEq: gfx.BlendOp.ADD,
                    blendSrc: src,
                    blendDst: dst,
                    blendSrcAlpha: src,
                    blendDstAlpha: dst,
                }],
            },
        });

        // 首次编译即传入正确的宏
        inst.recompileShaders({ TWO_COLORED: useTwoColor, USE_LOCAL: useLocal });
        variants[matKey] = inst;

        return inst;
    }

    /**
     * 2. CPU Bake
     */
    public updateAssembler(batcher: any) {
        if (this.enableGPUInstancing && this._gpuInstancingOwner && this.isAnimationCached()) {
            // 更换 SkeletonData 会由基类重新创建 RenderData；接管状态下及时释放。
            if (this._renderData) this.destroyRenderData();
            return;
        }

        // _renderFlag 只表示可绘制；只有组装器重写了局部顶点，才需要烘焙。
        // 否则重复提交时会把已经处于世界空间的顶点再次变换。
        const needBake = this._enableBatchTest && this._renderDataFlag;

        super.updateAssembler(batcher);

        if (needBake && this._renderData) {
            const rd = this._renderData;
            const chunk = rd.chunk;
            const vbuf = chunk.vb;

            const cached = this.isAnimationCached();
            const useTint = this.useTint || cached;
            const perVertexSize = useTint ? 13 : 9;
            let floatCount = rd.vertexCount * perVertexSize;
            if (cached) {
                // vertexCount 是预分配容量；缓存动画只转换当前帧实际写入的顶点。
                floatCount = 0;
                const segments = this._curFrame?.segments;
                if (segments) {
                    for (let i = 0; i < segments.length; i++) {
                        floatCount += segments[i].vfCount;
                    }
                }
            }
            if (floatCount === 0) return;

            // worldMatrix getter 内部已调用 updateWorldTransform。
            const worldMat = this.node.worldMatrix;

            const m00 = worldMat.m00, m01 = worldMat.m01, m02 = worldMat.m02, m12 = worldMat.m12;
            const m04 = worldMat.m04, m05 = worldMat.m05, m06 = worldMat.m06, m13 = worldMat.m13;
            const m08 = worldMat.m08, m09 = worldMat.m09, m10 = worldMat.m10, m14 = worldMat.m14;

            // 常规 2D 节点没有 XY/Z 交叉变换，每个顶点从 9 次乘法降到 5 次。
            // 保留 Z 缩放和位移；存在三维旋转时使用完整矩阵。
            if (m02 === 0 && m06 === 0 && m08 === 0 && m09 === 0) {
                for (let i = 0; i < floatCount; i += perVertexSize) {
                    const x = vbuf[i];
                    const y = vbuf[i + 1];
                    vbuf[i] = x * m00 + y * m04 + m12;
                    vbuf[i + 1] = x * m01 + y * m05 + m13;
                    vbuf[i + 2] = vbuf[i + 2] * m10 + m14;
                }
            } else {
                for (let i = 0; i < floatCount; i += perVertexSize) {
                    const x = vbuf[i];
                    const y = vbuf[i + 1];
                    const z = vbuf[i + 2];

                    vbuf[i] = x * m00 + y * m04 + z * m08 + m12;
                    vbuf[i + 1] = x * m01 + y * m05 + z * m09 + m13;
                    vbuf[i + 2] = x * m02 + y * m06 + z * m10 + m14;
                }
            }
        }
    }

    /**
     * 3. 拦截提交
     */
    protected _render(batcher: any) {
        if (!this._enableBatchTest) {
            super._render(batcher);
            return;
        }

        if (this._renderData && this._drawList) {
            const rd = this._renderData;
            const chunk = rd.chunk;
            const accessor = chunk.vertexAccessor;
            const meshBuffer = rd.getMeshBuffer()!;
            const origin = meshBuffer.indexOffset;
            const stencilManager = StencilManager.sharedManager!;
            const stencilHash = stencilManager.getStencilHash(stencilManager.stage);

            let indicesCount = 0;

            for (let i = 0; i < this._drawList.length; i++) {
                this._drawIdx = i;
                const dc = this._drawList.data[i];

                if (dc.texture) {
                    const firstIndex = origin + dc.indexOffset;
                    const indexCount = dc.indexCount;
                    indicesCount += indexCount;

                    let merged = false;
                    const texHash = dc.texture.getHash();

                    // 遇到普通 UI 时，强制刷新打断，保证层级正确
                    if (batcher._currMaterial !== batcher._emptyMaterial) {
                        batcher.autoMergeBatches(batcher._currComponent!);
                        batcher.resetRenderStates();
                    }

                    const batches = batcher.batches;
                    if (batches.length > 0) {
                        const lastBatch = batches.array[batches.length - 1];
                        const lastIA = lastBatch.inputAssembler;

                        // bufferBatch 由 DrawBatch2D.clear() 清空，避免对象池残留标签误合批。
                        // 必须属于同一 MeshBuffer；不同缓冲区的索引数值连续没有合批意义。
                        if (lastIA && lastBatch.bufferBatch === meshBuffer &&
                            lastBatch.descriptorSet === null &&
                            lastBatch.visFlags === this.node.layer &&
                            lastBatch.textureHash === texHash &&
                            (lastBatch as any)._rawMaterial === dc.material &&
                            (lastBatch as any)._spineStencilHash === stencilHash &&
                            lastBatch.texture === dc.texture.getGFXTexture() &&
                            lastBatch.sampler === dc.texture.getGFXSampler() &&
                            lastBatch.useLocalData === null &&
                            lastIA.firstIndex + lastIA.indexCount === firstIndex) {

                            lastIA.indexCount += indexCount;
                            merged = true;
                        }
                    }

                    if (!merged) {
                        const ia = meshBuffer.requireFreeIA(batcher.device);
                        ia.firstIndex = firstIndex;
                        ia.indexCount = indexCount;

                        // 提交全新批次
                        batcher.commitIA(this, ia, dc.texture, dc.material, null);

                        // descriptorSet 在 Canvas 遍历完成后才设置，已提交的批次不再扩展。
                        const newBatch = batches.array[batches.length - 1];
                        newBatch.bufferBatch = meshBuffer;
                        (newBatch as any)._rawMaterial = dc.material;
                        (newBatch as any)._spineStencilHash = stencilHash;
                    }
                }
            }

            const subIndices = rd.indices!.subarray(0, indicesCount);
            accessor.appendIndices(chunk.bufferId, subIndices);
            accessor.getMeshBuffer(chunk.bufferId).setDirty();
        }
    }

    public clearTracks() {
        if (!this.isAnimationCached()) {
            super.clearTracks()
        }
    }
}
