import {
    _decorator,
    Color,
    Component,
    director,
    gfx,
    Graphics,
    Label,
    Layers,
    Material,
    Node,
    profiler,
    sp,
    UITransform,
} from 'cc';
import { BatchedSpine } from '../scripts/BatchedSpine';
import { InstancedSpineBatch } from '../scripts/InstancedSpineBatch';

const { ccclass, property } = _decorator;

type RenderMode = 'native' | 'cpu_batch' | 'gpu_instancing' | 'webgl1_cpu';
type MixMode = 'single' | 'mixed';

interface SpinePerfResult {
    mode: string;
    spineCount: number;
    gpuInstancingCount: number;
    gpuSyncCount: number;
    samples: number;
    averageFPS: number;
    averageFrameMs: number;
    maxFrameMs: number;
    averageRenderMs: number;
    maxRenderMs: number;
    averageDrawCalls: number;
    averageInstances: number;
    averageTriangles: number;
    averageBatches2D: number;
}

interface BaselineSnapshot {
    modeLabel: string;
    drawCalls: number;
    fps: number;
    frameMs: number;
    spineCount: number;
}

interface UIButtonDef {
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
    label: Label;
    isActive: () => boolean;
    activeColor: Color;
    onClick: () => void;
}

const MODE_META: Record<RenderMode, { title: string; shortTitle: string; accent: Color }> = {
    native: {
        title: '原生未合批 (对照组)',
        shortTitle: '原生未合批',
        accent: new Color(248, 113, 113, 255),
    },
    cpu_batch: {
        title: '独立 CPU 合批 (BatchedSpine)',
        shortTitle: '独立 CPU 合批',
        accent: new Color(96, 165, 250, 255),
    },
    gpu_instancing: {
        title: 'GPU Instancing (InstancedSpineBatch)',
        shortTitle: 'GPU Instancing',
        accent: new Color(52, 211, 153, 255),
    },
    webgl1_cpu: {
        title: 'WebGL1 集中式 CPU 回退',
        shortTitle: 'WebGL1 CPU回退',
        accent: new Color(251, 191, 36, 255),
    },
};

const COUNT_OPTIONS = [50, 100, 200, 400];

@ccclass('SpineTest')
export class SpineTest extends Component {
    @property({ type: [sp.SkeletonData], tooltip: '演示用的 Spine 骨架数据列表（拖入 Food_1 / Food_2 / Food_3）' })
    public spineAssets: sp.SkeletonData[] = [];

    @property({ type: Material, tooltip: 'GPU Instancing 专用材质（instanced-spine.mtl）' })
    public instancedMaterial: Material | null = null;

    @property({ tooltip: 'Spine 播放的默认动画名' })
    public animationName = 'daiji2';

    @property({ tooltip: '点击 300 帧采样后先等待这些帧，排除切换瞬间波动。', min: 0 })
    public profileWarmupFrames = 30;

    @property({ tooltip: '预热完成后的采样帧数。', min: 1 })
    public profileSampleFrames = 300;

    private _stageRoot: Node | null = null;
    private _batchComp: InstancedSpineBatch | null = null;
    private _spines: BatchedSpine[] = [];
    private _basePositions: { x: number; y: number; phase: number }[] = [];

    private _renderMode: RenderMode = 'gpu_instancing';
    private _mixMode: MixMode = 'mixed';
    private _spineCount = 200;
    private _syncAnimation = true;
    private _enableMotion = false;
    private _motionTime = 0;
    private _hardwareInstancingSupported = false;

    private _hudRoot: Node | null = null;
    private _panelGraphics: Graphics | null = null;
    private _buttons: UIButtonDef[] = [];
    private _bannerLabel: Label | null = null;
    private _dcValueLabel: Label | null = null;
    private _metricsLabel: Label | null = null;
    private _compareLabel: Label | null = null;
    private _syncBtnLabel: Label | null = null;
    private _motionBtnLabel: Label | null = null;
    private _sampleBtnLabel: Label | null = null;

    private _uiRefreshTimer = 0;
    private _smoothedFps = 60;
    private _smoothedFrameMs = 16.6;
    private _smoothedRenderMs = 0;
    private _lastDrawCalls = 0;
    private _lastInstances = 0;
    private _lastBatches2D = 0;

