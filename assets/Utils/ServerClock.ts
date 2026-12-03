/** 增幅选择消息的有效期，与服务端 10 秒选择窗口保持一致。 */
export const BOOST_MESSAGE_VALIDITY_MS = 10 * 1000;

function defaultMonotonicNow()
{
    return performance.now();
}

/** 将 protobuf int64 的 number、string 或 Long 统一转换为毫秒时间戳。 */
export function toServerTimestamp(value)
{
    if (value == null) return 0;
    const timestamp = Number(value);
    return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : 0;
}

/**
 * 判断带服务器时间戳的消息是否过期。
 * 时间戳无效时保留消息，以兼容未携带 currentTm 的旧协议。
 */
export function isServerMessageExpired(messageServerTime, currentServerTime, validDurationMs = BOOST_MESSAGE_VALIDITY_MS)
{
    const messageTime = toServerTimestamp(messageServerTime);
    const serverNow = toServerTimestamp(currentServerTime);
    if (!messageTime || !serverNow) return false;
    return serverNow - messageTime >= validDurationMs;
}

/**
 * 基于服务器时间校准、使用单调时钟推进的时钟。
 * 不使用 Date.now()，避免用户修改手机系统时间造成跳变。
 */
export class ServerClock
{
    monotonicNow = defaultMonotonicNow;
    serverTimeAtSync = 0;
    monotonicTimeAtSync = 0;

    constructor(monotonicNow = defaultMonotonicNow)
    {
        this.monotonicNow = monotonicNow;
    }

    sync(serverTimestamp)
    {
        const timestamp = toServerTimestamp(serverTimestamp);
        if (!timestamp) return false;
        this.serverTimeAtSync = timestamp;
        this.monotonicTimeAtSync = this.monotonicNow();
        return true;
    }

    now()
    {
        if (!this.serverTimeAtSync) return 0;
        return this.serverTimeAtSync + Math.max(0, this.monotonicNow() - this.monotonicTimeAtSync);
    }

    get isSynced()
    {
        return this.serverTimeAtSync > 0;
    }
}

/** 对局内统一使用的服务器时钟。 */
export const gameServerClock = new ServerClock();
