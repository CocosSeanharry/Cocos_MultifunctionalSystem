# Cocos Creator 3.x Spine 高性能合批组件（支持 CPU 合批 + GPU Instancing）

专为同屏大量 Spine 角色/特效场景打造的高性能合批渲染方案，**显著降低 DrawCall（DC）与渲染开销，有效缓解移动端同屏多 Spine 导致的掉帧与发热问题**。

---

## 核心特性

- **开箱即用，零侵入工程**：纯组件化接入，继承自引擎原生 `sp.Skeleton`，无需魔改引擎底层，不影响原有 Spine 动画播放与事件逻辑。
- **双模式合批，按需切换**：
  - **独立 CPU 合批（`BatchedSpine`）**：替换原 `sp.Skeleton` 即可生效，无需写一行代码；支持实时模式与缓存模式，支持 `Mask` 裁切，自动在遇到普通 UI 时打断以保证层级正确。
  - **GPU Instancing 硬件实例化（`InstancedSpineBatch`）**：挂载在共同父节点上即可接管子 `BatchedSpine`（缓存模式 `SHARED_CACHE`），将同帧 Spine 合并为单次实例化 DrawCall，大幅降低 CPU 顶点计算与提交开销。
- **WebGL1 自动回退**：在不支持 `INSTANCED_ARRAYS` 的设备或 WebGL1 环境下，自动切换为集中式 CPU 增量脏更新合批（也可配置回退为独立 `BatchedSpine`），业务代码无需做平台兼容分支。
- **同类动画帧同步**：支持将相同 `SkeletonData`、相同动画的循环 Spine 统一至同一显示帧，显著提升合批与实例化合并率，且不影响独立计时与非循环动画回调。
- **静态布局矩阵缓存**：内置相对变换矩阵缓存机制，支持按需刷新，进一步降低每帧 CPU 矩阵运算消耗。
- **内置性能压测示例**：附带完整测试场景与统计脚本，一键对比开启前后的 FPS、FrameTime、RenderTime、DrawCall、Instances 与 2D Batches。

---

## 性能实测对比

在浏览器开启 **20 倍 CPU 降速** 模拟低端机环境下进行同屏多 Spine 压测（真机手机端体感与温控改善更明显）：

- **FrameTime 降低约 15ms**
- **FPS 提升约 10 帧**
- **DrawCall 大幅收敛**