    private _baseline: BaselineSnapshot | null = null;

    private _isProfiling = false;
    private _warmupLeft = 0;
    private _sampleCount = 0;
    private _frameTotal = 0;
    private _frameMax = 0;
    private _renderTotal = 0;
    private _renderMax = 0;
    private _drawCallsTotal = 0;
    private _instancesTotal = 0;
    private _trianglesTotal = 0;
    private _batchesTotal = 0;

    protected start(): void {
        this._hardwareInstancingSupported = !!director.root?.device.hasFeature(gfx.Feature.INSTANCED_ARRAYS);
        if (!profiler.isShowingStats()) {
            profiler.showStats();
        }

        this._ensureStageRoot();
        this._buildHud();
        this._rebuildSpines();
        this._applyRenderMode();
        this._redrawPanel();
        this._refreshHudText();
    }

    protected onDisable(): void {
        this._isProfiling = false;
    }

    public update(deltaTime: number): void {
        if (this._enableMotion && this._spines.length > 0) {
            this._motionTime += deltaTime * 2.6;
            for (let i = 0; i < this._spines.length; i++) {
                const spine = this._spines[i];
                const base = this._basePositions[i];
                const offsetX = Math.sin(this._motionTime + base.phase) * 14;
                const offsetY = Math.cos(this._motionTime * 1.3 + base.phase) * 8;
                spine.node.setPosition(base.x + offsetX, base.y + offsetY, 0);
            }
        }

        const frameMs = this._readCounter('frame', deltaTime * 1000);
        const renderMs = this._readCounter('render', 0);
        const device = director.root && (director.root.device as any);
        const drawCalls = device && typeof device.numDrawCalls === 'number' ? device.numDrawCalls : 0;
        const instances = device && typeof device.numInstances === 'number' ? device.numInstances : 0;
        const triangles = device && typeof device.numTris === 'number' ? device.numTris : 0;
        const batches2D = this._readBatches2D();

        const safeFrameMs = Math.max(0.1, frameMs);
        this._smoothedFrameMs = this._smoothedFrameMs * 0.88 + safeFrameMs * 0.12;
        this._smoothedFps = 1000 / Math.max(0.1, this._smoothedFrameMs);
        this._smoothedRenderMs = this._smoothedRenderMs * 0.88 + renderMs * 0.12;
        this._lastDrawCalls = drawCalls;
        this._lastInstances = instances;
        this._lastBatches2D = batches2D;

        if (this._isProfiling) {
            if (this._warmupLeft > 0) {
                this._warmupLeft--;
            } else {
                this._sampleCount++;
                this._frameTotal += frameMs;
                if (frameMs > this._frameMax) this._frameMax = frameMs;
                this._renderTotal += renderMs;
                if (renderMs > this._renderMax) this._renderMax = renderMs;
                this._drawCallsTotal += drawCalls;
                this._instancesTotal += instances;
                this._trianglesTotal += triangles;
                this._batchesTotal += batches2D;

                if (this._sampleCount >= Math.max(1, this.profileSampleFrames | 0)) {
                    this._finishProfile();
                }
            }
        }

        this._uiRefreshTimer += deltaTime;
        if (this._uiRefreshTimer >= 0.15) {
            this._uiRefreshTimer = 0;
            this._refreshHudText();
        }
    }

    /** 兼容旧按钮事件：开始性能采样统计 */
    public profeidCount(): void {
        this._startProfile();
    }

    private _ensureStageRoot(): void {
        let stage = this.node.getChildByName('StageRoot');
        if (!stage) {
            stage = new Node('StageRoot');
            stage.layer = Layers.Enum.UI_2D;
            stage.setParent(this.node);
        }
        stage.setPosition(-145, -20, 0);
        if (!stage.getComponent(UITransform)) {
            stage.addComponent(UITransform).setContentSize(640, 520);
        }

        let batch = stage.getComponent(InstancedSpineBatch);
        if (!batch) {
            batch = stage.addComponent(InstancedSpineBatch);
        }
        if (this.instancedMaterial) {
            batch.customMaterial = this.instancedMaterial;
        }
        batch.autoRescan = false;
        batch.enableWebGL1CpuFallback = true;
        batch.synchronizeAnimationFrame = this._syncAnimation;
        batch.synchronizeLoopAnimationsOnly = true;
        batch.cacheRelativeTransforms = !this._enableMotion;

        this._stageRoot = stage;
        this._batchComp = batch;
    }

