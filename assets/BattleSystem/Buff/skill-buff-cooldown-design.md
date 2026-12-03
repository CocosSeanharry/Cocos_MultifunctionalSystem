# 技能、Buff 与冷却系统设计

更新时间：2026-11-23

项目：`D:\CocosProject\evil-spirit`；Cocos Creator 3.5.2 / TypeScript

版本范围：P0–P3 当前实现。P0–P2 已评审通过；P3 已实现并完成自动回归，等待评审及 Creator 验证。

本文根据当前工作区代码整理，说明实际运行链路、状态归属和扩展边界。测试数字引用 P3 完成时的验证记录；本次文档整理未重新执行测试或修改业务代码。

## 1. 设计概览

系统将技能施放后的状态分为两类：

- **Buff**：技能产生的持续战斗效果，包括属性加成、额外发射行为和眩晕标签。
- **Cooldown（CD）**：技能按钮何时可以再次使用，以及冷却遮罩如何显示。

二者分别存储、分别到期。修门持续时间使用 `skillDuration`，按钮冷却使用 `skillCd`；额外子弹的默认效果持续 10 秒，默认 CD 为 0，两者也可以独立存在。

```mermaid
flowchart TD
    UI[商店技能按钮] --> Request[使用或购买请求]
    Request --> Server[服务端广播 OnUseResource]
    Server --> Battle[BattleSystem]
    Enemy[敌人技能广播] --> Battle
    Snapshot[服务器快照] --> Restore[状态恢复]
    Restore --> Battle
    Battle --> Shop[handleShopSkill：库存与施放表现]
    Battle --> Buffs[BattleBuffStore：Room / Player]
    Battle --> CD[SkillCooldownModel]
    EnemyUI[ViewEnemySkillItem] --> CD
    Buffs --> Stat[BuffManager：属性汇总]
    Buffs --> Tag[ATKTowerBusiness：眩晕判断]
    Buffs --> Fire[BaseAttackTower：额外子弹]
    Buffs --> Removed[BuffChanged 移除通知]
    Removed --> Door[BuffManager：结束修门表现]
    CD --> View[SkillCooldownView：遮罩与按钮锁]
    Clock[服务器时钟] --> Tick[BattleSystem.update / Buff tick]
    Tick --> Buffs
    Clock --> View
```

图中 Buff 查询发生在各消费入口；属性重算仍由初始化、资源变化和增幅更新等业务入口调用。`BuffChanged` 当前没有承担所有属性的自动重算，也没有驱动冷却界面。

## 2. 模块与职责

| 文件 | 当前职责 |
| --- | --- |
| [BuffConst.ts](assets/Game/Scripts/Skill/Buff/BuffConst.ts) | Buff 标识、标签、叠加规则、属性类型和实例结构 |
| [BuffConfigs.ts](assets/Game/Scripts/Skill/Buff/BuffConfigs.ts) | Buff 静态配置；当前六种 Buff 均为 Refresh、最多一层 |
| [BuffContainer.ts](assets/Game/Scripts/Skill/Buff/BuffContainer.ts) | 单个作用域的存储、更新、汇总和到期移除；不依赖 Cocos |
| [BattleBuffStore.ts](assets/Game/Scripts/Skill/Buff/BattleBuffStore.ts) | 管理房间与玩家容器，合并查询并发送变更事件 |
| [TowerConfig.json](assets/resources/GameConfig/V1/TowerConfig.json) | 43301 正式配置，商店、施放和快照恢复统一通过 GameItemConfig 读取 |
| [SkillCooldownModel.ts](assets/Game/Scripts/Skill/SkillCooldownModel.ts) | 纯冷却数据模型；保存绝对结束时间和完整时长 |
| [SkillCooldownView.ts](assets/Game/Scripts/Skill/SkillCooldownView.ts) | 运行时挂载的 Cocos 组件；刷新遮罩及按钮锁 |
| [BattleSystem.ts](assets/Game/Scripts/Game/Battle/BattleSystem.ts) | 广播分发、效果写入、快照恢复和战斗状态清理 |
| [BuffManager.ts](assets/Game/Scripts/Game/Battle/BuffManager.ts) | 建筑光环写入、最终属性计算、修门结束处理 |
| [ATKTowerBusiness.ts](assets/Game/Scripts/Game/Battle/ATKTowerBusiness.ts) | 查询眩晕标签，控制塔停止与恢复攻击 |
| [BaseAttackTower.ts](assets/Game/Scripts/Tower/BaseAttackTower.ts) | 统一枪口发射、伤害分摊和延迟追加子弹 |
| [WarcraftTower.ts](assets/Game/Scripts/Tower/WarcraftTower.ts) | 双枪口、目标有效性及战斗机发射表现 |
| [ShopSkillPanel.ts](assets/Game/GameView/Scripts/ShopSkillPanel.ts) | 商店技能定义、库存助手、入口创建、数量与冷却 UI |
| [ViewEnemySkillItem.ts](assets/Game/GameView/Scripts/GameViewMode/Mode3/ViewEnemySkillItem.ts) | 敌人技能冷却、技能间锁定、升级与换类型处理 |
| [GameControl.ts](assets/Game/Scripts/Game/GameControl.ts) | 时钟校准、全量恢复编排、账号数量同步和生命周期清理 |

