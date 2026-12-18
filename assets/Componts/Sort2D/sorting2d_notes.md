# Cocos Creator 3.5.2 自定义 Sorting2D 性能分析、选型指南与使用手册

> 本文档适用于 **Cocos Creator 3.5.2**（Web / 微信小游戏 / 抖音小游戏等 JS 渲染管线平台）。方案通过运行时按需 Hook `Batcher2D.prototype.walk` 实现跨父节点穿插渲染与分层合批，**无需修改引擎源码**。

---

## 1. 当前实现机制（按需接管 + 池化零 GC）

对应脚本：[Sorting2D.ts](./Sorting2D.ts)、[SortingScope2D.ts](./SortingScope2D.ts)。

- **按需接管与自动还原**：不再在模块加载时无条件 Hook 全局 `Batcher2D.prototype.walk`，而是由活跃的 `Sorting2D` 组件引用计数驱动：
  - 首个 `Sorting2D` 启用（`0 → 1`）：安装补丁，接管 `Batcher2D.prototype.walk`。
  - 最后一个 `Sorting2D` 禁用或销毁（`1 → 0`）：**立即还原回引擎原生 `origWalk`**，之后渲染管线恢复 **0 额外开销**。
  - 仅挂载 `SortingScope2D` 而没有活跃 `Sorting2D` 时，也不会触发接管。
- **数组与条目池化复用**：`SortItem` 与作用域排序桶 `bucket` 均通过 `itemPool` / `bucketPool` 复用，排序比较器 `compareSortItems` 静态复用，运行期**无每帧临时数组与闭包 GC**；渲染提交结束后自动置空节点引用，避免切场景内存泄漏。

---

## 2. Sorting2D vs 原生节点排序：性能消耗全面对比

### 2.1 方案核心维度对比

| 对比维度 | 原生节点排序（`setSiblingIndex`） | `Sorting2D` + `SortingScope2D` | `RenderLabelSplice`（静态拆节点） |
| :--- | :--- | :--- | :--- |
| **排序触发时机开销** | 修改 `parent._children`（`splice`）并派发 `CHILD_ORDER_CHANGED` 事件，低频几乎可忽略，**每帧高频调用开销高** | 仅修改 `sortingLayer` / `sortingOrder` 两个数值，**无节点树改动与事件开销** | `Init`/`Refresh` 时遍历并 `setParent` 迁移节点，初始化有一次性开销 |
| **每帧渲染 CPU 开销（无活跃 Sorting2D）** | **0** | **0**（已自动还原原生 `walk`） | **0** |
| **每帧渲染 CPU 开销（有活跃 Sorting2D）** | **0** | 1. 全场景活跃节点多一层 `patchedWalk` 函数包装与属性判断（轻量）<br>2. 每个活跃作用域执行一次 `bucket.sort`<br>3. **重点热点：`collectNestedSorting` 会把挂了 `Sorting2D` 的节点子树额外完整递归扫一遍** | **0** |
| **每帧内存 / GC** | **0** | **接近 0**（`itemPool` / `bucketPool` 复用，仅扩容时分配） | **0** |
| **跨父节点穿插 & 降 DC 能力** | **不支持**（只能在同父节点内排先后） | **支持**（同作用域内任意跨父节点按层重排合批） | 仅支持把静态界面的 `Label` 拆出合并 |
| **对滚动列表 / 虚拟列表兼容性** | 无法跨 Item 合批 | **极佳**（不改动 Item 父子结构，滚动、回收复用完全无感） | **不适合**（拆走的 `Label` 难以跟随滚动与 Item 复用显隐） |
| **触摸 / 点击命中顺序** | 与渲染顺序一致 | **只改绘制顺序，不改点击命中顺序** | 移走 `Label` 不影响按钮（通常 `Label` 不接点击） |
| **编辑器预览可见性** | 实时可见 | 仅运行时（`!EDITOR`）生效，Scene 视图不可见 | 仅运行时生效 |

### 2.2 深入拆解 `Sorting2D` 的真实 CPU 成本

