import {
    _decorator,
    Color,
    director,
    Director,
    gfx,
    isValid,
    Mat4,
    Material,
    renderer,
    sp,
    UIRenderable,
    warn,
} from 'cc';
import { BatchedSpine } from './BatchedSpine';

const { ccclass, menu, property } = _decorator;

const VERTEX_FLOATS = 13;
const VERTEX_STRIDE = VERTEX_FLOATS * 4;
const INSTANCE_FLOATS = 12;
const INSTANCE_STRIDE = INSTANCE_FLOATS * 4;
const CPU_VERTEX_DIRTY = 1;
const CPU_INDEX_DIRTY = 2;
// WebGL2 将 Uint16 最大值作为 primitive restart，顶点索引最多使用 65534。
const MAX_BATCH_VERTICES = 65535;
const SNAPSHOT_SHRINK_DELAY = 120;
const SNAPSHOT_MIN_SHRINK_BYTES = 4096;

const enum SpineBlendMode {
    NORMAL = 0,
    ADDITIVE = 1,
    MULTIPLY = 2,
    SCREEN = 3,
}

const CPU_ATTRIBUTES: gfx.Attribute[] = [
    new gfx.Attribute(gfx.AttributeName.ATTR_POSITION, gfx.Format.RGB32F, false, 0, false),
    new gfx.Attribute(gfx.AttributeName.ATTR_TEX_COORD, gfx.Format.RG32F, false, 0, false),
    new gfx.Attribute(gfx.AttributeName.ATTR_COLOR, gfx.Format.RGBA32F, false, 0, false),
    new gfx.Attribute(gfx.AttributeName.ATTR_COLOR2, gfx.Format.RGBA32F, false, 0, false),
];

const GPU_ATTRIBUTES: gfx.Attribute[] = [
    ...CPU_ATTRIBUTES,
    new gfx.Attribute('a_instancedTransform0', gfx.Format.RGBA32F, false, 1, true),
    new gfx.Attribute('a_instancedTransform1', gfx.Format.RGBA32F, false, 1, true),
    new gfx.Attribute('a_instancedColor', gfx.Format.RGBA32F, false, 1, true),
];

interface FrameSegment {
    tex: any;
    blendMode: number;
    indexCount: number;
    vertexCount: number;
    vfCount: number;
}

interface AnimationFrame {
    segments: FrameSegment[];
    vertices: Float32Array;
    indices: Uint16Array;
}

interface ActiveGroup {
    frame: AnimationFrame | null;
    frames: AnimationFrame[];
    versions: number[];
    premultipliedAlpha: boolean;
    sourceMaterial: Material | null;
    instances: BatchedSpine[];
}

/** 仅保存当前显示帧的快照；引擎会原地重建缓存，不能只比较帧引用。 */
class FrameSnapshot {
    public vertices = new Float32Array(0);
    public indices = new Uint16Array(0);
    public segments: FrameSegment[] = [];
    public vertexFloatCount = 0;
    public indexCount = 0;
    public version = 0;
    public parts: AnimationFrame[][] | null = null;
    public vertexUnderuse = 0;
    public indexUnderuse = 0;
}

class GPUSlot {
    public vertexBuffer: gfx.Buffer | null = null;
    public indexBuffer: gfx.Buffer | null = null;
    public instanceBuffer: gfx.Buffer | null = null;
    public gpuInputAssemblers: gfx.InputAssembler[] = [];
    public cpuInputAssemblers: gfx.InputAssembler[] = [];
    public vertices = new Float32Array(0);
    public indices = new Uint16Array(0);
    public instanceData = new Float32Array(0);
    public vertexCapacity = 0;
    public indexCapacity = 0;
    public instanceCapacity = 0;
    public preparedInstanceCount = -1;
    public gpuFrame: AnimationFrame | null = null;
    public cpuFrames: AnimationFrame[] = [];
    public cpuVersions: number[] = [];
    public gpuVersion = -1;
    public gpuMode: boolean | null = null;
    /** CPU 回退按实例记录变化；只在容量增长时分配。 */
    public cpuDirty = new Uint8Array(0);

    public destroy(): void {
        for (let i = 0; i < this.gpuInputAssemblers.length; i++) {
            this.gpuInputAssemblers[i].destroy();
        }
        for (let i = 0; i < this.cpuInputAssemblers.length; i++) {
            this.cpuInputAssemblers[i].destroy();
        }
        this.gpuInputAssemblers.length = 0;
        this.cpuInputAssemblers.length = 0;
        this.cpuFrames.length = 0;
        this.vertexBuffer?.destroy();
        this.indexBuffer?.destroy();
        this.instanceBuffer?.destroy();
        this.vertexBuffer = null;
        this.indexBuffer = null;
        this.instanceBuffer = null;
    }
}

/**
 * 挂在一组 BatchedSpine 的共同祖先节点上。
 *
 * 限制：后代 Spine 必须使用 SHARED_CACHE，并且不能使用 Mask。
 * 同一连续组只有在共享同一个缓存帧和 PMA 状态时才会进入一次实例绘制。
 */
@ccclass('InstancedSpineBatch')
@menu('Spine/InstancedSpineBatch')
export class InstancedSpineBatch extends UIRenderable {
    @property({ tooltip: 'WebGL1 不支持 GPU Instancing 时，由管理器使用复用的顶点缓冲执行集中式 CPU 合批。' })
    public enableWebGL1CpuFallback: boolean = true;

    @property({ tooltip: '是否定时扫描后代 Spine。默认关闭；创建和销毁节点后请主动调用 refreshInstances()。' })
    public autoRescan: boolean = false;

    @property({
        tooltip: '开启自动扫描时的间隔帧数。',
        min: 1,
        visible() { return this.autoRescan; },
    })
    public rescanInterval: number = 30;

    @property({ tooltip: '将相同 SkeletonData、相同动画的子 Spine 统一为同一显示帧，以提高实例合并率。不会改动内部计时和事件。' })
    public synchronizeAnimationFrame: boolean = true;

    @property({
        tooltip: '开启时只同步循环动画；非循环动画保持独立帧、完成回调和触发时机。',
        visible() { return this.synchronizeAnimationFrame; },
    })
    public synchronizeLoopAnimationsOnly: boolean = true;

    private _cacheRelativeTransforms = true;

    @property({ tooltip: '预计算并缓存每个 Spine 相对于本节点的矩阵。内部节点变换后需调用 refreshCachedTransforms()；内部持续运动时请关闭。' })
    public get cacheRelativeTransforms(): boolean {
        return this._cacheRelativeTransforms;
    }

    public set cacheRelativeTransforms(value: boolean) {
        if (this._cacheRelativeTransforms === value) return;
        this._cacheRelativeTransforms = value;
        this._relativeMatrixCache.clear();
        if (value && this.isValid) {
            this.refreshCachedTransforms();
        }
    }

