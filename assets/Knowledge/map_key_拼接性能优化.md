# 游戏开发坐标 Key 性能优化：告别 `${posX}_${posY}` 动态拼接

在 Cocos Creator（TypeScript / V8）等游戏开发场景中，使用模板字符串 `${posX}_${posY}` 作为 `Map` 或对象的 Key 来索引二维网格坐标非常直观，但在高频逻辑（如 `update`、A* 寻路、AOI 视野剔除、子弹碰撞网格）中，这是最典型的隐形性能杀手与 GC（垃圾回收）源头。

本文详细剖析动态拼接字符串的性能影响，并提供 **4 种不同场景下的零 GC 替代实现方案**。

---

## 一、动态拼接 `${posX}_${posY}` 的 4 大性能隐患

1. **高频堆内存分配与 GC 卡顿（最致命）**
   字符串在 JS / TS 中是不可变对象（Immutable）。每次执行 `${posX}_${posY}` 都会先将数字转为临时字符串，再在堆（Heap）上申请新内存拼接。若每帧执行 1,000 次，每秒就会产生 60,000 个短命字符串垃圾，频繁触发 V8 的 Minor GC 甚至全停顿（Major GC），导致游戏周期性掉帧。
2. **无法享受字符串驻留（String Interning）**
   V8 引擎的指针级快速比对仅对代码里写死的**字面量**有效。运行时动态拼出的 `"12_34"` 每次都是堆上的全新对象，无法走指针快路径，必须每次重新遍历计算哈希并逐字符比对。
3. **哈希计算与内存开销大**
   * `number` 做 Key 时，V8 通过极简位运算即可得出哈希槽位；字符串则需按长度逐字节计算哈希。
   * 在 64 位 V8 引擎中，每个短字符串对象至少额外占用 **24~32 字节** 的对象头内存，数万个格子光 Key 就会消耗数 MB 内存。
4. **反向解析（拆解坐标）极其昂贵**
   若需从 Key 还原 `posX` 和 `posY`，调用 `key.split("_")` 配合 `Number()` 会再次分配临时数组和两个新字符串，内存开销直接翻倍。

---

## 二、多场景替代实现方案（零 GC）

### 方案 1：32 位整数位打包（通用标准方案）
* **适用场景**：绝大多数中等规模地图，坐标范围在 `[-32768, 32767]` 以内，且地图较稀疏（适合搭配 `Map<number, T>` 使用）。
* **核心原理**：将 `x` 存入高 16 位，`y` 存入低 16 位，合并为一个 32 位整数。纯 CPU 寄存器位运算，耗时 $< 1\text{ ns}$，0 内存分配。

```typescript
/**
 * 打包二维坐标为 32 位整数 Key
 * 支持坐标范围：-32768 ~ 32767
 * 注意：必须加 & 0xFFFF，防止负数坐标的高位符号位污染结果
 */
export function packCoord32(x: number, y: number): number {
    return ((x & 0xFFFF) << 16) | (y & 0xFFFF);
}

/** 还原 X 坐标（算术右移自动保留正负号） */
export function unpackX32(key: number): number {
    return key >> 16;
}

/** 还原 Y 坐标（先左移再算术右移，完美还原 16 位有符号负数） */
export function unpackY32(key: number): number {
    return (key << 16) >> 16;
}

// 使用示例
const gridMap = new Map<number, TileNode>();
gridMap.set(packCoord32(15, -8), node);
const target = gridMap.get(packCoord32(15, -8));
```

---

### 方案 2：53 位安全整数乘法偏移（超大世界地图）
* **适用场景**：开放世界、SLG 大地图等坐标超过 `±32767` 的场景。
* **核心原理**：JS 的位运算（`<<`、`|`）仅支持 32 位整数，但 `number`（IEEE 754 双精度浮点数）的安全整数范围高达 $2^{53} - 1$（约 $9 \times 10^{15}$）。利用乘法偏移可无损支持千万级坐标。

```typescript
// 支持非负坐标 0 ~ 67,108,863（约 6700万 × 6700万 超大地图）
const SHIFT_26 = 67108864; // 2^26

export function packLargeCoord(x: number, y: number): number {
    return x * SHIFT_26 + y;
}

export function unpackLargeX(key: number): number {
    return Math.floor(key / SHIFT_26);
}

export function unpackLargeY(key: number): number {
    return key % SHIFT_26;
}
```
> **提示**：若超大世界包含负数坐标，只需在打包前统一加上半宽偏移量（例如 `x + 33554432`）转为非负整数即可。

