//#region 枚举定义

/** Buff 类型标识；同一容器内相同 ID 只保存一个实例。 */
export enum BuffId {
    /** 额外子弹效果，按配置比例追加发射。 */
    ExtraBullet = 1,
    /** 眩晕效果，使攻击塔暂停攻击。 */
    Stun = 2,
    /** 手动修门效果，移除时由监听方结束修门表现。 */
    FixDoorHand = 3,
    /** 太阳能板提供的攻击力光环。 */
    AuraAttack = 10,
    /** 攻速器提供的攻击速度光环。 */
    AuraAttackSpeed = 11,
    /** 雷达提供的攻击范围光环。 */
    AuraRange = 12,

    /** 宠物提供的攻击力加成。 */
    PetAttack = 20,
    /** 宠物提供的攻击速度加成。 */
    PetAttackSpeed = 21,
    /** 宠物提供的攻击范围加成。 */
    PetRange = 22,
    /** 宠物提供的门最大血量加成。 */
    PetDoorMaxHp = 23,

    /** 礼物提供的护盾。 */
    GiftShield = 30,
}

/** 效果标签，用于分类、查询或批量移除；具体效果由消费方处理。 */
export enum BuffTag {
    /** 增益效果。 */
    Positive = 1,
    /** 减益效果。 */
    Negative = 2,
    /** 眩晕标记，攻击逻辑通过此标签判断是否停止攻击。 */
    Stun = 3,
}

/** 同一容器重复添加相同 Buff ID 时的处理规则。 */
export enum StackRule {
    /** 覆盖结束时间、数值和来源，层数重置为 1。 */
    Refresh,
    /** 取较晚的结束时间，保持层数并更新数值和来源，不直接累加时长。 */
    Extend,
    /** 增加一层但不超过 maxStack，取较晚的结束时间并更新数值和来源。 */
    Stack,
    /** 已存在时忽略本次添加，保留原实例。 */
    Ignore,
}

/** Stack 叠层规则下的层数到期衰减方式；仅对有限时长（非 Infinity）的叠层效果生效。 */
export enum StackDecayRule {
    /** 共享计时：所有层共用一个结束时间，到期时移除整个 Buff（默认）。 */
    All,
    /** 独立计时：每层记录各自的结束时间，单层到期仅扣减对应层数，全部过期后移除。 */
    Independent,
    /** 阶梯衰减：共用一个计时器，新叠层刷新计时，每次到期掉 1 层并按单步时长重新开始下一段倒计时。 */
    Step,
}

/** 需要战斗逻辑执行的行为类型，与属性加成和标签分别配置。 */
export enum BehaviorType {
    /** 不附加行为，仍可提供属性加成或标签。 */
    None,
    /** 追加子弹；实例层数参与追加数量汇总，实例 value 表示伤害百分比。 */
    ExtraBullet,
}

/** 属性增幅类型；汇总结果为百分数，20 表示增加 20%，不是倍率 20。 */
export enum StatType {
    /** 攻击力增幅百分数。 */
    AttackPct,
    /** 攻击速度增幅百分数。 */
    AttackSpeedPct,
    /** 攻击范围增幅百分数。 */
    RangePct,
    /** 门最大血量增幅百分数。 */
    MaxHpPct,
    /** 护盾值增幅。 */
    ShieldValue,
}

/** 礼物护盾一层护盾值 */
export const k_GiftShieldPerStackValue = 1e6;

//#endregion

//#region 配置与实例数据结构

/** 单个属性修正条目。 */
export interface BuffModifier {
    /** 该修正作用的属性类型。 */
    stat: StatType;
    /** 修正系数；实际贡献 = 此系数 × 实例 value × 实例 stack。 */
    value: number;
}

/** Buff 静态配置，定义叠加规则及其提供的标签、属性和行为。 */
export interface BuffConfig {
    /** 效果类型，同时作为容器中的存储键。 */
    id: BuffId;
    /** 重复添加该效果时采用的叠加规则。 */
    stack: StackRule;
    /** Stack 规则允许的最大层数。 */
    maxStack: number;
    /** Stack 规则下的到期衰减方式；缺省为 StackDecayRule.All（时间到整体移除）。 */
    stackDecay?: StackDecayRule;
    /** 阶梯衰减（StackDecayRule.Step）每次掉 1 层后重置的单步持续时长（毫秒）；也可在添加时传入。 */
    stepDurationMs?: number;
    /** 效果标签集合，一个效果可以同时具有多个标签。 */
    tags: BuffTag[];
    /** 可选属性修正列表，未配置时不贡献属性增幅。 */
    modifiers?: BuffModifier[];
    /** 可选行为类型，由攻击等消费逻辑查询并执行。 */
    behavior?: BehaviorType;
}

/** Buff 运行时实例，保存单个作用域内的效果状态。 */
export interface BuffInstance {
    /** 对应的静态配置。 */
    cfg: BuffConfig;
    /** 服务器绝对结束时间，单位毫秒；Infinity 表示永久。Independent 模式下为最晚一层的结束时间，Step 模式下为当前层到期时间。 */
    endTime: number;
    /** 当前层数；参与属性贡献和行为数量的汇总。 */
    stack: number;
    /** 运行时参数：同一 BuffId 各层共享同一数值（如光环增幅百分数、额外子弹伤害百分比）。 */
    value: number;
    /** 可选的效果来源玩家 UID，仅记录来源，不作为独立叠加或存储键。 */
    sourceUid?: string;
    /** Independent 模式下各层独立的绝对结束时间列表（毫秒，升序排列，长度与 stack 一致）。 */
    stackEndTimes?: number[];
    /** Step 模式下每次掉 1 层后重新计时的单步时长（毫秒）。 */
    stepDurationMs?: number;
}

//#endregion
