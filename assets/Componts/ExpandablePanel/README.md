# ExpandablePanel 伸缩面板

适用 Cocos Creator 3.5.2。挂载 `ExpandablePanel.ts`，通过改变根节点宽/高和独立矩形 Mask，按空间逐步露出 Item。Item 保持原大小、布局和自身 active 配置，数量不限，无需逐一绑定；收起后通过关闭 Viewport 整组停用。

默认展开使用 cubic-out（先快后慢），收起使用 cubic-in-out（两端平缓），时长 0.35 秒。不需要 ScrollView；本组件的“滚动展开”是面板伸缩露出内容，不提供拖动列表滚动。

## 按截图搭建七个 Item

```text
AttributePanel                 UITransform + ExpandablePanel，锚点 (0, 0.5)
├── Background                 Sprite（SLICED），Widget 跟随父节点宽高
├── Viewport                   UITransform；不挂 Sprite/Label/Layout/Widget
│   └── Content                UITransform，锚点 (0, 0.5)，位置 (160, 0, 0)
│       ├── Item1               中心位置 (40, 0)，宽度 64
│       ├── Item2               中心位置 (120, 0)，宽度 64
│       ├── Item3               中心位置 (200, 0)，宽度 64
│       ├── Item4               中心位置 (280, 0)，宽度 64
│       ├── Item5               中心位置 (360, 0)，宽度 64
│       ├── Item6               中心位置 (440, 0)，宽度 64
│       └── Item7               中心位置 (520, 0)，宽度 64
└── Header                     UITransform，锚点 (0, 0.5)，宽度 160
    ├── Time                   时间区域
    └── Toggle                 UITransform，可点击的属性按钮
        └── Arrow              Sprite，尺寸模式 CUSTOM
```

1. 根节点高度例如 100，展开宽度 760；收起长度设为 160，展开长度设为 760，方向为 Horizontal。
2. Content 高度与根节点一致，宽度例如 600；保持固定尺寸。Item 的图片、百分比文字放在各 Item 内部。
3. 将 Viewport 拖入“裁剪节点”；组件运行时自动添加/启用矩形 Mask，并将它的位置归零、缩放归一、角度归零，锚点与尺寸同步根节点。
4. 将 Toggle 拖入“点击范围”；不填则根节点整个矩形都可点击，包括 Item 区域。这个区域由 UITransform 决定，不根据图片透明像素判断。
5. 将 Arrow 的 Sprite 绑定到“状态图片组件”。“使用两张状态图片”（代码参数仍为 `mirrorStateImage`）默认 false：检查器仅显示一个“状态图片”（`singleSpriteFrame`），绑定收起原图，展开时 Horizontal 翻转 X、Vertical 翻转 Y，保留原缩放大小及另一轴。设为 true：仅显示“展开状态图片”和“收起状态图片”，分别绑定并切换，不镜像；缺图时保持当前图。旧预制体没有单图字段时，单图模式兼容旧绑定：优先以收起图为原图，仅有展开图则收起时镜像。新绑定的“状态图片”优先于旧绑定。模式与 `initiallyExpanded` 无关，初始状态只决定启动时显示哪个方向。**图片表示已经完成的状态**，动画结束才换图/翻转。建议只将箭头 Sprite 绑定为状态图片组件，避免它的子节点跟随镜像。
6. Header 放在 Viewport 后面渲染。Background 的 Widget 设置四边贴齐、更新模式 ALWAYS，使背景随面板伸缩；使用九宫格图片避免边框拉伸。

图标中心位于根节点 x=200、280、360、440、520、600、680，展开边缘经过各图标时自然逐步露出，收起时反向遮住；图标在边缘处会被部分裁剪。初始收起及收起动画结束时设置 `Viewport.active = false`；展开前回调完成、动画开始前恢复 true。收起过程中保持激活，避免动画提前消失。子 Item 自身的 active 不被改动，但父节点停用会触发子组件 onDisable，暂停其渲染及组件更新；业务自己注册的全局事件/异步任务仍需自行管理。取消动画时，Viewport 恢复最近完成的展开/收起状态。

## 方向与布局约束

| 方向 | 根节点锚点 | 视觉效果 |
| --- | --- | --- |
| Horizontal | anchorX = 0 | 左端固定，向右展开 |
| Horizontal | anchorX = 1 | 右端固定，向左展开，内容沿负 X 排列 |
| Vertical | anchorY = 1 | 上端固定，向下展开，内容沿负 Y 排列 |
| Vertical | anchorY = 0 | 下端固定，向上展开 |

另一轴的长度不变。0.5 锚点会从中心向两侧展开。内容需按相应方向布局，组件不自动重新排列 Item。

