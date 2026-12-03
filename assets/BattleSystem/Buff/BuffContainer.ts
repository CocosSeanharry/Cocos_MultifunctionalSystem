import { BUFF_CONFIGS } from './BuffConfigs';
import {
    BehaviorType,
    BuffConfig,
    BuffId,
    BuffInstance,
    BuffTag,
    StackDecayRule,
    StackRule,
    StatType,
} from './BuffConst';

/**
 * 单个作用域内的 Buff 容器，只管理数据、汇总和到期移除。
 * 不发送事件，也不自行计时；调用方负责传入服务器时间执行 tick。
 */
export class BuffContainer {
    //#region 状态字段与构造

    /** 当前效果实例集合；按类型去重，来源玩家不同也不会拆成多个同 ID 实例。 */
    private _buffMap: Map<BuffId, BuffInstance> = new Map();
    /** 效果静态规则配置表。 */
    private _configMap: Record<BuffId, BuffConfig>;

    /** 状态版本；实际增删或更新时递增，供 Store 判断是否发事件及消费方判断缓存失效。 */
    public version: number = 0;

    /** @param configs 效果规则表，默认使用正式配置，也可注入独立配置进行测试。 */
    constructor(configs: Record<BuffId, BuffConfig> = BUFF_CONFIGS) {
        this._configMap = configs;
    }

    //#endregion

    //#region 写入与清理

    /**
     * 添加效果，已存在时按配置处理刷新、延后、叠层或忽略。
     * @param id 效果类型，找不到配置时不添加。
     * @param endTime 服务器绝对结束时间（毫秒），Infinity 表示永久。
     * @param value 运行时参数，同一 BuffId 各层共享同一数值。
     * @param sourceUid 可选的来源玩家 UID，仅作为来源记录。
     * @param stepDurationMs 可选的阶梯衰减单步时长（毫秒），未传时使用 BuffConfig.stepDurationMs。
     */
    public add(
        id: BuffId,
        endTime: number,
        value: number = 0,
        sourceUid?: string,
        stepDurationMs?: number
    ): void {
        // 静态配置决定叠加规则；允许 Infinity，但拒绝 NaN、非正结束时间及非法层数上限
        const buffConfig = this._configMap[id];
        if (!buffConfig || Number.isNaN(endTime) || endTime <= 0) return;
        if (buffConfig.stack === StackRule.Stack && buffConfig.maxStack <= 0) return;

        const existingBuff = this._buffMap.get(id);
        const decayRule = buffConfig.stack === StackRule.Stack
            ? (buffConfig.stackDecay ?? StackDecayRule.All)
            : StackDecayRule.All;

        let nextEndTime = endTime;
        let nextStack = 1;
        let nextStackEndTimes: number[] | undefined;
        let nextStepDurationMs: number | undefined;

        if (decayRule === StackDecayRule.Step) {
            nextStepDurationMs = this.resolveStepDurationMs(stepDurationMs, buffConfig.stepDurationMs, existingBuff?.stepDurationMs);
        }

        if (existingBuff) {
            // Refresh 无需额外分支，直接使用传入的时间、数值、来源及默认层数
            switch (buffConfig.stack) {
                case StackRule.Ignore:
                    // 已存在时完全保留原状态，不递增版本号
                    return;
                case StackRule.Extend:
                    // 输入为绝对截止时间：只允许延后，不缩短已有时长
                    nextEndTime = Math.max(existingBuff.endTime, endTime);
                    nextStack = existingBuff.stack;
                    break;
                case StackRule.Stack:
                    if (decayRule === StackDecayRule.Independent) {
                        const stackTimes = existingBuff.stackEndTimes
                            ? [...existingBuff.stackEndTimes]
                            : Array(existingBuff.stack).fill(existingBuff.endTime);

                        if (stackTimes.length < buffConfig.maxStack) {
                            this.insertSorted(stackTimes, endTime);
                        } else if (stackTimes.length > 0 && endTime > stackTimes[0]) {
                            // 达到层数上限时，仅在新层比最早到期的层更晚时替换最早层
                            stackTimes.shift();
                            this.insertSorted(stackTimes, endTime);
                        }

                        nextStackEndTimes = stackTimes;
                        nextStack = stackTimes.length;
                        nextEndTime = stackTimes[stackTimes.length - 1];
                    } else {
                        // All 与 Step 均共用单个计时器，受上限约束且不缩短已有结束时间
                        nextStack = Math.min(existingBuff.stack + 1, buffConfig.maxStack);
                        nextEndTime = Math.max(existingBuff.endTime, endTime);
                    }
                    break;
            }

            // 重复快照等没有实际变化的写入不触发版本更新
            const isUnchanged = existingBuff.endTime === nextEndTime
                && existingBuff.stack === nextStack
                && existingBuff.value === value
                && existingBuff.sourceUid === sourceUid
                && existingBuff.stepDurationMs === nextStepDurationMs
                && this.isSameNumberArray(existingBuff.stackEndTimes, nextStackEndTimes);
            if (isUnchanged) {
                return;
            }
        } else if (decayRule === StackDecayRule.Independent) {
            nextStackEndTimes = [endTime];
        }

        // 用最终合并结果替换实例；数值与来源均采用本次传入值
        const nextInstance: BuffInstance = {
            cfg: buffConfig,
            endTime: nextEndTime,
            stack: nextStack,
            value,
            sourceUid,
        };
        if (nextStackEndTimes !== undefined) {
            nextInstance.stackEndTimes = nextStackEndTimes;
        }
        if (nextStepDurationMs !== undefined) {
            nextInstance.stepDurationMs = nextStepDurationMs;
        }

        this._buffMap.set(id, nextInstance);
        this.version++;
    }