    private _rebuildSpines(): void {
        if (!this._stageRoot) return;

        for (let i = this._stageRoot.children.length - 1; i >= 0; i--) {
            this._stageRoot.children[i].destroy();
        }
        this._stageRoot.removeAllChildren();
        this._spines.length = 0;
        this._basePositions.length = 0;

        const validAssets = this.spineAssets.filter((a) => !!a);
        if (validAssets.length === 0) return;

        const stageWidth = 610;
        const stageHeight = 500;
        const cols = Math.ceil(Math.sqrt(this._spineCount * (stageWidth / stageHeight)));
        const rows = Math.ceil(this._spineCount / cols);
        const cellW = stageWidth / Math.max(1, cols);
        const cellH = stageHeight / Math.max(1, rows);
        const scale = Math.min(1, Math.min(cellW / 86, cellH / 82) * 1.05);

        const assetCount = this._mixMode === 'mixed' ? validAssets.length : 1;

        // 按骨架类型连续分组排布，保证同图集 Spine 相邻以体现最佳合批效果
        for (let i = 0; i < this._spineCount; i++) {
            const groupIdx = Math.min(assetCount - 1, Math.floor((i * assetCount) / this._spineCount));
            const asset = validAssets[groupIdx];

            const col = i % cols;
            const row = Math.floor(i / cols);
            const x = -stageWidth * 0.5 + cellW * (col + 0.5);
            const y = stageHeight * 0.5 - cellH * (row + 0.5);

            const itemNode = new Node(`Spine_${i}`);
            itemNode.layer = Layers.Enum.UI_2D;
            itemNode.setParent(this._stageRoot);
            itemNode.setPosition(x, y, 0);
            itemNode.setScale(scale, scale, 1);

            const skel = itemNode.addComponent(BatchedSpine);
            skel.premultipliedAlpha = true;
            skel.setAnimationCacheMode(sp.Skeleton.AnimationCacheMode.SHARED_CACHE);
            skel.skeletonData = asset;
            skel.setAnimation(0, this.animationName, true);
            (skel as any)._accTime = (i % 13) * 0.08;

            this._spines.push(skel);
            this._basePositions.push({ x, y, phase: i * 0.37 });
        }
    }

    private _applyRenderMode(): void {
        if (!this._batchComp) return;

        const useInstancingBatch = this._renderMode === 'gpu_instancing' || this._renderMode === 'webgl1_cpu';
        const enableCpuBatch = this._renderMode !== 'native';

        this._batchComp.synchronizeAnimationFrame = this._syncAnimation;
        this._batchComp.cacheRelativeTransforms = !this._enableMotion;
        this._batchComp.enableWebGL1CpuFallback = this._renderMode === 'webgl1_cpu' || !this._hardwareInstancingSupported;
        (this._batchComp as any)._instancingSupported = this._renderMode === 'gpu_instancing'
            ? this._hardwareInstancingSupported
            : false;

        for (let i = 0; i < this._spines.length; i++) {
            const spine = this._spines[i];
            spine.enableBatchTest = enableCpuBatch;
            spine.enableGPUInstancing = useInstancingBatch;
            spine.enableGPUAnimationSync = this._syncAnimation;
        }

        if (useInstancingBatch) {
            this._batchComp.enabled = true;
            this._batchComp.refreshInstances();
        } else {
            this._batchComp.enabled = false;
        }

        this._redrawPanel();
        this._refreshHudText();
    }

