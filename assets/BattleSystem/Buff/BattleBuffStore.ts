
import Singleton from '../../Utils/Singleton';
import { BehaviorType, BuffId, BuffTag, k_GiftShieldPerStackValue, StatType } from './BuffConst';
import { BuffContainer } from './BuffContainer';

/** 单个 Buff 一次写入后的变更类型，监听方收到事件时可读取最新实例。 */
export enum BuffChangeType {
    /** 首次创建实例，一次获得多层也只发一次 Create。 */
    Create = 1,
    /** 已有实例的层数增加。 */
    AddStack = 2,
    /** 层数减少后仍有剩余层数。 */
    ReduceStack = 3,
    /** 实例已移除，包括扣光、到期和主动清理。 */
    Remove = 4,
    /**
     * Buff 在写入前后都存在，层数相同，且至少一个其他字段发生了变化。
     * 例如护盾从 180 万降到 150 万，仍显示 X2，顶层进度从 80% 降为 50%。
     * 仅延长到期时间也发 Update。若层数同时变化，只发 AddStack 或 ReduceStack；
     * 若所有字段均与写入前一致，则不发事件。
     */
    Update = 5,
}

/**
 * 本局 Buff 存储与事件入口：Room 为全房间共享作用域，Player 为指定玩家作用域。
 * 消费方按玩家 UID 合并两个作用域；本类不处理技能冷却，也不直接执行攻击或修门行为。
 * 查询不会自行移除过期效果，需由战斗更新调用 tick 按服务器时间清理到期效果。
 */
export class BattleBuffStore extends Singleton {
    //#region 状态字段与容器访问

    /** 房间共享容器；readonly 仅限制引用替换，直接修改容器不会发送 BuffChanged。 */
    public readonly room = new BuffContainer();

    /** 玩家 UID 到独立容器的映射；只在需要写入或显式访问时创建。 */
    private _playerContainers: Map<string, BuffContainer> = new Map();

    /**
     * 获取玩家容器，不存在时懒创建。
     * 返回可变容器；需要变更通知时应使用本存储的 addPlayer、removePlayer 等方法。
     */
    public player(uid: string): BuffContainer {
        let playerContainer = this._playerContainers.get(uid);
        if (!playerContainer) {
            playerContainer = new BuffContainer();
            this._playerContainers.set(uid, playerContainer);
        }

        return playerContainer;
    }

    //#endregion

    //#region 房间作用域操作

    /**
     * 向房间作用域添加效果，重复添加时由配置决定刷新或叠加方式。
     * @param endTime 服务器绝对结束时间，单位毫秒；Infinity 表示永久。
     * @param value 实例参数，如光环增幅或额外子弹伤害百分比。
     * @param sourceUid 可选来源玩家，仅用于记录来源，不限定受益玩家。
     * @param stepDurationMs 可选的阶梯衰减单步时长（毫秒），未传时使用配置值。
     */
    public addRoom(
        id: BuffId,
        endTime: number,
        value: number = 0,
        sourceUid?: string,
        stepDurationMs?: number
    ): void {
        const previousStack = this.room.get(id)?.stack ?? 0;
        const previousVersion = this.room.version;
        this.room.add(id, endTime, value, sourceUid, stepDurationMs);

        if (previousVersion !== this.room.version) {
            const changeType = this.getActiveChangeType(previousStack, this.room.get(id).stack);
            this.emitChanged('Room', null, id, changeType);
        }
    }

    /**
     * 手动扣减房间作用域效果层数。
     * 仍有剩余层数时发送 ReduceStack，扣光时发送 Remove。
     * @returns 扣减后的剩余层数。
     */
    public reduceRoomStack(id: BuffId, count: number = 1): number {
        const previousVersion = this.room.version;
        const remainingStack = this.room.reduceStack(id, count);

        if (previousVersion !== this.room.version) {
            this.emitChanged('Room', null, id, remainingStack === 0 ? BuffChangeType.Remove : BuffChangeType.ReduceStack);
        }

        return remainingStack;
    }

    /** 移除房间效果；效果原本不存在时不发送移除通知。 */
    public removeRoom(id: BuffId): void {
        // 用版本变化区分实际移除与重复移除
        const previousVersion = this.room.version;
        this.room.remove(id);

        if (previousVersion !== this.room.version) {
            this.emitChanged('Room', null, id, BuffChangeType.Remove);
        }
    }

    //#endregion

    //#region 玩家作用域操作