    /**
     * 手动扣减指定效果的层数（与时间衰减无关，永久或限时效果均可调用）。
     * 扣减至 0 层时直接移除实例；Independent 模式优先消耗最早到期的层。
     * @param id 效果类型。
     * @param count 扣减层数，默认为 1；非正数、NaN 或效果不存在时不改变状态。
     * @returns 扣减后的剩余层数（不存在或已扣完移除时返回 0）。
     */
    public reduceStack(id: BuffId, count: number = 1): number {
        const existingBuff = this._buffMap.get(id);
        if (!existingBuff) return 0;

        if (Number.isNaN(count) || count <= 0) {
            return existingBuff.stack;
        }
        const deductCount = count === Infinity ? existingBuff.stack : Math.floor(count);
        if (deductCount <= 0) {
            return existingBuff.stack;
        }

        if (deductCount >= existingBuff.stack) {
            this.remove(id);
            return 0;
        }

        const nextStack = existingBuff.stack - deductCount;
        let nextEndTime = existingBuff.endTime;
        let nextStackEndTimes = existingBuff.stackEndTimes;

        if (existingBuff.stackEndTimes?.length) {
            nextStackEndTimes = existingBuff.stackEndTimes.slice(deductCount);
            nextEndTime = nextStackEndTimes[nextStackEndTimes.length - 1];
        }

        const updatedInstance: BuffInstance = {
            ...existingBuff,
            stack: nextStack,
            endTime: nextEndTime,
        };
        if (nextStackEndTimes !== undefined) {
            updatedInstance.stackEndTimes = nextStackEndTimes;
        }

        this._buffMap.set(id, updatedInstance);
        this.version++;
        return nextStack;
    }

    /** 移除指定类型；只有确实删除实例时才递增版本。 */
    public remove(id: BuffId): void {
        if (this._buffMap.delete(id)) {
            this.version++;
        }
    }

    /** 移除所有包含指定标签的实例，每次实际删除都会更新版本。 */
    public removeByTag(tag: BuffTag): void {
        for (const [buffId, buffInstance] of this._buffMap) {
            if (buffInstance.cfg.tags.includes(tag)) {
                this.remove(buffId);
            }
        }
    }

    /** 清空整个容器；非空时仅递增一次版本，不执行效果的业务清理回调。 */
    public clear(): void {
        if (this._buffMap.size === 0) return;

        this._buffMap.clear();
        this.version++;
    }

    //#endregion

    //#region 查询与汇总

    /** 查询实例，不隐式检查到期；返回内部引用，外部直接改写会绕过版本更新。 */
    public get(id: BuffId): BuffInstance | undefined {
        return this._buffMap.get(id);
    }

    /** 遍历当前实例；需要在清空后发送移除通知时，应先由调用方复制列表。 */
    public values(): IterableIterator<BuffInstance> {
        return this._buffMap.values();
    }

    /** 判断当前存储的实例是否带有该标签；到期效果需先通过 tick 移除。 */
    public hasTag(tag: BuffTag): boolean {
        for (const buffInstance of this._buffMap.values()) {
            if (buffInstance.cfg.tags.includes(tag)) {
                return true;
            }
        }
        return false;
    }

    /**
     * 汇总指定行为：count 为各实例层数之和，value 为运行时数值的最大值（最低为 0）。
     * 额外子弹使用 count 作为每枪口追加数量、value 作为追加弹伤害百分比。
     */
    public sumBehavior(type: BehaviorType): { count: number; value: number } {
        let totalStackCount = 0;
        let maxEffectValue = 0;

        for (const buffInstance of this._buffMap.values()) {
            if (buffInstance.cfg.behavior !== type) continue;

            totalStackCount += buffInstance.stack;
            // 不把多个来源的伤害百分比相加，统一取最大值
            maxEffectValue = Math.max(maxEffectValue, buffInstance.value);
        }

        return { count: totalStackCount, value: maxEffectValue };
    }