    private _buildHud(): void {
        const hud = new Node('DemoHUD');
        hud.layer = Layers.Enum.UI_2D;
        hud.setParent(this.node);
        hud.addComponent(UITransform).setContentSize(960, 640);
        this._hudRoot = hud;

        const bgNode = new Node('PanelGraphics');
        bgNode.layer = Layers.Enum.UI_2D;
        bgNode.setParent(hud);
        bgNode.addComponent(UITransform).setContentSize(960, 640);
        this._panelGraphics = bgNode.addComponent(Graphics);

        // 顶部舞台信息条
        this._bannerLabel = this._createLabel(hud, 'BannerLabel', -145, 282, 620, 28, 17, new Color(226, 232, 240, 255), Label.HorizontalAlign.LEFT, true);

        // 右侧面板标题与核心指标
        this._createLabel(hud, 'PanelTitle', 330, 286, 256, 24, 16, new Color(241, 245, 249, 255), Label.HorizontalAlign.LEFT, true)
            .string = 'Spine 合批性能测试';
        this._dcValueLabel = this._createLabel(hud, 'DCValue', 330, 244, 256, 40, 30, MODE_META[this._renderMode].accent, Label.HorizontalAlign.LEFT, true);
        this._metricsLabel = this._createLabel(hud, 'Metrics', 330, 198, 256, 44, 13, new Color(203, 213, 225, 255), Label.HorizontalAlign.LEFT, false, 20);

        // 分区标题
        this._createLabel(hud, 'SecMode', 330, 152, 256, 18, 12, new Color(148, 163, 184, 255), Label.HorizontalAlign.LEFT, true)
            .string = '渲染模式切换';
        this._createLabel(hud, 'SecCount', 330, 6, 256, 18, 12, new Color(148, 163, 184, 255), Label.HorizontalAlign.LEFT, true)
            .string = '同屏 Spine 数量';
        this._createLabel(hud, 'SecMix', 330, -64, 256, 18, 12, new Color(148, 163, 184, 255), Label.HorizontalAlign.LEFT, true)
            .string = '骨架组合与功能开关';
        this._createLabel(hud, 'SecBench', 330, -178, 256, 18, 12, new Color(148, 163, 184, 255), Label.HorizontalAlign.LEFT, true)
            .string = '宣传对比统计';

        // 4 个渲染模式按钮
        const modeOrder: RenderMode[] = ['native', 'cpu_batch', 'gpu_instancing', 'webgl1_cpu'];
        for (let i = 0; i < modeOrder.length; i++) {
            const mode = modeOrder[i];
            const meta = MODE_META[mode];
            this._addButton(
                `mode_${mode}`,
                330,
                124 - i * 32,
                256,
                27,
                `${i + 1}. ${meta.shortTitle}`,
                meta.accent,
                () => this._renderMode === mode,
                () => {
                    this._renderMode = mode;
                    this._applyRenderMode();
                },
            );
        }

        // 4 个数量切换按钮
        const countBtnW = 59;
        const countGap = 6.6;
        const countStartX = 202 + countBtnW * 0.5;
        for (let i = 0; i < COUNT_OPTIONS.length; i++) {
            const count = COUNT_OPTIONS[i];
            this._addButton(
                `count_${count}`,
                countStartX + i * (countBtnW + countGap),
                -24,
                countBtnW,
                28,
                `${count}`,
                new Color(56, 189, 248, 255),
                () => this._spineCount === count,
                () => {
                    if (this._spineCount === count) return;
                    this._spineCount = count;
                    this._rebuildSpines();
                    this._applyRenderMode();
                },
            );
        }

        // 骨架组合 2 按钮
        this._addButton(
            'mix_single',
            264,
            -94,
            124,
            28,
            '单种骨架 (Food_1)',
            new Color(129, 140, 248, 255),
            () => this._mixMode === 'single',
            () => {
                if (this._mixMode === 'single') return;
                this._mixMode = 'single';
                this._rebuildSpines();
                this._applyRenderMode();
            },
        );
        this._addButton(
            'mix_multi',
            396,
            -94,
            124,
            28,
            '三种混排 (1~3)',
            new Color(129, 140, 248, 255),
            () => this._mixMode === 'mixed',
            () => {
                if (this._mixMode === 'mixed') return;
                this._mixMode = 'mixed';
                this._rebuildSpines();
                this._applyRenderMode();
            },
        );

        // 功能开关 2 按钮
        const syncBtn = this._addButton(
            'toggle_sync',
            264,
            -132,
            124,
            28,
            '帧同步: 开',
            new Color(45, 212, 191, 255),
            () => this._syncAnimation,
            () => {
                this._syncAnimation = !this._syncAnimation;
                this._applyRenderMode();
            },
        );
        this._syncBtnLabel = syncBtn.label;

        const motionBtn = this._addButton(
            'toggle_motion',
            396,
            -132,
            124,
            28,
            '动态移动: 关',
            new Color(244, 114, 182, 255),
            () => this._enableMotion,
            () => {
                this._enableMotion = !this._enableMotion;
                if (!this._enableMotion) {
                    for (let i = 0; i < this._spines.length; i++) {
                        const base = this._basePositions[i];
                        this._spines[i].node.setPosition(base.x, base.y, 0);
                    }
                    this._batchComp?.refreshCachedTransforms();
                }
                this._applyRenderMode();
            },
        );
        this._motionBtnLabel = motionBtn.label;

        // 宣传对比工具 2 按钮
        this._addButton(
            'record_baseline',
            264,
            -208,
            124,
            28,
            '记录当前为基准',
            new Color(251, 146, 60, 255),
            () => false,
            () => {
                this._baseline = {
                    modeLabel: MODE_META[this._renderMode].shortTitle,
                    drawCalls: this._lastDrawCalls,
                    fps: this._smoothedFps,
                    frameMs: this._smoothedFrameMs,
                    spineCount: this._spineCount,
                };
                this._refreshHudText();
            },
        );

        const sampleBtn = this._addButton(
            'start_sample',
            396,
            -208,
            124,
            28,
            '300帧均值采样',
            new Color(167, 139, 250, 255),
            () => this._isProfiling,
            () => this._startProfile(),
        );
        this._sampleBtnLabel = sampleBtn.label;

        // 底部对比结果展示区
        this._compareLabel = this._createLabel(hud, 'CompareLabel', 330, -264, 252, 62, 12, new Color(226, 232, 240, 255), Label.HorizontalAlign.LEFT, false, 18);
    }