    private _instances: BatchedSpine[] = [];
    private _groups: ActiveGroup[] = [];
    private _slots: GPUSlot[] = [];
    private _activeGroupCount = 0;
    private _activeSlotCount = 0;
    private _frameSnapshots = new Map<AnimationFrame, FrameSnapshot>();
    private _activeFrames = new Set<AnimationFrame>();
    private _recycledSnapshots: FrameSnapshot[] = [];
    private _geometryVersion = 0;
    private _largeFrameGroup: ActiveGroup = {
        frame: null, frames: [], versions: [], instances: [], premultipliedAlpha: false, sourceMaterial: null,
    };
    /** 每种混合模式占两个槽位，按需创建非预乘和预乘透明度材质。 */
    private readonly _materialCache: renderer.MaterialInstance[] = [];
    private _synchronizedFrames = new Map<object, AnimationFrame>();
    private _synchronizationLeaders = new Map<object, BatchedSpine>();
    private _relativeMatrixCache = new Map<BatchedSpine, Mat4>();
    /** 每帧只计算一次批次根节点的世界矩阵逆矩阵。 */
    private readonly _batchWorldInverse = new Mat4();
    /** 复用的实例相对矩阵，避免在每帧为每个 Spine 创建 Mat4。 */
    private readonly _relativeMatrix = new Mat4();
    /** 复用的实例数据暂存区，既避免临时数组，也避免热路径中的逐字段函数调用。 */
    private readonly _instanceScratch = new Float32Array(INSTANCE_FLOATS);
    private _scanCountdown = 0;
    private _instancingSupported = false;
    /** 同一层只订阅一次本帧的绘制前事件。 */
    private _isRefreshPending = false;

    public onEnable(): void {
        super.onEnable();
        this._instancingSupported = !!director.root?.device.hasFeature(gfx.Feature.INSTANCED_ARRAYS);
        if (!this._instancingSupported) {
            warn(this.enableWebGL1CpuFallback
                ? '[InstancedSpineBatch] 当前设备不支持 GPU Instancing，已切换到集中式 CPU 合批。'
                : '[InstancedSpineBatch] 当前设备不支持 GPU Instancing，已回退到独立 BatchedSpine。');
        }
        this.requestRefreshInstances();
    }

    public onDisable(): void {
        this._cancelPendingRefresh();
        this._releaseInstances();
        super.onDisable();
    }

    public onDestroy(): void {
        this._releaseInstances();

        for (let i = 0; i < this._slots.length; i++) {
            this._slots[i].destroy();
        }
        this._slots.length = 0;

        for (const material of this._materialCache) {
            material?.destroy();
        }
        this._materialCache.length = 0;

        super.onDestroy();
    }

    /** 成员或模型变化时调用，在绘制前按最终层级刷新一次。 */
    public requestRefreshInstances(): void {
        if (this._isRefreshPending || !this.enabled || !this.node.activeInHierarchy) return;

        this._isRefreshPending = true;
        director.once(Director.EVENT_BEFORE_DRAW, this._refreshBeforeDraw, this);
    }

    private _refreshBeforeDraw(): void {
        this._isRefreshPending = false;
        if (this.enabledInHierarchy && isValid(this, true) && isValid(this.node, true)) {
            this.refreshInstances();
        }
    }

    private _cancelPendingRefresh(): void {
        if (!this._isRefreshPending) return;

        director.off(Director.EVENT_BEFORE_DRAW, this._refreshBeforeDraw, this);
        this._isRefreshPending = false;
    }

    /** 立即同步合批成员；同时满足此前排队的刷新请求。 */
    public refreshInstances(): void {
        this._cancelPendingRefresh();
        if (!this._canManageInstances()) {
            this._releaseInstances();
            this._instances.length = 0;
            return;
        }

        const candidates = this.node.getComponentsInChildren(BatchedSpine);
        const accepted: BatchedSpine[] = [];
        for (let i = 0; i < candidates.length; i++) {
            const item = candidates[i];
            if (!this._belongsToThisBatch(item)
                || !item.enableGPUInstancing
                || !item.isAnimationCached()) {
                continue;
            }
            accepted.push(item);
        }

        const acceptedSet = new Set(accepted);
        for (let i = 0; i < this._instances.length; i++) {
            const oldItem = this._instances[i];
            if (!acceptedSet.has(oldItem) && oldItem._gpuInstancingOwner === this) {
                oldItem.setGPUInstancingOwner(null);
            }
            if (!acceptedSet.has(oldItem)) {
                this._relativeMatrixCache.delete(oldItem);
            }
        }
        for (let i = 0; i < accepted.length; i++) {
            accepted[i].setGPUInstancingOwner(this);
        }
        this._instances = accepted;
        this._cacheMissingRelativeTransforms();
    }

    /**
     * 缓存模式下，修改 Spine 或中间节点的位置、旋转、缩放后调用。
     * 只重算矩阵，不重新扫描组件。
     */
    public refreshCachedTransforms(): void {
        this._relativeMatrixCache.clear();
        if (!this._cacheRelativeTransforms || this._instances.length === 0) return;

        this._updateBatchWorldInverse();
        for (let i = 0; i < this._instances.length; i++) {
            const item = this._instances[i];
            if (!item || !item.isValid) continue;
            const matrix = new Mat4();
            this._calculateRelativeMatrix(item, matrix);
            this._relativeMatrixCache.set(item, matrix);
        }
    }

    public updateAssembler(batcher: any): void {
        if (!this.enabledInHierarchy || !this._canManageInstances()) {
            if (this._instances.length > 0) {
                this._releaseInstances();
                this._instances.length = 0;
            }
            return;
        }
        if (this.autoRescan && --this._scanCountdown <= 0) {
            this._scanCountdown = Math.max(1, this.rescanInterval | 0);
            this.refreshInstances();
        }
        try {
            if (this._instancingSupported) {
                this._renderInstanced(batcher);
            } else {
                this._renderCPUFallback(batcher);
            }
        } catch (error) {
            // 准备阶段已写入 CPU 状态；上传失败时必须让下一次提交完整重试。
            for (let i = 0; i < this._slots.length; i++) this._invalidateSlot(this._slots[i]);
            this._activeSlotCount = 0;
            this._largeFrameGroup.frame = null;
            this._largeFrameGroup.frames.length = 0;
            this._largeFrameGroup.instances.length = 0;
            throw error;
        }
    }

    private _canManageInstances(): boolean {
        return this._instancingSupported
            ? !!this.customMaterial
            : this.enableWebGL1CpuFallback;
    }

