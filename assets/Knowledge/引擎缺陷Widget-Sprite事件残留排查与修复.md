# Cocos Creator 事件残留笔记：Widget 与九宫格 Sprite

界面已经关掉，节点也已经销毁，为什么内存快照里还能找到组件？

**销毁决定组件还能不能用，引用关系决定垃圾回收器能不能回收它。** 如果常驻节点或共享资源的事件表仍然保存着组件引用，即使组件已经失效，它也可能继续留在内存中。

本文以 **Cocos Creator 3.5.2** 为例。带文件名和行号的代码块摘自该版本的引擎源码，仅调整整体缩进。链接指向 [Cocos 官方引擎仓库的 v3.5.2 标签](https://github.com/cocos/cocos-engine/tree/v3.5.2/cocos)。第 3.4 节和第 4.6 节给出可独立使用的 TypeScript 修复示例。复现和统计流程使用伪代码。

**直接看修复代码**　[Widget 面板关闭](#widget-fix) · [Sprite 模板销毁](#sprite-fix)

**阅读顺序**　先看 [引擎如何激活一棵节点树](#activation)，再按问题查阅 [Widget 销毁时重新绑定](#widget-source)、[Sprite 预加载时订阅](#sprite-source) 和 [启用标记的读写](#enable-flags)。升级引擎后，按方法名核对实现，尤其注意私有方法和标志位可能变化。

## 一、先分清两种容易混淆的情况

| 观察点 | Widget 布局组件 | 九宫格 Sprite 图片组件 |
|---|---|---|
| 谁一直持有引用 | 仍然存活的父节点或对齐目标 | 仍在缓存或被其他图片使用的 SpriteFrame |
| 最初为什么注册 | 目标的尺寸、锚点或变换改变后，需要重新对齐 | 九宫格切片信息改变后，需要更新纹理坐标 |
| 哪里出了问题 | 禁用时已解绑，销毁期间又注册了一次 | 预加载时已注册，启用尚未完成就离开了节点树 |
| 最容易误判的地方 | 看到禁用回调已执行，就认为清理结束了 | 看到父组件已启用，就认为子组件也已启用 |
| 排查时先看什么 | 最后一次解绑之后，有没有新的注册 | 第一次注册之后，组件有没有完成启用 |

记住两个问题就能区分这两条路径。

- **清理发生得太早了吗？** 后续回调可能把刚清理的监听重新加回来。
- **清理依赖的回调一定会执行吗？** 如果注册发生在启用之前，只在禁用时解绑就可能漏掉一条路径。

## 二、建立正确的生命周期模型

### 2.1 一个监听包含哪些引用

一条事件订阅通常包含事件类型、回调函数和回调目标。假设一个图片组件订阅了共享资源的更新事件，引用关系可以简化为：

```text
仍可访问的资源缓存
└── 共享图片资源
    └── 更新事件的监听记录
        ├── 回调函数
        └── 回调目标 → 已销毁的图片组件
```

即使没有显式记录回调目标，匿名函数也可能通过闭包捕获组件。两种形式都可能构成强引用。

判断风险时，先找出**谁保存监听表、谁应该先结束生命周期**。如果监听表跟着组件一起变得不可达，单纯的循环引用通常可以被回收。如果监听表属于常驻对象，短生命周期组件就需要可靠的退出机制。

### 2.2 移除、禁用、销毁、回收是四件事

| 动作 | 会发生什么 | 仍然可能保留什么 |
|---|---|---|
| 移出父节点 | 节点脱离原有层级，可能随之失活 | 节点本身、子树、对象池引用、外部监听 |
| 禁用组件 | 已完成启用的组件通常进入禁用流程 | 组件实例和为下次启用保留的状态 |
| 请求销毁 | 引擎安排销毁工作，部分操作延迟执行 | 当前调用栈中的引用、尚未清理的外部监听 |
| 垃圾回收 | 回收不再能从存活对象访问到的对象 | 仍有强引用路径的对象 |

因此，“界面消失了”“节点数恢复了”“组件已经失效”都不能单独证明对象已经被回收。

### 2.3 父组件和子组件分别记录启用状态

引擎激活一棵节点树时，可以先收集组件，再分阶段执行预加载、加载和启用。某个组件进入启用回调时，另一个组件可能已经完成预加载，却还在等待启用。

以节点 A 和它的子节点 B 为例：

```text
A  容器
└── B  图片节点
    └── Sprite  九宫格图片组件
```

A 上的组件执行了启用回调，只能说明该组件进入了自己的启用流程。B 的 Sprite 什么时候完成启用，要看它自己的执行顺序，以及轮到它时节点是否仍然激活。

<a id="activation"></a>

### 2.4 引擎源码对照：为什么父组件已进入启用回调，子组件却可能只完成了预加载

[NodeActivator.activateNode 的激活分支 · node-activator.ts L183–186](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/core/scene-graph/node-activator.ts#L183-L186)

```ts
this._activateNodeRecursively(node, task.preload, task.onLoad, task.onEnable);
task.preload.invoke();
task.onLoad.invoke();
task.onEnable.invoke();
```

注意 `_activateNodeRecursively` 接收了三个不同的任务队列。遍历节点树之后，调度器先执行预加载队列，再执行加载队列，最后才执行启用队列。因此，在某个组件的 `onEnable()` 中，其他组件可能已经注册了预加载阶段的监听，却还没轮到自己的启用回调。

[同一方法的失活分支 · node-activator.ts L195–200](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/core/scene-graph/node-activator.ts#L195-L200)

```ts
const stack = this._activatingStack;
for (const lastTask of stack) {
    lastTask.preload.cancelInactive(IsPreloadStarted);
    lastTask.onLoad.cancelInactive(IsOnLoadStarted);
    lastTask.onEnable.cancelInactive();
}
```

如果在激活过程中把子节点移出激活树，失活分支会检查正在进行的激活任务，取消尚未执行的回调。第 199 行的 `onEnable.cancelInactive()` 解释了后文九宫格示例中消失的启用回调。已经执行完的预加载逻辑不会因此自动撤销。

## 三、Widget：解绑成功后，监听为什么又回来了？

### 3.1 Widget 同时关注自己和对齐目标

Widget 用于让界面元素相对目标对齐。未显式指定目标时，通常以父节点为对齐目标。理解它的监听时，要把两组事件分开看。

| 监听挂在哪里 | 事件 | 用途 |
|---|---|---|
| 自身节点 | 变换、尺寸、锚点变化 | 自身布局条件发生变化，需要重新计算 |
| 自身节点 | 父节点变化 | 旧的对齐目标可能失效，需要更新订阅 |
| 对齐目标 | 变换、尺寸、锚点变化 | 目标布局改变，需要调整自身位置或大小 |

默认对齐到父节点时，父节点变化事件负责决定“接下来应该监听谁”。如果这个回调在销毁过程中仍然有效，就有机会重新订阅旧父节点。

### 3.2 最小复现场景

准备一个持续存在的 UI 容器，在下面创建一个已激活的面板，面板根节点带 Widget。随后单独关闭并销毁面板，保留容器。

在受影响的版本中，可以观察到以下顺序：

| 阶段 | 面板发生的事情 | 容器上指向该 Widget 的监听条数示例 |
|---|---|---:|
| 正常显示 | Widget 监听容器的变换、尺寸和锚点 | 3 |
| 面板禁用 | Widget 解除对容器的监听 | 0 |
| 实际销毁开始 | 节点发出父节点变化事件，此时仍能读到原父节点 | 0 |
| 父节点变化回调执行 | Widget 再次把原父节点当作对齐目标 | 3 |
| 组件销毁结束 | 容器仍然存活，监听表保留失效目标 | 最多 3 |

这里的关键是**父节点变化事件的触发时机早于旧父子关系完全解除**。如果只在禁用回调结束时检查，会看到零条监听，从而错过销毁阶段发生的重新注册。

实际残留条数可能随着后续事件派发发生变化。同一个 Widget 出现在三个事件中，仍然只算一个失效组件。

<a id="widget-source"></a>

### 3.3 引擎源码对照：沿着父节点变化事件追踪

**第一步，确认监听分别存在哪里。** [Widget._registerEvent · widget.ts L872–882](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/ui/widget.ts#L872-L882) 在自身节点上注册事件。其中第 881 行负责跟踪父节点变化。

[自身节点上的父节点变化监听 · widget.ts L881](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/ui/widget.ts#L881)

```ts
this.node.on(NodeEventType.PARENT_CHANGED, this._adjustTargetToParentChanged, this);
```

[Widget._registerTargetEvents · widget.ts L925–934](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/ui/widget.ts#L925-L934)

```ts
protected _registerTargetEvents () {
    const target = this._target || this.node.parent;
    if (target) {
        if (target.getComponent(UITransform)) {
            target.on(NodeEventType.TRANSFORM_CHANGED, this._setDirtyByMode, this);
            target.on(NodeEventType.SIZE_CHANGED, this._setDirtyByMode, this);
            target.on(NodeEventType.ANCHOR_CHANGED, this._setDirtyByMode, this);
        }
    }
}
```

`target` 取显式指定的对齐目标，未指定时回退到父节点。三个注册调用的最后一个参数都是 `this`，因此目标的事件表会保存这个 Widget 实例。这里还要求目标具有 `UITransform`。

**第二步，比较禁用与销毁各自清理了什么。**

[Widget.onDisable 与 onDestroy · widget.ts L833–841](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/ui/widget.ts#L833-L841)

```ts
public onDisable () {
    legacyCC._widgetManager.remove(this);
    this._unregisterEvent();
    this._unregisterTargetEvents();
}

public onDestroy () {
    this._removeParentEvent();
}
```

对照 [自身节点的两个清理方法 · widget.ts L884–897](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/ui/widget.ts#L884-L897) 和 [目标节点的清理方法 · widget.ts L936–943](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/ui/widget.ts#L936-L943) 可以发现，`_unregisterEvent()` 没有移除 `PARENT_CHANGED`。这个回调由 `_removeParentEvent()` 单独清理，而后者要等到 `onDestroy()` 才执行。两者之间仍然存在一个可以重新绑定的时间窗口。

**第三步，找到实际触发重新绑定的地方。**

[BaseNode._onPreDestroyBase 中移出父节点的分支 · base-node.ts L1373–1386](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/core/scene-graph/base-node.ts#L1373-L1386)

```ts
if (!destroyByParent) {
    // remove from parent
    if (parent) {
        this.emit(NodeEventType.PARENT_CHANGED, this);
        // During destroy process, sibling index is not reliable
        const childIndex = parent._children.indexOf(this);
        parent._children.splice(childIndex, 1);
        this._siblingIndex = 0;
        parent._updateSiblingIndex();
        if (parent.emit) {
            parent.emit(NodeEventType.CHILD_REMOVED, this);
        }
    }
}
```

注意两点。第一，只有单独销毁子节点且仍有父节点时才会走这里。第二，发出 `PARENT_CHANGED` 时传入的是正在销毁的节点自身 `this`，此时还没有从父节点的子节点数组移除它。不要仅凭下一个函数的形参名 `oldParent` 推断传入的一定是原父节点。

[Widget._adjustTargetToParentChanged · widget.ts L862–870](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/ui/widget.ts#L862-L870)

```ts
public _adjustTargetToParentChanged (oldParent: Node) {
    if (oldParent) {
        this._unregisterOldParentEvents(oldParent);
    }
    if (this.node.getParent()) {
        this._registerTargetEvents();
    }
    this._setDirtyByMode();
}
```

这段代码没有检查 Widget 是否处于销毁流程。只要 `getParent()` 仍能取得父节点，就会再次注册目标监听。等到 `onDestroy()` 移除父节点变化回调时，目标上的三条监听已经重新建立。

<a id="widget-fix"></a>

### 3.4 修复代码：永久关闭面板时阻止 Widget 重新绑定

将下面的代码保存为 `PanelLifetime.ts`，挂到面板根节点。把关闭按钮的点击事件绑定到 `PanelLifetime.closePermanently`，或者在已有的永久关闭入口执行同样的清理。**在节点仍然有效时调用**，等到面板自身的 `onDestroy()` 才开始解绑，可能已经发生了重新注册。

```ts
import { _decorator, Component, isValid, Widget } from 'cc';

const { ccclass } = _decorator;

/** 挂在带 Widget 的面板根节点上，只处理永久关闭。 */
@ccclass('PanelLifetime')
export class PanelLifetime extends Component {
    /** 由关闭按钮或界面管理器调用，替代直接销毁面板。 */
    public closePermanently(): void {
        const panel = this.node;
        if (!isValid(panel, true)) return;

        // 禁用时其他组件可能修改层级，先记住原来的对齐目标。
        const widget = panel.getComponent(Widget);
        const alignmentTarget = widget?.target ?? panel.parent;

        panel.active = false;

        if (widget) {
            // 阻止销毁期间的 PARENT_CHANGED 回调重新绑定旧目标。
            panel.targetOff(widget);

            // 对齐目标可能是更高层的祖先，不一定是直接父节点。
            if (alignmentTarget && isValid(alignmentTarget)) {
                alignmentTarget.targetOff(widget);
            }
        }

        panel.destroy();
    }
}
```

`isValid(panel, true)` 会排除已请求销毁的节点，避免短时间重复点击关闭。面板没有 Widget 时仍可正常销毁。这里处理的是根节点上的 Widget，不会遍历并清理其他面板的组件。

**为什么要区分两个解绑位置？** 在自身节点上解绑，是为了阻止未来再次注册。在对齐目标上解绑，是为了清理已经存在的引用。只清理第二处，可能在销毁阶段再次出现残留。

如果只是临时隐藏、缓存或放回对象池，组件以后还需要重新对齐。此时应保留必要的恢复逻辑，不能直接套用永久销毁方案。

**解绑接口的作用范围。** [BaseNode.targetOff · base-node.ts L1203–1205](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/core/scene-graph/base-node.ts#L1203-L1205) 将操作交给当前节点的事件处理器。调用时要明确哪个节点保存了这条监听。对节点执行按目标清理会影响该节点上这个目标的全部回调，不能替代对其他事件发出者的清理。

## 四、九宫格 Sprite：注册过监听，却没有机会解绑

### 4.1 为什么九宫格需要额外的监听

九宫格图片会依据边距和尺寸把图像划分成多个区域。切片信息变化时，渲染数据中的纹理坐标也要更新。因此，九宫格 Sprite 会向共享的 SpriteFrame 订阅 UV 更新事件。

在 Cocos Creator 3.5.2 的这条路径中，准备渲染数据的工作可以发生在预加载阶段。只要已有有效的 SpriteFrame，九宫格组件就可能在完成启用之前建立订阅。正常禁用时会解除该订阅。

<a id="sprite-source"></a>

### 4.2 引擎源码对照：UV 监听在哪个阶段建立

**先看继承关系。** [Sprite 类声明 · sprite.ts L173](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/2d/components/sprite.ts#L173) 显示它继承自 `Renderable2D`。因此，预加载入口要去基类里找，而实际执行的 `_flushAssembler()` 要看 Sprite 的实现。

[Renderable2D.__preload · renderable-2d.ts L255–260](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/2d/framework/renderable-2d.ts#L255-L260)

```ts
public __preload () {
    this.node._uiProps.uiComp = this;
    if (this._flushAssembler) {
        this._flushAssembler();
    }
}
```

[Sprite._flushAssembler 末尾的事件处理 · sprite.ts L599–606](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/2d/components/sprite.ts#L599-L606)

```ts
// Only Sliced type need update uv when sprite frame insets changed
if (this._spriteFrame) {
    if (this._type === SpriteType.SLICED) {
        this._spriteFrame.on(SpriteFrame.EVENT_UV_UPDATED, this._updateUVs, this);
    } else {
        this._spriteFrame.off(SpriteFrame.EVENT_UV_UPDATED, this._updateUVs, this);
    }
}
```

[SpriteFrame.EVENT_UV_UPDATED · sprite-frame.ts L240](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/2d/assets/sprite-frame.ts#L240) 的值是 `uv_updated`。这解释了为什么在内存快照里可以沿着共享 SpriteFrame 的 `uv_updated` 回调表找到失效的 Sprite。要区分事件发出者 `this._spriteFrame` 和回调目标 `this`。

**再看解绑发生在哪里。**

[Sprite.onDisable 与 onDestroy · sprite.ts L490–501](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/2d/components/sprite.ts#L490-L501)

```ts
public onDisable () {
    if (this._spriteFrame && this._type === SpriteType.SLICED) {
        this._spriteFrame.off(SpriteFrame.EVENT_UV_UPDATED, this._updateUVs, this);
    }
}

public onDestroy () {
    if (EDITOR) {
        this.node.off(NodeEventType.SIZE_CHANGED, this._resized, this);
    }
    super.onDestroy();
}
```

`onDisable()` 负责从图片资源移除 UV 监听。`onDestroy()` 中的 `SIZE_CHANGED` 清理仅适用于编辑器分支，目标也是节点本身。继续查看 [Renderable2D.onDestroy · renderable-2d.ts L285–300](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/2d/framework/renderable-2d.ts#L285-L300)，基类主要清理渲染数据和材质，同样没有移除这条 SpriteFrame 监听。

排查其他触发方式时，还要查看 [Sprite.onEnable · sprite.ts L476–488](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/2d/components/sprite.ts#L476-L488) 和 [Sprite._applySpriteFrame · sprite.ts L670–692](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/2d/components/sprite.ts#L670-L692)。启用和换图也可以建立订阅，不能看到一条残留记录就认定它一定来自预加载。

### 4.3 最小复现：父节点 A 在启用期间移除子节点 B

让 A 和 B 一起首次激活。B 使用九宫格图片，并确保移除动作发生在 B 完成预加载之后、完成启用之前。

```text
伪代码：复现提前移除

准备父节点 A 和子节点 B
给 B 设置九宫格图片和一张仍会被其他对象使用的图片资源
保留 B 的引用，便于后续销毁和检查

开始激活整棵节点树
    B 的图片组件进行预加载，向共享资源注册 UV 更新监听
    A 的组件先进入启用回调
        把 B 移出节点树
    引擎取消 B 尚未执行的启用任务

销毁已脱离节点树的 B
等待销毁完成，检查共享资源的监听表
```

**A 不需要挂自定义组件。** 示例选择 A 的启用回调，只是为了控制移除时机。另一个节点的脚本、列表初始化逻辑或其他组件也可能在同一时间窗口移除 B。真正影响结果的是 B 自己的生命周期。

典型场景是虚拟滚动列表先复制原始条目作为模板，随后清空内容节点。原始模板、复制出来的模板和屏幕上的可见条目是不同实例，即使它们使用同一张图，也要分别追踪。

### 4.4 用对照实验找到必要条件

| 实验 | B 完成启用 | B 执行禁用回调 | 这条 UV 监听是否残留 |
|---|---|---|---|
| 九宫格 B 在启用前被移除，随后销毁 | 否 | 否 | 是 |
| 九宫格 B 在完成启用后被移除，随后销毁 | 是 | 是 | 否 |
| 普通图片 B 在启用前被移除，随后销毁 | 否 | 否 | 未建立这条九宫格监听 |

普通图片组只说明它没有走这条九宫格 UV 订阅路径。其他类型的资源、监听或闭包仍需各自检查。

<a id="enable-flags"></a>

### 4.5 为什么启用标记是 0

在这个版本中，调度器通常在组件的启用回调返回后，再检查节点是否仍处于激活状态。满足条件时才记录“已完成启用”。之后正常禁用也会清除此标记。

[组件调度器批量执行 onEnable 的运行时分支 · component-scheduler.ts L312–318](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/core/scene-graph/component-scheduler.ts#L312-L318)

```ts
if (comp._enabled) {
    comp.onEnable();
    const deactivatedDuringOnEnable = !comp.node._activeInHierarchy;
    if (!deactivatedDuringOnEnable) {
        compScheduler._onEnabled(comp);
    }
}
```

[_onEnabled 中设置标记的语句 · component-scheduler.ts L369–371](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/core/scene-graph/component-scheduler.ts#L369-L371)

```ts
comp._objFlags |= IsOnEnableCalled;
```

[_onDisabled 中清除标记的语句 · component-scheduler.ts L384–386](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/core/scene-graph/component-scheduler.ts#L384-L386)

```ts
comp._objFlags &= ~IsOnEnableCalled;
```

以上两行分别摘自两个方法的开头。位运算 `|=` 将指定位设为 1，`&= ~` 将指定位清为 0。每次操作的都是当前 `comp` 的状态。

[ComponentScheduler.disableComp · component-scheduler.ts L437–444](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/core/scene-graph/component-scheduler.ts#L437-L444)

```ts
public disableComp (comp) {
    if (comp._objFlags & IsOnEnableCalled) {
        if (comp.onDisable) {
            comp.onDisable();
        }
        this._onDisabled(comp);
    }
}
```

销毁也会经过这道判断。[NodeActivator.destroyComp · node-activator.ts L258–265](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/core/scene-graph/node-activator.ts#L258-L265) 会尝试禁用组件，然后根据加载标记判断是否调用销毁回调。这解释了为什么同一个组件可能执行了 `onDestroy()`，却没有执行过 `onDisable()`。

#### 用位运算读懂一个状态值

根据 [CCObject 标志位定义 · object.ts L47–51](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/core/data/object.ts#L47-L51)，可以手算一个例子。数值只对应 3.5.2 的这组定义。

| 标记 | 掩码 | 当 `_objFlags = 57344` 时 |
|---|---:|---|
| `IsPreloadStarted` | 1 << 13 = 8192 | 已置位 |
| `IsOnLoadStarted` | 1 << 15 = 32768 | 已置位 |
| `IsOnLoadCalled` | 1 << 14 = 16384 | 已置位 |
| `IsOnEnableCalled` | 1 << 11 = 2048 | 未置位 |

由于 `57344 = 8192 + 32768 + 16384`，所以 `57344 & 2048` 等于 0。在这个时刻调用 `disableComp()` 会跳过外层条件中的整个代码块。

观察到标记为 0，可能是尚未轮到该组件、正在执行启用回调、启用被中断，或组件已经正常禁用。仅凭某一时刻的值，无法还原完整历史。应同时记录同一个实例的注册、启用、禁用、解绑和销毁顺序。

父组件与图片组件各自独立。给列表组件补调父类的禁用方法，并不能替子节点的 Sprite 完成资源解绑。也不应手工修改引擎的生命周期标志来强制触发回调。

<a id="sprite-fix"></a>

### 4.6 修复代码：销毁模板前从 SpriteFrame 解绑

将下面的代码保存为 `TemplateOwner.ts`，挂在**持有模板的容器**上，把原始模板节点拖到 `templateRoot`。模板从节点树移除后，容器仍能通过这个字段找到它。已有模板管理逻辑时，直接复用示例中的 `destroySpriteTemplate()` 即可，无需额外挂载组件。

```ts
import { _decorator, Component, isValid, Node, Sprite } from 'cc';

const { ccclass, property } = _decorator;

/** 销毁不再复用的模板，同时清理根节点和后代的九宫格监听。 */
export function destroySpriteTemplate(root: Node | null): void {
    if (!root || !isValid(root)) return;

    for (const sprite of root.getComponentsInChildren(Sprite)) {
        if (sprite.type !== Sprite.Type.SLICED) continue;

        // 共享资源是事件发出者，当前 Sprite 是即将销毁的订阅目标。
        const frame = sprite.spriteFrame;
        if (frame && isValid(frame)) {
            frame.targetOff(sprite);
        }
    }

    if (isValid(root, true)) {
        root.destroy();
    }
}

/** 挂在负责管理模板的容器上，容器可以比原始模板存活得更久。 */
@ccclass('TemplateOwner')
export class TemplateOwner extends Component {
    /** 在编辑器中绑定原始模板，脱离父节点后仍保留这个引用。 */
    @property(Node)
    public templateRoot: Node | null = null;

    /** 模板提前废弃时也可以主动调用，重复调用安全。 */
    public disposeTemplate(): void {
        const template = this.templateRoot;
        this.templateRoot = null;

        destroySpriteTemplate(template);
    }

    protected onDestroy(): void {
        this.disposeTemplate();
    }
}
```

如果模板已经完成复制且以后不会再用，直接调用 `disposeTemplate()`，让原始模板尽早释放。容器的 `onDestroy()` 只作兜底。**不要把唯一的清理入口放在可能从未完成加载的模板自身上。**

这里有意分两次判断有效性。进入函数时允许清理已经申请销毁、尚未实际销毁的模板。最后通过 `isValid(root, true)` 避免再次请求销毁。若模板已经实际销毁，节点上的组件引用可能已清空，无法靠事后遍历恢复。

**对照引擎的按目标解绑接口。** [Eventify.targetOff · eventify.ts L161–163](https://github.com/cocos/cocos-engine/blob/v3.5.2/cocos/core/event/eventify.ts#L161-L163) 将参数传给当前事件发出者的 `removeAll`。传入组件实例时，清理范围是该发出者上以此实例为目标的回调。对于九宫格 UV 监听，发出者是 SpriteFrame。对图片节点本身执行清理无法解除这条外部引用。

有三个细节值得保留：

- **按目标解绑。** 同一张图可能被许多组件共用。优先精确移除事件、回调和目标都匹配的那一条。若只能按目标移除，先确认该目标即将永久销毁。
- **记住原来的事件发出者。** 如果组件可以换图，应在切换时解绑旧资源。仅在销毁时查看当前图片，可能找不到最初的订阅。
- **区分原始模板与可复用条目。** 控件暂时离屏时不一定要销毁。把永久清理用在复用路径上，可能导致条目再次显示后无法更新。

延迟一帧移除可以用来验证时序假设，但可能改变首帧表现，也不能保证其他路径不会提前移除对象。更可靠的办法是让每一条已建立的订阅都有清理出口。

## 五、如何排查类似的事件残留

### 5.1 先做一组可以重复的实验

1. **选择可返回的起点。** 例如打开某个面板前的稳定界面。首次加载可能初始化缓存，可以先预热一轮，并保留预热前后的记录。
2. **每轮只改变一个因素。** 重复打开、关闭同一个面板，或反复创建、移除同一种条目。每轮都返回相同界面，避免多个弹窗互相干扰。
3. **至少观察两个时刻。** 一次在禁用回调结束后，一次在延迟销毁完成后。必要时再等一轮垃圾回收，区分短暂引用与持续保留。
4. **核对对象身份。** 记录对象标识和所属节点路径。销毁后，节点名与父子关系可能已被清空，事后只看组件类型很难定位。
5. **检查实际持有者。** 在内存快照中查看保留路径，确认是否存在从常驻节点、共享资源或其他长生命周期对象通往失效组件的强引用。
6. **改变一个条件再复测。** 例如把移除动作推迟到启用完成后，或在销毁前阻止重新注册。如果旧对象持续累积的趋势消失，说明找到了值得验证的触发条件。

### 5.2 按对象去重，同时统计监听条数

```text
伪代码：比较两次回到稳定界面时的残留

采样时
    创建空的失效目标标识集合
    把失效监听条数设为零

    遍历需要检查的常驻节点和共享资源
        遍历该对象保存的监听记录
            如果回调目标是已销毁的组件
                把目标标识加入集合
                失效监听条数加一
                记录事件名、发出者和目标标识

    返回标识集合和监听条数

新增对象 = 本轮集合减去上轮集合
持续残留 = 本轮集合与上轮集合的交集
已消失对象 = 上轮集合减去本轮集合
```

诊断记录尽量只保存字符串、数字或弱引用。把组件本身存在全局数组、调试面板或控制台记录中，可能人为延长它的生命周期。回调通过闭包间接持有组件时，按显式目标扫描可能漏报，还需要查看保留路径。

### 5.3 如何解读实验结果

| 观察现象 | 下一步重点 |
|---|---|
| 禁用后监听为零，下一帧又出现 | 查找解绑之后的重新注册，尤其是层级变化和延迟回调 |
| 有注册记录，完全没有禁用记录 | 确认注册是否早于启用，以及启用任务是否中途被取消 |
| 有解绑记录，但同一组件仍被引用 | 核对发出者、回调函数和目标实例是否与注册时一致，检查是否换图或换父节点 |
| 组件数量不变，失效对象仍有新增 | 按实例标识比较集合，检查旧对象消失与新对象进入是否同时发生 |
| 内存上涨，失效实例没有累积 | 分别检查资源缓存、对象池、文本排版、动画数据和底层缓冲区 |
| 业务事件统计正常，快照仍有失效组件 | 检查引擎节点事件、资源事件和闭包，各类事件系统可能独立维护监听表 |

**内存上涨只是调查线索。** 多轮重复操作后，同一批本应释放的对象仍然存活，并且能从长期存活的对象追踪到它们，才有足够依据定位具体的保留路径。估算影响时，还要区分对象自身占用和它间接保留的内存，不能把整个堆的增量都算给某几个组件。

## 六、修复后的验收清单

- [ ] 在相同起点重复操作多轮，目标界面没有持续新增失效组件。
- [ ] 禁用结束和实际销毁完成后都检查过，确认监听没有重新出现。
- [ ] 验证过组件正常启用、启用前被移除、换父节点、换图片和永久销毁等适用路径。
- [ ] 其他共用同一个父节点或同一张图片的组件仍能正确对齐和刷新。
- [ ] 暂时隐藏、对象池复用和再次显示不会丢失监听，也不会重复注册。
- [ ] 移除诊断工具后重新验证，避免调试代码自身持有对象。

## 七、可以迁移到其他组件的设计原则

**谁建立订阅，谁就要知道如何结束订阅。** 设计时写清楚监听从什么时候开始、由哪个对象保存、什么时候应当结束，以及正常退出流程是否可能被跳过。

Widget 提醒我们，清理完成后仍要防止销毁过程触发新的绑定。九宫格 Sprite 提醒我们，注册发生得越早，越不能假设后面的生命周期一定完整执行。这两条原则同样适用于全局事件、定时器、资源加载回调和可复用 UI。