    private _addButton(
        id: string,
        x: number,
        y: number,
        w: number,
        h: number,
        text: string,
        activeColor: Color,
        isActive: () => boolean,
        onClick: () => void,
    ): UIButtonDef {
        const node = new Node(`Btn_${id}`);
        node.layer = Layers.Enum.UI_2D;
        node.setParent(this._hudRoot!);
        node.setPosition(x, y, 0);
        node.addComponent(UITransform).setContentSize(w, h);

        const label = this._createLabel(node, 'Text', 0, 0, w - 8, h, 13, new Color(241, 245, 249, 255), Label.HorizontalAlign.CENTER, true);
        label.string = text;

        node.on(Node.EventType.TOUCH_END, () => {
            onClick();
            this._redrawPanel();
            this._refreshHudText();
        });

        const def: UIButtonDef = { id, x, y, w, h, label, isActive, activeColor, onClick };
        this._buttons.push(def);
        return def;
    }

    private _createLabel(
        parent: Node,
        name: string,
        x: number,
        y: number,
        w: number,
        h: number,
        fontSize: number,
        color: Color,
        align: number,
        isBold: boolean,
        lineHeight?: number,
    ): Label {
        const node = new Node(name);
        node.layer = Layers.Enum.UI_2D;
        node.setParent(parent);
        node.setPosition(x, y, 0);
        node.addComponent(UITransform).setContentSize(w, h);

        const label = node.addComponent(Label);
        label.fontSize = fontSize;
        label.lineHeight = lineHeight ?? Math.round(fontSize * 1.25);
        label.color = color;
        label.horizontalAlign = align;
        label.verticalAlign = Label.VerticalAlign.CENTER;
        label.overflow = Label.Overflow.SHRINK;
        label.isBold = isBold;
        label.cacheMode = Label.CacheMode.CHAR;
        return label;
    }