    private _releaseInstances(): void {
        for (let i = 0; i < this._instances.length; i++) {
            const item = this._instances[i];
            if (item._gpuInstancingOwner === this) {
                item.setGPUInstancingOwner(null);
            }
        }
        this._synchronizationLeaders.clear();
        this._synchronizedFrames.clear();
        this._relativeMatrixCache.clear();
        this._frameSnapshots.clear();
        this._activeFrames.clear();
        this._recycledSnapshots.length = 0;
        this._largeFrameGroup.frame = null;
        this._largeFrameGroup.frames.length = 0;
        this._largeFrameGroup.instances.length = 0;
        this._groups.length = 0;
        this._activeGroupCount = 0;
        this._activeSlotCount = 0;
        for (let i = 0; i < this._slots.length; i++) this._invalidateSlot(this._slots[i]);
    }

    private _requestGroup(index: number): ActiveGroup {
        let group = this._groups[index];
        if (!group) {
            group = this._groups[index] = {
                frame: null,
                frames: [],
                versions: [],
                premultipliedAlpha: false,
                sourceMaterial: null,
                instances: [],
            };
        }
        group.instances.length = 0;
        group.frames.length = 0;
        group.versions.length = 0;
        return group;
    }

    private _buildGroups(): number {
        let groupCount = 0;
        let current: ActiveGroup | null = null;
        const active = this._activeFrames;
        active.clear();
        let lastActiveFrame: AnimationFrame | null = null;

        this._collectSynchronizedFrames();

        for (let i = 0; i < this._instances.length; i++) {
            const item = this._instances[i];
            if (!this._isRenderableInstance(item)) {
                continue;
            }
            const originalFrame = item._curFrame as unknown as AnimationFrame | null;
            const frame = this._resolveRenderFrame(item, originalFrame);
            if (!frame || !frame.vertices || !frame.indices || frame.segments.length === 0) {
                continue;
            }
            // 连续实例通常共享同一帧，不必为每个实例重复访问 Set。
            if (frame !== lastActiveFrame) {
                active.add(frame);
                lastActiveFrame = frame;
            }

            const pma = item.premultipliedAlpha;
            const sourceMaterial = this._instancingSupported ? null : item.customMaterial;
            if (!current
                || (this._instancingSupported
                    ? current.frame !== frame
                    : !this._areCPUFramesCompatible(current.frame, frame))
                || current.premultipliedAlpha !== pma
                || current.sourceMaterial !== sourceMaterial) {
                current = this._requestGroup(groupCount++);
                current.frame = frame;
                current.premultipliedAlpha = pma;
                current.sourceMaterial = sourceMaterial;
            }
            current.instances.push(item);
            current.frames.push(frame);
        }
        // 复用分组对象，但及时释放已退出分组的 Spine、帧和材质引用。
        for (let i = groupCount; i < this._activeGroupCount; i++) {
            const unused = this._groups[i];
            unused.frame = null;
            unused.frames.length = 0;
            unused.versions.length = 0;
            unused.instances.length = 0;
            unused.sourceMaterial = null;
        }
        this._activeGroupCount = groupCount;
        this._updateFrameSnapshots(groupCount);
        return groupCount;
    }

    private _updateFrameSnapshots(groupCount: number): void {
        const active = this._activeFrames;
        // 先回收已不显示的帧，再复用给新帧，避免随动画历史累积快照。
        const recycled = this._recycledSnapshots;
        recycled.length = 0;
        for (const [frame, snapshot] of this._frameSnapshots) {
            if (!active.has(frame)) {
                this._frameSnapshots.delete(frame);
                recycled.push(snapshot);
            }
        }
        for (const frame of active) {
            let snapshot = this._frameSnapshots.get(frame);
            const isNew = !snapshot;
            if (!snapshot) {
                snapshot = recycled.pop() || new FrameSnapshot();
                this._frameSnapshots.set(frame, snapshot);
            }
            let changed = isNew || snapshot.segments.length !== frame.segments.length;
            let vertexFloatCount = 0, indexCount = 0;
            for (let i = 0; i < frame.segments.length; i++) {
                const segment = frame.segments[i];
                const old = snapshot.segments[i];
                if (!old || old.tex !== segment.tex || old.blendMode !== segment.blendMode
                    || old.vertexCount !== segment.vertexCount || old.vfCount !== segment.vfCount
                    || old.indexCount !== segment.indexCount) {
                    snapshot.segments[i] = { ...segment };
                    changed = true;
                }
                vertexFloatCount += segment.vfCount;
                indexCount += segment.indexCount;
            }
            snapshot.segments.length = frame.segments.length;
            if (snapshot.vertexFloatCount !== vertexFloatCount || snapshot.indexCount !== indexCount) changed = true;
            snapshot.vertexFloatCount = vertexFloatCount;
            snapshot.indexCount = indexCount;
            if (snapshot.vertices.length < vertexFloatCount) {
                snapshot.vertices = new Float32Array(snapshot.vertices.length === 0
                    ? vertexFloatCount : this._nextPowerOfTwo(vertexFloatCount));
                changed = true;
            }
            if (snapshot.indices.length < indexCount) {
                snapshot.indices = new Uint16Array(snapshot.indices.length === 0
                    ? indexCount : this._nextPowerOfTwo(indexCount));
                changed = true;
            }
            // 新帧/布局变化已确定要上传，直接用 TypedArray 批量复制，不再逐元素比较。
            // 同一帧仍完整检测有效内容；找到首个变化后即可停止比较。
            const vertices = frame.vertices, indices = frame.indices;
            if (!changed) {
                const savedVertices = snapshot.vertices;
                for (let i = 0; i < vertexFloatCount; i++) {
                    if (savedVertices[i] !== vertices[i]) {
                        changed = true;
                        break;
                    }
                }
            }
            if (!changed) {
                const savedIndices = snapshot.indices;
                for (let i = 0; i < indexCount; i++) {
                    if (savedIndices[i] !== indices[i]) {
                        changed = true;
                        break;
                    }
                }
            }
            if (changed) {
                snapshot.vertices.set(vertexFloatCount === vertices.length ? vertices : vertices.subarray(0, vertexFloatCount));
                snapshot.indices.set(indexCount === indices.length ? indices : indices.subarray(0, indexCount));
                snapshot.version = ++this._geometryVersion;
                snapshot.parts = null;
            }
            // 大网格持续缩小时归还快照余量；短暂变小不分配，缩容也不改变几何版本。
            if (snapshot.vertices.byteLength > SNAPSHOT_MIN_SHRINK_BYTES
                && vertexFloatCount <= snapshot.vertices.length / 4) {
                if (++snapshot.vertexUnderuse >= SNAPSHOT_SHRINK_DELAY) {
                    const compact = new Float32Array(vertexFloatCount);
                    compact.set(snapshot.vertices.subarray(0, vertexFloatCount));
                    snapshot.vertices = compact;
                    snapshot.vertexUnderuse = 0;
                }
            } else {
                snapshot.vertexUnderuse = 0;
            }
            if (snapshot.indices.byteLength > SNAPSHOT_MIN_SHRINK_BYTES
                && indexCount <= snapshot.indices.length / 4) {
                if (++snapshot.indexUnderuse >= SNAPSHOT_SHRINK_DELAY) {
                    const compact = new Uint16Array(indexCount);
                    compact.set(snapshot.indices.subarray(0, indexCount));
                    snapshot.indices = compact;
                    snapshot.indexUnderuse = 0;
                }
            } else {
                snapshot.indexUnderuse = 0;
            }
        }
        let lastFrame: AnimationFrame | null = null;
        let version = 0;
        for (let g = 0; g < groupCount; g++) {
            const group = this._groups[g];
            for (let i = 0; i < group.frames.length; i++) {
                const frame = group.frames[i];
                if (frame !== lastFrame) {
                    version = this._frameSnapshots.get(frame)!.version;
                    lastFrame = frame;
                }
                group.versions[i] = version;
            }
        }
        recycled.length = 0;
    }

