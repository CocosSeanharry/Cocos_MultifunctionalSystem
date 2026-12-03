import { _decorator, Component, Enum, EventTouch, isValid, Mask, Node, Sprite, SpriteFrame, UITransform, warn } from 'cc';

const { ccclass, property, menu, requireComponent, disallowMultiple } = _decorator;

export enum ExpandablePanelAxis { Horizontal, Vertical }
export type ExpandablePanelPhase = 'beforeExpand' | 'afterExpand' | 'beforeCollapse' | 'afterCollapse';

export interface ExpandablePanelContext
{
    readonly panel: ExpandablePanel;
    readonly expanded: boolean;
    readonly phase: ExpandablePanelPhase;
    /** 禁用、销毁或 cancel 后变为 true；业务异步任务需自行检查此值。 */
    readonly cancelled: boolean;
}

export type ExpandablePanelHandler = (context: ExpandablePanelContext) => void | Promise<void>;

/** 直接调用绑定组件的方法以保留返回的 Promise，不依赖 EventHandler 私有字段。 */
@ccclass('ExpandablePanelCallback')
export class ExpandablePanelCallback
{
    @property({ type: Component, displayName: '目标组件', tooltip: '拖入包含回调方法的组件；方法签名：(context, customEventData) => void | Promise<void>' })
    public target: Component = null;

    @property({ displayName: '方法名', tooltip: '填写目标组件的公开方法名，区分大小写' })
    public method: string = '';

    @property({ displayName: '自定义参数' })
    public customEventData: string = '';

    @property({ displayName: '等待完成', tooltip: '等待方法返回的 Promise；不勾选则启动回调后继续动画/后续回调' })
    public wait: boolean = true;
}

interface RuntimeCallback { handler: ExpandablePanelHandler; wait: boolean; }
interface PanelOperation
{
    cancelled: boolean;
    cancellation: Promise<boolean>;
    cancel: () => void;
}
interface LengthAnimation
{
    from: number;
    to: number;
    elapsed: number;
    duration: number;
    expanded: boolean;
    complete: () => void;
}

/**
 * 改变根节点长度，以独立 Viewport 的矩形 Mask 逐步露出其子 Item。
 * Viewport 必须是直属子节点；内容按展开尺寸布局，不能随根节点尺寸重排。
 * 根锚点决定伸缩方向：横向 anchorX=0 向右、1 向左；纵向 anchorY=1 向下。
 */
@ccclass('ExpandablePanel')
@menu('自定义组件/UI/ExpandablePanel（伸缩面板）')
@requireComponent(UITransform)
@disallowMultiple(true)
export class ExpandablePanel extends Component
{
    @property({ type: Enum(ExpandablePanelAxis), displayName: '伸缩方向' })
    public axis: ExpandablePanelAxis = ExpandablePanelAxis.Horizontal;

    @property({ min: 0, displayName: '收起长度', tooltip: '根节点收起时的宽/高，包含常驻按钮区' })
    public collapsedLength: number = 160;

    @property({ min: 0, displayName: '展开长度', tooltip: '根节点展开时的宽/高，不能小于收起长度' })
    public expandedLength: number = 760;

    @property({ min: 0, displayName: '动画时长', tooltip: '单位秒；0 为立即完成' })
    public duration: number = 0.35;

    @property({ displayName: '初始展开' })
    public initiallyExpanded: boolean = false;

    @property({ type: Node, displayName: '裁剪节点', tooltip: '必填，直属子节点；Item 放在其内部。运行时自动添加矩形 Mask，并同步位置、锚点和尺寸' })
    public viewport: Node = null;

    @property({ type: Node, displayName: '点击范围', tooltip: '可选；未指定则根节点整个 UITransform 区域可点击。运行中修改后调用 refreshClickTarget()' })
    public clickTarget: Node = null;

    @property({ type: Sprite, displayName: '状态图片组件', tooltip: '可选，通常绑定箭头 Sprite；尺寸模式建议 CUSTOM' })
    public stateSprite: Sprite = null;

    @property({ displayName: '使用两张状态图片', tooltip: 'false：绑定一张状态图片，按伸缩方向镜像切换。true：分别绑定展开图、收起图，不镜像。代码参数保留 mirrorStateImage' })
    public mirrorStateImage: boolean = false;

    @property({
        type: SpriteFrame, displayName: '状态图片',
        tooltip: '收起状态的原图，展开时水平翻转 X 或垂直翻转 Y',
        visible(this: ExpandablePanel) { return !this.mirrorStateImage; },
    })
    public singleSpriteFrame: SpriteFrame = null;