- 根节点伸缩轴不能同时被父 Layout、拉伸 Widget 或其他动画控制；可以固定另一轴或仅定位。
- Viewport 必须是根节点的直属子节点，不能挂其他渲染组件；其内容固定在完整展开时的位置。不要给 Viewport 添加会覆盖组件设置的 Widget/Layout。
- 展开按钮与状态箭头应放在 Viewport 外，否则收起后也会被停用。展开前回调在 Viewport 尚未激活时执行，不要等待其子组件的 update/定时调度来完成回调。
- Content 可以用固定宽度的 Layout 排 Item，但不要跟着 Viewport 宽度做换行/自适应；否则伸缩期间会重排。
- Header/自定义点击节点若超出根节点范围，仍可通过指定“点击范围”使用；拖动超过 10 个 UI 单位或触摸取消不触发切换。
- 组件在捕获阶段监听点击，不阻断子 Button 自身事件；不要又在同一按钮的 ClickEvents 中调用一次 toggle，否则零时长时可能重复切换。若 Item 有独立交互，建议指定 Toggle 为点击范围。
- 收起长度可为 0，但此时整个根节点没有可点击宽/高，应另行绑定外部点击节点。运行时更换点击范围后调用 `refreshClickTarget()`。

## 检查器回调

四组：展开前、展开后、收起前、收起后。每组可以添加多个回调项，每项包括“目标组件”“方法名”“自定义参数”“等待完成”。拖入目标组件，填写其公开方法名（区分大小写）。

```ts
public async prepareAttributes(context: ExpandablePanelContext, customEventData: string): Promise<void>
{
    const data = await this.loadAttributeData(); // 项目自己的异步方法
    if (context.cancelled || !this.isValid) return;
    this.refreshAttributeItems(data);           // 项目自己的刷新方法
}
```

组件直接调用绑定方法以保留 Promise。Cocos 原生 EventHandler.emit 不返回回调结果，不能单独通过它实现等待，所以这里使用自己的回调项。

执行顺序：**前回调 → 长度动画 → 更新状态图片 → 后回调 → 解锁操作**。

- 同组先按检查器顺序执行，再按代码注册顺序执行。勾选“等待完成”的项返回 Promise 时，等待完成再继续下一项；未勾选的回调与后续流程并行。
- 同步方法执行完即完成。等待异步方法必须返回 Promise/使用 async；单独启动定时器或 tween 而不返回 Promise 不会被等待。
- 整个流程忙碌期间，重复点击/代码请求均忽略，不排队。等待后的回调尚未完成时，即使图片已经切换也保持锁定。
- 等待前回调失败：停止切换，保持原状态；等待后回调失败：结束流程，保留已到达的目标状态。失败会输出警告并解锁。
- 不等待的异步回调失败：输出警告，不中断动画。空目标忽略；方法名错误时输出警告，等待项会终止本次流程。
- 禁用、节点隐藏或销毁会取消当前流程；动画中取消恢复最近稳定状态，完成动画后等待后回调时取消则保留新状态。不再执行剩余回调，公开请求返回 false。
- 取消不会中断业务自己的网络请求/定时器。回调应在 await 后检查 `context.cancelled`，避免旧请求刷新新界面。
- 不要在本组件的回调里等待“本组件解除忙碌”，那会形成循环等待。

## 代码调用

```ts
import { ExpandablePanel, ExpandablePanelContext } from './ExpandablePanel'; // 按调用方位置调整路径

const panel = this.node.getComponent(ExpandablePanel);
const unsubscribe = panel.addCallback('beforeExpand', async context => {
    await this.prepareData();
    if (context.cancelled) return;
    this.updateItems();
}, true);

const completed = await panel.expand(); // 完成动画及所有等待项后返回
await panel.collapse();
await panel.setExpanded(true, false);   // 跳过动画，但仍执行/等待回调
await panel.toggle();
panel.cancel();                        // 主动取消，不触发剩余回调
unsubscribe();                         // 移除代码注册回调
```

状态：`isExpanded` 为最近完成动画的状态；`isBusy` 包含等待前/后回调的时间；`currentLength` 为当前视觉长度。

`expand/collapse/setExpanded/toggle` 返回 `Promise<boolean>`：true 表示流程完成，或本来已在目标状态（后者不再触发回调）；false 表示忙碌、组件不可用、取消或等待回调失败。应在组件启用后调用。运行期间不要修改方向、端点长度或裁剪节点；如需重建布局，先取消流程再重新配置界面。

## 验证

- 行为测试：`node codex/test-expandable-panel.js`。覆盖长度变化、回调顺序、并行/等待、取消、重入、状态图片、点击范围与纵向模式。
- 独立类型检查：使用 Creator 3.5.2 自带的 TypeScript 执行 `tsc -p codex/tsconfig.expandable-panel.json`，读取项目 `temp/declarations/cc.d.ts` 引用的真实引擎声明，不写入 temp。
- Node 测试不覆盖真实渲染、检查器拖拽或平台输入。接入后须在 Creator 3.5.2 预览确认：7 个 Item 逐个露出/隐藏、背景同步伸缩、按钮切图、范围外点击与拖动无反应、隐藏重开后可再次操作。

参考：[Cocos Creator 3.5 EventHandler API](https://docs.cocos.com/creator/3.5/api/en/class/EventHandler)。