    private _areCPUFramesCompatible(left: AnimationFrame | null, right: AnimationFrame): boolean {
        if (left === right) return true;
        if (!left || left.segments.length !== right.segments.length) return false;
        for (let i = 0; i < left.segments.length; i++) {
            const a = left.segments[i];
            const b = right.segments[i];
            if (a.tex !== b.tex
                || a.blendMode !== b.blendMode
                || a.indexCount !== b.indexCount
                || a.vertexCount !== b.vertexCount
                || a.vfCount !== b.vfCount) {
                return false;
            }
        }
        return true;
    }

    /**
     * 为每个 AnimationCache 保留稳定的主实例，并同步同组内部时间。
     * 主实例隐藏/禁用时才切换；其他实例此前已经对齐，因此切换不会造成相位跳变。
     */
    private _collectSynchronizedFrames(): void {
        this._synchronizedFrames.clear();
        if (!this.synchronizeAnimationFrame) {
            this._synchronizationLeaders.clear();
            return;
        }

        for (let pass = 0; pass < 2; pass++) {
            for (let i = 0; i < this._instances.length; i++) {
                const item = this._instances[i];
                if (!this._isRenderableInstance(item)
                    || !this._canSynchronize(item)
                    || (pass === 0 ? item.paused : !item.paused)) {
                    continue;
                }
                const key = item.getGPUAnimationSyncKey();
                if (!key || this._synchronizedFrames.has(key)) continue;

                const savedLeader = this._synchronizationLeaders.get(key);
                const savedLeaderValid = !!savedLeader
                    && this._isRenderableInstance(savedLeader)
                    && this._canSynchronize(savedLeader)
                    && savedLeader.getGPUAnimationSyncKey() === key
                    && (pass === 0 ? !savedLeader.paused : savedLeader.paused);
                let leader = savedLeaderValid ? savedLeader! : item;
                let frame = leader._curFrame as unknown as AnimationFrame | null;

                // 保存的主实例尚未生成首帧时，使用当前候选，避免整个同步组短暂不显示。
                if (!frame && leader !== item) {
                    leader = item;
                    frame = item._curFrame as unknown as AnimationFrame | null;
                }
                if (!frame) continue;

                this._synchronizationLeaders.set(key, leader);
                this._synchronizedFrames.set(key, frame);
            }
        }

        // 将内部缓存时间也对齐，确保当前主实例隐藏后，替补实例仍处于同一相位。
        for (let i = 0; i < this._instances.length; i++) {
            const item = this._instances[i];
            if (!this._isRenderableInstance(item) || !this._canSynchronize(item)) continue;
            const key = item.getGPUAnimationSyncKey();
            const leader = key && this._synchronizationLeaders.get(key);
            if (leader && leader !== item) {
                item.synchronizeGPUAnimationStateFrom(leader);
            }
        }

        // 动画或 SkeletonData 切换后及时释放旧 key 和旧组件引用。
        for (const key of this._synchronizationLeaders.keys()) {
            if (!this._synchronizedFrames.has(key)) {
                this._synchronizationLeaders.delete(key);
            }
        }
    }

    private _resolveRenderFrame(
        item: BatchedSpine,
        originalFrame: AnimationFrame | null,
    ): AnimationFrame | null {
        if (!originalFrame || !this._canSynchronize(item)) return originalFrame;
        const key = item.getGPUAnimationSyncKey();
        return (key && this._synchronizedFrames.get(key)) || originalFrame;
    }

    private _canSynchronize(item: BatchedSpine): boolean {
        return this.synchronizeAnimationFrame
            && item.enableGPUAnimationSync
            && (!this.synchronizeLoopAnimationsOnly || item.isCurrentAnimationLooping());
    }

    private _isRenderableInstance(item: BatchedSpine): boolean {
        return item.enabledInHierarchy
            && item.node.activeInHierarchy
            && item.enableGPUInstancing
            && item.isAnimationCached()
            && item._gpuInstancingOwner === this;
    }

    /**
     * 仅由最近的可用 InstancedSpineBatch 管理，避免嵌套预制体中的父子管理器争抢。
     */
    private _belongsToThisBatch(item: BatchedSpine): boolean {
        let cursor = item.node;
        while (cursor && cursor !== this.node) {
            const nestedBatch = cursor.getComponent(InstancedSpineBatch);
            if (nestedBatch && nestedBatch !== this && nestedBatch.enabledInHierarchy) {
                return false;
            }
            cursor = cursor.parent!;
        }
        return cursor === this.node;
    }

    /** 自动扫描时只为新增的 Spine 建立缓存，已有缓存不会每隔 rescanInterval 被重算。 */
    private _cacheMissingRelativeTransforms(): void {
        if (!this._cacheRelativeTransforms
            || this._relativeMatrixCache.size === this._instances.length) {
            return;
        }

        this._updateBatchWorldInverse();
        for (let i = 0; i < this._instances.length; i++) {
            const item = this._instances[i];
            if (this._relativeMatrixCache.has(item)) continue;
            const matrix = new Mat4();
            this._calculateRelativeMatrix(item, matrix);
            this._relativeMatrixCache.set(item, matrix);
        }
    }

    private _updateBatchWorldInverse(): void {
        Mat4.invert(this._batchWorldInverse, this.node.worldMatrix);
    }

    private _calculateRelativeMatrix(item: BatchedSpine, out: Mat4): Mat4 {
        const node = item.node;
        // 直接子节点无需世界矩阵和 4x4 矩阵乘法。
        if (node.parent === this.node) {
            return Mat4.fromRTS(out, node.rotation, node.position, node.scale);
        }
        return Mat4.multiply(out, this._batchWorldInverse, node.worldMatrix);
    }

    private _invalidateSlot(slot: GPUSlot): void {
        slot.gpuFrame = null;
        slot.gpuVersion = -1;
        slot.cpuFrames.length = 0;
        slot.cpuVersions.length = 0;
        slot.preparedInstanceCount = -1;
    }