    private _redrawPanel(): void {
        const g = this._panelGraphics;
        if (!g) return;
        g.clear();

        // 顶部舞台状态栏背景
        this._drawRoundedBox(g, -468, 260, 646, 44, 10, new Color(24, 32, 48, 225), new Color(51, 65, 85, 200));
        // 舞台微弱边框
        this._drawRoundedBox(g, -468, -296, 646, 546, 12, new Color(15, 23, 38, 110), new Color(39, 51, 74, 160));

        // 右侧主面板背景
        this._drawRoundedBox(g, 190, -306, 280, 612, 14, new Color(23, 30, 46, 238), new Color(56, 72, 102, 220));
        // 指标卡片背景
        this._drawRoundedBox(g, 200, 170, 260, 100, 10, new Color(15, 23, 38, 240), MODE_META[this._renderMode].accent);
        // 底部对比结果卡片背景
        this._drawRoundedBox(g, 200, -296, 260, 66, 8, new Color(15, 23, 38, 230), new Color(51, 65, 85, 200));

        for (let i = 0; i < this._buttons.length; i++) {
            const btn = this._buttons[i];
            const active = btn.isActive();
            const fill = active
                ? new Color(btn.activeColor.r, btn.activeColor.g, btn.activeColor.b, 225)
                : new Color(36, 47, 68, 230);
            const stroke = active
                ? btn.activeColor
                : new Color(64, 80, 110, 200);
            this._drawRoundedBox(g, btn.x - btn.w * 0.5, btn.y - btn.h * 0.5, btn.w, btn.h, 6, fill, stroke);
            btn.label.color = active ? new Color(15, 23, 42, 255) : new Color(226, 232, 240, 255);
        }
    }

    private _drawRoundedBox(
        g: Graphics,
        x: number,
        y: number,
        w: number,
        h: number,
        r: number,
        fillColor: Color,
        strokeColor: Color,
    ): void {
        g.fillColor = fillColor;
        g.strokeColor = strokeColor;
        g.lineWidth = 1.5;
        g.roundRect(x, y, w, h, r);
        g.fill();
        g.stroke();
    }

    private _refreshHudText(): void {
        const meta = MODE_META[this._renderMode];
        const mixText = this._mixMode === 'mixed' ? '3种混排' : '单种骨架';

        if (this._bannerLabel) {
            this._bannerLabel.string = `  ${meta.title}   |   同屏 ${this._spineCount} Spine (${mixText})`;
        }
        if (this._dcValueLabel) {
            this._dcValueLabel.color = meta.accent;
            this._dcValueLabel.string = `DrawCall: ${this._lastDrawCalls}`;
        }
        if (this._metricsLabel) {
            this._metricsLabel.string =
                `FPS: ${this._smoothedFps.toFixed(1)}   Frame: ${this._smoothedFrameMs.toFixed(1)} ms\n` +
                `Render: ${this._smoothedRenderMs.toFixed(2)} ms   Batches: ${this._lastBatches2D}   Inst: ${this._lastInstances}`;
        }
        if (this._syncBtnLabel) {
            this._syncBtnLabel.string = `帧同步: ${this._syncAnimation ? '开' : '关'}`;
        }
        if (this._motionBtnLabel) {
            this._motionBtnLabel.string = `动态移动: ${this._enableMotion ? '开' : '关'}`;
        }
        if (this._sampleBtnLabel) {
            this._sampleBtnLabel.string = this._isProfiling
                ? `采样 ${this._sampleCount}/${this.profileSampleFrames}`
                : '300帧均值采样';
        }
        if (this._compareLabel) {
            if (this._isProfiling) {
                const status = this._warmupLeft > 0
                    ? `预热中 (剩余 ${this._warmupLeft} 帧)...`
                    : `正在采样: ${this._sampleCount} / ${this.profileSampleFrames} 帧`;
                this._compareLabel.string = `${status}\n完成后结果将输出到面板与控制台`;
            } else if (this._baseline) {
                const dcDiff = this._baseline.drawCalls - this._lastDrawCalls;
                const dcPct = this._baseline.drawCalls > 0
                    ? ((dcDiff / this._baseline.drawCalls) * 100).toFixed(1)
                    : '0.0';
                const frameDiff = this._baseline.frameMs - this._smoothedFrameMs;
                const sign = dcDiff >= 0 ? '-' : '+';
                this._compareLabel.string =
                    `对比基准 [${this._baseline.modeLabel}]:\n` +
                    `DC: ${this._baseline.drawCalls} -> ${this._lastDrawCalls} (${sign}${Math.abs(Number(dcPct))}%)\n` +
                    `Frame: ${this._baseline.frameMs.toFixed(1)}ms -> ${this._smoothedFrameMs.toFixed(1)}ms (${frameDiff >= 0 ? '-' : '+'}${Math.abs(frameDiff).toFixed(1)}ms)`;
            } else {
                this._compareLabel.string =
                    '提示：\n先切「原生未合批」点「记录当前为基准」，\n再切「GPU Instancing」即可显示降幅对比！';
            }
        }
    }