静态规则与运行时实例分开保存。塔直接查询 `BattleBuffStore`，不通过导入 `BattleSystem` 获取效果。

## 3. 时间约定

统一时钟入口是 `GameControl.getIns().getCurrentServerTime()`，底层使用 [ServerClock.ts](assets/CommonFrameWork/Manager/ServerClock.ts) 的服务器时间校准值与单调时钟推进。

| 数据 | 单位与语义 |
| --- | --- |
| `now`、`lastActiveTm`、`endTime` | 服务器毫秒时间戳 |
| 配置 `skillDuration`、`skillCd` | 秒 |
| 冷却模型 `duration`、`remaining()` | 秒 |
| 永久 Buff 的 `endTime` | `Infinity` |
| 塔的 `pendingShots.remain` | 秒，由塔更新传入的 `dt` 消耗，仅用于短暂发射间隔 |

```text
效果结束时间 = 施放时间 + skillDuration × 1000
冷却结束时间 = 施放时间 + skillCd × 1000
剩余冷却秒数 = max(0, (endTime - now) / 1000)
遮罩比例     = clamp(剩余冷却秒数 / 完整 duration, 0, 1)
```

未校准时钟返回 0。Buff 的 `tick`、冷却界面刷新和依赖当前时钟的恢复入口会跳过无效时间。初始化恢复可直接使用快照 `game.currentTm`；额外子弹广播优先使用消息的有效 `currentTm`，因此该路径可以先记录效果，再在时钟可用后处理到期。

Buff 持续时间与新冷却系统均不创建 `TimerMgr`、`scheduleOnce` 或 `setTimeout` 定时器。这不代表整个项目的其他功能已移除定时器。

## 4. Buff 数据模型

### 4.1 静态配置与实例

`BuffConfig` 定义效果身份和规则：`id`、`stack`、`maxStack`、`tags`，以及可选的 `modifiers`、`behavior`。

`BuffInstance` 保存运行时状态：`cfg`、`endTime`、`stack`、`value`、可选的 `sourceUid`。实例 `value` 可以表示光环百分数或额外子弹伤害百分比，不统一解释为倍率。

容器按 `BuffId` 存储，同一容器、同一 ID 只有一个实例。`sourceUid` 用于记录来源，并不构成额外的存储维度。

### 4.2 作用域与合并

- `Room`：对局共享一个容器，当前用于额外子弹。
- `Player(uid)`：按玩家懒创建容器，当前用于眩晕、修门和三种建筑光环。
- 塔的有效效果为 `Room ∪ Player(masterUID)`；当前没有实现独立 Tower 作用域。