    @property({
        type: SpriteFrame, displayName: '展开状态图片',
        tooltip: '完全展开时显示的图片',
        visible(this: ExpandablePanel) { return this.mirrorStateImage; },
    })
    public expandedSpriteFrame: SpriteFrame = null;

    @property({
        type: SpriteFrame, displayName: '收起状态图片',
        tooltip: '完全收起时显示的图片',
        visible(this: ExpandablePanel) { return this.mirrorStateImage; },
    })
    public collapsedSpriteFrame: SpriteFrame = null;

    @property({ type: [ExpandablePanelCallback], displayName: '展开前回调' })
    public beforeExpand: ExpandablePanelCallback[] = [];

    @property({ type: [ExpandablePanelCallback], displayName: '展开后回调' })
    public afterExpand: ExpandablePanelCallback[] = [];

    @property({ type: [ExpandablePanelCallback], displayName: '收起前回调' })
    public beforeCollapse: ExpandablePanelCallback[] = [];

    @property({ type: [ExpandablePanelCallback], displayName: '收起后回调' })
    public afterCollapse: ExpandablePanelCallback[] = [];

    private _transform: UITransform = null;
    private _viewportTransform: UITransform = null;
    private _boundClickTarget: Node = null;
    private _stateImageNode: Node = null;
    private _stateImageScale: { x: number; y: number; z: number } = null;
    private _stateImageMirrored = false;
    private _expanded = false;
    private _ready = false;
    private _active = false;
    private _cancelVersion = 0;
    private _operation: PanelOperation = null;
    private _animation: LengthAnimation = null;
    private _touchId: number = null;
    private _touchX = 0;
    private _touchY = 0;
    private _dragged = false;
    private _callbacks: Record<ExpandablePanelPhase, RuntimeCallback[]> = {
        beforeExpand: [], afterExpand: [], beforeCollapse: [], afterCollapse: [],
    };

    /** 最近完成长度动画的状态；等待前回调/动画期间仍是原状态。 */
    public get isExpanded(): boolean { return this._expanded; }
    public get isBusy(): boolean { return this._operation !== null; }
    public get currentLength(): number
    {
        if (!this._transform) return 0;
        return this.axis === ExpandablePanelAxis.Horizontal ? this._transform.width : this._transform.height;
    }

    protected onLoad(): void
    {
        this._transform = this.getComponent(UITransform);
        if (!isValid(this.viewport) || this.viewport.parent !== this.node)
        {
            warn('[ExpandablePanel] 请绑定一个直属子节点作为裁剪节点。');
            return;
        }
        // Mask 是渲染组件，使用独立节点，避免与背景 Sprite 争用同一节点。
        if (this.viewport.getComponent(Sprite))
        {
            warn('[ExpandablePanel] 裁剪节点不能同时挂 Sprite；背景请放到兄弟节点。');
            return;
        }
        this._viewportTransform = this.viewport.getComponent(UITransform) || this.viewport.addComponent(UITransform);
        const mask = this.viewport.getComponent(Mask) || this.viewport.addComponent(Mask);
        mask.type = Mask.Type.RECT;
        mask.inverted = false;
        mask.enabled = true;
        this.viewport.setPosition(0, 0, 0);
        this.viewport.setScale(1, 1, 1);
        this.viewport.angle = 0;
        this._expanded = this.initiallyExpanded;
        this._ready = true;
        this.applyStableState();
    }

    protected onEnable(): void
    {
        this._active = true;
        this.refreshClickTarget();
    }

    protected onDisable(): void
    {
        this._active = false;
        this.unbindClickTarget();
        this.cancel();
    }

    protected onDestroy(): void
    {
        this._active = false;
        this.unbindClickTarget();
        this.cancel();
        for (const phase of Object.keys(this._callbacks)) this._callbacks[phase].length = 0;
        this._ready = false;
    }