    private _finishRender(slotCount: number): void {
        // 闲置槽保留绘制缓冲供复用，但不能继续持有旧源帧或大骨架拆块副本。
        for (let i = slotCount; i < this._activeSlotCount; i++) this._invalidateSlot(this._slots[i]);
        this._activeSlotCount = slotCount;
    }

    private _requestSlot(index: number, gpu = this._instancingSupported): GPUSlot {
        const slot = this._slots[index] || (this._slots[index] = new GPUSlot());
        if (slot.gpuMode !== gpu) {
            this._invalidateSlot(slot);
            slot.gpuMode = gpu;
        }
        return slot;
    }

    private _ensureBuffers(
        slot: GPUSlot,
        vertexBytes: number,
        indexCount: number,
        instanceCount: number,
    ): void {
        const device = director.root!.device;
        const requiredVertices = Math.max(VERTEX_STRIDE, vertexBytes);
        const requiredIndices = Math.max(1, indexCount);
        const requiredInstances = Math.max(1, instanceCount);

        if (!slot.vertexBuffer) {
            slot.vertexCapacity = requiredVertices;
            slot.vertexBuffer = device.createBuffer(new gfx.BufferInfo(
                gfx.BufferUsageBit.VERTEX | gfx.BufferUsageBit.TRANSFER_DST,
                gfx.MemoryUsageBit.HOST | gfx.MemoryUsageBit.DEVICE,
                slot.vertexCapacity,
                VERTEX_STRIDE,
            ));
            slot.gpuFrame = null;
            slot.cpuFrames.length = 0;
        } else if (requiredVertices > slot.vertexCapacity) {
            slot.vertexCapacity = this._nextPowerOfTwo(requiredVertices);
            slot.vertexBuffer.resize(slot.vertexCapacity);
            slot.gpuFrame = null;
            slot.cpuFrames.length = 0;
        }

        if (!slot.indexBuffer) {
            slot.indexCapacity = requiredIndices;
            slot.indices = new Uint16Array(slot.indexCapacity);
            slot.indexBuffer = device.createBuffer(new gfx.BufferInfo(
                gfx.BufferUsageBit.INDEX | gfx.BufferUsageBit.TRANSFER_DST,
                gfx.MemoryUsageBit.HOST | gfx.MemoryUsageBit.DEVICE,
                slot.indexCapacity * 2,
                2,
            ));
            slot.gpuFrame = null;
            slot.cpuFrames.length = 0;
        } else if (requiredIndices > slot.indexCapacity) {
            slot.indexCapacity = this._nextPowerOfTwo(requiredIndices);
            slot.indices = new Uint16Array(slot.indexCapacity);
            slot.indexBuffer.resize(slot.indexCapacity * 2);
            slot.gpuFrame = null;
            slot.cpuFrames.length = 0;
        }

        if (!slot.instanceBuffer) {
            slot.instanceCapacity = requiredInstances;
            slot.instanceData = new Float32Array(slot.instanceCapacity * INSTANCE_FLOATS);
            slot.instanceBuffer = device.createBuffer(new gfx.BufferInfo(
                gfx.BufferUsageBit.VERTEX | gfx.BufferUsageBit.TRANSFER_DST,
                gfx.MemoryUsageBit.HOST | gfx.MemoryUsageBit.DEVICE,
                slot.instanceCapacity * INSTANCE_STRIDE,
                INSTANCE_STRIDE,
            ));
            slot.preparedInstanceCount = -1;
        } else if (requiredInstances > slot.instanceCapacity || requiredInstances * INSTANCE_STRIDE > slot.instanceBuffer.size) {
            slot.instanceCapacity = this._nextPowerOfTwo(requiredInstances);
            slot.instanceData = new Float32Array(slot.instanceCapacity * INSTANCE_FLOATS);
            slot.instanceBuffer.resize(slot.instanceCapacity * INSTANCE_STRIDE);
            slot.preparedInstanceCount = -1;
        }
    }

    private _ensureInputAssemblers(slot: GPUSlot, count: number): void {
        const device = director.root!.device;
        while (slot.gpuInputAssemblers.length < count) {
            slot.gpuInputAssemblers.push(device.createInputAssembler(new gfx.InputAssemblerInfo(
                GPU_ATTRIBUTES,
                [slot.vertexBuffer!, slot.instanceBuffer!],
                slot.indexBuffer!,
            )));
        }
    }

    private _uploadGeometry(slot: GPUSlot, frame: AnimationFrame, version: number): void {
        if (slot.gpuFrame === frame && slot.gpuVersion === version) return;

        const segments = frame.segments;
        let vertexOffset = 0;
        let indexOffset = 0;
        let vertexFloatCount = 0;

        for (let i = 0; i < segments.length; i++) {
            const segment = segments[i];
            const end = indexOffset + segment.indexCount;
            for (let j = indexOffset; j < end; j++) {
                slot.indices[j] = vertexOffset + frame.indices[j];
            }
            vertexOffset += segment.vertexCount;
            vertexFloatCount += segment.vfCount;
            indexOffset = end;
        }
        //@ts-ignore
        slot.vertexBuffer!.update(frame.vertices, vertexFloatCount * 4);
        //@ts-ignore
        slot.indexBuffer!.update(slot.indices, indexOffset * 2);
        slot.gpuFrame = frame;
        slot.gpuVersion = version;
    }

    private _uploadInstances(slot: GPUSlot, group: ActiveGroup): void {
        if (!this._prepareInstanceData(slot, group, 0, group.instances.length)) return;
        //@ts-ignore
        slot.instanceBuffer!.update(slot.instanceData, group.instances.length * INSTANCE_STRIDE);
    }