| 查询 | 合并规则 |
| --- | --- |
| `hasTag(uid, tag)` | 房间或玩家任一容器存在该标签即成立 |
| `sumStat(uid, stat)` | 房间和玩家对应属性贡献相加 |
| `getExtraBullet(uid)` | 两个容器的层数相加；伤害百分比取最大值 |

通用容器具备合并多个行为来源的能力，但当前生产流程只向 Room 写入一层 ExtraBullet。因此现有额外子弹道具重复施放是刷新，不是叠加弹数。

### 4.3 叠加规则

| 规则 | 已存在同 ID 时的行为 |
| --- | --- |
| `Refresh` | 覆盖结束时间、运行时数值和来源，层数回到 1 |
| `Extend` | 结束时间取新旧最大值，保持层数，更新数值和来源 |
| `Stack` | 层数增加但不超过上限；结束时间取新旧最大值，更新数值和来源 |
| `Ignore` | 保留已有实例，不做修改 |

`Extend` 接收绝对结束时间，并不把新时长直接累加到旧结束时间。只有实际状态变化才递增 `version`。`tick(now)` 在 `endTime <= now` 时移除效果。

### 4.4 当前效果清单

| BuffId | 作用域 | 持续时间 | 消费方式 |
| --- | --- | --- | --- |
| `ExtraBullet = 1` | Room | 配置值，缺省 10 秒 | `BehaviorType.ExtraBullet` |
| `Stun = 2` | Player | 敌人技能实际持续时间 | `BuffTag.Stun` |
| `FixDoorHand = 3` | Player | 手动修门 `skillDuration` | 移除事件结束修门表现 |
| `AuraAttack = 10` | Player | 永久，建筑移除时删除 | `StatType.AttackPct` |
| `AuraAttackSpeed = 11` | Player | 永久，建筑移除时删除 | `StatType.AttackSpeedPct` |
| `AuraRange = 12` | Player | 永久，建筑移除时删除 | `StatType.RangePct` |

### 4.5 变更事件

通过 Store 增删、到期或清理会发送：

```text
GameConst.Event.GameView.BuffChanged(scope, uid, id, changeType)
scope: "Room" | "Player"
uid:   房间作用域为 null，玩家作用域为玩家 UID
changeType: Create | AddStack | ReduceStack | Remove | Update
```

`Update` 表示已有 Buff 层数相同，数值、来源或到期时间等字段有变化。护盾从 180 万降到 150 万时仍有 2 层，门刷新顶层进度到 50%。跨层只发层数变更，重复写入相同状态不发事件。

`BuffManager` 在玩家的 `FixDoorHand` 移除时结束修门，在护盾创建或移除时切换常驻特效。实时送礼入口仅在创建护盾或增加层数时播放一次性动画。

直接修改底层 `BuffContainer` 不会自动发送 Store 事件。涉及修门结束等副作用的业务变更应通过 `BattleBuffStore` 的增删、清理入口执行。

## 5. 建筑光环与属性计算

`BuffManager.InitPlayerAttributes()` 从房屋资源重建光环，`OnChangeResource()` 在建造、升级和拆除时增删对应实例：

| 建筑 | 写入 Buff | 实例值 |
| --- | --- | --- |
| 太阳能板 SolarPanel | AuraAttack | `config.skillValue` |
| 攻速器 AttackSpeedBooster | AuraAttackSpeed | `config.skillValue` |
| 雷达 Radar | AuraRange | `config.skillValue` |

光环配置的 modifier 系数为 1，容器计算 `modifier.value × instance.value × stack`。同类型光环刷新同一个 ID，不因重复初始化而累加；初始化遇到重复同类资源时，后写入值覆盖先写入值。

最终属性仍写入原来的 `playerAttributes.attributes`，保留八个字段和既有计算方式：