    protected update(dt: number): void
    {
        const animation = this._animation;
        if (!animation) return;
        if (!this.visualsValid()) { this.cancel(); return; }
        animation.elapsed += Math.max(0, dt);
        const t = Math.min(1, animation.elapsed / animation.duration);
        const eased = animation.expanded
            ? 1 - Math.pow(1 - t, 3)
            : (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
        this.applyLength(animation.from + (animation.to - animation.from) * eased);
        if (t === 1)
        {
            this._animation = null;
            animation.complete();
        }
    }

    public expand(animated: boolean = true): Promise<boolean> { return this.setExpanded(true, animated); }
    public collapse(animated: boolean = true): Promise<boolean> { return this.setExpanded(false, animated); }
    public toggle(): Promise<boolean> { return this.setExpanded(!this._expanded); }

    /** true：流程完成或已处于目标状态。false：忙碌、不可用、取消或等待回调失败。 */
    public async setExpanded(expanded: boolean, animated: boolean = true): Promise<boolean>
    {
        if (!this._active || !this.visualsValid() || this.isBusy) return false;
        if (this._expanded === expanded) return true;
        let cancel: () => void;
        const cancellation = new Promise<boolean>(resolve => { cancel = () => resolve(false); });
        const operation: PanelOperation = { cancelled: false, cancellation, cancel };
        this._operation = operation;
        try
        {
            return await Promise.race([this.transition(expanded, animated, operation), cancellation]);
        }
        catch (error)
        {
            if (!operation.cancelled)
            {
                warn('[ExpandablePanel] 等待回调失败，已结束本次切换：', error);
                this.applyStableState();
            }
            return false;
        }
        finally
        {
            if (this._operation === operation) this._operation = null;
        }
    }

    /** 先执行检查器回调，再执行代码注册回调；同组按注册顺序执行。 */
    public addCallback(phase: ExpandablePanelPhase, handler: ExpandablePanelHandler, wait: boolean = true): () => void
    {
        const entries = this._callbacks[phase];
        const entry = { handler, wait };
        entries.push(entry);
        return () => {
            const index = entries.indexOf(entry);
            if (index >= 0) entries.splice(index, 1);
        };
    }

    /** 取消流程并恢复最近稳定状态，不触发完成回调；业务自己的 Promise 不会被强制中断。 */
    public cancel(): void
    {
        // 即使动画已完成，仍可能有不等待的业务回调在运行。
        this._cancelVersion++;
        const operation = this._operation;
        if (!operation) return;
        operation.cancelled = true;
        this._operation = null;
        const animation = this._animation;
        this._animation = null;
        animation?.complete();
        operation.cancel();
        this.applyStableState();
    }

    public refreshClickTarget(): void
    {
        this.unbindClickTarget();
        if (!this._active || !this._ready) return;
        const target = this.clickTarget || this.node;
        if (!isValid(target) || !target.getComponent(UITransform))
        {
            warn('[ExpandablePanel] 点击范围节点需要 UITransform。');
            return;
        }
        this._boundClickTarget = target;
        // 捕获阶段也能收到子 Button 的事件，不打断它们原本的业务回调。
        target.on(Node.EventType.TOUCH_START, this.onTouchStart, this, true);
        target.on(Node.EventType.TOUCH_MOVE, this.onTouchMove, this, true);
        target.on(Node.EventType.TOUCH_END, this.onTouchEnd, this, true);
        target.on(Node.EventType.TOUCH_CANCEL, this.onTouchCancel, this, true);
    }

    private async transition(expanded: boolean, animated: boolean, operation: PanelOperation): Promise<boolean>
    {
        await this.runCallbacks(expanded ? 'beforeExpand' : 'beforeCollapse', expanded, operation);
        if (operation.cancelled) return false;
        if (!this.visualsValid()) { this.cancel(); return false; }
        // 收起时整组停用；展开前回调完成后再激活，保留逐步露出的动画。
        if (expanded) this.viewport.active = true;
        // 子节点 onEnable 可能同步取消流程或销毁界面。
        if (operation.cancelled) return false;
        if (!this.visualsValid()) { this.cancel(); return false; }
        const to = this.targetLength(expanded);
        const seconds = animated && Number.isFinite(this.duration) ? Math.max(0, this.duration) : 0;
        if (seconds > 0 && this.currentLength !== to)
        {
            await new Promise<void>(resolve => {
                this._animation = { from: this.currentLength, to, duration: seconds, elapsed: 0, expanded, complete: resolve };
            });
        }
        if (operation.cancelled) return false;
        this._expanded = expanded;
        this.applyStableState();
        await this.runCallbacks(expanded ? 'afterExpand' : 'afterCollapse', expanded, operation);
        return !operation.cancelled;
    }

    private async runCallbacks(phase: ExpandablePanelPhase, expanded: boolean, operation: PanelOperation): Promise<void>
    {
        const panel = this;
        const version = this._cancelVersion;
        const context: ExpandablePanelContext = {
            panel, phase, expanded,
            get cancelled() {
                return operation.cancelled || version !== panel._cancelVersion
                    || !isValid(panel, true) || !isValid(panel.node, true);
            },
        };
        const entries: RuntimeCallback[] = this[phase].map(entry => ({
            wait: entry.wait,
            handler: ctx => {
                if (!isValid(entry.target)) return;
                const method = entry.target[entry.method];
                if (typeof method !== 'function') throw new Error('找不到回调方法：' + entry.method);
                return method.call(entry.target, ctx, entry.customEventData);
            },
        })).concat(this._callbacks[phase]);
        for (const entry of entries)
        {
            if (operation.cancelled) return;
            try
            {
                const pending = Promise.resolve(entry.handler(context));
                if (entry.wait) await Promise.race([pending, operation.cancellation]);
                else void pending.catch(error => warn('[ExpandablePanel] 非等待回调失败：', error));
            }
            catch (error)
            {
                if (entry.wait) throw error;
                warn('[ExpandablePanel] 非等待回调失败：', error);
            }
        }
    }

    private targetLength(expanded: boolean): number
    {
        const collapsed = Number.isFinite(this.collapsedLength) ? Math.max(0, this.collapsedLength) : 0;
        return expanded && Number.isFinite(this.expandedLength) ? Math.max(collapsed, this.expandedLength) : collapsed;
    }

    private visualsValid(): boolean
    {
        return this._ready && isValid(this.node, true) && isValid(this._transform, true) && isValid(this._viewportTransform, true);
    }

    private applyLength(length: number): void
    {
        if (!this.visualsValid()) return;
        if (this.axis === ExpandablePanelAxis.Horizontal) this._transform.width = length;
        else this._transform.height = length;
        const anchor = this._transform.anchorPoint;
        this._viewportTransform.setAnchorPoint(anchor.x, anchor.y);
        this._viewportTransform.setContentSize(this._transform.width, this._transform.height);
    }

    private applyStableState(): void
    {
        this.applyLength(this.targetLength(this._expanded));
        if (isValid(this.viewport, true) && this.viewport.active !== this._expanded)
        {
            this.viewport.active = this._expanded;
        }
        if (!isValid(this.stateSprite)) return;
        const node = this.stateSprite.node;
        if (this._stateImageNode !== node)
        {
            this._stateImageNode = node;
            const scale = node.scale;
            this._stateImageScale = { x: scale.x, y: scale.y, z: scale.z };
            this._stateImageMirrored = false;
        }
        // 单图优先使用独立绑定字段；兼容旧预制体只有展开/收起图片的配置。
        const singleFrame = this.singleSpriteFrame || this.collapsedSpriteFrame || this.expandedSpriteFrame;
        const useMirror = !this.mirrorStateImage && !!singleFrame;
        const frame = useMirror
            ? singleFrame
            : (this._expanded ? this.expandedSpriteFrame : this.collapsedSpriteFrame);
        if (frame) this.stateSprite.spriteFrame = frame;
        if (!useMirror && !this._stateImageMirrored) return;
        // 使用缓存的原缩放计算，不能每次取当前缩放乘 -1，否则取消/重复应用状态会反复翻转。
        const originalIsCollapsed = !!(this.singleSpriteFrame || this.collapsedSpriteFrame);
        const mirrored = useMirror && (originalIsCollapsed ? this._expanded : !this._expanded);
        const scale = this._stateImageScale;
        node.setScale(
            mirrored && this.axis === ExpandablePanelAxis.Horizontal ? -scale.x : scale.x,
            mirrored && this.axis === ExpandablePanelAxis.Vertical ? -scale.y : scale.y,
            scale.z,
        );
        this._stateImageMirrored = mirrored;
    }

    private unbindClickTarget(): void
    {
        const target = this._boundClickTarget;
        if (isValid(target))
        {
            target.off(Node.EventType.TOUCH_START, this.onTouchStart, this, true);
            target.off(Node.EventType.TOUCH_MOVE, this.onTouchMove, this, true);
            target.off(Node.EventType.TOUCH_END, this.onTouchEnd, this, true);
            target.off(Node.EventType.TOUCH_CANCEL, this.onTouchCancel, this, true);
        }
        this._boundClickTarget = null;
        this._touchId = null;
    }

    private onTouchStart(event: EventTouch): void
    {
        if (this.isBusy || this._touchId !== null || !this.hitClickTarget(event)) return;
        const point = event.getUILocation();
        this._touchId = event.getID();
        this._touchX = point.x;
        this._touchY = point.y;
        this._dragged = false;
    }

    private onTouchMove(event: EventTouch): void
    {
        if (event.getID() !== this._touchId) return;
        const point = event.getUILocation();
        const dx = point.x - this._touchX, dy = point.y - this._touchY;
        if (dx * dx + dy * dy > 100) this._dragged = true;
    }

    private onTouchEnd(event: EventTouch): void
    {
        if (event.getID() !== this._touchId) return;
        this.onTouchMove(event);
        this._touchId = null;
        if (!this._dragged && this.hitClickTarget(event)) void this.toggle();
    }

    private hitClickTarget(event: EventTouch): boolean
    {
        const transform = this._boundClickTarget?.getComponent(UITransform);
        return !!transform && transform.hitTest(event.getLocation());
    }

    private onTouchCancel(event: EventTouch): void
    {
        if (event.getID() === this._touchId) this._touchId = null;
    }
}