    /**
     * 向指定玩家作用域添加效果，并在容器实际变化时发送新增或更新通知。
     * @param uid 效果所属玩家，与可选的来源玩家 sourceUid 分开记录。
     * @param endTime 服务器绝对结束时间，单位毫秒；Infinity 表示永久。
     * @param value 实例参数，含义由对应 Buff 配置及消费方决定。
     * @param sourceUid 可选来源玩家。
     * @param stepDurationMs 可选的阶梯衰减单步时长（毫秒），未传时使用配置值。
     */
    public addPlayer(
        uid: string,
        id: BuffId,
        endTime: number,
        value: number = 0,
        sourceUid?: string,
        stepDurationMs?: number
    ): void {
        const playerContainer = this.player(uid);
        const previousStack = playerContainer.get(id)?.stack ?? 0;
        const previousVersion = playerContainer.version;
        playerContainer.add(id, endTime, value, sourceUid, stepDurationMs);

        if (previousVersion !== playerContainer.version) {
            const changeType = this.getActiveChangeType(previousStack, playerContainer.get(id).stack);
            this.emitChanged('Player', uid, id, changeType);
        }
    }

    /**
     * 手动扣减指定玩家效果层数；不为尚无 Buff 的玩家创建空容器。
     * 仍有剩余层数时发送 ReduceStack，扣光时发送 Remove。
     * @returns 扣减后的剩余层数。
     */
    public reducePlayerStack(uid: string, id: BuffId, count: number = 1): number {
        const playerContainer = this._playerContainers.get(uid);
        if (!playerContainer) return 0;

        const previousVersion = playerContainer.version;
        const remainingStack = playerContainer.reduceStack(id, count);

        if (previousVersion !== playerContainer.version) {
            this.emitChanged('Player', uid, id, remainingStack === 0 ? BuffChangeType.Remove : BuffChangeType.ReduceStack);
        }

        return remainingStack;
    }

    /** 移除玩家效果；不为尚无 Buff 的玩家创建空容器，实际移除后才通知。 */
    public removePlayer(uid: string, id: BuffId): void {
        const playerContainer = this._playerContainers.get(uid);
        if (!playerContainer) return;

        // 删除不存在的效果不改变版本，也不重复触发业务清理
        const previousVersion = playerContainer.version;
        playerContainer.remove(id);

        if (previousVersion !== playerContainer.version) {
            this.emitChanged('Player', uid, id, BuffChangeType.Remove);
        }
    }

    /** 清空并移除指定玩家容器，对清理前存在的每个效果分别发送移除通知。 */
    public clearPlayer(uid: string): void {
        const playerContainer = this._playerContainers.get(uid);
        if (!playerContainer) return;

        // 先保留被移除效果，再清空容器和索引，保证监听方收到通知时读取到清理后的状态
        const removedBuffs = Array.from(playerContainer.values());
        playerContainer.clear();
        this._playerContainers.delete(uid);

        for (const buffInstance of removedBuffs) {
            this.emitChanged('Player', uid, buffInstance.cfg.id, BuffChangeType.Remove);
        }
    }

    /** 清理所有玩家效果及其通知；快照重建玩家状态时保留房间技能。 */
    public clearPlayers(): void {
        // 固定本次需要清理的 UID 列表，避免边遍历原 Map 边删除
        const playerUids = Array.from(this._playerContainers.keys());
        for (const uid of playerUids) {
            this.clearPlayer(uid);
        }
    }

    //#endregion

    //#region 汇总查询与生命周期

    /**
     * 按服务器绝对毫秒处理到期与层数衰减：
     * 彻底到期发送 Remove，掉层后仍存活发送 ReduceStack。
     * 先处理房间，再处理各玩家；非有限值或尚未校准的 serverTimeMs 由容器跳过。
     */
    public tick(serverTimeMs: number): void {
        const changedRoomBuffs = this.room.tick(serverTimeMs);
        for (const buffInstance of changedRoomBuffs) {
            const id = buffInstance.cfg.id;
            const changeType = this.room.get(id) ? BuffChangeType.ReduceStack : BuffChangeType.Remove;
            this.emitChanged('Room', null, id, changeType);
        }

        for (const [uid, playerContainer] of this._playerContainers) {
            const changedPlayerBuffs = playerContainer.tick(serverTimeMs);
            for (const buffInstance of changedPlayerBuffs) {
                const id = buffInstance.cfg.id;
                const changeType = playerContainer.get(id) ? BuffChangeType.ReduceStack : BuffChangeType.Remove;
                this.emitChanged('Player', uid, id, changeType);
            }
        }
    }

