import { BehaviorType, BuffConfig, BuffId, BuffTag, StackRule, StatType } from './BuffConst';

//#region Buff 静态规则配置

/**
 * Buff 静态规则表，按 BuffId 查找。
 * 当前效果均使用 Refresh、最多一层；结束时间、运行时数值和来源由添加时传入。
 * 属性修正的 value 是系数，实际贡献由 BuffContainer 乘以实例 value 和层数计算。
 */
export const BUFF_CONFIGS: Record<BuffId, BuffConfig> = {
    /** 额外子弹：增益行为，当前由房间作用域保存；重复施放刷新时间，不叠加弹数。 */
    [BuffId.ExtraBullet]: {
        id: BuffId.ExtraBullet,
        stack: StackRule.Refresh,
        maxStack: 1,
        tags: [BuffTag.Positive],
        behavior: BehaviorType.ExtraBullet,
    },

    /** 眩晕：同时标记为减益和眩晕，攻击逻辑通过 Stun 标签暂停攻击。 */
    [BuffId.Stun]: {
        id: BuffId.Stun,
        stack: StackRule.Refresh,
        maxStack: 1,
        tags: [BuffTag.Negative, BuffTag.Stun],
    },

    /** 手动修门：由业务开启修门表现，实例到期或移除后通过事件结束表现。 */
    [BuffId.FixDoorHand]: {
        id: BuffId.FixDoorHand,
        stack: StackRule.Refresh,
        maxStack: 1,
        tags: [BuffTag.Positive],
    },

    /** 太阳能板光环：系数 1 × 实例增幅百分数，贡献到攻击力增幅。 */
    [BuffId.AuraAttack]: {
        id: BuffId.AuraAttack,
        stack: StackRule.Refresh,
        maxStack: 1,
        tags: [BuffTag.Positive],
        modifiers: [{ stat: StatType.AttackPct, value: 1 }],
    },

    /** 攻速器光环：实例 value 保存攻速增幅百分数，例如 20 表示增加 20%。 */
    [BuffId.AuraAttackSpeed]: {
        id: BuffId.AuraAttackSpeed,
        stack: StackRule.Refresh,
        maxStack: 1,
        tags: [BuffTag.Positive],
        modifiers: [{ stat: StatType.AttackSpeedPct, value: 1 }],
    },

    /** 雷达光环：实例 value 保存射程增幅百分数，随建筑升级刷新、拆除时移除。 */
    [BuffId.AuraRange]: {
        id: BuffId.AuraRange,
        stack: StackRule.Refresh,
        maxStack: 1,
        tags: [BuffTag.Positive],
        modifiers: [{ stat: StatType.RangePct, value: 1 }],
    },

    /** 宠物提供的攻击力加成。 */
    [BuffId.PetAttack]: {
        id: BuffId.PetAttack,
        stack: StackRule.Refresh,
        maxStack: 1,
        tags: [BuffTag.Positive],
        modifiers: [{ stat: StatType.AttackPct, value: 1 }],
    },

    /** 宠物提供的攻击速度加成。 */
    [BuffId.PetAttackSpeed]: {
        id: BuffId.PetAttackSpeed,
        stack: StackRule.Refresh,
        maxStack: 1,
        tags: [BuffTag.Positive],
        modifiers: [{ stat: StatType.AttackSpeedPct, value: 1 }],
    },

    /** 宠物提供的攻击范围加成。 */
    [BuffId.PetRange]: {
        id: BuffId.PetRange,
        stack: StackRule.Refresh,
        maxStack: 1,
        tags: [BuffTag.Positive],
        modifiers: [{ stat: StatType.RangePct, value: 1 }],
    },

    /** 宠物提供的门最大血量加成。 */
    [BuffId.PetDoorMaxHp]: {
        id: BuffId.PetDoorMaxHp,
        stack: StackRule.Refresh,
        maxStack: 1,
        tags: [BuffTag.Positive],
        modifiers: [{ stat: StatType.MaxHpPct, value: 1 }],
    },

    /** 礼物提供的护盾。 */
    [BuffId.GiftShield]: {
        id: BuffId.GiftShield,
        stack: StackRule.Stack,
        maxStack: Infinity,
        tags: [BuffTag.Positive],
    },
};

//#endregion