    private _prepareInstanceData(
        slot: GPUSlot,
        group: ActiveGroup,
        instanceStart: number,
        instanceCount: number,
        dirtyInstances?: Uint8Array,
    ): boolean {
        const data = slot.instanceData;
        const instances = group.instances;
        const scratch = this._instanceScratch;
        const countChanged = slot.preparedInstanceCount !== instanceCount;
        let changed = countChanged;
        for (let i = 0; i < instanceCount; i++) {
            let instanceChanged = countChanged;
            const spine = instances[instanceStart + i];
            const node = spine.node;
            const matrix = (this._cacheRelativeTransforms
                ? this._relativeMatrixCache.get(spine)
                : null) || this._calculateRelativeMatrix(spine, this._relativeMatrix);
            const color = spine.color;
            const alpha = node._uiProps.opacity;
            const rgbMultiplier = group.premultipliedAlpha ? alpha : 1;
            const offset = i * INSTANCE_FLOATS;

            scratch[0] = matrix.m00;
            scratch[1] = matrix.m04;
            scratch[2] = matrix.m01;
            scratch[3] = matrix.m05;
            scratch[4] = matrix.m12;
            scratch[5] = matrix.m13;
            scratch[6] = group.premultipliedAlpha ? 1 : 0;
            scratch[7] = 0;
            scratch[8] = color.r / 255 * rgbMultiplier;
            scratch[9] = color.g / 255 * rgbMultiplier;
            scratch[10] = color.b / 255 * rgbMultiplier;
            scratch[11] = alpha;
            for (let valueIndex = 0; valueIndex < INSTANCE_FLOATS; valueIndex++) {
                const dataIndex = offset + valueIndex;
                const value = scratch[valueIndex];
                if (data[dataIndex] !== value) {
                    data[dataIndex] = value;
                    instanceChanged = true;
                }
            }
            if (instanceChanged) changed = true;
            if (dirtyInstances) dirtyInstances[i] = instanceChanged ? CPU_VERTEX_DIRTY : 0;
        }
        slot.preparedInstanceCount = instanceCount;
        return changed;
    }