```text
Attack        = 1 + (AttackPct + boosts.Attack + pet.Attack) / 100
AttackSpeedUp = 1 + (AttackSpeedPct + boosts.AttackSpeedUp + pet.AttackSpeedUp) / 100
AttackRangeUp = 1 + (RangePct + boosts.AttackRangeUp) / 100
DoorHpUp      = boosts.DoorHpUp + pet.DoorHpUp / 100
```

缺失宠物值按 0 处理。射程公式保留原行为，不新增宠物射程项。`BuildTowerCutDown`、`RecycleTowerCurrencyUp`、`ProduceCoinUp`、`ProduceEnergyUp` 继续使用原增幅结果。Boost 和宠物映射未迁移进 Buff 容器。

仅向容器写入属性 Buff 不会立即触发所有塔的属性重算；当前调用方仍负责调用 `UpdateAttribute()`。以后添加其他属性效果时，需要同时接入重算入口。

## 6. 额外子弹与统一发射流程

### 6.1 道具行为

- 道具 ID：43301；类型：`TowerEnum.DoubleBulletSkill = 433`；购买命令：`item_43301`。
- 效果覆盖房间中所有玩家的攻击塔，也覆盖 Buff 期间新建的攻击塔。
- 缺少正式配置时使用 `{ skillDuration: 10, skillValue: 50, skillCd: 0 }`。
- 同一 Room 的重复施放覆盖 `endTime = castTime + duration`，不累计层数。
- 每个原始枪口追加一颗子弹，伤害为对应主弹的 50%；默认一轮总伤害为原来的 1.5 倍。

### 6.2 发射管线

`BaseAttackTower.damage` 表示整轮基础伤害。每轮先获取枪口列表，再按枪口数量均分：

```text
perMuzzleDamage = damage / muzzleCount
extraDamage     = perMuzzleDamage × extra.value / 100
extraDelay      = min(0.1 秒, attackInterval × 0.4)
```

| 塔类型 | 无 Buff | 默认 ExtraBullet 生效且可见 |
| --- | --- | --- |
| 单枪口攻击塔 | 1 颗主弹 | 1 颗主弹 + 1 颗追加弹 |
| Warcraft 双枪口 | 2 颗主弹 | 2 颗主弹 + 2 颗追加弹 |

可见塔先发射主弹，再将追加弹写入 `pendingShots`。不可见塔仍为每个枪口发射一颗主弹，把追加伤害并入主弹，减少额外节点。

队列只保存枪口索引、已计算的伤害和剩余延迟，不保存共享临时 `Vec3`。追加弹到期时使用当前有效目标与枪口世界位置。Buff 到期后不再为新一轮安排追加弹；已经安排的短延迟追加弹保留，除非停止攻击或回收。

`updateEvent()` 依次执行目标校验、朝向更新、追加弹消费和下一轮开火判断。`StopAttack()` 与 `Recycle()` 都会清空队列。眩晕通过 `ATKTowerBusiness` 停止攻击，Buff 的绝对时间仍继续推进。

`WarcraftTower` 复用该流程，只提供双枪口、较严格的目标校验和自身发射表现；原来的独立发射循环与伤害除二逻辑已删除。`ForceShootMaxBullet()` 保持原行为。

## 7. 商店技能与库存流程

`SKILL_DEFS` 当前定义在 `ShopSkillPanel.ts`，包含道具 ID、技能类型、节点名称、语言键、图标、音效及施放特效配置。它没有继续使用旧的 `buffEnum` 冷却键。

| 道具 | 技能类型 | 账号数量字段 |
| --- | --- | --- |
| 42901 | QuickHandFix | `item42901Count` |
| 43001 | Disperse | `item43001Count` |
| 43301 | DoubleBulletSkill | `item43301Count` |

类型化助手 `getItemCount(accountExt, itemId)` 处理缺省数量，`decItemCount()` 扣减并钳制到非负值。

施放链路为：