1. **平时未启用时（如战斗中关闭了商店弹窗）**：
   - `Batcher2D.prototype.walk` 为引擎原生方法，**零包装、零检查、零 GC**。
2. **启用期间的“轻量固定开销”**：
   - 全场景（包括 UI、地图、战斗层）每个活跃节点在 `Batcher2D.walk` 时都会多走一次 JS 包装函数及 `__sortingScope2d` / `__sorting2d` 属性读取。几百到上千节点下通常在零点零几毫秒级。
3. **启用期间的“真正性能陷阱”：`collectNestedSorting` 双倍子树遍历**：
   - 在 `Sorting2D.ts` 中，遇到挂了 `Sorting2D` 的节点时，会先递归调用 `collectNestedSorting` 扫描它的**全部后代节点**（以支持“父节点和子节点各自带 `Sorting2D` 脱离排序”），到 `flushBucket` 时再调用 `origWalk` 把该子树完整渲染一遍。
   - **直接后果**：
     - 如果把 `Sorting2D` 挂在**深层/大型容器节点**上（例如 `TowerLayerNode` 下某个挂载了上百个炮塔的子层），该层下的所有炮塔与后代节点**每帧都会被遍历 2 遍**，且不降任何 DrawCall，属于**纯负优化**。
     - 如果把 `Sorting2D` 挂在**叶子节点或极浅节点**上（例如列表 Item 里的 `BgSprite`、`IconSprite`、`NameLabel`，它们几乎没有子节点），`collectNestedSorting` 基本直接跳过（`node.children.length === 0`），**几乎没有双倍遍历开销**，同时还能大幅降低 DrawCall，属于**高性价比正优化**。

---

## 3. 不同场景该用什么？（选型决策指南）

### 3.1 快速决策流程

```mermaid
flowchart TD
    A["需要控制 2D 渲染顺序 / 降 DC"] --> B{"是否需要跨父节点穿插或合批？"}
    B -- "否（同父节点内排序）" --> C{"是否每帧大量节点动态改顺序？"}
    C -- "否（创建时或低频调整）" --> D["原生 setSiblingIndex\n（零每帧开销，最优解）"]
    C -- "是（如上百单位每帧按 Y 轴排序）" --> E["评估 Sorting2D 或批量排序 _children\n（避免每帧高频 splice 与事件）"]
    B -- "是（跨父节点）" --> F{"节点是否会滚动/移动/高频复用？"}
    F -- "否（静态弹窗图文合批）" --> G["优先整理图集 + RenderLabelSplice\n（初始化拆一次，每帧 0 开销）"]
    F -- "是（ScrollView 列表 / 移动单位挂件）" --> H{"同层是否满足合批条件且 DC 收益明显？"}
    H -- "是" --> I["SortingScope2D + Sorting2D\n（挂在浅层/叶子元素上）"]
    H -- "否（散图/不同材质无法合批）" --> J["先合图集/改 CHAR 或 BMFont\n否则不要强行挂 Sorting2D"]
```

### 3.2 结合本项目常见场景的推荐方案