    /** 汇总属性贡献：修正系数 × 实例数值 × 层数；结果仍为百分数，不在此转换为倍率。 */
    public sumStat(stat: StatType): number {
        let totalStatPct = 0;

        for (const buffInstance of this._buffMap.values()) {
            const modifiers = buffInstance.cfg.modifiers;
            if (!modifiers) continue;

            for (const modifier of modifiers) {
                if (modifier.stat === stat) {
                    totalStatPct += modifier.value * buffInstance.value * buffInstance.stack;
                }
            }
        }

        return totalStatPct;
    }

    //#endregion

    //#region 生命周期驱动

    /**
     * 按服务器时间推进到期与层数衰减，返回本次发生变更（掉层更新或彻底移除）的实例列表。
     * 调用方可通过 container.get(id) 是否仍存在来区分“掉层但仍存活”与“已彻底移除”。
     * @param serverTimeMs 当前服务器毫秒时间；未校准或无效时跳过，永久效果（Infinity）不会因时间推进而衰减或到期。
     */
    public tick(serverTimeMs: number): BuffInstance[] {
        const changedBuffs: BuffInstance[] = [];
        if (!Number.isFinite(serverTimeMs) || serverTimeMs <= 0) {
            return changedBuffs;
        }

        for (const [buffId, buffInstance] of this._buffMap) {
            const decayRule = buffInstance.cfg.stack === StackRule.Stack
                ? (buffInstance.cfg.stackDecay ?? StackDecayRule.All)
                : StackDecayRule.All;

            if (decayRule === StackDecayRule.Independent && buffInstance.stackEndTimes?.length) {
                const stackEndTimes = buffInstance.stackEndTimes;
                if (stackEndTimes[0] > serverTimeMs) continue;

                let expiredCount = 0;
                while (expiredCount < stackEndTimes.length && stackEndTimes[expiredCount] <= serverTimeMs) {
                    expiredCount++;
                }

                if (expiredCount >= stackEndTimes.length) {
                    changedBuffs.push(buffInstance);
                    this.remove(buffId);
                } else {
                    const remainingEndTimes = stackEndTimes.slice(expiredCount);
                    const updatedBuff: BuffInstance = {
                        ...buffInstance,
                        stack: remainingEndTimes.length,
                        endTime: remainingEndTimes[remainingEndTimes.length - 1],
                        stackEndTimes: remainingEndTimes,
                    };
                    this._buffMap.set(buffId, updatedBuff);
                    this.version++;
                    changedBuffs.push(updatedBuff);
                }
                continue;
            }

            if (buffInstance.endTime > serverTimeMs) continue;

            if (
                decayRule === StackDecayRule.Step
                && buffInstance.stack > 1
                && buffInstance.stepDurationMs != null
                && Number.isFinite(buffInstance.stepDurationMs)
                && buffInstance.stepDurationMs > 0
            ) {
                const stepDurationMs = buffInstance.stepDurationMs;
                const decayedCount = Math.floor((serverTimeMs - buffInstance.endTime) / stepDurationMs) + 1;

                if (decayedCount >= buffInstance.stack) {
                    changedBuffs.push(buffInstance);
                    this.remove(buffId);
                } else {
                    const updatedBuff: BuffInstance = {
                        ...buffInstance,
                        stack: buffInstance.stack - decayedCount,
                        endTime: buffInstance.endTime + decayedCount * stepDurationMs,
                    };
                    this._buffMap.set(buffId, updatedBuff);
                    this.version++;
                    changedBuffs.push(updatedBuff);
                }
                continue;
            }

            changedBuffs.push(buffInstance);
            this.remove(buffId);
        }

        return changedBuffs;
    }

    private resolveStepDurationMs(
        runtimeStepMs?: number,
        configStepMs?: number,
        existingStepMs?: number
    ): number | undefined {
        if (runtimeStepMs != null && Number.isFinite(runtimeStepMs) && runtimeStepMs > 0) {
            return runtimeStepMs;
        }
        if (configStepMs != null && Number.isFinite(configStepMs) && configStepMs > 0) {
            return configStepMs;
        }
        return existingStepMs;
    }

    private insertSorted(sortedTimes: number[], time: number): void {
        let insertIndex = sortedTimes.length;
        for (let i = 0; i < sortedTimes.length; i++) {
            if (sortedTimes[i] > time) {
                insertIndex = i;
                break;
            }
        }
        sortedTimes.splice(insertIndex, 0, time);
    }

    private isSameNumberArray(first?: number[], second?: number[]): boolean {
        if (first === second) return true;
        if (!first || !second || first.length !== second.length) return false;
        for (let i = 0; i < first.length; i++) {
            if (first[i] !== second[i]) return false;
        }
        return true;
    }

    //#endregion
}