1. 商店按钮根据已有数量发送使用请求，或进入已有购买流程。
2. 收到服务端 `OnUseResource` 后，`BattleSystem` 根据 `SKILL_DEFS` 找到技能定义，进入 `handleShopSkill(def, data)`。
3. 获取账号与配置，扣减对应数量，按广播时间记录冷却；即使面板不存在，模型仍可保存冷却。
4. 只有实际施放者是自己时，调用 `OnSelfSkillUsed()`，更新本人的购买／使用缓存、入口和数量。
5. ExtraBullet 写入 Room Buff；其他两个技能保留既有即时效果链路。
6. 通过 `PlaySkillEffect()` 播放施放提示、音效及可用特效。

`RefreshSkillUI()` 负责数量标签，包括归零刷新。最后一件用完且不能继续购买时，删除界面入口，但保留模型中的有效冷却。

实时资产广播 `GameControl.OnSyncAccountExtHandle()` 同步三种技能的账号数量，并更新自己的 `BuildOperationConfig` 库存缓存。缺省字段保留已有账号数量，避免收到其他资产更新时误清零。

## 8. 冷却模型与界面

### 8.1 模型接口

`SkillCooldownModel` 是不依赖 Cocos 的单例数据模型：

| 接口 | 行为 |
| --- | --- |
| `set(key, endTime, duration)` | 覆盖该键的结束时间及完整时长；无效时间或非正时长会删除记录 |
| `get(key)` | 返回当前记录的只读类型视图 |
| `remaining(key, now)` | 计算剩余秒数，不依赖节点，也不删除过期记录 |
| `remove(key)` | 移除指定冷却 |
| `clear()` / `destroyIns()` | 清理本局冷却／清理并销毁单例 |

玩家技能键为 `player:${uid}:${TowerEnum}`。敌人技能键为 `enemy:${uid}:${SkillType}`，其中 `SkillType = floor(skillId / 100)`，不包含等级。

过期记录可保留在 Map 中，查询结果为 0；后续施放覆盖记录，对局清理统一移除。模型不保存按钮、Timer ID 或 Buff 实例。

### 8.2 界面绑定

通过 `node.getComponent(SkillCooldownView) ?? node.addComponent(SkillCooldownView)` 获取组件，再调用：

```ts
view.bind(key, maskPath, lockMode);
```

| 使用场景 | 遮罩路径 | 锁定方式 |
| --- | --- | --- |
| 商店技能 | `Mask/CDMask` | `adapt`：调用 `ButtonClickAdapt.TryLock()` / `Unlock()` |
| 手动修门 | `Mask/CDMask` | `button`：修改 `Button.interactable` |
| 敌人技能 | `CDMask` | `button`：修改 `Button.interactable` |

`bind()` 立即刷新，之后在 `update()` 中读取服务器时间计算遮罩。比例使用完整时长：完整 CD 10 秒、剩余 6 秒时显示 0.6，而不是重新显示满遮罩。

普通空闲帧不反复调用 `Unlock()`，避免误释放商店等待服务器回执的点击锁。节点重新启用时，会恢复仍在冷却中的锁定。视图销毁仅释放节点引用，不删除冷却；界面重建后可以绑定同一键继续显示。

`adapt` 模式沿用按钮组件自身的最短锁定时间等规则；冷却视图只调用其公开接口。

### 8.3 敌人技能

- `StartCooldown()` 使用本次冷却时长与服务器时间写入结束时间。
- `LockSkill()` 将其他技能效果产生的临时锁定与现有结束时间比较，只在新结束时间更晚时覆盖。
- 同类型升级沿用原键，保留冷却；切换技能类型时移除旧键。
- 快照恢复总 CD 为 `floor(skillConfig.skillCd × coolingRate)`，结束时间为 `lastActiveTm + 总 CD × 1000`。

当前正式冷却与技能间临时锁定共用一条记录，保留更晚结束的限制；没有实现多个独立锁定来源的叠加容器。

## 9. 快照恢复与生命周期

全量恢复由 `GameControl` 编排：先校准服务器时间并恢复房屋／建筑，再恢复玩家属性，随后恢复敌人数据及战斗状态，最后由界面恢复技能栏。