| 项目场景 | 典型示例 | 推荐方案 | 理由 |
| :--- | :--- | :--- | :--- |
| **1. 同父节点静态/低频层排序** | `MapModel.TowerLayerNode` 下的炮塔层（`GameModel.PlaceTowerLayer`）、`TowerAnimationLayer` 特效层 | **原生 `setSiblingIndex`** | 仅在首次创建某层时排一次，后续每帧 **0 额外开销**；层与层之间本就不存在跨父节点合批，用 `Sorting2D` 不会降 DC，反而导致炮塔子树每帧被双倍遍历。 |
| **2. 商店 / 建造滚动列表（高频开关 + 虚拟复用）** | `TowerSelectPop`（`BuildPageItem`）、`LobbyShopPage`（`LobbyShopItem`）等 `VirtualLoopScrollList` | **`SortingScope2D`（挂 `content`）+ `Sorting2D`（挂 Item 内叶子/浅层节点）** | Item 内底框/图标/按钮/文字交错极易打断合批；`Sorting2D` 不拆父子结构、天然兼容滚动与 Item 复用；弹窗关闭后自动卸载补丁，战斗平时 0 开销。 |
| **3. 无滚动的静态 UI 弹窗** | `ViewCosPlayerEnemy`、`EnemyBoostSelectView` 等静态面板 | **同图集整理 + `RenderLabelSplice`** | 面板打开时一次性分离 `Label`，渲染阶段完全走原生 `walk`，无需引入 `Sorting2D`。 |
| **4. 战斗内高频移动挂件跨节点合批** | 上百个角色/怪物/炮塔各自的阴影、血条、头顶名称、飘字（且当前 DC > 80 成为瓶颈） | **`SortingScope2D`（挂战斗世界层）+ `Sorting2D`（仅挂阴影/血条等叶子节点）** | 把分散在各单位下的阴影、血条抽到同一大层集中渲染，显著压低 DC；注意不要把 `Sorting2D` 挂在大容器层上。 |
| **5. 2.5D 按 Y 轴实时遮挡** | 大量同层移动单位每帧按 `-worldPosition.y` 遮挡 | **`Sorting2D`（仅在坐标变化时更新 `sortingOrder`）** | 避免每帧几十上百次 `setSiblingIndex` 触发节点数组搬移和事件派发。 |

---

## 4. 组件分工与基本用法

| 组件 | 挂载位置 | 作用 |
| :--- | :--- | :--- |
| `SortingScope2D` | 滚动列表 `content` 或战斗世界容器节点 | 限定排序作用域，作用域遍历结束立即提交排序后的渲染队列 |
| `Sorting2D` | 需要跨父节点穿插或分层合批的**具体渲染节点**（底框、图标、按钮、文字、阴影、血条等） | 通过 `sortingLayer`（大层，权重 × 100000）和 `sortingOrder`（层内序）控制绘制先后 |

### 4.1 滚动列表（`ScrollView` / `VirtualLoopScrollList`）推荐结构

```text
ShopPanel（弹窗根节点，关闭时 active = false → 自动还原原生 walk）
└── ScrollView
    └── view（带 Mask 裁剪组件，不要挂 SortingScope2D / Sorting2D）
        └── content  ← 挂 SortingScope2D（排序与提交均在 Mask 裁剪区间内完成）
            ├── Item_1（普通节点，不挂 Sorting2D）
            │   ├── Bg / BtnBg    ← Sorting2D (sortingLayer = 0)
            │   ├── Icon          ← Sorting2D (sortingLayer = 1)
            │   └── Name / Price  ← Sorting2D (sortingLayer = 2，BMFont 或 CHAR 模式)
            └── Item_2 ...
```

### 4.2 战斗世界推荐结构（仅当确需跨单位合批降 DC 时）

```text
Canvas
├── Bg（普通背景，最先渲染）
├── GameWorld  ← 挂 SortingScope2D（内部 Sorting2D 不会盖住外层 UILayer）
│   ├── Actors
│   └── Effects
└── UILayer（普通交互 UI，稳稳盖在 GameWorld 之上）
```

### 4.3 推荐层级规划（用枚举避免魔法数字）

```typescript
// 示例：滚动列表 Item 分层
export enum ListSortingLayer {
    BgAndButton = 0, // 底框、按钮底图（尽量同图集）
    Icon        = 1, // 道具/炮塔图标
    Text        = 2, // 名称、价格、数量（BMFont / LabelAtlas / CHAR）
}
```

### 4.4 2.5D 按 Y 轴实时遮挡写法

```typescript
// 仅在位置变化时更新即可，无需每帧无条件赋值
sorting2D.sortingOrder = -Math.round(this.node.worldPosition.y);
```

---

## 5. 重点避坑事项

1. **必须配合 `SortingScope2D`，防止遮挡外层 UI**
   - 若不挂 `SortingScope2D`，所有 `Sorting2D` 会延迟到整个 `Canvas` 遍历结束才绘制，导致下层内容**盖住外层 `UILayer`**。