---

### 方案 3：偏移映射 + 一维平铺数组 / `TypedArray`（固定小范围极限性能）
* **适用场景**：地图边界固定且较小（例如 `x, y ∈ [-100, 100]`，共 $201 \times 201 = 40,401$ 格）的战棋、塔防、Roguelike 房间。
* **核心原理**：**彻底抛弃 `Map` 和哈希计算**，通过加偏移量将坐标映射为 `[0, 40400]` 的连续一维数组下标，实现 $O(1)$ 硬件级内存直寻址。

```typescript
const OFFSET = 100;
const WIDTH = 201; // -100 ~ 100 共 201 个刻度

/** 坐标转一维数组下标（耗时 ~0.3 ns，0 GC） */
export function coordToIndex(x: number, y: number): number {
    return (y + OFFSET) * WIDTH + (x + OFFSET);
}

/** 下标还原 X 坐标 */
export function indexToX(index: number): number {
    return (index % WIDTH) - OFFSET;
}

/** 下标还原 Y 坐标（| 0 代替 Math.floor，速度更快） */
export function indexToY(index: number): number {
    return ((index / WIDTH) | 0) - OFFSET;
}

// 1. 若存储数值状态（如 0=空地, 1=障碍, 2=陷阱）：使用 Uint8Array
// 整张 40,401 格地图仅占 40 KB 内存，可完整驻留 CPU L1 缓存
const gridState = new Uint8Array(WIDTH * WIDTH);
gridState[coordToIndex(-50, 88)] = 1;
const state = gridState[coordToIndex(-50, 88)];

// 2. 若存储对象引用（如 Tile 节点）：使用定长数组，省去 Map 哈希桶开销
const gridNodes: (TileNode | null)[] = new Array(WIDTH * WIDTH).fill(null);
gridNodes[coordToIndex(-50, 88)] = node;
```

---

### 方案 4：16 位短整数极简打包（小范围稀疏地图 / 网络同步）
* **适用场景**：坐标范围在 `[-100, 100]`（跨度 $\le 255$），但地图极其稀疏（4 万格里只用几十格），或需要将坐标打包成二进制发给服务端以节省流量。
* **核心原理**：偏移后的 `[0, 200]` 恰好能装进 1 个字节（8 位无符号整数 `0~255`），两个坐标合并仅占 **2 字节（`Uint16`）**。

```typescript
const OFFSET = 100;

/** 打包为 0 ~ 51400 的 16 位整数（仅占 2 字节） */
export function packCoord16(x: number, y: number): number {
    return ((x + OFFSET) << 8) | (y + OFFSET);
}

export function unpackX16(key: number): number {
    return (key >> 8) - OFFSET;
}

export function unpackY16(key: number): number {
    return (key & 0xFF) - OFFSET;
}
```

---

## 三、性能与内存横向对比（以 `±100` 共 40,401 格全满为例）

| 存储方案 | 单 Key / 槽位开销 | 总内存占用 | 查询耗时 | 垃圾回收 (GC) |
| :--- | :--- | :--- | :--- | :--- |
| **`${x}_${y}` + `Map`** | ~64 字节（字符串头 + 哈希节点） | ~2.6 MB | ~40~80 ns | **极高**（每帧拼接即掉帧） |
| **`packCoord16/32` + `Map`** | ~24 字节（仅哈希节点） | ~960 KB | ~15 ns | **零** |
| **`coordToIndex` + `Uint8Array`** | **1 字节**（无 Key，直接下标） | **40 KB** | **< 1 ns** | **零** |

---

## 四、工程选型速查建议

* **固定小范围密集地图（如 `±100`）**：首选 **方案 3（偏移映射 + `TypedArray` / 定长数组）**，触及硬件性能天花板。
* **小范围稀疏地图 / 网络协议发包**：首选 **方案 4（16 位打包）**，省内存且极度省流量。
* **常规动态/稀疏地图（`±32767` 内）**：首选 **方案 1（32 位位打包 + `Map<number, T>`）**。
* **千万级大世界**：首选 **方案 2（53 位乘法偏移 + `Map<number, T>`）**。
* **何时可以保留 `${posX}_${posY}`**：仅在**初始化加载配置表（只执行一次）**或**极低频 UI 点击事件**中，为图代码直观可以保留；凡是进入 `update`、寻路、碰撞检测的逻辑，必须替换为上述数值方案。