    private _renderInstanced(batcher: any): void {
        const groupCount = this._buildGroups();
        if (groupCount === 0) {
            this._finishRender(0);
            return;
        }

        if (this._cacheRelativeTransforms) {
            this._cacheMissingRelativeTransforms();
        } else {
            this._updateBatchWorldInverse();
        }
        let slotIndex = 0;
        for (let groupIndex = 0; groupIndex < groupCount; groupIndex++) {
            const group = this._groups[groupIndex];
            const frame = group.frame!;
            const segments = frame.segments;
            let totalIndexCount = 0;
            let vertexFloatCount = 0;
            for (let i = 0; i < segments.length; i++) {
                totalIndexCount += segments[i].indexCount;
                vertexFloatCount += segments[i].vfCount;
            }

            if (vertexFloatCount / VERTEX_FLOATS > MAX_BATCH_VERTICES) {
                slotIndex = this._renderLargeGroup(batcher, group, slotIndex);
                continue;
            }
            const slot = this._requestSlot(slotIndex++);
            this._ensureBuffers(slot, vertexFloatCount * 4, totalIndexCount, group.instances.length);
            this._ensureInputAssemblers(slot, segments.length);
            this._uploadGeometry(slot, frame, group.versions[0]);
            this._uploadInstances(slot, group);

            let firstIndex = 0;
            for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex++) {
                const segment = segments[segmentIndex];
                const ia = slot.gpuInputAssemblers[segmentIndex];
                ia.firstIndex = firstIndex;
                ia.indexCount = segment.indexCount;
                ia.instanceCount = group.instances.length;
                firstIndex += segment.indexCount;

                const material = this._getMaterial(segment.blendMode, group.premultipliedAlpha);
                batcher.commitIA(this, ia, segment.tex, material, this.node);
            }
        }
        this._finishRender(slotIndex);
    }

    /** 超大骨架的少见路径：逐段按完整三角形重新映射，不依赖手机的 Uint32 索引能力。 */
    private _getLargeFrameParts(frame: AnimationFrame, snapshot: FrameSnapshot): AnimationFrame[][] {
        if (snapshot.parts) return snapshot.parts;
        const parts: AnimationFrame[][] = [];
        const remap = new Map<number, number>();
        const vertices: number[] = [], indices: number[] = [];
        let vertexBase = 0, indexBase = 0;
        for (const segment of frame.segments) {
            if (segment.indexCount % 3 !== 0) throw new Error('[InstancedSpineBatch] 缓存索引不是完整三角形。');
            const segmentParts: AnimationFrame[] = [];
            parts.push(segmentParts);
            const flush = () => {
                if (indices.length === 0) return;
                segmentParts.push({
                    vertices: new Float32Array(vertices), indices: new Uint16Array(indices),
                    segments: [{
                        tex: segment.tex, blendMode: segment.blendMode,
                        vertexCount: vertices.length / VERTEX_FLOATS, vfCount: vertices.length, indexCount: indices.length,
                    }],
                });
                remap.clear();
                vertices.length = 0;
                indices.length = 0;
            };
            const end = indexBase + segment.indexCount;
            for (let triangle = indexBase; triangle < end; triangle += 3) {
                // 最坏新增三个顶点，始终在三角形边界拆块。
                if (remap.size + 3 > MAX_BATCH_VERTICES) flush();
                for (let k = 0; k < 3; k++) {
                    const sourceIndex = frame.indices[triangle + k];
                    if (sourceIndex >= segment.vertexCount) throw new Error('[InstancedSpineBatch] 缓存索引超出分段顶点范围。');
                    let localIndex = remap.get(sourceIndex);
                    if (localIndex === undefined) {
                        localIndex = remap.size;
                        remap.set(sourceIndex, localIndex);
                        const offset = (vertexBase + sourceIndex) * VERTEX_FLOATS;
                        for (let v = 0; v < VERTEX_FLOATS; v++) vertices.push(frame.vertices[offset + v]);
                    }
                    indices.push(localIndex);
                }
            }
            flush();
            vertexBase += segment.vertexCount;
            indexBase = end;
        }
        snapshot.parts = parts;
        return parts;
    }

    /** 普通 Web 骨架仍使用 GPU Instancing；超大骨架单独走有界的 CPU 分块路径。 */
    private _renderLargeGroup(batcher: any, group: ActiveGroup, slotIndex: number): number {
        const single = this._largeFrameGroup;
        single.premultipliedAlpha = group.premultipliedAlpha;
        // 保持普通合批的“分段→实例”顺序；透明重叠不能因跨过容量边界而改变。
        for (let segmentIndex = 0; segmentIndex < group.frame!.segments.length; segmentIndex++) {
            for (let i = 0; i < group.instances.length; i++) {
                const spine = group.instances[i];
                const snapshot = this._frameSnapshots.get(group.frames[i])!;
                const parts = this._getLargeFrameParts(group.frames[i], snapshot)[segmentIndex];
                single.instances[0] = spine;
                single.versions[0] = snapshot.version;
                for (const part of parts) {
                    single.frame = single.frames[0] = part;
                    const segment = part.segments[0];
                    const slot = this._requestSlot(slotIndex++, false);
                    this._ensureCPUFallbackBuffers(slot, segment.vfCount, segment.indexCount, 1);
                    this._ensureCPUInputAssemblers(slot, 1);
                    this._uploadCPUFallbackGeometry(slot, single, 0, 1, segment.vfCount, segment.indexCount);
                    const ia = slot.cpuInputAssemblers[0];
                    ia.firstIndex = 0;
                    ia.indexCount = segment.indexCount;
                    ia.instanceCount = 0;
                    batcher.commitIA(this, ia, segment.tex,
                        this._getCPUFallbackMaterial(spine, segment.blendMode, group.premultipliedAlpha), this.node);
                }
            }
        }
        single.frame = null;
        single.frames.length = 0;
        single.instances.length = 0;
        return slotIndex;
    }

    private _ensureCPUFallbackBuffers(
        slot: GPUSlot,
        vertexFloatCount: number,
        indexCount: number,
        instanceCount: number,
    ): void {
        const device = director.root!.device;
        const requiredVertexBytes = Math.max(VERTEX_STRIDE, vertexFloatCount * 4);
        const requiredIndices = Math.max(1, indexCount);
        const requiredInstances = Math.max(1, instanceCount);

        if (!slot.vertexBuffer) {
            slot.vertexCapacity = requiredVertexBytes;
            slot.vertices = new Float32Array(slot.vertexCapacity / 4);
            slot.vertexBuffer = device.createBuffer(new gfx.BufferInfo(
                gfx.BufferUsageBit.VERTEX | gfx.BufferUsageBit.TRANSFER_DST,
                gfx.MemoryUsageBit.HOST | gfx.MemoryUsageBit.DEVICE,
                slot.vertexCapacity,
                VERTEX_STRIDE,
            ));
            slot.cpuFrames.length = 0;
        } else if (requiredVertexBytes > slot.vertexCapacity) {
            slot.vertexCapacity = this._nextPowerOfTwo(requiredVertexBytes);
            slot.vertices = new Float32Array(slot.vertexCapacity / 4);
            slot.vertexBuffer.resize(slot.vertexCapacity);
            slot.cpuFrames.length = 0;
        }
        if (slot.vertices.length * 4 < requiredVertexBytes) {
            slot.vertices = new Float32Array(slot.vertexCapacity / 4);
            slot.cpuFrames.length = 0;
        }

        if (!slot.indexBuffer) {
            slot.indexCapacity = requiredIndices;
            slot.indices = new Uint16Array(slot.indexCapacity);
            slot.indexBuffer = device.createBuffer(new gfx.BufferInfo(
                gfx.BufferUsageBit.INDEX | gfx.BufferUsageBit.TRANSFER_DST,
                gfx.MemoryUsageBit.HOST | gfx.MemoryUsageBit.DEVICE,
                slot.indexCapacity * 2,
                2,
            ));
            slot.cpuFrames.length = 0;
        } else if (requiredIndices > slot.indexCapacity) {
            slot.indexCapacity = this._nextPowerOfTwo(requiredIndices);
            slot.indices = new Uint16Array(slot.indexCapacity);
            slot.indexBuffer.resize(slot.indexCapacity * 2);
            slot.cpuFrames.length = 0;
        }

        if (requiredInstances > slot.instanceCapacity) {
            slot.instanceCapacity = this._nextPowerOfTwo(requiredInstances);
            slot.instanceData = new Float32Array(slot.instanceCapacity * INSTANCE_FLOATS);
            slot.preparedInstanceCount = -1;
            slot.cpuFrames.length = 0;
        }
        if (slot.cpuDirty.length < requiredInstances) {
            slot.cpuDirty = new Uint8Array(slot.instanceCapacity);
        }
    }

    private _ensureCPUInputAssemblers(slot: GPUSlot, count: number): void {
        const device = director.root!.device;
        while (slot.cpuInputAssemblers.length < count) {
            slot.cpuInputAssemblers.push(device.createInputAssembler(new gfx.InputAssemblerInfo(
                CPU_ATTRIBUTES,
                [slot.vertexBuffer!],
                slot.indexBuffer!,
            )));
        }
    }

    private _uploadCPUFallbackGeometry(
        slot: GPUSlot,
        group: ActiveGroup,
        instanceStart: number,
        instanceCount: number,
        frameVertexFloatCount: number,
        frameIndexCount: number,
    ): void {
        const frame = group.frame!;
        const dirty = slot.cpuDirty;
        const instanceChanged = this._prepareInstanceData(slot, group, instanceStart, instanceCount, dirty);
        // 数量变化、缓冲扩容后必须重建全部索引；位移/颜色变化不影响三角形连接。
        const rebuildAll = slot.cpuFrames.length !== instanceCount;
        let indicesChanged = rebuildAll;
        slot.cpuFrames.length = instanceCount;
        for (let i = 0; i < instanceCount; i++) {
            const instanceFrame = group.frames[instanceStart + i];
            const version = group.versions[instanceStart + i];
            if (rebuildAll || slot.cpuFrames[i] !== instanceFrame || slot.cpuVersions[i] !== version) {
                slot.cpuFrames[i] = instanceFrame;
                slot.cpuVersions[i] = version;
                dirty[i] |= CPU_VERTEX_DIRTY | CPU_INDEX_DIRTY;
                indicesChanged = true;
            }
        }
        slot.cpuVersions.length = instanceCount;
        if (!instanceChanged && !indicesChanged) return;

        const output = slot.vertices;
        const state = slot.instanceData;
        const frameVertexCount = frameVertexFloatCount / VERTEX_FLOATS;

        for (let instanceIndex = 0; instanceIndex < instanceCount; instanceIndex++) {
            if (!(dirty[instanceIndex] & CPU_VERTEX_DIRTY)) continue;
            const source = group.frames[instanceStart + instanceIndex].vertices;
            const stateOffset = instanceIndex * INSTANCE_FLOATS;
            const m00 = state[stateOffset];
            const m04 = state[stateOffset + 1];
            const m01 = state[stateOffset + 2];
            const m05 = state[stateOffset + 3];
            const m12 = state[stateOffset + 4];
            const m13 = state[stateOffset + 5];
            const pma = state[stateOffset + 6];
            const colorR = state[stateOffset + 8];
            const colorG = state[stateOffset + 9];
            const colorB = state[stateOffset + 10];
            const alpha = state[stateOffset + 11];
            const outputBase = instanceIndex * frameVertexFloatCount;

            for (let sourceOffset = 0; sourceOffset < frameVertexFloatCount; sourceOffset += VERTEX_FLOATS) {
                const outputOffset = outputBase + sourceOffset;
                const x = source[sourceOffset];
                const y = source[sourceOffset + 1];
                output[outputOffset] = x * m00 + y * m04 + m12;
                output[outputOffset + 1] = x * m01 + y * m05 + m13;
                output[outputOffset + 2] = source[sourceOffset + 2];
                output[outputOffset + 3] = source[sourceOffset + 3];
                output[outputOffset + 4] = source[sourceOffset + 4];
                output[outputOffset + 5] = source[sourceOffset + 5] * colorR;
                output[outputOffset + 6] = source[sourceOffset + 6] * colorG;
                output[outputOffset + 7] = source[sourceOffset + 7] * colorB;
                output[outputOffset + 8] = source[sourceOffset + 8] * alpha;
                output[outputOffset + 9] = source[sourceOffset + 9] * colorR;
                output[outputOffset + 10] = source[sourceOffset + 10] * colorG;
                output[outputOffset + 11] = source[sourceOffset + 11] * colorB;
                output[outputOffset + 12] = Math.max(source[sourceOffset + 12], pma);
            }
        }

        // Creator 3.5.2 Buffer.update 从缓冲起点上传；保持一次顶点上传，避免绕过引擎调用 WebGL。
        slot.vertexBuffer!.update(output, frameVertexFloatCount * instanceCount * 4);
        if (!indicesChanged) return;

        let sourceIndexOffset = 0;
        let segmentVertexOffset = 0;
        let outputIndexOffset = 0;
        const segments = frame.segments;
        for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex++) {
            const segment = segments[segmentIndex];
            for (let instanceIndex = 0; instanceIndex < instanceCount; instanceIndex++) {
                if (!(dirty[instanceIndex] & CPU_INDEX_DIRTY)) {
                    outputIndexOffset += segment.indexCount;
                    continue;
                }
                const vertexBase = instanceIndex * frameVertexCount + segmentVertexOffset;
                const sourceIndices = group.frames[instanceStart + instanceIndex].indices;
                for (let index = 0; index < segment.indexCount; index++) {
                    slot.indices[outputIndexOffset++] = vertexBase + sourceIndices[sourceIndexOffset + index];
                }
            }
            sourceIndexOffset += segment.indexCount;
            segmentVertexOffset += segment.vertexCount;
        }

        slot.indexBuffer!.update(slot.indices, frameIndexCount * instanceCount * 2);
    }

    private _renderCPUFallback(batcher: any): void {
        const groupCount = this._buildGroups();
        if (groupCount === 0) {
            this._finishRender(0);
            return;
        }

        if (this._cacheRelativeTransforms) {
            this._cacheMissingRelativeTransforms();
        } else {
            this._updateBatchWorldInverse();
        }

        let slotIndex = 0;
        for (let groupIndex = 0; groupIndex < groupCount; groupIndex++) {
            const group = this._groups[groupIndex];
            const frame = group.frame!;
            const segments = frame.segments;
            let frameIndexCount = 0;
            let frameVertexFloatCount = 0;
            for (let i = 0; i < segments.length; i++) {
                frameIndexCount += segments[i].indexCount;
                frameVertexFloatCount += segments[i].vfCount;
            }

            const frameVertexCount = frameVertexFloatCount / VERTEX_FLOATS;
            if (frameVertexCount <= 0 || frameIndexCount <= 0) continue;
            if (frameVertexCount > MAX_BATCH_VERTICES) {
                slotIndex = this._renderLargeGroup(batcher, group, slotIndex);
                continue;
            }
            const maxInstancesPerDraw = Math.floor(MAX_BATCH_VERTICES / frameVertexCount);

            for (let instanceStart = 0; instanceStart < group.instances.length; instanceStart += maxInstancesPerDraw) {
                const instanceCount = Math.min(maxInstancesPerDraw, group.instances.length - instanceStart);
                const slot = this._requestSlot(slotIndex++);
                this._ensureCPUFallbackBuffers(
                    slot,
                    frameVertexFloatCount * instanceCount,
                    frameIndexCount * instanceCount,
                    instanceCount,
                );
                this._ensureCPUInputAssemblers(slot, segments.length);
                this._uploadCPUFallbackGeometry(
                    slot,
                    group,
                    instanceStart,
                    instanceCount,
                    frameVertexFloatCount,
                    frameIndexCount,
                );

                let firstIndex = 0;
                for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex++) {
                    const segment = segments[segmentIndex];
                    const ia = slot.cpuInputAssemblers[segmentIndex];
                    ia.firstIndex = firstIndex;
                    ia.indexCount = segment.indexCount * instanceCount;
                    ia.instanceCount = 0;
                    firstIndex += ia.indexCount;

                    const material = this._getCPUFallbackMaterial(
                        group.instances[instanceStart],
                        segment.blendMode,
                        group.premultipliedAlpha,
                    );
                    batcher.commitIA(this, ia, segment.tex, material, this.node);
                }
            }
        }
        this._finishRender(slotIndex);
    }

    private _getCPUFallbackMaterial(
        spine: BatchedSpine,
        blendMode: number,
        pma: boolean,
    ): renderer.MaterialInstance {
        let src = pma ? gfx.BlendFactor.ONE : gfx.BlendFactor.SRC_ALPHA;
        let dst = gfx.BlendFactor.ONE_MINUS_SRC_ALPHA;
        switch (blendMode) {
            case SpineBlendMode.ADDITIVE:
                dst = gfx.BlendFactor.ONE;
                break;
            case SpineBlendMode.MULTIPLY:
                src = gfx.BlendFactor.DST_COLOR;
                break;
            case SpineBlendMode.SCREEN:
                src = gfx.BlendFactor.ONE;
                dst = gfx.BlendFactor.ONE_MINUS_SRC_COLOR;
                break;
            default:
                break;
        }
        return spine.getCPUManagedMaterial(src, dst, sp.SpineMaterialType.TWO_COLORED);
    }

    private _getMaterial(blendMode: number, pma: boolean): renderer.MaterialInstance {
        // 最低位区分 PMA，避免每个渲染分段都拼接字符串。
        const materialIndex = (blendMode << 1) | (pma ? 1 : 0);
        let material = this._materialCache[materialIndex];
        if (material) {
            return material;
        }

        let src = pma ? gfx.BlendFactor.ONE : gfx.BlendFactor.SRC_ALPHA;
        let dst = gfx.BlendFactor.ONE_MINUS_SRC_ALPHA;
        switch (blendMode) {
            case SpineBlendMode.ADDITIVE:
                dst = gfx.BlendFactor.ONE;
                break;
            case SpineBlendMode.MULTIPLY:
                src = gfx.BlendFactor.DST_COLOR;
                break;
            case SpineBlendMode.SCREEN:
                src = gfx.BlendFactor.ONE;
                dst = gfx.BlendFactor.ONE_MINUS_SRC_COLOR;
                break;
            default:
                break;
        }

        material = new renderer.MaterialInstance({
            parent: this.customMaterial as Material,
            subModelIdx: 0,
            owner: this,
        });
        material.overridePipelineStates({
            blendState: {
                blendColor: Color.WHITE,
                targets: [{
                    blend: true,
                    blendEq: gfx.BlendOp.ADD,
                    blendAlphaEq: gfx.BlendOp.ADD,
                    blendSrc: src,
                    blendDst: dst,
                    blendSrcAlpha: src,
                    blendDstAlpha: dst,
                }],
            },
        });
        this._materialCache[materialIndex] = material;
        return material;
    }

    private _nextPowerOfTwo(value: number): number {
        let result = 1;
        while (result < value) result <<= 1;
        return result;
    }
}