2. **严禁跨 `Mask` 排序**
   - `Mask` 依赖模板缓冲（Stencil）的开启与关闭。把 `Mask` 内部节点抽到外部排序会导致裁剪失效或污染后续节点。
   - **正确做法**：`ScrollView` 场景下，把 `SortingScope2D` 挂在 `Mask` 内部的 **`content`** 上，绝不挂在 `Mask` 节点本身或外层。
3. **不要把 `Sorting2D` 挂在包含大量子节点的父容器层上**
   - 如 `TowerLayer` 的子层这类容器节点挂 `Sorting2D` 会触发 `collectNestedSorting` 对整棵子树每帧双倍遍历。应优先挂在**叶子或极浅的渲染节点**上。
4. **只改变渲染顺序，不改变触摸点击顺序**
   - 与 Cocos 3.8+ 官方 `Sorting` 一致，仅影响画面遮挡，不影响点击事件命中优先级。交互 UI 仍按正常节点树层级管理。
5. **理解“嵌套 `Sorting2D`”与“普通子节点”的归属**
   - **普通子节点**（未挂 `Sorting2D`）：跟随最近的祖先 `Sorting2D` 一起渲染。
   - **嵌套 `Sorting2D` 子节点**：脱离父节点层级，按自身 `(sortingLayer, sortingOrder)` 参与当前作用域排序。
6. **不要混用已废弃的 `UITransform.priority`**
   - 底层会修改同级子节点顺序，与 `Sorting2D` 混用易造成显示错乱。
7. **对象池复用与弹窗显隐**
   - 节点禁用（`active = false`）或回收进对象池时，`Sorting2D.onDisable` 会自动清理缓存引用并递减补丁引用计数；复用时注意重置 `sortingLayer` / `sortingOrder` 避免沿用脏值。
8. **编辑器预览与原生平台差异**
   - 补丁仅在 `!EDITOR` 生效，需在浏览器预览或小游戏真机验证；若未来发布原生（iOS/Android），需真机单独验证 `director.root.batcher2D.walk` 是否走 JS 管线。

---

## 6. 分层合批与降 DC 实测建议

1. **同层必须同材质/同图集才能合批**：
   - 底图、按钮、阴影、血条尽量打进同一张自动图集（Auto Atlas）。
   - 文字类优先使用 **BMFont / `LabelAtlas`** 或 `Label` 的 **`CHAR` 缓存模式**（注意 `CHAR` 避免大量生僻字撑爆公共字库纹理）；默认的 `NONE` 模式每个 Label 独立一张纹理，排在一起也无法合批。
2. **`Spine` 与自定义 Shader 会打断合批**：
   - 将 `Spine` 或自定义材质独立分层，不要夹在同图集 `Sprite` 之间。
3. **验证收益以真机数据为准，不只看 DC**：
   - **DC 从 100+ 降到 30~50**：Web / 小游戏真机帧率与发热改善明显。
   - **DC 本身已低于 30**：继续强压 DC 收益极小，应优先排查 Spine 更新耗时、Overdraw、逻辑 `update` 与 GC。
   - 对比优化前后重点关注真机 **Frame Time** 以及性能面板中的 **`Batcher2D` / `drawElements` 耗时**。

---

## 7. 上线前自检清单

- [ ] 仅在跨父节点合批或高频动态排序场景使用 `Sorting2D`，同父节点静态层仍用原生 `setSiblingIndex`
- [ ] `Sorting2D` 挂在具体渲染节点/浅层节点上，未挂在含大量后代的父容器层上
- [ ] 列表场景 `SortingScope2D` 挂在 `Mask` 内部的 `content` 上，无跨 `Mask` 排序、无内容溢出裁剪区
- [ ] 外层交互 UI 未被遮挡，且未依赖 `Sorting2D` 控制点击命中优先级
- [ ] 关闭带 `Sorting2D` 的商店/弹窗后，确认界面内 `Sorting2D` 已触发 `onDisable`（全局 `walk` 自动还原）
- [ ] 同层高频节点已确认同图集或 BMFont/`LabelAtlas`/`CHAR`，实测 DC 确实下降
- [ ] 目标平台（微信/抖音小游戏真机、iOS & 低端安卓）已实测帧率、遮挡与 `UIOpacity` 透明度表现正常
