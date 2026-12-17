# Cocos Creator 3.5.2 自定义 Sorting2D 使用与注意事项

> 本文档适用于 **Cocos Creator 3.5.2**（Web / 微信小游戏 / 抖音小游戏等 JS 渲染管线平台）。方案通过运行时 Hook `Batcher2D.prototype.walk` 实现跨父节点穿插渲染与分层合批，**无需修改引擎源码**。

---

## 1. 组件分工与基本用法

| 组件 | 挂载位置 | 作用 |
|---|---|---|
| `SortingScope2D` | 战斗层 / 地图世界容器节点（如 `GameWorld`） | 限定排序作用域，作用域遍历结束立即提交排序后的渲染队列 |
| `Sorting2D` | 需要跨父节点穿插或分层合批的节点（角色、阴影、特效、血条等） | 通过 `sortingLayer`（大层）和 `sortingOrder`（层内序）控制渲染先后 |

### 推荐层级规划（示例）

建议在项目中用枚举统一管理 `sortingLayer`，避免散落的魔法数字：

```typescript
export enum SortingLayer {
    GroundShadow = 0,  // 地面阴影（全部合批）
    GroundEffect = 1,  // 地面阵法/预警圈
    Actor        = 2,  // 角色、怪物、建筑（可按 -Y 动态设置 sortingOrder）
    AirEffect    = 3,  // 技能特效、子弹
    WorldHUD     = 4,  // 血条、头顶名称、伤害飘字（全部合批）
}
```

### 2.5D 按 Y 轴实时遮挡写法

```typescript
// 仅在角色位置变化时更新即可，无需每帧无条件赋值
sorting2D.sortingOrder = -Math.round(this.node.worldPosition.y);
```

---

## 2. 重点避坑事项

### 2.1 必须配合 `SortingScope2D`，防止遮挡外层 UI

> **警告**：如果不在 `GameWorld` 上挂 `SortingScope2D`，所有 `Sorting2D` 节点会延迟到整个 `Canvas` 遍历结束才渲染，导致游戏里的角色、血条**盖住后面的 `UILayer`**。

推荐节点树结构：

```text
Canvas
├── Bg（普通背景，最先渲染）
├── GameWorld  ← 挂 SortingScope2D（内部所有 Sorting2D 仅在此范围内穿插）
│   ├── Actors
│   └── Effects
└── UILayer（普通 UI，稳稳盖在 GameWorld 之上）
```

### 2.2 严禁跨 `Mask` 排序

- `Mask` 依赖模板缓冲（Stencil）的开启与关闭。把 `Mask` 内部的节点抽到外部统一排序，会导致裁剪失效或污染后续节点。
- **正确做法**：如果 `Mask` 内部也需要跨节点排序，给 `Mask` 下的内容根节点单独挂一个 `SortingScope2D`，且不要把 `Sorting2D` 挂在 `Mask` 节点本身。

### 2.3 只改变渲染顺序，不改变触摸点击顺序

- 与 Cocos 3.8+ 官方 `Sorting` 组件一致，修改 `Batcher2D` 只影响**画面遮挡关系**，不影响节点树的触摸事件命中顺序。
- **正确做法**：需要响应点击的按钮、弹窗等交互 UI，统一放在 `SortingScope2D` 外层的 `UILayer` 中，按正常节点树层级管理。

### 2.4 理解“嵌套 `Sorting2D`”与“普通子节点”的渲染归属

- **普通子节点**（未挂 `Sorting2D`）：跟随离它最近的祖先 `Sorting2D` 节点一起渲染。
- **嵌套 `Sorting2D` 子节点**（自己也挂了 `Sorting2D`）：会脱离父节点的层级，按自身的 `(sortingLayer, sortingOrder)` 参与当前作用域的全局排序。
- 典型用法：`Hero`（`Actor` 层）→ 子节点 `Shadow`（`GroundShadow` 层）+ 子节点 `HPBar`（`WorldHUD` 层），既保持了跟随移动的父子结构，又实现了全局按层合批。

### 2.5 不要混用废弃的 `UITransform.priority`

- Cocos 3.5.2 中残留的 `UITransform.priority` 已被官方废弃，底层会修改同级子节点顺序，与 `Sorting2D` 混用会导致不可预期的显示错乱。

### 2.6 编辑器预览与运行环境差异

- 为避免干扰编辑器场景树与热重载，Hook 默认仅在运行时（`!EDITOR`）生效，**编辑器 Scene 视图中看不到跨父节点排序效果**，需在浏览器预览或小游戏真机中验证。
- 若未来需要发布**原生平台（iOS/Android）**，需在真机单独验证 `director.root.batcher2D.walk` 是否走 JS 管线。

### 2.7 切场景与对象池回收

- 节点禁用（`active = false`）或回收进对象池时，`Sorting2D.onDisable` 会自动清理挂载在节点上的缓存引用；复用时需重新确认 `sortingLayer` / `sortingOrder` 已重置为正确值，避免沿用上一次的脏数据。

---

## 3. 分层合批与降 DC 性能优化建议

在渲染内容不变的前提下，利用 `Sorting2D` 降 DrawCall 能有效减少 WebGL / 小游戏的 CPU 渲染提交开销，但需注意以下几点：

1. **同层还要同材质/同图集才能合批**
   - 阴影、血条底图/进度条尽量打进同一张自动图集（Auto Atlas）。
   - 文字类（头顶名字、飘字）如果想和同层文字合批，优先使用 **BMFont** 或 `Label` 的 **`CHAR` 缓存模式**（注意 `CHAR` 模式下避免大量生僻字撑爆公共字库纹理）。
2. **`Spine` 与自定义 Shader 会打断合批**
   - 同层内如果穿插了 `Spine`（未开启 `enableBatch` 或材质不同）或自定义 `Material`，会打断前后 `Sprite` 的合批。
   - 尽量把 `Spine` 归在独立的 `sortingLayer`（或与普通 UI/血条/阴影彻底分层），不要让普通 `Sprite` 夹在多个 `Spine` 之间。
3. **验证性能不要只看 DC 数字**
   - **DC > 100 → 降到 30~50**：小游戏/Web 真机帧率和发热改善通常非常明显。
   - **DC 本来就在 30 以内**：继续压 DC 收益有限，若仍卡顿应优先排查 **Spine 骨骼更新耗时、Overdraw（大面积半透明叠加）、update 逻辑与 GC**。
   - 对比优化前后请以真机 **Frame Time（单帧耗时）** 和 Chrome Performance / 小游戏性能面板中的 **`Batcher2D` / `drawElements` 耗时** 为准。

---

## 4. 上线前自检清单

- [ ] 战斗层/地图层根节点已挂载 `SortingScope2D`，外层 UI 未被遮挡
- [ ] 没有节点跨 `Mask` 参与排序
- [ ] 需要点击交互的 UI 节点未依赖 `Sorting2D` 控制点击优先级
- [ ] 同层高频节点（阴影、血条、飘字）已使用同图集或 `CHAR`/BMFont，验证 DC 确实下降
- [ ] 对象池回收复用节点时，已重置 `sortingLayer` / `sortingOrder`
- [ ] 目标平台（微信/抖音小游戏真机、iOS & 低端安卓）已实测帧率、遮挡与透明度（`UIOpacity`）表现正常