| 状态 | 恢复依据 |
| --- | --- |
| 建筑光环 | 从房屋最终资源列表重新写入永久 Buff |
| 房间额外子弹 | 遍历存活房屋的 433 类型触发记录，取最大的 `lastActiveTm + duration × 1000` |
| 玩家眩晕 | 活跃敌人技能的施放时间、技能持续时间和 `roarRate`；结合房屋眩晕资源与攻击敌人关系取最大结束时间 |
| 手动修门 | HandFix 触发记录的 `isActive`、`lastActiveTm` 和 `skillDuration` |
| 玩家技能 CD | `lastActiveTm + skillCd × 1000`，保留完整 CD 作为遮罩分母 |
| 敌人技能 CD | 施放时间与按缩减倍率取整后的完整 CD；再恢复仍有效的技能间锁定 |

`restorePlayerAttributes()` 清空玩家 Buff 后重建，保留 Room；后续 `restoreTowerCombatState()` 再写回临时玩家效果。门的最大血量先应用，快照当前血量最后写入，避免旧血量比例影响恢复值。

重复应用同一快照不应把剩余时间重新延长为完整持续时间。眩晕恢复保留毫秒精度，不再向上取整到整秒。

| 生命周期入口 | 清理职责 |
| --- | --- |
| `BattleSystem.update()` | 在 0.3 秒攻击判断门槛之前，每帧 tick Buff；到期发送移除事件 |
| `BattleSystem.clearRuntimeState()` / `onDestroy()` | 清理 Buff 与冷却；停止攻击和清理回调分别由对应入口执行 |
| `BuffManager.onDestory()` | 注销资源变化和 Buff 事件监听 |
| `GameControl` 初始化、本人死亡／逃跑、对局清理 | 在对应入口清空冷却模型 |
| `GameControl.DestoryInstance()` | 销毁 Buff Store 与冷却模型单例 |
| 攻击塔停止／回收 | 清空延迟追加弹队列 |
| 技能界面销毁 | 释放视图引用，保留有效冷却模型数据 |

## 10. 迁移范围与现存边界

已移除：`GameModel.playerBUFF`、`ITowerBuff`、`AddPlayerBUFF`、`tickPlayerBUFF`、`towerBuffRates`、`IBattlePlayerTowerBuff`，以及 `SkillHitMgr`、其处理类和对应旧脚本资源。

当前仍保留的边界：

- `TowerBUFFEnum` 仍被 `BuffHitManager` 的处理器类型等旧结构引用；新 Buff 使用 `BuffId`，新 CD 使用字符串键。
- 敌人的 `clientBuff`、`serverBuffState` 和 ECS `BattleBuffSystem` 未迁移。
- Boost、宠物数据和服务端战斗逻辑未重构。
- `BaseBUFFTower` 自身技能冷却继续使用原来的 `UseSkill()` / `SyncSkillCooldown()` 路径。
- `SKILL_DEFS` 仍位于商店面板模块；ExtraBullet 的持续行为在通用商店处理入口中有专门分支，尚未实现任意效果的通用执行器。
- 模型没有新增网络协议或客户端持久化；重连仍以服务器快照恢复。

## 11. 配置、资源与服务端约定

43301 的正式配置已补齐，资源仍有待补齐项：

| 项目 | 当前处理 |
| --- | --- |
| TowerConfig 43301 | 直接读取配置表：10 秒、50%、120 秒 CD；不再使用硬编码回退值 |
| 语言 | 使用 `State_DoubleBullet`，保留 `TODO(skill)` |
| 图标／音效 | 暂用驱散资源，保留 `TODO(skill)` |
| 施放特效 | `effectRes` 为空；音效和提示后告警返回，不创建不存在的特效 |
| 购买价格 | 43301 价格无有效配置时，不把缺省价格当作免费购买入口 |