![合批前性能对比](https://download.cocos.com/CocosStore/resource/1948810380b348aebc5b2a08932f672a/1948810380b348aebc5b2a08932f672a.png)
![合批后性能对比](https://download.cocos.com/CocosStore/resource/bce906a6412744b49bd7154763fd6e2a/bce906a6412744b49bd7154763fd6e2a.png)

---

## 适配环境与平台

- **引擎版本**：Cocos Creator 3.5.2（理论上兼容 3.5.x ~ 3.8.x，其他小版本请按需测试）
- **已验证上线平台**：
  - H5（Web Mobile / Web Desktop）
  - 微信小游戏
  - iOS 原生平台

> 以上平台均已在商业上线项目中稳定使用；Android、抖音小游戏等其他平台暂未做完整回归测试，请自行测试验证。

---

## 资源目录说明

| 文件 | 说明 |
| --- | --- |
| `scripts/BatchedSpine.ts` | 核心合批 Spine 组件（继承 `sp.Skeleton`，支持独立 CPU 合批及被父节点实例化接管） |
| `scripts/InstancedSpineBatch.ts` | 高阶批量渲染管理器组件（挂载于共同父节点，支持 GPU Instancing 与 WebGL1 集中式 CPU 回退） |
| `shader/instanced-spine.effect` | GPU Instancing 专用 Shader（支持双色染色、PMA、每实例 Transform/Color） |
| `shader/instanced-spine.mtl` | GPU Instancing 专用材质（绑定到 `InstancedSpineBatch` 的 `CustomMaterial`） |
| `demo/SpineTest.scene` / `demo/SpineTest.ts` | 示例与性能压测场景及统计脚本 |

---

## 快速使用教程

### 方式一：零代码基础合批（独立 `BatchedSpine`）

适合任意节点结构、需要 `Mask` 裁切、或使用 `REALTIME` 实时模式的 Spine：

1. 将原本节点上的 `sp.Skeleton` 组件替换为 **`BatchedSpine`**（菜单路径：`添加组件 -> Spine -> BatchedSpine`）。
2. 确保勾选 **`enableBatchTest`**（默认已开启）。
3. 保持相邻同图集、同材质的 Spine 节点在层级中连续排列，即可自动合并 DrawCall。

![使用教程示意图](https://download.cocos.com/CocosStore/resource/788e5357a4df4875aec0df8d1772f940/788e5357a4df4875aec0df8d1772f940.png)

---

### 方式二：极致性能合批（`InstancedSpineBatch` + GPU Instancing）

适合同屏大量相同/同类小怪、特效、角色（例如割草、塔防、SLG 战斗场景）：

1. **父节点配置**：
   - 在一组 Spine 的共同父节点上添加 **`InstancedSpineBatch`** 组件（菜单路径：`添加组件 -> Spine -> InstancedSpineBatch`）。
   - 将资源包中的 **`instanced-spine.mtl`** 拖入该组件的 **`CustomMaterial`** 属性槽中。
2. **子节点配置**：
   - 子 Spine 节点使用 **`BatchedSpine`** 组件，并将动画模式（`Animation Cache Mode`）设为 **`SHARED_CACHE`**。
   - 确保勾选 **`enableGPUInstancing`**（默认已开启）。
3. **动态增删与移动调用（可选）**：
   - 动态创建、销毁或对象池回收 Spine 后，调用一次父节点的 `refreshInstances()`（也可在检查器开启 `autoRescan` 自动定时扫描）。
   - 若子 Spine 节点持续移动，建议关闭 `cacheRelativeTransforms`；若为静态布局并在运行时偶发修改坐标，保持开启并在修改后调用 `refreshCachedTransforms()` 即可。

### 关键参数说明

| 组件 | 属性 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `BatchedSpine` | `enableBatchTest` | `true` | 开启 CPU 世界空间顶点烘焙与 DrawCall 自动合并 |
| `BatchedSpine` | `enableGPUInstancing` | `true` | 允许父节点 `InstancedSpineBatch` 接管（仅缓存模式生效） |
| `BatchedSpine` | `enableGPUAnimationSync` | `true` | 允许与父节点下同类 Spine 同步显示帧，特殊动画可单独关闭 |
| `InstancedSpineBatch` | `enableWebGL1CpuFallback` | `true` | 设备不支持 GPU Instancing 时自动回退为集中式 CPU 合批 |
| `InstancedSpineBatch` | `synchronizeAnimationFrame` | `true` | 统一相同骨架与动画的显示帧以提高合批率，不改内部计时与事件 |
| `InstancedSpineBatch` | `synchronizeLoopAnimationsOnly` | `true` | 仅同步循环动画，非循环动画保持独立表现与完成回调 |
| `InstancedSpineBatch` | `cacheRelativeTransforms` | `true` | 缓存相对变换矩阵；子节点持续移动时请关闭 |
| `InstancedSpineBatch` | `autoRescan` / `rescanInterval` | `false` / `30` | 是否定时自动扫描子节点变化（推荐手动调用 `refreshInstances()`） |

---

## 注意事项

1. **GPU Instancing 使用限制**：`InstancedSpineBatch` 仅接管 `Animation Cache Mode` 为 **`SHARED_CACHE`** 的后代 `BatchedSpine`，且节点链路中不支持 `Mask` 裁切；需要 `Mask` 或实时骨骼混合的 Spine 请直接使用方式一（独立 `BatchedSpine`）。
2. **自定义材质与纹理**：同图集、同混合模式（BlendMode）、同预乘状态（Premultiplied Alpha）且层级相邻的 Spine 可合并至同一批次。
3. **超大骨架兼容**：单骨架顶点数超过 65535 时会自动走安全分块路径，不依赖移动端 Uint32 索引扩展。

---

## 联系作者

如有使用问题、定制需求或技术交流，欢迎联系作者：

`联系作者` seanharrywork@163.com 

---

## 版权声明

- 本插件源码支持商业项目使用，商业授权范围仅限于购买者自行开发的游戏或应用作品中。
- 禁止对本插件源码及资源进行任何形式的转售、租赁、二次分发、开源上传或非法传播。

---

## 购买须知

本产品为付费虚拟数字商品，一经购买成功概不退款，请在支付前仔细阅读功能说明与适配平台并谨慎确认购买内容。