    private _startProfile(): void {
        this._resetProfile();
        this._warmupLeft = Math.max(0, this.profileWarmupFrames | 0);
        this._isProfiling = true;
        this._redrawPanel();
        this._refreshHudText();

        console.log('[SpineBatchDemo] 开始性能统计', {
            mode: MODE_META[this._renderMode].title,
            spineCount: this._spineCount,
            warmupFrames: this._warmupLeft,
            sampleFrames: Math.max(1, this.profileSampleFrames | 0),
        });
    }

    private _resetProfile(): void {
        this._sampleCount = 0;
        this._frameTotal = 0;
        this._frameMax = 0;
        this._renderTotal = 0;
        this._renderMax = 0;
        this._drawCallsTotal = 0;
        this._instancesTotal = 0;
        this._trianglesTotal = 0;
        this._batchesTotal = 0;
    }

    private _finishProfile(): void {
        this._isProfiling = false;
        const samples = Math.max(1, this._sampleCount);
        const averageFrameMs = this._frameTotal / samples;
        let gpuInstancingCount = 0;
        let gpuSyncCount = 0;

        for (let i = 0; i < this._spines.length; i++) {
            const spine = this._spines[i];
            if (spine.enableGPUInstancing) gpuInstancingCount++;
            if (spine.enableGPUInstancing && spine.enableGPUAnimationSync) gpuSyncCount++;
        }

        const result: SpinePerfResult = {
            mode: MODE_META[this._renderMode].shortTitle,
            spineCount: this._spines.length,
            gpuInstancingCount,
            gpuSyncCount,
            samples: this._sampleCount,
            averageFPS: this._round(averageFrameMs > 0 ? 1000 / averageFrameMs : 0),
            averageFrameMs: this._round(averageFrameMs),
            maxFrameMs: this._round(this._frameMax),
            averageRenderMs: this._round(this._renderTotal / samples),
            maxRenderMs: this._round(this._renderMax),
            averageDrawCalls: this._round(this._drawCallsTotal / samples),
            averageInstances: this._round(this._instancesTotal / samples),
            averageTriangles: this._round(this._trianglesTotal / samples),
            averageBatches2D: this._round(this._batchesTotal / samples),
        };

        if (this._compareLabel) {
            this._compareLabel.string =
                `[${result.mode}] ${result.samples}帧均值:\n` +
                `DC: ${result.averageDrawCalls} | FPS: ${result.averageFPS} | Inst: ${result.averageInstances}\n` +
                `Frame: ${result.averageFrameMs}ms (Max ${result.maxFrameMs}ms)`;
        }

        this._redrawPanel();
        console.log('[SpineBatchDemo] 性能统计完成', result);
        if ((console as any).table) {
            (console as any).table([result]);
        }
    }

    private _readCounter(name: string, fallback: number): number {
        const stats = (profiler as any)._stats;
        const counter = stats && stats[name] && stats[name].counter;
        if (!counter) return fallback;
        if (typeof counter.value === 'number') return counter.value;
        if (typeof counter.human === 'function') {
            const value = Number(counter.human());
            return Number.isFinite(value) ? value : fallback;
        }
        return fallback;
    }

    private _readBatches2D(): number {
        const root = director.root as any;
        const batches = root && root.batcher2D && root.batcher2D.batches;
        return batches && typeof batches.length === 'number' ? batches.length : 0;
    }

    private _round(value: number): number {
        return Math.round(value * 100) / 100;
    }
}