以下为联调约定，不能视作本次已完成的服务端实现：服务端需要支持 43301 购买与施放广播、保存各施放者的触发时间，以及在房间效果有效期间应用对应伤害增益。按当前配置表，房间效果在最晚施放时间后持续 10 秒，所有攻击塔伤害乘以 1.5。敌人血量仍以服务端为准，仅有客户端额外弹道不能证明真实结算伤害已提升。

新冷却组件通过运行时挂载使用，不依赖场景或预制体改动。本次文档核对时，两个新冷却脚本对应的 `.meta` 已存在；这不代表已经完成 Creator 预览或目标平台构建验证。

## 12. 验证记录与复现命令

P3 完成时，以下 8 个测试文件联合运行 **179 项全部通过**；包含 2187 组同帧事件排列检查。该结果是相关回归验证，不是全项目构建成功的结论。

在项目根目录的 PowerShell 中运行：

```powershell
Set-Location -LiteralPath 'D:\CocosProject\evil-spirit'
$skillTests = @(
    'codex/test-skill-cooldown.js'
    'codex/test-battle-buff.js'
    'codex/test-snapshot-restore-order.js'
    'codex/test-enemy-skill-cooldown-audit.js'
    'codex/test-enemy-skill-config-isolation.js'
    'codex/test-enemy-stunned-roar.js'
    'scripts/test-enemy-attributes.js'
    'scripts/test-enemy-skill-upgrade.js'
)
node --test $skillTests
```

覆盖内容包括：容器叠加规则与到期、Room/Player 合并、全部建筑光环组合的属性等价、可见与不可见塔伤害、双枪口追加弹、眩晕和修门恢复、库存归零与实时赠送、冷却比例、隐藏与重建、升级和锁定，以及对局清理。

类型检查使用 Creator 配套 TypeScript：

```powershell
node 'C:/ProgramData/cocos/editors/Creator/3.5.2/resources/app.asar.unpacked/node_modules/typescript/bin/tsc' --noEmit -p tsconfig.json --pretty false
```

P3 前后均为 127 个既有错误，新增错误为 0；`git diff --check` 通过。旧前台恢复测试因引用不存在的 `TaskMgr.ts` 无法启动；旧玩家房屋缓存测试夹具与当前实现不匹配，均未计入 179 项通过数。

Creator 3.5.2 人工验证仍待执行：

1. 单枪口与 Warcraft 在额外子弹期间分别显示 2／4 颗弹；重复施放刷新时间，新建塔立即享有效果。
2. 镜头移出、移回时总伤害保持一致；眩晕停止发射并清空待发追加弹，到期恢复攻击。
3. 建造、升级、拆除三类光环建筑，检查攻击、攻速、射程和 Boost／宠物组合。
4. 修门按持续时间结束，按钮按独立 CD 解锁；重连后恢复正确剩余时间。
5. 商店库存最后一件归零；实时赠送后使用已有道具，购买缓存与显示一致。
6. 收起、展开及重建技能界面，冷却遮罩不重新变满；敌人技能升级保留冷却，短锁定不覆盖长冷却。
7. 结束对局并重新进入，Buff、CD 和延迟追加弹均无残留。

## 13. 后续扩展入口

新增持续效果时，在 `BuffId` 与 `BUFF_CONFIGS` 中定义身份和规则，选择 Room 或 Player，通过 Store 写入绝对结束时间，并接入对应属性、标签或行为消费者。若有到期副作用，接入移除事件与生命周期清理；若影响属性，补齐重算入口。

新增商店技能时，补齐配置、协议字段与库存映射，扩展 `ShopSkillItemId`、`ITEM_COUNT_KEYS`、`SKILL_DEFS` 和既有购买配置，再接入效果处理及快照恢复。`SKILL_DEFS` 本身不会自动完成服务端、库存字段或新战斗行为的接线。

新增多枪口攻击塔时，优先复用 `BaseAttackTower` 的完整发射流程，通过枪口、目标校验和表现钩子提供差异。`damage` 始终保持整轮伤害语义，避免再次按子类提前分摊。
