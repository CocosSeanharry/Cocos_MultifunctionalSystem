# Cocos 多功能工具集

简体中文 · [English](README.en.md)

Cocos Creator **3.5.2** 工程，按性能优化、UI 组件、其他系统和基础工具收录。各模块独立放在 `assets/` 下，可按目录拷到业务工程使用。

UI 组件集中在 `assets/Componts`。Spine 合批在 3.5.2 上验证过；其他小版本请自行回归。

## 开源协议与商业授权边界

本项目自有代码采用 GNU 通用公共许可证第 3 版（`GPL-3.0-only`）。第三方代码和素材适用各自的许可条款。详见 [英文原文](LICENSE) 和 [中英对照](LICENSE.bilingual.md)。

### GitHub 与 Cocos Store 版本

- **GitHub 开源版**提供 BatchSpine 核心源码、测试示例和使用说明，可按 GPL-3.0 学习、测试和开发。
- **Cocos Store 商店版**提供可直接运行的完整示例场景（Demo Scene）、配套配置和详细使用文档，并附带 **BatchSpine 闭源商业项目授权**。购买者可通过商品页联系作者获取技术支持。 [查看商品详情](https://store.cocos.com/app/detail/8799)

| 使用场景 | 获取渠道 | 协议约束 |
| --- | --- | --- |
| **个人学习 / 私下测试** | GitHub 免费下载 | 按 GPL-3.0 使用。私下使用或修改时无需公开源码。 |
| **分发开源游戏 / 开源项目** | GitHub 免费下载 | 分发受 GPL-3.0 覆盖的衍生作品时，须按 GPL-3.0 许可整个受覆盖作品，并向接收者提供对应源码。 |
| **闭源商业游戏 / 商业应用** | **[Cocos Store 付费购买](https://store.cocos.com/app/detail/8799)** | 商业授权仅覆盖 [`assets/Componts/BatchSpine`](assets/Componts/BatchSpine) 下的 BatchSpine 组件。仓库其他自有组件仍按 GPL-3.0 提供，购买 BatchSpine 不授予这些组件的闭源分发权。 |

### 声明

1. 对外分发受 GPL-3.0 覆盖的衍生作品时，须遵守 GPL-3.0 的许可和对应源码义务，或事先取得覆盖所用组件的有效商业授权。
2. Cocos Store 的 BatchSpine 商业授权仅限购买者在自行开发的游戏或应用中集成使用。通过该商业授权取得的源码不得倒卖、转售或公开分发。具体授权条款见 [Cocos Store 商品页](https://store.cocos.com/app/detail/8799)。

## 模块一览

后面的章节仍按原顺序展开。分类只看这个模块主要解决什么问题。

### 性能优化

合批、视口剔除、列表复用，以及少分配的写法。

| 模块 | 目录 | 示例 | 说明 |
| --- | --- | --- | --- |
| Spine 合批 | `assets/Componts/BatchSpine/spine-batch` | `demo/SpineTest.scene` | CPU 合批 + GPU Instancing |
| 滚动列表合批 | `assets/BatchScrollView` | `BatchScrollView.scene` | 图文分层，降低列表 DrawCall |
| 虚拟滚动列表 | `assets/VScrollView` | `Sences/VScrollViewTest.scene` | 可视区复用 + 渲染分层 |
| Label 分离合批 | `assets/ViewBatch` | — | 把界面 Label 抽到同一层 |
| 矩形裁剪 | `assets\Componts\Sprite\RectMask` | `RectMask/RectMask.scene` | 改顶点和 UV 裁掉视口外区域，避免 Mask 打断合批 |
| TiledMap 共享剔除 | `assets/Componts/TiledMap` | — | 多层共用首层视口剔除结果 |
| 多图集图片合批 | `assets\Componts\Sprite\MultiTexture_Sprite` | `MultiTexture2d.ts` | 不同图集的图片合批优化DC |
| 移除Color的图片 | `assets\Componts\Sprite\NoColorSprite` | `NoColorSprite.ts` |  把图片的Color属性移除减少计算量 |
| 2D 跨父节点排序 | `assets/Componts/Sort2D` | 见模块文档 | Hook `Batcher2D.walk`，跨父节点穿插渲染与分层合批 |
| 性能笔记 | `assets/Knowledge` | — | 1.坐标 Key 零 GC 写法 2.引擎缺陷：Widget组件和Spirte(九宫格) |


### UI 组件

挂在节点上使用的界面控件。

| 模块 | 目录 | 示例 | 说明 |
| --- | --- | --- | --- |
| 圆形头像遮罩 | `assets/HeadShader` | — | Shader 圆形裁切，可调半径与羽化 |
| 伸缩面板 | `assets/Componts/ExpandablePanel` | 见模块 README | 改变根节点长度，Mask 逐步露出 Item |
| 进度滑条 | `assets/Componts/Slider` | `SliderProgress_Horizontal.prefab` | 横/竖滑条，支持步长与编辑器预览 |
| 页签切换 | `assets/Componts/Toggle` | — | 自定义 Toggle，切换前可拦截 |
| 位图字体 | `assets/Componts/BitmapFont` | — | 给 Label 套 LabelAtlas |

### 其他系统

自带数据和示例场景的业务模块。

| 模块 | 目录 | 示例 | 说明 |
| --- | --- | --- | --- |
| JPS 寻路 | `assets/JPS` | `JPS/JPS.scene` | JPS 跳点寻路，开放列表用二叉最小堆 |
| 红点系统 | `assets/RedPoint` | `RedPoint/RedPoint.scene` | 树形红点，父节点自动汇总 |

### 基础工具

引擎原型上的扩展，以及向量、坐标、时钟。

| 模块 | 目录 | 示例 | 说明 |
| --- | --- | --- | --- |
| 引擎扩展 | `assets/CocosExtends.ts` | — | Node / Spine 常用原型方法 |
| 通用工具 | `assets/Utils` | — | 向量转换、坐标打包、服务器时钟 |

---

## 1. JPS 寻路 + 二叉最小堆

网格跳点寻路。开放列表用 `MinHeap`，比较器决定堆序；节点 f 值变化时重新入堆，弹出时丢掉过期条目（lazy 更新）。

| 文件 | 职责 |
| --- | --- |
| `JPS.ts` | 寻路入口 `StartFindPath` |
| `MinHeap.ts` | 通用二叉最小堆，`push` / `pop` 为 O(log n) |
| `JpsNode.ts` | 节点、g / h / f、父节点 |
| `JPSUtils.ts` | 八方向与代价（直线 10、斜向 14） |
| `MapEditor.ts` | 示例地图：拖起点、终点，点格子设障碍 |

```typescript
const path = jps.StartFindPath(startPos, endPos, blockPoints);
// path 为从起点到终点的格子坐标；找不到时返回空数组
```

`MinHeap` 不依赖寻路，其他优先队列可以直接复用。坐标打包可改用 `assets/Utils/FrameWorkUtils.ts` 里的 `CoordUtils`。

---

## 2. Spine 合批

同屏大量 Spine 时降低 DrawCall。方案在 `assets/Componts/BatchSpine/spine-batch`，详细说明见 [spine-batch/README.md](assets/Componts/BatchSpine/spine-batch/README.md)。

两种接法：

1. **独立 CPU 合批**：把 `sp.Skeleton` 换成 `BatchedSpine`，勾选 `enableBatchTest`。相邻、同图集、同材质的 Spine 会合并 DrawCall，支持 Mask 与实时模式。
2. **GPU Instancing**：父节点挂 `InstancedSpineBatch`，材质用 `shader/instanced-spine.mtl`；子节点用 `BatchedSpine`，动画缓存设为 `SHARED_CACHE`。不支持 Instancing 的环境会回退到 CPU 合批。

`InstancedSpineBatch` 只接管缓存模式，且节点链路上不能有 Mask。需要裁切或实时骨骼时用方式 1。

示例场景：`assets/Componts/BatchSpine/spine-batch/demo/SpineTest.scene`。

---

## 3. 滚动列表合批

`BatchScrollView` 挂在带 `ScrollView` 的节点上（菜单 `UI/BatchScrollView`）。

启动时把 item 上的图片拆到同级 `followContent`，文字留在原 content。图片节点连续排列，方便引擎合批。滚动时 `followContent` 跟随 content 的世界坐标。

- content 默认取 `view/content`
- 滚动回调会自动写进 `ScrollView.scrollEvents`
- 列表项结构变化后调用 `RenderFollowContent()` 重新拆分

---

## 4. 虚拟滚动列表

`LoopList` 只创建可视区附近的 cell，滑出视口后回收显示节点。配合 `RenderAlternative` 可以把 Label、Sprite 抽到同一渲染层，进一步合批。

```typescript
const list = LoopList.ins<IData>("Mail");
await list.init(this.scrollView, this.renderLayer, 18);
list.initData(data, this.showPrefab, size(600, 80), v2(0.5, 0.5));
```

| 方法 | 作用 |
| --- | --- |
| `init(scrollView, renderLayer, cellMaxNum)` | 绑定滚动视图。`cellMaxNum` 建议设为「一屏最多可见数量 × 2 + 2」 |
| `initData(data, prefab, size, anchor)` | 灌入数据并生成 cell |
| `pushDatas` / `insertData` / `removeData` | 追加、插入、删除 |

显示节点继承 `ShowNode`，在 `initShow` 里刷新内容，在 `onRecircle` 里释放引用。需要分层时，在对应渲染组件上挂 `RenderAlternative`。

注意：开启 `cellMaxNum` 后只支持单行或单列。被代理节点的父级不要出现 `scaleX` 与 `scaleY` 不一致。

示例：`assets/VScrollView/Sences/TestLoop.ts`。

---

## 5. Label 分离合批

`assets/ViewBatch`。`RenderLabelSplice` 挂在界面根节点上，把子树里的 `Label` 抽到 `LabelContent`，让文字节点连续排列以便合批。

| 属性 / 组件 | 作用 |
| --- | --- |
| `isAutoOpen` | `onLoad` 时自动收集 |
| `LayerUpTo` | `LabelContent` 插到该节点的同级位置 |
| `LabelSpliceItem.Ignore` | 本节点及子节点都不拆 |
| `GroupLabels` | 拆出来的 Label 放到以当前节点命名的分组下 |
| `cosplay_AND_SkipChild` | 自己没有 Label 也当成文字节点搬走，并不再查子节点 |

动态增删节点后调用 `Refresh()`。`Ignore`、`GroupLabels` 要在分离前设好，已搬走的 Label 不会自动重新分组。

---

## 6. 矩形裁剪

`RectClippedSprite` 继承 `Sprite`，在提交 GPU 之前改四个顶点的位置和 UV，只露出与视口相交的部分。不挂 `Mask`，进出视口时不会切换模板状态、打断合批。

本工程是 Creator **3.5.2**，用 `RectClippedSprite_V2`。`RectClippedSprite` 给 3.8.8 用：3.5.2 的 Simple 组装器只存 2 个局部对角点，右上角取 `data` 最后一项；3.8.8 存 4 个局部顶点，右上角是 `data[3]`。

| 文件 | 职责 |
| --- | --- |
| `RectClippedSprite_V2.ts` | 3.5.2 裁剪组件，本工程使用 |
| `RectClippedSprite.ts` | 3.8.8 裁剪组件 |
| `技术.md` | 顶点布局、UV 插值与手算示例 |

接入：

1. 保留 `ScrollView → View → Content`。
2. 要裁的图片换成 `RectClippedSprite_V2`，类型选 **Simple**，把 View 的 `UITransform` 拖到 `viewport`。多张图可以共用同一个 View。
3. 去掉 View 上的 `Mask`。

完全在视口外会跳过这次提交。组件只裁自己的图片，Label、子节点和点击范围要另外处理。节点需要和视口轴对齐，XY 缩放为正；旋转、倾斜或负缩放不在计算范围内。原理见 [技术.md](assets/Componts/Sprite/RectMask/Scritps/技术.md)。

示例场景：`assets/Componts/Sprite/RectMask/RectMask.scene`。

---

## 7. TiledMap 共享剔除

> 来源：[江南百景图](https://forum.cocos.org/t/topic/134525)

`ShareCullingTiledMap` 继承引擎 `TiledMap`，图层用 `ShareCullingTiledLayer`。首层自己算视口剔除，其余层直接复用首层的 `_cullingRect`，避免每层各算一遍。

检查器开关 **按完整图层尺寸剔除**：

- 关闭：按首层实际有瓦片的边界算
- 开启：按首层完整宽高算，避免首层外圈留空时把其他层裁掉

各共享层的尺寸、偏移和变换需要一致。切换该开关会让视口缓存失效并重新剔除。

---

## 8. 红点系统

路径形如 `Main.Mail.System` 的树。叶子 `SetValue` / `AddValue` 后，数量沿父节点向上汇总。UI 只绑定自己关心的路径。

接入：

1. 在 `RedPointConst` 里增加路径枚举。
2. 把路径写进 `RedPointSystem.RedPointTreeList`。根必须是 `Main`。
3. 要显示数字的节点挂 `RedPointCom`，只要红点的节点挂 `RedPointLeafCom`，在检查器里选对应路径。
4. 业务侧改数量：

```typescript
RedPointSystem.Init();
RedPointSystem.SetValue(RedPointConst.mailSystem, 3);
RedPointSystem.AddValue(RedPointConst.mailAllianceAward, 1);
```

数量大于 0 才显示；`RedPointCom` 超过 99 显示 `99+`。更短的配置说明见 [RedPoint.md](assets/RedPoint/RedPoint.md)。

---

## 9. 圆形头像遮罩

`CircleMaskShader` 挂在带 `Sprite` 的节点上，编辑器里可直接看效果。材质走 `mask.effect` / `mask.mtl`。

| 属性 | 含义 |
| --- | --- |
| `radius` | 圆半径，0 ~ 1 |
| `feather` | 边缘羽化 |
| `centerX` / `centerY` | 圆心，默认 0.5 |

组件在 `start` / `onEnable` 时把参数写进材质实例。换图或改尺寸后需要重新启用节点，或自行再调一次材质更新。

---

## 10. 伸缩面板

`ExpandablePanel` 改变根节点宽或高，用 Viewport 上的矩形 Mask 逐步露出 Item。Item 保持原大小和自身 `active`，收起结束后关闭 Viewport。菜单路径：`自定义组件/UI/ExpandablePanel（伸缩面板）`。

默认时长 0.35 秒。展开 cubic-out，收起 cubic-in-out。这是面板伸缩，不提供拖动滚动。

| 方向 | 锚点 | 效果 |
| --- | --- | --- |
| Horizontal | `anchorX = 0` | 左端固定，向右展开 |
| Horizontal | `anchorX = 1` | 右端固定，向左展开 |
| Vertical | `anchorY = 1` | 上端固定，向下展开 |
| Vertical | `anchorY = 0` | 下端固定，向上展开 |

```typescript
const panel = this.node.getComponent(ExpandablePanel);
await panel.expand();
await panel.collapse();
await panel.setExpanded(true, false); // 跳过动画，仍执行回调
await panel.toggle();
```

`expand` / `collapse` / `setExpanded` / `toggle` 返回 `Promise<boolean>`。忙碌、取消或等待回调失败时为 `false`。节点搭建、状态图和回调顺序见 [ExpandablePanel/README.md](assets/Componts/ExpandablePanel/README.md)。

---

## 11. 进度滑条

`SliderProgress` 用背景条、填充条和滑块表现进度，支持横向、纵向。编辑器里可拖 `value` 预览，运行时才派发回调。预制体：`assets/Componts/Slider/SliderProgress_Horizontal.prefab`。

| 属性 | 作用 |
| --- | --- |
| `minValue` / `maxValue` | 数值范围 |
| `step` | 步长，`0` 表示不限制 |
| `precision` | 回调取值的小数位数，`0` 为整数，`-1` 不处理 |
| `direction` | `Horizontal` 或 `Vertical` |

背景响应按下，滑块响应拖动。数值变化：

```typescript
slider.onValueChanged = (val: number) => { /* 可登记多个 */ };
slider.value = 0.5;
```

填充和滑块位置按背景中心向两侧计算，背景锚点需要在中心。

---

## 12. 页签切换

父节点挂 `CustomToggleContainer`，每个页签子节点挂 `CustomToggle`，并指定普通态、选中态两个节点。`pageContents` 与子 Toggle 顺序一致，选中时只激活对应页面。

- `defaultIndex`：启动时选中的下标
- `beforeCheckEvents`：切换前检查。回调里调用 `setTogglePermission(false)` 可拦住本次切换
- `checkedEvents`：切换成功，参数为新下标
- `selectToggle(index, force)`：`force` 为 true 时跳过检查直接切

再次点当前页不会重复派发。

---

## 13. 位图字体

`Core_BitmapFont` 挂在带 `Label` 的节点上。`start` 时写入 `LabelAtlas`、字号、`spacingX` 和 `Overflow`。`Overflow` 为 `SHRINK` 时显示 `lineHeight`，并按该高度改 `UITransform`。

---

## 14. 引擎扩展

`assets/CocosExtends.ts` 在运行时挂到引擎原型上，业务脚本里直接调用。

| API | 作用 |
| --- | --- |
| `node.getOrAddComponent(Type)` | 有组件就返回，没有就 `addComponent` |
| `node.getChildByName_Component(name, Type)` | 按子节点名取组件，没有则挂上；子节点不存在返回 `null` |
| `skeleton.safeSetSkeletonData(data)` | 先失活并清理旧渲染数据，再换 `SkeletonData`，避免替换时报错 |
| `myInfo` / `myWarn` / `myError` | 调试日志。`DEBUG` 下保留真实调用栈 |

---

## 15. 通用工具

`assets/Utils`。

**FrameWorkUtils.ts**

- `VecoUtils.v2ToV3` / `v3ToV2`：向量互转，传入 `out` 可复用对象，避免 GC
- `CoordUtils.packCoord32` / `unpackX32` / `unpackY32`：二维整数打成 int32，X 高 16 位、Y 低 16 位，范围 `-32768 ~ 32767`

**ServerClock.ts**

用服务器时间校准，之后靠 `performance.now()` 往前走，不读 `Date.now()`，避免玩家改系统时间导致时钟跳变。

```typescript
gameServerClock.sync(serverTimestamp);
const now = gameServerClock.now();
isServerMessageExpired(messageServerTime, currentServerTime);
```

时间戳支持 number、string。无效时间戳视为未过期，用来兼容没带服务器时间的旧协议。默认有效期 `BOOST_MESSAGE_VALIDITY_MS`（10 秒）。

---

## 16. 性能笔记

[坐标 Key 拼接性能优化](assets/Knowledge/map_key_拼接性能优化.md)：`update`、寻路、碰撞里不要用 ``${x}_${y}`` 当 Map 的 Key。常规地图可直接用上面的 `CoordUtils.packCoord32`；超大地图、定长数组和 16 位短整数见该笔记。


## 17. 多图集合批

在顶点相关的计算里面添加了 if 判断，性能上不一定好，在只因为一个图集导致了DC跳变很大的情况下可以用


## 18. 移除Color的图片

> 来自：[江南百景图](https://forum.cocos.org/t/topic/135235)

性能待定，实测好像差不多

---

## 19. 2D 跨父节点排序（Sort2D）

`assets/Componts/Sort2D`。面向 Cocos Creator **3.5.2**（Web / 小游戏 JS 渲染管线），通过运行时 Hook `Batcher2D.prototype.walk` 实现跨父节点穿插渲染与分层合批，无需修改引擎源码。

| 文件 | 职责 |
| --- | --- |
| `SortingScope2D.ts` | 挂在战斗层 / 世界容器根节点，限定排序作用域，遍历结束即提交排序队列 |
| `Sorting2D.ts` | 挂在需要跨父节点排序或分层合批的节点上，按 `sortingLayer` / `sortingOrder` 排序 |
| `sorting2d_notes.md` | 层级规划、避坑指南、合批优化与上线自检清单 |

综合权重为 `sortingLayer * 100000 + sortingOrder`，同权重保持遍历稳定顺序。支持嵌套 `Sorting2D`（如角色子节点中的阴影、血条可脱离父节点分别参与全局分层合批），并正确传递父级 `UIOpacity`。

```typescript
// 2.5D 按 Y 轴实时遮挡（位置变化时更新）
sorting2D.sortingOrder = -Math.round(this.node.worldPosition.y);
```

注意：必须配合 `SortingScope2D` 隔离作用域，避免盖住外层 UI；不要跨 `Mask` 排序；只改渲染顺序不改触摸命中顺序；Hook 默认仅在运行时生效，编辑器中看不到跨父节点排序效果。详见 [sorting2d_notes.md](assets/Componts/Sort2D/sorting2d_notes.md)。