    /**
     * 汇总房间与指定玩家的额外子弹：数量相加，伤害百分比取两者最大值。
     * 只读取已有玩家容器；不存在时按零处理，不产生空容器。
     */
    public getExtraBullet(uid: string): { count: number; value: number } {
        const roomBehavior = this.room.sumBehavior(BehaviorType.ExtraBullet);
        const playerBehavior = this._playerContainers.get(uid)?.sumBehavior(BehaviorType.ExtraBullet);

        return {
            count: roomBehavior.count + (playerBehavior?.count ?? 0),
            value: Math.max(roomBehavior.value, playerBehavior?.value ?? 0),
        };
    }

    /**
     * 按服务器的礼物护盾总量同步层数和顶层余量。
     * @returns 本次发出的变更码；无实际变化或输入无效时返回 undefined。
     */
    public recordGiftShield(uid: string, shield: number): BuffChangeType | undefined {
        if (!Number.isFinite(shield)) return;

        if (shield <= 0) {
            if (!this._playerContainers.get(uid)?.get(BuffId.GiftShield)) return;

            this.removePlayer(uid, BuffId.GiftShield);
            return BuffChangeType.Remove;
        }

        const playerContainer = this.player(uid);
        let shieldInstance = playerContainer.get(BuffId.GiftShield);
        const previousStack = shieldInstance?.stack ?? 0;

        if (!shieldInstance) {
            playerContainer.add(BuffId.GiftShield, Infinity);
            shieldInstance = playerContainer.get(BuffId.GiftShield);
            if (!shieldInstance) return;
        }

        const targetStack = Math.ceil(shield / k_GiftShieldPerStackValue);
        const topStackShield = shield - (targetStack - 1) * k_GiftShieldPerStackValue;

        if (previousStack === targetStack && shieldInstance.value === topStackShield) {
            return;
        }

        shieldInstance.stack = targetStack;
        shieldInstance.value = topStackShield;

        // 首次创建时 add 已递增版本，原地更新已有实例时才需要手动递增。
        if (previousStack > 0) {
            playerContainer.version++;
        }

        const changeType = this.getActiveChangeType(previousStack, targetStack);
        this.emitChanged('Player', uid, BuffId.GiftShield, changeType);
        return changeType;
    }

    /** 房间或玩家任一作用域具有该标签即返回 true，例如攻击逻辑查询眩晕。 */
    public hasTag(uid: string, tag: BuffTag): boolean {
        if (this.room.hasTag(tag)) {
            return true;
        }

        return this._playerContainers.get(uid)?.hasTag(tag) ?? false;
    }

    /** 将房间与玩家的属性贡献相加；结果仍为百分数，由属性消费方转换成最终倍率。 */
    public sumStat(uid: string, stat: StatType): number {
        const roomStatPct = this.room.sumStat(stat);
        const playerStatPct = this._playerContainers.get(uid)?.sumStat(stat) ?? 0;
        return roomStatPct + playerStatPct;
    }

    /**
     * 对局结束等场景清理全部效果：先清房间并通知，再清各玩家并通知。
     * 使用移除事件让监听方释放修门等表现，不只是丢弃容器引用。
     */
    public clear(): void {
        // 清空前记录房间效果，确保每个原有效果都有对应移除通知
        const removedRoomBuffs = Array.from(this.room.values());
        this.room.clear();

        for (const buffInstance of removedRoomBuffs) {
            this.emitChanged('Room', null, buffInstance.cfg.id, BuffChangeType.Remove);
        }

        this.clearPlayers();
    }

    /** 销毁单例前先按正常清理路径发送移除通知，随后释放单例引用。 */
    public static destroyIns(): void {
        this.getIns().clear();
        super.destroyIns();
    }

    //#endregion

    //#region 内部事件通知

    /** 仅在写入已生效且实例仍存在时分类，previousStack 为 0 表示写入前无实例。 */
    private getActiveChangeType(previousStack: number, currentStack: number): BuffChangeType {
        if (previousStack === 0) return BuffChangeType.Create;
        if (currentStack > previousStack) return BuffChangeType.AddStack;
        if (currentStack < previousStack) return BuffChangeType.ReduceStack;

        return BuffChangeType.Update;
    }

    /** 统一发送变更码，Room 的 uid 为 null，Player 的 uid 为所属玩家。 */
    private emitChanged(scope: 'Room' | 'Player', uid: string | null, id: BuffId, changeType: BuffChangeType): void {
        // EventDispatcher.getIns().emit(GameConst.Event.GameView.BuffChanged, scope, uid, id, changeType);
    }

    //#endregion
}
